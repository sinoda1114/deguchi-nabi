export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** message がサーバーの返した利用者向けの文か。 */
    readonly isExplained: boolean
  ) {
    super(message);
  }
}

export async function apiFetch<T>(
  input: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const explanation = typeof body?.error === "string" ? body.error : null;
    throw new ApiError(
      explanation ?? `リクエストに失敗しました (${res.status})`,
      res.status,
      explanation !== null
    );
  }
  return body as T;
}

/** 画面に出す失敗の理由。サーバーが理由を返していなければ fallback を使う。 */
export function failureMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.isExplained ? error.message : fallback;
}
