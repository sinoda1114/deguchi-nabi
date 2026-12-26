import type { Coordinates, Station } from "@/lib/domain/station";
import type { User } from "@/lib/domain/user";

export type OriginChoice =
  | { type: "home_station"; label: string }
  | {
      type: "station";
      stationId: string;
      label: string;
      latitude?: number;
      longitude?: number;
    };

export function buildStationOriginChoice(station: Station): OriginChoice {
  return {
    type: "station",
    stationId: station.stationId,
    label: station.stationName,
    latitude: station.latitude,
    longitude: station.longitude,
  };
}

/**
 * 未ログインで "home_station" を送ると、サーバーが会員の最寄り駅を引けずに失敗するため、
 * "station" で送る。
 */
export function buildHomeStationOriginChoice(
  user: User | null,
  station: Station
): OriginChoice {
  if (user) {
    return { type: "home_station", label: station.stationName };
  }
  return buildStationOriginChoice(station);
}

/** 以前の版が未ログインでも保存した "home_station" の下書きを、送れる形に直す。 */
export function repairStaleOriginChoice(
  origin: OriginChoice | null,
  user: User | null,
  defaultStation: Station | null
): OriginChoice | null {
  if (user) return origin;
  if (origin?.type === "home_station") {
    return defaultStation ? buildHomeStationOriginChoice(user, defaultStation) : null;
  }
  if (!origin && defaultStation) {
    return buildHomeStationOriginChoice(user, defaultStation);
  }
  return origin;
}

/** 下書きのラベルは古いことがあるため、最新の駅名を優先する。 */
export function resolveOriginInputValue(
  value: OriginChoice | null,
  effectiveHomeStation: Station | null,
  manualQuery: string
): string {
  if (!value) return manualQuery;
  if (value.type === "home_station") return effectiveHomeStation?.stationName ?? value.label;
  return value.label;
}

function coordinatesFromStation(station: Station | null): Coordinates | null {
  if (!station) return null;
  return { lat: station.latitude, lng: station.longitude };
}

function stationCoordinatesOnChoice(
  origin: Extract<OriginChoice, { type: "station" }>
): Coordinates | null {
  const { latitude, longitude } = origin;
  if (typeof latitude !== "number" || typeof longitude !== "number") return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { lat: latitude, lng: longitude };
}

export function originSearchCoordinates(
  origin: OriginChoice | null,
  known: { homeStation: Station | null; localDefaultStation: Station | null }
): Coordinates | null {
  if (!origin) return null;

  switch (origin.type) {
    case "home_station":
      return coordinatesFromStation(known.homeStation);
    case "station": {
      const fromChoice = stationCoordinatesOnChoice(origin);
      if (fromChoice) return fromChoice;
      if (known.homeStation?.stationId === origin.stationId) {
        return coordinatesFromStation(known.homeStation);
      }
      if (known.localDefaultStation?.stationId === origin.stationId) {
        return coordinatesFromStation(known.localDefaultStation);
      }
      return null;
    }
    default: {
      const _exhaustive: never = origin;
      return _exhaustive;
    }
  }
}
