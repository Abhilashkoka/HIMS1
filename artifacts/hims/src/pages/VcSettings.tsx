import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import { Sparkles, Mic, Eye, Brain, AlertTriangle, Save, KeyRound, Server, ArrowRight } from "lucide-react";
import { Link } from "wouter";
import { VcSubNav } from "@/pages/vc/components/VcSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

type ToggleKey =
  | "vcAiEnabled"
  | "vcAiSmartTriage"
  | "vcAiSymptomQa"
  | "vcAiFaceMatch"
  | "vcAiIdCardOcr"
  | "vcAiEligibilityExtract"
  | "vcAiLiveCaptionsDeepgram"
  | "vcAiTranslation"
  | "vcAiSessionTranscription"
  | "vcAiClinicalSummary"
  | "vcAiDiagnosisSuggest"
  | "vcAiPrescriptionSuggest"
  | "vcAiDrugInteraction"
  | "vcAiRedFlagAlerts"
  | "vcAiFollowupPlanner"
  | "vcAiPatientSummaryEmail"
  | "vcAiNoShowPredictor";

interface VcAiToggleState {
  vcAiEnabled: boolean;
  vcAiSmartTriage: boolean;
  vcAiSymptomQa: boolean;
  vcAiFaceMatch: boolean;
  vcAiIdCardOcr: boolean;
  vcAiEligibilityExtract: boolean;
  vcAiLiveCaptionsDeepgram: boolean;
  vcAiTranslation: boolean;
  vcAiSessionTranscription: boolean;
  vcAiClinicalSummary: boolean;
  vcAiDiagnosisSuggest: boolean;
  vcAiPrescriptionSuggest: boolean;
  vcAiDrugInteraction: boolean;
  vcAiRedFlagAlerts: boolean;
  vcAiFollowupPlanner: boolean;
  vcAiPatientSummaryEmail: boolean;
  vcAiNoShowPredictor: boolean;
  vcAiDeepgramApiKeySet: boolean;
}

interface ToggleRow {
  key: ToggleKey;
  label: string;
  description: string;
  testid: string;
}

interface ToggleSection {
  title: string;
  icon: typeof Sparkles;
  description: string;
  rows: ToggleRow[];
}

/**
 * Section layout mirrors the order in the VC spec §3 "AI capabilities".
 * Each toggle persists to the org_settings AI columns; flipping one
 * here will be honoured by the AI service layer (Task #956) at request
 * time. Live captions are special — they need a Deepgram key, so the
 * toggle is intentionally disabled in the UI when no key is set.
 */
