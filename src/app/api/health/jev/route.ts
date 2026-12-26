import { NextResponse } from "next/server";
import { isAdminUser } from "@/lib/auth/admin";
import { memberApi } from "@/lib/auth/member-api";
import { getSessionUser } from "@/lib/auth/session";
import { checkJevHealth } from "@/lib/integrations/jev/JevClient";

/** 呼ぶたびに外部の JEV へ問い合わせるため、管理者だけが使える。 */
export const GET = memberApi(async () => {
  if (!isAdminUser(await getSessionUser())) {
    return NextResponse.json({ error: "権限がありません" }, { status: 403 });
  }

  const result = await checkJevHealth();

  if (!result.ok) {
    const statusCode = result.reason === "missing_key" ? 503 : 502;
    return NextResponse.json(
      { ok: false, reason: result.reason },
      { status: statusCode }
    );
  }

  return NextResponse.json({ ok: true });
});
