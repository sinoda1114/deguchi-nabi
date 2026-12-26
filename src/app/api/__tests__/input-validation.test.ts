import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

const nearestStations = vi.hoisted(() => vi.fn(async () => []));
const saved = vi.hoisted(() => ({ favorites: [] as unknown[], feedback: [] as unknown[] }));

vi.mock("@/lib/integrations", () => ({ stationProvider: { nearestStations } }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => ({ userId: "u1" }) }));
vi.mock("@/lib/store/favorite-repository", () => ({
  listFavorites: async () => saved.favorites,
  addFavorite: async (...args: unknown[]) => {
    saved.favorites.push(args);
    return { ok: true, favorite: {} };
  },
}));
vi.mock("@/lib/store/feedback-repository", () => ({
  createFeedback: async (input: unknown) => {
    saved.feedback.push(input);
    return input;
  },
}));

import { POST as addFavorite } from "../favorites/route";
import { POST as sendFeedback } from "../feedback/route";
import { GET as nearest } from "../stations/nearest/route";

const YOKOHAMA = `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`;
const NISHIYA = `hr_${encodeURIComponent("西谷")}_139.5701_35.4787`;

const LONG_ROUTE_ID = ["リゾートゲートウェイ・ステーション", "東京ディズニーランド・ステーション"]
  .map((name) => `hr_${encodeURIComponent(name)}_139.8808_35.6362`)
  .reduce((from, to) => `route_${from}_${to}_easy`);

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api", { method: "POST", body: JSON.stringify(body) });
}

beforeEach(() => {
  nearestStations.mockClear();
  saved.favorites = [];
  saved.feedback = [];
});

describe("GET /api/stations/nearest", () => {
  const search = (query: string) =>
    nearest(new NextRequest(`http://localhost/api/stations/nearest${query}`));

  test.each(["", "?lat=&lng=", "?lat=35.4", "?lat=x&lng=1", "?lat=9999&lng=1e300"])(
    "座標として使えない %s は 400 で、外部の駅検索を呼ばない",
    async (query) => {
      expect((await search(query)).status).toBe(400);
      expect(nearestStations).not.toHaveBeenCalled();
    }
  );

  test("正しい座標はそのまま駅検索へ渡す", async () => {
    expect((await search("?lat=35.4&lng=139.6")).status).toBe(200);
    expect(nearestStations).toHaveBeenCalledWith(35.4, 139.6, 5);
  });
});

describe("POST /api/favorites", () => {
  const VALID = {
    routeGuideId: "r1",
    label: "西谷駅 → 横浜駅",
    query: { originStationId: NISHIYA, destinationStationId: YOKOHAMA, mode: "easy" },
  };

  test.each([
    ["駅 ID が object", { ...VALID, query: { ...VALID.query, originStationId: { toString: null } } }],
    ["駅 ID の形でない", { ...VALID, query: { ...VALID.query, destinationStationId: "a" } }],
    ["モードが不明", { ...VALID, query: { ...VALID.query, mode: "easy&pass=x" } }],
    ["表示名が長すぎる", { ...VALID, label: "駅".repeat(301) }],
  ])("%s なら 400 で保存しない", async (_name, body) => {
    expect((await addFavorite(post(body))).status).toBe(400);
    expect(saved.favorites).toHaveLength(0);
  });

  test.each([VALID.routeGuideId, LONG_ROUTE_ID])("正しい内容は保存する(%s)", async (routeGuideId) => {
    expect((await addFavorite(post({ ...VALID, routeGuideId }))).status).toBe(200);
    expect(saved.favorites).toHaveLength(1);
  });
});

describe("POST /api/feedback", () => {
  const VALID = { routeGuideId: "r1", category: "wrong_exit", targetEntity: "渋谷駅 B5出口" };

  test.each([
    ["コメント", { comment: "あ".repeat(2001) }],
    ["対象", { targetEntity: "あ".repeat(201) }],
    ["今の表示", { reportedValue: "あ".repeat(201) }],
    ["正しいと思う情報", { suggestedValue: "あ".repeat(201) }],
  ])("%s が長すぎると 400 で保存しない", async (_name, override) => {
    expect((await sendFeedback(post({ ...VALID, ...override }))).status).toBe(400);
    expect(saved.feedback).toHaveLength(0);
  });

  test("上限ちょうどのコメントは保存する", async () => {
    expect((await sendFeedback(post({ ...VALID, comment: "あ".repeat(2000) }))).status).toBe(200);
    expect(saved.feedback).toHaveLength(1);
  });

  test("駅名が長い経路についても送れる", async () => {
    expect(LONG_ROUTE_ID.length).toBeGreaterThan(300);
    expect((await sendFeedback(post({ ...VALID, routeGuideId: LONG_ROUTE_ID }))).status).toBe(200);
  });
});
