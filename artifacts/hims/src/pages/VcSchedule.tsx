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
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import { usePermission } from "@/hooks/usePermission";
import { CalendarPlus, Trash2, Video } from "lucide-react";
import { VcSubNav } from "@/pages/vc/components/VcSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

interface VcSlotRow {
  id: number;
  doctorId: number;
  slotDate: string;
  startAt: string;
  endAt: string;
  durationMins: number;
  status: string;
  feeAmount: string | null;
  currency: string;
}

/**
 * VC Schedule admin page (Task #957 §2).
 *
 * Read-and-create UI over `GET /vc/slots` and `POST /vc/slots`.
 * Receptionists / doctor coordinators publish a single slot or a
 * full-day grid here; the booking flow (`POST /vc/appointments`) is
 * exercised separately from the patient/booking screens.
 *
 * The form validates lightly client-side; the server is the source of
 * truth for slot conflicts + RBAC. Cancellations route through
 * `DELETE /vc/slots/:id` (open/reserved only — booked slots must be
 * cancelled via the appointment).
 */
export default function VcSchedule() {
  const { toast } = useToast();
  // Client-side RBAC gate. The API also re-checks via requireRbac
  // ("vc","vc_slots",…) so this is purely UX — a user without view
  // permission still cannot read or mutate slots, but rendering a
  // permission-denied surface is friendlier than letting them load
  // the page and watch every API call 403.
  const { can } = usePermission();
  const canView = can("vc", "view", "vc_slots");
  const canCreate = can("vc", "create", "vc_slots", "vc_publish_slots");
  const canCancel = can("vc", "void", "vc_slots", "vc_block_slots");
  const [rows, setRows] = useState<VcSlotRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<{ doctorId: string; fromDate: string; toDate: string }>({
    doctorId: "",
    fromDate: "",
    toDate: "",
  });
  const [form, setForm] = useState<{
    doctorId: string;
    slotDate: string;
    startTime: string;
    endTime: string;
    durationMins: string;
    feeAmount: string;
    currency: string;
  }>({
    doctorId: "",
    slotDate: "",
    startTime: "",
    endTime: "",
    durationMins: "15",
    feeAmount: "",
    currency: "INR",
  });
  const [submitting, setSubmitting] = useState(false);

  async function fetchRows() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (filter.doctorId) params.set("doctorId", filter.doctorId);
      if (filter.fromDate) params.set("fromDate", filter.fromDate);
      if (filter.toDate) params.set("toDate", filter.toDate);
      const r = await authFetch(`${API}/vc/slots?${params.toString()}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      setRows(j.rows ?? []);
    } catch (e) {
      toast({
        title: "Failed to load slots",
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

  async function handleCreate() {
    if (!form.doctorId || !form.slotDate || !form.startTime || !form.endTime) {
      toast({
        title: "Missing fields",
        description: "Doctor, date, start, and end are required.",
        variant: "destructive",
      });
      return;
    }
    setSubmitting(true);
    try {
      const startAt = new Date(`${form.slotDate}T${form.startTime}:00`).toISOString();
      const endAt = new Date(`${form.slotDate}T${form.endTime}:00`).toISOString();
      const body = {
        slots: [
          {
            doctorId: Number(form.doctorId),
            slotDate: form.slotDate,
            startAt,
            endAt,
            durationMins: Number(form.durationMins) || 15,
            feeAmount: form.feeAmount || undefined,
            currency: form.currency || "INR",
          },
        ],
      };
      const r = await authFetch(`${API}/vc/slots`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.code ?? `HTTP ${r.status}`);
      }
      toast({ title: "Slot created" });
      setForm({ ...form, startTime: "", endTime: "" });
      await fetchRows();
    } catch (e) {
      toast({
        title: "Failed to create slot",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(id: number) {
    if (!confirm(`Cancel slot #${id}?`)) return;
    try {
      const r = await authFetch(`${API}/vc/slots/${id}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Cancelled via VC Schedule UI" }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.code ?? `HTTP ${r.status}`);
      }
      toast({ title: "Slot cancelled" });
      await fetchRows();
    } catch (e) {
      toast({
        title: "Failed to cancel",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    }
  }

  if (!canView) {
    return (
      <div className="p-6" data-testid="vc-schedule-denied">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">VC Schedule</CardTitle>
            <CardDescription>
              You do not have permission to view virtual consultation slots.
              Ask your administrator to grant the
              <code className="mx-1 px-1 rounded bg-muted">vc.vc_slots.view</code>
              permission.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6" data-testid="vc-schedule">
      <VcSubNav />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Video className="h-7 w-7 text-sky-600" />
            VC Schedule
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Publish and manage virtual consultation slots.
          </p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <CalendarPlus className="h-4 w-4 text-sky-600" />
            Publish a slot
          </CardTitle>
          <CardDescription>
            Doctor + start/end window. Patients see this in the booking flow once published.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-7 gap-3 items-end">
            <div className="md:col-span-1">
              <Label htmlFor="vc-slot-doctor-id">Doctor ID</Label>
              <Input
                id="vc-slot-doctor-id"
                data-testid="input-vc-slot-doctor-id"
                value={form.doctorId}
                onChange={(e) => setForm({ ...form, doctorId: e.target.value })}
                placeholder="e.g. 12"
              />
            </div>
            <div className="md:col-span-1">
              <Label htmlFor="vc-slot-date">Date</Label>
              <Input
                id="vc-slot-date"
                data-testid="input-vc-slot-date"
                type="date"
                value={form.slotDate}
                onChange={(e) => setForm({ ...form, slotDate: e.target.value })}
              />
            </div>
            <div className="md:col-span-1">
              <Label htmlFor="vc-slot-start">Start</Label>
              <Input
                id="vc-slot-start"
                data-testid="input-vc-slot-start"
                type="time"
                value={form.startTime}
                onChange={(e) => setForm({ ...form, startTime: e.target.value })}
              />
            </div>
            <div className="md:col-span-1">
              <Label htmlFor="vc-slot-end">End</Label>
              <Input
                id="vc-slot-end"
                data-testid="input-vc-slot-end"
                type="time"
                value={form.endTime}
                onChange={(e) => setForm({ ...form, endTime: e.target.value })}
              />
            </div>
            <div className="md:col-span-1">
              <Label htmlFor="vc-slot-duration">Duration (min)</Label>
              <Input
                id="vc-slot-duration"
                data-testid="input-vc-slot-duration"
                value={form.durationMins}
                onChange={(e) => setForm({ ...form, durationMins: e.target.value })}
              />
            </div>
            <div className="md:col-span-1">
              <Label htmlFor="vc-slot-fee">Fee</Label>
              <Input
                id="vc-slot-fee"
                data-testid="input-vc-slot-fee"
                value={form.feeAmount}
                onChange={(e) => setForm({ ...form, feeAmount: e.target.value })}
                placeholder="0.00"
              />
            </div>
            <div className="md:col-span-1">
              <Button
                onClick={handleCreate}
                disabled={submitting || !canCreate}
                data-testid="btn-vc-slot-create"
                className="w-full"
                title={canCreate ? undefined : "You don't have permission to publish slots"}
              >
                {submitting ? "Saving…" : "Publish"}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Slots</CardTitle>
          <CardDescription>Filter by doctor / date range, then refresh.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end mb-4">
            <div>
              <Label>Doctor ID</Label>
              <Input
                data-testid="input-vc-slot-filter-doctor"
                value={filter.doctorId}
                onChange={(e) => setFilter({ ...filter, doctorId: e.target.value })}
              />
            </div>
            <div>
              <Label>From</Label>
              <Input
                type="date"
                data-testid="input-vc-slot-filter-from"
                value={filter.fromDate}
                onChange={(e) => setFilter({ ...filter, fromDate: e.target.value })}
              />
            </div>
            <div>
              <Label>To</Label>
              <Input
                type="date"
                data-testid="input-vc-slot-filter-to"
                value={filter.toDate}
                onChange={(e) => setFilter({ ...filter, toDate: e.target.value })}
              />
            </div>
            <div>
              <Button
                variant="outline"
                onClick={fetchRows}
                disabled={loading}
                data-testid="btn-vc-slot-refresh"
                className="w-full"
              >
                {loading ? "Loading…" : "Refresh"}
              </Button>
            </div>
          </div>
          <Separator className="my-3" />
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>ID</TableHead>
                <TableHead>Doctor</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Start</TableHead>
                <TableHead>End</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Fee</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center text-muted-foreground py-6">
                    No slots in the selected window.
                  </TableCell>
                </TableRow>
              ) : (
                rows.map((s) => (
                  <TableRow key={s.id} data-testid={`row-vc-slot-${s.id}`}>
                    <TableCell>{s.id}</TableCell>
                    <TableCell>{s.doctorId}</TableCell>
                    <TableCell>{s.slotDate}</TableCell>
                    <TableCell>{new Date(s.startAt).toLocaleTimeString()}</TableCell>
                    <TableCell>{new Date(s.endAt).toLocaleTimeString()}</TableCell>
                    <TableCell>
                      <Badge variant={s.status === "open" ? "outline" : "secondary"}>
                        {s.status}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      {s.feeAmount ? `${s.currency} ${s.feeAmount}` : "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      {(s.status === "open" || s.status === "reserved") && canCancel && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleCancel(s.id)}
                          data-testid={`btn-vc-slot-cancel-${s.id}`}
                        >
                          <Trash2 className="h-4 w-4" />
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
