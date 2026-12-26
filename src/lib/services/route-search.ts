import type {
  AccessibilityCondition,
  ArrivalGuide,
  GuideStep,
  KeyInstruction,
  RouteConfidenceSummary,
  RouteGuide,
  RouteMode,
  RouteSegment,
  UnifiedArrivalGuide,
} from "@/lib/domain/route";
import type { Coordinates, StationFacility } from "@/lib/domain/station";
import { unavailableConfidence } from "@/lib/domain/confidence";
import type { FacilityRecommendation } from "@/lib/domain/facility-recommendation";
import { facilityCandidatesOf, isGateExitConnectionUnverified } from "@/lib/domain/facility-recommendation";
import {
  classifyGateExitRelation,
  exitPresentationFor,
  type GateExitRelation,
} from "@/lib/domain/gate-exit-relation";
import {
  catalogStationNameFrom,
  lookupCatalogStation,
} from "@/lib/data/station-facility-catalog";
import { countKnownSeparateExits } from "@/lib/services/deterministic-gate-exit-pair";
import {
  hasUnresolvedTransfers,
  type RailRouteCandidate,
  type RouteProviderPort,
} from "@/lib/integrations/route-provider/RouteProviderPort";
import type { StationProviderPort } from "@/lib/integrations/station-provider/StationProviderPort";
import {
  arrivalCarPolicyFrom,
  resolveArrivalSegmentBoarding,
  type ArrivalCarPolicy,
  type UnifiedBoardingPosition,
} from "./arrival-car-policy";
import { combinedFacilityConfidence, worstConfidenceLevel } from "./confidence-engine";
import { buildArrivalGuide } from "./arrival-guide";
import { approximateWalkingDistanceMeters } from "./walking-estimate";
import {
  pickFacility,
  pickGateForExit,
  resolveExitRecommendation,
  type ExitRecommendation,
} from "./facility-coordinate-selection";

export type { ArrivalCarPolicy, UnifiedBoardingPosition } from "./arrival-car-policy";
export { arrivalCarPolicyFrom } from "./arrival-car-policy";

const ONE_HOUR_MS = 60 * 60 * 1000;
/**
 * 経路候補の所要時間の差がこの分数以下なら「同程度」とみなし、所要時間では
 * 決着させず徒歩距離(近似)による比較に委ねる。乗換検索の所要時間見積もりの
 * 誤差範囲を踏まえた目安値(docs/04_EXIT_SELECTION_DESIGN.md の閾値定数と
 * 同じ考え方: 数値の厳密な最適化ではなく、体感として「大差ない」範囲を定数化する)。
 */
const DURATION_TIE_THRESHOLD_MINUTES = 5;
export const NO_DEPARTURE_TIME_DISCLAIMER =
  "この案内は通常時の経路情報です。実際の到着番線・最適な乗車位置は、利用日時や運行状況によって異なる場合があります。";
export type { Coordinates };

export interface RouteSearchInput {
  originStationId: string;
  originLabel: string;
  destinationStationId: string;
  destinationLabel: string;
  destinationCoordinates: Coordinates | null;
  mode: RouteMode;
  accessibility: AccessibilityCondition;
}

export interface RouteSearchDeps {
  routeProvider: RouteProviderPort;
  stationProvider: StationProviderPort;
}

export type RouteSearchResult =
  | { ok: true; route: RouteGuide }
  | { ok: false; reason: string };

export type {
  ExitRecommendation,
  ExitRecommendationTier,
} from "./facility-coordinate-selection";

export interface RouteCandidateResult {
  ok: true;
  routeId: string;
  mode: RouteMode;
  originName: string;
  destinationName: string;
  arrivalStationName: string;
  arrivalStationCoordinates: Coordinates | null;
  /** 到着駅の事業者。HeartRails では空文字になりうる。 */
  arrivalOperator: string | null;
  arrivalStationLines: readonly string[];
  estimatedDurationMinutes: number;
  transferCount: number;
  routeWarnings: string[];
  chosen: RailRouteCandidate;
}

export type ResolveRouteCandidateResult =
  | RouteCandidateResult
  | { ok: false; reason: string };

const ACCESSIBLE_UNAVAILABLE_MESSAGE =
  "バリアフリー経路を確認できません。現在はどの区間でも、段差やエレベーターの有無を確かめられる情報がなく、安全な案内ができません。駅係員への確認をおすすめします。";

