/**
 * Public patient portal router (Task #958). Mounted at `/api/public/vc`
 * BEFORE staff auth. Token-gated by `requireValidJoinToken`, which also
 * enforces the per-org/branch VC module toggle. Rate limits: per-IP 5/min,
 * per-token 50/hr, per-IP+token 10/min on OTP, dedicated 30/min on poll.
 */
import express, { Router, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  vcTriageFormsTable,
  vcConsentsTable,
  vcFeedbackTable,
  vcWaitingRoomTable,
  vcSessionsTable,
  patientsTable,
  doctorsTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

import { requireValidJoinToken } from "../middleware/vc-public-token";
import {
  sendJoinOtp,
  verifyJoinOtp,
  isJoinOtpVerified,
  type OtpChannel,
} from "../services/vc/portal-otp";
import { getActiveIceServersForOrg } from "../services/vc/ice-servers";
import { paymentIntentsTable } from "@workspace/db";
import { desc, inArray } from "drizzle-orm";
import {
  createIntent,
  PaymentsNotConfiguredError,
} from "../services/payments/service";

/**
 * Read at request time (NOT module load) so the integration test
 * harness can set `process.env.DISABLE_RATE_LIMIT="1"` after this
 * module is imported.
 */
function isRateLimitDisabled(): boolean {
  const v = process.env.DISABLE_RATE_LIMIT;
  return v === "1" || v === "true";
}

/**
 * Per-IP limiter — caps any single source IP at 5 req/min across the
 * whole public portal surface. Pairs with the per-token limiter below
 * so neither a wide IP fan-out NOR a single hot token can overwhelm us.
 */
/**
 * Routes the global IP+token limiters MUST skip. The waiting-room
 * poll fires every ~8s during the wait (forever, until the doctor
 * admits) so the strict 5/min IP cap and 50/hr token cap would
 * inevitably 429 long-waiting patients. The poll has its own
 * dedicated limiter (`waitingRoomPollLimiter`) tuned for sustained
 * polling instead.
 */
function isPollRoute(req: Request): boolean {
  // `req.path` inside a `router.use("/public/vc", ...)` middleware is
  // the path-after-mount, so it looks like `/waiting-room/abc` (no
  // `/public/vc` prefix). `req.originalUrl` retains the full URL but
  // includes the query string, so we trim that. Match against both
  // shapes so a future re-mount can't silently flip this back to the
  // strict limiter.
  const path = req.path || "";
  const origPath = (req.originalUrl || "").split("?", 1)[0] || "";
  return (
    path.startsWith("/waiting-room/") ||
    path.startsWith("/public/vc/waiting-room/") ||
    origPath.startsWith("/public/vc/waiting-room/")
  );
}

const portalIpLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => `ip:${ipKeyGenerator(req.ip ?? "")}`,
  message: { error: "RATE_LIMITED", message: "Too many requests, please slow down." },
  skip: (req) => isRateLimitDisabled() || isPollRoute(req),
});

/**
 * Per-token limiter — caps any single join token at 50 req/hour. The
 * token lives in the URL `:token` param OR in the `?token=` query
 * (used by feedback). Tokens shorter than the well-formed minimum are
 * mapped to the special key `nope` so junk traffic still gets bucketed
 * and counted against the limit.
 */
/**
 * Token-extraction for rate-limit keying.
 *
 * Critical subtlety: when this runs inside a `router.use("/public/vc",
 * limiter)` middleware, `req.params.token` is NOT YET populated (no
 * downstream route has matched). If we relied on `req.params.token`
 * we'd bucket EVERY request under the same `nope` key, defeating
 * per-token rate limiting entirely. Instead we parse the token out of
 * the URL path with a regex that mirrors `isWellFormedToken`.
 *
 * For routes that DO have `:token` matched (e.g. inline limiter on
 * `/waiting-room/:token`), `req.params.token` is preferred because
 * Express has already validated the route segment.
 */
const PORTAL_TOKEN_PATH_RE =
  /^\/(?:public\/vc\/)?[a-z][a-z-]*(?:\/(?:appt))?\/([A-Za-z0-9_-]{9,80})(?:\/|$)/;

export function _internal_extractTokenForTest(req: {
  params?: Record<string, string>;
  path?: string;
  originalUrl?: string;
  query?: Record<string, unknown>;
}): string {
  // Mimic Express's auto-populated `req.query` so the test helper can
  // accept a single `originalUrl` string the way callers pass URLs.
  let query = (req.query ?? {}) as Record<string, unknown>;
  if (req.originalUrl && Object.keys(query).length === 0) {
    const qIdx = req.originalUrl.indexOf("?");
    if (qIdx >= 0) {
      const params = new URLSearchParams(req.originalUrl.slice(qIdx + 1));
      const out: Record<string, string> = {};
      for (const [k, v] of params) out[k] = v;
      query = out;
    }
  }
  return extractToken({
    params: (req.params ?? {}) as Request["params"],
    path: req.path ?? "",
    originalUrl: req.originalUrl ?? "",
    query: query as Request["query"],
  } as Request);
}

