/** 会員データの保存先を読み書きできない(障害・時間切れ・未設定)。 */
export class UserDataUnavailableError extends Error {
  constructor(cause: unknown) {
    super("会員データの保存先を利用できません", { cause });
  }
}

export const MEMBER_UNAVAILABLE_MESSAGE =
  "現在、会員機能を一時的に利用できません。しばらく待ってから再度お試しください。";
export const HOME_STATION_UNAVAILABLE_MESSAGE =
  "会員機能を一時的に利用できないため、登録した最寄り駅を使えません。出発駅を選んで検索してください。";
