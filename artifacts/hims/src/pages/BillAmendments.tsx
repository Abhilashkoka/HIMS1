import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { FileEdit, Plus, CheckCircle, XCircle, Clock, Eye } from "lucide-react";

const API = "/api";
function getToken() { return localStorage.getItem("hims_access_token") || ""; }
function authHeaders() { return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }; }
async function apiFetch(path: string, opts?: RequestInit) {
  const res = await authFetch(`${API}${path}`, { ...opts, headers: { ...authHeaders(), ...opts?.headers } });
  if (res.status === 401) { localStorage.removeItem("hims_access_token"); localStorage.removeItem("hims_refresh_token"); localStorage.removeItem("hims_user"); window.location.href = "/"; throw new Error("Session expired"); }
  if (!res.ok) { const err = await res.json().catch(() => ({ error: res.statusText })); throw new Error(err.error || res.statusText); }
  return res.json();
}
function formatDate(d: string | null) {
  if (!d) return "--";
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}
function formatCurrency(n: number | string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n || 0));
}

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  approved: "bg-green-100 text-green-800",
  rejected: "bg-red-100 text-red-800",
};

type Tab = "queue" | "history" | "request";
const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: "queue", label: "Approval Queue", icon: Clock },
  { id: "history", label: "Amendment History", icon: FileEdit },
  { id: "request", label: "New Request", icon: Plus },
];

