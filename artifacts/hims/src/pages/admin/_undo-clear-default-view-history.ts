import type { UseMutationOptions } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import type { useToast } from "@/hooks/use-toast";

// Task #540 — the server returns 410 with one of three distinct
// `error` codes when undoing a Default-view history clear fails.
// jsonFetch surfaces that code as `Error.message`. We map each
// known code to a tailored toast description here so the page (and
// its tests) share one source of truth for the friendlier copy.
//
//   - undo_expired   → wall-clock window slipped past
//   - undo_consumed  → staging row gone (already used / stale link)
//   - undo_not_yours → token belongs to a different admin
//
// Anything else falls through unchanged (network blip, 5xx, etc).
export function describeUndoClearDefaultViewHistoryError(
  message: string,
): string {
  if (message === "undo_expired") {
    return "The undo window has expired — those entries are gone for good.";
  }
  if (message === "undo_consumed") {
    return "That undo has already been used (or the link is no longer valid). The history is up to date.";
  }
  if (message === "undo_not_yours") {
    return "That undo link belongs to a different admin and can't be used from this account.";
  }
  return message;
}

export type UndoClearDefaultViewHistoryResult = {
  ok: true;
  restored: number;
};

type ToastFn = ReturnType<typeof useToast>["toast"];

export function buildUndoClearDefaultViewHistoryMutationOptions(deps: {
  toast: ToastFn;
  qc: QueryClient;
  fetcher: (token: string) => Promise<UndoClearDefaultViewHistoryResult>;
}): UseMutationOptions<UndoClearDefaultViewHistoryResult, Error, string> {
  const { toast, qc, fetcher } = deps;
  return {
    mutationFn: (undoToken: string) => fetcher(undoToken),
    onSuccess: (data) => {
      qc.invalidateQueries({
        queryKey: ["public-api-webhooks-default-view-history"],
      });
      toast({
        title: "Default view history restored",
        description:
          data.restored === 1
            ? "Brought back 1 archived default."
            : `Brought back ${data.restored} archived defaults.`,
      });
    },
    onError: (e: Error) => {
      toast({
        title: "Couldn't undo the clear",
        description: describeUndoClearDefaultViewHistoryError(e.message),
        variant: "destructive",
      });
    },
  };
}
