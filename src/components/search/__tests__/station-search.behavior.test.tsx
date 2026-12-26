// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { HomeStationForm } from "@/components/settings/HomeStationForm";
import type { Station } from "@/lib/domain/station";
import { DestinationField } from "../DestinationField";
import { OriginField } from "../OriginField";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

function station(stationName: string, prefecture: string): Station {
  return {
    stationId: `${stationName}-${prefecture}`,
    stationName,
    operator: "",
    lines: [],
    prefecture,
    latitude: 35,
    longitude: 139,
  };
}

const NIHONBASHI = [station("日本橋駅", "東京都"), station("日本橋駅", "大阪府")];

const STATION_FIELDS: [string, ReactNode][] = [
  [
    "出発駅を検索",
    <OriginField
      key="origin"
      user={null}
      homeStation={null}
      value={null}
      onChange={vi.fn()}
      localDefaultStation={null}
      onSetLocalDefaultStation={vi.fn()}
    />,
  ],
  ["最寄り駅を検索", <HomeStationForm key="home" currentStation={null} />],
];
const DESTINATION: [string, ReactNode] = [
  "目的地",
  <DestinationField
    key="destination"
    user={null}
    favoriteDestinations={[]}
    value={null}
    onChange={vi.fn()}
  />,
];

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const respond = (body: object, status = 200) => async () => Response.json(body, { status });
const found = (stations: Station[]) => ({
  stations,
  candidates: stations.map((s) => ({ kind: "station", station: s })),
});
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

function render(node: ReactNode) {
  act(() => root.render(node));
}

function type(label: string, text: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  act(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const list = () => container.querySelector("ul");

describe.each(STATION_FIELDS)("%s の欄", (label, node) => {
  test("続けて入力しても、止まってから1回だけ検索する", async () => {
    fetchMock.mockImplementation(respond(found(NIHONBASHI)));
    render(node);
    for (const text of ["に", "にほ", "にほん", "日本橋"]) {
      type(label, text);
      await wait(50);
    }
    await wait(300);

    expect(fetchMock.mock.calls.map(([url]) => decodeURIComponent(url))).toEqual([
      "/api/stations/search?q=日本橋",
    ]);
  });

  test("遅れて届いた古い応答で、新しい候補を上書きしない", async () => {
    fetchMock.mockImplementation(async (url) => {
      const isOld = decodeURIComponent(url).endsWith("=横");
      await new Promise((resolve) => setTimeout(resolve, isOld ? 2000 : 10));
      return Response.json(found([station(isOld ? "横川駅" : "横浜駅", "")]));
    });
    render(node);
    type(label, "横");
    await wait(300);
    type(label, "横浜");
    await wait(300);
    await wait(100);
    await wait(3000);

    expect(list()?.textContent).toBe("横浜駅");
  });

  test("同じ名前の駅を都道府県で見分けられる", async () => {
    fetchMock.mockImplementation(respond(found(NIHONBASHI)));
    render(node);
    type(label, "日本橋");
    await wait(300);

    expect(list()?.textContent).toContain("東京都");
    expect(list()?.textContent).toContain("大阪府");
  });

  test("0件のときは、見つからないと伝える", async () => {
    fetchMock.mockImplementation(respond(found([])));
    render(node);
    type(label, "存在しない");
    await wait(300);

    expect(container.querySelector('[role="status"]')?.textContent).toContain("見つかりません");
  });
});

describe.each([...STATION_FIELDS, DESTINATION])("%s の欄の失敗と一覧の開閉", (label, node) => {
  test.each([
    ["サーバーの理由", 503, { error: "混み合っています" }, "混み合っています"],
    ["一般的な文", 500, {}, "検索に失敗しました"],
  ])("検索の失敗は%sで伝える", async (_name, status, body, expected) => {
    fetchMock.mockImplementation(respond(body, status));
    render(node);
    type(label, "渋谷");
    await wait(300);

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(expected);
  });

  test.each([
    ["Escape", () => new KeyboardEvent("keydown", { key: "Escape", bubbles: true })],
    ["欄外のクリック", () => new Event("pointerdown", { bubbles: true })],
  ])("%s で一覧を閉じる", async (_name, event) => {
    fetchMock.mockImplementation(respond(found(NIHONBASHI)));
    render(node);
    type(label, "日本橋");
    await wait(300);
    expect(list()).not.toBeNull();

    act(() => void document.body.dispatchEvent(event()));

    expect(list()).toBeNull();
  });
});

describe.each([...STATION_FIELDS, DESTINATION])("%s の欄の入力の変更", (label, node) => {
  test("新しい候補が届くまで、前の検索の候補を選べない", async () => {
    fetchMock.mockImplementation(respond(found([station("横浜駅", "神奈川県")])));
    render(node);
    type(label, "横浜");
    await wait(300);
    expect(list()).not.toBeNull();

    type(label, "横須賀");

    expect(list()).toBeNull();
  });
});

describe("目的地の欄のお知らせ", () => {
  test.each([
    ["0件", found([]), "候補が見つかりません"],
    ["一部の失敗", { ...found(NIHONBASHI), notice: "駅だけを表示しています" }, "駅だけを表示しています"],
  ])("%s を伝える", async (_name, body, expected) => {
    fetchMock.mockImplementation(respond(body));
    render(DESTINATION[1]);
    type("目的地", "日本橋");
    await wait(300);

    expect(container.querySelector('[role="status"]')?.textContent).toBe(expected);
  });
});
