import type { RouteSegment } from "@/lib/domain/route";
import { OverviewStat } from "@/components/result/OverviewStat";

interface RouteBoardingStatProps {
  trainSegmentsPromise: Promise<RouteSegment[]>;
}

export async function RouteBoardingStat({ trainSegmentsPromise }: RouteBoardingStatProps) {
  const trainSegments = await trainSegmentsPromise;
  const boardingSegment = trainSegments.find((s) => s.boardingPosition);
  const firstBoarding = boardingSegment?.boardingPosition;
  const boardingStation =
    trainSegments.length > 1 && boardingSegment ? `${boardingSegment.from}から・` : "";

  return (
    <OverviewStat
      icon="car"
      label="乗車位置"
      primary={firstBoarding ? `${firstBoarding.carNumber}号車` : "確認できません"}
      secondary={firstBoarding ? `${boardingStation}${firstBoarding.doorPosition}` : undefined}
    />
  );
}