const SECTIONS: ToggleSection[] = [
  {
    title: "Pre-consultation",
    icon: Sparkles,
    description: "AI that runs before the patient and doctor are in the room.",
    rows: [
      { key: "vcAiSmartTriage", label: "Smart triage", description: "Generates an urgency score + summary from the patient's intake form.", testid: "toggle-smart-triage" },
      { key: "vcAiSymptomQa", label: "Symptom Q&A", description: "Optional pre-consult chatbot that helps the patient describe symptoms.", testid: "toggle-symptom-qa" },
      { key: "vcAiNoShowPredictor", label: "No-show predictor", description: "Local ML model that flags appointments at high risk of no-show.", testid: "toggle-no-show" },
    ],
  },
  {
    title: "Identity & eligibility (vision)",
    icon: Eye,
    description: "Vision-model checks at patient check-in.",
    rows: [
      { key: "vcAiFaceMatch", label: "Face match", description: "Verifies the patient on camera against their stored ID photo.", testid: "toggle-face-match" },
      { key: "vcAiIdCardOcr", label: "ID card OCR", description: "Extracts patient info from a photo of their government / insurance ID.", testid: "toggle-id-ocr" },
      { key: "vcAiEligibilityExtract", label: "Eligibility extraction", description: "Extracts insurance / corporate eligibility from a snapshot of the card.", testid: "toggle-eligibility" },
    ],
  },
  {
    title: "Live session",
    icon: Mic,
    description: "Real-time AI during the live consultation.",
    rows: [
      { key: "vcAiLiveCaptionsDeepgram", label: "Live captions (Deepgram)", description: "Real-time captions powered by Deepgram. Requires an API key (set below).", testid: "toggle-live-captions" },
      { key: "vcAiTranslation", label: "Translation", description: "Translate doctor ↔ patient on the fly when languages don't match.", testid: "toggle-translation" },
      { key: "vcAiSessionTranscription", label: "Session transcription", description: "Records the full session transcript for the doctor's notes.", testid: "toggle-transcription" },
    ],
  },
  {
    title: "Clinical assist",
    icon: Brain,
    description: "AI that helps the doctor write the note + prescription.",
    rows: [
      { key: "vcAiClinicalSummary", label: "Clinical (SOAP) summary", description: "Drafts the SOAP note from the transcript for the doctor to review.", testid: "toggle-soap" },
      { key: "vcAiDiagnosisSuggest", label: "Diagnosis suggestions", description: "Suggests probable ICD-10 diagnoses based on the consultation.", testid: "toggle-dx" },
      { key: "vcAiPrescriptionSuggest", label: "Prescription suggestions", description: "Suggests medications + dosing for the doctor to approve.", testid: "toggle-rx-suggest" },
    ],
  },
  {
    title: "Safety nets",
    icon: AlertTriangle,
    description: "AI guardrails that keep clinically-risky moments visible.",
    rows: [
      { key: "vcAiDrugInteraction", label: "Drug interaction scan", description: "Scans the prescription for dangerous drug interactions before issue.", testid: "toggle-interactions" },
      { key: "vcAiRedFlagAlerts", label: "Red-flag alerts", description: "Surfaces critical symptoms / vitals during the live session.", testid: "toggle-red-flags" },
    ],
  },
  {
    title: "Follow-up",
    icon: Sparkles,
    description: "Post-session automation for the patient and the doctor.",
    rows: [
      { key: "vcAiFollowupPlanner", label: "Follow-up planner", description: "Suggests a follow-up plan + reminder cadence for the doctor to confirm.", testid: "toggle-followup" },
      { key: "vcAiPatientSummaryEmail", label: "Patient summary email", description: "Drafts a plain-language summary email to send the patient after the session.", testid: "toggle-patient-summary" },
    ],
  },
];

