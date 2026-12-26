import { randomUUID } from "node:crypto";
import axe from "axe-core";
import { expect, test, type Page } from "@playwright/test";
import { MOCK_URL } from "../playwright.config";
import { blockExternal } from "./block-external-requests";

const RESULT_URL = `/routes/result?${new URLSearchParams({
  originType: "station",
  originStationId: `hr_${encodeURIComponent("渋谷")}_139.7016_35.6580`,
  destinationType: "station",
  destinationId: `hr_${encodeURIComponent("横浜")}_139.6222_35.4657`,
  mode: "easy",
})}`;

async function violations(page: Page) {
  await page.evaluate(axe.source);
  return page.evaluate(async () => {
    const { violations } = await (window as unknown as { axe: typeof axe }).axe.run(document, {
      runOnly: ["color-contrast", "label"],
    });
    return violations.flatMap(({ id, nodes }) => nodes.map((node) => `${id}: ${node.html}`));
  });
}

/** 模擬の Turso に、管理者のログイン状態と報告を1件入れる。 */
async function signInAsAdmin(page: Page, baseURL: string | undefined) {
  const sessionId = randomUUID();
  const now = new Date().toISOString();
  const feedback = {
    feedbackId: sessionId,
    userId: "e2e-admin",
    routeGuideId: `route_${encodeURIComponent("渋谷横浜").repeat(4)}`,
    category: "wrong_exit",
    targetEntity: "横浜駅 南口",
    reportedValue: null,
    suggestedValue: null,
    comment: null,
    status: "received",
    createdAt: now,
  };
  const rows: [string, string[]][] = [
    [
      "INSERT OR IGNORE INTO users VALUES (?, ?, 'x', 'x', '管理者', NULL, 'free', 'ja', ?, ?)",
      ["e2e-admin", "admin@example.com", now, now],
    ],
    ["INSERT INTO sessions VALUES (?, ?, '2999-01-01T00:00:00.000Z')", [sessionId, "e2e-admin"]],
    [
      "INSERT INTO user_records VALUES ('feedback', ?, ?, ?, ?)",
      [sessionId, "e2e-admin", JSON.stringify(feedback), now],
    ],
  ];
  const response = await page.request.post(`${MOCK_URL}/v2/pipeline`, {
    data: {
      requests: rows.map(([sql, args]) => ({
        type: "execute",
        stmt: { sql, args: args.map((value) => ({ type: "text", value })) },
      })),
    },
  });
  expect(JSON.stringify(await response.json())).not.toContain('"error"');
  await page.context().addCookies([
    { name: "deguchi_nabi_session", value: sessionId, url: baseURL },
  ]);
}

test.beforeEach(({ context, baseURL }) => blockExternal(context, baseURL));

for (const theme of ["light", "dark"]) {
  test(`文字の濃さと入力欄の名前が基準を満たす (${theme})`, async ({ page, baseURL }) => {
    await signInAsAdmin(page, baseURL);
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await page.emulateMedia({ reducedMotion: "reduce" });

    await page.goto(RESULT_URL);
    await expect(page.getByText("南口から出てください").first()).toBeVisible();
    expect(await violations(page)).toEqual([]);

    await page.goto("/feedback?routeGuideId=e2e");
    await expect(page.getByRole("button", { name: "報告を送信" })).toBeVisible();
    expect(await violations(page)).toEqual([]);
  });
}

test("ルートモードを矢印キーで選べる", async ({ page }) => {
  await page.goto("/");
  await expect(async () => {
    await page.getByRole("radio", { name: /迷わない/ }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("radio", { name: /最短/ })).toBeChecked({ timeout: 500 });
  }).toPass({ timeout: 10_000 });
});

test("管理画面は、長いルート ID があってもスマートフォンの幅に収まる", async ({
  page,
  baseURL,
}) => {
  await signInAsAdmin(page, baseURL);
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto("/admin/feedback");
  await expect(page.getByText("横浜駅 南口").first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});