export function unavailableModeReason(
  mode: RouteMode,
  routeProvider: RouteProviderPort
): string | null {
  return mode === "accessible" && routeProvider.onlyAiGenerated
    ? ACCESSIBLE_UNAVAILABLE_MESSAGE
    : null;
}

export async function resolveRouteCandidate(
  input: RouteSearchInput,
  deps: RouteSearchDeps
): Promise<ResolveRouteCandidateResult> {
  const unavailableReason = unavailableModeReason(input.mode, deps.routeProvider);
  if (unavailableReason) return { ok: false, reason: unavailableReason };

  // 単一呼び出し方式(single-call-navigator.ts)では、目的地施設名が分かって
  // いれば経路解決の時点から渡し、改札・出口の検索(buildTransferAndExit
  // Segments側のgetUnifiedArrivalGuide呼び出し)と同じ1回の生成結果を共有する
  // (AiRouteAdapter・single-call-navigator.tsのJSDoc参照)。旧DESTINATION_HINT_
  // ENABLEDフラグは、目的地名を絞り込みクエリに使う旧方式(getFacilities)で
  // 精度が悪化した問題への止血だったが、単一呼び出し方式は目的地名を
  // 検索対象そのもの(ユーザー入力)として扱う設計のため、そのフラグの対象外とする。
  const destinationHintForRoute = input.destinationCoordinates ? input.destinationLabel : null;
  const candidates = await deps.routeProvider.findRailRoutes(
    input.originStationId,
    input.destinationStationId,
    destinationHintForRoute,
    input.destinationCoordinates
  );

  if (candidates.length === 0) {
    return {
      ok: false,
      reason:
        "この区間の鉄道経路を確認できませんでした。時間をおいてもう一度検索するか、別の駅でお試しください。",
    };
  }

  const sorted = sortCandidatesByMode(
    candidates,
    input.mode,
    input.destinationCoordinates
  );
  const chosen = sorted[0];

  if (input.mode === "accessible" && chosen.isAiGenerated) {
    return {
      ok: false,
      reason:
        "バリアフリー経路を確認できません。この区間の経路はAIによる推測のみで、段差やエレベーターの有無が未確認のため、安全な案内ができません。駅係員への確認をおすすめします。",
    };
  }

  const arrivalStation = await deps.stationProvider.getStation(
    input.destinationStationId
  );

  // AI 生成の警告を、一般的な免責文言より先に出す。
  const routeWarnings = [
    ...(chosen.isAiGenerated
      ? [
          "利用路線・所要時間はWeb検索結果による推測です。運行状況の変更等により実際と異なる場合があります。",
        ]
      : []),
    NO_DEPARTURE_TIME_DISCLAIMER,
  ];

  return {
    ok: true,
    routeId: `route_${input.originStationId}_${input.destinationStationId}_${input.mode}`,
    mode: input.mode,
    originName: input.originLabel,
    destinationName: input.destinationLabel,
    arrivalStationName: arrivalStation?.stationName ?? input.destinationStationId,
    arrivalStationCoordinates: arrivalStation
      ? { lat: arrivalStation.latitude, lng: arrivalStation.longitude }
      : null,
    arrivalOperator: arrivalStation?.operator ?? null,
    arrivalStationLines: arrivalStation?.lines ?? [],
    estimatedDurationMinutes: chosen.estimatedDurationMinutes,
    transferCount: chosen.transferCount,
    routeWarnings,
    chosen,
  };
}

/**
 * 選択された経路候補の各鉄道区間について、号車・ドア位置を含む
 * train セグメントを組み立てる。到着区間の号車は ArrivalCarPolicy が決める
 * （unified / forGate / independent / none。直積は表現しない）。
 * 乗換駅へ向かう区間は、乗換通路に近い号車を調べる手段が無いので号車を出さない。
 */
