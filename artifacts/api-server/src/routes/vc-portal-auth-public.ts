/**
 * Public patient-portal login router.
 *
 * Three endpoints, all unauthenticated and IP-rate-limited:
 *   - POST /api/public/vc/portal/login/send
 *       Looks up the patient by org_id + phone (or email) and dispatches
 *       a 6-digit OTP. Always 200s when the input is well-formed so an
 *       attacker can't enumerate registered identifiers.
 *   - POST /api/public/vc/portal/login/verify
 *       Verifies the code and mints a 1-hour `kind: patient_portal` JWT.
 *       The token is then presented as `Authorization: Bearer ...` to
 *       /vc/subscriptions/me and /vc/subscriptions/subscribe.
 *
 * The flow is intentionally narrow — only enough to let a real patient
 * obtain a portal session for the subscribe page, without staff
 * impersonation. Plan-catalog browsing pre-login still happens through
 * the public-token surfaces; this router is the *first* path where a
 * patient can hold a generic (appointment-independent) session.
 */
import { Router, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import {
  findPatientForPortal,
  sendPatientPortalOtp,
  signPatientPortalToken,
  verifyPatientPortalOtp,
  type PortalChannel,
} from "../services/vc/patient-portal-auth";
import { ensureVcTables } from "../services/vc/bootstrap";

function isRateLimitDisabled(): boolean {
  const v = process.env.DISABLE_RATE_LIMIT;
  return v === "1" || v === "true";
}

const sendLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => `portal-login-send:${ipKeyGenerator(req.ip ?? "")}`,
  message: { error: "RATE_LIMITED" },
  skip: () => isRateLimitDisabled(),
});

const verifyLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => `portal-login-verify:${ipKeyGenerator(req.ip ?? "")}`,
  message: { error: "RATE_LIMITED" },
  skip: () => isRateLimitDisabled(),
});

const router: Router = Router();

const sendBody = z
  .object({
    orgId: z.number().int().positive(),
    phone: z.string().min(4).max(40).optional(),
    email: z.string().email().max(200).optional(),
    channel: z.enum(["sms", "whatsapp", "email"]).default("sms"),
  })
  .refine((b) => !!b.phone || !!b.email, { message: "phone or email required" });

router.post(
  "/public/vc/portal/login/send",
  sendLimiter,
  async (req: Request, res: Response) => {
    await ensureVcTables();
    const parsed = sendBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const { orgId, phone, email } = parsed.data;
    const channel: PortalChannel = parsed.data.channel;
    const patient = await findPatientForPortal({ orgId, phone, email });
    // Anti-enumeration: the public response is identical regardless of
    // whether the identifier resolves to a patient. We never echo the
    // server-side masked destination here — that would leak which
    // phone/email is on file. Dev-mode plaintext code is still
    // surfaced (only when NODE_ENV !== "production") so e2e harnesses
    // can finish the flow.
    if (!patient) {
      res.json({ ok: true, channel });
      return;
    }
    try {
      const out = await sendPatientPortalOtp({ orgId, patient, channel });
      res.json({ ok: true, channel, devCode: out.devCode ?? undefined });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "DESTINATION_NOT_ON_FILE") {
        // Same envelope as the no-patient branch so attackers can't
        // distinguish "patient exists but has no phone" from "no such
        // patient".
        res.json({ ok: true, channel });
        return;
      }
      req.log?.error?.({ err: e }, "[vc-portal-auth send] failed");
      res.status(500).json({ code: "SEND_FAILED" });
    }
  },
);

const verifyBodySchema = z.object({
  orgId: z.number().int().positive(),
  phone: z.string().min(4).max(40).optional(),
  email: z.string().email().max(200).optional(),
  code: z.string().regex(/^[0-9]{6}$/),
});

router.post(
  "/public/vc/portal/login/verify",
  verifyLimiter,
  async (req: Request, res: Response) => {
    await ensureVcTables();
    const parsed = verifyBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
      return;
    }
    const { orgId, phone, email, code } = parsed.data;
    if (!phone && !email) {
      res.status(400).json({ code: "INVALID_BODY", message: "phone or email required" });
      return;
    }
    const patient = await findPatientForPortal({ orgId, phone, email });
    if (!patient) {
      // Same outcome the verify path would return for a never-sent OTP,
      // so an attacker can't tell whether the identifier resolves.
      res.status(400).json({ code: "OTP_NOT_FOUND" });
      return;
    }
    const outcome = await verifyPatientPortalOtp(orgId, patient.id, code);
    if (!outcome.ok) {
      const status = outcome.code === "OTP_EXPIRED" || outcome.code === "OTP_LOCKED" ? 410 : 400;
      res.status(status).json({
        code: outcome.code,
        remainingAttempts: outcome.remainingAttempts ?? null,
      });
      return;
    }
    const { token, expiresAt } = signPatientPortalToken({
      patientId: patient.id,
      orgId: patient.orgId,
      branchId: patient.branchId,
    });
    res.json({
      ok: true,
      token,
      expiresAt: expiresAt.toISOString(),
      patientId: patient.id,
    });
  },
);

export default router;
