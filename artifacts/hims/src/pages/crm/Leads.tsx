/**
 * /crm/leads — list with filters, click-through detail drawer, create
 * dialog, edit dialog, manual reassign and "Convert to account+deal".
 */
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Plus, Search, RefreshCw, ArrowRightCircle, Pencil, Users, UserCog } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { useAssignLead, useLead, useLeadActivities, useLeads } from "@/lib/crm/hooks";
import { authFetch } from "@/lib/authFetch";
import type { CrmLead } from "@/lib/crm/api";
import {
  EmptyState, ErrorState, Loading, PageBody, PageHeader, StatusBadge,
  formatDate, formatDateTime, formatMoney, apiErrorMessage,
} from "./components/shared";
import { CrmSubNav } from "./components/CrmSubNav";
import { LeadDialog } from "./components/LeadDialog";
import { ConvertLeadDialog } from "./components/ConvertLeadDialog";

const STATUS_OPTIONS = ["", "new", "contacted", "qualified", "unqualified", "converted"];
const RATING_OPTIONS = ["", "hot", "warm", "cold"];

interface AssignableUser {
  id: number;
  username: string;
  fullName?: string | null;
  full_name?: string | null;
  role?: string | null;
}

function userLabel(u: AssignableUser): string {
  return u.fullName || u.full_name || u.username;
}

// Owner picker. The shared `/admin/users` listing is admin-RBAC gated, so
// non-admin CRM operators get 403. We try it anyway (admins benefit from a
// typeahead) but treat any non-200 as "no list available" and fall back to a
// numeric user-id input in the dialog. Follow-up #559 tracks adding a
// CRM-scoped owner endpoint.
function useAssignableUsers() {
  const API = (import.meta as { env: { VITE_API_BASE_URL?: string } }).env.VITE_API_BASE_URL || "/api";
  return useQuery<AssignableUser[]>({
    queryKey: ["crm", "assignable-users"],
    queryFn: async () => {
      const res = await authFetch(`${API}/admin/users`);
      if (!res.ok) return [];
      const json = await res.json();
      const arr: AssignableUser[] = Array.isArray(json) ? json : (json.rows || json.users || []);
      return arr.filter(u => u.id != null && u.username);
    },
    staleTime: 60_000,
    retry: false,
  });
}

