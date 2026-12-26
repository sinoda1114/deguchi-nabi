"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { apiFetch, failureMessage } from "@/lib/api-client";
import { clearSearchFormDraft } from "@/lib/search-form-persistence";

export function LogoutButton() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);

  async function handleLogout() {
    setError(null);
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch (e) {
      setError(failureMessage(e, "ログアウトに失敗しました。もう一度お試しください。"));
      return;
    }
    // 同じ端末を次に使う人に、検索した場所を見せない。
    clearSearchFormDraft();
    router.push("/");
    router.refresh();
  }

  return (
    <>
      <Button variant="secondary" fullWidth onPress={handleLogout}>
        ログアウト
      </Button>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </>
  );
}