export async function buildTrainSegments(
  chosen: RailRouteCandidate,
  deps: Pick<RouteSearchDeps, "stationProvider">,
  arrivalCarPolicy: ArrivalCarPolicy = { type: "independent" }
): Promise<RouteSegment[]> {
  const segments: RouteSegment[] = [];
  const unresolvedTransferCount = hasUnresolvedTransfers(chosen) ? chosen.transferCount : 0;

  for (const rail of chosen.segments) {
    const { fromStationId, toStationId } = rail;
    const [fromStation, toStation, platforms] = await Promise.all([
      fromStationId ? deps.stationProvider.getStation(fromStationId) : null,
      toStationId ? deps.stationProvider.getStation(toStationId) : null,
      fromStationId ? deps.stationProvider.getPlatforms(fromStationId) : [],
    ]);
    const fromName = fromStation?.stationName ?? rail.fromStationName ?? fromStationId ?? "";
    const toName = toStation?.stationName ?? rail.toStationName ?? toStationId ?? "";
    const platform = platforms.find((p) => p.platformId === rail.platformId);
    const isArrivalSegment = rail.toStationId === chosen.arrivalStationId;
    let boarding: UnifiedBoardingPosition | null = null;
    if (unresolvedTransferCount === 0) {
      if (isArrivalSegment) {
        boarding = await resolveArrivalSegmentBoarding(
          arrivalCarPolicy,
          deps.stationProvider,
          fromStation || rail.fromStationName ? fromName : null,
          toName,
          rail
        );
      } else if (fromStation && toStationId) {
        boarding = await deps.stationProvider.getBoardingPosition(
          fromStation.stationId,
          fromStation.stationName,
          rail.platformId,
          rail.line,
          rail.direction
        );
      }
    }

    segments.push({
      type: "train",
      from: fromName,
      to: toName,
      line: rail.line,
      direction: rail.direction,
      platform: platform?.platformNumber ?? null,
      boardingPosition: boarding
        ? {
            carNumber: boarding.carNumber,
            doorPosition: boarding.doorPosition,
            reason: boarding.reason,
          }
        : null,
      facilities: [],
      instruction: boarding
        ? `${rail.line}で${boarding.carNumber}号車付近に乗車してください。`
        : unresolvedTransferCount > 0
          ? `${rail.line}を乗り継いでください(乗換${unresolvedTransferCount}回)。乗換駅と号車は確認できません。`
          : `${rail.line}に乗車してください。号車情報は確認できません。`,
      confidence: boarding
        ? boarding.confidence
        : unavailableConfidence("推奨号車の情報が不足しています"),
      sourceReferences: [],
      warnings: [],
      ...(unresolvedTransferCount > 0 ? { unresolvedTransferCount } : {}),
    });
  }

  return segments;
}

export function buildTrainSegmentsFromFacilities(
  chosen: RailRouteCandidate,
  deps: Pick<RouteSearchDeps, "stationProvider">,
  facilities: FacilitiesSearchResult
): Promise<RouteSegment[]> {
  if (!facilities.ok) return Promise.resolve([]);
  return buildTrainSegments(chosen, deps, arrivalCarPolicyFrom(facilities.result));
}

export interface FacilitiesBuildSuccess {
  transferSegment: RouteSegment;
  exitSegment: RouteSegment;
  recommendedExit: string;
  facilityRecommendation: FacilityRecommendation;
  elevator: StationFacility | null;
  hasApproximateGuidance: boolean;
  hasAlternativesGuidance: boolean;
  approximateDirectionLabel: string | null;
  arrivalGuide: ArrivalGuide;
  /**
   * 改札に合わせて決めた号車。非 null なら getBoardingPosition を呼ばない。
   * 改札と矛盾する号車を出さないため。
   */
  unifiedBoardingPosition: UnifiedBoardingPosition | null;
  /**
   * 収録カタログ等で改札・出口だけ確定し号車は同一セッションに無いとき true。
   * buildTrainSegments は到着区間の独立 getBoardingPosition を走らせない。
   */
  omitIndependentBoarding: boolean;
  /**
   * 改札＝出口の UX 判定。facilityRecommendation の exit は書き換えない。
   * isScoringBothHit はこれを見ない。
   */
  gateExitRelation: GateExitRelation;
}

export type FacilitiesSearchResult =
  | { ok: true; result: FacilitiesBuildSuccess }
  | { ok: false; reason: string };

