/**
 * Physiotherapy & Rehab addon — Home Exercise Programs (Phase 6).
 *
 * Endpoints:
 *   GET    /api/physio/hep/episode/:episodeId   — all HEP versions
 *   POST   /api/physio/hep                      — create new version (+ exercises)
 *   GET    /api/physio/hep/:id                  — fetch HEP + line items
 *   PUT    /api/physio/hep/:id                  — edit while active
 *   POST   /api/physio/hep/:id/send             — mark sent_to_patient
 *   POST   /api/physio/hep/:id/cancel           — set cancelled
 *   POST   /api/physio/hep/:id/compliance       — log a compliance entry
 *   GET    /api/physio/hep/:id/compliance       — list compliance logs
 *
 * Versioning: at most one row per (org, episode, hep_status='active')
 * — enforced by the partial unique index in bootstrap. Creating a new
 * HEP atomically supersedes prior active to 'superseded' under an
 * advisory lock keyed by (org, episode).
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioHepProgramsTable,
  physioHepExercisesTable,
  physioHepComplianceLogsTable,
  physioNotificationsLogTable,
  physioCareEpisodesTable,
  patientsTable,
} from "@workspace/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";
import { signHepToken } from "../physio-public";
import { getSmsProvider } from "../../services/vc/sms-provider";
import { getWhatsAppProvider } from "../../services/vc/notifications-dispatcher";
import { publicBaseUrl } from "../../services/vc/booking-notifications-dispatcher";
import { recordPhysioNotification } from "../../services/physio/notificationTypes";
import { logAuditTrail } from "../../lib/audit-logger";

const router = Router();

const COMPLIANCE = ["done", "partial", "not_done"] as const;
const LOGGED_VIA = ["patient_app", "physio_phoned", "sms_reply", "in_session"] as const;

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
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
    })
    .from(physioCareEpisodesTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

// ── GET /hep/episode/:episodeId ──────────────────────────────────
router.get(
  "/physio/hep/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const episodeId = Number(req.params.episodeId);
      if (!Number.isFinite(episodeId) || episodeId <= 0) {
        res.status(400).json({ code: "INVALID_EPISODE_ID" }); return;
      }
      const ep = await loadVisibleEpisode(req, episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const rows = await db
        .select()
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.episodeId, episodeId),
            eq(physioHepProgramsTable.orgId, ep.orgId),
          ),
        )
        .orderBy(desc(physioHepProgramsTable.hepVersion));
      res.json({ heps: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio hep list failed");
      res.status(500).json({ code: "PHYSIO_HEP_LIST_FAILED" });
    }
  },
);

// ── POST /hep ────────────────────────────────────────────────────
const exerciseInput = z.object({
  exerciseLibraryId: z.number().int().positive().optional(),
  exerciseName: z.string().min(1).max(200),
  description: z.string().optional(),
  sets: z.number().int().min(0).max(50).optional(),
  reps: z.number().int().min(0).max(500).optional(),
  holdSeconds: z.number().int().min(0).max(600).optional(),
  frequencyPerDay: z.number().int().min(0).max(20).optional(),
  restBetweenSets: z.number().int().min(0).max(600).optional(),
  bodyPosition: z.string().max(120).optional(),
  equipmentNeeded: z.string().optional(),
  imageUrl: z.string().optional(),
  videoUrl: z.string().optional(),
  therapistNotes: z.string().optional(),
  painLimit: z.number().int().min(0).max(10).optional(),
  displayOrder: z.number().int().min(0).optional(),
});

const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    hepName: z.string().max(200).optional(),
    issuedDate: z.string().optional(),
    validUntil: z.string().optional(),
    overallFrequency: z.string().max(80).optional(),
    specialInstructions: z.string().optional(),
    physioId: z.number().int().positive().optional(),
    exercises: z.array(exerciseInput).max(50).default([]),
  })
  .strict();

router.post(
  "/physio/hep",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "create"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const ep = await loadVisibleEpisode(req, parsed.data.episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const result = await db.transaction(async (tx) => {
        await tx.execute(sql`
          SELECT pg_advisory_xact_lock(
            hashtext(${"physio_hep:" + ep.orgId + ":" + ep.id})::bigint
          )
        `);
        const r = await tx.execute<{ max_version: string | null }>(sql`
          SELECT MAX(hep_version)::text AS max_version
            FROM physio_hep_programs
           WHERE org_id = ${ep.orgId} AND episode_id = ${ep.id}
        `);
        const nextVersion = Number(r.rows?.[0]?.max_version ?? 0) + 1;
        await tx
          .update(physioHepProgramsTable)
          .set({ hepStatus: "superseded", updatedAt: new Date() } as any)
          .where(
            and(
              eq(physioHepProgramsTable.episodeId, ep.id),
              eq(physioHepProgramsTable.orgId, ep.orgId),
              eq(physioHepProgramsTable.hepStatus, "active"),
            ),
          );
        const [hep] = await tx
          .insert(physioHepProgramsTable)
          .values({
            orgId: ep.orgId,
            episodeId: ep.id,
            patientId: ep.patientId,
            physioId: parsed.data.physioId ?? req.user?.userId ?? null,
            hepName: parsed.data.hepName,
            hepVersion: nextVersion,
            hepStatus: "active",
            issuedDate: parsed.data.issuedDate ?? new Date().toISOString().slice(0, 10),
            validUntil: parsed.data.validUntil,
            overallFrequency: parsed.data.overallFrequency,
            specialInstructions: parsed.data.specialInstructions,
          } as any)
          .returning();
        if (parsed.data.exercises.length > 0) {
          await tx.insert(physioHepExercisesTable).values(
            parsed.data.exercises.map((e, idx) => ({
              hepId: hep.id,
              exerciseLibraryId: e.exerciseLibraryId,
              exerciseName: e.exerciseName,
              description: e.description,
              sets: e.sets,
              reps: e.reps,
              holdSeconds: e.holdSeconds,
              frequencyPerDay: e.frequencyPerDay,
              restBetweenSets: e.restBetweenSets,
              bodyPosition: e.bodyPosition,
              equipmentNeeded: e.equipmentNeeded,
              imageUrl: e.imageUrl,
              videoUrl: e.videoUrl,
              therapistNotes: e.therapistNotes,
              painLimit: e.painLimit,
              displayOrder: e.displayOrder ?? idx,
            } as any)),
          );
        }
        return hep;
      });
      res.status(201).json(result);
    } catch (err) {
      req.log?.error?.({ err }, "physio hep create failed");
      res.status(500).json({ code: "PHYSIO_HEP_CREATE_FAILED" });
    }
  },
);

// ── GET /hep/:id ─────────────────────────────────────────────────
router.get(
  "/physio/hep/:id",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [hep] = await db
        .select()
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!hep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, hep.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const exercises = await db
        .select()
        .from(physioHepExercisesTable)
        .where(eq(physioHepExercisesTable.hepId, id))
        .orderBy(asc(physioHepExercisesTable.displayOrder), asc(physioHepExercisesTable.id));
      res.json({ ...hep, exercises });
    } catch (err) {
      req.log?.error?.({ err }, "physio hep get failed");
      res.status(500).json({ code: "PHYSIO_HEP_GET_FAILED" });
    }
  },
);

// ── PUT /hep/:id ─────────────────────────────────────────────────
// In-place edit of an *active, not-yet-sent* HEP. Header-only edits
// have always been allowed here; this also accepts an optional
// `exercises` array which, when present, atomically replaces the
// line items in place WITHOUT bumping the version (that is what the
// POST /hep create endpoint is for). The exercise replacement is
// gated on `sent_to_patient = false` — once a patient has the link
// for a version, any change must publish a fresh version so the
// patient's portal and the version history stay honest.
const updateBody = z
  .object({
    hepName: z.string().max(200).optional(),
    issuedDate: z.string().optional(),
    validUntil: z.string().optional(),
    overallFrequency: z.string().max(80).optional(),
    specialInstructions: z.string().optional(),
    exercises: z.array(exerciseInput).max(50).optional(),
  })
  .strict();

router.put(
  "/physio/hep/:id",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = updateBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [existing] = await db
        .select({
          id: physioHepProgramsTable.id,
          episodeId: physioHepProgramsTable.episodeId,
          hepStatus: physioHepProgramsTable.hepStatus,
          sentToPatient: physioHepProgramsTable.sentToPatient,
        })
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.hepStatus !== "active") {
        res.status(409).json({ code: "HEP_LOCKED", message: "non-active HEP versions are immutable" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }

      const exercises = parsed.data.exercises;
      // Editing the exercise list in place is only allowed while the
      // HEP has not yet been sent to the patient. Once sent, the
      // therapist must publish a new version (POST /hep) so the
      // patient never sees their plan silently change underneath them.
      if (exercises !== undefined && existing.sentToPatient) {
        res.status(409).json({
          code: "HEP_ALREADY_SENT",
          message: "exercises can only be edited in place before the HEP is sent — publish a new version instead",
        });
        return;
      }

      const patch: Record<string, unknown> = { updatedAt: new Date() };
      for (const [k, v] of Object.entries(parsed.data)) {
        if (k === "exercises") continue;
        if (v !== undefined) patch[k] = v;
      }

      const row = await db.transaction(async (tx) => {
        const [updated] = await tx
          .update(physioHepProgramsTable)
          .set(patch as any)
          .where(
            and(
              eq(physioHepProgramsTable.id, id),
              eq(physioHepProgramsTable.orgId, orgId),
            ),
          )
          .returning();
        if (exercises !== undefined) {
          await tx
            .delete(physioHepExercisesTable)
            .where(eq(physioHepExercisesTable.hepId, id));
          if (exercises.length > 0) {
            await tx.insert(physioHepExercisesTable).values(
              exercises.map((e, idx) => ({
                hepId: id,
                exerciseLibraryId: e.exerciseLibraryId,
                exerciseName: e.exerciseName,
                description: e.description,
                sets: e.sets,
                reps: e.reps,
                holdSeconds: e.holdSeconds,
                frequencyPerDay: e.frequencyPerDay,
                restBetweenSets: e.restBetweenSets,
                bodyPosition: e.bodyPosition,
                equipmentNeeded: e.equipmentNeeded,
                imageUrl: e.imageUrl,
                videoUrl: e.videoUrl,
                therapistNotes: e.therapistNotes,
                painLimit: e.painLimit,
                displayOrder: e.displayOrder ?? idx,
              } as any)),
            );
          }
        }
        return updated;
      });

      // Audit the in-place exercise replacement so the version history
      // staying flat doesn't hide what changed: a single row records
      // who swapped the line items and how many remain.
      if (exercises !== undefined) {
        await logAuditTrail(req, {
          entityType: "physio_hep",
          entityId: id,
          action: "update",
          fieldName: "exercises",
          newValue: `${exercises.length} exercise(s)`,
          changeReason: "in-place HEP exercise edit (no version bump)",
          metadata: {
            branchId: ep.branchId,
            patientId: ep.patientId,
            episodeId: ep.id,
            exerciseCount: exercises.length,
          },
        });
      }

      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio hep update failed");
      res.status(500).json({ code: "PHYSIO_HEP_UPDATE_FAILED" });
    }
  },
);

// ── GET /hep/:id/portal-link ─────────────────────────────────────
// Mints (or rather, deterministically derives) the patient portal
// token for the given HEP. The token format is `<hepId>.<hex32>`
// where hex32 is HMAC_SHA256(SESSION_SECRET, "physio-hep:<hepId>").
// Therapists call this from the HEP Builder to copy a patient link
// for WhatsApp/SMS distribution. Same auth/RBAC rules as `send`.
router.get(
  "/physio/hep/:id/portal-link",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioHepProgramsTable.id,
          episodeId: physioHepProgramsTable.episodeId,
        })
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json({ token: signHepToken(id) });
    } catch (err) {
      req.log?.error?.({ err }, "physio hep portal-link failed");
      res.status(500).json({ code: "PHYSIO_HEP_PORTAL_LINK_FAILED" });
    }
  },
);

// ── GET /hep/:id/delivery ────────────────────────────────────────
/**
 * Task #1108 — delivery history for a HEP's patient-link dispatches.
 *
 * Every `POST /hep/:id/send` (initial send + each "Resend link")
 * appends one `physio_notifications_log` row per channel it tried,
 * recording whether that channel delivered and, when it didn't, the
 * reason. This endpoint surfaces that audit trail back to the HEP
 * builder so a therapist can confirm "we tried WhatsApp + SMS on
 * these dates and both failed" when a patient says they never got
 * the link.
 *
 * Scope note: `physio_notifications_log` has no `hep_id` column, so
 * the history is scoped by the HEP's (org, episode, patient) tuple
 * plus `notification_type = 'physio_hep_sent'`. Because a HEP's
 * episode/patient is stable across versions, this lists every HEP
 * dispatch for that patient on this episode (newest first) — which
 * is exactly the "did the link ever reach them" question the builder
 * needs to answer.
 */
