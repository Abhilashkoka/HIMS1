/**
 * /crm/partners — channel/referral partners with quick stats
 * (referrals → conversions → commission earned) and a referrals
 * drilldown sheet.
 */
import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, Search, Handshake, Eye } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useCreatePartner, usePartners, usePartnerReferrals } from "@/lib/crm/hooks";
import {
  EmptyState, ErrorState, FieldError, Loading, PageBody, PageHeader, StatusBadge,
  formatMoney, formatDate, apiErrorMessage, apiFieldErrors,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";

const TYPE_OPTIONS = ["", "reseller", "referral", "implementation", "technology", "service"];
const STATUS_OPTIONS = ["", "prospect", "active", "inactive", "terminated"];

export default function CrmPartners() {
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState("");
  const [openCreate, setOpenCreate] = useState(false);
  const [refsFor, setRefsFor] = useState<{ id: number; name: string } | null>(null);

  const params = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (search) p.q = search;
    if (type) p.partnerType = type;
    if (status) p.status = status;
    return p;
  }, [search, type, status]);

  const query = usePartners(params);
  const rows = query.data?.rows ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Partners"
        description="Resellers, referral partners and implementation partners."
        actions={
          <>
            <Button variant="outline" onClick={() => query.refetch()} data-testid="button-refresh-partners">
              <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
            </Button>
            <Button onClick={() => setOpenCreate(true)} data-testid="button-new-partner">
              <Plus className="h-4 w-4 mr-1.5" /> New partner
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
                placeholder="Search partners…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
                data-testid="input-search-partners"
              />
            </div>
            <Select value={type || "__all"} onValueChange={(v) => setType(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[160px]"><SelectValue placeholder="Type" /></SelectTrigger>
              <SelectContent>
                {TYPE_OPTIONS.map(t => <SelectItem key={t || "__all"} value={t || "__all"}>{t || "All types"}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={status || "__all"} onValueChange={(v) => setStatus(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[160px]"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map(s => <SelectItem key={s || "__all"} value={s || "__all"}>{s || "All statuses"}</SelectItem>)}
              </SelectContent>
            </Select>
          </CardContent>
        </Card>

        {query.isLoading ? <Loading /> :
         query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
         rows.length === 0 ? (
           <EmptyState
             title="No partners yet"
             description="Add a partner to track referrals, conversions and commission."
             action={<Button onClick={() => setOpenCreate(true)} size="sm"><Plus className="h-4 w-4 mr-1.5" /> New partner</Button>}
           />
         ) : (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Partner #</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Contact</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Referrals</TableHead>
                  <TableHead className="text-right">Conversions</TableHead>
                  <TableHead className="text-right">Commission</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(p => (
                  <TableRow key={p.id} data-testid={`row-partner-${p.id}`}>
                    <TableCell className="font-mono text-xs">{p.partnerNumber || `#${p.id}`}</TableCell>
                    <TableCell>
                      <button
                        className="text-left flex items-center gap-1.5 font-medium hover:underline"
                        onClick={() => setRefsFor({ id: p.id, name: p.partnerName })}
                        data-testid={`link-partner-${p.id}`}
                      >
                        <Handshake className="h-3.5 w-3.5 text-muted-foreground" />
                        {p.partnerName}
                      </button>
                      {p.email && <div className="text-xs text-muted-foreground">{p.email}</div>}
                    </TableCell>
                    <TableCell className="text-sm capitalize">{p.partnerType || "—"}</TableCell>
                    <TableCell className="text-sm">{p.contactName || "—"}</TableCell>
                    <TableCell><StatusBadge value={p.partnerStatus ?? p.status} /></TableCell>
                    <TableCell className="text-right">{p.totalReferrals ?? 0}</TableCell>
                    <TableCell className="text-right">{p.totalConversions ?? 0}</TableCell>
                    <TableCell className="text-right">{formatMoney(p.totalCommissionEarned ?? p.totalCommission)}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        size="sm" variant="ghost"
                        onClick={() => setRefsFor({ id: p.id, name: p.partnerName })}
                        data-testid={`button-referrals-partner-${p.id}`}
                      >
                        <Eye className="h-3.5 w-3.5 mr-1" /> Referrals
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}
      </PageBody>
      <NewPartnerDialog open={openCreate} onOpenChange={setOpenCreate} />
      <PartnerReferralsSheet target={refsFor} onClose={() => setRefsFor(null)} />
    </div>
  );
}

const partnerSchema = z.object({
  partnerName: z.string().min(1, "Partner name is required"),
  partnerType: z.enum(["reseller", "referral", "implementation", "technology", "service"]),
  contactName: z.string().optional(),
  email: z.string().email("Invalid email").or(z.literal("")).optional(),
  phone: z.string().optional(),
});
type PartnerFormValues = z.infer<typeof partnerSchema>;

function NewPartnerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (n: boolean) => void }) {
  const form = useForm<PartnerFormValues>({
    resolver: zodResolver(partnerSchema),
    defaultValues: {
      partnerName: "", partnerType: "reseller",
      contactName: "", email: "", phone: "",
    },
  });
  const create = useCreatePartner({
    onSuccess: () => { onOpenChange(false); form.reset(); },
  });
  useEffect(() => { if (!open) form.reset(); }, [open, form]);

  const submit = (v: PartnerFormValues) => create.mutate({
    partnerName: v.partnerName,
    partnerType: v.partnerType,
    contactName: v.contactName || null,
    email: v.email || null,
    phone: v.phone || null,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>New partner</DialogTitle></DialogHeader>
        <form onSubmit={form.handleSubmit(submit)} className="grid gap-3">
          <div>
            <Label>Partner name *</Label>
            <Input {...form.register("partnerName")} data-testid="input-partner-name" />
            {form.formState.errors.partnerName && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.partnerName.message}</p>
            )}
            <FieldError name="partnerName" error={create.error} />
          </div>
          <div>
            <Label>Type</Label>
            <Select
              value={form.watch("partnerType")}
              onValueChange={(v) => form.setValue("partnerType", v as PartnerFormValues["partnerType"])}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {TYPE_OPTIONS.filter(Boolean).map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Contact name</Label>
            <Input {...form.register("contactName")} data-testid="input-partner-contact-name" />
          </div>
          <div>
            <Label>Email</Label>
            <Input type="email" {...form.register("email")} />
            {form.formState.errors.email && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.email.message}</p>
            )}
          </div>
          <div>
            <Label>Phone</Label>
            <Input {...form.register("phone")} />
          </div>
          {create.error && !apiFieldErrors(create.error) && (
            <p className="text-xs text-destructive">{apiErrorMessage(create.error)}</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              type="submit"
              disabled={create.isPending}
              data-testid="button-save-partner"
            >
              {create.isPending ? "Saving…" : "Create partner"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PartnerReferralsSheet({
  target, onClose,
}: {
  target: { id: number; name: string } | null;
  onClose: () => void;
}) {
  const open = !!target;
  const refs = usePartnerReferrals(target?.id);
  const rows = refs.data?.rows ?? [];

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{target?.name} — referrals</SheetTitle>
          <SheetDescription>Leads and accounts referred by this partner.</SheetDescription>
        </SheetHeader>
        <div className="mt-4">
          {refs.isLoading ? <Loading /> :
           refs.isError ? <ErrorState error={refs.error} /> :
           rows.length === 0 ? (
             <p className="text-sm text-muted-foreground py-6 text-center">
               No referrals yet from this partner.
             </p>
           ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Referred</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead className="text-right">Commission</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(r => (
                  <TableRow key={r.id}>
                    <TableCell className="text-sm">
                      <div className="font-medium">{r.referralName || r.contactName || `Referral #${r.id}`}</div>
                      {r.companyName && <div className="text-xs text-muted-foreground">{r.companyName}</div>}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className="capitalize">
                        {r.referralStatus || r.status || "pending"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs">{formatDate(r.referralDate || r.createdAt)}</TableCell>
                    <TableCell className="text-right">{formatMoney(r.commissionAmount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
