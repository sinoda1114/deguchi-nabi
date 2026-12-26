import Link from "next/link";
import { AppHeader } from "./AppHeader";

export function MemberUnavailableScreen() {
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader user={null} memberUnavailable />
      <main className="mx-auto w-full max-w-md flex-1 px-4 py-8">
        <Link href="/" className="text-sm font-bold text-[var(--accent)]">
          検索へ戻る
        </Link>
      </main>
    </div>
  );
}
