import { randomUUID } from "node:crypto";
import type {
  BoardingPosition,
  Coordinates,
  FacilityType,
  StationFacility,
} from "@/lib/domain/station";
import { MAX_CAR_NUMBER } from "@/lib/domain/station";
import type { Confidence, ConfidenceLevel } from "@/lib/domain/confidence";
import { capConfidenceForProvenance } from "@/lib/domain/confidence";
import { searchAndGenerateStructuredContent } from "@/lib/integrations/ai/GeminiClient";
import type { OutputTokenBudget } from "@/lib/integrations/ai/output-token-budget";
import type { FacilityPair, FacilityRecommendation, NamedFacility } from "@/lib/domain/facility-recommendation";
import type { RawFacilityPair, RawFacilityRecommendation, RawNamedFacility } from "@/lib/integrations/ai/single-call-navigator";
import { reasonCitesGate } from "@/lib/domain/boarding-gate-agreement";

const AI_GENERATED_REASON =
  "AIによる推測情報(検索結果に基づく)。現地未確認のため参考程度に扱ってください。";
const MAX_TEXT_LENGTH = 200;
/**
 * 号車推定のreasonのみ、facility name/level等より長い上限を許容する。
 * 「到着番線や編成によって結果が変わる場合は条件を含める」プロンプト指示
 * (例:「3番線着の場合は3号車、5番線着の場合は5号車」)により、モデルの
 * 回答が旧プロンプトより長くなりやすいため、MAX_TEXT_LENGTHのままだと
 * 有効な回答まで文字数超過で丸ごと棄却されうる(carNumber/doorPositionが
 * 正しくてもisValidBoardingPositionがreasonの長さだけでfalseを返してしまう)。
 */
const MAX_REASON_LENGTH = 300;
/**
 * "pf_" 接頭辞は廃止済みfixtureのplatformId形式だった名残(2026-07-20
 * fixture廃止)。現在この形式のplatformIdを生成する経路は存在しないが、
 * 他データソース由来の不整合な文字列をそのまま番線ラベルとして誤用しない
 * 防御として、判定自体は維持する。
 */
const FIXTURE_PLATFORM_ID_PREFIX = "pf_";

const VALID_CONFIDENCE_LEVELS: ConfidenceLevel[] = ["high", "medium", "low"];

/**
 * モデルが自己申告したconfidenceを、"ai_inferred"の上限(medium)にキャップして
 * Confidenceオブジェクトを組み立てる。arrival-guide-ai-generation.tsと同じ方針
 * (モデルの自己申告をそのまま採用しない。docs/04 §Phase 2.5)。
 */
export function groundedAiConfidence(selfReportedLevel: ConfidenceLevel): Confidence {
  return {
    level: capConfidenceForProvenance(selfReportedLevel, "ai_inferred"),
    reasons: [AI_GENERATED_REASON],
    verifiedAt: null,
    expiresAt: null,
    sourceCount: 0,
  };
}

function resolveNamedFacility(raw: RawNamedFacility | null): NamedFacility | null {
  if (!raw) return null;
  return {
    name: raw.name,
    confidence: groundedAiConfidence(raw.confidenceLevel),
    provenance: "ai_inferred",
  };
}

function resolveFacilityPair(raw: RawFacilityPair): FacilityPair<NamedFacility> {
  return {
    gate: resolveNamedFacility(raw.gate),
    exit: resolveNamedFacility(raw.exit),
    reason: raw.reason,
  };
}

/**
 * single-call-navigator.tsが返す生の3状態(自己申告のConfidenceLevelのみ)を、
 * 検証度Confidenceオブジェクトへ解決した3状態へ変換する。stateそのもの
 * (confirmed/alternatives/unavailable)は生成層で既に確定しているためここでは
 * 変えず、内側のconfidenceLevel→Confidence変換(groundedAiConfidence、
 * ai_inferred上限medium)だけを行う。
 */
