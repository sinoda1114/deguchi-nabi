import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { addFavorite, listFavorites, removeFavorite } from "../favorite-repository";
import { createFeedback, listFeedback, updateFeedbackStatus } from "../feedback-repository";
import { addHistoryEntry, listHistory, removeHistoryEntry } from "../history-repository";
import { createUser, getUserById, setHomeStation } from "../user-repository";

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

const REPORT = {
  userId: "user_1",
  routeGuideId: "route",
  category: "wrong_gate" as const,
  targetEntity: "改札",
  reportedValue: null,
  suggestedValue: "東改札",
  comment: null,
};

describe.each(["Turso", "ローカルJSON"])("会員データの保存(%s)", (backend) => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "user-data-"));
    localCollections.current = {};
    vi.stubEnv("VERCEL_ENV", "");
    const env = backend === "Turso" ? "test" : "";
    vi.stubEnv("TURSO_DATABASE_URL", env);
    vi.stubEnv("TURSO_AUTH_TOKEN", env);
    if (backend === "Turso") {
      const client = createClient({ url: `file:${join(tempDir, "test.db")}` });
      await client.executeMultiple(readFileSync("src/lib/store/turso-schema.sql", "utf-8"));
      globalThis.__tursoClient = client;
    }
  });

  afterEach(() => {
    globalThis.__tursoClient?.close();
    globalThis.__tursoClient = undefined;
    vi.unstubAllEnvs();
    rmSync(tempDir, { recursive: true, force: true });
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
    const first = await addFavorite("user_1", "route", "1件目", QUERY);
    const second = await addFavorite("user_1", "route", "2件目", QUERY);
    await addFavorite("user_2", "route", "他人", QUERY);

    await removeFavorite("user_2", first.favoriteId);
    expect(await listFavorites("user_1")).toEqual([first, second]);

    await removeFavorite("user_1", first.favoriteId);
    expect(await listFavorites("user_1")).toEqual([second]);
    expect(await listFavorites("user_2")).toHaveLength(1);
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
    const target = await createFeedback(REPORT);
    const other = await createFeedback({ ...REPORT, userId: "user_2" });

    expect(await updateFeedbackStatus(target.feedbackId, "verified")).toEqual({
      ...target,
      status: "verified",
    });
    expect(await listFeedback("verified")).toHaveLength(1);
    expect(await listFeedback("received")).toEqual([other]);
    expect(await updateFeedbackStatus("missing", "verified")).toBeNull();
  });
});
