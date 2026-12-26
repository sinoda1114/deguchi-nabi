import { randomUUID } from "node:crypto";
import type { Feedback, FeedbackStatus } from "@/lib/domain/feedback";
import { getUserDataStore } from "./user-data-store";

const COLLECTION = "feedback";

export async function listFeedback(status?: FeedbackStatus): Promise<Feedback[]> {
  const all = await getUserDataStore().listRecords(COLLECTION);
  return status ? all.filter((f) => f.status === status) : all;
}

export async function createFeedback(
  input: Omit<Feedback, "feedbackId" | "status" | "createdAt">
): Promise<Feedback> {
  const feedback: Feedback = {
    ...input,
    feedbackId: randomUUID(),
    status: "received",
    createdAt: new Date().toISOString(),
  };
  await getUserDataStore().insertRecord(COLLECTION, feedback);
  return feedback;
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
