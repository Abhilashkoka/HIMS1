import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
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
      <PortalLayout title="Loading consultation…">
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
          title="Link not recognised"
          message="This consultation link is invalid. Please check the URL or contact the clinic for a new link."
        />
      );
    }
    if (error.code === "JOIN_TOKEN_EXPIRED" || error.code === "APPOINTMENT_CANCELLED") {
      return (
        <PortalBlocker
          title="Link no longer valid"
          message="This consultation link has expired or the appointment was cancelled. Please contact the clinic to reschedule."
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
          title="Service unavailable"
          message="Virtual consultations are not currently available at this clinic. Please contact us for an alternative."
        />
      );
    }
    return (
      <PortalLayout title="Something went wrong">
        <PortalError>
          {error.message ?? "We couldn't load your appointment. Please try again later."}
        </PortalError>
      </PortalLayout>
    );
  }

  if (!data) return null;

  const scheduledAt = new Date(data.appointment.scheduledAt);
  const formattedTime = scheduledAt.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  return (
    <PortalLayout
      title="Welcome to your video consult"
      subtitle="Take a moment to confirm your details and complete a few short steps before joining your doctor."
      step="Step 1 of 4 — Confirm"
    >
      <dl className="space-y-3 text-sm" data-testid="appointment-summary">
        {data.patient ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">Patient</dt>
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
            <dt className="text-xs uppercase text-slate-500">With</dt>
            <dd className="font-medium text-slate-900" data-testid="appt-doctor">
              {data.doctor.displayName}
            </dd>
            <dd className="text-slate-600">{data.doctor.specialization}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-xs uppercase text-slate-500">Scheduled</dt>
          <dd className="font-medium text-slate-900" data-testid="appt-time">
            {formattedTime}
          </dd>
        </div>
        {data.branch ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">Clinic</dt>
            <dd className="font-medium text-slate-900" data-testid="appt-branch">
              {data.branch.name}
              {data.branch.city ? `, ${data.branch.city}` : ""}
            </dd>
          </div>
        ) : null}
        {data.appointment.feeAmount !== null && data.appointment.feeAmount !== "" ? (
          <div>
            <dt className="text-xs uppercase text-slate-500">Fee</dt>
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
        Start pre-consult check-in
      </Button>
      <p className="mt-3 text-xs text-slate-500">
        Next we'll ask about your symptoms, get your consent, and verify a one-time code sent to
        your phone.
      </p>
    </PortalLayout>
  );
}
