import { randomUUID } from "node:crypto";
import type { FavoriteRoute, SavedRouteQuery } from "@/lib/domain/user";
import { getUserDataStore } from "./user-data-store";

const COLLECTION = "favorites";

export async function listFavorites(userId: string): Promise<FavoriteRoute[]> {
  return getUserDataStore().listRecords(COLLECTION, userId);
}

export async function addFavorite(
  userId: string,
  routeGuideId: string,
  label: string,
  query: SavedRouteQuery
): Promise<FavoriteRoute> {
  const favorite: FavoriteRoute = {
    favoriteId: randomUUID(),
    userId,
    routeGuideId,
    label,
    query,
    createdAt: new Date().toISOString(),
  };
  await getUserDataStore().insertRecord(COLLECTION, favorite);
  return favorite;
}

export async function removeFavorite(userId: string, favoriteId: string): Promise<void> {
  await getUserDataStore().deleteRecord(COLLECTION, userId, favoriteId);
}
