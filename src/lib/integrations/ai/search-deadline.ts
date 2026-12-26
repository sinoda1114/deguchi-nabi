import { AsyncLocalStorage } from "node:async_hooks";

/**
 * 1回の検索で AI 呼び出しを終える期限。maxDuration(290秒)との差の20秒は、
 * 駅・地図の問い合わせ、判定用の短い呼び出し、応答の送信に残す。
 */
const SEARCH_BUDGET_MS = 270_000;
/** これより短い時間しか残っていない検索は、課金だけされて答えが間に合わない見込みが高い。 */
const MIN_SEARCH_MS = 20_000;

const deadlineStorage = new AsyncLocalStorage<number>();

/** リクエストを受けた時点で呼び、その検索の期限(エポックミリ秒)を決める。 */
export function searchDeadlineFromNow(): number {
  return Date.now() + SEARCH_BUDGET_MS;
}

/**
 * fn の中で始まる AI 検索すべてに同じ期限を付ける。
 * 期限は fn の中で作った Promise と .then にだけ引き継がれる。
 */
export function runWithSearchDeadline<T>(deadline: number, fn: () => T): T {
  return deadlineStorage.run(deadline, fn);
}

/**
 * 後に続く抽出の時間を残した、検索の制限時間。間に合わないときは null。
 * 期限の外(評価スクリプト等)では requestedMs のまま。
 */
export function searchTimeoutWithinDeadline(
  requestedMs: number,
  extractionMs: number
): number | null {
  const deadline = deadlineStorage.getStore();
  if (deadline === undefined) return requestedMs;
  const available = deadline - Date.now() - extractionMs;
  return available < MIN_SEARCH_MS ? null : Math.min(requestedMs, available);
}
