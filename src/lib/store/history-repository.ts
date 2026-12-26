import { randomUUID } from "node:crypto";
import type { SearchHistoryEntry } from "@/lib/domain/user";
import { getUserDataStore } from "./user-data-store";

const COLLECTION = "history";
const MAX_ENTRIES_PER_USER = 50;

/** 新しい順に返す。 */
export async function listHistory(userId: string): Promise<SearchHistoryEntry[]> {
  return (await getUserDataStore().listRecords(COLLECTION, userId)).reverse();
}

export async function addHistoryEntry(
  entry: Omit<SearchHistoryEntry, "historyId" | "createdAt">
): Promise<SearchHistoryEntry> {
  const created: SearchHistoryEntry = {
    ...entry,
    historyId: randomUUID(),
    createdAt: new Date().toISOString(),
  };
  await getUserDataStore().insertRecord(COLLECTION, created, { keepLatest: MAX_ENTRIES_PER_USER });
  return created;
}

export async function removeHistoryEntry(userId: string, historyId: string): Promise<void> {
  await getUserDataStore().deleteRecord(COLLECTION, userId, historyId);
}