export function resolveFacilityRecommendationConfidence(
  raw: RawFacilityRecommendation
): FacilityRecommendation<NamedFacility> {
  if (raw.state === "confirmed") {
    return { state: "confirmed", pair: resolveFacilityPair(raw.pair) };
  }
  if (raw.state === "alternatives") {
    return { state: "alternatives", pairs: raw.pairs.map(resolveFacilityPair) };
  }
  return raw;
}

/**
 * 同名の改札・出口・駅名が複数存在するケースでGeminiの検索が違う駅を対象に
 * してしまわないよう、概算座標を併記して曖昧性を解消するヒントを作る
 * (arrival-guide-ai-generation.ts / ai-route-generation.ts と同じ狙い)。
 */
export function locationHint(coordinates: Coordinates | null): string {
  if (!coordinates) return "";
  return `(緯度${coordinates.lat.toFixed(4)}・経度${coordinates.lng.toFixed(4)}付近)`;
}

function isNonEmptyText(value: unknown, maxLength: number = MAX_TEXT_LENGTH): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isValidConfidenceLevel(value: unknown): value is ConfidenceLevel {
  return typeof value === "string" && VALID_CONFIDENCE_LEVELS.includes(value as ConfidenceLevel);
}

export interface GeneratedFacility {
  facilityType: FacilityType;
  name: string;
  level: string;
  confidence: ConfidenceLevel;
}

const VALID_FACILITY_TYPES: FacilityType[] = [
  "stairs",
  "escalator",
  "elevator",
  "gate",
  "exit",
  "passage",
];

export function isValidFacility(f: unknown): f is GeneratedFacility {
  if (typeof f !== "object" || f === null) return false;
  const candidate = f as Record<string, unknown>;
  return (
    typeof candidate.facilityType === "string" &&
    VALID_FACILITY_TYPES.includes(candidate.facilityType as FacilityType) &&
    isNonEmptyText(candidate.name) &&
    isNonEmptyText(candidate.level) &&
    isValidConfidenceLevel(candidate.confidence)
  );
}

// 改札・出口・設備を数件挙げる検索と、その配列の JSON 抽出。思考の余裕を足した値。
export const FACILITIES_OUTPUT_BUDGET: OutputTokenBudget = { search: 8192, extract: 4096 };
// 号車1件と150字程度の理由を返す検索と、4項目の JSON 抽出。思考の余裕を足した値。
const BOARDING_OUTPUT_BUDGET: OutputTokenBudget = { search: 8192, extract: 2048 };

export const FACILITIES_SCHEMA = {
  type: "object",
  properties: {
    facilities: {
      type: "array",
      items: {
        type: "object",
        properties: {
          facilityType: {
            type: "string",
            enum: VALID_FACILITY_TYPES,
          },
          name: { type: "string" },
          level: { type: "string" },
          confidence: { type: "string", enum: VALID_CONFIDENCE_LEVELS },
        },
        required: ["facilityType", "name", "level", "confidence"],
      },
    },
  },
  required: ["facilities"],
};

/**
 * 検証済みの GeneratedFacility を StationFacility へ変換する共有ヘルパー。
 * Search Grounding 版(generateStationFacilities)と Serper 検索パイプライン版
 * (facilities-search-pipeline.ts)の両方から使い、変換ロジックの二重化を防ぐ。
 * confidence の算出方針は呼び出し側で異なる(前者はモデル自己申告をキャップ、
 * 後者は deriveSourceConfidence で採用ソースから導出)ため、confidence と
 * verifiedAt は引数として受け取る。provenance は常に "ai_inferred"。
 */
export function toStationFacility(
  f: GeneratedFacility,
  confidence: Confidence,
  verifiedAt: string | null
): StationFacility {
  return {
    facilityId: randomUUID(),
    stationId: "",
    facilityType: f.facilityType,
    name: f.name,
    level: f.level,
    accessible: f.facilityType === "elevator",
    coordinates: null,
    // AI生成は座標・出口→改札の連結を持たないため、目的地座標に応じた
    // 出口選定の対象にはならない(常に従来通りの先頭一致で扱われる)。
    connectedGateId: null,
    confidence,
    verifiedAt,
    provenance: "ai_inferred",
  };
}

