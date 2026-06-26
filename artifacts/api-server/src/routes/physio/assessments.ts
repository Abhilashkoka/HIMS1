/**
 * Physiotherapy & Rehab addon — Initial / Progress / Discharge
 * Assessments router (Phase 2).
 *
 * Endpoints (all auth + physioFeatureGuard + RBAC):
 *   GET    /api/physio/assessments/episode/:episodeId
 *   POST   /api/physio/assessments
 *   GET    /api/physio/assessments/:id
 *   PUT    /api/physio/assessments/:id
 *   POST   /api/physio/assessments/:id/sign
 *
 * Branch scoping is enforced by joining through the parent episode,
 * which carries `branch_id`. The assessment table itself is keyed by
 * episode + patient and inherits scope via that join.
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import {
  physioInitialAssessmentsTable,
  physioCareEpisodesTable,
  patientsTable,
  doctorsTable,
} from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const ASSESSMENT_TYPES = ["initial", "progress", "discharge"] as const;
const ONSET_TYPES = ["post_surgical", "traumatic", "insidious", "post_infective", "other"] as const;

// ── bodyChartData (PainMarker[]) contract ────────────────────────
//
// The pain-marker shape must round-trip the explicit `side` label
// added in Task #1189 so reloading an assessment doesn't quietly
// drop or rederive it. We validate the shape here on the wire so
// the field is documented and protected by the schema instead of
// surviving accidentally as an unknown key.
//
// Compatibility constraints (Task #1203):
//   - `side` is OPTIONAL: rows persisted before #1189 don't have
//     it, and the client (`BodyChartCanvas.ensureSide`) backfills
//     missing values from the marker coordinate. Saving such a
//     payload again must not be rejected.
//   - `.passthrough()` keeps any forward-compatible extra keys
//     (e.g. future annotation metadata) instead of stripping them,
//     so a newer client writing through an older server doesn't
//     silently lose data.
const PAIN_TYPES = ["sharp", "dull", "burning", "aching", "numbness"] as const;
const BODY_SIDES = ["left", "right", "midline"] as const;

export const painMarkerSchema = z
  .object({
    id: z.string().min(1),
    x: z.number(),
    y: z.number(),
    view: z.enum(["front", "back"]),
    painType: z.enum(PAIN_TYPES),
    side: z.enum(BODY_SIDES).optional(),
  })
  .passthrough();

export const bodyChartDataSchema = z.array(painMarkerSchema);

// ── Other heavy assessment payload fields (Task #1214) ───────────
//
// Task #1203 documented the bodyChartData shape on the wire.
// The remaining JSONB fields below were still typed `z.unknown()`
// even though each one has a concrete client-side TypeScript type
// (see `artifacts/hims/src/pages/physio/components/*` and the
// PhysioInitialAssessment page). That meant a renamed sub-field
// would only be caught at runtime in the UI. These schemas mirror
// each component's interface so the wire contract is type-safe.
//
// Compatibility constraints (same pattern as painMarkerSchema):
//   - Identifying fields (joint+plane, muscleGroup, region+testName,
//     scoreName) are required; everything else is optional/nullable
//     so legacy assessments saved before a column became canonical
//     still parse and re-save cleanly.
//   - Every object uses `.passthrough()` so a newer client writing
//     through an older server doesn't silently lose forward-
//     compatible extra keys (annotations, AI metadata, etc.).

// Free-text labels selected from the RED_FLAGS / YELLOW_FLAGS lists
// in PhysioInitialAssessment.tsx. The client persists them as a
// `string[]` (Array.from(Set<string>)).
export const flagsSchema = z.array(z.string());

// Mirrors `RomEntry` from RomMeasurementTable.tsx.
export const romEntrySchema = z
  .object({
    joint: z.string(),
    plane: z.string(),
    activeRom: z.number().nullable().optional(),
    passiveRom: z.number().nullable().optional(),
    endFeel: z.string().optional(),
    painOnMovement: z.boolean().optional(),
  })
  .passthrough();
export const romMeasurementsSchema = z.array(romEntrySchema);

// Mirrors `StrengthEntry` from StrengthTestGrid.tsx.
const STRENGTH_SIDES = ["left", "right", "bilateral"] as const;
export const strengthEntrySchema = z
  .object({
    muscleGroup: z.string(),
    side: z.enum(STRENGTH_SIDES).optional(),
    grade: z.number().nullable().optional(),
    painOnTesting: z.boolean().optional(),
  })
  .passthrough();
export const strengthTestingSchema = z.array(strengthEntrySchema);

// Mirrors `SpecialTestEntry` from SpecialTestsPanel.tsx.
const SPECIAL_TEST_RESULTS = ["positive", "negative", "not_performed"] as const;
export const specialTestEntrySchema = z
  .object({
    region: z.string(),
    testName: z.string(),
    result: z.enum(SPECIAL_TEST_RESULTS).optional(),
    notes: z.string().optional(),
  })
  .passthrough();
export const specialTestsSchema = z.array(specialTestEntrySchema);

// Mirrors `OutcomeScoreEntry` from OutcomeScoreForm.tsx, which uses
// the canonical `OutcomeScoreName` codes from the physio API client.
const OUTCOME_SCORE_NAMES = [
  "NPRS", "KOOS", "OKS", "DASH", "NDI", "ODI", "LEFS", "TUG", "BBS",
  "HOOS", "WOMAC", "Barthel", "MAS", "PSFS", "other",
] as const;
export const functionalScoreEntrySchema = z
  .object({
    scoreName: z.enum(OUTCOME_SCORE_NAMES),
    rawScore: z.number().nullable().optional(),
    maxScore: z.number().nullable().optional(),
    percentageScore: z.number().nullable().optional(),
    severity: z.string().optional(),
    itemResponses: z.array(z.number()).optional(),
  })
  .passthrough();
export const functionalScoresSchema = z.array(functionalScoreEntrySchema);

// Mirrors `NeurologicalFindings` from NeurologicalPanel.tsx, which
// now produces a concrete structured neuro exam (Task #1276) — deep
// tendon reflexes, dermatome sensation, and myotome motor grades,
// each tested per side. Before this the Observation & Neurological
// section only wrote the free-text posturalFindings / gaitFindings
// columns, so this field had to stay an open passthrough object.
//
// Same legacy-tolerant + passthrough pattern as the other #1214
// schemas:
//   - The three arrays are each OPTIONAL so a row saved before the
//     panel existed (or with only one sub-grid filled) still parses
//     and re-saves cleanly.
//   - Per-cell `left`/`right` are nullable+optional (a "—" cell).
//   - `.passthrough()` at both the entry and container level keeps
//     forward-compatible extra keys instead of stripping them.
const REFLEX_GRADES = ["0", "1+", "2+", "3+", "4+"] as const;
export const reflexEntrySchema = z
  .object({
    reflex: z.string(),
    left: z.enum(REFLEX_GRADES).nullable().optional(),
    right: z.enum(REFLEX_GRADES).nullable().optional(),
  })
  .passthrough();

const SENSATION_STATUSES = ["normal", "reduced", "absent", "altered"] as const;
export const dermatomeEntrySchema = z
  .object({
    level: z.string(),
    left: z.enum(SENSATION_STATUSES).nullable().optional(),
    right: z.enum(SENSATION_STATUSES).nullable().optional(),
  })
  .passthrough();

export const myotomeEntrySchema = z
  .object({
    level: z.string(),
    left: z.number().nullable().optional(),
    right: z.number().nullable().optional(),
  })
  .passthrough();

export const neurologicalFindingsSchema = z
  .object({
    reflexes: z.array(reflexEntrySchema).optional(),
    dermatomes: z.array(dermatomeEntrySchema).optional(),
    myotomes: z.array(myotomeEntrySchema).optional(),
  })
  .passthrough();

function getOrgId(req: any): number {
  const id = Number(req.user?.orgId);
  if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error("missing orgId"), { status: 401 });
  return id;
}

/**
 * Verify the caller may access the given episode (org + branch
 * scope). Returns the episode row, or null if not visible. Used by
 * every assessment handler so the assessment row inherits the
 * episode's branch isolation without storing branch_id twice.
 */
