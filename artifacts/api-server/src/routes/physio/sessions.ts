/**
 * Physiotherapy & Rehab addon — Session Notes router (Phase 4).
 *
 * Endpoints:
 *   GET    /api/physio/sessions/episode/:episodeId
 *   POST   /api/physio/sessions
 *   GET    /api/physio/sessions/:id
 *   PUT    /api/physio/sessions/:id           — edit while unsigned
 *   POST   /api/physio/sessions/:id/sign      — final sign-off
 *
 * Side-effects:
 *  - On `attendance_status='present'`, increments
 *    physio_care_episodes.sessions_completed.
 *  - On `cancelled` or `late_cancel`, increments sessions_cancelled.
 *  - On `no_show`, increments sessions_no_show.
 *  All counter updates happen in the same transaction as the insert.
 *  Subsequent updates that change `attendance_status` re-balance the
 *  counters atomically.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioSessionNotesTable,
  physioCareEpisodesTable,
  physioTreatmentPlansTable,
  physioAppointmentsTable,
} from "@workspace/db";
import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";
import { getPhysioSettings } from "../../services/physio/settings";
import { recordPhysioEvent } from "../../services/physio/notificationTypes";
import { isNotificationMuted } from "../../services/physio/snoozes";
import { patientsTable } from "@workspace/db";
import {
  applyPackageToSession,
  createBillForSession,
  repriceBillForSession,
  revertPackageForSession,
  voidBillForSession,
  PHYSIO_SESSION_TYPES,
  type SessionForBilling,
} from "../../services/physio/billing";

const router = Router();

/**
 * Recover the underlying postgres `DatabaseError` from a thrown error.
 *
 * Drizzle wraps any failed query in a generic `DrizzleQueryError`
 * ("Failed query: …") and hangs the real node-postgres `DatabaseError`
 * off `.cause` — occasionally nested one level deeper. The pg error is
 * the only place that carries the SQLSTATE `code` (e.g. `22001` value
 * too long, `23503` FK violation, `23502` NOT NULL), the offending
 * `constraint`/`table`, and a human-readable `message`/`detail`.
 *
 * Walk the cause chain and return the first frame that looks like a pg
 * error (has a string `code`). Returns `null` when no pg-style cause is
 * found so callers can degrade gracefully.
 */
function unwrapPgError(err: unknown): {
  code?: string;
  message?: string;
  constraint?: string;
  table?: string;
  detail?: string;
} | null {
  let cur: unknown = err;
  const seen = new Set<unknown>();
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    const e = cur as {
      code?: unknown;
      message?: unknown;
      constraint?: unknown;
      table?: unknown;
      detail?: unknown;
      cause?: unknown;
    };
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
      return {
        code: e.code,
        message: typeof e.message === "string" ? e.message : undefined,
        constraint:
          typeof e.constraint === "string" ? e.constraint : undefined,
        table: typeof e.table === "string" ? e.table : undefined,
        detail: typeof e.detail === "string" ? e.detail : undefined,
      };
    }
    cur = e.cause;
  }
  return null;
}

// `late` (Task #1092) is a derived attendance flag: the patient *did*
// attend, but checked in more than `physioGracePeriodMinutes` after the
// appointment's `start_time`. Counter-wise it behaves like `present` —
// see `counterColumnFor` below — so a late patient still counts toward
// `sessions_completed`. Receptionists explicitly setting it from the
// session-note UI is also accepted; the route otherwise auto-promotes
// `present` → `late` whenever the grace window has been exceeded.
const ATTENDANCE_STATUSES = ["present", "late", "cancelled", "no_show", "late_cancel"] as const;
const HEP_COMPLIANCE = ["done", "partial", "not_done", "no_hep"] as const;
const PROGRESS_STATUSES = ["on_track", "ahead", "behind", "plateau", "deteriorating"] as const;

type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

/** Status values that represent a patient who actually attended. */
const ATTENDED_STATUSES: ReadonlySet<AttendanceStatus> = new Set(["present", "late"]);

/**
 * Parse an `HH:MM[:SS]` time string into seconds-since-midnight. The
 * Postgres `time` columns we read from come back in the same shape so
 * we can compare two of them numerically without having to anchor a
 * date. Returns `null` for missing / malformed input so callers can
 * skip the lateness derivation gracefully.
 */
function timeToSeconds(t: string | null | undefined): number | null {
  if (!t) return null;
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  const mm = Number(m[2]);
  const ss = m[3] ? Number(m[3]) : 0;
  if (!Number.isFinite(h) || !Number.isFinite(mm) || !Number.isFinite(ss)) return null;
  return h * 3600 + mm * 60 + ss;
}

/**
 * Find the appointment a session note is "checking in" for and decide
 * whether the check-in is late per the org's configured grace window.
 *
 * Lookup is intentionally narrow (same org + patient + date, episode
 * if known) so a session logged the day after a missed appointment
 * doesn't accidentally pin lateness onto the wrong row. We prefer
 * appointments that are still `scheduled` and have no `session_note_id`
 * yet so an idempotent re-save updates the *same* appointment instead
 * of jumping to a sibling slot.
 *
 * Returns:
 *   - appointmentId: the matched appointment id (or null when no match)
 *   - lateByMinutes: whole minutes past start_time when the session
 *     time exceeds the grace window; null otherwise (including when the
 *     session was on-time, or when we cannot compute lateness because
 *     start_time / session_time was missing).
 */
