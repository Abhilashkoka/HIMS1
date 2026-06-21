/**
 * Physiotherapy & Rehab — public patient portal router (Task #1009).
 *
 * Mounted at `/api` BEFORE staff `requireAuth`. Each route is gated by
 * a one-way HMAC token derived from the HEP id, so a leaked URL only
 * exposes that single program (no broader patient surface). The tokens
 * are not rotated automatically — therapists who suspect a leak should
 * supersede the HEP via the staff app, which mints a brand-new token.
 *
 * Endpoints (matching the spec in Phase 6 of the master prompt):
 *   GET  /api/physio/public/hep/:token            — HEP + exercises
 *   POST /api/physio/public/hep/:token/log        — daily compliance + pain
 *   GET  /api/physio/public/appointments/:token   — upcoming session(s)
 *   GET  /api/physio/public/progress/:token       — outcome trends + history
 *
 * Token format: lowercase hex, 32 chars, derived from
 *   HMAC_SHA256(secret, `physio-hep:${hepId}`).slice(0, 32)
 *
 * Public responses redact PHI to the minimum needed for the patient to
 * act on their own program — first name only, no UHID, no doctor IDs.
 */
import { Router, type Request, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import crypto from "crypto";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioHepProgramsTable,
  physioHepExercisesTable,
  physioHepComplianceLogsTable,
  physioCareEpisodesTable,
  physioSessionNotesTable,
  physioOutcomeScoresTable,
  physioAppointmentsTable,
  patientsTable,
} from "@workspace/db";
import { and, asc, desc, eq, gte, lt, sql } from "drizzle-orm";
import { ensurePhysioTables } from "../services/physio/bootstrap";
import { fallbackInProc } from "../services/physio/aiFallback";
import { recordPhysioEvent } from "../services/physio/notificationTypes";
import { queueOrMergeDroppedLogNotice } from "../services/physio/dropped-log-notice-batcher";
import { publicBaseUrl } from "../services/vc/booking-notifications-dispatcher";
import {
  generateOpenSlotsForPhysio,
  isOfferableSlot,
} from "../services/physio/scheduler";
import { getPhysioSettings } from "../services/physio/settings";

const TOKEN_BYTES = 16;
const TOKEN_HEX_LEN = TOKEN_BYTES * 2;

/**
 * Returns the HMAC secret for portal tokens. We deliberately do NOT
 * fall back to a static dev secret — if SESSION_SECRET is unset the
 * api-server has already refused to boot in non-dev (see
 * lib/security.ts), but in dev we still want predictable failure
 * rather than silently signing tokens with a guessable constant.
 */
function getPortalSecret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) {
    throw new Error("PORTAL_SECRET_UNAVAILABLE");
  }
  return s;
}

function hmacHex(hepId: number): string {
  return crypto
    .createHmac("sha256", getPortalSecret())
    .update(`physio-hep:${hepId}`)
    .digest("hex")
    .slice(0, TOKEN_HEX_LEN);
}

/**
 * Returns the full patient-portal token for the given HEP id, in the
 * canonical wire format `<hepId>.<hex32>`. The id is not secret; the
 * HMAC suffix is what gates access. Callers (e.g. the staff portal-
 * link endpoint) hand this string to therapists verbatim — it's the
 * exact value that the parser on the public side expects.
 */
export function signHepToken(hepId: number): string {
  return `${hepId}.${hmacHex(hepId)}`;
}

function isValidHepToken(hepId: number, token: string): boolean {
  const expected = hmacHex(hepId);
  if (expected.length !== token.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(token, "hex"));
  } catch {
    return false;
  }
}

/**
 * Task #1103 — appointment-scoped confirm deep-link.
 *
 * The 24h reminder SMS carries a short, signed URL that takes the
 * patient straight to a one-tap confirm — no HEP token, no scrolling
 * through the portal. The token is `<apptId>.<hex32>` where hex32 is
 * HMAC_SHA256(SESSION_SECRET, `physio-appt-confirm:<apptId>`). It is
 * deliberately scoped to a single appointment and a single action
 * (confirm) so a leaked link can only mark *that* appointment as
 * confirmed — never read PHI or touch other appointments.
 */
function apptConfirmHmacHex(apptId: number): string {
  return crypto
    .createHmac("sha256", getPortalSecret())
    .update(`physio-appt-confirm:${apptId}`)
    .digest("hex")
    .slice(0, TOKEN_HEX_LEN);
}

export function signApptConfirmToken(apptId: number): string {
  return `${apptId}.${apptConfirmHmacHex(apptId)}`;
}

/**
 * Task #1103 — full one-tap confirm deep-link for an appointment.
 *
 * The public router is mounted under `/api`, so the confirm landing
 * route lives at `/api/physio/public/confirm/<token>`. `publicBaseUrl`
 * resolves the same host the rest of the patient portal uses (explicit
 * PUBLIC_BASE_URL → Replit dev domain → ""). Returns null when no
 * public base is configured so the SMS still ships with whatever links
 * we *can* build rather than a broken bare path.
 */
export function buildApptConfirmUrl(apptId: number): string | null {
  const base = publicBaseUrl().replace(/\/+$/, "");
  if (!base) return null;
  return `${base}/api/physio/public/confirm/${signApptConfirmToken(apptId)}`;
}

function isValidApptConfirmToken(apptId: number, token: string): boolean {
  const expected = apptConfirmHmacHex(apptId);
  if (expected.length !== token.length) return false;
  try {
    return crypto.timingSafeEqual(
      Buffer.from(expected, "hex"),
      Buffer.from(token, "hex"),
    );
  } catch {
    return false;
  }
}

