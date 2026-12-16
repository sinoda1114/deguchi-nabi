import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";

const executeMock = vi.fn(async () => ({ rows: [{ count: 1 }] }));
vi.mock("@/lib/store/turso-client", () => ({
  getTursoClient: () => ({ execute: executeMock }),
}));

import { POST } from "../route";
import { checkResultAccess } from "@/lib/turnstile/result-pass";
import { parseRouteSearchQuery } from "@/lib/services/route-search-query";

const ORIGINAL_ENV = { ...process.env };
const originalFetch = global.fetch;
const YOKOHAMA = `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`;
const SEARCH = { originType: "home_station", destinationType: "station", destinationId: YOKOHAMA, mode: "easy" };

function request(body: unknown) {
  return new NextRequest("https://deguchi-nabi.test/api/routes/pass", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.1" },
    body: JSON.stringify(body),
  });
}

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

describe("POST /api/routes/pass", () => {
  beforeEach(() => {
    process.env.VERCEL_ENV = "production";
    process.env.TURSO_DATABASE_URL = "libsql://test-db";
    process.env.TURSO_AUTH_TOKEN = "test-token";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    global.fetch = originalFetch;
  });

  test("Turnstile を通れば、その検索条件で結果ページを開けるパスを返す", async () => {
    useSiteverifySecret("1x0000000000000000000000000000000AA");

    const res = await POST(request({ ...SEARCH, turnstileToken: "token-from-widget" }));
    const { pass } = await res.json();

    expect(res.status).toBe(200);
    const parsed = parseRouteSearchQuery(SEARCH);
    if (!parsed.ok) throw new Error("前提の解釈に失敗");
    expect(await checkResultAccess(pass, parsed.query)).toBe("granted");
  });

  test("Turnstile が失敗すれば 403 でパスを出さない", async () => {
    useSiteverifySecret("2x0000000000000000000000000000000AA");

    const res = await POST(request({ ...SEARCH, turnstileToken: "token-from-widget" }));

    expect(res.status).toBe(403);
    expect(await res.json()).not.toHaveProperty("pass");
  });

  test("不正な駅IDは 400", async () => {
    useSiteverifySecret("1x0000000000000000000000000000000AA");

    const res = await POST(
      request({ ...SEARCH, destinationId: "hr_%00_139.6199_35.4658", turnstileToken: "t" })
    );

    expect(res.status).toBe(400);
  });
});