async function loadVisibleEpisode(req: any, episodeId: number): Promise<{
  id: number;
  orgId: number;
  branchId: number | null;
  patientId: number;
} | null> {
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

// ── GET /assessments/episode/:episodeId ───────────────────────────
router.get(
  "/physio/assessments/episode/:episodeId",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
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
        .from(physioInitialAssessmentsTable)
        .where(
          and(
            eq(physioInitialAssessmentsTable.episodeId, episodeId),
            eq(physioInitialAssessmentsTable.orgId, ep.orgId),
          ),
        )
        .orderBy(desc(physioInitialAssessmentsTable.assessmentDate));
      res.json({ assessments: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio assessments list failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENTS_LIST_FAILED" });
    }
  },
);

// ── POST /assessments ────────────────────────────────────────────
const createBody = z
  .object({
    episodeId: z.number().int().positive(),
    assessmentType: z.enum(ASSESSMENT_TYPES).default("initial"),
    chiefComplaint: z.string().optional(),
    onsetDate: z.string().optional(),
    onsetType: z.enum(ONSET_TYPES).optional(),
    durationWeeks: z.number().int().min(0).optional(),
    painScoreNrs: z.number().int().min(0).max(10).optional(),
    bodyChartData: bodyChartDataSchema.optional(),
    aggravatingFactors: z.string().optional(),
    easingFactors: z.string().optional(),
    previousEpisodes: z.boolean().optional(),
    previousPhysio: z.boolean().optional(),
    previousPhysioOutcome: z.string().optional(),
    redFlags: flagsSchema.optional(),
    yellowFlags: flagsSchema.optional(),
    posturalFindings: z.string().optional(),
    gaitFindings: z.string().optional(),
    romMeasurements: romMeasurementsSchema.optional(),
    strengthTesting: strengthTestingSchema.optional(),
    specialTests: specialTestsSchema.optional(),
    neurologicalFindings: neurologicalFindingsSchema.optional(),
    functionalScores: functionalScoresSchema.optional(),
    clinicalImpression: z.string().optional(),
    physioDiagnosis: z.string().optional(),
    icd10Suggestion: z.string().max(20).optional(),
    precautions: z.string().optional(),
    contraindications: z.string().optional(),
    physioId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/assessments",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "create"),
  async (req, res) => {
    try {
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const ep = await loadVisibleEpisode(req, parsed.data.episodeId);
      if (!ep) { res.status(404).json({ code: "EPISODE_NOT_FOUND" }); return; }
      const [row] = await db
        .insert(physioInitialAssessmentsTable)
        .values({
          orgId: ep.orgId,
          episodeId: ep.id,
          patientId: ep.patientId,
          physioId: parsed.data.physioId ?? req.user?.userId ?? null,
          assessmentType: parsed.data.assessmentType,
          chiefComplaint: parsed.data.chiefComplaint,
          onsetDate: parsed.data.onsetDate,
          onsetType: parsed.data.onsetType,
          durationWeeks: parsed.data.durationWeeks,
          painScoreNrs: parsed.data.painScoreNrs,
          bodyChartData: parsed.data.bodyChartData as any,
          aggravatingFactors: parsed.data.aggravatingFactors,
          easingFactors: parsed.data.easingFactors,
          previousEpisodes: parsed.data.previousEpisodes,
          previousPhysio: parsed.data.previousPhysio,
          previousPhysioOutcome: parsed.data.previousPhysioOutcome,
          redFlags: parsed.data.redFlags as any,
          yellowFlags: parsed.data.yellowFlags as any,
          posturalFindings: parsed.data.posturalFindings,
          gaitFindings: parsed.data.gaitFindings,
          romMeasurements: parsed.data.romMeasurements as any,
          strengthTesting: parsed.data.strengthTesting as any,
          specialTests: parsed.data.specialTests as any,
          neurologicalFindings: parsed.data.neurologicalFindings as any,
          functionalScores: parsed.data.functionalScores as any,
          clinicalImpression: parsed.data.clinicalImpression,
          physioDiagnosis: parsed.data.physioDiagnosis,
          icd10Suggestion: parsed.data.icd10Suggestion,
          precautions: parsed.data.precautions,
          contraindications: parsed.data.contraindications,
        } as any)
        .returning();
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio assessment create failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENT_CREATE_FAILED" });
    }
  },
);

// ── GET /assessments/:id ─────────────────────────────────────────
router.get(
  "/physio/assessments/:id",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      const orgId = getOrgId(req);
      const id = Number(raw);
      const [row] = await db
        .select()
        .from(physioInitialAssessmentsTable)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Branch-scope check via parent episode.
      const ep = await loadVisibleEpisode(req, row.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Best-effort header enrichment for the printable report
      // (Task #1055). Resolved the same way the discharge letter does:
      // patient name + MRN from `patients`, signing physio name from
      // `doctors` keyed by the assessment's physioId. Failures are
      // non-fatal — the client falls back to the numeric IDs so the
      // record still renders if a lookup row is missing.
      let patientName: string | null = null;
      let patientMrn: string | null = null;
      let physioName: string | null = null;
      try {
        const [pat] = await db
          .select({
            firstName: patientsTable.firstName,
            lastName: patientsTable.lastName,
            mrn: patientsTable.mrn,
          })
          .from(patientsTable)
          .where(eq(patientsTable.id, row.patientId))
          .limit(1);
        if (pat) {
          patientName = `${pat.firstName ?? ""} ${pat.lastName ?? ""}`.trim() || null;
          patientMrn = pat.mrn ?? null;
        }
        if (row.physioId) {
          const [doc] = await db
            .select({
              firstName: doctorsTable.firstName,
              lastName: doctorsTable.lastName,
            })
            .from(doctorsTable)
            .where(eq(doctorsTable.id, row.physioId))
            .limit(1);
          if (doc) {
            physioName = `${doc.firstName ?? ""} ${doc.lastName ?? ""}`.trim() || null;
          }
        }
      } catch (enrichErr) {
        req.log?.warn?.({ err: enrichErr }, "physio assessment header enrichment failed");
      }
      res.json({ ...row, patientName, patientMrn, physioName });
    } catch (err) {
      req.log?.error?.({ err }, "physio assessment get failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENT_GET_FAILED" });
    }
  },
);

