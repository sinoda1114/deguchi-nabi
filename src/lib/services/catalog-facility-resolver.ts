import type {
  NamedFacility,
  FacilityRecommendation,
} from "@/lib/domain/facility-recommendation";
import type { Coordinates, Station, StationFacility } from "@/lib/domain/station";
import {
  catalogStationNameFrom,
  confirmedGateLineGroup,
  isArrivalLineInGroup,
  lookupCatalogStation,
  type ArrivalLineGroup,
} from "@/lib/data/station-facility-catalog";
import {
  linkedGateForExit,
  resolveExitRecommendation,
} from "@/lib/services/facility-coordinate-selection";

interface CatalogExitInput {
  stationName: string;
  stationId?: string;
  stationCoordinates: Coordinates | null;
  destinationCoordinates: Coordinates | null;
  facilities?: readonly StationFacility[];
}

export interface CatalogResolveInput extends CatalogExitInput {
  /** 到着駅に着く最後の路線。不明なら null。 */
  arrivalLine: string | null;
}

type CatalogExitSelection =
  | { exit: StationFacility; facilities: StationFacility[] }
  | { exit: null; facilities: StationFacility[]; reason: string };

export interface CatalogResolveResult {
  recommendation: FacilityRecommendation;
  facilities: StationFacility[];
}

function toNamed(facility: StationFacility): NamedFacility {
  return {
    name: facility.name,
    confidence: facility.confidence,
    provenance: facility.provenance ?? "surveyed",
    coordinates: facility.coordinates,
  };
}

function unavailable(reason: string): FacilityRecommendation {
  return { state: "unavailable", reason };
}

function selectCatalogExit(input: CatalogExitInput): CatalogExitSelection {
  const facilities =
    input.facilities !== undefined
      ? [...input.facilities]
      : (() => {
          const key = catalogStationNameFrom({
            stationName: input.stationName,
            stationId: input.stationId,
          });
          const row = lookupCatalogStation(key);
          return row ? [...row.facilities] : [];
        })();

  if (facilities.length === 0) {
    return { exit: null, facilities, reason: "改札・出口の収録データがありません" };
  }

  if (!input.destinationCoordinates) {
    return { exit: null, facilities, reason: "目的地座標が無いため収録データでは断定しません" };
  }

  const row = lookupCatalogStation(
    catalogStationNameFrom({ stationName: input.stationName, stationId: input.stationId })
  );
  const stationCenter =
    input.stationCoordinates ?? row?.stationCenter ?? null;

  const exitRec = resolveExitRecommendation(
    facilities,
    input.destinationCoordinates,
    stationCenter
  );

  if (exitRec.tier === "approximate") {
    return { exit: null, facilities, reason: "収録出口が目的地の方角をカバーしていません" };
  }

  if (exitRec.tier !== "exact" || exitRec.exit === null) {
    return {
      exit: null,
      facilities,
      reason: "目的地側の出口を収録データから特定できませんでした",
    };
  }

  return { exit: exitRec.exit, facilities };
}

/**
 * 収録(または OSM マージ後)の StationFacility[] から改札・出口の組を選ぶ。
 * confirmed は明示リンク(connectedGateId)で両方揃ったときだけ。
 * 片方だけの confirmed は部分表示用で、合格線には数えない。
 *
 * 最寄り出口の改札が到着路線の改札でないときは、次に近い収録出口へは替えない。
 * 収録は駅の出口すべてではなく、遠い出口を最適として案内してしまうため。
 */
export function resolveFacilityFromCatalog(input: CatalogResolveInput): CatalogResolveResult {
  const selection = selectCatalogExit(input);
  const { exit, facilities } = selection;
  if (exit === null) {
    return { recommendation: unavailable(selection.reason), facilities };
  }

  const gate = linkedGateForExit(facilities, exit);
  if (gate) {
    const lineGroup = confirmedGateLineGroup(gate.facilityId);
    if (!lineGroup || !isArrivalLineInGroup(input.arrivalLine, lineGroup)) {
      return {
        recommendation: unavailable("収録改札が到着路線の改札だと確認できませんでした"),
        facilities,
      };
    }
    return {
      recommendation: {
        state: "confirmed",
        pair: {
          gate: toNamed(gate),
          exit: toNamed(exit),
          reason: "目的地座標に最も近い収録出口と、その接続改札",
        },
      },
      facilities,
    };
  }

  return {
    recommendation: {
      state: "confirmed",
      pair: { gate: null, exit: toNamed(exit), reason: "出口は収録できたが接続改札の明示リンクが無い" },
    },
    facilities,
  };
}

/** 到着路線が lineGroup のときに限り、収録データで決まる改札。 */
export interface CatalogGateCandidate {
  gateName: string;
  lineGroup: ArrivalLineGroup;
}

/**
 * 到着駅と目的地座標から、収録データで決まりうる改札を選ぶ。
 * 経路生成の前で到着路線がまだ分からないため、路線の条件を付けて返す。
 */
export function catalogGateCandidateFromStation(
  destinationStation: Station,
  destinationPlaceCoordinates: Coordinates | null
): CatalogGateCandidate | null {
  const { exit, facilities } = selectCatalogExit({
    stationName: destinationStation.stationName,
    stationId: destinationStation.stationId,
    stationCoordinates: {
      lat: destinationStation.latitude,
      lng: destinationStation.longitude,
    },
    destinationCoordinates: destinationPlaceCoordinates,
  });
  const gate = linkedGateForExit(facilities, exit);
  const lineGroup = gate && confirmedGateLineGroup(gate.facilityId);
  return gate && lineGroup ? { gateName: gate.name, lineGroup } : null;
}
