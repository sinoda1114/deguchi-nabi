import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";

// 実際のレートリミッタを使い、Turso の rate_limit 表だけをカウンタで再現する。
const counters = new Map<string, number>();
const executeMock = vi.fn(async (_sql: string, params: unknown[]) => {
  const key = String(params[0]);
  const count = (counters.get(key) ?? 0) + 1;
  counters.set(key, count);
  return { rows: [{ count }] };
});
vi.mock("@/lib/store/turso-client", () => ({
  getTursoClient: () => ({ execute: executeMock }),
}));

const resolveAndSearchRouteMock = vi.fn();
vi.mock("@/lib/services/route-search-orchestrator", () => ({
  resolveAndSearchRoute: (...args: unknown[]) => resolveAndSearchRouteMock(...args),
  resolveOriginDestination: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/store/history-repository", () => ({ addHistoryEntry: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers({ "x-forwarded-for": "203.0.113.1" })),
}));

import { POST } from "@/app/api/routes/search/route";
import RouteResultPage from "@/app/routes/result/page";
import { issueResultPass } from "@/lib/turnstile/result-pass";

const ORIGINAL_ENV = { ...process.env };
const originalFetch = global.fetch;
const GLOBAL_BUCKET = "routes-search-global-daily:all";
const YOKOHAMA = `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`;
const NISHIYA = `hr_${encodeURIComponent("西谷")}_139.5701_35.4787`;
const TOO_LONG_STATION = `hr_${encodeURIComponent("駅".repeat(41))}_139.6199_35.4658`;

function apiRequest(body: unknown) {
  return new NextRequest("https://deguchi-nabi.test/api/routes/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.1" },
    body: JSON.stringify(body),
  });
}

const API_BODY = {
  origin: { type: "station", stationId: NISHIYA },
  destination: { type: "station", stationId: YOKOHAMA },
  mode: "easy",
  turnstileToken: "token-from-widget",
};

const PAGE_PARAMS = {
  originType: "station",
  originStationId: NISHIYA,
  destinationType: "station",
  destinationId: YOKOHAMA,
  mode: "easy",
};

describe("アプリ全体の日次上限は、入力の解釈と Turnstile を通った検索だけが使う", () => {
  beforeEach(() => {
    counters.clear();
    executeMock.mockClear();
    resolveAndSearchRouteMock.mockReset();
    resolveAndSearchRouteMock.mockResolvedValue({ ok: false, status: 422, error: "x" });
    process.env.VERCEL_ENV = "production";
    process.env.TURSO_DATABASE_URL = "libsql://test-db";
    process.env.TURSO_AUTH_TOKEN = "test-token";
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
    vi.spyOn(Math, "random").mockReturnValue(0.5);
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function useSiteverifySecret(secret: string) {
    process.env.TURNSTILE_SECRET_KEY = secret;
    global.fetch = vi.fn(async (_url: string, init: RequestInit) => {
      const form = new URLSearchParams(init.body as URLSearchParams);
      return {
        ok: true,
        json: async () => ({ success: form.get("secret")?.startsWith("1x") === true }),
      } as Response;
    }) as unknown as typeof fetch;
  }

  test("API: 不正な入力・Turnstile 失敗・トークン無しは全体上限を使わない", async () => {
    useSiteverifySecret("2x0000000000000000000000000000000AA");
    expect(
      (
        await POST(
          apiRequest({ ...API_BODY, destination: { type: "station", stationId: TOO_LONG_STATION } })
        )
      ).status
    ).toBe(400);
    expect((await POST(apiRequest(API_BODY))).status).toBe(403);
    expect((await POST(apiRequest({ ...API_BODY, turnstileToken: undefined }))).status).toBe(403);

    expect(counters.get(GLOBAL_BUCKET)).toBeUndefined();
  });

  test("API: Turnstile を通った検索は全体上限を1回分使う", async () => {
    useSiteverifySecret("1x0000000000000000000000000000000AA");

    await POST(apiRequest(API_BODY));

    expect(counters.get(GLOBAL_BUCKET)).toBe(1);
  });

  test("結果ページ: 不正な入力・パス無し・偽のパス・使用済みのパスは全体上限を使わない", async () => {
    useSiteverifySecret("1x0000000000000000000000000000000AA");
    const pass = issueResultPass({
      origin: { type: "station", stationId: NISHIYA },
      destination: { type: "station", stationId: YOKOHAMA },
      mode: "easy",
    });

    await RouteResultPage({
      searchParams: Promise.resolve({ ...PAGE_PARAMS, destinationId: TOO_LONG_STATION }),
    });
    await RouteResultPage({ searchParams: Promise.resolve(PAGE_PARAMS) });
    await RouteResultPage({ searchParams: Promise.resolve({ ...PAGE_PARAMS, pass: "forged.pass" }) });
    expect(counters.get(GLOBAL_BUCKET)).toBeUndefined();

    await RouteResultPage({ searchParams: Promise.resolve({ ...PAGE_PARAMS, pass: pass! }) });
    expect(counters.get(GLOBAL_BUCKET)).toBe(1);

    await RouteResultPage({ searchParams: Promise.resolve({ ...PAGE_PARAMS, pass: pass! }) });
    expect(counters.get(GLOBAL_BUCKET)).toBe(1);
  });
});
