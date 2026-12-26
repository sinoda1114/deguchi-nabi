import { Suspense } from "react";
import type { RouteSegment } from "@/lib/domain/route";
import type { FacilitiesSearchResult } from "@/lib/services/route-search";
import type { MapsDestinationTarget } from "@/lib/services/google-maps-url";
import { FacilityIcon } from "@/components/diagram/FacilityIcon";
import { RouteBoardingStat } from "@/components/result/RouteBoardingStat";
import { RouteBoardingStatSkeleton } from "@/components/result/RouteBoardingStatSkeleton";
import { RouteGateStat } from "@/components/result/RouteGateStat";
import { RouteGateStatSkeleton } from "@/components/result/RouteGateStatSkeleton";
import { RouteExitStat } from "@/components/result/RouteExitStat";
import { RouteExitStatSkeleton } from "@/components/result/RouteExitStatSkeleton";
import { RouteMapsLink } from "@/components/result/RouteMapsLink";

interface RouteOverviewContentProps {
  trainSegmentsPromise: Promise<RouteSegment[]>;
  facilitiesPromise: Promise<FacilitiesSearchResult>;
  transferCount: number;
  destination: MapsDestinationTarget | null;
}

export function RouteOverviewContent({
  trainSegmentsPromise,
  facilitiesPromise,
  transferCount,
  destination,
}: RouteOverviewContentProps) {
  return (
    <div className="mt-4 grid grid-cols-3 gap-2">
      <Suspense fallback={<RouteBoardingStatSkeleton />}>
        <RouteBoardingStat trainSegmentsPromise={trainSegmentsPromise} />
      </Suspense>
      <Suspense fallback={<RouteGateStatSkeleton />}>
        <RouteGateStat facilitiesPromise={facilitiesPromise} />
      </Suspense>
      <Suspense fallback={<RouteExitStatSkeleton />}>
        <RouteExitStat facilitiesPromise={facilitiesPromise} />
      </Suspense>
      <div className="col-span-3 flex items-center gap-1.5 text-sm font-semibold">
        <FacilityIcon type="passage" className="h-4 w-4" />
        乗換{transferCount}回
      </div>
      <Suspense fallback={null}>
        <RouteMapsLink
          facilitiesPromise={facilitiesPromise}
          destination={destination}
        />
      </Suspense>
    </div>
  );
}
