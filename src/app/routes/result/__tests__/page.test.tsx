import { afterEach, describe, expect, test, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { User } from "@/lib/domain/user";

const getSessionUserMock = vi.fn<() => Promise<User | null>>();
const checkRoutesSearchRateLimitMock = vi.fn();

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: () => getSessionUserMock(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers({ "x-forwarded-for": "203.0.113.1" })),
}));

vi.mock("@/lib/rate-limit/ip-rate-limit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/rate-limit/ip-rate-limit")>(
    "@/lib/rate-limit/ip-rate-limit"
  );
  return {
    ...actual,
    checkRoutesSearchRateLimit: (ip: string) => checkRoutesSearchRateLimitMock(ip),
  };
});

const YOKOHAMA = `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`;

/**
 * page.tsx自体の責務(URLパラメータの必須チェック・レートリミット判定)のみを
 * 検証する。origin/destinationの解決・経路候補の解決・履歴保存等はSuspense配下の
 * RouteResultBodyに委譲されたため、それらのケースは
 * components/result/__tests__/RouteResultBody.test.tsx で検証する。
 */
describe("RouteResultPage", () => {
  beforeEach(() => {
    getSessionUserMock.mockReset();
    getSessionUserMock.mockResolvedValue(null);
    checkRoutesSearchRateLimitMock.mockReset();
    checkRoutesSearchRateLimitMock.mockResolvedValue({ kind: "allowed" });
  });

  test("再試行不可能なエラー(検索条件不足)では「もう一度検索」ボタンを表示しない", async () => {
    const { default: RouteResultPage } = await import("@/app/routes/result/page");

    const element = await RouteResultPage({
      searchParams: Promise.resolve({ mode: "easy" }), // originStationId/destinationId無し
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("出発地を特定できません");
    expect(html).toContain("検索へ戻る");
    expect(html).not.toContain("もう一度検索");
  });

  test("駅名が上限を超える駅IDはレートリミット判定にもAI呼び出しにも進まない", async () => {
    const { default: RouteResultPage } = await import("@/app/routes/result/page");

    const element = await RouteResultPage({
      searchParams: Promise.resolve({
        originType: "home_station",
        destinationType: "station",
        destinationId: `hr_${encodeURIComponent("駅".repeat(200))}_139.6199_35.4658`,
        mode: "easy",
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("目的地を特定できません");
    expect(checkRoutesSearchRateLimitMock).not.toHaveBeenCalled();
  });

  test("バリアフリーは検索せずに確認できないと案内し、再試行も勧めない", async () => {
    const { default: RouteResultPage } = await import("@/app/routes/result/page");

    const element = await RouteResultPage({
      searchParams: Promise.resolve({
        originType: "home_station",
        destinationType: "station",
        destinationId: YOKOHAMA,
        mode: "accessible",
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("バリアフリー経路を確認できません");
    expect(html).toContain("駅係員");
    expect(html).not.toContain("もう一度検索");
    expect(checkRoutesSearchRateLimitMock).not.toHaveBeenCalled();
  });

  test("レートリミット超過時はAI呼び出しへ進まずエラー画面を表示する", async () => {
    checkRoutesSearchRateLimitMock.mockResolvedValue({ kind: "limited", retryAfterSeconds: 42 });
    const { default: RouteResultPage } = await import("@/app/routes/result/page");

    const element = await RouteResultPage({
      searchParams: Promise.resolve({
        originType: "home_station",
        destinationType: "station",
        destinationId: YOKOHAMA,
        mode: "easy",
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("アクセスが集中しています");
    expect(checkRoutesSearchRateLimitMock).toHaveBeenCalledWith("203.0.113.1");
  });

  test("レートリミットのストアが使えないときは停止中の案内を出す", async () => {
    checkRoutesSearchRateLimitMock.mockResolvedValue({ kind: "unavailable" });
    const { default: RouteResultPage } = await import("@/app/routes/result/page");

    const element = await RouteResultPage({
      searchParams: Promise.resolve({
        originType: "home_station",
        destinationType: "station",
        destinationId: YOKOHAMA,
        mode: "easy",
      }),
    });
    const html = renderToStaticMarkup(element);

    expect(html).toContain("経路検索を一時的に停止しています");
  });

  describe("Vercel 上", () => {
    const ORIGINAL_ENV = { ...process.env };
    const PARAMS = {
      originType: "home_station",
      destinationType: "station",
      destinationId: YOKOHAMA,
      mode: "easy",
    };

    beforeEach(() => {
      process.env.VERCEL_ENV = "production";
      process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
      process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
    });

    afterEach(() => {
      process.env = { ...ORIGINAL_ENV };
    });

    test("URL を直接開いても結果パスが無ければ Turnstile を表示し、AI 呼び出しへ進まない", async () => {
      const { default: RouteResultPage } = await import("@/app/routes/result/page");

      const element = await RouteResultPage({
        searchParams: Promise.resolve({ ...PARAMS, pass: "crafted" }),
      });
      const html = renderToStaticMarkup(element);

      expect(html).toContain("ロボットでないことを確認しています");
      expect(checkRoutesSearchRateLimitMock).not.toHaveBeenCalled();
    });

    test("バリアフリーでは Turnstile を求めずに確認できないと案内する", async () => {
      const { default: RouteResultPage } = await import("@/app/routes/result/page");

      const html = renderToStaticMarkup(
        await RouteResultPage({ searchParams: Promise.resolve({ ...PARAMS, mode: "accessible" }) })
      );

      expect(html).toContain("バリアフリー経路を確認できません");
      expect(html).not.toContain("ロボットでないことを確認しています");
    });

    test("サイトキーが未設定なら停止中の案内を出す", async () => {
      delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
      const { default: RouteResultPage } = await import("@/app/routes/result/page");

      const html = renderToStaticMarkup(
        await RouteResultPage({ searchParams: Promise.resolve(PARAMS) })
      );

      expect(html).toContain("経路検索を一時的に停止しています");
    });
  });
});
