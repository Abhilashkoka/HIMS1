import { useEffect, useMemo, useState, useCallback } from "react";
import { useParams, useLocation } from "wouter";
import { ArrowLeft, FileSignature, Sparkles, CheckCircle2, Lock, Download, Mail } from "lucide-react";
import {
  physioApi,
  describePhysioSaveError,
  type PhysioDischargeAssessment,
  type PhysioDischargeLetterSend,
  type PhysioEpisode,
  type PhysioSession,
  type PhysioOutcomeScore,
  type DischargeReason,
} from "@/lib/physio-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { AiInsightCard } from "./components/AiInsightCard";
import { useToast } from "@/hooks/use-toast";

type SectionKey = "summary" | "comparison" | "metrics" | "goals" | "recommendations" | "ai";

interface OutcomeBeforeAfterRow {
  scoreName: string;
  before: { rawScore: number | null; date: string } | null;
  after: { rawScore: number | null; date: string } | null;
  delta: number | null;
}

function buildBeforeAfter(outcomes: PhysioOutcomeScore[]): OutcomeBeforeAfterRow[] {
  const byName = new Map<string, PhysioOutcomeScore[]>();
  for (const o of outcomes) {
    const arr = byName.get(o.scoreName) ?? [];
    arr.push(o);
    byName.set(o.scoreName, arr);
  }
  const rows: OutcomeBeforeAfterRow[] = [];
  for (const [scoreName, arr] of byName) {
    const sorted = arr.slice().sort(
      (a, b) => new Date(a.scoreDate).getTime() - new Date(b.scoreDate).getTime(),
    );
    const before = sorted.find((o) => o.measurementPoint === "baseline") ?? sorted[0];
    const after =
      sorted.slice().reverse().find((o) => o.measurementPoint === "discharge") ??
      sorted[sorted.length - 1];
    const beforeRaw = before?.rawScore != null ? Number(before.rawScore) : null;
    const afterRaw = after?.rawScore != null ? Number(after.rawScore) : null;
    const delta =
      beforeRaw != null && afterRaw != null && before?.id !== after?.id
        ? afterRaw - beforeRaw
        : null;
    rows.push({
      scoreName,
      before: before ? { rawScore: beforeRaw, date: before.scoreDate } : null,
      after:
        after && after.id !== before?.id
          ? { rawScore: afterRaw, date: after.scoreDate }
          : null,
      delta,
    });
  }
  return rows.sort((a, b) => a.scoreName.localeCompare(b.scoreName));
}

function Section({
  id,
  title,
  badge,
  open,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  badge?: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-md border bg-card" data-testid={`section-${id}`}>
      <button
        type="button"
        className="flex w-full items-center justify-between px-4 py-2.5 text-left text-sm font-medium hover:bg-muted/50 transition-colors"
        onClick={onToggle}
      >
        <span className="flex items-center gap-2">
          {title}
          {badge}
        </span>
        <span className="text-xs text-muted-foreground">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className="border-t px-4 py-3 space-y-3">{children}</div>}
    </div>
  );
}

