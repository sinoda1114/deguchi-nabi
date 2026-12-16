import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { verifyTurnstileToken } from "../verify-turnstile";

// Cloudflare 公式のテスト用秘密鍵(常に成功 / 常に失敗)。
const ALWAYS_PASS_SECRET = "1x0000000000000000000000000000000AA";
const ALWAYS_FAIL_SECRET = "2x0000000000000000000000000000000AA";

const ORIGINAL_ENV = { ...process.env };
const originalFetch = global.fetch;

/** siteverify の振る舞いをテスト用秘密鍵どおりに再現する。 */
function emulateSiteverify() {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const form = new URLSearchParams(init.body as URLSearchParams);
    const success = form.get("secret") === ALWAYS_PASS_SECRET;
    return {
      ok: true,
      json: async () => ({ success, "error-codes": success ? [] : ["invalid-input-response"] }),
    } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

describe("verifyTurnstileToken", () => {
  beforeEach(() => {
    process.env.VERCEL_ENV = "production";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  test("常に成功するテスト用秘密鍵なら passed、送信内容に秘密鍵・トークン・IPが入る", async () => {
    process.env.TURNSTILE_SECRET_KEY = ALWAYS_PASS_SECRET;
    const fetchMock = emulateSiteverify();

    expect(await verifyTurnstileToken("token-from-widget", "203.0.113.1")).toBe("passed");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    const form = new URLSearchParams(init.body as URLSearchParams);
    expect(form.get("secret")).toBe(ALWAYS_PASS_SECRET);
    expect(form.get("response")).toBe("token-from-widget");
    expect(form.get("remoteip")).toBe("203.0.113.1");
  });

  test("常に失敗するテスト用秘密鍵なら rejected", async () => {
    process.env.TURNSTILE_SECRET_KEY = ALWAYS_FAIL_SECRET;
    emulateSiteverify();

    expect(await verifyTurnstileToken("token-from-widget", "203.0.113.1")).toBe("rejected");
  });

  test("トークンが無ければ Cloudflare に問い合わせず rejected", async () => {
    process.env.TURNSTILE_SECRET_KEY = ALWAYS_PASS_SECRET;
    const fetchMock = emulateSiteverify();

    expect(await verifyTurnstileToken(undefined, "203.0.113.1")).toBe("rejected");
    expect(await verifyTurnstileToken("", "203.0.113.1")).toBe("rejected");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("Vercel 上で秘密鍵が未設定なら unavailable(fail-closed)", async () => {
    delete process.env.TURNSTILE_SECRET_KEY;
    const fetchMock = emulateSiteverify();

    expect(await verifyTurnstileToken("token-from-widget", "203.0.113.1")).toBe("unavailable");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("Cloudflare に届かなければ unavailable", async () => {
    process.env.TURNSTILE_SECRET_KEY = ALWAYS_PASS_SECRET;
    global.fetch = vi.fn().mockRejectedValue(new Error("network")) as unknown as typeof fetch;

    expect(await verifyTurnstileToken("token-from-widget", "203.0.113.1")).toBe("unavailable");
  });

  test("ローカル開発(VERCEL_ENV 未設定)では確認せず passed", async () => {
    delete process.env.VERCEL_ENV;
    delete process.env.TURNSTILE_SECRET_KEY;
    const fetchMock = emulateSiteverify();

    expect(await verifyTurnstileToken(undefined, "unknown")).toBe("passed");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
