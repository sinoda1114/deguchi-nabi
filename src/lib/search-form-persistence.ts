import type { RouteMode } from "@/lib/domain/route";
import type { SearchCandidate } from "@/lib/services/place-resolution";
import { decodeHeartRailsStationId } from "@/lib/integrations/station-provider/heartrails";
import {
  isValidDestination,
  isValidStation,
} from "@/lib/services/local-favorite-destinations";
import { isRouteMode } from "@/lib/services/route-search-query";
import type { OriginChoice } from "@/lib/services/origin-choice";

export interface SearchFormDraft {
  origin: OriginChoice | null;
  destination: SearchCandidate | null;
  mode: RouteMode;
}

const STORAGE_KEY = "deguchi-nabi:search-form-draft";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isOriginChoice(value: unknown): value is OriginChoice {
  if (!isRecord(value) || typeof value.label !== "string") return false;
  return (
    value.type === "home_station" ||
    (value.type === "station" && typeof value.stationId === "string")
  );
}

function isSearchCandidate(value: unknown): value is SearchCandidate {
  if (!isRecord(value)) return false;
  return (
    (value.kind === "station" && isValidStation(value.station)) ||
    (value.kind === "place" && isValidDestination(value.destination))
  );
}

/** 座標は駅 ID から戻せるので、下書きには残さない。 */
function withoutCoordinates(origin: OriginChoice | null): OriginChoice | null {
  if (!origin) return null;
  if (origin.type === "home_station") return { type: "home_station", label: origin.label };
  return { type: "station", stationId: origin.stationId, label: origin.label };
}

function withCoordinates(origin: OriginChoice): OriginChoice {
  if (origin.type !== "station") return origin;
  const station = decodeHeartRailsStationId(origin.stationId);
  return station
    ? { ...origin, latitude: station.latitude, longitude: station.longitude }
    : origin;
}

/** sessionStorage が使えない、または中身が壊れているときは、下書きがないものとして扱う。 */
export function loadSearchFormDraft(): SearchFormDraft | null {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (!isRecord(parsed)) return null;
    return {
      origin: isOriginChoice(parsed.origin) ? withCoordinates(parsed.origin) : null,
      destination: isSearchCandidate(parsed.destination) ? parsed.destination : null,
      mode: isRouteMode(parsed.mode) ? parsed.mode : "easy",
    };
  } catch {
    return null;
  }
}

export function clearSearchFormDraft(): void {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // sessionStorage が使えない端末には、下書きも残っていない。
  }
}

export function saveSearchFormDraft(draft: SearchFormDraft): void {
  try {
    const { destination, mode } = draft;
    const stored: SearchFormDraft = { origin: withoutCoordinates(draft.origin), destination, mode };
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // 下書きを残せなくても検索はできる。
  }
}
