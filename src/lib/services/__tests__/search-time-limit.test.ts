import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { isValidElement, type ReactElement } from "react";
import { NextRequest } from "next/server";

vi.hoisted(() => {
  process.env.GEMINI_API_KEY = "test-key";
});
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/turnstile/verify-turnstile", () => ({
  TURNSTILE_REJECTED_MESSAGE: "",
  verifyTurnstileToken: async () => "passed",
}));
vi.mock("@/lib/turnstile/result-pass", () => ({ checkResultAccess: async () => "granted" }));
vi.mock("@/lib/rate-limit/ip-rate-limit", () => ({
  RATE_LIMITED_MESSAGE: "",
  SEARCH_UNAVAILABLE_MESSAGE: "",
  extractClientIp: () => "203.0.113.1",
  checkRoutesSearchRateLimit: async () => ({ kind: "allowed" }),
  checkAiSearchQuota: async () => ({ kind: "allowed" }),
}));
vi.mock("@/lib/store/kv-cache-store", () => ({
  getKvCacheStore: () => ({ get: async () => null, setMany: async () => {} }),
}));

import { maxDuration as apiMaxDuration, POST } from "@/app/api/routes/search/route";
import RouteResultPage, { maxDuration as pageMaxDuration } from "@/app/routes/result/page";
import { RouteResultBody } from "@/components/result/RouteResultBody";
import { placeProvider } from "@/lib/integrations";
import type { RouteGuide } from "@/lib/domain/route";

type Kind = "station" | "map" | "route" | "gate" | "exit" | "car" | "extract";
interface Call {
  kind: Kind;
  startedAt: number;
  endedAt: number;
}
interface Speed {
  route: number;
  split: number;
  car: number;
  extract: number;
  map: number;
}

const NISHIYA = `hr_${encodeURIComponent("西谷")}_139.5652_35.4797`;
const YOKOHAMA = `hr_${encodeURIComponent("横浜")}_139.6222_35.4657`;
const GATE = "中央南改札";
const originalFetch = global.fetch;

function kindOf(url: string, prompt: string): Kind {
  if (url.includes("heartrails")) return "station";
  if (!url.includes("generativelanguage")) return "map";
  if (prompt.includes("乗換えナビゲーター")) return "route";
  if (prompt.includes("公式の改札名")) return "gate";
  if (prompt.includes("公式の出口名")) return "exit";
  if (prompt.includes("停止位置(号車")) return "car";
  return "extract";
}

/**
 * 外部サービスを仮の時計で動かす。改札だけが確認でき、出口はどの検索でも見つからない。
 */
function installSlowServices(speed: Speed, options: { gateOnlyOnRetry?: boolean; boarding?: boolean }) {
  const calls: Call[] = [];
  const start = Date.now();
  const elapsed = () => (Date.now() - start) / 1000;
  let routeExtractions = 0;

  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error("timeout")), ms);
    return controller.signal;
  });

  const extracted = (prompt: string) => {
    if (prompt.includes("経路案内情報をJSON形式")) {
      routeExtractions += 1;
      const facilityFound = !options.gateOnlyOnRetry || routeExtractions > 1;
      return {
        lines: ["相鉄本線"],
        transferCount: 0,
        estimatedMinutes: 15,
        facilityCandidates: facilityFound ? [{ gateName: GATE, confidence: "medium" }] : [],
        ...(options.boarding
          ? {
              boardingCarNumber: 5,
              boardingDoorPosition: "前方",
              boardingReason: `${GATE}に近い`,
              boardingConfidence: "medium",
            }
          : {}),
      };
    }
    return { name: "", confidence: "low" };
  };

  global.fetch = (async (url: string | URL, init?: RequestInit) => {
    const prompt = String(init?.body ?? "");
    const kind = kindOf(String(url), prompt);
    const call: Call = { kind, startedAt: elapsed(), endedAt: Infinity };
    calls.push(call);
    const seconds = {
      station: 0.3,
      map: speed.map,
      route: speed.route,
      gate: speed.split,
      exit: speed.split,
      car: speed.car,
      extract: speed.extract,
    }[kind];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, seconds * 1000);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("timeout"));
      });
    }).finally(() => {
      call.endedAt = elapsed();
    });
    if (kind === "station") return Response.json({ response: { station: [] } });
    if (kind === "map") return Response.json({ elements: [] });
    const text =
      kind === "extract"
        ? JSON.stringify(extracted(prompt))
        : kind === "route"
          ? `相鉄本線で横浜。改札は${GATE}。`
          : "確認できませんでした";
    return Response.json({
      candidates: [
        { content: { parts: [{ text }] }, groundingMetadata: { webSearchQueries: ["q"] } },
      ],
    });
  }) as typeof fetch;

  return {
    calls,
    elapsed,
    paidCalls: () => calls.filter((c) => c.kind !== "station" && c.kind !== "map"),
    count: (kind: Kind) => calls.filter((c) => c.kind === kind).length,
  };
}

