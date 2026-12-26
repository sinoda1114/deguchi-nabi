import { JsonKvStore } from "./json-kv-store";
import { TursoKvStore } from "./turso-kv-store";

/** 期限切れでも miss にせずに返す。扱いは呼び出し側が決める。 */
export interface KvEntry<T> {
  value: T;
  verifiedAt: string;
  expiresAt: string | null;
}

/** 消えても作り直せるデータの置き場所。今は駅の検索結果だけを保存する。 */
export interface KvCacheStore {
  get<T>(collection: string, key: string): Promise<KvEntry<T> | null>;
  set<T>(
    collection: string,
    key: string,
    value: T,
    opts: { ttlDays: number | null }
  ): Promise<void>;
  /** 複数件を1回の書き込みで保存する。 */
  setMany<T>(
    collection: string,
    entries: { key: string; value: T }[],
    opts: { ttlDays: number | null }
  ): Promise<void>;
}

declare global {
  var __kvCacheStore: KvCacheStore | undefined;
  var __kvCacheStoreFallbackWarned: boolean | undefined;
}

export function hasTursoEnv(): boolean {
  return Boolean(process.env.TURSO_DATABASE_URL) && Boolean(process.env.TURSO_AUTH_TOKEN);
}

function createStore(): KvCacheStore {
  if (hasTursoEnv()) {
    return new TursoKvStore();
  }
  if (process.env.NODE_ENV === "production" && !globalThis.__kvCacheStoreFallbackWarned) {
    globalThis.__kvCacheStoreFallbackWarned = true;
    console.warn(
      "[kv-cache-store] TURSO_DATABASE_URL/TURSO_AUTH_TOKEN が未設定のため" +
        "ローカルJSONストアにフォールバックします。本番の読み取り専用FSでは" +
        "キャッシュが永続化されず、AIの再生成コストが発生します。"
    );
  }
  return new JsonKvStore();
}

/**
 * KVストアのシングルトンを返す。
 * globalThis にメモ化して Next.js/Turbopack の二重モジュール評価でも
 * 同一インスタンスを共有する(instrumentation.ts と同じ発想)。
 */
export function getKvCacheStore(): KvCacheStore {
  if (!globalThis.__kvCacheStore) {
    globalThis.__kvCacheStore = createStore();
  }
  return globalThis.__kvCacheStore;
}
