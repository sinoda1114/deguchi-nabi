import { LookupUnavailableError } from "@/lib/integrations/lookup-unavailable-error";
import { describe, expect, test } from "vitest";
import {
  candidateLabel,
  isSameFavoriteTarget,
  parseCoordinatesParam,
  searchDestinationCandidates,
  toFavoriteDestinationInput,
  toSearchCandidate,
  type PlaceResolutionDeps,
  type SearchCandidate,
} from "@/lib/services/place-resolution";
import type { Destination, Station } from "@/lib/domain/station";
import type { FavoriteDestination } from "@/lib/domain/user";
import type { StationProviderPort } from "@/lib/integrations/station-provider/StationProviderPort";
import type { PlaceProviderPort } from "@/lib/integrations/place-provider/PlaceProviderPort";

const STATION: Station = {
  stationId: "st_1",
  stationName: "テスト駅",
  operator: "テスト鉄道",
  lines: ["テスト線"],
  prefecture: "東京都",
  latitude: 0,
  longitude: 0,
};

const DESTINATION: Destination = {
  destinationId: "dest_1",
  name: "テスト施設",
  category: "facility",
  address: "東京都テスト区1-1-1",
  latitude: 0,
  longitude: 0,
  nearestStationCandidates: ["st_1", "st_2"],
};

describe("candidateLabel", () => {
  test("station candidate は駅名を返す", () => {
    expect(candidateLabel({ kind: "station", station: STATION })).toBe("テスト駅");
  });

  test("place candidate は施設名を返す", () => {
    expect(candidateLabel({ kind: "place", destination: DESTINATION })).toBe("テスト施設");
  });
});

describe("toFavoriteDestinationInput", () => {
  test("station candidate から kind/station/label を持つ入力を作る", () => {
    const candidate: SearchCandidate = { kind: "station", station: STATION };
    expect(toFavoriteDestinationInput(candidate)).toEqual({
      kind: "station",
      station: STATION,
      label: "テスト駅",
    });
  });

  test("place candidate から kind/destination/label を持つ入力を作る", () => {
    const candidate: SearchCandidate = { kind: "place", destination: DESTINATION };
    expect(toFavoriteDestinationInput(candidate)).toEqual({
      kind: "place",
      destination: DESTINATION,
      label: "テスト施設",
    });
  });
});

