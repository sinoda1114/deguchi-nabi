import { getTursoClient } from "@/lib/store/turso-client";
import { withTursoTimeout } from "@/lib/store/turso-timeout";
import { isDeployedOnVercel } from "@/lib/runtime/deployment";

/**
 * Turso に置いた fixed-window カウンタによるレートリミット。
 *
 * 未認証かつ外部APIの課金が発生する経路検索(/api/routes/search、経路結果RSC。Gemini)と
 * 目的地検索(/api/places/search。Google Places)を濫用から守る。
 * Vercel 上では Turso 未設定・実行時エラーのとき拒否する(fail-closed)。
 * 公開の Gemini 中継が1か月濫用された事故(2026-12)を受け、可用性より課金の上限を
 * 優先する。ローカル開発(VERCEL_ENV 未設定)では従来どおり通す。
 */

export type RateLimitResult =
  | { kind: "allowed" }
  | { kind: "limited"; retryAfterSeconds: number }
  | { kind: "unavailable" };

export const RATE_LIMITED_MESSAGE =
  "アクセスが集中しています。しばらく待ってから再度お試しください。";
export const SEARCH_UNAVAILABLE_MESSAGE =
  "現在、経路検索を一時的に停止しています。しばらく待ってから再度お試しください。";
export const AUTH_RATE_LIMITED_MESSAGE =
  "試行回数が多すぎます。しばらく待ってから再度お試しください。";
export const PLACES_SEARCH_UNAVAILABLE_MESSAGE =
  "現在、目的地検索を一時的に停止しています。しばらく待ってから再度お試しください。";

// 掃除(古いwindowの行削除)の発火確率。毎回律儀に掃除するとレスポンスの
// クリティカルパスに余計なDB往復が増えるため、確率的に間引く。
const CLEANUP_PROBABILITY = 0.01;
// 掃除で削除する行の閾値。使う最長のウィンドウ(日次/86400秒)より
// 十分長く保持し、集計中の行を誤って消さないようにする。
const CLEANUP_RETENTION_SECONDS = 2 * 24 * 60 * 60; // 2日

function hasTursoEnv(): boolean {
  return Boolean(process.env.TURSO_DATABASE_URL) && Boolean(process.env.TURSO_AUTH_TOKEN);
}

function storeUnusable(): RateLimitResult {
  return isDeployedOnVercel() ? { kind: "unavailable" } : { kind: "allowed" };
}

/**
 * 確率的に古いwindowの行を掃除する。fire-and-forget(呼び出し元をブロックしない)。
 * 例外は握りつぶす(掃除の失敗が本体のレートリミット判定に影響してはならない)。
 */
function maybeCleanup(nowSeconds: number): void {
  if (Math.random() >= CLEANUP_PROBABILITY) return;

  try {
    const staleThreshold = nowSeconds - CLEANUP_RETENTION_SECONDS;
    void getTursoClient()
      .execute(`DELETE FROM rate_limit WHERE window_start < ?`, [staleThreshold])
      .catch((error) => {
        console.error(`[ip-rate-limit] 掃除(cleanup)失敗(無視): threshold=${staleThreshold}`, error);
      });
  } catch (error) {
    console.error("[ip-rate-limit] 掃除(cleanup)の起動に失敗(無視)", error);
  }
}

/**
 * bucket 単位・windowSeconds ごとの固定ウィンドウで1回分を数え、上限を超えたかを返す。
 */
