import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Destination, Station } from "@/lib/domain/station";
import { GooglePlaceAdapter } from "@/lib/integrations/place-provider/GooglePlaceAdapter";
import { searchStationsFromHeartRails } from "@/lib/integrations/station-provider/heartrails";
import type { StationProviderPort } from "@/lib/integrations/station-provider/StationProviderPort";

const nearestStations = vi.hoisted(() => vi.fn(async () => []));
const saved = vi.hoisted(() => ({
  favorites: [] as unknown[],
  destinations: [] as unknown[],
  feedback: [] as unknown[],
}));

vi.mock("@/lib/integrations", () => ({ stationProvider: { nearestStations } }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => ({ userId: "u1" }) }));
vi.mock("@/lib/store/favorite-repository", () => ({
  listFavorites: async () => saved.favorites,
  addFavorite: async (...args: unknown[]) => {
    saved.favorites.push(args);
    return { ok: true, favorite: {} };
  },
}));
vi.mock("@/lib/store/favorite-destination-repository", () => ({
  listFavoriteDestinations: async () => saved.destinations,
  addFavoriteDestination: async (_userId: string, input: unknown) => {
    saved.destinations.push(input);
    return { ok: true, favoriteDestination: {} };
  },
}));
vi.mock("@/lib/store/feedback-repository", () => ({
  createFeedback: async (input: unknown) => {
    saved.feedback.push(input);
    return input;
  },
}));

import { POST as addFavoriteDestination } from "../favorite-destinations/route";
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
  saved.destinations = [];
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

describe("POST /api/favorite-destinations", () => {
  const STATION: Station = {
    stationId: YOKOHAMA,
    stationName: "横浜駅",
    operator: "",
    lines: ["JR東海道本線", "相鉄本線"],
    prefecture: "神奈川県",
    latitude: 35.4658,
    longitude: 139.6199,
  };
  const PLACE_WITHOUT_OPTIONAL: Destination = {
    destinationId: "ChIJ_sample-place",
    name: "テスト施設",
    category: "facility",
    address: "神奈川県横浜市西区1-1-1",
    latitude: 35.4658,
    longitude: 139.6199,
    nearestStationCandidates: [YOKOHAMA],
  };
  const PLACE: Destination = {
    ...PLACE_WITHOUT_OPTIONAL,
    websiteUri: "https://example.com/",
    businessStatus: "closed_temporarily",
  };
  const station = (override: object = {}) => ({
    kind: "station",
    station: { ...STATION, ...override },
  });
  const place = (override: object = {}) => ({
    kind: "place",
    destination: { ...PLACE, ...override },
  });
  const save = (candidate: unknown) => addFavoriteDestination(post({ candidate }));

  afterEach(() => vi.unstubAllGlobals());

  test.each([
    ["駅名が長すぎる", station({ stationName: "駅".repeat(10_000) })],
    ["住所が長すぎる", place({ address: "あ".repeat(10_000) })],
    ["路線が多すぎる", station({ lines: Array(5_000).fill("路線") })],
    ["駅 ID の形でない", station({ stationId: "a" })],
    ["施設 ID の形でない", place({ destinationId: "places/a b" })],
    ["緯度が範囲外", station({ latitude: 90.1 })],
    ["経度が範囲外", place({ longitude: -180.1 })],
    ["座標が数でない", place({ latitude: NaN })],
    ["路線が文字列でない", station({ lines: ["相鉄本線", { name: "JR" }] })],
    ["最寄り駅の候補が文字列でない", place({ nearestStationCandidates: [null] })],
    ["施設の種類が不明", place({ category: "unknown" })],
    ["営業状態が不明", place({ businessStatus: "unknown" })],
    ["公式サイトが文字列でない", place({ websiteUri: { href: "https://example.com/" } })],
  ])("%s なら 400 で保存しない", async (_name, candidate) => {
    expect((await save(candidate)).status).toBe(400);
    expect(saved.destinations).toHaveLength(0);
  });

  test("桁が大きすぎて無限大になる座標は 400 で保存しない", async () => {
    const body = JSON.stringify({ candidate: station() }).replace(
      '"latitude":35.4658',
      '"latitude":1e999'
    );
    const res = await addFavoriteDestination(
      new NextRequest("http://localhost/api", { method: "POST", body })
    );
    expect(res.status).toBe(400);
    expect(saved.destinations).toHaveLength(0);
  });

  test("正しい駅と施設は、そのまま保存する", async () => {
    for (const candidate of [
      station(),
      place(),
      place({ websiteUri: null, businessStatus: "operational" }),
      { kind: "place", destination: PLACE_WITHOUT_OPTIONAL },
    ]) {
      expect((await save(candidate)).status).toBe(200);
    }
    expect(saved.destinations).toEqual([
      { kind: "station", station: STATION, label: "横浜駅" },
      { kind: "place", destination: PLACE, label: "テスト施設" },
      {
        kind: "place",
        destination: { ...PLACE, websiteUri: null, businessStatus: "operational" },
        label: "テスト施設",
      },
      { kind: "place", destination: PLACE_WITHOUT_OPTIONAL, label: "テスト施設" },
    ]);
  });

  test("余分な項目は、長くても断らずに捨てて保存する", async () => {
    const extra = { note: "あ".repeat(10_000) };
    expect((await save({ ...station({ extra }), extra })).status).toBe(200);
    expect((await save({ ...place({ extra }), extra })).status).toBe(200);
    expect(saved.destinations).toEqual([
      { kind: "station", station: STATION, label: "横浜駅" },
      { kind: "place", destination: PLACE, label: "テスト施設" },
    ]);
  });

  test("駅の検索で出る候補は、名前と路線が長くても保存する", async () => {
    const entry = { name: "駅".repeat(40), prefecture: "東京都", x: 139.767125, y: 35.681236 };
    const lines = Array.from({ length: 30 }, (_, i) => `${i}`.padStart(50, "線"));
    vi.stubGlobal("fetch", async () =>
      Response.json({ response: { station: lines.map((line) => ({ ...entry, line })) } })
    );
    const [found] = await searchStationsFromHeartRails("駅");

    expect((await save({ kind: "station", station: found })).status).toBe(200);
    expect(saved.destinations).toEqual([
      { kind: "station", station: found, label: found.stationName },
    ]);
    expect(found.lines).toEqual(lines);
  });

  test("施設の検索で出る候補は、URL が長くても、名前や位置が無くても保存する", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        places: [
          {
            id: "a".repeat(256),
            displayName: { text: "施".repeat(200) },
            formattedAddress: "日本、〒220-0011 神奈川県横浜市西区高島２丁目".repeat(5),
            location: { latitude: 35.4658123, longitude: 139.6199456 },
            businessStatus: "CLOSED_TEMPORARILY",
            websiteUri: `https://example.com/?q=${"a".repeat(2_000)}`,
          },
          { id: "ChIJminimal", businessStatus: "FUTURE_OPENING" },
        ],
      })
    );
    const found = await new GooglePlaceAdapter("key", {} as StationProviderPort).searchPlaces("施設");
    expect(found).toHaveLength(2);

    for (const destination of found) {
      expect((await save({ kind: "place", destination })).status).toBe(200);
    }
    expect(saved.destinations).toEqual(
      found.map((destination) => ({ kind: "place", destination, label: destination.name }))
    );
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