export async function buildTransferAndExitSegments(
  candidate: RouteCandidateResult,
  input: RouteSearchInput,
  deps: Pick<RouteSearchDeps, "stationProvider">
): Promise<FacilitiesSearchResult> {
  // 施設名を渡すと「確認できません」が増えたため、既定では渡さない
  // (destination-hint-verification.test.ts で比べられる)。
  const destinationHint =
    process.env.DESTINATION_HINT_ENABLED === "1" && input.destinationCoordinates
      ? input.destinationLabel
      : null;

  // DESTINATION_HINT_ENABLED に関わらず、findRailRoutes と同じヒントを渡す。食い違うと
  // 共有キャッシュのキーが一致せず、Gemini を2回呼ぶ。
  const destinationHintForUnifiedGuide = input.destinationCoordinates
    ? input.destinationLabel
    : null;

  // accessible はエレベーターの有無が要るため、getFacilities を使う。
  let elevator: StationFacility | null = null;
  let escalator: StationFacility | null = null;

  const canTryUnified =
    input.mode !== "accessible" && Boolean(deps.stationProvider.getUnifiedArrivalGuide);

  let unified: UnifiedArrivalGuide | null = null;
  const arrivalOperator = candidate.arrivalOperator;
  const arrivalStationLines = candidate.arrivalStationLines;
  if (canTryUnified) {
    const [originStation, destinationStation] = await Promise.all([
      deps.stationProvider.getStation(input.originStationId),
      deps.stationProvider.getStation(input.destinationStationId),
    ]);
    if (originStation && destinationStation) {
      // 到着駅に接続する最終区間(乗車位置の決定に必要な線区・方面)。
      const arrivalSegment = candidate.chosen.segments[candidate.chosen.segments.length - 1];
      unified = await deps.stationProvider.getUnifiedArrivalGuide!(
        input.destinationStationId,
        destinationStation.stationName,
        destinationStation.operator,
        destinationStation.lines,
        originStation.stationName,
        candidate.chosen.arrivalLine ?? arrivalSegment?.line ?? "",
        arrivalSegment?.direction ?? "",
        destinationHintForUnifiedGuide,
        candidate.arrivalStationCoordinates,
        input.destinationCoordinates,
        originStation.stationId
      );
    }
  }

  let facilityRecommendation: FacilityRecommendation;
  let unifiedWalkingSteps: GuideStep[] | null = null;
  let recommendation: ExitRecommendation;

  if (unified) {
    // 出口が未確認でも、確認できた改札は出す。
    facilityRecommendation = unified.facility;
    unifiedWalkingSteps = unified.walkingSteps;
    const hasExit = facilityCandidatesOf(facilityRecommendation, (pair) => pair.exit).length > 0;
    recommendation = hasExit
      ? { tier: "exact", exit: null, destinationDirectionLabel: null }
      : { tier: "unavailable", exit: null, destinationDirectionLabel: null };
  } else if (canTryUnified) {
    // 費用が増えるだけで、座標の無い施設からは出口を選べないため、getFacilities には進まない。
    facilityRecommendation = { state: "unavailable", reason: "改札・出口の情報が確認できませんでした" };
    recommendation = { tier: "unavailable", exit: null, destinationDirectionLabel: null };
  } else {
    const arrivalFacilities = await deps.stationProvider.getFacilities(
      input.destinationStationId,
      destinationHint
    );
    // 出口→改札の順で選ぶ(逆算)。目的地座標に最も近い出口を選び、その出口の
    // connectedGateId から対応する改札を逆引きする(docs/04_EXIT_SELECTION_DESIGN.md)。
    // 候補集合が不完全(閉世界仮定の誤り)な場合は具体的な出口を名指しせず
    // 方角のみの案内に格下げする(resolveExitRecommendation参照)。到着駅の
    // 中心座標は resolveRouteCandidate で取得済みの candidate から再利用し、
    // ここでの再フェッチは行わない(Promise共有時の重複取得を防ぐため)。
    // exitが確定しなかった場合、gateも「未確定の出口に紐づく改札」を
    // 確信度高く名指しできないため、出口が無ければgateも無しとする。この
    // 座標ベース経路は複数候補を扱わないため、confirmed/unavailableのみになる
    // (alternativesはunified(AI検索)経路でのみ発生する)。
    recommendation = resolveExitRecommendation(
      arrivalFacilities,
      input.destinationCoordinates,
      candidate.arrivalStationCoordinates
    );
    const exit = recommendation.exit;
    const gate = exit ? pickGateForExit(arrivalFacilities, exit) : null;
    elevator = pickFacility(arrivalFacilities, "elevator");
    escalator = pickFacility(arrivalFacilities, "escalator");
    facilityRecommendation = exit
      ? {
          state: "confirmed",
          pair: {
            gate: gate
              ? {
                  name: gate.name,
                  confidence: gate.confidence,
                  provenance: gate.provenance,
                  coordinates: gate.coordinates,
                }
              : null,
            exit: {
              name: exit.name,
              confidence: exit.confidence,
              provenance: exit.provenance,
              coordinates: exit.coordinates,
            },
            reason: null,
          },
        }
      : { state: "unavailable", reason: "出口情報が不足しています" };
  }

  if (input.mode === "accessible" && !elevator) {
    return {
      ok: false,
      reason:
        "バリアフリー経路を確認できません。駅係員への確認をおすすめします。",
    };
  }

  const accessFacility =
    input.mode === "accessible" ? elevator : escalator ?? elevator;

  const gateFacilities = facilityCandidatesOf(facilityRecommendation, (pair) => pair.gate);
  const gateNames = gateFacilities.map((f) => f.name);
  const gateIsAlternatives = facilityRecommendation.state === "alternatives" && gateFacilities.length > 1;

  // 候補が複数のときは、先頭を推奨に見せないよう全候補を並べる。
  const transferSegment: RouteSegment = {
    type: "transfer",
    from: candidate.arrivalStationName,
    to: candidate.arrivalStationName,
    line: null,
    direction: gateNames.length > 0 ? `${gateNames.join(" / ")}方面` : null,
    platform: null,
    boardingPosition: null,
    facilities: accessFacility
      ? [
          {
            facilityType: accessFacility.facilityType,
            name: accessFacility.name,
            confidence: accessFacility.confidence,
          },
        ]
      : [],
    instruction:
      gateNames.length === 0
        ? "改札は確認できません。"
        : gateIsAlternatives
          ? `利用できる改札: ${gateNames.join(" / ")}(いずれか。現地の案内表示でご確認ください)。`
          : `${gateNames[0]}へ向かってください。`,
    // 改札自体が未確定(実在するかどうか未確認)の場合は、常にunavailable
    // (確認不能)として扱う。lowは「実在は確認済みだが検証度が低い」ケース専用
    // であり、未確認をlowとして扱うと過大な確信度になる。
    confidence:
      gateFacilities.length === 0
        ? unavailableConfidence("改札情報が不足しています")
        : combinedFacilityConfidence(gateFacilities.map((f) => f.confidence)),
    sourceReferences: [],
    warnings: [],
  };

  const exitFacilities = facilityCandidatesOf(facilityRecommendation, (pair) => pair.exit);
  const exitNames = exitFacilities.map((f) => f.name);
  const exitIsAlternatives = facilityRecommendation.state === "alternatives" && exitFacilities.length > 1;
  const arrivalLine = candidate.chosen.segments[candidate.chosen.segments.length - 1]?.line ?? null;
  const catalogRow = lookupCatalogStation(
    catalogStationNameFrom({
      stationName: candidate.arrivalStationName,
      stationId: input.destinationStationId,
    })
  );
  const gateExitRelation = classifyGateExitRelation({
    gateNames,
    exitNames,
    arrivalLine,
    arrivalOperator,
    stationLines: arrivalStationLines,
    knownSeparateExitCount:
      unified?.knownSeparateExitCount ??
      (catalogRow
        ? countKnownSeparateExits(catalogRow.facilities, candidate.arrivalStationCoordinates)
        : null),
  });
  const exitPresentation = exitPresentationFor(gateExitRelation, {
    exitNames,
    gateNames,
    exitIsAlternatives,
    connectionUnverified: isGateExitConnectionUnverified(facilityRecommendation),
    directionLabel:
      recommendation.tier === "approximate" ? recommendation.destinationDirectionLabel : null,
  });

  const exitSegment: RouteSegment = {
    type: "exit",
    from: candidate.arrivalStationName,
    to: candidate.arrivalStationName,
    line: null,
    direction: null,
    platform: null,
    boardingPosition: null,
    facilities:
      gateExitRelation.kind === "gate_equals_exit"
        ? gateFacilities.map((f) => ({
            facilityType: "exit" as const,
            name: f.name,
            confidence: f.confidence,
          }))
        : exitFacilities.map((f) => ({
            facilityType: "exit" as const,
            name: f.name,
            confidence: f.confidence,
          })),
    instruction: exitPresentation.instruction,
    confidence:
      gateExitRelation.kind === "gate_equals_exit"
        ? combinedFacilityConfidence(gateFacilities.map((f) => f.confidence))
        : exitFacilities.length === 0
          ? unavailableConfidence("出口情報が不足しています")
          : combinedFacilityConfidence(exitFacilities.map((f) => f.confidence)),
    sourceReferences: [],
    warnings: [],
  };

  const recommendedExit = exitPresentation.recommendedExit;

  const hasApproximateGuidance = recommendation.tier === "approximate";
  const hasAlternativesGuidance = facilityRecommendation.state === "alternatives";

  const resultWithoutArrivalGuide: Omit<FacilitiesBuildSuccess, "arrivalGuide"> = {
    transferSegment,
    exitSegment,
    recommendedExit,
    facilityRecommendation,
    elevator,
    hasApproximateGuidance,
    hasAlternativesGuidance,
    approximateDirectionLabel: hasApproximateGuidance ? recommendation.destinationDirectionLabel : null,
    // 統合生成がgateを基準に決めた乗車位置(2026-07-20追加)。buildTrainSegments
    // 側の独立した乗車位置生成(getBoardingPosition)と不整合が起きないよう、
    // これが取れている場合はそちらを優先させる(searchRouteGuide参照)。
    // gateFacilities(重複排除済み)が1件のときのみ採用する(2026-07-22修正:
    // alternatives(複数候補)の場合、どの改札を基準にした号車か一意に定まらない
    // ため、単一断定の号車を案内すると不適切な組合せになりうる。Codexレビュー
    // 指摘のガードレール: 号車は候補ごとに紐付けられない限り単一の断定的な
    // 案内文に接続しない。判定はfacilityRecommendation.stateではなく重複排除後の
    // gateFacilities件数で行う: 「改札A+出口X」「改札A+出口Y」のように出口だけ
    // 複数(state="alternatives")でも改札自体は実質1択のケースでは、号車を
    // 不要に握りつぶさない/ai-review指摘、Codex参照)。
    unifiedBoardingPosition: unified && gateFacilities.length === 1 ? unified.boardingPosition : null,
    omitIndependentBoarding: Boolean(unified?.omitIndependentBoarding),
    gateExitRelation,
  };

  // ここで1度だけ生成する(POST API経由・ストリーミング表示経由のどちらから
  // 呼ばれても、この関数を通る限り必ずarrivalGuideが載る。searchRouteGuideは
  // これを再生成せず結果をそのまま使うことで、AI呼び出しの重複を防ぐ)。
  const arrivalGuide = await buildArrivalGuide(
    resultWithoutArrivalGuide,
    input.destinationStationId,
    candidate.arrivalStationName,
    candidate.arrivalStationCoordinates,
    input.mode,
    Boolean(candidate.chosen.isAiGenerated),
    deps.stationProvider,
    unifiedWalkingSteps
  );

  return {
    ok: true,
    result: { ...resultWithoutArrivalGuide, arrivalGuide },
  };
}

