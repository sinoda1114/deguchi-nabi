import type { RouteMode } from "@/lib/domain/route";
import { decodeHeartRailsStationId } from "@/lib/integrations/station-provider/heartrails";
import type { DestinationRequest, OriginRequest } from "./route-search-orchestrator";

/**
 * 経路検索の入力。/routes/result の URL・/api/routes/search の body・結果パスの
 * 署名対象がすべてこの形を共有する。駅 ID は復号でき、駅名が上限内に収まるものだけが
 * ここまで来る(駅名はそのまま Gemini のプロンプトへ入るため)。
 */
export interface RouteSearchQuery {
  origin: OriginRequest;
  destination: DestinationRequest;
  mode: RouteMode;
}

export interface RawRouteSearchParams {
  originType?: unknown;
  originStationId?: unknown;
  destinationType?: unknown;
  destinationId?: unknown;
  mode?: unknown;
}

export type RouteSearchQueryParse =
  | { ok: true; query: RouteSearchQuery }
  | { ok: false; error: string };

const VALID_MODES: readonly RouteMode[] = ["fastest", "easy", "accessible"];
// Google Places の place ID は英数字・ハイフン・アンダースコアのみ。
const PLACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,256}$/;

/**
 * 経路 ID は出発駅と到着駅の ID (それぞれ最大 600 文字) をつないで作る。
 * 駅名は URL エンコードされ、日本語1文字が9文字になる。
 */
export const ROUTE_GUIDE_ID_MAX_LENGTH = 1300;

export function isRouteMode(value: unknown): value is RouteMode {
  return VALID_MODES.some((mode) => mode === value);
}

export function isValidStationId(value: unknown): value is string {
  return typeof value === "string" && decodeHeartRailsStationId(value) !== null;
}

export function isValidPlaceId(value: unknown): value is string {
  return typeof value === "string" && PLACE_ID_PATTERN.test(value);
}

function parseOrigin(raw: RawRouteSearchParams): OriginRequest | null {
  if (raw.originType === "home_station") return { type: "home_station" };
  return isValidStationId(raw.originStationId)
    ? { type: "station", stationId: raw.originStationId }
    : null;
}

function parseDestination(raw: RawRouteSearchParams): DestinationRequest | null {
  const id = raw.destinationId;
  if (raw.destinationType === "station") {
    return isValidStationId(id) ? { type: "station", stationId: id } : null;
  }
  if (raw.destinationType === "place") {
    return isValidPlaceId(id) ? { type: "place", placeId: id } : null;
  }
  return null;
}

export function parseRouteSearchQuery(raw: RawRouteSearchParams): RouteSearchQueryParse {
  const origin = parseOrigin(raw);
  if (!origin) return { ok: false, error: "出発地を特定できません" };
  const destination = parseDestination(raw);
  if (!destination) return { ok: false, error: "目的地を特定できません" };
  const mode = isRouteMode(raw.mode) ? raw.mode : "easy";
  return { ok: true, query: { origin, destination, mode } };
}

/** /routes/result の URL と結果パスの署名対象に使う、順序固定のクエリ文字列。 */
export function routeSearchQueryToParams(query: RouteSearchQuery): URLSearchParams {
  const params = new URLSearchParams();
  params.set("originType", query.origin.type);
  if (query.origin.type === "station") params.set("originStationId", query.origin.stationId);
  params.set("destinationType", query.destination.type);
  params.set(
    "destinationId",
    query.destination.type === "station" ? query.destination.stationId : query.destination.placeId
  );
  params.set("mode", query.mode);
  return params;
}
