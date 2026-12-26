"use client";

import { useState } from "react";
import { Button } from "@heroui/react";
import { apiFetch, failureMessage } from "@/lib/api-client";
import type { RouteMode } from "@/lib/domain/route";

interface SaveRouteButtonProps {
  routeGuideId: string;
  label: string;
  originStationId: string;
  destinationStationId: string;
  mode: RouteMode;
}

export function SaveRouteButton({
  routeGuideId,
  label,
  originStationId,
  destinationStationId,
  mode,
}: SaveRouteButtonProps) {
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      await apiFetch("/api/favorites", {
        method: "POST",
        body: JSON.stringify({
          routeGuideId,
          label,
          query: { originStationId, destinationStationId, mode },
        }),
      });
      setSaved(true);
    } catch (e) {
      setError(failureMessage(e, "保存に失敗しました。もう一度お試しください。"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        size="sm"
        variant="secondary"
        onPress={handleSave}
        isDisabled={saved || saving}
        isPending={saving}
      >
        {saved ? "保存済み" : saving ? "保存中…" : "ルートを保存"}
      </Button>
      {error ? (
        <p role="alert" className="text-right text-xs font-semibold">
          {error}
        </p>
      ) : null}
    </div>
  );
}
