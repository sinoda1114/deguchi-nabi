"use client";

import { useState } from "react";
import { Button } from "@heroui/react";
import { apiFetch } from "@/lib/api-client";
import { splitForDisclosure } from "@/lib/services/progressive-disclosure";
import { SearchPictogram } from "./SearchPictogram";
import { StationSearchInput } from "./StationSearchInput";
import type { Station } from "@/lib/domain/station";
import type { User } from "@/lib/domain/user";
import {
  buildHomeStationOriginChoice,
  buildStationOriginChoice,
  resolveOriginInputValue,
  type OriginChoice,
} from "@/lib/services/origin-choice";

interface OriginFieldProps {
  user: User | null;
  homeStation: Station | null;
  value: OriginChoice | null;
  onChange: (choice: OriginChoice | null) => void;
  /**
   * 未ログイン時のデフォルト出発駅(この端末にlocalStorage保存)。ログイン時のhomeStationと
   * 実質的に同じ役割を果たす。SearchForm側で一元管理し、propsとして受け取る。
   */
  localDefaultStation: Station | null;
  onSetLocalDefaultStation: (station: Station) => void;
}

// 周辺駅候補は距離順(近い順)で返る(AiStationAdapter.nearestStations参照)。
// ヒックの法則(選択肢が多いほど意思決定が遅くなる)を踏まえ、最有力の先頭2件だけを自動露出し、
// 残りは「もっと見る」で展開する progressive disclosure にする。
const NEARBY_PRIMARY_COUNT = 2;

export function OriginField({
  user,
  homeStation,
  value,
  onChange,
  localDefaultStation,
  onSetLocalDefaultStation,
}: OriginFieldProps) {
  const [manualQuery, setManualQuery] = useState("");
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [nearby, setNearby] = useState<Station[]>([]);
  const [showAllNearby, setShowAllNearby] = useState(false);

  // ログイン中はサーバーに登録された最寄り駅、未ログイン中はこの端末に保存した
  // デフォルト駅を、実質的に同じ役割(出発地のワンタップ選択肢)として扱う。
  const effectiveHomeStation = user ? homeStation : localDefaultStation;

  async function handleUseCurrentLocation() {
    setLocationError(null);
    setLocating(true);
    setShowAllNearby(false);
    if (!("geolocation" in navigator)) {
      setLocationError("この端末では現在地を取得できません");
      setLocating(false);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const res = await apiFetch<{ stations: Station[] }>(
            `/api/stations/nearest?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}`
          );
          setNearby(res.stations);
          if (res.stations.length === 0) setLocationError("近くに駅が見つかりません");
        } catch {
          setLocationError("最寄り駅の取得に失敗しました");
        } finally {
          setLocating(false);
        }
      },
      () => {
        setLocationError("現在地の利用が許可されませんでした");
        setLocating(false);
      }
    );
  }

  const { primary: primaryNearby, more: moreNearby } = splitForDisclosure(
    nearby,
    NEARBY_PRIMARY_COUNT
  );
  const visibleNearby = showAllNearby ? nearby : primaryNearby;

  return (
    <div>
      <label className="mb-1 flex items-center gap-1 text-xs font-bold text-[var(--foreground-muted)]">
        <SearchPictogram type="origin" className="h-3.5 w-3.5" />
        出発地
      </label>
      <div className="flex flex-wrap gap-2">
        {effectiveHomeStation ? (
          <Button
            size="sm"
            variant={
              value?.type === "home_station" ||
              (value?.type === "station" && value.stationId === effectiveHomeStation.stationId)
                ? "primary"
                : "secondary"
            }
            onPress={() => onChange(buildHomeStationOriginChoice(user, effectiveHomeStation))}
          >
            {effectiveHomeStation.stationName}({user ? "登録駅" : "出発地"})
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="secondary"
          isPending={locating}
          onPress={handleUseCurrentLocation}
        >
          <SearchPictogram type="current-location" className="h-3.5 w-3.5" />
          {locating ? "取得中…" : "現在地を使用"}
        </Button>
      </div>

      {locationError ? (
        <p className="mt-1 text-xs text-[var(--danger)]">{locationError}</p>
      ) : null}

      {nearby.length > 0 ? (
        <>
          <div className="mt-2 flex flex-wrap gap-2">
            {visibleNearby.map((station) => (
              <div key={station.stationId} className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant={
                    value?.type === "station" && value.stationId === station.stationId
                      ? "primary"
                      : "secondary"
                  }
                  onPress={() => onChange(buildStationOriginChoice(station))}
                >
                  {station.stationName}
                </Button>
                {user ? null : (
                  <DefaultOriginButton
                    isDefault={localDefaultStation?.stationId === station.stationId}
                    onPress={() => onSetLocalDefaultStation(station)}
                  />
                )}
              </div>
            ))}
            {!showAllNearby && moreNearby.length > 0 ? (
              <Button
                size="sm"
                variant="secondary"
                aria-expanded={showAllNearby}
                onPress={() => setShowAllNearby(true)}
              >
                もっと見る({moreNearby.length}件)
              </Button>
            ) : null}
          </div>
          <p className="mt-1 text-[10px] text-[var(--foreground-muted)]">
            周辺駅情報:{" "}
            <a
              href="https://express.heartrails.com/api.html"
              target="_blank"
              rel="noopener noreferrer"
              className="underline"
            >
              HeartRails Express
            </a>
          </p>
        </>
      ) : null}

      <div className="mt-2">
        <StationSearchInput
          label="出発駅を検索"
          placeholder="駅名で指定"
          text={resolveOriginInputValue(value, effectiveHomeStation, manualQuery)}
          query={value ? "" : manualQuery}
          onTextChange={(text) => {
            onChange(null);
            setManualQuery(text);
          }}
          onSelect={(station) => onChange(buildStationOriginChoice(station))}
          renderAction={
            user
              ? undefined
              : (station) => (
                  <DefaultOriginButton
                    isDefault={localDefaultStation?.stationId === station.stationId}
                    onPress={() => onSetLocalDefaultStation(station)}
                    className="mr-2"
                  />
                )
          }
        />
      </div>
    </div>
  );
}

function DefaultOriginButton({
  isDefault,
  onPress,
  className = "",
}: {
  isDefault: boolean;
  onPress: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      disabled={isDefault}
      aria-label={isDefault ? "出発地に設定済み" : "この駅を出発地にする"}
      aria-pressed={isDefault}
      className={`shrink-0 p-1 disabled:cursor-default ${className}`}
    >
      <SearchPictogram
        type="favorite"
        filled={isDefault}
        className={`h-4 w-4 ${isDefault ? "text-[var(--accent)]" : "text-[var(--foreground-muted)]"}`}
      />
    </button>
  );
}
