import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import type { Request } from "express";

export interface AuditLogEntry {
  entityType: string;
  entityId: number;
  action: string;
  fieldName?: string;
  oldValue?: string;
  newValue?: string;
  changeReason?: string;
  metadata?: Record<string, any>;
}

/**
 * Resolve the branch a given insurance bill belongs to.
 * Returns the branch id, `null` if the bill exists but has no branch tagged,
 * and `undefined` if the bill does not exist.
 */
export async function resolveBranchForBill(billId: number): Promise<number | null | undefined> {
  const r = await db.execute(sql`SELECT branch_id FROM insurance_bills WHERE id = ${billId}`);
  if (!r.rows[0]) return undefined;
  const v = (r.rows[0] as any).branch_id;
  return v == null ? null : Number(v);
}

async function deriveAuditBranchId(entry: AuditLogEntry, billId: number | null, preauthId: number | null, admissionId: number | null, patientId: number | null, fallbackUserBranch?: number | null): Promise<number | null> {
  if (entry.metadata?.branchId != null) return Number(entry.metadata.branchId);
  if (billId) {
    const r = await db.execute(sql`SELECT branch_id FROM insurance_bills WHERE id = ${billId}`);
    const v = (r.rows[0] as any)?.branch_id;
    if (v != null) return Number(v);
  }
  if (preauthId) {
    const r = await db.execute(sql`SELECT branch_id FROM preauth_requests WHERE id = ${preauthId}`);
    const v = (r.rows[0] as any)?.branch_id;
    if (v != null) return Number(v);
  }
  // For fraud_alert / bill_amendment entity types, look up the row itself.
  if (entry.entityType === "fraud_alert") {
    const r = await db.execute(sql`SELECT branch_id FROM fraud_alerts WHERE id = ${entry.entityId}`);
    const v = (r.rows[0] as any)?.branch_id;
    if (v != null) return Number(v);
  }
  if (entry.entityType === "bill_amendment") {
    const r = await db.execute(sql`SELECT branch_id FROM bill_amendments WHERE id = ${entry.entityId}`);
    const v = (r.rows[0] as any)?.branch_id;
    if (v != null) return Number(v);
  }
  if (admissionId) {
    const r = await db.execute(sql`SELECT branch_id FROM ipd_admissions WHERE id = ${admissionId}`);
    const v = (r.rows[0] as any)?.branch_id;
    if (v != null) return Number(v);
  }
  if (patientId) {
    const r = await db.execute(sql`SELECT registration_branch_id FROM patients WHERE id = ${patientId}`);
    const v = (r.rows[0] as any)?.registration_branch_id;
    if (v != null) return Number(v);
  }
  return fallbackUserBranch ?? null;
}

export async function logAuditTrail(req: Request, entry: AuditLogEntry) {
  try {
    const billId = entry.entityType === "insurance_bill" || entry.entityType === "insurance_bill_item" || entry.entityType === "bill_non_payable" ? (entry.metadata?.billId || (entry.entityType === "insurance_bill" ? entry.entityId : null)) : null;
    const preauthId = entry.entityType === "preauth" ? entry.entityId : (entry.entityType === "preauth_document" ? (entry.metadata?.preauthId || null) : null);
    const patientId = entry.metadata?.patientId || null;
    const admissionId = entry.metadata?.admissionId || null;

    const branchId = await deriveAuditBranchId(entry, billId, preauthId, admissionId, patientId, req.user?.branchId ?? null);

    await db.execute(sql`
      INSERT INTO audit_trail_tpa (branch_id, entity_type, entity_id, action, field_name, old_value, new_value,
        change_reason, bill_id, preauth_id, admission_id, patient_id,
        user_id, user_name, ip_address, session_id, metadata)
      VALUES (${branchId}, ${entry.entityType}, ${entry.entityId}, ${entry.action}, ${entry.fieldName || null},
        ${entry.oldValue || null}, ${entry.newValue || null}, ${entry.changeReason || null},
        ${billId}, ${preauthId}, ${admissionId}, ${patientId},
        ${req.user?.userId || null}, ${req.user?.username || null},
        ${req.ip || null}, ${req.user?.sessionId || null},
        ${entry.metadata ? JSON.stringify(entry.metadata) : null}::jsonb)
    `);
  } catch (e: any) {
    console.error("[AuditTrail] Failed to log:", e.message);
    throw new Error(`Audit trail logging failed: ${e.message}. Mutation blocked to preserve audit integrity.`);
  }
}

