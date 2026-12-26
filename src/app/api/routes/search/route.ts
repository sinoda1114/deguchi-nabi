import { NextRequest, NextResponse } from "next/server";
import { getMember } from "@/lib/auth/member";
import { HOME_STATION_UNAVAILABLE_MESSAGE } from "@/lib/store/user-data-unavailable";
import { addHistoryEntry } from "@/lib/store/history-repository";
import { routeProvider } from "@/lib/integrations";
import { runWithSearchDeadline, searchDeadlineFromNow } from "@/lib/integrations/ai/search-deadline";
import { unavailableModeReason } from "@/lib/services/route-search";
import { resolveAndSearchRoute } from "@/lib/services/route-search-orchestrator";
import {
  parseRouteSearchQuery,
  type RawRouteSearchParams,
} from "@/lib/services/route-search-query";
import { TURNSTILE_REJECTED_MESSAGE, verifyTurnstileToken } from "@/lib/turnstile/verify-turnstile";
import {
  checkRoutesSearchRateLimit,
  extractClientIp,
  RATE_LIMITED_MESSAGE,
  SEARCH_UNAVAILABLE_MESSAGE,
} from "@/lib/rate-limit/ip-rate-limit";

// 1回の検索は、経路の検索(検索100秒+抽出15秒)のあとに、地図、改札・出口の検索
// (25秒+15秒を最大5段)、号車の検索(100秒+15秒)を順に行う。すべて遅いと合計が
// この上限を超えるため、AI の検索は search-deadline.ts の期限(開始から270秒)で打ち切り、
// 確認できた分だけを返す。値を変えるときは期限も合わせる(Issue #68)。
export const maxDuration = 290;

// current_location は位置情報から選んだ駅で、サーバー側では駅指定と同じに扱う。
function toRawParams(body: unknown): RawRouteSearchParams {
  const b = (body ?? {}) as {
    origin?: { type?: unknown; stationId?: unknown };
    destination?: { type?: unknown; stationId?: unknown; placeId?: unknown };
    mode?: unknown;
  };
  return {
    originType: b.origin?.type === "current_location" ? "station" : b.origin?.type,
    originStationId: b.origin?.stationId,
    destinationType: b.destination?.type,
    destinationId: b.destination?.type === "place" ? b.destination.placeId : b.destination?.stationId,
    mode: b.mode,
  };
}

export async function POST(req: NextRequest) {
  const searchDeadline = searchDeadlineFromNow();
  // 未認証かつGemini課金が発生するエンドポイントのため、入力の解釈→モードの可否→
  // Turnstile→IPベースのレートリミットの順に通ったものだけを検索へ進める。
  const body = await req.json().catch(() => null);
  const parsed = parseRouteSearchQuery(toRawParams(body));
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const { origin, destination, mode } = parsed.query;

  const unavailableReason = unavailableModeReason(mode, routeProvider);
  if (unavailableReason) {
    return NextResponse.json({ error: unavailableReason }, { status: 422 });
  }

  const ip = extractClientIp(req.headers);
  const verdict = await verifyTurnstileToken(body?.turnstileToken, ip);
  if (verdict === "rejected") {
    return NextResponse.json({ error: TURNSTILE_REJECTED_MESSAGE }, { status: 403 });
  }
  if (verdict === "unavailable") {
    return NextResponse.json({ error: SEARCH_UNAVAILABLE_MESSAGE }, { status: 503 });
  }

  const rateLimitResult = await checkRoutesSearchRateLimit(ip);
  if (rateLimitResult.kind === "limited") {
    return NextResponse.json(
      { error: RATE_LIMITED_MESSAGE },
      { status: 429, headers: { "Retry-After": String(rateLimitResult.retryAfterSeconds) } }
    );
  }
  if (rateLimitResult.kind === "unavailable") {
    return NextResponse.json({ error: SEARCH_UNAVAILABLE_MESSAGE }, { status: 503 });
  }

  const member = await getMember();
  if (member.kind === "unavailable" && origin.type === "home_station") {
    return NextResponse.json({ error: HOME_STATION_UNAVAILABLE_MESSAGE }, { status: 503 });
  }
  const sessionUser = member.user;

  const result = await runWithSearchDeadline(searchDeadline, () =>
    resolveAndSearchRoute(
      { origin, destination, mode, accessibility: body?.accessibility },
      sessionUser
    )
  );

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      {
        status: result.status,
        headers: result.retryAfterSeconds
          ? { "Retry-After": String(result.retryAfterSeconds) }
          : undefined,
      }
    );
  }

  if (sessionUser) {
    try {
      await addHistoryEntry({
        userId: sessionUser.userId,
        routeGuideId: result.route.routeId,
        originLabel: result.originLabel,
        destinationLabel: result.destinationLabel,
        mode,
        query: {
          originStationId: result.originStationId,
          destinationStationId: result.destinationStationId,
          mode,
        },
      });
    } catch (error) {
      console.error("Failed to save history entry:", error);
    }
  }

  return NextResponse.json(result.route);
}
