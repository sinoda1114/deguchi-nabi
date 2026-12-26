import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Station } from "@/lib/domain/station";
import { UECHABE_DOGENZAKA } from "@/lib/eval/exit-quality-gate";

const searchAndGenerate = vi.fn();
vi.mock("@/lib/integrations/ai/GeminiClient", () => ({
  searchAndGenerateStructuredContentWithSearchText: (...args: unknown[]) =>
    searchAndGenerate(...args),
  searchAndGenerateStructuredContent: vi.fn(async () => null),
}));

const { AiStationAdapter } = await import("@/lib/integrations/station-provider/AiStationAdapter");
const { AiRouteAdapter } = await import("@/lib/integrations/route-provider/AiRouteAdapter");
const { searchRouteGuide } = await import("../route-search");

const HIKARIE = { lat: 35.659, lng: 139.7034 };
const HACHIKO_FRONT = { lat: 35.6595, lng: 139.6999 };

function station(stationId: string, stationName: string, lat: number, lng: number): Station {
  return { stationId, stationName, operator: "", lines: [], prefecture: "", latitude: lat, longitude: lng };
}

let caseNumber = 0;

/** 指定した路線で渋谷に着く検索をする。AI は改札と出口を答えない。 */
async function arriveAtShibuya(
  line: string | string[],
  destinationCoordinates: { lat: number; lng: number },
  aiGateName?: string
) {
  const lines = [line].flat();
  searchAndGenerate.mockImplementation(async (_key: string, prompt: string) =>
    prompt.includes("乗換えナビゲーター")
      ? { data: { lines, transferCount: lines.length - 1, estimatedMinutes: 20, facilityCandidates: aiGateName ? [{ gateName: aiGateName, confidence: "medium" }] : [] }, searchText: `${lines.join("、")}で渋谷。${aiGateName ?? ""}` }
      : null
  );
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ elements: [] })));

  const caseId = `case${caseNumber++}`;
  const stations = [
    station(`${caseId}_from`, "横浜駅", 35.4657, 139.6222),
    station(`${caseId}_to`, "渋谷駅", 35.65861, 139.70111),
  ];
  const stationProvider = new AiStationAdapter("test-key");
  vi.spyOn(stationProvider, "getStation").mockImplementation(
    async (id) => stations.find((s) => s.stationId === id) ?? null
  );
  const result = await searchRouteGuide(
    {
      originStationId: stations[0].stationId,
      originLabel: "横浜駅",
      destinationStationId: stations[1].stationId,
      destinationLabel: "目的地の店",
      destinationCoordinates,
      mode: "easy",
      accessibility: { avoidStairs: false, preferElevator: false, preferEscalator: false },
    },
    { stationProvider, routeProvider: new AiRouteAdapter("test-key", stationProvider) }
  );
  if (!result.ok) throw new Error(result.reason);
  const steps = result.route.arrivalGuide!.steps;
  return {
    gate: steps.find((s) => s.type === "ticket_gate")?.title ?? null,
    exit: steps.find((s) => s.type === "street_exit")?.title ?? null,
  };
}

describe("渋谷の収録改札は、到着路線の改札のときだけ案内する", () => {
  beforeEach(() => {
    searchAndGenerate.mockReset();
  });

  test.each([
    "東急東横線",
    "相鉄・東急直通線",
    "東急田園都市線",
    "東京メトロ半蔵門線",
    "副都心線",
  ])("%s で着くときは道玄坂改札と A1出口", async (line) => {
    expect(await arriveAtShibuya(line, UECHABE_DOGENZAKA.coordinates)).toEqual({
      gate: "道玄坂改札",
      exit: "A1出口",
    });
  });

  test.each(["JR山手線", "ＪＲ埼京線", "湘南新宿ライン"])(
    "%s で着くときはハチ公改札とハチ公口",
    async (line) => {
      expect(await arriveAtShibuya(line, HACHIKO_FRONT)).toEqual({
        gate: "ハチ公改札",
        exit: "ハチ公口",
      });
    }
  );

  test.each([
    ["JR の改札でない道玄坂改札", "JR山手線", UECHABE_DOGENZAKA.coordinates],
    ["東急の改札でないハチ公改札", "東急東横線", HACHIKO_FRONT],
    ["公式に確認できないヒカリエ改札", "JR山手線", HIKARIE],
    ["公式に確認できないヒカリエ改札", "東急東横線", HIKARIE],
    ["どの改札か決まらない路線", "京王井の頭線", UECHABE_DOGENZAKA.coordinates],
    ["2つの会社にまたがる路線名", "JR線・東急東横線", UECHABE_DOGENZAKA.coordinates],
  ])("%s は確定で案内しない（%s）", async (_reason, line, destination) => {
    expect(await arriveAtShibuya(line, destination)).toEqual({ gate: null, exit: null });
  });

  test("乗換駅が不明でも、最後の路線だけを見て決める", async () => {
    expect(await arriveAtShibuya(["JR山手線", "東京メトロ銀座線"], HACHIKO_FRONT)).toEqual({
      gate: null,
      exit: null,
    });
    expect(
      await arriveAtShibuya(["JR東海道本線", "東急東横線"], UECHABE_DOGENZAKA.coordinates)
    ).toEqual({ gate: "道玄坂改札", exit: "A1出口" });
  });

  test("路線が合わない収録出口を、AI が答えた同じ名前の改札とも組にしない", async () => {
    expect(await arriveAtShibuya("東急東横線", HACHIKO_FRONT, "ハチ公改札")).toEqual({
      gate: "ハチ公改札",
      exit: null,
    });
  });
});