async function deriveAppointmentLateness(
  // Drizzle's PgTransaction and NodePgDatabase share the query API
  // surface we use here (`select`, `update`, `where`, etc.). Typing
  // the parameter loosely lets callers pass either without copy-
  // pasting the (long) generic signatures.
  tx: any,
  args: {
    orgId: number;
    episodeId: number | null;
    patientId: number;
    sessionDate: string | null;
    sessionTime: string | null;
    sessionNoteId?: number | null;
  },
): Promise<{
  appointmentId: number | null;
  lateByMinutes: number | null;
  /** Therapist linked to the matched appointment (NULL when the
   *  scheduled slot has none). Returned alongside the appointment id
   *  so the late-arrival notification (Task #1126) doesn't need a
   *  second SELECT to find its recipient. */
  physioId: number | null;
  /** Scheduled `start_time` of the matched appointment (HH:MM[:SS]),
   *  used by the late-arrival notification body so the therapist sees
   *  the original slot that was missed. */
  startTime: string | null;
}> {
  if (!args.sessionDate) {
    return { appointmentId: null, lateByMinutes: null, physioId: null, startTime: null };
  }
  const conds: any[] = [
    eq(physioAppointmentsTable.orgId, args.orgId),
    eq(physioAppointmentsTable.patientId, args.patientId),
    eq(physioAppointmentsTable.appointmentDate, args.sessionDate),
  ];
  if (args.episodeId != null) {
    conds.push(eq(physioAppointmentsTable.episodeId, args.episodeId));
  }
  // Prefer an appointment already linked to this session note (so a
  // PUT re-uses its previous match), then any unlinked appointment,
  // then the closest-by-time scheduled slot.
  const matchOr =
    args.sessionNoteId != null
      ? or(
          eq(physioAppointmentsTable.sessionNoteId, args.sessionNoteId),
          isNull(physioAppointmentsTable.sessionNoteId),
        )
      : isNull(physioAppointmentsTable.sessionNoteId);
  conds.push(matchOr);
  const rows: Array<{
    id: number;
    startTime: string | null;
    sessionNoteId: number | null;
    physioId: number | null;
  }> = await tx
    .select({
      id: physioAppointmentsTable.id,
      startTime: physioAppointmentsTable.startTime,
      sessionNoteId: physioAppointmentsTable.sessionNoteId,
      physioId: physioAppointmentsTable.physioId,
    })
    .from(physioAppointmentsTable)
    .where(and(...conds))
    .orderBy(asc(physioAppointmentsTable.startTime));
  if (rows.length === 0) {
    return { appointmentId: null, lateByMinutes: null, physioId: null, startTime: null };
  }
  // Prefer the row already linked to this session note; otherwise use
  // the earliest scheduled time (which is what the caller almost
  // certainly was checking in for when they only filled in a date).
  const appt =
    rows.find((r) => args.sessionNoteId != null && r.sessionNoteId === args.sessionNoteId) ??
    rows[0]!;
  const startSec = timeToSeconds(appt.startTime);
  const sessionSec = timeToSeconds(args.sessionTime);
  if (startSec == null || sessionSec == null) {
    return {
      appointmentId: appt.id,
      lateByMinutes: null,
      physioId: appt.physioId,
      startTime: appt.startTime,
    };
  }
  const settings = await getPhysioSettings(args.orgId);
  const grace = Math.max(0, settings.physioGracePeriodMinutes);
  const lateBy = Math.floor((sessionSec - startSec) / 60);
  if (lateBy > grace) {
    return {
      appointmentId: appt.id,
      lateByMinutes: lateBy,
      physioId: appt.physioId,
      startTime: appt.startTime,
    };
  }
  return {
    appointmentId: appt.id,
    lateByMinutes: null,
    physioId: appt.physioId,
    startTime: appt.startTime,
  };
}

/**
 * Task #1126 — fire a `physio_late_arrival` event to the assigned
 * therapist (in-app + WhatsApp via the dispatcher) when the
 * auto-promote `present → late` triggers. Gated by
 * `physioLateArrivalNotifyEnabled` so admins can silence the nudge
 * from Physio Settings without changing code.
 *
 * Patient-facing comms infra (the same dispatcher VC uses) reads the
 * `payload` blob to render `Reason: …` after the intro line, so we
 * pack the patient name, scheduled time, and minutes-late into a
 * single human-readable detail. The recipient (`physioId`) falls back
 * to the session note's `physioId` when the appointment doesn't have
 * one — the typical case for a walk-in with a scheduled slot but no
 * named therapist yet.
 *
 * Awaited (not fire-and-forget) so the audit row is persisted before
 * the HTTP response returns — that's what callers/tests expect when
 * they read `physio_notifications_log` right after the 2xx. The whole
 * call is still wrapped in try/catch so a comms outage cannot block a
 * clinical write; the dispatcher itself swallows provider failures
 * after the audit row is recorded with a `failed` status.
 */
