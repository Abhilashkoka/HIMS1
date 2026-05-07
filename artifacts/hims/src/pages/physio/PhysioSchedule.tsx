/**
 * PhysioSchedule — Phase 13 (Task #1011).
 *
 * Calendar + day list for physio appointments. Combines:
 *   • Day picker + week-strip overview (counts per day)
 *   • Per-day list of appointments grouped by time
 *   • New booking dialog (no episode required — receptionist flow)
 *   • Inline cancel
 *
 * Booking flows from referral / episode detail pages also POST to
 * the same `physioApi.createAppointment` so the audit trail is
 * single-sourced.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearch } from "wouter";
import { CalendarDays, Pencil, Plus, RefreshCw, X } from "lucide-react";
import {
  physioApi,
  type AppointmentStatus,
  type AppointmentType,
  type PhysioAppointment,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { PhysioSubNav } from "./components/PhysioSubNav";

const TYPE_LABEL: Record<AppointmentType, string> = {
  initial_assessment: "Initial assessment",
  session: "Session",
  progress_review: "Progress review",
  discharge: "Discharge",
};
const TYPE_BADGE: Record<AppointmentType, string> = {
  initial_assessment: "bg-blue-100 text-blue-800",
  session: "bg-emerald-100 text-emerald-800",
  progress_review: "bg-amber-100 text-amber-800",
  discharge: "bg-zinc-100 text-zinc-700",
};
const STATUS_BADGE: Record<AppointmentStatus, string> = {
  scheduled: "bg-slate-100 text-slate-800",
  completed: "bg-emerald-100 text-emerald-800",
  cancelled: "bg-rose-100 text-rose-700",
  no_show: "bg-orange-100 text-orange-800",
};

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
function shiftDay(base: string, days: number): string {
  const d = new Date(base + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return isoDate(d);
}
function fmtShortTime(t: string | null): string {
  if (!t) return "—";
  const m = t.match(/^(\d{2}):(\d{2})/);
  return m ? `${m[1]}:${m[2]}` : t;
}

export default function PhysioSchedule() {
  const { toast } = useToast();
  const today = isoDate(new Date());
  const [day, setDay] = useState(today);
  const [rows, setRows] = useState<PhysioAppointment[]>([]);
  const [weekRows, setWeekRows] = useState<PhysioAppointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | AppointmentStatus>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [editTarget, setEditTarget] = useState<PhysioAppointment | null>(null);
  const [editing, setEditing] = useState(false);
  // Task #1208 — deep-link highlight. The inbox row for a late-arrival
  // notification links here as `/physio/schedule?appointmentId=N`.
  // We resolve N to its date, jump the day picker, and briefly ring
  // the matching row so the therapist doesn't have to scan the list.
  const search = useSearch();
  const appointmentIdParam = useMemo(() => {
    const raw = new URLSearchParams(search).get("appointmentId");
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  }, [search]);
  const [highlightId, setHighlightId] = useState<number | null>(null);
  // Tracks which deep-linked id we've already resolved so manually
  // changing the day picker after the jump doesn't re-trigger the
  // lookup (which would yank the user back to the appointment's day).
  const lastResolvedRef = useRef<number | null>(null);
  const [editForm, setEditForm] = useState({
    appointmentDate: today,
    startTime: "09:00",
    durationMinutes: "30",
    physioId: "",
    appointmentType: "session" as AppointmentType,
  });
  const [form, setForm] = useState({
    patientId: "",
    physioId: "",
    episodeId: "",
    appointmentType: "session" as AppointmentType,
    appointmentDate: today,
    startTime: "09:00",
    durationMinutes: "30",
  });

  const weekStart = useMemo(() => {
    const d = new Date(day + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - d.getUTCDay());
    return isoDate(d);
  }, [day]);

  const reload = async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = { from: day, to: day };
      if (statusFilter !== "all") params.status = statusFilter;
      const r = await physioApi.listAppointments(params);
      setRows(r.appointments);
      const wr = await physioApi.listAppointments({
        from: weekStart,
        to: shiftDay(weekStart, 6),
        limit: 500,
      });
      setWeekRows(wr.appointments);
    } catch (e) {
      toast({
        title: "Could not load schedule",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, statusFilter]);

  // Task #1208 — resolve `?appointmentId=N` once per id. On a hit we
  // jump the day picker to the appointment's date and remember the
  // id so the row-render effect below can scroll it into view + ring
  // it. Cancelled rows or unknown ids fall back to today with a toast
  // so a stale notification link doesn't strand the therapist on an
  // empty day. We don't clear the URL — keeping the param lets the
  // therapist refresh and land back on the same row, and the
  // `lastResolvedRef` guard prevents re-firing on subsequent renders.
  useEffect(() => {
    if (appointmentIdParam == null) return;
    if (lastResolvedRef.current === appointmentIdParam) return;
    lastResolvedRef.current = appointmentIdParam;
    let cancelled = false;
    void (async () => {
      try {
        const appt = await physioApi.getAppointment(appointmentIdParam);
        if (cancelled) return;
        if (appt.appointmentStatus === "cancelled") {
          toast({
            title: "That appointment was cancelled",
            description: "Showing today's schedule instead.",
          });
          setHighlightId(null);
          if (day !== today) setDay(today);
          return;
        }
        setHighlightId(appt.id);
        if (appt.appointmentDate !== day) setDay(appt.appointmentDate);
      } catch (e) {
        if (cancelled) return;
        toast({
          title: "Couldn't find that appointment",
          description: "Showing today's schedule instead.",
        });
        setHighlightId(null);
        if (day !== today) setDay(today);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appointmentIdParam]);

  // Task #1208 — once the day's rows include the highlighted id,
  // scroll the row into view and let the highlight class fade after
  // a couple of seconds. The `transition-colors` on the row gives
  // the ring/background a soft fade as it's removed.
  useEffect(() => {
    if (highlightId == null) return;
    if (loading) return;
    if (!rows.some((r) => r.id === highlightId)) return;
    const scrollTimer = window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(
        `[data-testid="row-physio-appointment-${highlightId}"]`,
      );
      if (!el) return;
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        el.scrollIntoView();
      }
    }, 0);
    const clearTimer = window.setTimeout(() => setHighlightId(null), 2500);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [highlightId, loading, rows]);

  const grouped = useMemo(() => {
    return [...rows].sort((a, b) => a.startTime.localeCompare(b.startTime));
  }, [rows]);

  const weekCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const r of weekRows) {
      if (r.appointmentStatus === "cancelled") continue;
      counts[r.appointmentDate] = (counts[r.appointmentDate] ?? 0) + 1;
    }
    return counts;
  }, [weekRows]);

  const submitBooking = async () => {
    const patientId = Number(form.patientId);
    if (!Number.isFinite(patientId) || patientId <= 0) {
      toast({ title: "Patient ID required", variant: "destructive" });
      return;
    }
    const duration = Number(form.durationMinutes);
    setCreating(true);
    try {
      await physioApi.createAppointment({
        patientId,
        physioId: form.physioId ? Number(form.physioId) : undefined,
        episodeId: form.episodeId ? Number(form.episodeId) : undefined,
        appointmentType: form.appointmentType,
        appointmentDate: form.appointmentDate,
        startTime: form.startTime,
        durationMinutes: Number.isFinite(duration) && duration > 0 ? duration : undefined,
      });
      toast({ title: "Appointment booked" });
      setCreateOpen(false);
      setForm({ ...form, patientId: "", physioId: "", episodeId: "" });
      if (form.appointmentDate !== day) setDay(form.appointmentDate);
      else void reload();
    } catch (e) {
      toast({
        title: "Booking failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setCreating(false);
    }
  };

  const openEdit = (appt: PhysioAppointment) => {
    setEditTarget(appt);
    setEditForm({
      appointmentDate: appt.appointmentDate,
      startTime: appt.startTime.slice(0, 5),
      durationMinutes: String(appt.durationMinutes ?? 30),
      physioId: appt.physioId != null ? String(appt.physioId) : "",
      appointmentType: appt.appointmentType,
    });
  };

  const submitEdit = async () => {
    if (!editTarget) return;
    setEditing(true);
    try {
      const dur = Number(editForm.durationMinutes);
      const physioIdNum = editForm.physioId ? Number(editForm.physioId) : null;
      await physioApi.updateAppointment(editTarget.id, {
        appointmentDate: editForm.appointmentDate,
        startTime: editForm.startTime,
        durationMinutes: Number.isFinite(dur) && dur > 0 ? dur : undefined,
        physioId: physioIdNum && Number.isFinite(physioIdNum) ? physioIdNum : null,
        appointmentType: editForm.appointmentType,
      });
      toast({ title: "Appointment updated" });
      setEditTarget(null);
      if (editForm.appointmentDate !== day) setDay(editForm.appointmentDate);
      else void reload();
    } catch (e) {
      toast({
        title: "Update failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setEditing(false);
    }
  };

  const cancel = async (appt: PhysioAppointment) => {
    if (!window.confirm("Cancel this appointment?")) return;
    try {
      await physioApi.cancelAppointment(appt.id);
      toast({ title: "Cancelled" });
      void reload();
    } catch (e) {
      toast({
        title: "Cancel failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto" data-testid="page-physio-schedule">
      <PhysioSubNav />
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <CalendarDays className="h-6 w-6 text-emerald-600" />
          <h1 className="text-2xl font-semibold">Schedule</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void reload()}
            data-testid="button-physio-schedule-reload"
          >
            <RefreshCw className="h-4 w-4 mr-1" /> Refresh
          </Button>
          <Dialog open={createOpen} onOpenChange={setCreateOpen}>
            <DialogTrigger asChild>
              <Button size="sm" data-testid="button-physio-schedule-new">
                <Plus className="h-4 w-4 mr-1" /> New booking
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Book a physio appointment</DialogTitle>
              </DialogHeader>
              <div className="grid gap-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="ph-appt-patient">Patient ID</Label>
                    <Input
                      id="ph-appt-patient"
                      data-testid="input-physio-appt-patient"
                      value={form.patientId}
                      onChange={(e) => setForm({ ...form, patientId: e.target.value })}
                      placeholder="e.g. 1024"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="ph-appt-physio">Physio ID</Label>
                    <Input
                      id="ph-appt-physio"
                      data-testid="input-physio-appt-physio"
                      value={form.physioId}
                      onChange={(e) => setForm({ ...form, physioId: e.target.value })}
                      placeholder="optional"
                    />
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="ph-appt-episode">Episode ID</Label>
                  <Input
                    id="ph-appt-episode"
                    data-testid="input-physio-appt-episode"
                    value={form.episodeId}
                    onChange={(e) => setForm({ ...form, episodeId: e.target.value })}
                    placeholder="optional, links to episode"
                  />
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div className="grid gap-1.5 col-span-2">
                    <Label>Type</Label>
                    <Select
                      value={form.appointmentType}
                      onValueChange={(v) =>
                        setForm({ ...form, appointmentType: v as AppointmentType })
                      }
                    >
                      <SelectTrigger data-testid="select-physio-appt-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="initial_assessment">Initial assessment</SelectItem>
                        <SelectItem value="session">Session</SelectItem>
                        <SelectItem value="progress_review">Progress review</SelectItem>
                        <SelectItem value="discharge">Discharge</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="ph-appt-duration">Duration (min)</Label>
                    <Input
                      id="ph-appt-duration"
                      data-testid="input-physio-appt-duration"
                      value={form.durationMinutes}
                      onChange={(e) => setForm({ ...form, durationMinutes: e.target.value })}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="ph-appt-date">Date</Label>
                    <Input
                      id="ph-appt-date"
                      type="date"
                      data-testid="input-physio-appt-date"
                      value={form.appointmentDate}
                      onChange={(e) => setForm({ ...form, appointmentDate: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="ph-appt-time">Start time</Label>
                    <Input
                      id="ph-appt-time"
                      type="time"
                      data-testid="input-physio-appt-time"
                      value={form.startTime}
                      onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                    />
                  </div>
                </div>
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setCreateOpen(false)}>
                  Cancel
                </Button>
                <Button
                  onClick={() => void submitBooking()}
                  disabled={creating}
                  data-testid="button-physio-appt-submit"
                >
                  Book appointment
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="rounded-md border bg-card p-3 mb-4">
        <div className="grid grid-cols-7 gap-1">
          {Array.from({ length: 7 }, (_, i) => {
            const d = shiftDay(weekStart, i);
            const dt = new Date(d + "T00:00:00Z");
            const active = d === day;
            const isToday = d === today;
            const count = weekCounts[d] ?? 0;
            return (
              <button
                key={d}
                onClick={() => setDay(d)}
                data-testid={`day-physio-schedule-${d}`}
                className={
                  "rounded-md border px-2 py-2 text-left text-xs transition-colors " +
                  (active
                    ? "border-primary bg-primary/10"
                    : "border-transparent hover:bg-muted/40") +
                  (isToday ? " ring-1 ring-emerald-300" : "")
                }
              >
                <div className="font-medium uppercase tracking-wide text-muted-foreground">
                  {dt.toLocaleDateString(undefined, {
                    weekday: "short",
                    timeZone: "UTC",
                  })}
                </div>
                <div className="text-base">
                  {dt.toLocaleDateString(undefined, {
                    day: "numeric",
                    month: "short",
                    timeZone: "UTC",
                  })}
                </div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">
                  {count > 0 ? `${count} appt${count === 1 ? "" : "s"}` : "—"}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex items-center gap-3 mb-3">
        <Input
          type="date"
          value={day}
          onChange={(e) => setDay(e.target.value || today)}
          data-testid="input-physio-schedule-day"
          className="w-44"
        />
        {/* Task #1224 — after a notification deep-link drops the
            therapist on a past (or future) day, give them a one-tap
            way back to today instead of forcing them to fiddle with
            the date picker. Hidden when already on today so it
            doesn't add noise to the normal flow. */}
        {day !== today && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDay(today)}
            data-testid="button-physio-schedule-jump-today"
          >
            <CalendarDays className="h-4 w-4 mr-1" /> Jump to today
          </Button>
        )}
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
          <SelectTrigger className="w-44" data-testid="select-physio-schedule-status">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="scheduled">Scheduled</SelectItem>
            <SelectItem value="completed">Completed</SelectItem>
            <SelectItem value="cancelled">Cancelled</SelectItem>
            <SelectItem value="no_show">No show</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : grouped.length === 0 ? (
        <div
          className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground"
          data-testid="empty-physio-schedule"
        >
          No appointments for {day}.
        </div>
      ) : (
        <div className="rounded-md border bg-card overflow-x-auto">
          <table className="w-full text-sm" data-testid="table-physio-schedule">
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide">
              <tr>
                <th className="px-3 py-2 w-24">Time</th>
                <th className="px-3 py-2">Patient</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">Physio</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Risk</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {grouped.map((a) => (
                <tr
                  key={a.id}
                  className={
                    "border-t transition-colors duration-700 " +
                    (a.id === highlightId
                      ? "bg-amber-100/70 ring-2 ring-amber-400"
                      : "")
                  }
                  data-testid={`row-physio-appointment-${a.id}`}
                  data-highlighted={a.id === highlightId ? "true" : undefined}
                >
                  <td className="px-3 py-2 font-mono text-xs">
                    {fmtShortTime(a.startTime)}
                    {a.endTime && (
                      <span className="text-muted-foreground"> – {fmtShortTime(a.endTime)}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {a.patientName ? (
                      <div className="flex flex-col">
                        <span>{a.patientName}</span>
                        <span
                          className="text-xs text-muted-foreground"
                          title={`Patient ID ${a.patientId}`}
                        >
                          #{a.patientId}
                        </span>
                      </div>
                    ) : (
                      <span title={`Patient ID ${a.patientId}`}>#{a.patientId}</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`px-2 py-0.5 rounded text-xs ${TYPE_BADGE[a.appointmentType]}`}
                    >
                      {TYPE_LABEL[a.appointmentType]}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {a.physioId ? (
                      a.physioName ? (
                        <div className="flex flex-col">
                          <span>{a.physioName}</span>
                          <span
                            className="text-xs text-muted-foreground"
                            title={`Therapist ID ${a.physioId}`}
                          >
                            #{a.physioId}
                          </span>
                        </div>
                      ) : (
                        <span title={`Therapist ID ${a.physioId}`}>#{a.physioId}</span>
                      )
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded text-xs capitalize ${STATUS_BADGE[a.appointmentStatus]}`}
                      >
                        {a.appointmentStatus.replace("_", " ")}
                      </span>
                      {/* Task #1092 — derived "Late" badge: appears when
                          the linked session note's check-in time
                          exceeded the org's grace window. */}
                      {a.lateByMinutes != null && a.lateByMinutes > 0 && (
                        <span
                          className="px-2 py-0.5 rounded text-xs bg-amber-100 text-amber-800"
                          title={`Checked in ${a.lateByMinutes} min after start`}
                          data-testid={`badge-physio-late-${a.id}`}
                        >
                          Late +{a.lateByMinutes}m
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {a.noShowRiskScore != null ? (
                      <span
                        className={
                          a.noShowRiskScore >= 70
                            ? "text-rose-700 font-medium"
                            : a.noShowRiskScore >= 40
                              ? "text-amber-700"
                              : "text-muted-foreground"
                        }
                      >
                        {a.noShowRiskScore}%
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {a.appointmentStatus === "scheduled" && (
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => openEdit(a)}
                          data-testid={`button-physio-edit-${a.id}`}
                        >
                          <Pencil className="h-3.5 w-3.5 mr-1" /> Reschedule
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void cancel(a)}
                          data-testid={`button-physio-cancel-${a.id}`}
                        >
                          <X className="h-3.5 w-3.5 mr-1" /> Cancel
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Dialog
        open={editTarget !== null}
        onOpenChange={(o) => {
          if (!o) setEditTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md" data-testid="dialog-physio-appt-edit">
          <DialogHeader>
            <DialogTitle>
              Reschedule appointment{editTarget ? ` #${editTarget.id}` : ""}
            </DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="ph-edit-date">Date</Label>
                <Input
                  id="ph-edit-date"
                  type="date"
                  data-testid="input-physio-edit-date"
                  value={editForm.appointmentDate}
                  onChange={(e) =>
                    setEditForm({ ...editForm, appointmentDate: e.target.value })
                  }
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="ph-edit-time">Start time</Label>
                <Input
                  id="ph-edit-time"
                  type="time"
                  data-testid="input-physio-edit-time"
                  value={editForm.startTime}
                  onChange={(e) =>
                    setEditForm({ ...editForm, startTime: e.target.value })
                  }
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="grid gap-1.5 col-span-2">
                <Label>Type</Label>
                <Select
                  value={editForm.appointmentType}
                  onValueChange={(v) =>
                    setEditForm({ ...editForm, appointmentType: v as AppointmentType })
                  }
                >
                  <SelectTrigger data-testid="select-physio-edit-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="initial_assessment">Initial assessment</SelectItem>
                    <SelectItem value="session">Session</SelectItem>
                    <SelectItem value="progress_review">Progress review</SelectItem>
                    <SelectItem value="discharge">Discharge</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="ph-edit-duration">Duration (min)</Label>
                <Input
                  id="ph-edit-duration"
                  data-testid="input-physio-edit-duration"
                  value={editForm.durationMinutes}
                  onChange={(e) =>
                    setEditForm({ ...editForm, durationMinutes: e.target.value })
                  }
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ph-edit-physio">Physio ID</Label>
              <Input
                id="ph-edit-physio"
                data-testid="input-physio-edit-physio"
                value={editForm.physioId}
                onChange={(e) => setEditForm({ ...editForm, physioId: e.target.value })}
                placeholder="Leave blank to unassign"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditTarget(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => void submitEdit()}
              disabled={editing}
              data-testid="button-physio-edit-submit"
            >
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
