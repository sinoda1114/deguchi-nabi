import { NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { destroySession } from "@/lib/auth/session";

export const POST = memberApi(async () => {
  await destroySession();
  return NextResponse.json({ ok: true });
});
