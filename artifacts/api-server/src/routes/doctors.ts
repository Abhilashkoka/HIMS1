import { requireAuth } from "../middleware/auth";
import { Router, type IRouter } from "express";
import { eq, and } from "drizzle-orm";
import { db, doctorsTable, departmentsTable, pool } from "@workspace/db";
import {
  resolveRequestBranchScope,
  branchScopeWhereNullable,
  isBranchAllowed,
} from "../lib/branch-scope";
import {
  ListDoctorsQueryParams,
  ListDoctorsResponse,
  CreateDoctorBody,
  GetDoctorParams,
  GetDoctorResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/doctors", requireAuth, async (req, res): Promise<void> => {
  const params = ListDoctorsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const conditions: any[] = [];
  if (params.data.departmentId) conditions.push(eq(doctorsTable.departmentId, params.data.departmentId));

  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhereNullable(doctorsTable.branchId, scope);
  if (branchClause) conditions.push(branchClause);

  const baseQuery = db
    .select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
      specialization: doctorsTable.specialization,
      departmentId: doctorsTable.departmentId,
      departmentName: departmentsTable.name,
      phone: doctorsTable.phone,
      email: doctorsTable.email,
      licenseNumber: doctorsTable.licenseNumber,
      isAvailable: doctorsTable.isAvailable,
      createdAt: doctorsTable.createdAt,
    })
    .from(doctorsTable)
    .leftJoin(departmentsTable, eq(doctorsTable.departmentId, departmentsTable.id));

  const doctors = conditions.length > 0
    ? await baseQuery.where(conditions.length === 1 ? conditions[0] : and(...conditions))
    : await baseQuery;
  res.json(ListDoctorsResponse.parse(doctors));
});

router.post("/doctors", requireAuth, async (req, res): Promise<void> => {
  const parsed = CreateDoctorBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const u = (req as any).user || {};
  const insertVals: any = { ...parsed.data };
  if (u.orgId != null) insertVals.orgId = u.orgId;
  if (u.entityId != null) insertVals.entityId = u.entityId;
  if (u.branchId != null) insertVals.branchId = u.branchId;

  const [doctor] = await db.insert(doctorsTable).values(insertVals).returning();
  res.status(201).json(doctor);
});

router.get("/doctors/:id", requireAuth, async (req, res): Promise<void> => {
  const params = GetDoctorParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [doctor] = await db
    .select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
      specialization: doctorsTable.specialization,
      departmentId: doctorsTable.departmentId,
      departmentName: departmentsTable.name,
      phone: doctorsTable.phone,
      email: doctorsTable.email,
      licenseNumber: doctorsTable.licenseNumber,
      isAvailable: doctorsTable.isAvailable,
      branchId: doctorsTable.branchId,
      createdAt: doctorsTable.createdAt,
    })
    .from(doctorsTable)
    .leftJoin(departmentsTable, eq(doctorsTable.departmentId, departmentsTable.id))
    .where(eq(doctorsTable.id, params.data.id));

  if (!doctor) {
    res.status(404).json({ error: "Doctor not found" });
    return;
  }

  const scope = resolveRequestBranchScope(req);
  if (scope !== null && doctor.branchId != null && !isBranchAllowed(scope, doctor.branchId)) {
    res.status(403).json({ error: "Doctor is in another branch" });
    return;
  }

  res.json(GetDoctorResponse.parse(doctor));
});

// Tables that reference doctors.id via FK. Used to safely block delete and
// to surface a useful breakdown to the user when records still reference a doctor.
const DOCTOR_REFS: { table: string; label: string }[] = [
  { table: "appointments", label: "appointments" },
  { table: "opd_visits", label: "OPD visits" },
  { table: "opd_queue", label: "OPD queue entries" },
  { table: "ipd_admissions", label: "IPD admissions" },
  { table: "prescriptions", label: "prescriptions" },
  { table: "lab_reports", label: "lab reports" },
  { table: "path_orders", label: "pathology orders" },
  { table: "ot_bookings", label: "OT bookings" },
  { table: "preauth_requests", label: "pre-auth requests" },
  { table: "patient_bills", label: "patient bills" },
  { table: "hr_employees", label: "HR employee records" },
];

router.delete("/doctors/:id", requireAuth, async (req, res): Promise<void> => {
  const params = GetDoctorParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const id = params.data.id;
  const u = (req as any).user || {};
  const role = u.role;

  if (!["super_admin", "org_admin", "branch_admin"].includes(role)) {
    res.status(403).json({ error: "You do not have permission to delete doctors" });
    return;
  }

  const [doctor] = await db
    .select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
      branchId: doctorsTable.branchId,
      orgId: doctorsTable.orgId,
    })
    .from(doctorsTable)
    .where(eq(doctorsTable.id, id));

  if (!doctor) {
    res.status(404).json({ error: "Doctor not found" });
    return;
  }

  if (role !== "super_admin" && u.orgId != null && doctor.orgId != null && doctor.orgId !== u.orgId) {
    res.status(403).json({ error: "Doctor belongs to another organization" });
    return;
  }
  const scope = resolveRequestBranchScope(req);
  if (scope !== null && doctor.branchId != null && !isBranchAllowed(scope, doctor.branchId)) {
    res.status(403).json({ error: "Doctor is in another branch" });
    return;
  }

  // Check for blocking references across all tables in parallel.
  const counts = await Promise.all(
    DOCTOR_REFS.map(async (ref) => {
      try {
        const r = await pool.query(`SELECT COUNT(*)::int AS c FROM ${ref.table} WHERE doctor_id = $1`, [id]);
        return { ...ref, count: r.rows[0]?.c ?? 0 };
      } catch {
        return { ...ref, count: 0 };
      }
    })
  );
  const blocking = counts.filter((c) => c.count > 0);

  if (blocking.length > 0) {
    const total = blocking.reduce((s, b) => s + b.count, 0);
    res.status(409).json({
      error: "Cannot delete doctor with linked records",
      message: `Dr. ${doctor.firstName} ${doctor.lastName} has ${total} linked record(s). Reassign or remove them first.`,
      references: blocking.map((b) => ({ type: b.label, count: b.count })),
    });
    return;
  }

  await db.delete(doctorsTable).where(eq(doctorsTable.id, id));
  res.json({ success: true, deletedId: id });
});

export default router;
