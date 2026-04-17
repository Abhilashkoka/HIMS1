import { authFetch } from "@/lib/authFetch";
import React from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { LayoutDashboard, Banknote, CreditCard, Smartphone, TrendingUp, Users } from "lucide-react";

const API = "/api";
function getToken() { return localStorage.getItem("hims_access_token") || ""; }
function authHeaders() { return { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }; }
async function apiFetch(path: string, opts?: RequestInit) {
  const res = await authFetch(`${API}${path}`, { ...opts, headers: { ...authHeaders(), ...opts?.headers } });
  if (!res.ok) { const err = await res.json().catch(() => ({ error: res.statusText })); throw new Error(err.error || res.statusText); }
  return res.json();
}

function formatCurrency(n: number | string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(Number(n || 0));
}

export function CounterDashboard() {
  const { data: dashboard } = useQuery({
    queryKey: ["counter-dashboard"],
    queryFn: () => apiFetch("/billing/engine/counter-dashboard"),
    refetchInterval: 30000,
  });

  const counters = dashboard?.counters || [];
  const summary = dashboard?.branchSummary || {};
  const pendingApprovals = dashboard?.pendingApprovals || [];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
        <SummaryCard label="Total Shifts" value={summary.total_shifts || 0} icon={Users} />
        <SummaryCard label="Total Collection" value={formatCurrency(summary.total_collection)} icon={TrendingUp} />
        <SummaryCard label="Cash" value={formatCurrency(summary.total_cash)} icon={Banknote} />
        <SummaryCard label="UPI" value={formatCurrency(summary.total_upi)} icon={Smartphone} />
        <SummaryCard label="Card" value={formatCurrency(summary.total_card)} icon={CreditCard} />
        <SummaryCard label="Other" value={formatCurrency(summary.total_other)} icon={Banknote} />
        <SummaryCard label="Receipts" value={summary.total_receipts || 0} icon={LayoutDashboard} />
      </div>

      {pendingApprovals.length > 0 && (
        <Card className="border-yellow-200">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2 text-yellow-700">
              Pending Supervisor Approvals ({pendingApprovals.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Shift #</TableHead>
                  <TableHead>Counter</TableHead>
                  <TableHead>Cashier</TableHead>
                  <TableHead className="text-right">Variance</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pendingApprovals.map((s: any) => (
                  <TableRow key={s.id}>
                    <TableCell className="font-mono">#{s.id}</TableCell>
                    <TableCell>{s.counter_name}</TableCell>
                    <TableCell>{s.cashier_name}</TableCell>
                    <TableCell className="text-right font-semibold text-red-600">{formatCurrency(s.variance)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <LayoutDashboard className="h-5 w-5" /> Counter Status - Today
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Counter</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Shift Status</TableHead>
                <TableHead>Cashier</TableHead>
                <TableHead className="text-right">Cash</TableHead>
                <TableHead className="text-right">UPI</TableHead>
                <TableHead className="text-right">Card</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">Receipts</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {counters.map((c: any) => (
                <TableRow key={`${c.id}-${c.shift_id || 0}`}>
                  <TableCell className="font-medium">{c.counter_name}</TableCell>
                  <TableCell><Badge variant="outline">{c.counter_type}</Badge></TableCell>
                  <TableCell>
                    {c.shift_id ? (
                      <Badge className={
                        c.shift_status === "open" ? "bg-green-100 text-green-800" :
                        c.shift_status === "pending_approval" ? "bg-yellow-100 text-yellow-800" :
                        "bg-blue-100 text-blue-800"
                      }>
                        {c.shift_status}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground text-sm">No shift</span>
                    )}
                  </TableCell>
                  <TableCell>{c.cashier_name || "--"}</TableCell>
                  <TableCell className="text-right">{c.shift_id ? formatCurrency(c.total_cash) : "--"}</TableCell>
                  <TableCell className="text-right">{c.shift_id ? formatCurrency(c.total_upi) : "--"}</TableCell>
                  <TableCell className="text-right">{c.shift_id ? formatCurrency(c.total_card) : "--"}</TableCell>
                  <TableCell className="text-right font-semibold">{c.shift_id ? formatCurrency(c.total_collection) : "--"}</TableCell>
                  <TableCell className="text-right">{c.shift_id ? c.receipt_count : "--"}</TableCell>
                </TableRow>
              ))}
              {counters.length === 0 && (
                <TableRow><TableCell colSpan={9} className="text-center text-muted-foreground py-8">No counters configured.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

function SummaryCard({ label, value, icon: Icon }: { label: string; value: number | string; icon: any }) {
  return (
    <Card>
      <CardContent className="p-3">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4 text-muted-foreground" />
          <span className="text-xs text-muted-foreground">{label}</span>
        </div>
        <p className="text-lg font-semibold mt-1">{value}</p>
      </CardContent>
    </Card>
  );
}
