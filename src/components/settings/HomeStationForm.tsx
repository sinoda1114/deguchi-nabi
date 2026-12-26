"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { StationSearchInput } from "@/components/search/StationSearchInput";
import { apiFetch } from "@/lib/api-client";
import type { Station } from "@/lib/domain/station";

interface HomeStationFormProps {
  currentStation: Station | null;
  redirectTo?: string;
}

export function HomeStationForm({ currentStation, redirectTo }: HomeStationFormProps) {
  const router = useRouter();
  const [query, setQuery] = useState(currentStation?.stationName ?? "");
  const [selected, setSelected] = useState<Station | null>(currentStation);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    if (!selected) {
      setError("駅を選択してください");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiFetch("/api/me/home-station", {
        method: "PATCH",
        body: JSON.stringify({ stationId: selected.stationId }),
      });
      router.push(redirectTo ?? "/");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存に失敗しました");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <StationSearchInput
        label="最寄り駅を検索"
        placeholder="駅名を入力"
        text={query}
        query={selected ? "" : query}
        onTextChange={(text) => {
          setQuery(text);
          setSelected(null);
        }}
        onSelect={(station) => {
          setSelected(station);
          setQuery(station.stationName);
        }}
      />

      {error ? <p className="text-sm text-[var(--danger)]">{error}</p> : null}

      <Button onPress={handleSave} isPending={saving} fullWidth>
        {saving ? "保存中…" : "最寄り駅を保存"}
      </Button>
    </div>
  );
}