function isRateLimitDisabled(): boolean {
  const v = process.env.DISABLE_RATE_LIMIT;
  return v === "1" || v === "true";
}

const portalIpLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: () => isRateLimitDisabled(),
  keyGenerator: (req: Request) => ipKeyGenerator(req.ip ?? "unknown"),
  message: { code: "RATE_LIMITED" },
});

const portalTokenLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 600,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: () => isRateLimitDisabled(),
  keyGenerator: (req: Request) => `tok:${String(req.params?.token ?? "").slice(0, 32)}`,
  message: { code: "RATE_LIMITED" },
});

const router = Router();
router.use("/physio/public", portalIpLimiter, portalTokenLimiter);

/**
 * Token wire format: `<hepId>.<hex32>`. The id is not secret; the
 * HMAC suffix is what gates access. Inlining the id keeps the URL
 * short enough for WhatsApp/SMS and avoids scan-and-guess attacks
 * since each HEP needs its own 128-bit HMAC to be guessed.
 */
function parseTokenParam(raw: string): { hepId: number; token: string } | null {
  const m = new RegExp(`^(\\d+)\\.([0-9a-f]{${TOKEN_HEX_LEN}})$`).exec(raw);
  if (!m) return null;
  const hepId = Number(m[1]);
  if (!Number.isFinite(hepId) || hepId <= 0) return null;
  return { hepId, token: m[2] };
}

async function loadHepByToken(rawToken: string) {
  const parsed = parseTokenParam(rawToken);
  if (!parsed) return null;
  if (!isValidHepToken(parsed.hepId, parsed.token)) return null;
  const [hep] = await db
    .select()
    .from(physioHepProgramsTable)
    .where(eq(physioHepProgramsTable.id, parsed.hepId))
    .limit(1);
  if (!hep) return null;
  if (hep.hepStatus === "cancelled") return null;
  return hep;
}

router.get(
  "/physio/public/hep/:token",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      const exercises = await db
        .select()
        .from(physioHepExercisesTable)
        .where(eq(physioHepExercisesTable.hepId, hep.id))
        .orderBy(
          asc(physioHepExercisesTable.displayOrder),
          asc(physioHepExercisesTable.id),
        );
      const [patient] = await db
        .select({
          id: patientsTable.id,
          firstName: patientsTable.firstName,
        })
        .from(patientsTable)
        .where(eq(patientsTable.id, hep.patientId))
        .limit(1);
      // last 14 days of compliance lets the calendar render two weeks
      const since = new Date();
      since.setDate(since.getDate() - 14);
      const sinceDate = since.toISOString().slice(0, 10);
      const recentLogs = await db
        .select()
        .from(physioHepComplianceLogsTable)
        .where(
          and(
            eq(physioHepComplianceLogsTable.hepId, hep.id),
            gte(physioHepComplianceLogsTable.logDate, sinceDate),
          ),
        )
        .orderBy(desc(physioHepComplianceLogsTable.logDate));
      res.json({
        hep: {
          id: hep.id,
          hepName: hep.hepName,
          hepVersion: hep.hepVersion,
          hepStatus: hep.hepStatus,
          issuedDate: hep.issuedDate,
          validUntil: hep.validUntil,
          overallFrequency: hep.overallFrequency,
          specialInstructions: hep.specialInstructions,
        },
        patient: patient ? { firstName: patient.firstName ?? "" } : null,
        exercises,
        recentLogs,
      });
    } catch (err) {
      req.log?.error?.({ err }, "physio public hep get failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_HEP_FAILED" });
    }
  },
);

const COMPLIANCE = ["done", "partial", "not_done"] as const;
const logBody = z
  .object({
    logDate: z.string().optional(),
    overallCompliance: z.enum(COMPLIANCE),
    exercisesCompleted: z.unknown().optional(),
    painScore: z.number().int().min(0).max(10).optional(),
    patientNotes: z.string().max(2000).optional(),
    // Task #1199 — clients (the offline queue + the live submit
    // path in PatientHepPortal) tag every POST with the HEP version
    // they prepared the body against. When the live programme has
    // moved on (the physio re-published) we reject the row with
    // HEP_VERSION_STALE and queue a one-shot patient email rather
    // than silently dropping their saved update.
    hepVersion: z.number().int().optional(),
  })
  .strict();

