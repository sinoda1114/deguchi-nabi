import type { Station } from "@/lib/domain/station";
import { LookupUnavailableError } from "@/lib/integrations/lookup-unavailable-error";

const HEARTRAILS_URL = "https://express.heartrails.com/api/json";
const REQUEST_TIMEOUT_MS = 5000;
// stationId に埋め込まれた駅名はそのまま Gemini のプロンプトへ入るため、
// HeartRails 応答の検証と stationId の復号で同じ上限を使う(実在の駅名は 20 字に満たない)。
const MAX_NAME_LENGTH = 40;
// 復号前の stationId 全体の上限。駅名 40 字をパーセントエンコードしても収まり、
// 巨大な入力を正規表現へ通さないための値。
const MAX_STATION_ID_LENGTH = 600;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
const MAX_LINE_NAME_LENGTH = 50;
const MAX_QUERY_LENGTH = 50;
const HR_ID_PREFIX = "hr_";

interface HeartRailsEntry {
  name: string;
  prefecture: string;
  line: string;
  x: number;
  y: number;
}

interface HeartRailsResponse {
  response?: { station?: unknown[]; error?: unknown };
}

function isValidEntry(e: unknown): e is HeartRailsEntry {
  if (typeof e !== "object" || e === null) return false;
  const c = e as Record<string, unknown>;
  return (
    typeof c.name === "string" &&
    c.name.trim().length > 0 &&
    c.name.length <= MAX_NAME_LENGTH &&
    typeof c.prefecture === "string" &&
    c.prefecture.length > 0 &&
    typeof c.line === "string" &&
    c.line.trim().length > 0 &&
    c.line.length <= MAX_LINE_NAME_LENGTH &&
    typeof c.x === "number" &&
    Number.isFinite(c.x) &&
    typeof c.y === "number" &&
    Number.isFinite(c.y)
  );
}

function stationIdFor(name: string, x: number, y: number): string {
  return `${HR_ID_PREFIX}${encodeURIComponent(name)}_${x.toFixed(4)}_${y.toFixed(4)}`;
}

/**
 * `hr_<駅名>_<経度>_<緯度>` 形式のstationIdから、駅名・座標のみを復元する。
 * nearestStations呼び出し時に書き出すJSONキャッシュ(路線名等の付加情報を含む)
 * が読み取り専用ファイルシステム等で失われても、stationId自体に必要最小限の
 * 情報が埋め込まれているため、getStationは常に解決できる(cacheは
 * 路線名等の充実化のためだけの最適化に留まる)。
 */
export function decodeHeartRailsStationId(stationId: string): Station | null {
  if (stationId.length > MAX_STATION_ID_LENGTH) return null;
  if (!stationId.startsWith(HR_ID_PREFIX)) return null;
  const rest = stationId.slice(HR_ID_PREFIX.length);
  const match = rest.match(/^(.+)_(-?\d+\.\d{4})_(-?\d+\.\d{4})$/);
  if (!match) return null;

  const [, encodedName, xStr, yStr] = match;
  const x = Number(xStr);
  const y = Number(yStr);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  let decodedName: string;
  try {
    decodedName = decodeURIComponent(encodedName);
  } catch {
    return null;
  }
  const name = decodedName.trim();
  if (name.length === 0 || name.length > MAX_NAME_LENGTH || CONTROL_CHARACTERS.test(name)) {
    return null;
  }

  return {
    stationId,
    stationName: name.endsWith("駅") ? name : `${name}駅`,
    operator: "",
    lines: [],
    prefecture: "",
    latitude: y,
    longitude: x,
  };
}

async function fetchEntries(url: string): Promise<HeartRailsEntry[]> {
  let data: HeartRailsResponse | null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as HeartRailsResponse | null;
  } catch (error) {
    throw new LookupUnavailableError("HeartRails", { cause: error });
  }

  const response = data?.response;
  // 該当駅がないとき、HeartRails は station の代わりに error を返す。
  if (typeof response?.error === "string") return [];
  const stations = response?.station;
  if (!Array.isArray(stations)) throw new LookupUnavailableError("HeartRails");

  const valid = stations.filter(isValidEntry);
  if (valid.length === 0 && stations.length > 0) throw new LookupUnavailableError("HeartRails");
  return valid;
}

/**
 * HeartRails Express API のレスポンスを Station[] に変換する共通処理。
 * 1駅につき乗り入れ路線ごとに1エントリが返るため、駅名+座標で
 * グルーピングしてStation[]に変換する。事業者名(operator)はこのAPIから
 * 取得できないため空文字にする(誤った情報を作らない)。
 *
 * 該当駅がないときは空配列を返す。個人運営サービスで可用性の保証が無いため、
 * 応答がない・壊れているときは LookupUnavailableError を投げて0件と区別する。
 */
async function fetchAndTransformStations(url: string): Promise<Station[]> {
  const entries = await fetchEntries(url);

  const grouped = new Map<
    string,
    { name: string; prefecture: string; x: number; y: number; lines: Set<string> }
  >();
  for (const e of entries) {
    const key = `${e.name}_${e.x}_${e.y}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.lines.add(e.line);
    } else {
      grouped.set(key, {
        name: e.name,
        prefecture: e.prefecture,
        x: e.x,
        y: e.y,
        lines: new Set([e.line]),
      });
    }
  }

  // 大きい駅は出入口ごとに座標クラスタが分かれて複数エントリになる。
  // fixture既存駅への付け替えで同一stationIdになるケースがあるため、
  // 最終的なstationId単位でさらに統合する(距離順で最初に現れたものの
  // 座標を採用し、路線は和集合にする)。
  const merged = new Map<string, Station>();
  for (const g of grouped.values()) {
    const stationId = stationIdFor(g.name, g.x, g.y);
    const existing = merged.get(stationId);
    if (existing) {
      existing.lines = Array.from(new Set([...existing.lines, ...g.lines]));
    } else {
      merged.set(stationId, {
        stationId,
        stationName: g.name.endsWith("駅") ? g.name : `${g.name}駅`,
        operator: "",
        lines: Array.from(g.lines),
        prefecture: g.prefecture,
        latitude: g.y,
        longitude: g.x,
      });
    }
  }

  return Array.from(merged.values());
}

/**
 * HeartRails Express API(https://express.heartrails.com/api.html、無料・
 * クレジット表記必須)で緯度経度から最寄り駅をオンデマンドに取得する。
 * 全国駅マスタを事前にダウンロード・自前DB化しない方針のため、
 * リクエストの都度この無料APIに問い合わせる。
 */
export async function fetchNearestStationsFromHeartRails(
  latitude: number,
  longitude: number
): Promise<Station[]> {
  return fetchAndTransformStations(
    `${HEARTRAILS_URL}?method=getStations&x=${longitude}&y=${latitude}`
  );
}

/**
 * HeartRails Express API の name パラメータ(部分一致)で駅名から検索する。
 * fixture(西谷・渋谷・新宿)以外の駅を手入力で検索できるようにするために使う
 * (searchStations はこれまでfixture収録駅しか見つけられなかった)。
 */
export async function searchStationsFromHeartRails(query: string): Promise<Station[]> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > MAX_QUERY_LENGTH) return [];
  return fetchAndTransformStations(
    `${HEARTRAILS_URL}?method=getStations&name=${encodeURIComponent(trimmed)}`
  );
}