describe("toSearchCandidate", () => {
  test("station の FavoriteDestination は station candidate に変換される", () => {
    const favorite: FavoriteDestination = {
      favoriteDestinationId: "fd_1",
      userId: "user_1",
      kind: "station",
      station: STATION,
      label: "テスト駅",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(toSearchCandidate(favorite)).toEqual({ kind: "station", station: STATION });
  });

  test("place の FavoriteDestination は place candidate に変換される", () => {
    const favorite: FavoriteDestination = {
      favoriteDestinationId: "fd_2",
      userId: "user_1",
      kind: "place",
      destination: DESTINATION,
      label: "テスト施設",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    expect(toSearchCandidate(favorite)).toEqual({ kind: "place", destination: DESTINATION });
  });
});

describe("isSameFavoriteTarget", () => {
  const stationFavorite: FavoriteDestination = {
    favoriteDestinationId: "fd_1",
    userId: "user_1",
    kind: "station",
    station: STATION,
    label: "テスト駅",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const placeFavorite: FavoriteDestination = {
    favoriteDestinationId: "fd_2",
    userId: "user_1",
    kind: "place",
    destination: DESTINATION,
    label: "テスト施設",
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  test("同じ駅IDの station candidate は一致する", () => {
    expect(isSameFavoriteTarget(stationFavorite, { kind: "station", station: STATION })).toBe(
      true
    );
  });

  test("異なる駅IDの station candidate は一致しない", () => {
    const other: Station = { ...STATION, stationId: "st_2" };
    expect(isSameFavoriteTarget(stationFavorite, { kind: "station", station: other })).toBe(
      false
    );
  });

  test("同じ施設IDの place candidate は一致する", () => {
    expect(
      isSameFavoriteTarget(placeFavorite, { kind: "place", destination: DESTINATION })
    ).toBe(true);
  });

  test("kind が異なると一致しない", () => {
    expect(isSameFavoriteTarget(stationFavorite, { kind: "place", destination: DESTINATION })).toBe(
      false
    );
  });
});

describe("searchDestinationCandidates", () => {
  function buildDeps(searchPlaces: PlaceProviderPort["searchPlaces"]): PlaceResolutionDeps {
    const stationProvider: StationProviderPort = {
      async searchStations() {
        return [];
      },
      async getStation() {
        return null;
      },
      async getPlatforms() {
        return [];
      },
      async getFacilities() {
        return [];
      },
      async getBoardingPosition() {
        return null;
      },
      async nearestStations() {
        return [];
      },
    };
    const placeProvider: PlaceProviderPort = {
      searchPlaces,
      async getPlace() {
        return null;
      },
    };
    return { stationProvider, placeProvider };
  }

  test("near を渡すと placeProvider.searchPlaces にそのまま座標を渡す(目的地検索の位置バイアス)", async () => {
    const receivedArgs: unknown[][] = [];
    const deps = buildDeps(async (query, near) => {
      receivedArgs.push([query, near]);
      return [];
    });

    await searchDestinationCandidates("スターバックス", deps, { lat: 35.4436, lng: 139.585 });

    expect(receivedArgs[0]).toEqual(["スターバックス", { lat: 35.4436, lng: 139.585 }]);
  });

  test("near を渡さない場合は placeProvider.searchPlaces に undefined を渡す(従来通り全国検索)", async () => {
    const receivedArgs: unknown[][] = [];
    const deps = buildDeps(async (query, near) => {
      receivedArgs.push([query, near]);
      return [];
    });

    await searchDestinationCandidates("スターバックス", deps);

    expect(receivedArgs[0]).toEqual(["スターバックス", undefined]);
  });
});

describe("searchDestinationCandidates の障害", () => {
  const fail = () => Promise.reject(new LookupUnavailableError("テスト"));

  function search(
    searchStations: () => Promise<Station[]>,
    searchPlaces: () => Promise<Destination[]>
  ) {
    return searchDestinationCandidates("渋谷", {
      stationProvider: { searchStations } as unknown as StationProviderPort,
      placeProvider: { searchPlaces } as unknown as PlaceProviderPort,
    });
  }

  test("施設の検索だけが失敗したら、駅の候補を理由つきで返す", async () => {
    expect(await search(async () => [STATION], fail)).toEqual({
      ok: true,
      candidates: [{ kind: "station", station: STATION }],
      notice: "施設の検索に失敗したため、駅だけを表示しています。",
    });
  });

  test("駅の検索だけが失敗したら、施設の候補を理由つきで返す", async () => {
    expect(await search(fail, async () => [DESTINATION])).toEqual({
      ok: true,
      candidates: [{ kind: "place", destination: DESTINATION }],
      notice: "駅の検索に失敗したため、施設だけを表示しています。",
    });
  });

  test("失敗して候補が1つもなければ、0件ではなく 503 にする", async () => {
    expect(await search(async () => [], fail)).toMatchObject({ ok: false, status: 503 });
  });

  test("検索先の障害以外の例外は隠さない", async () => {
    await expect(search(async () => [], () => Promise.reject(new TypeError("bug")))).rejects.toThrow(
      TypeError
    );
  });
});

describe("parseCoordinatesParam", () => {
  test("有効な緯度経度を座標に変換する", () => {
    expect(parseCoordinatesParam("35.4436", "139.585")).toEqual({ lat: 35.4436, lng: 139.585 });
  });

  test("lat が null(未指定)の場合は null を返す(Number(null)が0になる罠を回避)", () => {
    expect(parseCoordinatesParam(null, "139.585")).toBeNull();
  });

  test("lng が null(未指定)の場合は null を返す", () => {
    expect(parseCoordinatesParam("35.4436", null)).toBeNull();
  });

  test("両方 null の場合も null を返す(0,0 にならない)", () => {
    expect(parseCoordinatesParam(null, null)).toBeNull();
  });

  test("空文字の場合は null を返す", () => {
    expect(parseCoordinatesParam("", "")).toBeNull();
  });

  test("数値に変換できない文字列は null を返す", () => {
    expect(parseCoordinatesParam("abc", "139.585")).toBeNull();
  });

  test("緯度が範囲外(-90〜90)の場合は null を返す", () => {
    expect(parseCoordinatesParam("999", "139.585")).toBeNull();
  });

  test("経度が範囲外(-180〜180)の場合は null を返す", () => {
    expect(parseCoordinatesParam("35.4436", "999")).toBeNull();
  });
});
