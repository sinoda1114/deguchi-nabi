import { NextRequest, NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { getSessionUser } from "@/lib/auth/session";
import {
  isRouteMode,
  isValidStationId,
  ROUTE_GUIDE_ID_MAX_LENGTH,
} from "@/lib/services/route-search-query";
import { addFavorite, listFavorites } from "@/lib/store/favorite-repository";

// 表示名は「駅名 → 施設名」。施設名を含めても収まる長さにする。
const MAX_LABEL_LENGTH = 300;

export const GET = memberApi(async () => {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  return NextResponse.json({ favorites: await listFavorites(user.userId) });
});

export const POST = memberApi(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const routeGuideId = typeof body?.routeGuideId === "string" ? body.routeGuideId : "";
  const label = typeof body?.label === "string" ? body.label : "";
  const query = body?.query;

  if (
    !routeGuideId ||
    !label ||
    routeGuideId.length > ROUTE_GUIDE_ID_MAX_LENGTH ||
    label.length > MAX_LABEL_LENGTH ||
    !isValidStationId(query?.originStationId) ||
    !isValidStationId(query?.destinationStationId) ||
    !isRouteMode(query?.mode)
  ) {
    return NextResponse.json({ error: "保存に必要な情報が不足しています" }, { status: 400 });
  }

  const result = await addFavorite(user.userId, routeGuideId, label, {
    originStationId: query.originStationId,
    destinationStationId: query.destinationStationId,
    mode: query.mode,
  });
  if (!result.ok) {
    return NextResponse.json({ error: "保存できるルートの上限に達しています" }, { status: 409 });
  }
  return NextResponse.json({ favorite: result.favorite });
});
