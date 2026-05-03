import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Activity, ArrowLeft } from "lucide-react";
import { physioApi, type PhysioEpisode, type EpisodeStatus } from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";

export default function PhysioEpisodeDetail() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const [row, setRow] = useState<PhysioEpisode | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [nextStatus, setNextStatus] = useState<EpisodeStatus>("active");

  const reload = async () => {
    setLoading(true);
    try {
      const r = await physioApi.getEpisode(id);
      setRow(r);
      setNextStatus(r.episodeStatus);
    } catch (e) {
      toast({ title: "Could not load episode", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (Number.isFinite(id)) void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const apply = async () => {
    if (!row || nextStatus === row.episodeStatus) return;
    setBusy(true);
    try {
      const updated = await physioApi.setEpisodeStatus(id, { episodeStatus: nextStatus });
      setRow(updated);
      toast({ title: "Status updated" });
    } catch (e) {
      toast({ title: "Status change failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  if (!row) return <div className="p-6 text-sm">Episode not found.</div>;

  return (
    <div className="p-6 max-w-4xl mx-auto" data-testid="page-physio-episode-detail">
      <div className="flex items-center gap-2 mb-4">
        <Button variant="ghost" size="sm" onClick={() => setLocation("/physio/episodes")}>
          <ArrowLeft className="h-4 w-4 mr-1" /> Back
        </Button>
        <Activity className="h-5 w-5 text-emerald-600" />
        <h1 className="text-xl font-semibold">{row.episodeNumber ?? `Episode #${row.id}`}</h1>
        <span className="ml-2 px-2 py-0.5 rounded text-xs bg-slate-100 capitalize">{row.episodeStatus.replace("_", " ")}</span>
      </div>

      <div className="grid sm:grid-cols-2 gap-3 rounded-md border bg-card p-4 mb-4 text-sm">
        <Field label="Patient" value={`#${row.patientId}`} />
        <Field label="Referral" value={row.referralId ? `#${row.referralId}` : "—"} />
        <Field label="Type" value={row.episodeType} />
        <Field label="Primary physio" value={row.primaryPhysioId ? `#${row.primaryPhysioId}` : "—"} />
        <Field label="Diagnosis" value={row.diagnosis ?? "—"} />
        <Field label="ICD-10" value={row.icd10Primary ?? "—"} />
        <Field label="Body region" value={row.bodyRegion ?? "—"} />
        <Field
          label="Sessions"
          value={`${row.sessionsCompleted}${row.totalSessionsPlanned ? ` / ${row.totalSessionsPlanned}` : ""} (cancelled ${row.sessionsCancelled}, no-show ${row.sessionsNoShow})`}
        />
        <Field label="Start" value={row.startDate ?? "—"} />
        <Field label="Discharge" value={row.dischargeDate ?? "—"} />
      </div>

      <div className="rounded-md border bg-card p-4">
        <h2 className="text-sm font-medium mb-2">Change status</h2>
        <div className="flex items-end gap-2">
          <Select value={nextStatus} onValueChange={(v) => setNextStatus(v as EpisodeStatus)}>
            <SelectTrigger className="w-48" data-testid="select-physio-episode-next-status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="on_hold">On hold</SelectItem>
              <SelectItem value="discharged">Discharged</SelectItem>
              <SelectItem value="transferred">Transferred</SelectItem>
            </SelectContent>
          </Select>
          <Button
            onClick={() => void apply()}
            disabled={busy || nextStatus === row.episodeStatus}
            data-testid="button-physio-episode-apply-status"
          >
            Apply
          </Button>
        </div>
      </div>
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
