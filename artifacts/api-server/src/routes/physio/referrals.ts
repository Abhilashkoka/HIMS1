/**
 * Physiotherapy & Rehab addon — Referrals router.
 *
 * Endpoints (all auth + physioFeatureGuard + RBAC):
 *   GET    /api/physio/referrals/queue   — triaged queue (priority + age)
 *   GET    /api/physio/referrals         — paginated list with filters
 *   POST   /api/physio/referrals         — create
 *   GET    /api/physio/referrals/:id     — fetch one (branch-scoped)
 *   PUT    /api/physio/referrals/:id     — update mutable fields
 *   POST   /api/physio/referrals/:id/accept  — assign physio + flip status
 */
import { Router } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { physioReferralsTable } from "@workspace/db";
import { and, desc, asc, eq, sql } from "drizzle-orm";
import { requireAuth } from "../../middleware/auth";
import { requireRbac } from "../../middleware/require-permission";
import { ensurePhysioTables } from "../../services/physio/bootstrap";
import { branchScopeWhere, resolveRequestBranchScope } from "../../lib/branch-scope";

const router = Router();

const REFERRAL_SOURCES = ["opd", "ipd", "external", "self", "er"] as const;
const URGENCIES = ["immediate", "urgent", "routine"] as const;
const STATUSES = [
  "pending",
  "accepted",
  "in_progress",
  "discharged",
  "cancelled",
] as const;
const WB_STATUSES = ["NWB", "PWB", "WBAT", "FWB", "NA"] as const;

// UI-facing source groups for the referral queue tabs. The "walk_in"
// group folds the two ad-hoc sources (self-referral + external) into
// one tab, matching the PhysioReferrals page. Kept separate from the
// raw `source` enum so API consumers can still filter by exact source.
const SOURCE_GROUPS = ["all", "opd", "ipd", "walk_in"] as const;
type SourceGroup = (typeof SOURCE_GROUPS)[number];

/** Map a UI source group to the concrete `referral_source` values it covers. */
function sourcesForGroup(group: SourceGroup): readonly (typeof REFERRAL_SOURCES)[number][] {
  switch (group) {
    case "opd":
      return ["opd"];
    case "ipd":
      return ["ipd"];
    case "walk_in":
      return ["self", "external"];
    default:
      return REFERRAL_SOURCES;
  }
}

