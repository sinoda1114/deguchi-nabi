import { Suspense } from "react";
import { headers } from "next/headers";
import { getMember, type Member } from "@/lib/auth/member";
import { HOME_STATION_UNAVAILABLE_MESSAGE } from "@/lib/store/user-data-unavailable";
import { routeProvider } from "@/lib/integrations";
import { unavailableModeReason } from "@/lib/services/route-search";
import { parseRouteSearchQuery, routeSearchQueryToParams } from "@/lib/services/route-search-query";
import { checkResultAccess } from "@/lib/turnstile/result-pass";
import { TurnstileGate } from "@/components/result/TurnstileGate";
import { AppHeader } from "@/components/layout/AppHeader";
import { ResultErrorMessage } from "@/components/result/ResultErrorMessage";
import { RouteResultBody } from "@/components/result/RouteResultBody";
import { RouteResultBodySkeleton } from "@/components/result/RouteResultBodySkeleton";
import {
  checkRoutesSearchRateLimit,
  extractClientIp,
  RATE_LIMITED_MESSAGE,
  SEARCH_UNAVAILABLE_MESSAGE,
} from "@/lib/rate-limit/ip-rate-limit";

// buildTrainSegments/buildTransferAndExitSegments(RouteResultBody内)は
// /api/routes/search と同じGemini Search Groundingパターンを使いうる。
// Suspense配下でストリーミングしていても、Functionはレンダリング完了まで
// 生き続けるため、プラットフォームのデフォルト実行時間上限では打ち切られ、
// ページが「途中で固まる」ように見える。
//
// 通常ケース(easy/fastestモードかつ統合生成成功)は経路自体のAI生成(最大70秒)
// と到着駅の統合生成(改札・出口・乗車位置・徒歩ルート、検索90秒+抽出15秒=
// 最大105秒。2026-07-20 fix/unified-guide-exit-first-derivationで依存関係を
// 明示する指示追加によりプロンプトが長くなり、標準の55秒ではTimeoutErrorを
// 確認したため延長)が直列実行され合算で最大175秒かかりうる。統合生成を
// 試みたが出口を確認できなかった場合のみ、乗車位置の独立生成(最大70秒)が
// 追加で直列に走り最大245秒かかりうる。/api/routes/search/route.ts と
// 同じ理由・同じ上限に揃える(Issue #68)。
export const maxDuration = 290;

interface ResultPageProps {
  searchParams: Promise<{
    originType?: string;
    originStationId?: string;
    destinationType?: string;
    destinationId?: string;
    mode?: string;
    pass?: string;
  }>;
}

/**
 * ページ自体は薄い外枠(パラメータの必須チェックとAppHeaderの即時表示)に
 * とどめ、経路名・所要時間・号車・出口の解決(RouteResultBody)はSuspense
 * 配下に委譲する。origin/destinationの解決自体がAI生成を含み数秒〜数十秒
 * かかりうるため、ここをawaitすると検索直後に白い画面(loading.tsx)のまま
 * 長時間止まって見える。Suspense化することで、検索直後から結果画面の
 * レイアウト骨格(RouteResultBodySkeleton)を表示できる
 * (「検索画面が長い」というユーザーフィードバックに基づく)。
 */
export default async function RouteResultPage({ searchParams }: ResultPageProps) {
  const params = await searchParams;
  const member = await getMember();

  const parsed = parseRouteSearchQuery(params);
  if (!parsed.ok) {
    // URL自体が不正なため、同じURLに再アクセスしても結果は変わらない(再試行不可能)。
    // 外部への問い合わせを伴わず同期的に完結するため、Suspense化せずページ全体の
    // エラー画面をそのまま返してよい。
    return <ErrorScreen member={member} message={parsed.error} />;
  }
  const { origin, destination, mode } = parsed.query;

  const unavailableReason = unavailableModeReason(mode, routeProvider);
  if (unavailableReason) return <ErrorScreen member={member} message={unavailableReason} />;

  if (member.kind === "unavailable" && origin.type === "home_station") {
    return <ErrorScreen member={member} message={HOME_STATION_UNAVAILABLE_MESSAGE} />;
  }

  // 未認証かつGemini課金が発生しうるRSC(RouteResultBody)へ進む前に、
  // Turnstile を通った証拠(結果パス)→ IPベースのレートリミットの順で判定する。
  // Suspense配下ではなくここで判定することで、拒否時はAI呼び出しへ進まない。
  const access = await checkResultAccess(params.pass, parsed.query);
  if (access === "unavailable") {
    return <ErrorScreen member={member} message={SEARCH_UNAVAILABLE_MESSAGE} />;
  }
  if (access === "challenge") {
    const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    if (!siteKey) {
      console.error("[result-page] NEXT_PUBLIC_TURNSTILE_SITE_KEY 未設定のため拒否(fail-closed)");
      return <ErrorScreen member={member} message={SEARCH_UNAVAILABLE_MESSAGE} />;
    }
    return (
      <div className="flex flex-1 flex-col">
        <AppHeader user={member.user} memberUnavailable={member.kind === "unavailable"} />
        <TurnstileGate
          siteKey={siteKey}
          searchQuery={routeSearchQueryToParams(parsed.query).toString()}
        />
      </div>
    );
  }

  const ip = extractClientIp(await headers());
  const rateLimitResult = await checkRoutesSearchRateLimit(ip);
  if (rateLimitResult.kind !== "allowed") {
    return (
      <ErrorScreen
        member={member}
        message={
          rateLimitResult.kind === "limited" ? RATE_LIMITED_MESSAGE : SEARCH_UNAVAILABLE_MESSAGE
        }
      />
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader user={member.user} memberUnavailable={member.kind === "unavailable"} />
      <Suspense fallback={<RouteResultBodySkeleton mode={mode} />}>
        <RouteResultBody origin={origin} destination={destination} mode={mode} user={member.user} />
      </Suspense>
    </div>
  );
}

interface ErrorScreenProps {
  member: Member<null>;
  message: string;
}

function ErrorScreen({ member, message }: ErrorScreenProps) {
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader user={member.user} memberUnavailable={member.kind === "unavailable"} />
      <ResultErrorMessage message={message} />
    </div>
  );
}
