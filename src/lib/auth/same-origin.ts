/**
 * 別のサイトから送られたリクエストか。ログインの成り代わりとログアウトの強制を防ぐために使う。
 * ブラウザは POST に Origin を必ず付ける。付かないのはブラウザ以外からの呼び出しなので通す。
 */
export function isCrossSiteRequest(headers: Headers): boolean {
  if (headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = headers.get("origin");
  if (origin === null) return false;
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  return !URL.canParse(origin) || new URL(origin).host !== host;
}

export const CROSS_SITE_MESSAGE = "このページからは操作できません。";
