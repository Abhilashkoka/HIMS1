import { useEffect, useRef, useState } from "react";
import { Activity, Loader2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  physioApi,
  type PhysioPhaseAuthMode,
  type PhysioReferral,
  type ReferralUrgency,
} from "@/lib/physio-api";

const URGENCY_OPTIONS: { value: ReferralUrgency; label: string }[] = [
  { value: "routine", label: "Routine" },
  { value: "urgent", label: "Urgent" },
  { value: "immediate", label: "Immediate" },
];

const WEIGHT_BEARING_OPTIONS = [
  { value: "NWB", label: "NWB — Non weight bearing" },
  { value: "TTWB", label: "TTWB — Touch toe" },
  { value: "PWB", label: "PWB — Partial" },
  { value: "WBAT", label: "WBAT — As tolerated" },
  { value: "FWB", label: "FWB — Full" },
];

const PHASE_AUTH_OPTIONS: { value: PhysioPhaseAuthMode; label: string }[] = [
  { value: "physio", label: "Physio decides (immediate)" },
  { value: "surgeon_approval", label: "Surgeon must approve" },
  { value: "joint", label: "Joint decision (surgeon co-sign)" },
];

interface ProtocolOption {
  id: number;
  name: string;
}

interface AiProtocolSuggestion {
  recommendedProtocol: string;
  recommendedProtocolId: number | null;
  currentPhase: string;
  precautions: string[];
  modelUsed: string;
}

const SKIP_PROTOCOL = "none";

export interface PhysioReferralModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  patientId: number;
  patientName?: string;
  ipdAdmissionId: number;
  uhid?: string | null;
  referringDoctorId?: number | null;
  referringDept?: string | null;
  surgeryType?: string | null;
  postOpDay?: number | null;
  defaultDiagnosis?: string | null;
  onCreated?: (referral: PhysioReferral) => void;
}

