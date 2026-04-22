import { requireAuth } from "../middleware/auth";
import { Router, type IRouter } from "express";
import { db, departmentsTable } from "@workspace/db";
import { resolveRequestBranchScope, branchScopeWhereNullable } from "../lib/branch-scope";
import {
  ListDepartmentsResponse,
  CreateDepartmentBody,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/departments", requireAuth, async (req, res): Promise<void> => {
  const scope = resolveRequestBranchScope(req);
  const clause = branchScopeWhereNullable(departmentsTable.branchId, scope);
  const departments = clause
    ? await db.select().from(departmentsTable).where(clause)
    : await db.select().from(departmentsTable);
  res.json(ListDepartmentsResponse.parse(departments));
});

router.post("/departments", requireAuth, async (req, res): Promise<void> => {
  const parsed = CreateDepartmentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const u = (req as any).user || {};
  const insertVals: any = { ...parsed.data };
  if (u.orgId != null) insertVals.orgId = u.orgId;
  if (u.entityId != null) insertVals.entityId = u.entityId;
  if (u.branchId != null) insertVals.branchId = u.branchId;

  const [dept] = await db.insert(departmentsTable).values(insertVals).returning();
  res.status(201).json(dept);
});

export default router;