export default function VcSettings() {
  const { toast } = useToast();
  const [state, setState] = useState<VcAiToggleState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deepgramKey, setDeepgramKey] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authFetch(`${API}/vc/settings/ai-toggles`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data: VcAiToggleState = await res.json();
        if (!cancelled) setState(data);
      } catch (err) {
        if (!cancelled) {
          toast({
            title: "Failed to load VC settings",
            description: err instanceof Error ? err.message : String(err),
            variant: "destructive",
          });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [toast]);

  function setToggle(key: ToggleKey, value: boolean) {
    setState((s) => (s ? { ...s, [key]: value } : s));
  }

  async function save() {
    if (!state) return;
    setSaving(true);
    try {
      const toggles: Partial<Record<ToggleKey, boolean>> = {};
      for (const k of [
        "vcAiEnabled", "vcAiSmartTriage", "vcAiSymptomQa", "vcAiFaceMatch", "vcAiIdCardOcr",
        "vcAiEligibilityExtract", "vcAiLiveCaptionsDeepgram", "vcAiTranslation", "vcAiSessionTranscription",
        "vcAiClinicalSummary", "vcAiDiagnosisSuggest", "vcAiPrescriptionSuggest", "vcAiDrugInteraction",
        "vcAiRedFlagAlerts", "vcAiFollowupPlanner", "vcAiPatientSummaryEmail", "vcAiNoShowPredictor",
      ] as ToggleKey[]) {
        toggles[k] = state[k];
      }
      const body: { toggles: Partial<Record<ToggleKey, boolean>>; deepgramApiKey?: string } = { toggles };
      if (deepgramKey.trim()) body.deepgramApiKey = deepgramKey.trim();
      const res = await authFetch(`${API}/vc/settings/ai-toggles`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: VcAiToggleState = await res.json();
      setState(data);
      setDeepgramKey("");
      toast({ title: "VC settings saved" });
    } catch (err) {
      toast({
        title: "Failed to save VC settings",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  if (loading || !state) {
    return (
      <div className="p-6" data-testid="vc-settings-loading">
        <p className="text-muted-foreground">Loading VC settings…</p>
      </div>
    );
  }

  const masterOff = !state.vcAiEnabled;
  const liveCaptionsBlocked = !state.vcAiDeepgramApiKeySet;

  return (
    <div className="p-6 space-y-6 max-w-4xl" data-testid="vc-settings">
      <VcSubNav />
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">VC AI Settings</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Per-feature toggles for Virtual Consultation AI. The master switch overrides everything.
          </p>
        </div>
        <Button onClick={save} disabled={saving} data-testid="btn-save-vc-settings">
          <Save className="h-4 w-4 mr-1" />
          {saving ? "Saving…" : "Save changes"}
        </Button>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Server className="h-4 w-4" />
                TURN / STUN servers
              </CardTitle>
              <CardDescription>
                Per-org WebRTC ICE-server configuration for the consultation
                room. Add a TURN relay if your users have trouble connecting
                from strict corporate networks.
              </CardDescription>
            </div>
            <Link href="/vc/settings/ice-servers">
              <Button variant="outline" data-testid="btn-vc-ice-servers">
                Manage servers
                <ArrowRight className="h-4 w-4 ml-1" />
              </Button>
            </Link>
          </div>
        </CardHeader>
      </Card>

      <Card className={state.vcAiEnabled ? "border-sky-300 bg-sky-50/30" : "border-slate-300 bg-slate-50/40"}>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-sky-600" />
                AI master switch
              </CardTitle>
              <CardDescription>
                Hard kill-switch for ALL Virtual Consultation AI. When off, no AI function will run regardless of the toggles below.
              </CardDescription>
            </div>
            <Switch
              checked={state.vcAiEnabled}
              onCheckedChange={(v) => setToggle("vcAiEnabled", v)}
              data-testid="toggle-master"
            />
          </div>
        </CardHeader>
      </Card>

      {SECTIONS.map((section) => {
        const Icon = section.icon;
        return (
          <Card key={section.title} className={masterOff ? "opacity-60" : undefined}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Icon className="h-4 w-4" />
                {section.title}
              </CardTitle>
              <CardDescription>{section.description}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {section.rows.map((row, idx) => {
                const disabled =
                  masterOff || (row.key === "vcAiLiveCaptionsDeepgram" && liveCaptionsBlocked);
                return (
                  <div key={row.key}>
                    {idx > 0 && <Separator className="mb-4" />}
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1">
                        <Label htmlFor={row.testid} className="font-medium">
                          {row.label}
                          {row.key === "vcAiLiveCaptionsDeepgram" && liveCaptionsBlocked && (
                            <Badge variant="outline" className="ml-2 text-xs text-amber-700 border-amber-300">
                              Needs API key
                            </Badge>
                          )}
                        </Label>
                        <p className="text-sm text-muted-foreground mt-0.5">{row.description}</p>
                      </div>
                      <Switch
                        id={row.testid}
                        checked={state[row.key]}
                        disabled={disabled}
                        onCheckedChange={(v) => setToggle(row.key, v)}
                        data-testid={row.testid}
                      />
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        );
      })}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <KeyRound className="h-4 w-4" />
            Deepgram API key
          </CardTitle>
          <CardDescription>
            Required for live captions. Stored encrypted-at-rest; never displayed back after saving.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2">
            <Badge variant={state.vcAiDeepgramApiKeySet ? "default" : "outline"} data-testid="badge-deepgram-status">
              {state.vcAiDeepgramApiKeySet ? "Configured" : "Not configured"}
            </Badge>
          </div>
          <div className="flex gap-2">
            <Input
              type="password"
              placeholder={state.vcAiDeepgramApiKeySet ? "Enter a new key to replace the existing one" : "Paste your Deepgram API key"}
              value={deepgramKey}
              onChange={(e) => setDeepgramKey(e.target.value)}
              data-testid="input-deepgram-key"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Click Save above to apply. Leave the field blank to keep the existing key unchanged.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
