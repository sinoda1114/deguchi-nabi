"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { Input } from "@heroui/react";
import type { Station } from "@/lib/domain/station";
import { useDismiss } from "@/lib/hooks/useDismiss";
import { useStationSearch } from "@/lib/hooks/useStationSearch";

interface StationSearchInputProps {
  label: string;
  placeholder: string;
  /** 欄に表示する文字列。駅を選んだ後は駅名になる。 */
  text: string;
  /** 探す文字列。駅を選んだ後は空にして検索を止める。 */
  query: string;
  onTextChange: (text: string) => void;
  onSelect: (station: Station) => void;
  renderAction?: (station: Station) => ReactNode;
}

export function StationSearchInput({
  label,
  placeholder,
  text,
  query,
  onTextChange,
  onSelect,
  renderAction,
}: StationSearchInputProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const result = useStationSearch(query);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(containerRef, open, close);

  return (
    <div ref={containerRef} className="relative">
      <Input
        fullWidth
        type="text"
        value={text}
        placeholder={placeholder}
        aria-label={label}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onTextChange(e.target.value);
          setOpen(true);
        }}
      />
      {result?.kind === "empty" ? (
        <p role="status" className="mt-1 text-xs text-[var(--foreground-muted)]">
          該当する駅が見つかりません
        </p>
      ) : null}
      {result?.kind === "failed" ? (
        <p role="alert" className="mt-1 text-xs text-[var(--danger)]">
          {result.message}
        </p>
      ) : null}
      {open && result?.kind === "found" ? (
        <ul className="absolute z-10 mt-1 w-full overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] shadow-lg">
          {result.stations.map((station) => (
            <li
              key={station.stationId}
              className="flex items-center gap-1 hover:bg-[var(--surface-raised)]"
            >
              <button
                type="button"
                onClick={() => {
                  onSelect(station);
                  setOpen(false);
                }}
                className="flex min-w-0 flex-1 flex-col items-start px-3 py-2 text-left text-sm"
              >
                <span>{station.stationName}</span>
                <span className="text-xs text-[var(--foreground-muted)]">{station.prefecture}</span>
              </button>
              {renderAction?.(station)}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
