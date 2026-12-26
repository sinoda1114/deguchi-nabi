"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { apiFetch, failureMessage } from "@/lib/api-client";

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      callback: (token: string) => void;
      "error-callback"?: () => void;
      "expired-callback"?: () => void;
      language?: string;
    }
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.onload = () =>
      window.turnstile ? resolve(window.turnstile) : reject(new Error("turnstile missing"));
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error("turnstile script failed"));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

interface TurnstileGateProps {
  siteKey: string;
  /** routeSearchQueryToParams で作った検索条件のクエリ文字列。 */
  searchQuery: string;
}

/**
 * 経路結果ページの前に Cloudflare Turnstile を表示し、通ったら結果パスを取得して
 * 同じ検索条件にパスを付けた URL へ置き換える。検索フォーム・履歴・お気に入り・
 * 帰りのルート・再読み込みのどこから来ても、Gemini に届く表示はここを通る。
 */
export function TurnstileGate({ siteKey, searchQuery }: TurnstileGateProps) {
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    let widgetId: string | null = null;
    let cancelled = false;

    async function onToken(api: TurnstileApi, token: string) {
      setVerifying(true);
      setError(null);
      try {
        const { pass } = await apiFetch<{ pass: string }>("/api/routes/pass", {
          method: "POST",
          body: JSON.stringify({
            ...Object.fromEntries(new URLSearchParams(searchQuery)),
            turnstileToken: token,
          }),
        });
        // 確認中に検索画面へ戻った人を、結果画面へ引き戻さない。
        if (cancelled) return;
        const params = new URLSearchParams(searchQuery);
        params.set("pass", pass);
        router.replace(`/routes/result?${params.toString()}`);
      } catch (e) {
        if (cancelled) return;
        setVerifying(false);
        setError(failureMessage(e, "確認に失敗しました。もう一度お試しください。"));
        if (widgetId) api.reset(widgetId);
      }
    }

    loadTurnstile()
      .then((api) => {
        if (cancelled || !containerRef.current) return;
        widgetId = api.render(containerRef.current, {
          sitekey: siteKey,
          language: "ja",
          callback: (token) => void onToken(api, token),
          "error-callback": () => setError("確認を読み込めませんでした。再読み込みしてください。"),
          "expired-callback": () => widgetId && api.reset(widgetId),
        });
      })
      .catch(() => {
        if (!cancelled) setError("確認を読み込めませんでした。再読み込みしてください。");
      });

    return () => {
      cancelled = true;
      if (widgetId) window.turnstile?.remove(widgetId);
    };
  }, [router, searchQuery, siteKey]);

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-4 px-4 py-10 text-center">
      <p className="text-sm font-semibold text-[var(--foreground-muted)]">
        {verifying ? "ルートを検索しています…" : "ルートを検索する前に、ロボットでないことを確認しています。"}
      </p>
      <div ref={containerRef} className="min-h-[65px]" />
      {error ? <p className="text-sm text-[var(--danger)]">{error}</p> : null}
      <Link href="/" className="text-sm font-bold text-[var(--accent)]">
        検索へ戻る
      </Link>
    </main>
  );
}