export function computeConfidenceSummary(
  trainSegments: RouteSegment[],
  facilities: FacilitiesBuildSuccess,
  mode: RouteMode
): RouteConfidenceSummary {
  const gateConfidences = facilityCandidatesOf(facilities.facilityRecommendation, (p) => p.gate).map(
    (f) => f.confidence
  );
  const exitConfidences = facilityCandidatesOf(facilities.facilityRecommendation, (p) => p.exit).map(
    (f) => f.confidence
  );
  return {
    // 号車を案内していない区間は数えない。1つも無ければ unavailable になる。
    boardingPosition: worstConfidenceLevel(
      trainSegments.filter((s) => s.boardingPosition).map((s) => s.confidence)
    ),
    transferGuide: trainSegments.some((s) => s.unresolvedTransferCount)
      ? "unavailable"
      : worstConfidenceLevel([facilities.transferSegment.confidence]),
    gate: worstConfidenceLevel(gateConfidences),
    exit:
      facilities.gateExitRelation.kind === "gate_equals_exit"
        ? worstConfidenceLevel(gateConfidences)
        : worstConfidenceLevel(exitConfidences),
    accessibility:
      mode === "accessible" ? facilities.elevator?.confidence.level ?? "unavailable" : null,
  };
}

export function computeKeyInstruction(
  trainSegments: RouteSegment[],
  facilities: FacilitiesBuildSuccess
): KeyInstruction {
  const firstBoarding = trainSegments.find((s) => s.boardingPosition);
  const boardingStation = trainSegments.length > 1 && firstBoarding ? `${firstBoarding.from}で` : "";

  const gateNames = facilityCandidatesOf(facilities.facilityRecommendation, (p) => p.gate).map(
    (f) => f.name
  );
  const exitNames = facilityCandidatesOf(facilities.facilityRecommendation, (p) => p.exit).map(
    (f) => f.name
  );
  const exitPresentation = exitPresentationFor(facilities.gateExitRelation, {
    exitNames,
    gateNames,
    exitIsAlternatives:
      facilities.facilityRecommendation.state === "alternatives" && exitNames.length > 1,
    directionLabel: facilities.approximateDirectionLabel,
  });

  const keyInstructionParts = [
    firstBoarding?.boardingPosition
      ? `${boardingStation}${firstBoarding.boardingPosition.carNumber}号車付近に乗車`
      : "乗車位置は確認できません",
    gateNames.length > 0 ? gateNames.join(" / ") : "改札は確認できません",
    exitPresentation.keyExitPhrase,
  ];

  return { text: keyInstructionParts.join("、") + "。" };
}

