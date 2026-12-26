"use client";

import { useEffect, useState } from "react";
import { apiFetch, failureMessage } from "@/lib/api-client";
import type { Station } from "@/lib/domain/station";
import { useDebouncedValue } from "./useDebouncedValue";

export const SEARCH_FAILED_MESSAGE =
  "検索に失敗しました。通信状況を確認して、もう一度お試しください。";

export type StationSearchResult =
  | { kind: "found"; stations: Station[] }
  | { kind: "empty" }
  | { kind: "failed"; message: string };

/** 駅名で駅を探す。query が空の間は探さず null を返す。 */
export function useStationSearch(query: string): StationSearchResult | null {
  const trimmed = query.trim();
  const debounced = useDebouncedValue(trimmed, 250);
  const [latest, setLatest] = useState<{ query: string; result: StationSearchResult } | null>(null);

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
        message: failureMessage(error, SEARCH_FAILED_MESSAGE),
      }))
      .then((result) => {
        if (!cancelled) setLatest({ query: debounced, result });
      });
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  // 入力を変えた後に、前の検索の候補を選べないようにする。
  return trimmed && latest?.query === trimmed ? latest.result : null;
}
