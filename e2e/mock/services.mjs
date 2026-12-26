// E2E で使う外部サービスの代わり。Turso (HTTP の /v2/pipeline)、HeartRails (駅の検索)、
// Gemini (経路の検索)、Turnstile (トークンの確認) に答える。
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
db.exec(readFileSync("src/lib/store/turso-schema.sql", "utf8"));

const STATIONS = [
  { name: "渋谷", prefecture: "東京都", line: "JR山手線", x: 139.7016, y: 35.658 },
  { name: "横浜", prefecture: "神奈川県", line: "JR東海道本線", x: 139.6222, y: 35.4657 },
];

// Gemini は、検索で得た本文と、本文から抜き出した項目の2回に分けて答える
const ROUTE_TEXT =
  "渋谷駅からJR湘南新宿ラインで横浜駅まで約25分、乗換なし。3号車の前方のドアが階段に近い。中央南改札を出て南口へ。";
const ROUTE_FIELDS = {
  lines: ["JR湘南新宿ライン"],
  transferCount: 0,
  transferStations: [],
  estimatedMinutes: 25,
  boardingCarNumber: 3,
  boardingDoorPosition: "前方",
  boardingReason: "階段に近い",
  boardingConfidence: "medium",
  facilityCandidates: [{ gateName: "中央南改札", exitName: "南口", confidence: "medium" }],
};

function answerGemini(body) {
  const { generationConfig } = JSON.parse(body);
  const candidate = generationConfig?.responseSchema
    ? { content: { parts: [{ text: JSON.stringify(ROUTE_FIELDS) }] } }
    : {
        content: { parts: [{ text: ROUTE_TEXT }] },
        groundingMetadata: { webSearchQueries: ["渋谷駅 横浜駅 改札 出口"] },
      };
  return { candidates: [{ ...candidate, finishReason: "STOP" }] };
}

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
  if (url.pathname === "/gemini") return reply(200, answerGemini(body));
  if (url.pathname === "/turnstile") return reply(200, { success: true });
  return reply(404, {});
}).listen(Number(process.env.MOCK_PORT), "127.0.0.1");
