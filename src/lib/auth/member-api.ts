import { NextResponse } from "next/server";
import {
  MEMBER_UNAVAILABLE_MESSAGE,
  UserDataUnavailableError,
} from "@/lib/store/user-data-unavailable";

/** 会員データを使う API を包み、保存先の障害を 503 と理由にして返す。 */
export function memberApi<Args extends unknown[]>(
  handler: (...args: Args) => Promise<Response>
): (...args: Args) => Promise<Response> {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      if (!(error instanceof UserDataUnavailableError)) throw error;
      console.error("[member-api] 会員データを扱えません:", error);
      return NextResponse.json({ error: MEMBER_UNAVAILABLE_MESSAGE }, { status: 503 });
    }
  };
}
