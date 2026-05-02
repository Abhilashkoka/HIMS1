import { useEffect, useState } from "react";
import { useParams } from "wouter";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PortalLayout, PortalBlocker, PortalError } from "./PortalLayout";
import { portalGet, portalPost, type PortalApiError } from "./portalApi";

interface FeedbackMeta {
  appointment: { id: number; scheduledAt: string };
  doctor: { displayName: string } | null;
  alreadySubmitted: boolean;
}

/** A 1–5 star rating selector, keyboard accessible. */
function StarRating({
  label,
  value,
  onChange,
  testId,
}: {
  label: string;
  value: number | undefined;
  onChange: (n: number) => void;
  testId: string;
}) {
  return (
    <div>
      <Label className="mb-1 block">{label}</Label>
      <div className="flex gap-1" role="radiogroup" aria-label={label} data-testid={testId}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            className={`h-9 w-9 rounded-md border text-lg ${
              value !== undefined && n <= value
                ? "border-amber-300 bg-amber-100 text-amber-700"
                : "border-slate-200 bg-white text-slate-400 hover:bg-slate-50"
            }`}
            onClick={() => onChange(n)}
            data-testid={`${testId}-star-${n}`}
          >
            ★
          </button>
        ))}
      </div>
    </div>
  );
}

/** A 0–10 NPS scale shown as a horizontally-scrolling row of buttons. */
function NpsScale({
  value,
  onChange,
}: {
  value: number | undefined;
  onChange: (n: number) => void;
}) {
  return (
    <div>
      <Label className="mb-1 block">
        How likely are you to recommend us to a friend or family member?
      </Label>
      <div
        className="flex flex-wrap gap-1"
        role="radiogroup"
        aria-label="NPS"
        data-testid="nps-scale"
      >
        {Array.from({ length: 11 }, (_, n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            className={`h-9 w-9 rounded-md border text-sm font-medium ${
              value === n
                ? "border-primary bg-primary text-primary-foreground"
                : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
            }`}
            onClick={() => onChange(n)}
            data-testid={`nps-${n}`}
          >
            {n}
          </button>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-slate-500">
        <span>Not likely</span>
        <span>Very likely</span>
      </div>
    </div>
  );
}

/**
 * Post-consult feedback form (Task #958).
 *
 * Reached via a separate `apptId`-based URL after the join token has
 * been burned (e.g. from a follow-up email). Server enforces that the
 * appointment has actually completed before accepting submissions.
 */
export default function FeedbackForm() {
  const params = useParams<{ token: string }>();
  const [meta, setMeta] = useState<FeedbackMeta | null>(null);
  const [loadError, setLoadError] = useState<PortalApiError | null>(null);
  const [doctorRating, setDoctorRating] = useState<number | undefined>(undefined);
  const [platformRating, setPlatformRating] = useState<number | undefined>(undefined);
  const [npsScore, setNpsScore] = useState<number | undefined>(undefined);
  const [comments, setComments] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    let cancelled = false;
    portalGet<FeedbackMeta>(`api/public/vc/feedback/${params.token}`)
      .then((m) => {
        if (cancelled) return;
        setMeta(m);
        setSubmitted(m.alreadySubmitted);
      })
      .catch((e: PortalApiError) => {
        if (!cancelled) setLoadError(e);
      });
    return () => {
      cancelled = true;
    };
  }, [params.token]);

  if (loadError) {
    if (loadError.code === "INVALID_JOIN_TOKEN") {
      return (
        <PortalBlocker
          title="Feedback link not recognised"
          message="This feedback link is invalid. Please contact the clinic."
        />
      );
    }
    if (
      loadError.code === "APPOINTMENT_STATUS_INVALID" ||
      loadError.code === "APPOINTMENT_NOT_COMPLETED"
    ) {
      return (
        <PortalBlocker
          title="Feedback opens after your consult"
          message="You can leave feedback once your consultation has ended."
        />
      );
    }
    if (loadError.code === "JOIN_TOKEN_EXPIRED" || loadError.code === "APPOINTMENT_CANCELLED") {
      return (
        <PortalBlocker
          title="Feedback link no longer active"
          message="This feedback link has expired or the appointment was cancelled."
        />
      );
    }
    return (
      <PortalLayout title="Feedback">
        <PortalError>
          {loadError.message ?? "We couldn't load this feedback form. Please try again later."}
        </PortalError>
      </PortalLayout>
    );
  }

  if (submitted) {
    return (
      <PortalLayout title="Thanks for your feedback">
        <p className="text-sm text-slate-700" data-testid="feedback-thanks">
          We've received your response — your input helps us care for everyone better.
        </p>
      </PortalLayout>
    );
  }

  if (!meta) {
    return (
      <PortalLayout title="Loading…">
        <div className="flex justify-center py-6" aria-busy="true">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      </PortalLayout>
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (
      doctorRating === undefined &&
      platformRating === undefined &&
      npsScore === undefined &&
      !comments.trim()
    ) {
      setError("Please rate at least one of the questions or leave a comment.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      await portalPost(`api/public/vc/feedback/${params.token}`, {
        doctorRating,
        platformRating,
        npsScore,
        comments: comments.trim() || undefined,
      });
      setSubmitted(true);
    } catch (err) {
      const e = err as PortalApiError;
      setError(e.message ?? "Could not submit your feedback. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PortalLayout
      title="How was your consultation?"
      subtitle={
        meta.doctor
          ? `Quick feedback for your visit with ${meta.doctor.displayName}.`
          : "Quick feedback for your visit."
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5" data-testid="feedback-form">
        <StarRating
          label="How would you rate your doctor?"
          value={doctorRating}
          onChange={setDoctorRating}
          testId="doctor-rating"
        />
        <StarRating
          label="How would you rate the video platform?"
          value={platformRating}
          onChange={setPlatformRating}
          testId="platform-rating"
        />
        <NpsScale value={npsScore} onChange={setNpsScore} />
        <div>
          <Label htmlFor="comments">Anything else you'd like to share? (Optional)</Label>
          <Textarea
            id="comments"
            data-testid="input-feedback-comments"
            rows={3}
            maxLength={2000}
            value={comments}
            onChange={(e) => setComments(e.target.value)}
            placeholder="What went well, or what could be better?"
          />
        </div>

        {error ? <PortalError>{error}</PortalError> : null}

        <Button
          type="submit"
          className="w-full"
          disabled={submitting}
          data-testid="button-submit-feedback"
        >
          {submitting ? "Submitting…" : "Submit feedback"}
        </Button>
      </form>
    </PortalLayout>
  );
}
