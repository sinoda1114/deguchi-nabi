import type { Coordinates, Destination, Station } from "@/lib/domain/station";
import type { FavoriteDestination } from "@/lib/domain/user";
import type { StationProviderPort } from "@/lib/integrations/station-provider/StationProviderPort";
import { lookupUnavailableOrThrow } from "@/lib/integrations/lookup-unavailable-error";
import type { PlaceProviderPort } from "@/lib/integrations/place-provider/PlaceProviderPort";
import { isValidPlaceId, isValidStationId } from "./route-search-query";

export type SearchCandidate =
  | { kind: "station"; station: Station }
  | { kind: "place"; destination: Destination };

export type DestinationSearchResult =
  | { ok: true; candidates: SearchCandidate[]; notice?: string }
  | { ok: false; status: 503; error: string };

export interface PlaceResolutionDeps {
  stationProvider: StationProviderPort;
  placeProvider: PlaceProviderPort;
}

const MIN_LATITUDE = -90;
const MAX_LATITUDE = 90;
const MIN_LONGITUDE = -180;
const MAX_LONGITUDE = 180;

function isLatitude(value: unknown): value is number {
  return typeof value === "number" && value >= MIN_LATITUDE && value <= MAX_LATITUDE;
}

function isLongitude(value: unknown): value is number {
  return typeof value === "number" && value >= MIN_LONGITUDE && value <= MAX_LONGITUDE;
}

/** `Number(null)` は 0 になるため、欠落と空文字は変換前に弾く。 */
export function parseCoordinatesParam(
  lat: string | null,
  lng: string | null
): Coordinates | null {
  if (!lat || !lng) return null;
  const parsedLat = Number(lat);
  const parsedLng = Number(lng);
  return isLatitude(parsedLat) && isLongitude(parsedLng) ? { lat: parsedLat, lng: parsedLng } : null;
}

