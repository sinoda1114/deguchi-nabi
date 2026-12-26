import type { FacilitiesBuildSuccess } from "./route-search";
import type { ArrivalGuide, GuideStep, GuideStepType, RouteMode } from "@/lib/domain/route";
import type { Coordinates } from "@/lib/domain/station";
import type { StationProviderPort } from "@/lib/integrations/station-provider/StationProviderPort";
import { capConfidenceForProvenance } from "@/lib/domain/confidence";
import type { FacilityPair, FacilityRecommendation, NamedFacility } from "@/lib/domain/facility-recommendation";
import { facilityCandidatesOf, isGateExitConnectionUnverified } from "@/lib/domain/facility-recommendation";
import { CONNECTION_UNVERIFIED_NOTICE, exitPresentationFor } from "@/lib/domain/gate-exit-relation";
import { combinedFacilityConfidence } from "./confidence-engine";
import { isGuideStepVisible } from "./guide-step-visibility";

/** 候補が複数のときは全候補名を title につなげ、confidence は最も慎重な値を使う。 */
function buildFacilityGuideStep(
  type: GuideStepType,
  facilityRecommendation: FacilityRecommendation,
  pick: (pair: FacilityPair) => NamedFacility | null,
  confirmedInstructionFor: (name: string) => string,
  alternativesLabel: string
): GuideStep | null {
  const facilities = facilityCandidatesOf(facilityRecommendation, pick);
  if (facilities.length === 0) return null;

  const provenance = facilities[0].provenance ?? "ai_inferred";
  const isAlternatives = facilityRecommendation.state === "alternatives" && facilities.length > 1;
  const title = facilities.map((f) => f.name).join(" / ");
  const combined = combinedFacilityConfidence(facilities.map((f) => f.confidence));

  return {
    type,
    title,
    instruction: isAlternatives
      ? `${alternativesLabel}: ${title}(いずれか。現地の案内表示でご確認ください)。`
      : confirmedInstructionFor(title),
    landmarks: [],
    confidence: { ...combined, level: capConfidenceForProvenance(combined.level, provenance) },
    provenance,
  };
}

/**
 * 経路が AI 生成のときは必ず false。今の経路はすべて AI 生成なので、呼ばれても生成しない。
 * バリアフリーは段差を考えずに案内する恐れがあり、AI が推測した改札と出口の間は
 * 推測を重ねることになるため、どちらも生成しない。
 */
function canGenerateNarrative(
  result: Pick<FacilitiesBuildSuccess, "facilityRecommendation">,
  mode: RouteMode,
  isRouteAiGenerated: boolean
): boolean {
  if (mode === "accessible") return false;
  if (isRouteAiGenerated) return false;
  if (result.facilityRecommendation.state !== "confirmed") return false;
  const { gate, exit } = result.facilityRecommendation.pair;
  if (!gate || !exit) return false;
  const gateProvenance = gate.provenance ?? "ai_inferred";
  const exitProvenance = exit.provenance ?? "ai_inferred";
  return gateProvenance !== "ai_inferred" && exitProvenance !== "ai_inferred";
}

/** 徒歩ステップは「目的地に到着」で終わるため、出口より後に置く。 */
export async function buildArrivalGuide(
  result: Pick<
    FacilitiesBuildSuccess,
    "facilityRecommendation" | "approximateDirectionLabel" | "gateExitRelation"
  >,
  arrivalStationId: string,
  arrivalStationName: string,
  arrivalStationCoordinates: Coordinates | null,
  mode: RouteMode,
  isRouteAiGenerated: boolean,
  stationProvider: Pick<StationProviderPort, "getArrivalGuideNarrativeSteps">,
  unifiedWalkingSteps: GuideStep[] | null = null
): Promise<ArrivalGuide> {
  const steps: GuideStep[] = [];

  const gateStep = buildFacilityGuideStep(
    "ticket_gate",
    result.facilityRecommendation,
    (pair) => pair.gate,
    (name) => `${name}を利用してください。`,
    "利用できる改札"
  );
  if (gateStep) steps.push(gateStep);

  const connectionNotice = isGateExitConnectionUnverified(result.facilityRecommendation)
    ? CONNECTION_UNVERIFIED_NOTICE
    : "";
  const exitStep = buildFacilityGuideStep(
    "street_exit",
    result.facilityRecommendation,
    (pair) => pair.exit,
    (name) => `${name}から地上へ出てください。${connectionNotice}`,
    "利用できる出口"
  );
  if (exitStep) {
    steps.push(exitStep);
  } else if (result.gateExitRelation?.kind === "gate_equals_exit" && gateStep) {
    const presentation = exitPresentationFor(result.gateExitRelation, {
      exitNames: [],
      gateNames: [gateStep.title],
      exitIsAlternatives: false,
      directionLabel: result.approximateDirectionLabel,
    });
    steps.push({
      type: "street_exit",
      title: presentation.recommendedExit,
      instruction: presentation.instruction,
      landmarks: [],
      confidence: gateStep.confidence,
      provenance: gateStep.provenance,
    });
  }

  if (unifiedWalkingSteps !== null) {
    steps.push(...unifiedWalkingSteps);
  } else if (
    canGenerateNarrative(result, mode, isRouteAiGenerated) &&
    stationProvider.getArrivalGuideNarrativeSteps &&
    result.facilityRecommendation.state === "confirmed"
  ) {
    const { gate, exit } = result.facilityRecommendation.pair;
    const narrativeSteps = await stationProvider.getArrivalGuideNarrativeSteps(
      arrivalStationId,
      arrivalStationName,
      gate!.name,
      exit!.name,
      arrivalStationCoordinates
    );
    steps.push(...narrativeSteps);
  }

  return {
    steps: steps.filter(isGuideStepVisible),
    destinationDirection: result.approximateDirectionLabel,
    facility: result.facilityRecommendation,
    gateExitRelation: result.gateExitRelation,
  };
}
