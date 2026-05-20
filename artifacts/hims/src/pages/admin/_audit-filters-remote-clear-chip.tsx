import { useCallback, useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface AuditFiltersSnapshot {
  actorUserId: number | null;
  viewName: string;
  action: string;
  fromDate: string;
  toDate: string;
}

const isBlank = (f: AuditFiltersSnapshot): boolean =>
  f.actorUserId === null
  && f.viewName === ""
  && f.action === "all"
  && f.fromDate === ""
  && f.toDate === "";

export function useAuditFiltersRemoteClearChip() {
  const [shown, setShown] = useState(false);
  const onIncomingApplied = useCallback(
    (prev: AuditFiltersSnapshot, incoming: AuditFiltersSnapshot) => {
      if (!isBlank(prev) && isBlank(incoming)) setShown(true);
    },
    [],
  );
  const onLocalChange = useCallback(() => setShown(false), []);
  const dismiss = useCallback(() => setShown(false), []);
  return { shown, onIncomingApplied, onLocalChange, dismiss };
}

export interface AuditFiltersRemoteClearChipProps {
  shown: boolean;
  onDismiss: () => void;
}

// Task #534 — the chip itself is rendered inline in
// WebhookSubscriptions.tsx (right under the audit-panel filter row)
// AND exported here as a standalone component so a component-level
// test can mount it without dragging the 21k-line page into the
// test harness. The two call sites must stay in sync: any visual
// or copy change to the inline JSX should be mirrored here (and
// vice versa).
export function AuditFiltersRemoteClearChip(
  { shown, onDismiss }: AuditFiltersRemoteClearChipProps,
) {
  if (!shown) return null;
  return (
    <div
      className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
      role="status"
      aria-live="polite"
      data-testid="chip-shared-view-history-remote-cleared"
    >
      <Info className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="flex-1">Filters cleared from another session</span>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-2 text-xs text-amber-900 hover:bg-amber-100 dark:text-amber-200 dark:hover:bg-amber-900/40"
        onClick={onDismiss}
        data-testid="button-shared-view-history-remote-cleared-dismiss"
      >
        Dismiss
      </Button>
    </div>
  );
}
