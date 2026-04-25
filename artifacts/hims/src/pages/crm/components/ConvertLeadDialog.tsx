// Confirms lead → account+deal conversion. Server creates both rows in one
// transaction; this dialog collects optional overrides.
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import type { CrmLead } from "@/lib/crm/api";
import { useConvertLead } from "@/lib/crm/hooks";
import { FieldError, apiErrorMessage, apiFieldErrors } from "./shared";

const schema = z.object({
  accountName: z.string().optional(),
  dealName: z.string().optional(),
  estimatedValue: z.string().optional(),
});
type ConvertFormValues = z.infer<typeof schema>;

export function ConvertLeadDialog({
  open,
  onOpenChange,
  lead,
  onConverted,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  lead: CrmLead | null;
  onConverted?: (result: { accountId: number; dealId: number }) => void;
}) {
  const form = useForm<ConvertFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { accountName: "", dealName: "", estimatedValue: "" },
  });

  useEffect(() => {
    if (open && lead) {
      form.reset({
        accountName: lead.companyName || lead.leadName || "",
        dealName: `${lead.productInterest || "New deal"} – ${lead.companyName || lead.leadName}`,
        estimatedValue: lead.estimatedValue ? String(lead.estimatedValue) : "",
      });
    }
  }, [open, lead, form]);

  const mutate = useConvertLead({
    onSuccess: (data) => {
      onConverted?.(data);
      onOpenChange(false);
    },
  });

  if (!lead) return null;

  const submit = (values: ConvertFormValues) =>
    mutate.mutate({
      id: lead.id,
      body: {
        accountName: values.accountName || undefined,
        dealName: values.dealName || undefined,
        estimatedValue: values.estimatedValue ? values.estimatedValue : undefined,
      },
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Convert to account &amp; deal</DialogTitle>
          <DialogDescription>
            This promotes <span className="font-medium">{lead.leadName}</span> into an account and opens
            a deal in the default pipeline's first stage.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(submit)} className="grid gap-3">
          <div>
            <Label htmlFor="accountName">Account name</Label>
            <Input id="accountName" {...form.register("accountName")} data-testid="input-convert-account-name" />
            <FieldError name="accountName" error={mutate.error} />
          </div>
          <div>
            <Label htmlFor="dealName">Deal name</Label>
            <Input id="dealName" {...form.register("dealName")} data-testid="input-convert-deal-name" />
            <FieldError name="dealName" error={mutate.error} />
          </div>
          <div>
            <Label htmlFor="estimatedValue">Estimated value</Label>
            <Input id="estimatedValue" type="number" step="0.01" {...form.register("estimatedValue")} />
          </div>
          {mutate.error && !apiFieldErrors(mutate.error) && (
            <p className="text-xs text-destructive">{apiErrorMessage(mutate.error, "Conversion failed")}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              type="submit"
              disabled={mutate.isPending}
              data-testid="button-confirm-convert"
            >
              {mutate.isPending ? "Converting…" : "Convert"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
