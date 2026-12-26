import { afterEach, describe, expect, test, vi } from "vitest";
import { LookupUnavailableError } from "@/lib/integrations/lookup-unavailable-error";
import { searchStationsFromHeartRails } from "../heartrails";

function jsonResponse(body: unknown) {
  return {
    ok: true,
    json: async () => body,
  } as Response;
}

describe("searchStationsFromHeartRails", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  test("name パラメータでHeartRails APIを呼び、路線ごとの重複エントリを駅単位にグルーピングする", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        response: {
          station: [
            {
              name: "名古屋",
              prefecture: "愛知県",
              line: "JR東海道本線",
              x: 136.881637,
              y: 35.170694,
              postal: "4510045",
            },
            {
              name: "名古屋",
              prefecture: "愛知県",
              line: "JR中央本線",
              x: 136.881637,
              y: 35.170694,
              postal: "4510045",
            },
          ],
        },
      })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchStationsFromHeartRails("名古屋");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain("method=getStations");
    expect(calledUrl).toContain("name=");
    expect(calledUrl).not.toContain("x=");

    expect(result).toHaveLength(1);
    expect(result[0].stationName).toBe("名古屋駅");
    expect(result[0].prefecture).toBe("愛知県");
    expect(result[0].lines).toEqual(
      expect.arrayContaining(["JR東海道本線", "JR中央本線"])
    );
  });

  test("空文字クエリはAPIを呼ばず0件を返す", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchStationsFromHeartRails("  ");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  test.each([
    ["station が空", { response: { station: [] } }],
    ["station の代わりに error が入る", { response: { error: "指定した駅名の駅が存在しません。" } }],
  ])("該当駅がない応答(%s)は0件を返す", async (_name, body) => {
    global.fetch = vi.fn().mockResolvedValue(jsonResponse(body)) as unknown as typeof fetch;

    expect(await searchStationsFromHeartRails("存在しない駅名")).toEqual([]);
  });

  test.each([
    ["通信エラー", async () => Promise.reject(new Error("network error"))],
    ["HTTP 500", async () => ({ ok: false, status: 500 }) as Response],
    ["JSON でない", async () => ({ ok: true, json: () => Promise.reject(new SyntaxError()) })],
    ["中身がない", async () => jsonResponse(null)],
    ["駅の形が違う", async () => jsonResponse({ response: { station: [{ name: 1 }] } })],
  ])("%s は0件と区別できるように例外を投げる", async (_name, respond) => {
    global.fetch = vi.fn(respond) as unknown as typeof fetch;

    await expect(searchStationsFromHeartRails("名古屋")).rejects.toThrow(LookupUnavailableError);
  });

  test("クエリ内の記号(&, #, ?, %)がURLパラメータとして正しくエンコードされる", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ response: { station: [] } })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    await searchStationsFromHeartRails("A&B#C?D%E");

    const calledUrl = fetchMock.mock.calls[0][0] as string;
    const parsed = new URL(calledUrl);
    expect(parsed.searchParams.get("name")).toBe("A&B#C?D%E");
  });

  test("50文字以内のクエリはAPIを呼ぶ", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ response: { station: [] } })
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    await searchStationsFromHeartRails("あ".repeat(50));

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("50文字を超えるクエリはAPIを呼ばず0件を返す", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchStationsFromHeartRails("あ".repeat(51));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });
});
