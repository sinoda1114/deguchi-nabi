"use client";

import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@heroui/react";
import { apiFetch, ApiError } from "@/lib/api-client";
import type { Coordinates, Station } from "@/lib/domain/station";
import type { FavoriteDestination, User } from "@/lib/domain/user";
import type { RouteMode } from "@/lib/domain/route";
import { OriginField } from "./OriginField";
import {
  repairStaleOriginChoice,
  buildStationOriginChoice,
  originSearchCoordinates,
  type OriginChoice,
} from "@/lib/services/origin-choice";
import { DestinationField } from "./DestinationField";
import { RouteModeSelector } from "./RouteModeSelector";
import { SwapFieldsButton } from "./SwapFieldsButton";
import type { SearchCandidate } from "@/lib/services/place-resolution";
import { toSearchCandidate } from "@/lib/services/place-resolution";
import { swapOriginAndDestination } from "@/lib/services/swap-origin-destination";
import { loadSearchFormDraft, saveSearchFormDraft } from "@/lib/search-form-persistence";
import {
  listLocalFavoriteDestinations,
  removeLocalFavoriteDestination,
} from "@/lib/services/local-favorite-destinations";
import {
  getLocalDefaultOriginStation,
  setLocalDefaultOriginStation as persistLocalDefaultOriginStation,
} from "@/lib/services/local-default-origin-station";

/**
 * 入れ替えロジック(swapOriginAndDestination)が要求する駅の完全情報フェッチ。
 * 対象駅が見つからない(404等)場合はApiErrorを握りつぶしnullを返す
 * — 呼び出し元はnullを「入れ替え不可」として扱う設計のため。
 */
async function fetchStation(stationId: string): Promise<Station | null> {
  try {
    const res = await apiFetch<{ station: Station }>(
      `/api/stations/${encodeURIComponent(stationId)}`
    );
    return res.station;
  } catch (error) {
    if (error instanceof ApiError) return null;
    throw error;
  }
}

async function fetchNearestStation({ lat, lng }: Coordinates): Promise<Station | null> {
  const res = await apiFetch<{ stations: Station[] }>(
    `/api/stations/nearest?lat=${lat}&lng=${lng}`
  );
  return res.stations[0] ?? null;
}

interface SearchFormProps {
  user: User | null;
  homeStation: Station | null;
  favoriteDestinations?: FavoriteDestination[];
}