router.get(
  "/physio/hep/:id/delivery",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [hep] = await db
        .select({
          id: physioHepProgramsTable.id,
          episodeId: physioHepProgramsTable.episodeId,
          patientId: physioHepProgramsTable.patientId,
        })
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!hep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, hep.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const rows = await db
        .select({
          id: physioNotificationsLogTable.id,
          channel: physioNotificationsLogTable.channel,
          status: physioNotificationsLogTable.status,
          delivered: physioNotificationsLogTable.delivered,
          message: physioNotificationsLogTable.message,
          errorMessage: physioNotificationsLogTable.errorMessage,
          sentAt: physioNotificationsLogTable.sentAt,
          createdAt: physioNotificationsLogTable.createdAt,
        })
        .from(physioNotificationsLogTable)
        .where(
          and(
            eq(physioNotificationsLogTable.orgId, orgId),
            eq(physioNotificationsLogTable.episodeId, hep.episodeId),
            eq(physioNotificationsLogTable.recipientType, "patient"),
            eq(physioNotificationsLogTable.recipientId, hep.patientId),
            eq(physioNotificationsLogTable.notificationType, "physio_hep_sent"),
          ),
        )
        .orderBy(desc(physioNotificationsLogTable.createdAt));
      res.json({ deliveries: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio hep delivery list failed");
      res.status(500).json({ code: "PHYSIO_HEP_DELIVERY_LIST_FAILED" });
    }
  },
);

