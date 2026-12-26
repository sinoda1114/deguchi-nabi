import { NextRequest, NextResponse } from "next/server";
import { memberApi } from "@/lib/auth/member-api";
import { getSessionUser } from "@/lib/auth/session";
import { createFeedback } from "@/lib/store/feedback-repository";
import {
  FEEDBACK_COMMENT_MAX_LENGTH,
  FEEDBACK_TEXT_MAX_LENGTH,
  type FeedbackCategory,
} from "@/lib/domain/feedback";
import { ROUTE_GUIDE_ID_MAX_LENGTH } from "@/lib/services/route-search-query";

const VALID_CATEGORIES: FeedbackCategory[] = [
  "wrong_car",
  "wrong_gate",
  "wrong_exit",
  "wrong_facility",
  "passage_blocked",
  "better_route",
  "other",
];

export const POST = memberApi(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const routeGuideId = typeof body?.routeGuideId === "string" ? body.routeGuideId : "";
  const category = VALID_CATEGORIES.includes(body?.category) ? body.category : null;
  const targetEntity = typeof body?.targetEntity === "string" ? body.targetEntity : "";

  if (!routeGuideId || !category || !targetEntity) {
    return NextResponse.json({ error: "報告に必要な情報が不足しています" }, { status: 400 });
  }

  const isTooLong = (value: unknown, maxLength: number) =>
    typeof value === "string" && value.length > maxLength;
  if (
    isTooLong(routeGuideId, ROUTE_GUIDE_ID_MAX_LENGTH) ||
    [targetEntity, body.reportedValue, body.suggestedValue].some((value) =>
      isTooLong(value, FEEDBACK_TEXT_MAX_LENGTH)
    ) ||
    isTooLong(body.comment, FEEDBACK_COMMENT_MAX_LENGTH)
  ) {
    return NextResponse.json(
      {
        error: `コメントは${FEEDBACK_COMMENT_MAX_LENGTH}文字、ほかの欄は${FEEDBACK_TEXT_MAX_LENGTH}文字以内で入力してください`,
      },
      { status: 400 }
    );
  }

  const feedback = await createFeedback({
    userId: user.userId,
    routeGuideId,
    category,
    targetEntity,
    reportedValue: typeof body?.reportedValue === "string" ? body.reportedValue : null,
    suggestedValue: typeof body?.suggestedValue === "string" ? body.suggestedValue : null,
    comment: typeof body?.comment === "string" ? body.comment : null,
  });

  if (!feedback) {
    return NextResponse.json({ error: "送れる報告の上限に達しています" }, { status: 409 });
  }
  return NextResponse.json({ feedback });
});
