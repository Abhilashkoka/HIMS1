import * as React from "react";
import { RotateCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";

export interface RealtimeOfflineIndicatorProps {
  /**
   * `badge` renders the outline <Badge> treatment used by the audit
   * history card (Task #497). `inline` renders the amber text + spinner
   * <span> used by the saved-views chip row and the Save-view dialog
   * header (Task #522).
   */
  variant: "badge" | "inline";
  /** Hover tooltip explaining the offline state for this surface. */
  title: string;
  /** `data-testid` for the rendered element. */
  testId: string;
  /**
   * Label content. Defaults to "Realtime offline" (the inline copy).
   * The audit card passes its own "Reconnecting…" / "Reconnecting
   * (elapsed)" content.
   */
  children?: React.ReactNode;
}

/**
 * Shared "Realtime offline" / "Reconnecting…" indicator used across the
 * webhook-subscriptions admin surfaces. All three call sites share the
 * same spinning icon, amber color treatment and `sharedSseConnected`
 * gating; this component keeps the look + behaviour in one place.
 */
export function RealtimeOfflineIndicator({
  variant,
  title,
  testId,
  children = "Realtime offline",
}: RealtimeOfflineIndicatorProps) {
  const icon = <RotateCw className="h-3 w-3 animate-spin" aria-hidden="true" />;

  if (variant === "badge") {
    return (
      <Badge
        variant="outline"
        className="gap-1 text-xs"
        title={title}
        data-testid={testId}
      >
        {icon}
        {children}
      </Badge>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300"
      role="status"
      title={title}
      data-testid={testId}
    >
      {icon}
      {children}
    </span>
  );
}
