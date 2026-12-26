// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { LogoutButton } from "@/components/auth/LogoutButton";
import { RemoveButton } from "@/components/favorites/RemoveButton";
import { SaveRouteButton } from "@/components/result/SaveRouteButton";
import { TurnstileGate } from "@/components/result/TurnstileGate";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const DRAFT_KEY = "deguchi-nabi:search-form-draft";
const BUTTONS: [string, ReactNode][] = [
  [
    "保存",
    <SaveRouteButton
      key="save"
      routeGuideId="r"
      label="A → B"
      originStationId="a"
      destinationStationId="b"
      mode="easy"
    />,
  ],
  ["削除", <RemoveButton key="remove" endpoint="/api/favorites/1" />],
  ["ログアウト", <LogoutButton key="logout" />],
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  window.sessionStorage.setItem(DRAFT_KEY, "{}");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function press(node: ReactNode, response: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(response));
  await act(async () => root.render(node));
  await act(async () => container.querySelector("button")!.click());
}

const alertText = () => container.querySelector('[role="alert"]')?.textContent;

describe.each(BUTTONS)("%sボタン", (name, node) => {
  test("サーバーが理由を返せば、その理由を出す", async () => {
    await press(node, async () => Response.json({ error: "上限です" }, { status: 409 }));
    expect(alertText()).toBe("上限です");
  });

  test("通信に失敗したら、失敗したことを出して画面を移らない", async () => {
    await press(node, () => Promise.reject(new TypeError("network")));
    expect(alertText()).toBe(`${name}に失敗しました。もう一度お試しください。`);
    expect(router.push).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(DRAFT_KEY)).toBe("{}");
  });
});

test("ログアウトすると、検索の下書きを消す", async () => {
  await press(<LogoutButton />, async () => Response.json({}));
  expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(router.push).toHaveBeenCalledWith("/");
});

describe("TurnstileGate", () => {
  async function verify({ leave }: { leave: boolean }) {
    let onToken: (token: string) => void = () => {};
    window.turnstile = {
      render: (_container, options) => {
        onToken = options.callback;
        return "widget";
      },
      reset: vi.fn(),
      remove: vi.fn(),
    };
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
    await act(async () => root.render(<TurnstileGate siteKey="key" searchQuery="mode=easy" />));
    await act(async () => onToken("token"));
    if (leave) await act(async () => root.render(<p>検索画面</p>));
    await act(async () => answer(Response.json({ pass: "p" })));
    window.turnstile = undefined;
  }

  test("確認が終わったら結果画面へ進む", async () => {
    await verify({ leave: false });
    expect(router.replace).toHaveBeenCalledWith("/routes/result?mode=easy&pass=p");
  });

  test("確認中に画面を離れたら、結果画面へ引き戻さない", async () => {
    await verify({ leave: true });
    expect(router.replace).not.toHaveBeenCalled();
  });
});
