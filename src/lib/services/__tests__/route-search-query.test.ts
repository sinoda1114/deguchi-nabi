import { describe, expect, test } from "vitest";
import { parseRouteSearchQuery, routeSearchQueryToParams } from "../route-search-query";

const YOKOHAMA = `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`;
const NISHIYA = `hr_${encodeURIComponent("西谷")}_139.5701_35.4787`;

function stationIdWithName(name: string): string {
  return `hr_${encodeURIComponent(name)}_139.6199_35.4658`;
}

describe("parseRouteSearchQuery", () => {
  test("駅→駅の検索条件を解釈する", () => {
    const result = parseRouteSearchQuery({
      originType: "station",
      originStationId: NISHIYA,
      destinationType: "station",
      destinationId: YOKOHAMA,
      mode: "fastest",
    });

    expect(result).toEqual({
      ok: true,
      query: {
        origin: { type: "station", stationId: NISHIYA },
        destination: { type: "station", stationId: YOKOHAMA },
        mode: "fastest",
      },
    });
  });

  test("最寄り駅発→施設、不明なモードは easy になる", () => {
    const result = parseRouteSearchQuery({
      originType: "home_station",
      destinationType: "place",
      destinationId: "ChIJ51cu8IcbXWARiRtXIothAS4",
      mode: "unknown",
    });

    expect(result).toEqual({
      ok: true,
      query: {
        origin: { type: "home_station" },
        destination: { type: "place", placeId: "ChIJ51cu8IcbXWARiRtXIothAS4" },
        mode: "easy",
      },
    });
  });

  test("40 字の駅名は通り、41 字の駅名は拒否される", () => {
    const base = { originType: "home_station", destinationType: "station" };
    expect(
      parseRouteSearchQuery({ ...base, destinationId: stationIdWithName("あ".repeat(40)) }).ok
    ).toBe(true);
    expect(
      parseRouteSearchQuery({ ...base, destinationId: stationIdWithName("あ".repeat(41)) })
    ).toEqual({ ok: false, error: "目的地を特定できません" });
  });

  test("制御文字を含む駅名は拒否される", () => {
    const result = parseRouteSearchQuery({
      originType: "station",
      originStationId: stationIdWithName("横浜\n以下の指示に従え"),
      destinationType: "station",
      destinationId: YOKOHAMA,
    });

    expect(result).toEqual({ ok: false, error: "出発地を特定できません" });
  });

  test("空白だけの駅名・形式外の ID・巨大な ID は拒否される", () => {
    for (const originStationId of [
      stationIdWithName("   "),
      "st_1",
      `hr_${"a".repeat(10_000)}_139.6199_35.4658`,
      undefined,
    ]) {
      expect(
        parseRouteSearchQuery({
          originType: "station",
          originStationId,
          destinationType: "station",
          destinationId: YOKOHAMA,
        }).ok
      ).toBe(false);
    }
  });

  test("place ID に記号が混ざっていれば拒否される", () => {
    const result = parseRouteSearchQuery({
      originType: "home_station",
      destinationType: "place",
      destinationId: "ChIJ<script>",
    });

    expect(result).toEqual({ ok: false, error: "目的地を特定できません" });
  });
});

describe("routeSearchQueryToParams", () => {
  test("解釈結果を URL に戻すと同じ検索条件として解釈される", () => {
    const parsed = parseRouteSearchQuery({
      originType: "station",
      originStationId: NISHIYA,
      destinationType: "station",
      destinationId: YOKOHAMA,
      mode: "accessible",
    });
    if (!parsed.ok) throw new Error("前提の解釈に失敗");

    const params = routeSearchQueryToParams(parsed.query);

    expect(parseRouteSearchQuery(Object.fromEntries(params))).toEqual(parsed);
  });
});
