import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Station } from "@/lib/domain/station";

const searchAndGenerate = vi.fn();
vi.mock("@/lib/integrations/ai/GeminiClient", () => ({
  searchAndGenerateStructuredContentWithSearchText: (...args: unknown[]) =>
    searchAndGenerate(...args),
  searchAndGenerateStructuredContent: vi.fn(async () => null),
}));

const { AiStationAdapter } = await import("@/lib/integrations/station-provider/AiStationAdapter");
const { AiRouteAdapter } = await import("@/lib/integrations/route-provider/AiRouteAdapter");
const { buildRouteTimelineNodes } = await import("../route-timeline-nodes");
const { searchRouteGuide } = await import("../route-search");

function station(stationId: string, stationName: string, longitude: number): Station {
  return {
    stationId,
    stationName,
    operator: "",
    lines: [],
    prefecture: "",
    latitude: 35.5,
    longitude,
  };
}

const SEARCH_TEXT =
  "相鉄本線で横浜へ行き、横浜駅で東急東横線に乗り換える。東急東横線は8号車が中央改札に近い。出口は東口。";
const EXTRACTION = {
  lines: ["相鉄本線", "東急東横線"],
  transferCount: 1,
  transferStations: [{ alightStation: "横浜", boardStation: "横浜" }],
  estimatedMinutes: 50,
  boardingCarNumber: 8,
  boardingDoorPosition: "後方",
  boardingReason: "中央改札に近い",
  boardingConfidence: "high",
  facilityCandidates: [{ gateName: "中央改札", exitName: "東口", confidence: "high" }],
};

async function search(extraction: object, caseId: string) {
  searchAndGenerate.mockResolvedValue({ data: extraction, searchText: SEARCH_TEXT });
  const stations = [
    station(`${caseId}_from`, "西谷駅", 139.56),
    station(`${caseId}_to`, "到着駅", 139.7),
  ];
  const stationProvider = new AiStationAdapter("test-key");
  vi.spyOn(stationProvider, "getStation").mockImplementation(
    async (id) => stations.find((s) => s.stationId === id) ?? null
  );
  const result = await searchRouteGuide(
    {
      originStationId: stations[0].stationId,
      originLabel: "西谷駅",
      destinationStationId: stations[1].stationId,
      destinationLabel: "到着駅",
      destinationCoordinates: null,
      mode: "easy",
      accessibility: { avoidStairs: false, preferElevator: false, preferEscalator: false },
    },
    { stationProvider, routeProvider: new AiRouteAdapter("test-key", stationProvider) }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.route;
}

describe("乗換がある経路の号車案内", () => {
  beforeEach(() => {
    searchAndGenerate.mockReset();
  });

  test("最後の列車の号車を、出発駅ではなく乗換駅で案内する", async () => {
    const route = await search(EXTRACTION, "resolved");
    const trains = route.segments.filter((s) => s.type === "train");

    expect(trains.map((s) => [s.from, s.to, s.line, s.boardingPosition?.carNumber])).toEqual([
      ["西谷駅", "横浜駅", "相鉄本線", undefined],
      ["横浜駅", "到着駅", "東急東横線", 8],
    ]);
    expect(route.keyInstruction.text).toContain("横浜駅で8号車付近に乗車");
    expect(route.confidenceSummary.boardingPosition).toBe("medium");
    expect(searchAndGenerate).toHaveBeenCalledTimes(1);
  });

  test("乗換駅が分からないときは号車を出さず、乗換駅が未確認だと伝える", async () => {
    const route = await search({ ...EXTRACTION, transferStations: undefined }, "unresolved");
    const trains = route.segments.filter((s) => s.type === "train");

    expect(trains).toHaveLength(1);
    expect(trains[0].boardingPosition).toBeNull();
    expect(trains[0].instruction).toContain("乗換駅");
    expect(route.keyInstruction.text).toContain("乗車位置は確認できません");
    expect(route.confidenceSummary.transferGuide).toBe("unavailable");
    expect(searchAndGenerate).toHaveBeenCalledTimes(1);

    const nodes = buildRouteTimelineNodes(
      trains,
      { arrivalGuide: { steps: [], destinationDirection: null } } as never,
      "目的地"
    );
    expect(nodes.map((n) => n.label)).toContain("乗換1回（駅は未確認）");
  });

  test("乗換が無ければ、これまでどおり出発駅で号車を案内する", async () => {
    const route = await search(
      { ...EXTRACTION, lines: ["東急東横線"], transferCount: 0, transferStations: [] },
      "direct"
    );
    expect(route.keyInstruction.text).toContain("8号車付近に乗車");
    expect(route.segments[0]).toMatchObject({ from: "西谷駅", to: "到着駅" });
  });
});
