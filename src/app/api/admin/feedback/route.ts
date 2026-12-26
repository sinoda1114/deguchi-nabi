import { NextRequest, NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { getSessionUser } from "@/lib/auth/session";
import { isAdminUser } from "@/lib/auth/admin";
import { listFeedback } from "@/lib/store/feedback-repository";
import type { FeedbackStatus } from "@/lib/domain/feedback";

export const GET = memberApi(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!isAdminUser(user)) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  const status = req.nextUrl.searchParams.get("status") as FeedbackStatus | null;
  return NextResponse.json({ feedback: await listFeedback(status ?? undefined) });
});
