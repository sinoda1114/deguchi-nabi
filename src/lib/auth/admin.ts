import type { User } from "@/lib/domain/user";

/**
 * 管理画面アクセス可否。MVP では環境変数の許可リストで権限分離する
 * (16.3 セキュリティ要件: 管理画面は権限分離する)。
 *
 * メールアドレスは所有を確認していないため、許可リストに使わない。先に登録した
 * 他人が管理者になれてしまう。userId は登録時にサーバーが発行するので先取りできない。
 */
export function isAdminUser(user: User | null): boolean {
  if (!user) return false;
  return (process.env.ADMIN_USER_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(user.userId);
}