// ── PUT /assessments/:id ─────────────────────────────────────────
const updateBody = z
  .object({
    episodeId: z.number().int().positive().optional(),
    assessmentType: z.enum(ASSESSMENT_TYPES).optional(),
    chiefComplaint: z.string().nullable().optional(),
    onsetDate: z.string().nullable().optional(),
    onsetType: z.enum(ONSET_TYPES).nullable().optional(),
    durationWeeks: z.number().int().min(0).nullable().optional(),
    painScoreNrs: z.number().int().min(0).max(10).nullable().optional(),
    bodyChartData: bodyChartDataSchema.nullable().optional(),
    aggravatingFactors: z.string().nullable().optional(),
    easingFactors: z.string().nullable().optional(),
    previousEpisodes: z.boolean().nullable().optional(),
    previousPhysio: z.boolean().nullable().optional(),
    previousPhysioOutcome: z.string().nullable().optional(),
    redFlags: flagsSchema.nullable().optional(),
    yellowFlags: flagsSchema.nullable().optional(),
    posturalFindings: z.string().nullable().optional(),
    gaitFindings: z.string().nullable().optional(),
    romMeasurements: romMeasurementsSchema.nullable().optional(),
    strengthTesting: strengthTestingSchema.nullable().optional(),
    specialTests: specialTestsSchema.nullable().optional(),
    neurologicalFindings: neurologicalFindingsSchema.nullable().optional(),
    functionalScores: functionalScoresSchema.nullable().optional(),
    clinicalImpression: z.string().nullable().optional(),
    physioDiagnosis: z.string().nullable().optional(),
    icd10Suggestion: z.string().max(20).nullable().optional(),
    precautions: z.string().nullable().optional(),
    contraindications: z.string().nullable().optional(),
    physioId: z.number().int().positive().nullable().optional(),
  })
  .strict();

