import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { AlertTriangle, Shield, Search, Plus, Eye, UserCheck, CheckCircle, XCircle, BarChart3, Clock } from "lucide-react";

const API = "/api";
function getToken() { return localStorage.getItem("hims_access_token") || ""; }
function authHeaders() { return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }; }
async function apiFetch(path: string, opts?: RequestInit) {
  const res = await authFetch(`${API}${path}`, { ...opts, headers: { ...authHeaders(), ...opts?.headers } });
  if (!res.ok) { const err = await res.json().catch(() => ({ error: res.statusText })); throw new Error(err.error || res.statusText); }
  return res.json();
}
function formatDate(d: string | null) {
  if (!d) return "--";
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

type Tab = "dashboard" | "alerts" | "report";
const TABS: { id: Tab; label: string; icon: any }[] = [
  { id: "dashboard", label: "Dashboard", icon: BarChart3 },
  { id: "alerts", label: "Alert List", icon: AlertTriangle },
  { id: "report", label: "Report Fraud", icon: Plus },
];

const ALERT_TYPES = [
  { value: "duplicate_claim", label: "Duplicate Claim" },
  { value: "upcoding", label: "Upcoding" },
  { value: "unbundling", label: "Unbundling" },
  { value: "inflated_billing", label: "Inflated Billing" },
  { value: "impossible_procedure", label: "Impossible Procedure" },
  { value: "excessive_duration", label: "Excessive Duration" },
  { value: "phantom_billing", label: "Phantom Billing" },
  { value: "other", label: "Other" },
];

const SEVERITY_COLORS: Record<string, string> = {
  critical: "bg-red-100 text-red-800",
  high: "bg-orange-100 text-orange-800",
  medium: "bg-yellow-100 text-yellow-800",
  low: "bg-blue-100 text-blue-800",
};

const STATUS_COLORS: Record<string, string> = {
  open: "bg-red-100 text-red-800",
  investigating: "bg-yellow-100 text-yellow-800",
  resolved: "bg-green-100 text-green-800",
};

const RESOLUTION_LABELS: Record<string, string> = {
  no_fraud: "No Fraud Found",
  corrected: "Corrected",
  reported_to_tpa: "Reported to TPA",
  escalated: "Escalated",
};

export default function FraudDashboard() {
  const { canWriteModule } = useAuth();
  const canWrite = canWriteModule("tpa_fraud");
  const [tab, setTab] = useState<Tab>("dashboard");
  const [filters, setFilters] = useState({ status: "all", alert_type: "all", severity: "all" });
  const [selectedAlert, setSelectedAlert] = useState<any>(null);
  const [showDetail, setShowDetail] = useState(false);
  const [showAssign, setShowAssign] = useState(false);
  const [showResolve, setShowResolve] = useState(false);
  const [reportForm, setReportForm] = useState({ alert_type: "", severity: "medium", description: "", bill_id: "", patient_id: "", is_anonymous: false });
  const [assignTo, setAssignTo] = useState("");
  const [resolveForm, setResolveForm] = useState({ resolution: "", resolution_notes: "" });
  const [notesText, setNotesText] = useState("");
  const { toast } = useToast();
  const qc = useQueryClient();

  const timelineQ = useQuery({
    queryKey: ["/fraud-audit/audit-trail/timeline", selectedAlert?.id],
    queryFn: () => apiFetch(`/fraud-audit/audit-trail?entity_type=fraud_alert&entity_id=${selectedAlert?.id}`),
    enabled: !!selectedAlert?.id && showDetail,
  });

  const dashQ = useQuery({ queryKey: ["/fraud-audit/alerts/dashboard"], queryFn: () => apiFetch("/fraud-audit/alerts/dashboard") });
  const alertsQ = useQuery({ queryKey: ["/fraud-audit/alerts", filters], queryFn: () => {
    const params = new URLSearchParams();
    if (filters.status !== "all") params.set("status", filters.status);
    if (filters.alert_type !== "all") params.set("alert_type", filters.alert_type);
    if (filters.severity !== "all") params.set("severity", filters.severity);
    return apiFetch(`/fraud-audit/alerts?${params}`);
  }, enabled: tab === "alerts" });
  const usersQ = useQuery({ queryKey: ["/fraud-audit/users"], queryFn: () => apiFetch("/fraud-audit/users") });
  const billsQ = useQuery({ queryKey: ["/fraud-audit/bills-lookup"], queryFn: () => apiFetch("/fraud-audit/bills-lookup"), enabled: tab === "report" });

  const reportMut = useMutation({
    mutationFn: (data: any) => apiFetch("/fraud-audit/alerts/manual", { method: "POST", body: JSON.stringify(data) }),
    onSuccess: () => { toast({ title: "Fraud alert reported successfully" }); qc.invalidateQueries({ queryKey: ["/fraud-audit"] }); setTab("alerts"); setReportForm({ alert_type: "", severity: "medium", description: "", bill_id: "", patient_id: "", is_anonymous: false }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const assignMut = useMutation({
    mutationFn: ({ id, assigned_to }: any) => apiFetch(`/fraud-audit/alerts/${id}/assign`, { method: "PATCH", body: JSON.stringify({ assigned_to }) }),
    onSuccess: () => { toast({ title: "Alert assigned" }); qc.invalidateQueries({ queryKey: ["/fraud-audit"] }); setShowAssign(false); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const notesMut = useMutation({
    mutationFn: ({ id, investigation_notes }: any) => apiFetch(`/fraud-audit/alerts/${id}/notes`, { method: "PATCH", body: JSON.stringify({ investigation_notes }) }),
    onSuccess: () => { toast({ title: "Notes updated" }); qc.invalidateQueries({ queryKey: ["/fraud-audit"] }); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const resolveMut = useMutation({
    mutationFn: ({ id, ...data }: any) => apiFetch(`/fraud-audit/alerts/${id}/resolve`, { method: "PATCH", body: JSON.stringify(data) }),
    onSuccess: () => { toast({ title: "Alert resolved" }); qc.invalidateQueries({ queryKey: ["/fraud-audit"] }); setShowResolve(false); setShowDetail(false); },
    onError: (e: any) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const dash = dashQ.data;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Fraud Detection & Alerts</h1>
          <p className="text-muted-foreground text-sm">Monitor and investigate billing fraud alerts</p>
        </div>
      </div>

      <div className="flex gap-2 border-b pb-2">
        {TABS.map(t => (
          <Button key={t.id} variant={tab === t.id ? "default" : "ghost"} size="sm" onClick={() => setTab(t.id)}>
            <t.icon className="h-4 w-4 mr-1" /> {t.label}
          </Button>
        ))}
      </div>

      {tab === "dashboard" && dash && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <Card><CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <AlertTriangle className="h-8 w-8 text-red-500" />
                <div>
                  <p className="text-2xl font-bold">{dash.summary?.total || 0}</p>
                  <p className="text-xs text-muted-foreground">Total Alerts</p>
                </div>
              </div>
            </CardContent></Card>
            <Card><CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <XCircle className="h-8 w-8 text-orange-500" />
                <div>
                  <p className="text-2xl font-bold">{dash.summary?.open_count || 0}</p>
                  <p className="text-xs text-muted-foreground">Open Alerts</p>
                </div>
              </div>
            </CardContent></Card>
            <Card><CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <Search className="h-8 w-8 text-yellow-500" />
                <div>
                  <p className="text-2xl font-bold">{dash.summary?.investigating_count || 0}</p>
                  <p className="text-xs text-muted-foreground">Under Investigation</p>
                </div>
              </div>
            </CardContent></Card>
            <Card><CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <Shield className="h-8 w-8 text-red-600" />
                <div>
                  <p className="text-2xl font-bold">{dash.summary?.critical_count || 0}</p>
                  <p className="text-xs text-muted-foreground">Critical Alerts</p>
                </div>
              </div>
            </CardContent></Card>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Card>
              <CardHeader><CardTitle className="text-base">Alerts by Type</CardTitle></CardHeader>
              <CardContent>
                {dash.byType?.length > 0 ? (
                  <div className="space-y-2">
                    {dash.byType.map((t: any) => (
                      <div key={t.alert_type} className="flex items-center justify-between py-1.5 border-b last:border-0">
                        <span className="text-sm capitalize">{(t.alert_type || "").replace(/_/g, " ")}</span>
                        <div className="flex items-center gap-2">
                          <Badge variant="outline">{t.count} total</Badge>
                          {Number(t.open_count) > 0 && <Badge className="bg-red-100 text-red-800">{t.open_count} open</Badge>}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : <p className="text-sm text-muted-foreground">No alerts yet</p>}
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">Open Alerts by Severity</CardTitle></CardHeader>
              <CardContent>
                {dash.bySeverity?.length > 0 ? (
                  <div className="space-y-2">
                    {dash.bySeverity.map((s: any) => (
                      <div key={s.severity} className="flex items-center justify-between py-1.5 border-b last:border-0">
                        <Badge className={SEVERITY_COLORS[s.severity] || ""}>{s.severity}</Badge>
                        <span className="text-sm font-medium">{s.count}</span>
                      </div>
                    ))}
                  </div>
                ) : <p className="text-sm text-muted-foreground">No open alerts</p>}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader><CardTitle className="text-base">Recent Alerts</CardTitle></CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Alert #</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Severity</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead>Bill</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(dash.recentAlerts || []).map((a: any) => (
                    <TableRow key={a.id}>
                      <TableCell className="font-mono text-xs">{a.alert_number}</TableCell>
                      <TableCell className="text-sm capitalize">{(a.alert_type || "").replace(/_/g, " ")}</TableCell>
                      <TableCell><Badge className={SEVERITY_COLORS[a.severity] || ""}>{a.severity}</Badge></TableCell>
                      <TableCell className="text-sm">{a.patient_name || "--"}</TableCell>
                      <TableCell className="text-sm font-mono">{a.bill_number || "--"}</TableCell>
                      <TableCell><Badge className={STATUS_COLORS[a.status] || ""}>{a.status}</Badge></TableCell>
                      <TableCell className="text-sm">{formatDate(a.created_at)}</TableCell>
                      <TableCell>
                        <Button variant="ghost" size="sm" onClick={() => { setSelectedAlert(a); setShowDetail(true); }}>
                          <Eye className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                  {(!dash.recentAlerts || dash.recentAlerts.length === 0) && (
                    <TableRow><TableCell colSpan={8} className="text-center text-muted-foreground py-8">No alerts found</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "alerts" && (
        <div className="space-y-4">
          <Card>
            <CardContent className="pt-4">
              <div className="flex gap-3 flex-wrap">
                <Select value={filters.status} onValueChange={v => setFilters(p => ({ ...p, status: v }))}>
                  <SelectTrigger className="w-40"><SelectValue placeholder="Status" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    <SelectItem value="open">Open</SelectItem>
                    <SelectItem value="investigating">Investigating</SelectItem>
                    <SelectItem value="resolved">Resolved</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={filters.alert_type} onValueChange={v => setFilters(p => ({ ...p, alert_type: v }))}>
                  <SelectTrigger className="w-48"><SelectValue placeholder="Type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Types</SelectItem>
                    {ALERT_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Select value={filters.severity} onValueChange={v => setFilters(p => ({ ...p, severity: v }))}>
                  <SelectTrigger className="w-40"><SelectValue placeholder="Severity" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Severity</SelectItem>
                    <SelectItem value="critical">Critical</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="low">Low</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="pt-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Alert #</TableHead>
                    <TableHead>Type</TableHead>
                    <TableHead>Severity</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Patient</TableHead>
                    <TableHead>Bill</TableHead>
                    <TableHead>Assigned To</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(alertsQ.data || []).map((a: any) => (
                    <TableRow key={a.id}>
                      <TableCell className="font-mono text-xs">{a.alert_number}</TableCell>
                      <TableCell className="text-sm capitalize">{(a.alert_type || "").replace(/_/g, " ")}</TableCell>
                      <TableCell><Badge className={SEVERITY_COLORS[a.severity] || ""}>{a.severity}</Badge></TableCell>
                      <TableCell className="text-sm capitalize">{a.source}</TableCell>
                      <TableCell className="text-sm">{a.patient_name || "--"}</TableCell>
                      <TableCell className="text-sm font-mono">{a.bill_number || "--"}</TableCell>
                      <TableCell className="text-sm">{a.assigned_to_name || "--"}</TableCell>
                      <TableCell><Badge className={STATUS_COLORS[a.status] || ""}>{a.status}</Badge></TableCell>
                      <TableCell className="text-sm">{formatDate(a.created_at)}</TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button variant="ghost" size="sm" onClick={() => { setSelectedAlert(a); setShowDetail(true); }}><Eye className="h-4 w-4" /></Button>
                          {canWrite && a.status !== "resolved" && (
                            <Button variant="ghost" size="sm" onClick={() => { setSelectedAlert(a); setShowAssign(true); setAssignTo(""); }}><UserCheck className="h-4 w-4" /></Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                  {(!alertsQ.data || alertsQ.data.length === 0) && (
                    <TableRow><TableCell colSpan={10} className="text-center text-muted-foreground py-8">No alerts found</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}

      {tab === "report" && (
        <Card>
          <CardHeader><CardTitle>Report Suspected Fraud</CardTitle></CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
              <div>
                <Label>Alert Type *</Label>
                <Select value={reportForm.alert_type} onValueChange={v => setReportForm(p => ({ ...p, alert_type: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select type" /></SelectTrigger>
                  <SelectContent>
                    {ALERT_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Severity</Label>
                <Select value={reportForm.severity} onValueChange={v => setReportForm(p => ({ ...p, severity: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="critical">Critical</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Related Bill</Label>
                <Select value={reportForm.bill_id} onValueChange={v => setReportForm(p => ({ ...p, bill_id: v }))}>
                  <SelectTrigger><SelectValue placeholder="Select bill (optional)" /></SelectTrigger>
                  <SelectContent>
                    {(billsQ.data || []).map((b: any) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.bill_number} - {b.patient_name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-end gap-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={reportForm.is_anonymous} onChange={e => setReportForm(p => ({ ...p, is_anonymous: e.target.checked }))} className="rounded" />
                  <span className="text-sm">Report anonymously</span>
                </label>
              </div>
              <div className="md:col-span-2">
                <Label>Description *</Label>
                <Textarea value={reportForm.description} onChange={e => setReportForm(p => ({ ...p, description: e.target.value }))} rows={4} placeholder="Describe the suspected fraud in detail..." />
              </div>
              {canWrite && <div className="md:col-span-2">
                <Button onClick={() => reportMut.mutate({ ...reportForm, bill_id: reportForm.bill_id ? Number(reportForm.bill_id) : undefined })} disabled={!reportForm.alert_type || !reportForm.description || reportMut.isPending}>
                  <Plus className="h-4 w-4 mr-1" /> Submit Report
                </Button>
              </div>}
            </div>
          </CardContent>
        </Card>
      )}

      <Dialog open={showDetail} onOpenChange={setShowDetail}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Alert Detail - {selectedAlert?.alert_number}</DialogTitle></DialogHeader>
          {selectedAlert && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div><span className="text-muted-foreground">Type:</span> <span className="capitalize ml-1">{(selectedAlert.alert_type || "").replace(/_/g, " ")}</span></div>
                <div><span className="text-muted-foreground">Severity:</span> <Badge className={`ml-1 ${SEVERITY_COLORS[selectedAlert.severity] || ""}`}>{selectedAlert.severity}</Badge></div>
                <div><span className="text-muted-foreground">Status:</span> <Badge className={`ml-1 ${STATUS_COLORS[selectedAlert.status] || ""}`}>{selectedAlert.status}</Badge></div>
                <div><span className="text-muted-foreground">Source:</span> <span className="capitalize ml-1">{selectedAlert.source}</span></div>
                <div><span className="text-muted-foreground">Patient:</span> <span className="ml-1">{selectedAlert.patient_name || "--"}</span></div>
                <div><span className="text-muted-foreground">Bill:</span> <span className="ml-1 font-mono">{selectedAlert.bill_number || "--"}</span></div>
                <div><span className="text-muted-foreground">Assigned To:</span> <span className="ml-1">{selectedAlert.assigned_to_name || "--"}</span></div>
                <div><span className="text-muted-foreground">Created:</span> <span className="ml-1">{formatDate(selectedAlert.created_at)}</span></div>
              </div>

              <div>
                <Label className="text-muted-foreground">Description</Label>
                <p className="text-sm mt-1 p-3 bg-muted rounded">{selectedAlert.description}</p>
              </div>

              {selectedAlert.detected_values && (
                <div>
                  <Label className="text-muted-foreground">Detected Values</Label>
                  <pre className="text-xs mt-1 p-3 bg-muted rounded overflow-x-auto">{JSON.stringify(selectedAlert.detected_values, null, 2)}</pre>
                </div>
              )}

              {selectedAlert.status !== "resolved" && (
                <div>
                  <Label className="text-muted-foreground">Investigation Notes</Label>
                  <Textarea value={notesText || selectedAlert.investigation_notes || ""} onChange={e => setNotesText(e.target.value)} rows={3} className="mt-1" />
                  <Button size="sm" className="mt-2" onClick={() => notesMut.mutate({ id: selectedAlert.id, investigation_notes: notesText || selectedAlert.investigation_notes })}>
                    Save Notes
                  </Button>
                </div>
              )}

              {selectedAlert.resolution && (
                <div>
                  <Label className="text-muted-foreground">Resolution</Label>
                  <p className="text-sm mt-1">{RESOLUTION_LABELS[selectedAlert.resolution] || selectedAlert.resolution}</p>
                  {selectedAlert.resolution_notes && <p className="text-sm text-muted-foreground mt-1">{selectedAlert.resolution_notes}</p>}
                  <p className="text-xs text-muted-foreground mt-1">Resolved by {selectedAlert.resolved_by_name} on {formatDate(selectedAlert.resolved_at)}</p>
                </div>
              )}

              <div>
                <Label className="text-muted-foreground flex items-center gap-1"><Clock className="h-4 w-4" /> Investigation Timeline</Label>
                <div className="mt-2 space-y-2 max-h-48 overflow-y-auto">
                  <div className="flex items-start gap-2 text-xs p-2 bg-muted rounded">
                    <div className="w-2 h-2 rounded-full bg-blue-500 mt-1 flex-shrink-0" />
                    <div><span className="font-medium">Alert Created</span> <span className="text-muted-foreground ml-1">({selectedAlert.source})</span><br /><span className="text-muted-foreground">{new Date(selectedAlert.created_at).toLocaleString()}</span></div>
                  </div>
                  {selectedAlert.assigned_at && (
                    <div className="flex items-start gap-2 text-xs p-2 bg-muted rounded">
                      <div className="w-2 h-2 rounded-full bg-yellow-500 mt-1 flex-shrink-0" />
                      <div><span className="font-medium">Assigned to {selectedAlert.assigned_to_name || "investigator"}</span><br /><span className="text-muted-foreground">{new Date(selectedAlert.assigned_at).toLocaleString()}</span></div>
                    </div>
                  )}
                  {(timelineQ.data || []).map((entry: any, idx: number) => (
                    <div key={idx} className="flex items-start gap-2 text-xs p-2 bg-muted rounded">
                      <div className="w-2 h-2 rounded-full bg-gray-500 mt-1 flex-shrink-0" />
                      <div>
                        <span className="font-medium capitalize">{(entry.action || "").replace(/_/g, " ")}</span>
                        {entry.field_name && <span className="text-muted-foreground"> — {entry.field_name}: {entry.old_value || "—"} → {entry.new_value || "—"}</span>}
                        {entry.change_reason && <span className="text-muted-foreground"> ({entry.change_reason})</span>}
                        <br /><span className="text-muted-foreground">{entry.user_name || "System"} · {new Date(entry.created_at).toLocaleString()}</span>
                      </div>
                    </div>
                  ))}
                  {selectedAlert.resolved_at && (
                    <div className="flex items-start gap-2 text-xs p-2 bg-muted rounded">
                      <div className="w-2 h-2 rounded-full bg-green-500 mt-1 flex-shrink-0" />
                      <div><span className="font-medium">Resolved — {RESOLUTION_LABELS[selectedAlert.resolution] || selectedAlert.resolution}</span><br /><span className="text-muted-foreground">{selectedAlert.resolved_by_name} · {new Date(selectedAlert.resolved_at).toLocaleString()}</span></div>
                    </div>
                  )}
                </div>
              </div>

              {canWrite && selectedAlert.status !== "resolved" && (
                <div className="flex gap-2 pt-2 border-t">
                  <Button variant="outline" size="sm" onClick={() => { setShowAssign(true); setAssignTo(""); }}>
                    <UserCheck className="h-4 w-4 mr-1" /> Assign
                  </Button>
                  <Button size="sm" onClick={() => { setShowResolve(true); setResolveForm({ resolution: "", resolution_notes: "" }); }}>
                    <CheckCircle className="h-4 w-4 mr-1" /> Resolve
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={showAssign} onOpenChange={setShowAssign}>
        <DialogContent>
          <DialogHeader><DialogTitle>Assign Alert for Investigation</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Assign To</Label>
              <Select value={assignTo} onValueChange={setAssignTo}>
                <SelectTrigger><SelectValue placeholder="Select user" /></SelectTrigger>
                <SelectContent>
                  {(usersQ.data || []).map((u: any) => (
                    <SelectItem key={u.id} value={String(u.id)}>{u.full_name} ({u.role})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button onClick={() => assignMut.mutate({ id: selectedAlert?.id, assigned_to: Number(assignTo) })} disabled={!assignTo || assignMut.isPending}>
              Assign
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={showResolve} onOpenChange={setShowResolve}>
        <DialogContent>
          <DialogHeader><DialogTitle>Resolve Alert</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Resolution *</Label>
              <Select value={resolveForm.resolution} onValueChange={v => setResolveForm(p => ({ ...p, resolution: v }))}>
                <SelectTrigger><SelectValue placeholder="Select resolution" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="no_fraud">No Fraud Found</SelectItem>
                  <SelectItem value="corrected">Corrected</SelectItem>
                  <SelectItem value="reported_to_tpa">Reported to TPA</SelectItem>
                  <SelectItem value="escalated">Escalated</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Resolution Notes</Label>
              <Textarea value={resolveForm.resolution_notes} onChange={e => setResolveForm(p => ({ ...p, resolution_notes: e.target.value }))} rows={3} />
            </div>
            <Button onClick={() => resolveMut.mutate({ id: selectedAlert?.id, ...resolveForm })} disabled={!resolveForm.resolution || resolveMut.isPending}>
              <CheckCircle className="h-4 w-4 mr-1" /> Confirm Resolution
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
