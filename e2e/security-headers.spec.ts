import { expect, test } from "@playwright/test";

for (const path of ["/", "/login", "/api/favorites"]) {
  test(`${path} の応答に安全のためのヘッダーが付く`, async ({ request }) => {
    const headers = (await request.get(path)).headers();

    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  });
}