async function maybeNotifyLateArrival(args: {
  orgId: number;
  episodeId: number | null;
  appointmentId: number;
  patientId: number;
  physioId: number | null;
  scheduledStartTime: string | null;
  sessionTime: string | null;
  lateByMinutes: number;
}): Promise<void> {
  try {
    const settings = await getPhysioSettings(args.orgId);
    if (!settings.physioLateArrivalNotifyEnabled) return;
    if (args.physioId == null) {
      // No therapist to notify — the appointment doesn't have one
      // yet. Skipping silently keeps the audit log honest (no row
      // claiming we tried to notify "?").
      return;
    }
    // Task #1202 — per-therapist opt-out. The org-level
    // `physioLateArrivalNotifyEnabled` toggle silences this nudge for
    // everyone; this check additionally lets an individual physio
    // mute just `physio_late_arrival` from their personal Notification
    // preferences without forcing the admin to disable it org-wide.
    // Skipping here (before `recordPhysioEvent`) means no audit row is
    // written when the therapist has opted out — matching the
    // semantics of the org-level gate above.
    if (
      await isNotificationMuted({
        orgId: args.orgId,
        physioId: args.physioId,
        notificationType: "physio_late_arrival",
      })
    ) {
      return;
    }
    const [pat] = await db
      .select({
        firstName: patientsTable.firstName,
        lastName: patientsTable.lastName,
      })
      .from(patientsTable)
      .where(eq(patientsTable.id, args.patientId))
      .limit(1);
    const patientName = pat
      ? `${pat.firstName ?? ""} ${pat.lastName ?? ""}`.trim() || `Patient #${args.patientId}`
      : `Patient #${args.patientId}`;
    // Trim seconds off the scheduled time so the therapist sees a
    // clean "09:00" instead of "09:00:00".
    const scheduled =
      args.scheduledStartTime != null
        ? args.scheduledStartTime.slice(0, 5)
        : "the scheduled slot";
    const detail =
      `${patientName} checked in at ${args.sessionTime ?? "now"} ` +
      `for the ${scheduled} slot — ${args.lateByMinutes} minute(s) late.`;
    await recordPhysioEvent("physio_late_arrival", {
      orgId: args.orgId,
      episodeId: args.episodeId,
      appointmentId: args.appointmentId,
      recipientType: "physio",
      recipientId: args.physioId,
      message: detail,
      payload: {
        detail,
        patient_id: args.patientId,
        patient_name: patientName,
        scheduled_time: scheduled,
        check_in_time: args.sessionTime ?? null,
        minutes_late: args.lateByMinutes,
      },
    });
  } catch (e) {
    // Best-effort — never block the session-note write on a comms
    // failure. The dispatcher's own audit log surfaces unsent rows
    // separately for admins to investigate.
    // eslint-disable-next-line no-console
    console.warn("[physio/sessions] late-arrival notify failed", e);
  }
}

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}
function getBranchId(req: any): number | null {
  const b = req.user?.branchId;
  return typeof b === "number" && Number.isFinite(b) ? b : null;
}

