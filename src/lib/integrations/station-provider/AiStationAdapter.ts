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

/**
 * 号車位置のキャッシュキー用platformId値。実在の platformId(pf_...)と
 * 衝突しないよう区切り文字で分離する。
 */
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
 * 全駅の改札・出口・号車情報をGeminiで生成する(confidence: low〜medium)アダプター。
 *
 * fixture(手動確認済みハードコードデータ)は2026-07-20に廃止した
 * (chore/remove-fixtures)。収録3駅・号車データ西谷発1件のみという中途半端な
 * 収録範囲では「fixtureなら100%確実」という前提自体が既に崩れており、
 * 全駅をAI生成に一本化した方が一貫性がある、というユーザー判断による。
 *
 * AI生成結果(facilities/boarding/arrival-guide)は永続キャッシュしない
 * (council議論2026-07-20: 検索を伴うAI生成は実行ごとに号車・改札名の
 * 表現が揺れうる性質であり、初回生成結果を90日間固定するTTLキャッシュの
 * 設計自体がこの揺れと相性が悪いと判断。IPレートリミット(PR4)が既に
 * 未認証課金エンドポイントの濫用を防いでいるため、駅単位のキャッシュ・
 * LRU・レート制限機構は撤去し、毎回アドホックに生成する)。
 * nearby-stations(HeartRails検索結果)はAI生成ではなく外部API結果の
 * キャッシュのため、対象外として維持する。
 */
export class AiStationAdapter implements StationProviderPort {
  /**
   * HeartRails再照会結果(getStationのlines復元)のインメモリメモ化。
   * このアダプター自体がintegrations/index.tsでモジュール単位のシングルトンとして
   * 生成されるため、1リクエスト内の区間数分だけでなく、同一プロセスが複数
   * リクエストを処理する間(warm起動)も再利用される。stationIdごとにPromiseを
   * 即座に格納するため、並行呼び出し(同一駅の改札取得とboarding position取得が
   * 同時に走る場合等)でも再照会が重複しない。issue #59(本番でファイルキャッシュが
   * 機能しない問題)の恒久対応(DB化)までの緩和策。
   */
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

    // decodeだけではlines(乗り入れ路線)が復元できず、本番(Vercel等の読み取り
    // 専用ファイルシステム)ではnearby-stationsキャッシュが常に効かないため、
    // 事実上毎回lines空の状態になってしまう。lines空はgenerateStationFacilities
    // への検索プロンプトを劣化させる(「◯◯駅()の主要な改札名・出口名...」)ため、
    // HeartRailsへ再照会してlinesを復元する(operatorはHeartRails自体が
    // 提供しないため再照会しても常に空文字のまま。heartrails.ts参照)。
    // 再照会が失敗しても、decodeの結果(路線情報なし)を返せば従来通り動作するため、
    // 従来より悪化することはない。同一stationIdへの重複再照会を避けるため、
    // Promise自体をheartRailsStationCacheに即座に格納してメモ化する
    // (1経路の区間数分・同時呼び出し分の重複APIコールを防ぐ)。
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
    // 到着番線が判明していればAI下書き生成へ引き渡す。generateRailRoute
    // (ai-route-generation.ts)が検索で確認できた到着番線ラベルをplatformId経由で
    // 引き継ぐ。取れない場合はnullのまま(無理に埋めない原則を維持)。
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
    // 2026-07-21: 経路生成(RouteProviderPort.findRailRoutes)・改札/出口検索
    // (destination-exit-search-pipeline.ts・arrival-gate-search-pipeline.ts)・
    // 統合生成(unified-arrival-guide-generation.ts)に分かれていた多段AI
    // パイプラインを、単一のGemini Search Grounding呼び出し(single-call-
    // navigator.ts)へ置き換えた(ユーザー判断、single-call-navigator.tsの
    // JSDoc参照)。originStationIdが渡された場合、AiRouteAdapter.findRailRoutes
    // と同じ生成結果をキャッシュキー経由で共有し、1リクエストでGeminiを2回
    // 呼ばないようにする。originStationIdが渡されない(StationProviderPortの
    // 既存実装が呼ぶ場合を想定した任意パラメータ)場合はoriginStationNameのみで
    // 出発駅を組み立てる(位置情報なしのフォールバック)。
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
