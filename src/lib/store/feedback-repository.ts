import { randomUUID } from "node:crypto";
import type { Feedback, FeedbackStatus } from "@/lib/domain/feedback";
import { getUserDataStore } from "./user-data-store";

const COLLECTION = "feedback";
const MAX_FEEDBACK_PER_USER = 200;

export async function listFeedback(status?: FeedbackStatus): Promise<Feedback[]> {
  const all = await getUserDataStore().listRecords(COLLECTION);
  return status ? all.filter((f) => f.status === status) : all;
}

/** 1人あたりの上限に達していれば、保存せずに null を返す。 */
export async function createFeedback(
  input: Omit<Feedback, "feedbackId" | "status" | "createdAt">
): Promise<Feedback | null> {
  const feedback: Feedback = {
    ...input,
    feedbackId: randomUUID(),
    status: "received",
    createdAt: new Date().toISOString(),
  };
  const inserted = await getUserDataStore().insertRecordWithinLimit(
    COLLECTION,
    feedback,
    MAX_FEEDBACK_PER_USER
  );
  return inserted ? feedback : null;
}

export async function updateFeedbackStatus(
  feedbackId: string,
  status: FeedbackStatus
): Promise<Feedback | null> {
  const store = getUserDataStore();
  const existing = (await store.listRecords(COLLECTION)).find((f) => f.feedbackId === feedbackId);
  if (!existing) return null;
  const updated: Feedback = { ...existing, status };
  await store.replaceRecord(COLLECTION, updated);
  return updated;
}