router.post(
  "/physio/public/hep/:token/log",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      if (hep.hepStatus !== "active") {
        res.status(409).json({ code: "HEP_NOT_ACTIVE" });
        return;
      }
      const parsed = logBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      // Task #1199 — stale HEP version: the patient's offline queue
      // (or a tab the patient kept open across a re-publish) prepared
      // this row against an older `hepVersion`. Replaying it would
      // post yesterday's exercise IDs against today's programme, so
      // we reject with HEP_VERSION_STALE and queue a one-shot email
      // naming the affected day. Same patient-language phrasing the
      // in-page notice uses (`formatRejectedNotice`) so the patient
      // hears the same story across both surfaces.
      if (
        parsed.data.hepVersion != null &&
        parsed.data.hepVersion !== hep.hepVersion
      ) {
        const logDate =
          parsed.data.logDate ?? new Date().toISOString().slice(0, 10);
        // Task #1229 — collapse multiple stale-HEP rejections from
        // the same patient + HEP into a single queued email naming
        // every affected day. We `await` the helper (rather than
        // fire-and-forget) so a follow-up POST in the same flush
        // sees the row this one wrote and merges into it cleanly
        // instead of racing past it.
        await queueOrMergeDroppedLogNotice({
          orgId: hep.orgId,
          episodeId: hep.episodeId ?? null,
          patientId: hep.patientId,
          hepId: hep.id,
          logDate,
          staleHepVersion: parsed.data.hepVersion,
          currentHepVersion: hep.hepVersion,
        });
        res.status(409).json({
          code: "HEP_VERSION_STALE",
          currentHepVersion: hep.hepVersion,
        });
        return;
      }
      // `exercises_completed` is a JSONB column. Drizzle types it as
      // `unknown`, so we build the value as `unknown` end-to-end and
      // let zod ensure the request body is well-formed before insert.
      const exercisesCompletedJson: unknown =
        parsed.data.exercisesCompleted !== undefined
          ? parsed.data.exercisesCompleted
          : parsed.data.painScore != null
            ? { painScore: parsed.data.painScore }
            : null;
      const [row] = await db
        .insert(physioHepComplianceLogsTable)
        .values({
          hepId: hep.id,
          patientId: hep.patientId,
          logDate: parsed.data.logDate ?? new Date().toISOString().slice(0, 10),
          overallCompliance: parsed.data.overallCompliance,
          exercisesCompleted: exercisesCompletedJson,
          patientNotes: parsed.data.patientNotes ?? null,
          loggedVia: "patient_app",
        })
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio public hep log failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_HEP_LOG_FAILED" });
    }
  },
);

router.get(
  "/physio/public/appointments/:token",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      const today = new Date().toISOString().slice(0, 10);
      const upcoming = await db
        .select({
          id: physioSessionNotesTable.id,
          sessionDate: physioSessionNotesTable.sessionDate,
          sessionTime: physioSessionNotesTable.sessionTime,
          attendanceStatus: physioSessionNotesTable.attendanceStatus,
        })
        .from(physioSessionNotesTable)
        .where(
          and(
            eq(physioSessionNotesTable.episodeId, hep.episodeId),
            gte(physioSessionNotesTable.sessionDate, today),
          ),
        )
        .orderBy(asc(physioSessionNotesTable.sessionDate))
        .limit(5);
      res.json({ appointments: upcoming });
    } catch (err) {
      req.log?.error?.({ err }, "physio public appointments failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_APPT_FAILED" });
    }
  },
);

/**
 * Patient self-service appointments view (Task #1081).
 *
 * Returns the patient's upcoming and recent past physio appointments
 * (resolved via the HEP token → episode → patient_id chain). Past
 * limited to last 12 weeks so the payload stays portal-sized.
 *
 * The `physio_session_notes` GET above is for in-session attendance
 * history; this view exposes the *bookable* appointments table so
 * patients can act on them (confirm or request reschedule).
 */
router.get(
  "/physio/public/my-appointments/:token",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      const today = new Date().toISOString().slice(0, 10);
      const since = new Date();
      since.setDate(since.getDate() - 12 * 7);
      const sinceDate = since.toISOString().slice(0, 10);
      // IMPORTANT: scope by hep.orgId as well as patient_id. Patient
      // records can in theory exist (or be migrated) across orgs with
      // overlapping ids, so a token minted in one org must never read
      // an appointment that lives in a different org's tenant.
      const upcoming = await db
        .select({
          id: physioAppointmentsTable.id,
          appointmentDate: physioAppointmentsTable.appointmentDate,
          startTime: physioAppointmentsTable.startTime,
          endTime: physioAppointmentsTable.endTime,
          appointmentType: physioAppointmentsTable.appointmentType,
          appointmentStatus: physioAppointmentsTable.appointmentStatus,
          patientConfirmedAt: physioAppointmentsTable.patientConfirmedAt,
          rescheduleRequestedAt: physioAppointmentsTable.rescheduleRequestedAt,
          rescheduleRequestReason: physioAppointmentsTable.rescheduleRequestReason,
        })
        .from(physioAppointmentsTable)
        .where(
          and(
            eq(physioAppointmentsTable.orgId, hep.orgId),
            eq(physioAppointmentsTable.patientId, hep.patientId),
            gte(physioAppointmentsTable.appointmentDate, today),
          ),
        )
        .orderBy(
          asc(physioAppointmentsTable.appointmentDate),
          asc(physioAppointmentsTable.startTime),
        )
        .limit(20);
      const past = await db
        .select({
          id: physioAppointmentsTable.id,
          appointmentDate: physioAppointmentsTable.appointmentDate,
          startTime: physioAppointmentsTable.startTime,
          endTime: physioAppointmentsTable.endTime,
          appointmentType: physioAppointmentsTable.appointmentType,
          appointmentStatus: physioAppointmentsTable.appointmentStatus,
          patientConfirmedAt: physioAppointmentsTable.patientConfirmedAt,
          rescheduleRequestedAt: physioAppointmentsTable.rescheduleRequestedAt,
          rescheduleRequestReason: physioAppointmentsTable.rescheduleRequestReason,
        })
        .from(physioAppointmentsTable)
        .where(
          and(
            eq(physioAppointmentsTable.orgId, hep.orgId),
            eq(physioAppointmentsTable.patientId, hep.patientId),
            lt(physioAppointmentsTable.appointmentDate, today),
            gte(physioAppointmentsTable.appointmentDate, sinceDate),
          ),
        )
        .orderBy(
          desc(physioAppointmentsTable.appointmentDate),
          desc(physioAppointmentsTable.startTime),
        )
        .limit(50);
      res.json({
        patient: { firstName: "" },
        upcoming,
        past,
      });
    } catch (err) {
      req.log?.error?.({ err }, "physio public my-appointments failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_MY_APPTS_FAILED" });
    }
  },
);

