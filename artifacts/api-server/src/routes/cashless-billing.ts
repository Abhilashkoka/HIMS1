import { Router, Request, Response } from "express";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requireAuth, requirePermission, readOnly, requireWriteRole } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { assertEntityBranchAllowed } from "../lib/branch-scope";
import { logAuditTrail, runFraudDetectionEngine } from "../lib/audit-logger";

const router = Router();

const FINALIZED_STATUSES = ['generated', 'submitted', 'approved', 'settled'];

async function assertBillNotFinalized(billId: number): Promise<void> {
  const bill = await db.execute(sql`SELECT status FROM insurance_bills WHERE id = ${billId}`);
  if (!bill.rows[0]) return;
  const status = (bill.rows[0] as any).status;
  if (FINALIZED_STATUSES.includes(status)) {
    throw Object.assign(new Error(
      `Bill is in '${status}' status. Direct changes to bill items/charges are not allowed on finalized bills. Use the bill amendment workflow to request changes.`
    ), { statusCode: 403 });
  }
}

router.use("/cashless-billing", requireAuth);

router.get("/cashless-billing/bills", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { admission_id, patient_id, status } = req.query;
    const parts = [sql`
      SELECT ib.*,
        p.first_name || ' ' || p.last_name as patient_name, p.mrn,
        t.tpa_name, ia.admission_date, ia.discharge_date, ia.status as admission_status
      FROM insurance_bills ib
      JOIN patients p ON ib.patient_id = p.id
      LEFT JOIN tpa_master t ON ib.tpa_id = t.id
      LEFT JOIN ipd_admissions ia ON ib.admission_id = ia.id
    `];
    const conds: any[] = [];
    if (admission_id) conds.push(sql`ib.admission_id = ${Number(admission_id)}`);
    if (patient_id) conds.push(sql`ib.patient_id = ${Number(patient_id)}`);
    if (status && status !== "all") conds.push(sql`ib.status = ${status}`);
    if (conds.length) { parts.push(sql`WHERE`); parts.push(sql.join(conds, sql` AND `)); }
    parts.push(sql`ORDER BY ib.created_at DESC`);
    const result = await db.execute(sql.join(parts, sql` `));
    res.json(result.rows);
  } catch (e: any) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.get("/cashless-billing/bills/:id", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT ib.*,
        p.first_name || ' ' || p.last_name as patient_name, p.mrn,
        t.tpa_name, ia.admission_date, ia.discharge_date, ia.status as admission_status
      FROM insurance_bills ib
      JOIN patients p ON ib.patient_id = p.id
      LEFT JOIN tpa_master t ON ib.tpa_id = t.id
      LEFT JOIN ipd_admissions ia ON ib.admission_id = ia.id
      WHERE ib.id = ${Number(req.params.id)}
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Bill not found" });
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/bills", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.admission_id || !b.patient_id) return res.status(400).json({ error: "admission_id and patient_id required" });
    const seqResult = await db.execute(sql`SELECT nextval('insurance_bill_number_seq') as num`);
    const billNum = `INS-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;

    let billBranchId: number | null = b.branch_id ?? null;
    if (billBranchId == null && b.admission_id) {
      const ad = await db.execute(sql`SELECT branch_id FROM ipd_admissions WHERE id = ${b.admission_id}`);
      billBranchId = (ad.rows[0] as any)?.branch_id ?? null;
    }
    if (billBranchId == null) billBranchId = (req as any).user?.branchId ?? null;
    if (!assertBranchAllowed(req, res, billBranchId, { allowNull: false })) return;

    const result = await db.execute(sql`
      INSERT INTO insurance_bills (admission_id, patient_id, branch_id, bill_number, bill_type, billing_mode, status,
        preauth_id, insurance_profile_id, tpa_id, policy_number, approved_amount, created_by)
      VALUES (${b.admission_id}, ${b.patient_id}, ${billBranchId}, ${billNum}, ${b.bill_type || 'interim'},
        ${b.billing_mode || 'cashless'}, 'draft',
        ${b.preauth_id || null}, ${b.insurance_profile_id || null}, ${b.tpa_id || null},
        ${b.policy_number || null}, ${b.approved_amount || 0}, ${b.created_by || null})
      RETURNING *
    `);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "insurance_bill", entityId: (result.rows[0] as any).id, action: "create" });
    }
    return res.status(201).json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.patch("/cashless-billing/bills/:id/status", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const validTransitions: Record<string, string[]> = {
      draft: ["generated"],
      generated: ["submitted"],
      submitted: ["queried", "approved"],
      queried: ["generated"],
      approved: ["settled"],
    };
    const bill = await db.execute(sql`SELECT status, branch_id FROM insurance_bills WHERE id = ${Number(id)}`);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    if (!assertBranchAllowed(req, res, (bill.rows[0] as any).branch_id ?? null, { allowNull: false })) return;
    const current = (bill.rows[0] as any).status;
    if (!validTransitions[current]?.includes(status)) {
      return res.status(400).json({ error: `Cannot transition from ${current} to ${status}` });
    }
    const dateUpdates: any[] = [sql`status = ${status}`, sql`updated_at = NOW()`];
    if (status === "generated") dateUpdates.push(sql`generated_at = NOW()`);
    if (status === "submitted") dateUpdates.push(sql`submitted_at = NOW()`);
    if (status === "approved") dateUpdates.push(sql`approved_at = NOW()`);
    if (status === "settled") dateUpdates.push(sql`settled_at = NOW()`);
    const result = await db.execute(sql`UPDATE insurance_bills SET ${sql.join(dateUpdates, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);

    await logAuditTrail(req, {
      entityType: "insurance_bill",
      entityId: Number(id),
      action: "status_change",
      fieldName: "status",
      oldValue: current,
      newValue: status,
    });

    if (status === "generated" || status === "submitted") {
      try {
        const detectResult = await runFraudDetectionEngine(Number(id));
        if (detectResult.alertsGenerated > 0) {
          console.log(`[FraudDetect] Auto-detection on bill ${id}: ${detectResult.alertsGenerated} alert(s) created`);
        }
      } catch (detectErr: any) {
        console.error("[FraudDetect] Error during auto-detection:", detectErr.message);
      }
    }

    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.patch("/cashless-billing/bills/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const oldBill = await db.execute(sql`SELECT * FROM insurance_bills WHERE id = ${Number(id)}`);
    if (!oldBill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    if (!assertBranchAllowed(req, res, (oldBill.rows[0] as any).branch_id ?? null, { allowNull: false })) return;
    const currentStatus = (oldBill.rows[0] as any).status;
    let amd: any = null;
    if (FINALIZED_STATUSES.includes(currentStatus)) {
      if (!f.amendment_id) {
        return res.status(403).json({
          error: `Bill is in '${currentStatus}' status. Direct edits are not allowed on finalized bills. Use the bill amendment workflow to request changes.`
        });
      }
      const amendment = await db.execute(sql`
        SELECT ba.*, au.role as approver_role FROM bill_amendments ba
        LEFT JOIN auth_users au ON ba.approved_by = au.id
        WHERE ba.id = ${Number(f.amendment_id)} AND ba.bill_id = ${Number(id)} AND ba.status = 'approved'
      `);
      if (!amendment.rows[0]) {
        return res.status(403).json({ error: "A valid approved amendment is required to modify a finalized bill." });
      }
      amd = amendment.rows[0];
      if (amd.approver_role !== 'billing_manager') {
        return res.status(403).json({ error: "Amendment must be approved by a billing_manager to be applied." });
      }
      const approvedFields = new Set<string>();
      if (amd.field_changes) {
        const changes = typeof amd.field_changes === 'string' ? JSON.parse(amd.field_changes) : amd.field_changes;
        for (const c of changes) { if (c.field) approvedFields.add(c.field); }
      }
      const editableFields = ['approved_amount', 'settlement_amount', 'notes', 'billing_mode', 'tpa_id',
        'policy_number', 'insurance_profile_id', 'preauth_id'];
      for (const k of editableFields) {
        if (f[k] !== undefined && !approvedFields.has(k)) {
          return res.status(403).json({ error: `Field '${k}' is not included in the approved amendment. Only approved fields may be changed.` });
        }
      }
    }
    const s: any[] = [];
    const fields = ['approved_amount', 'settlement_amount', 'notes', 'billing_mode', 'tpa_id',
      'policy_number', 'insurance_profile_id', 'preauth_id'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    s.push(sql`updated_at = NOW()`);
    if (s.length === 1) return res.status(400).json({ error: "No fields" });

    const isAmendment = FINALIZED_STATUSES.includes(currentStatus) && f.amendment_id;
    const amendmentReason = isAmendment ? amd?.reason : f.change_reason;

    const txResult = await db.transaction(async (tx) => {
      if (isAmendment) {
        await tx.execute(sql`UPDATE bill_amendments SET status = 'applied', updated_at = NOW() WHERE id = ${Number(f.amendment_id)}`);
      }
      const result = await tx.execute(sql`UPDATE insurance_bills SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
      return result;
    });

    if (oldBill.rows[0] && txResult.rows[0]) {
      const old: any = oldBill.rows[0];
      for (const k of fields) {
        if (f[k] !== undefined && String(old[k]) !== String(f[k])) {
          await logAuditTrail(req, { entityType: "insurance_bill", entityId: Number(id), action: "update", fieldName: k, oldValue: String(old[k] ?? ""), newValue: String(f[k]), changeReason: amendmentReason });
        }
      }
    }
    return res.json(txResult.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.get("/cashless-billing/items/:billId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT * FROM insurance_bill_items WHERE bill_id = ${Number(req.params.billId)} ORDER BY charge_date DESC, id DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/items", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.bill_id || !b.item_name) return res.status(400).json({ error: "bill_id and item_name required" });
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", b.bill_id))) return;
    await assertBillNotFinalized(Number(b.bill_id));
    const grossAmount = (b.quantity || 1) * (b.unit_rate || 0);
    const result = await db.execute(sql`
      INSERT INTO insurance_bill_items (bill_id, admission_id, charge_date, charge_source, source_reference_id,
        item_category, item_code, item_name, quantity, unit_rate, gross_amount,
        tpa_rate, tpa_payable, patient_payable, copay_amount,
        is_excluded, exclusion_reason, is_package_item, package_group_id,
        is_room_charge, room_upgrade_excess, is_implant, payable_classification, notes)
      VALUES (${b.bill_id}, ${b.admission_id}, ${b.charge_date || new Date().toISOString()},
        ${b.charge_source || 'billing'}, ${b.source_reference_id || null},
        ${b.item_category || 'general'}, ${b.item_code || null}, ${b.item_name},
        ${b.quantity || 1}, ${b.unit_rate || 0}, ${grossAmount},
        ${b.tpa_rate || null}, ${b.tpa_payable || grossAmount}, ${b.patient_payable || 0},
        ${b.copay_amount || 0}, ${b.is_excluded || false}, ${b.exclusion_reason || null},
        ${b.is_package_item || false}, ${b.package_group_id || null},
        ${b.is_room_charge || false}, ${b.room_upgrade_excess || 0},
        ${b.is_implant || false}, ${b.payable_classification || 'tpa_payable'}, ${b.notes || null})
      RETURNING *
    `);
    await recalculateBillTotals(Number(b.bill_id));
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "insurance_bill_item", entityId: (result.rows[0] as any).id, action: "create", metadata: { billId: b.bill_id, itemName: b.item_name } });
    }
    return res.status(201).json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.patch("/cashless-billing/items/:id", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const f = req.body;
    const oldItem = await db.execute(sql`SELECT * FROM insurance_bill_items WHERE id = ${Number(id)}`);
    const old = oldItem.rows[0] as any;
    if (old && !(await assertEntityBranchAllowed(req, res, "insurance_bills", old.bill_id))) return;
    if (old) await assertBillNotFinalized(old.bill_id);
    const s: any[] = [];
    const fields = ['tpa_payable', 'patient_payable', 'copay_amount', 'is_excluded', 'exclusion_reason',
      'is_package_item', 'package_group_id', 'payable_classification', 'tpa_rate',
      'room_upgrade_excess', 'notes', 'quantity', 'unit_rate'];
    for (const k of fields) { if (f[k] !== undefined) s.push(sql`${sql.raw(k)} = ${f[k]}`); }
    if (f.quantity !== undefined || f.unit_rate !== undefined) {
      s.push(sql`gross_amount = COALESCE(${f.quantity || null}, quantity) * COALESCE(${f.unit_rate || null}, unit_rate)`);
    }
    if (s.length === 0) return res.status(400).json({ error: "No fields" });
    const result = await db.execute(sql`UPDATE insurance_bill_items SET ${sql.join(s, sql`, `)} WHERE id = ${Number(id)} RETURNING *`);
    if (result.rows[0]) {
      await recalculateBillTotals((result.rows[0] as any).bill_id);
      for (const k of fields) {
        if (f[k] !== undefined && old && String(old[k] ?? "") !== String(f[k])) {
          await logAuditTrail(req, { entityType: "insurance_bill_item", entityId: Number(id), action: "update", fieldName: k, oldValue: String(old[k] ?? ""), newValue: String(f[k]) });
        }
      }
    }
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.delete("/cashless-billing/items/:id", requireRbac("billing","billing_tpa",null,"void"), async (req: Request, res: Response) => {
  try {
    const item = await db.execute(sql`SELECT * FROM insurance_bill_items WHERE id = ${Number(req.params.id)}`);
    const deleted = item.rows[0] as any;
    if (deleted && !(await assertEntityBranchAllowed(req, res, "insurance_bills", deleted.bill_id))) return;
    if (deleted) await assertBillNotFinalized(deleted.bill_id);
    await db.execute(sql`DELETE FROM insurance_bill_items WHERE id = ${Number(req.params.id)}`);
    if (deleted) {
      await recalculateBillTotals(deleted.bill_id);
      await logAuditTrail(req, { entityType: "insurance_bill_item", entityId: Number(req.params.id), action: "delete", metadata: { billId: deleted.bill_id, itemName: deleted.item_name, grossAmount: deleted.gross_amount } });
    }
    res.json({ message: "Deleted" });
  } catch (e: any) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/auto-classify", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { bill_id, admission_id } = req.body;
    if (!bill_id || !admission_id) return res.status(400).json({ error: "bill_id and admission_id required" });
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", bill_id))) return;
    await assertBillNotFinalized(Number(bill_id));

    const bill = await db.execute(sql`
      SELECT ib.*, pip.tpa_id, pip.copay_percent, pip.copay_applicable, pip.room_entitlement,
        pip.sum_insured, pip.insurance_type, pip.government_scheme_id,
        ail.active_rate_card_id
      FROM insurance_bills ib
      LEFT JOIN patient_insurance_profiles pip ON ib.insurance_profile_id = pip.id
      LEFT JOIN admission_insurance_links ail ON ail.admission_id = ib.admission_id
      WHERE ib.id = ${bill_id}
    `);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    const billData: any = bill.rows[0];
    const tpaId = billData.tpa_id;
    const rateCardId = billData.active_rate_card_id;

    const exclusions = tpaId ? (await db.execute(sql`
      SELECT * FROM tpa_exclusion_rules WHERE tpa_id = ${tpaId} AND is_active = true
    `)).rows : [];

    const sublimits = tpaId ? (await db.execute(sql`
      SELECT * FROM tpa_sublimit_rules WHERE tpa_id = ${tpaId}
    `)).rows : [];

    const copayRules = tpaId ? (await db.execute(sql`
      SELECT * FROM copay_rules WHERE tpa_id = ${tpaId}
    `)).rows : [];

    const packageRates = rateCardId ? (await db.execute(sql`
      SELECT * FROM tariff_procedure_rates WHERE rate_card_id = ${rateCardId}
    `)).rows : [];

    const items = (await db.execute(sql`
      SELECT * FROM insurance_bill_items WHERE bill_id = ${bill_id}
    `)).rows;

    let totalUpdated = 0;
    const roomSublimit = (sublimits as any[]).find((s: any) => s.benefit_type === 'room_rent');

    for (const item of items as any[]) {
      let tpaPayable = item.gross_amount;
      let patientPayable = 0;
      let copayAmt = 0;
      let isExcluded = false;
      let exclusionReason: string | null = null;
      let isPackageItem = false;
      let roomUpgradeExcess = 0;
      let classification = 'tpa_payable';

      const matchedExclusion = (exclusions as any[]).find((e: any) =>
        item.item_name.toLowerCase().includes(e.item_name.toLowerCase()) ||
        (e.item_code && item.item_code === e.item_code)
      );
      if (matchedExclusion) {
        isExcluded = true;
        exclusionReason = matchedExclusion.exclusion_reason || 'TPA exclusion rule';
        tpaPayable = 0;
        patientPayable = item.gross_amount;
        classification = 'excluded';
      }

      if (!isExcluded && item.is_room_charge && roomSublimit) {
        const limitValue = (roomSublimit as any).limit_value || 0;
        if (item.unit_rate > limitValue) {
          roomUpgradeExcess = (item.unit_rate - limitValue) * item.quantity;
          tpaPayable = limitValue * item.quantity;
          patientPayable = roomUpgradeExcess;
          classification = 'room_upgrade';
        }
      }

      if (!isExcluded) {
        const matchedPackage = (packageRates as any[]).find((p: any) =>
          item.item_name.toLowerCase().includes(p.procedure_name.toLowerCase())
        );
        if (matchedPackage && !item.is_implant) {
          isPackageItem = true;
          tpaPayable = Math.min(item.gross_amount, matchedPackage.package_rate || item.gross_amount);
        }
      }

      if (!isExcluded && billData.copay_applicable && billData.copay_percent > 0) {
        copayAmt = tpaPayable * (billData.copay_percent / 100);
        tpaPayable = tpaPayable - copayAmt;
        patientPayable += copayAmt;
        if (classification === 'tpa_payable') classification = 'copay_split';
      }

      if (!isExcluded) {
        const copayRule = (copayRules as any[]).find((r: any) =>
          r.applies_to === 'all' || r.applies_to === item.item_category
        );
        if (copayRule && !billData.copay_applicable) {
          const pct = copayRule.copay_percent || 0;
          const flatAmt = copayRule.copay_amount || 0;
          const copayVal = pct > 0 ? tpaPayable * (pct / 100) : flatAmt;
          copayAmt += copayVal;
          tpaPayable -= copayVal;
          patientPayable += copayVal;
          if (classification === 'tpa_payable') classification = 'copay_split';
        }
      }

      await db.execute(sql`
        UPDATE insurance_bill_items SET
          tpa_payable = ${tpaPayable}, patient_payable = ${patientPayable},
          copay_amount = ${copayAmt}, is_excluded = ${isExcluded},
          exclusion_reason = ${exclusionReason},
          is_package_item = ${isPackageItem},
          room_upgrade_excess = ${roomUpgradeExcess},
          payable_classification = ${classification}
        WHERE id = ${item.id}
      `);

      if (isExcluded) {
        const billBranch = await db.execute(sql`SELECT branch_id FROM insurance_bills WHERE id = ${bill_id}`);
        const bnpBranchId = (billBranch.rows[0] as any)?.branch_id ?? null;
        if (!assertBranchAllowed(req, res, bnpBranchId, { allowNull: false })) return;
        await db.execute(sql`
          INSERT INTO bill_non_payables (bill_id, bill_item_id, admission_id, branch_id, item_name, amount, reason, reason_category)
          VALUES (${bill_id}, ${item.id}, ${admission_id}, ${bnpBranchId}, ${item.item_name}, ${item.gross_amount},
            ${exclusionReason || 'Excluded by TPA'}, 'exclusion')
          ON CONFLICT DO NOTHING
        `);
      }

      totalUpdated++;
    }

    await recalculateBillTotals(bill_id);
    await logAuditTrail(req, { entityType: "insurance_bill", entityId: bill_id, action: "auto_classify", metadata: { itemsClassified: totalUpdated, admissionId: admission_id } });
    return res.json({ message: `Classified ${totalUpdated} items`, updated: totalUpdated });
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/charge-post", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { admission_id, patient_id, charge_source, items } = req.body;
    if (!admission_id || !patient_id || !items?.length) {
      return res.status(400).json({ error: "admission_id, patient_id, and items required" });
    }

    let bill = await db.execute(sql`
      SELECT * FROM insurance_bills WHERE admission_id = ${admission_id} AND status IN ('draft','generated') ORDER BY created_at DESC LIMIT 1
    `);

    let billId: number;
    if (bill.rows[0]) {
      if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", (bill.rows[0] as any).id))) return;
      await assertBillNotFinalized((bill.rows[0] as any).id);
    }
    if (!bill.rows[0]) {
      const link = await db.execute(sql`
        SELECT ail.*, pip.tpa_id, pip.policy_number, pip.copay_percent, pip.copay_applicable
        FROM admission_insurance_links ail
        JOIN patient_insurance_profiles pip ON ail.insurance_profile_id = pip.id
        WHERE ail.admission_id = ${admission_id} LIMIT 1
      `);
      const linkData: any = link.rows[0];
      const seqResult = await db.execute(sql`SELECT nextval('insurance_bill_number_seq') as num`);
      const billNum = `INS-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;
      const adRow = await db.execute(sql`SELECT branch_id FROM ipd_admissions WHERE id = ${admission_id}`);
      const newBillBranchId = (adRow.rows[0] as any)?.branch_id ?? (req as any).user?.branchId ?? null;
      if (!assertBranchAllowed(req, res, newBillBranchId, { allowNull: false })) return;
      const newBill = await db.execute(sql`
        INSERT INTO insurance_bills (admission_id, patient_id, branch_id, bill_number, bill_type, billing_mode, status,
          insurance_profile_id, tpa_id, policy_number)
        VALUES (${admission_id}, ${patient_id}, ${newBillBranchId}, ${billNum}, 'interim', 'cashless', 'draft',
          ${linkData?.insurance_profile_id || null}, ${linkData?.tpa_id || null}, ${linkData?.policy_number || null})
        RETURNING *
      `);
      billId = (newBill.rows[0] as any).id;
    } else {
      billId = (bill.rows[0] as any).id;
    }

    const inserted: any[] = [];
    for (const item of items) {
      const grossAmount = (item.quantity || 1) * (item.unit_rate || 0);
      const result = await db.execute(sql`
        INSERT INTO insurance_bill_items (bill_id, admission_id, charge_source, source_reference_id,
          item_category, item_code, item_name, quantity, unit_rate, gross_amount,
          tpa_payable, is_room_charge, is_implant, payable_classification)
        VALUES (${billId}, ${admission_id}, ${charge_source || 'billing'}, ${item.source_reference_id || null},
          ${item.item_category || 'general'}, ${item.item_code || null}, ${item.item_name || 'Unnamed'},
          ${item.quantity || 1}, ${item.unit_rate || 0}, ${grossAmount},
          ${grossAmount}, ${item.is_room_charge || false}, ${item.is_implant || false}, 'tpa_payable')
        RETURNING *
      `);
      inserted.push(result.rows[0]);
    }

    await recalculateBillTotals(billId);
    if (!bill.rows[0]) {
      await logAuditTrail(req, { entityType: "insurance_bill", entityId: billId, action: "create", metadata: { source: "charge-post", admissionId: admission_id } });
    }
    for (const ins of inserted) {
      await logAuditTrail(req, { entityType: "insurance_bill_item", entityId: ins.id, action: "create", metadata: { billId, itemName: ins.item_name, source: "charge-post" } });
    }
    return res.status(201).json({ bill_id: billId, items_added: inserted.length, items: inserted });
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.get("/cashless-billing/packages/:billId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", String(req.params.billId), { allowNull: false }))) return;
    const result = await db.execute(sql`
      SELECT pbg.*, 
        (SELECT json_agg(row_to_json(i)) FROM insurance_bill_items i WHERE i.package_group_id = pbg.id) as items
      FROM package_billing_groups pbg WHERE pbg.bill_id = ${Number(req.params.billId)} ORDER BY pbg.created_at
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/packages", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.bill_id || !b.package_name) return res.status(400).json({ error: "bill_id and package_name required" });
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", b.bill_id, { allowNull: false }))) return;
    await assertBillNotFinalized(Number(b.bill_id));
    const result = await db.execute(sql`
      INSERT INTO package_billing_groups (bill_id, admission_id, package_code, package_name, procedure_rate_id,
        package_rate, includes_room, includes_pharmacy, includes_consumables, includes_doctor_fee,
        max_stay_days, implants_billed_separately)
      VALUES (${b.bill_id}, ${b.admission_id}, ${b.package_code || null}, ${b.package_name},
        ${b.procedure_rate_id || null}, ${b.package_rate || 0},
        ${b.includes_room || false}, ${b.includes_pharmacy || false},
        ${b.includes_consumables || false}, ${b.includes_doctor_fee || false},
        ${b.max_stay_days || null}, ${b.implants_billed_separately !== false})
      RETURNING *
    `);
    return res.status(201).json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/packages/:id/assign-items", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { item_ids } = req.body;
    if (!item_ids?.length) return res.status(400).json({ error: "item_ids required" });
    const pkg = await db.execute(sql`SELECT bill_id FROM package_billing_groups WHERE id = ${Number(id)}`);
    if (pkg.rows[0] && !(await assertEntityBranchAllowed(req, res, "insurance_bills", (pkg.rows[0] as any).bill_id))) return;
    if (pkg.rows[0]) await assertBillNotFinalized((pkg.rows[0] as any).bill_id);
    for (const itemId of item_ids) {
      await db.execute(sql`
        UPDATE insurance_bill_items SET package_group_id = ${Number(id)}, is_package_item = true
        WHERE id = ${Number(itemId)}
      `);
    }
    const totalCharges = await db.execute(sql`
      SELECT COALESCE(SUM(gross_amount), 0) as total FROM insurance_bill_items WHERE package_group_id = ${Number(id)}
    `);
    const total = (totalCharges.rows[0] as any).total || 0;
    const pkgInfo = await db.execute(sql`SELECT package_rate FROM package_billing_groups WHERE id = ${Number(id)}`);
    const pkgRate = (pkgInfo.rows[0] as any)?.package_rate || 0;
    const savings = Math.max(0, total - pkgRate);
    const excess = Math.max(0, pkgRate > 0 ? 0 : total - pkgRate);
    await db.execute(sql`
      UPDATE package_billing_groups SET actual_charges_total = ${total}, package_savings = ${savings},
        excess_over_package = ${excess} WHERE id = ${Number(id)}
    `);
    return res.json({ message: "Items assigned", total_charges: total, savings });
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.get("/cashless-billing/non-payables/:billId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const result = await db.execute(sql`
      SELECT * FROM bill_non_payables WHERE bill_id = ${Number(req.params.billId)} ORDER BY created_at DESC
    `);
    res.json(result.rows);
  } catch (e: any) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/non-payables", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const b = req.body;
    if (!b.bill_id || !b.item_name || !b.reason) return res.status(400).json({ error: "bill_id, item_name, reason required" });
    await assertBillNotFinalized(Number(b.bill_id));
    const billBranch = await db.execute(sql`SELECT branch_id FROM insurance_bills WHERE id = ${b.bill_id}`);
    const bnpBranchId = (billBranch.rows[0] as any)?.branch_id ?? (req as any).user?.branchId ?? null;
    if (!assertBranchAllowed(req, res, bnpBranchId, { allowNull: false })) return;
    const result = await db.execute(sql`
      INSERT INTO bill_non_payables (bill_id, bill_item_id, admission_id, branch_id, item_name, amount, reason, reason_category, tpa_rule_id)
      VALUES (${b.bill_id}, ${b.bill_item_id || null}, ${b.admission_id}, ${bnpBranchId}, ${b.item_name},
        ${b.amount || 0}, ${b.reason}, ${b.reason_category || 'exclusion'}, ${b.tpa_rule_id || null})
      RETURNING *
    `);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "bill_non_payable", entityId: (result.rows[0] as any).id, action: "create", metadata: { billId: b.bill_id, itemName: b.item_name, amount: b.amount } });
    }
    return res.status(201).json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.patch("/cashless-billing/non-payables/:id/dispute", requireRbac("billing","billing_tpa",null,"edit"), async (req: Request, res: Response) => {
  try {
    if (!(await assertEntityBranchAllowed(req, res, "bill_non_payables", String(req.params.id)))) return;
    const { is_disputed, dispute_notes } = req.body;
    const npCheck = await db.execute(sql`SELECT bill_id FROM bill_non_payables WHERE id = ${Number(req.params.id)}`);
    if (npCheck.rows[0]) await assertBillNotFinalized((npCheck.rows[0] as any).bill_id);
    const oldNp = await db.execute(sql`SELECT is_disputed FROM bill_non_payables WHERE id = ${Number(req.params.id)}`);
    const result = await db.execute(sql`
      UPDATE bill_non_payables SET is_disputed = ${is_disputed || false}, dispute_notes = ${dispute_notes || null}
      WHERE id = ${Number(req.params.id)} RETURNING *
    `);
    if (result.rows[0]) {
      await logAuditTrail(req, { entityType: "bill_non_payable", entityId: Number(req.params.id), action: "update", fieldName: "is_disputed", oldValue: String((oldNp.rows[0] as any)?.is_disputed ?? false), newValue: String(is_disputed || false) });
    }
    res.json(result.rows[0]);
  } catch (e: any) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/room-rent-check", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { bill_id, admission_id } = req.body;
    if (!bill_id || !admission_id) return res.status(400).json({ error: "bill_id and admission_id required" });
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", bill_id))) return;
    await assertBillNotFinalized(Number(bill_id));

    const bill = await db.execute(sql`
      SELECT ib.*, pip.room_entitlement, pip.tpa_id
      FROM insurance_bills ib
      LEFT JOIN patient_insurance_profiles pip ON ib.insurance_profile_id = pip.id
      WHERE ib.id = ${bill_id}
    `);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    const billData: any = bill.rows[0];

    const sublimit = await db.execute(sql`
      SELECT * FROM tpa_sublimit_rules WHERE tpa_id = ${billData.tpa_id} AND benefit_type = 'room_rent' LIMIT 1
    `);
    const roomLimit = (sublimit.rows[0] as any)?.limit_value || 0;

    const roomCharges = await db.execute(sql`
      SELECT * FROM insurance_bill_items WHERE bill_id = ${bill_id} AND is_room_charge = true ORDER BY charge_date
    `);

    let cumulativeUpgrade = 0;
    const dailyBreakdown: any[] = [];
    for (const charge of roomCharges.rows as any[]) {
      const dailyExcess = roomLimit > 0 ? Math.max(0, charge.unit_rate - roomLimit) * charge.quantity : 0;
      cumulativeUpgrade += dailyExcess;
      if (dailyExcess > 0) {
        await db.execute(sql`
          UPDATE insurance_bill_items SET room_upgrade_excess = ${dailyExcess},
            tpa_payable = ${roomLimit * charge.quantity}, patient_payable = ${dailyExcess},
            payable_classification = 'room_upgrade'
          WHERE id = ${charge.id}
        `);
      }
      dailyBreakdown.push({
        date: charge.charge_date,
        rate: charge.unit_rate,
        limit: roomLimit,
        excess: dailyExcess,
        cumulative: cumulativeUpgrade,
      });
    }

    await db.execute(sql`
      UPDATE insurance_bills SET room_upgrade_amount = ${cumulativeUpgrade}, updated_at = NOW() WHERE id = ${bill_id}
    `);

    const alertThreshold = roomLimit * 3;
    return res.json({
      room_limit: roomLimit,
      room_entitlement: billData.room_entitlement,
      cumulative_upgrade: cumulativeUpgrade,
      daily_breakdown: dailyBreakdown,
      alert: cumulativeUpgrade > alertThreshold,
      alert_message: cumulativeUpgrade > alertThreshold
        ? `Room upgrade amount (₹${cumulativeUpgrade.toLocaleString()}) exceeds threshold. Patient owes significant upgrade charges.`
        : null,
    });
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/cghs-check", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { bill_id } = req.body;
    if (!bill_id) return res.status(400).json({ error: "bill_id required" });
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", bill_id))) return;

    const bill = await db.execute(sql`
      SELECT ib.*, pip.government_scheme_id, pip.room_entitlement
      FROM insurance_bills ib
      LEFT JOIN patient_insurance_profiles pip ON ib.insurance_profile_id = pip.id
      WHERE ib.id = ${bill_id}
    `);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    const billData: any = bill.rows[0];

    const scheme = billData.government_scheme_id ? (await db.execute(sql`
      SELECT * FROM government_schemes WHERE id = ${billData.government_scheme_id}
    `)).rows[0] : null;

    if (!scheme || (scheme as any).scheme_type !== 'CGHS') {
      return res.json({ is_cghs: false, message: "Not a CGHS billing" });
    }

    const items = (await db.execute(sql`
      SELECT * FROM insurance_bill_items WHERE bill_id = ${bill_id}
    `)).rows;

    const rateCard = billData.tpa_id ? (await db.execute(sql`
      SELECT * FROM tariff_rate_cards WHERE tpa_id = ${billData.tpa_id} AND is_active = true LIMIT 1
    `)).rows[0] : null;

    const procedureRates = rateCard ? (await db.execute(sql`
      SELECT * FROM tariff_procedure_rates WHERE rate_card_id = ${(rateCard as any).id}
    `)).rows : [];

    const mismatches: any[] = [];
    for (const item of items as any[]) {
      const matchedRate = (procedureRates as any[]).find((p: any) =>
        item.item_name.toLowerCase().includes(p.procedure_name.toLowerCase())
      );
      if (matchedRate && item.unit_rate > matchedRate.package_rate) {
        mismatches.push({
          item_id: item.id,
          item_name: item.item_name,
          billed_rate: item.unit_rate,
          cghs_rate: matchedRate.package_rate,
          difference: item.unit_rate - matchedRate.package_rate,
        });
      }
    }

    return res.json({
      is_cghs: true,
      scheme_name: (scheme as any).scheme_name,
      ward_entitlement: billData.room_entitlement,
      total_items: items.length,
      mismatches,
      mismatch_count: mismatches.length,
    });
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/pmjay-check", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { bill_id } = req.body;
    if (!bill_id) return res.status(400).json({ error: "bill_id required" });
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", bill_id))) return;

    const bill = await db.execute(sql`
      SELECT ib.*, pip.government_scheme_id
      FROM insurance_bills ib
      LEFT JOIN patient_insurance_profiles pip ON ib.insurance_profile_id = pip.id
      WHERE ib.id = ${bill_id}
    `);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    const billData: any = bill.rows[0];

    const scheme = billData.government_scheme_id ? (await db.execute(sql`
      SELECT * FROM government_schemes WHERE id = ${billData.government_scheme_id}
    `)).rows[0] : null;

    if (!scheme || (scheme as any).scheme_type !== 'PMJAY') {
      return res.json({ is_pmjay: false, message: "Not a PMJAY billing" });
    }

    const items = (await db.execute(sql`
      SELECT * FROM insurance_bill_items WHERE bill_id = ${bill_id}
    `)).rows;

    const packages = (await db.execute(sql`
      SELECT * FROM package_billing_groups WHERE bill_id = ${bill_id}
    `)).rows;

    const totalBilled = (items as any[]).reduce((s: number, i: any) => s + (i.gross_amount || 0), 0);
    const totalPackageRate = (packages as any[]).reduce((s: number, p: any) => s + (p.package_rate || 0), 0);

    const balanceBillingItems = (items as any[]).filter((i: any) => i.patient_payable > 0 && !i.is_excluded);

    return res.json({
      is_pmjay: true,
      scheme_name: (scheme as any).scheme_name,
      total_billed: totalBilled,
      total_package_rate: totalPackageRate,
      no_balance_billing: balanceBillingItems.length === 0,
      balance_billing_violations: balanceBillingItems.map((i: any) => ({
        item_name: i.item_name,
        patient_payable: i.patient_payable,
      })),
      compliance_status: balanceBillingItems.length === 0 ? 'compliant' : 'violation',
    });
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/generate-interim", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { bill_id } = req.body;
    if (!bill_id) return res.status(400).json({ error: "bill_id required" });
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", bill_id))) return;
    await recalculateBillTotals(bill_id);
    const oldBill = await db.execute(sql`SELECT status, bill_type FROM insurance_bills WHERE id = ${bill_id}`);
    const oldStatus = (oldBill.rows[0] as any)?.status;
    const result = await db.execute(sql`
      UPDATE insurance_bills SET bill_type = 'interim', status = 'generated', generated_at = NOW(), updated_at = NOW()
      WHERE id = ${bill_id} RETURNING *
    `);
    if (!result.rows[0]) return res.status(404).json({ error: "Bill not found" });
    await logAuditTrail(req, { entityType: "insurance_bill", entityId: bill_id, action: "status_change", fieldName: "status", oldValue: oldStatus, newValue: "generated", metadata: { billType: "interim" } });
    await runFraudDetectionEngine(bill_id);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/generate-final", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    if (req.body?.bill_id && !(await assertEntityBranchAllowed(req, res, "insurance_bills", req.body.bill_id))) return;
    const { bill_id } = req.body;
    if (!bill_id) return res.status(400).json({ error: "bill_id required" });
    await recalculateBillTotals(bill_id);

    const bill = await db.execute(sql`SELECT * FROM insurance_bills WHERE id = ${bill_id}`);
    if (!bill.rows[0]) return res.status(404).json({ error: "Bill not found" });
    const b: any = bill.rows[0];
    const oldStatus = b.status;

    const shortfall = Math.max(0, b.total_billed_amount - (b.approved_amount || 0));

    const result = await db.execute(sql`
      UPDATE insurance_bills SET bill_type = 'final', status = 'generated',
        shortfall_amount = ${shortfall}, generated_at = NOW(), updated_at = NOW()
      WHERE id = ${bill_id} RETURNING *
    `);
    await logAuditTrail(req, { entityType: "insurance_bill", entityId: bill_id, action: "status_change", fieldName: "status", oldValue: oldStatus, newValue: "generated", metadata: { billType: "final", shortfall } });
    await runFraudDetectionEngine(bill_id);
    return res.json(result.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.post("/cashless-billing/revise", requireRbac("billing","billing_tpa",null,"create"), async (req: Request, res: Response) => {
  try {
    const { bill_id, revision_notes } = req.body;
    if (!bill_id) return res.status(400).json({ error: "bill_id required" });
    if (!(await assertEntityBranchAllowed(req, res, "insurance_bills", bill_id))) return;

    const original = await db.execute(sql`SELECT * FROM insurance_bills WHERE id = ${bill_id}`);
    if (!original.rows[0]) return res.status(404).json({ error: "Bill not found" });
    const orig: any = original.rows[0];

    const seqResult = await db.execute(sql`SELECT nextval('insurance_bill_number_seq') as num`);
    const billNum = `INS-${String((seqResult.rows[0] as any).num).padStart(6, '0')}`;

    if (!assertBranchAllowed(req, res, orig.branch_id ?? null, { allowNull: false })) return;
    const newBill = await db.execute(sql`
      INSERT INTO insurance_bills (admission_id, patient_id, branch_id, bill_number, bill_type, billing_mode, status,
        version, parent_bill_id, preauth_id, insurance_profile_id, tpa_id, policy_number, approved_amount,
        total_billed_amount, tpa_payable_amount, patient_payable_amount, copay_amount, excluded_amount,
        room_upgrade_amount, package_savings_amount, notes, created_by)
      VALUES (${orig.admission_id}, ${orig.patient_id}, ${orig.branch_id ?? null}, ${billNum}, ${orig.bill_type}, ${orig.billing_mode}, 'draft',
        ${(orig.version || 1) + 1}, ${bill_id}, ${orig.preauth_id}, ${orig.insurance_profile_id},
        ${orig.tpa_id}, ${orig.policy_number}, ${orig.approved_amount},
        ${orig.total_billed_amount}, ${orig.tpa_payable_amount}, ${orig.patient_payable_amount},
        ${orig.copay_amount}, ${orig.excluded_amount}, ${orig.room_upgrade_amount}, ${orig.package_savings_amount},
        ${revision_notes || 'Revised bill'}, ${orig.created_by})
      RETURNING *
    `);
    const newBillId = (newBill.rows[0] as any).id;

    const origItems = await db.execute(sql`SELECT * FROM insurance_bill_items WHERE bill_id = ${bill_id}`);
    for (const item of origItems.rows as any[]) {
      await db.execute(sql`
        INSERT INTO insurance_bill_items (bill_id, admission_id, charge_date, charge_source, source_reference_id,
          item_category, item_code, item_name, quantity, unit_rate, gross_amount, tpa_rate,
          tpa_payable, patient_payable, copay_amount, is_excluded, exclusion_reason,
          is_package_item, is_room_charge, room_upgrade_excess, is_implant, payable_classification, notes)
        VALUES (${newBillId}, ${item.admission_id}, ${item.charge_date}, ${item.charge_source}, ${item.source_reference_id},
          ${item.item_category}, ${item.item_code}, ${item.item_name}, ${item.quantity}, ${item.unit_rate},
          ${item.gross_amount}, ${item.tpa_rate}, ${item.tpa_payable}, ${item.patient_payable},
          ${item.copay_amount}, ${item.is_excluded}, ${item.exclusion_reason},
          ${item.is_package_item}, ${item.is_room_charge}, ${item.room_upgrade_excess},
          ${item.is_implant}, ${item.payable_classification}, ${item.notes})
      `);
    }

    const changeLog = [{
      timestamp: new Date().toISOString(),
      field: 'revision',
      oldValue: `Version ${orig.version}`,
      newValue: `Version ${(orig.version || 1) + 1}`,
      changedBy: req.body.changed_by || null,
    }];
    await db.execute(sql`
      UPDATE insurance_bills SET change_log = ${JSON.stringify(changeLog)}::jsonb WHERE id = ${newBillId}
    `);
    await logAuditTrail(req, { entityType: "insurance_bill", entityId: newBillId, action: "create", metadata: { parentBillId: bill_id, version: (orig.version || 1) + 1, revisionNotes: revision_notes } });

    return res.status(201).json(newBill.rows[0]);
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

router.get("/cashless-billing/summary/:admissionId", requireRbac("billing","billing_tpa",null,"view"), async (req: Request, res: Response) => {
  try {
    const { admissionId } = req.params;
    const bills = await db.execute(sql`
      SELECT * FROM insurance_bills WHERE admission_id = ${Number(admissionId)} ORDER BY version DESC
    `);
    const activeBill = bills.rows[0] as any;
    if (!activeBill) return res.json({ has_bill: false });

    const items = await db.execute(sql`
      SELECT * FROM insurance_bill_items WHERE bill_id = ${activeBill.id}
    `);
    const nonPayables = await db.execute(sql`
      SELECT * FROM bill_non_payables WHERE bill_id = ${activeBill.id}
    `);
    const packages = await db.execute(sql`
      SELECT * FROM package_billing_groups WHERE bill_id = ${activeBill.id}
    `);

    return res.json({
      has_bill: true,
      bill: activeBill,
      items: items.rows,
      non_payables: nonPayables.rows,
      packages: packages.rows,
      split_summary: {
        total_billed: activeBill.total_billed_amount,
        tpa_payable: activeBill.tpa_payable_amount,
        patient_payable: activeBill.patient_payable_amount,
        copay: activeBill.copay_amount,
        excluded: activeBill.excluded_amount,
        room_upgrade: activeBill.room_upgrade_amount,
        package_savings: activeBill.package_savings_amount,
        shortfall: activeBill.shortfall_amount,
        approved: activeBill.approved_amount,
        settlement: activeBill.settlement_amount,
      },
    });
  } catch (e: any) { return res.status(e.statusCode || 500).json({ error: e.message }); }
});

async function recalculateBillTotals(billId: number) {
  const items = await db.execute(sql`
    SELECT * FROM insurance_bill_items WHERE bill_id = ${billId}
  `);
  let total = 0, tpaPay = 0, patPay = 0, copay = 0, excluded = 0, roomUpgrade = 0, pkgSavings = 0;
  for (const item of items.rows as any[]) {
    total += item.gross_amount || 0;
    tpaPay += item.tpa_payable || 0;
    patPay += item.patient_payable || 0;
    copay += item.copay_amount || 0;
    if (item.is_excluded) excluded += item.gross_amount || 0;
    roomUpgrade += item.room_upgrade_excess || 0;
  }

  const pkgs = await db.execute(sql`SELECT * FROM package_billing_groups WHERE bill_id = ${billId}`);
  for (const pkg of pkgs.rows as any[]) {
    pkgSavings += pkg.package_savings || 0;
  }

  await db.execute(sql`
    UPDATE insurance_bills SET
      total_billed_amount = ${total}, tpa_payable_amount = ${tpaPay},
      patient_payable_amount = ${patPay}, copay_amount = ${copay},
      excluded_amount = ${excluded}, room_upgrade_amount = ${roomUpgrade},
      package_savings_amount = ${pkgSavings}, updated_at = NOW()
    WHERE id = ${billId}
  `);
}

export default router;
