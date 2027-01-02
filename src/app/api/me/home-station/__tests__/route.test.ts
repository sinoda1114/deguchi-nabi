import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import type { User } from "@/lib/domain/user";
import { openTursoTestDb } from "@/test-support/turso-test-db";

const NISHIYA = `hr_${encodeURIComponent("西谷")}_139.5701_35.4787`;
const NOT_FOUND = `hr_${encodeURIComponent("存在しない")}_139.5701_35.4787`;

const session = vi.hoisted(() => ({ user: null as User | null }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => session.user }));
vi.mock("@/lib/integrations", () => ({
  stationProvider: { getStation: async (id: string) => (id === NISHIYA ? { stationId: id } : null) },
}));

import { createUser, getUserById } from "@/lib/store/user-repository";
import { PATCH } from "../route";

let userId: string;

beforeEach(async () => {
  const db = await openTursoTestDb();
  session.user = await createUser("u@example.com", "password123");
  userId = session.user!.userId;
  return () => {
    db.dispose();
    vi.unstubAllEnvs();
  };
});

async function saveHomeStation(stationId: string) {
  const { status } = await PATCH(
    new NextRequest("http://localhost/api/me/home-station", {
      method: "PATCH",
      body: JSON.stringify({ stationId }),
    })
  );
  return { status, saved: (await getUserById(userId))?.homeStationId };
}

test("駅が見つからなければ 404 を返し、最寄り駅を変えない", async () => {
  expect(await saveHomeStation(NISHIYA)).toEqual({ status: 200, saved: NISHIYA });
  expect(await saveHomeStation(NOT_FOUND)).toEqual({ status: 404, saved: NISHIYA });
});
