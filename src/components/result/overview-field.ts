import type { ArrivalGuide } from "@/lib/domain/route";
import { isGateExitConnectionUnverified } from "@/lib/domain/facility-recommendation";
import {
  CONNECTION_UNVERIFIED_LABEL,
  EXIT_UNKNOWN_SOFT_LABEL,
  exitPresentationFor,
} from "@/lib/domain/gate-exit-relation";

export const NOT_CONFIRMED = "確認できません";

export interface OverviewField {
  primary: string;
  secondary?: string;
}

/** 実在を確認できた改札名は、confidence が低くても隠さない。 */
export function ticketGateField(arrivalGuide: ArrivalGuide): OverviewField {
  const step = arrivalGuide.steps.find((s) => s.type === "ticket_gate");
  if (!step) return { primary: NOT_CONFIRMED };
  return { primary: step.title, secondary: undefined };
}

/**
 * 方角は出口名の代わりに使わず、「推奨方向」として補う。
 * 実在を確認できた出口名は、confidence が低くても隠さない。
 */
export function streetExitField(arrivalGuide: ArrivalGuide): OverviewField {
  const relation = arrivalGuide.gateExitRelation;
  if (relation && relation.kind !== "separate_exit") {
    const gate = arrivalGuide.steps.find((s) => s.type === "ticket_gate");
    const presentation = exitPresentationFor(relation, {
      exitNames: [],
      gateNames: gate ? [gate.title] : [],
      exitIsAlternatives: false,
      directionLabel: arrivalGuide.destinationDirection,
    });
    return {
      primary: presentation.overviewPrimary,
      secondary: presentation.overviewSecondary,
    };
  }
  const step = arrivalGuide.steps.find((s) => s.type === "street_exit");
  if (step) {
    return {
      primary: step.title,
      secondary: isGateExitConnectionUnverified(arrivalGuide.facility) ? CONNECTION_UNVERIFIED_LABEL
        : undefined,
    };
  }
  const hasGate = arrivalGuide.steps.some((s) => s.type === "ticket_gate");
  return {
    primary: hasGate ? EXIT_UNKNOWN_SOFT_LABEL : NOT_CONFIRMED,
    secondary: arrivalGuide.destinationDirection
      ? `推奨方向: ${arrivalGuide.destinationDirection}側`
      : undefined,
  };
}