function formatSendDate(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function recipientLabel(r: { role: string; name: string | null; email: string }): string {
  if (r.role === "patient") return r.name ? `patient (${r.name})` : "patient";
  if (r.role === "referring_doctor") return r.name ?? "referring clinician";
  return r.name ?? r.email;
}

// Compact audit strip showing who the discharge letter was emailed
// to and when, e.g. "Emailed to patient on 5 May 2026, to Dr Patel on
// 5 May 2026". Visible to anyone with view access to the discharge.
function LetterSendHistory({ sends }: { sends: PhysioDischargeLetterSend[] }) {
  if (sends.length === 0) return null;
  return (
    <div
      className="rounded-md border bg-muted/40 px-4 py-2.5 text-xs space-y-1.5"
      data-testid="physio-discharge-send-history"
    >
      <div className="font-medium text-muted-foreground flex items-center gap-1.5">
        <Mail className="h-3.5 w-3.5" /> Email history
      </div>
      <ul className="space-y-1">
        {sends.map((s) => {
          const when = formatSendDate(s.sentAt);
          const parts = (s.recipients ?? []).map(
            (r) => `to ${recipientLabel(r)} on ${when}`,
          );
          const summary =
            parts.length > 0
              ? `Emailed ${parts.join(", ")}`
              : `Emailed to ${(s.recipientEmails ?? []).join(", ") || "recipients"} on ${when}`;
          return (
            <li
              key={s.id}
              className={s.success ? "text-foreground" : "text-destructive"}
              data-testid={`physio-discharge-send-${s.id}`}
            >
              {s.success ? (
                <span>{summary}</span>
              ) : (
                <span>
                  Failed to email on {when}
                  {s.errorMessage ? ` — ${s.errorMessage}` : ""}
                </span>
              )}
              {s.sentByName && (
                <span className="text-muted-foreground"> · by {s.sentByName}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const REASONS: { value: DischargeReason; label: string }[] = [
  { value: "goals_met", label: "Goals met" },
  { value: "plateau", label: "Plateau" },
  { value: "patient_request", label: "Patient request" },
  { value: "non_compliance", label: "Non-compliance" },
  { value: "referred_back", label: "Referred back" },
  { value: "transferred", label: "Transferred" },
  { value: "other", label: "Other" },
];

interface AiDischargePayload {
  summary_text: string;
}

export default function PhysioDischarge() {
  const params = useParams<{ episodeId: string; dischargeId?: string }>();
  const episodeId = Number(params.episodeId);
  const routeDischargeId = params.dischargeId ? Number(params.dischargeId) : undefined;
  const isNew = !routeDischargeId;
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [sendingLetter, setSendingLetter] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [emailing, setEmailing] = useState(false);
  const [emailDialogOpen, setEmailDialogOpen] = useState(false);
  const [emailRecipients, setEmailRecipients] = useState<{
    patient: { name: string; email: string | null } | null;
    referringDoctor: { name: string; email: string | null } | null;
  } | null>(null);
  const [emailToPatient, setEmailToPatient] = useState(false);
  const [emailToReferringDoctor, setEmailToReferringDoctor] = useState(false);
  const [emailExtras, setEmailExtras] = useState("");
  // When a ticked recipient was already emailed, the first click on
  // "Send email" arms this flag (warning + confirm) instead of sending,
  // so re-sends always need a conscious second click.
  const [resendArmed, setResendArmed] = useState(false);
  const [discharge, setDischarge] = useState<PhysioDischargeAssessment | null>(null);
  const [episode, setEpisode] = useState<PhysioEpisode | null>(null);
  const [letterSends, setLetterSends] = useState<PhysioDischargeLetterSend[]>([]);

  const [reason, setReason] = useState<DischargeReason>("goals_met");
  const [finalPainScore, setFinalPainScore] = useState("");
  const [outcomeSummary, setOutcomeSummary] = useState("");
  const [goalsAchievedText, setGoalsAchievedText] = useState("");
  const [goalsPartialText, setGoalsPartialText] = useState("");
  const [goalsNotAchievedText, setGoalsNotAchievedText] = useState("");
  const [residualLimitations, setResidualLimitations] = useState("");
  const [recommendations, setRecommendations] = useState("");
  const [referralOnDischarge, setReferralOnDischarge] = useState("");
  const [dischargeHepPrescribed, setDischargeHepPrescribed] = useState(false);
  const [returnIfNeeded, setReturnIfNeeded] = useState(true);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiDischargePayload | null>(null);
  const [aiMeta, setAiMeta] = useState<{ modelUsed?: string; source?: string; latencyMs?: number }>({});

  const [beforeAfterRows, setBeforeAfterRows] = useState<OutcomeBeforeAfterRow[]>([]);
  const [signed, setSigned] = useState(false);

  const [openSections, setOpenSections] = useState<Set<SectionKey>>(
    new Set(["summary", "comparison", "metrics", "goals", "recommendations"]),
  );

  const toggleSection = useCallback((key: SectionKey) => {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const isLocked = discharge?.dischargeLetterSent === true;

  // Latest successful email date per recipient role, derived from the
  // send history already loaded into the page. Used to warn physios
  // before re-emailing someone who has already received the letter.
  const lastSuccessfulSendByRole = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of letterSends) {
      if (!s.success) continue;
      for (const r of s.recipients ?? []) {
        const existing = map.get(r.role);
        if (!existing || new Date(s.sentAt).getTime() > new Date(existing).getTime()) {
          map.set(r.role, s.sentAt);
        }
      }
    }
    return map;
  }, [letterSends]);

  const patientLastEmailed = lastSuccessfulSendByRole.get("patient") ?? null;
  const doctorLastEmailed = lastSuccessfulSendByRole.get("referring_doctor") ?? null;
  const needsResendConfirm =
    (emailToPatient && patientLastEmailed !== null) ||
    (emailToReferringDoctor && doctorLastEmailed !== null);

  const refreshLetterSends = useCallback(async (dischargeId: number) => {
    try {
      const { sends } = await physioApi.listDischargeLetterSends(dischargeId);
      setLetterSends(sends);
    } catch {
      // non-fatal — the history strip is best-effort
    }
  }, []);

  const populateFromRow = useCallback((d: PhysioDischargeAssessment) => {
    setDischarge(d);
    if (d.dischargeLetterSent === true) setSigned(true);
    if (d.dischargeReason) setReason(d.dischargeReason);
    if (d.finalPainScore != null) setFinalPainScore(String(d.finalPainScore));
    if (d.outcomeSummary) setOutcomeSummary(d.outcomeSummary);
    if (Array.isArray(d.goalsAchieved)) setGoalsAchievedText((d.goalsAchieved as string[]).join("\n"));
    if (Array.isArray(d.goalsPartial)) setGoalsPartialText((d.goalsPartial as string[]).join("\n"));
    if (Array.isArray(d.goalsNotAchieved)) setGoalsNotAchievedText((d.goalsNotAchieved as string[]).join("\n"));
    if (d.residualLimitations) setResidualLimitations(d.residualLimitations);
    if (d.recommendations) setRecommendations(d.recommendations);
    if (d.referralOnDischarge) setReferralOnDischarge(d.referralOnDischarge);
    setDischargeHepPrescribed(d.dischargeHepPrescribed);
    setReturnIfNeeded(d.returnIfNeeded);
    if (d.aiDischargeSummary) {
      setAiResult({ summary_text: d.aiDischargeSummary });
    }
  }, []);

  // Load episode + (existing or by-id) discharge
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const ep = await physioApi.getEpisode(episodeId);
        if (cancelled) return;
        setEpisode(ep);
        if (routeDischargeId) {
          const d = await physioApi.getDischargeById(routeDischargeId);
          if (cancelled) return;
          populateFromRow(d);
          void refreshLetterSends(d.id);
        } else {
          const r = await physioApi.getDischarge(episodeId);
          if (cancelled) return;
          if (r.discharge) {
            populateFromRow(r.discharge);
            void refreshLetterSends(r.discharge.id);
            // Bookmark the canonical URL
            setLocation(`/physio/episodes/${episodeId}/discharge/${r.discharge.id}`, { replace: true });
          }
        }
      } catch (e) {
        if (!cancelled) {
          toast({ title: "Failed to load discharge", description: (e as Error).message, variant: "destructive" });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [episodeId, routeDischargeId, populateFromRow, setLocation, toast]);

  // Outcome before/after comparison — load once per episode
  useEffect(() => {
    let cancelled = false;
    physioApi
      .listOutcomes(episodeId)
      .then((res) => {
        if (cancelled) return;
        setBeforeAfterRows(buildBeforeAfter(res.outcomes as PhysioOutcomeScore[]));
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [episodeId]);

  const handleAiSummarise = async () => {
    setAiLoading(true);
    try {
      const [sessionsRes, outcomesRes] = await Promise.all([
        physioApi.listSessions(episodeId),
        physioApi.listOutcomes(episodeId),
      ]);
      const sessions = sessionsRes.sessions as PhysioSession[];
      const attended = sessions.filter((s) => s.attendanceStatus === "present");
      const attendanceRate = sessions.length > 0 ? attended.length / sessions.length : 0;
      const outcomes = outcomesRes.outcomes as PhysioOutcomeScore[];
      const baseline = outcomes
        .filter((o) => o.measurementPoint === "baseline")
        .sort((a, b) => new Date(a.scoreDate).getTime() - new Date(b.scoreDate).getTime())[0];
      const last = outcomes
        .filter((o) => o.scoreName === baseline?.scoreName)
        .sort((a, b) => new Date(b.scoreDate).getTime() - new Date(a.scoreDate).getTime())[0];
      const goalsAchieved = goalsAchievedText.split("\n").map((l) => l.trim()).filter(Boolean);

      const result = await physioApi.ai<AiDischargePayload>("generateDischargeSummary", {
        episode_id: episodeId,
        diagnosis: episode?.diagnosis ?? undefined,
        total_sessions: attended.length,
        attendance_rate: Number(attendanceRate.toFixed(2)),
        initial_outcome: baseline ? {
          score_name: baseline.scoreName,
          raw_score: baseline.rawScore != null ? Number(baseline.rawScore) : undefined,
        } : undefined,
        final_outcome: last ? {
          score_name: last.scoreName,
          raw_score: last.rawScore != null ? Number(last.rawScore) : undefined,
        } : undefined,
        goals_achieved: goalsAchieved.length > 0 ? goalsAchieved : undefined,
        recommendations: recommendations || undefined,
      });
      setAiResult(result.data);
      setAiMeta({ modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs });
      if (!openSections.has("ai")) {
        setOpenSections((prev) => new Set([...prev, "ai"]));
      }
      toast({ title: "AI summary ready" });
    } catch {
      toast({ title: "AI unavailable", description: "Complete the summary manually.", variant: "destructive" });
    } finally {
      setAiLoading(false);
    }
  };

  const applyAiSummary = () => {
    if (!aiResult) return;
    setOutcomeSummary(aiResult.summary_text);
    toast({ title: "Summary applied" });
  };

  const buildPayload = () => {
    const body: Record<string, unknown> = {};
    body.dischargeReason = reason;
    if (finalPainScore !== "") body.finalPainScore = Number(finalPainScore);
    if (outcomeSummary.trim()) body.outcomeSummary = outcomeSummary.trim();
    const ach = goalsAchievedText.split("\n").map((l) => l.trim()).filter(Boolean);
    const part = goalsPartialText.split("\n").map((l) => l.trim()).filter(Boolean);
    const not = goalsNotAchievedText.split("\n").map((l) => l.trim()).filter(Boolean);
    if (ach.length) body.goalsAchieved = ach;
    if (part.length) body.goalsPartial = part;
    if (not.length) body.goalsNotAchieved = not;
    if (residualLimitations.trim()) body.residualLimitations = residualLimitations.trim();
    if (recommendations.trim()) body.recommendations = recommendations.trim();
    if (referralOnDischarge.trim()) body.referralOnDischarge = referralOnDischarge.trim();
    body.dischargeHepPrescribed = dischargeHepPrescribed;
    body.returnIfNeeded = returnIfNeeded;
    return body;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (discharge) {
        const updated = await physioApi.updateDischarge(discharge.id, buildPayload());
        populateFromRow(updated);
        toast({ title: "Discharge updated" });
      } else {
        const created = await physioApi.createDischarge({ episodeId, ...buildPayload() });
        populateFromRow(created);
        setLocation(`/physio/episodes/${episodeId}/discharge/${created.id}`, { replace: true });
        toast({ title: "Episode discharged" });
      }
    } catch (e) {
      const err = e as Error & { body?: { code?: string } };
      if (err?.body?.code === "DISCHARGE_EXISTS") {
        toast({ title: "Already discharged", description: "Reloading existing discharge.", variant: "destructive" });
        const r = await physioApi.getDischarge(episodeId);
        if (r.discharge) populateFromRow(r.discharge);
      } else if (err?.body?.code === "DISCHARGE_LOCKED") {
        toast({ title: "Locked", description: "Discharge letter has been sent — record is immutable.", variant: "destructive" });
      } else {
        toast({ title: "Save failed", description: describePhysioSaveError(err), variant: "destructive" });
      }
    } finally {
      setSaving(false);
    }
  };

  // Both gated on a saved discharge whose key fields are filled in
  // (so the printed letter has real content), plus the physio's
  // sign-off — or an already-locked row, in which case the formal
  // letter was sent so we let physios re-print/re-email anytime.
  // This mirrors the server's isAssessmentComplete check exactly so
  // the buttons don't promise something the API will reject.
  const dischargeIsComplete =
    discharge !== null &&
    !!discharge.dischargeReason &&
    !!discharge.outcomeSummary &&
    discharge.outcomeSummary.trim().length > 0;
  const canPrintOrEmail =
    discharge !== null && (isLocked || (dischargeIsComplete && signed));
  const printEmailDisabledReason = !discharge
    ? "Save the discharge before printing or emailing"
    : isLocked
      ? undefined
      : !dischargeIsComplete
        ? "Set a discharge reason and outcome summary, then save"
        : !signed
          ? "Sign the assessment to enable printing/emailing"
          : undefined;

  const handleDownloadPdf = async () => {
    if (!discharge) return;
    setPrinting(true);
    try {
      const { blob, filename } = await physioApi.getDischargeLetterPdf(discharge.id);
      // Trigger a real file save through a transient anchor so the
      // browser uses the PDF filename the server picked rather than
      // the route URL. The object URL is revoked on the next tick to
      // keep memory tidy.
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast({ title: "Letter downloaded", description: filename });
    } catch (e) {
      const err = e as Error & { body?: { code?: string; message?: string } };
      if (err?.body?.code === "ASSESSMENT_INCOMPLETE") {
        toast({
          title: "Assessment not complete",
          description:
            err.body?.message ??
            "Set a discharge reason and outcome summary, then save before downloading.",
          variant: "destructive",
        });
      } else {
        toast({ title: "Download failed", description: err.message, variant: "destructive" });
      }
    } finally {
      setPrinting(false);
    }
  };

  const openEmailDialog = async () => {
    if (!discharge) return;
    setEmailing(true);
    try {
      const letter = await physioApi.getDischargeLetter(discharge.id);
      setEmailRecipients(letter.recipients);
      // Pre-tick the recipients we actually have an email for so the
      // physio doesn't have to think about it for the common case.
      setEmailToPatient(Boolean(letter.recipients.patient?.email));
      setEmailToReferringDoctor(Boolean(letter.recipients.referringDoctor?.email));
      setEmailExtras("");
      setResendArmed(false);
      setEmailDialogOpen(true);
    } catch (e) {
      toast({ title: "Could not load letter", description: (e as Error).message, variant: "destructive" });
    } finally {
      setEmailing(false);
    }
  };

  const handleSendEmail = async () => {
    if (!discharge) return;
    const additional = emailExtras
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!emailToPatient && !emailToReferringDoctor && additional.length === 0) {
      toast({
        title: "Pick a recipient",
        description: "Tick the patient, the referring clinician, or add an email.",
        variant: "destructive",
      });
      return;
    }
    // If a ticked recipient already received the letter, require a
    // conscious second click before re-sending.
    if (needsResendConfirm && !resendArmed) {
      setResendArmed(true);
      const already: string[] = [];
      if (emailToPatient && patientLastEmailed) already.push("the patient");
      if (emailToReferringDoctor && doctorLastEmailed) already.push("the referring clinician");
      toast({
        title: "Already emailed",
        description: `${already.join(" and ")} already received this letter. Click again to confirm a re-send.`,
        variant: "destructive",
      });
      return;
    }
    setEmailing(true);
    try {
      const result = await physioApi.emailDischargeLetter(discharge.id, {
        toPatient: emailToPatient,
        toReferringDoctor: emailToReferringDoctor,
        additionalEmails: additional,
      });
      const labelFor = (key: string) =>
        key === "patient"
          ? "patient"
          : key === "referring_doctor"
            ? "referring clinician"
            : key;
      const missingNote =
        result.missing && result.missing.length > 0
          ? ` (skipped ${result.missing.map(labelFor).join(", ")} — no email on file)`
          : "";
      toast({
        title: "Letter emailed",
        description: `Sent to ${result.recipients.length} recipient${result.recipients.length === 1 ? "" : "s"}${missingNote}.`,
      });
      setEmailDialogOpen(false);
      void refreshLetterSends(discharge.id);
    } catch (e) {
      const err = e as Error & { body?: { code?: string; missing?: string[]; email?: string; message?: string } };
      const code = err?.body?.code;
      if (code === "ASSESSMENT_INCOMPLETE") {
        toast({
          title: "Assessment not complete",
          description:
            err.body?.message ??
            "Set a discharge reason and outcome summary, then save before emailing.",
          variant: "destructive",
        });
      } else if (code === "EMAIL_NOT_CONFIGURED") {
        toast({
          title: "Email not set up",
          description: "Ask your admin to configure SMTP before sending letters.",
          variant: "destructive",
        });
      } else if (code === "MISSING_RECIPIENT_EMAIL") {
        toast({
          title: "No email on file",
          description: `Add an email for: ${(err.body?.missing ?? []).join(", ")}`,
          variant: "destructive",
        });
      } else if (code === "INVALID_EMAIL") {
        toast({
          title: "Invalid email",
          description: err.body?.email ?? "Check the addresses you entered.",
          variant: "destructive",
        });
      } else {
        toast({ title: "Send failed", description: err.message, variant: "destructive" });
      }
    } finally {
      setEmailing(false);
    }
  };

  const handleSendLetter = async () => {
    if (!discharge) return;
    if (!signed) {
      toast({
        title: "Sign first",
        description: "Tick the sign box to confirm before sending the letter.",
        variant: "destructive",
      });
      return;
    }
    setSendingLetter(true);
    try {
      const updated = await physioApi.sendDischargeLetter(discharge.id);
      populateFromRow(updated);
      toast({ title: "Discharge letter sent" });
    } catch (e) {
      toast({ title: "Send failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setSendingLetter(false);
    }
  };

  if (loading) {
    return (
      <div>
        <PhysioSubNav />
        <div className="max-w-5xl mx-auto p-4 md:p-6">
          <div className="text-sm text-muted-foreground">Loading discharge…</div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PhysioSubNav />
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-4 pb-24">
        <div className="flex items-center gap-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLocation(`/physio/episodes/${episodeId}`)}
            data-testid="button-physio-discharge-back"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h1 className="text-lg font-semibold">
              {discharge ? "Discharge Assessment" : isNew ? "Discharge Episode" : "Discharge Assessment"}
            </h1>
            <p className="text-xs text-muted-foreground">
              Episode #{episodeId}
              {discharge && ` · ${new Date(discharge.dischargeDate).toLocaleDateString()}`}
              {episode?.totalSessionsPlanned != null && ` · ${episode.sessionsCompleted}/${episode.totalSessionsPlanned} sessions`}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {isLocked ? (
              <span
                className="text-xs px-2 py-1 rounded bg-blue-100 text-blue-700 inline-flex items-center gap-1"
                data-testid="badge-physio-discharge-locked"
              >
                <Lock className="h-3 w-3" /> Locked (letter sent)
              </span>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleAiSummarise()}
                disabled={aiLoading}
                data-testid="button-physio-discharge-ai"
              >
                <Sparkles className="h-4 w-4 mr-1" />
                {aiLoading ? "Drafting…" : "AI summary"}
              </Button>
            )}
            {discharge && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleDownloadPdf()}
                disabled={!canPrintOrEmail || printing}
                title={printEmailDisabledReason}
                data-testid="button-physio-discharge-print"
              >
                <Download className="h-4 w-4 mr-1" />
                {printing ? "Preparing…" : "Download PDF"}
              </Button>
            )}
            {discharge && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void openEmailDialog()}
                disabled={!canPrintOrEmail || emailing}
                title={printEmailDisabledReason}
                data-testid="button-physio-discharge-email"
              >
                <Mail className="h-4 w-4 mr-1" />
                {emailing && !emailDialogOpen ? "Loading…" : "Email letter"}
              </Button>
            )}
            {discharge && !isLocked && (
              <Button
                size="sm"
                onClick={() => void handleSendLetter()}
                disabled={sendingLetter || !signed}
                title={signed ? undefined : "Sign the assessment to enable sending"}
                data-testid="button-physio-discharge-send-letter"
              >
                <FileSignature className="h-4 w-4 mr-1" />
                {sendingLetter ? "Sending…" : "Sign & send letter"}
              </Button>
            )}
          </div>
        </div>

        <LetterSendHistory sends={letterSends} />

        <Section
          id="summary"
          title="Summary"
          open={openSections.has("summary")}
          onToggle={() => toggleSection("summary")}
        >
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label>Discharge reason</Label>
              <Select
                value={reason}
                onValueChange={(v) => setReason(v as DischargeReason)}
                disabled={isLocked}
              >
                <SelectTrigger data-testid="select-physio-discharge-reason"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {REASONS.map((r) => (
                    <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Final pain score (0–10)</Label>
              <Input
                type="number"
                min={0}
                max={10}
                value={finalPainScore}
                onChange={(e) => setFinalPainScore(e.target.value)}
                readOnly={isLocked}
                data-testid="input-physio-discharge-pain"
              />
            </div>
          </div>
          <div>
            <Label>Outcome summary</Label>
            <Textarea
              rows={4}
              value={outcomeSummary}
              onChange={(e) => setOutcomeSummary(e.target.value)}
              readOnly={isLocked}
              placeholder="Final clinical narrative — progress made, current status, and overall outcome."
              data-testid="textarea-physio-discharge-outcome"
            />
          </div>
        </Section>

        {aiResult && (
          <Section
            id="ai"
            title="AI discharge summary"
            badge={<span className="text-xs bg-indigo-100 text-indigo-700 px-1.5 rounded">AI</span>}
            open={openSections.has("ai")}
            onToggle={() => toggleSection("ai")}
          >
            <AiInsightCard
              title="Drafted discharge narrative"
              modelUsed={aiMeta.modelUsed}
              source={aiMeta.source}
              latencyMs={aiMeta.latencyMs}
              content={
                <div className="space-y-3">
                  <p className="whitespace-pre-wrap text-sm">{aiResult.summary_text}</p>
                  {!isLocked && (
                    <Button size="sm" onClick={applyAiSummary} data-testid="button-physio-discharge-apply-ai">
                      <CheckCircle2 className="h-4 w-4 mr-1" /> Use as outcome summary
                    </Button>
                  )}
                </div>
              }
            />
          </Section>
        )}

        <Section
          id="comparison"
          title="Before vs after outcomes"
          badge={
            beforeAfterRows.length > 0 ? (
              <span className="text-[10px] text-muted-foreground">
                {beforeAfterRows.length}{" "}
                {beforeAfterRows.length === 1 ? "score" : "scores"}
              </span>
            ) : undefined
          }
          open={openSections.has("comparison")}
          onToggle={() => toggleSection("comparison")}
        >
          {beforeAfterRows.length === 0 ? (
            <p
              className="text-xs text-muted-foreground"
              data-testid="text-physio-discharge-comparison-empty"
            >
              No outcome scores recorded for this episode yet.
            </p>
          ) : (
            <div
              className="overflow-x-auto"
              data-testid="table-physio-discharge-comparison"
            >
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-1 pr-3 font-medium">Score</th>
                    <th className="py-1 pr-3 font-medium">Before</th>
                    <th className="py-1 pr-3 font-medium">After</th>
                    <th className="py-1 font-medium">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {beforeAfterRows.map((row) => (
                    <tr
                      key={row.scoreName}
                      className="border-b last:border-b-0"
                      data-testid={`row-physio-discharge-comparison-${row.scoreName}`}
                    >
                      <td className="py-1.5 pr-3 font-medium">{row.scoreName}</td>
                      <td className="py-1.5 pr-3">
                        {row.before?.rawScore != null
                          ? `${row.before.rawScore} (${new Date(row.before.date).toLocaleDateString()})`
                          : "—"}
                      </td>
                      <td className="py-1.5 pr-3">
                        {row.after?.rawScore != null
                          ? `${row.after.rawScore} (${new Date(row.after.date).toLocaleDateString()})`
                          : "—"}
                      </td>
                      <td className="py-1.5">
                        {row.delta == null ? (
                          "—"
                        ) : (
                          <span
                            className={
                              row.delta > 0
                                ? "text-emerald-700"
                                : row.delta < 0
                                  ? "text-red-700"
                                  : "text-muted-foreground"
                            }
                          >
                            {row.delta > 0 ? "+" : ""}
                            {row.delta}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        <Section
          id="goals"
          title="Goals review"
          open={openSections.has("goals")}
          onToggle={() => toggleSection("goals")}
        >
          <div>
            <Label>Goals achieved (one per line)</Label>
            <Textarea
              rows={3}
              value={goalsAchievedText}
              onChange={(e) => setGoalsAchievedText(e.target.value)}
              readOnly={isLocked}
              data-testid="textarea-physio-discharge-goals-achieved"
            />
          </div>
          <div>
            <Label>Goals partially achieved (one per line)</Label>
            <Textarea
              rows={2}
              value={goalsPartialText}
              onChange={(e) => setGoalsPartialText(e.target.value)}
              readOnly={isLocked}
              data-testid="textarea-physio-discharge-goals-partial"
            />
          </div>
          <div>
            <Label>Goals not achieved (one per line)</Label>
            <Textarea
              rows={2}
              value={goalsNotAchievedText}
              onChange={(e) => setGoalsNotAchievedText(e.target.value)}
              readOnly={isLocked}
              data-testid="textarea-physio-discharge-goals-not"
            />
          </div>
        </Section>

        <Section
          id="metrics"
          title="Residual limitations"
          open={openSections.has("metrics")}
          onToggle={() => toggleSection("metrics")}
        >
          <div>
            <Label>Residual limitations</Label>
            <Textarea
              rows={3}
              value={residualLimitations}
              onChange={(e) => setResidualLimitations(e.target.value)}
              readOnly={isLocked}
              placeholder="Any remaining limitations the patient should be aware of."
              data-testid="textarea-physio-discharge-residual"
            />
          </div>
        </Section>

        <Section
          id="recommendations"
          title="Recommendations & follow-up"
          open={openSections.has("recommendations")}
          onToggle={() => toggleSection("recommendations")}
        >
          <div>
            <Label>Recommendations</Label>
            <Textarea
              rows={3}
              value={recommendations}
              onChange={(e) => setRecommendations(e.target.value)}
              readOnly={isLocked}
              placeholder="Activity guidance, return-to-sport criteria, ergonomic advice…"
              data-testid="textarea-physio-discharge-recommendations"
            />
          </div>
          <div>
            <Label>Referral on discharge</Label>
            <Input
              value={referralOnDischarge}
              onChange={(e) => setReferralOnDischarge(e.target.value)}
              readOnly={isLocked}
              placeholder="e.g. Orthopaedic follow-up in 6 weeks"
              data-testid="input-physio-discharge-referral"
            />
          </div>
          <div className="flex items-center gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={dischargeHepPrescribed}
                onChange={(e) => setDischargeHepPrescribed(e.target.checked)}
                disabled={isLocked}
                data-testid="checkbox-physio-discharge-hep"
              />
              Discharge HEP prescribed
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={returnIfNeeded}
                onChange={(e) => setReturnIfNeeded(e.target.checked)}
                disabled={isLocked}
                data-testid="checkbox-physio-discharge-return"
              />
              Return if needed
            </label>
          </div>
        </Section>

        <div className="fixed bottom-0 left-0 right-0 border-t bg-card/95 backdrop-blur z-10">
          <div className="max-w-5xl mx-auto p-3 flex flex-wrap items-center justify-between gap-3">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setLocation(`/physio/episodes/${episodeId}`)}
              data-testid="button-physio-discharge-cancel"
            >
              Back to episode
            </Button>
            {discharge && !isLocked && (
              <label
                className="flex items-center gap-2 text-xs"
                data-testid="label-physio-discharge-sign"
              >
                <input
                  type="checkbox"
                  checked={signed}
                  onChange={(e) => setSigned(e.target.checked)}
                  data-testid="checkbox-physio-discharge-sign"
                />
                <FileSignature className="h-3.5 w-3.5" />
                <span>
                  I have reviewed this assessment and I am signing it as the
                  attending physiotherapist.
                </span>
              </label>
            )}
            {!isLocked && (
              <Button
                onClick={() => void handleSave()}
                disabled={saving}
                data-testid="button-physio-discharge-save"
              >
                {saving ? "Saving…" : discharge ? "Save changes" : "Discharge episode"}
              </Button>
            )}
          </div>
        </div>
      </div>

      <Dialog open={emailDialogOpen} onOpenChange={setEmailDialogOpen}>
        <DialogContent
          className="max-w-md"
          data-testid="dialog-physio-discharge-email"
        >
          <DialogHeader>
            <DialogTitle>Email discharge letter</DialogTitle>
            <DialogDescription>
              Send a copy of the signed letter to the patient, the referring
              clinician, or any extra address.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={emailToPatient}
                disabled={!emailRecipients?.patient?.email}
                onChange={(e) => {
                  setEmailToPatient(e.target.checked);
                  setResendArmed(false);
                }}
                data-testid="checkbox-physio-discharge-email-patient"
              />
              <span>
                <span className="font-medium">Patient</span>
                {emailRecipients?.patient ? (
                  <>
                    {" — "}
                    {emailRecipients.patient.name}
                    {emailRecipients.patient.email ? (
                      <span className="text-muted-foreground"> ({emailRecipients.patient.email})</span>
                    ) : (
                      <span className="text-destructive"> (no email on file)</span>
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground"> — no patient linked</span>
                )}
                {patientLastEmailed && (
                  <span
                    className="block text-xs text-amber-600 mt-0.5"
                    data-testid="warning-physio-discharge-email-patient-resend"
                  >
                    Already emailed on {formatSendDate(patientLastEmailed)}
                  </span>
                )}
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={emailToReferringDoctor}
                disabled={!emailRecipients?.referringDoctor?.email}
                onChange={(e) => {
                  setEmailToReferringDoctor(e.target.checked);
                  setResendArmed(false);
                }}
                data-testid="checkbox-physio-discharge-email-doctor"
              />
              <span>
                <span className="font-medium">Referring clinician</span>
                {emailRecipients?.referringDoctor ? (
                  <>
                    {" — "}
                    {emailRecipients.referringDoctor.name}
                    {emailRecipients.referringDoctor.email ? (
                      <span className="text-muted-foreground"> ({emailRecipients.referringDoctor.email})</span>
                    ) : (
                      <span className="text-destructive"> (no email on file)</span>
                    )}
                  </>
                ) : (
                  <span className="text-muted-foreground"> — no referring clinician on file</span>
                )}
                {doctorLastEmailed && (
                  <span
                    className="block text-xs text-amber-600 mt-0.5"
                    data-testid="warning-physio-discharge-email-doctor-resend"
                  >
                    Already emailed on {formatSendDate(doctorLastEmailed)}
                  </span>
                )}
              </span>
            </label>
            <div className="space-y-1">
              <Label htmlFor="discharge-email-extras" className="text-xs">
                Additional emails (comma or space separated)
              </Label>
              <Input
                id="discharge-email-extras"
                placeholder="gp@example.com, carer@example.com"
                value={emailExtras}
                onChange={(e) => setEmailExtras(e.target.value)}
                data-testid="input-physio-discharge-email-extras"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setEmailDialogOpen(false)}
              disabled={emailing}
              data-testid="button-physio-discharge-email-cancel"
            >
              Cancel
            </Button>
            <Button
              onClick={() => void handleSendEmail()}
              disabled={emailing}
              variant={needsResendConfirm && resendArmed ? "destructive" : "default"}
              data-testid="button-physio-discharge-email-send"
            >
              {emailing
                ? "Sending…"
                : needsResendConfirm && resendArmed
                  ? "Confirm re-send"
                  : "Send email"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
