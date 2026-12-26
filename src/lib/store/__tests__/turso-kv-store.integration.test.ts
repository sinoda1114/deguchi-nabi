import { afterAll, describe, expect, test } from "vitest";
import { TursoKvStore } from "../turso-kv-store";
import { getTursoClient } from "../turso-client";

/**
 * TursoKvStore の結合テスト。実 Turso DB が必要なため env-gate する
 * (destination-hint-verification.test.ts と同じ多層防御)。
 *
 * 通常の `npm test` / CI では常に skip される。
 * 手動実行(実DBが要る。値はこのファイルに書かない):
 *   RUN_TURSO_INTEGRATION=1 \
 *   TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... \
 *   npx vitest run src/lib/store/__tests__/turso-kv-store.integration.test.ts
 *
 * 事前に turso-schema.sql を適用しておくこと(kv_cache テーブルが必要)。
 * テストは専用 collection(タイムスタンプ付き)を使い、終了時に自分の
 * データだけを掃除する。
 */

const shouldRun =
  process.env.RUN_TURSO_INTEGRATION === "1" &&
  Boolean(process.env.TURSO_DATABASE_URL) &&
  Boolean(process.env.TURSO_AUTH_TOKEN) &&
  !process.env.CI;

const COLLECTION = `__it_kv_${Date.now()}`;

describe.runIf(shouldRun)("TursoKvStore 結合テスト(実DB・手動実行専用)", () => {
  const store = new TursoKvStore();

  afterAll(async () => {
    await getTursoClient().execute("DELETE FROM kv_cache WHERE collection = ?", [COLLECTION]);
  });

  test("set → get → 上書きの一連が実DBで往復する", async () => {
    await store.set(COLLECTION, "st_1:north", { text: "北改札" }, { ttlDays: 30 });
    await store.set(COLLECTION, "st_1:south", { text: "南改札" }, { ttlDays: null });

    const got = await store.get<{ text: string }>(COLLECTION, "st_1:north");
    expect(got?.value).toEqual({ text: "北改札" });
    expect(got?.verifiedAt).toBeTruthy();
    expect(got?.expiresAt).toBeTruthy();

    const gotNoTtl = await store.get<{ text: string }>(COLLECTION, "st_1:south");
    expect(gotNoTtl?.expiresAt).toBeNull();

    await store.set(COLLECTION, "st_1:north", { text: "北口" }, { ttlDays: 30 });
    const updated = await store.get<{ text: string }>(COLLECTION, "st_1:north");
    expect(updated?.value).toEqual({ text: "北口" });
  });

  test("getTursoClient はシングルトンを返す", () => {
    expect(getTursoClient()).toBe(getTursoClient());
  });
});
