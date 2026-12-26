import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";

const resolveAndSearchRouteMock = vi.fn();
const checkRoutesSearchRateLimitMock = vi.fn();

vi.mock("@/lib/services/route-search-orchestrator", () => ({
  resolveAndSearchRoute: (...args: unknown[]) => resolveAndSearchRouteMock(...args),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/store/history-repository", () => ({ addHistoryEntry: vi.fn() }));
vi.mock("@/lib/rate-limit/ip-rate-limit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/rate-limit/ip-rate-limit")>(
    "@/lib/rate-limit/ip-rate-limit"
  );
  return {
    ...actual,
    checkRoutesSearchRateLimit: (ip: string) => checkRoutesSearchRateLimitMock(ip),
  };
});

import { POST } from "../route";

const ORIGINAL_ENV = { ...process.env };
const originalFetch = global.fetch;
const YOKOHAMA = `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`;
const NISHIYA = `hr_${encodeURIComponent("西谷")}_139.5701_35.4787`;

function request(body: unknown) {
  return new NextRequest("https://deguchi-nabi.test/api/routes/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.1" },
    body: JSON.stringify(body),
  });
}

const VALID_BODY = {
  origin: { type: "station", stationId: NISHIYA },
  destination: { type: "station", stationId: YOKOHAMA },
  mode: "easy",
  turnstileToken: "token-from-widget",
};

function useSiteverifySecret(secret: string) {
  process.env.TURNSTILE_SECRET_KEY = secret;
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const form = new URLSearchParams(init.body as URLSearchParams);
    return {
      ok: true,
      json: async () => ({ success: form.get("secret")?.startsWith("1x") === true }),
    } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe("POST /api/routes/search", () => {
  beforeEach(() => {
    process.env.VERCEL_ENV = "production";
    resolveAndSearchRouteMock.mockReset();
    resolveAndSearchRouteMock.mockResolvedValue({
      ok: true,
      route: { routeId: "r1" },
      originStationId: NISHIYA,
      originLabel: "西谷駅",
      destinationStationId: YOKOHAMA,
      destinationLabel: "横浜駅",
    });
    checkRoutesSearchRateLimitMock.mockReset();
    checkRoutesSearchRateLimitMock.mockResolvedValue({ kind: "allowed" });
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    global.fetch = originalFetch;
  });

  test("Turnstile を通った検索だけが経路検索まで進む", async () => {
    useSiteverifySecret("1x0000000000000000000000000000000AA");

    const res = await POST(request(VALID_BODY));

    expect(res.status).toBe(200);
    expect(resolveAndSearchRouteMock).toHaveBeenCalledTimes(1);
  });

  test("Turnstile が失敗すれば 403、レートリミットも経路検索も呼ばない", async () => {
    useSiteverifySecret("2x0000000000000000000000000000000AA");

    const res = await POST(request(VALID_BODY));

    expect(res.status).toBe(403);
    expect(checkRoutesSearchRateLimitMock).not.toHaveBeenCalled();
    expect(resolveAndSearchRouteMock).not.toHaveBeenCalled();
  });

  test("トークン無しは 403", async () => {
    useSiteverifySecret("1x0000000000000000000000000000000AA");

    const res = await POST(request({ ...VALID_BODY, turnstileToken: undefined }));

    expect(res.status).toBe(403);
    expect(resolveAndSearchRouteMock).not.toHaveBeenCalled();
  });

  test("Vercel 上で秘密鍵が未設定なら 503", async () => {
    delete process.env.TURNSTILE_SECRET_KEY;

    const res = await POST(request(VALID_BODY));

    expect(res.status).toBe(503);
    expect(resolveAndSearchRouteMock).not.toHaveBeenCalled();
  });

  test("駅名が上限を超える駅IDは 400 で、Cloudflare にも問い合わせない", async () => {
    const fetchMock = useSiteverifySecret("1x0000000000000000000000000000000AA");

    const res = await POST(
      request({
        ...VALID_BODY,
        destination: {
          type: "station",
          stationId: `hr_${encodeURIComponent("駅".repeat(41))}_139.6199_35.4658`,
        },
      })
    );

    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(resolveAndSearchRouteMock).not.toHaveBeenCalled();
  });

  test("バリアフリーは 422 で、Turnstile・レートリミット・経路検索のどれにも進まない", async () => {
    const fetchMock = useSiteverifySecret("1x0000000000000000000000000000000AA");

    const res = await POST(request({ ...VALID_BODY, mode: "accessible" }));

    expect(res.status).toBe(422);
    expect((await res.json()).error).toContain("バリアフリー経路を確認できません");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(checkRoutesSearchRateLimitMock).not.toHaveBeenCalled();
    expect(resolveAndSearchRouteMock).not.toHaveBeenCalled();
  });

  test("レートリミット超過は 429、ストア障害は 503", async () => {
    useSiteverifySecret("1x0000000000000000000000000000000AA");

    checkRoutesSearchRateLimitMock.mockResolvedValueOnce({ kind: "limited", retryAfterSeconds: 42 });
    const limited = await POST(request(VALID_BODY));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("42");

    checkRoutesSearchRateLimitMock.mockResolvedValueOnce({ kind: "unavailable" });
    expect((await POST(request(VALID_BODY))).status).toBe(503);

    expect(resolveAndSearchRouteMock).not.toHaveBeenCalled();
  });
});
