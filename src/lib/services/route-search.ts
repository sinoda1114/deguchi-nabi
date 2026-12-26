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
/**
 * 出発時刻を指定できないこのアプリの検索全般に常時付与する免責文言。
 * このアプリには departureTime に相当する概念が無く、常に「出発時刻未指定」の
 * 通常時経路案内であるため、モードやAI生成有無に関わらず必ず warnings に含める。
 */
export const NO_DEPARTURE_TIME_DISCLAIMER =
  "この案内は通常時の経路情報です。実際の到着番線・最適な乗車位置は、利用日時や運行状況によって異なる場合があります。";
export type { Coordinates };

export interface RouteSearchInput {
  originStationId: string;
  originLabel: string;
  destinationStationId: string;
  destinationLabel: string;
  /**
   * 目的地(place由来)の座標。目的地に応じた出口選定(docs/04_EXIT_SELECTION_DESIGN.md)
   * に使う。目的地が駅そのもの(station由来)の場合は座標を持たないため null。
   */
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

/**
 * 経路候補の選定結果。ストリーミング表示では、これが確定した時点で
 * ヘッダー・出発地/目的地・所要時間等をすぐに描画できる
 * (号車・改札・出口の解決を待つ必要がない)。
 */
export interface RouteCandidateResult {
  ok: true;
  routeId: string;
  mode: RouteMode;
  originName: string;
  destinationName: string;
  arrivalStationName: string;
  /**
   * 到着駅の中心座標。出口の方角判定(resolveExitRecommendation)に使う。
   * resolveRouteCandidate で既に取得済みの arrivalStation から作るため、
   * buildTransferAndExitSegments 側での再フェッチを避けられる。
   */
  arrivalStationCoordinates: Coordinates | null;
  /** 到着駅の事業者。HeartRails では空文字になりうる。 */
  arrivalOperator: string | null;
  /** 到着駅の路線一覧。改札＝出口判定の地下鉄文脈に使う。 */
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

/**
 * 経路候補を取得し、モードに応じて最適な候補を選ぶ。
 * (searchRouteGuide の先頭部分をそのまま抽出したもの)
 */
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

