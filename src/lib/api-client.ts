export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number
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
    throw new ApiError(body?.error ?? `リクエストに失敗しました (${res.status})`, res.status);
  }
  return body as T;
}

/** 検索欄に出す失敗の理由。サーバーが利用者向けの文を返すのは 429 と 503 だけ。 */
export function searchFailureMessage(error: unknown): string {
  if (error instanceof ApiError && (error.status === 429 || error.status === 503)) {
    return error.message;
  }
  return "検索に失敗しました。通信状況を確認して、もう一度お試しください。";
}
