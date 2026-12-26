import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openTursoTestDb, type TursoTestDb } from "@/test-support/turso-test-db";
import {
  addFavoriteDestination,
  listFavoriteDestinations,
  removeFavoriteDestination,
} from "../favorite-destination-repository";
import { addFavorite, listFavorites, removeFavorite } from "../favorite-repository";
import { createFeedback, listFeedback, updateFeedbackStatus } from "../feedback-repository";
import { addHistoryEntry, listHistory, removeHistoryEntry } from "../history-repository";
import { createUser, getUserById, setHomeStation, verifyUser } from "../user-repository";

const localCollections = vi.hoisted(() => ({ current: {} as Record<string, unknown[]> }));

vi.mock("@/lib/store/json-file-store", () => ({
  readCollection: (name: string) => localCollections.current[name] ?? [],
  writeCollection: (name: string, items: unknown[]) => {
    localCollections.current[name] = items;
  },
}));

const QUERY = { originStationId: "a", destinationStationId: "b", mode: "easy" };

function historyEntry(userId: string, destinationLabel: string) {
  return {
    userId,
    routeGuideId: "route",
    originLabel: "出発",
    destinationLabel,
    mode: "easy",
    query: QUERY,
  };
}

function stationInput(stationId: string) {
  return {
    kind: "station" as const,
    station: {
      stationId,
      stationName: stationId,
      operator: "JR",
      lines: [],
      prefecture: "東京都",
      latitude: 35,
      longitude: 139,
    },
    label: stationId,
  };
}

const REPORT = {
  userId: "user_1",
  routeGuideId: "route",
  category: "wrong_gate" as const,
  targetEntity: "改札",
  reportedValue: null,
  suggestedValue: "東改札",
  comment: null,
};

async function saveRoute(userId: string, label: string) {
  const result = await addFavorite(userId, "route", label, QUERY);
  if (!result.ok) throw new Error(result.reason);
  return result.favorite;
}

