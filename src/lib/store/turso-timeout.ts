/** 応答を待つのをやめる時間。getTursoClient() は、同じ時間で通信も切る。 */
export const TURSO_TIMEOUT_MS = 5_000;

/** 応答しない Turso を待ち続けないように、時間切れで失敗させる。 */
export async function withTursoTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${TURSO_TIMEOUT_MS}ms 以内に応答がありません`)),
      TURSO_TIMEOUT_MS
    );
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
