import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openTursoTestDb, type TursoTestDb } from "@/test-support/turso-test-db";

const cookieJar = vi.hoisted(() => new Map<string, string>());
const localFiles = vi.hoisted(() => ({
  readOnly: false,
  collections: {} as Record<string, unknown[]>,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = cookieJar.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string) => void cookieJar.set(name, value),
    delete: (name: string) => void cookieJar.delete(name),
  }),
}));

vi.mock("@/lib/store/json-file-store", () => ({
  readCollection: (name: string) => localFiles.collections[name] ?? [],
  writeCollection: (name: string, items: unknown[]) => {
    if (localFiles.readOnly) {
      throw new Error("ENOENT: no such file or directory, mkdir '/var/task/data'");
    }
    localFiles.collections[name] = items;
  },
}));

const { POST: register } = await import("../register/route");
const { POST: login } = await import("../login/route");
const { POST: logout } = await import("../logout/route");
const { GET: me } = await import("../../me/route");
const { GET: adminFeedback } = await import("../../admin/feedback/route");

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/auth", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

const adminRequest = () => new NextRequest("http://localhost/api/admin/feedback");

let testDb: TursoTestDb | null = null;

async function useDeployedEnvironment({ schemaApplied }: { schemaApplied: boolean }) {
  localFiles.readOnly = true;
  vi.stubEnv("VERCEL_ENV", "production");
  testDb = await openTursoTestDb({ schemaApplied });
}

beforeEach(() => {
  cookieJar.clear();
  localFiles.readOnly = false;
  localFiles.collections = {};
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("TURSO_DATABASE_URL", "");
  vi.stubEnv("TURSO_AUTH_TOKEN", "");
});

afterEach(() => {
  testDb?.dispose();
  testDb = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("会員登録とログイン", () => {
  test("ファイルに書けない本番環境でも登録、ログアウト、再ログインができる", async () => {
    await useDeployedEnvironment({ schemaApplied: true });

    const registered = await register(post({ email: "u@example.com", password: "password123" }));
    expect(registered.status).toBe(200);
    expect((await (await me()).json()).user.email).toBe("u@example.com");

    await logout(post({}));
    expect((await me()).status).toBe(401);

    expect((await login(post({ email: "u@example.com", password: "wrong-password" }))).status).toBe(401);
    expect((await login(post({ email: "u@example.com", password: "password123" }))).status).toBe(200);
    expect((await me()).status).toBe(200);
  });

  test("保存先の障害では 503 を返し、内部のエラー内容を画面に出さない", async () => {
    await useDeployedEnvironment({ schemaApplied: false });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const credentials = { email: "u@example.com", password: "password123" };

    for (const res of [await register(post(credentials)), await login(post(credentials))]) {
      expect(res.status).toBe(503);
      expect((await res.json()).error).not.toMatch(/ENOENT|SQL|users|\/var\/task/);
    }
    expect(cookieJar.size).toBe(0);
  });

  test("登録済みのアドレスは大文字小文字が違っても 409 になり、どの表記でもログインできる", async () => {
    await register(post({ email: "User@Example.com", password: "password123" }));

    const duplicate = await register(post({ email: "user@example.com", password: "password456" }));
    expect(duplicate.status).toBe(409);
    expect((await login(post({ email: "USER@example.com", password: "password123" }))).status).toBe(200);
  });

  test.each(["@", "a@", "@example.com", "a b@example.com"])(
    "メールアドレスでない %s は 400 になる",
    async (email) => {
      expect((await register(post({ email, password: "password123" }))).status).toBe(400);
    }
  );
});

describe("別のサイトからの送信", () => {
  const credentials = { email: "u@example.com", password: "password123" };

  function postFrom(headers: Record<string, string>): NextRequest {
    return new NextRequest("http://localhost/api/auth", {
      method: "POST",
      headers: { host: "deguchi-nabi.test", ...headers },
      body: JSON.stringify(credentials),
    });
  }

  test.each([
    ["Origin が別のサイト", { origin: "https://evil.example" }],
    ["Origin が隠されている", { origin: "null" }],
    ["Sec-Fetch-Site が cross-site", { "sec-fetch-site": "cross-site" }],
  ])("%s なら登録、ログイン、ログアウトを断る", async (_name, headers) => {
    await register(post(credentials));
    const sessionBefore = [...cookieJar.values()];

    for (const handler of [register, login, logout]) {
      expect((await handler(postFrom(headers))).status).toBe(403);
    }
    expect([...cookieJar.values()]).toEqual(sessionBefore);
  });

  test("同じサイトからの送信は通す", async () => {
    await register(post(credentials));
    const headers = { origin: "https://deguchi-nabi.test", "sec-fetch-site": "same-origin" };

    expect((await login(postFrom(headers))).status).toBe(200);
    expect((await logout(postFrom(headers))).status).toBe(200);
    expect(cookieJar.size).toBe(0);
  });
});

describe("管理者の判定", () => {
  test("管理者のメールアドレスを先に登録しても管理者にならない", async () => {
    vi.stubEnv("ADMIN_EMAILS", "boss@example.com");

    await register(post({ email: "boss@example.com", password: "attacker1" }));

    expect((await adminFeedback(adminRequest())).status).toBe(403);
  });

  test("ADMIN_USER_IDS に会員 ID がある人だけが管理者になる", async () => {
    const registered = await register(post({ email: "owner@example.com", password: "password123" }));
    const { user } = await registered.json();
    expect((await adminFeedback(adminRequest())).status).toBe(403);

    vi.stubEnv("ADMIN_USER_IDS", `someone-else, ${user.userId}`);
    expect((await adminFeedback(adminRequest())).status).toBe(200);

    await register(post({ email: "other@example.com", password: "password123" }));
    expect((await adminFeedback(adminRequest())).status).toBe(403);
  });
});
