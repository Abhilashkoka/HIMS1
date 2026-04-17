import { authFetch } from "@/lib/authFetch";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { Download, FileText, Search, Filter } from "lucide-react";

const API = "/api";
function getToken() { return localStorage.getItem("hims_access_token") || ""; }
function authHeaders() { return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }; }
async function apiFetch(path: string, opts?: RequestInit) {
  const res = await authFetch(`${API}${path}`, { ...opts, headers: { ...authHeaders(), ...opts?.headers } });
  if (res.status === 401) { localStorage.removeItem("hims_access_token"); localStorage.removeItem("hims_refresh_token"); localStorage.removeItem("hims_user"); window.location.href = "/"; throw new Error("Session expired"); }
  if (!res.ok) { const err = await res.json().catch(() => ({ error: res.statusText })); throw new Error(err.error || res.statusText); }
  return res.json();
}
function formatDateTime(d: string | null) {
  if (!d) return "--";
  return new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

const ENTITY_TYPES = [
  { value: "insurance_bill", label: "Insurance Bill" },
  { value: "preauth", label: "Pre-Auth Request" },
  { value: "claim", label: "Claim Submission" },
  { value: "settlement", label: "Settlement" },
];

const ACTIONS = [
  { value: "create", label: "Created" },
  { value: "update", label: "Updated" },
  { value: "delete", label: "Deleted" },
  { value: "status_change", label: "Status Change" },
  { value: "amendment_requested", label: "Amendment Requested" },
  { value: "amendment_applied", label: "Amendment Applied" },
];

const ACTION_COLORS: Record<string, string> = {
  create: "bg-green-100 text-green-800",
  update: "bg-blue-100 text-blue-800",
  delete: "bg-red-100 text-red-800",
  status_change: "bg-purple-100 text-purple-800",
  amendment_requested: "bg-yellow-100 text-yellow-800",
  amendment_applied: "bg-orange-100 text-orange-800",
};

export default function AuditTrail() {
  const [filters, setFilters] = useState({
    entity_type: "all",
    action: "all",
    user_id: "",
    date_from: "",
    date_to: "",
  });
  const { toast } = useToast();

  const params = new URLSearchParams();
  if (filters.entity_type !== "all") params.set("entity_type", filters.entity_type);
  if (filters.action !== "all") params.set("action", filters.action);
  if (filters.user_id) params.set("user_id", filters.user_id);
  if (filters.date_from) params.set("date_from", new Date(filters.date_from).toISOString());
  if (filters.date_to) params.set("date_to", new Date(filters.date_to).toISOString());

  const trailQ = useQuery({
    queryKey: ["/fraud-audit/audit-trail", filters],
    queryFn: () => apiFetch(`/fraud-audit/audit-trail?${params}`),
  });

  const usersQ = useQuery({
    queryKey: ["/fraud-audit/users"],
    queryFn: () => apiFetch("/fraud-audit/users"),
  });

  const handleExport = async (format: "csv" | "json") => {
    try {
      const exportParams = new URLSearchParams(params);
      exportParams.set("format", format);
      const url = `${API}/fraud-audit/audit-trail/export?${exportParams}`;
      const res = await authFetch(url, { headers: authHeaders() });
      if (!res.ok) throw new Error("Export failed");

      if (format === "csv") {
        const blob = await res.blob();
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `audit_trail_${new Date().toISOString().slice(0, 10)}.csv`;
        a.click();
      } else {
        const data = await res.json();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `audit_trail_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
      }
      toast({ title: `Exported as ${format.toUpperCase()}` });
    } catch (e: any) {
      toast({ title: "Export failed", description: e.message, variant: "destructive" });
    }
  };

  const trails = trailQ.data || [];

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">TPA Audit Trail</h1>
          <p className="text-muted-foreground text-sm">Immutable log of all TPA-related entity changes</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => handleExport("csv")}>
            <Download className="h-4 w-4 mr-1" /> Export CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => handleExport("json")}>
            <FileText className="h-4 w-4 mr-1" /> Export JSON
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2"><Filter className="h-4 w-4" /> Filters</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
            <div>
              <Label className="text-xs">Entity Type</Label>
              <Select value={filters.entity_type} onValueChange={v => setFilters(p => ({ ...p, entity_type: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Entities</SelectItem>
                  {ENTITY_TYPES.map(e => <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Action</Label>
              <Select value={filters.action} onValueChange={v => setFilters(p => ({ ...p, action: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Actions</SelectItem>
                  {ACTIONS.map(a => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">User</Label>
              <Select value={filters.user_id || "all"} onValueChange={v => setFilters(p => ({ ...p, user_id: v === "all" ? "" : v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Users</SelectItem>
                  {(usersQ.data || []).map((u: any) => <SelectItem key={u.id} value={String(u.id)}>{u.full_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Date From</Label>
              <Input type="date" value={filters.date_from} onChange={e => setFilters(p => ({ ...p, date_from: e.target.value }))} />
            </div>
            <div>
              <Label className="text-xs">Date To</Label>
              <Input type="date" value={filters.date_to} onChange={e => setFilters(p => ({ ...p, date_to: e.target.value }))} />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-4">
          <div className="text-sm text-muted-foreground mb-3">{trails.length} record(s) found</div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Timestamp</TableHead>
                <TableHead>Entity</TableHead>
                <TableHead>Entity ID</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Field</TableHead>
                <TableHead>Old Value</TableHead>
                <TableHead>New Value</TableHead>
                <TableHead>User</TableHead>
                <TableHead>IP</TableHead>
                <TableHead>Reason</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {trails.map((t: any) => (
                <TableRow key={t.id}>
                  <TableCell className="text-xs whitespace-nowrap">{formatDateTime(t.created_at)}</TableCell>
                  <TableCell className="text-sm capitalize">{(t.entity_type || "").replace(/_/g, " ")}</TableCell>
                  <TableCell className="font-mono text-xs">{t.entity_id}</TableCell>
                  <TableCell><Badge className={ACTION_COLORS[t.action] || "bg-gray-100 text-gray-800"}>{t.action}</Badge></TableCell>
                  <TableCell className="text-sm">{t.field_name || "--"}</TableCell>
                  <TableCell className="text-xs max-w-[120px] truncate" title={t.old_value || ""}>{t.old_value || "--"}</TableCell>
                  <TableCell className="text-xs max-w-[120px] truncate" title={t.new_value || ""}>{t.new_value || "--"}</TableCell>
                  <TableCell className="text-sm">{t.user_full_name || t.user_name || "--"}</TableCell>
                  <TableCell className="text-xs font-mono">{t.ip_address || "--"}</TableCell>
                  <TableCell className="text-xs max-w-[150px] truncate" title={t.change_reason || ""}>{t.change_reason || "--"}</TableCell>
                </TableRow>
              ))}
              {trails.length === 0 && (
                <TableRow><TableCell colSpan={10} className="text-center text-muted-foreground py-8">No audit trail entries found</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
