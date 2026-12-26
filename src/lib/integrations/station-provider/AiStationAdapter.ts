import type { ArrivalRide, StationProviderPort } from "./StationProviderPort";
import {
  generateBoardingPosition,
  generateBoardingPositionForChosenGate,
  isPlainArrivalPlatformLabel,
} from "./ai-generation";
import {
  uniqueChosenGateOf,
  type FacilityRecommendation,
  type UniqueChosenGate,
} from "@/lib/domain/facility-recommendation";
import { generateStationFacilitiesDispatch } from "./facilities-generation";
import { generateArrivalNarrativeSteps } from "./arrival-guide-ai-generation";
import {
  buildSharedGuideCacheKey,
  generateSingleCallNavigatorRun,
  getSharedSingleCallNavigatorRun,
  peekSharedSingleCallNavigatorRun,
  type SingleCallNavigatorGuide,
  type SingleCallNavigatorRun,
} from "@/lib/integrations/ai/single-call-navigator";
import { groundedAiConfidence, resolveFacilityRecommendationConfidence } from "./ai-generation";
import { resolveArrivalFacility } from "@/lib/services/arrival-facility-resolver";
import { isScoringBothHit } from "@/lib/eval/both-hit";
import { sharedBoardingFitsChosenGate } from "@/lib/domain/boarding-gate-agreement";
import { catalogStationNameFrom, lookupCatalogStation } from "@/lib/data/station-facility-catalog";
import {
  decodeHeartRailsStationId,
  fetchNearestStationsFromHeartRails,
  searchStationsFromHeartRails,
} from "./heartrails";
import { LookupUnavailableError } from "@/lib/integrations/lookup-unavailable-error";
import { getKvCacheStore } from "@/lib/store/kv-cache-store";
import type {
  BoardingPosition,
  Coordinates,
  Station,
  StationFacility,
} from "@/lib/domain/station";
import type { GuideStep, UnifiedArrivalGuide } from "@/lib/domain/route";

const NEARBY_STATION_CACHE = "nearby-stations";

// 短い部分一致クエリ(例: "中央")で全国から大量ヒットしうるため、
// レスポンス肥大化を防ぐ上限。1文字駅名も存在するため
// 文字数制限ではなく件数制限で絞る。
const MAX_SEARCH_RESULTS = 20;

function lineBoardingPlatformId(stationId: string, line: string, direction: string): string {
  return `${stationId}::line::${line}::${direction}`;
}

function boardingGenerationKeys(stationId: string, platformId: string, line: string, direction: string) {
  return {
    boardingPlatformId: lineBoardingPlatformId(stationId, line, direction),
    arrivalPlatformNumber: isPlainArrivalPlatformLabel(platformId) ? platformId : null,
  };
}

function catalogGateNames(stationName: string, stationId: string): string[] {
  const row = lookupCatalogStation(catalogStationNameFrom({ stationName, stationId }));
  if (!row) return [];
  return row.facilities.filter((f) => f.facilityType === "gate").map((f) => f.name);
}

function firstFacilityGateName(facility: SingleCallNavigatorGuide["facility"]): string | null {
  if (facility.state === "confirmed") return facility.pair.gate?.name ?? null;
  if (facility.state === "alternatives") {
    const names = [
      ...new Set(
        facility.pairs.map((pair) => pair.gate?.name).filter((name): name is string => Boolean(name))
      ),
    ];
    return names.length === 1 ? names[0] : null;
  }
  return null;
}

async function boardingFromSharedFirst(
  sharedRun: SingleCallNavigatorRun | null,
  recommendation: FacilityRecommendation,
  arrivalStationName: string,
  arrivalStationId: string
): Promise<UnifiedArrivalGuide["boardingPosition"]> {
  const chosen = uniqueChosenGateOf(recommendation);
  if (!chosen) return null;
  if (!sharedRun) {
    console.info("[exit-quality]", { event: "peek_miss", gate: chosen.name });
    return null;
  }
  const first = await sharedRun.first;
  if (!first?.boarding) {
    console.info("[exit-quality]", { event: "peek_empty_boarding", gate: chosen.name });
    return null;
  }
  if (
    !sharedBoardingFitsChosenGate({
      reason: first.boarding.reason,
      chosenGateName: chosen.name,
      siblingGateNames: catalogGateNames(arrivalStationName, arrivalStationId),
      firstFacilityGateName: firstFacilityGateName(first.facility),
    })
  ) {
    console.info("[exit-quality]", {
      event: "peek_reject",
      gate: chosen.name,
      firstFacilityGate: firstFacilityGateName(first.facility),
    });
    return null;
  }
  console.info("[exit-quality]", { event: "peek_hit", gate: chosen.name });
  return {
    carNumber: first.boarding.carNumber,
    doorPosition: first.boarding.doorPosition,
    reason: first.boarding.reason,
    confidence: groundedAiConfidence(first.boarding.confidenceLevel),
  };
}

