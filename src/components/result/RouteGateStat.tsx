import type { FacilitiesSearchResult } from "@/lib/services/route-search";
import { OverviewStat } from "@/components/result/OverviewStat";
import { NOT_CONFIRMED, ticketGateField } from "@/components/result/overview-field";

interface RouteGateStatProps {
  facilitiesPromise: Promise<FacilitiesSearchResult>;
}

export async function RouteGateStat({ facilitiesPromise }: RouteGateStatProps) {
  const facilitiesResult = await facilitiesPromise;
  const field = facilitiesResult.ok
    ? ticketGateField(facilitiesResult.result.arrivalGuide)
    : { primary: NOT_CONFIRMED };

  return <OverviewStat icon="gate" label="利用改札" primary={field.primary} secondary={field.secondary} />;
}
