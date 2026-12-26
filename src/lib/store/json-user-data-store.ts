import { readCollection, writeCollection } from "./json-file-store";
import type { SessionRecord, StoredUser, UserDataStore } from "./user-data-store";
import { recordIdOf, type UserRecordCollection, type UserRecords } from "./user-records";

const USERS = "users";
const SESSIONS = "sessions";

/** ローカル開発用。Turso 未設定のときに data/*.json へ保存する。 */
export class JsonUserDataStore implements UserDataStore {
  async insertUser(user: StoredUser): Promise<boolean> {
    const users = readCollection<StoredUser>(USERS);
    if (users.some((u) => u.email === user.email)) return false;
    writeCollection(USERS, [...users, user]);
    return true;
  }

  async findUserByEmail(email: string): Promise<StoredUser | null> {
    return readCollection<StoredUser>(USERS).find((u) => u.email === email) ?? null;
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
    return userId === undefined ? records : records.filter((r) => r.userId === userId);
  }

  async insertRecord<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C],
    options?: { keepLatest: number }
  ): Promise<void> {
    const records = [...readCollection<UserRecords[C]>(collection), record];
    if (!options) return writeCollection(collection, records);

    const kept = new Set(
      records.filter((r) => r.userId === record.userId).slice(-options.keepLatest)
    );
    writeCollection(
      collection,
      records.filter((r) => r.userId !== record.userId || kept.has(r))
    );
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
