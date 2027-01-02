// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  loadSearchFormDraft,
  saveSearchFormDraft,
  type SearchFormDraft,
} from "@/lib/search-form-persistence";

const DRAFT: SearchFormDraft = {
  origin: { type: "station", stationId: "st_1", label: "テスト駅" },
  destination: {
    kind: "station",
    station: {
      stationId: `hr_${encodeURIComponent("行き先")}_139.7000_35.6000`,
      stationName: "行き先駅",
      operator: "テスト鉄道",
      lines: ["テスト線"],
      prefecture: "東京都",
      latitude: 0,
      longitude: 0,
    },
  },
  mode: "accessible",
};

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("saveSearchFormDraft / loadSearchFormDraft", () => {
  test("保存した内容をそのまま復元できる", () => {
    saveSearchFormDraft(DRAFT);
    expect(loadSearchFormDraft()).toEqual(DRAFT);
  });

  test("出発駅の座標は保存せず、復元のときに駅 ID から戻す", () => {
    const stationId = `hr_${encodeURIComponent("横浜")}_139.6199_35.4658`;
    const origin = { type: "station" as const, stationId, label: "横浜駅" };
    saveSearchFormDraft({
      ...DRAFT,
      origin: { ...origin, latitude: 35.4658, longitude: 139.6199 },
      destination: null,
    });

    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain("latitude");
    expect(loadSearchFormDraft()?.origin).toEqual({
      ...origin,
      latitude: 35.4658,
      longitude: 139.6199,
    });
  });

  test("未保存の場合は null を返す", () => {
    expect(loadSearchFormDraft()).toBeNull();
  });

  test("壊れたJSONが保存されていても null を返す", () => {
    window.sessionStorage.setItem("deguchi-nabi:search-form-draft", "{not-json");
    expect(loadSearchFormDraft()).toBeNull();
  });

  test("形が壊れた項目だけを捨て、残りは復元する", () => {
    window.sessionStorage.setItem(
      "deguchi-nabi:search-form-draft",
      JSON.stringify({ origin: DRAFT.origin, destination: { kind: "station" }, mode: "unknown" })
    );
    expect(loadSearchFormDraft()).toEqual({ origin: DRAFT.origin, destination: null, mode: "easy" });
  });

  test("sessionStorage が使えないときは、下書きなしとして続ける", () => {
    const denied = () => {
      throw new DOMException("denied", "SecurityError");
    };
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(denied);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(denied);

    expect(loadSearchFormDraft()).toBeNull();
    expect(() => saveSearchFormDraft(DRAFT)).not.toThrow();
    getItem.mockRestore();
    setItem.mockRestore();
  });
});
