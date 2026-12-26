import { NextRequest, NextResponse } from "next/server";
import { createUser } from "@/lib/store/user-repository";
import { createSession } from "@/lib/auth/session";
import { CROSS_SITE_MESSAGE, isCrossSiteRequest } from "@/lib/auth/same-origin";
import { isValidEmail, normalizeEmail } from "@/lib/auth/email";
import {
  AUTH_RATE_LIMITED_MESSAGE,
  checkRegisterRateLimit,
  extractClientIp,
} from "@/lib/rate-limit/ip-rate-limit";

const REGISTER_UNAVAILABLE_MESSAGE =
  "現在、会員登録を利用できません。しばらく待ってから再度お試しください。";

export async function POST(req: NextRequest) {
  if (isCrossSiteRequest(req.headers)) {
    return NextResponse.json({ error: CROSS_SITE_MESSAGE }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const email = normalizeEmail(body?.email);
  const password = typeof body?.password === "string" ? body.password : "";

  if (!isValidEmail(email)) {
    return NextResponse.json({ error: "有効なメールアドレスを入力してください" }, { status: 400 });
  }
  if (password.length < 8) {
    return NextResponse.json({ error: "パスワードは8文字以上で入力してください" }, { status: 400 });
  }

  const rateLimitResult = await checkRegisterRateLimit(extractClientIp(req.headers));
  if (rateLimitResult.kind === "limited") {
    return NextResponse.json(
      { error: AUTH_RATE_LIMITED_MESSAGE },
      { status: 429, headers: { "Retry-After": String(rateLimitResult.retryAfterSeconds) } }
    );
  }
  if (rateLimitResult.kind === "unavailable") {
    return NextResponse.json({ error: REGISTER_UNAVAILABLE_MESSAGE }, { status: 503 });
  }

  try {
    const user = await createUser(email, password);
    if (!user) {
      return NextResponse.json(
        { error: "既にこのメールアドレスは登録されています" },
        { status: 409 }
      );
    }
    await createSession(user.userId);
    return NextResponse.json({ user });
  } catch (error) {
    console.error("[auth/register] 会員登録に失敗:", error);
    return NextResponse.json({ error: REGISTER_UNAVAILABLE_MESSAGE }, { status: 503 });
  }
}
