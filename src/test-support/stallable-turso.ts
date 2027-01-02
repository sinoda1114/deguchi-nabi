import { readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";

export interface StallableTurso {
  /** これ以降に届いた要求には、接続を開いたまま応答しない。 */
  stall(): void;
  recover(): void;
  unansweredCount(): number;
  dispose(): Promise<void>;
}

interface HranaValue {
  type: string;
  value?: string;
}
interface HranaRequest {
  type: string;
  stmt: { sql: string; args?: HranaValue[] };
}

function toHranaValue(value: unknown): HranaValue {
  if (value === null) return { type: "null" };
  if (typeof value === "number") return { type: "integer", value: String(value) };
  return { type: "text", value: String(value) };
}

function fromHranaValue({ type, value = "" }: HranaValue): string | number | null {
  if (type === "null") return null;
  return type === "integer" ? Number(value) : value;
}

function answer(db: DatabaseSync, { type, stmt }: HranaRequest) {
  if (type === "close") return { type: "ok", response: { type } };
  const statement = db.prepare(stmt.sql);
  const args = (stmt.args ?? []).map(fromHranaValue);
  const names = statement.columns().map((column) => column.name);
  const rows = names.length > 0 ? statement.all(...args) : [];
  const changes = names.length > 0 ? 0 : Number(statement.run(...args).changes);
  const result = {
    cols: names.map((name) => ({ name, decltype: null })),
    rows: rows.map((row) => names.map((name) => toHranaValue(row[name]))),
    affected_row_count: changes,
    last_insert_rowid: null,
  };
  return { type: "ok", response: { type, result } };
}

/**
 * Turso と同じ HTTP の形で答える手元のサーバー。本物の @libsql/client/web をつなぎ、
 * 通信の打ち切りと同時接続の枠まで本番と同じ動きにする。外部には接続しない。
 */
export async function openStallableTurso(): Promise<StallableTurso> {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("src/lib/store/turso-schema.sql", "utf-8"));
  const unanswered: ServerResponse[] = [];
  let stalled = false;

  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (stalled) {
      unanswered.push(res);
      return;
    }
    const { requests } = JSON.parse(body) as { requests: HranaRequest[] };
    const results = requests.map((request) => answer(db, request));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ baton: null, base_url: null, results }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  vi.stubEnv("TURSO_DATABASE_URL", `http://127.0.0.1:${port}`);
  vi.stubEnv("TURSO_AUTH_TOKEN", "test");
  globalThis.__tursoClient = undefined;

  return {
    stall: () => {
      stalled = true;
    },
    recover: () => {
      stalled = false;
    },
    unansweredCount: () => unanswered.length,
    dispose: async () => {
      globalThis.__tursoClient = undefined;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
    },
  };
}
