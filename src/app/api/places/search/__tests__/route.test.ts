import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";

const { searchPlacesMock, searchStationsMock, executeMock } = vi.hoisted(() => ({
  searchPlacesMock: vi.fn(),
  searchStationsMock: vi.fn(),
  executeMock: vi.fn(),
}));

vi.mock("@/lib/integrations", () => ({
  placeProvider: { searchPlaces: searchPlacesMock },
  stationProvider: { searchStations: searchStationsMock },
}));
vi.mock("@/lib/store/turso-client", () => ({
  getTursoClient: () => ({ execute: executeMock }),
}));

import { GET } from "../route";

const ORIGINAL_ENV = { ...process.env };

function search(query: string, ip = "203.0.113.1") {
  const params = new URLSearchParams({ q: query });
  return GET(
    new NextRequest(`https://deguchi-nabi.test/api/places/search?${params}`, {
      headers: { "x-forwarded-for": ip },
    })
  );
}

function useCountingDatabase() {
  const counts = new Map<string, number>();
  executeMock.mockImplementation(async (_sql: string, [bucket, windowStart]: unknown[]) => {
    const key = `${bucket}@${windowStart}`;
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return { rows: [{ count }] };
  });
}

describe("GET /api/places/search", () => {
  beforeEach(() => {
    process.env.VERCEL_ENV = "production";
    process.env.TURSO_DATABASE_URL = "libsql://test-db";
    process.env.TURSO_AUTH_TOKEN = "test-token";
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T00:00:00Z") });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    searchPlacesMock.mockReset().mockResolvedValue([]);
    searchStationsMock.mockReset().mockResolvedValue([]);
    executeMock.mockReset();
    useCountingDatabase();
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("同じ IP から1分に200回呼ばれても、外部の検索は30回で止まる", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 200; i++) statuses.push((await search(`店${i}`)).status);

    expect(statuses.filter((status) => status === 200)).toHaveLength(30);
    expect(statuses.filter((status) => status === 429)).toHaveLength(170);
    expect(searchPlacesMock).toHaveBeenCalledTimes(30);
    expect(searchStationsMock).toHaveBeenCalledTimes(30);
  });

  test("上限を超えた応答は、再試行までの秒数と理由を返す", async () => {
    for (let i = 0; i < 30; i++) await search("渋谷");

    const res = await search("渋谷");

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect((await res.json()).error).toEqual(expect.any(String));
  });

  test("1分たてば、同じ IP でもまた検索できる", async () => {
    for (let i = 0; i < 31; i++) await search("渋谷");
    vi.setSystemTime(new Date("2026-12-26T00:01:00Z"));

    expect((await search("渋谷")).status).toBe(200);
  });

  test("間隔を空けて呼ばれても、同じ IP は1日200回で止まる", async () => {
    for (let i = 0; i < 250; i++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 26, 0, i)));
      await search("渋谷");
    }

    expect(searchPlacesMock).toHaveBeenCalledTimes(200);
  });

  test("IP を変えながら呼ばれても、全体で1日1000回で止まる", async () => {
    for (let i = 0; i < 1100; i++) await search("渋谷", `198.51.100.${i % 100}`);

    expect(searchPlacesMock).toHaveBeenCalledTimes(1000);
  });

  test("空の検索語は、回数に数えず外部も呼ばない", async () => {
    for (let i = 0; i < 40; i++) {
      const res = await search("  ");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ candidates: [] });
    }
    expect(searchPlacesMock).not.toHaveBeenCalled();
    expect(searchStationsMock).not.toHaveBeenCalled();

    expect((await search("渋谷")).status).toBe(200);
  });

  test("本番で回数を記録できないときは、外部を呼ばずに 503 を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    executeMock.mockRejectedValue(new Error("network error"));

    expect((await search("渋谷")).status).toBe(503);
    expect(searchPlacesMock).not.toHaveBeenCalled();
    expect(searchStationsMock).not.toHaveBeenCalled();
  });
});
