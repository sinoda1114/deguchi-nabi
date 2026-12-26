import type { KvCacheStore, KvEntry } from "./kv-cache-store";
import { readCollection, writeCollection } from "./json-file-store";

interface JsonKvRow {
  key: string;
  value_json: string;
  verifiedAt: string;
  expiresAt: string | null;
  createdAt: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function collectionName(collection: string): string {
  return `kv-${collection}`;
}

function addDaysIso(fromIso: string, days: number): string {
  return new Date(new Date(fromIso).getTime() + days * MS_PER_DAY).toISOString();
}

/**
 * キャッシュは最適化にすぎず、必須要件ではない(既存の json-file-store 呼び出し元
 * 全般と同じ方針)。readCollection/writeCollection のI/O失敗(本番の読み取り専用
 * ファイルシステム等)や JSON.stringify/parse の失敗(壊れた行・循環参照値)は
 * ここで握りつぶし、呼び出し元(本体機能)を巻き込まない。Turso実装(turso-kv-store.ts)
 * と同じエラー方針(/ai-review指摘、High)。
 */
export class JsonKvStore implements KvCacheStore {
  async get<T>(collection: string, key: string): Promise<KvEntry<T> | null> {
    try {
      const rows = readCollection<JsonKvRow>(collectionName(collection));
      const row = rows.find((r) => r.key === key);
      if (!row) return null;
      return {
        value: JSON.parse(row.value_json) as T,
        verifiedAt: row.verifiedAt,
        expiresAt: row.expiresAt,
      };
    } catch (error) {
      console.error(`[json-kv-store] get 失敗: ${collection}/${key}`, error);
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
      const name = collectionName(collection);
      const rows = new Map(readCollection<JsonKvRow>(name).map((row) => [row.key, row]));
      const now = new Date().toISOString();
      for (const { key, value } of entries) {
        const createdAt = rows.get(key)?.createdAt ?? now;
        rows.delete(key);
        rows.set(key, {
          key,
          value_json: JSON.stringify(value),
          verifiedAt: now,
          expiresAt: opts.ttlDays != null ? addDaysIso(now, opts.ttlDays) : null,
          createdAt,
        });
      }
      writeCollection(name, [...rows.values()]);
    } catch (error) {
      console.error(`[json-kv-store] set 失敗: ${collection}/${entries[0].key}`, error);
    }
  }
}
