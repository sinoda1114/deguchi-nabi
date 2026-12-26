"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { apiFetch, failureMessage } from "@/lib/api-client";

interface RemoveButtonProps {
  /** APIエンドポイントを指定するとDELETEを叩いてrouter.refresh()する(ログイン中のサーバー保存分)。 */
  endpoint?: string;
  /** endpointの代わりにコールバックで削除を行う(未ログイン中のlocalStorage保存分)。 */
  onRemove?: () => void;
}

export function RemoveButton({ endpoint, onRemove }: RemoveButtonProps) {
  const router = useRouter();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleRemove() {
    if (!endpoint) {
      onRemove?.();
      return;
    }
    setRemoving(true);
    setError(null);
    try {
      await apiFetch(endpoint, { method: "DELETE" });
      router.refresh();
    } catch (e) {
      setError(failureMessage(e, "削除に失敗しました。もう一度お試しください。"));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="flex max-w-40 shrink-0 flex-col items-end">
      <Button
        size="sm"
        variant="ghost"
        onPress={handleRemove}
        isDisabled={removing}
        aria-label="削除"
      >
        削除
      </Button>
      {error ? (
        <p role="alert" className="text-right text-xs text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