/**
 * 全駅の改札・出口・号車を Gemini で生成する(confidence は low〜medium)。
 *
 * 検索のたびに号車や改札名の表現が揺れ、最初の結果を固定すると誤りも残り続けるため、
 * 生成結果は永続キャッシュしない。費用は IP ごとの回数制限で抑える。
 * 永続キャッシュするのは、HeartRails から得た最寄り駅だけ。
 */
export class AiStationAdapter implements StationProviderPort {
  /** 同じ駅への並行呼び出しをまとめるため、結果ではなく Promise を持つ。 */
  private readonly heartRailsStationCache = new Map<string, Promise<Station | null>>();

  constructor(
    private readonly geminiApiKey: string,
    private readonly serperApiKey: string = "",
    private readonly jinaApiKey: string | null = null
  ) {}

  async searchStations(query: string): Promise<Station[]> {
    const fromApi = await searchStationsFromHeartRails(query);
    const limited = fromApi.slice(0, MAX_SEARCH_RESULTS);
    await this.cacheNearbyStations(limited);

    return limited;
  }

  async getStation(stationId: string): Promise<Station | null> {
    const cachedEntry = await getKvCacheStore().get<Station>(NEARBY_STATION_CACHE, stationId);
    if (cachedEntry) return cachedEntry.value;

    // キャッシュ書き込みが失敗していても(読み取り専用ファイルシステム等)、
    // HeartRails由来のstationIdには駅名・座標が自己完結的に埋め込まれているため
    // ここで復元できる(路線名等は失われるが、駅の存在自体は解決できる)。
    const decoded = decodeHeartRailsStationId(stationId);
    if (!decoded) return null;

    // ID から復元した駅には路線が無く、検索の精度が下がるため、HeartRails に聞き直す。
    // 失敗したら路線なしの駅を返す。
    const memoized = this.heartRailsStationCache.get(stationId);
    if (memoized) return memoized;

    const refetchPromise = this.refetchStationFromHeartRails(stationId, decoded);
    this.heartRailsStationCache.set(stationId, refetchPromise);
    return refetchPromise;
  }

  private async refetchStationFromHeartRails(
    stationId: string,
    decoded: Station
  ): Promise<Station | null> {
    try {
      const refetched = await fetchNearestStationsFromHeartRails(
        decoded.latitude,
        decoded.longitude
      );
      return refetched.find((s) => s.stationId === stationId) ?? decoded;
    } catch (error) {
      if (!(error instanceof LookupUnavailableError)) throw error;
      // 路線のない結果を残すと、プロセスが終わるまで再照会されなくなる。
      this.heartRailsStationCache.delete(stationId);
      return decoded;
    }
  }

  async getPlatforms(_stationId: string): Promise<never[]> {
    // 番線マスタ(全国対応)は未実装のため、号車位置は常にstationId+line+direction
    // ベースのAI生成(getBoardingPosition)に委ねる。
    return [];
  }

  async nearestStations(
    latitude: number,
    longitude: number,
    limit: number
  ): Promise<Station[]> {
    const fromApi = await fetchNearestStationsFromHeartRails(latitude, longitude);
    const limited = fromApi.slice(0, limit);
    await this.cacheNearbyStations(limited);

    return limited;
  }

  /**
   * HeartRails由来の駅を後から getStation() で解決できるようKvCacheStoreに
   * キャッシュする(nearestStations・searchStations共通)。stationId自体を
   * キーにするため、同一駅の再キャッシュは自然に上書き(重複排除)される。
   * 書き込みが失敗しても(読み取り専用ファイルシステム等)、KvCacheStore自身が
   * 例外を握りつぶすため検索結果自体は返せる — キャッシュは最適化であり
   * 必須要件ではないため。呼び出し元(searchStations/nearestStations)は
   * これをawaitすることで、直後のgetStation()呼び出しが確実にキャッシュを
   * 参照できるようにする。
   */
  private async cacheNearbyStations(stations: Station[]): Promise<void> {
    if (stations.length === 0) return;
    await getKvCacheStore().setMany(
      NEARBY_STATION_CACHE,
      stations.map((station) => ({ key: station.stationId, value: station })),
      { ttlDays: null }
    );
  }

  async getFacilities(
    stationId: string,
    destinationHint: string | null = null
  ): Promise<StationFacility[]> {
    const station = await this.getStation(stationId);
    if (!station) return [];

    const generated = await generateStationFacilitiesDispatch(
      this.geminiApiKey,
      station.stationName,
      station.operator,
      station.lines,
      { lat: station.latitude, lng: station.longitude },
      destinationHint
    );
    if (generated.length === 0) return [];

    return generated.map((f) => ({ ...f, stationId }));
  }

