"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Key } from "@heroui/react";
import { ListBox, Select } from "@heroui/react";
import { apiFetch, failureMessage } from "@/lib/api-client";
import type { FeedbackStatus } from "@/lib/domain/feedback";

const STATUS_LABEL: Record<FeedbackStatus, string> = {
  received: "受付",
  under_review: "確認中",
  verified: "確認済み",
  rejected: "却下",
  published: "反映済み",
};

const STATUSES = Object.keys(STATUS_LABEL) as FeedbackStatus[];

interface FeedbackStatusSelectorProps {
  feedbackId: string;
  status: FeedbackStatus;
}

export function FeedbackStatusSelector({ feedbackId, status }: FeedbackStatusSelectorProps) {
  const router = useRouter();
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleChange(next: FeedbackStatus) {
    setUpdating(true);
    setError(null);
    try {
      await apiFetch(`/api/admin/feedback/${feedbackId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: next }),
      });
      router.refresh();
    } catch (e) {
      setError(failureMessage(e, "変更に失敗しました。もう一度お試しください。"));
    } finally {
      setUpdating(false);
    }
  }

  return (
    <div className="flex w-36 flex-col">
      <Select
        fullWidth
        value={status}
        isDisabled={updating}
        aria-label="フィードバックのステータス"
        onChange={(value: Key | null) => value && handleChange(value as FeedbackStatus)}
      >
        <Select.Trigger>
          <Select.Value />
          <Select.Indicator />
        </Select.Trigger>
        <Select.Popover>
          <ListBox>
            {STATUSES.map((s) => (
              <ListBox.Item key={s} id={s} textValue={STATUS_LABEL[s]}>
                {STATUS_LABEL[s]}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            ))}
          </ListBox>
        </Select.Popover>
      </Select>
      {error ? (
        <p role="alert" className="mt-1 text-xs text-[var(--danger)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