export async function searchRouteGuide(
  input: RouteSearchInput,
  deps: RouteSearchDeps
): Promise<RouteSearchResult> {
  const candidateResult = await resolveRouteCandidate(input, deps);
  if (!candidateResult.ok) {
    return candidateResult;
  }

  // accessibleモードは統合生成を使わない(canTryUnified参照)ため、
  // buildTrainSegmentsがunifiedBoardingPositionに依存することは無く、
  // Phase 3(2026-07-20 fixture廃止対策)時点の並列実行を維持できる
  // (経路生成(最大115秒)+ max(号車, 改札出口)(最大115秒))。
  //
  // accessible以外のモードは、buildTransferAndExitSegments(改札・出口・
  // 統合生成)を先に解決し、そのunifiedBoardingPositionをbuildTrainSegments
  // へ渡す(2026-07-20 fix/unified-guide-boarding-and-operator-
  // disambiguation)。統合生成がgateを基準に既に決めた乗車位置がある場合、
  // buildTrainSegments側の独立した乗車位置生成(AI呼び出し)は行わずそのまま
  // 採用する(西谷駅→横浜駅の不整合防止。実機検証済み)。unified 政策では
  // 追加の号車 AI は走らない。収録 BothHit(forGate)は改札条件付き号車 Gemini
  // を trains 側で1回足す。全体の時間は search-deadline.ts の期限で抑える。
  // 出口未確認で independent に落ちた場合も号車 AI が1回走る。
  let facilitiesOutcome: FacilitiesSearchResult;
  let trainSegments: RouteSegment[];
  if (input.mode === "accessible") {
    [trainSegments, facilitiesOutcome] = await Promise.all([
      buildTrainSegments(candidateResult.chosen, deps),
      buildTransferAndExitSegments(candidateResult, input, deps),
    ]);
  } else {
    facilitiesOutcome = await buildTransferAndExitSegments(candidateResult, input, deps);
    trainSegments = await buildTrainSegmentsFromFacilities(
      candidateResult.chosen,
      deps,
      facilitiesOutcome
    );
  }
  if (!facilitiesOutcome.ok) {
    return facilitiesOutcome;
  }

  const segments: RouteSegment[] = [
    ...trainSegments,
    facilitiesOutcome.result.transferSegment,
    facilitiesOutcome.result.exitSegment,
  ];

  const confidenceSummary = computeConfidenceSummary(
    trainSegments,
    facilitiesOutcome.result,
    input.mode
  );
  const keyInstruction = computeKeyInstruction(trainSegments, facilitiesOutcome.result);

  const now = new Date();

  return {
    ok: true,
    route: {
      routeId: candidateResult.routeId,
      mode: candidateResult.mode,
      summary: {
        originName: candidateResult.originName,
        destinationName: candidateResult.destinationName,
        arrivalStationName: candidateResult.arrivalStationName,
        recommendedExit: facilitiesOutcome.result.recommendedExit,
        estimatedDurationMinutes: candidateResult.estimatedDurationMinutes,
        transferCount: candidateResult.transferCount,
        walkingDistanceMeters: approximateWalkingDistanceMeters(
          candidateResult.arrivalStationCoordinates,
          input.destinationCoordinates
        ),
      },
      keyInstruction,
      segments,
      arrivalGuide: facilitiesOutcome.result.arrivalGuide,
      confidenceSummary,
      warnings: candidateResult.routeWarnings,
      generatedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ONE_HOUR_MS).toISOString(),
    },
  };
}

