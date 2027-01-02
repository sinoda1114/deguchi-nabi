import { MOCK_URL } from "../playwright.config";

/** 保存の失敗は画面に出ないことがあるため、模擬サーバーが答えられない要求があれば失敗にする。 */
export default async function globalTeardown() {
  const unanswered: string[] = await (await fetch(`${MOCK_URL}/unanswered`)).json();
  if (unanswered.length > 0) {
    throw new Error(`模擬サーバーが答えられない要求がありました:\n${unanswered.join("\n")}`);
  }
}
