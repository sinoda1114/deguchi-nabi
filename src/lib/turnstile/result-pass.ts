import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isDeployedOnVercel } from "@/lib/runtime/deployment";
import { claimOnce } from "@/lib/rate-limit/ip-rate-limit";
import {
  routeSearchQueryToParams,
  type RouteSearchQuery,
} from "@/lib/services/route-search-query";
import { getTurnstileSecret } from "./verify-turnstile";

/**
 * 結果パス: Turnstile を通った直後に /api/routes/pass が発行し、/routes/result の URL に
 * 付けて渡す短命の署名付きトークン。経路結果ページは GET の SSR で Turnstile のトークンを
 * 直接受け取れないため、このパスを持つ表示だけが Gemini まで進む。
 *
 * - 検索条件に紐づく(別の検索条件には使えない)
 * - 発行から PASS_TTL_SECONDS で失効する
 * - 1回使うと Turso に印が残り、再読み込みや URL の使い回しでは通らない
 *
 * 署名鍵は TURNSTILE_SECRET_KEY から用途ラベル付きで導出するため、追加の環境変数は要らない。
 */

const PASS_TTL_SECONDS = 120;
const MAX_PASS_LENGTH = 1024;
const KEY_LABEL = "deguchi-nabi:route-result-pass:v1";

interface PassPayload {
  /** 検索条件のハッシュ。条件そのものを埋め込むと長い駅名でパスが長くなりすぎる。 */
  h: string;
  exp: number;
  n: string;
}

function queryHash(query: RouteSearchQuery): string {
  return createHash("sha256").update(routeSearchQueryToParams(query).toString()).digest("base64url");
}

function sign(encodedPayload: string, secret: string): Buffer {
  const key = createHmac("sha256", secret).update(KEY_LABEL).digest();
  return createHmac("sha256", key).update(encodedPayload).digest();
}

/** 秘密鍵が無い(ローカル開発で未設定)ときは null。 */
export function issueResultPass(query: RouteSearchQuery, nowMs: number = Date.now()): string | null {
  const secret = getTurnstileSecret();
  if (!secret) return null;
  const payload: PassPayload = {
    h: queryHash(query),
    exp: Math.floor(nowMs / 1000) + PASS_TTL_SECONDS,
    n: randomBytes(16).toString("base64url"),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${sign(encoded, secret).toString("base64url")}`;
}

function readResultPass(
  pass: unknown,
  query: RouteSearchQuery,
  secret: string,
  nowMs: number
): PassPayload | null {
  if (typeof pass !== "string" || pass.length > MAX_PASS_LENGTH) return null;
  const [encoded, signature, ...rest] = pass.split(".");
  if (!encoded || !signature || rest.length > 0) return null;

  const expected = sign(encoded, secret);
  const actual = Buffer.from(signature, "base64url");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  let payload: Partial<PassPayload>;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<PassPayload>;
  } catch {
    return null;
  }
  const { h, exp, n } = payload;
  if (typeof h !== "string" || typeof exp !== "number" || typeof n !== "string") return null;
  if (h !== queryHash(query)) return null;
  if (!(exp * 1000 > nowMs)) return null;
  return { h, exp, n };
}

/**
 * granted: Gemini まで進んでよい
 * challenge: パスが無い・不正・期限切れ・使用済み。Turnstile を表示して取り直させる
 * unavailable: Vercel 上で秘密鍵が未設定、または使用済みの印を記録できない
 */
export type ResultAccess = "granted" | "challenge" | "unavailable";

export async function checkResultAccess(
  pass: unknown,
  query: RouteSearchQuery,
  nowMs: number = Date.now()
): Promise<ResultAccess> {
  if (!isDeployedOnVercel()) return "granted";

  const secret = getTurnstileSecret();
  if (!secret) {
    console.error("[result-pass] TURNSTILE_SECRET_KEY 未設定のため拒否(fail-closed)");
    return "unavailable";
  }

  const payload = readResultPass(pass, query, secret, nowMs);
  if (!payload) return "challenge";

  const claim = await claimOnce(`result-pass:${payload.n}`, payload.exp);
  if (claim === "unavailable") return "unavailable";
  return claim === "claimed" ? "granted" : "challenge";
}
