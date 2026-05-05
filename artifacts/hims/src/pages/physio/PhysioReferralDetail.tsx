import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Activity, ArrowLeft, CalendarPlus, Check } from "lucide-react";
import { physioApi, type PhysioReferral, type AppointmentType } from "@/lib/physio-api";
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
import { useToast } from "@/hooks/use-toast";
import { PhysioSubNav } from "./components/PhysioSubNav";

export default function PhysioReferralDetail() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [row, setRow] = useState<PhysioReferral | null>(null);
  const [loading, setLoading] = useState(true);
  const [physioId, setPhysioId] = useState("");
  const [busy, setBusy] = useState(false);
  const [bookingDate, setBookingDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [bookingTime, setBookingTime] = useState("09:00");
  const [bookingType, setBookingType] = useState<AppointmentType>("initial_assessment");
  const [bookingDuration, setBookingDuration] = useState("45");

  const reload = async () => {
    setLoading(true);
    try {
      setRow(await physioApi.getReferral(id));
    } catch (e) {
      toast({ title: "Could not load referral", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (Number.isFinite(id)) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const accept = async () => {
    const pid = Number(physioId);
    if (!Number.isFinite(pid) || pid <= 0) {
      toast({ title: "Physio ID required", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const updated = await physioApi.acceptReferral(id, pid);
      setRow(updated);
      toast({ title: "Referral accepted" });
    } catch (e) {
      toast({ title: "Accept failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const bookAppointment = async () => {
    if (!row) return;
    setBusy(true);
    try {
      await physioApi.createAppointment({
        patientId: row.patientId,
        physioId: row.assignedPhysioId ?? undefined,
        appointmentType: bookingType,
        appointmentDate: bookingDate,
        startTime: bookingTime,
        durationMinutes: Number(bookingDuration) || undefined,
      });
      toast({ title: "Appointment booked", description: `${bookingDate} at ${bookingTime}` });
    } catch (e) {
      toast({
        title: "Booking failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  const startEpisode = async () => {
    if (!row) return;
    setBusy(true);
    try {
      const ep = await physioApi.createEpisode({
        patientId: row.patientId,
        referralId: row.id,
        episodeType: row.referralSource === "ipd" ? "inpatient" : "outpatient",
        diagnosis: row.diagnosis ?? undefined,
        icd10Primary: row.icd10Code ?? undefined,
        primaryPhysioId: row.assignedPhysioId ?? undefined,
        ipdAdmissionId: row.ipdAdmissionId ?? undefined,
      });
      toast({ title: "Care episode created", description: ep.episodeNumber ?? `#${ep.id}` });
      setLocation(`/physio/episodes/${ep.id}`);
    } catch (e) {
      toast({ title: "Could not start episode", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!row) return <div className="p-6 text-sm">Referral not found.</div>;

  return (
    <div className="p-6 max-w-4xl mx-auto" data-testid="page-physio-referral-detail">
      <PhysioSubNav />
      <div className="flex items-center gap-2 mb-4">
        <Button variant="ghost" size="sm" onClick={() => setLocation("/physio/referrals")}>
          <ArrowLeft className="h-4 w-4 mr-1" /> Back
        </Button>
        <Activity className="h-5 w-5 text-emerald-600" />
        <h1 className="text-xl font-semibold">{row.referralNumber}</h1>
        <span className="ml-2 px-2 py-0.5 rounded text-xs bg-slate-100 capitalize">{row.referralStatus.replace("_", " ")}</span>
      </div>

      <div className="grid sm:grid-cols-2 gap-3 rounded-md border bg-card p-4 mb-4 text-sm">
        <Field label="Patient ID" value={`#${row.patientId}`} />
        <Field label="UHID" value={row.uhid ?? "—"} />
        <Field label="Source" value={row.referralSource} />
        <Field label="Urgency" value={row.urgency} />
        <Field label="Diagnosis" value={row.diagnosis ?? "—"} />
        <Field label="ICD-10" value={row.icd10Code ?? "—"} />
        <Field label="Reason" value={row.referralReason ?? "—"} />
        <Field label="Weight bearing" value={row.weightBearingStatus ?? "—"} />
        <Field label="Precautions" value={row.precautions ?? "—"} />
        <Field label="Contraindications" value={row.contraindications ?? "—"} />
        <Field label="Created" value={new Date(row.createdAt).toLocaleString()} />
        <Field label="Assigned physio" value={row.assignedPhysioId ? `#${row.assignedPhysioId}` : "—"} />
      </div>

      {row.referralStatus === "pending" && (
        <div className="rounded-md border bg-card p-4 mb-4">
          <h2 className="text-sm font-medium mb-2">Accept &amp; assign</h2>
          <div className="flex items-end gap-2">
            <div className="grid gap-1.5 flex-1 max-w-xs">
              <Label htmlFor="ph-accept-pid">Physio user ID</Label>
              <Input
                id="ph-accept-pid"
                data-testid="input-physio-accept-physio-id"
                value={physioId}
                onChange={(e) => setPhysioId(e.target.value)}
                placeholder="e.g. 7"
              />
            </div>
            <Button onClick={() => void accept()} disabled={busy} data-testid="button-physio-referral-accept">
              <Check className="h-4 w-4 mr-1" /> Accept
            </Button>
          </div>
        </div>
      )}

      {(row.referralStatus === "accepted" || row.referralStatus === "pending") && (
        <div className="rounded-md border bg-card p-4 mb-4">
          <h2 className="text-sm font-medium mb-2">Start care episode</h2>
          <p className="text-xs text-muted-foreground mb-2">
            Creates a care episode and links it back to this referral. The referral moves to "in progress".
          </p>
          <Button onClick={() => void startEpisode()} disabled={busy} data-testid="button-physio-start-episode">
            Start episode
          </Button>
        </div>
      )}

      {row.referralStatus !== "cancelled" && row.referralStatus !== "discharged" && (
        <div className="rounded-md border bg-card p-4">
          <h2 className="text-sm font-medium mb-2">Book appointment</h2>
          <p className="text-xs text-muted-foreground mb-3">
            Schedules a physio appointment for the patient. An audit row is written
            for the booking confirmation. Booking does not require a care episode —
            link one later if needed.
          </p>
          <div className="grid sm:grid-cols-4 gap-3 mb-3">
            <div className="grid gap-1.5">
              <Label>Type</Label>
              <Select
                value={bookingType}
                onValueChange={(v) => setBookingType(v as AppointmentType)}
              >
                <SelectTrigger data-testid="select-physio-referral-appt-type">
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
              <Label htmlFor="ph-ref-bk-date">Date</Label>
              <Input
                id="ph-ref-bk-date"
                type="date"
                data-testid="input-physio-referral-appt-date"
                value={bookingDate}
                onChange={(e) => setBookingDate(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ph-ref-bk-time">Start time</Label>
              <Input
                id="ph-ref-bk-time"
                type="time"
                data-testid="input-physio-referral-appt-time"
                value={bookingTime}
                onChange={(e) => setBookingTime(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="ph-ref-bk-dur">Duration (min)</Label>
              <Input
                id="ph-ref-bk-dur"
                data-testid="input-physio-referral-appt-duration"
                value={bookingDuration}
                onChange={(e) => setBookingDuration(e.target.value)}
              />
            </div>
          </div>
          <Button
            onClick={() => void bookAppointment()}
            disabled={busy}
            data-testid="button-physio-referral-book-appointment"
          >
            <CalendarPlus className="h-4 w-4 mr-1" /> Book appointment
          </Button>
        </div>
      )}
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-sm capitalize-first">{value}</div>
    </div>
  );
}