/**
 * 駅の改札・出口・エスカレーター/エレベーターの下書き情報を、Google Search
 * Groundingで検索の裏付けを取った上で生成する(旧実装はグラウンディングなしの
 * generateStructuredContentを使っており、モデル内部知識のみで構内図等の
 * 実検索照合が一切行われていなかった。乗換案内の精度改善のための変更)。
 *
 * 鉄道会社公式の駅構内図・公式サイトを最優先の情報源とするようプロンプトで
 * 明示し、確認できない施設は創作させない(既存のarrival-guide-ai-generation.ts
 * / ai-route-generation.tsと同じ設計原則)。同名駅の曖昧性解消のため、
 * coordinatesが渡された場合は緯度経度のヒントも検索プロンプトに含める。
 *
 * 検索グラウンディングが働かなかった場合や、応答が不正な場合(facilitiesが
 * 配列でない等)は空配列を返す(根拠のない推測で埋めないため。過去のレビュー
 * 指摘: 配列であることを検証せず.filter()を呼ぶと実行時エラーになる)。
 */
export async function generateStationFacilities(
  apiKey: string,
  stationName: string,
  operator: string,
  lines: string[],
  coordinates: Coordinates | null = null,
  destinationHint: string | null = null
): Promise<StationFacility[]> {
  const stationLabel = operator
    ? `${stationName}(${operator}、${lines.join("・")})${locationHint(coordinates)}`
    : `${stationName}(${lines.join("・")})${locationHint(coordinates)}`;

  // destinationHint(目的地施設名)がある場合、駅全体の主要な改札・出口の回答を
  // 維持したまま、目的地へのアクセス情報も追加で検索するよう指示する(加算型)。
  // 当初は「目的地に最も近い改札・出口を優先して調べる」という絞り込み型の
  // 指示文だったが、本番同一構成でのE2E検証(西谷駅→kawara CAFE&DINING横浜店等)で
  // 絞り込み型の方が駅全体検索より改札・出口の確認精度が悪化する(すべて
  // 「確認できません」になる)ことを確認した。「目的地との近さを優先して調べて」
  // という指示が、下記の「確認できない設備は創作しない」という保守的ルールと
  // 相互作用し、目的地との近さそのものを公式資料で確認できない場合に駅全体の
  // 回答まで抑制してしまうのが原因と推定している(council議論)。加算型では
  // 「駅全体の回答とは別に」「確認できなかった場合でも駅の主要な改札・出口の
  // 回答は通常どおり行う」と明示することで、目的地アクセス情報が見つからない
  // 場合でも駅全体の回答自体は抑制されないようにする。
  const destinationInstruction = destinationHint
    ? `\nまた、上記の駅全体の回答とは別に、「${destinationHint}」へのアクセス情報(最寄り改札・出口)も検索してください。目的地の公式サイト・グルメサイト等のアクセス情報ページで最寄り改札・出口が確認できた場合は、それも回答に追加してください。確認できなかった場合でも、駅の主要な改札・出口の回答は通常どおり行ってください。`
    : "";

  const searchPrompt = `${stationLabel}の主要な改札名・出口名・エスカレーター/エレベーターの位置について検索して教えてください。${destinationInstruction}
鉄道会社公式の駅構内図・公式サイトを最優先の情報源としてください。
同じ駅名が他にも存在する場合は、必ず上記の位置に最も近い駅を対象にしてください。
公式資料等で確認できない改札・出口・設備は創作せず、確認できたもの数件に絞って回答してください。`;

  const extractionInstruction = `以下の文章から、確認できた改札・出口・エスカレーター/エレベーターの情報をJSON形式で抽出してください。
確信が持てないものは含めないでください。各項目について、あなた自身がその情報にどれだけ自信があるかをhigh/medium/lowで自己申告してください(自信が持てない場合はその項目自体を含めないでください)。`;

  const result = await searchAndGenerateStructuredContent<{ facilities: GeneratedFacility[] }>(
    apiKey,
    searchPrompt,
    extractionInstruction,
    FACILITIES_SCHEMA,
    "gemini-3.8-flash",
    FACILITIES_OUTPUT_BUDGET
  );

  if (!Array.isArray(result?.facilities)) return [];

  return result.facilities
    .filter(isValidFacility)
    .map((f) => toStationFacility(f, groundedAiConfidence(f.confidence), null));
}

