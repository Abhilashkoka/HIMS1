/**
 * Create / edit dialog for a single CRM lead.  Uses react-hook-form +
 * zod (the same pair the rest of the HIMS app uses for validated
 * forms) and surfaces server-side field errors via the standard
 * `error.body.fields` envelope.
 */
import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useCreateLead, useUpdateLead } from "@/lib/crm/hooks";
import type { CrmLead } from "@/lib/crm/api";
import { FieldError, apiErrorMessage, apiFieldErrors } from "./shared";

const RATING_VALUES = ["hot", "warm", "cold", ""] as const;
const VISIBILITY_VALUES = ["branch", "org", "shared", ""] as const;
type LeadRating = typeof RATING_VALUES[number];
type LeadVisibility = typeof VISIBILITY_VALUES[number];

function coerceRating(value: string | null | undefined): LeadRating {
  return RATING_VALUES.includes(value as LeadRating) ? (value as LeadRating) : "";
}
function coerceVisibility(value: string | null | undefined): LeadVisibility {
  return VISIBILITY_VALUES.includes(value as LeadVisibility) ? (value as LeadVisibility) : "branch";
}

const schema = z.object({
  leadName: z.string().min(1, "Lead name is required"),
  companyName: z.string().optional(),
  designation: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email("Invalid email").or(z.literal("")).optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  leadSource: z.string().optional(),
  productInterest: z.string().optional(),
  estimatedValue: z.string().optional(),
  leadRating: z.enum(RATING_VALUES).optional(),
  visibility: z.enum(VISIBILITY_VALUES).optional(),
  description: z.string().optional(),
});

type FormValues = z.infer<typeof schema>;

const SOURCES = ["website", "referral", "campaign", "trade_show", "cold_call", "social_media", "partner", "other"];

export function LeadDialog({
  open,
  onOpenChange,
  lead,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (next: boolean) => void;
  lead?: CrmLead | null;
  onCreated?: (lead: CrmLead) => void;
}) {
  const isEdit = !!lead?.id;
  const create = useCreateLead({
    onSuccess: (data) => {
      onCreated?.(data);
      onOpenChange(false);
    },
  });
  const update = useUpdateLead({
    onSuccess: () => onOpenChange(false),
  });
  const mutation = isEdit ? update : create;

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      leadName: "",
      companyName: "",
      designation: "",
      phone: "",
      email: "",
      city: "",
      state: "",
      leadSource: "",
      productInterest: "",
      estimatedValue: "",
      leadRating: "",
      visibility: "branch",
      description: "",
    },
  });

  useEffect(() => {
    if (open) {
      form.reset({
        leadName: lead?.leadName ?? "",
        companyName: lead?.companyName ?? "",
        designation: lead?.designation ?? "",
        phone: lead?.phone ?? "",
        email: lead?.email ?? "",
        city: lead?.city ?? "",
        state: lead?.state ?? "",
        leadSource: lead?.leadSource ?? "",
        productInterest: lead?.productInterest ?? "",
        estimatedValue: lead?.estimatedValue ? String(lead.estimatedValue) : "",
        leadRating: coerceRating(lead?.leadRating),
        visibility: coerceVisibility(lead?.visibility),
        description: lead?.description ?? "",
      });
    }
  }, [open, lead, form]);

  const submit = (values: FormValues) => {
    const body: Partial<CrmLead> = {
      leadName: values.leadName,
      companyName: values.companyName || null,
      designation: values.designation || null,
      phone: values.phone || null,
      email: values.email || null,
      city: values.city || null,
      state: values.state || null,
      leadSource: values.leadSource || null,
      productInterest: values.productInterest || null,
      estimatedValue: values.estimatedValue ? values.estimatedValue : null,
      leadRating: values.leadRating || null,
      visibility: values.visibility || null,
      description: values.description || null,
    };
    if (isEdit) {
      update.mutate({ id: lead!.id, body });
    } else {
      create.mutate(body);
    }
  };

  const submitError = mutation.error;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit lead" : "New lead"}</DialogTitle>
          <DialogDescription>
            {isEdit ? "Update the lead details below." : "Capture a new prospect. Auto-scoring runs in the background."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(submit)} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <Label htmlFor="leadName">Lead name *</Label>
            <Input id="leadName" data-testid="input-leadName" {...form.register("leadName")} />
            {form.formState.errors.leadName && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.leadName.message}</p>
            )}
            <FieldError name="leadName" error={submitError} />
          </div>
          <div>
            <Label htmlFor="companyName">Company</Label>
            <Input id="companyName" {...form.register("companyName")} />
            <FieldError name="companyName" error={submitError} />
          </div>
          <div>
            <Label htmlFor="designation">Designation</Label>
            <Input id="designation" {...form.register("designation")} />
          </div>
          <div>
            <Label htmlFor="phone">Phone</Label>
            <Input id="phone" {...form.register("phone")} />
            <FieldError name="phone" error={submitError} />
          </div>
          <div>
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" {...form.register("email")} />
            {form.formState.errors.email && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.email.message}</p>
            )}
            <FieldError name="email" error={submitError} />
          </div>
          <div>
            <Label htmlFor="city">City</Label>
            <Input id="city" {...form.register("city")} />
          </div>
          <div>
            <Label htmlFor="state">State</Label>
            <Input id="state" {...form.register("state")} />
          </div>
          <div>
            <Label>Source</Label>
            <Select
              value={form.watch("leadSource") || ""}
              onValueChange={(v) => form.setValue("leadSource", v)}
            >
              <SelectTrigger><SelectValue placeholder="Select source" /></SelectTrigger>
              <SelectContent>
                {SOURCES.map(s => <SelectItem key={s} value={s}>{s.replace(/_/g, " ")}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Rating</Label>
            <Select
              value={form.watch("leadRating") || ""}
              onValueChange={(v) => form.setValue("leadRating", coerceRating(v))}
            >
              <SelectTrigger><SelectValue placeholder="Select rating" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="hot">Hot</SelectItem>
                <SelectItem value="warm">Warm</SelectItem>
                <SelectItem value="cold">Cold</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="productInterest">Product interest</Label>
            <Input id="productInterest" {...form.register("productInterest")} />
          </div>
          <div>
            <Label htmlFor="estimatedValue">Estimated value</Label>
            <Input id="estimatedValue" type="number" step="0.01" {...form.register("estimatedValue")} />
            <FieldError name="estimatedValue" error={submitError} />
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="description">Notes</Label>
            <Textarea id="description" rows={3} {...form.register("description")} />
          </div>
          <DialogFooter className="sm:col-span-2 mt-2">
            {submitError && !apiFieldErrors(submitError) && (
              <p className="mr-auto text-xs text-destructive self-center">
                {apiErrorMessage(submitError)}
              </p>
            )}
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              type="submit"
              disabled={mutation.isPending}
              data-testid="button-save-lead"
            >
              {mutation.isPending ? "Saving…" : isEdit ? "Save changes" : "Create lead"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
