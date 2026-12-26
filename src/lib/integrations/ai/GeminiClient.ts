import type { OutputTokenBudget } from "./output-token-budget";
import { searchTimeoutWithinDeadline } from "./search-deadline";

const REQUEST_TIMEOUT_MS = 15000;
// Google 検索を伴う生成は時間がかかる。1回の検索で経路・号車・改札・出口をまとめて調べる
// 長いプロンプトでは38.9〜75.6秒かかり、55秒では時間切れになった。
const SEARCH_REQUEST_TIMEOUT_MS = 100000;

function generateUrl(model: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
}

interface GeminiCandidate {
  content?: { parts?: { text?: string; thought?: boolean }[] };
  finishReason?: string;
  groundingMetadata?: { webSearchQueries?: string[] };
}

/** 長い回答は複数の part に分かれて届く。思考の要約は回答に含めない。 */
function answerText(candidate: GeminiCandidate | null): string {
  return (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("");
}

interface GeminiResponse {
  candidates?: GeminiCandidate[];
}

async function callGemini(
  apiKey: string,
  model: string,
  body: object,
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<GeminiCandidate | null> {
  try {
    const res = await fetch(generateUrl(model), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      console.info("[gemini]", { event: "gemini_http_null", status: res.status });
      return null;
    }

    const data = (await res.json()) as GeminiResponse;
    const candidate = data.candidates?.[0] ?? null;
    if (candidate?.finishReason === "MAX_TOKENS") {
      console.info("[gemini]", { event: "gemini_max_tokens", model });
    }
    return candidate;
  } catch {
    return null;
  }
}

/** 検索フェーズの呼び出し。リクエスト全体の期限に間に合わないときは呼ばずに null を返す。 */
async function callGeminiSearch(
  apiKey: string,
  model: string,
  body: object,
  timeoutMs: number
): Promise<GeminiCandidate | null> {
  const allowedMs = searchTimeoutWithinDeadline(timeoutMs, REQUEST_TIMEOUT_MS);
  if (allowedMs === null) {
    console.info("[gemini]", { event: "gemini_search_skipped_deadline", model });
    return null;
  }
  return callGemini(apiKey, model, body, allowedMs);
}

/**
 * 失敗はすべて null で返す。AI の障害でルート検索全体を落とさないため。
 * 呼び出し側は、結果に未検証の情報としての confidence を付ける。
 */
export async function generateStructuredContent<T>(
  apiKey: string,
  prompt: string,
  responseSchema: object,
  model: string,
  maxOutputTokens: number
): Promise<T | null> {
  const candidate = await callGemini(apiKey, model, {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema,
      maxOutputTokens,
    },
  });

  const text = answerText(candidate);
  if (!text) return null;

  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/**
 * Google Search Grounding + 構造化出力の2段階呼び出し。
 * Gemini API は `tools: [{google_search: {}}]` と `responseSchema` を
 * 同時に指定すると検索が実行されない(groundingMetadataが付かない)ため、
 * 1回目は検索のみでテキスト回答を得て検索実行を確認し、
 * 2回目でそのテキストを構造化データに変換する。
 *
 * 1回目で検索が実行されなかった(groundingMetadataが無い)場合は、
 * 根拠のない推測を避けるため null を返す。
 */
export async function searchAndGenerateStructuredContent<T>(
  apiKey: string,
  searchPrompt: string,
  extractionInstruction: string,
  responseSchema: object,
  model: string,
  budget: OutputTokenBudget,
  searchTimeoutMs: number = SEARCH_REQUEST_TIMEOUT_MS
): Promise<T | null> {
  const searchCandidate = await callGeminiSearch(
    apiKey,
    model,
    {
      contents: [{ parts: [{ text: searchPrompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { maxOutputTokens: budget.search },
    },
    searchTimeoutMs
  );

  const searchText = answerText(searchCandidate);
  const searchExecuted = (searchCandidate?.groundingMetadata?.webSearchQueries?.length ?? 0) > 0;
  if (!searchText || !searchExecuted) {
    console.info("[gemini]", {
      event: "gemini_search_null",
      reason: !searchText ? "empty_text" : "no_grounding",
    });
    return null;
  }

  return extractStructuredContent<T>(
    apiKey,
    model,
    extractionInstruction,
    searchText,
    responseSchema,
    budget.extract
  );
}

/**
 * Google Search Grounding + 構造化出力の2段階呼び出し。searchAndGenerate
 * StructuredContentと同じだが、抽出結果に加えて検索フェーズの生テキストも
 * 返す。呼び出し側が抽出結果の逐語一致検証(例: single-call-navigator.tsの
 * isVerbatimInSearchText)を行うために必要(通常のsearchAndGenerateStructured
 * Contentは検索フェーズのテキストを抽出後に破棄しており、検証できない)。
 * 既存のsearchAndGenerateStructuredContentは変更せず維持する(他の呼び出し元
 * への影響を避けるため)。
 */
export async function searchAndGenerateStructuredContentWithSearchText<T>(
  apiKey: string,
  searchPrompt: string,
  extractionInstruction: string,
  responseSchema: object,
  model: string,
  budget: OutputTokenBudget,
  searchTimeoutMs: number = SEARCH_REQUEST_TIMEOUT_MS
): Promise<{ data: T; searchText: string } | null> {
  const searchCandidate = await callGeminiSearch(
    apiKey,
    model,
    {
      contents: [{ parts: [{ text: searchPrompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: { maxOutputTokens: budget.search },
    },
    searchTimeoutMs
  );

  const searchText = answerText(searchCandidate);
  const searchExecuted = (searchCandidate?.groundingMetadata?.webSearchQueries?.length ?? 0) > 0;
  if (!searchText || !searchExecuted) {
    console.info("[gemini]", {
      event: "gemini_search_null",
      reason: !searchText ? "empty_text" : "no_grounding",
    });
    return null;
  }

  const data = await extractStructuredContent<T>(
    apiKey,
    model,
    extractionInstruction,
    searchText,
    responseSchema,
    budget.extract
  );
  if (data === null) {
    console.info("[gemini]", { event: "gemini_extract_null" });
    return null;
  }

  return { data, searchText };
}

export interface InlineImage {
  data: string;
  mimeType: string;
}

/**
 * Google Search Grounding + 画像入力 + 構造化出力の2段階呼び出し。
 * searchAndGenerateStructuredContent と同じ2段階パターンだが、1回目の検索
 * フェーズに画像パート(inline_data)を追加する。Gemini API は google_search
 * ツールと画像入力を同一リクエストで併用できる(検証済み)ため、モデルは
 * 画像の内容とWeb検索結果の両方を踏まえてテキスト回答を生成する。
 *
 * どの画像を使うかは呼び出し側が能動的に選定・取得する(Groundingの検索
 * 過程自体はブラックボックスで、モデルが「見た」画像を外部から制御できない
 * ため。facilities-image-search.ts参照)。
 */
export async function searchAndGenerateStructuredContentWithImage<T>(
  apiKey: string,
  searchPrompt: string,
  extractionInstruction: string,
  responseSchema: object,
  image: InlineImage,
  model: string,
  budget: OutputTokenBudget
): Promise<T | null> {
  const searchCandidate = await callGeminiSearch(
    apiKey,
    model,
    {
      contents: [
        {
          parts: [
            { text: searchPrompt },
            { inline_data: { mime_type: image.mimeType, data: image.data } },
          ],
        },
      ],
      tools: [{ google_search: {} }],
      generationConfig: { maxOutputTokens: budget.search },
    },
    SEARCH_REQUEST_TIMEOUT_MS
  );

  const searchText = answerText(searchCandidate);
  const searchExecuted = (searchCandidate?.groundingMetadata?.webSearchQueries?.length ?? 0) > 0;
  if (!searchText || !searchExecuted) return null;

  return extractStructuredContent<T>(
    apiKey,
    model,
    extractionInstruction,
    searchText,
    responseSchema,
    budget.extract
  );
}

async function extractStructuredContent<T>(
  apiKey: string,
  model: string,
  extractionInstruction: string,
  searchText: string,
  responseSchema: object,
  maxOutputTokens: number
): Promise<T | null> {
  const extractionCandidate = await callGemini(apiKey, model, {
    contents: [{ parts: [{ text: `${extractionInstruction}\n\n${searchText}` }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema,
      maxOutputTokens,
    },
  });

  const extractedText = answerText(extractionCandidate);
  if (!extractedText) return null;

  try {
    return JSON.parse(extractedText) as T;
  } catch {
    return null;
  }
}
