import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, desc, sql, and } from "drizzle-orm";
import { db, ipdAdmissionsTable, bedsTable, wardsTable, patientsTable, doctorsTable, activityLogTable, casesTable } from "@workspace/db";
import { branchScopeWhere } from "../lib/branch-scope";
import { checkBillingClearanceForDischarge } from "./ipd-advance-deposits";
import {
  emitAdmissionCreated,
  emitAdmissionDischarged,
  emitAdmissionTransferred,
} from "../services/public-api/domain-events";
import { paramId } from "../lib/query";

async function checkTpaClearanceForDischarge(admissionId: number): Promise<{ cleared: boolean; message: string }> {
  try {
    const tableCheck = await db.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_name = 'admission_insurance_links'
      ) as table_exists
    `);
    const tableExists = (tableCheck.rows[0] as { table_exists: boolean }).table_exists;
    if (!tableExists) {
      return { cleared: true, message: "Insurance linking not configured — TPA clearance not required" };
    }

    const link = await db.execute(sql`
      SELECT id FROM admission_insurance_links
      WHERE admission_id = ${admissionId}
      LIMIT 1
    `);
    if (link.rows.length === 0) {
      return { cleared: true, message: "No active insurance link — TPA clearance not required" };
    }

    const clearance = await db.execute(sql`
      SELECT clearance_status FROM tpa_discharge_clearances
      WHERE admission_id = ${admissionId}
      ORDER BY created_at DESC LIMIT 1
    `);
    if (clearance.rows.length === 0) {
      return { cleared: false, message: "TPA discharge clearance is required before discharging an insured patient. Use POST /api/ipd/discharge/tpa-clearance first." };
    }
    const status = (clearance.rows[0] as { clearance_status: string }).clearance_status;
    if (status !== 'approved') {
      return { cleared: false, message: `TPA discharge clearance is '${status}'. Discharge requires approved clearance.` };
    }
    return { cleared: true, message: "TPA clearance approved" };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { cleared: false, message: `Failed to verify TPA clearance: ${msg}. Discharge blocked until clearance can be verified.` };
  }
}
import {
  ListIpdAdmissionsQueryParams,
  ListIpdAdmissionsResponse,
  CreateIpdAdmissionBody,
  GetIpdAdmissionParams,
  GetIpdAdmissionResponse,
  UpdateIpdAdmissionParams,
  UpdateIpdAdmissionBody,
  UpdateIpdAdmissionResponse,
  ListBedsQueryParams,
  ListBedsResponse,
  CreateBedBody,
  UpdateBedParams,
  UpdateBedBody,
  UpdateBedResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/ipd/admissions", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListIpdAdmissionsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const conditions = [];
  if (params.data.status) conditions.push(eq(ipdAdmissionsTable.status, params.data.status));
  // Branch scoping: filter admissions to wards in the user's allowed branches.
  // Org/super admins (allowedBranchIds === null) see all branches.
  // Bedless admissions (no bed/ward) fall back to ipd_admissions.branch_id so
  // branch-scoped users still see admissions created without a bed by admins.
  const allowedBranches = req.allowedBranchIds ?? null;
  if (allowedBranches !== null) {
    if (allowedBranches.length === 0) {
      conditions.push(sql`FALSE`);
    } else {
      conditions.push(sql`COALESCE(${wardsTable.branchId}, ipd_admissions.branch_id) = ANY(ARRAY[${sql.join(allowedBranches.map(id => sql`${id}`), sql`, `)}]::int[])`);
    }
  }

  const baseQuery = db
    .select({
      id: ipdAdmissionsTable.id,
      patientId: ipdAdmissionsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      caseId: ipdAdmissionsTable.caseId,
      caseNumber: casesTable.caseNumber,
      doctorId: ipdAdmissionsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      bedId: ipdAdmissionsTable.bedId,
      bedNumber: bedsTable.bedNumber,
      wardName: wardsTable.name,
      admissionDate: ipdAdmissionsTable.admissionDate,
      dischargeDate: ipdAdmissionsTable.dischargeDate,
      diagnosis: ipdAdmissionsTable.diagnosis,
      status: ipdAdmissionsTable.status,
      notes: ipdAdmissionsTable.notes,
      createdAt: ipdAdmissionsTable.createdAt,
      updatedAt: ipdAdmissionsTable.updatedAt,
    })
    .from(ipdAdmissionsTable)
    .leftJoin(patientsTable, eq(ipdAdmissionsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(ipdAdmissionsTable.doctorId, doctorsTable.id))
    .leftJoin(bedsTable, eq(ipdAdmissionsTable.bedId, bedsTable.id))
    .leftJoin(wardsTable, eq(bedsTable.wardId, wardsTable.id))
    .leftJoin(casesTable, eq(ipdAdmissionsTable.caseId, casesTable.id))
    .orderBy(desc(ipdAdmissionsTable.admissionDate));

  const admissions = conditions.length > 0
    ? await baseQuery.where(and(...conditions))
    : await baseQuery;

  res.json(ListIpdAdmissionsResponse.parse(admissions));
});

router.post("/ipd/admissions", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = CreateIpdAdmissionBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // Branch scope check: if a bed is supplied, the user must be allowed to admit at that bed's branch.
  // We also pull the ward name so the created emit can derive the care level
  // for partners reconciling acuity on admission (consistent with the
  // care-level fields on admission.transferred / admission.discharged).
  let admissionBranchId: number | null = null;
  let admissionWardName: string | null = null;
  if (parsed.data.bedId != null) {
    const [target] = await db
      .select({ branchId: wardsTable.branchId, wardName: wardsTable.name })
      .from(bedsTable)
      .innerJoin(wardsTable, eq(bedsTable.wardId, wardsTable.id))
      .where(eq(bedsTable.id, parsed.data.bedId));
    if (!target) {
      res.status(404).json({ error: "Bed not found" });
      return;
    }
    if (!assertBranchAllowed(req, res, target.branchId)) return;
    admissionBranchId = target.branchId ?? null;
    admissionWardName = target.wardName ?? null;
  } else {
    // Branch-scoped users (non-admins) cannot create bed-less admissions:
    // without a bed there is no branch attribution and they would lose
    // visibility on subsequent reads/updates.
    const isAdmin = req.user?.role === "super_admin" || req.user?.role === "org_admin";
    if (!isAdmin) {
      res.status(400).json({ error: "bedId is required when creating an admission as a branch-scoped user" });
      return;
    }
  }

  const seqResult = await db.execute(sql`SELECT nextval('case_number_seq') as seq`);
  const nextCaseNum = `CASE-${String(Number(seqResult.rows[0].seq)).padStart(5, "0")}`;
  const [newCase] = await db.insert(casesTable).values({
    caseNumber: nextCaseNum,
    patientId: parsed.data.patientId,
    type: "ipd",
  }).returning();

  const [admission] = await db.insert(ipdAdmissionsTable).values({
    patientId: parsed.data.patientId,
    doctorId: parsed.data.doctorId,
    caseId: newCase.id,
    bedId: parsed.data.bedId,
    diagnosis: parsed.data.diagnosis,
    notes: parsed.data.notes,
  }).returning();

  if (parsed.data.bedId) {
    await db.update(bedsTable).set({ status: "occupied", patientId: parsed.data.patientId }).where(eq(bedsTable.id, parsed.data.bedId));
  }

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
  await db.insert(activityLogTable).values({
    type: "admission",
    description: `Patient ${patient?.firstName} ${patient?.lastName} admitted to IPD`,
    patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
  });

  emitAdmissionCreated({
    orgId: Number(req.user?.orgId ?? 0),
    admission: {
      id: admission.id,
      patient_id: admission.patientId,
      doctor_id: admission.doctorId,
      case_id: admission.caseId,
      bed_id: admission.bedId,
      branch_id: admissionBranchId,
      admission_date: admission.admissionDate,
    },
    wardName: admissionWardName,
  });

  res.status(201).json(admission);
});

router.get("/ipd/admissions/:id", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetIpdAdmissionParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [admission] = await db
    .select({
      id: ipdAdmissionsTable.id,
      patientId: ipdAdmissionsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      caseId: ipdAdmissionsTable.caseId,
      caseNumber: casesTable.caseNumber,
      doctorId: ipdAdmissionsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      bedId: ipdAdmissionsTable.bedId,
      bedNumber: bedsTable.bedNumber,
      wardName: wardsTable.name,
      branchId: sql<number | null>`COALESCE(${wardsTable.branchId}, ipd_admissions.branch_id)`,
      admissionDate: ipdAdmissionsTable.admissionDate,
      dischargeDate: ipdAdmissionsTable.dischargeDate,
      diagnosis: ipdAdmissionsTable.diagnosis,
      status: ipdAdmissionsTable.status,
      notes: ipdAdmissionsTable.notes,
      createdAt: ipdAdmissionsTable.createdAt,
      updatedAt: ipdAdmissionsTable.updatedAt,
    })
    .from(ipdAdmissionsTable)
    .leftJoin(patientsTable, eq(ipdAdmissionsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(ipdAdmissionsTable.doctorId, doctorsTable.id))
    .leftJoin(bedsTable, eq(ipdAdmissionsTable.bedId, bedsTable.id))
    .leftJoin(wardsTable, eq(bedsTable.wardId, wardsTable.id))
    .leftJoin(casesTable, eq(ipdAdmissionsTable.caseId, casesTable.id))
    .where(eq(ipdAdmissionsTable.id, params.data.id));

  if (!admission) {
    res.status(404).json({ error: "Admission not found" });
    return;
  }

  // Branch scope: hide admissions outside the caller's allowed branches.
  // Treat unknown branch (no bed/ward) as not-visible for scoped users.
  if (!assertBranchAllowed(req, res, admission.branchId)) return;

  const { branchId: _branchId, ...rest } = admission;
  res.json(GetIpdAdmissionResponse.parse(rest));
});

router.patch("/ipd/admissions/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdateIpdAdmissionParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateIpdAdmissionBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // Branch scope: load admission with its branch (via bed -> ward) and gate.
  // We also pull the OLD ward name so the transfer emit can derive the
  // pre-transfer care level for partners filtering on acuity changes
  // (ICU step-up / step-down vs intra-ward bed swaps).
  const [existingAdm] = await db
    .select({
      id: ipdAdmissionsTable.id,
      bedId: ipdAdmissionsTable.bedId,
      branchId: sql<number | null>`COALESCE(${wardsTable.branchId}, ipd_admissions.branch_id)`,
      wardName: wardsTable.name,
    })
    .from(ipdAdmissionsTable)
    .leftJoin(bedsTable, eq(ipdAdmissionsTable.bedId, bedsTable.id))
    .leftJoin(wardsTable, eq(bedsTable.wardId, wardsTable.id))
    .where(eq(ipdAdmissionsTable.id, params.data.id));
  if (!existingAdm) {
    res.status(404).json({ error: "Admission not found" });
    return;
  }
  if (!assertBranchAllowed(req, res, existingAdm.branchId)) return;

  // If the update reassigns the bed, the new bed's branch must also be in scope.
  const isBedReassignment =
    parsed.data.bedId !== undefined && parsed.data.bedId !== existingAdm.bedId;
  let newBranchIdForTransfer: number | null = null;
  let newWardNameForTransfer: string | null = null;
  if (isBedReassignment) {
    if (parsed.data.bedId == null) {
      const isAdmin = req.user?.role === "super_admin" || req.user?.role === "org_admin";
      if (!isAdmin) {
        res.status(400).json({ error: "Cannot clear bedId on a branch-scoped admission" });
        return;
      }
      newBranchIdForTransfer = null;
      newWardNameForTransfer = null;
    } else {
      const [newBed] = await db
        .select({ branchId: wardsTable.branchId, wardName: wardsTable.name })
        .from(bedsTable)
        .innerJoin(wardsTable, eq(bedsTable.wardId, wardsTable.id))
        .where(eq(bedsTable.id, parsed.data.bedId));
      if (!newBed) {
        res.status(404).json({ error: "Target bed not found" });
        return;
      }
      if (!assertBranchAllowed(req, res, newBed.branchId)) return;
      newBranchIdForTransfer = newBed.branchId ?? null;
      newWardNameForTransfer = newBed.wardName ?? null;
    }
  }

  const updates: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.dischargeDate) {
    updates.dischargeDate = new Date(parsed.data.dischargeDate);
  }
  if (parsed.data.status === "discharged") {
    const tpaClearance = await checkTpaClearanceForDischarge(params.data.id);
    if (!tpaClearance.cleared) {
      res.status(403).json({ error: tpaClearance.message });
      return;
    }

    const billingClearance = await checkBillingClearanceForDischarge(params.data.id);
    if (!billingClearance.cleared) {
      res.status(403).json({ error: billingClearance.message });
      return;
    }

    updates.dischargeDate = updates.dischargeDate || new Date();
    const [existing] = await db.select().from(ipdAdmissionsTable).where(eq(ipdAdmissionsTable.id, params.data.id));
    if (existing?.bedId) {
      await db.update(bedsTable).set({ status: "available", patientId: null }).where(eq(bedsTable.id, existing.bedId));
    }
  }

  const [admission] = await db.update(ipdAdmissionsTable).set(updates).where(eq(ipdAdmissionsTable.id, params.data.id)).returning();
  if (!admission) {
    res.status(404).json({ error: "Admission not found" });
    return;
  }

  if (isBedReassignment) {
    emitAdmissionTransferred({
      orgId: Number(req.user?.orgId ?? 0),
      admission: {
        id: admission.id,
        patient_id: admission.patientId,
        doctor_id: admission.doctorId,
        case_id: admission.caseId,
        admission_date: admission.admissionDate,
      },
      oldBedId: existingAdm.bedId ?? null,
      newBedId: admission.bedId ?? null,
      oldBranchId: existingAdm.branchId ?? null,
      newBranchId: newBranchIdForTransfer,
      oldWardName: existingAdm.wardName ?? null,
      newWardName: newWardNameForTransfer,
    });
  }

  if (parsed.data.status === "discharged") {
    emitAdmissionDischarged({
      orgId: Number(req.user?.orgId ?? 0),
      admission: {
        id: admission.id,
        patient_id: admission.patientId,
        doctor_id: admission.doctorId,
        case_id: admission.caseId,
        bed_id: admission.bedId,
        branch_id: existingAdm.branchId ?? null,
        admission_date: admission.admissionDate,
        discharge_date: admission.dischargeDate,
      },
      wardName: existingAdm.wardName ?? null,
    });
  }

  res.json(UpdateIpdAdmissionResponse.parse(admission));
});

router.get("/ipd/beds", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListBedsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const conditions = [];
  if (params.data.wardId) conditions.push(eq(bedsTable.wardId, params.data.wardId));
  if (params.data.status) conditions.push(eq(bedsTable.status, params.data.status));
  // Branch scoping: a bed inherits its branch from its ward.
  const bedBranchClause = branchScopeWhere(wardsTable.branchId, req.allowedBranchIds ?? null);
  if (bedBranchClause) conditions.push(bedBranchClause);

  const baseQuery = db
    .select({
      id: bedsTable.id,
      bedNumber: bedsTable.bedNumber,
      wardId: bedsTable.wardId,
      wardName: wardsTable.name,
      block: wardsTable.block,
      floor: wardsTable.floor,
      status: bedsTable.status,
      patientId: bedsTable.patientId,
      patientName: sql<string>`CASE WHEN ${patientsTable.id} IS NOT NULL THEN concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName}) ELSE NULL END`,
      doctorName: sql<string>`CASE WHEN ${ipdAdmissionsTable.doctorId} IS NOT NULL THEN concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName}) ELSE NULL END`,
      admissionId: ipdAdmissionsTable.id,
    })
    .from(bedsTable)
    .innerJoin(wardsTable, eq(bedsTable.wardId, wardsTable.id))
    .leftJoin(patientsTable, eq(bedsTable.patientId, patientsTable.id))
    .leftJoin(
      ipdAdmissionsTable,
      sql`${ipdAdmissionsTable.bedId} = ${bedsTable.id} AND ${ipdAdmissionsTable.status} = 'admitted'`
    )
    .leftJoin(doctorsTable, eq(ipdAdmissionsTable.doctorId, doctorsTable.id));

  const beds = conditions.length > 0
    ? await baseQuery.where(and(...conditions))
    : await baseQuery;

  res.json(ListBedsResponse.parse(beds));
});

router.post("/ipd/beds", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = CreateBedBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // Branch scope check: a bed inherits its branch from the ward it belongs to.
  const [ward] = await db
    .select({ branchId: wardsTable.branchId })
    .from(wardsTable)
    .where(eq(wardsTable.id, parsed.data.wardId));
  if (!ward) {
    res.status(404).json({ error: "Ward not found" });
    return;
  }
  if (!assertBranchAllowed(req, res, ward.branchId)) return;

  const [bed] = await db.insert(bedsTable).values(parsed.data).returning();
  res.status(201).json(bed);
});

router.patch("/ipd/beds/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdateBedParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateBedBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  // Branch scope: resolve the bed's ward branch and gate.
  const [existingBed] = await db
    .select({ id: bedsTable.id, branchId: wardsTable.branchId })
    .from(bedsTable)
    .innerJoin(wardsTable, eq(bedsTable.wardId, wardsTable.id))
    .where(eq(bedsTable.id, params.data.id));
  if (!existingBed) {
    res.status(404).json({ error: "Bed not found" });
    return;
  }
  if (!assertBranchAllowed(req, res, existingBed.branchId)) return;

  const [bed] = await db.update(bedsTable).set(parsed.data).where(eq(bedsTable.id, params.data.id)).returning();
  if (!bed) {
    res.status(404).json({ error: "Bed not found" });
    return;
  }

  res.json(UpdateBedResponse.parse(bed));
});

// ─────────────────────────────────────────────────────────────────────────────
// Ward CRUD — per-branch bed-layout customization. All endpoints enforce that
// the caller can only see/touch wards belonging to their allowed branches.
// ─────────────────────────────────────────────────────────────────────────────

import { z as wardZod } from "zod";

const wardCreateSchema = wardZod.object({
  name: wardZod.string().min(1).max(100),
  block: wardZod.string().max(50).optional().nullable(),
  floor: wardZod.number().int().optional().nullable(),
  branchId: wardZod.number().int().positive(),
  departmentId: wardZod.number().int().positive().optional().nullable(),
  // Optional: seed N empty beds with auto-numbered prefix in one shot.
  bedCount: wardZod.number().int().min(0).max(100).optional(),
  bedPrefix: wardZod.string().max(20).optional(),
});

const wardUpdateSchema = wardZod.object({
  name: wardZod.string().min(1).max(100).optional(),
  block: wardZod.string().max(50).optional().nullable(),
  floor: wardZod.number().int().optional().nullable(),
  departmentId: wardZod.number().int().positive().optional().nullable(),
});

router.get("/ipd/wards", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const branchIdRaw = req.query.branchId;
  const branchIdFilter = typeof branchIdRaw === "string" && branchIdRaw ? parseInt(branchIdRaw, 10) : null;
  if (branchIdFilter && !assertBranchAllowed(req, res, branchIdFilter)) return;

  const conditions = [];
  const scopeClause = branchScopeWhere(wardsTable.branchId, req.allowedBranchIds ?? null);
  if (scopeClause) conditions.push(scopeClause);
  if (branchIdFilter) conditions.push(eq(wardsTable.branchId, branchIdFilter));

  const baseQuery = db
    .select({
      id: wardsTable.id,
      name: wardsTable.name,
      block: wardsTable.block,
      floor: wardsTable.floor,
      branchId: wardsTable.branchId,
      departmentId: wardsTable.departmentId,
      totalBeds: wardsTable.totalBeds,
      bedCount: sql<number>`(SELECT COUNT(*)::int FROM beds WHERE beds.ward_id = ${wardsTable.id})`,
    })
    .from(wardsTable)
    .orderBy(wardsTable.branchId, wardsTable.block, wardsTable.floor, wardsTable.name);

  const rows = conditions.length > 0
    ? await baseQuery.where(and(...conditions))
    : await baseQuery;
  res.json(rows);
});

router.post("/ipd/wards", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = wardCreateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }
  if (!assertBranchAllowed(req, res, parsed.data.branchId)) return;

  try {
    const { bedCount, bedPrefix, ...wardData } = parsed.data;
    // Atomic ward + initial-beds creation. If the bed insert fails (e.g. unique
    // bed-number violation, constraint error) the ward insert is rolled back so
    // the layout is never left in a half-created state.
    const result = await db.transaction(async (tx) => {
      const [ward] = await tx.insert(wardsTable).values({
        name: wardData.name,
        block: wardData.block ?? null,
        floor: wardData.floor ?? null,
        branchId: wardData.branchId,
        departmentId: wardData.departmentId ?? null,
        totalBeds: bedCount ?? 0,
      }).returning();

      let createdBeds: { id: number }[] = [];
      if (bedCount && bedCount > 0) {
        const prefix = bedPrefix && bedPrefix.length > 0
          ? bedPrefix
          : (ward.block ? `${ward.block}-` : "B-");
        const desiredNumbers = Array.from({ length: bedCount }, (_, i) =>
          `${prefix}${String(i + 1).padStart(2, "0")}`,
        );

        // Pre-check: bed numbers must be unique within the ward we just created
        // (it's brand new, so this should always pass — but it also catches the
        // pathological case of duplicate generated values from a strange prefix).
        const uniq = new Set(desiredNumbers);
        if (uniq.size !== desiredNumbers.length) {
          const e: any = new Error("Generated bed numbers contain duplicates — pick a different prefix.");
          e.statusCode = 409;
          throw e;
        }

        const rows = desiredNumbers.map((bedNumber) => ({
          bedNumber,
          wardId: ward.id,
          status: "available",
        }));
        createdBeds = await tx.insert(bedsTable).values(rows).returning({ id: bedsTable.id });
      }
      return { ward, beds: createdBeds };
    });
    res.status(201).json({ ...result.ward, beds: result.beds });
  } catch (err: any) {
    if (err?.statusCode === 409) {
      res.status(409).json({ error: err.message });
      return;
    }
    if (err?.code === "23505") {
      res.status(409).json({ error: "Duplicate bed number — pick a different prefix or numbering." });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Database error" });
  }
});

router.patch("/ipd/wards/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const parsed = wardUpdateSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const [existing] = await db.select({ branchId: wardsTable.branchId }).from(wardsTable).where(eq(wardsTable.id, id));
  if (!existing) { res.status(404).json({ error: "Ward not found" }); return; }
  if (!assertBranchAllowed(req, res, existing.branchId)) return;

  const [row] = await db.update(wardsTable).set(parsed.data).where(eq(wardsTable.id, id)).returning();
  res.json(row);
});

router.delete("/ipd/wards/:id", requireAuth, requireRbac("ipd",null,null,"delete"), async (req, res): Promise<void> => {
  const id = (paramId(req.params.id) ?? NaN);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const [existing] = await db.select({ branchId: wardsTable.branchId }).from(wardsTable).where(eq(wardsTable.id, id));
  if (!existing) { res.status(404).json({ error: "Ward not found" }); return; }
  if (!assertBranchAllowed(req, res, existing.branchId)) return;

  // Refuse to delete a ward that still has beds — caller should clear beds first
  // (which itself enforces no occupied/admitted beds via existing constraints).
  const [bedCheck] = await db.select({ count: sql<number>`count(*)::int` }).from(bedsTable).where(eq(bedsTable.wardId, id));
  if (bedCheck && bedCheck.count > 0) {
    res.status(409).json({ error: `Cannot delete ward: ${bedCheck.count} bed(s) still attached. Remove beds first.` });
    return;
  }

  await db.delete(wardsTable).where(eq(wardsTable.id, id));
  res.json({ ok: true });
});

export default router;