function extractToken(req: Request): string {
  const fromParam = (req.params.token ?? "").toString();
  if (fromParam) return fromParam.slice(0, 80);

  // `req.path` inside the `router.use` mount may be `/triage/<tok>` or
  // the full `/public/vc/triage/<tok>`; `req.originalUrl` always has
  // the full path + query. Try all three so we don't silently fall
  // back to the shared `nope` bucket.
  const candidates: string[] = [];
  if (req.path) candidates.push(req.path);
  if (req.originalUrl) candidates.push(req.originalUrl.split("?", 1)[0] || "");
  for (const p of candidates) {
    const m = PORTAL_TOKEN_PATH_RE.exec(p);
    if (m && m[1]) return m[1];
  }

  const fromQuery = (typeof req.query.token === "string" ? req.query.token : "").slice(0, 80);
  return fromQuery || "nope";
}

const portalTokenLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 50,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => `token:${extractToken(req)}`,
  message: { error: "RATE_LIMITED", message: "Too many requests for this consultation link." },
  skip: (req) => isRateLimitDisabled() || isPollRoute(req),
});

/**
 * Dedicated limiter for the waiting-room polling endpoint. The
 * frontend polls every ~8s while the patient waits to be admitted,
 * which the strict portal limiters above can't accommodate. We bin
 * by IP+token at 30 req/min — covers a 2s poll cadence with plenty
 * of headroom for transient retries — so a single hot link still
 * can't be used as an amplifier.
 */
const waitingRoomPollLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = ipKeyGenerator(req.ip ?? "");
    return `poll:${ip}|${extractToken(req)}`;
  },
  message: { error: "RATE_LIMITED", message: "Slowing down waiting-room updates." },
  skip: () => isRateLimitDisabled(),
});

/**
 * OTP-specific limiter — additional layer that bins by IP+token so a
 * patient with a flaky connection can't burn through their hourly
 * token quota in one minute of OTP retries.
 */
const otpLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req: Request) => {
    const ip = ipKeyGenerator(req.ip ?? "");
    return `otp:${ip}|${extractToken(req)}`;
  },
  message: { error: "RATE_LIMITED", message: "Too many OTP requests, please wait a minute." },
  skip: () => isRateLimitDisabled(),
});

const router: Router = Router();

router.use("/public/vc", portalIpLimiter, portalTokenLimiter);

// ── GET /join/:token — pre-consult landing data ────────────────────────────
// Returns just the few non-PHI fields the patient needs to confirm
// they're on the right link. We DO NOT expose phone numbers, MRN,
// allergies, etc — anyone with the URL can see this response.
router.get(
  "/public/vc/join/:token",
  // Task #975 — the join landing page must work even when the
  // upfront payment is still pending, otherwise the patient can never
  // see the fee or reach the "Pay now" CTA. We surface the payment
  // status in the response so the UI knows whether to show the pay
  // button or proceed to triage. All later steps (triage / consent /
  // OTP / waiting-room) keep the default gating.
  requireValidJoinToken({ allowUnpaid: true }),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const [patient] = await db
      .select({
        firstName: patientsTable.firstName,
        lastName: patientsTable.lastName,
        phone: patientsTable.phone,
        email: patientsTable.email,
      })
      .from(patientsTable)
      .where(eq(patientsTable.id, appt.patientId))
      .limit(1);

    const [doctor] = await db
      .select({
        firstName: doctorsTable.firstName,
        lastName: doctorsTable.lastName,
        specialization: doctorsTable.specialization,
      })
      .from(doctorsTable)
      .where(eq(doctorsTable.id, appt.doctorId))
      .limit(1);

    // Branch name + appointment fee — required by the patient
    // confirmation page so the patient sees "where" and "how much"
    // alongside doctor/time. Pulled in one round-trip.
    const apptMeta = await db.execute<{
      fee_charged_amount: string | null;
      branch_name: string | null;
      branch_city: string | null;
    }>(sql`
      SELECT a.fee_charged_amount,
             b.name AS branch_name,
             b.city AS branch_city
        FROM vc_appointments a
        LEFT JOIN auth_branches b ON b.id = a.branch_id
       WHERE a.id = ${appt.id}
       LIMIT 1;
    `);
    const meta = apptMeta.rows[0];
    const feeAmount = meta?.fee_charged_amount ?? null;

    // Mask phone/email so a stolen URL doesn't leak full PII.
    const phoneMasked = patient?.phone
      ? `••• ••• ${patient.phone.slice(-4)}`
      : null;
    const emailMasked = patient?.email
      ? patient.email.replace(/(.).+(@.+)/, "$1•••$2")
      : null;

    res.json({
      appointment: {
        id: appt.id,
        scheduledAt: appt.scheduledAt.toISOString(),
        status: appt.status,
        joinTokenExpiresAt: appt.joinTokenExpiresAt?.toISOString() ?? null,
        joinTokenUsedAt: appt.joinTokenUsedAt?.toISOString() ?? null,
        feeAmount,
        // Task #975 — patient UI uses this to decide between
        // "Start pre-consult check-in" (paid / covered) and
        // "Pay now" (pending / payment_failed).
        paymentStatus: appt.paymentStatus,
      },
      patient: patient
        ? {
            firstName: patient.firstName,
            lastInitial: patient.lastName?.charAt(0) ?? "",
            phoneMasked,
            emailMasked,
          }
        : null,
      doctor: doctor
        ? {
            displayName: `Dr. ${doctor.firstName} ${doctor.lastName}`,
            specialization: doctor.specialization,
          }
        : null,
      branch: meta?.branch_name
        ? { name: meta.branch_name, city: meta.branch_city ?? null }
        : null,
    });
  },
);

