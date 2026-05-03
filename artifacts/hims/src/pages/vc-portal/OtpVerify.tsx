import { useEffect, useState } from "react";
import { useParams, useLocation } from "wouter";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import { PortalLayout, PortalError } from "./PortalLayout";
import { portalPost, type PortalApiError } from "./portalApi";

interface SendResponse {
  ok: true;
  channel: "sms" | "whatsapp" | "email";
  destinationMasked: string;
  expiresAt: string;
  /** Plaintext OTP returned only in dev/test for QA. */
  devCode?: string;
}

/**
 * Step 4 — patient enters the 6-digit OTP we sent to their phone/email,
 * then we burn the join token and put them into the waiting room.
 *
 * Two POSTs are involved:
 *   1. POST /api/public/vc/otp/:token/send    (issues the code)
 *   2. POST /api/public/vc/otp/:token/verify  (checks it)
 * On success we POST /enter-waiting-room/:token which burns the token
 * and returns the waiting-room row, then route to the wait page.
 */
export default function OtpVerify() {
  const params = useParams<{ token: string }>();
  const [, navigate] = useLocation();
  const { t } = useTranslation();

  const [sendInfo, setSendInfo] = useState<SendResponse | null>(null);
  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Cooldown so we don't let the patient hammer the resend button —
  // backend already rate-limits but a client-side throttle is friendlier.
  const [resendCooldown, setResendCooldown] = useState(0);

  // Issue the first code automatically on mount.
  useEffect(() => {
    let cancelled = false;
    setError(null);
    portalPost<SendResponse>(`api/public/vc/otp/${params.token}/send`, { channel: "sms" })
      .then((r) => {
        if (!cancelled) {
          setSendInfo(r);
          setResendCooldown(30);
        }
      })
      .catch((e: PortalApiError) => {
        if (!cancelled) {
          if (e.code === "JOIN_TOKEN_ALREADY_USED") {
            navigate(`/vc/waiting-room/${params.token}`, { replace: true });
            return;
          }
          setError(
            e.code === "PHONE_NOT_ON_FILE"
              ? t("portal.otp.errorPhoneNotOnFile")
              : e.message ?? t("portal.otp.errorCouldNotSend"),
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [params.token, navigate, t]);

  // Countdown timer for the resend button.
  useEffect(() => {
    if (resendCooldown <= 0) return;
    const id = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [resendCooldown]);

  async function handleResend() {
    if (resendCooldown > 0 || resending) return;
    setError(null);
    setResending(true);
    try {
      const r = await portalPost<SendResponse>(
        `api/public/vc/otp/${params.token}/send`,
        { channel: "sms" },
      );
      setSendInfo(r);
      setResendCooldown(30);
    } catch (err) {
      const e = err as PortalApiError;
      setError(e.message ?? t("portal.otp.errorCouldNotResend"));
    } finally {
      setResending(false);
    }
  }

  async function handleVerify() {
    if (code.length !== 6) {
      setError(t("portal.otp.errorEnterCode"));
      return;
    }
    setError(null);
    setVerifying(true);
    try {
      await portalPost(`api/public/vc/otp/${params.token}/verify`, { code });
      // OTP good — burn token + create waiting-room row, then route on.
      await portalPost(`api/public/vc/enter-waiting-room/${params.token}`, {});
      navigate(`/vc/waiting-room/${params.token}`, { replace: true });
    } catch (err) {
      const e = err as PortalApiError;
      if (e.code === "OTP_EXPIRED") {
        setError(t("portal.otp.errorExpired"));
      } else if (e.code === "OTP_LOCKED") {
        setError(t("portal.otp.errorLocked"));
      } else if (e.code === "OTP_INVALID") {
        const remaining = e.remainingAttempts;
        setError(
          remaining !== undefined
            ? t("portal.otp.errorInvalidWithRemaining", { count: remaining })
            : t("portal.otp.errorInvalid"),
        );
      } else if (e.code === "CONSENT_NOT_SIGNED") {
        navigate(`/vc/consent/${params.token}`, { replace: true });
      } else {
        setError(e.message ?? t("portal.otp.errorCouldNotVerify"));
      }
      setCode("");
    } finally {
      setVerifying(false);
    }
  }

  return (
    <PortalLayout
      title={t("portal.otp.title")}
      subtitle={
        sendInfo
          ? t("portal.otp.subtitleSent", { destination: sendInfo.destinationMasked })
          : t("portal.otp.subtitleSending")
      }
      step={t("portal.otp.step")}
    >
      <div className="space-y-4">
        <div>
          <Label htmlFor="otp-input" className="sr-only">
            {t("portal.otp.codeSrLabel")}
          </Label>
          <div className="flex justify-center">
            <InputOTP
              id="otp-input"
              maxLength={6}
              value={code}
              onChange={(v) => setCode(v)}
              data-testid="input-otp"
            >
              <InputOTPGroup>
                <InputOTPSlot index={0} />
                <InputOTPSlot index={1} />
                <InputOTPSlot index={2} />
                <InputOTPSlot index={3} />
                <InputOTPSlot index={4} />
                <InputOTPSlot index={5} />
              </InputOTPGroup>
            </InputOTP>
          </div>
        </div>

        {sendInfo?.devCode ? (
          <p
            className="rounded-md bg-amber-50 px-3 py-2 text-center text-xs text-amber-800"
            data-testid="otp-dev-code"
          >
            {t("portal.otp.devModePrefix")} <strong>{sendInfo.devCode}</strong>
          </p>
        ) : null}

        {error ? <PortalError>{error}</PortalError> : null}

        <Button
          className="w-full"
          onClick={handleVerify}
          disabled={verifying || code.length !== 6}
          data-testid="button-verify-otp"
        >
          {verifying ? t("portal.otp.verifying") : t("portal.otp.cta")}
        </Button>

        <Button
          type="button"
          variant="ghost"
          className="w-full"
          onClick={handleResend}
          disabled={resendCooldown > 0 || resending}
          data-testid="button-resend-otp"
        >
          {resendCooldown > 0
            ? t("portal.otp.resendIn", { seconds: resendCooldown })
            : resending
              ? t("portal.otp.sending")
              : t("portal.otp.resend")}
        </Button>
      </div>
    </PortalLayout>
  );
}
