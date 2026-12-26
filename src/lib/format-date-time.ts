/** サーバーは UTC で動くため、日本時間を指定して表示する。 */
export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" });
}
