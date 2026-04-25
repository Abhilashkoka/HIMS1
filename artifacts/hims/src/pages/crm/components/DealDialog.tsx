/**
 * Create / edit dialog for a CRM deal.  Uses RHF + zod so the form
 * gets unified client-side validation and the same server-side error
 * envelope behaviour as the rest of the CRM dialogs.
 */
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAccounts, useCreateDeal, usePipelines, useUpdateDeal } from "@/lib/crm/hooks";
import type { CrmDeal } from "@/lib/crm/api";
import { FieldError, apiErrorMessage, apiFieldErrors } from "./shared";

const schema = z.object({
  dealName: z.string().min(1, "Deal name is required"),
  accountId: z.string().optional(),
  pipelineId: z.string().min(1, "Pipeline is required"),
  stageId: z.string().min(1, "Stage is required"),
  estimatedValue: z.string().optional(),
  expectedCloseDate: z.string().optional(),
});
type DealFormValues = z.infer<typeof schema>;

export function DealDialog({
  open,
  onOpenChange,
  deal,
  defaultPipelineId,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  deal?: CrmDeal | null;
  defaultPipelineId?: number;
}) {
  const isEdit = !!deal?.id;
  const pipelines = usePipelines();
  const accounts = useAccounts({ limit: 200 });
  const create = useCreateDeal({ onSuccess: () => onOpenChange(false) });
  const update = useUpdateDeal({ onSuccess: () => onOpenChange(false) });
  const mutation = isEdit ? update : create;

  const form = useForm<DealFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      dealName: "",
      accountId: "",
      pipelineId: defaultPipelineId ? String(defaultPipelineId) : "",
      stageId: "",
      estimatedValue: "",
      expectedCloseDate: "",
    },
  });

  useEffect(() => {
    if (open) {
      form.reset({
        dealName: deal?.dealName ?? "",
        accountId: deal?.accountId ? String(deal.accountId) : "",
        pipelineId: String(deal?.pipelineId ?? defaultPipelineId ?? ""),
        stageId: deal?.stageId ? String(deal.stageId) : "",
        estimatedValue: deal?.estimatedValue ? String(deal.estimatedValue) : "",
        expectedCloseDate: deal?.expectedCloseDate ? deal.expectedCloseDate.slice(0, 10) : "",
      });
    }
  }, [open, deal, defaultPipelineId, form]);

  const watchPipelineId = form.watch("pipelineId");
  const selectedPipeline = pipelines.data?.rows.find(p => String(p.id) === watchPipelineId);
  const stages = selectedPipeline?.stages ?? [];

  const submit = (values: DealFormValues) => {
    const body: Partial<CrmDeal> = {
      dealName: values.dealName,
      accountId: values.accountId ? Number(values.accountId) : null,
      pipelineId: Number(values.pipelineId),
      stageId: Number(values.stageId),
      estimatedValue: values.estimatedValue ? values.estimatedValue : null,
      expectedCloseDate: values.expectedCloseDate || null,
    };
    if (isEdit) {
      update.mutate({ id: deal!.id, body });
    } else {
      create.mutate(body);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{isEdit ? "Edit deal" : "New deal"}</DialogTitle></DialogHeader>
        <form onSubmit={form.handleSubmit(submit)} className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <Label>Deal name *</Label>
            <Input {...form.register("dealName")} data-testid="input-deal-name" />
            {form.formState.errors.dealName && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.dealName.message}</p>
            )}
            <FieldError name="dealName" error={mutation.error} />
          </div>
          <div className="col-span-2">
            <Label>Account</Label>
            <Select
              value={form.watch("accountId") || "__none"}
              onValueChange={(v) => form.setValue("accountId", v === "__none" ? "" : v)}
            >
              <SelectTrigger data-testid="select-deal-account"><SelectValue placeholder="Select account" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">— none —</SelectItem>
                {accounts.data?.rows.map(a => (
                  <SelectItem key={a.id} value={String(a.id)}>{a.accountName}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError name="accountId" error={mutation.error} />
          </div>
          <div>
            <Label>Pipeline *</Label>
            <Select
              value={form.watch("pipelineId") || ""}
              onValueChange={(v) => { form.setValue("pipelineId", v); form.setValue("stageId", ""); }}
            >
              <SelectTrigger data-testid="select-deal-pipeline"><SelectValue placeholder="Select pipeline" /></SelectTrigger>
              <SelectContent>
                {pipelines.data?.rows.map(p => (
                  <SelectItem key={p.id} value={String(p.id)}>{p.pipelineName}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {form.formState.errors.pipelineId && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.pipelineId.message}</p>
            )}
          </div>
          <div>
            <Label>Stage *</Label>
            <Select
              value={form.watch("stageId") || ""}
              onValueChange={(v) => form.setValue("stageId", v)}
              disabled={!watchPipelineId}
            >
              <SelectTrigger data-testid="select-deal-stage"><SelectValue placeholder="Select stage" /></SelectTrigger>
              <SelectContent>
                {stages
                  .slice()
                  .sort((a, b) => (a.displayOrder ?? a.stageOrder ?? 0) - (b.displayOrder ?? b.stageOrder ?? 0))
                  .map(s => (
                  <SelectItem key={s.id} value={String(s.id)}>{s.stageName}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {form.formState.errors.stageId && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.stageId.message}</p>
            )}
          </div>
          <div>
            <Label>Estimated value</Label>
            <Input type="number" step="0.01" {...form.register("estimatedValue")} />
          </div>
          <div>
            <Label>Expected close date</Label>
            <Input type="date" {...form.register("expectedCloseDate")} />
          </div>
          {mutation.error && !apiFieldErrors(mutation.error) && (
            <p className="col-span-2 text-xs text-destructive">{apiErrorMessage(mutation.error)}</p>
          )}
          <DialogFooter className="col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={mutation.isPending} data-testid="button-save-deal">
              {mutation.isPending ? "Saving…" : isEdit ? "Save changes" : "Create deal"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
