import { randomUUID } from "node:crypto";
import { scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { User } from "@/lib/domain/user";
import { getUserDataStore, type StoredUser } from "./user-data-store";

/**
 * 廃止済みfixture(2026-07-20)のstationId接頭辞。旧fixture(西谷駅・渋谷駅・
 * 新宿駅)を最寄り駅として登録していたユーザーのhomeStationIdがこの形式で
 * 残っている場合、AiStationAdapter.getStation()では解決できず、経路検索が
 * 常に「経路が見つかりません」になってしまう(クラッシュはしないが機能不全)。
 * 読み出し時に検知してnull(未設定)として扱い、設定画面で再登録を促す形に
 * 縮退させる(/ai-review指摘)。
 */
const LEGACY_FIXTURE_STATION_ID_PREFIX = "st_";

function sanitizeHomeStationId(homeStationId: string | null): string | null {
  if (homeStationId && homeStationId.startsWith(LEGACY_FIXTURE_STATION_ID_PREFIX)) {
    return null;
  }
  return homeStationId;
}

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 64).toString("hex");
}

/** メールアドレスが登録済みなら null を返す。 */
export async function createUser(email: string, password: string): Promise<User | null> {
  const salt = randomBytes(16).toString("hex");
  const now = new Date().toISOString();
  const user: StoredUser = {
    userId: randomUUID(),
    email,
    displayName: email.split("@")[0],
    homeStationId: null,
    plan: "free",
    locale: "ja",
    createdAt: now,
    updatedAt: now,
    passwordHash: hashPassword(password, salt),
    passwordSalt: salt,
  };
  const inserted = await getUserDataStore().insertUser(user);
  return inserted ? toPublicUser(user) : null;
}

// 未登録のメールアドレスでも同じ計算をし、応答時間から登録の有無が分からないようにする。
const UNREGISTERED_SALT = randomBytes(16).toString("hex");

export async function verifyUser(email: string, password: string): Promise<User | null> {
  const user = await getUserDataStore().findUserByEmail(email);
  if (!user) {
    hashPassword(password, UNREGISTERED_SALT);
    return null;
  }
  const hash = hashPassword(password, user.passwordSalt);
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(user.passwordHash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return toPublicUser(user);
}

export async function getUserById(userId: string): Promise<User | null> {
  const user = await getUserDataStore().findUserById(userId);
  return user ? toPublicUser(user) : null;
}

export async function setHomeStation(userId: string, stationId: string): Promise<User | null> {
  await getUserDataStore().updateHomeStation(userId, stationId, new Date().toISOString());
  return getUserById(userId);
}

function toPublicUser(user: StoredUser): User {
  return {
    userId: user.userId,
    email: user.email,
    displayName: user.displayName,
    homeStationId: sanitizeHomeStationId(user.homeStationId),
    plan: user.plan,
    locale: user.locale,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
