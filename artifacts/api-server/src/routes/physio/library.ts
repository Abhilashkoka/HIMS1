/**
 * Physiotherapy & Rehab addon — Exercise Library + Rehab Protocols
 * (Phase 9).
 *
 * Two resources share this router because both are admin/seed-style
 * artefacts and live behind the same RBAC screen (`physio_exercises`).
 *
 * Visibility rule:
 *   org_id IS NULL  → system-wide template (visible to every org)
 *   org_id = caller → org-scoped row
 * Writes are constrained to the caller's own org_id (no edits to
 * system-wide rows from app users — those are seeded out-of-band).
 *
 * Endpoints:
 *   GET    /api/physio/library/exercises
 *   POST   /api/physio/library/exercises
 *   GET    /api/physio/library/exercises/:id
 *   PUT    /api/physio/library/exercises/:id
 *   DELETE /api/physio/library/exercises/:id     (soft-delete: is_active=false)
 *
 *   GET    /api/physio/library/protocols
 *   POST   /api/physio/library/protocols
 *   GET    /api/physio/library/protocols/:id     (with phases)
 *   PUT    /api/physio/library/protocols/:id
 *   POST   /api/physio/library/protocols/:id/phases   (replace phase set)
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioExerciseLibraryTable,
  physioRehabProtocolsTable,
  physioProtocolPhasesTable,
} from "@workspace/db";
import { and, asc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";

const router = Router();

const EXERCISE_TYPES = [
  "strengthening", "mobility", "stretch", "balance",
  "aerobic", "proprioception", "functional", "other",
] as const;
const DIFFICULTY = ["beginner", "intermediate", "advanced"] as const;

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}

// ── Exercise Library ─────────────────────────────────────────────
router.get(
  "/physio/library/exercises",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const q = (req.query.q as string | undefined)?.trim();
      const region = (req.query.bodyRegion as string | undefined)?.trim();
      const conds: any[] = [
        or(
          isNull(physioExerciseLibraryTable.orgId),
          eq(physioExerciseLibraryTable.orgId, orgId),
        ),
        eq(physioExerciseLibraryTable.isActive, true),
      ];
      if (q) conds.push(ilike(physioExerciseLibraryTable.exerciseName, `%${q}%`));
      if (region) conds.push(eq(physioExerciseLibraryTable.bodyRegion, region));
      const rows = await db
        .select()
        .from(physioExerciseLibraryTable)
        .where(and(...conds))
        .orderBy(asc(physioExerciseLibraryTable.exerciseName))
        .limit(200);
      res.json({ exercises: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio library exercises list failed");
      res.status(500).json({ code: "PHYSIO_LIBRARY_LIST_FAILED" });
    }
  },
);

const exerciseBody = z
  .object({
    exerciseName: z.string().min(1).max(200),
    alternateNames: z.array(z.string()).optional(),
    bodyRegion: z.string().max(60).optional(),
    exerciseType: z.enum(EXERCISE_TYPES).optional(),
    difficultyLevel: z.enum(DIFFICULTY).optional(),
    equipment: z.string().optional(),
    startingPosition: z.string().optional(),
    instructions: z.string().optional(),
    commonErrors: z.string().optional(),
    precautions: z.string().optional(),
    imageUrl: z.string().optional(),
    videoUrl: z.string().optional(),
    tags: z.array(z.string()).optional(),
  })
  .strict();

router.post(
  "/physio/library/exercises",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "create"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const parsed = exerciseBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const [row] = await db
        .insert(physioExerciseLibraryTable)
        .values({
          orgId,
          createdBy: req.user?.userId ?? null,
          ...parsed.data,
          alternateNames: parsed.data.alternateNames as any,
          tags: parsed.data.tags as any,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio library exercise create failed");
      res.status(500).json({ code: "PHYSIO_LIBRARY_CREATE_FAILED" });
    }
  },
);

async function loadVisibleExercise(orgId: number, id: number) {
  const [row] = await db
    .select()
    .from(physioExerciseLibraryTable)
    .where(
      and(
        eq(physioExerciseLibraryTable.id, id),
        or(
          isNull(physioExerciseLibraryTable.orgId),
          eq(physioExerciseLibraryTable.orgId, orgId),
        ),
      ),
    )
    .limit(1);
  return row ?? null;
}

router.get(
  "/physio/library/exercises/:id",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const row = await loadVisibleExercise(orgId, Number(raw));
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio library exercise get failed");
      res.status(500).json({ code: "PHYSIO_LIBRARY_GET_FAILED" });
    }
  },
);

router.put(
  "/physio/library/exercises/:id",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = exerciseBody.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const existing = await loadVisibleExercise(orgId, id);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Only the owning org may modify; system-wide rows are read-only
      // from the app surface.
      if (existing.orgId == null) {
        res.status(403).json({ code: "SYSTEM_TEMPLATE_READONLY" });
        return;
      }
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed.data)) {
        if (v !== undefined) patch[k] = v;
      }
      const [row] = await db
        .update(physioExerciseLibraryTable)
        .set(patch as any)
        .where(
          and(
            eq(physioExerciseLibraryTable.id, id),
            eq(physioExerciseLibraryTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio library exercise update failed");
      res.status(500).json({ code: "PHYSIO_LIBRARY_UPDATE_FAILED" });
    }
  },
);

router.delete(
  "/physio/library/exercises/:id",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "void"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const existing = await loadVisibleExercise(orgId, id);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.orgId == null) {
        res.status(403).json({ code: "SYSTEM_TEMPLATE_READONLY" });
        return;
      }
      const [row] = await db
        .update(physioExerciseLibraryTable)
        .set({ isActive: false } as any)
        .where(
          and(
            eq(physioExerciseLibraryTable.id, id),
            eq(physioExerciseLibraryTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio library exercise delete failed");
      res.status(500).json({ code: "PHYSIO_LIBRARY_DELETE_FAILED" });
    }
  },
);

// ── Rehab Protocols ──────────────────────────────────────────────
router.get(
  "/physio/library/protocols",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const surgery = (req.query.surgeryType as string | undefined)?.trim();
      const conds: any[] = [
        or(
          isNull(physioRehabProtocolsTable.orgId),
          eq(physioRehabProtocolsTable.orgId, orgId),
        ),
        eq(physioRehabProtocolsTable.isActive, true),
      ];
      if (surgery) conds.push(eq(physioRehabProtocolsTable.surgeryType, surgery));
      const rows = await db
        .select()
        .from(physioRehabProtocolsTable)
        .where(and(...conds))
        .orderBy(asc(physioRehabProtocolsTable.protocolName));
      res.json({ protocols: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio protocols list failed");
      res.status(500).json({ code: "PHYSIO_PROTOCOLS_LIST_FAILED" });
    }
  },
);

const protocolBody = z
  .object({
    protocolName: z.string().min(1).max(200),
    surgeryType: z.string().max(120).optional(),
    bodyRegion: z.string().max(60).optional(),
    isDefault: z.boolean().optional(),
  })
  .strict();

router.post(
  "/physio/library/protocols",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "create"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const parsed = protocolBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      // Compute next protocol_version per (org, surgery_type).
      const r = await db.execute<{ max_version: string | null }>(sql`
        SELECT MAX(protocol_version)::text AS max_version
          FROM physio_rehab_protocols
         WHERE org_id = ${orgId}
           AND COALESCE(surgery_type, '') = COALESCE(${parsed.data.surgeryType ?? null}, '')
      `);
      const nextVersion = Number(r.rows?.[0]?.max_version ?? 0) + 1;
      const [row] = await db
        .insert(physioRehabProtocolsTable)
        .values({
          orgId,
          createdBy: req.user?.userId ?? null,
          protocolName: parsed.data.protocolName,
          surgeryType: parsed.data.surgeryType,
          bodyRegion: parsed.data.bodyRegion,
          protocolVersion: nextVersion,
          isDefault: parsed.data.isDefault ?? false,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio protocol create failed");
      res.status(500).json({ code: "PHYSIO_PROTOCOL_CREATE_FAILED" });
    }
  },
);

async function loadVisibleProtocol(orgId: number, id: number) {
  const [row] = await db
    .select()
    .from(physioRehabProtocolsTable)
    .where(
      and(
        eq(physioRehabProtocolsTable.id, id),
        or(
          isNull(physioRehabProtocolsTable.orgId),
          eq(physioRehabProtocolsTable.orgId, orgId),
        ),
      ),
    )
    .limit(1);
  return row ?? null;
}

router.get(
  "/physio/library/protocols/:id",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const row = await loadVisibleProtocol(orgId, id);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const phases = await db
        .select()
        .from(physioProtocolPhasesTable)
        .where(eq(physioProtocolPhasesTable.protocolId, id))
        .orderBy(
          asc(physioProtocolPhasesTable.displayOrder),
          asc(physioProtocolPhasesTable.phaseNumber),
        );
      res.json({ ...row, phases });
    } catch (err) {
      req.log?.error?.({ err }, "physio protocol get failed");
      res.status(500).json({ code: "PHYSIO_PROTOCOL_GET_FAILED" });
    }
  },
);

router.put(
  "/physio/library/protocols/:id",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = protocolBody.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const existing = await loadVisibleProtocol(orgId, id);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.orgId == null) {
        res.status(403).json({ code: "SYSTEM_TEMPLATE_READONLY" });
        return;
      }
      const patch: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed.data)) {
        if (v !== undefined) patch[k] = v;
      }
      const [row] = await db
        .update(physioRehabProtocolsTable)
        .set(patch as any)
        .where(
          and(
            eq(physioRehabProtocolsTable.id, id),
            eq(physioRehabProtocolsTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio protocol update failed");
      res.status(500).json({ code: "PHYSIO_PROTOCOL_UPDATE_FAILED" });
    }
  },
);

const phaseInput = z.object({
  phaseNumber: z.number().int().min(1).max(20),
  phaseName: z.string().max(120).optional(),
  phaseStartDay: z.number().int().min(0).optional(),
  phaseEndDay: z.number().int().min(0).optional(),
  goals: z.unknown().optional(),
  progressionCriteria: z.unknown().optional(),
  precautions: z.string().optional(),
  defaultExercises: z.unknown().optional(),
  allowedInterventions: z.unknown().optional(),
  displayOrder: z.number().int().min(0).optional(),
});
const phasesBody = z.object({ phases: z.array(phaseInput).max(20) }).strict();

router.post(
  "/physio/library/protocols/:id/phases",
  requireAuth,
  requireRbac("physio", "physio_exercises", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = phasesBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const existing = await loadVisibleProtocol(orgId, id);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.orgId == null) {
        res.status(403).json({ code: "SYSTEM_TEMPLATE_READONLY" });
        return;
      }
      const result = await db.transaction(async (tx) => {
        await tx.delete(physioProtocolPhasesTable).where(eq(physioProtocolPhasesTable.protocolId, id));
        if (parsed.data.phases.length > 0) {
          await tx.insert(physioProtocolPhasesTable).values(
            parsed.data.phases.map((p, idx) => ({
              protocolId: id,
              phaseNumber: p.phaseNumber,
              phaseName: p.phaseName,
              phaseStartDay: p.phaseStartDay,
              phaseEndDay: p.phaseEndDay,
              goals: p.goals as any,
              progressionCriteria: p.progressionCriteria as any,
              precautions: p.precautions,
              defaultExercises: p.defaultExercises as any,
              allowedInterventions: p.allowedInterventions as any,
              displayOrder: p.displayOrder ?? idx,
            } as any)),
          );
        }
        const phases = await tx
          .select()
          .from(physioProtocolPhasesTable)
          .where(eq(physioProtocolPhasesTable.protocolId, id))
          .orderBy(
            asc(physioProtocolPhasesTable.displayOrder),
            asc(physioProtocolPhasesTable.phaseNumber),
          );
        return phases;
      });
      res.status(201).json({ phases: result });
    } catch (err) {
      req.log?.error?.({ err }, "physio protocol phases replace failed");
      res.status(500).json({ code: "PHYSIO_PROTOCOL_PHASES_FAILED" });
    }
  },
);

export default router;
