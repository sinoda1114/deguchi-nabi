const TIMEOUT_MS = 5_000;

/** 応答しない Turso を待ち続けないように、時間切れで失敗させる。 */
export async function withTursoTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${TIMEOUT_MS}ms 以内に応答がありません`)), TIMEOUT_MS);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
