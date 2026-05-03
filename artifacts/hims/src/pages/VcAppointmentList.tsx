import { useEffect, useState } from "react";
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import { usePermission } from "@/hooks/usePermission";
import { Calendar, X, Video } from "lucide-react";
import { useLocation } from "wouter";
import { VcSubNav } from "@/pages/vc/components/VcSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

interface VcApptRow {
  id: number;
  patientId: number;
  doctorId: number;
  status: string;
  scheduledAt: string;
  reasonText: string | null;
  paymentStatus: string;
  feeChargedAmount: string | null;
  currency: string;
  aiTriageFlag: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

const STATUS_OPTIONS = [
  "all",
  "scheduled",
  "checked_in",
  "in_consultation",
  "completed",
  "cancelled",
  "no_show",
] as const;

/**
 * VC Appointments admin page (Task #957 §3).
 *
 * Read-only list with cancel action. The booking screen lives in the
 * patient/receptionist booking flow; this page is the day-of overview
 * for receptionists and doctor coordinators.
 *
 * Triage flag is colour-coded so red-flag patients are immediately
 * visible without opening the appointment detail.
 */
export default function VcAppointmentList() {
  const { toast } = useToast();
  // Client-side RBAC gate. The API also re-checks via requireRbac
  // ("vc","vc_appointments",…) so this is purely UX — a user
  // without view permission cannot read or mutate appointments.
  const { can } = usePermission();
  const canView = can("vc", "view", "vc_appointments");
  const canCancel = can("vc", "void", "vc_appointments", "vc_cancellations");
  // Start session = create-or-resume vc_sessions row, requires create
  // permission on vc_sessions (same RBAC predicate the API enforces).
  const canStart = can("vc", "create", "vc_sessions");
  const [, navigate] = useLocation();
  const [rows, setRows] = useState<VcApptRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<{ doctorId: string; status: string; paymentStatus: string; fromDate: string; toDate: string }>({
    doctorId: "",
    status: "all",
    paymentStatus: "all",
    fromDate: "",
    toDate: "",
  });

  async function fetchRows() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filter.doctorId) params.set("doctorId", filter.doctorId);
      if (filter.status && filter.status !== "all") params.set("status", filter.status);
      if (filter.paymentStatus && filter.paymentStatus !== "all")
        params.set("paymentStatus", filter.paymentStatus);
      if (filter.fromDate) params.set("fromDate", new Date(filter.fromDate).toISOString());
      if (filter.toDate) params.set("toDate", new Date(`${filter.toDate}T23:59:59`).toISOString());
      const r = await authFetch(`${API}/vc/appointments?${params.toString()}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      setRows(j.rows ?? []);
    } catch (e) {
      toast({
        title: "Failed to load appointments",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchRows();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleCancel(id: number) {
    const reason = prompt("Cancellation reason?");
    if (!reason) return;
    try {
      const r = await authFetch(`${API}/vc/appointments/${id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.code ?? `HTTP ${r.status}`);
      }
      toast({ title: "Appointment cancelled" });
      await fetchRows();
    } catch (e) {
      toast({
        title: "Failed to cancel",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    }
  }

  function triageBadge(flag: string | null) {
    if (!flag) return <span className="text-muted-foreground">—</span>;
    const lower = flag.toLowerCase();
    let cls = "border-slate-300 bg-slate-50 text-slate-700";
    if (lower.includes("redirect") || lower.includes("emergency") || lower === "high") {
      cls = "border-red-300 bg-red-50 text-red-700";
    } else if (lower === "medium" || lower === "urgent") {
      cls = "border-amber-300 bg-amber-50 text-amber-700";
    } else if (lower === "low" || lower === "routine") {
      cls = "border-emerald-300 bg-emerald-50 text-emerald-700";
    }
    return (
      <Badge variant="outline" className={cls}>
        {flag}
      </Badge>
    );
  }

  if (!canView) {
    return (
      <div className="p-6" data-testid="vc-appointments-denied">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">VC Appointments</CardTitle>
            <CardDescription>
              You do not have permission to view virtual consultation
              appointments. Ask your administrator to grant the
              <code className="mx-1 px-1 rounded bg-muted">vc.vc_appointments.view</code>
              permission.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6" data-testid="vc-appointments">
      <VcSubNav />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Calendar className="h-7 w-7 text-sky-600" />
            VC Appointments
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Today's virtual consultations — triage urgency, payment status, and cancellation.
          </p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Filters</CardTitle>
          <CardDescription>Narrow by doctor, date, and status.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-6 gap-3 items-end">
            <div>
              <Label>Doctor ID</Label>
              <Input
                data-testid="input-vc-appt-filter-doctor"
                value={filter.doctorId}
                onChange={(e) => setFilter({ ...filter, doctorId: e.target.value })}
              />
            </div>
            <div>
              <Label>Status</Label>
              <Select
                value={filter.status}
                onValueChange={(v) => setFilter({ ...filter, status: v })}
              >
                <SelectTrigger data-testid="select-vc-appt-status">
                  <SelectValue placeholder="All" />
                </SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s}>{s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Payment</Label>
              <Select
                value={filter.paymentStatus}
                onValueChange={(v) => setFilter({ ...filter, paymentStatus: v })}
              >
                <SelectTrigger data-testid="select-vc-appt-payment-status">
                  <SelectValue placeholder="All" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">all</SelectItem>
                  <SelectItem value="pending">pending (unpaid)</SelectItem>
                  <SelectItem value="paid">paid</SelectItem>
                  <SelectItem value="covered_by_subscription">covered by subscription</SelectItem>
                  <SelectItem value="payment_failed">payment failed</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>From</Label>
              <Input
                type="date"
                data-testid="input-vc-appt-filter-from"
                value={filter.fromDate}
                onChange={(e) => setFilter({ ...filter, fromDate: e.target.value })}
              />
            </div>
            <div>
              <Label>To</Label>
              <Input
                type="date"
                data-testid="input-vc-appt-filter-to"
                value={filter.toDate}
                onChange={(e) => setFilter({ ...filter, toDate: e.target.value })}
              />
            </div>
            <div>
              <Button
                variant="outline"
                onClick={fetchRows}
                disabled={loading}
                data-testid="btn-vc-appt-refresh"
                className="w-full"
              >
                {loading ? "Loading…" : "Refresh"}
              </Button>
            </div>
          </div>
          <Separator className="my-4" />
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>ID</TableHead>
                <TableHead>Patient</TableHead>
                <TableHead>Doctor</TableHead>
                <TableHead>When</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Triage</TableHead>
                <TableHead>Payment</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-muted-foreground py-6">
                    No appointments match these filters.
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((a) => (
                  <TableRow key={a.id} data-testid={`row-vc-appt-${a.id}`}>
                    <TableCell>{a.id}</TableCell>
                    <TableCell>{a.patientId}</TableCell>
                    <TableCell>{a.doctorId}</TableCell>
                    <TableCell>{new Date(a.scheduledAt).toLocaleString()}</TableCell>
                    <TableCell>
                      <Badge variant={a.status === "scheduled" ? "outline" : "secondary"}>
                        {a.status}
                      </Badge>
                    </TableCell>
                    <TableCell>{triageBadge(a.aiTriageFlag)}</TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        data-testid={`badge-vc-payment-${a.id}`}
                        className={
                          a.paymentStatus === "paid"
                            ? "border-emerald-300 bg-emerald-50 text-emerald-700"
                            : a.paymentStatus === "covered_by_subscription"
                              ? "border-sky-300 bg-sky-50 text-sky-700"
                              : a.paymentStatus === "payment_failed"
                                ? "border-red-300 bg-red-50 text-red-700"
                                : "border-amber-300 bg-amber-50 text-amber-700"
                        }
                      >
                        {a.paymentStatus}
                      </Badge>
                      {a.feeChargedAmount && (
                        <span className="ml-2 text-xs text-muted-foreground">
                          {a.currency} {a.feeChargedAmount}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {!["cancelled", "completed", "no_show"].includes(a.status) && canStart && (
                        <Button
                          size="sm"
                          variant="default"
                          onClick={() => navigate(`/vc/room/${a.id}`)}
                          data-testid={`btn-vc-appt-start-${a.id}`}
                          className="mr-1"
                        >
                          <Video className="h-4 w-4 mr-1" />
                          Start
                        </Button>
                      )}
                      {!["cancelled", "completed", "no_show"].includes(a.status) && canCancel && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleCancel(a.id)}
                          data-testid={`btn-vc-appt-cancel-${a.id}`}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
