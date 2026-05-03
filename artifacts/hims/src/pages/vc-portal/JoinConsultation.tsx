import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { PortalLayout, PortalBlocker, PortalError } from "./PortalLayout";
import {
  portalGet,
  portalPost,
  type JoinAppointmentResponse,
  type PortalApiError,
  type VcPaymentIntentResponse,
} from "./portalApi";

/**
 * Step 1 of the VC patient portal flow (Task #958).
 *
 * Lands the patient from the SMS/email join link, fetches the masked
 * appointment summary, and offers a single CTA to start the triage
 * flow. Renders a friendly "this link is expired/invalid" screen
 * when the lookup fails, instead of dropping the patient on a 404.
 *
 * Task #975 — when `paymentStatus` is `pending` or `payment_failed`
 * we swap the triage CTA for a "Pay now" CTA that creates a public
 * payment intent and (when the gateway returns a hosted checkout URL)
 * redirects the patient there. After the gateway webhook flips the
 * appointment to `paid`, the patient comes back to the same join URL
 * and proceeds normally.
 */
export default function JoinConsultation() {
  const params = useParams<{ token: string }>();
  const [, navigate] = useLocation();
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<JoinAppointmentResponse | null>(null);
  const [error, setError] = useState<PortalApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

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

  const paymentStatus = data.appointment.paymentStatus;
  const requiresPayment =
    paymentStatus !== "paid" && paymentStatus !== "covered_by_subscription";

  async function handlePayNow() {
    setPaying(true);
    setPayError(null);
    try {
      const intent = await portalPost<VcPaymentIntentResponse>(
        `api/public/vc/payment-intent/${params.token}`,
        {},
      );
      // Hosted checkout: redirect the patient to the gateway's page.
      // After they pay (or cancel), the gateway redirects them back
      // to the success/failure URL the server attached to the order.
      // The webhook flips the appointment to `paid` independently, so
      // when the patient lands back on this page the CTA will switch
      // to the triage button.
      if (intent.checkoutUrl) {
        window.location.assign(intent.checkoutUrl);
        return;
      }
      // Inline gateway SDK isn't bundled here; without a hosted URL
      // the best we can do is tell the patient to contact the clinic.
      // (Future: load Razorpay/Stripe JS SDK with `intent.publicKeyId`
      // + `intent.gatewayOrderId` to open an in-page checkout modal.)
      setPayError(
        "Couldn't start checkout automatically. Please contact the clinic to complete payment.",
      );
    } catch (e) {
      const err = e as PortalApiError;
      setPayError(
        err.message ?? "We couldn't start checkout. Please try again in a moment.",
      );
    } finally {
      setPaying(false);
    }
  }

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
              {paymentStatus === "paid" ? (
                <span className="ml-2 text-xs font-medium text-green-700" data-testid="appt-fee-paid">
                  Paid
                </span>
              ) : paymentStatus === "covered_by_subscription" ? (
                <span className="ml-2 text-xs font-medium text-green-700" data-testid="appt-fee-covered">
                  Covered by subscription
                </span>
              ) : paymentStatus === "payment_failed" ? (
                <span className="ml-2 text-xs font-medium text-red-700" data-testid="appt-fee-failed">
                  Payment failed
                </span>
              ) : (
                <span className="ml-2 text-xs font-medium text-amber-700" data-testid="appt-fee-pending">
                  Awaiting payment
                </span>
              )}
            </dd>
          </div>
        ) : null}
      </dl>

      {requiresPayment ? (
        <>
          <Button
            className="mt-6 w-full"
            onClick={handlePayNow}
            disabled={paying}
            data-testid="cta-pay-now"
          >
            {paying ? "Starting checkout…" : "Pay now to continue"}
          </Button>
          {payError ? (
            <p className="mt-3 text-xs text-red-600" data-testid="pay-error">
              {payError}
            </p>
          ) : (
            <p className="mt-3 text-xs text-slate-500">
              You'll be redirected to a secure payment page. Once payment is confirmed,
              return here to start your pre-consult check-in.
            </p>
          )}
        </>
      ) : (
        <>
          <Button
            className="mt-6 w-full"
            onClick={() => navigate(`/vc/triage/${params.token}`)}
            data-testid="cta-start-triage"
          >
            {t("portal.join.cta")}
          </Button>
          <p className="mt-3 text-xs text-slate-500">{t("portal.join.helpText")}</p>
        </>
      )}
    </PortalLayout>
  );
}