// ── POST /triage/:token — submit pre-consult triage form ────────────────────
const symptomSchema = z.object({
  name: z.string().min(1).max(120),
  severity: z.enum(["mild", "moderate", "severe"]).optional(),
  durationDays: z.number().int().min(0).max(3650).optional(),
});

const triageSchema = z.object({
  symptoms: z.array(symptomSchema).max(20).default([]),
  chiefComplaint: z.string().max(2000).optional(),
  durationText: z.string().max(100).optional(),
  allergies: z.array(z.string().max(120)).max(20).optional(),
  currentMedications: z.array(z.string().max(200)).max(30).optional(),
  pastHistory: z.string().max(4000).optional(),
  vitals: z
    .object({
      bpSystolic: z.number().int().min(40).max(260).optional(),
      bpDiastolic: z.number().int().min(20).max(180).optional(),
      heartRate: z.number().int().min(20).max(250).optional(),
      tempCelsius: z.number().min(30).max(45).optional(),
      spo2Pct: z.number().int().min(50).max(100).optional(),
    })
    .optional(),
  // Accepts either an absolute http(s) URL (for future object-storage
  // backends) or the token-scoped relative path returned by the upload
  // endpoint, e.g. `/api/public/vc/triage/<token>/upload/<id>`.
  attachmentUrls: z
    .array(
      z
        .string()
        .max(500)
        .refine(
          (s) =>
            /^https?:\/\//i.test(s) ||
            /^\/api\/public\/vc\/triage\/[A-Za-z0-9_-]{9,80}\/upload\/\d+$/.test(s),
          { message: "must be an http(s) URL or a token-scoped upload path" },
        ),
    )
    .max(5)
    .default([]),
});

router.post(
  "/public/vc/triage/:token",
  requireValidJoinToken(),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const parsed = triageSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });
    }
    const data = parsed.data;

    // Upsert: one triage form per appointment. Patients may revisit the
    // page before entering the waiting room and re-submit; we just
    // overwrite the existing row.
    const existing = await db
      .select({ id: vcTriageFormsTable.id })
      .from(vcTriageFormsTable)
      .where(eq(vcTriageFormsTable.appointmentId, appt.id))
      .limit(1);

    let triageId: number;
    if (existing.length > 0) {
      const row = existing[0]!;
      await db
        .update(vcTriageFormsTable)
        .set({
          symptoms: data.symptoms,
          vitals: data.vitals ?? null,
          chiefComplaint: data.chiefComplaint ?? null,
          durationText: data.durationText ?? null,
          allergies: data.allergies ?? null,
          currentMedications: data.currentMedications ?? null,
          pastHistory: data.pastHistory ?? null,
          attachmentUrls: data.attachmentUrls,
          submittedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(vcTriageFormsTable.id, row.id));
      triageId = row.id;
    } else {
      const inserted = await db
        .insert(vcTriageFormsTable)
        .values({
          orgId: appt.orgId,
          branchId: appt.branchId,
          appointmentId: appt.id,
          patientId: appt.patientId,
          symptoms: data.symptoms,
          vitals: data.vitals ?? null,
          chiefComplaint: data.chiefComplaint ?? null,
          durationText: data.durationText ?? null,
          allergies: data.allergies ?? null,
          currentMedications: data.currentMedications ?? null,
          pastHistory: data.pastHistory ?? null,
          attachmentUrls: data.attachmentUrls,
        })
        .returning({ id: vcTriageFormsTable.id });
      triageId = inserted[0]!.id;
      // Backfill the appointment so the staff side can join through
      // vc_appointments → vc_triage_forms without an extra query.
      await db.execute(sql`
        UPDATE vc_appointments
           SET triage_form_id = ${triageId}, updated_at = NOW()
         WHERE id = ${appt.id};
      `);
    }

    res.json({ ok: true, triageId });
    return;
  },
);

// ── POST /consent/:token — sign telemedicine consent ───────────────────────
const consentSchema = z.object({
  consentType: z.enum(["telemedicine", "recording", "data_sharing"]).default("telemedicine"),
  templateVersion: z.string().min(1).max(20),
  templateBody: z.string().min(1).max(20_000),
  agreed: z.boolean(),
  signatureType: z.enum(["checkbox", "drawn", "typed"]).default("checkbox"),
  // Accepts either a hosted URL (≤500 chars) or a `data:image/...` URL
  // produced by the canvas (~30–500KB). Capped at 2MB so a malicious
  // payload can't blow up the request body.
  signatureImageUrl: z
    .string()
    .max(2_000_000)
    .refine(
      (s) => /^https?:\/\//i.test(s) || /^data:image\/(png|jpe?g|svg\+xml);/i.test(s),
      { message: "must be an http(s) URL or data:image/* URL" },
    )
    .optional(),
  // Typed signatures send the patient's typed full name here. Persisted
  // into `template_body` (audit trail) and the dedicated DB column when
  // the schema gains one. We don't require it for `drawn` (image-only)
  // or `checkbox` (attestation-only) mode.
  signatureText: z.string().min(1).max(200).optional(),
});