describe.each(["Turso", "ローカルJSON"])("会員データの保存(%s)", (backend) => {
  let testDb: TursoTestDb | null = null;

  beforeEach(async () => {
    localCollections.current = {};
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("TURSO_DATABASE_URL", "");
    vi.stubEnv("TURSO_AUTH_TOKEN", "");
    if (backend === "Turso") testDb = await openTursoTestDb();
  });

  afterEach(() => {
    testDb?.dispose();
    testDb = null;
    vi.unstubAllEnvs();
  });

  test("同じメールアドレスを同時に登録しても1人だけが成功する", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => createUser("u@example.com", "password123"))
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  test("最寄り駅を保存でき、存在しない会員には何も起きない", async () => {
    const user = await createUser("u@example.com", "password123");
    await setHomeStation(user!.userId, "hr_x");

    expect((await getUserById(user!.userId))?.homeStationId).toBe("hr_x");
    expect(await setHomeStation("missing", "hr_x")).toBeNull();
  });

  test("保存したルートは登録順に並び、他人の分は見えず消せない", async () => {
    const first = await saveRoute("user_1", "1件目");
    const second = await saveRoute("user_1", "2件目");
    await addFavorite("user_2", "route", "他人", QUERY);

    await removeFavorite("user_2", first.favoriteId);
    expect(await listFavorites("user_1")).toEqual([first, second]);

    await removeFavorite("user_1", first.favoriteId);
    expect(await listFavorites("user_1")).toEqual([second]);
    expect(await listFavorites("user_2")).toHaveLength(1);
  });

  test("同じルートを何度保存しても1件で、別の人や別の施設の分は別に残る", async () => {
    const saved = await Promise.all(
      Array.from({ length: 5 }, () => saveRoute("user_1", "駅 → 施設A"))
    );
    await saveRoute("user_1", "駅 → 施設B");
    await saveRoute("user_2", "駅 → 施設A");

    expect(new Set(saved.map((f) => f.favoriteId)).size).toBe(1);
    expect((await listFavorites("user_1")).map((f) => f.label).sort()).toEqual([
      "駅 → 施設A",
      "駅 → 施設B",
    ]);
    expect(await listFavorites("user_2")).toHaveLength(1);
  });

  test("保存できるルートは1人100件まで、報告は1人200件まで", async () => {
    for (let i = 0; i < 100; i++) await saveRoute("user_1", `ルート${i}`);
    expect(await addFavorite("user_1", "route", "超過", QUERY)).toEqual({
      ok: false,
      reason: "limit_exceeded",
    });

    for (let i = 0; i < 200; i++) await createFeedback(REPORT);
    expect(await createFeedback(REPORT)).toBeNull();
    expect(await createFeedback({ ...REPORT, userId: "user_2" })).not.toBeNull();
  });

  test("履歴は新しい順に最新50件だけ残り、他人の履歴は減らない", async () => {
    await addHistoryEntry(historyEntry("user_2", "他人"));
    for (let i = 1; i <= 52; i++) await addHistoryEntry(historyEntry("user_1", `駅${i}`));

    const history = await listHistory("user_1");
    expect(history.map((h) => h.destinationLabel)).toEqual(
      Array.from({ length: 50 }, (_, i) => `駅${52 - i}`)
    );
    expect(await listHistory("user_2")).toHaveLength(1);

    await removeHistoryEntry("user_1", history[0].historyId);
    expect((await listHistory("user_1"))[0].destinationLabel).toBe("駅51");
  });

  test("報告の状態を変えると、その1件だけが変わる", async () => {
    const target = (await createFeedback(REPORT))!;
    const other = await createFeedback({ ...REPORT, userId: "user_2" });

    expect(await updateFeedbackStatus(target.feedbackId, "verified")).toEqual({
      ...target,
      status: "verified",
    });
    expect(await listFeedback("verified")).toHaveLength(1);
    expect(await listFeedback("received")).toEqual([other]);
    expect(await updateFeedbackStatus("missing", "verified")).toBeNull();
  });

  test("同じ目的地を同時に登録しても1件だけ残り、どちらにも同じ登録を返す", async () => {
    const results = await Promise.all([
      addFavoriteDestination("user_1", stationInput("yokohama")),
      addFavoriteDestination("user_1", stationInput("yokohama")),
    ]);
    await addFavoriteDestination("user_2", stationInput("yokohama"));

    const saved = await listFavoriteDestinations("user_1");
    expect(saved).toHaveLength(1);
    expect(results).toEqual(Array(2).fill({ ok: true, favoriteDestination: saved[0] }));
    expect(await listFavoriteDestinations("user_2")).toHaveLength(1);
  });

  test("目的地の登録が重なっても20件を超えず、登録済みの目的地は上限でも返す", async () => {
    for (let i = 1; i <= 19; i++) await addFavoriteDestination("user_1", stationInput(`駅${i}`));
    const results = await Promise.all([
      addFavoriteDestination("user_1", stationInput("駅20")),
      addFavoriteDestination("user_1", stationInput("駅21")),
    ]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results).toContainEqual({ ok: false, reason: "limit_exceeded" });
    const saved = await listFavoriteDestinations("user_1");
    expect(saved).toHaveLength(20);
    expect(await addFavoriteDestination("user_1", stationInput("駅1"))).toEqual({
      ok: true,
      favoriteDestination: saved[0],
    });
  });

  test("消した目的地をもう一度登録できる", async () => {
    const first = await addFavoriteDestination("user_1", stationInput("yokohama"));
    if (!first.ok) throw new Error("登録できない");
    await removeFavoriteDestination("user_1", first.favoriteDestination.favoriteDestinationId);
    expect((await addFavoriteDestination("user_1", stationInput("yokohama"))).ok).toBe(true);
    expect(await listFavoriteDestinations("user_1")).toHaveLength(1);
  });
});

describe("Turso に移る前の版が書いたローカルJSON", () => {
  beforeEach(() => {
    localCollections.current = {};
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("TURSO_DATABASE_URL", "");
    vi.stubEnv("TURSO_AUTH_TOKEN", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("新しい順に並んだ履歴50件に追加すると、最も古い1件が消える", async () => {
    localCollections.current.history = Array.from({ length: 50 }, (_, i) => ({
      ...historyEntry("user_1", `駅${50 - i}`),
      historyId: `h${50 - i}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 50 - i)).toISOString(),
    }));

    await addHistoryEntry(historyEntry("user_1", "駅51"));

    expect((await listHistory("user_1")).map((h) => h.destinationLabel)).toEqual(
      Array.from({ length: 50 }, (_, i) => `駅${51 - i}`)
    );
  });

  test("大文字を含むメールアドレスの会員がログインでき、同じアドレスでは登録できない", async () => {
    const created = await createUser("user@example.com", "password123");
    localCollections.current.users = (localCollections.current.users as { email: string }[]).map(
      (u) => ({ ...u, email: "User@Example.com" })
    );

    expect((await verifyUser("user@example.com", "password123"))?.userId).toBe(created!.userId);
    expect(await createUser("user@example.com", "password123")).toBeNull();
  });
});
