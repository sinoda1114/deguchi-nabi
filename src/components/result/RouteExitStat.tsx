import type { FacilitiesSearchResult } from "@/lib/services/route-search";
import { OverviewStat } from "@/components/result/OverviewStat";
import { NOT_CONFIRMED, streetExitField } from "@/components/result/overview-field";

interface RouteExitStatProps {
  facilitiesPromise: Promise<FacilitiesSearchResult>;
}

export async function RouteExitStat({ facilitiesPromise }: RouteExitStatProps) {
  const facilitiesResult = await facilitiesPromise;
  const field = facilitiesResult.ok
    ? streetExitField(facilitiesResult.result.arrivalGuide)
    : { primary: NOT_CONFIRMED };

  return <OverviewStat icon="exit" label="利用出口" primary={field.primary} secondary={field.secondary} />;
}
