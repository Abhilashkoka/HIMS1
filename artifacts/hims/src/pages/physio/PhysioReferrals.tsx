import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Activity, Plus, RefreshCw } from "lucide-react";
import {
  physioApi,
  type PhysioReferral,
  type ReferralSource,
  type ReferralStatus,
  type ReferralUrgency,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { PhysioSubNav } from "./components/PhysioSubNav";

const URGENCY_BADGE: Record<ReferralUrgency, string> = {
  immediate: "bg-red-100 text-red-800 border-red-200",
  urgent: "bg-amber-100 text-amber-800 border-amber-200",
  routine: "bg-slate-100 text-slate-700 border-slate-200",
};
const STATUS_BADGE: Record<ReferralStatus, string> = {
  pending: "bg-slate-100 text-slate-700",
  accepted: "bg-blue-100 text-blue-800",
  in_progress: "bg-emerald-100 text-emerald-800",
  discharged: "bg-zinc-100 text-zinc-700",
  cancelled: "bg-rose-100 text-rose-700",
};

export default function PhysioReferrals() {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioReferral[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | ReferralStatus>("all");
  const [sourceFilter, setSourceFilter] = useState<"all" | ReferralSource>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<{
    patientId: string;
    referralSource: ReferralSource;
    urgency: ReferralUrgency;
    diagnosis: string;
    referralReason: string;
  }>({
    patientId: "",
    referralSource: "opd",
    urgency: "routine",
    diagnosis: "",
    referralReason: "",
  });

  const reload = async () => {
    setLoading(true);
    try {
      const params: Record<string, string> = {};
      if (statusFilter !== "all") params.status = statusFilter;
      if (sourceFilter !== "all") params.source = sourceFilter;
      const r = await physioApi.listReferrals(params);
      setRows(r.referrals);
    } catch (e) {
      toast({ title: "Could not load referrals", description: (e as Error).message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, sourceFilter]);

  const empty = !loading && rows.length === 0;
  const grouped = useMemo(() => rows, [rows]);

  const submit = async () => {
    const pid = Number(form.patientId);
    if (!Number.isFinite(pid) || pid <= 0) {
      toast({ title: "Patient ID required", variant: "destructive" });
      return;
    }
    setCreating(true);
    try {
      await physioApi.createReferral({
        patientId: pid,
        referralSource: form.referralSource,
        urgency: form.urgency,
        diagnosis: form.diagnosis || undefined,
        referralReason: form.referralReason || undefined,
      });
      toast({ title: "Referral created" });
      setCreateOpen(false);
      setForm({ patientId: "", referralSource: "opd", urgency: "routine", diagnosis: "", referralReason: "" });
      void reload();
    } catch (e) {
      toast({ title: "Could not create referral", description: (e as Error).message, variant: "destructive" });
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto" data-testid="page-physio-referrals">
      <PhysioSubNav />
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <Activity className="h-6 w-6 text-emerald-600" />
          <h1 className="text-2xl font-semibold">Physiotherapy Referrals</h1>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void reload()} data-testid="button-physio-referrals-reload">
            <RefreshCw className="h-4 w-4 mr-1" /> Refresh
          </Button>
          <Dialog open={createOpen} onOpenChange={setCreateOpen}>
            <DialogTrigger asChild>
              <Button size="sm" data-testid="button-physio-referral-new">
                <Plus className="h-4 w-4 mr-1" /> New referral
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>New physio referral</DialogTitle>
                <DialogDescription>Refer a patient into the physiotherapy queue.</DialogDescription>
              </DialogHeader>
              <div className="grid gap-3 py-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="ph-ref-patient">Patient ID</Label>
                  <Input
                    id="ph-ref-patient"
                    data-testid="input-physio-referral-patient"
                    value={form.patientId}
                    onChange={(e) => setForm((f) => ({ ...f, patientId: e.target.value }))}
                    placeholder="e.g. 12"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="grid gap-1.5">
                    <Label>Source</Label>
                    <Select
                      value={form.referralSource}
                      onValueChange={(v) => setForm((f) => ({ ...f, referralSource: v as ReferralSource }))}
                    >
                      <SelectTrigger data-testid="select-physio-referral-source">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="opd">OPD</SelectItem>
                        <SelectItem value="ipd">IPD</SelectItem>
                        <SelectItem value="external">External</SelectItem>
                        <SelectItem value="self">Self-referral</SelectItem>
                        <SelectItem value="er">Emergency</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label>Urgency</Label>
                    <Select
                      value={form.urgency}
                      onValueChange={(v) => setForm((f) => ({ ...f, urgency: v as ReferralUrgency }))}
                    >
                      <SelectTrigger data-testid="select-physio-referral-urgency">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="immediate">Immediate</SelectItem>
                        <SelectItem value="urgent">Urgent</SelectItem>
                        <SelectItem value="routine">Routine</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="ph-ref-diag">Diagnosis (optional)</Label>
                  <Input
                    id="ph-ref-diag"
                    data-testid="input-physio-referral-diagnosis"
                    value={form.diagnosis}
                    onChange={(e) => setForm((f) => ({ ...f, diagnosis: e.target.value }))}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="ph-ref-reason">Reason (optional)</Label>
                  <Input
                    id="ph-ref-reason"
                    data-testid="input-physio-referral-reason"
                    value={form.referralReason}
                    onChange={(e) => setForm((f) => ({ ...f, referralReason: e.target.value }))}
                  />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
                <Button onClick={() => void submit()} disabled={creating} data-testid="button-physio-referral-submit">
                  {creating ? "Creating…" : "Create referral"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="flex items-center gap-3 mb-4">
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as any)}>
          <SelectTrigger className="w-44" data-testid="select-physio-referral-status">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="accepted">Accepted</SelectItem>
            <SelectItem value="in_progress">In progress</SelectItem>
            <SelectItem value="discharged">Discharged</SelectItem>
            <SelectItem value="cancelled">Cancelled</SelectItem>
          </SelectContent>
        </Select>
        <Select value={sourceFilter} onValueChange={(v) => setSourceFilter(v as any)}>
          <SelectTrigger className="w-44" data-testid="select-physio-referral-source-filter">
            <SelectValue placeholder="Source" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All sources</SelectItem>
            <SelectItem value="opd">OPD</SelectItem>
            <SelectItem value="ipd">IPD</SelectItem>
            <SelectItem value="external">External</SelectItem>
            <SelectItem value="self">Self</SelectItem>
            <SelectItem value="er">Emergency</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <div className="text-sm text-muted-foreground">Loading…</div>
      ) : empty ? (
        <div
          className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground"
          data-testid="empty-physio-referrals"
        >
          No referrals match the current filters.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-md border bg-card">
          <table className="w-full text-sm" data-testid="table-physio-referrals">
            <thead className="bg-muted/40 text-left text-xs uppercase tracking-wide">
              <tr>
                <th className="px-3 py-2">Number</th>
                <th className="px-3 py-2">Patient</th>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Urgency</th>
                <th className="px-3 py-2">Diagnosis</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Created</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {grouped.map((r) => (
                <tr key={r.id} className="border-t" data-testid={`row-physio-referral-${r.id}`}>
                  <td className="px-3 py-2 font-mono text-xs">{r.referralNumber}</td>
                  <td className="px-3 py-2">#{r.patientId}{r.uhid ? ` · ${r.uhid}` : ""}</td>
                  <td className="px-3 py-2 capitalize">{r.referralSource}</td>
                  <td className="px-3 py-2">
                    <span className={`px-2 py-0.5 rounded-full border text-xs capitalize ${URGENCY_BADGE[r.urgency]}`}>
                      {r.urgency}
                    </span>
                  </td>
                  <td className="px-3 py-2 max-w-[28ch] truncate" title={r.diagnosis ?? ""}>{r.diagnosis ?? "—"}</td>
                  <td className="px-3 py-2">
                    <span className={`px-2 py-0.5 rounded text-xs ${STATUS_BADGE[r.referralStatus]}`}>
                      {r.referralStatus.replace("_", " ")}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {new Date(r.createdAt).toLocaleDateString()}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Link href={`/physio/referrals/${r.id}`}>
                      <Button size="sm" variant="ghost" data-testid={`button-physio-referral-open-${r.id}`}>
                        Open
                      </Button>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
