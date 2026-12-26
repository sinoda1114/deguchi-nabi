export const LOOKUP_UNAVAILABLE_MESSAGE =
  "駅や施設の情報を取得できませんでした。時間をおいてもう一度お試しください。";

/** 駅や施設の検索先(HeartRails、Google Places)が応答しない、または壊れた応答を返した。0件とは区別する。 */
export class LookupUnavailableError extends Error {
  constructor(service: string, options?: ErrorOptions) {
    super(`${service} から情報を取得できませんでした`, options);
    this.name = "LookupUnavailableError";
  }
}

/** 検索先の障害だけを 503 の理由に変える。ほかの例外は不具合なので投げ直す。 */
export function lookupUnavailableOrThrow(error: unknown): { status: 503; error: string } {
  if (!(error instanceof LookupUnavailableError)) throw error;
  console.error(error.message, error.cause);
  return { status: 503, error: LOOKUP_UNAVAILABLE_MESSAGE };
}
