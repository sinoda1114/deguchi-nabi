import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { getUserDataStore, type SessionRecord } from "@/lib/store/user-data-store";
import { getUserById } from "@/lib/store/user-repository";
import type { User } from "@/lib/domain/user";

const COOKIE_NAME = "deguchi_nabi_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function createSession(userId: string): Promise<void> {
  const session: SessionRecord = {
    sessionId: randomUUID(),
    userId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
  };
  await getUserDataStore().insertSession(session);

  const store = await cookies();
  store.set(COOKIE_NAME, session.sessionId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
}

export async function getSessionUser(): Promise<User | null> {
  const store = await cookies();
  const sessionId = store.get(COOKIE_NAME)?.value;
  if (!sessionId) return null;

  const session = await getUserDataStore().findSession(sessionId);
  if (!session) return null;
  if (new Date(session.expiresAt).getTime() < Date.now()) return null;

  return getUserById(session.userId);
}

export async function destroySession(): Promise<void> {
  const store = await cookies();
  const sessionId = store.get(COOKIE_NAME)?.value;
  if (sessionId) await getUserDataStore().deleteSession(sessionId);
  store.delete(COOKIE_NAME);
}
