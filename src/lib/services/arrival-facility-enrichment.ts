import type { FacilityRecommendation, NamedFacility } from "@/lib/domain/facility-recommendation";
import type { Coordinates } from "@/lib/domain/station";
import { isScoringBothHit } from "@/lib/eval/both-hit";
import {
  generateExitOnly,
  generateGateOnly,
  generateSplitFacilityPair,
} from "@/lib/integrations/ai/split-facility-generation";
import { isSameFacilityName, pairByConnectedName } from "@/lib/services/gate-exit-connection";

export interface FacilityEnrichmentResult {
  recommendation: FacilityRecommendation;
  /** 別の改札につながると分かったので使わなかった出口の名前。 */
  rejectedExitName: string | null;
}

export interface FacilityEnrichmentInput {
  geminiApiKey: string;
  stationName: string;
  stationCoordinates: Coordinates | null;
  arrivalLine: string | null;
  destinationHint: string | null;
  destinationCoordinates: Coordinates | null;
}

function splitGenInput(input: FacilityEnrichmentInput) {
  return {
    apiKey: input.geminiApiKey,
    stationName: input.stationName,
    stationCoordinates: input.stationCoordinates,
    arrivalLine: input.arrivalLine,
    destinationHint: input.destinationHint,
  };
}

function confirmedPair(gate: NamedFacility, exit: NamedFacility, reason: string): FacilityRecommendation {
  return {
    state: "confirmed",
    pair: { gate, exit, reason },
  };
}

/**
 * 単一呼び出し等で改札・出口の片方だけ確定したとき、分割検索で接続が交差検証できる
 * もう片方を補う。確定済みの片側を別ペアの AI 結果で置き換えない。
 */
export async function enrichPartialFacilityPair(
  input: FacilityEnrichmentInput,
  recommendation: FacilityRecommendation
): Promise<FacilityEnrichmentResult> {
  const unchanged = { recommendation, rejectedExitName: null };
  if (isScoringBothHit(recommendation)) return unchanged;
  if (!input.destinationCoordinates || input.geminiApiKey.trim().length === 0) {
    return unchanged;
  }

  if (recommendation.state !== "confirmed") {
    return unchanged;
  }

  const splitInput = splitGenInput(input);
  const { gate, exit } = recommendation.pair;

  if (gate && !exit) {
    const exitSearch = await generateExitOnly(splitInput);
    const paired =
      exitSearch.exit &&
      pairByConnectedName({
        gate,
        exit: exitSearch.exit,
        expectedName: gate.name,
        connectedName: exitSearch.pairedGateName,
        reason: "改札確定後に出口を別検索で補完",
      });
    if (paired) return { recommendation: paired, rejectedExitName: null };
    const split = await generateSplitFacilityPair(splitInput);
    if (split.paired && split.gate && isSameFacilityName(split.gate.name, gate.name) && split.exit) {
      return {
        recommendation: confirmedPair(
          gate,
          split.exit,
          "確定改札と接続が一致する出口を分割生成で補完"
        ),
        rejectedExitName: null,
      };
    }
    return { recommendation, rejectedExitName: exitSearch.exit?.name ?? null };
  }

  if (exit && !gate) {
    const gateSearch = await generateGateOnly(splitInput);
    const paired =
      gateSearch.gate &&
      pairByConnectedName({
        gate: gateSearch.gate,
        exit,
        expectedName: exit.name,
        connectedName: gateSearch.pairedExitName,
        reason: "出口確定後に改札を別検索で補完",
      });
    if (paired) return { recommendation: paired, rejectedExitName: null };
    const split = await generateSplitFacilityPair(splitInput);
    if (split.paired && split.exit && isSameFacilityName(split.exit.name, exit.name) && split.gate) {
      return {
        recommendation: confirmedPair(
          split.gate,
          exit,
          "確定出口と接続が一致する改札を分割生成で補完"
        ),
        rejectedExitName: null,
      };
    }
    return unchanged;
  }

  return unchanged;
}