// ── POST /hep/:id/send ───────────────────────────────────────────
/**
 * Marks the HEP `sent_to_patient` and dispatches the patient-portal
 * link to the patient over the same WhatsApp / SMS provider seams the
 * VC reminders use. The request body is empty; calling the endpoint
 * a second time (e.g. the "Resend link" action in the builder) is
 * idempotent on the HEP row itself but appends a fresh audit row in
 * `physio_notifications_log` for each channel that was attempted.
 *
 * Channel selection mirrors the spec: WhatsApp first when the
 * patient has `whatsapp_consent`, falling back to SMS when WhatsApp
 * is rejected by the provider (or unavailable for that patient).
 * If the public base URL is unset the dispatch is skipped — the
 * therapist still gets the chip URL inline so they can hand-deliver,
 * and we record a `delivered=false` audit row noting the cause.
 */
function buildHepLinkMessage(args: {
  patientFirstName: string | null;
  url: string;
  hepName: string | null;
}): string {
  const greeting = args.patientFirstName ? `Hi ${args.patientFirstName},` : "Hi,";
  const what = args.hepName
    ? `your home exercise plan "${args.hepName}" is ready.`
    : `your home exercise plan is ready.`;
  return [
    greeting,
    what,
    `Open it here: ${args.url}`,
    `Log your daily exercises in the same link to keep your therapist updated.`,
    `— Your care team`,
  ].join("\n");
}

