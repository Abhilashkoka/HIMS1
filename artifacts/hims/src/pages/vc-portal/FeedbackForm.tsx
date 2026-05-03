import { useEffect, useState } from "react";
import { useParams } from "wouter";
import { useTranslation } from "react-i18next";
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
  label,
  lowLabel,
  highLabel,
  value,
  onChange,
}: {
  label: string;
  lowLabel: string;
  highLabel: string;
  value: number | undefined;
  onChange: (n: number) => void;
}) {
  return (
    <div>
      <Label className="mb-1 block">{label}</Label>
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
        <span>{lowLabel}</span>
        <span>{highLabel}</span>
      </div>
    </div>
  );
}

/**
 * Post-consult feedback form (Task #958).
 */
export default function FeedbackForm() {
  const params = useParams<{ token: string }>();
  const { t } = useTranslation();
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
          title={t("portal.feedback.linkNotRecognisedTitle")}
          message={t("portal.feedback.linkNotRecognisedMessage")}
        />
      );
    }
    if (
      loadError.code === "APPOINTMENT_STATUS_INVALID" ||
      loadError.code === "APPOINTMENT_NOT_COMPLETED"
    ) {
      return (
        <PortalBlocker
          title={t("portal.feedback.notReadyTitle")}
          message={t("portal.feedback.notReadyMessage")}
        />
      );
    }
    if (loadError.code === "JOIN_TOKEN_EXPIRED" || loadError.code === "APPOINTMENT_CANCELLED") {
      return (
        <PortalBlocker
          title={t("portal.feedback.linkExpiredTitle")}
          message={t("portal.feedback.linkExpiredMessage")}
        />
      );
    }
    return (
      <PortalLayout title={t("portal.feedback.title")}>
        <PortalError>
          {loadError.message ?? t("portal.feedback.couldNotLoad")}
        </PortalError>
      </PortalLayout>
    );
  }

  if (submitted) {
    return (
      <PortalLayout title={t("portal.feedback.thanksTitle")}>
        <p className="text-sm text-slate-700" data-testid="feedback-thanks">
          {t("portal.feedback.thanksMessage")}
        </p>
      </PortalLayout>
    );
  }

  if (!meta) {
    return (
      <PortalLayout title={t("portal.feedback.loading")}>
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
      setError(t("portal.feedback.errorAtLeastOne"));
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
      setError(e.message ?? t("portal.feedback.errorSubmitFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <PortalLayout
      title={t("portal.feedback.mainTitle")}
      subtitle={
        meta.doctor
          ? t("portal.feedback.subtitleWithDoctor", { doctor: meta.doctor.displayName })
          : t("portal.feedback.subtitleNoDoctor")
      }
    >
      <form onSubmit={handleSubmit} className="space-y-5" data-testid="feedback-form">
        <StarRating
          label={t("portal.feedback.doctorRating")}
          value={doctorRating}
          onChange={setDoctorRating}
          testId="doctor-rating"
        />
        <StarRating
          label={t("portal.feedback.platformRating")}
          value={platformRating}
          onChange={setPlatformRating}
          testId="platform-rating"
        />
        <NpsScale
          label={t("portal.feedback.npsLabel")}
          lowLabel={t("portal.feedback.npsLow")}
          highLabel={t("portal.feedback.npsHigh")}
          value={npsScore}
          onChange={setNpsScore}
        />
        <div>
          <Label htmlFor="comments">{t("portal.feedback.commentsLabel")}</Label>
          <Textarea
            id="comments"
            data-testid="input-feedback-comments"
            rows={3}
            maxLength={2000}
            value={comments}
            onChange={(e) => setComments(e.target.value)}
            placeholder={t("portal.feedback.commentsPlaceholder")}
          />
        </div>

        {error ? <PortalError>{error}</PortalError> : null}

        <Button
          type="submit"
          className="w-full"
          disabled={submitting}
          data-testid="button-submit-feedback"
        >
          {submitting ? t("portal.feedback.submitting") : t("portal.feedback.cta")}
        </Button>
      </form>
    </PortalLayout>
  );
}