  async getBoardingPosition(
    stationId: string,
    stationName: string,
    platformId: string,
    line: string,
    direction: string
  ): Promise<BoardingPosition | null> {
    const { boardingPlatformId, arrivalPlatformNumber } = boardingGenerationKeys(
      stationId,
      platformId,
      line,
      direction
    );

    return generateBoardingPosition(
      this.geminiApiKey,
      stationName,
      line,
      direction,
      boardingPlatformId,
      arrivalPlatformNumber
    );
  }

  async getBoardingForChosenGate(
    ride: ArrivalRide,
    gate: UniqueChosenGate
  ): Promise<BoardingPosition | null> {
    const { boardingPlatformId, arrivalPlatformNumber } = boardingGenerationKeys(
      ride.fromStationId,
      ride.platformId,
      ride.line,
      ride.direction
    );

    console.info("[exit-quality]", { event: "for_gate_gemini", gate: gate.name });
    return generateBoardingPositionForChosenGate(
      this.geminiApiKey,
      ride,
      gate.name,
      boardingPlatformId,
      arrivalPlatformNumber
    );
  }

  async getArrivalGuideNarrativeSteps(
    _stationId: string,
    stationName: string,
    gateName: string,
    exitName: string,
    arrivalStationCoordinates: Coordinates | null = null
  ): Promise<GuideStep[]> {
    return generateArrivalNarrativeSteps(
      this.geminiApiKey,
      stationName,
      gateName,
      exitName,
      arrivalStationCoordinates
    );
  }

  async getUnifiedArrivalGuide(
    stationId: string,
    stationName: string,
    operator: string,
    lines: string[],
    originStationName: string,
    arrivalLine: string,
    _originDirection: string,
    destinationHint: string | null,
    stationCoordinates: Coordinates | null,
    destinationPlaceCoordinates: Coordinates | null,
    originStationId?: string
  ): Promise<UnifiedArrivalGuide | null> {
    // originStationId があれば AiRouteAdapter.findRailRoutes と同じ生成結果を共有し、
    // Gemini を2回呼ばない。無ければ、位置情報のない出発駅を名前だけで組み立てる。
    const originStation = originStationId ? await this.getStation(originStationId) : null;
    const originStationForGuide: Station = originStation ?? {
      stationId: originStationId ?? "",
      stationName: originStationName,
      operator: "",
      lines: [],
      prefecture: "",
      latitude: 0,
      longitude: 0,
    };
    const destinationStationForGuide: Station = {
      stationId,
      stationName,
      operator,
      lines,
      prefecture: "",
      latitude: stationCoordinates?.lat ?? 0,
      longitude: stationCoordinates?.lng ?? 0,
    };

    const cacheKey = buildSharedGuideCacheKey(
      originStationForGuide.stationId || originStationName,
      stationId,
      destinationHint,
      destinationPlaceCoordinates
    );
    // 共有は決着から30秒で切れる。改札・出口の検索はそれより長引くことがあるので、
    // 経路検索の結果を先に手元へ取り、同じ経路検索をやり直さない。
    let sharedRun = peekSharedSingleCallNavigatorRun(cacheKey);
    const startSharedRun = () =>
      (sharedRun ??= getSharedSingleCallNavigatorRun(cacheKey, () =>
        generateSingleCallNavigatorRun(
          this.geminiApiKey,
          originStationForGuide,
          destinationStationForGuide,
          destinationHint,
          destinationPlaceCoordinates
        )
      ));

    const resolved = await resolveArrivalFacility({
      stationId,
      stationName,
      stationCoordinates,
      arrivalLine,
      destinationHint,
      destinationCoordinates: destinationPlaceCoordinates,
      geminiApiKey: this.geminiApiKey,
      lastResortFacility: async () => {
        const guide = await startSharedRun().final;
        return guide ? resolveFacilityRecommendationConfidence(guide.facility) : null;
      },
    });

    if (isScoringBothHit(resolved.recommendation) && resolved.usedGeminiFinal === false) {
      const boardingPosition = await boardingFromSharedFirst(
        sharedRun,
        resolved.recommendation,
        stationName,
        stationId
      );
      return {
        boardingPosition,
        facility: resolved.recommendation,
        walkingSteps: [],
        omitIndependentBoarding: true,
        knownSeparateExitCount: resolved.knownSeparateExitCount,
      };
    }

    const guide = await startSharedRun().final;
    if (!guide && resolved.recommendation.state === "unavailable") return null;

    return {
      boardingPosition: guide?.boarding
        ? {
            carNumber: guide.boarding.carNumber,
            doorPosition: guide.boarding.doorPosition,
            reason: guide.boarding.reason,
            confidence: groundedAiConfidence(guide.boarding.confidenceLevel),
          }
        : null,
      facility: isScoringBothHit(resolved.recommendation)
        ? resolved.recommendation
        : resolved.recommendation.state !== "unavailable"
          ? resolved.recommendation
          : guide
            ? resolveFacilityRecommendationConfidence(guide.facility)
            : resolved.recommendation,
      walkingSteps: [],
      knownSeparateExitCount: resolved.knownSeparateExitCount,
    };
  }
}
