import { NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { getSessionUser } from "@/lib/auth/session";
import { removeFavoriteDestination } from "@/lib/store/favorite-destination-repository";

export const DELETE = memberApi(async (
  _req: Request,
  { params }: { params: Promise<{ favoriteDestinationId: string }> }
) => {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  const { favoriteDestinationId } = await params;
  await removeFavoriteDestination(user.userId, favoriteDestinationId);
  return NextResponse.json({ ok: true });
});