export function SearchForm({ user, homeStation, favoriteDestinations = [] }: SearchFormProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [origin, setOrigin] = useState<OriginChoice | null>(
    user && homeStation ? { type: "home_station", label: homeStation.stationName } : null
  );
  const [destination, setDestination] = useState<SearchCandidate | null>(null);
  const [mode, setMode] = useState<RouteMode>("easy");
  const [draftRestored, setDraftRestored] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [swapping, setSwapping] = useState(false);
  const [swapError, setSwapError] = useState<string | null>(null);
  const [localDefaultOriginStation, setLocalDefaultOriginStation] = useState<Station | null>(null);

  // 入れ替えAPIの待機中にユーザーが出発地/目的地を編集した場合、完了時に古い
  // (入れ替え開始時点の)結果で最新の選択を上書きしてしまう競合を防ぐため、
  // 常に最新のorigin/destinationを参照できるrefを保持する。
  const originRef = useRef(origin);
  const destinationRef = useRef(destination);

  useEffect(() => {
    originRef.current = origin;
    destinationRef.current = destination;
  }, [origin, destination]);

  // 下書きはサーバーの描画では読めない。最初の描画で読むとサーバーの HTML と食い違い、
  // 選んだモードの表示だけが戻るため、描画の後に取り込む。
  /* eslint-disable react-hooks/set-state-in-effect -- 外部システム(sessionStorage)との同期 */
  useLayoutEffect(() => {
    const draft = loadSearchFormDraft();
    if (draft?.origin) setOrigin(draft.origin);
    if (draft?.destination) setDestination(draft.destination);
    if (draft) setMode(draft.mode);
    setDraftRestored(true);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    if (!draftRestored) return;
    saveSearchFormDraft({ origin, destination, mode });
  }, [draftRestored, origin, destination, mode]);

  // 未ログイン中のみ、SSRでは取得できないlocalStorage(外部システム)のデフォルト出発駅を
  // ここで取り込む。下書き(draft)も無く出発地が未選択なら、ログイン時のhomeStationと同様に
  // 自動選択する。マウント時とログイン検知時にのみ実行すればよいため依存配列はuserのみ。
  // repairStaleOriginChoiceは、sessionStorageの下書きに残っている壊れた
  // type: "home_station"(未ログイン時は送信不能)も毎回自己修復する
  // (旧バージョンで保存された下書きがそのまま復元され続ける不具合の対策)。
  useEffect(() => {
    if (user) return;
    const defaultStation = getLocalDefaultOriginStation();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部システム(localStorage)との同期
    setLocalDefaultOriginStation(defaultStation);
    setOrigin((current) => repairStaleOriginChoice(current, user, defaultStation));
  }, [user]);

  const originCoordinates = originSearchCoordinates(origin, {
    homeStation: user ? homeStation : null,
    localDefaultStation: localDefaultOriginStation,
  });

  const originStationId = origin?.type === "station" ? origin.stationId : null;
  const originHasOwnCoordinates =
    origin?.type === "station" &&
    typeof origin.latitude === "number" &&
    typeof origin.longitude === "number" &&
    Number.isFinite(origin.latitude) &&
    Number.isFinite(origin.longitude);

  useEffect(() => {
    if (!originStationId || originHasOwnCoordinates) return;
    if (originCoordinates) return;
    let cancelled = false;
    fetchStation(originStationId)
      .then((station) => {
        if (cancelled || !station) return;
        setOrigin((current) => {
          if (current?.type !== "station" || current.stationId !== station.stationId) {
            return current;
          }
          return buildStationOriginChoice(station);
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // originCoordinates は毎レンダー新しいオブジェクトになるので、有無は lat/lng で見る
    // eslint-disable-next-line react-hooks/exhaustive-deps -- originCoordinates の参照ではなく値
  }, [originStationId, originHasOwnCoordinates, originCoordinates?.lat, originCoordinates?.lng]);

  function handleSetLocalDefaultOriginStation(station: Station) {
    if (persistLocalDefaultOriginStation(station)) {
      setLocalDefaultOriginStation(station);
    }
  }

  // 未ログイン中にlocalStorageへ貯めたお気に入りは、ログイン検知時に一度だけ
  // サーバー側へ移行する。成功した項目だけを個別にlocalStorageから取り除くため、
  // 移行に失敗した項目や、移行処理の最中に別画面から追加された項目は消えずに残る。
  const migratedLocalFavoritesRef = useRef(false);
  useEffect(() => {
    if (!user || migratedLocalFavoritesRef.current) return;
    const local = listLocalFavoriteDestinations();
    if (local.length === 0) return;
    migratedLocalFavoritesRef.current = true;
    (async () => {
      for (const favorite of local) {
        try {
          await apiFetch("/api/favorite-destinations", {
            method: "POST",
            body: JSON.stringify({ candidate: toSearchCandidate(favorite) }),
          });
          removeLocalFavoriteDestination(favorite.favoriteDestinationId);
        } catch {
          // 個別の失敗は無視して次へ進める。移行できなかった分はlocalStorageに残す。
        }
      }
      router.refresh();
    })();
  }, [user, router]);

  async function handleSwap() {
    if (!origin || !destination || swapping) return;
    const originAtStart = origin;
    const destinationAtStart = destination;
    setSwapping(true);
    setSwapError(null);
    try {
      const result = await swapOriginAndDestination(
        originAtStart,
        destinationAtStart,
        homeStation,
        { fetchStation, fetchNearestStation }
      );
      if (!result) {
        setSwapError("入れ替えに失敗しました");
        return;
      }
      if (originRef.current !== originAtStart || destinationRef.current !== destinationAtStart) {
        // 待機中に出発地/目的地の選択が変わっていた場合、片方だけ入れ替わる
        // 中途半端な状態を避けるため、古い結果は破棄してユーザーの最新選択を優先する。
        setSwapError("入れ替え中に選択内容が変更されたため中止しました");
        return;
      }
      setOrigin(result.newOrigin);
      setDestination(result.newDestination);
    } catch {
      setSwapError("入れ替えに失敗しました");
    } finally {
      setSwapping(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!origin) {
      setError("出発地を選択してください");
      return;
    }
    if (!destination) {
      setError("目的地を選択してください");
      return;
    }
    setError(null);

    const params = new URLSearchParams();
    params.set("originType", origin.type === "home_station" ? "home_station" : "station");
    if (origin.type === "station") params.set("originStationId", origin.stationId);
    params.set("destinationType", destination.kind === "station" ? "station" : "place");
    params.set(
      "destinationId",
      destination.kind === "station" ? destination.station.stationId : destination.destination.destinationId
    );
    params.set("mode", mode);

    startTransition(() => {
      router.push(`/routes/result?${params.toString()}`);
    });
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <OriginField
        user={user}
        homeStation={homeStation}
        value={origin}
        onChange={setOrigin}
        localDefaultStation={localDefaultOriginStation}
        onSetLocalDefaultStation={handleSetLocalDefaultOriginStation}
      />
      <SwapFieldsButton
        isDisabled={!origin || !destination}
        isPending={swapping}
        onPress={handleSwap}
      />
      {/*
        目的地検索の位置バイアスは選択中の出発地の座標を使う。
        座標がまだ無い(古い下書きなど)ときは付けず、駅情報を引けたら付け直す。
        Google Places は半径 30km の locationBias と 60km の距離フィルタがあるので、
        遠い出発地を選ぶと同名の遠方店舗は候補から外れる。
      */}
      <DestinationField
        user={user}
        favoriteDestinations={favoriteDestinations}
        value={destination}
        onChange={setDestination}
        originCoordinates={originCoordinates}
      />
      {swapError ? <p className="text-sm text-[var(--danger)]">{swapError}</p> : null}
      <div>
        <span className="mb-1 block text-xs font-bold text-[var(--foreground-muted)]">
          ルートモード
        </span>
        <RouteModeSelector value={mode} onChange={setMode} />
      </div>

      {error ? <p className="text-sm text-[var(--danger)]">{error}</p> : null}

      <Button type="submit" fullWidth size="lg" isDisabled={isPending}>
        {isPending ? "検索しています…" : "ルートを検索"}
      </Button>
    </form>
  );
}
