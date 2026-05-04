import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { Activity, Plus, RefreshCw, UserCheck } from "lucide-react";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { AiInsightCard } from "./components/AiInsightCard";

const URGENCY_BADGE: Record<ReferralUrgency, string> = {
  immediate: "bg-red-100 text-red-800 border-red-200",
  urgent: "bg-amber-100 text-amber-800 border-amber-200",
  routine: "bg-slate-100 text-slate-700 border-slate-200",
};
const URGENCY_ORDER: Record<ReferralUrgency, number> = {
  immediate: 0,
  urgent: 1,
  routine: 2,
};
const STATUS_BADGE: Record<ReferralStatus, string> = {
  pending: "bg-slate-100 text-slate-700",
  accepted: "bg-blue-100 text-blue-800",
  in_progress: "bg-emerald-100 text-emerald-800",
  discharged: "bg-zinc-100 text-zinc-700",
  cancelled: "bg-rose-100 text-rose-700",
};

type SourceTab = "all" | "opd" | "ipd" | "walk_in";

export default function PhysioReferrals() {
  const { toast } = useToast();
  const [rows, setRows] = useState<PhysioReferral[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | ReferralStatus>("all");
  const [sourceTab, setSourceTab] = useState<SourceTab>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [acceptingId, setAcceptingId] = useState<number | null>(null);
  const [physioId, setPhysioId] = useState("");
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
  }, [statusFilter]);

  const filtered = useMemo(() => {
    let list = rows;
    if (sourceTab === "opd") list = list.filter((r) => r.referralSource === "opd");
    else if (sourceTab === "ipd") list = list.filter((r) => r.referralSource === "ipd");
    else if (sourceTab === "walk_in") list = list.filter((r) => r.referralSource === "self" || r.referralSource === "external");
    return [...list].sort((a, b) => (URGENCY_ORDER[a.urgency] ?? 9) - (URGENCY_ORDER[b.urgency] ?? 9));
  }, [rows, sourceTab]);

  const tabCounts = useMemo(() => {
    const counts = { all: rows.length, opd: 0, ipd: 0, walk_in: 0 };
    for (const r of rows) {
      if (r.referralSource === "opd") counts.opd++;
      else if (r.referralSource === "ipd") counts.ipd++;
      else if (r.referralSource === "self" || r.referralSource === "external") counts.walk_in++;
    }
    return counts;
  }, [rows]);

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

  const inlineAccept = async (refId: number) => {
    const pid = Number(physioId);
    if (!Number.isFinite(pid) || pid <= 0) {
      toast({ title: "Physio ID required", variant: "destructive" });
      return;
    }
    try {
      await physioApi.acceptReferral(refId, pid);
      toast({ title: "Referral accepted" });
      setAcceptingId(null);
      setPhysioId("");
      void reload();
    } catch (e) {
      toast({ title: "Accept failed", description: (e as Error).message, variant: "destructive" });
    }
  };

  const empty = !loading && filtered.length === 0;

  return (
    <div className="p-6 max-w-7xl mx-auto" data-testid="page-physio-referrals">
      <PhysioSubNav />
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <Activity className="h-6 w-6 text-emerald-600" />
          <h1 className="text-2xl font-semibold">Referral Queue</h1>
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

      <Tabs value={sourceTab} onValueChange={(v) => setSourceTab(v as SourceTab)} className="mb-4">
        <TabsList data-testid="tabs-physio-queue-source">
          <TabsTrigger value="all" data-testid="tab-physio-queue-all">
            All <CountBadge n={tabCounts.all} />
          </TabsTrigger>
          <TabsTrigger value="opd" data-testid="tab-physio-queue-opd">
            OPD <CountBadge n={tabCounts.opd} />
          </TabsTrigger>
          <TabsTrigger value="ipd" data-testid="tab-physio-queue-ipd">
            IPD <CountBadge n={tabCounts.ipd} />
          </TabsTrigger>
          <TabsTrigger value="walk_in" data-testid="tab-physio-queue-walkin">
            Walk-in <CountBadge n={tabCounts.walk_in} />
          </TabsTrigger>
        </TabsList>
      </Tabs>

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
        <div className="space-y-2" data-testid="list-physio-referrals">
          {filtered.map((r) => (
            <div
              key={r.id}
              className="rounded-md border bg-card p-3"
              data-testid={`row-physio-referral-${r.id}`}
            >
              <div className="flex items-center gap-3">
                <span
                  className={`h-2.5 w-2.5 rounded-full flex-shrink-0 ${
                    r.urgency === "immediate"
                      ? "bg-red-500 animate-pulse"
                      : r.urgency === "urgent"
                      ? "bg-amber-500"
                      : "bg-slate-400"
                  }`}
                  aria-label={r.urgency}
                />
                <span className="font-mono text-xs">{r.referralNumber}</span>
                <span className="text-sm font-medium">#{r.patientId}</span>
                {r.uhid && <span className="text-xs text-muted-foreground">{r.uhid}</span>}
                <span className={`px-2 py-0.5 rounded-full border text-xs capitalize ${URGENCY_BADGE[r.urgency]}`}>
                  {r.urgency}
                </span>
                <span className={`px-2 py-0.5 rounded text-xs ${STATUS_BADGE[r.referralStatus]}`}>
                  {r.referralStatus.replace("_", " ")}
                </span>
                <span className="text-xs text-muted-foreground capitalize">{r.referralSource}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {new Date(r.createdAt).toLocaleDateString()}
                </span>
                {r.referralStatus === "pending" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    onClick={() => setAcceptingId(acceptingId === r.id ? null : r.id)}
                    data-testid={`button-physio-queue-accept-${r.id}`}
                  >
                    <UserCheck className="h-3 w-3 mr-1" /> Accept
                  </Button>
                )}
                <Link href={`/physio/referrals/${r.id}`}>
                  <Button size="sm" variant="ghost" className="h-7 text-xs" data-testid={`button-physio-referral-open-${r.id}`}>
                    Open
                  </Button>
                </Link>
              </div>
              {r.diagnosis && (
                <div className="mt-1 ml-5 text-sm text-muted-foreground truncate max-w-[60ch]">
                  {r.diagnosis}
                </div>
              )}
              {r.referralSource === "ipd" && r.surgeryId && r.referralStatus === "pending" && (
                <div className="mt-2 ml-5">
                  <AiInsightCard
                    title="Protocol suggestion"
                    content={
                      <span className="text-xs">
                        AI protocol matching available for this post-surgical IPD referral.
                        Open the referral to view AI-suggested rehabilitation protocol.
                      </span>
                    }
                    className="text-xs"
                  />
                </div>
              )}
              {acceptingId === r.id && (
                <div className="mt-2 ml-5 flex items-center gap-2 rounded border bg-muted/30 p-2">
                  <Label className="text-xs whitespace-nowrap">Assign physio ID:</Label>
                  <Input
                    className="h-7 w-32 text-xs"
                    value={physioId}
                    onChange={(e) => setPhysioId(e.target.value)}
                    placeholder="e.g. 7"
                    data-testid={`input-physio-queue-physio-id-${r.id}`}
                  />
                  <Button
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => void inlineAccept(r.id)}
                    data-testid={`button-physio-queue-confirm-${r.id}`}
                  >
                    Confirm
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs"
                    onClick={() => { setAcceptingId(null); setPhysioId(""); }}
                  >
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CountBadge({ n }: { n: number }) {
  if (n === 0) return null;
  return (
    <span className="ml-1 inline-flex items-center justify-center rounded-full bg-muted px-1.5 text-[10px] font-medium min-w-[18px]">
      {n}
    </span>
  );
}
