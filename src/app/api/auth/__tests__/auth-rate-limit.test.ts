import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { openTursoTestDb, type TursoTestDb } from "@/test-support/turso-test-db";

const passwordHashing = vi.hoisted(() => ({ count: 0 }));

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return {
    ...actual,
    scryptSync: (...args: Parameters<typeof actual.scryptSync>) => {
      passwordHashing.count += 1;
      return actual.scryptSync(...args);
    },
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

const { POST: register } = await import("../register/route");
const { POST: login } = await import("../login/route");

const ATTACKER_IP = "203.0.113.1";
const OWNER_IP = "198.51.100.7";
const OWNER = { email: "owner@example.com", password: "password123" };

function post(ip: string, body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/auth", {
    method: "POST",
    headers: { "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

async function statuses(count: number, send: (i: number) => Promise<Response>) {
  const result: number[] = [];
  for (let i = 0; i < count; i++) result.push((await send(i)).status);
  return result;
}

const wrongLogin = (ip: string) => login(post(ip, { ...OWNER, password: "wrong-password" }));

describe("ログインと会員登録の回数制限", () => {
  let testDb: TursoTestDb;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-26T03:00:00Z") });
    vi.stubEnv("VERCEL_ENV", "production");
    testDb = await openTursoTestDb();
    await register(post(OWNER_IP, OWNER));
    passwordHashing.count = 0;
  });

  afterEach(() => {
    testDb.dispose();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  test("同じ IP のログインは1分に10回までで、超えた分はパスワードを計算せず 429 を返す", async () => {
    expect(await statuses(10, () => wrongLogin(ATTACKER_IP))).toEqual(Array(10).fill(401));
    expect(passwordHashing.count).toBe(10);

    const limited = await login(post(ATTACKER_IP, OWNER));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("60");
    expect(passwordHashing.count).toBe(10);
  });

  test("同じ IP のログインは1時間に30回までで、次の1時間には戻る", async () => {
    for (let minute = 0; minute < 3; minute++) {
      await statuses(10, () => wrongLogin(ATTACKER_IP));
      vi.setSystemTime(Date.now() + 60_000);
    }
    expect((await login(post(ATTACKER_IP, OWNER))).status).toBe(429);

    vi.setSystemTime(new Date("2026-12-26T04:00:00Z"));
    expect((await login(post(ATTACKER_IP, OWNER))).status).toBe(200);
  });

  test("他人が失敗を繰り返しても、本人は別の IP からログインできる", async () => {
    expect((await statuses(40, () => wrongLogin(ATTACKER_IP))).at(-1)).toBe(429);

    expect((await login(post(OWNER_IP, OWNER))).status).toBe(200);
  });

  test("同じ IP の会員登録は1分に5回までで、超えた分は会員を作らず 429 を返す", async () => {
    const newcomer = (i: number) =>
      register(post(ATTACKER_IP, { email: `new${i}@example.com`, password: "password123" }));

    expect(await statuses(6, newcomer)).toEqual([200, 200, 200, 200, 200, 429]);
    expect(passwordHashing.count).toBe(5);
    expect((await login(post(OWNER_IP, { email: "new5@example.com", password: "password123" }))).status).toBe(401);
  });

  test("同じ IP の会員登録は1日に20回まで", async () => {
    const results: number[] = [];
    for (let i = 0; i < 21; i++) {
      if (i > 0 && i % 5 === 0) vi.setSystemTime(Date.now() + 60_000);
      const body = { email: `new${i}@example.com`, password: "password123" };
      results.push((await register(post(ATTACKER_IP, body))).status);
    }
    expect(results).toEqual([...Array(20).fill(200), 429]);
  });

  test("形式が正しくない会員登録は回数に数えない", async () => {
    await statuses(10, () => register(post(ATTACKER_IP, { email: "@", password: "password123" })));

    const valid = { email: "new@example.com", password: "password123" };
    expect((await register(post(ATTACKER_IP, valid))).status).toBe(200);
  });

  test("回数を記録できないときは、パスワードを計算せず 503 を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await testDb.client.execute("DROP TABLE rate_limit");

    expect((await login(post(OWNER_IP, OWNER))).status).toBe(503);
    expect(
      (await register(post(OWNER_IP, { email: "new@example.com", password: "password123" }))).status
    ).toBe(503);
    expect(passwordHashing.count).toBe(0);
  });

  test("回数の記録が応答しないときは、5秒で打ち切り、パスワードを計算せず 503 を返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ now: new Date("2026-12-26T03:00:00Z") });
    vi.spyOn(testDb.client, "execute").mockImplementation(() => new Promise(() => {}));

    const responses = Promise.all([
      login(post(OWNER_IP, OWNER)),
      register(post(OWNER_IP, { email: "new@example.com", password: "password123" })),
    ]);
    await vi.advanceTimersByTimeAsync(5_000);

    for (const response of await responses) {
      expect(response.status).toBe(503);
      expect((await response.json()).error).toContain("利用できません");
    }
    expect(passwordHashing.count).toBe(0);
  });

  test("未登録のメールアドレスでも、登録済みと同じ回数だけパスワードを計算する", async () => {
    await wrongLogin(ATTACKER_IP);
    const registered = passwordHashing.count;
    passwordHashing.count = 0;

    const res = await login(post(ATTACKER_IP, { email: "nobody@example.com", password: "x" }));

    expect(res.status).toBe(401);
    expect(passwordHashing.count).toBe(registered);
  });
});
