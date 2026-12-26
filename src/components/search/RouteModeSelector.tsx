"use client";

import { buttonVariants } from "@heroui/react";
import { ROUTE_MODE_LABEL, type RouteMode } from "@/lib/domain/route";
import { SearchPictogram, type SearchPictogramType } from "./SearchPictogram";

const MODES: RouteMode[] = ["fastest", "easy", "accessible"];

const MODE_DESCRIPTION: Record<RouteMode, string> = {
  fastest: "到着時間を優先",
  easy: "乗換・改札・出口が分かりやすい導線を優先",
  accessible: "現在は案内できません",
};

const MODE_ICON: Record<RouteMode, SearchPictogramType> = {
  fastest: "fastest",
  easy: "easy",
  accessible: "accessible",
};

interface RouteModeSelectorProps {
  value: RouteMode;
  onChange: (mode: RouteMode) => void;
}

export function RouteModeSelector({ value, onChange }: RouteModeSelectorProps) {
  return (
    <>
      <div role="radiogroup" aria-label="ルートモード" className="grid grid-cols-3 gap-2">
        {MODES.map((mode) => {
          const selected = value === mode;
          return (
            <label
              key={mode}
              className={buttonVariants({
                variant: selected ? "primary" : "secondary",
                fullWidth: true,
                className:
                  "relative h-full min-w-0 cursor-pointer flex-col items-center justify-start gap-0.5 py-2.5 text-center whitespace-normal has-focus-visible:ring-2 has-focus-visible:ring-[var(--accent)] has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-[var(--background)]",
              })}
            >
              <input
                type="radio"
                name="route-mode"
                value={mode}
                checked={selected}
                onChange={() => onChange(mode)}
                className="sr-only"
              />
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-current/10">
                <SearchPictogram type={MODE_ICON[mode]} className="h-4 w-4" />
              </span>
              <span className="text-sm font-bold">{ROUTE_MODE_LABEL[mode]}</span>
              <span className="text-[11px] leading-tight font-normal opacity-80">
                {MODE_DESCRIPTION[mode]}
              </span>
            </label>
          );
        })}
      </div>
      <div role="status">
        {value === "accessible" ? (
          <p className="mt-2 text-xs text-[var(--foreground-muted)]">
            段差やエレベーターの有無を確かめられる情報がないため、バリアフリー経路は案内できません。段差のない経路は、外部サイトの
            <a
              href="https://www.ecomo-rakuraku.jp/ja"
              target="_blank"
              rel="noopener noreferrer"
              className="font-bold text-[var(--accent)] underline"
            >
              らくらくおでかけネット
            </a>
            で検索できます。
          </p>
        ) : null}
      </div>
    </>
  );
}