interface GeneratedBoardingPosition {
  carNumber: number;
  doorPosition: "前方" | "中央" | "後方";
  reason: string;
  confidence: ConfidenceLevel;
}

const VALID_DOOR_POSITIONS = ["前方", "中央", "後方"];

function isValidBoardingPosition(value: unknown): value is GeneratedBoardingPosition {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.carNumber === "number" &&
    Number.isInteger(candidate.carNumber) &&
    candidate.carNumber >= 1 &&
    candidate.carNumber <= MAX_CAR_NUMBER &&
    typeof candidate.doorPosition === "string" &&
    VALID_DOOR_POSITIONS.includes(candidate.doorPosition) &&
    isNonEmptyText(candidate.reason, MAX_REASON_LENGTH) &&
    isValidConfidenceLevel(candidate.confidence)
  );
}

const BOARDING_SCHEMA = {
  type: "object",
  properties: {
    carNumber: { type: "integer" },
    doorPosition: { type: "string", enum: VALID_DOOR_POSITIONS },
    reason: { type: "string" },
    confidence: { type: "string", enum: VALID_CONFIDENCE_LEVELS },
  },
  required: ["carNumber", "doorPosition", "reason", "confidence"],
};

/**
 * AI生成ルート(ai-route-generation.ts)が検索で確認できた到着番線ラベル
 * (例:"3")をそのまま乗車位置生成のヒントに使ってよいかを判定する。
 * "pf_"接頭辞の(廃止済みfixture形式の)platformIdは、呼び出し元のデータ
 * 不整合が渡された場合に、無関係な文字列をそのままプロンプトへ混入させない
 * よう除外する(AiStationAdapter.getBoardingPosition側で使用)。
 */
export function isPlainArrivalPlatformLabel(platformId: string): boolean {
  return platformId.length > 0 && !platformId.startsWith(FIXTURE_PLATFORM_ID_PREFIX);
}

/**
 * 号車・ドア位置の下書き情報を、Google Search Groundingで検索の裏付けを
 * 取った上で生成する(旧実装はグラウンディングなしのgenerateStructuredContentを
 * 使っており、「一般的に知られている情報」という曖昧な指示のみだった)。
 *
 * 到着ホーム上の階段・エスカレーター・改札に近い停止位置と、列車の進行方向・
 * 編成両数を明示的に照合して号車を決定するようプロンプトで指示する。到着番線
 * や編成によって結果が変わる場合は、その条件をreasonに含めさせる(GPTの検索
 * 手順との比較調査に基づく)。arrivalPlatformNumberが判明していれば検索
 * プロンプトに含め、その番線を優先して回答させる。
 *
 * 検索グラウンディングが働かなかった場合や、応答が不正な場合はnullを返す
 * (根拠のない推測で埋めないため)。
 */
function platformHintText(arrivalPlatformNumber: string | null): string {
  return arrivalPlatformNumber
    ? `到着番線は${arrivalPlatformNumber}番線と判明しています。この番線での状況を優先して回答してください。`
    : "";
}

export const FOR_GATE_SEARCH_TIMEOUT_MS = 55_000;

async function generateBoardingFromPrompts(
  apiKey: string,
  searchPrompt: string,
  extractionInstruction: string,
  platformId: string,
  searchTimeoutMs?: number
): Promise<BoardingPosition | null> {
  const result = await searchAndGenerateStructuredContent<GeneratedBoardingPosition>(
    apiKey,
    searchPrompt,
    extractionInstruction,
    BOARDING_SCHEMA,
    "gemini-3.8-flash",
    BOARDING_OUTPUT_BUDGET,
    searchTimeoutMs
  );
  if (!isValidBoardingPosition(result)) return null;
  return toBoardingPosition(result, platformId);
}