router.put(
  "/physio/assessments/:id",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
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
      const [existing] = await db
        .select({
          id: physioInitialAssessmentsTable.id,
          episodeId: physioInitialAssessmentsTable.episodeId,
          signedAt: physioInitialAssessmentsTable.signedAt,
        })
        .from(physioInitialAssessmentsTable)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.signedAt) {
        res.status(409).json({ code: "ASSESSMENT_LOCKED", message: "signed assessments are immutable" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      const fields: Array<keyof typeof parsed.data> = [
        "assessmentType", "chiefComplaint", "onsetDate", "onsetType",
        "durationWeeks", "painScoreNrs", "bodyChartData", "aggravatingFactors",
        "easingFactors", "previousEpisodes", "previousPhysio",
        "previousPhysioOutcome", "redFlags", "yellowFlags", "posturalFindings",
        "gaitFindings", "romMeasurements", "strengthTesting", "specialTests",
        "neurologicalFindings", "functionalScores", "clinicalImpression",
        "physioDiagnosis", "icd10Suggestion", "precautions", "contraindications",
      ];
      for (const k of fields) {
        if (parsed.data[k] !== undefined) patch[k as string] = parsed.data[k] as any;
      }
      const [row] = await db
        .update(physioInitialAssessmentsTable)
        .set(patch as any)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio assessment update failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENT_UPDATE_FAILED" });
    }
  },
);

