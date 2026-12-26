import { NextRequest, NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { destroySession } from "@/lib/auth/session";
import { CROSS_SITE_MESSAGE, isCrossSiteRequest } from "@/lib/auth/same-origin";

export const POST = memberApi(async (req: NextRequest) => {
  if (isCrossSiteRequest(req.headers)) {
    return NextResponse.json({ error: CROSS_SITE_MESSAGE }, { status: 403 });
  }

  await destroySession();
  return NextResponse.json({ ok: true });
});
