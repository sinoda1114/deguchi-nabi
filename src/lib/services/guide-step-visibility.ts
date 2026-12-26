import type { GuideStep } from "@/lib/domain/route";

/** confidence は AI の自己申告で正確さを測れていないため、low でも隠さない。 */
export function isGuideStepVisible(step: Pick<GuideStep, "confidence">): boolean {
  return step.confidence.level !== "unavailable";
}
