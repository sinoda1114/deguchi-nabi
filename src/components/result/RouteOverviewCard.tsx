import type { ReactNode } from "react";
import { ROUTE_MODE_LABEL, type RouteMode } from "@/lib/domain/route";
import { SaveRouteButton } from "./SaveRouteButton";

interface RouteOverviewCardProps {
  mode: RouteMode;
  routeId: string;
  originName: string;
  destinationName: string;
  originStationId: string;
  destinationStationId: string;
  canSave: boolean;
  estimatedDurationMinutes: number | null;
  /**
   * 乗車+徒歩の合計目安行。直線×道なり係数の概算なので、呼び出し側が
   * 「目安」と起点(出口/改札/駅代表)を明記したノードを渡す。施設解決待ちは
   * Suspense で包む。目的地座標が無いときは null。
   */
  walkingLineNode: ReactNode;
  overviewContentNode: ReactNode;
}

export function RouteOverviewCard({
  mode,
  routeId,
  originName,
  destinationName,
  originStationId,
  destinationStationId,
  canSave,
  estimatedDurationMinutes,
  walkingLineNode,
  overviewContentNode,
}: RouteOverviewCardProps) {
  return (
    <div className="rounded-[var(--radius-card)] bg-[var(--accent)] p-5 text-[var(--accent-foreground)]">
      <div className="flex items-start justify-between gap-2">
        <span className="inline-block shrink-0 rounded-[var(--radius-pill)] bg-black/10 px-2.5 py-1 text-xs font-bold">
          {ROUTE_MODE_LABEL[mode]}モード
        </span>
        {canSave ? (
          <SaveRouteButton
            routeGuideId={routeId}
            label={`${originName} → ${destinationName}`}
            originStationId={originStationId}
            destinationStationId={destinationStationId}
            mode={mode}
          />
        ) : null}
      </div>
      {overviewContentNode}
      <p className="mt-4 text-sm font-semibold opacity-90">
        {originName} → {destinationName}
        {" ・ "}
        {estimatedDurationMinutes != null ? `約${estimatedDurationMinutes}分` : "確認できません"}
      </p>
      {walkingLineNode}
    </div>
  );
}
