import { requireAuth } from "../middleware/auth";
import { Router, type IRouter } from "express";
import { eq, and } from "drizzle-orm";
import { db, doctorsTable, departmentsTable } from "@workspace/db";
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

export default router;
