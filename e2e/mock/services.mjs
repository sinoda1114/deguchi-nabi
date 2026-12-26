// E2E で使う外部サービスの代わり。Turso (HTTP の /v2/pipeline) と HeartRails (駅の検索) に答える。
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
db.exec(readFileSync("src/lib/store/turso-schema.sql", "utf8"));

const STATIONS = [
  { name: "渋谷", prefecture: "東京都", line: "JR山手線", x: 139.7016, y: 35.658 },
  { name: "横浜", prefecture: "神奈川県", line: "JR東海道本線", x: 139.6222, y: 35.4657 },
];

function toHranaValue(value) {
  if (value === null) return { type: "null" };
  if (typeof value === "number") return { type: "integer", value: String(value) };
  return { type: "text", value };
}

function fromHranaValue({ type, value }) {
  if (type === "null") return null;
  return type === "integer" ? Number(value) : value;
}

function execute({ sql, args = [] }) {
  const statement = db.prepare(sql);
  const values = args.map(fromHranaValue);
  const names = statement.columns().map((column) => column.name);
  if (names.length === 0) {
    const { changes } = statement.run(...values);
    return { cols: [], rows: [], affected_row_count: Number(changes), last_insert_rowid: null };
  }
  return {
    cols: names.map((name) => ({ name, decltype: null })),
    rows: statement.all(...values).map((row) => names.map((name) => toHranaValue(row[name]))),
    affected_row_count: 0,
    last_insert_rowid: null,
  };
}

function answer(request) {
  try {
    if (request.type === "close") return { type: "ok", response: { type: "close" } };
    if (request.type !== "execute") throw new Error(`未対応の要求です: ${request.type}`);
    return { type: "ok", response: { type: "execute", result: execute(request.stmt) } };
  } catch (error) {
    console.error("[mock turso]", error);
    return { type: "error", error: { message: String(error) } };
  }
}

function searchStations(params) {
  const name = params.get("name")?.replace(/駅$/, "");
  const station = name ? STATIONS.filter((s) => s.name.includes(name)) : STATIONS;
  return { response: station.length > 0 ? { station } : { error: "not found" } };
}

createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const url = new URL(req.url, "http://localhost");

  const reply = (status, json) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(json));
  };
  if (url.pathname === "/health") return reply(200, {});
  if (url.pathname === "/v2/pipeline") {
    return reply(200, {
      baton: null,
      base_url: null,
      results: JSON.parse(body).requests.map(answer),
    });
  }
  if (url.pathname === "/heartrails") return reply(200, searchStations(url.searchParams));
  return reply(404, {});
}).listen(Number(process.env.MOCK_PORT), "127.0.0.1");
