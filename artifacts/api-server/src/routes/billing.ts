import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, desc, sql, and } from "drizzle-orm";
import { db, billsTable, patientsTable } from "@workspace/db";
import { resolveRequestBranchScope, branchScopeWhereNullable, isBranchAllowed } from "../lib/branch-scope";
import { paramId } from "../lib/query";

const router: IRouter = Router();

// Helper: ensure caller may operate on records for a given patient.
async function patientInScope(req: any, res: any, patientId: number): Promise<boolean> {
  const scope = resolveRequestBranchScope(req);
  if (scope === null) return true;
  const [p] = await db.select({ b: patientsTable.registrationBranchId }).from(patientsTable).where(eq(patientsTable.id, patientId));
  if (!p) { res.status(404).json({ error: "Patient not found" }); return false; }
  if (p.b == null) return true;
  if (!isBranchAllowed(scope, p.b)) { res.status(403).json({ error: "Patient is in another branch" }); return false; }
  return true;
}

router.get("/bills", requireAuth, requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
  const paymentStatus = req.query.paymentStatus as string | undefined;

  const conditions: any[] = [];
  if (patientId) conditions.push(eq(billsTable.patientId, patientId));
  if (paymentStatus) conditions.push(eq(billsTable.paymentStatus, paymentStatus));

  // Branch scope via patient join (bills has no branch_id)
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhereNullable(patientsTable.registrationBranchId, scope);
  if (branchClause) conditions.push(branchClause);

  const baseQuery = db
    .select({
      id: billsTable.id,
      patientId: billsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      billNumber: billsTable.billNumber,
      billType: billsTable.billType,
      items: billsTable.items,
      subtotal: billsTable.subtotal,
      discount: billsTable.discount,
      tax: billsTable.tax,
      totalAmount: billsTable.totalAmount,
      paidAmount: billsTable.paidAmount,
      paymentMode: billsTable.paymentMode,
      paymentStatus: billsTable.paymentStatus,
      notes: billsTable.notes,
      createdAt: billsTable.createdAt,
    })
    .from(billsTable)
    .leftJoin(patientsTable, eq(billsTable.patientId, patientsTable.id))
    .orderBy(desc(billsTable.createdAt));

  const bills = conditions.length > 0
    ? await baseQuery.where(conditions.length === 1 ? conditions[0] : and(...conditions))
    : await baseQuery;

  res.json(bills);
});

router.post("/bills", requireAuth, requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  const { patientId, billType, items, subtotal, discount, tax, totalAmount, paymentMode, paidAmount, notes } = req.body;

  if (!patientId || !(await patientInScope(req, res, Number(patientId)))) return;

  const billCount = await db.select({ count: sql<number>`count(*)` }).from(billsTable);
  const billNumber = `BILL-${String((billCount[0]?.count || 0) + 1).padStart(5, "0")}`;

  const [bill] = await db.insert(billsTable).values({
    patientId,
    billNumber,
    billType: billType || "opd",
    items,
    subtotal,
    discount,
    tax,
    totalAmount,
    paidAmount,
    paymentMode,
    paymentStatus: paidAmount >= totalAmount ? "paid" : paidAmount > 0 ? "partial" : "pending",
    notes,
  }).returning();

  res.status(201).json(bill);
});

router.get("/bills/:id", requireAuth, requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  const id = (paramId(req.params.id) ?? NaN);

  const [bill] = await db
    .select({
      id: billsTable.id,
      patientId: billsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientBranchId: patientsTable.registrationBranchId,
      billNumber: billsTable.billNumber,
      billType: billsTable.billType,
      items: billsTable.items,
      subtotal: billsTable.subtotal,
      discount: billsTable.discount,
      tax: billsTable.tax,
      totalAmount: billsTable.totalAmount,
      paidAmount: billsTable.paidAmount,
      paymentMode: billsTable.paymentMode,
      paymentStatus: billsTable.paymentStatus,
      notes: billsTable.notes,
      createdAt: billsTable.createdAt,
    })
    .from(billsTable)
    .leftJoin(patientsTable, eq(billsTable.patientId, patientsTable.id))
    .where(eq(billsTable.id, id));

  if (!bill) {
    res.status(404).json({ error: "Bill not found" });
    return;
  }

  const scope = resolveRequestBranchScope(req);
  if (scope !== null && bill.patientBranchId != null && !isBranchAllowed(scope, bill.patientBranchId)) {
    res.status(404).json({ error: "Bill not found" });
    return;
  }

  const { patientBranchId, ...out } = bill as any;
  res.json(out);
});

export default router;
