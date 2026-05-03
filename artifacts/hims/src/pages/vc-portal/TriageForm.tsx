import { useEffect, useRef, useState } from "react";
import { useParams, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PortalLayout, PortalBlocker, PortalError } from "./PortalLayout";
import {
  portalGet,
  portalPost,
  portalUploadImage,
  type JoinAppointmentResponse,
  type PortalApiError,
} from "./portalApi";

interface SymptomDraft {
  name: string;
  severity?: "mild" | "moderate" | "severe";
  durationDays?: number;
}

interface UploadedAttachment {
  url: string;
  name: string;
  byteSize: number;
  /** Local blob: URL for the thumbnail preview. Revoked on remove/unmount. */
  previewUrl: string;
}

const MAX_ATTACHMENTS = 5;
const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIMES = ["image/jpeg", "image/png"] as const;

/**
 * Step 2 — patient-completed pre-consult intake form.
 *
 * Sends a single POST to `/api/public/vc/triage/:token` which upserts
 * (one triage form per appointment) so the patient may revisit and
 * resubmit before entering the waiting room. Patients can also attach
 * up to MAX_ATTACHMENTS JPEG/PNG photos (rashes, wounds, prescription
 * bottles, etc.) which upload directly to the token-scoped
 * `/triage/:token/upload` endpoint and are forwarded as
 * `attachmentUrls` on submit.
 */