  // このアプリには出発時刻を指定する概念自体が存在しない(常に「出発時刻未指定」の
  // 検索)ため、NO_DEPARTURE_TIME_DISCLAIMERはモード・AI生成有無に関わらず常に含める。
  // AI生成警告は「この経路情報自体の確からしさ」に関する既存の警告のため、
  // より一般的な免責文言より先に出す(既存テストが routeWarnings[0] に
  // AI警告を期待しているため、順序を変えない)。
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
  /**
   * 改札・出口の3状態(confirmed/alternatives/unavailable、2026-07-22追加)。
   * gate/exitを個別のStationFacility|nullで持つ設計から置き換えた。「Aまたは
   * B」のように2択には絞れているが1つに断定できない情報を、alternatives
   * 状態として隠さず保持する(Fable 5・Codexの独立レビューで一致した結論)。
   */
  facilityRecommendation: FacilityRecommendation;
  elevator: StationFacility | null;
  /**
   * 出口・改札が方角のみの案内(tier: "approximate")に格下げされたか。
   * ページ上部で1回だけ注記を出すために使う(segment単位では繰り返さない)。
   */
  hasApproximateGuidance: boolean;
  /**
   * facilityRecommendation.state === "alternatives" かどうか。
   * ページ上部で1回だけ「複数候補があります」の注記を出すために使う
   * (FacilitiesWarningBadges.tsx参照。hasApproximateGuidanceと同じ設計)。
   */
  hasAlternativesGuidance: boolean;
  /**
   * hasApproximateGuidanceがtrueの場合のみ、目的地の方角(8方位ラベル)。
   * 改札名・出口名の代わりには使わない、あくまで「推奨方向」として独立に
   * 提示するための値(computeKeyInstruction・UI双方で同じ扱いを徹底する)。
   */
  approximateDirectionLabel: string | null;
  /**
   * gate/exitの解決結果+AI生成の改札後導線から組み立てた詳細ステップ列。
   * buildTransferAndExitSegments内で1度だけ生成し(AI呼び出しの重複防止)、
   * searchRouteGuideはこれを再生成せずそのまま使う。
   */
  arrivalGuide: ArrivalGuide;
  /**
   * 統合生成(gateを基準に決定)が返した乗車位置(2026-07-20追加)。統合生成が
   * 使われなかった/出口を確認できなかった場合はnull。buildTrainSegmentsは
   * これが非nullの区間では独立した乗車位置生成(getBoardingPosition)を
   * 呼ばず、この値をそのまま採用する(gateと矛盾しない号車にするため)。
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

/**
 * 到着駅の改札・出口・エレベーター情報を取得し、transfer/exit セグメントを組み立てた結果。
 * RouteDiagramSection / ConfidenceSummarySection / RouteOverviewContent /
 * RouteTimelineDiagramSection / FacilitiesWarningBadges が共有する Promise の型として使う。
 */
export type FacilitiesSearchResult =
  | { ok: true; result: FacilitiesBuildSuccess }
  | { ok: false; reason: string };

/**
 * 到着駅の改札・出口・エレベーター情報から transfer/exit セグメントを組み立てる
 * (searchRouteGuide の到着駅 facilities 解決部分をそのまま抽出)。
 */
export async function buildTransferAndExitSegments(
  candidate: RouteCandidateResult,
  input: RouteSearchInput,
  deps: Pick<RouteSearchDeps, "stationProvider">
): Promise<FacilitiesSearchResult> {
  // 目的地がplace由来(施設等)の場合、施設名を検索ヒントとしてgetFacilitiesへ
  // 渡す設計だったが、本番同一構成でのE2E検証(西谷駅→kawara CAFE&DINING横浜店等)で
  // hint有りの方が駅全体検索より改札・出口の確認精度が悪化する(すべて
  // 「確認できません」になる)ことを確認した。絞り込み型の指示文言("最も近い
  // 改札・出口を優先して調べて")が、既存の保守的ルール("確認できない設備は
  // 創作しない")と相互作用し、目的地との近さを確認できない場合に駅全体の
  // 回答まで抑制してしまうのが原因と推定している(council議論)。
  //
  // 検証ゲート(destination-hint-verification.test.ts)で「hint有り≧hint無し」を
  // 確認できるまで、DESTINATION_HINT_ENABLED環境変数でヒント注入自体を
  // デフォルトOFFにして止血する。フラグOFF時はgetFacilities呼び出し自体が
  // destinationHint=nullになり、AiStationAdapterのキャッシュ照合・
  // レートリミッタも含めてこの機能導入前と完全に同一の挙動になる。
  const destinationHint =
    process.env.DESTINATION_HINT_ENABLED === "1" && input.destinationCoordinates
      ? input.destinationLabel
      : null;

  // 単一呼び出し方式(single-call-navigator.ts、getUnifiedArrivalGuide経由)向けの
  // 目的地ヒントは、上記destinationHintとは別に、DESTINATION_HINT_ENABLEDフラグに
  // 関わらず常に渡す。上記フラグは旧方式(getFacilitiesへのヒント注入)で精度が
  // 悪化した問題への止血であり、単一呼び出し方式は目的地名を検索対象そのもの
  // (ユーザー入力)として扱う別設計のため対象外(resolveRouteCandidateの
  // destinationHintForRouteと同じ理由)。
  //
  // 重要: findRailRoutes(resolveRouteCandidate内)にはdestinationHintForRouteを
  // 渡しているため、ここでフラグ経由のdestinationHint(既定でnull)を使うと、
  // 同じ区間でも2つの呼び出しの目的地ヒントが食い違い、getSharedSingleCall
  // NavigatorGuideのキャッシュキーが一致せずGeminiを2回呼んでしまう
  // (実機レビューで発覚、single-call-navigator.tsのキャッシュ設計が無効化される)。
  const destinationHintForUnifiedGuide = input.destinationCoordinates
    ? input.destinationLabel
    : null;

  // 駅・出口はAI生成facilities一覧が座標を持たないため
  // resolveExitRecommendationの座標ベース選定の対象外になり、常に
  // hasApproximateGuidance(方角のみ)以下に落ちる構造的な限界があった
  // (council議論2026-07-20)。座標マッチングを経由せず改札・出口・徒歩ルートを
  // 直接AIに回答させる統合生成(unified-arrival-guide-generation.ts)を、
  // accessibleモード以外に限って試す(accessibleモードはエレベーター有無の
  // 確定が必須のため、統合生成が取得しないelevator/escalatorを取りに行く
  // 旧方式(getFacilities)を使う)。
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
    // 改札・出口は互いに独立して採否を判定する(2026-07-21実機発覚: 単一呼び出し
    // 方式(single-call-navigator.ts)へ移行後、旧「exitが確認できた場合のみ
    // gateも採用する」ロジックのままだと、改札名だけ確信度高く抽出できていても
    // 出口が同じ応答内でたまたま未確認だった場合にgateごと丸ごと「確認できません」
    // にしてしまう不具合が発生した(西谷駅→kawara CAFE&DINING横浜店で再現)。
    // 単一呼び出し方式では改札・出口は同じ検索セッションから独立した事実として
    // 抽出されるため、「存在する情報は必ず出す、隠さない」という既定方針を
    // 改札・出口の組み合わせ判定にも一貫して適用する(facility自体が既に
    // single-call-navigator.tsでこの方針に沿って3状態判定済み)。
    facilityRecommendation = unified.facility;
    unifiedWalkingSteps = unified.walkingSteps;
    const hasExit = facilityCandidatesOf(facilityRecommendation, (pair) => pair.exit).length > 0;
    recommendation = hasExit
      ? { tier: "exact", exit: null, destinationDirectionLabel: null }
      : { tier: "unavailable", exit: null, destinationDirectionLabel: null };
  } else if (canTryUnified) {
    // 統合生成を試みたが出口を確認できなかった場合、旧方式(getFacilities、
    // AI生成2回)へはフォールバックせず「確認できません」のまま返す
    // (/security-review指摘、Medium: フォールバックすると1リクエストで
    // 統合生成+旧方式の計4回の課金対象AI呼び出しが発生しうる。IPレートリミット
    // はリクエスト数のみをカウントしAIコストを見ていないため、同じ日次予算内で
    // 達成可能なコスト消費が実質倍増してしまう。canGenerateNarrativeと同じ
    // 「1リクエストで2系統のAI呼び出しを重ねない」というコスト濫用対策の
    // 考え方を踏襲する。旧方式にフォールバックしても、座標を持たないAI生成
    // facilityでは同じ理由でほぼ確実に「確認できません」に落ちるため、
    // 追加コストに見合うだけの効果も期待しにくい)。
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

  // 改札自体が実在未確認(gateNames.length === 0)の場合のみ「確認できません」と
  // 明示する。実在する場合はconfidenceで隠さず必ず改札名を表示する(隠す設計から、
  // 常に値を出す設計への転換。実機検証でユーザーから「隠す」設計への強い不満が
  // 出たことを受けた再設計)。alternatives(複数候補)の場合は候補名を"/"区切りで
  // 列挙し、「いずれか」であることを明示する(先頭候補を暗黙の推奨に見せない)。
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

  // exitが実在確認できている場合は、confidenceで隠さず必ず出口名を表示する。
  // 以前は"high_risk"種別としてconfidence.levelがmedium未満なら非表示にして
  // いたが、これが原因で改札・出口情報の大半が「確認できません」表示になり、
  // 実機検証でユーザーから強い不満が出た。第三者レビューの結論
  // (guide-step-visibility.ts参照)を受け、「隠す」のではなく「存在する情報は
  // 必ず出す」設計に転換した。上部サマリー「利用出口」(RouteExitStat.tsx、
  // overview-field.ts経由)・「ルートの流れ」タイムライン(route-timeline-
  // nodes.ts)・このexitSegmentの3箇所とも同じ基準(実在すれば表示、confidence
  // では隠さない)に揃えている。alternatives(複数候補)の場合も同様に全候補を
  // 隠さず列挙する(2026-07-22、「AまたはB」を丸ごと非表示にしていた問題への対応)。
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
    // 具体的な出口名を確認できていない場合のみ「確認できません」と明示する。
    // 方角(◯◯側)を出口名の代用として表示しない設計は維持する(方角は
    // hasApproximateGuidance/approximateDirectionLabel経由で「推奨方向」として
    // 別途提示する)。改札＝出口のときは失敗文を出さない。
    instruction: exitPresentation.instruction,
    // 出口自体が未確定(実在するかどうか未確認)の場合は、常にunavailable
    // (確認不能)として扱う。実在する場合は、実際のconfidenceをそのまま
    // 保持する(confidenceSummary.exit等との整合を保つため)。
    // 改札＝出口のときは改札の信頼度を出口欄に使う(確認不能にしない)。
    confidence:
      gateExitRelation.kind === "gate_equals_exit"
        ? combinedFacilityConfidence(gateFacilities.map((f) => f.confidence))
        : exitFacilities.length === 0
          ? unavailableConfidence("出口情報が不足しています")
          : combinedFacilityConfidence(exitFacilities.map((f) => f.confidence)),
    sourceReferences: [],
    warnings: [],
  };

