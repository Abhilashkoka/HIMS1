import { Router, type IRouter } from "express";
import { eq, desc, and, sql, or } from "drizzle-orm";
import { requireAuth, requirePermission, requireRole } from "../middleware/auth";
import { db, patientBillsTable, paymentReceiptsTable, patientsTable, appointmentsTable, appointmentBillsTable, opdPaymentWaiversTable, billingCountersTable, cashShiftsTable } from "@workspace/db";

const router: IRouter = Router();

router.use("/billing/engine", requireAuth, requirePermission("billing"));

const CONCESSION_LIMITS: Record<string, { percent: number; amount: number }> = {
  billing_executive: { percent: 10, amount: 500 },
  billing_cashier: { percent: 10, amount: 500 },
  billing_manager: { percent: 30, amount: 5000 },
  org_admin: { percent: 100, amount: 999999999 },
  super_admin: { percent: 100, amount: 999999999 },
  branch_admin: { percent: 50, amount: 50000 },
};

async function generateBillNumber(branchId?: number): Promise<string> {
  const seqResult = await db.execute(sql`SELECT nextval('patient_bill_seq') as seq`);
  const seq = String((seqResult.rows[0] as any).seq).padStart(4, "0");
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  return `BILL/${year}/${branch}/${seq}`;
}

async function generateReceiptNumber(branchId?: number): Promise<string> {
  const seqResult = await db.execute(sql`SELECT nextval('payment_receipt_seq') as seq`);
  const seq = String((seqResult.rows[0] as any).seq).padStart(4, "0");
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  return `RCP/${year}/${branch}/${seq}`;
}