export default function TriageForm() {
  const params = useParams<{ token: string }>();
  const [, navigate] = useLocation();

  const [appt, setAppt] = useState<JoinAppointmentResponse | null>(null);
  const [loadError, setLoadError] = useState<PortalApiError | null>(null);
  const [chiefComplaint, setChiefComplaint] = useState("");
  const [durationText, setDurationText] = useState("");
  const [symptoms, setSymptoms] = useState<SymptomDraft[]>([
    { name: "", severity: undefined, durationDays: undefined },
  ]);
  const [allergiesText, setAllergiesText] = useState("");
  const [medicationsText, setMedicationsText] = useState("");
  const [pastHistory, setPastHistory] = useState("");
  const [attachments, setAttachments] = useState<UploadedAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Client-side guard mirrors the server-side checks so a wrong file
  // type or oversize image is caught before we even hit the network.
  // The server enforces the same rules (and magic-byte sniffs the
  // payload), so the upload is safe even if these are bypassed.
  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    setUploadError(null);
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const file = fileList[0]!;
    e.target.value = "";
    if (attachments.length >= MAX_ATTACHMENTS) {
      setUploadError(`You can attach at most ${MAX_ATTACHMENTS} images.`);
      return;
    }
    if (!ALLOWED_MIMES.includes(file.type as (typeof ALLOWED_MIMES)[number])) {
      setUploadError("Only JPEG or PNG images are accepted.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setUploadError("Maximum file size is 5MB.");
      return;
    }
    setUploading(true);
    try {
      const r = await portalUploadImage<{ url: string; byteSize: number }>(
        `api/public/vc/triage/${params.token}/upload`,
        file,
      );
      const previewUrl = URL.createObjectURL(file);
      setAttachments((prev) => [
        ...prev,
        { url: r.url, name: file.name, byteSize: r.byteSize, previewUrl },
      ]);
    } catch (err) {
      const pe = err as PortalApiError;
      setUploadError(pe.message ?? "Upload failed. Please try again.");
    } finally {
      setUploading(false);
    }
  }

  function removeAttachment(idx: number) {
    setAttachments((prev) => {
      const removed = prev[idx];
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((_, i) => i !== idx);
    });
  }

  // Revoke any outstanding blob URLs on unmount.
  const attachmentsRef = useRef(attachments);
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  useEffect(() => {
    return () => {
      for (const a of attachmentsRef.current) {
        URL.revokeObjectURL(a.previewUrl);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    portalGet<JoinAppointmentResponse>(`api/public/vc/join/${params.token}`)
      .then((d) => {
        if (!cancelled) setAppt(d);
      })
      .catch((e: PortalApiError) => {
        if (!cancelled) setLoadError(e);
      });
    return () => {
      cancelled = true;
    };
  }, [params.token]);

  if (loadError) {
    if (loadError.code === "JOIN_TOKEN_ALREADY_USED") {
      navigate(`/vc/waiting-room/${params.token}`, { replace: true });
      return null;
    }
    return (
      <PortalBlocker
        title="Link no longer valid"
        message={
          loadError.code === "INVALID_JOIN_TOKEN"
            ? "This consultation link is invalid."
            : "This consultation link has expired or the appointment was cancelled."
        }
      />
    );
  }

  function updateSymptom(idx: number, patch: Partial<SymptomDraft>) {
    setSymptoms((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }

  function addSymptom() {
    if (symptoms.length >= 10) return;
    setSymptoms((prev) => [...prev, { name: "", severity: undefined, durationDays: undefined }]);
  }

  function removeSymptom(idx: number) {
    setSymptoms((prev) => prev.filter((_, i) => i !== idx));
  }

  // Convert the comma-separated text fields to arrays the API expects,
  // dropping empty entries from trailing commas / extra whitespace.
  function csvToArray(s: string): string[] {
    return s
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    if (!chiefComplaint.trim()) {
      setSubmitError("Please describe what brings you here today.");
      return;
    }
    const cleanSymptoms = symptoms
      .filter((s) => s.name.trim().length > 0)
      .map((s) => ({
        name: s.name.trim(),
        severity: s.severity,
        durationDays: s.durationDays,
      }));
    setSubmitting(true);
    try {
      await portalPost(`api/public/vc/triage/${params.token}`, {
        chiefComplaint: chiefComplaint.trim(),
        durationText: durationText.trim() || undefined,
        symptoms: cleanSymptoms,
        allergies: csvToArray(allergiesText),
        currentMedications: csvToArray(medicationsText),
        pastHistory: pastHistory.trim() || undefined,
        attachmentUrls: attachments.map((a) => a.url),
      });
      navigate(`/vc/consent/${params.token}`);
    } catch (err) {
      const e = err as PortalApiError;
      setSubmitError(e.message ?? "Could not submit your form. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PortalLayout
      title="Tell us how you're feeling"
      subtitle={
        appt?.doctor
          ? `${appt.doctor.displayName} will review this before your call.`
          : "Your doctor will review this before your call."
      }
      step="Step 2 of 4 — Pre-consult"
    >
      <form onSubmit={handleSubmit} className="space-y-4" data-testid="triage-form">
        <div>
          <Label htmlFor="chief-complaint">What brings you here today?</Label>
          <Textarea
            id="chief-complaint"
            data-testid="input-chief-complaint"
            value={chiefComplaint}
            onChange={(e) => setChiefComplaint(e.target.value)}
            placeholder="E.g. fever and sore throat for 3 days"
            rows={3}
            maxLength={2000}
            required
          />
        </div>

        <div>
          <Label htmlFor="duration-text">How long have you had these symptoms?</Label>
          <Input
            id="duration-text"
            data-testid="input-duration-text"
            value={durationText}
            onChange={(e) => setDurationText(e.target.value)}
            placeholder="E.g. about 3 days"
            maxLength={100}
          />
        </div>

        <div>
          <Label>Symptoms</Label>
          <div className="space-y-2" data-testid="symptoms-list">
            {symptoms.map((sym, idx) => (
              <div
                key={idx}
                className="flex flex-col gap-2 rounded-md border border-slate-200 p-2 sm:flex-row sm:items-end"
                data-testid={`symptom-row-${idx}`}
              >
                <Input
                  className="flex-1"
                  value={sym.name}
                  onChange={(e) => updateSymptom(idx, { name: e.target.value })}
                  placeholder="Symptom"
                  maxLength={120}
                  data-testid={`input-symptom-name-${idx}`}
                />
                <Select
                  value={sym.severity ?? ""}
                  onValueChange={(v) =>
                    updateSymptom(idx, { severity: (v as SymptomDraft["severity"]) || undefined })
                  }
                >
                  <SelectTrigger
                    className="w-full sm:w-32"
                    data-testid={`select-severity-${idx}`}
                  >
                    <SelectValue placeholder="Severity" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="mild">Mild</SelectItem>
                    <SelectItem value="moderate">Moderate</SelectItem>
                    <SelectItem value="severe">Severe</SelectItem>
                  </SelectContent>
                </Select>
                {symptoms.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => removeSymptom(idx)}
                    data-testid={`button-remove-symptom-${idx}`}
                  >
                    Remove
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
          {symptoms.length < 10 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={addSymptom}
              data-testid="button-add-symptom"
            >
              + Add another symptom
            </Button>
          ) : null}
        </div>

        <div>
          <Label htmlFor="allergies">Known allergies (comma-separated)</Label>
          <Input
            id="allergies"
            data-testid="input-allergies"
            value={allergiesText}
            onChange={(e) => setAllergiesText(e.target.value)}
            placeholder="E.g. penicillin, peanuts"
          />
        </div>

        <div>
          <Label htmlFor="medications">Current medications (comma-separated)</Label>
          <Input
            id="medications"
            data-testid="input-medications"
            value={medicationsText}
            onChange={(e) => setMedicationsText(e.target.value)}
            placeholder="E.g. metformin 500mg, vitamin D"
          />
        </div>

        <div>
          <Label htmlFor="past-history">Relevant past medical history</Label>
          <Textarea
            id="past-history"
            data-testid="input-past-history"
            value={pastHistory}
            onChange={(e) => setPastHistory(e.target.value)}
            placeholder="Optional"
            rows={2}
            maxLength={4000}
          />
        </div>

        <div>
          <Label>Photos (optional, JPEG or PNG, max {MAX_ATTACHMENTS})</Label>
          <p className="mb-2 text-xs text-slate-500">
            Add photos that may help your doctor (e.g. a rash, a wound, or a medication
            label). Max 5MB each.
          </p>
          {attachments.length > 0 ? (
            <ul
              className="mb-2 flex flex-wrap gap-2"
              data-testid="attachment-list"
            >
              {attachments.map((a, idx) => (
                <li
                  key={idx}
                  className="relative h-20 w-20 overflow-hidden rounded-md border border-slate-200 bg-slate-50"
                  data-testid={`attachment-${idx}`}
                  title={`${a.name} (${Math.round(a.byteSize / 1024)} KB)`}
                >
                  <img
                    src={a.previewUrl}
                    alt={a.name}
                    className="h-full w-full object-cover"
                  />
                  <button
                    type="button"
                    onClick={() => removeAttachment(idx)}
                    aria-label={`Remove ${a.name}`}
                    className="absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-xs leading-none text-white hover:bg-black"
                    data-testid={`button-remove-attachment-${idx}`}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {attachments.length < MAX_ATTACHMENTS ? (
            <input
              type="file"
              accept="image/jpeg,image/png"
              onChange={handleFileSelect}
              disabled={uploading}
              className="block w-full text-sm text-slate-600 file:mr-3 file:rounded file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-white"
              data-testid="input-attachment-file"
            />
          ) : null}
          {uploading ? (
            <p className="mt-1 text-xs text-slate-500" data-testid="upload-status">
              Uploading…
            </p>
          ) : null}
          {uploadError ? (
            <p className="mt-1 text-xs text-red-600" data-testid="upload-error">
              {uploadError}
            </p>
          ) : null}
        </div>

        {submitError ? <PortalError>{submitError}</PortalError> : null}

        <Button
          type="submit"
          className="w-full"
          disabled={submitting || uploading}
          data-testid="button-submit-triage"
        >
          {submitting ? "Saving…" : "Continue to consent"}
        </Button>
      </form>
    </PortalLayout>
  );
}