interface HepDeliveryAttempt {
  channel: "whatsapp" | "sms";
  ok: boolean;
  providerMessageId?: string | null;
  error?: string;
  skipped?: "no_consent" | "no_phone" | "invalid_phone" | "no_base_url";
}

// E.164 sanity check: a leading "+" followed by a non-zero country-code
// digit and 6–14 further digits (7–15 digits total). This is deliberately
// permissive — it rejects obviously-stale values (empty/whitespace, missing
// "+", letters, too short/long) before we spend a provider call + audit a
// noisy "provider rejected" error, without trying to be a full libphonenumber.
const E164_RE = /^\+[1-9]\d{6,14}$/;
function isValidE164(phone: string): boolean {
  return E164_RE.test(phone);
}

async function dispatchHepLink(args: {
  orgId: number;
  episodeId: number;
  hepId: number;
  patientId: number;
  hepName: string | null;
}): Promise<HepDeliveryAttempt[]> {
  const attempts: HepDeliveryAttempt[] = [];
  const [patient] = await db
    .select({
      id: patientsTable.id,
      firstName: patientsTable.firstName,
      phone: patientsTable.phone,
      smsConsent: patientsTable.smsConsent,
      whatsappConsent: patientsTable.whatsappConsent,
    })
    .from(patientsTable)
    .where(eq(patientsTable.id, args.patientId))
    .limit(1);

  const base = publicBaseUrl();
  if (!base) {
    // No public host configured — skip provider calls but still log
    // the intent so admins can spot the misconfiguration.
    const skip = { ok: false as const, skipped: "no_base_url" as const, error: "PUBLIC_BASE_URL not configured" };
    attempts.push({ channel: "whatsapp", ...skip });
    attempts.push({ channel: "sms", ...skip });
    for (const a of attempts) {
      await recordPhysioNotification({
        orgId: args.orgId,
        episodeId: args.episodeId,
        recipientType: "patient",
        recipientId: args.patientId,
        notificationType: "physio_hep_sent",
        channel: a.channel,
        message: a.error,
        sentAt: null,
        delivered: false,
      });
    }
    return attempts;
  }

  const token = signHepToken(args.hepId);
  const url = `${base}/physio/portal/hep/${token}`;
  const body = buildHepLinkMessage({
    patientFirstName: patient?.firstName ?? null,
    url,
    hepName: args.hepName,
  });
  // Validate the patient's phone *before* we ever reach out to a
  // provider. A stale/blank/garbage number used to slip through and be
  // rejected by the provider — that cost us a real provider call and
  // buried the real cause ("the number on file is bad") under a generic
  // provider error. We classify the phone once here so both channels
  // share a single, clear skip reason.
  const rawPhone = patient?.phone?.trim() ?? "";
  const phoneSkip: "no_phone" | "invalid_phone" | null = !rawPhone
    ? "no_phone"
    : isValidE164(rawPhone)
      ? null
      : "invalid_phone";
  const phone = phoneSkip === null ? rawPhone : "";

  function phoneSkipReason(channelLabel: string): { skipped: "no_phone" | "invalid_phone"; error: string } {
    return phoneSkip === "invalid_phone"
      ? {
          skipped: "invalid_phone",
          error: `patient phone "${rawPhone}" is not a valid number — update the patient record`,
        }
      : {
          skipped: "no_phone",
          error: `patient has no phone on file — cannot ${channelLabel}`,
        };
  }

  // Try WhatsApp first when the patient has consented and we have a
  // valid phone number on file. We only count the dispatch as needing a
  // fallback when the provider explicitly rejects the message; if
  // the patient simply hasn't consented to WhatsApp, SMS is the
  // primary channel.
  let primaryDelivered = false;
  if (patient?.whatsappConsent && phone) {
    try {
      const r = await getWhatsAppProvider().send({ to: phone, body });
      attempts.push({
        channel: "whatsapp",
        ok: r.ok,
        providerMessageId: r.providerMessageId ?? null,
        error: r.ok ? undefined : r.error ?? "whatsapp provider rejected message",
      });
      primaryDelivered = r.ok;
    } catch (e) {
      attempts.push({
        channel: "whatsapp",
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  } else if (phoneSkip !== null) {
    attempts.push({ channel: "whatsapp", ok: false, ...phoneSkipReason("send WhatsApp") });
  } else {
    attempts.push({
      channel: "whatsapp",
      ok: false,
      skipped: "no_consent",
      error: "patient has not consented to WhatsApp",
    });
  }

  // SMS fallback: fires either when WhatsApp wasn't actually delivered
  // or the patient never consented to WhatsApp in the first place.
  if (!primaryDelivered) {
    if (patient?.smsConsent && phone) {
      try {
        const r = await getSmsProvider().send({ to: phone, body });
        attempts.push({
          channel: "sms",
          ok: r.ok,
          providerMessageId: r.providerMessageId ?? null,
          error: r.ok ? undefined : r.error ?? "sms provider rejected message",
        });
      } catch (e) {
        attempts.push({
          channel: "sms",
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    } else if (phoneSkip !== null) {
      attempts.push({ channel: "sms", ok: false, ...phoneSkipReason("send SMS") });
    } else {
      attempts.push({
        channel: "sms",
        ok: false,
        skipped: "no_consent",
        error: "patient has not consented to SMS",
      });
    }
  }

  // Audit every attempt, including skipped ones, so the
  // physio_notifications_log row is the single source of truth for
  // "what did we try to do for this HEP and when".
  for (const a of attempts) {
    await recordPhysioNotification({
      orgId: args.orgId,
      episodeId: args.episodeId,
      recipientType: "patient",
      recipientId: args.patientId,
      notificationType: "physio_hep_sent",
      channel: a.channel,
      message: a.ok ? body : a.error ?? null,
      sentAt: a.ok ? new Date() : null,
      delivered: a.ok,
    });
  }
  return attempts;
}

router.post(
  "/physio/hep/:id/send",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioHepProgramsTable.id,
          episodeId: physioHepProgramsTable.episodeId,
          patientId: physioHepProgramsTable.patientId,
          hepName: physioHepProgramsTable.hepName,
          hepStatus: physioHepProgramsTable.hepStatus,
        })
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.hepStatus !== "active") { res.status(409).json({ code: "HEP_NOT_ACTIVE" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const [row] = await db
        .update(physioHepProgramsTable)
        .set({ sentToPatient: true, sentAt: new Date(), updatedAt: new Date() } as any)
        .where(eq(physioHepProgramsTable.id, id))
        .returning();

      const delivery = await dispatchHepLink({
        orgId,
        episodeId: existing.episodeId,
        hepId: existing.id,
        patientId: existing.patientId,
        hepName: existing.hepName,
      });
      const sent = delivery.find((a) => a.ok) ?? null;
      res.json({
        ...row,
        delivery: {
          attempts: delivery,
          sentChannel: sent?.channel ?? null,
        },
      });
    } catch (err) {
      req.log?.error?.({ err }, "physio hep send failed");
      res.status(500).json({ code: "PHYSIO_HEP_SEND_FAILED" });
    }
  },
);

// ── POST /hep/:id/cancel ─────────────────────────────────────────
router.post(
  "/physio/hep/:id/cancel",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioHepProgramsTable.id,
          episodeId: physioHepProgramsTable.episodeId,
          hepStatus: physioHepProgramsTable.hepStatus,
        })
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.hepStatus !== "active") { res.status(409).json({ code: "HEP_NOT_ACTIVE" }); return; }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const [row] = await db
        .update(physioHepProgramsTable)
        .set({ hepStatus: "cancelled", updatedAt: new Date() } as any)
        .where(eq(physioHepProgramsTable.id, id))
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio hep cancel failed");
      res.status(500).json({ code: "PHYSIO_HEP_CANCEL_FAILED" });
    }
  },
);

