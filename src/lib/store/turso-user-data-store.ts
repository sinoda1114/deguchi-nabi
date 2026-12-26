import type { Client, InArgs, Row } from "@libsql/client/web";
import { getTursoClient } from "./turso-client";
import { withTursoTimeout } from "./turso-timeout";
import type { SessionRecord, StoredUser, UserDataStore } from "./user-data-store";
import { UserDataUnavailableError } from "./user-data-unavailable";
import { recordIdOf, type UserRecordCollection, type UserRecords } from "./user-records";

async function query<T>(run: (client: Client) => Promise<T>): Promise<T> {
  try {
    return await withTursoTimeout(run(getTursoClient()));
  } catch (error) {
    throw new UserDataUnavailableError(error);
  }
}

function execute(sql: string, args: InArgs) {
  return query((client) => client.execute(sql, args));
}

function toStoredUser(row: Row): StoredUser {
  return {
    userId: row.user_id as string,
    email: row.email as string,
    passwordHash: row.password_hash as string,
    passwordSalt: row.password_salt as string,
    displayName: row.display_name as string,
    homeStationId: row.home_station_id as string | null,
    plan: row.plan as StoredUser["plan"],
    locale: row.locale as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/** 本番用。表の定義は turso-schema.sql にある。 */
export class TursoUserDataStore implements UserDataStore {
  async insertUser(user: StoredUser): Promise<boolean> {
    const rs = await execute(
      `INSERT INTO users (user_id, email, password_hash, password_salt, display_name,
         home_station_id, plan, locale, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(email) DO NOTHING`,
      [
        user.userId,
        user.email,
        user.passwordHash,
        user.passwordSalt,
        user.displayName,
        user.homeStationId,
        user.plan,
        user.locale,
        user.createdAt,
        user.updatedAt,
      ]
    );
    return rs.rowsAffected === 1;
  }

  async findUserByEmail(email: string): Promise<StoredUser | null> {
    const rs = await execute(`SELECT * FROM users WHERE email = ?`, [email]);
    return rs.rows[0] ? toStoredUser(rs.rows[0]) : null;
  }

  async findUserById(userId: string): Promise<StoredUser | null> {
    const rs = await execute(`SELECT * FROM users WHERE user_id = ?`, [userId]);
    return rs.rows[0] ? toStoredUser(rs.rows[0]) : null;
  }

  async updateHomeStation(userId: string, stationId: string, updatedAt: string): Promise<void> {
    await execute(
      `UPDATE users SET home_station_id = ?, updated_at = ? WHERE user_id = ?`,
      [stationId, updatedAt, userId]
    );
  }

  async insertSession(session: SessionRecord): Promise<void> {
    await execute(
      `INSERT INTO sessions (session_id, user_id, expires_at) VALUES (?, ?, ?)`,
      [session.sessionId, session.userId, session.expiresAt]
    );
  }

  async findSession(sessionId: string): Promise<SessionRecord | null> {
    const rs = await execute(
      `SELECT session_id, user_id, expires_at FROM sessions WHERE session_id = ?`,
      [sessionId]
    );
    const row = rs.rows[0];
    if (!row) return null;
    return {
      sessionId: row.session_id as string,
      userId: row.user_id as string,
      expiresAt: row.expires_at as string,
    };
  }

  async deleteSession(sessionId: string): Promise<void> {
    await execute(`DELETE FROM sessions WHERE session_id = ?`, [sessionId]);
  }

  async listRecords<C extends UserRecordCollection>(
    collection: C,
    userId?: string
  ): Promise<UserRecords[C][]> {
    const rs =
      userId === undefined
        ? await execute(
            `SELECT value_json FROM user_records WHERE collection = ? ORDER BY created_at, rowid`,
            [collection]
          )
        : await execute(
            `SELECT value_json FROM user_records
             WHERE collection = ? AND user_id = ? ORDER BY created_at, rowid`,
            [collection, userId]
          );
    return rs.rows.map((row) => JSON.parse(row.value_json as string) as UserRecords[C]);
  }

  async insertRecord<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C],
    options?: { keepLatest: number }
  ): Promise<void> {
    const insert = {
      sql: `INSERT INTO user_records (collection, record_id, user_id, value_json, created_at)
            VALUES (?, ?, ?, ?, ?)`,
      args: [
        collection,
        recordIdOf(collection, record),
        record.userId,
        JSON.stringify(record),
        record.createdAt,
      ],
    };
    if (!options) {
      await query((client) => client.execute(insert));
      return;
    }
    await query((client) =>
      client.batch(
        [
          insert,
          {
            sql: `DELETE FROM user_records
                  WHERE collection = ? AND user_id = ? AND record_id NOT IN (
                    SELECT record_id FROM user_records
                    WHERE collection = ? AND user_id = ?
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT ?
                  )`,
            args: [collection, record.userId, collection, record.userId, options.keepLatest],
          },
        ],
        "write"
      )
    );
  }

  async insertRecordWithinLimit<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C],
    maxPerUser: number
  ): Promise<boolean> {
    const rs = await execute(
      `INSERT INTO user_records (collection, record_id, user_id, value_json, created_at)
       SELECT ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM user_records WHERE collection = ? AND user_id = ?) < ?
       ON CONFLICT(collection, record_id) DO NOTHING`,
      [
        collection,
        recordIdOf(collection, record),
        record.userId,
        JSON.stringify(record),
        record.createdAt,
        collection,
        record.userId,
        maxPerUser,
      ]
    );
    return rs.rowsAffected === 1;
  }

  async replaceRecord<C extends UserRecordCollection>(
    collection: C,
    record: UserRecords[C]
  ): Promise<void> {
    await execute(
      `UPDATE user_records SET value_json = ? WHERE collection = ? AND user_id = ? AND record_id = ?`,
      [JSON.stringify(record), collection, record.userId, recordIdOf(collection, record)]
    );
  }

  async deleteRecord(
    collection: UserRecordCollection,
    userId: string,
    recordId: string
  ): Promise<void> {
    await execute(
      `DELETE FROM user_records WHERE collection = ? AND user_id = ? AND record_id = ?`,
      [collection, userId, recordId]
    );
  }
}
