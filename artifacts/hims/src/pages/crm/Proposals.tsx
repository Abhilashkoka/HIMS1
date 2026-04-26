/**
 * /crm/proposals — list of CRM proposals/quotes with status filter.
 * Adds a small create dialog and quick "send / accept / reject"
 * actions backed by the spec endpoints.
 */
import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, Search, FileText, Send, Check, X, Pencil, Trash2 } from "lucide-react";
import { useForm, useFieldArray, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  useAccounts, useAcceptProposal, useCreateProposal, useDeals,
  useProposal, useProposals, useRejectProposal, useSendProposal, useUpdateProposal,
} from "@/lib/crm/hooks";
import type { CrmProposal } from "@/lib/crm/api";
import {
  EmptyState, ErrorState, FieldError, Loading, PageBody, PageHeader, StatusBadge,
  formatDate, formatMoney, apiErrorMessage, apiFieldErrors,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";

const STATUS_OPTIONS = ["", "draft", "sent", "viewed", "accepted", "rejected", "expired"];

export default function CrmProposals() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [openCreate, setOpenCreate] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);

  const params = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (search) p.q = search;
    if (status) p.status = status;
    return p;
  }, [search, status]);

  const query = useProposals(params);
  const sendProposal = useSendProposal();
  const acceptProposal = useAcceptProposal();
  const rejectProposal = useRejectProposal();
  const rows = query.data?.rows ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Proposals"
        description="Quotes and proposals sent to prospective customers."
        actions={
          <>
            <Button variant="outline" onClick={() => query.refetch()} data-testid="button-refresh-proposals">
              <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
            </Button>
            <Button onClick={() => { setEditId(null); setOpenCreate(true); }} data-testid="button-new-proposal">
              <Plus className="h-4 w-4 mr-1.5" /> New proposal
            </Button>
          </>
        }
      />
      <CrmSubNav />
      <PageBody>
        <Card className="mb-4">
          <CardContent className="flex flex-wrap gap-3 p-3">
            <div className="relative min-w-[260px] flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search proposals…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
                data-testid="input-search-proposals"
              />
            </div>
            <Select value={status || "__all"} onValueChange={(v) => setStatus(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[160px]"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map(s => (
                  <SelectItem key={s || "__all"} value={s || "__all"}>{s || "All statuses"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardContent>
        </Card>

        {query.isLoading ? <Loading /> :
         query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
         rows.length === 0 ? (
           <EmptyState
             title="No proposals yet"
             description="Generate a quote from a deal to start tracking."
           />
         ) : (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Proposal #</TableHead>
                  <TableHead>Title</TableHead>
                  <TableHead>Account / Deal</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Valid until</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(p => {
                  const pStatus = p.proposalStatus ?? p.status;
                  const pTitle = p.proposalTitle ?? p.title ?? "Untitled proposal";
                  return (
                    <TableRow key={p.id} data-testid={`row-proposal-${p.id}`}>
                      <TableCell className="font-mono text-xs">{p.proposalNumber || `#${p.id}`}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1.5 font-medium">
                          <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                          {pTitle}
                        </div>
                        {p.proposalType && <div className="text-xs text-muted-foreground">{p.proposalType}</div>}
                      </TableCell>
                      <TableCell className="text-sm">
                        <div>{p.accountName || (p.accountId ? `Account #${p.accountId}` : "—")}</div>
                        {p.dealName && <div className="text-xs text-muted-foreground">{p.dealName}</div>}
                      </TableCell>
                      <TableCell className="text-right">{formatMoney(p.totalAmount)}</TableCell>
                      <TableCell className="text-sm">{formatDate(p.validUntil)}</TableCell>
                      <TableCell><StatusBadge value={pStatus} /></TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-1">
                          {pStatus === "draft" && (
                            <>
                              <Button
                                size="sm" variant="ghost"
                                onClick={() => { setEditId(p.id); setOpenCreate(true); }}
                                data-testid={`button-edit-proposal-${p.id}`}
                              >
                                <Pencil className="h-3.5 w-3.5 mr-1" /> Edit
                              </Button>
                              <Button
                                size="sm" variant="ghost"
                                onClick={() => sendProposal.mutate({ id: p.id })}
                                data-testid={`button-send-proposal-${p.id}`}
                              >
                                <Send className="h-3.5 w-3.5 mr-1" /> Send
                              </Button>
                            </>
                          )}
                          {(pStatus === "sent" || pStatus === "viewed") && (
                            <>
                              <Button
                                size="sm" variant="ghost"
                                onClick={() => acceptProposal.mutate(p.id)}
                                data-testid={`button-accept-proposal-${p.id}`}
                              >
                                <Check className="h-3.5 w-3.5 mr-1 text-emerald-600" /> Accept
                              </Button>
                              <Button
                                size="sm" variant="ghost"
                                onClick={() => rejectProposal.mutate({ id: p.id })}
                                data-testid={`button-reject-proposal-${p.id}`}
                              >
                                <X className="h-3.5 w-3.5 mr-1 text-rose-600" /> Reject
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}
      </PageBody>
      <ProposalDialog
        open={openCreate}
        onOpenChange={(o) => { setOpenCreate(o); if (!o) setEditId(null); }}
        proposalId={editId}
      />
    </div>
  );
}

const lineItemSchema = z.object({
  itemName: z.string().min(1, "Required"),
  description: z.string().optional(),
  quantity: z.coerce.number().min(0, "Must be ≥ 0"),
  unitPrice: z.coerce.number().min(0, "Must be ≥ 0"),
  discountPercent: z.coerce.number().min(0).max(100).optional(),
  taxPercent: z.coerce.number().min(0).max(100).optional(),
});

const proposalSchema = z.object({
  proposalTitle: z.string().min(1, "Title is required"),
  accountId: z.string().optional(),
  dealId: z.string().optional(),
  validUntil: z.string().optional(),
  lineItems: z.array(lineItemSchema).default([]),
});
type ProposalFormValues = z.infer<typeof proposalSchema>;

function emptyLineItem() {
  return { itemName: "", description: "", quantity: 1, unitPrice: 0, discountPercent: 0, taxPercent: 0 };
}

function lineItemTotal(li: { quantity: number; unitPrice: number; discountPercent?: number; taxPercent?: number }) {
  const gross = (Number(li.quantity) || 0) * (Number(li.unitPrice) || 0);
  const afterDiscount = gross * (1 - (Number(li.discountPercent) || 0) / 100);
  const withTax = afterDiscount * (1 + (Number(li.taxPercent) || 0) / 100);
  return Math.round(withTax * 100) / 100;
}

function ProposalDialog({
  open, onOpenChange, proposalId,
}: { open: boolean; onOpenChange: (n: boolean) => void; proposalId: number | null }) {
  const isEdit = proposalId != null;
  const accounts = useAccounts({ limit: 200 });
  const deals = useDeals({ limit: 200 });
  const existing = useProposal(proposalId);

  const form = useForm<ProposalFormValues>({
    resolver: zodResolver(proposalSchema),
    defaultValues: {
      proposalTitle: "", accountId: "", dealId: "", validUntil: "",
      lineItems: [emptyLineItem()],
    },
  });
  const items = useFieldArray({ control: form.control, name: "lineItems" });

  // Hydrate the form when editing an existing proposal.
  useEffect(() => {
    if (!open) return;
    if (!isEdit) {
      form.reset({
        proposalTitle: "", accountId: "", dealId: "", validUntil: "",
        lineItems: [emptyLineItem()],
      });
      return;
    }
    const p = existing.data;
    if (!p) return;
    form.reset({
      proposalTitle: p.proposalTitle ?? p.title ?? "",
      accountId: p.accountId != null ? String(p.accountId) : "",
      dealId: p.dealId != null ? String(p.dealId) : "",
      validUntil: p.validUntil ? p.validUntil.slice(0, 10) : "",
      lineItems: (p.lineItems && p.lineItems.length > 0 ? p.lineItems : [emptyLineItem()]).map(li => ({
        itemName: li.itemName ?? "",
        description: li.description ?? "",
        quantity: Number(li.quantity ?? 1),
        unitPrice: Number(li.unitPrice ?? 0),
        discountPercent: Number(li.discountPercent ?? 0),
        taxPercent: Number(li.taxPercent ?? 0),
      })),
    });
  }, [open, isEdit, existing.data, form]);

  const create = useCreateProposal({ onSuccess: () => onOpenChange(false) });
  const update = useUpdateProposal({ onSuccess: () => onOpenChange(false) });

  const watched = form.watch("lineItems");
  const subtotal = useMemo(
    () => (watched ?? []).reduce((sum, li) => sum + lineItemTotal(li), 0),
    [watched],
  );

  const submit = (v: ProposalFormValues) => {
    const lineItems = v.lineItems.map(li => ({
      itemName: li.itemName,
      description: li.description || null,
      quantity: Number(li.quantity),
      unitPrice: String(li.unitPrice),
      discountPercent: li.discountPercent != null ? String(li.discountPercent) : null,
      taxPercent: li.taxPercent != null ? String(li.taxPercent) : null,
      total: String(lineItemTotal(li)),
    }));
    const body: Partial<CrmProposal> = {
      proposalTitle: v.proposalTitle,
      accountId: v.accountId ? Number(v.accountId) : null,
      dealId: v.dealId ? Number(v.dealId) : null,
      validUntil: v.validUntil || null,
      subtotal: String(subtotal),
      totalAmount: String(subtotal),
      lineItems,
    };
    if (isEdit && proposalId != null) {
      update.mutate({ id: proposalId, body });
    } else {
      create.mutate(body);
    }
  };

  const mutation = isEdit ? update : create;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit proposal" : "New proposal"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(submit)} className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2">
              <Label>Title *</Label>
              <Input {...form.register("proposalTitle")} data-testid="input-proposal-title" />
              {form.formState.errors.proposalTitle && (
                <p className="mt-1 text-xs text-destructive">{form.formState.errors.proposalTitle.message}</p>
              )}
              <FieldError name="proposalTitle" error={mutation.error} />
            </div>
            <div>
              <Label>Account</Label>
              <Select
                value={form.watch("accountId") || "__none"}
                onValueChange={(v) => form.setValue("accountId", v === "__none" ? "" : v)}
              >
                <SelectTrigger><SelectValue placeholder="Select account" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">— none —</SelectItem>
                  {accounts.data?.rows.map(a => <SelectItem key={a.id} value={String(a.id)}>{a.accountName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Deal</Label>
              <Select
                value={form.watch("dealId") || "__none"}
                onValueChange={(v) => form.setValue("dealId", v === "__none" ? "" : v)}
              >
                <SelectTrigger><SelectValue placeholder="Select deal" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">— none —</SelectItem>
                  {deals.data?.rows.map(d => <SelectItem key={d.id} value={String(d.id)}>{d.dealName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Valid until</Label>
              <Input type="date" {...form.register("validUntil")} />
            </div>
          </div>

          <div className="border rounded-md p-3 space-y-2" data-testid="line-items-builder">
            <div className="flex items-center justify-between">
              <Label className="text-sm font-semibold">Line items</Label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => items.append(emptyLineItem())}
                data-testid="button-add-line-item"
              >
                <Plus className="h-3.5 w-3.5 mr-1" /> Add item
              </Button>
            </div>
            {items.fields.length === 0 ? (
              <p className="text-xs text-muted-foreground">No items. Add at least one.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-[28%]">Item *</TableHead>
                    <TableHead>Qty</TableHead>
                    <TableHead>Unit price</TableHead>
                    <TableHead>Disc %</TableHead>
                    <TableHead>Tax %</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.fields.map((field, idx) => {
                    const row = watched?.[idx];
                    const total = row ? lineItemTotal(row) : 0;
                    return (
                      <TableRow key={field.id} data-testid={`row-line-item-${idx}`}>
                        <TableCell>
                          <Input
                            {...form.register(`lineItems.${idx}.itemName` as const)}
                            placeholder="Item name"
                            data-testid={`input-line-item-name-${idx}`}
                          />
                        </TableCell>
                        <TableCell>
                          <Controller
                            control={form.control}
                            name={`lineItems.${idx}.quantity` as const}
                            render={({ field: f }) => (
                              <Input
                                type="number" step="1" min="0" className="w-20"
                                value={f.value ?? 0}
                                onChange={(e) => f.onChange(e.target.valueAsNumber || 0)}
                              />
                            )}
                          />
                        </TableCell>
                        <TableCell>
                          <Controller
                            control={form.control}
                            name={`lineItems.${idx}.unitPrice` as const}
                            render={({ field: f }) => (
                              <Input
                                type="number" step="0.01" min="0" className="w-28"
                                value={f.value ?? 0}
                                onChange={(e) => f.onChange(e.target.valueAsNumber || 0)}
                              />
                            )}
                          />
                        </TableCell>
                        <TableCell>
                          <Controller
                            control={form.control}
                            name={`lineItems.${idx}.discountPercent` as const}
                            render={({ field: f }) => (
                              <Input
                                type="number" step="0.01" min="0" max="100" className="w-20"
                                value={f.value ?? 0}
                                onChange={(e) => f.onChange(e.target.valueAsNumber || 0)}
                              />
                            )}
                          />
                        </TableCell>
                        <TableCell>
                          <Controller
                            control={form.control}
                            name={`lineItems.${idx}.taxPercent` as const}
                            render={({ field: f }) => (
                              <Input
                                type="number" step="0.01" min="0" max="100" className="w-20"
                                value={f.value ?? 0}
                                onChange={(e) => f.onChange(e.target.valueAsNumber || 0)}
                              />
                            )}
                          />
                        </TableCell>
                        <TableCell className="text-right tabular-nums" data-testid={`text-line-item-total-${idx}`}>
                          {formatMoney(total)}
                        </TableCell>
                        <TableCell>
                          <Button
                            type="button" size="sm" variant="ghost"
                            onClick={() => items.remove(idx)}
                            data-testid={`button-remove-line-item-${idx}`}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
            <div className="flex justify-end pt-2 border-t">
              <div className="text-sm">
                <span className="text-muted-foreground mr-2">Subtotal</span>
                <span className="font-semibold tabular-nums" data-testid="text-proposal-subtotal">
                  {formatMoney(subtotal)}
                </span>
              </div>
            </div>
          </div>

          {mutation.error && !apiFieldErrors(mutation.error) && (
            <p className="text-xs text-destructive">{apiErrorMessage(mutation.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              type="submit"
              disabled={mutation.isPending}
              data-testid="button-save-proposal"
            >
              {mutation.isPending ? "Saving…" : isEdit ? "Save changes" : "Create proposal"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
