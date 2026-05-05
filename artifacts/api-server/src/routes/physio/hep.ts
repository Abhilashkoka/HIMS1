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
  physioCareEpisodesTable,
} from "@workspace/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";
import { signHepToken } from "../physio-public";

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
const updateBody = z
  .object({
    hepName: z.string().max(200).optional(),
    issuedDate: z.string().optional(),
    validUntil: z.string().optional(),
    overallFrequency: z.string().max(80).optional(),
    specialInstructions: z.string().optional(),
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
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      for (const [k, v] of Object.entries(parsed.data)) {
        if (v !== undefined) patch[k] = v;
      }
      const [row] = await db
        .update(physioHepProgramsTable)
        .set(patch as any)
        .where(
          and(
            eq(physioHepProgramsTable.id, id),
            eq(physioHepProgramsTable.orgId, orgId),
          ),
        )
        .returning();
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

// ── POST /hep/:id/send ───────────────────────────────────────────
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
      res.json(row);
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
