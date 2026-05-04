import type { ProgressStatus } from "@/lib/physio-api";

const STATUS_CONFIG: Record<
  ProgressStatus,
  { label: string; bg: string; text: string; dot: string }
> = {
  on_track: {
    label: "On track",
    bg: "bg-emerald-100 dark:bg-emerald-900/40",
    text: "text-emerald-800 dark:text-emerald-300",
    dot: "bg-emerald-500",
  },
  ahead: {
    label: "Ahead",
    bg: "bg-blue-100 dark:bg-blue-900/40",
    text: "text-blue-800 dark:text-blue-300",
    dot: "bg-blue-500",
  },
  behind: {
    label: "Behind",
    bg: "bg-amber-100 dark:bg-amber-900/40",
    text: "text-amber-800 dark:text-amber-300",
    dot: "bg-amber-500",
  },
  plateau: {
    label: "Plateau",
    bg: "bg-orange-100 dark:bg-orange-900/40",
    text: "text-orange-800 dark:text-orange-300",
    dot: "bg-orange-500",
  },
  deteriorating: {
    label: "Deteriorating",
    bg: "bg-red-100 dark:bg-red-900/40",
    text: "text-red-800 dark:text-red-300",
    dot: "bg-red-500",
  },
};

export interface ProgressStatusBadgeProps {
  status: ProgressStatus;
  size?: "sm" | "md";
  className?: string;
}

export function ProgressStatusBadge({
  status,
  size = "sm",
  className = "",
}: ProgressStatusBadgeProps) {
  const cfg = STATUS_CONFIG[status];
  if (!cfg) return null;

  const sizeClasses =
    size === "md"
      ? "px-2.5 py-1 text-xs"
      : "px-2 py-0.5 text-[11px]";

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full font-medium ${cfg.bg} ${cfg.text} ${sizeClasses} ${className}`}
      data-testid={`progress-badge-${status}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${cfg.dot}`} />
      {cfg.label}
    </span>
  );
}
