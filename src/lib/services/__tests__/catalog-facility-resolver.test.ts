import { describe, expect, test } from "vitest";
import {
  catalogStationNameFrom,
  lookupCatalogStation,
  normalizeStationName,
} from "@/lib/data/station-facility-catalog";
import {
  catalogGateCandidateFromStation,
  resolveFacilityFromCatalog,
} from "@/lib/services/catalog-facility-resolver";
import { isScoringBothHit } from "@/lib/eval/both-hit";
import {
  SHIBUYA_EAST_REJECT,
  SHIBUYA_WEST_ALLOWLIST,
  UECHABE_DOGENZAKA,
} from "@/lib/eval/exit-quality-gate";

describe("station-facility-catalog", () => {
  test("駅名の正規化は末尾の駅を除き HeartRails クラスタを同一視する", () => {
    expect(normalizeStationName("渋谷駅")).toBe("渋谷");
    expect(normalizeStationName("渋谷")).toBe("渋谷");
    expect(catalogStationNameFrom({ stationName: "渋谷駅", stationId: "hr_ignored" })).toBe("渋谷");
    expect(lookupCatalogStation("渋谷駅")?.keys).toContain("渋谷");
  });
});

describe("resolveFacilityFromCatalog 西谷→ウエチャベ", () => {
  test("道玄坂2-9-2 は西側の改札と出口の両方を confirmed にする", () => {
    const rec = resolveFacilityFromCatalog({
      stationName: "渋谷駅",
      arrivalLine: "東急東横線",
      stationCoordinates: { lat: 35.65861, lng: 139.70111 },
      destinationCoordinates: UECHABE_DOGENZAKA.coordinates,
    }).recommendation;

    expect(isScoringBothHit(rec)).toBe(true);
    expect(rec.state).toBe("confirmed");
    if (rec.state !== "confirmed") return;
    expect(SHIBUYA_WEST_ALLOWLIST.gates).toContain(rec.pair.gate!.name);
    expect(SHIBUYA_WEST_ALLOWLIST.exits).toContain(rec.pair.exit!.name);
    expect(SHIBUYA_EAST_REJECT).not.toContain(rec.pair.gate!.name);
    expect(SHIBUYA_EAST_REJECT).not.toContain(rec.pair.exit!.name);
    expect(rec.pair.exit!.name).toBe("A1出口");
    expect(rec.pair.gate!.name).toBe("道玄坂改札");
    expect(rec.pair.exit!.coordinates).toEqual({ lat: 35.658, lng: 139.6984 });
    expect(rec.pair.gate!.coordinates).toEqual({ lat: 35.6582, lng: 139.6991 });
  });

  test("東側の目的地で、遠い道玄坂の改札や出口に替えて案内しない", () => {
    const rec = resolveFacilityFromCatalog({
      stationName: "渋谷駅",
      arrivalLine: "東急東横線",
      stationCoordinates: { lat: 35.65861, lng: 139.70111 },
      destinationCoordinates: { lat: 35.6582, lng: 139.7048 },
    }).recommendation;
    expect(rec.state).toBe("unavailable");
  });

  test("目的地座標が無いときは断定せず BothHit にしない", () => {
    const rec = resolveFacilityFromCatalog({
      stationName: "渋谷駅",
      arrivalLine: "東急東横線",
      stationCoordinates: { lat: 35.65861, lng: 139.70111 },
      destinationCoordinates: null,
    }).recommendation;
    expect(isScoringBothHit(rec)).toBe(false);
    expect(rec.state).toBe("unavailable");
  });

  describe("catalogGateCandidateFromStation", () => {
    const at = (stationName: string, latitude: number, longitude: number) => ({
      stationId: "hr_test",
      stationName,
      operator: "",
      lines: [],
      prefecture: "",
      latitude,
      longitude,
    });
    const SHIBUYA = at("渋谷駅", 35.65861, 139.70111);

    test("ウエチャベでは、東急・東京メトロで着くときの道玄坂改札を返す", () => {
      const candidate = catalogGateCandidateFromStation(SHIBUYA, UECHABE_DOGENZAKA.coordinates);
      expect(candidate?.gateName).toBe("道玄坂改札");
      expect(candidate?.lineGroup.label).toContain("東急東横線");
    });

    test("路線を確認できていない改札が最寄りなら null", () => {
      expect(catalogGateCandidateFromStation(SHIBUYA, { lat: 35.659, lng: 139.7034 })).toBeNull();
    });

    test("目的地の座標が無い、または収録の無い駅では null", () => {
      expect(catalogGateCandidateFromStation(SHIBUYA, null)).toBeNull();
      expect(
        catalogGateCandidateFromStation(at("横浜駅", 35.466, 139.622), { lat: 35.465, lng: 139.622 })
      ).toBeNull();
    });
  });

  test("収録の無い駅は unavailable", () => {
    const rec = resolveFacilityFromCatalog({
      stationName: "横浜駅",
      arrivalLine: "JR東海道本線",
      stationCoordinates: { lat: 35.466, lng: 139.622 },
      destinationCoordinates: { lat: 35.465, lng: 139.622 },
    }).recommendation;
    expect(rec.state).toBe("unavailable");
    expect(isScoringBothHit(rec)).toBe(false);
  });
});
