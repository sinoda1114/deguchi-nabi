import { NextRequest, NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { getSessionUser } from "@/lib/auth/session";
import {
  addFavoriteDestination,
  listFavoriteDestinations,
} from "@/lib/store/favorite-destination-repository";
import { parseSearchCandidate, toFavoriteDestinationInput } from "@/lib/services/place-resolution";

export const GET = memberApi(async () => {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  return NextResponse.json({ favoriteDestinations: await listFavoriteDestinations(user.userId) });
});

export const POST = memberApi(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const candidate = parseSearchCandidate(body?.candidate);
  if (!candidate) {
    return NextResponse.json({ error: "保存に必要な情報が不足しています" }, { status: 400 });
  }

  const result = await addFavoriteDestination(user.userId, toFavoriteDestinationInput(candidate));
  if (!result.ok) {
    return NextResponse.json(
      { error: "登録できる目的地の上限に達しています" },
      { status: 409 }
    );
  }
  return NextResponse.json({ favoriteDestination: result.favoriteDestination });
});
