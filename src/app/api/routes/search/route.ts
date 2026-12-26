import { NextRequest, NextResponse } from "next/server";
import { getMember } from "@/lib/auth/member";
import { HOME_STATION_UNAVAILABLE_MESSAGE } from "@/lib/store/user-data-unavailable";
import { addHistoryEntry } from "@/lib/store/history-repository";
import { routeProvider } from "@/lib/integrations";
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

// 全駅間の経路・乗車位置・改札・出口・徒歩ルートをGemini Search Groundingで
// 検索するため、プラットフォームのデフォルト実行時間上限より長くかかりうる。
// 明示的に確保する。
//
// searchRouteGuide内でresolveRouteCandidate(経路自体のAI生成。GeminiClient.ts
// 経由、検索55秒+抽出15秒=最大70秒)→buildTransferAndExitSegments(改札・出口・
// 徒歩ルート・乗車位置の統合生成。GeminiAiSdkClient.ts経由)を直列実行する。
// 統合生成は2026-07-20(fix/unified-guide-exit-first-derivation)で出口→改札→
// 徒歩→乗車位置の依存関係を明示する指示を追加した結果プロンプトが長くなり、
// 標準の検索タイムアウト(55秒)ではPreview環境の実機検証でTimeoutErrorを確認
// したため、統合生成専用に検索タイムアウトを90秒へ延長した(unified-arrival-
// guide-generation.ts SEARCH_TIMEOUT_MS参照。検索90秒+抽出15秒=最大105秒)。
// 通常ケース(easy/fastestモードかつ統合生成成功)ではbuildTrainSegments自体は
// 追加のAI呼び出しをせず、合算最大175秒(経路生成70秒+統合生成105秒)に収まる。
//
// accessibleモードは統合生成を使わないため、buildTrainSegments(号車。
// GeminiClient.ts経由、最大70秒)とbuildTransferAndExitSegments(改札・出口・
// エレベーター、最大70秒)を引き続き並列実行し、経路生成+max(両者)で合算
// 最大140秒に収まる。
//
// 統合生成を試みたが出口を確認できなかった場合(accessible以外のモードで
// 統合生成が失敗したケース)のみ、buildTrainSegmentsが独立した乗車位置生成
// (GeminiClient.ts経由、最大70秒)を追加で直列に呼び、経路生成(70秒)+
// 統合生成(105秒)+乗車位置生成(70秒)で最大245秒かかりうる。90秒設定では
// 実機でFUNCTION_INVOCATION_TIMEOUTを確認済み(Issue #68)。245秒の想定に
// 安全マージンを見て290秒に引き上げる。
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

  const result = await resolveAndSearchRoute(
    { origin, destination, mode, accessibility: body?.accessibility },
    sessionUser
  );

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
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
