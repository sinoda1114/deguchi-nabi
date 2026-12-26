import type { User } from "@/lib/domain/user";
import { isDeployedOnVercel } from "@/lib/runtime/deployment";
import { JsonUserDataStore } from "./json-user-data-store";
import { hasTursoEnv } from "./kv-cache-store";
import { TursoUserDataStore } from "./turso-user-data-store";
import { UserDataUnavailableError } from "./user-data-unavailable";
import type { UserRecordCollection, UserRecords } from "./user-records";

export interface StoredUser extends User {
  passwordHash: string;
  passwordSalt: string;
}

export interface SessionRecord {
  sessionId: string;
  userId: string;
  expiresAt: string;
}

/**
 * 会員データの保存先。KvCacheStore と違い、読み書きの失敗は握りつぶさず例外にする
 * (保存できていないのに成功と表示しないため)。Turso の失敗は UserDataUnavailableError になる。
 */
export interface UserDataStore {
  /** メールアドレスが登録済みなら何も書かずに false を返す。 */
  insertUser(user: StoredUser): Promise<boolean>;
  findUserByEmail(email: string): Promise<StoredUser | null>;
  findUserById(userId: string): Promise<StoredUser | null>;
  updateHomeStation(userId: string, stationId: string, updatedAt: string): Promise<void>;

  insertSession(session: SessionRecord): Promise<void>;
  findSession(sessionId: string): Promise<SessionRecord | null>;
  deleteSession(sessionId: string): Promise<void>;

  /** 登録順(古い順)に返す。userId を省くと全員分を返す。 */
  listRecords<C extends UserRecordCollection>(
    collection: C,
    userId?: string
  ): Promise<UserRecords[C][]>;
  /** keepLatest を渡すと、その人の新しい方から keepLatest 件だけを残す。 */
  insertRecord<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C],
    options?: { keepLatest: number }
  ): Promise<void>;
  /**
   * 同じ ID の記録があるか、その人の記録が maxPerUser 件以上あれば、何も書かずに false を返す。
   * 確認と書き込みを分けないので、登録が重なっても重複や上限超えは起きない。
   */
  insertRecordWithinLimit<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C],
    maxPerUser: number
  ): Promise<boolean>;
  /** 同じ ID の記録を置き換える。無ければ何もしない。 */
  replaceRecord<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C]
  ): Promise<void>;
  deleteRecord(collection: UserRecordCollection, userId: string, recordId: string): Promise<void>;
}

export function getUserDataStore(): UserDataStore {
  if (hasTursoEnv()) return new TursoUserDataStore();
  if (isDeployedOnVercel()) {
    throw new UserDataUnavailableError("TURSO_DATABASE_URL / TURSO_AUTH_TOKEN が未設定");
  }
  return new JsonUserDataStore();
}