export default function CrmLeads() {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string>("");
  const [rating, setRating] = useState<string>("");
  const [openCreate, setOpenCreate] = useState(false);
  const [editLead, setEditLead] = useState<CrmLead | null>(null);
  const [convertLead, setConvertLead] = useState<CrmLead | null>(null);
  const [reassignLead, setReassignLead] = useState<CrmLead | null>(null);
  const [detailId, setDetailId] = useState<number | null>(null);

  const params = useMemo(() => {
    const p: Record<string, unknown> = {};
    if (search) p.q = search;
    if (status) p.status = status;
    if (rating) p.rating = rating;
    return p;
  }, [search, status, rating]);

  const query = useLeads(params);

  const rows = query.data?.rows ?? [];

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Leads"
        description="Inbound prospects waiting to be qualified and converted into accounts."
        actions={
          <>
            <Button variant="outline" onClick={() => query.refetch()} data-testid="button-refresh-leads">
              <RefreshCw className="h-4 w-4 mr-1.5" /> Refresh
            </Button>
            <Button onClick={() => { setEditLead(null); setOpenCreate(true); }} data-testid="button-new-lead">
              <Plus className="h-4 w-4 mr-1.5" /> New lead
            </Button>
          </>
        }
      />
      <CrmSubNav />
      <PageBody>
        <Card className="mb-4">
          <CardContent className="flex flex-wrap gap-3 p-3">
            <div className="relative min-w-[220px] flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search by name, company, phone, email…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-8"
                data-testid="input-search-leads"
              />
            </div>
            <Select value={status || "__all"} onValueChange={(v) => setStatus(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[160px]" data-testid="select-status">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map(s => (
                  <SelectItem key={s || "__all"} value={s || "__all"}>{s ? s : "All statuses"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={rating || "__all"} onValueChange={(v) => setRating(v === "__all" ? "" : v)}>
              <SelectTrigger className="w-[140px]" data-testid="select-rating">
                <SelectValue placeholder="Rating" />
              </SelectTrigger>
              <SelectContent>
                {RATING_OPTIONS.map(r => (
                  <SelectItem key={r || "__all"} value={r || "__all"}>{r ? r : "Any rating"}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardContent>
        </Card>

        {query.isLoading ? <Loading /> :
         query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> :
         rows.length === 0 ? (
           <EmptyState
             title="No leads yet"
             description="Capture inbound prospects with the New lead button or import them from a campaign."
             action={
               <Button onClick={() => setOpenCreate(true)} size="sm">
                 <Plus className="h-4 w-4 mr-1.5" /> New lead
               </Button>
             }
           />
         ) : (
          <Card>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Lead #</TableHead>
                  <TableHead>Name / Company</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Rating</TableHead>
                  <TableHead>Owner</TableHead>
                  <TableHead className="text-right">Estimated value</TableHead>
                  <TableHead>AI score</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id} data-testid={`row-lead-${row.id}`}>
                    <TableCell className="font-mono text-xs">{row.leadNumber || `#${row.id}`}</TableCell>
                    <TableCell>
                      <button
                        className="text-left"
                        onClick={() => setDetailId(row.id)}
                        data-testid={`link-lead-${row.id}`}
                      >
                        <div className="font-medium text-foreground">{row.leadName}</div>
                        {row.companyName && (
                          <div className="text-xs text-muted-foreground">{row.companyName}</div>
                        )}
                      </button>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{row.leadSource || "—"}</TableCell>
                    <TableCell><StatusBadge value={row.leadStatus} /></TableCell>
                    <TableCell>
                      {row.leadRating ? (
                        <Badge variant="outline" className="capitalize">{row.leadRating}</Badge>
                      ) : "—"}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground" data-testid={`cell-owner-${row.id}`}>
                      {row.assignedToName || (row.assignedTo ? `User #${row.assignedTo}` : "—")}
                    </TableCell>
                    <TableCell className="text-right">{formatMoney(row.estimatedValue)}</TableCell>
                    <TableCell>
                      {row.aiScore != null ? (
                        <span className="text-xs">
                          <span className="font-mono">{row.aiScore}</span>
                          {row.aiScoreGrade && <span className="ml-1 text-muted-foreground">{row.aiScoreGrade}</span>}
                        </span>
                      ) : (
                        // Spec rule 5 — when AI is disabled, show the rule-based fallback
                        // value (rating) rather than an empty/error state.
                        <span className="text-xs text-muted-foreground capitalize">{row.leadRating || "n/a"}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEditLead(row)} data-testid={`button-edit-lead-${row.id}`}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setReassignLead(row)}
                          data-testid={`button-reassign-lead-${row.id}`}
                        >
                          <UserCog className="h-3.5 w-3.5" />
                        </Button>
                        {row.leadStatus !== "converted" && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setConvertLead(row)}
                            data-testid={`button-convert-lead-${row.id}`}
                          >
                            <ArrowRightCircle className="h-3.5 w-3.5 mr-1" /> Convert
                          </Button>
                        )}
                        {row.convertedAccountId && (
                          <Link
                            href={`/crm/accounts/${row.convertedAccountId}`}
                            className="inline-flex items-center text-xs text-primary hover:underline px-1.5"
                          >
                            <Users className="h-3 w-3 mr-1" /> Account
                          </Link>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        )}
      </PageBody>

      {(openCreate || editLead) && (
        <LeadDialog
          open={openCreate || !!editLead}
          onOpenChange={(next) => { if (!next) { setOpenCreate(false); setEditLead(null); } }}
          lead={editLead}
        />
      )}

      <ConvertLeadDialog
        open={!!convertLead}
        onOpenChange={(next) => { if (!next) setConvertLead(null); }}
        lead={convertLead}
      />

      <ReassignLeadDialog
        lead={reassignLead}
        onClose={() => setReassignLead(null)}
      />

      <LeadDetail
        leadId={detailId}
        onClose={() => setDetailId(null)}
        onEdit={(lead) => { setDetailId(null); setEditLead(lead); }}
        onConvert={(lead) => { setDetailId(null); setConvertLead(lead); }}
        onReassign={(lead) => { setDetailId(null); setReassignLead(lead); }}
      />
    </div>
  );
}

function ReassignLeadDialog({ lead, onClose }: { lead: CrmLead | null; onClose: () => void }) {
  const users = useAssignableUsers();
  const hasUserList = (users.data?.length ?? 0) > 0;
  const [userId, setUserId] = useState<string>("");
  const assign = useAssignLead({
    onSuccess: () => onClose(),
  });

  useEffect(() => {
    if (lead) setUserId(lead.assignedTo ? String(lead.assignedTo) : "");
  }, [lead]);

  if (!lead) return null;

  return (
    <Dialog open={!!lead} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reassign lead</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Reassign <span className="font-medium text-foreground">{lead.leadName}</span> to a new owner.
          </p>
          <div>
            <Label>Owner</Label>
            {hasUserList ? (
              <Select value={userId} onValueChange={setUserId}>
                <SelectTrigger data-testid="select-reassign-owner">
                  <SelectValue placeholder={users.isLoading ? "Loading users…" : "Select owner"} />
                </SelectTrigger>
                <SelectContent>
                  {users.data?.map(u => (
                    <SelectItem key={u.id} value={String(u.id)}>{userLabel(u)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <>
                <Input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  placeholder="User ID"
                  data-testid="input-reassign-owner-id"
                />
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Enter the numeric user ID of the new owner.
                </p>
              </>
            )}
          </div>
          {assign.error && (
            <p className="text-xs text-destructive">{apiErrorMessage(assign.error, "Reassignment failed")}</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!userId || assign.isPending}
            onClick={() => assign.mutate({ id: lead.id, userId: Number(userId) })}
            data-testid="button-confirm-reassign"
          >
            {assign.isPending ? "Reassigning…" : "Reassign"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LeadDetail({
  leadId,
  onClose,
  onEdit,
  onConvert,
  onReassign,
}: {
  leadId: number | null;
  onClose: () => void;
  onEdit: (lead: CrmLead) => void;
  onConvert: (lead: CrmLead) => void;
  onReassign: (lead: CrmLead) => void;
}) {
  const lead = useLead(leadId);
  const activities = useLeadActivities(leadId);
  const open = !!leadId;

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-lg overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{lead.data?.leadName || "Lead"}</SheetTitle>
          <SheetDescription>{lead.data?.companyName || ""}</SheetDescription>
        </SheetHeader>
        {lead.isLoading && <Loading />}
        {lead.isError && <ErrorState error={lead.error} />}
        {lead.data && (
          <div className="space-y-4 mt-4">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <Field label="Lead #" value={lead.data.leadNumber} />
              <Field label="Status" value={<StatusBadge value={lead.data.leadStatus} />} />
              <Field label="Source" value={lead.data.leadSource} />
              <Field label="Rating" value={lead.data.leadRating} />
              <Field label="Owner" value={lead.data.assignedToName || (lead.data.assignedTo ? `User #${lead.data.assignedTo}` : null)} />
              <Field label="Phone" value={lead.data.phone} />
              <Field label="Email" value={lead.data.email} />
              <Field label="City" value={lead.data.city} />
              <Field label="State" value={lead.data.state} />
              <Field label="Product" value={lead.data.productInterest} />
              <Field label="Estimated value" value={formatMoney(lead.data.estimatedValue)} />
            </div>
            {lead.data.aiNextAction && (
              <Card>
                <CardContent className="p-3">
                  <p className="text-xs uppercase tracking-wide text-muted-foreground">AI suggestion</p>
                  <p className="text-sm mt-1">{lead.data.aiNextAction}</p>
                </CardContent>
              </Card>
            )}
            {lead.data.description && (
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground mb-1">Notes</p>
                <p className="text-sm whitespace-pre-wrap">{lead.data.description}</p>
              </div>
            )}
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground mb-2">Activities</p>
              {activities.isLoading ? (
                <Loading />
              ) : activities.data?.rows.length ? (
                <ul className="space-y-2">
                  {activities.data.rows.map((a) => (
                    <li key={a.id} className="rounded-md border border-border p-2 text-sm">
                      <div className="flex justify-between">
                        <span className="font-medium">{a.subject || a.activityType || "Activity"}</span>
                        <span className="text-xs text-muted-foreground">{formatDateTime(a.performedAt || a.createdAt)}</span>
                      </div>
                      {a.description && <p className="text-xs text-muted-foreground mt-1">{a.description}</p>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-muted-foreground">No activities logged yet.</p>
              )}
            </div>
            <p className="text-xs text-muted-foreground">Created {formatDate(lead.data.createdAt)}</p>
          </div>
        )}
        {lead.data && (
          <SheetFooter className="mt-4 flex-row gap-2">
            <Button variant="outline" onClick={() => onEdit(lead.data!)}>Edit</Button>
            <Button variant="outline" onClick={() => onReassign(lead.data!)}>Reassign</Button>
            {lead.data.leadStatus !== "converted" && (
              <Button onClick={() => onConvert(lead.data!)}>Convert</Button>
            )}
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="text-sm">{value || "—"}</div>
    </div>
  );
}
