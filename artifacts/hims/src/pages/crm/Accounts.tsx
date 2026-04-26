/**
 * /crm/accounts — paginated list of customer accounts with search +
 * status filter.  Click-through routes to the Account 360 page.
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Plus, Search, RefreshCw } from "lucide-react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAccounts, useCreateAccount } from "@/lib/crm/hooks";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  EmptyState, ErrorState, Loading, PageBody, PageHeader, StatusBadge,
  formatMoney, FieldError, apiErrorMessage, apiFieldErrors,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";

const TYPE_OPTIONS = ["", "customer", "prospect", "partner", "vendor"];

export default function CrmAccounts() {
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [openCreate, setOpenCreate] = useState(false);

  const params = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (search) p.q = search;
    if (type) p.type = type;
    return p;
  }, [search, type]);

  const query = useAccounts(params);
  const rows = query.data?.rows ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Accounts"
        description="Hospitals, clinics, and labs you sell to and support."
        actions={
          <>
            <Button variant="outline" onClick={() => query.refetch()} data-testid="button-refresh-accounts">
              <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
            </Button>
            <Button onClick={() => setOpenCreate(true)} data-testid="button-new-account">
              <Plus className="h-4 w-4 mr-1.5" /> New account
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
                placeholder="Search by account name, city, owner…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
                data-testid="input-search-accounts"
              />
            </div>
            <Select value={type || "__all"} onValueChange={(v) => setType(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[180px]" data-testid="select-account-type">
                <SelectValue placeholder="Type" />
              </SelectTrigger>
              <SelectContent>
                {TYPE_OPTIONS.map(t => (
                  <SelectItem key={t || "__all"} value={t || "__all"}>{t ? t : "All types"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardContent>
        </Card>

        {query.isLoading ? <Loading /> :
         query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
         rows.length === 0 ? (
           <EmptyState title="No accounts yet" description="Create one manually or convert a qualified lead." />
         ) : (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Account #</TableHead>
                  <TableHead>Account name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead className="text-right">Annual revenue</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(a => (
                  <TableRow key={a.id} data-testid={`row-account-${a.id}`}>
                    <TableCell className="font-mono text-xs">{a.accountNumber || `#${a.id}`}</TableCell>
                    <TableCell>
                      <Link
                        href={`/crm/accounts/${a.id}`}
                        className="font-medium text-primary hover:underline"
                        data-testid={`link-account-${a.id}`}
                      >
                        {a.accountName}
                      </Link>
                      {a.industry && <div className="text-xs text-muted-foreground">{a.industry}</div>}
                    </TableCell>
                    <TableCell className="text-sm capitalize">{a.accountType || "—"}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{a.ownerName || (a.ownerId ? `User #${a.ownerId}` : "—")}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {[a.billingCity, a.billingState].filter(Boolean).join(", ") || "—"}
                    </TableCell>
                    <TableCell className="text-right">{formatMoney(a.annualRevenue)}</TableCell>
                    <TableCell><StatusBadge value={a.status} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}
      </PageBody>
      <NewAccountDialog open={openCreate} onOpenChange={setOpenCreate} />
    </div>
  );
}

const accountSchema = z.object({
  accountName: z.string().min(1, "Account name is required"),
  accountType: z.enum(["customer", "prospect", "partner", "vendor"]),
  industry: z.string().optional(),
  billingCity: z.string().optional(),
  billingState: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().email("Invalid email").or(z.literal("")).optional(),
});
type AccountFormValues = z.infer<typeof accountSchema>;

function NewAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (n: boolean) => void }) {
  const form = useForm<AccountFormValues>({
    resolver: zodResolver(accountSchema),
    defaultValues: {
      accountName: "", accountType: "customer", industry: "",
      billingCity: "", billingState: "", phone: "", email: "",
    },
  });
  const create = useCreateAccount({
    onSuccess: () => {
      onOpenChange(false);
      form.reset();
    },
  });

  useEffect(() => { if (!open) form.reset(); }, [open, form]);

  const submit = (values: AccountFormValues) => {
    create.mutate({
      accountName: values.accountName,
      accountType: values.accountType,
      industry: values.industry || null,
      billingCity: values.billingCity || null,
      billingState: values.billingState || null,
      phone: values.phone || null,
      email: values.email || null,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>New account</DialogTitle></DialogHeader>
        <form onSubmit={form.handleSubmit(submit)} className="grid grid-cols-2 gap-3">
          <div className="col-span-2">
            <Label>Account name *</Label>
            <Input {...form.register("accountName")} data-testid="input-account-name" />
            {form.formState.errors.accountName && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.accountName.message}</p>
            )}
            <FieldError name="accountName" error={create.error} />
          </div>
          <div>
            <Label>Type</Label>
            <Select
              value={form.watch("accountType")}
              onValueChange={(v) => form.setValue("accountType", v as AccountFormValues["accountType"])}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="customer">Customer</SelectItem>
                <SelectItem value="prospect">Prospect</SelectItem>
                <SelectItem value="partner">Partner</SelectItem>
                <SelectItem value="vendor">Vendor</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Industry</Label>
            <Input {...form.register("industry")} />
          </div>
          <div>
            <Label>City</Label>
            <Input {...form.register("billingCity")} />
          </div>
          <div>
            <Label>State</Label>
            <Input {...form.register("billingState")} />
          </div>
          <div>
            <Label>Phone</Label>
            <Input {...form.register("phone")} />
          </div>
          <div>
            <Label>Email</Label>
            <Input type="email" {...form.register("email")} />
            {form.formState.errors.email && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.email.message}</p>
            )}
          </div>
          {create.error && !apiFieldErrors(create.error) && (
            <p className="col-span-2 text-xs text-destructive">{apiErrorMessage(create.error)}</p>
          )}
          <DialogFooter className="col-span-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={create.isPending} data-testid="button-save-account">
              {create.isPending ? "Saving…" : "Create account"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
