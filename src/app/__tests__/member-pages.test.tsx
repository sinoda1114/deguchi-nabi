import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { decodeHeartRailsStationId } from "@/lib/integrations/station-provider/heartrails";
import { parseRouteSearchQuery } from "@/lib/services/route-search-query";
import { openTursoTestDb } from "@/test-support/turso-test-db";

const cookieJar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string) => void cookieJar.set(name, value),
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const { createSession } = await import("@/lib/auth/session");
const { createUser } = await import("@/lib/store/user-repository");
const { addFavorite } = await import("@/lib/store/favorite-repository");
const { addHistoryEntry } = await import("@/lib/store/history-repository");
const { createFeedback } = await import("@/lib/store/feedback-repository");
const { default: AdminFeedbackPage } = await import("@/app/admin/feedback/page");

const PAGES: [string, () => Promise<ReactElement>][] = [
  ["ホーム", async () => (await import("@/app/page")).default()],
  ["履歴", async () => (await import("@/app/history/page")).default()],
  ["保存したルート", async () => (await import("@/app/favorites/page")).default()],
];
const QUERY = {
  originStationId: `hr_${encodeURIComponent("西谷")}_139.5701_35.4787`,
  destinationStationId: `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`,
  mode: "fastest" as const,
};

describe("会員の画面", () => {
  let userId: string;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-31T15:30:00Z") });
    const db = await openTursoTestDb();
    const user = await createUser("u@example.com", "password123");
    userId = user!.userId;
    await createSession(userId);
    for (const name of ["1件目", "2件目", "3件目", "4件目"]) {
      await addFavorite(userId, "r", name, QUERY);
    }
    await addHistoryEntry({
      userId,
      originLabel: "西谷駅",
      destinationLabel: "横浜駅",
      query: QUERY,
    } as Parameters<typeof addHistoryEntry>[0]);
    return () => {
      db.dispose();
      vi.useRealTimers();
      vi.unstubAllEnvs();
    };
  });

  test.each(PAGES)("%s のリンクは、保存した駅 ID のまま検索する", async (_name, page) => {
    const html = renderToStaticMarkup(await page());
    const links = [...html.matchAll(/href="(\/routes\/result[^"]+)"/g)].map(([, href]) =>
      href.replaceAll("&amp;", "&")
    );

    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      const params = Object.fromEntries(new URL(link, "http://localhost").searchParams);
      expect(decodeHeartRailsStationId(params.originStationId)?.stationName).toBe("西谷駅");
      expect(parseRouteSearchQuery(params)).toEqual({
        ok: true,
        query: {
          origin: { type: "station", stationId: QUERY.originStationId },
          destination: { type: "station", stationId: QUERY.destinationStationId },
          mode: "fastest",
        },
      });
    }
  });

  test("履歴の日時は、サーバーの時間帯によらず日本時間で出す", async () => {
    vi.stubEnv("TZ", "UTC");
    const html = renderToStaticMarkup(await PAGES[1][1]());
    expect(html).toContain("2027/1/1 0:30:0");
  });

  test("ホームには、新しく保存した3件を新しい順に出す", async () => {
    const html = renderToStaticMarkup(await PAGES[0][1]());
    expect(html.match(/\d件目/g)).toEqual(["4件目", "3件目", "2件目"]);
  });

  test("管理画面は、一般の会員をトップへ戻し、管理者には報告を出す", async () => {
    await createFeedback({
      userId: "reporter",
      routeGuideId: "r1",
      category: "wrong_exit",
      targetEntity: "横浜駅 南口",
      reportedValue: null,
      suggestedValue: null,
      comment: null,
    });
    await expect(AdminFeedbackPage()).rejects.toThrow(/^redirect:\/$/);

    vi.stubEnv("ADMIN_USER_IDS", userId);
    expect(renderToStaticMarkup(await AdminFeedbackPage())).toContain("横浜駅 南口");
  });
});