/**
 * Recompute the no-show risk score for a single appointment using the
 * same in-process predictor the J2 cron uses, so the patient's
 * confirmation feeds back into the score immediately rather than
 * waiting for the next overnight sweep.
 *
 * Stays best-effort — if the recompute throws (DB hiccup, missing
 * stats) we still leave the row's confirmation in place; the next
 * J2 sweep will pick it up.
 */
async function recomputeNoShowRiskForAppointment(
  appointmentId: number,
  patientId: number,
  startTime: string | null,
  patientConfirmed: boolean,
): Promise<number | null> {
  try {
    const stats = await db.execute(sql`
      SELECT
        COUNT(*)                                                   AS total,
        COUNT(*) FILTER (WHERE attendance_status='present')        AS attended,
        COUNT(*) FILTER (WHERE attendance_status='late_cancel'
                          AND session_date >= (CURRENT_DATE - INTERVAL '14 days')) AS late2w,
        COUNT(*) FILTER (WHERE hep_compliance IN ('done','partial')) AS hep_ok,
        MAX(session_number) AS session_number
      FROM physio_session_notes
      WHERE patient_id = ${patientId}
    `);
    const row = ((stats as { rows?: any[] }).rows ?? [])[0] ?? {};
    const total = Number(row.total ?? 0);
    const attended = Number(row.attended ?? 0);
    const hepOk = Number(row.hep_ok ?? 0);
    const ai = fallbackInProc<{ no_show_risk_score: number }>("predictNoShow", {
      attendance_rate: total > 0 ? attended / total : 1,
      hep_compliance_rate: total > 0 ? hepOk / total : 1,
      late_cancels_last_2w: Number(row.late2w ?? 0),
      session_number: Number(row.session_number ?? 0) + 1,
      appointment_hour: parseHour(startTime),
      patient_confirmed: patientConfirmed,
    });
    const score = Math.round(ai.no_show_risk_score);
    await db.execute(sql`
      UPDATE physio_appointments
      SET no_show_risk_score = ${score}, updated_at = NOW()
      WHERE id = ${appointmentId}
    `);
    return score;
  } catch {
    return null;
  }
}

function parseHour(t: string | null): number | undefined {
  if (!t) return undefined;
  const m = /^(\d{1,2}):/.exec(t);
  if (!m) return undefined;
  const h = Number(m[1]);
  return Number.isFinite(h) ? h : undefined;
}

router.post(
  "/physio/public/my-appointments/:token/:apptId/confirm",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      const apptId = Number(req.params.apptId);
      if (!Number.isFinite(apptId) || apptId <= 0) {
        res.status(400).json({ code: "INVALID_APPT_ID" });
        return;
      }
      const [appt] = await db
        .select()
        .from(physioAppointmentsTable)
        .where(
          and(
            eq(physioAppointmentsTable.id, apptId),
            eq(physioAppointmentsTable.orgId, hep.orgId),
            eq(physioAppointmentsTable.patientId, hep.patientId),
          ),
        )
        .limit(1);
      if (!appt) {
        res.status(404).json({ code: "APPT_NOT_FOUND" });
        return;
      }
      if (appt.appointmentStatus !== "scheduled") {
        res.status(409).json({ code: "APPT_NOT_CONFIRMABLE" });
        return;
      }
      const [row] = await db
        .update(physioAppointmentsTable)
        .set({
          patientConfirmedAt: new Date(),
          // A reschedule request superseded by a fresh confirmation
          // should be cleared so the coordinator queue isn't asking
          // them to chase a patient who's already said "I'll be there".
          rescheduleRequestedAt: null,
          rescheduleRequestReason: null,
          updatedAt: new Date(),
        })
        .where(eq(physioAppointmentsTable.id, apptId))
        .returning();
      const newScore = await recomputeNoShowRiskForAppointment(
        apptId,
        hep.patientId,
        appt.startTime,
        true,
      );
      void recordPhysioEvent("physio_appointment_confirmed", {
        orgId: appt.orgId,
        episodeId: appt.episodeId ?? null,
        appointmentId: apptId,
        recipientId: hep.patientId,
        message: `Patient confirmed ${appt.appointmentDate} ${appt.startTime}`,
      });
      res.json({
        appointment: { ...row, noShowRiskScore: newScore ?? row?.noShowRiskScore ?? null },
      });
    } catch (err) {
      req.log?.error?.({ err }, "physio public appt confirm failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_APPT_CONFIRM_FAILED" });
    }
  },
);

/**
 * Task #1103 — one-tap confirm landing page.
 *
 * The 24h reminder SMS (queued by scheduler J7) carries a short signed
 * deep-link (`signApptConfirmToken`) pointing here. Tapping it confirms
 * the appointment with no further interaction and renders a small
 * self-contained HTML page so the patient sees an immediate "you're
 * confirmed" acknowledgement — no SPA load, no auth.
 *
 * GET is intentional: the link must work from the most basic SMS
 * client. The action is idempotent (a second tap, or a link-scanner
 * prefetch, just re-confirms) and the worst a leaked token can do is
 * mark its single appointment as confirmed — which the patient can
 * undo from the portal by requesting a reschedule.
 */
