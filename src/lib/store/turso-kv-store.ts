import type { KvCacheStore, KvEntry } from "./kv-cache-store";
import { getTursoClient } from "./turso-client";
import { withTursoTimeout } from "./turso-timeout";

/**
 * KvCacheStore の Turso(libSQL)実装。
 *
 * エラー方針: Turso I/O(ネットワーク/DB)失敗、および壊れた行の JSON.parse 失敗は
 * try/catch で握りつぶし console.error する。get は null、
 * set は安全側(既存方針「キャッシュ障害でも本体は動く」に従う)。
 * こうすることで、キャッシュ層の一時障害や壊れた1行が本体機能を巻き込まない。
 */

const TABLE = "kv_cache";
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function addDaysIso(fromIso: string, days: number): string {
  return new Date(new Date(fromIso).getTime() + days * MS_PER_DAY).toISOString();
}

export class TursoKvStore implements KvCacheStore {
  async get<T>(collection: string, key: string): Promise<KvEntry<T> | null> {
    try {
      const rs = await withTursoTimeout(
        getTursoClient().execute(
          `SELECT value_json, verified_at, expires_at FROM ${TABLE} WHERE collection = ? AND key = ? LIMIT 1`,
          [collection, key]
        )
      );
      const row = rs.rows[0];
      if (!row) return null;
      return {
        value: JSON.parse(row.value_json as string) as T,
        verifiedAt: row.verified_at as string,
        expiresAt: (row.expires_at as string | null) ?? null,
      };
    } catch (error) {
      console.error(`[turso-kv-store] get 失敗: ${collection}/${key}`, error);
      return null;
    }
  }

  async set<T>(
    collection: string,
    key: string,
    value: T,
    opts: { ttlDays: number | null }
  ): Promise<void> {
    await this.setMany(collection, [{ key, value }], opts);
  }

  async setMany<T>(
    collection: string,
    entries: { key: string; value: T }[],
    opts: { ttlDays: number | null }
  ): Promise<void> {
    if (entries.length === 0) return;
    try {
      const now = new Date().toISOString();
      const expiresAt = opts.ttlDays != null ? addDaysIso(now, opts.ttlDays) : null;
      // created_at は初回のみ保持したいので ON CONFLICT では更新しない。
      await withTursoTimeout(
        getTursoClient().execute(
          `INSERT INTO ${TABLE} (collection, key, value_json, verified_at, expires_at, created_at)
           VALUES ${entries.map(() => "(?, ?, ?, ?, ?, ?)").join(", ")}
           ON CONFLICT(collection, key) DO UPDATE SET
             value_json = excluded.value_json,
             verified_at = excluded.verified_at,
             expires_at = excluded.expires_at`,
          entries.flatMap(({ key, value }) => [
            collection,
            key,
            JSON.stringify(value),
            now,
            expiresAt,
            now,
          ])
        )
      );
    } catch (error) {
      console.error(`[turso-kv-store] set 失敗: ${collection}/${entries[0].key}`, error);
    }
  }
}