type RouteCandidateLike = {
  transferCount: number;
  estimatedDurationMinutes: number;
  /**
   * 候補ごとの到着駅座標(任意)。現行のRouteProviderPort実装はいずれも
   * 単一の到着駅のみを候補として返すため通常はundefined。徒歩距離(近似)
   * タイブレークに使い、無ければそのタイブレークをスキップする。
   */
  arrivalStationCoordinates?: Coordinates | null;
};

/**
 * sortByStages の1段分の定義。keyが数値を返す候補群を昇順に並べ、差が
 * tieThreshold以下の連続する候補を「同着グループ」としてまとめ、次の段の
 * 比較に委ねる(tieThreshold=0なら完全一致のみを同着とする)。
 *
 * 注意: 「差がtieThreshold以下なら同着」という関係は推移律を満たさない
 * (A・Bの差が閾値内、B・Cの差も閾値内でも、A・Cの差は閾値を超えうる)。
 * ペアごとの比較関数でこれを直接表現すると Array.prototype.sort の前提
 * (比較関数は推移的であること)を満たさず、入力順序によって結果が変わる
 * 不具合になる(コードレビューで指摘された問題)。sortByStagesは同着判定を
 * 「昇順に並べた後、連続する区間の先頭(その区間内の最小値)を基準にした
 * 差」で行うことでこれを避けている。基準を区間内で固定するため、以降の
 * 判定はその基準からの片方向の差のみになり、常に推移的な結果になる
 * (基準の選び方に依存するグルーピングの粗さは残るが、決定的で安定した
 * 順序が得られることを優先する)。
 */