function confirmLandingHtml(opts: {
  heading: string;
  body: string;
  portalUrl?: string | null;
}): string {
  const portalLink = opts.portalUrl
    ? `<p><a href="${escapeHtmlAttr(opts.portalUrl)}">View or manage your appointments</a></p>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<title>${escapeHtmlText(opts.heading)}</title>
<style>
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 0; background: #f6f7f9; color: #1a1a1a; }
  .card { max-width: 30rem; margin: 12vh auto 0; background: #fff; border-radius: 12px; padding: 2rem 1.5rem; box-shadow: 0 1px 4px rgba(0,0,0,.08); text-align: center; }
  h1 { font-size: 1.4rem; margin: .5rem 0 1rem; }
  p { line-height: 1.5; margin: .5rem 0; }
  a { color: #2563eb; }
  .ok { font-size: 3rem; line-height: 1; }
</style>
</head>
<body>
  <div class="card">
    <div class="ok" aria-hidden="true">&#10003;</div>
    <h1>${escapeHtmlText(opts.heading)}</h1>
    <p>${escapeHtmlText(opts.body)}</p>
    ${portalLink}
    <p style="color:#888;font-size:.85rem">— Your physiotherapy team</p>
  </div>
</body>
</html>`;
}

function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlAttr(s: string): string {
  return escapeHtmlText(s).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Task #1103 — build the patient-portal appointments URL.
 *
 * The portal page lives at the frontend route
 * `/physio/portal/appointments/:token` (hims base path is `/`) and is
 * gated by an active-HEP token (`signHepToken`). We can therefore only
 * mint a portal link when the patient has an active HEP for the
 * episode; otherwise we return null and callers omit the secondary CTA
 * (the one-tap confirm link still works on its own). Best-effort — any
 * lookup failure degrades to null rather than blocking the reminder.
 */
export async function buildPortalAppointmentsUrl(
  episodeId: number | null,
  patientId: number,
): Promise<string | null> {
  if (!episodeId) return null;
  try {
    const [hep] = await db
      .select({ id: physioHepProgramsTable.id })
      .from(physioHepProgramsTable)
      .where(
        and(
          eq(physioHepProgramsTable.episodeId, episodeId),
          eq(physioHepProgramsTable.patientId, patientId),
          eq(physioHepProgramsTable.hepStatus, "active"),
        ),
      )
      .orderBy(desc(physioHepProgramsTable.id))
      .limit(1);
    if (!hep) return null;
    const base = publicBaseUrl().replace(/\/+$/, "");
    return `${base}/physio/portal/appointments/${signHepToken(hep.id)}`;
  } catch {
    return null;
  }
}

router.get(
  "/physio/public/confirm/:token",
  async (req: Request, res: Response) => {
    res.type("html");
    try {
      await ensurePhysioTables();
      const parsed = parseTokenParam(String(req.params.token));
      if (!parsed || !isValidApptConfirmToken(parsed.hepId, parsed.token)) {
        // `hepId` here is the appointment id slot of the wire format.
        res
          .status(404)
          .send(
            confirmLandingHtml({
              heading: "Link not recognised",
              body: "This confirmation link is invalid or has expired. Please contact the clinic to confirm your appointment.",
            }),
          );
        return;
      }
      const apptId = parsed.hepId;
      const [appt] = await db
        .select()
        .from(physioAppointmentsTable)
        .where(eq(physioAppointmentsTable.id, apptId))
        .limit(1);
      if (!appt) {
        res.status(404).send(
          confirmLandingHtml({
            heading: "Appointment not found",
            body: "We couldn't find this appointment. Please contact the clinic.",
          }),
        );
        return;
      }

      // Build the portal URL for the secondary CTA when the patient has
      // an active HEP we can mint a portal token for.
      const portalUrl = await buildPortalAppointmentsUrl(
        appt.episodeId ?? null,
        appt.patientId,
      );

      // Already confirmed — idempotent success page (covers a second
      // tap or a link-scanner prefetch).
      if (appt.patientConfirmedAt) {
        res.status(200).send(
          confirmLandingHtml({
            heading: "You're all set",
            body: `Your physiotherapy appointment on ${appt.appointmentDate} at ${appt.startTime} is already confirmed. Thank you!`,
            portalUrl,
          }),
        );
        return;
      }
      if (appt.appointmentStatus !== "scheduled") {
        res.status(409).send(
          confirmLandingHtml({
            heading: "Can't confirm this appointment",
            body: "This appointment can no longer be confirmed online. Please contact the clinic if you have any questions.",
            portalUrl,
          }),
        );
        return;
      }

      await db
        .update(physioAppointmentsTable)
        .set({
          patientConfirmedAt: new Date(),
          // A pending reschedule request is superseded by a fresh
          // confirmation, mirroring the POST confirm route.
          rescheduleRequestedAt: null,
          rescheduleRequestReason: null,
          updatedAt: new Date(),
        })
        .where(eq(physioAppointmentsTable.id, apptId));

      // Feed the confirmation straight back into the no-show score so
      // the coordinator inbox reflects it immediately (best-effort).
      await recomputeNoShowRiskForAppointment(
        apptId,
        appt.patientId,
        appt.startTime,
        true,
      );

      void recordPhysioEvent("physio_appointment_confirmed", {
        orgId: appt.orgId,
        episodeId: appt.episodeId ?? null,
        appointmentId: apptId,
        recipientId: appt.patientId,
        message: `Patient confirmed ${appt.appointmentDate} ${appt.startTime} (one-tap link)`,
      });

      res.status(200).send(
        confirmLandingHtml({
          heading: "You're confirmed!",
          body: `Thanks for confirming your physiotherapy appointment on ${appt.appointmentDate} at ${appt.startTime}. We'll see you then.`,
          portalUrl,
        }),
      );
    } catch (err) {
      req.log?.error?.({ err }, "physio public one-tap confirm failed");
      res.status(500).send(
        confirmLandingHtml({
          heading: "Something went wrong",
          body: "We couldn't confirm your appointment just now. Please try again shortly or contact the clinic.",
        }),
      );
    }
  },
);

const rescheduleBody = z
  .object({
    reason: z.string().max(500).optional(),
  })
  .strict();

router.post(
  "/physio/public/my-appointments/:token/:apptId/reschedule",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      const apptId = Number(req.params.apptId);
      if (!Number.isFinite(apptId) || apptId <= 0) {
        res.status(400).json({ code: "INVALID_APPT_ID" });
        return;
      }
      const parsed = rescheduleBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [appt] = await db
        .select()
        .from(physioAppointmentsTable)
        .where(
          and(
            eq(physioAppointmentsTable.id, apptId),
            eq(physioAppointmentsTable.orgId, hep.orgId),
            eq(physioAppointmentsTable.patientId, hep.patientId),
          ),
        )
        .limit(1);
      if (!appt) {
        res.status(404).json({ code: "APPT_NOT_FOUND" });
        return;
      }
      if (appt.appointmentStatus !== "scheduled") {
        res.status(409).json({ code: "APPT_NOT_RESCHEDULABLE" });
        return;
      }
      const [row] = await db
        .update(physioAppointmentsTable)
        .set({
          rescheduleRequestedAt: new Date(),
          rescheduleRequestReason: parsed.data.reason ?? null,
          // Patient asked to move it; clear any prior confirmation
          // so the row's state is internally consistent.
          patientConfirmedAt: null,
          updatedAt: new Date(),
        })
        .where(eq(physioAppointmentsTable.id, apptId))
        .returning();
      void recordPhysioEvent("physio_reschedule_requested", {
        orgId: appt.orgId,
        episodeId: appt.episodeId ?? null,
        appointmentId: apptId,
        recipientId: hep.patientId,
        message:
          parsed.data.reason
            ? `Patient asked to reschedule ${appt.appointmentDate} ${appt.startTime}: ${parsed.data.reason}`
            : `Patient asked to reschedule ${appt.appointmentDate} ${appt.startTime}`,
      });
      res.json({ appointment: row });
    } catch (err) {
      req.log?.error?.({ err }, "physio public appt reschedule failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_APPT_RESCHEDULE_FAILED" });
    }
  },
);