async function runOnFakeClock<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const watched = promise.finally(() => {
    settled = true;
  });
  watched.catch(() => {});
  while (!settled) await vi.advanceTimersByTimeAsync(100);
  return watched;
}

let placeNumber = 0;
function newPlaceId() {
  placeNumber += 1;
  return `place_${placeNumber}`;
}

async function searchViaApi(): Promise<RouteGuide> {
  const response = await POST(
    new NextRequest("https://deguchi-nabi.test/api/routes/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        origin: { type: "station", stationId: NISHIYA },
        destination: { type: "place", placeId: newPlaceId() },
        mode: "easy",
      }),
    })
  );
  expect(response.status).toBe(200);
  return response.json();
}

function elementsIn(node: unknown): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...Object.values(node.props).flatMap(elementsIn)];
}

async function searchViaResultPage() {
  const page = await RouteResultPage({
    searchParams: Promise.resolve({
      originType: "station",
      originStationId: NISHIYA,
      destinationType: "place",
      destinationId: newPlaceId(),
      mode: "easy",
    }),
  });
  const body = elementsIn(page).find((element) => element.type === RouteResultBody);
  const rendered = await RouteResultBody(body!.props as unknown as Parameters<typeof RouteResultBody>[0]);
  const pending = elementsIn(rendered).flatMap((element) =>
    Object.values(element.props).filter((prop) => prop instanceof Promise)
  );
  expect(pending.length).toBeGreaterThan(0);
  return Promise.all(pending);
}

const gateInstruction = (route: RouteGuide) =>
  route.segments.find((s) => s.type === "transfer")?.instruction;

const NORMAL: Speed = { route: 56, split: 12, car: 30, extract: 3, map: 1 };
const SLOW: Speed = { route: 50, split: 20, car: 40, extract: 5, map: 9 };
const NEAR_EACH_LIMIT: Speed = { route: 54.9, split: 24.9, car: 99.9, extract: 14.9, map: 9 };

describe("検索1回の所要時間", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: 1_800_000_000_000 });
    for (const method of ["info", "warn", "log"] as const) {
      vi.spyOn(console, method).mockImplementation(() => {});
    }
    vi.spyOn(placeProvider, "getPlace").mockImplementation(async (placeId) => ({
      destinationId: placeId,
      name: `テスト店${placeId}`,
      category: "shop",
      address: "",
      latitude: 35.467,
      longitude: 139.6245,
      nearestStationCandidates: [YOKOHAMA],
    }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    global.fetch = originalFetch;
  });

  test.each([
    ["応答が遅い", SLOW],
    ["どの応答も個別の制限時間の直前になる", NEAR_EACH_LIMIT],
  ])("%sときも、API は実行上限の前に確認できた改札を返す", async (_name, speed) => {
    const services = installSlowServices(speed, { gateOnlyOnRetry: true });

    const route = await runOnFakeClock(searchViaApi());

    expect(services.elapsed()).toBeLessThan(apiMaxDuration);
    expect(gateInstruction(route)).toContain(GATE);
  });

  test("どの応答も遅いときも、結果画面は実行上限の前にすべての欄を確定する", async () => {
    const services = installSlowServices(NEAR_EACH_LIMIT, { gateOnlyOnRetry: true });

    await runOnFakeClock(searchViaResultPage());

    expect(services.elapsed()).toBeLessThan(pageMaxDuration);
  });

  test("残り時間で終わらない Gemini の検索は始めない", async () => {
    const services = installSlowServices(NEAR_EACH_LIMIT, { gateOnlyOnRetry: true });

    await runOnFakeClock(searchViaApi());

    const tooLate = services
      .paidCalls()
      .filter((c) => c.kind !== "extract" && c.startedAt > apiMaxDuration - 35);
    expect(tooLate).toEqual([]);
  });

  test("改札と出口の検索が長引いても、同じ経路検索をやり直さず最初の号車を案内する", async () => {
    const services = installSlowServices(NORMAL, { boarding: true });

    const route = await runOnFakeClock(searchViaApi());

    expect(services.count("route")).toBe(1);
    expect(services.count("car")).toBe(0);
    expect(route.segments[0].boardingPosition?.carNumber).toBe(5);
    expect(gateInstruction(route)).toContain(GATE);
  });
});
