import type { Feedback } from "@/lib/domain/feedback";
import type { FavoriteDestination, FavoriteRoute, SearchHistoryEntry } from "@/lib/domain/user";

/** 会員にひもづく記録の種類と、その1件の型。 */
export interface UserRecords {
  favorites: FavoriteRoute;
  "favorite-destinations": FavoriteDestination;
  history: SearchHistoryEntry;
  feedback: Feedback;
}

export type UserRecordCollection = keyof UserRecords;

const RECORD_ID: { [C in UserRecordCollection]: (record: UserRecords[C]) => string } = {
  favorites: (r) => r.favoriteId,
  "favorite-destinations": (r) => r.favoriteDestinationId,
  history: (r) => r.historyId,
  feedback: (r) => r.feedbackId,
};

export function recordIdOf<C extends UserRecordCollection>(
  collection: C,
  record: UserRecords[C]
): string {
  return RECORD_ID[collection](record);
}
