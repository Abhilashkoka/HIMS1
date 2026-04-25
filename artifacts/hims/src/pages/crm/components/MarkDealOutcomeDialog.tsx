// Confirmation dialog for marking a deal won or lost. Posts to the dedicated
// /deals/:id/won and /deals/:id/lost endpoints so the server can run its
// side effects (contract + onboarding on win, lost-reason persistence).
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useMarkDealLost, useMarkDealWon } from "@/lib/crm/hooks";
import type { CrmDeal } from "@/lib/crm/api";
import { FieldError, apiErrorMessage, apiFieldErrors } from "./shared";

const wonSchema = z.object({
  closeDate: z.string().optional(),
  note: z.string().optional(),
});
const lostSchema = z.object({
  reason: z.string().min(1, "A short reason helps the team learn from churn"),
  note: z.string().optional(),
});
type WonFormValues = z.infer<typeof wonSchema>;
type LostFormValues = z.infer<typeof lostSchema>;

export function MarkDealOutcomeDialog({
  open,
  mode,
  deal,
  onOpenChange,
  onSuccess,
}: {
  open: boolean;
  mode: "won" | "lost";
  deal: CrmDeal | null;
  onOpenChange: (next: boolean) => void;
  onSuccess?: (deal: CrmDeal) => void;
}) {
  const winMut = useMarkDealWon({
    onSuccess: (data) => { onSuccess?.(data); onOpenChange(false); },
  });
  const lossMut = useMarkDealLost({
    onSuccess: (data) => { onSuccess?.(data); onOpenChange(false); },
  });

  const wonForm = useForm<WonFormValues>({
    resolver: zodResolver(wonSchema),
    defaultValues: { closeDate: "", note: "" },
  });
  const lostForm = useForm<LostFormValues>({
    resolver: zodResolver(lostSchema),
    defaultValues: { reason: "", note: "" },
  });

  useEffect(() => {
    if (!open) return;
    // Default the close-date to today so the operator only edits when needed.
    const today = new Date().toISOString().slice(0, 10);
    wonForm.reset({ closeDate: today, note: "" });
    lostForm.reset({ reason: "", note: "" });
  }, [open, deal, wonForm, lostForm]);

  if (!deal) return null;
  const isWon = mode === "won";
  const mutation = isWon ? winMut : lossMut;

  const submit = isWon
    ? wonForm.handleSubmit((values) =>
        winMut.mutate({
          id: deal.id,
          closeDate: values.closeDate || undefined,
          note: values.note || undefined,
        }),
      )
    : lostForm.handleSubmit((values) =>
        lossMut.mutate({
          id: deal.id,
          reason: values.reason,
          note: values.note || undefined,
        }),
      );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle data-testid="outcome-dialog-title">
            {isWon ? "Mark deal as won" : "Mark deal as lost"}
          </DialogTitle>
          <DialogDescription>
            {isWon ? (
              <>
                Closing <span className="font-medium">{deal.dealName}</span> as won will create a
                contract and kick off onboarding automatically.
              </>
            ) : (
              <>
                Marking <span className="font-medium">{deal.dealName}</span> as lost archives the
                deal — capture the reason so the team can learn from it.
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="grid gap-3">
          {isWon ? (
            <>
              <div>
                <Label htmlFor="closeDate">Close date</Label>
                <Input
                  id="closeDate"
                  type="date"
                  {...wonForm.register("closeDate")}
                  data-testid="input-won-close-date"
                />
                <FieldError name="closeDate" error={winMut.error} />
              </div>
              <div>
                <Label htmlFor="wonNote">Note (optional)</Label>
                <Textarea
                  id="wonNote"
                  rows={3}
                  {...wonForm.register("note")}
                  data-testid="input-won-note"
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <Label htmlFor="reason">Reason *</Label>
                <Input
                  id="reason"
                  {...lostForm.register("reason")}
                  data-testid="input-lost-reason"
                />
                {lostForm.formState.errors.reason && (
                  <p className="mt-1 text-xs text-destructive">
                    {lostForm.formState.errors.reason.message}
                  </p>
                )}
                <FieldError name="reason" error={lossMut.error} />
              </div>
              <div>
                <Label htmlFor="lostNote">Additional notes</Label>
                <Textarea
                  id="lostNote"
                  rows={3}
                  {...lostForm.register("note")}
                  data-testid="input-lost-note"
                />
              </div>
            </>
          )}

          {mutation.error && !apiFieldErrors(mutation.error) && (
            <p className="text-xs text-destructive" data-testid="outcome-error">
              {apiErrorMessage(mutation.error, isWon ? "Could not mark as won" : "Could not mark as lost")}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={mutation.isPending}
              data-testid={isWon ? "button-confirm-won" : "button-confirm-lost"}
            >
              {mutation.isPending
                ? "Saving…"
                : isWon
                  ? "Mark as won"
                  : "Mark as lost"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