/** Build the SQL predicate for a source group (null for "all" / no filter). */
function sourceGroupClause(group: SourceGroup | undefined) {
  if (!group || group === "all") return null;
  const sources = sourcesForGroup(group);
  return sql`${physioReferralsTable.referralSource} IN (${sql.join(
    sources.map((s) => sql`${s}`),
    sql`, `,
  )})`;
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

/**
 * Allocate the next per-org referral number (`PHR-YYYY-NNNNN`).
 *
 * Concurrency-safe: we hold a Postgres advisory lock keyed by
 * (org_id, year) for the duration of the COUNT+INSERT, so two
 * concurrent referral creates in the same org cannot read the same
 * count. The unique index `physio_referrals_org_number_uq` is the
 * belt-and-braces backstop.
 */
async function allocateReferralNumber(tx: any, orgId: number): Promise<string> {
  const year = new Date().getUTCFullYear();
  // Stable advisory-lock key derived from a short tag + org + year.
  // pg_advisory_xact_lock takes two int4 args; we use orgId and a
  // year-scoped salt so different orgs/years don't contend.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${orgId}, ${year * 31 + 17})`);
  const prefix = `PHR-${year}-`;
  const r = await tx.execute(sql`
    SELECT COUNT(*)::text AS n FROM physio_referrals
     WHERE org_id = ${orgId} AND referral_number LIKE ${prefix + "%"}
  `);
  const next = Number(r.rows?.[0]?.n ?? 0) + 1;
  return `${prefix}${String(next).padStart(5, "0")}`;
}

// ── GET /referrals/queue ────────────────────────────────────────────
router.get(
  "/physio/referrals/queue",
  requireAuth,
  requireRbac("physio", "physio_referrals", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const conds: any[] = [
        eq(physioReferralsTable.orgId, orgId),
        sql`${physioReferralsTable.referralStatus} IN ('pending','accepted')`,
      ];
      const branchClause = branchScopeWhere(physioReferralsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const rows = await db
        .select()
        .from(physioReferralsTable)
        .where(and(...conds))
        .orderBy(
          sql`CASE ${physioReferralsTable.urgency}
                WHEN 'immediate' THEN 0
                WHEN 'urgent' THEN 1
                WHEN 'routine' THEN 2
                ELSE 9 END ASC`,
          asc(physioReferralsTable.createdAt),
        )
        .limit(200);
      res.json({ referrals: rows });
    } catch (err) {
      req.log?.error?.({ err }, "physio referrals queue failed");
      res.status(500).json({ code: "PHYSIO_REFERRALS_QUEUE_FAILED" });
    }
  },
);

// ── GET /referrals/source-counts ────────────────────────────────────
// Returns referral counts per UI source tab (all/opd/ipd/walk_in),
// honouring the same status/urgency/patient/physio filters as the list
// endpoint. Computed with a single grouped aggregate so the queue tabs
// stay accurate even when the list itself is paginated (only the visible
// page is fetched, but the counts reflect every matching row).
const countsQuery = z.object({
  status: z.enum(STATUSES).optional(),
  urgency: z.enum(URGENCIES).optional(),
  patientId: z.coerce.number().int().positive().optional(),
  assignedPhysioId: z.coerce.number().int().positive().optional(),
});

router.get(
  "/physio/referrals/source-counts",
  requireAuth,
  requireRbac("physio", "physio_referrals", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const q = countsQuery.safeParse(req.query);
      if (!q.success) {
        res.status(400).json({ code: "INVALID_QUERY", details: q.error.format() });
        return;
      }
      const conds: any[] = [eq(physioReferralsTable.orgId, orgId)];
      const branchClause = branchScopeWhere(physioReferralsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      if (q.data.status) conds.push(eq(physioReferralsTable.referralStatus, q.data.status));
      if (q.data.urgency) conds.push(eq(physioReferralsTable.urgency, q.data.urgency));
      if (q.data.patientId) conds.push(eq(physioReferralsTable.patientId, q.data.patientId));
      if (q.data.assignedPhysioId)
        conds.push(eq(physioReferralsTable.assignedPhysioId, q.data.assignedPhysioId));
      const grouped = await db
        .select({
          source: physioReferralsTable.referralSource,
          count: sql<number>`count(*)::int`,
        })
        .from(physioReferralsTable)
        .where(and(...conds))
        .groupBy(physioReferralsTable.referralSource);
      const counts = { all: 0, opd: 0, ipd: 0, walk_in: 0 };
      for (const row of grouped) {
        const n = Number(row.count) || 0;
        counts.all += n;
        if (row.source === "opd") counts.opd += n;
        else if (row.source === "ipd") counts.ipd += n;
        else if (row.source === "self" || row.source === "external") counts.walk_in += n;
      }
      res.json({ counts });
    } catch (err) {
      req.log?.error?.({ err }, "physio referrals source-counts failed");
      res.status(500).json({ code: "PHYSIO_REFERRALS_SOURCE_COUNTS_FAILED" });
    }
  },
);

// ── GET /referrals ──────────────────────────────────────────────────
const listQuery = z.object({
  status: z.enum(STATUSES).optional(),
  source: z.enum(REFERRAL_SOURCES).optional(),
  sourceGroup: z.enum(SOURCE_GROUPS).optional(),
  urgency: z.enum(URGENCIES).optional(),
  patientId: z.coerce.number().int().positive().optional(),
  assignedPhysioId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

router.get(
  "/physio/referrals",
  requireAuth,
  requireRbac("physio", "physio_referrals", null, "view"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const scope = resolveRequestBranchScope(req);
      const q = listQuery.safeParse(req.query);
      if (!q.success) {
        res.status(400).json({ code: "INVALID_QUERY", details: q.error.format() });
        return;
      }
      const conds: any[] = [eq(physioReferralsTable.orgId, orgId)];
      const branchClause = branchScopeWhere(physioReferralsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      if (q.data.status) conds.push(eq(physioReferralsTable.referralStatus, q.data.status));
      if (q.data.source) conds.push(eq(physioReferralsTable.referralSource, q.data.source));
      const groupClause = sourceGroupClause(q.data.sourceGroup);
      if (groupClause) conds.push(groupClause);
      if (q.data.urgency) conds.push(eq(physioReferralsTable.urgency, q.data.urgency));
      if (q.data.patientId) conds.push(eq(physioReferralsTable.patientId, q.data.patientId));
      if (q.data.assignedPhysioId)
        conds.push(eq(physioReferralsTable.assignedPhysioId, q.data.assignedPhysioId));
      const rows = await db
        .select()
        .from(physioReferralsTable)
        .where(and(...conds))
        .orderBy(desc(physioReferralsTable.createdAt))
        .limit(q.data.limit)
        .offset(q.data.offset);
      res.json({ referrals: rows, limit: q.data.limit, offset: q.data.offset });
    } catch (err) {
      req.log?.error?.({ err }, "physio referrals list failed");
      res.status(500).json({ code: "PHYSIO_REFERRALS_LIST_FAILED" });
    }
  },
);

// ── POST /referrals ─────────────────────────────────────────────────
const createBody = z
  .object({
    patientId: z.number().int().positive(),
    uhid: z.string().max(64).optional(),
    referralSource: z.enum(REFERRAL_SOURCES),
    referringDoctorId: z.number().int().positive().optional(),
    referringDept: z.string().max(120).optional(),
    ipdAdmissionId: z.number().int().positive().optional(),
    surgeryId: z.number().int().positive().optional(),
    diagnosis: z.string().optional(),
    icd10Code: z.string().max(20).optional(),
    referralReason: z.string().optional(),
    urgency: z.enum(URGENCIES).default("routine"),
    precautions: z.string().optional(),
    contraindications: z.string().optional(),
    weightBearingStatus: z.enum(WB_STATUSES).optional(),
    romRestrictions: z.unknown().optional(),
    specificInstructions: z.string().optional(),
    branchId: z.number().int().positive().optional(),
  })
  .strict();

router.post(
  "/physio/referrals",
  requireAuth,
  requireRbac("physio", "physio_referrals", null, "create"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const callerBranch = getBranchId(req);
      const parsed = createBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const branchId = parsed.data.branchId ?? callerBranch ?? null;
      const row = await db.transaction(async (tx) => {
        const num = await allocateReferralNumber(tx, orgId);
        const [inserted] = await tx
          .insert(physioReferralsTable)
          .values({
            orgId,
            branchId,
            patientId: parsed.data.patientId,
            uhid: parsed.data.uhid,
            referralNumber: num,
            referralSource: parsed.data.referralSource,
            referringDoctorId: parsed.data.referringDoctorId,
            referringDept: parsed.data.referringDept,
            ipdAdmissionId: parsed.data.ipdAdmissionId,
            surgeryId: parsed.data.surgeryId,
            diagnosis: parsed.data.diagnosis,
            icd10Code: parsed.data.icd10Code,
            referralReason: parsed.data.referralReason,
            urgency: parsed.data.urgency,
            precautions: parsed.data.precautions,
            contraindications: parsed.data.contraindications,
            weightBearingStatus: parsed.data.weightBearingStatus,
            romRestrictions: parsed.data.romRestrictions as any,
            specificInstructions: parsed.data.specificInstructions,
            referralStatus: "pending",
            createdBy: req.user?.userId ?? null,
          } as any)
          .returning();
        return inserted;
      });
      res.status(201).json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio referral create failed");
      res.status(500).json({ code: "PHYSIO_REFERRAL_CREATE_FAILED" });
    }
  },
);

// ── GET /referrals/:id ──────────────────────────────────────────────
router.get(
  "/physio/referrals/:id",
  requireAuth,
  requireRbac("physio", "physio_referrals", null, "view"),
  async (req, res, next) => {
    const raw = String(req.params.id);
    if (!/^\d+$/.test(raw)) { next("route"); return; }
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(raw);
      const scope = resolveRequestBranchScope(req);
      const conds: any[] = [
        eq(physioReferralsTable.id, id),
        eq(physioReferralsTable.orgId, orgId),
      ];
      const branchClause = branchScopeWhere(physioReferralsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const [row] = await db
        .select()
        .from(physioReferralsTable)
        .where(and(...conds))
        .limit(1);
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio referral get failed");
      res.status(500).json({ code: "PHYSIO_REFERRAL_GET_FAILED" });
    }
  },
);

// ── PUT /referrals/:id ──────────────────────────────────────────────
const updateBody = createBody.partial().extend({
  referralStatus: z.enum(STATUSES).optional(),
  assignedPhysioId: z.number().int().positive().nullable().optional(),
});

router.put(
  "/physio/referrals/:id",
  requireAuth,
  requireRbac("physio", "physio_referrals", null, "edit"),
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
      const scope = resolveRequestBranchScope(req);
      const patch: Record<string, unknown> = { updatedAt: new Date() };
      const map: Array<[keyof typeof parsed.data, string]> = [
        ["urgency", "urgency"],
        ["precautions", "precautions"],
        ["contraindications", "contraindications"],
        ["weightBearingStatus", "weightBearingStatus"],
        ["specificInstructions", "specificInstructions"],
        ["diagnosis", "diagnosis"],
        ["icd10Code", "icd10Code"],
        ["referralReason", "referralReason"],
        ["referralStatus", "referralStatus"],
        ["assignedPhysioId", "assignedPhysioId"],
      ];
      for (const [k, col] of map) {
        if (parsed.data[k] !== undefined) patch[col] = parsed.data[k] as any;
      }
      const conds: any[] = [
        eq(physioReferralsTable.id, id),
        eq(physioReferralsTable.orgId, orgId),
      ];
      const branchClause = branchScopeWhere(physioReferralsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const [row] = await db
        .update(physioReferralsTable)
        .set(patch as any)
        .where(and(...conds))
        .returning();
      if (!row) { res.status(404).json({ code: "NOT_FOUND" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio referral update failed");
      res.status(500).json({ code: "PHYSIO_REFERRAL_UPDATE_FAILED" });
    }
  },
);

// ── POST /referrals/:id/accept ──────────────────────────────────────
const acceptBody = z
  .object({ assignedPhysioId: z.number().int().positive() })
  .strict();

router.post(
  "/physio/referrals/:id/accept",
  requireAuth,
  requireRbac("physio", "physio_referrals", null, "edit"),
  async (req, res) => {
    try {
      await ensurePhysioTables();
      const orgId = getOrgId(req);
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ code: "INVALID_ID" }); return; }
      const parsed = acceptBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ code: "INVALID_BODY", details: parsed.error.format() });
        return;
      }
      const scope = resolveRequestBranchScope(req);
      const conds: any[] = [
        eq(physioReferralsTable.id, id),
        eq(physioReferralsTable.orgId, orgId),
        sql`${physioReferralsTable.referralStatus} IN ('pending','accepted')`,
      ];
      const branchClause = branchScopeWhere(physioReferralsTable.branchId, scope);
      if (branchClause) conds.push(branchClause);
      const [row] = await db
        .update(physioReferralsTable)
        .set({
          referralStatus: "accepted",
          assignedPhysioId: parsed.data.assignedPhysioId,
          acceptedAt: new Date(),
          updatedAt: new Date(),
        } as any)
        .where(and(...conds))
        .returning();
      if (!row) { res.status(409).json({ code: "REFERRAL_NOT_ACCEPTABLE" }); return; }
      res.json(row);
    } catch (err) {
      req.log?.error?.({ err }, "physio referral accept failed");
      res.status(500).json({ code: "PHYSIO_REFERRAL_ACCEPT_FAILED" });
    }
  },
);

export default router;