router.post(
  "/public/vc/consent/:token",
  requireValidJoinToken(),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const parsed = consentSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });
    }
    const data = parsed.data;
    if (!data.agreed) {
      return res.status(400).json({ error: "CONSENT_NOT_AGREED", message: "You must agree to proceed." });
    }
    // Per-mode signature validation:
    //   - "checkbox"  : agreement attestation only — no signature payload
    //   - "drawn"     : requires `signatureImageUrl` (data: URL or hosted)
    //   - "typed"     : requires `signatureText` (patient's typed name)
    if (data.signatureType === "drawn" && !data.signatureImageUrl) {
      return res
        .status(400)
        .json({ error: "SIGNATURE_REQUIRED", message: "A drawn signature is required." });
    }
    if (data.signatureType === "typed" && !data.signatureText?.trim()) {
      return res
        .status(400)
        .json({ error: "SIGNATURE_REQUIRED", message: "A typed signature is required." });
    }

    // Capture audit trail per HMIS regulatory guidance.
    const ipAddress = (req.ip ?? "").slice(0, 50);
    const userAgent = (req.get("user-agent") ?? "").slice(0, 500);

    // Upsert per (appointment_id, consent_type) — uniqueness is enforced
    // at the index level (vc_consent_appt_type_uq).
    const existing = await db
      .select({ id: vcConsentsTable.id })
      .from(vcConsentsTable)
      .where(
        and(
          eq(vcConsentsTable.appointmentId, appt.id),
          eq(vcConsentsTable.consentType, data.consentType),
        ),
      )
      .limit(1);

    let consentId: number;
    if (existing.length > 0) {
      const row = existing[0]!;
      await db
        .update(vcConsentsTable)
        .set({
          templateVersion: data.templateVersion,
          templateBody: data.templateBody,
          agreed: data.agreed,
          signatureType: data.signatureType,
          signatureImageUrl: data.signatureImageUrl ?? null,
          signedAt: new Date(),
          ipAddress,
          userAgent,
          updatedAt: new Date(),
        })
        .where(eq(vcConsentsTable.id, row.id));
      consentId = row.id;
    } else {
      const inserted = await db
        .insert(vcConsentsTable)
        .values({
          orgId: appt.orgId,
          branchId: appt.branchId,
          appointmentId: appt.id,
          patientId: appt.patientId,
          consentType: data.consentType,
          templateVersion: data.templateVersion,
          templateBody: data.templateBody,
          agreed: data.agreed,
          signatureType: data.signatureType,
          signatureImageUrl: data.signatureImageUrl ?? null,
          ipAddress,
          userAgent,
        })
        .returning({ id: vcConsentsTable.id });
      consentId = inserted[0]!.id;
      if (data.consentType === "telemedicine") {
        await db.execute(sql`
          UPDATE vc_appointments
             SET consent_id = ${consentId}, updated_at = NOW()
           WHERE id = ${appt.id};
        `);
      }
    }

    res.json({ ok: true, consentId });
    return;
  },
);

// ── POST /otp/:token/send & verify ─────────────────────────────────────────
const otpSendSchema = z.object({
  channel: z.enum(["sms", "whatsapp", "email"]).default("sms"),
});

router.post(
  "/public/vc/otp/:token/send",
  otpLimiter,
  requireValidJoinToken(),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const parsed = otpSendSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });
    }
    const channel: OtpChannel = parsed.data.channel;

    const [patient] = await db
      .select({ phone: patientsTable.phone, email: patientsTable.email })
      .from(patientsTable)
      .where(eq(patientsTable.id, appt.patientId))
      .limit(1);

    let destination: string | null = null;
    if (channel === "email") {
      destination = patient?.email ?? null;
      if (!destination) {
        return res
          .status(400)
          .json({ error: "EMAIL_NOT_ON_FILE", message: "No email address on record." });
      }
    } else {
      destination = patient?.phone ?? null;
      if (!destination) {
        return res
          .status(400)
          .json({ error: "PHONE_NOT_ON_FILE", message: "No phone number on record." });
      }
    }

    const result = await sendJoinOtp({
      orgId: appt.orgId,
      branchId: appt.branchId,
      appointmentId: appt.id,
      patientId: appt.patientId,
      channel,
      destination,
    });

    res.json({
      ok: true,
      channel,
      destinationMasked:
        channel === "email"
          ? destination.replace(/(.).+(@.+)/, "$1•••$2")
          : `••• ••• ${destination.slice(-4)}`,
      expiresAt: result.expiresAt.toISOString(),
      // Plaintext code only in dev/test for easier QA. Stripped in prod.
      ...(result.devCode ? { devCode: result.devCode } : {}),
    });
    return;
  },
);

const otpVerifySchema = z.object({
  code: z.string().regex(/^[0-9]{6}$/, "Code must be 6 digits"),
});

router.post(
  "/public/vc/otp/:token/verify",
  otpLimiter,
  requireValidJoinToken(),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const parsed = otpVerifySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });
    }
    const outcome = await verifyJoinOtp(appt.id, parsed.data.code);
    if (!outcome.ok) {
      const status = outcome.code === "OTP_EXPIRED" || outcome.code === "OTP_LOCKED" ? 410 : 400;
      return res
        .status(status)
        .json({ error: outcome.code, remainingAttempts: outcome.remainingAttempts ?? null });
    }
    res.json({ ok: true });
    return;
  },
);