export async function logEntityChanges(
  req: Request,
  entityType: string,
  entityId: number,
  action: string,
  oldData: Record<string, any> | null,
  newData: Record<string, any>,
  reason?: string
) {
  if (action === "create") {
    await logAuditTrail(req, {
      entityType,
      entityId,
      action: "create",
      changeReason: reason,
      metadata: { fields: Object.keys(newData) },
    });
    return;
  }

  if (action === "delete") {
    await logAuditTrail(req, {
      entityType,
      entityId,
      action: "delete",
      changeReason: reason,
      metadata: oldData ? { deletedFields: Object.keys(oldData) } : undefined,
    });
    return;
  }

  if (!oldData) return;

  const trackedFields = Object.keys(newData);
  for (const field of trackedFields) {
    const oldVal = oldData[field];
    const newVal = newData[field];
    if (oldVal !== undefined && String(oldVal) !== String(newVal)) {
      await logAuditTrail(req, {
        entityType,
        entityId,
        action: action === "status_change" ? "status_change" : "update",
        fieldName: field,
        oldValue: oldVal != null ? String(oldVal) : undefined,
        newValue: newVal != null ? String(newVal) : undefined,
        changeReason: reason,
      });
    }
  }
}

export async function runFraudDetectionEngine(billId: number): Promise<{ alertsGenerated: number; alerts: any[] }> {
  try {
    const bill = await db.execute(sql`
      SELECT ib.*, p.first_name || ' ' || p.last_name as patient_name, p.mrn,
        p.gender, p.date_of_birth, ia.admission_date, ia.discharge_date,
        ia.diagnosis, ia.status as admission_status
      FROM insurance_bills ib
      JOIN patients p ON ib.patient_id = p.id
      LEFT JOIN ipd_admissions ia ON ib.admission_id = ia.id
      WHERE ib.id = ${billId}
    `);
    if (!bill.rows[0]) return { alertsGenerated: 0, alerts: [] };
    const b: any = bill.rows[0];

    const items = await db.execute(sql`SELECT * FROM insurance_bill_items WHERE bill_id = ${billId}`);
    const billItems: any[] = items.rows as any[];

    const alerts: any[] = [];

    const duplicates = await db.execute(sql`
      SELECT ib.id, ib.bill_number, ib.total_billed_amount
      FROM insurance_bills ib
      WHERE ib.patient_id = ${b.patient_id} AND ib.admission_id = ${b.admission_id}
        AND ib.id != ${billId} AND ib.status NOT IN ('draft')
    `);
    if (duplicates.rows.length > 0) {
      alerts.push({
        alert_type: "duplicate_claim", severity: "high",
        description: `Potential duplicate claim detected. ${duplicates.rows.length} other bill(s) exist for the same admission.`,
        detected_values: { duplicate_bills: duplicates.rows },
      });
    }

    if (b.preauth_id && b.approved_amount > 0 && b.total_billed_amount > b.approved_amount * 1.5) {
      alerts.push({
        alert_type: "inflated_billing", severity: "high",
        description: `Total billed amount (${b.total_billed_amount}) exceeds approved amount (${b.approved_amount}) by more than 50%.`,
        detected_values: { billed: b.total_billed_amount, approved: b.approved_amount, ratio: (b.total_billed_amount / b.approved_amount).toFixed(2) },
      });
    }

    const categoryAmounts: Record<string, number> = {};
    for (const item of billItems) {
      const cat = item.item_category || "general";
      categoryAmounts[cat] = (categoryAmounts[cat] || 0) + (item.gross_amount || 0);
    }
    if (b.total_billed_amount > 0) {
      for (const [cat, amt] of Object.entries(categoryAmounts)) {
        if (amt / b.total_billed_amount > 0.7 && cat !== "package" && billItems.length > 3) {
          alerts.push({
            alert_type: "upcoding", severity: "medium",
            description: `Category "${cat}" accounts for ${((amt / b.total_billed_amount) * 100).toFixed(0)}% of total bill - potential upcoding.`,
            detected_values: { category: cat, categoryAmount: amt, totalBilled: b.total_billed_amount },
          });
        }
      }
    }

    const itemNames = billItems.map(i => (i.item_name || "").toLowerCase());
    const uniqueNames = new Set(itemNames);
    if (itemNames.length > uniqueNames.size + 2 && itemNames.length > 5) {
      const duplicateItems = itemNames.filter((name, idx) => itemNames.indexOf(name) !== idx);
      alerts.push({
        alert_type: "unbundling", severity: "medium",
        description: `${itemNames.length - uniqueNames.size} duplicate item entries found - possible unbundling of services.`,
        detected_values: { duplicateItems: [...new Set(duplicateItems)] },
      });
    }

    if (b.admission_date && b.discharge_date) {
      const los = Math.ceil((new Date(b.discharge_date).getTime() - new Date(b.admission_date).getTime()) / (1000 * 60 * 60 * 24));
      if (los > 30) {
        alerts.push({
          alert_type: "excessive_duration", severity: "medium",
          description: `Length of stay is ${los} days which exceeds the 30-day threshold.`,
          detected_values: { los, admissionDate: b.admission_date, dischargeDate: b.discharge_date },
        });
      }
    }

    if (b.admission_status === "admitted" && b.discharge_date) {
      alerts.push({
        alert_type: "phantom_billing", severity: "critical",
        description: `Bill shows discharge date but patient admission status is still 'admitted' - possible phantom billing.`,
        detected_values: { admissionStatus: b.admission_status, dischargeDate: b.discharge_date },
      });
    }

    if (billItems.length === 0 && b.total_billed_amount > 0) {
      alerts.push({
        alert_type: "phantom_billing", severity: "critical",
        description: `Bill has a total billed amount of ${b.total_billed_amount} but no line items.`,
        detected_values: { totalBilled: b.total_billed_amount, itemCount: 0 },
      });
    }

    if (b.date_of_birth && b.gender) {
      const age = Math.floor((Date.now() - new Date(b.date_of_birth).getTime()) / (365.25 * 24 * 60 * 60 * 1000));
      const diagnosis = (b.diagnosis || "").toLowerCase();
      if (b.gender === "male" && (diagnosis.includes("hysterectomy") || diagnosis.includes("cesarean") || diagnosis.includes("c-section"))) {
        alerts.push({
          alert_type: "impossible_procedure", severity: "critical",
          description: `Gender-procedure mismatch: Male patient with diagnosis "${b.diagnosis}".`,
          detected_values: { gender: b.gender, diagnosis: b.diagnosis, age },
        });
      }
      if (age < 5 && (diagnosis.includes("knee replacement") || diagnosis.includes("hip replacement"))) {
        alerts.push({
          alert_type: "impossible_procedure", severity: "critical",
          description: `Age-procedure mismatch: ${age}-year-old patient with diagnosis "${b.diagnosis}".`,
          detected_values: { age, diagnosis: b.diagnosis },
        });
      }
    }

    let created = 0;
    for (const alert of alerts) {
      const existing = await db.execute(sql`
        SELECT id FROM fraud_alerts
        WHERE bill_id = ${billId} AND alert_type = ${alert.alert_type} AND source = 'automated'
          AND status IN ('open', 'investigating')
        LIMIT 1
      `);
      if (existing.rows.length > 0) continue;

      const seq = await db.execute(sql`SELECT nextval(pg_get_serial_sequence('fraud_alerts', 'id')) as n`);
      const alertNumber = `FRA-${String(seq.rows[0].n).padStart(5, "0")}`;
      await db.execute(sql`
        INSERT INTO fraud_alerts (id, branch_id, alert_number, alert_type, severity, status, source,
          bill_id, admission_id, patient_id, description, detected_values, rule_details)
        VALUES (${Number(seq.rows[0].n)}, ${b.branch_id ?? null}, ${alertNumber}, ${alert.alert_type}, ${alert.severity}, 'open', 'automated',
          ${billId}, ${b.admission_id}, ${b.patient_id}, ${alert.description},
          ${JSON.stringify(alert.detected_values)}::jsonb, ${"Automated detection on bill finalization"})
      `);
      created++;
    }

    return { alertsGenerated: created, alerts };
  } catch (e: any) {
    console.error("[FraudDetect] Engine error:", e.message);
    return { alertsGenerated: 0, alerts: [] };
  }
}
