import { redirect } from "next/navigation";
import { getMember } from "@/lib/auth/member";
import { stationProvider } from "@/lib/integrations";
import { AppHeader } from "@/components/layout/AppHeader";
import { MemberUnavailableScreen } from "@/components/layout/MemberUnavailableScreen";
import { HomeStationForm } from "@/components/settings/HomeStationForm";
import { LogoutButton } from "@/components/auth/LogoutButton";

export default async function SettingsPage() {
  const member = await getMember();
  if (member.kind === "unavailable") return <MemberUnavailableScreen />;
  if (member.kind === "signed_out") redirect("/login");
  const { user } = member;

  const homeStation = user.homeStationId
    ? await stationProvider.getStation(user.homeStationId)
    : null;

  return (
    <div className="flex flex-1 flex-col">
      <AppHeader user={user} />
      <main className="mx-auto w-full max-w-md flex-1 px-4 py-8">
        <h1 className="mb-1 text-lg font-black">アカウント設定</h1>
        <p className="text-sm text-[var(--foreground-muted)]">{user.email}</p>
        <p className="mb-6 text-xs break-all text-[var(--foreground-muted)]">
          会員ID: {user.userId}
        </p>

        <section className="mb-8">
          <h2 className="mb-2 text-xs font-bold text-[var(--foreground-muted)]">最寄り駅</h2>
          <HomeStationForm currentStation={homeStation} redirectTo="/settings" />
        </section>

        <LogoutButton />
      </main>
    </div>
  );
}