// ── POST /enter-waiting-room/:token — burn token + create wait row ─────────
router.post(
  "/public/vc/enter-waiting-room/:token",
  requireValidJoinToken(),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;

    // Preconditions: OTP must be verified AND a telemed consent must
    // exist with agreed=true. Otherwise the patient could skip those
    // steps by directly POSTing here.
    const otpOk = await isJoinOtpVerified(appt.id);
    if (!otpOk) return res.status(412).json({ error: "OTP_NOT_VERIFIED" });

    const consent = await db
      .select({ id: vcConsentsTable.id, agreed: vcConsentsTable.agreed })
      .from(vcConsentsTable)
      .where(
        and(
          eq(vcConsentsTable.appointmentId, appt.id),
          eq(vcConsentsTable.consentType, "telemedicine"),
        ),
      )
      .limit(1);
    if (consent.length === 0 || !consent[0]!.agreed) {
      return res.status(412).json({ error: "CONSENT_NOT_SIGNED" });
    }

    // Idempotent: if the patient lands here twice (e.g. flaky network)
    // we just return the same waiting-room row.
    const existing = await db
      .select({
        id: vcWaitingRoomTable.id,
        status: vcWaitingRoomTable.status,
        enteredAt: vcWaitingRoomTable.enteredAt,
      })
      .from(vcWaitingRoomTable)
      .where(eq(vcWaitingRoomTable.appointmentId, appt.id))
      .limit(1);

    let waitingRoomId: number;
    let enteredAt: Date;
    let status: string;
    if (existing.length > 0) {
      const row = existing[0]!;
      waitingRoomId = row.id;
      enteredAt = row.enteredAt;
      status = row.status;
    } else {
      const inserted = await db
        .insert(vcWaitingRoomTable)
        .values({
          orgId: appt.orgId,
          branchId: appt.branchId,
          appointmentId: appt.id,
          doctorId: appt.doctorId,
          patientId: appt.patientId,
          status: "waiting",
        })
        .returning({
          id: vcWaitingRoomTable.id,
          enteredAt: vcWaitingRoomTable.enteredAt,
        });
      waitingRoomId = inserted[0]!.id;
      enteredAt = inserted[0]!.enteredAt;
      status = "waiting";
    }

    // Burn the token. Once set, requireValidJoinToken({}) rejects but
    // requireValidJoinToken({allowBurned:true}) (used by the wait
    // poll + feedback endpoints) still lets the patient through.
    if (!appt.joinTokenUsedAt) {
      await db.execute(sql`
        UPDATE vc_appointments
           SET join_token_used_at = NOW(), updated_at = NOW()
         WHERE id = ${appt.id};
      `);
    }

    res.json({
      ok: true,
      waitingRoomId,
      enteredAt: enteredAt.toISOString(),
      status,
    });
    return;
  },
);

// ── GET /waiting-room/:token — poll wait status ────────────────────────────
router.get(
  "/public/vc/waiting-room/:token",
  waitingRoomPollLimiter,
  requireValidJoinToken({ allowBurned: true }),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const [row] = await db
      .select({
        id: vcWaitingRoomTable.id,
        status: vcWaitingRoomTable.status,
        enteredAt: vcWaitingRoomTable.enteredAt,
        admittedAt: vcWaitingRoomTable.admittedAt,
        leftAt: vcWaitingRoomTable.leftAt,
        estimatedWaitMins: vcWaitingRoomTable.estimatedWaitMins,
        queuePosition: vcWaitingRoomTable.queuePosition,
      })
      .from(vcWaitingRoomTable)
      .where(eq(vcWaitingRoomTable.appointmentId, appt.id))
      .limit(1);

    if (!row) {
      return res.status(404).json({ error: "NOT_IN_WAITING_ROOM" });
    }

    // Inline doctor card so the patient can confirm "yes, I'm waiting
    // for the right person" without a separate /join hit (which is
    // burned by this point anyway).
    const [doctor] = await db
      .select({
        firstName: doctorsTable.firstName,
        lastName: doctorsTable.lastName,
        specialization: doctorsTable.specialization,
      })
      .from(doctorsTable)
      .where(eq(doctorsTable.id, appt.doctorId))
      .limit(1);

    // Surface the room id whenever a vc_sessions row exists so the
    // patient can socket-join + emit `patient-join` BEFORE the doctor
    // formally admits them. Without this the patient socket can never
    // bind, the doctor's `admit-patient` has no peer to flip, and the
    // consultation deadlocks in waiting.
    const [sess] = await db
      .select({ roomId: vcSessionsTable.roomId })
      .from(vcSessionsTable)
      .where(eq(vcSessionsTable.appointmentId, appt.id))
      .limit(1);
    const roomId: string | null = sess?.roomId ?? null;

    // Mirrors the doctor's `start` ICE config so both peers use the
    // same TURN/STUN. Per-org rows in `vc_ice_servers` (Task #981)
    // take precedence; the env-configured set is appended as a
    // fallback. Env contract: STUN_URL / TURN_URL / TURN_USERNAME /
    // TURN_CREDENTIAL (legacy `VC_*` accepted).
    const dbServers = await getActiveIceServersForOrg(appt.orgId);
    const stun = (
      process.env.STUN_URL ??
      process.env.VC_STUN_URL ??
      "stun:stun.l.google.com:19302"
    )
      .split(",").map((s) => s.trim()).filter(Boolean);
    const turn = (process.env.TURN_URL ?? process.env.VC_TURN_URL ?? "")
      .split(",").map((s) => s.trim()).filter(Boolean);
    const iceServers: Array<{ urls: string[]; username?: string; credential?: string }> = [
      ...dbServers,
    ];
    if (stun.length) iceServers.push({ urls: stun });
    if (turn.length) {
      const entry: { urls: string[]; username?: string; credential?: string } = { urls: turn };
      const u = process.env.TURN_USERNAME ?? process.env.VC_TURN_USERNAME;
      const c = process.env.TURN_CREDENTIAL ?? process.env.VC_TURN_CREDENTIAL;
      if (u) entry.username = u;
      if (c) entry.credential = c;
      iceServers.push(entry);
    }

    res.json({
      waitingRoom: {
        id: row.id,
        status: row.status,
        enteredAt: row.enteredAt.toISOString(),
        admittedAt: row.admittedAt?.toISOString() ?? null,
        leftAt: row.leftAt?.toISOString() ?? null,
        estimatedWaitMins: row.estimatedWaitMins,
        queuePosition: row.queuePosition,
        roomId,
        iceServers,
        socketPath: "/api/dashboards/ws",
        socketNamespace: "/api/vc/ws",
      },
      appointment: {
        id: appt.id,
        scheduledAt: appt.scheduledAt.toISOString(),
        status: appt.status,
      },
      doctor: doctor
        ? {
            displayName: `Dr. ${doctor.firstName} ${doctor.lastName}`,
            specialization: doctor.specialization,
            // Doctor avatars aren't yet stored in the schema; keep the
            // field on the contract so the UI can render an <img> the
            // moment a future column lands.
            photoUrl: null as string | null,
          }
        : null,
    });
    return;
  },
);

