import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PortalLayout, PortalBlocker, PortalError } from "./PortalLayout";
import { portalGet, type JoinAppointmentResponse, type PortalApiError } from "./portalApi";

/**
 * Step 1 of the VC patient portal flow (Task #958).
 *
 * Lands the patient from the SMS/email join link, fetches the masked
 * appointment summary, and offers a single CTA to start the triage
 * flow. Renders a friendly "this link is expired/invalid" screen
 * when the lookup fails, instead of dropping the patient on a 404.
 */
export default function JoinConsultation() {
  const params = useParams<{ token: string }>();
  const [, navigate] = useLocation();
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<JoinAppointmentResponse | null>(null);
  const [error, setError] = useState<PortalApiError | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    portalGet<JoinAppointmentResponse>(`api/public/vc/join/${params.token}`)
      .then((d) => {
        if (cancelled) return;
        setData(d);
      })
      .catch((e: PortalApiError) => {
        if (cancelled) return;
        setError(e);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [params.token]);

  if (loading) {
    return (
      <PortalLayout title={t("portal.join.loadingTitle")}>
        <div
          className="flex justify-center py-6"
          data-testid="portal-loading"
          aria-busy="true"
        >
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      </PortalLayout>
    );
  }

  if (error) {
    if (error.code === "INVALID_JOIN_TOKEN") {
      return (
        <PortalBlocker
          title={t("portal.blocker.linkNotRecognisedTitle")}
          message={t("portal.blocker.linkNotRecognisedMessage")}
        />
      );
    }
    if (error.code === "JOIN_TOKEN_EXPIRED" || error.code === "APPOINTMENT_CANCELLED") {
      return (
        <PortalBlocker
          title={t("portal.blocker.linkExpiredTitle")}
          message={t("portal.blocker.linkExpiredMessage")}
        />
      );
    }
    if (error.code === "JOIN_TOKEN_ALREADY_USED") {
      // Patient came back to /vc/join after entering the room. Send
      // them on to the waiting-room view instead of stranding them.
      navigate(`/vc/waiting-room/${params.token}`, { replace: true });
      return null;
    }
    if (error.code === "VC_MODULE_DISABLED") {
      return (
        <PortalBlocker
          title={t("portal.blocker.serviceUnavailableTitle")}
          message={t("portal.blocker.serviceUnavailableMessage")}
        />
      );
    }
    return (
      <PortalLayout title={t("portal.join.errorTitle")}>
        <PortalError>
          {error.message ?? t("portal.join.errorLoadAppointment")}
        </PortalError>
      </PortalLayout>
    );
  }

  if (!data) return null;

  const scheduledAt = new Date(data.appointment.scheduledAt);
  const formattedTime = scheduledAt.toLocaleString(i18n.language, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <PortalLayout
      title={t("portal.join.title")}
      subtitle={t("portal.join.subtitle")}
      step={t("portal.join.step")}
    >
      <dl className="space-y-3 text-sm" data-testid="appointment-summary">
        {data.patient ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">{t("portal.join.fieldPatient")}</dt>
            <dd className="font-medium text-slate-900" data-testid="appt-patient">
              {data.patient.firstName} {data.patient.lastInitial}
              {data.patient.lastInitial ? "." : ""}
            </dd>
            {data.patient.phoneMasked ? (
              <dd className="text-slate-600" data-testid="appt-phone">
                {data.patient.phoneMasked}
              </dd>
            ) : null}
          </div>
        ) : null}
        {data.doctor ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">{t("portal.join.fieldWith")}</dt>
            <dd className="font-medium text-slate-900" data-testid="appt-doctor">
              {data.doctor.displayName}
            </dd>
            <dd className="text-slate-600">{data.doctor.specialization}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-xs uppercase text-slate-500">{t("portal.join.fieldScheduled")}</dt>
          <dd className="font-medium text-slate-900" data-testid="appt-time">
            {formattedTime}
          </dd>
        </div>
        {data.branch ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">{t("portal.join.fieldClinic")}</dt>
            <dd className="font-medium text-slate-900" data-testid="appt-branch">
              {data.branch.name}
              {data.branch.city ? `, ${data.branch.city}` : ""}
            </dd>
          </div>
        ) : null}
        {data.appointment.feeAmount !== null && data.appointment.feeAmount !== "" ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">{t("portal.join.fieldFee")}</dt>
            <dd className="font-medium text-slate-900" data-testid="appt-fee">
              ₹{Number(data.appointment.feeAmount).toFixed(2)}
            </dd>
          </div>
        ) : null}
      </dl>

      <Button
        className="mt-6 w-full"
        onClick={() => navigate(`/vc/triage/${params.token}`)}
        data-testid="cta-start-triage"
      >
        {t("portal.join.cta")}
      </Button>
      <p className="mt-3 text-xs text-slate-500">{t("portal.join.helpText")}</p>
    </PortalLayout>
  );
}