/**
 * Resolve the physio who should own a self-rebooked slot: the
 * appointment's own physio when set, otherwise the episode's primary
 * physio. Returns null when neither is known — the portal then can't
 * offer slots and falls back to the call-me-back reschedule request.
 */
async function resolveAppointmentPhysioId(
  orgId: number,
  physioId: number | null,
  episodeId: number | null,
): Promise<number | null> {
  if (physioId != null) return physioId;
  if (episodeId == null) return null;
  const [episode] = await db
    .select({ primaryPhysioId: physioCareEpisodesTable.primaryPhysioId })
    .from(physioCareEpisodesTable)
    .where(
      and(
        eq(physioCareEpisodesTable.id, episodeId),
        eq(physioCareEpisodesTable.orgId, orgId),
      ),
    )
    .limit(1);
  return episode?.primaryPhysioId ?? null;
}

function normalizeTime(t: string): string {
  // Accept HH:MM or HH:MM:SS, always store HH:MM:SS.
  return /^\d{2}:\d{2}$/.test(t) ? `${t}:00` : t;
}

/** Thrown inside the rebook transaction when the under-lock re-check
 *  finds the slot was claimed by a concurrent request. Mapped to a
 *  409 SLOT_TAKEN by the caller. */
class SlotTakenError extends Error {}

/** Thrown inside the rebook transaction when the conditional claim of
 *  the source appointment matches no row — i.e. a concurrent request
 *  already rescheduled (cancelled) it. Mapped to 409
 *  APPT_NOT_RESCHEDULABLE by the caller. */
class AlreadyRescheduledError extends Error {}

/**
 * Task #1102 — list the next handful of open slots for the physio
 * tied to a patient's upcoming appointment, so the patient can pick a
 * new time themselves from the portal instead of waiting for a
 * coordinator call-back.
 */
router.get(
  "/physio/public/my-appointments/:token/:apptId/slots",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      const apptId = Number(req.params.apptId);
      if (!Number.isFinite(apptId) || apptId <= 0) {
        res.status(400).json({ code: "INVALID_APPT_ID" });
        return;
      }
      const [appt] = await db
        .select()
        .from(physioAppointmentsTable)
        .where(
          and(
            eq(physioAppointmentsTable.id, apptId),
            eq(physioAppointmentsTable.orgId, hep.orgId),
            eq(physioAppointmentsTable.patientId, hep.patientId),
          ),
        )
        .limit(1);
      if (!appt) {
        res.status(404).json({ code: "APPT_NOT_FOUND" });
        return;
      }
      if (appt.appointmentStatus !== "scheduled") {
        res.status(409).json({ code: "APPT_NOT_RESCHEDULABLE" });
        return;
      }
      const physioId = await resolveAppointmentPhysioId(
        hep.orgId,
        appt.physioId,
        appt.episodeId,
      );
      if (physioId == null) {
        // No physio to search against — the patient can still fall
        // back to the call-me-back reschedule request.
        res.json({ slots: [], physioAvailable: false });
        return;
      }
      const settings = await getPhysioSettings(hep.orgId);
      const slots = await generateOpenSlotsForPhysio(hep.orgId, physioId, {
        count: 10,
        slotMinutes: settings.physioDefaultSessionMinutes || 30,
      });
      res.json({ slots, physioAvailable: true });
    } catch (err) {
      req.log?.error?.({ err }, "physio public appt slots failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_APPT_SLOTS_FAILED" });
    }
  },
);

