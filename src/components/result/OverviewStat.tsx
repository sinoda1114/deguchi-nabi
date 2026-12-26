import { FacilityIcon } from "@/components/diagram/FacilityIcon";

interface OverviewStatProps {
  icon: "car" | "gate" | "exit";
  label: string;
  primary: string;
  secondary?: string;
}

export function OverviewStat({ icon, label, primary, secondary }: OverviewStatProps) {
  return (
    <div className="stream-reveal rounded-[var(--radius-card)] bg-black/10 p-3">
      <div className="flex items-center gap-1 opacity-85">
        <FacilityIcon type={icon} className="h-3.5 w-3.5" />
        <span className="text-[0.65rem] font-bold">{label}</span>
      </div>
      <p className="mt-1 text-lg font-black leading-tight">{primary}</p>
      {secondary ? <p className="mt-0.5 text-xs opacity-80">{secondary}</p> : null}
    </div>
  );
}
