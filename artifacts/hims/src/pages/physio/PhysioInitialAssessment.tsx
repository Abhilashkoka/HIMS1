import { useEffect, useMemo, useState, useCallback } from "react";
import { useParams, useLocation } from "wouter";
import {
  ArrowLeft,
  FileSignature,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Sparkles,
  Save,
  Printer,
} from "lucide-react";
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
import { useToast } from "@/hooks/use-toast";
import {
  describePhysioSaveError,
  physioApi,
  resolveEnabledInstruments,
  unionEnabledInstruments,
  deriveEpisodeSpecialty,
  type OutcomeScoreName,
  type PhysioAssessment,
  type PhysioEpisode,
  type PhysioOutcomeScoreConfig,
} from "@/lib/physio-api";
import { PhysioSubNav } from "./components/PhysioSubNav";
import { AiInsightCard } from "./components/AiInsightCard";
import { BodyChartCanvas, type PainMarker } from "./components/BodyChartCanvas";
import { RomMeasurementTable, getDefaultRomEntries, type RomEntry } from "./components/RomMeasurementTable";
import { StrengthTestGrid, getDefaultStrengthEntries, type StrengthEntry } from "./components/StrengthTestGrid";
import { SpecialTestsPanel, getDefaultSpecialTests, type SpecialTestEntry, TESTS_BY_REGION } from "./components/SpecialTestsPanel";
import { OutcomeScoreForm, type OutcomeScoreEntry } from "./components/OutcomeScoreForm";
import {
  NeurologicalPanel,
  getDefaultNeurologicalFindings,
  type NeurologicalFindings,
} from "./components/NeurologicalPanel";
import {
  type BodyRegion,
  deriveRelevantRegions,
  BODY_REGION_LABELS,
  SPECIAL_TEST_REGION_TO_BODY,
} from "./components/bodyRegions";
import { PhysioAssessmentPrintReport } from "./components/PhysioAssessmentPrintReport";

const RED_FLAGS = [
  "Cauda equina syndrome signs",
  "Progressive neurological deficit",
  "Unexplained weight loss",
  "History of cancer",
  "Fever / systemic illness",
  "Severe unremitting night pain",
  "Recent significant trauma",
  "Saddle anaesthesia",
  "Bilateral neurological signs",
  "Age of onset < 20 or > 55",
];

const YELLOW_FLAGS = [
  "Belief that pain is harmful / disabling",
  "Fear-avoidance behaviour",
  "Low mood / social withdrawal",
  "Expectation of passive treatment",
  "Prolonged rest / reduced activity",
  "Work dissatisfaction",
  "Pending litigation / compensation claim",
  "Overprotective family / partner",
];

interface FormState {
  assessmentType: string;
  chiefComplaint: string;
  onsetDate: string;
  onsetType: string;
  durationWeeks: string;
  painScoreNrs: string;
  aggravatingFactors: string;
  easingFactors: string;
  previousEpisodes: boolean;
  previousPhysio: boolean;
  previousPhysioOutcome: string;
  posturalFindings: string;
  gaitFindings: string;
  clinicalImpression: string;
  physioDiagnosis: string;
  icd10Suggestion: string;
  precautions: string;
  contraindications: string;
}

type SectionKey =
  | "subjective"
  | "bodyChart"
  | "flags"
  | "rom"
  | "strength"
  | "specialTests"
  | "neuro"
  | "outcomes"
  | "impression"
  | "ai";

function Section({
  id,
  title,
  open,
  onToggle,
  badge,
  children,
}: {
  id: string;
  title: string;
  open: boolean;
  onToggle: () => void;
  badge?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border bg-card" data-testid={`section-${id}`}>
      <button
        type="button"
        className="flex w-full items-center justify-between px-4 py-3 text-left"
        onClick={onToggle}
      >
        <span className="text-sm font-semibold">{title}</span>
        <div className="flex items-center gap-2">
          {badge}
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        </div>
      </button>
      {open && <div className="border-t px-4 py-4 space-y-3">{children}</div>}
    </div>
  );
}