// 検索で出る候補は、URL や路線が長くても数千文字に収まる。
const MAX_CANDIDATE_JSON_LENGTH = 10_000;
const DESTINATION_CATEGORIES: readonly Destination["category"][] = [
  "station",
  "facility",
  "shop",
  "address",
];
const BUSINESS_STATUSES: readonly Destination["businessStatus"][] = [
  undefined,
  "operational",
  "closed_temporarily",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isOneOf<T>(allowed: readonly T[], value: unknown): value is T {
  return allowed.some((item) => item === value);
}

function parseStation(value: unknown): Station | null {
  if (!isRecord(value)) return null;
  const { stationId, stationName, operator, lines, prefecture, latitude, longitude } = value;
  if (
    !isValidStationId(stationId) ||
    typeof stationName !== "string" ||
    typeof operator !== "string" ||
    !isStringArray(lines) ||
    typeof prefecture !== "string" ||
    !isLatitude(latitude) ||
    !isLongitude(longitude)
  ) {
    return null;
  }
  return { stationId, stationName, operator, lines, prefecture, latitude, longitude };
}

function parseDestination(value: unknown): Destination | null {
  if (!isRecord(value)) return null;
  const { destinationId, name, category, address, latitude, longitude } = value;
  const { nearestStationCandidates, websiteUri, businessStatus } = value;
  if (
    !isValidPlaceId(destinationId) ||
    typeof name !== "string" ||
    !isOneOf(DESTINATION_CATEGORIES, category) ||
    typeof address !== "string" ||
    !isLatitude(latitude) ||
    !isLongitude(longitude) ||
    !isStringArray(nearestStationCandidates) ||
    (websiteUri !== undefined && websiteUri !== null && typeof websiteUri !== "string") ||
    !isOneOf(BUSINESS_STATUSES, businessStatus)
  ) {
    return null;
  }
  return {
    destinationId,
    name,
    category,
    address,
    latitude,
    longitude,
    nearestStationCandidates,
    websiteUri,
    businessStatus,
  };
}

function parseCandidateTarget(raw: Record<string, unknown>): SearchCandidate | null {
  if (raw.kind === "station") {
    const station = parseStation(raw.station);
    return station && { kind: "station", station };
  }
  if (raw.kind === "place") {
    const destination = parseDestination(raw.destination);
    return destination && { kind: "place", destination };
  }
  return null;
}

/**
 * API の本文や端末の保存領域から来た値を、知っている項目だけの候補に組み直す。
 * 余分な項目は捨て、型に合わないものと長すぎるものは null にする。
 */
export function parseSearchCandidate(raw: unknown): SearchCandidate | null {
  const candidate = isRecord(raw) ? parseCandidateTarget(raw) : null;
  if (!candidate || JSON.stringify(candidate).length > MAX_CANDIDATE_JSON_LENGTH) return null;
  return candidate;
}

/**
 * near(出発地の座標)を渡すと、その付近を優先した目的地検索になる
 * (同名施設の遠方店舗を誤って候補上位に出さないため)。
 *
 * 駅と施設の片方だけが失敗したときは、取れた候補に notice を添えて返す。候補が1つも
 * 残らなければ、0件と間違えないよう ok: false にする。
 */
export async function searchDestinationCandidates(
  query: string,
  deps: PlaceResolutionDeps,
  near?: Coordinates | null
): Promise<DestinationSearchResult> {
  const [stations, places] = await Promise.allSettled([
    deps.stationProvider.searchStations(query),
    deps.placeProvider.searchPlaces(query, near),
  ]);

  const candidates = [
    ...(stations.status === "fulfilled" ? stations.value : []).map(
      (station): SearchCandidate => ({ kind: "station", station })
    ),
    ...(places.status === "fulfilled" ? places.value : []).map(
      (destination): SearchCandidate => ({ kind: "place", destination })
    ),
  ];

  let unavailable: { status: 503; error: string } | null = null;
  for (const result of [stations, places]) {
    if (result.status === "rejected") unavailable = lookupUnavailableOrThrow(result.reason);
  }
  if (!unavailable) return { ok: true, candidates };
  if (candidates.length === 0) return { ok: false, ...unavailable };
  return {
    ok: true,
    candidates,
    notice:
      stations.status === "rejected"
        ? "駅の検索に失敗したため、施設だけを表示しています。"
        : "施設の検索に失敗したため、駅だけを表示しています。",
  };
}

export function candidateLabel(candidate: SearchCandidate): string {
  return candidate.kind === "station"
    ? candidate.station.stationName
    : candidate.destination.name;
}

/**
 * よく使う目的地として登録する際の入力(採番・所有者・登録日時を除いた部分)。
 * `Omit<FavoriteDestination, ...>` は判別可能なユニオン型に対して分配されず
 * 各メンバー固有のフィールド(station/destination)が失われるため、
 * 同じ形の判別ユニオンとして明示的に定義する。
 */
export type FavoriteDestinationInput =
  | { kind: "station"; station: Station; label: string }
  | { kind: "place"; destination: Destination; label: string };

export function toFavoriteDestinationInput(candidate: SearchCandidate): FavoriteDestinationInput {
  return candidate.kind === "station"
    ? { kind: "station", station: candidate.station, label: candidateLabel(candidate) }
    : { kind: "place", destination: candidate.destination, label: candidateLabel(candidate) };
}

export function toSearchCandidate(favorite: FavoriteDestination): SearchCandidate {
  return favorite.kind === "station"
    ? { kind: "station", station: favorite.station }
    : { kind: "place", destination: favorite.destination };
}

export function isSameFavoriteTarget(
  favorite: FavoriteDestination,
  candidate: SearchCandidate
): boolean {
  if (favorite.kind === "station" && candidate.kind === "station") {
    return favorite.station.stationId === candidate.station.stationId;
  }
  if (favorite.kind === "place" && candidate.kind === "place") {
    return favorite.destination.destinationId === candidate.destination.destinationId;
  }
  return false;
}
