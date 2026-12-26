import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { checkJevHealth } from "../JevClient";

vi.mock("@typesafe-ai/sdk", () => ({
  TypeSafeClient: vi.fn(),
  noul: vi.fn((q, opts) => ({ question: q, options: opts })),
}));

describe("JevClient", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    vi.clearAllMocks();
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  describe("checkJevHealth", () => {
    it("JEV_API_KEYが未設定の場合はmissing_keyエラーを返す", async () => {
      delete process.env.JEV_API_KEY;

      const result = await checkJevHealth();

      expect(result).toEqual({ ok: false, reason: "missing_key" });
    });
  });
});
