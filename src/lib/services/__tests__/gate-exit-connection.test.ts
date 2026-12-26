import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Station } from "@/lib/domain/station";
import { haversineMeters } from "@/lib/geo/haversine";
import { MAX_MAP_EXIT_DISTANCE_FROM_CENTER_M } from "../deterministic-gate-exit-pair";

const searchAndGenerate = vi.fn();
vi.mock("@/lib/integrations/ai/GeminiClient", () => ({
  searchAndGenerateStructuredContentWithSearchText: (...args: unknown[]) =>
    searchAndGenerate(...args),
  searchAndGenerateStructuredContent: vi.fn(async () => null),
}));

const { AiStationAdapter } = await import("@/lib/integrations/station-provider/AiStationAdapter");
const { AiRouteAdapter } = await import("@/lib/integrations/route-provider/AiRouteAdapter");
const { streetExitField } = await import("@/components/result/overview-field");
const { searchRouteGuide } = await import("../route-search");

const CENTER = { lat: 35.4657, lng: 139.6222 };
const NORTH_SHOP = { lat: 35.47, lng: 139.6222 };

interface Answers {
  navigatorGate?: string;
  exit?: { name: string; pairedName?: string };
  gate?: { name: string; pairedName?: string };
  mapExits?: { name: string; lat: number; lng: number }[];
}

function station(stationId: string, stationName: string, lat: number, lng: number): Station {
  return { stationId, stationName, operator: "", lines: [], prefecture: "", latitude: lat, longitude: lng };
}

async function search(caseId: string, answers: Answers) {
  const gateName = answers.navigatorGate ?? "中央南改札";
  searchAndGenerate.mockImplementation(async (_key: string, prompt: string) => {
    if (prompt.includes("乗換えナビゲーター")) {
      return {
        data: {
          lines: ["相鉄本線"],
          transferCount: 0,
          estimatedMinutes: 15,
          facilityCandidates: [{ gateName, confidence: "high" }],
        },
        searchText: `相鉄本線で横浜。改札は${gateName}。`,
      };
    }
    if (prompt.includes("公式の出口名") && answers.exit) {
      return {
        data: { ...answers.exit, confidence: "high" },
        searchText: `${answers.exit.name}。${answers.exit.pairedName ?? ""}`,
      };
    }
    if (prompt.includes("公式の改札名") && answers.gate) {
      return { data: { ...answers.gate, confidence: "high" }, searchText: `${answers.gate.name}。${answers.gate.pairedName ?? ""}` };
    }
    return null;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        elements: (answers.mapExits ?? []).map((exit, id) => ({
          type: "node",
          id,
          lat: exit.lat,
          lon: exit.lng,
          tags: { name: exit.name },
        })),
      })
    )
  );

  const stations = [
    station(`${caseId}_from`, "西谷駅", 35.4797, 139.5652),
    station(`${caseId}_to`, "横浜駅", CENTER.lat, CENTER.lng),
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
      destinationLabel: "北側の店",
      destinationCoordinates: NORTH_SHOP,
      mode: "easy",
      accessibility: { avoidStairs: false, preferElevator: false, preferEscalator: false },
    },
    { stationProvider, routeProvider: new AiRouteAdapter("test-key", stationProvider) }
  );
  if (!result.ok) throw new Error(result.reason);
  const { route } = result;
  return {
    route,
    gate: route.arrivalGuide!.steps.find((s) => s.type === "ticket_gate")?.title,
    exit: route.arrivalGuide!.steps.find((s) => s.type === "street_exit")?.title,
    exitInstruction: route.segments.find((s) => s.type === "exit")!.instruction,
    exitField: streetExitField(route.arrivalGuide!),
  };
}

describe("改札と出口のつながり", () => {
  beforeEach(() => {
    searchAndGenerate.mockReset();
  });

  test("別の改札につながると分かっている出口は案内しない", async () => {
    const found = await search("mismatch", {
      exit: { name: "きた西口", pairedName: "中央北改札" },
      gate: { name: "南改札" },
    });
    expect(found.gate).toBe("中央南改札");
    expect(found.exit).toBeUndefined();
  });

  test("改札側の答えだけが合い、出口側が別の改札を答えたら組にしない", async () => {
    const found = await search("one-sided", {
      exit: { name: "A1出口", pairedName: "中央北改札" },
      gate: { name: "南改札", pairedName: "Ａ１出口" },
    });
    expect(found.gate).toBe("中央南改札");
    expect(found.exit).toBeUndefined();
  });

  test("使わなかった出口と同じ名前の出口が地図にあっても、案内に戻さない", async () => {
    const found = await search("rejected-on-map", {
      exit: { name: "きた西口", pairedName: "中央北改札" },
      gate: { name: "南改札" },
      mapExits: [{ name: "きた西口", lat: 35.4672, lng: 139.6222 }],
    });
    expect(found.exit).toBeUndefined();
  });

  test("別の改札の出口が見つかった駅では、改札がそのまま出口だと案内しない", async () => {
    const found = await search("not-gate-equals-exit", {
      navigatorGate: "西口改札",
      exit: { name: "北口", pairedName: "北改札" },
      gate: { name: "南改札" },
    });
    expect(found.exit).toBeUndefined();
    expect(found.exitInstruction).toContain("出口名は確認できません");
  });

  test("その改札につながると分かっている出口は、そのまま案内する", async () => {
    const found = await search("match", {
      exit: { name: "みなみ西口", pairedName: "中央南改札口" },
    });
    expect(found.exit).toBe("みなみ西口");
    expect(found.exitInstruction).toBe("みなみ西口から出てください。");
    expect(found.exitField.secondary).toBeUndefined();
    expect(found.route.confidenceSummary.exit).toBe("medium");
  });

  test("つながりが分からない出口は、未確認と伝えて信頼度を下げる", async () => {
    const found = await search("unknown", { exit: { name: "きた西口" } });
    expect(found.exit).toBe("きた西口");
    expect(found.exitInstruction).toContain("未確認");
    expect(found.exitField.secondary).toContain("未確認");
    expect(found.route.confidenceSummary.exit).toBe("low");
    expect(found.route.confidenceSummary.gate).toBe("medium");
  });

  test("地図の出口も、改札とのつながりは未確認として案内する", async () => {
    const found = await search("map", {
      mapExits: [{ name: "北口", lat: 35.4672, lng: 139.6222 }],
    });
    expect(found.exit).toBe("北口");
    expect(found.exitInstruction).toContain("未確認");
    expect(found.route.confidenceSummary.exit).toBe("low");
  });

  test("駅中心から上限より遠い地図の出口は案内しない", async () => {
    const neighbour = { name: "隣駅7番出口", lat: 35.4691, lng: 139.6222 };
    expect(
      haversineMeters(CENTER.lat, CENTER.lng, neighbour.lat, neighbour.lng)
    ).toBeGreaterThan(MAX_MAP_EXIT_DISTANCE_FROM_CENTER_M);

    const found = await search("far", { mapExits: [neighbour] });
    expect(found.exit).toBeUndefined();
  });
});
