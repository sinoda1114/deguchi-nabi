import type { BrowserContext } from "@playwright/test";

/** 本物の Turnstile の代わりに、表示したらすぐ確認を通すスクリプト。 */
const TURNSTILE_SCRIPT = `window.turnstile = {
  render: (_container, { callback }) => { setTimeout(() => callback("e2e-token")); return "widget"; },
  reset: () => {},
  remove: () => {},
};`;

/** ブラウザーから外部へは接続させない。Turnstile のスクリプトだけは代わりを返す。 */
export async function blockExternal(context: BrowserContext, baseURL: string | undefined) {
  await context.route(
    (url) => url.origin !== baseURL,
    (route) =>
      route.request().url().startsWith("https://challenges.cloudflare.com/turnstile/")
        ? route.fulfill({ contentType: "text/javascript", body: TURNSTILE_SCRIPT })
        : route.abort()
  );
}
