import type { RouteMode } from "@/lib/domain/route";
import type { SavedRouteQuery } from "@/lib/domain/user";
import { isRouteMode, routeSearchQueryToParams } from "./route-search-query";

/**
 * 保存したルートや履歴を開く URL。駅 ID は URL エンコードした駅名を含むため、そのまま
 * つなぐと復号されて別の ID になる。
 */
export function buildSavedRouteUrl(query: SavedRouteQuery): string {
  const params = routeSearchQueryToParams({
    origin: { type: "station", stationId: query.originStationId },
    destination: { type: "station", stationId: query.destinationStationId },
    mode: isRouteMode(query.mode) ? query.mode : "easy",
  });
  return `/routes/result?${params}`;
}

/**
 * 結果画面(/routes/result)の出発駅・到着駅を入れ替えた「帰りのルート」URLを組み立てる。
 *
 * destinationStationId は施設(place)が目的地だった場合でも、既にその施設の最寄り駅として
 * 解決済みの駅IDが渡される想定(呼び出し元の page.tsx で resolveOriginDestination 済み)。
 * そのため帰りは常に station→station の経路として組み立てて問題ない
 * (施設からは出発できないため)。
 */
export function buildReturnRouteUrl(
  originStationId: string,
  destinationStationId: string,
  mode: RouteMode
): string {
  return buildSavedRouteUrl({
    originStationId: destinationStationId,
    destinationStationId: originStationId,
    mode,
  });
}