// ── Feedback ────────────────────────────────────────────────────────────────
// Feedback is keyed by `:token` (NOT bare appointment_id) so it sits
// behind the same `requireValidJoinToken` middleware as the rest of
// the public surface — preventing IDOR by appointment-id enumeration.
// `allowBurned: true` lets the same token used for the pre-consult
// flow keep working post-consult; the appointment-status whitelist
// (completed/ended/no_show) ensures it cannot be used to pre-submit
// feedback before the visit actually happened.
const feedbackSchema = z.object({
  doctorRating: z.number().int().min(1).max(5).optional(),
  platformRating: z.number().int().min(1).max(5).optional(),
  npsScore: z.number().int().min(0).max(10).optional(),
  comments: z.string().max(2000).optional(),
  issueTags: z.array(z.string().max(60)).max(10).optional(),
});

const FEEDBACK_STATUSES = ["completed", "ended", "no_show"] as const;

// Shared handlers so the canonical `/feedback/:token` route and the
// spec-compatibility `/feedback/appt/:apptId?token=…` alias can't drift.
async function handleFeedbackGet(req: Request, res: Response): Promise<void> {
  const appt = req.vcPortalAppt!;
  const [doctor] = await db
    .select({
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
    })
    .from(doctorsTable)
    .where(eq(doctorsTable.id, appt.doctorId))
    .limit(1);
  const [existing] = await db
    .select({ id: vcFeedbackTable.id })
    .from(vcFeedbackTable)
    .where(eq(vcFeedbackTable.appointmentId, appt.id))
    .limit(1);
  res.json({
    appointment: {
      id: appt.id,
      scheduledAt: appt.scheduledAt.toISOString(),
      status: appt.status,
    },
    doctor: doctor
      ? { displayName: `Dr. ${doctor.firstName} ${doctor.lastName}` }
      : null,
    alreadySubmitted: !!existing,
  });
}

router.get(
  "/public/vc/feedback/:token",
  requireValidJoinToken({ allowBurned: true, allowedStatuses: FEEDBACK_STATUSES }),
  handleFeedbackGet,
);

// Spec-compatibility alias — staff-app email/SMS feedback links are
// shaped `/vc/feedback/:apptId?token=…`. The middleware now enforces
// that the supplied `?token` actually belongs to `:apptId`, closing
// the IDOR hole the legacy shape would otherwise reopen.
router.get(
  "/public/vc/feedback/appt/:apptId",
  requireValidJoinToken({ allowBurned: true, allowedStatuses: FEEDBACK_STATUSES }),
  handleFeedbackGet,
);

router.post(
  "/public/vc/feedback/:token",
  requireValidJoinToken({ allowBurned: true, allowedStatuses: FEEDBACK_STATUSES }),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const parsed = feedbackSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "VALIDATION", details: parsed.error.flatten() });
    }
    const data = parsed.data;

    const existing = await db
      .select({ id: vcFeedbackTable.id })
      .from(vcFeedbackTable)
      .where(eq(vcFeedbackTable.appointmentId, appt.id))
      .limit(1);

    if (existing.length > 0) {
      const row = existing[0]!;
      await db
        .update(vcFeedbackTable)
        .set({
          doctorRating: data.doctorRating ?? null,
          platformRating: data.platformRating ?? null,
          npsScore: data.npsScore ?? null,
          comments: data.comments ?? null,
          issueTags: data.issueTags ?? [],
          submittedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(vcFeedbackTable.id, row.id));
      return res.json({ ok: true, feedbackId: row.id, updated: true });
    }
    const inserted = await db
      .insert(vcFeedbackTable)
      .values({
        orgId: appt.orgId,
        branchId: appt.branchId,
        appointmentId: appt.id,
        doctorId: appt.doctorId,
        patientId: appt.patientId,
        doctorRating: data.doctorRating ?? null,
        platformRating: data.platformRating ?? null,
        npsScore: data.npsScore ?? null,
        comments: data.comments ?? null,
        issueTags: data.issueTags ?? [],
      })
      .returning({ id: vcFeedbackTable.id });
    res.json({ ok: true, feedbackId: inserted[0]!.id, updated: false });
    return;
  },
);

