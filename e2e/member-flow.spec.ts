import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "password123";

async function openAuthForm(page: Page, tab: "ログイン" | "新規登録", submitLabel: string) {
  await page.goto("/login");
  const form = page.locator("form");
  // 画面の操作が効くようになる前のクリックは無視されるため、切り替わるまで押し直す
  await expect(async () => {
    await page.getByRole("main").getByRole("button", { name: tab }).first().click();
    await expect(form.getByRole("button", { name: submitLabel })).toBeVisible({ timeout: 500 });
  }).toPass();
  return form;
}

async function expectHomeStation(page: Page, email: string) {
  await page.goto("/settings");
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByLabel("最寄り駅を検索")).toHaveValue("渋谷駅");
}

test.beforeEach(async ({ context, baseURL }) => {
  await context.route(
    (url) => url.origin !== baseURL,
    (route) => route.abort()
  );
});

test("会員登録、最寄り駅の設定、再読み込み、ログアウト、再ログインができる", async ({ page }) => {
  const email = `${randomUUID()}@example.com`;

  await test.step("会員登録", async () => {
    const form = await openAuthForm(page, "新規登録", "登録する");
    await form.getByLabel("メールアドレス").fill(email);
    await form.getByLabel("パスワード").fill(PASSWORD);
    await form.getByRole("button", { name: "登録する" }).click();
    await expect(page).toHaveURL("/onboarding");
  });

  await test.step("最寄り駅の設定", async () => {
    await page.getByLabel("最寄り駅を検索").fill("渋谷");
    await page.getByRole("button", { name: "渋谷駅" }).click();
    await page.getByRole("button", { name: "最寄り駅を保存" }).click();
    await expect(page).toHaveURL("/");
    await expectHomeStation(page, email);
  });

  await test.step("再読み込みしてもログインが続く", async () => {
    await page.reload();
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByLabel("最寄り駅を検索")).toHaveValue("渋谷駅");
  });

  await test.step("ログアウト", async () => {
    const loggedOut = page.waitForResponse("**/api/auth/logout");
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "ログアウト" }).click();
    expect((await loggedOut).status()).toBe(200);
    await expect(page.getByRole("link", { name: "ログイン", exact: true })).toBeVisible();

    await page.goto("/settings");
    await expect(page).toHaveURL("/login");
  });

  await test.step("再ログイン", async () => {
    const form = await openAuthForm(page, "ログイン", "ログイン");
    await form.getByLabel("メールアドレス").fill(email);
    await form.getByLabel("パスワード").fill(PASSWORD);
    await form.getByRole("button", { name: "ログイン" }).click();
    await expect(page).toHaveURL("/");
    await expectHomeStation(page, email);
  });
});
