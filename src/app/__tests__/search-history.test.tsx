import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { openTursoTestDb, type TursoTestDb } from "@/test-support/turso-test-db";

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
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/integrations", async () => {
  const { decodeHeartRailsStationId } = await import(
    "@/lib/integrations/station-provider/heartrails"
  );
  return {
    routeProvider: {
      findRailRoutes: async (fromStationId: string, toStationId: string) => [
        {
          originStationId: fromStationId,
          arrivalStationId: toStationId,
          transferCount: 0,
          estimatedDurationMinutes: 10,
          segments: [
            {
              fromStationId,
              toStationId,
              line: "相鉄本線",
              direction: "横浜方面",
              platformId: "",
              estimatedMinutes: 10,
            },
          ],
        },
      ],
    },
    stationProvider: {
      getStation: async (id: string) => decodeHeartRailsStationId(id),
      getPlatforms: async () => [],
      getFacilities: async () => [],
      getBoardingPosition: async () => null,
    },
    placeProvider: { getPlace: async () => null },
  };
});

import { GET as listHistory } from "@/app/api/history/route";
import { POST as searchApi } from "@/app/api/routes/search/route";
import { RouteResultBody } from "@/components/result/RouteResultBody";
import { getMember } from "@/lib/auth/member";
import { createSession } from "@/lib/auth/session";
import { searchDeadlineFromNow } from "@/lib/integrations/ai/search-deadline";
import { createUser } from "@/lib/store/user-repository";

const origin = {
  type: "station" as const,
  stationId: `hr_${encodeURIComponent("西谷")}_139.5701_35.4787`,
};
const destination = {
  type: "station" as const,
  stationId: `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`,
};

/** 検索して、利用者に見える案内を返す。 */
const SEARCHES: [string, () => Promise<string>][] = [
  [
    "検索 API",
    async () => {
      const response = await searchApi(
        new NextRequest("http://localhost/api/routes/search", {
          method: "POST",
          body: JSON.stringify({ origin, destination, mode: "easy" }),
        })
      );
      return response.text();
    },
  ],
  [
    "結果画面",
    async () =>
      renderToStaticMarkup(
        await RouteResultBody({
          origin,
          destination,
          mode: "easy",
          user: (await getMember()).user,
          searchDeadline: searchDeadlineFromNow(),
        })
      ),
  ],
];

async function signUp(email: string): Promise<string> {
  const user = await createUser(email, "password123");
  await createSession(user!.userId);
  return user!.userId;
}

async function historyLabels(): Promise<string[]> {
  const { history } = await (await listHistory()).json();
  return history.map(
    (entry: { originLabel: string; destinationLabel: string }) =>
      `${entry.originLabel} → ${entry.destinationLabel}`
  );
}

describe.each(SEARCHES)("%s の履歴", (_name, search) => {
  let testDb: TursoTestDb;

  beforeEach(async () => {
    vi.stubEnv("VERCEL_ENV", "");
    testDb = await openTursoTestDb();
    return () => {
      testDb.dispose();
      cookieJar.clear();
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    };
  });

  test("検索した会員の履歴にだけ残る", async () => {
    const otherUserId = await signUp("other@example.com");
    await signUp("u@example.com");

    expect(await search()).toContain("横浜駅");

    expect(await historyLabels()).toEqual(["西谷駅 → 横浜駅"]);
    await createSession(otherUserId);
    expect(await historyLabels()).toEqual([]);
  });

  test("履歴を保存できなくても、案内は出る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await signUp("u@example.com");
    await testDb.client.execute("DROP TABLE user_records");

    expect(await search()).toContain("横浜駅");
  });
});
