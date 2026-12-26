import type { FavoriteDestination } from "@/lib/domain/user";

export function sortFavoriteDestinationsByRecency(
  favorites: readonly FavoriteDestination[]
): FavoriteDestination[] {
  return [...favorites].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
