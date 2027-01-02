import { afterEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { openTursoTestDb } from "@/test-support/turso-test-db";
import { GET } from "../route";

describe("GET /api/stations/search", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test("駅の一時保存に失敗しても、HeartRails の結果を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const shibuya = { name: "渋谷", prefecture: "東京都", line: "JR山手線", x: 139.7016, y: 35.658 };
    vi.stubGlobal("fetch", async () => Response.json({ response: { station: [shibuya] } }));
    const testDb = await openTursoTestDb({ schemaApplied: false });

    try {
      const res = await GET(
        new NextRequest("http://localhost/api/stations/search?q=%E6%B8%8B%E8%B0%B7")
      );

      expect(res.status).toBe(200);
      const { stations } = await res.json();
      expect(stations).toMatchObject([{ stationName: "渋谷駅", lines: ["JR山手線"] }]);
    } finally {
      testDb.dispose();
    }
  });
});