interface SortStage<T> {
  key: (item: T) => number | null;
  tieThreshold: number;
}

/** key が null の候補が1つでもある段は、比較できないので飛ばす。 */
function sortByStages<T>(items: T[], stages: SortStage<T>[]): T[] {
  if (stages.length === 0 || items.length <= 1) return items;

  const [stage, ...restStages] = stages;
  const keys = items.map(stage.key);
  if (keys.some((k) => k === null)) {
    return sortByStages(items, restStages);
  }
  const numericKeys = keys as number[];

  const indices = items.map((_, i) => i);
  indices.sort((i, j) => numericKeys[i] - numericKeys[j]);

  const result: T[] = [];
  let i = 0;
  while (i < indices.length) {
    // 区間の基準値はその区間で最初に現れる(=最小の)値に固定する。以降は
    // この基準との差だけをtieThresholdと比較するため、区間の分け方が
    // ペアごとの比較に依存せず常に一意に決まる(推移律を満たす)。
    const anchor = numericKeys[indices[i]];
    let j = i + 1;
    while (j < indices.length && numericKeys[indices[j]] - anchor <= stage.tieThreshold) {
      j++;
    }
    const group = indices.slice(i, j).map((idx) => items[idx]);
    result.push(...sortByStages(group, restStages));
    i = j;
  }
  return result;
}

function makeWalkingDistanceKey<T extends RouteCandidateLike>(
  destinationCoordinates: Coordinates | null
): (item: T) => number | null {
  return (item) =>
    approximateWalkingDistanceMeters(item.arrivalStationCoordinates, destinationCoordinates);
}

export function sortCandidatesByMode<T extends RouteCandidateLike>(
  candidates: T[],
  mode: RouteMode,
  destinationCoordinates: Coordinates | null
): T[] {
  const walkingDistanceStage: SortStage<T> = {
    key: makeWalkingDistanceKey<T>(destinationCoordinates),
    tieThreshold: 0,
  };
  const transferCountStage: SortStage<T> = {
    key: (c) => c.transferCount,
    tieThreshold: 0,
  };
  const durationStage: SortStage<T> = {
    key: (c) => c.estimatedDurationMinutes,
    tieThreshold: DURATION_TIE_THRESHOLD_MINUTES,
  };

  if (mode === "fastest") {
    return sortByStages(candidates, [durationStage, transferCountStage, walkingDistanceStage]);
  }

  return sortByStages(candidates, [transferCountStage, durationStage, walkingDistanceStage]);
}