export async function checkFixedWindowLimit(
  bucket: string,
  limit: number,
  windowSeconds: number
): Promise<RateLimitResult> {
  if (!hasTursoEnv()) {
    if (isDeployedOnVercel()) {
      console.error(`[ip-rate-limit] Turso未設定のため拒否(fail-closed): ${bucket}`);
    }
    return storeUnusable();
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const windowStart = Math.floor(nowSeconds / windowSeconds) * windowSeconds;

  try {
    const count = await incrementCounter(bucket, windowStart);
    maybeCleanup(nowSeconds);

    if (count > limit) {
      const windowEndSeconds = windowStart + windowSeconds;
      return { kind: "limited", retryAfterSeconds: Math.max(1, windowEndSeconds - nowSeconds) };
    }

    return { kind: "allowed" };
  } catch (error) {
    console.error(`[ip-rate-limit] checkFixedWindowLimit 失敗: ${bucket}`, error);
    return storeUnusable();
  }
}

export type ClaimResult = "claimed" | "reused" | "unavailable";

/**
 * bucket を1回だけ使える印として記録する(使い捨てトークンの再利用防止)。
 * expiresAtSeconds を window_start に入れるので、固定ウィンドウの境界をまたいで
 * 数え直されることがなく、掃除(cleanup)が消すのは期限から2日以上過ぎた行だけになる。
 */
export async function claimOnce(bucket: string, expiresAtSeconds: number): Promise<ClaimResult> {
  if (!hasTursoEnv()) {
    return storeUnusable().kind === "allowed" ? "claimed" : "unavailable";
  }
  try {
    const count = await incrementCounter(bucket, expiresAtSeconds);
    return count === 1 ? "claimed" : "reused";
  } catch (error) {
    console.error(`[ip-rate-limit] claimOnce 失敗: ${bucket}`, error);
    return storeUnusable().kind === "allowed" ? "claimed" : "unavailable";
  }
}

async function incrementCounter(bucket: string, windowStart: number): Promise<number> {
  const rs = await withTursoTimeout(
    getTursoClient().execute(
      `INSERT INTO rate_limit (bucket, window_start, count)
       VALUES (?, ?, 1)
       ON CONFLICT(bucket, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
      [bucket, windowStart]
    )
  );
  const row = rs.rows[0];
  return row ? Number(row.count) : 1;
}

interface LimitRule {
  scope: string;
  limit: number;
  windowSeconds: number;
  perIp: boolean;
}

const ROUTES_SEARCH_LIMITS: readonly LimitRule[] = [
  { scope: "routes-search", limit: 10, windowSeconds: 60, perIp: true },
  { scope: "routes-search-daily", limit: 60, windowSeconds: 86400, perIp: true },
];
// アプリ全体で AI の検索を始められる1日の回数。IP を変えながらの濫用でもここで止まる。
const AI_SEARCH_LIMITS: readonly LimitRule[] = [
  { scope: "routes-search-global-daily", limit: 200, windowSeconds: 86400, perIp: false },
];

// 目的地の入力欄は、入力が250ms止まるたびに検索する。1回の経路検索で何度も呼ばれるため、
// 経路検索より緩くする。
const PLACES_SEARCH_LIMITS: readonly LimitRule[] = [
  { scope: "places-search", limit: 30, windowSeconds: 60, perIp: true },
  { scope: "places-search-daily", limit: 200, windowSeconds: 86400, perIp: true },
  { scope: "places-search-global-daily", limit: 1000, windowSeconds: 86400, perIp: false },
];

// ログインと会員登録は IP だけで数える。メールアドレスごとに数えると、他人がわざと失敗を
// 繰り返して本人を締め出せる。同じ理由で、アプリ全体の上限も置かない。
// ログインの長い方は、回線を共有する人を巻き込んでも1時間で戻るように日次にしない。
const LOGIN_LIMITS: readonly LimitRule[] = [
  { scope: "auth-login", limit: 10, windowSeconds: 60, perIp: true },
  { scope: "auth-login-hourly", limit: 30, windowSeconds: 3600, perIp: true },
];
const REGISTER_LIMITS: readonly LimitRule[] = [
  { scope: "auth-register", limit: 5, windowSeconds: 60, perIp: true },
  { scope: "auth-register-daily", limit: 20, windowSeconds: 86400, perIp: true },
];

/**
 * /api/routes/search と経路結果RSC(routes/result/page.tsx)で共有するポリシー:
 * IP ごとの分間上限(バースト対策)・日次上限(累積対策)を順に数え、最初に
 * 引っかかった結果を返す(以降のカウンタは増やさない)。
 *
 * 呼び出し側は入力の解釈と Turnstile(結果ページでは結果パス)を通った後にだけ呼ぶこと。
 *
 * 正直な限界: fixed-window方式のため、日次ウィンドウの境界(UTC日付変更)
 * 直前と直後で上限の2倍まで通りうる。「暦日ごとに N 回まで」は保証されるが、
 * 「任意の24時間で N 回まで」ではない。課金の上限という目的には許容範囲と判断し、
 * sliding window 等の複雑な実装は見送る。
 */
export function checkRoutesSearchRateLimit(ip: string): Promise<RateLimitResult> {
  return checkLimits(ROUTES_SEARCH_LIMITS, ip);
}

/**
 * アプリ全体の AI 検索の日次上限。出発地と目的地が決まり、AI の検索を始める直前に数える。
 * AI を使わずに終わる検索で、全員分の上限を使い切られないようにするため。
 */
export function checkAiSearchQuota(): Promise<RateLimitResult> {
  return checkLimits(AI_SEARCH_LIMITS, "all");
}

/** /api/places/search のポリシー。数え方と日次の境界の限界は checkRoutesSearchRateLimit と同じ。 */
export function checkPlacesSearchRateLimit(ip: string): Promise<RateLimitResult> {
  return checkLimits(PLACES_SEARCH_LIMITS, ip);
}

export function checkLoginRateLimit(ip: string): Promise<RateLimitResult> {
  return checkLimits(LOGIN_LIMITS, ip);
}

export function checkRegisterRateLimit(ip: string): Promise<RateLimitResult> {
  return checkLimits(REGISTER_LIMITS, ip);
}

async function checkLimits(rules: readonly LimitRule[], ip: string): Promise<RateLimitResult> {
  const ipKey = rateLimitKeyForIp(ip);
  for (const { scope, limit, windowSeconds, perIp } of rules) {
    const bucket = perIp ? `${scope}:${ipKey}` : `${scope}:all`;
    const result = await checkFixedWindowLimit(bucket, limit, windowSeconds);
    if (result.kind !== "allowed") return result;
  }
  return { kind: "allowed" };
}

/**
 * レートリミットのキーにする IP。IPv6 は利用者1人が /64 をまるごと持つことが多く、
 * アドレスを変えながら上限を回避できるため /64 プレフィックスにまとめる。
 * IPv4 射影アドレス(::ffff:a.b.c.d)は IPv4 として扱う。解釈できない値はそのまま使う。
 */
export function rateLimitKeyForIp(ip: string): string {
  if (!ip.includes(":")) return ip;
  const address = ip.split("%")[0].toLowerCase();
  const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];

  const halves = address.split("::");
  if (halves.length > 2) return ip;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return ip;
  const hextets = [...head, ...Array<string>(missing).fill("0"), ...tail];
  if (!hextets.every((h) => /^[0-9a-f]{1,4}$/.test(h))) return ip;

  return `${hextets
    .slice(0, 4)
    .map((h) => parseInt(h, 16).toString(16))
    .join(":")}::/64`;
}

// IPv6の最長表記(45文字程度)に十分な余裕を持たせた上限。ヘッダは外部から
// 任意の値を送り込めるため、異常に長い値をbucket文字列・DBの行・ログに
// そのまま使わないよう切り詰める(/ai-review指摘、Low)。
const MAX_IP_LENGTH = 64;

/**
 * Headers からクライアントIPを抽出する。
 * x-forwarded-for の先頭値(Vercelが信頼できる値を先頭に設定する)を優先し、
 * 無ければ x-real-ip、どちらも無ければ "unknown" に落とす(開発環境等、
 * ヘッダが無いケースへのフォールバック。この場合 "unknown" という単一バケットに
 * 積み上がるが、許容する)。
 */
export function extractClientIp(headers: Headers): string {
  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return first.slice(0, MAX_IP_LENGTH);
  }

  const realIp = headers.get("x-real-ip");
  if (realIp) {
    const trimmed = realIp.trim();
    if (trimmed) return trimmed.slice(0, MAX_IP_LENGTH);
  }

  return "unknown";
}
