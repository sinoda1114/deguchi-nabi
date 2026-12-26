import type { RouteMode, RouteSegment } from "@/lib/domain/route";
import type { FacilitiesSearchResult } from "@/lib/services/route-search";
import { computeConfidenceSummary } from "@/lib/services/route-search";
import { ConfidenceSummary } from "@/components/result/ConfidenceSummary";

interface ConfidenceSummarySectionProps {
  trainSegmentsPromise: Promise<RouteSegment[]>;
  facilitiesPromise: Promise<FacilitiesSearchResult>;
  mode: RouteMode;
}

export async function ConfidenceSummarySection({
  trainSegmentsPromise,
  facilitiesPromise,
  mode,
}: ConfidenceSummarySectionProps) {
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

  const summary = computeConfidenceSummary(trainSegments, facilitiesResult.result, mode);

  return (
    <div className="stream-reveal">
      <ConfidenceSummary summary={summary} />
    </div>
  );
}
