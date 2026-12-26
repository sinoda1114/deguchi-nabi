import type { ReactElement } from "react";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openTursoTestDb, type TursoTestDb } from "@/test-support/turso-test-db";

const cookieJar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string) => void cookieJar.set(name, value),
    delete: (name: string) => void cookieJar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.1" }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

vi.mock("@/lib/services/route-search-orchestrator", () => ({
  resolveAndSearchRoute: async () => ({
    ok: true,
    route: { routeId: "route_1" },
    originStationId: "a",
    originLabel: "出発",
    destinationStationId: "b",
    destinationLabel: "到着",
  }),
}));

const { createSession } = await import("@/lib/auth/session");
const { createUser } = await import("@/lib/store/user-repository");
const { default: Home } = await import("@/app/page");

const NOTICE = "会員機能を一時的に利用できません";
const STATION = (name: string) => `hr_${encodeURIComponent(name)}_139.6199_35.4658`;

const MEMBER_PAGES: Record<string, () => Promise<ReactElement>> = {
  保存したルート: async () => (await import("@/app/favorites/page")).default(),
  履歴: async () => (await import("@/app/history/page")).default(),
  よく使う行き先: async () => (await import("@/app/favorites/destinations/page")).default(),
  設定: async () => (await import("@/app/settings/page")).default(),
  最寄り駅の登録: async () => (await import("@/app/onboarding/page")).default(),
  管理画面: async () => (await import("@/app/admin/feedback/page")).default(),
  誤りの報告: async () =>
    (await import("@/app/feedback/page")).default({ searchParams: Promise.resolve({ routeGuideId: "r" }) }),
};

async function searchApi(origin: unknown): Promise<Response> {
  const { POST } = await import("@/app/api/routes/search/route");
  return POST(
    new NextRequest("http://localhost/api/routes/search", {
      method: "POST",
      body: JSON.stringify({
        origin,
        destination: { type: "station", stationId: STATION("横浜") },
        mode: "easy",
      }),
    })
  );
}

describe("ログイン中に会員データを読めないとき", () => {
  let testDb: TursoTestDb;

  beforeEach(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("VERCEL_ENV", "");
    testDb = await openTursoTestDb();
    const user = await createUser("u@example.com", "password123");
    await createSession(user!.userId);
  });

  afterEach(() => {
    testDb.dispose();
    cookieJar.clear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test.each(["sessions", "users", "user_records"])(
    "トップは %s を読めなくても検索フォームを出し、会員機能だけ使えないと知らせる",
    async (table) => {
      expect(renderToStaticMarkup(await Home())).not.toContain(NOTICE);

      await testDb.client.execute(`DROP TABLE ${table}`);
      const html = renderToStaticMarkup(await Home());

      expect(html).toContain("ルートを検索");
      expect(html).toContain(NOTICE);
      expect(html).not.toContain('href="/login"');
    }
  );

  test("応答が返らないときも、待ち続けずにトップを出す", async () => {
    vi.spyOn(testDb.client, "execute").mockImplementation(() => new Promise(() => {}));
    vi.useFakeTimers();

    const rendered = Home();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(renderToStaticMarkup(await rendered)).toContain(NOTICE);
  });

  test.each(Object.keys(MEMBER_PAGES))(
    "%s の画面は、ログイン画面へ送らずに使えないと知らせる",
    async (name) => {
      await testDb.client.execute("DROP TABLE sessions");

      expect(renderToStaticMarkup(await MEMBER_PAGES[name]())).toContain(NOTICE);
    }
  );

  test("駅を指定した検索はそのまま使える", async () => {
    await testDb.client.execute("DROP TABLE sessions");

    expect((await searchApi({ type: "station", stationId: STATION("新宿") })).status).toBe(200);
  });

  test("登録した最寄り駅からの検索は、未登録と言わずに使えない理由を返す", async () => {
    await testDb.client.execute("DROP TABLE sessions");

    const res = await searchApi({ type: "home_station" });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("最寄り駅");

    const { default: ResultPage } = await import("@/app/routes/result/page");
    const html = renderToStaticMarkup(
      await ResultPage({
        searchParams: Promise.resolve({
          originType: "home_station",
          destinationType: "station",
          destinationId: STATION("横浜"),
          mode: "easy",
        }),
      })
    );
    expect(html).toContain(NOTICE);
    expect(html).toContain("出発駅を選んで");
  });

  test("会員の API は 503 と理由を返す", async () => {
    await testDb.client.execute("DROP TABLE sessions");
    const { GET } = await import("@/app/api/favorites/route");

    const res = await GET();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain(NOTICE);
  });
});