  // 方角(◯◯側)を出口名の代用にしない。実際の出口名を確認できなければ
  // 「確認できません」と明示する。alternatives時は「A / B(いずれか)」と表示する。
  // 改札＝出口の recommendedExit は改札固有名ではなく「この改札が出口です」。
  const recommendedExit = exitPresentation.recommendedExit;

  // 統合生成使用時はrecommendationを常にtier: "exact"として組み立てているため
  // (上記参照)、この判定は自動的にfalseになる。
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

/**
 * 情報単位ごとの confidence をまとめる(searchRouteGuide の集約ロジックをそのまま抽出)。
 */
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

/**
 * 見出し用の案内文言を組み立てる(searchRouteGuide の文言組み立てロジックをそのまま抽出)。
 */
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

  // 改札・出口は具体的な名称が確認できた場合のみ名指しする。方角は
  // 改札名・出口名の代わりには使わず、exitPresentation が推奨方向を付記する。
  const keyInstructionParts = [
    firstBoarding?.boardingPosition
      ? `${boardingStation}${firstBoarding.boardingPosition.carNumber}号車付近に乗車`
      : "乗車位置は確認できません",
    gateNames.length > 0 ? gateNames.join(" / ") : "改札は確認できません",
    exitPresentation.keyExitPhrase,
  ];

