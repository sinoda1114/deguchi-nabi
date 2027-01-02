import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { openStallableTurso, type StallableTurso } from "@/test-support/stallable-turso";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

import { POST as login } from "@/app/api/auth/login/route";
import { POST as register } from "@/app/api/auth/register/route";
import { GET as getStation } from "@/app/api/stations/[stationId]/route";
import { GET as nearestStations } from "@/app/api/stations/nearest/route";
import { GET as searchStations } from "@/app/api/stations/search/route";

const CONNECTION_LIMIT = 20;
// Turso を待つ上限は5秒。混んだ CI の遅れは許し、上限を2回続けて待つ10秒は許さない。
const STALLED_DEADLINE_MS = 8_000;
const RECOVERED_DEADLINE_MS = 3_000;

const OWNER = { email: "owner@example.com", password: "password123" };
const SHIBUYA_ID = `hr_${encodeURIComponent("渋谷")}_139.7016_35.6580`;
const SHIBUYA = {
  stationId: SHIBUYA_ID,
  stationName: "渋谷駅",
  operator: "",
  lines: ["JR山手線"],
  prefecture: "東京都",
  latitude: 35.658,
  longitude: 139.7016,
};

function answerAsHeartRails(): Response {
  const { latitude: y, longitude: x, prefecture } = SHIBUYA;
  return Response.json({
    response: { station: [{ name: "渋谷", prefecture, line: "JR山手線", x, y }] },
  });
}

const search = () =>
  searchStations(new NextRequest("http://localhost/api/stations/search?q=%E6%B8%8B%E8%B0%B7"));
const nearest = () =>
  nearestStations(new NextRequest("http://localhost/api/stations/nearest?lat=35.658&lng=139.7016"));
const station = () =>
  getStation(new Request("http://localhost/api/stations/shibuya"), {
    params: Promise.resolve({ stationId: SHIBUYA_ID }),
  });

function postAuth(): NextRequest {
  return new NextRequest("http://localhost/api/auth", {
    method: "POST",
    headers: { "x-forwarded-for": "198.51.100.7" },
    body: JSON.stringify(OWNER),
  });
}

async function outcomeWithin(ms: number, response: Promise<Response>) {
  return Promise.race([
    response.then(async (res) => ({ status: res.status, body: await res.json() })),
    new Promise<string>((resolve) => setTimeout(() => resolve(`${ms}ms 以内に応答なし`), ms)),
  ]);
}

describe("同時接続の枠を使い切るまで Turso が応答しなくなり、その後に戻ったとき", () => {
  let turso: StallableTurso;
  let whileStalled: unknown[];

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("VERCEL_ENV", "production");
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const { hostname } = new URL(input instanceof Request ? input.url : input);
      if (hostname === "express.heartrails.com") return answerAsHeartRails();
      if (hostname === "127.0.0.1") return realFetch(input, init);
      throw new Error(`外部への接続: ${hostname}`);
    });
    turso = await openStallableTurso();
    expect((await register(postAuth())).status).toBe(200);

    turso.stall();
    for (let i = 0; i < CONNECTION_LIMIT; i++) void search();
    await vi.waitFor(() => expect(turso.unansweredCount()).toBe(CONNECTION_LIMIT), 5_000);
    whileStalled = await Promise.all(
      [search(), nearest(), station()].map((res) => outcomeWithin(STALLED_DEADLINE_MS, res))
    );
    turso.recover();
  }, 30_000);

  afterAll(async () => {
    await turso.dispose();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test("応答しない間も、駅名検索・最寄り駅・駅1件は HeartRails の結果を返す", () => {
    expect(whileStalled).toEqual([
      { status: 200, body: { stations: [SHIBUYA] } },
      { status: 200, body: { stations: [SHIBUYA] } },
      { status: 200, body: { station: SHIBUYA } },
    ]);
  });

  test("戻った直後のログインは、待たされずに成功する", async () => {
    expect(await outcomeWithin(RECOVERED_DEADLINE_MS, login(postAuth()))).toMatchObject({
      status: 200,
    });
  });
});
