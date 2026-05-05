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
  patientsTable,
} from "@workspace/db";
import { and, asc, desc, eq, gte } from "drizzle-orm";
import { ensurePhysioTables } from "../services/physio/bootstrap";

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