// ── POST /assessments/:id/sign ───────────────────────────────────
router.post(
  "/physio/assessments/:id/sign",
  requireAuth,
  requireRbac("physio", "physio_assessments", null, "edit"),
  async (req, res) => {
    try {
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const [existing] = await db
        .select({
          id: physioInitialAssessmentsTable.id,
          episodeId: physioInitialAssessmentsTable.episodeId,
          signedAt: physioInitialAssessmentsTable.signedAt,
          physioDiagnosis: physioInitialAssessmentsTable.physioDiagnosis,
          clinicalImpression: physioInitialAssessmentsTable.clinicalImpression,
        })
        .from(physioInitialAssessmentsTable)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .limit(1);
      if (!existing) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      if (existing.signedAt) {
        res.status(409).json({ code: "ALREADY_SIGNED" });
        return;
      }
      const ep = await loadVisibleEpisode(req, existing.episodeId);
      if (!ep) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      // Sign-off gate: require at least one of physio_diagnosis or
      // clinical_impression so we don't lock empty stubs.
      if (!existing.physioDiagnosis && !existing.clinicalImpression) {
        res.status(422).json({ code: "ASSESSMENT_INCOMPLETE", message: "physio_diagnosis or clinical_impression required" });
        return;
      }
      const [row] = await db
        .update(physioInitialAssessmentsTable)
        .set({ signedAt: new Date(), updatedAt: new Date() } as any)
        .where(
          and(
            eq(physioInitialAssessmentsTable.id, id),
            eq(physioInitialAssessmentsTable.orgId, orgId),
          ),
        )
        .returning();
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio assessment sign failed");
      res.status(500).json({ code: "PHYSIO_ASSESSMENT_SIGN_FAILED" });
    }
  },
);

export default router;
