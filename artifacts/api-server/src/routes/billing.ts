import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, desc, sql, and } from "drizzle-orm";
import { db, billsTable, patientsTable } from "@workspace/db";

const router: IRouter = Router();

router.get("/bills", requireAuth, requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
  const paymentStatus = req.query.paymentStatus as string | undefined;

  let conditions = [];
  if (patientId) conditions.push(eq(billsTable.patientId, patientId));
  if (paymentStatus) conditions.push(eq(billsTable.paymentStatus, paymentStatus));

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
  const id = parseInt(req.params.id);

  const [bill] = await db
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
    .where(eq(billsTable.id, id));

  if (!bill) {
    res.status(404).json({ error: "Bill not found" });
    return;
  }

  res.json(bill);
});

export default router;
