import type { FavoriteDestination } from "@/lib/domain/user";
import { parseSearchCandidate, type FavoriteDestinationInput } from "./place-resolution";

const STORAGE_KEY = "deguchi-nabi:local-favorite-destinations";
/** 未ログインユーザーのローカル保存分を表す疑似userId。サーバー側のuserIdとは無関係。 */
export const LOCAL_USER_ID = "local";
// サーバー側(MAX_FAVORITES_PER_USER)と揃え、際限のない蓄積を防ぐ。
const MAX_LOCAL_FAVORITES = 20;

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function isSameTarget(existing: FavoriteDestination, input: FavoriteDestinationInput): boolean {
  if (existing.kind === "station" && input.kind === "station") {
    return existing.station.stationId === input.station.stationId;
  }
  if (existing.kind === "place" && input.kind === "place") {
    return existing.destination.destinationId === input.destination.destinationId;
  }
  return false;
}

/**
 * localStorageはユーザー本人が自由に書き換えられる領域のため、パースが通っても
 * 中身の形が壊れている可能性がある(手動編集・別バージョンの残骸等)。
 * 保存の API と同じ関数で確かめる。API が断るものを残すと、開くたびに送り直してしまう。
 */
function parseFavoriteDestination(value: unknown): FavoriteDestination | null {
  const candidate = parseSearchCandidate(value);
  if (!candidate) return null;
  const { favoriteDestinationId, userId, label, createdAt } = value as Record<string, unknown>;
  if (
    typeof favoriteDestinationId !== "string" ||
    typeof userId !== "string" ||
    typeof label !== "string" ||
    typeof createdAt !== "string"
  ) {
    return null;
  }
  return { favoriteDestinationId, userId, label, createdAt, ...candidate };
}

export function listLocalFavoriteDestinations(): FavoriteDestination[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(parseFavoriteDestination)
      .filter((favorite) => favorite !== null)
      .slice(0, MAX_LOCAL_FAVORITES);
  } catch {
    // 壊れた/古い形式のデータが残っていても致命的にせず空扱いにする
    return [];
  }
}

function saveAll(favorites: FavoriteDestination[]): boolean {
  if (!isBrowser()) return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(favorites));
    return true;
  } catch {
    // 容量超過・プライベートモード制限等。呼び出し元がfalseを見てUIにエラーを出す。
    return false;
  }
}

export type AddLocalFavoriteResult =
  | { ok: true; favoriteDestination: FavoriteDestination }
  | { ok: false; reason: "limit_exceeded" | "storage_error" };

export function addLocalFavoriteDestination(input: FavoriteDestinationInput): AddLocalFavoriteResult {
  const favorites = listLocalFavoriteDestinations();
  const existing = favorites.find((f) => isSameTarget(f, input));
  if (existing) return { ok: true, favoriteDestination: existing };
  if (favorites.length >= MAX_LOCAL_FAVORITES) return { ok: false, reason: "limit_exceeded" };

  const base = {
    favoriteDestinationId: crypto.randomUUID(),
    userId: LOCAL_USER_ID,
    createdAt: new Date().toISOString(),
  };
  const favorite: FavoriteDestination =
    input.kind === "station"
      ? { ...base, kind: "station", station: input.station, label: input.label }
      : { ...base, kind: "place", destination: input.destination, label: input.label };

  if (!saveAll([...favorites, favorite])) {
    return { ok: false, reason: "storage_error" };
  }
  return { ok: true, favoriteDestination: favorite };
}

export function removeLocalFavoriteDestination(favoriteDestinationId: string): void {
  saveAll(listLocalFavoriteDestinations().filter((f) => f.favoriteDestinationId !== favoriteDestinationId));
}

export function clearLocalFavoriteDestinations(): void {
  if (!isBrowser()) return;
  window.localStorage.removeItem(STORAGE_KEY);
}
