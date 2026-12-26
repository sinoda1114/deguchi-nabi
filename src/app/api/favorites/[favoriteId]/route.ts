import { NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { getSessionUser } from "@/lib/auth/session";
import { removeFavorite } from "@/lib/store/favorite-repository";

export const DELETE = memberApi(async (
  _req: Request,
  { params }: { params: Promise<{ favoriteId: string }> }
) => {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  const { favoriteId } = await params;
  await removeFavorite(user.userId, favoriteId);
  return NextResponse.json({ ok: true });
});
