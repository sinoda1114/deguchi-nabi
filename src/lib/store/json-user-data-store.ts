import { readCollection, writeCollection } from "./json-file-store";
import type { SessionRecord, StoredUser, UserDataStore } from "./user-data-store";
import { recordIdOf, type UserRecordCollection, type UserRecords } from "./user-records";

const USERS = "users";
const SESSIONS = "sessions";

/** 小文字にそろえる前の版は、入力どおりの表記で保存していた。 */
function findByEmail(users: StoredUser[], email: string): StoredUser | undefined {
  return (
    users.find((u) => u.email === email) ?? users.find((u) => u.email.toLowerCase() === email)
  );
}

/** 前の版は履歴を新しい順に保存していたため、ファイル内の並びには頼らない。 */
function oldestFirst<T extends { createdAt: string }>(records: T[]): T[] {
  return records.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** ローカル開発用。Turso 未設定のときに data/*.json へ保存する。 */
export class JsonUserDataStore implements UserDataStore {
  async insertUser(user: StoredUser): Promise<boolean> {
    const users = readCollection<StoredUser>(USERS);
    if (findByEmail(users, user.email)) return false;
    writeCollection(USERS, [...users, user]);
    return true;
  }

  async findUserByEmail(email: string): Promise<StoredUser | null> {
    return findByEmail(readCollection<StoredUser>(USERS), email) ?? null;
  }

  async findUserById(userId: string): Promise<StoredUser | null> {
    return readCollection<StoredUser>(USERS).find((u) => u.userId === userId) ?? null;
  }

  async updateHomeStation(userId: string, stationId: string, updatedAt: string): Promise<void> {
    writeCollection(
      USERS,
      readCollection<StoredUser>(USERS).map((u) =>
        u.userId === userId ? { ...u, homeStationId: stationId, updatedAt } : u
      )
    );
  }

  async insertSession(session: SessionRecord): Promise<void> {
    writeCollection(SESSIONS, [...readCollection<SessionRecord>(SESSIONS), session]);
  }

  async findSession(sessionId: string): Promise<SessionRecord | null> {
    return readCollection<SessionRecord>(SESSIONS).find((s) => s.sessionId === sessionId) ?? null;
  }

  async deleteSession(sessionId: string): Promise<void> {
    writeCollection(
      SESSIONS,
      readCollection<SessionRecord>(SESSIONS).filter((s) => s.sessionId !== sessionId)
    );
  }

  async listRecords<C extends UserRecordCollection>(
    collection: C,
    userId?: string
  ): Promise<UserRecords[C][]> {
    const records = readCollection<UserRecords[C]>(collection);
    return oldestFirst(
      userId === undefined ? records : records.filter((r) => r.userId === userId)
    );
  }

  async insertRecord<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C],
    options?: { keepLatest: number }
  ): Promise<void> {
    const records = [...readCollection<UserRecords[C]>(collection), record];
    if (!options) return writeCollection(collection, records);

    const kept = new Set(
      oldestFirst(records.filter((r) => r.userId === record.userId)).slice(-options.keepLatest)
    );
    writeCollection(
      collection,
      records.filter((r) => r.userId !== record.userId || kept.has(r))
    );
  }

  async insertRecordWithinLimit<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C],
    maxPerUser: number
  ): Promise<boolean> {
    const records = readCollection<UserRecords[C]>(collection);
    const recordId = recordIdOf(collection, record);
    if (records.some((r) => recordIdOf(collection, r) === recordId)) return false;
    if (records.filter((r) => r.userId === record.userId).length >= maxPerUser) return false;
    writeCollection(collection, [...records, record]);
    return true;
  }

  async replaceRecord<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C]
  ): Promise<void> {
    const recordId = recordIdOf(collection, record);
    writeCollection(
      collection,
      readCollection<UserRecords[C]>(collection).map((r) =>
        recordIdOf(collection, r) === recordId ? record : r
      )
    );
  }

  async deleteRecord<C extends UserRecordCollection>(
    collection: C,
    userId: string,
    recordId: string
  ): Promise<void> {
    writeCollection(
      collection,
      readCollection<UserRecords[C]>(collection).filter(
        (r) => !(r.userId === userId && recordIdOf(collection, r) === recordId)
      )
    );
  }
}