// ── Compliance: GET ──────────────────────────────────────────────
router.get(
  "/physio/hep/:id/compliance",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [hep] = await db
        .select({
          id: physioHepProgramsTable.id,
          episodeId: physioHepProgramsTable.episodeId,
        })
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!hep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, hep.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const rows = await db
        .select()
        .from(physioHepComplianceLogsTable)
        .where(eq(physioHepComplianceLogsTable.hepId, id))
        .orderBy(desc(physioHepComplianceLogsTable.logDate));
      res.json({ logs: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio hep compliance list failed");
      res.status(500).json({ code: "PHYSIO_HEP_COMPLIANCE_LIST_FAILED" });
    }
  },
);

// ── Compliance: POST ─────────────────────────────────────────────
const complianceBody = z
  .object({
    logDate: z.string().optional(),
    overallCompliance: z.enum(COMPLIANCE),
    exercisesCompleted: z.unknown().optional(),
    patientNotes: z.string().optional(),
    loggedVia: z.enum(LOGGED_VIA).default("in_session"),
  })
  .strict();

router.post(
  "/physio/hep/:id/compliance",
  requireAuth,
  requireRbac("physio", "physio_hep", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = complianceBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [hep] = await db
        .select({
          id: physioHepProgramsTable.id,
          episodeId: physioHepProgramsTable.episodeId,
          patientId: physioHepProgramsTable.patientId,
        })
        .from(physioHepProgramsTable)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!hep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const ep = await loadVisibleEpisode(req, hep.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const [row] = await db
        .insert(physioHepComplianceLogsTable)
        .values({
          hepId: id,
          patientId: hep.patientId,
          logDate: parsed.data.logDate ?? new Date().toISOString().slice(0, 10),
          overallCompliance: parsed.data.overallCompliance,
          exercisesCompleted: parsed.data.exercisesCompleted as any,
          patientNotes: parsed.data.patientNotes,
          loggedVia: parsed.data.loggedVia,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio hep compliance create failed");
      res.status(500).json({ code: "PHYSIO_HEP_COMPLIANCE_CREATE_FAILED" });
    }
  },
);

export default router;
