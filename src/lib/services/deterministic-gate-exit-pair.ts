import type { FacilityRecommendation, NamedFacility } from "@/lib/domain/facility-recommendation";
import type { Coordinates, StationFacility } from "@/lib/domain/station";
import { haversineMeters } from "@/lib/geo/haversine";
import { linkedGateForExit, resolveExitRecommendation } from "@/lib/services/facility-coordinate-selection";
import { isConfirmedGateForLine } from "@/lib/data/station-facility-catalog";
import { pairByConnectedName } from "@/lib/services/gate-exit-connection";

/** 到着駅中心からこれより遠い地図出口は当該駅の出口として扱わない(隣駅入口の混入防止)。 */
export const MAX_MAP_EXIT_DISTANCE_FROM_CENTER_M = 250;

function toNamed(facility: StationFacility): NamedFacility {
  return {
    name: facility.name,
    confidence: facility.confidence,
    provenance: facility.provenance ?? "surveyed",
    coordinates: facility.coordinates,
  };
}

export function isNearStationCenter(coordinates: Coordinates, stationCenter: Coordinates): boolean {
  return (
    haversineMeters(stationCenter.lat, stationCenter.lng, coordinates.lat, coordinates.lng) <=
    MAX_MAP_EXIT_DISTANCE_FROM_CENTER_M
  );
}

export function filterFacilitiesNearStationCenter(
  facilities: readonly StationFacility[],
  stationCenter: Coordinates
): StationFacility[] {
  return facilities.filter((facility) => {
    if (facility.facilityType !== "exit") return true;
    return facility.coordinates !== null && isNearStationCenter(facility.coordinates, stationCenter);
  });
}

/**
 * 改札名は既に確定しているが出口だけ欠けているとき、座標付きの公的地図データ
 * (収録 / OSM) から方角一致する出口を1件選び BothHit にする。AI だけの出口名は使わない。
 */
export function pairConfirmedGateWithMapExit(
  gate: NamedFacility,
  facilities: readonly StationFacility[],
  destinationCoordinates: Coordinates,
  stationCenter: Coordinates,
  arrivalLine: string | null
): FacilityRecommendation | null {
  const scoped = filterFacilitiesNearStationCenter(facilities, stationCenter);
  const exitRec = resolveExitRecommendation(scoped, destinationCoordinates, stationCenter);
  if (exitRec.tier !== "exact" || exitRec.exit === null) return null;

  const provenance = exitRec.exit.provenance ?? "ai_inferred";
  if (provenance !== "map_estimate" && provenance !== "surveyed") return null;

  const linkedGate = linkedGateForExit(scoped, exitRec.exit);
  if (linkedGate && !isConfirmedGateForLine(linkedGate.facilityId, arrivalLine)) return null;

  return pairByConnectedName({
    gate,
    exit: toNamed(exitRec.exit),
    expectedName: gate.name,
    connectedName: linkedGate?.name ?? null,
    reason: "改札は案内確定、出口は公的地図データで目的地方角と一致",
  });
}

export function countKnownSeparateExits(
  facilities: readonly StationFacility[],
  stationCenter: Coordinates | null
): number | null {
  const scoped =
    stationCenter === null ? facilities : filterFacilitiesNearStationCenter(facilities, stationCenter);
  const count = scoped.filter((f) => f.facilityType === "exit").length;
  return count > 0 ? count : null;
}