export function PhysioReferralModal({
  open,
  onOpenChange,
  patientId,
  patientName,
  ipdAdmissionId,
  uhid,
  referringDoctorId,
  referringDept,
  surgeryType,
  postOpDay,
  defaultDiagnosis,
  onCreated,
}: PhysioReferralModalProps) {
  const { toast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [diagnosis, setDiagnosis] = useState(defaultDiagnosis ?? "");
  const [icd10Code, setIcd10Code] = useState("");
  const [referralReason, setReferralReason] = useState("");
  const [urgency, setUrgency] = useState<ReferralUrgency>("routine");
  const [weightBearingStatus, setWeightBearingStatus] = useState<string>("");
  const [romRestrictions, setRomRestrictions] = useState("");
  const [precautions, setPrecautions] = useState("");
  const [contraindications, setContraindications] = useState("");
  const [phaseAdvancementAuth, setPhaseAdvancementAuth] = useState<PhysioPhaseAuthMode>("physio");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState<AiProtocolSuggestion | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [protocolOptions, setProtocolOptions] = useState<ProtocolOption[]>([]);
  const [selectedProtocolId, setSelectedProtocolId] = useState<string>(SKIP_PROTOCOL);
  const aiRequestedRef = useRef(false);

  // Reset all fields when the modal opens.
  useEffect(() => {
    if (open) {
      setDiagnosis(defaultDiagnosis ?? "");
      setIcd10Code("");
      setReferralReason("");
      setUrgency("routine");
      setWeightBearingStatus("");
      setRomRestrictions("");
      setPrecautions("");
      setContraindications("");
      setPhaseAdvancementAuth("physio");
      setAiSuggestion(null);
      setAiError(null);
      setProtocolOptions([]);
      setSelectedProtocolId(SKIP_PROTOCOL);
      aiRequestedRef.current = false;
    }
  }, [open, defaultDiagnosis]);

  // Auto-trigger AI protocol suggestion once per open, when surgical context exists.
  useEffect(() => {
    if (!open) return;
    if (aiRequestedRef.current) return;
    const hasContext = !!(surgeryType?.trim() || defaultDiagnosis?.trim());
    if (!hasContext) return;
    aiRequestedRef.current = true;
    let cancelled = false;
    (async () => {
      setAiLoading(true);
      setAiError(null);
      try {
        const res = await physioApi.ai<{
          recommended_protocol?: string;
          recommended_protocol_id?: number | null;
          current_phase?: string;
          key_precautions?: string[];
          protocol_options?: Array<{ id: number; name: string; surgeryType?: string | null }>;
        }>("suggestIpdProtocol", {
          surgery_type: surgeryType ?? defaultDiagnosis ?? "",
          post_op_day: typeof postOpDay === "number" ? postOpDay : 0,
          weight_bearing_status: weightBearingStatus || "",
        });
        if (cancelled) return;
        const data = res.data ?? {};
        const recommendedId =
          typeof data.recommended_protocol_id === "number"
            ? data.recommended_protocol_id
            : null;
        const options: ProtocolOption[] = Array.isArray(data.protocol_options)
          ? data.protocol_options
              .filter((o) => o && typeof o.id === "number" && typeof o.name === "string")
              .map((o) => ({ id: o.id, name: o.name }))
          : [];
        setProtocolOptions(options);
        // Pre-fill (accept) the AI-matched protocol when it exists in the
        // org's active list; otherwise default to "skip" so the user can
        // still pick one manually before submitting.
        setSelectedProtocolId(
          recommendedId != null && options.some((o) => o.id === recommendedId)
            ? String(recommendedId)
            : SKIP_PROTOCOL,
        );
        setAiSuggestion({
          recommendedProtocol: data.recommended_protocol ?? "—",
          recommendedProtocolId: recommendedId,
          currentPhase: data.current_phase ?? "—",
          precautions: Array.isArray(data.key_precautions) ? data.key_precautions : [],
          modelUsed: res.modelUsed ?? "ai",
        });
      } catch (e) {
        if (cancelled) return;
        setAiError((e as Error).message ?? "AI suggestion unavailable.");
      } finally {
        if (!cancelled) setAiLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, surgeryType, defaultDiagnosis, postOpDay]);

  const applyAiPrecautions = () => {
    if (!aiSuggestion?.precautions?.length) return;
    const merged = [precautions, aiSuggestion.precautions.join("; ")]
      .filter((s) => s.trim())
      .join("\n");
    setPrecautions(merged);
    toast({ title: "Applied AI precautions", description: aiSuggestion.recommendedProtocol });
  };

  const handleSubmit = async () => {
    if (!referralReason.trim()) {
      toast({
        title: "Reason required",
        description: "Please describe the reason for the physiotherapy referral.",
        variant: "destructive",
      });
      return;
    }
    setSubmitting(true);
    try {
      // Parse ROM restrictions: free-text lines → array of strings.
      const romList = romRestrictions
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const referral = await physioApi.createReferral({
        patientId,
        uhid: uhid ?? undefined,
        referralSource: "ipd",
        referringDoctorId: referringDoctorId ?? undefined,
        referringDept: referringDept ?? undefined,
        ipdAdmissionId,
        diagnosis: diagnosis.trim() || undefined,
        icd10Code: icd10Code.trim() || undefined,
        referralReason: referralReason.trim(),
        urgency,
        precautions: precautions.trim() || undefined,
        contraindications: contraindications.trim() || undefined,
        weightBearingStatus: weightBearingStatus || undefined,
        romRestrictions: romList.length > 0 ? romList : undefined,
      });
      // The companion order carries the AI-suggested protocol unless the
      // user changed it to "skip" (or never had a match). Number(...) is
      // safe — the Select only ever holds SKIP_PROTOCOL or a numeric id.
      const protocolId =
        selectedProtocolId !== SKIP_PROTOCOL ? Number(selectedProtocolId) : undefined;
      // Best-effort companion IPD rehab order (non-blocking on failure).
      try {
        await physioApi.createIpdOrder({
          ipdAdmissionId,
          patientId,
          physioReferralId: referral.id,
          orderingDoctorId: referringDoctorId ?? undefined,
          surgeryType: surgeryType ?? undefined,
          postOpDay: typeof postOpDay === "number" ? postOpDay : undefined,
          protocolId,
          weightBearingStatus: weightBearingStatus || undefined,
          romRestrictions: romList.length > 0 ? romList : undefined,
          surgeonPrecautions: precautions.trim() || undefined,
          phaseAdvancementAuth,
        });
      } catch (orderErr) {
        // Non-fatal — Physio Ipd Orders page will pick this up on next visit.
        console.warn("[PhysioReferralModal] order create failed", orderErr);
      }
      toast({
        title: "Referral sent",
        description: referral.referralNumber ? `#${referral.referralNumber}` : `Referral #${referral.id} created.`,
      });
      onCreated?.(referral);
      onOpenChange(false);
    } catch (e) {
      toast({
        title: "Referral failed",
        description: (e as Error).message,
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[640px] max-h-[90vh] overflow-y-auto" data-testid="physio-referral-modal">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-emerald-600" />
            Refer to Physiotherapy
          </DialogTitle>
          <DialogDescription>
            {patientName ? `For ${patientName}` : "Inpatient referral"} — admission #{ipdAdmissionId}
          </DialogDescription>
        </DialogHeader>

        {(aiLoading || aiSuggestion || aiError) && (
          <div
            className="rounded-md border border-indigo-200 bg-indigo-50/60 p-3 dark:border-indigo-900 dark:bg-indigo-950/40"
            data-testid="ai-protocol-suggestion"
          >
            <div className="mb-1 flex items-center gap-2">
              <Sparkles className="h-3.5 w-3.5 text-indigo-600" />
              <span className="text-xs font-medium">AI protocol suggestion</span>
              {aiLoading && <Loader2 className="h-3 w-3 animate-spin text-indigo-600" />}
              {aiSuggestion && (
                <Badge variant="outline" className="text-[10px] border-indigo-300 bg-white text-indigo-700">
                  {aiSuggestion.modelUsed}
                </Badge>
              )}
            </div>
            {aiError && <p className="text-xs text-amber-700">{aiError}</p>}
            {aiSuggestion && (
              <div className="space-y-1 text-xs">
                <div>
                  <span className="font-medium text-foreground">Protocol:</span>{" "}
                  <span className="text-muted-foreground">{aiSuggestion.recommendedProtocol}</span>
                </div>
                <div>
                  <span className="font-medium text-foreground">Suggested phase:</span>{" "}
                  <span className="text-muted-foreground">{aiSuggestion.currentPhase}</span>
                </div>
                {aiSuggestion.precautions.length > 0 && (
                  <div>
                    <div className="font-medium text-foreground">Precautions:</div>
                    <ul className="list-disc pl-5 text-muted-foreground">
                      {aiSuggestion.precautions.map((p, i) => (
                        <li key={i}>{p}</li>
                      ))}
                    </ul>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="mt-2 h-6 text-xs"
                      onClick={applyAiPrecautions}
                      data-testid="button-apply-ai-precautions"
                    >
                      Add to precautions
                    </Button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div className="grid gap-3 py-2">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="physio-ref-urgency">Urgency</Label>
              <Select value={urgency} onValueChange={(v) => setUrgency(v as ReferralUrgency)}>
                <SelectTrigger id="physio-ref-urgency" data-testid="select-urgency">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {URGENCY_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="physio-ref-wb">Weight bearing</Label>
              <Select value={weightBearingStatus} onValueChange={setWeightBearingStatus}>
                <SelectTrigger id="physio-ref-wb" data-testid="select-weight-bearing">
                  <SelectValue placeholder="Not specified" />
                </SelectTrigger>
                <SelectContent>
                  {WEIGHT_BEARING_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {(aiLoading || aiSuggestion || protocolOptions.length > 0) && (
            <div className="space-y-1">
              <Label htmlFor="physio-ref-protocol" className="flex items-center gap-1.5">
                Rehab protocol
                {aiSuggestion?.recommendedProtocolId != null &&
                  selectedProtocolId === String(aiSuggestion.recommendedProtocolId) && (
                    <Badge
                      variant="outline"
                      className="text-[10px] border-indigo-300 bg-indigo-50 text-indigo-700"
                      data-testid="badge-protocol-ai-suggested"
                    >
                      <Sparkles className="mr-0.5 h-2.5 w-2.5" />
                      AI suggested
                    </Badge>
                  )}
              </Label>
              <Select
                value={selectedProtocolId}
                onValueChange={setSelectedProtocolId}
                disabled={aiLoading && protocolOptions.length === 0}
              >
                <SelectTrigger id="physio-ref-protocol" data-testid="select-protocol">
                  <SelectValue placeholder={aiLoading ? "Loading suggestion…" : "Skip — no protocol"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SKIP_PROTOCOL}>Skip — no protocol</SelectItem>
                  {protocolOptions.map((o) => (
                    <SelectItem key={o.id} value={String(o.id)}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                Attaches a phase tracker to the IPD rehab order. Accept the AI suggestion, pick another, or skip.
              </p>
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="physio-ref-phase-auth">Phase advancement authority</Label>
            <Select
              value={phaseAdvancementAuth}
              onValueChange={(v) => setPhaseAdvancementAuth(v as PhysioPhaseAuthMode)}
            >
              <SelectTrigger id="physio-ref-phase-auth" data-testid="select-phase-auth">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PHASE_AUTH_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">
              Controls whether the physio can advance phases on their own or needs surgeon sign-off.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="physio-ref-diagnosis">Diagnosis</Label>
              <Input
                id="physio-ref-diagnosis"
                value={diagnosis}
                onChange={(e) => setDiagnosis(e.target.value)}
                placeholder="e.g. Total knee replacement"
                data-testid="input-diagnosis"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="physio-ref-icd">ICD-10 (optional)</Label>
              <Input
                id="physio-ref-icd"
                value={icd10Code}
                onChange={(e) => setIcd10Code(e.target.value)}
                placeholder="e.g. M17.11"
                data-testid="input-icd10"
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="physio-ref-reason">Reason for referral *</Label>
            <Textarea
              id="physio-ref-reason"
              rows={3}
              value={referralReason}
              onChange={(e) => setReferralReason(e.target.value)}
              placeholder="e.g. POD-1 mobilisation, transfers training, ROM."
              data-testid="textarea-reason"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="physio-ref-rom">ROM restrictions</Label>
            <Textarea
              id="physio-ref-rom"
              rows={2}
              value={romRestrictions}
              onChange={(e) => setRomRestrictions(e.target.value)}
              placeholder="One per line — e.g.&#10;Knee flexion 0–60° for 2 weeks&#10;No active extension past neutral"
              data-testid="textarea-rom"
            />
            <p className="text-[11px] text-muted-foreground">One restriction per line.</p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="physio-ref-precautions">Precautions</Label>
              <Textarea
                id="physio-ref-precautions"
                rows={2}
                value={precautions}
                onChange={(e) => setPrecautions(e.target.value)}
                placeholder="e.g. No hip flexion > 90°"
                data-testid="textarea-precautions"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="physio-ref-contraindications">Contraindications</Label>
              <Textarea
                id="physio-ref-contraindications"
                rows={2}
                value={contraindications}
                onChange={(e) => setContraindications(e.target.value)}
                placeholder="e.g. No resisted exercises"
                data-testid="textarea-contraindications"
              />
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={submitting} data-testid="button-submit-referral">
            {submitting ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Activity className="h-4 w-4 mr-1" />}
            Send referral
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