async function loadVisibleEpisode(req: any, episodeId: number) {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const conds: any[] = [
    eq(physioCareEpisodesTable.id, episodeId),
    eq(physioCareEpisodesTable.orgId, orgId),
  ];
  const branchClause = branchScopeWhere(physioCareEpisodesTable.branchId, scope);
  if (branchClause) conds.push(branchClause);
  const [row] = await db
    .select({
      id: physioCareEpisodesTable.id,
      orgId: physioCareEpisodesTable.orgId,
      branchId: physioCareEpisodesTable.branchId,
      patientId: physioCareEpisodesTable.patientId,
      sessionsCompleted: physioCareEpisodesTable.sessionsCompleted,
    })
    .from(physioCareEpisodesTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

/** Map an attendance status to the column on physio_care_episodes
 * that should be incremented. `present` increments sessions_completed,
 * etc. Returns null when status doesn't affect any counter (defensive
 * default). */
function counterColumnFor(status: AttendanceStatus): "sessions_completed" | "sessions_cancelled" | "sessions_no_show" | null {
  switch (status) {
    case "present":
    case "late":
      return "sessions_completed";
    case "cancelled":
    case "late_cancel":
      return "sessions_cancelled";
    case "no_show":
      return "sessions_no_show";
    default:
      return null;
  }
}

// ── GET /sessions/episode/:episodeId ─────────────────────────────
router.get(
  "/physio/sessions/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "view"),
  async (req, res) => {
    try {
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" });
        return;
      }
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const rows = await db
        .select()
        .from(physioSessionNotesTable)
        .where(
          and(
            eq(physioSessionNotesTable.episodeId, episodeId),
            eq(physioSessionNotesTable.orgId, ep.orgId),
          ),
        )
        .orderBy(desc(physioSessionNotesTable.sessionDate), desc(physioSessionNotesTable.id));
      res.json({ sessions: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio sessions list failed");
      res.status(500).json({ code: "PHYSIO_SESSIONS_LIST_FAILED" });
    }
  },
);

// ── POST /sessions ───────────────────────────────────────────────
const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    planId: z.number().int().positive().optional(),
    sessionDate: z.string().optional(),
    sessionTime: z.string().max(8).optional(),
    durationMinutes: z.number().int().min(0).max(600).optional(),
    attendanceStatus: z.enum(ATTENDANCE_STATUSES).default("present"),
    cancellationReason: z.string().optional(),
    painScore: z.number().int().min(0).max(10).optional(),
    hepCompliance: z.enum(HEP_COMPLIANCE).optional(),
    subjectiveNotes: z.string().optional(),
    objectiveMeasurements: z.unknown().optional(),
    treatmentsAdministered: z.unknown().optional(),
    responseToTreatment: z.string().optional(),
    adverseReaction: z.boolean().optional(),
    adverseReactionDetail: z.string().optional(),
    assessmentNotes: z.string().optional(),
    progressStatus: z.enum(PROGRESS_STATUSES).optional(),
    planNextSession: z.string().optional(),
    soapSubjective: z.string().optional(),
    soapObjective: z.string().optional(),
    soapAssessment: z.string().optional(),
    soapPlan: z.string().optional(),
    physioId: z.number().int().positive().optional(),
    /** Section 11 — billing rate selector. Defaults to `treatment_session`. */
    sessionType: z.enum(PHYSIO_SESSION_TYPES).optional(),
    /** Section 11 — link this session to a pre-paid package. */
    billingPackageId: z.number().int().positive().optional(),
    /** IPD-specific rate selection (also stored on the row for reporting). */
    ipdSession: z.boolean().optional(),
  })
  .strict();

router.post(
  "/physio/sessions",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "create"),
  async (req, res) => {
    try {
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const ep = await loadVisibleEpisode(req, parsed.data.episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      // Validate planId belongs to the same org + episode and is the
      // active version. Sessions logged against a wrong-episode or
      // cancelled plan would silently break downstream reporting.
      if (parsed.data.planId !== undefined) {
        const [plan] = await db
          .select({
            id: physioTreatmentPlansTable.id,
            episodeId: physioTreatmentPlansTable.episodeId,
            planStatus: physioTreatmentPlansTable.planStatus,
          })
          .from(physioTreatmentPlansTable)
          .where(
            and(
              eq(physioTreatmentPlansTable.id, parsed.data.planId),
              eq(physioTreatmentPlansTable.orgId, ep.orgId),
            ),
          )
          .limit(1);
        if (!plan || plan.episodeId !== ep.id) {
          res.status(400).json({ code: "PLAN_NOT_IN_EPISODE" });
          return;
        }
        if (plan.planStatus !== "active") {
          res.status(409).json({ code: "PLAN_NOT_ACTIVE" });
          return;
        }
      }
      const callerBranch = getBranchId(req);
      const result = await db.transaction(async (tx) => {
        // Compute next session_number per episode.
        const r = await tx.execute<{ n: string }>(sql`
          SELECT COUNT(*)::text AS n FROM physio_session_notes
           WHERE org_id = ${ep.orgId} AND episode_id = ${ep.id}
        `);
        const sessionNumber = Number(r.rows?.[0]?.n ?? 0) + 1;
        const [inserted] = await tx
          .insert(physioSessionNotesTable)
          .values({
            orgId: ep.orgId,
            branchId: ep.branchId ?? callerBranch ?? null,
            episodeId: ep.id,
            patientId: ep.patientId,
            physioId: parsed.data.physioId ?? req.user?.userId ?? null,
            planId: parsed.data.planId,
            sessionNumber,
            sessionDate: parsed.data.sessionDate ?? new Date().toISOString().slice(0, 10),
            sessionTime: parsed.data.sessionTime,
            durationMinutes: parsed.data.durationMinutes,
            attendanceStatus: parsed.data.attendanceStatus,
            cancellationReason: parsed.data.cancellationReason,
            painScore: parsed.data.painScore,
            hepCompliance: parsed.data.hepCompliance,
            subjectiveNotes: parsed.data.subjectiveNotes,
            objectiveMeasurements: parsed.data.objectiveMeasurements as any,
            treatmentsAdministered: parsed.data.treatmentsAdministered as any,
            responseToTreatment: parsed.data.responseToTreatment,
            adverseReaction: parsed.data.adverseReaction ?? false,
            adverseReactionDetail: parsed.data.adverseReactionDetail,
            assessmentNotes: parsed.data.assessmentNotes,
            progressStatus: parsed.data.progressStatus,
            planNextSession: parsed.data.planNextSession,
            soapSubjective: parsed.data.soapSubjective,
            soapObjective: parsed.data.soapObjective,
            soapAssessment: parsed.data.soapAssessment,
            soapPlan: parsed.data.soapPlan,
            sessionType: parsed.data.sessionType,
            billingPackageId: parsed.data.billingPackageId,
            ipdSession: parsed.data.ipdSession ?? false,
          } as any)
          .returning();
        // Task #1092: if the patient was marked present (the default
        // for a real check-in) and the session time exceeds the
        // configured grace window relative to the matching scheduled
        // appointment, auto-promote the row to `late` and pin the
        // derived `late_by_minutes` onto the appointment so the
        // schedule UI reflects it without joining session notes. We
        // skip if the caller explicitly chose any non-attended status
        // (cancelled / no_show / late_cancel) since those already tell
        // their own story.
        let finalStatus: AttendanceStatus = parsed.data.attendanceStatus;
        // Captured outside the auto-promote `if` so the post-commit
        // late-arrival notify (Task #1126) can fire on the data we
        // already loaded inside the transaction without re-querying.
        let lateNotify: {
          appointmentId: number;
          physioId: number | null;
          startTime: string | null;
          lateByMinutes: number;
        } | null = null;
        if (ATTENDED_STATUSES.has(finalStatus)) {
          const { appointmentId, lateByMinutes, physioId, startTime } =
            await deriveAppointmentLateness(tx, {
              orgId: ep.orgId,
              episodeId: ep.id,
              patientId: ep.patientId,
              sessionDate: (inserted as any).sessionDate ?? null,
              sessionTime: (inserted as any).sessionTime ?? null,
              sessionNoteId: (inserted as any).id,
            });
          if (appointmentId != null) {
            // Always link the appointment to the new session note and
            // refresh `late_by_minutes` (NULL if on-time) so the value
            // is authoritative regardless of past state.
            await tx
              .update(physioAppointmentsTable)
              .set({
                sessionNoteId: (inserted as any).id,
                lateByMinutes: lateByMinutes,
                updatedAt: new Date(),
              } as any)
              .where(
                and(
                  eq(physioAppointmentsTable.id, appointmentId),
                  eq(physioAppointmentsTable.orgId, ep.orgId),
                ),
              );
            if (lateByMinutes != null && finalStatus === "present") {
              await tx
                .update(physioSessionNotesTable)
                .set({ attendanceStatus: "late" } as any)
                .where(eq(physioSessionNotesTable.id, (inserted as any).id));
              (inserted as any).attendanceStatus = "late";
              finalStatus = "late";
              // Therapist falls back to the session note's physioId
              // when the appointment row has none (walk-in into a
              // scheduled slot that was created without a named
              // therapist).
              lateNotify = {
                appointmentId,
                physioId: physioId ?? ((inserted as any).physioId ?? null),
                startTime,
                lateByMinutes,
              };
            }
          }
        }
        // Bump the episode counter atomically with the insert.
        const col = counterColumnFor(finalStatus);
        if (col) {
          await tx.execute(sql`
            UPDATE physio_care_episodes
               SET ${sql.raw(col)} = ${sql.raw(col)} + 1,
                   updated_at = NOW()
             WHERE id = ${ep.id} AND org_id = ${ep.orgId}
          `);
        }
        return { inserted, lateNotify };
      });
      // Fire the late-arrival nudge AFTER the transaction commits so
      // a rolled-back create can never leave a ghost notification row
      // pointing at a non-existent appointment / session.
      if (result.lateNotify) {
        await maybeNotifyLateArrival({
          orgId: ep.orgId,
          episodeId: ep.id,
          appointmentId: result.lateNotify.appointmentId,
          patientId: ep.patientId,
          physioId: result.lateNotify.physioId,
          scheduledStartTime: result.lateNotify.startTime,
          sessionTime: (result.inserted as any).sessionTime ?? null,
          lateByMinutes: result.lateNotify.lateByMinutes,
        });
      }
      res.status(201).json(result.inserted);
    } catch (err) {
      req.log?.error?.({ err }, "physio session create failed");
      res.status(500).json({ code: "PHYSIO_SESSION_CREATE_FAILED" });
    }
  },
);

// ── GET /sessions/:id ────────────────────────────────────────────
router.get(
  "/physio/sessions/:id",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [row] = await db
        .select()
        .from(physioSessionNotesTable)
        .where(
          and(
            eq(physioSessionNotesTable.id, id),
            eq(physioSessionNotesTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio session get failed");
      res.status(500).json({ code: "PHYSIO_SESSION_GET_FAILED" });
    }
  },
);

// ── PUT /sessions/:id ────────────────────────────────────────────
// `billingPackageId` is additionally made `nullable` here (the create
// schema only accepts a positive id) so an operator can *unlink* a
// signed session from its package by sending `null`, which triggers
// the Task #1072 package-revert reversal path.
const updateBody = createBody.partial().extend({
  billingPackageId: z.number().int().positive().nullable().optional(),
});

router.put(
  "/physio/sessions/:id",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "edit"),
  async (req, res) => {
    try {
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const result = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select({
            id: physioSessionNotesTable.id,
            episodeId: physioSessionNotesTable.episodeId,
            patientId: physioSessionNotesTable.patientId,
            branchId: physioSessionNotesTable.branchId,
            sessionDate: physioSessionNotesTable.sessionDate,
            sessionTime: physioSessionNotesTable.sessionTime,
            durationMinutes: physioSessionNotesTable.durationMinutes,
            attendanceStatus: physioSessionNotesTable.attendanceStatus,
            sessionType: physioSessionNotesTable.sessionType,
            ipdSession: physioSessionNotesTable.ipdSession,
            billingItemId: physioSessionNotesTable.billingItemId,
            billingPackageId: physioSessionNotesTable.billingPackageId,
            signedAt: physioSessionNotesTable.signedAt,
          })
          .from(physioSessionNotesTable)
          .where(
            and(
              eq(physioSessionNotesTable.id, id),
              eq(physioSessionNotesTable.orgId, orgId),
            ),
          )
          .limit(1);
        if (!existing) {
          throw Object.assign(new Error("not found"), { status: 404, code: "NOT_FOUND" });
        }
        const isSigned = !!existing.signedAt;
        // Task #1072 — a signed session note is otherwise immutable, but
        // we now allow a *narrow* set of billing-affecting amendments so
        // the matching bill / package counter can be reversed instead of
        // leaving operators to do it by hand. Any edit touching clinical
        // content is still rejected with SESSION_LOCKED. The allowed keys
        // are: cancelling attendance, amending duration (re-price), and
        // unlinking the package (billingPackageId → null).
        if (isSigned) {
          const ALLOWED_ON_SIGNED = new Set<string>([
            "attendanceStatus",
            "cancellationReason",
            "durationMinutes",
            "billingPackageId",
          ]);
          const disallowed = Object.keys(parsed.data).filter(
            (k) => !ALLOWED_ON_SIGNED.has(k),
          );
          if (disallowed.length > 0) {
            throw Object.assign(new Error("locked"), { status: 409, code: "SESSION_LOCKED" });
          }
        }
        const ep = await loadVisibleEpisode(req, existing.episodeId);
        if (!ep) {
          throw Object.assign(new Error("not found"), { status: 404, code: "NOT_FOUND" });
        }
        const patch: Record<string, unknown> = { updatedAt: new Date() };
        const fields: Array<keyof typeof parsed.data> = [
          "planId", "sessionDate", "sessionTime", "durationMinutes",
          "attendanceStatus", "cancellationReason", "painScore",
          "hepCompliance", "subjectiveNotes", "objectiveMeasurements",
          "treatmentsAdministered", "responseToTreatment", "adverseReaction",
          "adverseReactionDetail", "assessmentNotes", "progressStatus",
          "planNextSession", "soapSubjective", "soapObjective",
          "soapAssessment", "soapPlan",
          "sessionType", "billingPackageId", "ipdSession",
        ];
        for (const k of fields) {
          if (parsed.data[k] !== undefined) patch[k as string] = parsed.data[k] as any;
        }
        // Task #1092: when the caller marks the patient as attended
        // (or amends the session date/time), re-evaluate lateness
        // against the matching scheduled appointment so an edit that
        // moves the check-in inside/outside the grace window stays
        // consistent with the appointment's `late_by_minutes` flag.
        const effectiveStatus: AttendanceStatus =
          (parsed.data.attendanceStatus ?? (existing.attendanceStatus as AttendanceStatus));
        const effectiveDate = (patch.sessionDate as string | undefined) ?? existing.sessionDate ?? null;
        const effectiveTime = (patch.sessionTime as string | undefined) ?? existing.sessionTime ?? null;
        const lateRecomputeRelevant =
          parsed.data.attendanceStatus !== undefined ||
          parsed.data.sessionDate !== undefined ||
          parsed.data.sessionTime !== undefined;
        let finalStatus: AttendanceStatus = effectiveStatus;
        // Capture the inputs the post-commit late-arrival notify
        // (Task #1126) needs so we can fire it without a second SELECT.
        // Only set when this PUT actually flips status `present` →
        // `late`; pure no-op edits and `late` → `present` corrections
        // must NOT re-notify.
        let lateNotify: {
          appointmentId: number;
          physioId: number | null;
          startTime: string | null;
          lateByMinutes: number;
        } | null = null;
        if (lateRecomputeRelevant && ATTENDED_STATUSES.has(effectiveStatus)) {
          const { appointmentId, lateByMinutes, physioId, startTime } =
            await deriveAppointmentLateness(tx, {
              orgId: ep.orgId,
              episodeId: ep.id,
              patientId: ep.patientId,
              sessionDate: effectiveDate,
              sessionTime: effectiveTime,
              sessionNoteId: existing.id,
            });
          if (appointmentId != null) {
            await tx
              .update(physioAppointmentsTable)
              .set({
                sessionNoteId: existing.id,
                lateByMinutes: lateByMinutes,
                updatedAt: new Date(),
              } as any)
              .where(
                and(
                  eq(physioAppointmentsTable.id, appointmentId),
                  eq(physioAppointmentsTable.orgId, ep.orgId),
                ),
              );
            // Auto-promote `present` → `late` when lateness is
            // detected; conversely, drop `late` back to `present` if
            // the edit pulled the time inside the grace window. Other
            // attendance values (cancelled, no_show, late_cancel) are
            // left untouched — those are caller intent, not derived.
            if (lateByMinutes != null && effectiveStatus === "present") {
              patch.attendanceStatus = "late";
              finalStatus = "late";
              // Only notify when this PUT actually flipped the row
              // into `late`. The pre-existing-late case is excluded by
              // the `effectiveStatus === "present"` guard above, so
              // therapists never get duplicate nudges from a re-save.
              lateNotify = {
                appointmentId,
                physioId,
                startTime,
                lateByMinutes,
              };
            } else if (lateByMinutes == null && effectiveStatus === "late") {
              patch.attendanceStatus = "present";
              finalStatus = "present";
            }
          } else if (effectiveStatus === "late" && parsed.data.attendanceStatus === undefined) {
            // No matching appointment any more (e.g. date moved); keep
            // the explicit `late` if the caller set it but otherwise
            // don't introduce drift.
          }
        }
        // If attendance changed, swap counters atomically.
        if (finalStatus !== existing.attendanceStatus) {
          const oldCol = counterColumnFor(existing.attendanceStatus as AttendanceStatus);
          const newCol = counterColumnFor(finalStatus);
          if (oldCol && oldCol !== newCol) {
            await tx.execute(sql`
              UPDATE physio_care_episodes
                 SET ${sql.raw(oldCol)} = GREATEST(${sql.raw(oldCol)} - 1, 0),
                     updated_at = NOW()
               WHERE id = ${ep.id} AND org_id = ${ep.orgId}
            `);
          }
          if (newCol && newCol !== oldCol) {
            await tx.execute(sql`
              UPDATE physio_care_episodes
                 SET ${sql.raw(newCol)} = ${sql.raw(newCol)} + 1,
                     updated_at = NOW()
               WHERE id = ${ep.id} AND org_id = ${ep.orgId}
            `);
          }
        }
        // Task #1072 — reverse the sign-off billing side-effects when a
        // signed session is cancelled, unlinked from a package, or has
        // its duration amended. Runs inside the same tx so the bill /
        // package row and the session edit commit (or roll back)
        // together. `billingEmit` carries the deferred billing.cancelled
        // event so it fires only after the tx commits.
        let billing: Record<string, unknown> | undefined;
        let billingEmit: (() => void) | undefined;
        if (isSigned) {
          const wasAttended = ATTENDED_STATUSES.has(
            existing.attendanceStatus as AttendanceStatus,
          );
          const nowCancelled =
            parsed.data.attendanceStatus !== undefined &&
            !ATTENDED_STATUSES.has(finalStatus);
          const unlinkPackage =
            parsed.data.billingPackageId === null && existing.billingPackageId != null;
          const durationChanged =
            parsed.data.durationMinutes !== undefined &&
            parsed.data.durationMinutes !== existing.durationMinutes;

          if ((nowCancelled && wasAttended) || unlinkPackage) {
            if (existing.billingPackageId != null) {
              // Package-covered session: return the slot to the package
              // and drop the session's billing linkage. No patient_bills
              // row is touched — the package's purchase bill covers many
              // sessions.
              const reverted = await revertPackageForSession(
                existing.billingPackageId,
                orgId,
                existing.patientId,
                tx,
              );
              patch.billingPackageId = null;
              patch.billingItemId = null;
              billing = {
                reversed: "package",
                packageId: existing.billingPackageId,
                packageReopened: reverted?.reopened ?? false,
                sessionsUsed: reverted?.sessionsUsed ?? null,
              };
            } else if (existing.billingItemId != null) {
              // Per-session bill: void/refund via the shared cancellation
              // path. billing_item_id keeps pointing at the now-cancelled
              // bill for audit.
              const voided = await voidBillForSession(
                existing.billingItemId,
                orgId,
                existing.patientId,
                {
                  reason:
                    (parsed.data.cancellationReason as string | undefined) ??
                    "Physiotherapy session cancelled after sign-off",
                  cancelledBy: req.user?.userId ?? null,
                },
                tx,
              );
              billingEmit = voided?.emitDeferredEvent;
              billing = {
                reversed: "bill",
                billId: existing.billingItemId,
                alreadyCancelled: voided?.alreadyCancelled ?? false,
              };
            }
          } else if (
            durationChanged &&
            existing.billingItemId != null &&
            existing.billingPackageId == null &&
            wasAttended
          ) {
            // Duration amended on a still-attended per-session bill —
            // re-price it in place. Throws BILL_ALREADY_PAID / BILL_LOCKED
            // (→ 409) when money has been collected, rolling back the
            // whole amend so the operator is warned instead of silently
            // diverging the bill from the note.
            const settings = await getPhysioSettings(orgId);
            const repriced = await repriceBillForSession(
              {
                id: existing.id,
                orgId,
                branchId: existing.branchId,
                patientId: existing.patientId,
                physioId: null,
                sessionType: existing.sessionType as SessionForBilling["sessionType"],
                durationMinutes:
                  parsed.data.durationMinutes ?? existing.durationMinutes,
                ipdSession: !!existing.ipdSession,
              },
              existing.billingItemId,
              settings,
              tx,
            );
            billing = {
              repriced: true,
              billId: repriced.billId,
              netAmount: repriced.netAmount,
              quantity: repriced.quantity,
            };
          }
        }
        const [row] = await tx
          .update(physioSessionNotesTable)
          .set(patch as any)
          .where(
            and(
              eq(physioSessionNotesTable.id, id),
              eq(physioSessionNotesTable.orgId, orgId),
            ),
          )
          .returning();
        return { row, lateNotify, ep, billing, billingEmit };
      });
      // Tx committed — safe to fire the deferred billing.cancelled event.
      result.billingEmit?.();
      // Post-commit late-arrival notify (Task #1126). Mirrors the POST
      // path: fire only after the transaction commits so a rolled-back
      // edit can never produce a stranded notification row.
      if (result.lateNotify) {
        await maybeNotifyLateArrival({
          orgId: result.ep.orgId,
          episodeId: result.ep.id,
          appointmentId: result.lateNotify.appointmentId,
          patientId: result.ep.patientId,
          physioId:
            result.lateNotify.physioId ??
            ((result.row as any)?.physioId ?? null),
          scheduledStartTime: result.lateNotify.startTime,
          sessionTime: (result.row as any)?.sessionTime ?? null,
          lateByMinutes: result.lateNotify.lateByMinutes,
        });
      }
      res.json(
        result.billing
          ? { ...(result.row as Record<string, unknown>), billing: result.billing }
          : result.row,
      );
    } catch (err: any) {
      const status = err?.status ?? 500;
      const code = err?.code ?? "PHYSIO_SESSION_UPDATE_FAILED";
      if (status >= 500) req.log?.error?.({ err }, "physio session update failed");
      res.status(status).json({ code, ...(err?.message ? { message: err.message } : {}) });
    }
  },
);

