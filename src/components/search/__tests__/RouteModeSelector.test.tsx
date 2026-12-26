// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RouteModeSelector } from "../RouteModeSelector";
import type { RouteMode } from "@/lib/domain/route";

function render(value: RouteMode) {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(<RouteModeSelector value={value} onChange={vi.fn()} />);
  return container;
}

describe("RouteModeSelector", () => {
  test("バリアフリーは選ぶ前から案内できないと分かる", () => {
    const button = [...render("easy").querySelectorAll("button")].find((b) =>
      b.textContent?.includes("バリアフリー")
    );

    expect(button?.textContent).toContain("現在は案内できません");
    expect(button?.textContent).not.toContain("エレベーター等を優先");
  });

  test("バリアフリーを選ぶと、段差のない経路を検索できる外部サイトを紹介する", () => {
    const link = render("accessible").querySelector("a");

    expect(link?.textContent).toContain("らくらくおでかけネット");
    expect(link?.getAttribute("href")).toBe("https://www.ecomo-rakuraku.jp/ja");
  });

  test("選んだときに読み上げられるよう、読み上げ領域は空のまま最初から置いておく", () => {
    const before = render("easy").querySelector('[role="status"]');
    expect(before).not.toBeNull();
    expect(before?.textContent).toBe("");

    const after = render("accessible").querySelector('[role="status"]');
    expect(after?.textContent).toContain("らくらくおでかけネット");
  });

  test("ほかのモードでは外部サイトを紹介しない", () => {
    expect(render("easy").querySelector("a")).toBeNull();
    expect(render("fastest").querySelector("a")).toBeNull();
  });
});
