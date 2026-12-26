import type {
  RailRouteCandidate,
  RailSegmentCandidate,
  RouteProviderPort,
} from "./RouteProviderPort";
import type { Coordinates, Station } from "@/lib/domain/station";
import type { StationProviderPort } from "@/lib/integrations/station-provider/StationProviderPort";
import {
  buildSharedGuideCacheKey,
  generateSingleCallNavigatorRun,
  getSharedSingleCallNavigatorRun,
  type SingleCallNavigatorGuide,
} from "@/lib/integrations/ai/single-call-navigator";
import { isSameStationRailRoute } from "./same-station-route";

function buildSegments(
  guide: SingleCallNavigatorGuide,
  origin: Station,
  destination: Station
): RailSegmentCandidate[] {
  const transfers = guide.transferStationNames ?? [];
  if (transfers.length === 0) {
    return [
      {
        fromStationId: origin.stationId,
        toStationId: destination.stationId,
        line: guide.lines.join("・"),
        direction: destination.stationName,
        platformId: guide.arrivalPlatformNumber ?? "",
        estimatedMinutes: guide.estimatedMinutes,
      },
    ];
  }

  return guide.lines.map((line, i) => {
    const isLast = i === transfers.length;
    return {
      ...(i === 0
        ? { fromStationId: origin.stationId }
        : { fromStationId: null, fromStationName: transfers[i - 1] }),
      ...(isLast
        ? { toStationId: destination.stationId }
        : { toStationId: null, toStationName: transfers[i] }),
      line,
      direction: isLast ? destination.stationName : transfers[i],
      platformId: isLast ? (guide.arrivalPlatformNumber ?? "") : "",
      estimatedMinutes: null,
    };
  });
}

/**
 * AiStationAdapter.getUnifiedArrivalGuide と同じ生成結果を共有し、Gemini を2回呼ばない。
 * 検索のたびに表現が揺れるため、生成結果は永続キャッシュしない。
 */
export class AiRouteAdapter implements RouteProviderPort {
  readonly onlyAiGenerated = true;

  constructor(
    private readonly geminiApiKey: string,
    private readonly stationProvider: StationProviderPort
  ) {}

  async findRailRoutes(
    originStationId: string,
    destinationStationId: string,
    destinationHint: string | null = null,
    destinationPlaceCoordinates: Coordinates | null = null
  ): Promise<RailRouteCandidate[]> {
    const [originStation, destinationStation] = await Promise.all([
      this.stationProvider.getStation(originStationId),
      this.stationProvider.getStation(destinationStationId),
    ]);
    if (!originStation || !destinationStation) return [];

    const cacheKey = buildSharedGuideCacheKey(
      originStationId,
      destinationStationId,
      destinationHint,
      destinationPlaceCoordinates
    );
    // 二段階生成: first（最初の非null結果）を使用してヘッダ表示を高速化（体感≈56秒）
    // 収録 BothHit では generateSingleCallNavigatorRun が施設再試行を省略し、
    // AiStationAdapter は .final を待たず .first 号車を peek する。
    const guide = await getSharedSingleCallNavigatorRun(cacheKey, () =>
      generateSingleCallNavigatorRun(
        this.geminiApiKey,
        originStation,
        destinationStation,
        destinationHint,
        destinationPlaceCoordinates
      )
    ).first;
    if (!guide) return [];

    const onStation = isSameStationRailRoute(
      originStation.stationId,
      destinationStation.stationId,
      originStation,
      destinationStation
    );

    return [
      {
        originStationId: originStation.stationId,
        arrivalStationId: destinationStation.stationId,
        transferCount: onStation ? 0 : guide.transferCount,
        estimatedDurationMinutes: guide.estimatedMinutes,
        isAiGenerated: true,
        arrivalLine: onStation ? undefined : guide.lines.at(-1),
        segments: onStation ? [] : buildSegments(guide, originStation, destinationStation),
      },
    ];
  }
}
