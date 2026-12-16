import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { RouteSearchQuery } from "@/lib/services/route-search-query";

// Turso の rate_limit 表を (bucket, window_start) ごとのカウンタとして再現する。
const counters = new Map<string, number>();
const executeMock = vi.fn(async (_sql: string, params: unknown[]) => {
  const key = `${params[0]}@${params[1]}`;
  const count = (counters.get(key) ?? 0) + 1;
  counters.set(key, count);
  return { rows: [{ count }] };
});

vi.mock("@/lib/store/turso-client", () => ({
  getTursoClient: () => ({ execute: executeMock }),
}));

import { checkResultAccess, issueResultPass } from "../result-pass";

const ORIGINAL_ENV = { ...process.env };
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
const YOKOHAMA = `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`;
const SHIBUYA = `hr_${encodeURIComponent("渋谷")}_139.7016_35.6580`;

const QUERY: RouteSearchQuery = {
  origin: { type: "home_station" },
  destination: { type: "station", stationId: YOKOHAMA },
  mode: "easy",
};

describe("結果パス", () => {
  beforeEach(() => {
    counters.clear();
    executeMock.mockClear();
    process.env.VERCEL_ENV = "production";
    process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
    process.env.TURSO_DATABASE_URL = "libsql://test-db";
    process.env.TURSO_AUTH_TOKEN = "test-token";
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.restoreAllMocks();
  });

  test("発行したパスは同じ検索条件で1回だけ通る", async () => {
    const pass = issueResultPass(QUERY, NOW);

    expect(await checkResultAccess(pass, QUERY, NOW + 1_000)).toBe("granted");
    expect(await checkResultAccess(pass, QUERY, NOW + 2_000)).toBe("challenge");
  });

  test("上限いっぱい(40字)の駅名どうしの検索でも発行したパスが通る", async () => {
    const longName = (name: string) =>
      `hr_${encodeURIComponent(name.repeat(40))}_139.6199_35.4658`;
    const query: RouteSearchQuery = {
      origin: { type: "station", stationId: longName("鷲") },
      destination: { type: "station", stationId: longName("鷹") },
      mode: "accessible",
    };

    const pass = issueResultPass(query, NOW);

    expect(await checkResultAccess(pass, query, NOW)).toBe("granted");
  });

  test("パスが無ければ Turnstile を求める", async () => {
    expect(await checkResultAccess(undefined, QUERY, NOW)).toBe("challenge");
    expect(executeMock).not.toHaveBeenCalled();
  });

  test("別の検索条件には使えない", async () => {
    const pass = issueResultPass(QUERY, NOW);
    const other: RouteSearchQuery = {
      ...QUERY,
      destination: { type: "station", stationId: SHIBUYA },
    };

    expect(await checkResultAccess(pass, other, NOW)).toBe("challenge");
  });

  test("2分で失効する", async () => {
    const pass = issueResultPass(QUERY, NOW);

    expect(await checkResultAccess(pass, QUERY, NOW + 121_000)).toBe("challenge");
  });

  test("改ざんしたパスや別の鍵で署名したパスは通らない", async () => {
    const pass = issueResultPass(QUERY, NOW)!;
    const [payload, signature] = pass.split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ h: "x", exp: 9_999_999_999, n: "x" })
    ).toString("base64url");

    expect(await checkResultAccess(`${forgedPayload}.${signature}`, QUERY, NOW)).toBe("challenge");

    process.env.TURNSTILE_SECRET_KEY = "another-secret";
    expect(await checkResultAccess(`${payload}.${signature}`, QUERY, NOW)).toBe("challenge");
  });

  test("Vercel 上で秘密鍵が未設定なら unavailable", async () => {
    const pass = issueResultPass(QUERY, NOW);
    delete process.env.TURNSTILE_SECRET_KEY;

    expect(await checkResultAccess(pass, QUERY, NOW)).toBe("unavailable");
  });

  test("使用済みの印を記録できなければ unavailable", async () => {
    const pass = issueResultPass(QUERY, NOW);
    executeMock.mockRejectedValueOnce(new Error("turso down"));

    expect(await checkResultAccess(pass, QUERY, NOW)).toBe("unavailable");
  });

  test("ローカル開発(VERCEL_ENV 未設定)ではパス無しで通る", async () => {
    delete process.env.VERCEL_ENV;

    expect(await checkResultAccess(undefined, QUERY, NOW)).toBe("granted");
  });
});