export default function PhysioInitialAssessment() {
  const params = useParams<{ episodeId: string; assessmentId?: string }>();
  const episodeId = Number(params.episodeId);
  const assessmentId = params.assessmentId ? Number(params.assessmentId) : null;
  const isEdit = assessmentId !== null;
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const [form, setForm] = useState<FormState>({
    assessmentType: "initial",
    chiefComplaint: "",
    onsetDate: "",
    onsetType: "",
    durationWeeks: "",
    painScoreNrs: "",
    aggravatingFactors: "",
    easingFactors: "",
    previousEpisodes: false,
    previousPhysio: false,
    previousPhysioOutcome: "",
    posturalFindings: "",
    gaitFindings: "",
    clinicalImpression: "",
    physioDiagnosis: "",
    icd10Suggestion: "",
    precautions: "",
    contraindications: "",
  });

  const [bodyChartData, setBodyChartData] = useState<PainMarker[]>([]);
  const [romEntries, setRomEntries] = useState<RomEntry[]>(getDefaultRomEntries());
  const [strengthEntries, setStrengthEntries] = useState<StrengthEntry[]>(getDefaultStrengthEntries());
  const [specialTests, setSpecialTests] = useState<SpecialTestEntry[]>(getDefaultSpecialTests());
  const [outcomeScores, setOutcomeScores] = useState<OutcomeScoreEntry[]>([]);
  const [neuroFindings, setNeuroFindings] = useState<NeurologicalFindings>(
    getDefaultNeurologicalFindings(),
  );
  const [redFlags, setRedFlags] = useState<Set<string>>(new Set());
  const [yellowFlags, setYellowFlags] = useState<Set<string>>(new Set());

  const [openSections, setOpenSections] = useState<Set<SectionKey>>(
    new Set(["subjective", "bodyChart", "flags"]),
  );
  const [saving, setSaving] = useState(false);
  const [signing, setSigning] = useState(false);
  const [loading, setLoading] = useState(false);
  const [existingAssessment, setExistingAssessment] = useState<PhysioAssessment | null>(null);
  const isReadOnly = existingAssessment?.signedAt != null;
  // Episode context for the printable report header (Task #1055).
  // Best-effort: a failed load just omits episode metadata from the
  // printout, the rest of the document still renders.
  const [episode, setEpisode] = useState<PhysioEpisode | null>(null);

  // Task #1056 — fields auto-populated from the referral/episode on a
  // brand-new assessment. Tracked so we can show a one-time banner
  // telling the clinician what was pre-filled (they remain editable).
  const [referralPrefilledFields, setReferralPrefilledFields] = useState<string[]>([]);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiSuggestedTests, setAiSuggestedTests] = useState<string[]>([]);
  const [aiSuggestedRegions, setAiSuggestedRegions] = useState<BodyRegion[]>([]);
  const [aiDiagnosisSuggestions, setAiDiagnosisSuggestions] = useState<string[]>([]);
  const [aiDiagnosisLabels, setAiDiagnosisLabels] = useState<Record<string, string>>({});
  const [aiMeta, setAiMeta] = useState<{ modelUsed?: string; source?: string; latencyMs?: number }>({});

  // Org-level outcome-score config drives which instruments appear in
  // the "Add outcome tool" dropdown. Loaded once on mount; missing
  // settings (e.g. permission denied, network) leave the form fully
  // unfiltered so the page never breaks the assessor's flow.
  const [outcomeConfig, setOutcomeConfig] = useState<PhysioOutcomeScoreConfig | null>(null);
  const [outcomeSpecialty, setOutcomeSpecialty] = useState<string>("");

  useEffect(() => {
    let cancelled = false;
    // Use the lightweight clinician-readable endpoint — `getSettings`
    // requires `physio_settings` view permission which therapists
    // don't have. On error we leave `outcomeConfig` null so the
    // dropdown fails open (better to show all instruments than to
    // silently block clinical work if the network is flaky), but the
    // happy path still strictly honours the admin config.
    physioApi
      .getOutcomeScoreConfig()
      .then((r) => {
        if (cancelled) return;
        setOutcomeConfig(r.physioOutcomeScoreConfig ?? null);
      })
      .catch(() => {
        /* non-fatal — fall back to unfiltered dropdown */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const outcomeSpecialtyKeys = useMemo(
    () => (outcomeConfig ? Object.keys(outcomeConfig).sort() : []),
    [outcomeConfig],
  );

  const enabledInstruments = useMemo<Set<OutcomeScoreName> | null>(() => {
    if (outcomeSpecialty) {
      return resolveEnabledInstruments(outcomeConfig, outcomeSpecialty);
    }
    return unionEnabledInstruments(outcomeConfig);
  }, [outcomeConfig, outcomeSpecialty]);

  // Auto-pick the outcome-instrument specialty filter from the episode's
  // condition (explicit specialty, else derived from body region /
  // diagnosis / ICD-10). This pre-filters the instrument dropdown so the
  // assessor doesn't have to choose a specialty by hand every visit. We
  // only apply it once, and only while the filter is still on its
  // "All enabled instruments" default — the moment a user picks a
  // specialty by hand we never override their choice. A derived key that
  // doesn't match any configured specialty leaves the default in place.
  const [specialtyAutoApplied, setSpecialtyAutoApplied] = useState(false);
  useEffect(() => {
    if (specialtyAutoApplied) return;
    if (outcomeSpecialtyKeys.length === 0 || !episode) return;
    // Never clobber an early manual pick made before the episode/config
    // finished loading — only auto-apply while still on the default.
    if (outcomeSpecialty === "") {
      const derived = deriveEpisodeSpecialty(episode, outcomeSpecialtyKeys);
      if (derived) setOutcomeSpecialty(derived);
    }
    setSpecialtyAutoApplied(true);
  }, [specialtyAutoApplied, outcomeSpecialtyKeys, episode, outcomeSpecialty]);

  // Regions worth assessing, derived from the chief complaint + body-chart
  // pain markers, augmented by any regions the AI recommended. Drives the
  // default filtering of the ROM table and strength grid.
  const relevantRegions = useMemo<BodyRegion[]>(
    () =>
      deriveRelevantRegions({
        chiefComplaint: form.chiefComplaint,
        markers: bodyChartData,
        extra: aiSuggestedRegions,
      }),
    [form.chiefComplaint, bodyChartData, aiSuggestedRegions],
  );

  const toggleSection = useCallback((key: SectionKey) => {
    setOpenSections((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const toggleRedFlag = (flag: string) => {
    setRedFlags((prev) => {
      const next = new Set(prev);
      if (next.has(flag)) next.delete(flag);
      else next.add(flag);
      return next;
    });
  };

  const toggleYellowFlag = (flag: string) => {
    setYellowFlags((prev) => {
      const next = new Set(prev);
      if (next.has(flag)) next.delete(flag);
      else next.add(flag);
      return next;
    });
  };

  useEffect(() => {
    if (!isEdit) return;
    setLoading(true);
    physioApi
      .getAssessment(assessmentId!)
      .then((a) => {
        setExistingAssessment(a);
        setForm({
          assessmentType: a.assessmentType,
          chiefComplaint: a.chiefComplaint ?? "",
          onsetDate: a.onsetDate ?? "",
          onsetType: a.onsetType ?? "",
          durationWeeks: a.durationWeeks != null ? String(a.durationWeeks) : "",
          painScoreNrs: a.painScoreNrs != null ? String(a.painScoreNrs) : "",
          aggravatingFactors: a.aggravatingFactors ?? "",
          easingFactors: a.easingFactors ?? "",
          previousEpisodes: !!a.previousEpisodes,
          previousPhysio: !!a.previousPhysio,
          previousPhysioOutcome: a.previousPhysioOutcome ?? "",
          posturalFindings: a.posturalFindings ?? "",
          gaitFindings: a.gaitFindings ?? "",
          clinicalImpression: a.clinicalImpression ?? "",
          physioDiagnosis: a.physioDiagnosis ?? "",
          icd10Suggestion: a.icd10Suggestion ?? "",
          precautions: a.precautions ?? "",
          contraindications: a.contraindications ?? "",
        });
        if (Array.isArray(a.bodyChartData)) setBodyChartData(a.bodyChartData as PainMarker[]);
        if (Array.isArray(a.romMeasurements)) setRomEntries(a.romMeasurements as RomEntry[]);
        if (Array.isArray(a.strengthTesting)) setStrengthEntries(a.strengthTesting as StrengthEntry[]);
        if (Array.isArray(a.specialTests)) setSpecialTests(a.specialTests as SpecialTestEntry[]);
        if (Array.isArray(a.functionalScores)) setOutcomeScores(a.functionalScores as OutcomeScoreEntry[]);
        if (a.neurologicalFindings && typeof a.neurologicalFindings === "object" && !Array.isArray(a.neurologicalFindings)) {
          const nf = a.neurologicalFindings as Partial<NeurologicalFindings>;
          const base = getDefaultNeurologicalFindings();
          setNeuroFindings({
            reflexes: Array.isArray(nf.reflexes) ? nf.reflexes : base.reflexes,
            dermatomes: Array.isArray(nf.dermatomes) ? nf.dermatomes : base.dermatomes,
            myotomes: Array.isArray(nf.myotomes) ? nf.myotomes : base.myotomes,
          });
        }
        if (Array.isArray(a.redFlags)) setRedFlags(new Set(a.redFlags as string[]));
        if (Array.isArray(a.yellowFlags)) setYellowFlags(new Set(a.yellowFlags as string[]));
      })
      .catch((e) => {
        toast({ title: "Could not load assessment", description: (e as Error).message, variant: "destructive" });
      })
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assessmentId]);

  // Task #1056 — on a brand-new assessment, pre-fill clinical fields from
  // the originating referral (via the episode's referralId) so the
  // physiotherapist doesn't re-key data the referring doctor already
  // captured. Only blank fields are touched, so this never clobbers
  // anything the clinician has already typed. Failures are non-fatal —
  // the form just stays empty for manual entry.
  useEffect(() => {
    if (isEdit) return;
    if (!Number.isFinite(episodeId)) return;
    let cancelled = false;
    (async () => {
      try {
        const episode = await physioApi.getEpisode(episodeId);
        if (cancelled || episode.referralId == null) return;
        const referral = await physioApi.getReferral(episode.referralId);
        if (cancelled) return;
        const filled: string[] = [];
        setForm((prev) => {
          const next = { ...prev };
          if (!next.chiefComplaint && referral.referralReason) {
            next.chiefComplaint = referral.referralReason;
            filled.push("chief complaint");
          }
          if (!next.physioDiagnosis && referral.diagnosis) {
            next.physioDiagnosis = referral.diagnosis;
            filled.push("diagnosis");
          }
          if (!next.icd10Suggestion && referral.icd10Code) {
            next.icd10Suggestion = referral.icd10Code;
            filled.push("ICD-10");
          }
          if (!next.precautions && referral.precautions) {
            next.precautions = referral.precautions;
            filled.push("precautions");
          }
          if (!next.contraindications && referral.contraindications) {
            next.contraindications = referral.contraindications;
            filled.push("contraindications");
          }
          // A referral that names a surgery is, by definition, a
          // post-surgical case — seed the onset type accordingly.
          if (!next.onsetType && referral.surgeryId != null) {
            next.onsetType = "post_surgical";
            filled.push("onset type");
          }
          return next;
        });
        if (!cancelled && filled.length > 0) setReferralPrefilledFields(filled);
      } catch {
        /* non-fatal — leave the form blank for manual entry */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodeId, isEdit]);

  // Load episode metadata for the printable report header (best-effort).
  useEffect(() => {
    if (!Number.isFinite(episodeId) || episodeId <= 0) return;
    let cancelled = false;
    physioApi
      .getEpisode(episodeId)
      .then((e) => {
        if (!cancelled) setEpisode(e);
      })
      .catch(() => {
        /* non-fatal — printout omits episode metadata */
      });
    return () => {
      cancelled = true;
    };
  }, [episodeId]);

  // A neuro panel is "filled in" once any reflex / dermatome / myotome
  // cell has a non-null value. On a brand-new assessment we skip
  // sending the all-blank default so we don't persist an empty grid.
  const hasNeuroFindings = (nf: NeurologicalFindings) =>
    nf.reflexes.some((r) => r.left != null || r.right != null) ||
    nf.dermatomes.some((d) => d.left != null || d.right != null) ||
    nf.myotomes.some((m) => m.left != null || m.right != null);

  const buildPayload = () => {
    const p: Record<string, unknown> = { episodeId, assessmentType: form.assessmentType };

    const strOrNull = (v: string) => v || null;
    const numOrNull = (v: string) => (v ? Number(v) : null);

    if (isEdit) {
      p.chiefComplaint = strOrNull(form.chiefComplaint);
      p.onsetDate = strOrNull(form.onsetDate);
      p.onsetType = strOrNull(form.onsetType);
      p.durationWeeks = numOrNull(form.durationWeeks);
      p.painScoreNrs = numOrNull(form.painScoreNrs);
      p.bodyChartData = bodyChartData.length > 0 ? bodyChartData : [];
      p.aggravatingFactors = strOrNull(form.aggravatingFactors);
      p.easingFactors = strOrNull(form.easingFactors);
      p.previousEpisodes = form.previousEpisodes;
      p.previousPhysio = form.previousPhysio;
      p.previousPhysioOutcome = strOrNull(form.previousPhysioOutcome);
      p.redFlags = Array.from(redFlags);
      p.yellowFlags = Array.from(yellowFlags);
      p.posturalFindings = strOrNull(form.posturalFindings);
      p.gaitFindings = strOrNull(form.gaitFindings);
      p.romMeasurements = romEntries;
      p.strengthTesting = strengthEntries;
      p.specialTests = specialTests;
      p.neurologicalFindings = neuroFindings;
      p.functionalScores = outcomeScores;
      p.clinicalImpression = strOrNull(form.clinicalImpression);
      p.physioDiagnosis = strOrNull(form.physioDiagnosis);
      p.icd10Suggestion = strOrNull(form.icd10Suggestion);
      p.precautions = strOrNull(form.precautions);
      p.contraindications = strOrNull(form.contraindications);
    } else {
      if (form.chiefComplaint) p.chiefComplaint = form.chiefComplaint;
      if (form.onsetDate) p.onsetDate = form.onsetDate;
      if (form.onsetType) p.onsetType = form.onsetType;
      if (form.durationWeeks) p.durationWeeks = Number(form.durationWeeks);
      if (form.painScoreNrs) p.painScoreNrs = Number(form.painScoreNrs);
      if (bodyChartData.length > 0) p.bodyChartData = bodyChartData;
      if (form.aggravatingFactors) p.aggravatingFactors = form.aggravatingFactors;
      if (form.easingFactors) p.easingFactors = form.easingFactors;
      if (form.previousEpisodes) p.previousEpisodes = true;
      if (form.previousPhysio) p.previousPhysio = true;
      if (form.previousPhysioOutcome) p.previousPhysioOutcome = form.previousPhysioOutcome;
      if (redFlags.size > 0) p.redFlags = Array.from(redFlags);
      if (yellowFlags.size > 0) p.yellowFlags = Array.from(yellowFlags);
      if (form.posturalFindings) p.posturalFindings = form.posturalFindings;
      if (form.gaitFindings) p.gaitFindings = form.gaitFindings;
      if (romEntries.some((r) => r.activeRom !== null || r.passiveRom !== null)) p.romMeasurements = romEntries;
      if (strengthEntries.some((s) => s.grade !== null)) p.strengthTesting = strengthEntries;
      if (specialTests.some((s) => s.result !== "not_performed")) p.specialTests = specialTests;
      if (hasNeuroFindings(neuroFindings)) p.neurologicalFindings = neuroFindings;
      if (outcomeScores.length > 0) p.functionalScores = outcomeScores;
      if (form.clinicalImpression) p.clinicalImpression = form.clinicalImpression;
      if (form.physioDiagnosis) p.physioDiagnosis = form.physioDiagnosis;
      if (form.icd10Suggestion) p.icd10Suggestion = form.icd10Suggestion;
      if (form.precautions) p.precautions = form.precautions;
      if (form.contraindications) p.contraindications = form.contraindications;
    }
    return p;
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (isEdit && existingAssessment) {
        await physioApi.updateAssessment(existingAssessment.id, buildPayload());
        toast({ title: "Assessment updated" });
      } else {
        const created = await physioApi.createAssessment(buildPayload());
        toast({ title: "Assessment created" });
        setLocation(`/physio/episodes/${episodeId}/assessment/${created.id}`);
      }
    } catch (e) {
      toast({ title: "Save failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleSign = async () => {
    if (!existingAssessment) return;
    setSigning(true);
    try {
      await physioApi.updateAssessment(existingAssessment.id, buildPayload());
      const signed = await physioApi.signAssessment(existingAssessment.id);
      setExistingAssessment(signed);
      toast({ title: "Assessment signed and locked" });
    } catch (e) {
      toast({ title: "Sign failed", description: describePhysioSaveError(e), variant: "destructive" });
    } finally {
      setSigning(false);
    }
  };

  const handleAiSuggest = async () => {
    setAiLoading(true);
    try {
      const result = await physioApi.ai<{
        special_tests?: string[];
        outcome_measures?: string[];
        icd10_suggestion?: { code: string; description: string };
        red_flag_screens?: string[];
      }>("suggestAssessmentTools", {
        body_region: form.chiefComplaint,
        diagnosis_text: form.physioDiagnosis || form.chiefComplaint,
        onset_type: form.onsetType || undefined,
      });
      const suggestedTests = result.data.special_tests ?? [];
      setAiSuggestedTests(suggestedTests);
      // Translate the AI's recommended special tests into body regions so the
      // ROM / strength filters surface exactly what the AI thinks needs work.
      const regionSet = new Set<BodyRegion>();
      for (const testName of suggestedTests) {
        for (const [specialRegion, tests] of Object.entries(TESTS_BY_REGION)) {
          if (tests.includes(testName)) {
            for (const r of SPECIAL_TEST_REGION_TO_BODY[specialRegion] ?? []) {
              regionSet.add(r);
            }
          }
        }
      }
      setAiSuggestedRegions(Array.from(regionSet));
      const icd = result.data.icd10_suggestion;
      if (icd) {
        setAiDiagnosisSuggestions([icd.code]);
        setAiDiagnosisLabels({ [icd.code]: icd.description });
      } else {
        setAiDiagnosisSuggestions([]);
      }
      setAiMeta({ modelUsed: result.modelUsed, source: result.source, latencyMs: result.latencyMs });
      if (!openSections.has("ai")) {
        setOpenSections((prev) => new Set([...prev, "ai"]));
      }
      toast({ title: "AI suggestions loaded" });
    } catch (e) {
      toast({ title: "AI suggestion failed", description: (e as Error).message, variant: "destructive" });
    } finally {
      setAiLoading(false);
    }
  };

  const isMandatoryComplete =
    form.chiefComplaint.trim().length > 0 &&
    form.clinicalImpression.trim().length > 0 &&
    form.physioDiagnosis.trim().length > 0;

  if (loading) {
    return (
      <div className="min-h-screen bg-background">
        <PhysioSubNav />
        <div className="max-w-5xl mx-auto p-6 flex items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="print:hidden">
      <PhysioSubNav />
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-4">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setLocation(`/physio/episodes/${episodeId}`)}
              data-testid="btn-back-to-episode"
            >
              <ArrowLeft className="h-4 w-4 mr-1" /> Episode
            </Button>
            <h1 className="text-lg font-semibold">
              {isEdit ? "Edit" : "New"} {form.assessmentType === "initial" ? "Initial" : form.assessmentType === "progress" ? "Progress" : "Discharge"} Assessment
            </h1>
            {isReadOnly && (
              <span className="text-xs px-2 py-0.5 rounded bg-emerald-100 text-emerald-700">
                Signed — read only
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isReadOnly && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => window.print()}
                data-testid="btn-print-assessment"
              >
                <Printer className="h-4 w-4 mr-1" /> Print / Export PDF
              </Button>
            )}
            {!isReadOnly && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleAiSuggest}
                  disabled={aiLoading || !form.chiefComplaint}
                  data-testid="btn-ai-suggest"
                >
                  {aiLoading ? (
                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4 mr-1" />
                  )}
                  AI Suggest
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleSave()}
                  disabled={saving}
                  data-testid="btn-save-assessment"
                >
                  {saving ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
                  {saving ? "Saving…" : "Save draft"}
                </Button>
                {isEdit && (
                  <Button
                    size="sm"
                    onClick={() => void handleSign()}
                    disabled={signing || !isMandatoryComplete}
                    title={
                      !isMandatoryComplete
                        ? "Complete chief complaint, clinical impression, and physio diagnosis before signing"
                        : "Sign and lock assessment"
                    }
                    data-testid="btn-sign-assessment"
                  >
                    {signing ? (
                      <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                    ) : (
                      <FileSignature className="h-4 w-4 mr-1" />
                    )}
                    Sign
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        {!isEdit && referralPrefilledFields.length > 0 && (
          <div
            className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-200"
            data-testid="banner-referral-prefill"
          >
            <Sparkles className="h-4 w-4 mt-0.5 shrink-0" />
            <div>
              Pre-filled from the referral: {referralPrefilledFields.join(", ")}. Review and edit as
              needed before saving.
            </div>
            <button
              type="button"
              className="ml-auto shrink-0 text-blue-600 hover:underline dark:text-blue-300"
              onClick={() => setReferralPrefilledFields([])}
              data-testid="btn-dismiss-prefill-banner"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Subjective / History */}
        <Section
          id="subjective"
          title="Subjective History"
          open={openSections.has("subjective")}
          onToggle={() => toggleSection("subjective")}
        >
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <Label className="text-xs">Assessment type</Label>
              <Select
                value={form.assessmentType}
                onValueChange={(v) => setForm({ ...form, assessmentType: v })}
                disabled={isReadOnly}
              >
                <SelectTrigger className="h-8 text-xs" data-testid="select-assessment-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="initial">Initial</SelectItem>
                  <SelectItem value="progress">Progress</SelectItem>
                  <SelectItem value="discharge">Discharge</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Onset date</Label>
              <Input
                type="date"
                className="h-8 text-xs"
                value={form.onsetDate}
                onChange={(e) => setForm({ ...form, onsetDate: e.target.value })}
                readOnly={isReadOnly}
                data-testid="input-onset-date"
              />
            </div>
            <div>
              <Label className="text-xs">Onset type</Label>
              <Select
                value={form.onsetType}
                onValueChange={(v) => setForm({ ...form, onsetType: v })}
                disabled={isReadOnly}
              >
                <SelectTrigger className="h-8 text-xs" data-testid="select-onset-type">
                  <SelectValue placeholder="Select…" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="traumatic">Traumatic</SelectItem>
                  <SelectItem value="insidious">Insidious</SelectItem>
                  <SelectItem value="post_surgical">Post-surgical</SelectItem>
                  <SelectItem value="post_infective">Post-infective</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="text-xs">Duration (weeks)</Label>
              <Input
                type="number"
                min={0}
                className="h-8 text-xs"
                value={form.durationWeeks}
                onChange={(e) => setForm({ ...form, durationWeeks: e.target.value })}
                readOnly={isReadOnly}
                data-testid="input-duration-weeks"
              />
            </div>
            <div>
              <Label className="text-xs">Pain score (NRS 0–10)</Label>
              <Input
                type="number"
                min={0}
                max={10}
                className="h-8 text-xs"
                value={form.painScoreNrs}
                onChange={(e) => setForm({ ...form, painScoreNrs: e.target.value })}
                readOnly={isReadOnly}
                data-testid="input-pain-score"
              />
            </div>
          </div>
          <div>
            <Label className="text-xs">
              Chief complaint <span className="text-red-500">*</span>
            </Label>
            <Textarea
              rows={2}
              value={form.chiefComplaint}
              onChange={(e) => setForm({ ...form, chiefComplaint: e.target.value })}
              readOnly={isReadOnly}
              data-testid="textarea-chief-complaint"
            />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Aggravating factors</Label>
              <Textarea
                rows={2}
                value={form.aggravatingFactors}
                onChange={(e) => setForm({ ...form, aggravatingFactors: e.target.value })}
                readOnly={isReadOnly}
                data-testid="textarea-aggravating"
              />
            </div>
            <div>
              <Label className="text-xs">Easing factors</Label>
              <Textarea
                rows={2}
                value={form.easingFactors}
                onChange={(e) => setForm({ ...form, easingFactors: e.target.value })}
                readOnly={isReadOnly}
                data-testid="textarea-easing"
              />
            </div>
          </div>
          <div className="grid sm:grid-cols-3 gap-3 items-end">
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={form.previousEpisodes}
                onChange={(e) => setForm({ ...form, previousEpisodes: e.target.checked })}
                disabled={isReadOnly}
              />
              Previous episodes
            </label>
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={form.previousPhysio}
                onChange={(e) => setForm({ ...form, previousPhysio: e.target.checked })}
                disabled={isReadOnly}
              />
              Previous physiotherapy
            </label>
            {form.previousPhysio && (
              <div>
                <Label className="text-xs">Previous physio outcome</Label>
                <Input
                  className="h-8 text-xs"
                  value={form.previousPhysioOutcome}
                  onChange={(e) => setForm({ ...form, previousPhysioOutcome: e.target.value })}
                  readOnly={isReadOnly}
                />
              </div>
            )}
          </div>
        </Section>

        {/* Body Chart */}
        <Section
          id="bodyChart"
          title="Body Chart"
          open={openSections.has("bodyChart")}
          onToggle={() => toggleSection("bodyChart")}
          badge={
            bodyChartData.length > 0 ? (
              <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                {bodyChartData.length} marker{bodyChartData.length !== 1 ? "s" : ""}
              </span>
            ) : undefined
          }
        >
          <BodyChartCanvas value={bodyChartData} onChange={setBodyChartData} readOnly={isReadOnly} />
        </Section>

        {/* Red / Yellow Flags */}
        <Section
          id="flags"
          title="Red & Yellow Flags"
          open={openSections.has("flags")}
          onToggle={() => toggleSection("flags")}
          badge={
            redFlags.size > 0 ? (
              <span className="text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700 flex items-center gap-1">
                <AlertTriangle className="h-3 w-3" />
                {redFlags.size} red flag{redFlags.size !== 1 ? "s" : ""}
              </span>
            ) : undefined
          }
        >
          <div className="grid sm:grid-cols-2 gap-6">
            <div>
              <h4 className="text-xs font-semibold text-red-700 mb-2 flex items-center gap-1">
                <AlertTriangle className="h-3 w-3" /> Red flags
              </h4>
              <div className="space-y-1">
                {RED_FLAGS.map((flag) => (
                  <label
                    key={flag}
                    className={`flex items-center gap-2 text-xs cursor-pointer p-1 rounded ${
                      redFlags.has(flag) ? "bg-red-50 dark:bg-red-950/20" : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={redFlags.has(flag)}
                      onChange={() => toggleRedFlag(flag)}
                      disabled={isReadOnly}
                    />
                    {flag}
                  </label>
                ))}
              </div>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-amber-700 mb-2">Yellow flags</h4>
              <div className="space-y-1">
                {YELLOW_FLAGS.map((flag) => (
                  <label
                    key={flag}
                    className={`flex items-center gap-2 text-xs cursor-pointer p-1 rounded ${
                      yellowFlags.has(flag) ? "bg-amber-50 dark:bg-amber-950/20" : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={yellowFlags.has(flag)}
                      onChange={() => toggleYellowFlag(flag)}
                      disabled={isReadOnly}
                    />
                    {flag}
                  </label>
                ))}
              </div>
            </div>
          </div>
        </Section>

        {/* Observation */}
        <Section
          id="neuro"
          title="Observation & Neurological"
          open={openSections.has("neuro")}
          onToggle={() => toggleSection("neuro")}
        >
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Postural findings</Label>
              <Textarea
                rows={2}
                value={form.posturalFindings}
                onChange={(e) => setForm({ ...form, posturalFindings: e.target.value })}
                readOnly={isReadOnly}
                data-testid="textarea-postural"
              />
            </div>
            <div>
              <Label className="text-xs">Gait findings</Label>
              <Textarea
                rows={2}
                value={form.gaitFindings}
                onChange={(e) => setForm({ ...form, gaitFindings: e.target.value })}
                readOnly={isReadOnly}
                data-testid="textarea-gait"
              />
            </div>
          </div>
          <NeurologicalPanel
            value={neuroFindings}
            onChange={setNeuroFindings}
            readOnly={isReadOnly}
          />
        </Section>

        {/* ROM */}
        <Section
          id="rom"
          title="Range of Motion (ROM)"
          open={openSections.has("rom")}
          onToggle={() => toggleSection("rom")}
          badge={
            romEntries.some((r) => r.activeRom !== null) ? (
              <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                {romEntries.filter((r) => r.activeRom !== null).length} recorded
              </span>
            ) : undefined
          }
        >
          <RomMeasurementTable
            value={romEntries}
            onChange={setRomEntries}
            readOnly={isReadOnly}
            relevantRegions={relevantRegions}
          />
        </Section>

        {/* Strength */}
        <Section
          id="strength"
          title="Strength Testing (Oxford Scale)"
          open={openSections.has("strength")}
          onToggle={() => toggleSection("strength")}
          badge={
            strengthEntries.some((s) => s.grade !== null) ? (
              <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                {strengthEntries.filter((s) => s.grade !== null).length} graded
              </span>
            ) : undefined
          }
        >
          <StrengthTestGrid
            value={strengthEntries}
            onChange={setStrengthEntries}
            readOnly={isReadOnly}
            relevantRegions={relevantRegions}
          />
        </Section>

        {/* Special tests */}
        <Section
          id="specialTests"
          title="Special Tests"
          open={openSections.has("specialTests")}
          onToggle={() => toggleSection("specialTests")}
          badge={
            specialTests.some((s) => s.result !== "not_performed") ? (
              <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                {specialTests.filter((s) => s.result === "positive").length} positive
              </span>
            ) : undefined
          }
        >
          <SpecialTestsPanel
            value={specialTests}
            onChange={setSpecialTests}
            readOnly={isReadOnly}
            highlightedTests={aiSuggestedTests}
          />
        </Section>

        {/* Outcome Scores */}
        <Section
          id="outcomes"
          title="Outcome Scores"
          open={openSections.has("outcomes")}
          onToggle={() => toggleSection("outcomes")}
          badge={
            outcomeScores.length > 0 ? (
              <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">
                {outcomeScores.length} tool{outcomeScores.length !== 1 ? "s" : ""}
              </span>
            ) : undefined
          }
        >
          {outcomeSpecialtyKeys.length > 0 && (
            <div
              className="flex items-center gap-2 pb-1"
              data-testid="row-physio-outcome-specialty-filter"
            >
              <Label className="text-xs text-muted-foreground">Specialty:</Label>
              <Select
                value={outcomeSpecialty || "__all__"}
                onValueChange={(v) => setOutcomeSpecialty(v === "__all__" ? "" : v)}
                disabled={isReadOnly}
              >
                <SelectTrigger
                  className="h-8 w-56 text-xs"
                  data-testid="select-physio-outcome-specialty"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All enabled instruments</SelectItem>
                  {outcomeSpecialtyKeys.map((k) => (
                    <SelectItem key={k} value={k}>
                      {k.replace(/_/g, " ")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <OutcomeScoreForm
            value={outcomeScores}
            onChange={setOutcomeScores}
            readOnly={isReadOnly}
            enabledInstruments={enabledInstruments}
          />
        </Section>

        {/* Clinical Impression */}
        <Section
          id="impression"
          title="Clinical Impression & Diagnosis"
          open={openSections.has("impression")}
          onToggle={() => toggleSection("impression")}
        >
          <div>
            <Label className="text-xs">
              Clinical impression <span className="text-red-500">*</span>
            </Label>
            <Textarea
              rows={3}
              value={form.clinicalImpression}
              onChange={(e) => setForm({ ...form, clinicalImpression: e.target.value })}
              readOnly={isReadOnly}
              data-testid="textarea-clinical-impression"
            />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">
                Physio diagnosis <span className="text-red-500">*</span>
              </Label>
              <Textarea
                rows={2}
                value={form.physioDiagnosis}
                onChange={(e) => setForm({ ...form, physioDiagnosis: e.target.value })}
                readOnly={isReadOnly}
                data-testid="textarea-physio-diagnosis"
              />
            </div>
            <div>
              <Label className="text-xs">ICD-10 code suggestion</Label>
              <Input
                className="h-8 text-xs"
                value={form.icd10Suggestion}
                onChange={(e) => setForm({ ...form, icd10Suggestion: e.target.value })}
                readOnly={isReadOnly}
                placeholder="e.g. M54.5"
                data-testid="input-icd10"
              />
              {aiDiagnosisSuggestions.length > 0 && !isReadOnly && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {aiDiagnosisSuggestions.map((code) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => setForm({ ...form, icd10Suggestion: code })}
                      className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 hover:bg-indigo-200"
                    >
                      {code}{aiDiagnosisLabels[code] ? ` — ${aiDiagnosisLabels[code]}` : ""}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label className="text-xs">Precautions</Label>
              <Textarea
                rows={2}
                value={form.precautions}
                onChange={(e) => setForm({ ...form, precautions: e.target.value })}
                readOnly={isReadOnly}
                data-testid="textarea-precautions"
              />
            </div>
            <div>
              <Label className="text-xs">Contraindications</Label>
              <Textarea
                rows={2}
                value={form.contraindications}
                onChange={(e) => setForm({ ...form, contraindications: e.target.value })}
                readOnly={isReadOnly}
                data-testid="textarea-contraindications"
              />
            </div>
          </div>
        </Section>

        {/* AI Panel */}
        {(aiSuggestedTests.length > 0 || aiDiagnosisSuggestions.length > 0) && (
          <Section
            id="ai"
            title="AI Suggestions"
            open={openSections.has("ai")}
            onToggle={() => toggleSection("ai")}
          >
            <AiInsightCard
              title="Assessment Recommendations"
              modelUsed={aiMeta.modelUsed}
              source={aiMeta.source}
              latencyMs={aiMeta.latencyMs}
              content={
                <div className="space-y-3">
                  {aiSuggestedRegions.length > 0 && (
                    <div>
                      <p className="text-xs font-medium mb-1">Regions to assess (filters ROM &amp; strength):</p>
                      <div className="flex flex-wrap gap-1">
                        {aiSuggestedRegions.map((r) => (
                          <span key={r} className="text-xs px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                            {BODY_REGION_LABELS[r]}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {aiSuggestedTests.length > 0 && (
                    <div>
                      <p className="text-xs font-medium mb-1">Suggested special tests:</p>
                      <div className="flex flex-wrap gap-1">
                        {aiSuggestedTests.map((t) => (
                          <span key={t} className="text-xs px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                            {t}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {aiDiagnosisSuggestions.length > 0 && (
                    <div>
                      <p className="text-xs font-medium mb-1">Diagnosis / ICD-10 suggestions:</p>
                      <div className="flex flex-wrap gap-1">
                        {aiDiagnosisSuggestions.map((code) => (
                          <span key={code} className="text-xs px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700">
                            {code}{aiDiagnosisLabels[code] ? ` — ${aiDiagnosisLabels[code]}` : ""}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              }
            />
          </Section>
        )}

        {/* Bottom action bar */}
        {!isReadOnly && (
          <div className="sticky bottom-0 z-10 bg-background border-t py-3 px-4 -mx-4 md:-mx-6 flex items-center justify-between gap-3">
            <div className="text-xs text-muted-foreground">
              {!isMandatoryComplete && (
                <span className="text-amber-600">
                  Complete chief complaint, clinical impression, and physio diagnosis to enable signing.
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                onClick={() => void handleSave()}
                disabled={saving}
                data-testid="btn-save-bottom"
              >
                {saving ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
                Save draft
              </Button>
              {isEdit && (
                <Button
                  onClick={() => void handleSign()}
                  disabled={signing || !isMandatoryComplete}
                  data-testid="btn-sign-bottom"
                >
                  {signing ? (
                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                  ) : (
                    <FileSignature className="h-4 w-4 mr-1" />
                  )}
                  Sign & Lock
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
      </div>
      {isReadOnly && existingAssessment && (
        <PhysioAssessmentPrintReport
          className="hidden print:block"
          assessment={existingAssessment}
          episode={episode}
          form={form}
          bodyChartData={bodyChartData}
          romEntries={romEntries}
          strengthEntries={strengthEntries}
          specialTests={specialTests}
          outcomeScores={outcomeScores}
          redFlags={Array.from(redFlags)}
          yellowFlags={Array.from(yellowFlags)}
        />
      )}
    </div>
  );
}
