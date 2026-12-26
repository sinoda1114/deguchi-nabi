import { buildStationOriginChoice, type OriginChoice } from "@/lib/services/origin-choice";
import type { SearchCandidate } from "@/lib/services/place-resolution";
import type { Coordinates, Station } from "@/lib/domain/station";

export interface SwapOriginAndDestinationResult {
  newOrigin: OriginChoice;
  newDestination: SearchCandidate;
}

export interface StationLookups {
  fetchStation: (stationId: string) => Promise<Station | null>;
  fetchNearestStation: (coordinates: Coordinates) => Promise<Station | null>;
}

/** 出発地(OriginChoice)を目的地の駅として使えるStationに解決する。 */
async function resolveOriginAsStation(
  origin: OriginChoice,
  homeStation: Station | null,
  fetchStation: (stationId: string) => Promise<Station | null>
): Promise<Station | null> {
  if (origin.type === "home_station") return homeStation;
  return fetchStation(origin.stationId);
}

/** 目的地(SearchCandidate)を出発地として使えるOriginChoiceに解決する。 */
async function resolveDestinationAsOrigin(
  destination: SearchCandidate,
  { fetchStation, fetchNearestStation }: StationLookups
): Promise<OriginChoice | null> {
  if (destination.kind === "station") {
    return buildStationOriginChoice(destination.station);
  }

  // 施設からは出発できないため、最寄り駅候補の先頭を出発駅として採用する。
  // 検索の候補は最寄り駅を持たないので、選ばれた施設の座標から引く。
  const { nearestStationCandidates, latitude, longitude } = destination.destination;
  const hasLocation = latitude !== 0 || longitude !== 0;
  const station = nearestStationCandidates[0]
    ? await fetchStation(nearestStationCandidates[0])
    : hasLocation
      ? await fetchNearestStation({ lat: latitude, lng: longitude })
      : null;
  if (!station) return null;

  return buildStationOriginChoice(station);
}

/**
 * 出発地と目的地を入れ替える。
 *
 * 出発地(OriginChoice)は駅ID・ラベルと、わかれば座標を持つ。目的地(SearchCandidate)は
 * 駅・施設の完全なオブジェクトを持つ型という非対称な設計のため、単純な代入では
 * 入れ替えられない。不足する駅の完全情報は `lookups` で補って変換する。
 *
 * 変換の途中で駅情報が解決できない場合は全体としてnullを返す — 呼び出し元は
 * 既存の出発地/目的地の状態を変更せず、エラー表示に留めること
 * (片方だけ入れ替わった中途半端な状態を防ぐため)。
 */
export async function swapOriginAndDestination(
  origin: OriginChoice,
  destination: SearchCandidate,
  homeStation: Station | null,
  lookups: StationLookups
): Promise<SwapOriginAndDestinationResult | null> {
  const [originAsStation, newOrigin] = await Promise.all([
    resolveOriginAsStation(origin, homeStation, lookups.fetchStation),
    resolveDestinationAsOrigin(destination, lookups),
  ]);

  if (!originAsStation || !newOrigin) return null;

  return {
    newOrigin,
    newDestination: { kind: "station", station: originAsStation },
  };
}
