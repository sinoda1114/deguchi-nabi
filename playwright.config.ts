import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const APP_PORT = 3210;
const MOCK_PORT = 4910;
const APP_URL = `http://localhost:${APP_PORT}`;
export const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;

// 本番ビルドを、模擬の外部サービス (e2e/mock/services.mjs) につないで動かす。外部には接続しない。
// ここで渡す環境変数は .env.local より優先されるため、手元の本番用の接続先は使われない。
export default defineConfig({
  testDir: "./e2e",
  globalTeardown: "./e2e/global-teardown.ts",
  forbidOnly: !!process.env.CI,
  reporter: [["list"], ["html", { open: "never" }]],
  timeout: 60_000,
  use: {
    ...devices["Desktop Chrome"],
    baseURL: APP_URL,
    locale: "ja-JP",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "node e2e/mock/services.mjs",
      url: `${MOCK_URL}/health`,
      env: { MOCK_PORT: String(MOCK_PORT) },
    },
    {
      command: `npm run build && npm run start -- --port ${APP_PORT}`,
      url: `${APP_URL}/login`,
      timeout: 240_000,
      env: {
        ADMIN_USER_IDS: "e2e-admin",
        GEMINI_API_KEY: "e2e",
        MOCK_URL,
        NEXT_FONT_GOOGLE_MOCKED_RESPONSES: path.resolve("e2e/mock/google-fonts.cjs"),
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "e2e",
        NEXT_TELEMETRY_DISABLED: "1",
        NODE_OPTIONS: `--require ${JSON.stringify(path.resolve("e2e/mock/block-external.cjs"))}`,
        TURSO_AUTH_TOKEN: "e2e",
        TURSO_DATABASE_URL: MOCK_URL,
        TURNSTILE_SECRET_KEY: "e2e",
        VERCEL_ENV: "production",
      },
    },
  ],
});
