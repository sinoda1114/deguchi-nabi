import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient, type Client } from "@libsql/client";
import { vi } from "vitest";

export interface TursoTestDb {
  client: Client;
  dispose(): void;
}

/** 一時ファイルの SQLite を Turso の代わりに差し込む。外部には接続しない。 */
export async function openTursoTestDb({ schemaApplied = true } = {}): Promise<TursoTestDb> {
  const dir = mkdtempSync(join(tmpdir(), "turso-test-"));
  const client = createClient({ url: `file:${join(dir, "test.db")}` });
  if (schemaApplied) {
    await client.executeMultiple(readFileSync("src/lib/store/turso-schema.sql", "utf-8"));
  }
  vi.stubEnv("TURSO_DATABASE_URL", "libsql://test.invalid");
  vi.stubEnv("TURSO_AUTH_TOKEN", "test");
  globalThis.__tursoClient = client;
  return {
    client,
    dispose() {
      client.close();
      globalThis.__tursoClient = undefined;
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