const rebookBody = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    startTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/),
    endTime: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).optional(),
    reason: z.string().max(500).optional(),
  })
  .strict();

/**
 * Task #1102 — patient self-rebook. The patient picks one of the open
 * slots from the GET above; we cancel the existing appointment
 * (marked rescheduled), create a fresh `scheduled` row already
 * stamped `patient_confirmed_at`, and fire an *informational*
 * coordinator notification (the move already happened — no call-back
 * needed).
 */
router.post(
  "/physio/public/my-appointments/:token/:apptId/rebook",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      const apptId = Number(req.params.apptId);
      if (!Number.isFinite(apptId) || apptId <= 0) {
        res.status(400).json({ code: "INVALID_APPT_ID" });
        return;
      }
      const parsed = rebookBody.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [appt] = await db
        .select()
        .from(physioAppointmentsTable)
        .where(
          and(
            eq(physioAppointmentsTable.id, apptId),
            eq(physioAppointmentsTable.orgId, hep.orgId),
            eq(physioAppointmentsTable.patientId, hep.patientId),
          ),
        )
        .limit(1);
      if (!appt) {
        res.status(404).json({ code: "APPT_NOT_FOUND" });
        return;
      }
      if (appt.appointmentStatus !== "scheduled") {
        res.status(409).json({ code: "APPT_NOT_RESCHEDULABLE" });
        return;
      }
      const physioId = await resolveAppointmentPhysioId(
        hep.orgId,
        appt.physioId,
        appt.episodeId,
      );
      if (physioId == null) {
        res.status(409).json({ code: "NO_PHYSIO_FOR_REBOOK" });
        return;
      }

      const newDate = parsed.data.date;
      const newStart = normalizeTime(parsed.data.startTime);
      const settings = await getPhysioSettings(hep.orgId);
      const slotMinutes = settings.physioDefaultSessionMinutes || 30;
      let newEnd: string;
      if (parsed.data.endTime) {
        newEnd = normalizeTime(parsed.data.endTime);
      } else {
        const [h, m] = newStart.split(":").map(Number);
        const endMins = h * 60 + m + slotMinutes;
        const eh = Math.floor(endMins / 60) % 24;
        const em = endMins % 60;
        const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
        newEnd = `${pad(eh)}:${pad(em)}:00`;
      }

      // Reject slots that are not strictly in the future — the grid
      // never offers same-day slots, so anything <= today is stale.
      const todayStr = new Date();
      todayStr.setHours(0, 0, 0, 0);
      const picked = new Date(`${newDate}T00:00:00`);
      if (Number.isNaN(picked.getTime()) || picked.getTime() <= todayStr.getTime()) {
        res.status(409).json({ code: "SLOT_IN_PAST" });
        return;
      }

      // The chosen slot must be one the server would actually offer.
      // Without this a client could POST any off-hours / Sunday /
      // mis-aligned time and have it accepted. `isOfferableSlot` is the
      // deterministic counterpart of the open-slot generator — it
      // encodes the same working window, Sunday skip, slot-boundary
      // alignment, and booking horizon, but has no `count` cap so a
      // server-offerable slot anywhere in the window validates (the
      // generator clamps to 50 slots and must not be used for this).
      // Booked-slot exclusion is handled separately by the clash query.
      const GRID_MAX_DAYS = 90;
      const offered = isOfferableSlot(newDate, newStart, {
        slotMinutes,
        windowDays: GRID_MAX_DAYS,
      });
      if (!offered) {
        // Distinguish "already booked" (retryable — pick another slot)
        // from "outside what we offer" (off-grid client/state mismatch).
        const taken = await db.execute(sql`
          SELECT 1 FROM physio_appointments
          WHERE org_id = ${hep.orgId}
            AND physio_id = ${physioId}
            AND appointment_date = ${newDate}
            AND start_time = ${newStart}::time
            AND appointment_status = 'scheduled'
          LIMIT 1
        `);
        if (((taken as { rows?: any[] }).rows ?? []).length > 0) {
          res.status(409).json({ code: "SLOT_TAKEN" });
          return;
        }
        res.status(409).json({ code: "SLOT_NOT_OFFERED" });
        return;
      }

      // Claim the slot atomically. Two guards run inside one transaction:
      //   1. A transaction-scoped advisory lock keyed on
      //      (org, physio, date, time) serialises concurrent rebooks for
      //      the *same target slot*, so the under-lock clash re-check is
      //      decisive — two racing requests cannot both claim one slot.
      //   2. The source appointment is cancelled with a *conditional*
      //      update (WHERE id AND status='scheduled'); if it matches no
      //      row, a concurrent request already rescheduled it, so we
      //      abort. This serialises concurrent rebooks of the *same
      //      source appointment* (even to different slots, which take
      //      different advisory locks) so one action can never spawn two
      //      live appointments.
      // Old row is cancelled before the new one is inserted so any
      // mid-transaction failure rolls back both — never two scheduled rows.
      const reschedNote = `Rescheduled by patient to ${newDate} ${newStart}`;
      const lockKey = `physio-slot:${hep.orgId}:${physioId}:${newDate}:${newStart}`;
      let created: typeof physioAppointmentsTable.$inferSelect;
      try {
        created = await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`,
          );
          const clash = await tx.execute(sql`
            SELECT 1 FROM physio_appointments
            WHERE org_id = ${hep.orgId}
              AND physio_id = ${physioId}
              AND appointment_date = ${newDate}
              AND start_time = ${newStart}::time
              AND appointment_status = 'scheduled'
            LIMIT 1
          `);
          if (((clash as { rows?: any[] }).rows ?? []).length > 0) {
            throw new SlotTakenError();
          }
          const claimed = await tx
            .update(physioAppointmentsTable)
            .set({
              appointmentStatus: "cancelled",
              cancellationReason: parsed.data.reason
                ? `${reschedNote} — ${parsed.data.reason}`
                : reschedNote,
              rescheduleRequestedAt: new Date(),
              rescheduleRequestReason: parsed.data.reason ?? null,
              patientConfirmedAt: null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(physioAppointmentsTable.id, apptId),
                eq(physioAppointmentsTable.appointmentStatus, "scheduled"),
              ),
            )
            .returning({ id: physioAppointmentsTable.id });
          if (claimed.length === 0) {
            throw new AlreadyRescheduledError();
          }
          const [row] = await tx
            .insert(physioAppointmentsTable)
            .values({
              orgId: appt.orgId,
              branchId: appt.branchId,
              episodeId: appt.episodeId,
              patientId: appt.patientId,
              physioId,
              appointmentType: appt.appointmentType,
              appointmentDate: newDate,
              startTime: newStart,
              endTime: newEnd,
              durationMinutes: slotMinutes,
              appointmentStatus: "scheduled",
              patientConfirmedAt: new Date(),
            })
            .returning();
          return row;
        });
      } catch (txErr) {
        if (txErr instanceof SlotTakenError) {
          res.status(409).json({ code: "SLOT_TAKEN" });
          return;
        }
        if (txErr instanceof AlreadyRescheduledError) {
          res.status(409).json({ code: "APPT_NOT_RESCHEDULABLE" });
          return;
        }
        throw txErr;
      }

      const newScore = await recomputeNoShowRiskForAppointment(
        created.id,
        hep.patientId,
        created.startTime,
        true,
      );

      void recordPhysioEvent("physio_self_rebooked", {
        orgId: appt.orgId,
        episodeId: appt.episodeId ?? null,
        appointmentId: created.id,
        recipientId: hep.patientId,
        message: `Patient self-rebooked ${appt.appointmentDate} ${appt.startTime} → ${newDate} ${newStart}`,
      });

      res.json({
        appointment: {
          ...created,
          noShowRiskScore: newScore ?? created.noShowRiskScore ?? null,
        },
      });
    } catch (err) {
      req.log?.error?.({ err }, "physio public appt rebook failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_APPT_REBOOK_FAILED" });
    }
  },
);

router.get(
  "/physio/public/progress/:token",
  async (req: Request, res: Response) => {
    try {
      await ensurePhysioTables();
      const hep = await loadHepByToken(String(req.params.token));
      if (!hep) {
        res.status(404).json({ code: "INVALID_HEP_TOKEN" });
        return;
      }
      const [episode] = await db
        .select({
          id: physioCareEpisodesTable.id,
          episodeNumber: physioCareEpisodesTable.episodeNumber,
          startDate: physioCareEpisodesTable.startDate,
          totalSessionsPlanned: physioCareEpisodesTable.totalSessionsPlanned,
          sessionsCompleted: physioCareEpisodesTable.sessionsCompleted,
          sessionsCancelled: physioCareEpisodesTable.sessionsCancelled,
          sessionsNoShow: physioCareEpisodesTable.sessionsNoShow,
        })
        .from(physioCareEpisodesTable)
        .where(eq(physioCareEpisodesTable.id, hep.episodeId))
        .limit(1);
      const outcomes = await db
        .select({
          id: physioOutcomeScoresTable.id,
          scoreName: physioOutcomeScoresTable.scoreName,
          measurementPoint: physioOutcomeScoresTable.measurementPoint,
          scoreDate: physioOutcomeScoresTable.scoreDate,
          rawScore: physioOutcomeScoresTable.rawScore,
          maxScore: physioOutcomeScoresTable.maxScore,
          percentageScore: physioOutcomeScoresTable.percentageScore,
        })
        .from(physioOutcomeScoresTable)
        .where(eq(physioOutcomeScoresTable.episodeId, hep.episodeId))
        .orderBy(asc(physioOutcomeScoresTable.scoreDate));
      const sessions = await db
        .select({
          id: physioSessionNotesTable.id,
          sessionNumber: physioSessionNotesTable.sessionNumber,
          sessionDate: physioSessionNotesTable.sessionDate,
          attendanceStatus: physioSessionNotesTable.attendanceStatus,
        })
        .from(physioSessionNotesTable)
        .where(eq(physioSessionNotesTable.episodeId, hep.episodeId))
        .orderBy(desc(physioSessionNotesTable.sessionDate))
        .limit(50);
      res.json({ episode, outcomes, sessions });
    } catch (err) {
      req.log?.error?.({ err }, "physio public progress failed");
      res.status(500).json({ code: "PHYSIO_PUBLIC_PROGRESS_FAILED" });
    }
  },
);

export default router;
