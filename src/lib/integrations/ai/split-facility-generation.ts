import { isGenericFacilityName, isVerbatimInSearchText } from "@/lib/domain/facility-recommendation";
import type { NamedFacility } from "@/lib/domain/facility-recommendation";
import type { Coordinates } from "@/lib/domain/station";
import { isSameFacilityName } from "@/lib/services/gate-exit-connection";
import { searchAndGenerateStructuredContentWithSearchText } from "@/lib/integrations/ai/GeminiClient";
import { groundedAiConfidence } from "@/lib/integrations/station-provider/ai-generation";
import type { OutputTokenBudget } from "@/lib/integrations/ai/output-token-budget";

const MODEL = "gemini-3.8-flash";
// 名前1件を挙げる短い検索と、3項目だけの JSON 抽出。思考の余裕を足した値。
const OUTPUT_BUDGET: OutputTokenBudget = { search: 8192, extract: 2048 };
/** 1つの駅で何度か呼ぶため、単一呼び出し(100秒)より短くする。 */
export const SPLIT_SEARCH_TIMEOUT_MS = 25_000;

const NAME_SCHEMA = {
  type: "object",
  properties: {
    name: { type: "string" },
    pairedName: { type: "string" },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
  },
  required: ["name", "confidence"],
} as const;

export interface SplitFacilityNames {
  gate: NamedFacility | null;
  exit: NamedFacility | null;
  /** 接続名が交差検証できたときだけ true。独立に取れた2名を組にしない。 */
  paired: boolean;
  /** 出口の検索が答えた接続改札の名前。答えが無いときは null。 */
  pairedGateName: string | null;
}

function toNamed(name: unknown, confidence: unknown, searchText: string): NamedFacility | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 100) return null;
  if (isGenericFacilityName(trimmed)) return null;
  if (!isVerbatimInSearchText(trimmed, searchText)) return null;
  const level =
    confidence === "high" || confidence === "medium" || confidence === "low" ? confidence : "low";
  return {
    name: trimmed,
    confidence: groundedAiConfidence(level),
    provenance: "ai_inferred",
  };
}

export interface SplitFacilityInput {
  apiKey: string;
  stationName: string;
  stationCoordinates: Coordinates | null;
  /** 到着駅に着く最後の路線。不明なら空文字か null。 */
  arrivalLine: string | null;
  destinationHint: string | null;
}

/** 到着路線のホームから使えない別会社の改札を挙げないよう、路線を条件に入れる。 */
function arrivalLineCondition(arrivalLine: string | null): string {
  const line = arrivalLine?.trim();
  return line ? `到着駅には「${line}」で着く。その路線の改札内から出られるものに限る。` : "";
}

function locationHint(stationName: string, stationCoordinates: Coordinates | null, destinationHint: string | null): string {
  const coord =
    stationCoordinates !== null
      ? `(緯度${stationCoordinates.lat.toFixed(4)}・経度${stationCoordinates.lng.toFixed(4)}付近)`
      : "";
  const dest = destinationHint?.trim() ? `付近の「${destinationHint.trim()}」` : "";
  return `${stationName}${coord}${dest}`;
}

export async function generateExitOnly(input: SplitFacilityInput): Promise<{ exit: NamedFacility | null; pairedGateName: string | null }> {
  const target = locationHint(input.stationName, input.stationCoordinates, input.destinationHint);
  const result = await searchAndGenerateStructuredContentWithSearchText<{
    name: string;
    pairedName?: string;
    confidence: string;
  }>(
    input.apiKey,
    `${target} に向かうとき、到着駅で地上へ出る公式の出口名(例: A1出口、ハチ公口)を公式サイト・構内図から1つ挙げよ。${arrivalLineCondition(input.arrivalLine)}創作禁止。接続改札名が分かる場合は併記。`,
    "出口名を name、接続改札名があれば pairedName、確信度を confidence に入れよ。検索テキストに無い名前は空文字。",
    NAME_SCHEMA,
    MODEL,
    OUTPUT_BUDGET,
    SPLIT_SEARCH_TIMEOUT_MS
  );
  if (!result) return { exit: null, pairedGateName: null };
  const exit = toNamed(result.data.name, result.data.confidence, result.searchText);
  const paired = toNamed(result.data.pairedName, result.data.confidence, result.searchText);
  return { exit, pairedGateName: paired?.name ?? null };
}

export async function generateGateOnly(input: SplitFacilityInput): Promise<{ gate: NamedFacility | null; pairedExitName: string | null }> {
  const target = locationHint(input.stationName, input.stationCoordinates, input.destinationHint);
  const result = await searchAndGenerateStructuredContentWithSearchText<{
    name: string;
    pairedName?: string;
    confidence: string;
  }>(
    input.apiKey,
    `${target} に向かうとき、到着駅で通る公式の改札名を公式サイト・構内図から1つ挙げよ。${arrivalLineCondition(input.arrivalLine)}創作禁止。接続出口名が分かる場合は併記。`,
    "改札名を name、接続出口名があれば pairedName、確信度を confidence に入れよ。検索テキストに無い名前は空文字。",
    NAME_SCHEMA,
    MODEL,
    OUTPUT_BUDGET,
    SPLIT_SEARCH_TIMEOUT_MS
  );
  if (!result) return { gate: null, pairedExitName: null };
  const gate = toNamed(result.data.name, result.data.confidence, result.searchText);
  const paired = toNamed(result.data.pairedName, result.data.confidence, result.searchText);
  return { gate, pairedExitName: paired?.name ?? null };
}

/**
 * 改札検索と出口検索を並列実行する。
 * BothHit にしてよいのは接続名が交差検証できたときだけ。
 */
export async function generateSplitFacilityPair(input: SplitFacilityInput): Promise<SplitFacilityNames> {
  const [exitResult, gateResult] = await Promise.all([
    generateExitOnly(input),
    generateGateOnly(input),
  ]);

  const exit = exitResult.exit;
  const gate = gateResult.gate;
  const namesMatch = (a: string | null | undefined, b: string | null | undefined) =>
    Boolean(a && b && isSameFacilityName(a, b));
  const { pairedGateName } = exitResult;

  if (exit && gate && namesMatch(exitResult.pairedGateName, gate.name)) {
    return { gate, exit, paired: true, pairedGateName };
  }
  // 出口の検索が別の改札を答えているときは、改札側の答えが合っていても食い違いとみなす。
  if (exit && gate && !pairedGateName && namesMatch(gateResult.pairedExitName, exit.name)) {
    return { gate, exit, paired: true, pairedGateName };
  }
  if (exit && !gate && exitResult.pairedGateName) {
    return {
      gate: {
        name: exitResult.pairedGateName,
        confidence: exit.confidence,
        provenance: "ai_inferred",
      },
      exit,
      paired: true,
      pairedGateName,
    };
  }
  if (gate && !exit && gateResult.pairedExitName) {
    return {
      gate,
      exit: {
        name: gateResult.pairedExitName,
        confidence: gate.confidence,
        provenance: "ai_inferred",
      },
      paired: true,
      pairedGateName,
    };
  }

  return { gate, exit, paired: false, pairedGateName };
}