router.get("/billing/engine/bills", async (req, res): Promise<void> => {
  try {
    const status = req.query.status as string | undefined;
    const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
    const billType = req.query.billType as string | undefined;
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    const offset = (page - 1) * limit;

    let conditions = [sql`pb.is_cancelled = false`];
    if (status && status !== "all") conditions.push(sql`pb.payment_status = ${status}`);
    if (patientId) conditions.push(sql`pb.patient_id = ${patientId}`);
    if (billType && billType !== "all") conditions.push(sql`pb.bill_type = ${billType}`);

    const whereClause = sql.join(conditions, sql` AND `);

    const result = await db.execute(sql`
      SELECT pb.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        u.full_name as created_by_name
      FROM patient_bills pb
      LEFT JOIN patients p ON pb.patient_id = p.id
      LEFT JOIN auth_users u ON pb.created_by = u.id
      WHERE ${whereClause}
      ORDER BY pb.created_at DESC
      LIMIT ${limit} OFFSET ${offset}
    `);

    const countResult = await db.execute(sql`
      SELECT COUNT(*) as total FROM patient_bills pb WHERE ${whereClause}
    `);

    res.json({
      bills: result.rows,
      total: parseInt((countResult.rows[0] as any).total),
      page,
      limit,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/bills/:id", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const result = await db.execute(sql`
      SELECT pb.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn, p.phone as patient_phone,
        u.full_name as created_by_name
      FROM patient_bills pb
      LEFT JOIN patients p ON pb.patient_id = p.id
      LEFT JOIN auth_users u ON pb.created_by = u.id
      WHERE pb.id = ${id}
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Bill not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/bills", async (req, res): Promise<void> => {
  try {
    const { patientId, doctorId, billType, patientCategory, items, visitId, admissionId,
            insuranceProfileId, tpaId, isDraft, concessionAmount, concessionReason } = req.body;

    if (!patientId || !billType || !items || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: "patientId, billType, and items are required" });
      return;
    }

    let subtotal = 0;
    let totalDiscount = 0;
    let totalTaxable = 0;
    let totalGst = 0;
    let totalNet = 0;

    const processedItems = items.map((item: any) => {
      const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
      const unitRate = Math.max(0, Number(item.unitRate) || 0);
      const discountPercent = Math.min(100, Math.max(0, Number(item.discountPercent) || 0));
      const gstRate = Math.max(0, Number(item.gstRate) || 0);

      const lineSubtotal = qty * unitRate;
      const discountAmount = lineSubtotal * (discountPercent / 100);
      const taxableAmount = lineSubtotal - discountAmount;
      const gstAmount = taxableAmount * (gstRate / 100);
      const netAmount = taxableAmount + gstAmount;

      subtotal += lineSubtotal;
      totalDiscount += discountAmount;
      totalTaxable += taxableAmount;
      totalGst += gstAmount;
      totalNet += netAmount;

      return {
        serviceId: item.serviceId || null,
        serviceName: item.serviceName || "Unknown Service",
        quantity: qty,
        unitRate,
        discountPercent,
        discountAmount: Math.round(discountAmount * 100) / 100,
        taxableAmount: Math.round(taxableAmount * 100) / 100,
        gstRate,
        gstAmount: Math.round(gstAmount * 100) / 100,
        netAmount: Math.round(netAmount * 100) / 100,
      };
    });

    const conc = Number(concessionAmount) || 0;
    const finalNet = Math.round((totalNet - conc) * 100) / 100;

    const billNumber = await generateBillNumber(req.user?.branchId || undefined);

    const result = await db.execute(sql`
      INSERT INTO patient_bills (
        bill_number, patient_id, doctor_id, visit_id, admission_id, bill_type, patient_category,
        items, subtotal, discount_amount, concession_amount, taxable_amount, gst_amount,
        net_amount, amount_paid, balance_due, payment_status,
        insurance_profile_id, tpa_id, created_by, is_draft,
        concession_reason, concession_status
      ) VALUES (
        ${billNumber}, ${patientId}, ${doctorId || null}, ${visitId || null}, ${admissionId || null},
        ${billType}, ${patientCategory || "general"},
        ${JSON.stringify(processedItems)}::jsonb,
        ${String(Math.round(subtotal * 100) / 100)},
        ${String(Math.round(totalDiscount * 100) / 100)},
        ${String(conc)},
        ${String(Math.round(totalTaxable * 100) / 100)},
        ${String(Math.round(totalGst * 100) / 100)},
        ${String(finalNet)},
        ${"0"}, ${String(finalNet)},
        ${isDraft ? "draft" : "pending"},
        ${insuranceProfileId || null}, ${tpaId || null},
        ${req.user?.userId || null}, ${isDraft || false},
        ${concessionReason || null},
        ${conc > 0 ? "pending" : null}
      ) RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/engine/bills/:id", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const { items, patientCategory, isDraft, concessionAmount, concessionReason } = req.body;

    const [existing] = await db.select().from(patientBillsTable).where(eq(patientBillsTable.id, id));
    if (!existing) { res.status(404).json({ error: "Bill not found" }); return; }
    if (existing.paymentStatus === "paid") { res.status(400).json({ error: "Cannot edit a paid bill" }); return; }

    if (items && Array.isArray(items)) {
      let subtotal = 0, totalDiscount = 0, totalTaxable = 0, totalGst = 0, totalNet = 0;
      const processedItems = items.map((item: any) => {
        const qty = Number(item.quantity) || 1;
        const unitRate = Number(item.unitRate) || 0;
        const discountPercent = Number(item.discountPercent) || 0;
        const gstRate = Number(item.gstRate) || 0;
        const lineSubtotal = qty * unitRate;
        const discountAmount = lineSubtotal * (discountPercent / 100);
        const taxableAmount = lineSubtotal - discountAmount;
        const gstAmount = taxableAmount * (gstRate / 100);
        const netAmount = taxableAmount + gstAmount;
        subtotal += lineSubtotal; totalDiscount += discountAmount;
        totalTaxable += taxableAmount; totalGst += gstAmount; totalNet += netAmount;
        return {
          serviceId: item.serviceId || null, serviceName: item.serviceName || "Unknown",
          quantity: qty, unitRate, discountPercent,
          discountAmount: Math.round(discountAmount * 100) / 100,
          taxableAmount: Math.round(taxableAmount * 100) / 100,
          gstRate, gstAmount: Math.round(gstAmount * 100) / 100,
          netAmount: Math.round(netAmount * 100) / 100,
        };
      });

      const conc = Number(concessionAmount) || Number(existing.concessionAmount) || 0;
      const paid = Number(existing.amountPaid) || 0;
      const finalNet = Math.round((totalNet - conc) * 100) / 100;

      await db.execute(sql`
        UPDATE patient_bills SET
          items = ${JSON.stringify(processedItems)}::jsonb,
          patient_category = ${patientCategory || existing.patientCategory},
          subtotal = ${String(Math.round(subtotal * 100) / 100)},
          discount_amount = ${String(Math.round(totalDiscount * 100) / 100)},
          concession_amount = ${String(conc)},
          taxable_amount = ${String(Math.round(totalTaxable * 100) / 100)},
          gst_amount = ${String(Math.round(totalGst * 100) / 100)},
          net_amount = ${String(finalNet)},
          balance_due = ${String(Math.max(0, finalNet - paid))},
          is_draft = ${isDraft || false},
          concession_reason = ${concessionReason || existing.concessionReason || null},
          last_updated_by = ${req.user?.userId || null},
          last_updated_at = NOW()
        WHERE id = ${id}
      `);
    }

    const updated = await db.execute(sql`SELECT * FROM patient_bills WHERE id = ${id}`);
    res.json(updated.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/bills/:id/cancel", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const { reason } = req.body;
    if (!reason) { res.status(400).json({ error: "Cancellation reason required" }); return; }

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can cancel bills" });
      return;
    }

    await db.execute(sql`
      UPDATE patient_bills SET
        is_cancelled = true,
        cancellation_reason = ${reason},
        cancelled_by = ${req.user.userId},
        payment_status = 'refunded',
        last_updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.post("/billing/engine/bills/:id/concession", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const { amount, reason } = req.body;
    if (!amount || Number(amount) <= 0 || !reason) { res.status(400).json({ error: "Positive amount and reason required" }); return; }

    const role = req.user?.role || "";
    const limits = CONCESSION_LIMITS[role];

    const [bill] = await db.select().from(patientBillsTable).where(eq(patientBillsTable.id, id));
    if (!bill) { res.status(404).json({ error: "Bill not found" }); return; }

    const grossAmount = Number(bill.netAmount) + Number(bill.concessionAmount);
    if (Number(amount) > grossAmount) { res.status(400).json({ error: "Concession cannot exceed bill gross amount" }); return; }
    const concPercent = (Number(amount) / grossAmount) * 100;

    let status = "approved";
    if (limits && (concPercent > limits.percent || Number(amount) > limits.amount)) {
      status = "pending_approval";
    }

    if (status === "approved") {
      const newNet = Math.round((grossAmount - Number(amount)) * 100) / 100;
      const paid = Number(bill.amountPaid) || 0;
      await db.execute(sql`
        UPDATE patient_bills SET
          concession_amount = ${String(amount)},
          concession_reason = ${reason},
          concession_status = 'approved',
          concession_approved_by = ${req.user?.userId || null},
          net_amount = ${String(newNet)},
          balance_due = ${String(Math.max(0, newNet - paid))},
          last_updated_at = NOW()
        WHERE id = ${id}
      `);
    } else {
      await db.execute(sql`
        UPDATE patient_bills SET
          concession_amount = ${String(amount)},
          concession_reason = ${reason},
          concession_status = 'pending_approval',
          last_updated_at = NOW()
        WHERE id = ${id}
      `);
    }

    res.json({ status, amount, reason });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/bills/:id/approve-concession", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can approve concessions" });
      return;
    }

    const [bill] = await db.select().from(patientBillsTable).where(eq(patientBillsTable.id, id));
    if (!bill) { res.status(404).json({ error: "Bill not found" }); return; }
    if (bill.concessionStatus !== "pending_approval") {
      res.status(400).json({ error: "Concession is not pending approval" }); return;
    }

    const grossAmount = Number(bill.netAmount) + Number(bill.concessionAmount);
    const concAmount = Number(bill.concessionAmount);
    const newNet = Math.round((grossAmount - concAmount) * 100) / 100;
    const paid = Number(bill.amountPaid) || 0;

    await db.execute(sql`
      UPDATE patient_bills SET
        concession_status = 'approved',
        concession_approved_by = ${req.user.userId},
        net_amount = ${String(newNet)},
        balance_due = ${String(Math.max(0, newNet - paid))},
        last_updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/bills/:id/waive", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const { reason } = req.body;
    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can waive bills" });
      return;
    }

    await db.execute(sql`
      UPDATE patient_bills SET
        payment_status = 'waived',
        balance_due = '0',
        concession_reason = ${reason || 'Full waiver'},
        last_updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.post("/billing/engine/payments", async (req, res): Promise<void> => {
  try {
    const { billId, payments } = req.body;
    if (!billId || !payments || !Array.isArray(payments) || payments.length === 0) {
      res.status(400).json({ error: "billId and payments array required" });
      return;
    }

    const billResult = await db.execute(sql`
      SELECT pb.*, concat(p.first_name, ' ', p.last_name) as patient_name
      FROM patient_bills pb
      LEFT JOIN patients p ON pb.patient_id = p.id
      WHERE pb.id = ${billId}
    `);
    if (!billResult.rows.length) { res.status(404).json({ error: "Bill not found" }); return; }

    const bill = billResult.rows[0] as any;
    if (bill.is_cancelled) { res.status(400).json({ error: "Cannot pay a cancelled bill" }); return; }
    if (bill.payment_status === "paid") { res.status(400).json({ error: "Bill already paid" }); return; }

    let totalCollected = 0;
    const totalPaymentAmount = payments.reduce((sum: number, p: any) => sum + (Number(p.amount) || 0), 0);
    const currentBalance = Number(bill.balance_due) || Number(bill.net_amount) || 0;
    if (totalPaymentAmount > currentBalance + 0.01) {
      res.status(400).json({ error: `Payment ${totalPaymentAmount} exceeds balance due ${currentBalance}` });
      return;
    }

    const activeShiftResult = await db.execute(sql`
      SELECT id, counter_id FROM cash_shifts WHERE cashier_id = ${req.user?.userId} AND status = 'open' LIMIT 1
    `);
    const activeShift = activeShiftResult.rows[0] as any | undefined;

    const receipts = [];
    let shiftCashDelta = 0, shiftUpiDelta = 0, shiftCardDelta = 0, shiftOtherDelta = 0;

    for (const p of payments) {
      const amount = Number(p.amount) || 0;
      if (amount <= 0) continue;

      totalCollected += amount;
      const receiptNumber = await generateReceiptNumber(req.user?.branchId || undefined);
      const mode = p.paymentMode || "cash";

      if (mode === "cash") shiftCashDelta += amount;
      else if (mode === "upi") shiftUpiDelta += amount;
      else if (mode === "card") shiftCardDelta += amount;
      else shiftOtherDelta += amount;

      const receiptResult = await db.execute(sql`
        INSERT INTO payment_receipts (
          receipt_number, bill_id, patient_id, payment_mode, amount,
          payment_reference, bank_name, upi_id, card_last_4,
          pos_terminal_id, cashier_id, counter_id, shift_id, is_advance_payment, notes
        ) VALUES (
          ${receiptNumber}, ${billId}, ${bill.patient_id},
          ${mode}, ${String(amount)},
          ${p.paymentReference || null}, ${p.bankName || null},
          ${p.upiId || null}, ${p.cardLast4 || null},
          ${p.posTerminalId || null}, ${req.user?.userId || null},
          ${activeShift ? activeShift.counter_id : null},
          ${activeShift ? activeShift.id : null},
          ${p.isAdvancePayment || false}, ${p.notes || null}
        ) RETURNING *
      `);

      receipts.push(receiptResult.rows[0]);

      if (mode === "cash" && p.denominations && Array.isArray(p.denominations)) {
        const receiptId = (receiptResult.rows[0] as any).id;
        for (const d of p.denominations) {
          if (d.count > 0) {
            await db.execute(sql`
              INSERT INTO cash_denominations (receipt_id, denomination, count, amount)
              VALUES (${receiptId}, ${d.denomination}, ${d.count}, ${String(d.denomination * d.count)})
            `);
          }
        }
      }
    }

    if (activeShift) {
      await db.execute(sql`
        UPDATE cash_shifts SET
          total_cash = total_cash + ${String(shiftCashDelta)},
          total_upi = total_upi + ${String(shiftUpiDelta)},
          total_card = total_card + ${String(shiftCardDelta)},
          total_other = total_other + ${String(shiftOtherDelta)},
          total_collection = total_collection + ${String(totalCollected)},
          receipt_count = receipt_count + ${receipts.length}
        WHERE id = ${activeShift.id} AND status = 'open'
      `);
    }

    const previousPaid = Number(bill.amount_paid) || 0;
    const newPaid = previousPaid + totalCollected;
    const netAmount = Number(bill.net_amount);
    const newBalance = Math.max(0, Math.round((netAmount - newPaid) * 100) / 100);
    const newStatus = newBalance <= 0 ? "paid" : newPaid > 0 ? "partial" : "pending";

    await db.execute(sql`
      UPDATE patient_bills SET
        amount_paid = ${String(Math.round(newPaid * 100) / 100)},
        balance_due = ${String(newBalance)},
        payment_status = ${newStatus},
        last_updated_at = NOW()
      WHERE id = ${billId}
    `);

    res.status(201).json({
      receipts,
      totalCollected,
      newBalance,
      paymentStatus: newStatus,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/engine/receipts", async (req, res): Promise<void> => {
  try {
    const billId = req.query.billId ? parseInt(req.query.billId as string) : undefined;
    const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;

    let conditions = [sql`pr.is_cancelled = false`];
    if (billId) conditions.push(sql`pr.bill_id = ${billId}`);
    if (patientId) conditions.push(sql`pr.patient_id = ${patientId}`);

    const whereClause = sql.join(conditions, sql` AND `);

    const result = await db.execute(sql`
      SELECT pr.*,
        pb.bill_number,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        u.full_name as cashier_name
      FROM payment_receipts pr
      LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
      LEFT JOIN patients p ON pr.patient_id = p.id
      LEFT JOIN auth_users u ON pr.cashier_id = u.id
      WHERE ${whereClause}
      ORDER BY pr.created_at DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/receipts/:id", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const result = await db.execute(sql`
      SELECT pr.*,
        pb.bill_number, pb.items, pb.subtotal, pb.discount_amount,
        pb.gst_amount, pb.net_amount, pb.bill_type,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn, p.phone as patient_phone,
        u.full_name as cashier_name,
        os.org_name, os.address as org_address, os.city as org_city,
        os.phone as org_phone, os.gstin
      FROM payment_receipts pr
      LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
      LEFT JOIN patients p ON pr.patient_id = p.id
      LEFT JOIN auth_users u ON pr.cashier_id = u.id
      LEFT JOIN org_settings os ON os.id = 1
      WHERE pr.id = ${id}
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Receipt not found" }); return; }

    const denomResult = await db.execute(sql`
      SELECT * FROM cash_denominations WHERE receipt_id = ${id}
    `);

    res.json({ ...result.rows[0], denominations: denomResult.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.post("/billing/engine/receipts/:id/cancel", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const { reason } = req.body;

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can reverse payments" });
      return;
    }
    if (!reason) { res.status(400).json({ error: "Cancellation reason required" }); return; }

    const receiptResult = await db.execute(sql`SELECT * FROM payment_receipts WHERE id = ${id}`);
    if (!receiptResult.rows.length) { res.status(404).json({ error: "Receipt not found" }); return; }

    const receipt = receiptResult.rows[0] as any;
    if (receipt.is_cancelled) { res.status(400).json({ error: "Already cancelled" }); return; }

    await db.execute(sql`
      UPDATE payment_receipts SET
        is_cancelled = true, cancellation_reason = ${reason},
        cancelled_by = ${req.user.userId}, cancelled_at = NOW()
      WHERE id = ${id}
    `);

    const reversalReceiptNumber = await generateReceiptNumber(req.user.branchId || undefined);
    await db.execute(sql`
      INSERT INTO payment_receipts (
        receipt_number, bill_id, patient_id, payment_mode, amount,
        payment_reference, cashier_id, notes
      ) VALUES (
        ${reversalReceiptNumber}, ${receipt.bill_id}, ${receipt.patient_id},
        ${receipt.payment_mode}, ${String(-Number(receipt.amount))},
        ${'REV-' + receipt.receipt_number}, ${req.user.userId},
        ${'Reversal of ' + receipt.receipt_number + ': ' + reason}
      )
    `);

    const billResult = await db.execute(sql`SELECT * FROM patient_bills WHERE id = ${receipt.bill_id}`);
    if (billResult.rows.length) {
      const bill = billResult.rows[0] as any;
      const newPaid = Math.max(0, Number(bill.amount_paid) - Number(receipt.amount));
      const newBalance = Number(bill.net_amount) - newPaid;

      await db.execute(sql`
        UPDATE patient_bills SET
          amount_paid = ${String(Math.round(newPaid * 100) / 100)},
          balance_due = ${String(Math.round(Math.max(0, newBalance) * 100) / 100)},
          payment_status = ${newPaid <= 0 ? 'pending' : 'partial'},
          last_updated_at = NOW()
        WHERE id = ${receipt.bill_id}
      `);
    }

    res.json({ success: true, reversalReceipt: reversalReceiptNumber });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/engine/gate/check/:serviceType/:serviceId", async (req, res): Promise<void> => {
  try {
    const { serviceType, serviceId } = req.params;

    const billResult = await db.execute(sql`
      SELECT pb.id, pb.bill_number, pb.net_amount, pb.amount_paid, pb.balance_due, pb.payment_status
      FROM patient_bills pb
      WHERE pb.bill_type = ${serviceType}
        AND pb.is_cancelled = false
        AND (pb.visit_id = ${parseInt(serviceId)} OR pb.admission_id = ${parseInt(serviceId)} OR pb.id = ${parseInt(serviceId)})
      ORDER BY pb.created_at DESC
      LIMIT 1
    `);

    const bill = billResult.rows[0] as any;
    let accessGranted = false;
    let paymentStatus = "PENDING";
    let gateMessage = "No billing record found. Payment required before service access.";
    let paidAmount = 0;
    let balanceDue = 0;
    let receiptNumber: string | null = null;
    let billId: number | null = null;

    if (bill) {
      billId = bill.id;
      paidAmount = Number(bill.amount_paid || 0);
      balanceDue = Number(bill.balance_due || 0);
      receiptNumber = bill.bill_number;

      if (["paid", "waived", "insurance_cleared"].includes(bill.payment_status)) {
        accessGranted = true;
        paymentStatus = bill.payment_status.toUpperCase();
        gateMessage = "Payment cleared. Service access granted.";
      } else if (bill.payment_status === "partial") {
        paymentStatus = "PARTIAL";
        gateMessage = `Partial payment. Balance due: ${balanceDue.toFixed(2)}`;
      } else {
        paymentStatus = "PENDING";
        gateMessage = `Payment pending. Amount due: ${balanceDue.toFixed(2)}`;
      }
    }

    const overrideResult = await db.execute(sql`
      SELECT id FROM payment_gate_overrides
      WHERE service_type = ${serviceType} AND service_id = ${parseInt(serviceId)}
      ORDER BY created_at DESC LIMIT 1
    `);
    const overrideGranted = (overrideResult.rows?.length || 0) > 0;
    if (overrideGranted) {
      accessGranted = true;
      gateMessage = "Emergency override active. Service access granted.";
    }

    await db.execute(sql`
      INSERT INTO payment_gate_log (
        service_type, service_id, patient_id, bill_id,
        access_granted, payment_status, checked_by,
        override_granted, override_by, override_reason
      ) VALUES (
        ${serviceType}, ${serviceId}, ${null}, ${billId},
        ${accessGranted}, ${paymentStatus}, ${req.user?.userId || null},
        ${overrideGranted}, ${overrideGranted ? req.user?.userId || null : null}, ${null}
      )
    `);

    res.json({
      access_granted: accessGranted,
      payment_status: paymentStatus,
      paid_amount: paidAmount,
      balance_due: balanceDue,
      receipt_number: receiptNumber,
      gate_message: gateMessage,
      bill_id: billId,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/gate/log", async (req, res): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT pgl.*,
        u.full_name as checked_by_name,
        u2.full_name as override_by_name
      FROM payment_gate_log pgl
      LEFT JOIN auth_users u ON pgl.checked_by = u.id
      LEFT JOIN auth_users u2 ON pgl.override_by = u2.id
      ORDER BY pgl.check_timestamp DESC
      LIMIT 100
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/engine/stats", async (_req, res): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT
        (SELECT COUNT(*) FROM patient_bills WHERE is_cancelled = false) as total_bills,
        (SELECT COUNT(*) FROM patient_bills WHERE payment_status = 'pending' AND is_cancelled = false) as pending_bills,
        (SELECT COUNT(*) FROM patient_bills WHERE payment_status = 'partial' AND is_cancelled = false) as partial_bills,
        (SELECT COUNT(*) FROM patient_bills WHERE payment_status = 'paid' AND is_cancelled = false) as paid_bills,
        (SELECT COALESCE(SUM(CAST(net_amount AS NUMERIC)), 0) FROM patient_bills WHERE is_cancelled = false) as total_billed,
        (SELECT COALESCE(SUM(CAST(amount_paid AS NUMERIC)), 0) FROM patient_bills WHERE is_cancelled = false) as total_collected,
        (SELECT COALESCE(SUM(CAST(balance_due AS NUMERIC)), 0) FROM patient_bills WHERE is_cancelled = false AND payment_status != 'waived') as total_outstanding,
        (SELECT COUNT(*) FROM payment_receipts WHERE is_cancelled = false) as total_receipts,
        (SELECT COUNT(*) FROM patient_bills WHERE concession_status = 'pending_approval') as pending_concessions
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/engine/services/search", async (req, res): Promise<void> => {
  try {
    const q = req.query.q as string || "";
    const patientCategory = req.query.patientCategory as string || "general";

    const result = await db.execute(sql`
      SELECT srm.id, srm.service_code, srm.service_name, srm.department,
        srm.service_type, srm.base_rate, srm.is_gst_applicable, srm.gst_rate
      FROM service_rate_master srm
      WHERE srm.is_active = true
        AND (srm.effective_to IS NULL OR srm.effective_to >= CURRENT_DATE)
        AND (
          LOWER(srm.service_name) LIKE ${'%' + q.toLowerCase() + '%'}
          OR LOWER(srm.service_code) LIKE ${'%' + q.toLowerCase() + '%'}
        )
      ORDER BY srm.service_name
      LIMIT 20
    `);

    const services = await Promise.all((result.rows as any[]).map(async (svc) => {
      const catRate = await db.execute(sql`
        SELECT rate, discount_percent FROM patient_category_rates
        WHERE service_rate_id = ${svc.id} AND patient_category = ${patientCategory}
        LIMIT 1
      `);
      const cr = catRate.rows[0] as any;
      return {
        ...svc,
        effectiveRate: cr ? Number(cr.rate) : Number(svc.base_rate),
        categoryDiscount: cr ? Number(cr.discount_percent) : 0,
      };
    }));

    res.json(services);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.use("/billing/appointment", requireAuth);
router.use("/opd/appointment", requireAuth);

router.post("/billing/appointment/create-bill", async (req, res): Promise<void> => {
  try {
    const { appointmentId, patientId, doctorId, visitType, patientCategory } = req.body;
    if (!appointmentId || !patientId || !doctorId) {
      res.status(400).json({ error: "appointmentId, patientId, and doctorId are required" });
      return;
    }

    const vt = visitType || "new";
    const pc = patientCategory || "general";

    const existingBill = await db.execute(sql`
      SELECT ab.id, pb.bill_number, pb.net_amount, pb.payment_status, ab.is_review_waived
      FROM appointment_bills ab
      JOIN patient_bills pb ON ab.bill_id = pb.id
      WHERE ab.appointment_id = ${appointmentId} AND pb.is_cancelled = false
    `);
    if (existingBill.rows.length > 0) {
      const eb = existingBill.rows[0] as any;
      res.json({
        billId: eb.bill_id,
        billNumber: eb.bill_number,
        billAmount: Number(eb.net_amount),
        isReviewWaived: eb.is_review_waived,
        paymentStatus: eb.payment_status,
        alreadyExists: true,
      });
      return;
    }

    const rateResult = await db.execute(sql`
      SELECT rate FROM doctor_consultation_rates
      WHERE doctor_id = ${doctorId} AND visit_type = ${vt}
        AND patient_category = ${pc} AND is_active = true
        AND valid_from <= CURRENT_DATE
        AND (valid_to IS NULL OR valid_to >= CURRENT_DATE)
      ORDER BY valid_from DESC LIMIT 1
    `);

    let consultationRate = 0;
    if (rateResult.rows.length > 0) {
      consultationRate = Number((rateResult.rows[0] as any).rate);
    } else {
      const fallback = await db.execute(sql`
        SELECT base_rate FROM service_rate_master
        WHERE department = 'OPD' AND is_active = true
          AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
        ORDER BY base_rate DESC LIMIT 1
      `);
      if (fallback.rows.length > 0) {
        consultationRate = Number((fallback.rows[0] as any).base_rate);
      }
    }

    let isReviewWaived = false;
    let reviewWaiveReason: string | null = null;
    let reviewWindowDays = 7;

    if (vt === "review" || vt === "follow_up") {
      const lastVisit = await db.execute(sql`
        SELECT ab.created_at, ab.review_window_days
        FROM appointment_bills ab
        JOIN appointments a ON ab.appointment_id = a.id
        WHERE a.patient_id = ${patientId} AND a.doctor_id = ${doctorId}
          AND ab.visit_type IN ('new', 'specialist')
        ORDER BY ab.created_at DESC LIMIT 1
      `);

      if (lastVisit.rows.length > 0) {
        const last = lastVisit.rows[0] as any;
        reviewWindowDays = last.review_window_days || 7;
        const daysSinceLastVisit = Math.floor(
          (Date.now() - new Date(last.created_at).getTime()) / (1000 * 60 * 60 * 24)
        );
        if (daysSinceLastVisit <= reviewWindowDays) {
          isReviewWaived = true;
          reviewWaiveReason = `Review within ${reviewWindowDays}-day window (last visit: ${daysSinceLastVisit} days ago)`;
          consultationRate = 0;

          await db.insert(opdPaymentWaiversTable).values({
            appointmentId,
            patientId,
            waiverType: "review_within_days",
            waivedBy: req.user?.userId || null,
            waiverReason: reviewWaiveReason,
          });
        }
      }
    }

    const isEmergency = vt === "emergency";
    let paymentDeadline: Date | null = null;
    if (isEmergency) {
      paymentDeadline = new Date(Date.now() + 2 * 60 * 60 * 1000);
    }

    const taxResult = await db.execute(sql`
      SELECT gst_rate FROM service_rate_master
      WHERE department = 'OPD' AND is_gst_applicable = true AND is_active = true
      LIMIT 1
    `);
    const gstRate = taxResult.rows.length > 0 ? Number((taxResult.rows[0] as any).gst_rate) : 0;
    const gstAmount = Math.round(consultationRate * (gstRate / 100) * 100) / 100;
    const netAmount = Math.round((consultationRate + gstAmount) * 100) / 100;

    const items = [{
      serviceId: null,
      serviceName: `${vt.charAt(0).toUpperCase() + vt.slice(1)} Consultation`,
      quantity: 1,
      unitRate: consultationRate,
      discountPercent: 0,
      discountAmount: 0,
      taxableAmount: consultationRate,
      gstRate,
      gstAmount,
      netAmount,
    }];

    const billNumber = await generateBillNumber(req.user?.branchId || undefined);
    const paymentStatus = isReviewWaived ? "waived" : "pending";

    const billResult = await db.execute(sql`
      INSERT INTO patient_bills (
        bill_number, patient_id, bill_type, patient_category,
        items, subtotal, discount_amount, taxable_amount, gst_amount,
        net_amount, amount_paid, balance_due, payment_status, created_by
      ) VALUES (
        ${billNumber}, ${patientId}, ${"OPD_consultation"}, ${pc},
        ${JSON.stringify(items)}::jsonb,
        ${String(consultationRate)}, ${"0"}, ${String(consultationRate)},
        ${String(gstAmount)}, ${String(netAmount)},
        ${isReviewWaived ? String(netAmount) : "0"},
        ${isReviewWaived ? "0" : String(netAmount)},
        ${paymentStatus}, ${req.user?.userId || null}
      ) RETURNING *
    `);

    const bill = billResult.rows[0] as any;

    await db.insert(appointmentBillsTable).values({
      billId: bill.id,
      appointmentId,
      doctorId,
      visitType: vt,
      consultationRate: String(consultationRate),
      isReviewWaived,
      reviewWaiveReason,
      paymentDeadline,
      reviewWindowDays,
    });

    const appointmentStatus = isEmergency
      ? "scheduled"
      : isReviewWaived ? "scheduled" : "scheduled";

    await db.execute(sql`
      UPDATE appointments SET
        payment_status = ${isReviewWaived ? "waived" : isEmergency ? "emergency_pending" : "payment_pending"},
        bill_id = ${bill.id},
        payment_deadline = ${paymentDeadline}
      WHERE id = ${appointmentId}
    `);

    res.status(201).json({
      billId: bill.id,
      billNumber: bill.bill_number,
      billAmount: netAmount,
      consultationRate,
      isReviewWaived,
      reviewWaiveReason,
      paymentDeadline,
      paymentStatus,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/appointment/pending", async (_req, res): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT ab.*, pb.bill_number, pb.net_amount, pb.amount_paid, pb.balance_due,
        pb.payment_status, pb.bill_date,
        a.appointment_date, a.status as appointment_status, a.type as appointment_type,
        a.payment_status as appt_payment_status,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn as patient_mrn,
        concat(d.first_name, ' ', d.last_name) as doctor_name, d.specialization
      FROM appointment_bills ab
      JOIN patient_bills pb ON ab.bill_id = pb.id
      JOIN appointments a ON ab.appointment_id = a.id
      JOIN patients p ON a.patient_id = p.id
      LEFT JOIN doctors d ON ab.doctor_id = d.id
      WHERE pb.payment_status IN ('pending', 'partial')
        AND pb.is_cancelled = false
      ORDER BY
        CASE WHEN ab.payment_deadline IS NOT NULL AND ab.payment_deadline < NOW() THEN 0
             WHEN ab.payment_deadline IS NOT NULL THEN 1
             ELSE 2
        END,
        ab.payment_deadline ASC NULLS LAST,
        a.appointment_date ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/opd/appointment/payment-confirm", async (req, res): Promise<void> => {
  try {
    const { appointmentId, receiptNumber, paidAmount } = req.body;
    if (!appointmentId) { res.status(400).json({ error: "appointmentId required" }); return; }

    const abResult = await db.execute(sql`
      SELECT ab.*, pb.payment_status, pb.balance_due
      FROM appointment_bills ab
      JOIN patient_bills pb ON ab.bill_id = pb.id
      WHERE ab.appointment_id = ${appointmentId}
    `);

    if (abResult.rows.length === 0) {
      res.status(404).json({ error: "No bill found for this appointment" });
      return;
    }

    const ab = abResult.rows[0] as any;
    const isPaid = ab.payment_status === "paid" || ab.payment_status === "waived" || Number(ab.balance_due) <= 0;

    if (isPaid) {
      await db.execute(sql`
        UPDATE appointments SET
          payment_status = 'paid',
          status = CASE WHEN status = 'scheduled' THEN 'scheduled' ELSE status END
        WHERE id = ${appointmentId}
      `);

      await db.execute(sql`
        UPDATE opd_queue SET
          status = CASE WHEN status = 'waiting' THEN 'waiting' ELSE status END
        WHERE patient_id = (SELECT patient_id FROM appointments WHERE id = ${appointmentId})
          AND DATE(check_in_time) = CURRENT_DATE
      `);

      res.json({ confirmed: true, appointmentId, receiptNumber, paidAmount });
    } else {
      res.json({ confirmed: false, message: "Bill not fully paid", balanceDue: ab.balance_due });
    }
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/appointment/check-review", async (req, res): Promise<void> => {
  try {
    const patientId = parseInt(req.query.patientId as string);
    const doctorId = parseInt(req.query.doctorId as string);
    if (!patientId || !doctorId) {
      res.status(400).json({ error: "patientId and doctorId required" });
      return;
    }

    const lastVisit = await db.execute(sql`
      SELECT ab.created_at, ab.review_window_days, ab.visit_type,
        pb.bill_number, a.appointment_date
      FROM appointment_bills ab
      JOIN appointments a ON ab.appointment_id = a.id
      JOIN patient_bills pb ON ab.bill_id = pb.id
      WHERE a.patient_id = ${patientId} AND a.doctor_id = ${doctorId}
        AND ab.visit_type IN ('new', 'specialist')
      ORDER BY ab.created_at DESC LIMIT 1
    `);

    if (lastVisit.rows.length === 0) {
      res.json({ isReviewEligible: false, reason: "No previous visit found" });
      return;
    }

    const last = lastVisit.rows[0] as any;
    const daysSince = Math.floor(
      (Date.now() - new Date(last.created_at).getTime()) / (1000 * 60 * 60 * 24)
    );
    const window = last.review_window_days || 7;

    res.json({
      isReviewEligible: daysSince <= window,
      daysSinceLastVisit: daysSince,
      reviewWindowDays: window,
      lastVisitDate: last.appointment_date,
      lastBillNumber: last.bill_number,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/appointment/cancel-refund", async (req, res): Promise<void> => {
  try {
    const { appointmentId, reason } = req.body;
    if (!appointmentId) { res.status(400).json({ error: "appointmentId required" }); return; }

    const abResult = await db.execute(sql`
      SELECT ab.*, pb.payment_status, pb.amount_paid, pb.net_amount, pb.id as pb_id,
        a.appointment_date, a.patient_id
      FROM appointment_bills ab
      JOIN patient_bills pb ON ab.bill_id = pb.id
      JOIN appointments a ON ab.appointment_id = a.id
      WHERE ab.appointment_id = ${appointmentId}
    `);

    if (abResult.rows.length === 0) {
      res.status(404).json({ error: "No appointment bill found" });
      return;
    }

    const ab = abResult.rows[0] as any;

    if (ab.payment_status !== "paid" && ab.payment_status !== "partial") {
      await db.execute(sql`
        UPDATE patient_bills SET is_cancelled = true, cancellation_reason = ${reason || 'Appointment cancelled'} WHERE id = ${ab.pb_id}
      `);
      await db.execute(sql`
        UPDATE appointments SET status = 'cancelled', payment_status = 'not_applicable' WHERE id = ${appointmentId}
      `);
      res.json({ refundAmount: 0, message: "Bill cancelled (no payment was made)" });
      return;
    }

    const paid = Number(ab.amount_paid) || 0;
    if (paid <= 0) {
      res.json({ refundAmount: 0, message: "No payment to refund" });
      return;
    }

    const hoursUntilAppointment = (new Date(ab.appointment_date).getTime() - Date.now()) / (1000 * 60 * 60);
    let refundPercent = 100;
    if (hoursUntilAppointment < 24) {
      refundPercent = 50;
    }

    const refundAmount = Math.round(paid * (refundPercent / 100) * 100) / 100;

    if (refundAmount > 0) {
      const receiptNumber = await generateReceiptNumber(req.user?.branchId || undefined);
      const refundResult = await db.execute(sql`
        INSERT INTO payment_receipts (
          receipt_number, bill_id, patient_id, payment_mode, amount,
          cashier_id, notes
        ) VALUES (
          ${receiptNumber}, ${ab.pb_id}, ${ab.patient_id},
          ${"refund"}, ${String(-refundAmount)},
          ${req.user?.userId || null},
          ${`Cancellation refund (${refundPercent}%). ${reason || ''}`}
        ) RETURNING *
      `);

      await db.execute(sql`
        UPDATE patient_bills SET
          payment_status = 'refunded',
          amount_paid = ${String(Math.max(0, paid - refundAmount))},
          balance_due = '0',
          is_cancelled = true,
          cancellation_reason = ${reason || 'Appointment cancelled'}
        WHERE id = ${ab.pb_id}
      `);

      await db.execute(sql`
        UPDATE appointment_bills SET
          cancellation_refund_percent = ${refundPercent},
          refund_receipt_id = ${(refundResult.rows[0] as any).id}
        WHERE id = ${ab.id}
      `);
    }

    await db.execute(sql`
      UPDATE appointments SET status = 'cancelled', payment_status = 'refunded' WHERE id = ${appointmentId}
    `);

    res.json({
      refundAmount,
      refundPercent,
      hoursUntilAppointment: Math.round(hoursUntilAppointment),
      message: refundPercent < 100
        ? `${refundPercent}% refund applied (less than 24 hours before appointment)`
        : "Full refund processed",
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/appointment/overdue", async (_req, res): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT a.id as appointment_id, a.appointment_date, a.payment_status,
        ab.payment_deadline, ab.visit_type, ab.consultation_rate,
        pb.bill_number, pb.net_amount, pb.balance_due,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        concat(d.first_name, ' ', d.last_name) as doctor_name,
        EXTRACT(EPOCH FROM (NOW() - a.created_at)) / 60 as minutes_since_booking,
        CASE WHEN ab.payment_deadline IS NOT NULL AND ab.payment_deadline < NOW() THEN true ELSE false END as is_deadline_passed
      FROM appointments a
      JOIN appointment_bills ab ON ab.appointment_id = a.id
      JOIN patient_bills pb ON ab.bill_id = pb.id
      JOIN patients p ON a.patient_id = p.id
      LEFT JOIN doctors d ON a.doctor_id = d.id
      WHERE a.payment_status IN ('payment_pending', 'emergency_pending')
        AND pb.payment_status = 'pending'
        AND pb.is_cancelled = false
        AND (
          (ab.payment_deadline IS NOT NULL AND ab.payment_deadline < NOW())
          OR (ab.payment_deadline IS NULL AND a.created_at < NOW() - INTERVAL '30 minutes')
        )
      ORDER BY ab.payment_deadline ASC NULLS LAST
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/appointment/gate/:appointmentId", async (req, res): Promise<void> => {
  try {
    const appointmentId = parseInt(req.params.appointmentId);

    const result = await db.execute(sql`
      SELECT a.payment_status as appt_payment_status,
        pb.payment_status as bill_payment_status,
        pb.balance_due, ab.is_review_waived
      FROM appointments a
      LEFT JOIN appointment_bills ab ON ab.appointment_id = a.id
      LEFT JOIN patient_bills pb ON ab.bill_id = pb.id
      WHERE a.id = ${appointmentId}
    `);

    if (result.rows.length === 0) {
      res.json({ accessGranted: false, reason: "Appointment not found" });
      return;
    }

    const row = result.rows[0] as any;

    if (row.is_review_waived) {
      res.json({ accessGranted: true, reason: "Review waiver applied" });
      return;
    }

    const billPaid = row.bill_payment_status === "paid" || row.bill_payment_status === "waived";
    const isEmergency = row.appt_payment_status === "emergency_pending";

    res.json({
      accessGranted: billPaid || isEmergency,
      reason: billPaid ? "Payment confirmed"
        : isEmergency ? "Emergency access granted (payment pending)"
        : "Payment pending",
      paymentStatus: row.bill_payment_status,
      balanceDue: row.balance_due,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/radiology/create-bill", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { patientId, prescribedBy, investigations, isEmergency, isIpd, admissionId, radiologyOrderId } = req.body;
    if (!patientId || !investigations || !Array.isArray(investigations) || investigations.length === 0) {
      res.status(400).json({ error: "patientId and investigations array required" });
      return;
    }

    if (radiologyOrderId) {
      const existing = await db.execute(sql`
        SELECT rob.id, pb.bill_number, pb.net_amount, pb.payment_status
        FROM radiology_order_bills rob
        JOIN patient_bills pb ON rob.bill_id = pb.id
        WHERE rob.radiology_order_id = ${radiologyOrderId} AND pb.is_cancelled = false
      `);
      if (existing.rows.length > 0) {
        const eb = existing.rows[0] as any;
        res.json({ billId: eb.bill_id || eb.id, billNumber: eb.bill_number, totalAmount: Number(eb.net_amount), paymentStatus: eb.payment_status, alreadyExists: true });
        return;
      }
    }

    const investigationItems = investigations.map((inv: any) => ({
      investigation_id: inv.investigationId || inv.id,
      name: inv.name || inv.testName,
      rate: Number(inv.rate || inv.price || 0),
      contrast_required: inv.contrastRequired || false,
      contrast_rate: Number(inv.contrastRate || 0),
      modality: inv.modality || null,
      status: "pending",
    }));

    const totalAmount = investigationItems.reduce((sum: number, inv: any) => {
      return sum + inv.rate + (inv.contrast_required ? inv.contrast_rate : 0);
    }, 0);

    const seqResult = await db.execute(sql`SELECT nextval('patient_bill_seq') as seq`);
    const seq = String((seqResult.rows[0] as any).seq).padStart(4, "0");
    const year = new Date().getFullYear().toString().slice(-2);
    const billNumber = `BILL/${year}/RAD/${seq}`;

    const paymentDeadline = isEmergency ? new Date(Date.now() + 60 * 60 * 1000) : null;

    const billResult = await db.execute(sql`
      INSERT INTO patient_bills (org_id, branch_id, bill_number, patient_id, bill_type, bill_date,
        gross_amount, discount_amount, tax_amount, net_amount, amount_paid, balance_due,
        payment_status, created_by, doctor_id)
      VALUES (1, 1, ${billNumber}, ${patientId}, 'radiology', NOW(),
        ${String(totalAmount)}, '0', '0', ${String(totalAmount)}, '0', ${String(totalAmount)},
        'unpaid', ${(req as any).user?.userId || null}, ${prescribedBy || null})
      RETURNING id, bill_number, net_amount, payment_status
    `);
    const bill = billResult.rows[0] as any;

    await db.execute(sql`
      INSERT INTO radiology_order_bills (bill_id, radiology_order_id, patient_id, prescribed_by,
        investigations, is_emergency, is_ipd, admission_id, payment_deadline)
      VALUES (${bill.id}, ${radiologyOrderId || null}, ${patientId}, ${prescribedBy || null},
        ${JSON.stringify(investigationItems)}::jsonb, ${isEmergency || false}, ${isIpd || false},
        ${admissionId || null}, ${paymentDeadline})
    `);

    res.json({
      billId: bill.id,
      billNumber: bill.bill_number,
      totalAmount: Number(bill.net_amount),
      investigationCount: investigationItems.length,
      paymentDeadline: paymentDeadline?.toISOString() || null,
      isEmergency: isEmergency || false,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/radiology/pending", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT rob.id, rob.bill_id, rob.radiology_order_id, rob.patient_id, rob.prescribed_by,
        rob.investigations, rob.slot_blocked, rob.slot_datetime, rob.payment_deadline,
        rob.is_emergency, rob.is_ipd, rob.admission_id, rob.created_at,
        pb.bill_number, pb.net_amount, pb.amount_paid, pb.balance_due, pb.payment_status,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        concat(d.first_name, ' ', d.last_name) as doctor_name
      FROM radiology_order_bills rob
      JOIN patient_bills pb ON rob.bill_id = pb.id
      JOIN patients p ON rob.patient_id = p.id
      LEFT JOIN doctors d ON rob.prescribed_by = d.id
      WHERE pb.is_cancelled = false
        AND pb.payment_status IN ('unpaid', 'partial')
      ORDER BY
        CASE WHEN rob.is_emergency THEN 0 ELSE 1 END,
        CASE WHEN rob.payment_deadline IS NOT NULL AND rob.payment_deadline < NOW() THEN 0 ELSE 1 END,
        rob.created_at ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/radiology/overdue", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT rob.id, rob.bill_id, rob.patient_id, rob.payment_deadline, rob.is_emergency,
        rob.investigations,
        pb.bill_number, pb.net_amount, pb.balance_due, pb.payment_status,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn
      FROM radiology_order_bills rob
      JOIN patient_bills pb ON rob.bill_id = pb.id
      JOIN patients p ON rob.patient_id = p.id
      WHERE pb.is_cancelled = false
        AND pb.payment_status IN ('unpaid', 'partial')
        AND rob.payment_deadline IS NOT NULL
        AND rob.payment_deadline < NOW()
      ORDER BY rob.payment_deadline ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/gate/check/radiology_order/:orderId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const orderId = parseInt(req.params.orderId);
    const result = await db.execute(sql`
      SELECT rob.id, rob.bill_id, rob.is_emergency, rob.slot_blocked, rob.slot_datetime,
        rob.investigations, rob.payment_deadline,
        pb.payment_status, pb.balance_due, pb.net_amount, pb.amount_paid
      FROM radiology_order_bills rob
      JOIN patient_bills pb ON rob.bill_id = pb.id
      WHERE rob.radiology_order_id = ${orderId}
        AND pb.is_cancelled = false
      ORDER BY rob.created_at DESC LIMIT 1
    `);
    if (result.rows.length === 0) {
      res.json({ access_granted: false, reason: "no_bill_found" });
      return;
    }
    const row = result.rows[0] as any;
    const paid = row.payment_status === "paid";
    const emergency = row.is_emergency;

    res.json({
      access_granted: paid || emergency,
      reason: paid ? "paid" : emergency ? "emergency_bypass" : "payment_pending",
      paymentStatus: row.payment_status,
      balanceDue: Number(row.balance_due),
      netAmount: Number(row.net_amount),
      amountPaid: Number(row.amount_paid),
      slotBlocked: row.slot_blocked,
      slotDatetime: row.slot_datetime,
      isEmergency: emergency,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/gate/check/radiology_bill/:billId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const billId = parseInt(req.params.billId);
    const result = await db.execute(sql`
      SELECT rob.id, rob.bill_id, rob.is_emergency, rob.slot_blocked, rob.slot_datetime,
        rob.investigations, rob.payment_deadline,
        pb.payment_status, pb.balance_due, pb.net_amount, pb.amount_paid
      FROM radiology_order_bills rob
      JOIN patient_bills pb ON rob.bill_id = pb.id
      WHERE rob.bill_id = ${billId}
        AND pb.is_cancelled = false
      ORDER BY rob.created_at DESC LIMIT 1
    `);
    if (result.rows.length === 0) {
      res.json({ access_granted: false, reason: "no_bill_found" });
      return;
    }
    const row = result.rows[0] as any;
    const paid = row.payment_status === "paid";
    const emergency = row.is_emergency;

    res.json({
      access_granted: paid || emergency,
      reason: paid ? "paid" : emergency ? "emergency_bypass" : "payment_pending",
      paymentStatus: row.payment_status,
      balanceDue: Number(row.balance_due),
      isEmergency: emergency,
      slotBlocked: row.slot_blocked,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/radiology/add-contrast", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { billId, investigationId, contrastRate } = req.body;
    if (!billId || !investigationId || !contrastRate) {
      res.status(400).json({ error: "billId, investigationId, and contrastRate required" });
      return;
    }

    const robResult = await db.execute(sql`
      SELECT id, investigations FROM radiology_order_bills WHERE bill_id = ${billId}
    `);
    if (robResult.rows.length === 0) {
      res.status(404).json({ error: "Radiology bill not found" });
      return;
    }
    const rob = robResult.rows[0] as any;
    const investigations = rob.investigations as any[];
    let additionalCharge = 0;

    const updated = investigations.map((inv: any) => {
      if (String(inv.investigation_id) === String(investigationId) && !inv.contrast_required) {
        additionalCharge = Number(contrastRate);
        return { ...inv, contrast_required: true, contrast_rate: Number(contrastRate) };
      }
      return inv;
    });

    if (additionalCharge === 0) {
      res.status(400).json({ error: "Investigation not found or contrast already added" });
      return;
    }

    await db.execute(sql`
      UPDATE radiology_order_bills SET investigations = ${JSON.stringify(updated)}::jsonb, updated_at = NOW()
      WHERE id = ${rob.id}
    `);
    await db.execute(sql`
      UPDATE patient_bills SET
        gross_amount = (gross_amount::numeric + ${additionalCharge})::text,
        net_amount = (net_amount::numeric + ${additionalCharge})::text,
        balance_due = (balance_due::numeric + ${additionalCharge})::text,
        last_updated_at = NOW()
      WHERE id = ${billId}
    `);

    res.json({ success: true, additionalCharge, message: "Contrast charges added" });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/radiology/book-slot", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { billId, slotDatetime } = req.body;
    if (!billId || !slotDatetime) {
      res.status(400).json({ error: "billId and slotDatetime required" });
      return;
    }

    const gateCheck = await db.execute(sql`
      SELECT rob.id, pb.payment_status, rob.is_emergency
      FROM radiology_order_bills rob
      JOIN patient_bills pb ON rob.bill_id = pb.id
      WHERE rob.bill_id = ${billId} AND pb.is_cancelled = false
    `);
    if (gateCheck.rows.length === 0) {
      res.status(404).json({ error: "Radiology bill not found" });
      return;
    }
    const gate = gateCheck.rows[0] as any;
    if (gate.payment_status !== "paid" && !gate.is_emergency) {
      res.status(403).json({ error: "Payment required before slot booking" });
      return;
    }

    await db.execute(sql`
      UPDATE radiology_order_bills SET slot_blocked = true, slot_datetime = ${slotDatetime}, updated_at = NOW()
      WHERE id = ${gate.id}
    `);

    res.json({ success: true, slotDatetime, message: "Slot booked successfully" });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/radiology/payment-confirm", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { billId } = req.body;
    if (!billId) { res.status(400).json({ error: "billId required" }); return; }

    const robResult = await db.execute(sql`
      SELECT id, investigations FROM radiology_order_bills WHERE bill_id = ${billId}
    `);
    if (robResult.rows.length === 0) {
      res.json({ success: true });
      return;
    }
    const rob = robResult.rows[0] as any;
    const investigations = (rob.investigations as any[]).map((inv: any) => ({ ...inv, status: "paid" }));

    await db.execute(sql`
      UPDATE radiology_order_bills SET investigations = ${JSON.stringify(investigations)}::jsonb, updated_at = NOW()
      WHERE id = ${rob.id}
    `);

    res.json({ success: true, message: "Investigation statuses updated to paid" });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── OT SURGERY ADVANCE & SLOT BLOCKING ───────────────────────────────

router.post("/billing/ot/create-advance-request", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { patientId, otBookingId, surgeonId, anaesthetistId, procedureName, cptCode, otId, scheduledDate, scheduledTime, expectedDurationMins, estimatedProcedureCost } = req.body;
    if (!patientId || !surgeonId || !procedureName || !scheduledDate || !estimatedProcedureCost) {
      res.status(400).json({ error: "patientId, surgeonId, procedureName, scheduledDate, estimatedProcedureCost required" });
      return;
    }

    const ruleResult = await db.execute(sql`
      SELECT id, advance_percent, minimum_advance, cancellation_policy
      FROM surgery_advance_rules WHERE is_active = true
      AND LOWER(procedure_name) = LOWER(${procedureName})
      LIMIT 1
    `);

    let advancePercent = 50;
    let minimumAdvance = 0;
    let ruleId: number | null = null;
    if (ruleResult.rows.length > 0) {
      const rule = ruleResult.rows[0] as any;
      advancePercent = Number(rule.advance_percent);
      minimumAdvance = Number(rule.minimum_advance);
      ruleId = rule.id;
    }

    const cost = Number(estimatedProcedureCost);
    const calculatedAdvance = Math.max(cost * (advancePercent / 100), minimumAdvance);
    const paymentDeadline = new Date(scheduledDate);
    paymentDeadline.setHours(paymentDeadline.getHours() - 48);

    const result = await db.execute(sql`
      INSERT INTO ot_advance_requests (
        patient_id, ot_booking_id, surgeon_id, anaesthetist_id,
        procedure_name, cpt_code, ot_id, scheduled_date, scheduled_time,
        expected_duration_mins, surgery_advance_rule_id,
        estimated_procedure_cost, advance_required,
        ot_slot_status, payment_deadline
      ) VALUES (
        ${patientId}, ${otBookingId || null}, ${surgeonId}, ${anaesthetistId || null},
        ${procedureName}, ${cptCode || null}, ${otId || null}, ${scheduledDate}, ${scheduledTime || null},
        ${expectedDurationMins || 60}, ${ruleId},
        ${cost}, ${calculatedAdvance},
        'pending_payment', ${paymentDeadline.toISOString()}
      )
      RETURNING *
    `);

    if (otBookingId) {
      await db.execute(sql`
        UPDATE ot_bookings SET status = 'tentative' WHERE id = ${otBookingId}
      `).catch(() => {});
    }

    res.json({ success: true, advanceRequest: result.rows[0], advanceRequired: calculatedAdvance });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/ot/pending-advances", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT oar.*,
        p.first_name || ' ' || p.last_name AS patient_name,
        p.mrn,
        d.first_name || ' ' || d.last_name AS surgeon_name,
        r.name AS ot_room_name
      FROM ot_advance_requests oar
      JOIN patients p ON p.id = oar.patient_id
      LEFT JOIN doctors d ON d.id = oar.surgeon_id
      LEFT JOIN ot_rooms r ON r.id = oar.ot_id
      WHERE oar.ot_slot_status IN ('pending_payment', 'advance_paid')
      ORDER BY oar.scheduled_date ASC, oar.scheduled_time ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/ot/overdue-advances", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT oar.*,
        p.first_name || ' ' || p.last_name AS patient_name,
        p.mrn,
        d.first_name || ' ' || d.last_name AS surgeon_name
      FROM ot_advance_requests oar
      JOIN patients p ON p.id = oar.patient_id
      LEFT JOIN doctors d ON d.id = oar.surgeon_id
      WHERE oar.ot_slot_status = 'pending_payment'
        AND oar.payment_deadline < NOW()
      ORDER BY oar.payment_deadline ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/ot/all-requests", requireAuth, async (_req: Request, res: Response): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT oar.*,
        p.first_name || ' ' || p.last_name AS patient_name,
        p.mrn,
        d.first_name || ' ' || d.last_name AS surgeon_name,
        r.name AS ot_room_name
      FROM ot_advance_requests oar
      JOIN patients p ON p.id = oar.patient_id
      LEFT JOIN doctors d ON d.id = oar.surgeon_id
      LEFT JOIN ot_rooms r ON r.id = oar.ot_id
      ORDER BY oar.created_at DESC
      LIMIT 200
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/ot/advance/:id", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const result = await db.execute(sql`
      SELECT oar.*,
        p.first_name || ' ' || p.last_name AS patient_name,
        p.mrn,
        d.first_name || ' ' || d.last_name AS surgeon_name,
        r.name AS ot_room_name
      FROM ot_advance_requests oar
      JOIN patients p ON p.id = oar.patient_id
      LEFT JOIN doctors d ON d.id = oar.surgeon_id
      LEFT JOIN ot_rooms r ON r.id = oar.ot_id
      WHERE oar.id = ${id}
    `);
    if (result.rows.length === 0) { res.status(404).json({ error: "Advance request not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/ot/pay-advance", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { advanceRequestId, amountPaid, paymentMethod, referenceNumber } = req.body;
    if (!advanceRequestId || !amountPaid) {
      res.status(400).json({ error: "advanceRequestId and amountPaid required" });
      return;
    }

    const adv = await db.execute(sql`SELECT * FROM ot_advance_requests WHERE id = ${advanceRequestId}`);
    if (adv.rows.length === 0) { res.status(404).json({ error: "Advance request not found" }); return; }
    const request = adv.rows[0] as any;

    if (request.ot_slot_status === 'cancelled') {
      res.status(400).json({ error: "Cannot pay for cancelled request" });
      return;
    }

    const newReceived = Number(request.advance_received) + Number(amountPaid);
    const required = Number(request.advance_required);
    const meetsRequirement = newReceived >= required;

    const receiptNum = `ADV/${new Date().getFullYear()}/${String(advanceRequestId).padStart(4, '0')}`;

    const newStatus = meetsRequirement ? 'slot_blocked' : 'advance_paid';

    await db.execute(sql`
      UPDATE ot_advance_requests
      SET advance_received = ${newReceived},
          ot_slot_status = ${newStatus},
          advance_receipt_number = ${receiptNum},
          updated_at = NOW()
      WHERE id = ${advanceRequestId}
    `);

    if (meetsRequirement && request.ot_booking_id) {
      await db.execute(sql`
        UPDATE ot_bookings SET status = 'confirmed' WHERE id = ${request.ot_booking_id}
      `).catch(() => {});
    }

    res.json({
      success: true,
      receiptNumber: receiptNum,
      advanceReceived: newReceived,
      advanceRequired: required,
      slotStatus: newStatus,
      message: meetsRequirement ? "Advance paid in full. OT slot confirmed." : "Partial advance received. Full advance needed to confirm slot."
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/ot/cancel", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { advanceRequestId, cancellationReason } = req.body;
    if (!advanceRequestId) { res.status(400).json({ error: "advanceRequestId required" }); return; }

    const adv = await db.execute(sql`
      SELECT oar.*, sar.cancellation_policy
      FROM ot_advance_requests oar
      LEFT JOIN surgery_advance_rules sar ON sar.id = oar.surgery_advance_rule_id
      WHERE oar.id = ${advanceRequestId}
    `);
    if (adv.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    const request = adv.rows[0] as any;

    if (request.ot_slot_status === 'completed' || request.ot_slot_status === 'cancelled') {
      res.status(400).json({ error: "Cannot cancel completed or already cancelled request" });
      return;
    }

    const advanceReceived = Number(request.advance_received);
    let refundPercent = 100;
    const hoursBeforeSurgery = (new Date(request.scheduled_date).getTime() - Date.now()) / (1000 * 60 * 60);

    const policy = request.cancellation_policy as Array<{ hours_before: number; refund_percent: number }> | null;
    if (policy && Array.isArray(policy) && policy.length > 0) {
      const sorted = [...policy].sort((a, b) => b.hours_before - a.hours_before);
      for (const tier of sorted) {
        if (hoursBeforeSurgery < tier.hours_before) {
          refundPercent = tier.refund_percent;
        } else {
          break;
        }
      }
    } else {
      if (hoursBeforeSurgery > 48) refundPercent = 100;
      else if (hoursBeforeSurgery > 24) refundPercent = 75;
      else refundPercent = 50;
    }

    const refundAmount = advanceReceived * (refundPercent / 100);
    const refundStatus = advanceReceived > 0 ? 'pending' : 'not_applicable';
    const policyApplied = { hours_before_surgery: Math.round(hoursBeforeSurgery), refund_percent: refundPercent, refund_amount: refundAmount };

    await db.execute(sql`
      UPDATE ot_advance_requests
      SET ot_slot_status = 'cancelled',
          cancellation_reason = ${cancellationReason || 'Cancelled by user'},
          cancelled_at = NOW(),
          cancellation_policy_applied = ${JSON.stringify(policyApplied)}::jsonb,
          refund_amount = ${refundAmount},
          refund_status = ${refundStatus},
          updated_at = NOW()
      WHERE id = ${advanceRequestId}
    `);

    if (request.ot_booking_id) {
      await db.execute(sql`
        UPDATE ot_bookings SET status = 'cancelled' WHERE id = ${request.ot_booking_id}
      `).catch(() => {});
    }

    res.json({
      success: true,
      refundAmount,
      refundPercent,
      refundStatus,
      policyApplied,
      message: `Surgery cancelled. ${refundPercent}% refund of advance (${refundAmount.toFixed(2)}).`
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/ot/complete", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { advanceRequestId } = req.body;
    if (!advanceRequestId) { res.status(400).json({ error: "advanceRequestId required" }); return; }

    await db.execute(sql`
      UPDATE ot_advance_requests
      SET ot_slot_status = 'completed', updated_at = NOW()
      WHERE id = ${advanceRequestId}
    `);

    res.json({ success: true, message: "Surgery marked complete. Advance will adjust at final settlement." });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/ot/calculate-refund", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { advanceRequestId } = req.body;
    if (!advanceRequestId) { res.status(400).json({ error: "advanceRequestId required" }); return; }

    const adv = await db.execute(sql`
      SELECT oar.*, sar.cancellation_policy
      FROM ot_advance_requests oar
      LEFT JOIN surgery_advance_rules sar ON sar.id = oar.surgery_advance_rule_id
      WHERE oar.id = ${advanceRequestId}
    `);
    if (adv.rows.length === 0) { res.status(404).json({ error: "Not found" }); return; }
    const request = adv.rows[0] as any;

    const advanceReceived = Number(request.advance_received);
    const hoursBeforeSurgery = (new Date(request.scheduled_date).getTime() - Date.now()) / (1000 * 60 * 60);

    let refundPercent = 100;
    const policy = request.cancellation_policy as Array<{ hours_before: number; refund_percent: number }> | null;
    if (policy && Array.isArray(policy) && policy.length > 0) {
      const sorted = [...policy].sort((a, b) => b.hours_before - a.hours_before);
      for (const tier of sorted) {
        if (hoursBeforeSurgery < tier.hours_before) {
          refundPercent = tier.refund_percent;
        } else {
          break;
        }
      }
    } else {
      if (hoursBeforeSurgery > 48) refundPercent = 100;
      else if (hoursBeforeSurgery > 24) refundPercent = 75;
      else refundPercent = 50;
    }

    const refundAmount = advanceReceived * (refundPercent / 100);

    res.json({
      advanceReceived,
      hoursBeforeSurgery: Math.round(hoursBeforeSurgery),
      refundPercent,
      refundAmount,
      policyTiers: policy || [
        { hours_before: 48, refund_percent: 100 },
        { hours_before: 24, refund_percent: 75 },
        { hours_before: 0, refund_percent: 50 }
      ]
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/ot/surgeon-dashboard/:surgeonId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { surgeonId } = req.params;
    const result = await db.execute(sql`
      SELECT oar.*,
        p.first_name || ' ' || p.last_name AS patient_name,
        p.mrn,
        r.name AS ot_room_name
      FROM ot_advance_requests oar
      JOIN patients p ON p.id = oar.patient_id
      LEFT JOIN ot_rooms r ON r.id = oar.ot_id
      WHERE oar.surgeon_id = ${Number(surgeonId)}
        AND oar.ot_slot_status IN ('pending_payment', 'advance_paid', 'slot_blocked')
        AND oar.scheduled_date >= CURRENT_DATE
      ORDER BY oar.scheduled_date ASC, oar.scheduled_time ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/counters", async (req, res): Promise<void> => {
  try {
    const branchId = req.user?.branchId || null;
    const result = await db.execute(sql`
      SELECT bc.*,
        (SELECT COUNT(*) FROM cash_shifts cs WHERE cs.counter_id = bc.id AND cs.status = 'open') as active_shifts
      FROM billing_counters bc
      WHERE (${branchId}::int IS NULL OR bc.branch_id = ${branchId} OR bc.branch_id IS NULL)
      ORDER BY bc.counter_name ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/counters", async (req, res): Promise<void> => {
  try {
    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "branch_admin"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    const { counterName, counterType, location } = req.body;
    if (!counterName || !counterType) {
      res.status(400).json({ error: "counterName and counterType are required" });
      return;
    }
    const validTypes = ["OPD", "IPD", "discharge", "insurance", "general", "pharmacy_OPD"];
    if (!validTypes.includes(counterType)) {
      res.status(400).json({ error: `counterType must be one of: ${validTypes.join(", ")}` });
      return;
    }
    const result = await db.execute(sql`
      INSERT INTO billing_counters (counter_name, counter_type, location, branch_id)
      VALUES (${counterName}, ${counterType}, ${location || null}, ${req.user.branchId || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/engine/counters/:id", async (req, res): Promise<void> => {
  try {
    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "branch_admin"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    const id = parseInt(req.params.id);
    const { counterName, counterType, location } = req.body;
    const result = await db.execute(sql`
      UPDATE billing_counters SET
        counter_name = COALESCE(${counterName || null}, counter_name),
        counter_type = COALESCE(${counterType || null}, counter_type),
        location = COALESCE(${location || null}, location),
        updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Counter not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/counters/:id/toggle", async (req, res): Promise<void> => {
  try {
    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "branch_admin"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    const id = parseInt(req.params.id);
    const result = await db.execute(sql`
      UPDATE billing_counters SET is_active = NOT is_active, updated_at = NOW()
      WHERE id = ${id}
      RETURNING *
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Counter not found" }); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/shifts/open", async (req, res): Promise<void> => {
  try {
    const { counterId, openingCash, openingDenominations } = req.body;
    if (!counterId) { res.status(400).json({ error: "counterId is required" }); return; }

    const counterResult = await db.execute(sql`SELECT * FROM billing_counters WHERE id = ${counterId} AND is_active = true`);
    if (!counterResult.rows.length) { res.status(404).json({ error: "Counter not found or inactive" }); return; }

    const existingShift = await db.execute(sql`
      SELECT id FROM cash_shifts WHERE cashier_id = ${req.user?.userId} AND status = 'open'
    `);
    if (existingShift.rows.length) {
      res.status(400).json({ error: "You already have an open shift. Close it before opening a new one." });
      return;
    }

    const counterBusy = await db.execute(sql`
      SELECT id FROM cash_shifts WHERE counter_id = ${counterId} AND status = 'open'
    `);
    if (counterBusy.rows.length) {
      res.status(400).json({ error: "This counter already has an active shift" });
      return;
    }

    const today = new Date().toISOString().split("T")[0];
    const result = await db.execute(sql`
      INSERT INTO cash_shifts (counter_id, cashier_id, shift_date, opening_cash, opening_denominations, branch_id)
      VALUES (${counterId}, ${req.user?.userId}, ${today}, ${String(Number(openingCash) || 0)},
        ${openingDenominations ? JSON.stringify(openingDenominations) : null}::jsonb,
        ${req.user?.branchId || null})
      RETURNING *
    `);
    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/shifts/current", async (req, res): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT cs.*, bc.counter_name, bc.counter_type, u.full_name as cashier_name
      FROM cash_shifts cs
      JOIN billing_counters bc ON cs.counter_id = bc.id
      LEFT JOIN auth_users u ON cs.cashier_id = u.id
      WHERE cs.cashier_id = ${req.user?.userId} AND cs.status = 'open'
      LIMIT 1
    `);
    if (!result.rows.length) { res.json(null); return; }
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/shifts/:id", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const result = await db.execute(sql`
      SELECT cs.*, bc.counter_name, bc.counter_type,
        u.full_name as cashier_name,
        su.full_name as supervisor_name
      FROM cash_shifts cs
      JOIN billing_counters bc ON cs.counter_id = bc.id
      LEFT JOIN auth_users u ON cs.cashier_id = u.id
      LEFT JOIN auth_users su ON cs.supervisor_id = su.id
      WHERE cs.id = ${id}
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Shift not found" }); return; }

    const receipts = await db.execute(sql`
      SELECT pr.*, concat(p.first_name, ' ', p.last_name) as patient_name
      FROM payment_receipts pr
      LEFT JOIN patients p ON pr.patient_id = p.id
      WHERE pr.shift_id = ${id}
      ORDER BY pr.created_at DESC
    `);

    res.json({ ...result.rows[0], receipts: receipts.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/shifts", async (req, res): Promise<void> => {
  try {
    const status = req.query.status as string | undefined;
    const counterId = req.query.counterId ? parseInt(req.query.counterId as string) : undefined;
    const dateStr = req.query.date as string | undefined;

    let conditions = [sql`1=1`];
    if (status && status !== "all") conditions.push(sql`cs.status = ${status}`);
    if (counterId) conditions.push(sql`cs.counter_id = ${counterId}`);
    if (dateStr) conditions.push(sql`cs.shift_date = ${dateStr}`);

    const whereClause = sql.join(conditions, sql` AND `);

    const result = await db.execute(sql`
      SELECT cs.*, bc.counter_name, bc.counter_type,
        u.full_name as cashier_name,
        su.full_name as supervisor_name
      FROM cash_shifts cs
      JOIN billing_counters bc ON cs.counter_id = bc.id
      LEFT JOIN auth_users u ON cs.cashier_id = u.id
      LEFT JOIN auth_users su ON cs.supervisor_id = su.id
      WHERE ${whereClause}
      ORDER BY cs.opened_at DESC
      LIMIT 100
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/shifts/:id/close", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const { closingDenominations, closingNotes } = req.body;

    const shiftResult = await db.execute(sql`SELECT * FROM cash_shifts WHERE id = ${id}`);
    if (!shiftResult.rows.length) { res.status(404).json({ error: "Shift not found" }); return; }
    const shift = shiftResult.rows[0] as any;

    if (shift.status !== "open") {
      res.status(400).json({ error: "Shift is not open" }); return;
    }
    if (shift.cashier_id !== req.user?.userId) {
      const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
      if (!req.user || !allowedRoles.includes(req.user.role)) {
        res.status(403).json({ error: "Only the shift cashier or a manager can close this shift" }); return;
      }
    }

    let actualCash = 0;
    if (closingDenominations && Array.isArray(closingDenominations)) {
      for (const d of closingDenominations) {
        actualCash += (Number(d.denomination) || 0) * (Number(d.count) || 0);
      }
    }

    const expectedCash = Number(shift.opening_cash) + Number(shift.total_cash) - Number(shift.total_refunds);
    const variance = actualCash - expectedCash;
    const threshold = Number(shift.variance_threshold) || 50;
    const requiresApproval = Math.abs(variance) > threshold;

    const newStatus = requiresApproval ? "pending_approval" : "closed";

    const result = await db.execute(sql`
      UPDATE cash_shifts SET
        status = ${newStatus},
        closed_at = NOW(),
        actual_cash = ${String(actualCash)},
        expected_cash = ${String(expectedCash)},
        closing_denominations = ${closingDenominations ? JSON.stringify(closingDenominations) : null}::jsonb,
        variance = ${String(variance)},
        requires_supervisor_approval = ${requiresApproval},
        closing_notes = ${closingNotes || null}
      WHERE id = ${id}
      RETURNING *
    `);

    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/shifts/:id/reconcile", async (req, res): Promise<void> => {
  try {
    const id = parseInt(req.params.id);
    const { supervisorNotes } = req.body;

    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "branch_admin"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only supervisors/managers can reconcile shifts" });
      return;
    }

    const shiftResult = await db.execute(sql`SELECT * FROM cash_shifts WHERE id = ${id}`);
    if (!shiftResult.rows.length) { res.status(404).json({ error: "Shift not found" }); return; }
    const shift = shiftResult.rows[0] as any;

    if (!["closed", "pending_approval"].includes(shift.status)) {
      res.status(400).json({ error: "Shift must be closed or pending approval to reconcile" }); return;
    }

    const result = await db.execute(sql`
      UPDATE cash_shifts SET
        status = 'reconciled',
        reconciled_at = NOW(),
        supervisor_id = ${req.user.userId},
        supervisor_notes = ${supervisorNotes || null}
      WHERE id = ${id}
      RETURNING *
    `);
    res.json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/counter-dashboard", async (req, res): Promise<void> => {
  try {
    const today = new Date().toISOString().split("T")[0];
    const branchId = req.user?.branchId || null;

    const counters = await db.execute(sql`
      SELECT bc.*,
        cs.id as shift_id, cs.status as shift_status, cs.cashier_id,
        u.full_name as cashier_name,
        cs.total_cash, cs.total_upi, cs.total_card, cs.total_other,
        cs.total_collection, cs.total_refunds, cs.receipt_count,
        cs.opened_at, cs.closed_at
      FROM billing_counters bc
      LEFT JOIN cash_shifts cs ON cs.counter_id = bc.id AND cs.shift_date = ${today} AND cs.status IN ('open', 'closed', 'pending_approval')
      LEFT JOIN auth_users u ON cs.cashier_id = u.id
      WHERE bc.is_active = true
        AND (${branchId}::int IS NULL OR bc.branch_id = ${branchId} OR bc.branch_id IS NULL)
      ORDER BY bc.counter_name ASC
    `);

    const branchSummary = await db.execute(sql`
      SELECT
        COUNT(DISTINCT cs.id) as total_shifts,
        COALESCE(SUM(cs.total_collection), 0) as total_collection,
        COALESCE(SUM(cs.total_cash), 0) as total_cash,
        COALESCE(SUM(cs.total_upi), 0) as total_upi,
        COALESCE(SUM(cs.total_card), 0) as total_card,
        COALESCE(SUM(cs.total_other), 0) as total_other,
        COALESCE(SUM(cs.receipt_count), 0) as total_receipts
      FROM cash_shifts cs
      WHERE cs.shift_date = ${today}
        AND (${branchId}::int IS NULL OR cs.branch_id = ${branchId} OR cs.branch_id IS NULL)
    `);

    const pendingApprovals = await db.execute(sql`
      SELECT cs.*, bc.counter_name, u.full_name as cashier_name
      FROM cash_shifts cs
      JOIN billing_counters bc ON cs.counter_id = bc.id
      LEFT JOIN auth_users u ON cs.cashier_id = u.id
      WHERE cs.status = 'pending_approval'
        AND (${branchId}::int IS NULL OR cs.branch_id = ${branchId} OR cs.branch_id IS NULL)
      ORDER BY cs.closed_at DESC
    `);

    res.json({
      counters: counters.rows,
      branchSummary: branchSummary.rows[0] || {},
      pendingApprovals: pendingApprovals.rows,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
