import type { User } from "@/lib/domain/user";
import { UserDataUnavailableError } from "@/lib/store/user-data-unavailable";
import { getSessionUser } from "./session";

export type Member<T> =
  | { kind: "signed_in"; user: User; data: T }
  | { kind: "signed_out"; user: null }
  | { kind: "unavailable"; user: null };

/**
 * ログイン中の会員と、画面に出す会員データを読む。保存先の障害は例外にせず
 * unavailable で返し、検索など会員データが要らない部分を画面に残せるようにする。
 */
export async function loadMember<T>(load: (user: User) => Promise<T>): Promise<Member<T>> {
  try {
    const user = await getSessionUser();
    if (!user) return { kind: "signed_out", user: null };
    return { kind: "signed_in", user, data: await load(user) };
  } catch (error) {
    if (!(error instanceof UserDataUnavailableError)) throw error;
    console.error("[member] 会員データを読めません:", error);
    return { kind: "unavailable", user: null };
  }
}

export function getMember(): Promise<Member<null>> {
  return loadMember(async () => null);
}
