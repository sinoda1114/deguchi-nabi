import type { RouteMode } from "@/lib/domain/route";
import type { SearchCandidate } from "@/lib/services/place-resolution";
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

/** sessionStorage が使えない、または中身が壊れているときは、下書きがないものとして扱う。 */
export function loadSearchFormDraft(): SearchFormDraft | null {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (!isRecord(parsed)) return null;
    return {
      origin: isOriginChoice(parsed.origin) ? parsed.origin : null,
      destination: isSearchCandidate(parsed.destination) ? parsed.destination : null,
      mode: isRouteMode(parsed.mode) ? parsed.mode : "easy",
    };
  } catch {
    return null;
  }
}

export function saveSearchFormDraft(draft: SearchFormDraft): void {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // 下書きを残せなくても検索はできる。
  }
}
