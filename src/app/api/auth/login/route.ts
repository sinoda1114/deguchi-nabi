import { NextRequest, NextResponse } from "next/server";
import { verifyUser } from "@/lib/store/user-repository";
import { createSession } from "@/lib/auth/session";
import { normalizeEmail } from "@/lib/auth/email";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const email = normalizeEmail(body?.email);
  const password = typeof body?.password === "string" ? body.password : "";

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
    return NextResponse.json(
      { error: "現在、ログインを利用できません。しばらく待ってから再度お試しください。" },
      { status: 503 }
    );
  }
}
