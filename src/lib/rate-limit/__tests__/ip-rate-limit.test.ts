import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const executeMock = vi.fn();

vi.mock("@/lib/store/turso-client", () => ({
  getTursoClient: () => ({ execute: executeMock }),
}));

import {
  checkFixedWindowLimit,
  checkAiSearchQuota,
  checkRoutesSearchRateLimit,
  extractClientIp,
  rateLimitKeyForIp,
} from "../ip-rate-limit";

const ORIGINAL_ENV = { ...process.env };

function useTurso() {
  process.env.TURSO_DATABASE_URL = "libsql://test-db";
  process.env.TURSO_AUTH_TOKEN = "test-token";
}

function withoutTurso() {
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;
}

describe("checkFixedWindowLimit", () => {
  beforeEach(() => {
    executeMock.mockReset();
    delete process.env.VERCEL_ENV;
    useTurso();
    // 掃除(cleanup)の確率的発火をデフォルトでは無効化し、テストを決定的にする。
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  test("limit以内なら許可", async () => {
    executeMock.mockResolvedValue({ rows: [{ count: 10 }] });

    expect(await checkFixedWindowLimit("test:1.2.3.4", 10, 60)).toEqual({ kind: "allowed" });
  });

  test("limit超過で拒否し、ウィンドウ終端までの秒数を返す", async () => {
    executeMock.mockResolvedValue({ rows: [{ count: 11 }] });

    const result = await checkFixedWindowLimit("test:1.2.3.4", 10, 60);

    expect(result.kind).toBe("limited");
    if (result.kind !== "limited") return;
    expect(result.retryAfterSeconds).toBeGreaterThan(0);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  test("bucketはパラメータバインディングで渡される", async () => {
    executeMock.mockResolvedValue({ rows: [{ count: 1 }] });

    await checkFixedWindowLimit("routes-search:9.9.9.9", 10, 60);

    const [, params] = executeMock.mock.calls[0];
    expect(params[0]).toBe("routes-search:9.9.9.9");
  });

  describe.each([
    ["production", { kind: "unavailable" }],
    ["preview", { kind: "unavailable" }],
    [undefined, { kind: "allowed" }],
  ])("VERCEL_ENV=%s", (vercelEnv, expected) => {
    beforeEach(() => {
      if (vercelEnv) process.env.VERCEL_ENV = vercelEnv;
    });

    test("Turso未設定のとき", async () => {
      withoutTurso();

      expect(await checkFixedWindowLimit("test:1.2.3.4", 10, 60)).toEqual(expected);
      expect(executeMock).not.toHaveBeenCalled();
    });

    test("Tursoクエリが例外を投げたとき", async () => {
      executeMock.mockRejectedValue(new Error("network error"));

      expect(await checkFixedWindowLimit("test:1.2.3.4", 10, 60)).toEqual(expected);
    });
  });

  test("掃除(cleanup)がエラーを投げても、記録だけして本体の判定結果に影響しない", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(Math, "random").mockReturnValue(0); // 常に掃除を発火させる
    executeMock
      .mockResolvedValueOnce({ rows: [{ count: 1 }] }) // メインのINSERT
      .mockRejectedValueOnce(new Error("cleanup failed")); // DELETE(掃除)

    expect(await checkFixedWindowLimit("test:1.2.3.4", 10, 60)).toEqual({ kind: "allowed" });
    await vi.waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining("掃除(cleanup)失敗(無視)"),
        expect.objectContaining({ message: "cleanup failed" })
      )
    );
  });
});

describe("checkRoutesSearchRateLimit", () => {
  beforeEach(() => {
    executeMock.mockReset();
    delete process.env.VERCEL_ENV;
    useTurso();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  function countsByBucket(counts: Record<string, number>) {
    executeMock.mockImplementation(async (_sql: string, params: unknown[]) => ({
      rows: [{ count: counts[String(params[0])] ?? 1 }],
    }));
  }

  test("IPの分間と日次をすべて数えて許可する", async () => {
    countsByBucket({});

    const result = await checkRoutesSearchRateLimit("1.2.3.4");

    expect(result).toEqual({ kind: "allowed" });
    expect(executeMock.mock.calls.map(([, params]) => params[0])).toEqual([
      "routes-search:1.2.3.4",
      "routes-search-daily:1.2.3.4",
    ]);
  });

  test("IPの分間上限(10回)を超えたら以降のカウンタは増やさない", async () => {
    countsByBucket({ "routes-search:1.2.3.4": 11 });

    const result = await checkRoutesSearchRateLimit("1.2.3.4");

    expect(result.kind).toBe("limited");
    expect(executeMock).toHaveBeenCalledTimes(1);
  });

  test("IPの日次上限は60回", async () => {
    countsByBucket({ "routes-search-daily:1.2.3.4": 60 });
    expect((await checkRoutesSearchRateLimit("1.2.3.4")).kind).toBe("allowed");

    countsByBucket({ "routes-search-daily:1.2.3.4": 61 });
    expect((await checkRoutesSearchRateLimit("1.2.3.4")).kind).toBe("limited");
  });

  test("アプリ全体で AI の検索を始められるのは1日200回まで", async () => {
    countsByBucket({ "routes-search-global-daily:all": 200 });
    expect((await checkAiSearchQuota()).kind).toBe("allowed");

    countsByBucket({ "routes-search-global-daily:all": 201 });
    expect((await checkAiSearchQuota()).kind).toBe("limited");
  });

  test("IPv6 は /64 単位で数える", async () => {
    countsByBucket({});

    await checkRoutesSearchRateLimit("2001:db8:abcd:12:1111:2222:3333:4444");

    expect(executeMock.mock.calls[0][1][0]).toBe("routes-search:2001:db8:abcd:12::/64");
  });

  test("Vercel上でTursoが落ちていれば拒否する", async () => {
    process.env.VERCEL_ENV = "production";
    executeMock.mockRejectedValue(new Error("network error"));

    expect(await checkRoutesSearchRateLimit("1.2.3.4")).toEqual({ kind: "unavailable" });
  });
});

describe("rateLimitKeyForIp", () => {
  test("IPv4 はそのまま", () => {
    expect(rateLimitKeyForIp("203.0.113.1")).toBe("203.0.113.1");
  });

  test("同じ /64 の IPv6 は表記が違っても同じキーになる", () => {
    const key = rateLimitKeyForIp("2001:db8:abcd:12:1111:2222:3333:4444");
    expect(key).toBe("2001:db8:abcd:12::/64");
    expect(rateLimitKeyForIp("2001:0DB8:abcd:0012::1")).toBe(key);
    expect(rateLimitKeyForIp("2001:db8:abcd:12::ffff%eth0")).toBe(key);
  });

  test("別の /64 は別のキー", () => {
    expect(rateLimitKeyForIp("2001:db8:abcd:13::1")).not.toBe(
      rateLimitKeyForIp("2001:db8:abcd:12::1")
    );
  });

  test("先頭が省略された IPv6 と IPv4 射影アドレス", () => {
    expect(rateLimitKeyForIp("::1")).toBe("0:0:0:0::/64");
    expect(rateLimitKeyForIp("::ffff:203.0.113.1")).toBe("203.0.113.1");
  });

  test("解釈できない値はそのまま", () => {
    expect(rateLimitKeyForIp("unknown")).toBe("unknown");
    expect(rateLimitKeyForIp("1:2:3:4:5:6:7:8:9")).toBe("1:2:3:4:5:6:7:8:9");
  });
});

describe("extractClientIp", () => {
  test("x-forwarded-forの先頭値を使う", () => {
    const headers = new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" });
    expect(extractClientIp(headers)).toBe("1.1.1.1");
  });

  test("x-forwarded-forが無ければx-real-ipにフォールバックする", () => {
    const headers = new Headers({ "x-real-ip": "3.3.3.3" });
    expect(extractClientIp(headers)).toBe("3.3.3.3");
  });

  test("どちらも無ければunknownを返す", () => {
    const headers = new Headers();
    expect(extractClientIp(headers)).toBe("unknown");
  });

  test("異常に長いx-forwarded-for値は64文字に切り詰められる", () => {
    const longValue = "a".repeat(200);
    const headers = new Headers({ "x-forwarded-for": longValue });
    expect(extractClientIp(headers)).toBe("a".repeat(64));
  });

  test("異常に長いx-real-ip値は64文字に切り詰められる", () => {
    const longValue = "b".repeat(200);
    const headers = new Headers({ "x-real-ip": longValue });
    expect(extractClientIp(headers)).toBe("b".repeat(64));
  });
});
