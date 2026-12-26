import type { FavoriteDestination, SearchHistoryEntry } from "@/lib/domain/user";

/** 履歴は駅 ID しか持たないため、駅のお気に入りとだけ照合する。 */
export function excludeHistoryDuplicatingFavoriteDestinations(
  history: readonly SearchHistoryEntry[],
  favorites: readonly FavoriteDestination[]
): SearchHistoryEntry[] {
  const favoriteStationIds = new Set(
    favorites.filter((f) => f.kind === "station").map((f) => f.station.stationId)
  );
  return history.filter((h) => !favoriteStationIds.has(h.query.destinationStationId));
}