export async function generateBoardingPosition(
  apiKey: string,
  stationName: string,
  line: string,
  direction: string,
  platformId: string,
  arrivalPlatformNumber: string | null = null
): Promise<BoardingPosition | null> {
  const platformHint = platformHintText(arrivalPlatformNumber);

  const searchPrompt = `${stationName}から${direction}へ向かう${line}について、到着ホーム上の階段・エスカレーター・改札に近い停止位置(号車・ドア位置)を検索して教えてください。
${platformHint}
到着ホーム上の階段・エスカレーター・改札に近い停止位置と、列車の進行方向・編成両数を明示的に照合して号車を決定してください。
到着番線や編成によって結果が変わる場合は、その条件(例:◯番線着の場合は◯号車)を含めて教えてください。
確信が持てない場合は無理に回答せず、確認できた範囲の最も一般的な情報のみ教えてください。`;

  const extractionInstruction = `以下の文章から、乗車位置情報(号車・ドア位置・理由)をJSON形式で抽出してください。
理由(reason)には、到着番線や編成によって結果が変わる場合の条件(例:◯番線着の場合は◯号車)を含めてください。
ただしreasonは150字程度までの簡潔な文章にまとめてください。
あなた自身がその情報にどれだけ自信があるかをhigh/medium/lowで自己申告してください。`;

  return generateBoardingFromPrompts(apiKey, searchPrompt, extractionInstruction, platformId);
}

/**
 * 指定改札に近い停車位置だけを検索する。改札・出口スロットは返さない。
 * 目的地施設名は受け取らない（改札の再選定を禁止する）。
 * 確認できなければ null（創作で埋めない）。
 */
export async function generateBoardingPositionForChosenGate(
  apiKey: string,
  ride: {
    fromStationName: string;
    arrivalStationName: string;
    line: string;
    direction: string;
  },
  gateName: string,
  platformId: string,
  arrivalPlatformNumber: string | null = null
): Promise<BoardingPosition | null> {
  const platformHint = platformHintText(arrivalPlatformNumber);

  const searchPrompt = `${ride.fromStationName}から${ride.direction}へ向かう${ride.line}について、到着駅（${ride.arrivalStationName}）の「${gateName}」に近い到着ホーム上の停止位置(号車・ドア位置)を検索して教えてください。
指定した改札（${gateName}）以外の改札を基準にしないでください。指定改札に近い停止位置が確認できない場合は無理に回答しないでください。一般的な改札寄りの号車で埋めないでください。
目的地施設名や出口名は創作・選定しないでください。
${platformHint}
到着ホーム上の階段・エスカレーターと、列車の進行方向・編成両数を明示的に照合して号車を決定してください。
到着番線や編成によって結果が変わる場合は、その条件(例:◯番線着の場合は◯号車)を含めて教えてください。`;

  const extractionInstruction = `以下の文章から、乗車位置情報(号車・ドア位置・理由)をJSON形式で抽出してください。
理由(reason)には、指定改札（${gateName}）に近い根拠と、到着番線や編成によって結果が変わる場合の条件を含めてください。
指定改札以外の改札名を基準にした回答は抽出せず、号車が確認できないものとして扱ってください。
ただしreasonは150字程度までの簡潔な文章にまとめてください。
あなた自身がその情報にどれだけ自信があるかをhigh/medium/lowで自己申告してください。`;

  const boarding = await generateBoardingFromPrompts(
    apiKey,
    searchPrompt,
    extractionInstruction,
    platformId,
    FOR_GATE_SEARCH_TIMEOUT_MS
  );
  const citedGate = gateName.trim();
  if (!boarding || !reasonCitesGate(boarding.reason, citedGate)) {
    console.info("[exit-quality]", {
      event: "for_gate_discard",
      gate: citedGate,
      hadBoarding: Boolean(boarding),
    });
    return null;
  }
  return boarding;
}

function toBoardingPosition(
  result: GeneratedBoardingPosition,
  platformId: string
): BoardingPosition {
  return {
    boardingPositionId: randomUUID(),
    platformId,
    trainFormation: 0,
    carNumber: result.carNumber,
    doorPosition: result.doorPosition,
    targetFacilityId: null,
    reason: result.reason,
    confidence: groundedAiConfidence(result.confidence),
    verifiedAt: null,
  };
}
