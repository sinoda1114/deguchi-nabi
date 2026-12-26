import type { RouteSegment } from "@/lib/domain/route";
import type { FacilitiesSearchResult } from "@/lib/services/route-search";
import type { MapsDestinationTarget } from "@/lib/services/google-maps-url";
import { RouteDiagram } from "@/components/diagram/RouteDiagram";
import { GoogleMapsDestinationLink } from "@/components/result/GoogleMapsDestinationLink";

interface RouteDiagramSectionProps {
  trainSegmentsPromise: Promise<RouteSegment[]>;
  facilitiesPromise: Promise<FacilitiesSearchResult>;
  destination: MapsDestinationTarget | null;
}

export async function RouteDiagramSection({
  trainSegmentsPromise,
  facilitiesPromise,
  destination,
}: RouteDiagramSectionProps) {
  const [trainSegments, facilitiesResult] = await Promise.all([
    trainSegmentsPromise,
    facilitiesPromise,
  ]);

  if (!facilitiesResult.ok) {
    return (
      <p className="stream-reveal rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] p-4 text-sm font-semibold text-[var(--foreground-muted)]">
        {facilitiesResult.reason}
      </p>
    );
  }

  const segments: RouteSegment[] = [
    ...trainSegments,
    facilitiesResult.result.transferSegment,
    facilitiesResult.result.exitSegment,
  ];

  const exitMapsLink = destination ? (
    <GoogleMapsDestinationLink
      destination={destination}
      className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--accent)] underline"
    />
  ) : null;

  return (
    <div className="stream-reveal">
      <RouteDiagram segments={segments} exitMapsLink={exitMapsLink} />
    </div>
  );
}