  return { text: keyInstructionParts.join("、") + "。" };
}

/**
 * 経路検索全体をまとめて実行するラッパー。POST API(/api/routes/search)から
 * 引き続き利用される(挙動不変)。ストリーミング表示を行う /routes/result では
 * 代わりに resolveRouteCandidate / buildTrainSegments / buildTransferAndExitSegments を
 * 個別に呼び出す。
 */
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
        // 到着駅座標と目的地座標からの直線距離(近似値)。目的地がstation由来で
        // destinationCoordinatesが無い場合はnullのまま(既存の「座標が無ければ
        // 比較・案内をスキップする」パターンに倣う)。
        walkingDistanceMeters: approximateWalkingDistanceMeters(
          candidateResult.arrivalStationCoordinates,
          input.destinationCoordinates
        ),
      },
      keyInstruction,
      segments,
      // buildTransferAndExitSegments内で既に1度だけ生成済み(AI呼び出しの
      // 重複防止のため、ここでは再生成せずそのまま使う)。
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

/**
 * 複数の SortStage を優先順位順に適用して並び替える。各段でkeyがnullを
 * 返す候補が1つでもあれば、その段の判定は比較不能としてスキップし
 * (既存の「座標が無ければ比較をスキップする」パターンに倣う)、元の
 * 相対順序を保ったまま次の段に進む。全ての段で同着のまま決着しなかった
 * 候補は、Array.prototype.sortがES2019以降安定ソートであることを利用し、
 * 元の配列順序を維持する。
 */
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

/**
 * 徒歩距離(近似)の比較キーを作る。destinationCoordinatesが無い、または
 * 候補が到着駅座標を持たない場合はnull(比較不能、この段をスキップ)を返す。
 */
function makeWalkingDistanceKey<T extends RouteCandidateLike>(
  destinationCoordinates: Coordinates | null
): (item: T) => number | null {
  return (item) =>
    approximateWalkingDistanceMeters(item.arrivalStationCoordinates, destinationCoordinates);
}

/**
 * 経路候補をモードに応じた多段タイブレークで並び替える。
 * - fastest: 所要時間 → 乗換回数 → 徒歩距離(近似)
 * - easy/accessible: 乗換回数 → 所要時間 → 徒歩距離(近似)
 * 所要時間の段は DURATION_TIE_THRESHOLD_MINUTES 以内の差を「同程度」として
 * 決着させないため、所要時間が同程度なグループ内は実質的に次のタイブレーク
 * (徒歩距離、または乗換回数)で決まる。徒歩距離はarrivalStationCoordinates/
 * destinationCoordinatesのいずれかが無い候補では比較をスキップする。
 */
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

  // easy/accessible: 乗換回数の少なさを優先(段差回避の判断は上位の facility
  // チェックで行う)。乗換回数が同じ場合は所要時間、それも同程度なら
  // 徒歩距離(近似)で決着させる。
  return sortByStages(candidates, [transferCountStage, durationStage, walkingDistanceStage]);
}
