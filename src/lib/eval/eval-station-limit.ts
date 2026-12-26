/** 不正な値のまま slice すると、0駅で評価して必ず合格するため、例外にする。 */
export function resolveEvalStationLimit(
  raw: string | undefined,
  datasetLength: number
): number {
  if (raw === undefined) return datasetLength;

  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit <= 0 || limit > datasetLength) {
    throw new Error(
      `EVAL_STATION_LIMITが不正です: "${raw}"(1以上${datasetLength}以下の整数を指定してください)`
    );
  }
  return limit;
}
