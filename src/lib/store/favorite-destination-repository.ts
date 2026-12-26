import { createHash } from "node:crypto";
import type { FavoriteDestination } from "@/lib/domain/user";
import type { FavoriteDestinationInput } from "@/lib/services/place-resolution";
import { getUserDataStore } from "./user-data-store";

const COLLECTION = "favorite-destinations";
// ホーム画面の検索フォームに全件ボタン表示するため、際限なく増えると
// レスポンス・描画コストが膨らむ。ユーザーあたりの上限を設けて防ぐ。
const MAX_FAVORITES_PER_USER = 20;

function isSameTarget(existing: FavoriteDestination, input: FavoriteDestinationInput): boolean {
  if (existing.kind === "station" && input.kind === "station") {
    return existing.station.stationId === input.station.stationId;
  }
  if (existing.kind === "place" && input.kind === "place") {
    return existing.destination.destinationId === input.destination.destinationId;
  }
  return false;
}

/** 同じ人の同じ目的地は同じ ID になる。登録が重なったときに、保存先が重複を弾ける。 */
function favoriteDestinationIdOf(userId: string, input: FavoriteDestinationInput): string {
  const targetId =
    input.kind === "station" ? input.station.stationId : input.destination.destinationId;
  return createHash("sha256").update(JSON.stringify([userId, input.kind, targetId])).digest("hex");
}

export async function listFavoriteDestinations(userId: string): Promise<FavoriteDestination[]> {
  return getUserDataStore().listRecords(COLLECTION, userId);
}

export type AddFavoriteDestinationResult =
  | { ok: true; favoriteDestination: FavoriteDestination }
  | { ok: false; reason: "limit_exceeded" };

/**
 * 同じ駅・施設が既に登録済みなら新規追加せず既存レコードを返す(重複登録防止)。
 * ユーザーあたりの登録上限(MAX_FAVORITES_PER_USER)に達している場合は失敗を返す。
 */
export async function addFavoriteDestination(
  userId: string,
  input: FavoriteDestinationInput
): Promise<AddFavoriteDestinationResult> {
  const findExisting = async () =>
    (await listFavoriteDestinations(userId)).find((f) => isSameTarget(f, input));

  const existing = await findExisting();
  if (existing) return { ok: true, favoriteDestination: existing };

  const base = {
    favoriteDestinationId: favoriteDestinationIdOf(userId, input),
    userId,
    createdAt: new Date().toISOString(),
  };
  const favorite: FavoriteDestination =
    input.kind === "station"
      ? { ...base, kind: "station", station: input.station, label: input.label }
      : { ...base, kind: "place", destination: input.destination, label: input.label };

  const inserted = await getUserDataStore().insertRecordWithinLimit(
    COLLECTION,
    favorite,
    MAX_FAVORITES_PER_USER
  );
  if (inserted) return { ok: true, favoriteDestination: favorite };

  const savedMeanwhile = await findExisting();
  return savedMeanwhile
    ? { ok: true, favoriteDestination: savedMeanwhile }
    : { ok: false, reason: "limit_exceeded" };
}

export async function removeFavoriteDestination(
  userId: string,
  favoriteDestinationId: string
): Promise<void> {
  await getUserDataStore().deleteRecord(COLLECTION, userId, favoriteDestinationId);
}
