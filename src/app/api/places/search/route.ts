import { NextRequest, NextResponse } from "next/server";
import { placeProvider, stationProvider } from "@/lib/integrations";
import { parseCoordinatesParam, searchDestinationCandidates } from "@/lib/services/place-resolution";
import {
  checkPlacesSearchRateLimit,
  extractClientIp,
  PLACES_SEARCH_UNAVAILABLE_MESSAGE,
  RATE_LIMITED_MESSAGE,
} from "@/lib/rate-limit/ip-rate-limit";

export async function GET(req: NextRequest) {
  const query = req.nextUrl.searchParams.get("q") ?? "";
  if (!query.trim()) return NextResponse.json({ candidates: [] });

  const rateLimitResult = await checkPlacesSearchRateLimit(extractClientIp(req.headers));
  if (rateLimitResult.kind === "limited") {
    return NextResponse.json(
      { error: RATE_LIMITED_MESSAGE },
      { status: 429, headers: { "Retry-After": String(rateLimitResult.retryAfterSeconds) } }
    );
  }
  if (rateLimitResult.kind === "unavailable") {
    return NextResponse.json({ error: PLACES_SEARCH_UNAVAILABLE_MESSAGE }, { status: 503 });
  }

  const near = parseCoordinatesParam(
    req.nextUrl.searchParams.get("lat"),
    req.nextUrl.searchParams.get("lng")
  );
  const result = await searchDestinationCandidates(
    query,
    { stationProvider, placeProvider },
    near
  );
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ candidates: result.candidates, notice: result.notice });
}
