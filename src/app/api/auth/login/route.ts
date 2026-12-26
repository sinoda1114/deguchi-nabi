import { NextRequest, NextResponse } from "next/server";
import { verifyUser } from "@/lib/store/user-repository";
import { createSession } from "@/lib/auth/session";
import { CROSS_SITE_MESSAGE, isCrossSiteRequest } from "@/lib/auth/same-origin";
import { normalizeEmail } from "@/lib/auth/email";
import {
  AUTH_RATE_LIMITED_MESSAGE,
  checkLoginRateLimit,
  extractClientIp,
} from "@/lib/rate-limit/ip-rate-limit";

const LOGIN_UNAVAILABLE_MESSAGE =
  "現在、ログインを利用できません。しばらく待ってから再度お試しください。";

export async function POST(req: NextRequest) {
  if (isCrossSiteRequest(req.headers)) {
    return NextResponse.json({ error: CROSS_SITE_MESSAGE }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const email = normalizeEmail(body?.email);
  const password = typeof body?.password === "string" ? body.password : "";

  const rateLimitResult = await checkLoginRateLimit(extractClientIp(req.headers));
  if (rateLimitResult.kind === "limited") {
    return NextResponse.json(
      { error: AUTH_RATE_LIMITED_MESSAGE },
      { status: 429, headers: { "Retry-After": String(rateLimitResult.retryAfterSeconds) } }
    );
  }
  if (rateLimitResult.kind === "unavailable") {
    return NextResponse.json({ error: LOGIN_UNAVAILABLE_MESSAGE }, { status: 503 });
  }

  try {
    const user = await verifyUser(email, password);
    if (!user) {
      return NextResponse.json(
        { error: "メールアドレスまたはパスワードが正しくありません" },
        { status: 401 }
      );
    }

    await createSession(user.userId);
    return NextResponse.json({ user });
  } catch (error) {
    console.error("[auth/login] ログインに失敗:", error);
    return NextResponse.json({ error: LOGIN_UNAVAILABLE_MESSAGE }, { status: 503 });
  }
}
