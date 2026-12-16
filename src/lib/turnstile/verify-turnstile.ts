import { isDeployedOnVercel } from "@/lib/runtime/deployment";

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const SITEVERIFY_TIMEOUT_MS = 10_000;
// Cloudflare のトークンは最大 2048 文字。
const MAX_TOKEN_LENGTH = 2048;

export const TURNSTILE_REJECTED_MESSAGE =
  "ロボットでないことの確認に失敗しました。もう一度お試しください。";

/**
 * passed: 確認済み(ローカル開発とテストでは常にこれ)
 * rejected: トークンが無い・不正・期限切れ(403)
 * unavailable: Vercel 上で秘密鍵が未設定、または Cloudflare に問い合わせられない(503)
 */
export type TurnstileVerdict = "passed" | "rejected" | "unavailable";

export function getTurnstileSecret(): string | null {
  return process.env.TURNSTILE_SECRET_KEY || null;
}

/** Gemini に届く処理の前に、Cloudflare Turnstile のトークンをサーバー側で確かめる。 */
export async function verifyTurnstileToken(token: unknown, ip: string): Promise<TurnstileVerdict> {
  if (!isDeployedOnVercel()) return "passed";

  const secret = getTurnstileSecret();
  if (!secret) {
    console.error("[turnstile] TURNSTILE_SECRET_KEY 未設定のため拒否(fail-closed)");
    return "unavailable";
  }
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return "rejected";
  }

  const body = new URLSearchParams({ secret, response: token });
  if (ip !== "unknown") body.set("remoteip", ip);

  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(SITEVERIFY_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error("[turnstile] siteverify HTTP エラー", { status: res.status });
      return "unavailable";
    }
    const data = (await res.json()) as { success?: unknown; "error-codes"?: unknown };
    if (data.success === true) return "passed";
    console.info("[turnstile] 確認失敗", { errorCodes: data["error-codes"] });
    return "rejected";
  } catch (error) {
    console.error("[turnstile] siteverify 呼び出し失敗", error);
    return "unavailable";
  }
}
