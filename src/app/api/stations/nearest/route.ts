import { NextRequest, NextResponse } from "next/server";
import { stationProvider } from "@/lib/integrations";
import { lookupUnavailableOrThrow } from "@/lib/integrations/lookup-unavailable-error";
import { parseCoordinatesParam } from "@/lib/services/place-resolution";

export async function GET(req: NextRequest) {
  const coordinates = parseCoordinatesParam(
    req.nextUrl.searchParams.get("lat"),
    req.nextUrl.searchParams.get("lng")
  );
  if (!coordinates) {
    return NextResponse.json({ error: "lat/lng が不正です" }, { status: 400 });
  }

  try {
    const stations = await stationProvider.nearestStations(coordinates.lat, coordinates.lng, 5);
    return NextResponse.json({ stations });
  } catch (error) {
    const { status, error: message } = lookupUnavailableOrThrow(error);
    return NextResponse.json({ error: message }, { status });
  }
}
