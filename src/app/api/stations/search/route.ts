import { NextRequest, NextResponse } from "next/server";
import { stationProvider } from "@/lib/integrations";
import { lookupUnavailableOrThrow } from "@/lib/integrations/lookup-unavailable-error";

export async function GET(req: NextRequest) {
  const query = req.nextUrl.searchParams.get("q") ?? "";
  try {
    const stations = await stationProvider.searchStations(query);
    return NextResponse.json({ stations });
  } catch (error) {
    const { status, error: message } = lookupUnavailableOrThrow(error);
    return NextResponse.json({ error: message }, { status });
  }
}