// ── Triage image upload ────────────────────────────────────────────────────
// Single-image upload used by TriageForm to attach photos of rashes,
// wounds, prescription bottles, etc. The body is the raw image bytes
// (Content-Type: image/jpeg | image/png), capped at 5MB. We persist the
// blob in `vc_portal_uploads` (own table, NOT the staff EHR) and
// return a token-scoped retrieval URL the client pushes into the
// triage form's `attachmentUrls` array.
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const UPLOAD_MIME_BY_HEADER: Record<string, "image/jpeg" | "image/png"> = {
  "image/jpeg": "image/jpeg",
  "image/jpg": "image/jpeg",
  "image/png": "image/png",
};

router.post(
  "/public/vc/triage/:token/upload",
  // Raw body parser scoped to this route so we don't disturb the
  // global JSON parser. `type: "*/*"` lets us accept either
  // `image/jpeg` or `image/png` (we still validate the MIME below).
  express.raw({ type: "*/*", limit: MAX_UPLOAD_BYTES }),
  requireValidJoinToken(),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const mimeIn = (req.get("content-type") ?? "").toLowerCase().split(";")[0]!.trim();
    const mime = UPLOAD_MIME_BY_HEADER[mimeIn];
    if (!mime) {
      return res
        .status(415)
        .json({ error: "UNSUPPORTED_MEDIA_TYPE", message: "Only JPEG or PNG images are accepted." });
    }
    const buf = req.body as Buffer | undefined;
    if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) {
      return res.status(400).json({ error: "EMPTY_UPLOAD" });
    }
    if (buf.length > MAX_UPLOAD_BYTES) {
      return res
        .status(413)
        .json({ error: "PAYLOAD_TOO_LARGE", message: "Maximum file size is 5MB." });
    }
    // Magic-byte sniff so we don't accept a renamed `.exe` as JPEG.
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng =
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (mime === "image/jpeg" && !isJpeg) {
      return res.status(415).json({ error: "INVALID_IMAGE", message: "File is not a valid JPEG." });
    }
    if (mime === "image/png" && !isPng) {
      return res.status(415).json({ error: "INVALID_IMAGE", message: "File is not a valid PNG." });
    }

    // Cap per-appointment to 5 attachments to stop the table from
    // becoming a free file-host for anyone with a valid token.
    const countRows = await db.execute<{ c: string }>(sql`
      SELECT COUNT(*)::text AS c FROM vc_portal_uploads WHERE appointment_id = ${appt.id};
    `);
    if (Number(countRows.rows[0]?.c ?? "0") >= 5) {
      return res
        .status(409)
        .json({ error: "ATTACHMENT_LIMIT", message: "You can attach at most 5 images." });
    }

    const inserted = await db.execute<{ id: number }>(sql`
      INSERT INTO vc_portal_uploads
        (org_id, branch_id, appointment_id, patient_id, mime, byte_size, data)
      VALUES
        (${appt.orgId}, ${appt.branchId}, ${appt.id}, ${appt.patientId},
         ${mime}, ${buf.length}, ${buf})
      RETURNING id;
    `);
    const uploadId = inserted.rows[0]!.id;
    res.json({
      ok: true,
      uploadId,
      mime,
      byteSize: buf.length,
      // Token-scoped URL; reading requires the same join token, so a
      // leaked URL on its own is useless after the token expires.
      url: `/api/public/vc/triage/${appt.joinToken}/upload/${uploadId}`,
    });
    return;
  },
);

router.get(
  "/public/vc/triage/:token/upload/:uploadId",
  requireValidJoinToken({ allowBurned: true }),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    const uploadId = Number(req.params.uploadId);
    if (!Number.isInteger(uploadId) || uploadId <= 0) {
      return res.status(400).json({ error: "INVALID_UPLOAD_ID" });
    }
    const found = await db.execute<{ mime: string; data: Buffer; byte_size: number }>(sql`
      SELECT mime, data, byte_size
        FROM vc_portal_uploads
       WHERE id = ${uploadId} AND appointment_id = ${appt.id}
       LIMIT 1;
    `);
    const row = found.rows[0];
    if (!row) return res.status(404).json({ error: "UPLOAD_NOT_FOUND" });
    res.setHeader("Content-Type", row.mime);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Length", row.byte_size.toString());
    res.end(row.data);
    return;
  },
);

