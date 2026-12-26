import { NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { getSessionUser } from "@/lib/auth/session";
import { removeHistoryEntry } from "@/lib/store/history-repository";

export const DELETE = memberApi(async (
  _req: Request,
  { params }: { params: Promise<{ historyId: string }> }
) => {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  const { historyId } = await params;
  await removeHistoryEntry(user.userId, historyId);
  return NextResponse.json({ ok: true });
});
