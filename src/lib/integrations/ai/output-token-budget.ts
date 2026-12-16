/**
 * Gemini 呼び出しの maxOutputTokens(検索フェーズ・抽出フェーズ別)。
 * Gemini 3.x Flash は思考トークンもこの上限に数えるため、各値は想定する回答の長さに
 * 思考の余裕を足したもの。上限に達すると回答が途中で切れて null 扱いになるので、
 * 呼び出し側はプロンプトとスキーマから必要量を見積もって値を決める。
 */
export interface OutputTokenBudget {
  search: number;
  extract: number;
}
