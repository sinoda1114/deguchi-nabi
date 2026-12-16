import { NextRequest, NextResponse } from "next/server";
import { extractClientIp, SEARCH_UNAVAILABLE_MESSAGE } from "@/lib/rate-limit/ip-rate-limit";
import { parseRouteSearchQuery, type RawRouteSearchParams } from "@/lib/services/route-search-query";
import { issueResultPass } from "@/lib/turnstile/result-pass";
import { TURNSTILE_REJECTED_MESSAGE, verifyTurnstileToken } from "@/lib/turnstile/verify-turnstile";

/**
 * 経路結果ページ(GET /routes/result)用の結果パスを発行する。結果ページが表示する
 * Turnstile ウィジェットのトークンと検索条件を受け取り、確認が通れば
 * その検索条件にだけ使える短命・使い捨てのパスを返す(lib/turnstile/result-pass.ts)。
 * このエンドポイント自体は Gemini を呼ばない。
 */
export async function POST(req: NextRequest) {
  const body = ((await req.json().catch(() => null)) ?? {}) as RawRouteSearchParams & {
    turnstileToken?: unknown;
  };

  const parsed = parseRouteSearchQuery(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const verdict = await verifyTurnstileToken(body.turnstileToken, extractClientIp(req.headers));
  if (verdict === "rejected") {
    return NextResponse.json({ error: TURNSTILE_REJECTED_MESSAGE }, { status: 403 });
  }
  if (verdict === "unavailable") {
    return NextResponse.json({ error: SEARCH_UNAVAILABLE_MESSAGE }, { status: 503 });
  }

  const pass = issueResultPass(parsed.query);
  if (!pass) {
    return NextResponse.json({ error: SEARCH_UNAVAILABLE_MESSAGE }, { status: 503 });
  }
  return NextResponse.json({ pass });
}
