"use client";

import { useEffect, useState } from "react";
import { apiFetch, searchFailureMessage } from "@/lib/api-client";
import type { Station } from "@/lib/domain/station";
import { useDebouncedValue } from "./useDebouncedValue";

export type StationSearchResult =
  | { kind: "found"; stations: Station[] }
  | { kind: "empty" }
  | { kind: "failed"; message: string };

/** 駅名で駅を探す。query が空の間は探さず null を返す。 */
export function useStationSearch(query: string): StationSearchResult | null {
  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, 250);
  const [result, setResult] = useState<StationSearchResult | null>(null);

  useEffect(() => {
    if (!debounced) return;
    // 遅れて届いた古い応答で、新しい候補を上書きしない。
    let cancelled = false;
    apiFetch<{ stations: Station[] }>(`/api/stations/search?q=${encodeURIComponent(debounced)}`)
      .then(({ stations }): StationSearchResult =>
        stations.length > 0 ? { kind: "found", stations } : { kind: "empty" }
      )
      .catch((error): StationSearchResult => ({
        kind: "failed",
        message: searchFailureMessage(error),
      }))
      .then((next) => {
        if (!cancelled) setResult(next);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  return trimmed ? result : null;
}
