import { createHash } from "node:crypto";
import type { FavoriteRoute, SavedRouteQuery } from "@/lib/domain/user";
import { getUserDataStore } from "./user-data-store";

const COLLECTION = "favorites";
const MAX_FAVORITES_PER_USER = 100;

/** 同じ人の同じルートは同じ ID になり、保存先が重複を弾く。施設名は label だけに残るので含める。 */
function favoriteIdOf(userId: string, label: string, query: SavedRouteQuery): string {
  const { originStationId, destinationStationId, mode } = query;
  const routeKey = createHash("sha256")
    .update(JSON.stringify([label, originStationId, destinationStationId, mode]))
    .digest("hex");
  return `${userId}_${routeKey}`;
}

export async function listFavorites(userId: string): Promise<FavoriteRoute[]> {
  return getUserDataStore().listRecords(COLLECTION, userId);
}

export type AddFavoriteResult =
  | { ok: true; favorite: FavoriteRoute }
  | { ok: false; reason: "limit_exceeded" };

/** 同じルートが保存済みなら、増やさずに保存済みのものを返す。 */
export async function addFavorite(
  userId: string,
  routeGuideId: string,
  label: string,
  query: SavedRouteQuery
): Promise<AddFavoriteResult> {
  const favorite: FavoriteRoute = {
    favoriteId: favoriteIdOf(userId, label, query),
    userId,
    routeGuideId,
    label,
    query,
    createdAt: new Date().toISOString(),
  };
  const findExisting = async () =>
    (await listFavorites(userId)).find(
      // 以前の保存分は ID がランダムなので、中身で比べる。
      (f) => favoriteIdOf(userId, f.label, f.query) === favorite.favoriteId
    );

  const existing = await findExisting();
  if (existing) return { ok: true, favorite: existing };

  const inserted = await getUserDataStore().insertRecordWithinLimit(
    COLLECTION,
    favorite,
    MAX_FAVORITES_PER_USER
  );
  if (inserted) return { ok: true, favorite };

  const savedMeanwhile = await findExisting();
  return savedMeanwhile
    ? { ok: true, favorite: savedMeanwhile }
    : { ok: false, reason: "limit_exceeded" };
}

export async function removeFavorite(userId: string, favoriteId: string): Promise<void> {
  await getUserDataStore().deleteRecord(COLLECTION, userId, favoriteId);
}