// ── POST /sessions/:id/sign ──────────────────────────────────────
router.post(
  "/physio/sessions/:id/sign",
  requireAuth,
  requireRbac("physio", "physio_sessions", null, "edit"),
  async (req, res) => {
    try {
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }

      // Episode visibility check is a read against tables not touched
      // by sign-off, so we can do it before the transaction. Inside
      // the tx we only need the row-locked session note.
      // The locked SELECT below also returns episodeId for the route
      // response shape, but visibility (branch isolation) is enforced
      // here so we never even open a transaction for a session the
      // caller can't see.
      const [pre] = await db
        .select({
          id: physioSessionNotesTable.id,
          episodeId: physioSessionNotesTable.episodeId,
        })
        .from(physioSessionNotesTable)
        .where(
          and(
            eq(physioSessionNotesTable.id, id),
            eq(physioSessionNotesTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!pre) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, pre.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }

      // Sign-off + auto-bill must be ATOMIC under concurrent
      // requests. We open a single transaction that:
      //   1. SELECT … FOR UPDATE the session row (PG row lock so a
      //      sibling sign request blocks until we commit/rollback).
      //   2. Re-validates state (signed_at IS NULL,
      //      billing_item_id IS NULL, narrative content present).
      //   3. Creates the bill / consumes the package using the same
      //      tx so the bill row, billing_item_id stamp, and
      //      signed_at timestamp commit together — or all roll back
      //      if any step fails. This eliminates the race where two
      //      concurrent signs could each insert a duplicate
      //      patient_bills row.
      type BillingResult = {
        billId?: number | null;
        netAmount?: number;
        rateKey?: string;
        unitRate?: number;
        quantity?: number;
        packageId?: number;
        sessionsRemaining?: number;
        skipped?: "already_billed" | "non_present_attendance";
      };
      // The transaction returns both the response payload AND any
      // deferred-event emitter the bill helper produced. Emitting
      // inside the tx would risk a ghost `bill.created` event if the
      // tx later rolled back, so the helper hands the emit closure
      // back to us; we fire it after `db.transaction` resolves
      // (i.e. after commit).
      const { row, billing: billingResult, emitBillEvent } = await db.transaction(async (tx) => {
        const lockedRes = await tx.execute<{
          id: number;
          patient_id: number;
          physio_id: number | null;
          branch_id: number | null;
          attendance_status: string;
          signed_at: Date | null;
          soap_subjective: string | null;
          soap_objective: string | null;
          soap_assessment: string | null;
          soap_plan: string | null;
          subjective_notes: string | null;
          session_type: string | null;
          billing_item_id: number | null;
          billing_package_id: number | null;
          ipd_session: boolean | null;
          duration_minutes: number | null;
        }>(sql`
          SELECT id, patient_id, physio_id, branch_id, attendance_status, signed_at,
                 soap_subjective, soap_objective, soap_assessment, soap_plan,
                 subjective_notes, session_type, billing_item_id, billing_package_id,
                 ipd_session, duration_minutes
            FROM physio_session_notes
           WHERE id = ${id} AND org_id = ${orgId}
           FOR UPDATE
        `);
        const locked = (lockedRes as unknown as { rows: any[] }).rows[0];
        if (!locked) {
          throw Object.assign(new Error("not found"), { status: 404, code: "NOT_FOUND" });
        }
        if (locked.signed_at) {
          // Either pre-existing signature OR a concurrent sign that
          // committed while we waited on the row lock — same answer.
          throw Object.assign(new Error("already signed"), { status: 409, code: "ALREADY_SIGNED" });
        }
        if (locked.attendance_status === "present") {
          const hasContent = !!(
            locked.soap_subjective || locked.soap_objective ||
            locked.soap_assessment || locked.soap_plan ||
            locked.subjective_notes
          );
          if (!hasContent) {
            throw Object.assign(new Error("session incomplete"), {
              status: 422,
              code: "SESSION_INCOMPLETE",
              message: "SOAP or subjective notes required",
            });
          }
        }

        let billing: BillingResult = {};
        let deferredEmit: (() => void) | undefined;
        if (locked.billing_item_id != null) {
          billing = { skipped: "already_billed", billId: locked.billing_item_id };
        } else if (locked.attendance_status !== "present") {
          billing = { skipped: "non_present_attendance" };
        } else {
          const sessionForBilling: SessionForBilling = {
            id: locked.id,
            orgId,
            branchId: locked.branch_id ?? ep.branchId ?? null,
            patientId: locked.patient_id,
            physioId: locked.physio_id,
            sessionType: locked.session_type as SessionForBilling["sessionType"],
            durationMinutes: locked.duration_minutes,
            ipdSession: !!locked.ipd_session,
          };
          if (locked.billing_package_id != null) {
            // Package path reuses the package's purchase invoice id;
            // no new patient_bills row is created so no domain
            // event needs to fire from this branch.
            const applied = await applyPackageToSession(
              sessionForBilling,
              locked.billing_package_id,
              tx,
            );
            billing = {
              packageId: applied.packageId,
              billId: applied.billId,
              sessionsRemaining: applied.sessionsRemaining,
            };
          } else {
            const settings = await getPhysioSettings(orgId);
            const created = await createBillForSession(
              sessionForBilling,
              settings,
              req.user?.userId ?? null,
              tx,
            );
            billing = {
              billId: created.billId,
              netAmount: created.netAmount,
              rateKey: created.rateKey,
              unitRate: created.unitRate,
              quantity: created.quantity,
            };
            deferredEmit = created.emitDeferredEvent;
          }
        }

        // Final atomic claim of signed_at. The SELECT … FOR UPDATE
        // above already serialised us, but we still gate on
        // signed_at IS NULL as a belt-and-braces check so a bug in
        // a future caller can't accidentally re-sign.
        const updRes = await tx.execute<Record<string, any>>(sql`
          UPDATE physio_session_notes
             SET signed_at = NOW(), updated_at = NOW()
           WHERE id = ${id} AND org_id = ${orgId} AND signed_at IS NULL
           RETURNING *
        `);
        const updated = (updRes as unknown as { rows: any[] }).rows[0];
        if (!updated) {
          throw Object.assign(new Error("already signed"), { status: 409, code: "ALREADY_SIGNED" });
        }
        return { row: updated, billing, emitBillEvent: deferredEmit };
      });
      // Tx has committed. Safe to fire the domain event so finance /
      // public-api consumers see the new physio_session bill.
      emitBillEvent?.();
      // The raw row from `RETURNING *` is snake_case; expose the
      // commonly-consumed `signed_at`/`updated_at` as camelCase too
      // so callers can rely on the same shape as our drizzle-mapped
      // GET responses (e.g. `signedAt` rather than `signed_at`).
      res.json({
        ...row,
        signedAt: row.signed_at,
        updatedAt: row.updated_at,
        billing: billingResult,
      });
    } catch (err: any) {
      const status = err?.status ?? 500;
      const code = err?.code ?? "PHYSIO_SESSION_SIGN_FAILED";
      if (status >= 500) {
        // Drizzle wraps the real postgres failure in a generic
        // "Failed query" Error and hangs the original pg DatabaseError
        // off `.cause` (sometimes nested). Walk the cause chain to
        // recover the SQLSTATE code, constraint name, and the actual
        // postgres message so callers + logs see the root cause
        // instead of the opaque drizzle wrapper.
        const pg = unwrapPgError(err);
        req.log?.error?.(
          {
            err,
            pgCode: pg?.code,
            pgConstraint: pg?.constraint,
            pgTable: pg?.table,
            pgDetail: pg?.detail,
            pgMessage: pg?.message,
          },
          "physio session sign failed",
        );
        res.status(status).json({
          code,
          message: err?.message,
          ...(pg
            ? {
                dbError: {
                  ...(pg.code ? { code: pg.code } : {}),
                  ...(pg.message ? { message: pg.message } : {}),
                  ...(pg.constraint ? { constraint: pg.constraint } : {}),
                  ...(pg.table ? { table: pg.table } : {}),
                  ...(pg.detail ? { detail: pg.detail } : {}),
                },
              }
            : {}),
        });
        return;
      }
      res.status(status).json({ code, message: err?.message });
    }
  },
);

export default router;