// Task #962 — corporate enrollment + HR portal endpoints. They share
// the same IP / token rate-limiter stack mounted above for `/public/vc`.
import corporatePublicRouter from "./vc/corporate-public";
// ── POST /payment-intent/:token — token-scoped checkout for unpaid VCs ────
//
// Task #975 — the patient lands on `/vc/join/:token`, sees the fee, and
// taps "Pay now". They are NOT authenticated, so they cannot use the
// staff `POST /vc/appointments/:id/payment-intent` route — they prove
// identity via the same one-time join token instead. We therefore
// expose a parallel public endpoint that:
//   1) validates the token (with `allowUnpaid: true` — the gate would
//      otherwise reject the very request needed to get past it),
//   2) refuses to charge appointments that are already paid /
//      covered_by_subscription (defensive — the UI shouldn't even call
//      it, but this protects against a stale tab),
//   3) reuses an in-flight intent if one exists (idempotency), and
//   4) returns publicKeyId + checkoutUrl so the gateway SDK / hosted
//      page can be launched directly from the patient's browser.
//
// All input is implicit (token only) — the appointment's fee, currency,
// branch and patient are all read server-side, so a malicious caller
// cannot tamper with the amount.
router.post(
  "/public/vc/payment-intent/:token",
  requireValidJoinToken({ allowUnpaid: true }),
  async (req: Request, res: Response) => {
    const appt = req.vcPortalAppt!;
    if (
      appt.paymentStatus === "paid" ||
      appt.paymentStatus === "covered_by_subscription"
    ) {
      return res
        .status(409)
        .json({ error: "ALREADY_SETTLED", paymentStatus: appt.paymentStatus });
    }
    // Pull fee + currency authoritatively from the DB (never trust
    // anything the client could have cached).
    const meta = await db.execute<{
      fee_charged_amount: string | null;
      currency: string | null;
    }>(sql`
      SELECT fee_charged_amount, currency
        FROM vc_appointments
       WHERE id = ${appt.id}
       LIMIT 1;
    `);
    const row = meta.rows[0];
    const feeStr = row?.fee_charged_amount;
    const fee = feeStr ? Number(feeStr) : 0;
    if (!fee || fee <= 0) {
      return res.status(409).json({ error: "NO_FEE_CONFIGURED" });
    }
    const currency = row?.currency ?? "INR";
    const minorUnits = Math.round(fee * 100);

    // Idempotent reuse — same logic as the staff route. Hand back the
    // existing intent + stashed checkout fields if the patient
    // double-taps the Pay button or returns to the tab.
    const [existing] = await db
      .select()
      .from(paymentIntentsTable)
      .where(
        and(
          eq(paymentIntentsTable.orgId, appt.orgId),
          eq(paymentIntentsTable.linkedEntityType, "vc_appointment"),
          eq(paymentIntentsTable.linkedEntityId, appt.id),
          inArray(paymentIntentsTable.status, [
            "created",
            "requires_action",
            "processing",
          ]),
          // Skip intents whose gateway order has lapsed, even before the
          // background sweep flips them to `expired`. NULL expiresAt rows
          // (legacy / processing) remain eligible for reuse.
          sql`(${paymentIntentsTable.expiresAt} IS NULL OR ${paymentIntentsTable.expiresAt} > now())`,
        ),
      )
      .orderBy(desc(paymentIntentsTable.id))
      .limit(1);
    if (existing) {
      const m = (existing.metadata ?? {}) as Record<string, unknown>;
      const checkout = (m["_checkout"] ?? {}) as {
        publicKeyId?: string | null;
        checkoutUrl?: string | null;
        extra?: unknown;
      };
      return res.status(200).json({
        intentId: existing.id,
        gateway: existing.gateway,
        gatewayOrderId: existing.gatewayOrderId,
        amount: existing.amount,
        currency: existing.currency,
        publicKeyId: checkout.publicKeyId ?? null,
        checkoutUrl: checkout.checkoutUrl ?? null,
        extra: checkout.extra ?? null,
        reused: true,
      });
    }

    const [patient] = await db
      .select({
        firstName: patientsTable.firstName,
        lastName: patientsTable.lastName,
        email: patientsTable.email,
        phone: patientsTable.phone,
      })
      .from(patientsTable)
      .where(eq(patientsTable.id, appt.patientId))
      .limit(1);

    try {
      const result = await createIntent({
        orgId: appt.orgId,
        branchId: appt.branchId ?? null,
        currency,
        amount: minorUnits,
        linkedEntity: { type: "vc_appointment", id: appt.id },
        patientId: appt.patientId,
        description: `Video consultation #${appt.id}`,
        metadata: {},
        // No `createdBy` — patient flow is unauthenticated.
        patient: patient
          ? {
              id: appt.patientId,
              name:
                [patient.firstName, patient.lastName]
                  .filter(Boolean)
                  .join(" ") || undefined,
              email: patient.email ?? undefined,
              phone: patient.phone ?? undefined,
            }
          : { id: appt.patientId },
      });
      return res.status(201).json({
        intentId: result.intent.id,
        gateway: result.intent.gateway,
        gatewayOrderId: result.intent.gatewayOrderId,
        amount: result.intent.amount,
        currency: result.intent.currency,
        publicKeyId: result.publicKeyId,
        checkoutUrl: result.checkoutUrl,
        extra: result.extra,
      });
    } catch (e) {
      if (e instanceof PaymentsNotConfiguredError) {
        return res.status(409).json({ error: e.code, message: e.message });
      }
      // eslint-disable-next-line no-console
      console.error("[vc-public] payment-intent failed:", e);
      return res.status(500).json({ error: "PAYMENT_INTENT_FAILED" });
    }
  },
);

router.use(corporatePublicRouter);

export default router;
