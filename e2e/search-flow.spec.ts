import { expect, test, type Page } from "@playwright/test";

/** 本物の Turnstile の代わりに、表示したらすぐ確認を通すスクリプト。 */
const TURNSTILE_SCRIPT = `window.turnstile = {
  render: (_container, { callback }) => { setTimeout(() => callback("e2e-token")); return "widget"; },
  reset: () => {},
  remove: () => {},
};`;

async function chooseStation(page: Page, field: "出発駅を検索" | "目的地", station: string) {
  // 画面の操作が効くようになる前の入力は候補が出ないため、出るまで入れ直す
  await expect(async () => {
    await page.getByLabel(field, { exact: true }).fill("");
    await page.getByLabel(field, { exact: true }).fill(station);
    await page.getByRole("button", { name: `${station}駅` }).first().click({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

test.beforeEach(async ({ context, baseURL }) => {
  await context.route(
    (url) => url.origin !== baseURL,
    (route) =>
      route.request().url().startsWith("https://challenges.cloudflare.com/turnstile/")
        ? route.fulfill({ contentType: "text/javascript", body: TURNSTILE_SCRIPT })
        : route.abort()
  );
});

test("駅を選んで検索すると、号車、改札、出口の案内が出る", async ({ page }) => {
  await page.goto("/");
  await chooseStation(page, "出発駅を検索", "渋谷");
  await chooseStation(page, "目的地", "横浜");
  await page.getByRole("button", { name: "ルートを検索" }).click();

  await expect(page).toHaveURL(/\/routes\/result\?.*pass=/);
  const main = page.getByRole("main");
  await expect(main.getByText("JR湘南新宿ライン").first()).toBeVisible();
  await expect(main.getByText("3号車").first()).toBeVisible();
  await expect(main.getByText("中央南改札").first()).toBeVisible();
  await expect(main.getByText("南口").first()).toBeVisible();
});

test("出発地と目的地に同じ駅を選ぶと、理由が出る", async ({ page }) => {
  await page.goto("/");
  await chooseStation(page, "出発駅を検索", "渋谷");
  await chooseStation(page, "目的地", "渋谷");
  await page.getByRole("button", { name: "ルートを検索" }).click();

  await expect(page.getByText("出発地と目的地が同じ駅です")).toBeVisible();
});