export default function BillAmendments() {
  const [tab, setTab] = useState<Tab>("queue");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showDetail, setShowDetail] = useState(false);
  const [selectedAmendment, setSelectedAmendment] = useState<any>(null);
  const [showReject, setShowReject] = useState(false);
  const [rejectionReason, setRejectionReason] = useState("");
  const [requestForm, setRequestForm] = useState({ bill_id: "", reason: "", field_changes: "" });
  const { toast } = useToast();
  const qc = useQueryClient();

  const params = new URLSearchParams();
  if (tab === "queue") params.set("status", "pending");
  else if (statusFilter !== "all") params.set("status", statusFilter);

  const amendmentsQ = useQuery({
    queryKey: ["/fraud-audit/amendments", tab, statusFilter],
    queryFn: () => apiFetch(`/fraud-audit/amendments?${params}`),
  });

  const billsQ = useQuery({
    queryKey: ["/fraud-audit/bills-lookup"],
    queryFn: () => apiFetch("/fraud-audit/bills-lookup"),
    enabled: tab === "request",
  });

  const requestMut = useMutation({
    mutationFn: (data: any) => apiFetch("/fraud-audit/amendments", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => {
      toast({ title: "Amendment request submitted" });
      qc.invalidateQueries({ queryKey: ["/fraud-audit/amendments"] });
      setTab("queue");
      setRequestForm({ bill_id: "", reason: "", field_changes: "" });
    },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const approveMut = useMutation({
    mutationFn: (id: number) => apiFetch(`/fraud-audit/amendments/${id}/approve`, { method: "PATCH" }),
    onSuccess: () => { toast({ title: "Amendment approved" }); qc.invalidateQueries({ queryKey: ["/fraud-audit/amendments"] }); setShowDetail(false); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const rejectMut = useMutation({
    mutationFn: ({ id, rejection_reason }: any) => apiFetch(`/fraud-audit/amendments/${id}/reject`, { method: "PATCH", body: JSON.stringify({ rejection_reason }) }),
    onSuccess: () => { toast({ title: "Amendment rejected" }); qc.invalidateQueries({ queryKey: ["/fraud-audit/amendments"] }); setShowReject(false); setShowDetail(false); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const amendments = amendmentsQ.data || [];

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Bill Amendments</h1>
          <p className="text-muted-foreground text-sm">Request and manage amendments to finalized insurance bills</p>
        </div>
      </div>

      <div className="flex gap-2 border-b pb-2">
        {TABS.map(t => (
          <Button key={t.id} variant={tab === t.id ? "default" : "ghost"} size="sm" onClick={() => setTab(t.id)}>
            <t.icon className="h-4 w-4 mr-1" /> {t.label}
          </Button>
        ))}
      </div>

      {(tab === "queue" || tab === "history") && (
        <div className="space-y-4">
          {tab === "history" && (
            <Card>
              <CardContent className="pt-4">
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="w-40"><SelectValue placeholder="Status" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    <SelectItem value="pending">Pending</SelectItem>
                    <SelectItem value="approved">Approved</SelectItem>
                    <SelectItem value="rejected">Rejected</SelectItem>
                  </SelectContent>
                </Select>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardContent className="pt-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Amendment #</TableHead>
                    <TableHead>Bill</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead>Bill Amount</TableHead>
                    <TableHead>Requested By</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {amendments.map((a: any) => (
                    <TableRow key={a.id}>
                      <TableCell className="font-mono text-xs">{a.amendment_number}</TableCell>
                      <TableCell className="font-mono text-sm">{a.bill_number}</TableCell>
                      <TableCell className="text-sm">{a.patient_name} <span className="text-xs text-muted-foreground">({a.mrn})</span></TableCell>
                      <TableCell className="text-sm">{formatCurrency(a.total_billed_amount)}</TableCell>
                      <TableCell className="text-sm">{a.requested_by_name || "--"}</TableCell>
                      <TableCell className="text-sm">{formatDate(a.requested_at)}</TableCell>
                      <TableCell><Badge className={STATUS_COLORS[a.status] || ""}>{a.status}</Badge></TableCell>
                      <TableCell>
                        <Button variant="ghost" size="sm" onClick={() => { setSelectedAmendment(a); setShowDetail(true); }}>
                          <Eye className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                  {amendments.length === 0 && (
                    <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-8">
                      {tab === "queue" ? "No pending amendments" : "No amendment records found"}
                    </TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "request" && (
        <Card>
          <CardHeader><CardTitle>Request Bill Amendment</CardTitle></CardHeader>
          <CardContent>
            <div className="max-w-2xl space-y-4">
              <div>
                <Label>Select Bill *</Label>
                <Select value={requestForm.bill_id} onValueChange={v => setRequestForm(p => ({ ...p, bill_id: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select a finalized bill" /></SelectTrigger>
                  <SelectContent>
                    {(billsQ.data || []).filter((b: any) => ["generated", "submitted", "approved", "settled"].includes(b.status)).map((b: any) => (
                      <SelectItem key={b.id} value={String(b.id)}>
                        {b.bill_number} - {b.patient_name} ({b.mrn}) - {b.status}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Reason for Amendment *</Label>
                <Textarea value={requestForm.reason} onChange={e => setRequestForm(p => ({ ...p, reason: e.target.value }))} rows={4} placeholder="Explain why this bill needs to be amended..." />
              </div>
              <div>
                <Label>Field Changes (optional JSON)</Label>
                <Textarea value={requestForm.field_changes} onChange={e => setRequestForm(p => ({ ...p, field_changes: e.target.value }))} rows={3} placeholder='[{"field":"total_billed_amount","oldValue":50000,"newValue":45000}]' className="font-mono text-xs" />
              </div>
              <Button onClick={() => {
                let fieldChanges = undefined;
                if (requestForm.field_changes) {
                  try { fieldChanges = JSON.parse(requestForm.field_changes); } catch { toast({ title: "Invalid JSON in field changes", variant: "destructive" }); return; }
                }
                requestMut.mutate({ bill_id: Number(requestForm.bill_id), reason: requestForm.reason, field_changes: fieldChanges });
              }} disabled={!requestForm.bill_id || !requestForm.reason || requestMut.isPending}>
                <Plus className="h-4 w-4 mr-1" /> Submit Amendment Request
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Dialog open={showDetail} onOpenChange={setShowDetail}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>Amendment Detail - {selectedAmendment?.amendment_number}</DialogTitle></DialogHeader>
          {selectedAmendment && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><span className="text-muted-foreground">Bill:</span> <span className="ml-1 font-mono">{selectedAmendment.bill_number}</span></div>
                <div><span className="text-muted-foreground">Bill Status:</span> <span className="ml-1 capitalize">{selectedAmendment.bill_status}</span></div>
                <div><span className="text-muted-foreground">Patient:</span> <span className="ml-1">{selectedAmendment.patient_name}</span></div>
                <div><span className="text-muted-foreground">Amount:</span> <span className="ml-1">{formatCurrency(selectedAmendment.total_billed_amount)}</span></div>
                <div><span className="text-muted-foreground">Requested By:</span> <span className="ml-1">{selectedAmendment.requested_by_name || "--"}</span></div>
                <div><span className="text-muted-foreground">Requested On:</span> <span className="ml-1">{formatDate(selectedAmendment.requested_at)}</span></div>
                <div><span className="text-muted-foreground">Status:</span> <Badge className={`ml-1 ${STATUS_COLORS[selectedAmendment.status] || ""}`}>{selectedAmendment.status}</Badge></div>
              </div>

              <div>
                <Label className="text-muted-foreground">Reason</Label>
                <p className="text-sm mt-1 p-3 bg-muted rounded">{selectedAmendment.reason}</p>
              </div>

              {selectedAmendment.field_changes && (
                <div>
                  <Label className="text-muted-foreground">Proposed Changes</Label>
                  <pre className="text-xs mt-1 p-3 bg-muted rounded overflow-x-auto">
                    {JSON.stringify(typeof selectedAmendment.field_changes === "string" ? JSON.parse(selectedAmendment.field_changes) : selectedAmendment.field_changes, null, 2)}
                  </pre>
                </div>
              )}

              {selectedAmendment.status === "approved" && (
                <div className="text-sm">
                  <p className="text-green-700">Approved by {selectedAmendment.approved_by_name} on {formatDate(selectedAmendment.approved_at)}</p>
                </div>
              )}

              {selectedAmendment.status === "rejected" && (
                <div className="text-sm">
                  <p className="text-red-700">Rejected by {selectedAmendment.rejected_by_name} on {formatDate(selectedAmendment.rejected_at)}</p>
                  {selectedAmendment.rejection_reason && <p className="text-muted-foreground mt-1">Reason: {selectedAmendment.rejection_reason}</p>}
                </div>
              )}

              {selectedAmendment.status === "pending" && (
                <div className="flex gap-2 pt-2 border-t">
                  <Button onClick={() => approveMut.mutate(selectedAmendment.id)} disabled={approveMut.isPending} className="bg-green-600 hover:bg-green-700">
                    <CheckCircle className="h-4 w-4 mr-1" /> Approve
                  </Button>
                  <Button variant="destructive" onClick={() => { setShowReject(true); setRejectionReason(""); }}>
                    <XCircle className="h-4 w-4 mr-1" /> Reject
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showReject} onOpenChange={setShowReject}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reject Amendment</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Rejection Reason *</Label>
              <Textarea value={rejectionReason} onChange={e => setRejectionReason(e.target.value)} rows={3} placeholder="Explain why this amendment is being rejected..." />
            </div>
            <Button variant="destructive" onClick={() => rejectMut.mutate({ id: selectedAmendment?.id, rejection_reason: rejectionReason })} disabled={!rejectionReason || rejectMut.isPending}>
              <XCircle className="h-4 w-4 mr-1" /> Confirm Rejection
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
