import { useEffect, useRef, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { PortalLayout, PortalError } from "./PortalLayout";
import {
  portalGet,
  portalPost,
  type JoinAppointmentResponse,
  type PortalApiError,
} from "./portalApi";

const TEMPLATE_VERSION = "v1.0";
const TEMPLATE_BODY = `Telemedicine Consultation — Patient Consent

I understand that:

1. Telemedicine involves the use of secure video and audio technology to interact with a doctor remotely. There is no direct in-person physical examination during this consultation.
2. The doctor may decide that an in-person visit, additional tests, or specialist referral is required, in which case the consultation may be ended early.
3. Internet connectivity issues, audio/video quality, or other technical problems may interrupt the consultation. The clinic is not liable for outcomes caused by such failures.
4. Personal and medical information shared during this consultation will be stored as part of my medical record in accordance with applicable privacy laws.
5. I may decline or withdraw consent at any time before or during the consultation; if I do so before the call begins my appointment fee may not be refunded.

By signing below I confirm that I have read, understood, and agree to the above on my own behalf (or as the legal guardian of the patient).`;

const RECORDING_TEMPLATE_VERSION = "v1.0";
const RECORDING_TEMPLATE_BODY = `Recording Consent (Optional)

I separately and voluntarily consent to the audio and/or video recording of this consultation for the purposes of clinical documentation, quality review, and (where applicable) AI-assisted note generation. Recordings are stored in my medical record and not shared with third parties without further consent.`;

type SignatureMode = "drawn" | "typed";

/**
 * Step 3 — telemedicine consent capture (Task #958).
 *
 * Captures BOTH the mandatory telemedicine consent and an OPTIONAL
 * recording consent. The patient must:
 *   - confirm their full legal name (pre-filled from the appointment),
 *   - tick the agreement checkbox, and
 *   - sign — either by drawing on the canvas or by typing their name.
 *
 * Both consent rows snapshot the exact template version + body the
 * patient saw. Recording consent is posted as a separate row only when
 * the optional checkbox is ticked, so its absence is unambiguous in
 * the audit trail.
 */
export default function ConsentForm() {
  const params = useParams<{ token: string }>();
  const [, navigate] = useLocation();
  const [appt, setAppt] = useState<JoinAppointmentResponse | null>(null);
  const [patientName, setPatientName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [agreeRecording, setAgreeRecording] = useState(false);
  const [sigMode, setSigMode] = useState<SignatureMode>("typed");
  const [typedSignature, setTypedSignature] = useState("");
  const [drawnDataUrl, setDrawnDataUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);

  // Pre-fill patient name when the join metadata arrives. The patient
  // can edit it (some bookings are made by a relative on the patient's
  // behalf) but we still nudge them with the name on file.
  useEffect(() => {
    let cancelled = false;
    portalGet<JoinAppointmentResponse>(`api/public/vc/join/${params.token}`)
      .then((d) => {
        if (cancelled) return;
        setAppt(d);
        if (d.patient) {
          setPatientName(`${d.patient.firstName} ${d.patient.lastInitial}.`.trim());
          setTypedSignature(`${d.patient.firstName} ${d.patient.lastInitial}.`.trim());
        }
      })
      .catch(() => {
        /* don't block the form on load failure — the POST will tell us */
      });
    return () => {
      cancelled = true;
    };
  }, [params.token]);

  // ── Drawn-signature canvas wiring ─────────────────────────────────
  function getCanvasPos(e: React.PointerEvent<HTMLCanvasElement>) {
    const c = canvasRef.current!;
    const rect = c.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    e.preventDefault();
    const c = canvasRef.current;
    if (!c) return;
    drawingRef.current = true;
    c.setPointerCapture(e.pointerId);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const { x, y } = getCanvasPos(e);
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#0f172a";
    ctx.beginPath();
    ctx.moveTo(x, y);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const { x, y } = getCanvasPos(e);
    ctx.lineTo(x, y);
    ctx.stroke();
  }

  function handlePointerUp() {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    const c = canvasRef.current;
    if (!c) return;
    setDrawnDataUrl(c.toDataURL("image/png"));
  }

  function clearSignature() {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    setDrawnDataUrl(null);
  }

  async function handleSubmit() {
    setError(null);
    if (!patientName.trim()) {
      setError("Please enter your full name.");
      return;
    }
    if (!agreed) {
      setError("Please tick the box to confirm you agree before continuing.");
      return;
    }
    if (sigMode === "typed" && !typedSignature.trim()) {
      setError("Please type your full name as your signature.");
      return;
    }
    if (sigMode === "drawn" && !drawnDataUrl) {
      setError("Please draw your signature in the box.");
      return;
    }
    setSubmitting(true);
    try {
      // Telemedicine consent (mandatory)
      await portalPost(`api/public/vc/consent/${params.token}`, {
        consentType: "telemedicine",
        templateVersion: TEMPLATE_VERSION,
        templateBody: `${TEMPLATE_BODY}\n\nSigned by: ${patientName.trim()}${
          sigMode === "typed" ? `\nTyped signature: ${typedSignature.trim()}` : ""
        }`,
        agreed: true,
        signatureType: sigMode,
        signatureImageUrl: sigMode === "drawn" ? drawnDataUrl : undefined,
        signatureText: sigMode === "typed" ? typedSignature.trim() : undefined,
      });
      // Optional recording consent — only posted when ticked so the
      // audit trail makes "did NOT consent to recording" unambiguous.
      if (agreeRecording) {
        await portalPost(`api/public/vc/consent/${params.token}`, {
          consentType: "recording",
          templateVersion: RECORDING_TEMPLATE_VERSION,
          templateBody: `${RECORDING_TEMPLATE_BODY}\n\nSigned by: ${patientName.trim()}`,
          agreed: true,
          signatureType: sigMode,
          signatureImageUrl: sigMode === "drawn" ? drawnDataUrl : undefined,
          signatureText: sigMode === "typed" ? typedSignature.trim() : undefined,
        });
      }
      navigate(`/vc/otp/${params.token}`);
    } catch (err) {
      const e = err as PortalApiError;
      if (e.code === "JOIN_TOKEN_ALREADY_USED") {
        navigate(`/vc/waiting-room/${params.token}`, { replace: true });
        return;
      }
      setError(e.message ?? "Could not save your consent. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PortalLayout
      title="Consent to telemedicine"
      subtitle={
        appt?.doctor
          ? `Required before joining ${appt.doctor.displayName}.`
          : "Please read carefully. Your consent is required before joining the consultation."
      }
      step="Step 3 of 4 — Consent"
    >
      <ScrollArea className="h-56 rounded-md border border-slate-200 bg-slate-50 p-3">
        <pre
          className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800"
          data-testid="consent-template-body"
        >
          {TEMPLATE_BODY}
        </pre>
      </ScrollArea>
      <p className="mt-2 text-xs text-slate-500" data-testid="consent-template-version">
        Template version: {TEMPLATE_VERSION}
      </p>

      <div className="mt-4">
        <Label htmlFor="patient-name">Your full name</Label>
        <Input
          id="patient-name"
          data-testid="input-patient-name"
          value={patientName}
          onChange={(e) => setPatientName(e.target.value)}
          placeholder="Enter your full name"
          maxLength={120}
        />
      </div>

      <label className="mt-4 flex items-start gap-3" htmlFor="consent-agree">
        <Checkbox
          id="consent-agree"
          checked={agreed}
          onCheckedChange={(v) => setAgreed(v === true)}
          data-testid="checkbox-consent-agree"
        />
        <Label htmlFor="consent-agree" className="text-sm font-normal leading-snug">
          I have read and agree to the telemedicine consultation terms above.
        </Label>
      </label>

      <div className="mt-5 rounded-md border border-slate-200 bg-slate-50 p-3">
        <div className="mb-2 text-xs font-medium uppercase text-slate-500">Optional</div>
        <pre
          className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700"
          data-testid="consent-recording-body"
        >
          {RECORDING_TEMPLATE_BODY}
        </pre>
        <label className="mt-3 flex items-start gap-3" htmlFor="consent-recording">
          <Checkbox
            id="consent-recording"
            checked={agreeRecording}
            onCheckedChange={(v) => setAgreeRecording(v === true)}
            data-testid="checkbox-consent-recording"
          />
          <Label htmlFor="consent-recording" className="text-sm font-normal leading-snug">
            I also consent to the consultation being recorded.
          </Label>
        </label>
      </div>

      {/* ── Signature ─────────────────────────────────────────────── */}
      <div className="mt-5">
        <Label className="mb-1 block">Signature</Label>
        <div
          className="mb-2 inline-flex rounded-md border border-slate-200 p-0.5 text-xs"
          role="tablist"
          data-testid="signature-mode-toggle"
        >
          <button
            type="button"
            role="tab"
            aria-selected={sigMode === "typed"}
            onClick={() => setSigMode("typed")}
            className={`px-3 py-1 ${
              sigMode === "typed" ? "rounded bg-slate-900 text-white" : "text-slate-600"
            }`}
            data-testid="signature-mode-typed"
          >
            Type
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sigMode === "drawn"}
            onClick={() => setSigMode("drawn")}
            className={`px-3 py-1 ${
              sigMode === "drawn" ? "rounded bg-slate-900 text-white" : "text-slate-600"
            }`}
            data-testid="signature-mode-drawn"
          >
            Draw
          </button>
        </div>
        {sigMode === "typed" ? (
          <Input
            value={typedSignature}
            onChange={(e) => setTypedSignature(e.target.value)}
            placeholder="Type your full name"
            maxLength={120}
            data-testid="input-signature-typed"
          />
        ) : (
          <div>
            <canvas
              ref={canvasRef}
              width={360}
              height={120}
              className="h-30 w-full touch-none rounded-md border border-slate-300 bg-white"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
              data-testid="canvas-signature"
            />
            <button
              type="button"
              onClick={clearSignature}
              className="mt-1 text-xs text-slate-500 underline"
              data-testid="button-clear-signature"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      {error ? <PortalError>{error}</PortalError> : null}

      <Button
        className="mt-5 w-full"
        disabled={!agreed || submitting}
        onClick={handleSubmit}
        data-testid="button-submit-consent"
      >
        {submitting ? "Saving…" : "Sign and continue"}
      </Button>
    </PortalLayout>
  );
}
