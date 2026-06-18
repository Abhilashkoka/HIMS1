import { Router, type IRouter, type Request, type Response } from "express";
import { eq, desc, and, sql, or } from "drizzle-orm";
import { requireAuth, requirePermission, requireRole } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { branchScopeRawClause } from "../lib/branch-scope";
import { requireUserOrgId } from "../lib/tenant-scope";
import { db, pool, patientBillsTable, paymentReceiptsTable, patientsTable, appointmentsTable, appointmentBillsTable, opdPaymentWaiversTable, billingCountersTable, cashShiftsTable, concessionRequestsTable, refundRequestsTable, paymentExceptionsTable, ipdAdvanceDepositsTable, ipdDepositLedgerTable } from "@workspace/db";
import { createPatientBillRow } from "../services/billing/create-bill";
import {
  emitBillingPosted,
  emitBillingPaid,
  emitBillingPaymentReceived,
  emitBillingRefunded,
  emitBillingCancelled,
  resolveCancellationCategory,
  BUILTIN_CANCELLATION_CATEGORIES,
} from "../services/public-api/domain-events";
import { listMappings as listCancellationMappings } from "../services/public-api/cancellation-categories";
import { postReceiptJournal, reverseReceiptJournal } from "./finance";
import { paramId } from "../lib/query";

const router: IRouter = Router();

router.use("/billing/engine", requireAuth);

(async () => {
  try {
    await pool.query(`ALTER TABLE patient_bills ADD COLUMN IF NOT EXISTS referral_partner_id INT`);
    // Null out orphan rows so ADD CONSTRAINT below can succeed, then install
    // an FK so a direct INSERT cannot bypass the route-handler check. Mirrors
    // the OPD appointments referral_partner_id hardening.
    await pool.query(`
      UPDATE patient_bills
         SET referral_partner_id = NULL
       WHERE referral_partner_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM referral_partners rp WHERE rp.id = patient_bills.referral_partner_id
         )
    `);
    await pool.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'patient_bills_referral_partner_fk'
        ) THEN
          ALTER TABLE patient_bills
            ADD CONSTRAINT patient_bills_referral_partner_fk
            FOREIGN KEY (referral_partner_id) REFERENCES referral_partners(id)
            ON DELETE SET NULL;
        END IF;
      END $$
    `);
  } catch (err: any) {
    console.error("[billing-engine] referral_partner_id FK setup failed:", {
      code: err?.code, message: err?.message, detail: err?.detail
    });
  }
})();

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

/**
 * Standard branch-resolution for any handler that writes a row into
 * `patient_bills` (radiology, lab, OPD consultation, advance, etc.).
 *
 * IMPORTANT: This function NEVER returns null with a successful resolution.
 * The list endpoint preserves backward-compat by exposing `branch_id IS NULL`
 * legacy rows to all scoped readers. To prevent newly-created bills from
 * silently joining that legacy bucket (and thus becoming cross-branch
 * readable), all new writes — INCLUDING by super_admin / org_admin — must
 * carry a concrete branch_id.
 *
 * Resolution order:
 *   1. body.branchId (explicit caller selection — required for org-admins).
 *   2. req.user.branchId (JWT-bound branch for branch-scoped users).
 *   3. Single entry in req.allowedBranchIds (only-branch fallback for users
 *      whose RBAC allow-list has been resolved).
 * If none yield a value -> 403.
 *
 * Returns the resolved branchId, or null when a 4xx response has already
 * been sent and the handler must `return` immediately.
 */
function resolveBillBranchId(req: Request, res: Response): number | null {
  let billBranchId: number | null = req.body?.branchId != null
    ? Number(req.body.branchId)
    : (req.user?.branchId ?? null);
  if (billBranchId == null) {
    const scopeForWrite = req.allowedBranchIds;
    if (Array.isArray(scopeForWrite) && scopeForWrite.length === 1) {
      billBranchId = scopeForWrite[0]!;
    } else {
      res.status(403).json({ error: "branchId is required to create a bill" });
      return null;
    }
  }
  if (!Number.isFinite(billBranchId) || (billBranchId as number) <= 0) {
    res.status(400).json({ error: "Invalid branchId" });
    return null;
  }
  if (!assertBranchAllowed(req, res, billBranchId)) return null;
  return billBranchId;
}

/**
 * Auto-create (or reuse) an OPD visit for a consultation bill that wasn't
 * explicitly linked to a visit, link the bill to it, and add a matching
 * opd_billing_items row so OPD `total_billed` reconciles with the bill total
 * (otherwise total_billed=0 keeps billingStatus='unpaid' forever and the
 * visit_status never flips to 'registered_paid' on payment).
 *
 * Reuse rule: if an active visit already exists for the same
 * (patient, doctor, branch, today), return its id instead of creating a new one.
 * In that case we still attach the bill + add an opd_billing_items row.
 *
 * If a booked/confirmed appointment exists for today, mark it 'checked_in'
 * and link the new visit to it. Otherwise create a standalone walk-in visit.
 *
 * Called AFTER the patient_bills INSERT succeeds so we never orphan a visit
 * on bill-creation failure. Best-effort: callers should not surface errors to
 * the bill response.
 */
/**
 * Ensure there is an opd_queue entry for the (patient, doctor) pair today.
 * Called after a visit_status flips to 'registered_paid' so walk-in patients
 * (who never had an appointment) appear on the doctor's OPD queue. No-op if
 * an entry already exists. Best-effort: errors are logged, not thrown.
 */
async function ensureOpdQueueEntry(opts: {
  patientId: number;
  doctorId: number | null;
  branchId: number | null;
  visitId: number;
}): Promise<void> {
  const { patientId, doctorId, branchId, visitId } = opts;
  if (!doctorId || !branchId) return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Serialize token allocation per (branch, day-of-year) so concurrent
    // payments at the same branch can't compute the same MAX(token)+1.
    // Two-arg pg_advisory_xact_lock(int4, int4) — auto-released at COMMIT.
    await client.query(
      `SELECT pg_advisory_xact_lock($1::int4, EXTRACT(DOY FROM CURRENT_DATE)::int4)`,
      [branchId]
    );

    // Re-check existence inside the locked transaction so two callers for the
    // same (patient, doctor, day) can't both insert.
    const existing = await client.query(
      `SELECT id FROM opd_queue
        WHERE patient_id = $1 AND doctor_id = $2 AND branch_id = $3
          AND DATE(check_in_time) = CURRENT_DATE
          AND status NOT IN ('cancelled')
        LIMIT 1`,
      [patientId, doctorId, branchId]
    );
    if (existing.rows.length > 0) {
      await client.query("COMMIT");
      return;
    }

    const tokenRes = await client.query(
      `SELECT COALESCE(MAX(token_number), 0) + 1 AS next_token
         FROM opd_queue
        WHERE branch_id = $1 AND DATE(check_in_time) = CURRENT_DATE`,
      [branchId]
    );
    const tokenNumber = Number(tokenRes.rows[0].next_token);

    const vRes = await client.query(
      `SELECT chief_complaint FROM opd_visits WHERE id = $1`,
      [visitId]
    );
    const cc = vRes.rows[0]?.chief_complaint ?? null;

    await client.query(
      `INSERT INTO opd_queue
         (branch_id, patient_id, doctor_id, token_number, status, priority, chief_complaint, check_in_time)
       VALUES ($1, $2, $3, $4, 'waiting', 'normal', $5, NOW())`,
      [branchId, patientId, doctorId, tokenNumber, cc]
    );
    await client.query("COMMIT");
  } catch (e: any) {
    try { await client.query("ROLLBACK"); } catch {}
    console.error("[ensureOpdQueueEntry] failed:", e?.message || e);
  } finally {
    client.release();
  }
}

async function ensureOpdVisitForBilling(opts: {
  patientId: number;
  doctorId: number;
  branchId: number;
  userId: number | null;
  billId: number;
  billNetAmount: number;
}): Promise<number | null> {
  const { patientId, doctorId, branchId, userId, billId, billNetAmount } = opts;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let visitId: number | null = null;
    const existing = await client.query(
      `SELECT id FROM opd_visits
       WHERE patient_id = $1 AND doctor_id = $2 AND branch_id = $3
         AND visit_date::date = CURRENT_DATE AND status = 'active'
       ORDER BY id DESC LIMIT 1
       FOR UPDATE`,
      [patientId, doctorId, branchId]
    );

    if (existing.rows[0]) {
      visitId = existing.rows[0].id as number;
    } else {
      const aptRes = await client.query(
        `SELECT id, consultation_fees, department_id FROM opd_appointments
         WHERE patient_id = $1 AND doctor_id = $2 AND branch_id = $3
           AND appointment_date = CURRENT_DATE
           AND status IN ('booked','confirmed')
         ORDER BY id ASC LIMIT 1
         FOR UPDATE`,
        [patientId, doctorId, branchId]
      );
      const apt = aptRes.rows[0] || null;
      const appointmentId: number | null = apt?.id ?? null;
      const consultFees = apt?.consultation_fees || 0;
      const deptId = apt?.department_id ?? null;

      if (appointmentId) {
        await client.query(
          `UPDATE opd_appointments SET status = 'checked_in', check_in_time = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [appointmentId]
        );
      }

      const branchRes = await client.query(
        `SELECT code FROM auth_branches WHERE id = $1`, [branchId]
      );
      const branchCode = branchRes.rows[0]?.code || "GEN";
      const seqRes = await client.query(`SELECT nextval('visit_number_seq') as seq`);
      const seq = seqRes.rows[0].seq.toString().padStart(7, "0");
      const visitNumber = `OPD/${new Date().getFullYear()}/${branchCode}/${seq}`;

      const visitRes = await client.query(
        `INSERT INTO opd_visits
         (visit_number, patient_id, doctor_id, branch_id, appointment_id, department_id, visit_date,
          visit_type, visit_status, billing_status, consultation_fees, total_billed,
          registered_by, status)
         VALUES ($1, $2, $3, $4, $5, $6, NOW(), 'new', 'registered_unpaid', 'unpaid', $7, $7, $8, 'active')
         RETURNING id`,
        [visitNumber, patientId, doctorId, branchId, appointmentId, deptId, consultFees, userId]
      );
      visitId = visitRes.rows[0].id as number;
    }

    // Link the bill to the visit so the existing payment->visit sync fires.
    await client.query(
      `UPDATE patient_bills SET visit_id = $1 WHERE id = $2 AND visit_id IS NULL`,
      [visitId, billId]
    );

    // Mirror the bill total into opd_billing_items so total_billed reconciles
    // and billing_status flips to 'paid' once payment lands. Net amount is the
    // bill's final net (after concession/discount/GST).
    if (billNetAmount > 0) {
      await client.query(
        `INSERT INTO opd_billing_items
         (visit_id, item_type, item_name, item_code, quantity, unit_price, net_amount, status, created_by)
         VALUES ($1, 'consultation', 'Consultation (auto-linked from bill)', 'BILL-AUTO', 1, $2, $2, 'pending', $3)`,
        [visitId, billNetAmount, userId]
      );
    }

    await client.query("COMMIT");
    return visitId;
  } catch (err) {
    try { await client.query("ROLLBACK"); } catch {}
    throw err;
  } finally {
    client.release();
  }
}


router.get("/billing/engine/bills", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const status = req.query.status as string | undefined;
    const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;
    const billType = req.query.billType as string | undefined;
    const page = parseInt(req.query.page as string) || 1;
    const limit = Math.min(parseInt(req.query.limit as string) || 50, 200);
    const offset = (page - 1) * limit;

    // Task #829 — `format=csv` turns the cancelled-bills listing into a
    // downloadable file for finance reconciliation / month-end audit. The
    // CSV honours the same category + date-range filters as the on-screen
    // view but ignores pagination so the export is a snapshot of EVERY
    // matching row, not just the current 50-row page.
    const isCsv =
      typeof req.query.format === "string" &&
      req.query.format.toLowerCase() === "csv";

    // Optional cancelled-date range. Accepts YYYY-MM-DD bounds (inclusive)
    // and filters on the same column the listing is ordered by — cancelled_at
    // for the cancelled view, created_at otherwise. Malformed values are
    // ignored rather than 400-ing so a stale UI can't break the listing.
    const parseDateParam = (v: unknown): string | null => {
      if (typeof v !== "string") return null;
      const s = v.trim();
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
    };
    const fromDate = parseDateParam(req.query.fromDate);
    const toDate = parseDateParam(req.query.toDate);

    // Task #929 — `billNumber` exact-match lookup. When provided, the
    // is_cancelled / payment_status segregation is skipped so admins
    // jumping in from the cancellation-mapping drill-down land on the
    // bill regardless of its current state. Trimmed and length-capped
    // so a long pasted value can't slow down the index lookup.
    const billNumberRaw = typeof req.query.billNumber === "string"
      ? req.query.billNumber.trim().slice(0, 64)
      : "";

    // The cancelled-bills view (status=cancelled) shows only cancelled rows
    // and exposes the resolved cancellation_category as a filter so billing
    // leads can slice by reason category without scrolling. Mirrors the
    // shape of the partner-facing /v1/bills?cancelled=true&category=… path.
    const isCancelledView =
      typeof status === "string" && status.toLowerCase() === "cancelled";
    const categoryRaw = typeof req.query.category === "string"
      ? req.query.category.trim().toLowerCase()
      : "";

    let conditions: any[] = [];
    if (billNumberRaw !== "") {
      conditions.push(sql`pb.bill_number = ${billNumberRaw}`);
    } else if (isCancelledView || categoryRaw !== "") {
      conditions.push(sql`pb.is_cancelled = true`);
    } else {
      conditions.push(sql`pb.is_cancelled = false`);
      if (status && status !== "all") conditions.push(sql`pb.payment_status = ${status}`);
    }
    if (patientId) conditions.push(sql`pb.patient_id = ${patientId}`);
    if (billType && billType !== "all") conditions.push(sql`pb.bill_type = ${billType}`);

    if (categoryRaw !== "") {
      // Validate against the same vocabulary the public-api uses: built-ins
      // plus any per-org custom categories admins have defined. Unknown
      // values 400 with the allowed list so a stale UI cache surfaces a
      // helpful error instead of silently returning everything.
      const orgId = Number((req as any).user?.orgId ?? (req as any).user?.org_id ?? 0);
      const customRows = await listCancellationMappings(orgId);
      const allowed = Array.from(new Set([
        ...BUILTIN_CANCELLATION_CATEGORIES,
        ...customRows.map((r) => r.category),
      ]));
      if (!allowed.includes(categoryRaw)) {
        res.status(400).json({ error: "invalid category", allowed });
        return;
      }
      conditions.push(sql`pb.cancellation_category = ${categoryRaw}`);
    }

    // Date-range bounds, filtered on the same column the listing is ordered
    // by so the picker means "cancelled between" on the cancelled view and
    // "created between" elsewhere. `toDate` is treated as inclusive of the
    // whole day via a `< toDate + 1 day` half-open range.
    const dateCol = isCancelledView ? sql.raw("pb.cancelled_at") : sql.raw("pb.created_at");
    if (fromDate) conditions.push(sql`${dateCol} >= ${fromDate}::date`);
    if (toDate) conditions.push(sql`${dateCol} < (${toDate}::date + interval '1 day')`);

    // Branch scope enforcement.
    // Legacy/unscoped rows where pb.branch_id IS NULL remain visible to everyone
    // (these are pre-multi-branch records). Scoped users see those plus rows in their allowed branches.
    const scope = req.allowedBranchIds;
    if (scope !== undefined && scope !== null) {
      if (scope.length === 0) conditions.push(sql`pb.branch_id IS NULL`);
      else conditions.push(sql.raw(`(pb.branch_id IS NULL OR ${branchScopeRawClause(scope, "pb.branch_id")})`));
    }

    const whereClause = sql.join(conditions, sql` AND `);
    const orderCol = isCancelledView ? sql.raw("pb.cancelled_at") : sql.raw("pb.created_at");

    // CSV export branch — Task #829. Streams every matching row (capped at a
    // generous CSV_EXPORT_CAP so a runaway filter can't OOM the process) with
    // the columns shown on the cancelled-bills view. Pagination is ignored on
    // purpose: a half-page CSV would defeat the reconciliation use case.
    if (isCsv) {
      // The export emits cancellation-specific columns, so it only makes
      // sense for the cancelled view. Reject other statuses with a 400 rather
      // than handing back a file of non-cancelled rows under cancelled headers.
      if (!isCancelledView) {
        res.status(400).json({ error: "csv export is only available for status=cancelled" });
        return;
      }
      const CSV_EXPORT_CAP = 50000;
      const csvResult = await db.execute(sql`
        SELECT pb.bill_number,
          concat(p.first_name, ' ', p.last_name) as patient_name,
          p.mrn as patient_mrn,
          cu.full_name as cancelled_by_name,
          pb.cancellation_category,
          pb.cancellation_reason,
          pb.cancelled_at
        FROM patient_bills pb
        LEFT JOIN patients p ON pb.patient_id = p.id
        LEFT JOIN auth_users cu ON pb.cancelled_by = cu.id
        WHERE ${whereClause}
        ORDER BY ${orderCol} DESC
        LIMIT ${CSV_EXPORT_CAP}
      `);

      // RFC 4180 escaping — wrap fields containing comma / quote / CR / LF in
      // double-quotes with embedded quotes doubled. Mirrors the helper used by
      // the other CSV exports so files parse identically in Excel / Sheets.
      const csvEscape = (val: unknown): string => {
        const s = val == null ? "" : String(val);
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      };
      // Title-case a cancellation_category slug to match the on-screen badge
      // (e.g. "appointment_cancelled" → "Appointment cancelled"); blanks read
      // as "Uncategorised" exactly like the UI.
      const catLabel = (c: unknown): string => {
        const slug = typeof c === "string" ? c.replace(/_/g, " ").trim() : "";
        return slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : "Uncategorised";
      };

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      const stamp = new Date().toISOString().slice(0, 10);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="cancelled-bills-${stamp}.csv"`,
      );
      // UTF-8 BOM so Excel on Windows auto-detects UTF-8 and doesn't garble
      // non-Latin patient names when the file is double-clicked.
      const headerRow = [
        "Bill #", "Patient", "MRN", "Cancelled By", "Category", "Reason", "Cancelled Date",
      ];
      const lines = ["\uFEFF" + headerRow.map(csvEscape).join(",")];
      for (const row of csvResult.rows as any[]) {
        lines.push([
          csvEscape(row.bill_number),
          csvEscape(row.patient_name),
          csvEscape(row.patient_mrn),
          csvEscape(row.cancelled_by_name),
          csvEscape(catLabel(row.cancellation_category)),
          csvEscape(row.cancellation_reason),
          csvEscape(row.cancelled_at ? new Date(row.cancelled_at).toISOString() : ""),
        ].join(","));
      }
      res.send(lines.join("\n") + "\n");
      return;
    }

    // Cancelled rows include the canceller's display name so the cancellation
    // history table can render "Cancelled by … on …" without a second lookup.
    const result = await db.execute(sql`
      SELECT pb.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        u.full_name as created_by_name,
        cu.full_name as cancelled_by_name,
        rp.partner_name as referral_partner_name,
        rp.partner_type as referral_partner_type
      FROM patient_bills pb
      LEFT JOIN patients p ON pb.patient_id = p.id
      LEFT JOIN auth_users u ON pb.created_by = u.id
      LEFT JOIN auth_users cu ON pb.cancelled_by = cu.id
      LEFT JOIN referral_partners rp ON pb.referral_partner_id = rp.id
      WHERE ${whereClause}
      ORDER BY ${orderCol} DESC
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

// Vocabulary feed for the cancelled-bills filter dropdown — built-in
// categories plus any per-org custom categories admins have defined via
// the cancellation-mappings table. Gated by the standard billing:view
// RBAC so billing managers can populate the filter without needing the
// org-admin-only /public-api/cancellation-mappings list.
router.get(
  "/billing/engine/cancellation-categories",
  requireRbac("billing", null, null, "view"),
  async (req, res): Promise<void> => {
    try {
      const orgId = requireUserOrgId(req, res);
      if (orgId === null) return;
      const rows = await listCancellationMappings(orgId);
      const custom = Array.from(new Set(rows.map((r) => r.category)))
        .filter((c) => !BUILTIN_CANCELLATION_CATEGORIES.includes(c as any))
        .sort();
      res.json({
        builtin: [...BUILTIN_CANCELLATION_CATEGORIES],
        custom,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  },
);

router.get("/billing/engine/bills/:id", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    // Resolve the canceller's display name and role alongside the bill so
    // partners reconciling against this read endpoint see the same shape
    // they get on the `billing.cancelled` webhook (cancelledByName /
    // cancelledByRole). Both are NULL on bills that haven't been cancelled.
    const result = await db.execute(sql`
      SELECT pb.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn, p.phone as patient_phone,
        u.full_name as created_by_name,
        cu.full_name as "cancelledByName",
        cu.role      as "cancelledByRole"
      FROM patient_bills pb
      LEFT JOIN patients p ON pb.patient_id = p.id
      LEFT JOIN auth_users u  ON pb.created_by   = u.id
      LEFT JOIN auth_users cu ON pb.cancelled_by = cu.id
      WHERE pb.id = ${id}
    `);
    if (!result.rows.length) { res.status(404).json({ error: "Bill not found" }); return; }
    const bill = result.rows[0] as any;
    // Legacy bills with NULL branch_id are visible to all; scoped bills must match user scope.
    const scope = req.allowedBranchIds;
    if (scope !== undefined && scope !== null && bill.branch_id != null && !scope.includes(Number(bill.branch_id))) {
      res.status(403).json({ error: "Bill is in a branch outside your scope" }); return;
    }
    res.json(bill);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/referral-context", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const { visitId, appointmentId, patientId } = req.query as Record<string, string>;
    if (!visitId && !appointmentId && !patientId) {
      res.json(null);
      return;
    }
    let result: any = null;
    if (visitId) {
      const r = await pool.query(
        `SELECT rt.referred_by_partner_id, rp.partner_name, rp.partner_type, rp.partner_code
         FROM referral_transactions rt
         JOIN referral_partners rp ON rt.referred_by_partner_id = rp.id
         WHERE rt.visit_id = $1 AND rt.referral_direction = 'incoming'
         ORDER BY rt.created_at DESC LIMIT 1`, [visitId]
      );
      if (r.rows[0]) result = r.rows[0];
    }
    if (!result && appointmentId) {
      const r = await pool.query(
        `SELECT a.referral_partner_id as referred_by_partner_id, rp.partner_name, rp.partner_type, rp.partner_code
         FROM opd_appointments a
         JOIN referral_partners rp ON a.referral_partner_id = rp.id
         WHERE a.id = $1 AND a.referral_partner_id IS NOT NULL
         LIMIT 1`, [appointmentId]
      );
      if (r.rows[0]) result = r.rows[0];
    }
    if (!result && patientId) {
      const r = await pool.query(
        `SELECT rt.referred_by_partner_id, rp.partner_name, rp.partner_type, rp.partner_code
         FROM referral_transactions rt
         JOIN referral_partners rp ON rt.referred_by_partner_id = rp.id
         WHERE rt.patient_id = $1 AND rt.referral_direction = 'incoming'
         ORDER BY rt.created_at DESC LIMIT 1`, [patientId]
      );
      if (r.rows[0]) result = r.rows[0];
    }
    res.json(result);
  } catch (err: any) { res.status(500).json({ error: err.message }); }
});

router.post("/billing/engine/bills", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { patientId, doctorId, billType, patientCategory, items, visitId, admissionId,
            insuranceProfileId, tpaId, isDraft, concessionAmount, concessionReason, referralPartnerId } = req.body;

    if (!patientId || !billType || !items || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ error: "patientId, billType, and items are required" });
      return;
    }

    // Branch must be concrete on every new bill (incl. org_admin / super_admin)
    // — null/legacy branch_id rows are exposed to all scoped readers.
    const billBranchId = resolveBillBranchId(req, res);
    if (billBranchId === null) return;

    // Validate referral partner up-front so the bill is rejected (not silently
    // persisted with a broken tag) when the referenced partner does not exist
    // or is inactive. An FK backstops a direct INSERT, but this gives a clear
    // 404/400 instead of a 500 constraint violation.
    if (referralPartnerId != null) {
      const refCheck = await pool.query(
        "SELECT id, is_active FROM referral_partners WHERE id = $1",
        [referralPartnerId]
      );
      if (!refCheck.rows[0]) {
        res.status(404).json({ error: "Referral partner not found", field: "referralPartnerId" });
        return;
      }
      if (refCheck.rows[0].is_active === false) {
        res.status(400).json({ error: "Referral partner is inactive", field: "referralPartnerId" });
        return;
      }
    }

    // Shared helper does line-totals + bill-number + INSERT +
    // emitBillingPosted; OPD-side effects (visit auto-link, referral
    // bookkeeping, opd_billing_items) stay in this handler below
    // because they're not generic to all bill types.
    const created = await createPatientBillRow({
      orgId: Number(req.user?.orgId ?? 0),
      branchId: billBranchId,
      patientId: Number(patientId),
      doctorId: doctorId ? Number(doctorId) : null,
      visitId: visitId ? Number(visitId) : null,
      admissionId: admissionId ? Number(admissionId) : null,
      billType: String(billType),
      patientCategory: patientCategory ? String(patientCategory) : "general",
      items: (items as Array<Record<string, unknown>>).map((item) => ({
        serviceId: item["serviceId"] == null ? null : Number(item["serviceId"]),
        serviceName: String(item["serviceName"] ?? "Unknown Service"),
        quantity: Number(item["quantity"] ?? 1),
        unitRate: Math.max(0, Number(item["unitRate"] ?? 0)),
        discountPercent: Number(item["discountPercent"] ?? 0),
        gstRate: Number(item["gstRate"] ?? 0),
      })),
      concessionAmount: Number(concessionAmount) || 0,
      concessionReason: concessionReason ?? null,
      insuranceProfileId: insuranceProfileId ?? null,
      tpaId: tpaId ?? null,
      isDraft: isDraft ?? false,
      referralPartnerId: referralPartnerId ?? null,
      createdBy: req.user?.userId ?? null,
    });
    const createdBill = created.raw as any;
    const processedItems = Array.isArray(createdBill.items)
      ? createdBill.items
      : JSON.parse(typeof createdBill.items === "string" ? createdBill.items : "[]");

    // Auto-link an OPD visit when a consultation bill is raised without one,
    // so the patient appears in the OPD Visits tab after payment. Done after
    // the bill INSERT succeeds to avoid orphan visits on bill-creation failure.
    // Best-effort: a failure here must not surface as a bill-creation failure.
    if (!visitId && billType === "OPD_consultation" && patientId && doctorId && !isDraft) {
      try {
        const autoVisitId = await ensureOpdVisitForBilling({
          patientId: Number(patientId),
          doctorId: Number(doctorId),
          branchId: billBranchId,
          userId: req.user?.userId ?? null,
          billId: createdBill.id,
          billNetAmount: Number(createdBill.net_amount) || 0,
        });
        if (autoVisitId) createdBill.visit_id = autoVisitId;
      } catch (e: any) {
        console.error("[OPD auto-visit] Failed to ensure visit for bill:", e?.message || e);
      }
    }

    if (referralPartnerId && !isDraft) {
      try {
        const existingRef = await pool.query(
          `SELECT id FROM referral_transactions WHERE final_bill_id = $1 LIMIT 1`,
          [createdBill.id]
        );
        if (existingRef.rows.length === 0) {
          const refCheck = visitId
            ? await pool.query(`SELECT id FROM referral_transactions WHERE visit_id = $1 AND referred_by_partner_id = $2 LIMIT 1`, [visitId, referralPartnerId])
            : { rows: [] };
          if (refCheck.rows.length > 0) {
            await pool.query(
              `UPDATE referral_transactions SET final_bill_id = $1, gross_bill_amount = $2, net_bill_amount = $3, status = 'completed' WHERE id = $4`,
              [createdBill.id, createdBill.net_amount, createdBill.net_amount, refCheck.rows[0].id]
            );
          } else {
            const refNumRes = await pool.query(
              `SELECT COALESCE(MAX(CAST(SUBSTRING(referral_number FROM '[0-9]+$') AS INT)), 0) + 1 as next_num FROM referral_transactions`
            );
            const refNum = `REF/${new Date().getFullYear()}/${String(refNumRes.rows[0].next_num).padStart(6, '0')}`;
            const refOrgId = req.user?.orgId;
            const refBranchId = billBranchId ?? req.user?.branchId ?? null;
            if (refOrgId == null || refBranchId == null) {
              console.warn("[Billing->Referral] Skipping referral_transactions insert: missing org_id/branch_id from auth context");
            } else {
              await pool.query(
                `INSERT INTO referral_transactions 
                 (referral_number, org_id, branch_id, referral_direction, referred_by_partner_id,
                  patient_id, visit_id, final_bill_id, referral_date, gross_bill_amount, net_bill_amount,
                  status, incentive_status, created_by)
                 VALUES ($1, $2, $3, 'incoming', $4, $5, $6, $7, CURRENT_DATE, $8, $9, 'completed', 'pending', $10)`,
                [refNum, refOrgId, refBranchId, referralPartnerId, patientId, visitId || null,
                 createdBill.id, createdBill.net_amount, createdBill.net_amount, req.user?.userId || null]
              );
            }
          }
        }
      } catch (refErr: any) {
        console.error("[Billing->Referral] Error linking referral transaction:", refErr.message);
      }
    }

    if (visitId && !isDraft) {
      try {
        const existingItems = await db.execute(sql`
          SELECT COUNT(*) as cnt FROM opd_billing_items WHERE visit_id = ${visitId} AND status NOT IN ('cancelled','waived')
        `);
        const hasExisting = parseInt((existingItems.rows[0] as any).cnt) > 0;
        if (!hasExisting) {
          for (const item of processedItems) {
            await db.execute(sql`
              INSERT INTO opd_billing_items (visit_id, item_name, item_type, quantity, unit_price, net_amount, status, created_by)
              VALUES (${visitId}, ${item.serviceName}, ${'service'}, ${item.quantity}, ${String(item.unitRate)}, ${String(item.netAmount)}, ${'pending'}, ${req.user?.userId || null})
            `);
          }
        }
        const billedRes = await db.execute(sql`
          SELECT COALESCE(SUM(net_amount), 0) as total_billed
          FROM opd_billing_items WHERE visit_id = ${visitId} AND status NOT IN ('cancelled','waived')
        `);
        const totalBilled = parseFloat((billedRes.rows[0] as any).total_billed);
        await db.execute(sql`
          UPDATE opd_visits SET total_billed = ${String(totalBilled)}, updated_at = NOW() WHERE id = ${visitId}
        `);
      } catch (syncErr: any) {
        console.error("[Billing->OPD sync] Error syncing billing items to OPD visit:", syncErr.message);
      }
    }

    res.status(201).json(createdBill);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/engine/bills/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { items, patientCategory, isDraft, concessionAmount, concessionReason } = req.body;

    const [existing] = await db.select().from(patientBillsTable).where(eq(patientBillsTable.id, id));
    if (!existing) { res.status(404).json({ error: "Bill not found" }); return; }
    if (existing.paymentStatus === "paid") { res.status(400).json({ error: "Cannot edit a paid bill" }); return; }
    // Branch-scope write enforcement: caller must be allowed to write to the bill's branch.
    if (!assertBranchAllowed(req, res, (existing as any).branchId ?? null, { allowNull: true })) return;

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

router.post("/billing/engine/bills/:id/cancel", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { reason } = req.body;
    if (!reason) { res.status(400).json({ error: "Cancellation reason required" }); return; }

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can cancel bills" });
      return;
    }
    // Branch-scope write enforcement.
    const targetRes = await db.execute(sql`
      SELECT id, branch_id, bill_number, patient_id, bill_type, net_amount,
             amount_paid, balance_due, payment_status, is_cancelled, org_id
      FROM patient_bills WHERE id = ${id}
    `);
    const target = targetRes.rows[0] as any;
    if (!target) { res.status(404).json({ error: "Bill not found" }); return; }
    if (!assertBranchAllowed(req, res, target.branch_id ?? null, { allowNull: true })) return;

    const wasAlreadyCancelled = target.is_cancelled === true;
    // Consult the per-org admin-defined phrase mapping table first; fall
    // back to the built-in keyword categoriser when nothing matches. This
    // keeps the persisted `cancellation_category` column in sync with what
    // we put on the wire in the `billing.cancelled` webhook payload.
    const cancellationCategory = await resolveCancellationCategory(
      Number(req.user?.orgId ?? target.org_id ?? 0),
      reason,
    );

    await db.execute(sql`
      UPDATE patient_bills SET
        is_cancelled = true,
        cancellation_reason = ${reason},
        cancellation_category = ${cancellationCategory},
        cancelled_by = ${req.user.userId},
        cancelled_at = NOW(),
        payment_status = 'refunded',
        last_updated_at = NOW()
      WHERE id = ${id}
    `);

    // Resolve the canceller's display name and role so partner consumers
    // don't have to translate the user id themselves.
    let cancelledByName: string | null = null;
    let cancelledByRole: string | null = null;
    try {
      const u = await db.execute(sql`
        SELECT full_name, role FROM auth_users WHERE id = ${req.user.userId} LIMIT 1
      `);
      const row = u.rows[0] as any;
      if (row) {
        cancelledByName = row.full_name ?? null;
        cancelledByRole = row.role ?? null;
      }
    } catch (e: any) {
      console.error("[billing.cancel] user lookup failed:", e?.message || e);
    }

    emitBillingCancelled({
      orgId: Number(req.user?.orgId ?? target.org_id ?? 0),
      bill: {
        id: Number(target.id),
        bill_number: target.bill_number,
        patient_id: target.patient_id,
        bill_type: target.bill_type,
        branch_id: target.branch_id,
        net_amount: target.net_amount,
        amount_paid: target.amount_paid,
        balance_due: target.balance_due,
        payment_status: "refunded",
      },
      reason,
      cancelledBy: req.user.userId,
      cancelledByName,
      cancelledByRole,
      // Pass the already-resolved category so the wire payload is
      // guaranteed to match the value we just persisted, even if a mapping
      // is mutated between the DB write and the (fire-and-forget) emit.
      cancellationCategory,
      wasAlreadyCancelled,
    });

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.post("/billing/engine/bills/:id/concession", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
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

router.post("/billing/engine/bills/:id/approve-concession", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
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

router.post("/billing/engine/bills/:id/waive", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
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


router.post("/billing/engine/payments", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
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

    const receipts: any[] = [];
    const receiptPaymentInputs: any[] = [];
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
      receiptPaymentInputs.push(p);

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

    // Auto-post an accounting journal per receipt (Task #853): Dr cash/bank,
    // Cr Patient Receivables (or Patient Advances for advance payments). This is
    // what makes the receipt surface in /finance/bank-recon/suggestions as an
    // incoming credit-line match. Best-effort and non-fatal: a finance setup gap
    // (no open period / missing account) must never block collecting a payment —
    // mirrors the IPD/OPD sync blocks below, which also fail soft.
    {
      const journalOrgId = Number(req.user?.orgId ?? bill.org_id ?? 1) || 1;
      const journalBranchId =
        Number(req.user?.branchId ?? bill.branch_id ?? 0) || (bill.branch_id ?? null);
      for (const r of receipts) {
        const rr = r as any;
        const recAmount = Number(rr.amount) || 0;
        if (recAmount <= 0) continue;
        try {
          await postReceiptJournal({
            orgId: journalOrgId,
            branchId: journalBranchId as number,
            userId: req.user?.userId ?? null,
            sourceModule: "patient_receipt",
            sourceId: Number(rr.id),
            amount: recAmount,
            paymentMode: String(rr.payment_mode || "cash"),
            receiptDate: rr.receipt_date ?? null,
            isAdvance: rr.is_advance_payment === true,
            reference: rr.payment_reference ?? rr.receipt_number ?? null,
          });
        } catch (journalErr: unknown) {
          req.log?.error(
            { err: journalErr, receiptId: rr.id, billId },
            "Auto-post receipt journal failed (payment still recorded)",
          );
        }
      }
    }

    // IPD ledger sync: when a bill that references an IPD admission is paid
    // through the generic billing engine, the IPD deposit balance must reflect
    // the payment. The canonical IPD deposit path (/ipd/deposits) already writes
    // both ipd_advance_deposits and ipd_deposit_ledger; this mirrors it for the
    // case where the cashier collects against an IPD-referenced bill here.
    // Only triggers when reference_type='ipd_admission' (explicit linkage) so it
    // never accidentally double-counts deposits taken through other paths.
    if (
      bill.reference_type === "ipd_admission" &&
      bill.reference_id != null &&
      totalCollected > 0
    ) {
      try {
        const admissionId = Number(bill.reference_id);
        if (Number.isFinite(admissionId) && admissionId > 0) {
          // Org-scope the admission lookup so a cross-tenant bill cannot mutate
          // another tenant's IPD ledger. If admission.org_id differs from bill.org_id,
          // we silently skip the mirror write (the payment itself still succeeds).
          const admRes = await db.execute(sql`
            SELECT id, patient_id, branch_id, org_id FROM ipd_admissions
            WHERE id = ${admissionId}
              AND COALESCE(org_id, 0) = COALESCE(${bill.org_id ?? null}::int, 0)
            LIMIT 1
          `);
          if (admRes.rows.length) {
            const adm: any = admRes.rows[0];
            // Idempotency guard: if a prior deposit row already references this exact
            // bill (e.g. retry after a transient failure), skip re-inserting to avoid
            // double-crediting the IPD deposit ledger. We use a flag (not `return`)
            // because we are inside the route handler — `return` would skip the OPD
            // visit / order updates that follow this block.
            const existing = await db.execute(sql`
              SELECT id FROM ipd_advance_deposits
              WHERE admission_id = ${admissionId}
                AND deposit_number LIKE ${`BIL-${bill.bill_number || billId}-%`}
              LIMIT 1
            `);
            const skipIpdSync = existing.rows.length > 0;
            if (skipIpdSync) {
              req.log?.info({ billId, admissionId }, "IPD ledger sync skipped: deposit already exists for this bill");
            }
            if (!skipIpdSync) {
            const balRes = await db.execute(sql`
              SELECT COALESCE(SUM(
                CASE WHEN entry_type IN ('deposit','topup','refund_reversal') THEN amount::numeric
                     ELSE -amount::numeric END
              ), 0) AS bal
              FROM ipd_deposit_ledger WHERE admission_id = ${admissionId}
            `);
            const currentBal = Number((balRes.rows[0] as any).bal) || 0;
            const newLedgerBalance = currentBal + totalCollected;
            const firstMode = (payments[0] as any)?.paymentMode || "cash";
            const firstRef = (payments[0] as any)?.paymentReference || null;
            const billingReceiptNumber =
              receipts.length > 0 ? (receipts[0] as any).receipt_number : null;

            const depositNumber = `BIL-${bill.bill_number || billId}-${Date.now()}`;
            const [deposit] = await db.insert(ipdAdvanceDepositsTable).values({
              depositNumber,
              patientId: Number(adm.patient_id),
              admissionId,
              depositType: "topup",
              amount: String(Math.round(totalCollected * 100) / 100),
              paymentMode: firstMode,
              paymentReference: firstRef,
              notes: `Collected via Billing module (Bill ${bill.bill_number || billId}${billingReceiptNumber ? `, Receipt ${billingReceiptNumber}` : ""})`,
              createdBy: req.user?.userId || null,
            }).returning();

            await db.insert(ipdDepositLedgerTable).values({
              admissionId,
              patientId: Number(adm.patient_id),
              depositId: deposit.id,
              entryType: "topup",
              amount: String(Math.round(totalCollected * 100) / 100),
              runningBalance: String(Math.round(newLedgerBalance * 100) / 100),
              description: `Advance via Billing module bill ${bill.bill_number || billId}${billingReceiptNumber ? ` (Receipt ${billingReceiptNumber})` : ""}`,
              referenceType: "deposit",
              referenceId: deposit.id,
              createdBy: req.user?.userId || null,
            });
            } // end if (!skipIpdSync)
          }
        }
      } catch (ledgerErr: unknown) {
        // Never block the payment response on ledger-sync failure; surface for ops.
        req.log?.error({ err: ledgerErr, billId }, "IPD ledger sync failed for billing engine payment");
      }
    }

    if (bill.visit_id) {
      try {
        for (const p of payments) {
          const pAmount = Number(p.amount) || 0;
          if (pAmount <= 0) continue;
          const mode = p.paymentMode || "cash";
          const opdReceiptNum = `BIL-${receipts.length > 0 ? (receipts[0] as any).receipt_number : 'N/A'}`;
          await db.execute(sql`
            INSERT INTO opd_visit_payments (visit_id, payment_mode, amount, reference_number, receipt_number, received_by, notes)
            VALUES (${bill.visit_id}, ${mode}, ${String(pAmount)}, ${p.paymentReference || null}, ${opdReceiptNum}, ${req.user?.userId || null}, ${'Payment via Billing Module'})
          `);
        }

        const billedRes = await db.execute(sql`
          SELECT COALESCE(SUM(net_amount), 0) as total_billed
          FROM opd_billing_items WHERE visit_id = ${bill.visit_id} AND status NOT IN ('cancelled','waived')
        `);
        const paidRes = await db.execute(sql`
          SELECT COALESCE(SUM(amount), 0) as total_paid FROM opd_visit_payments WHERE visit_id = ${bill.visit_id}
        `);
        const totalBilled = parseFloat((billedRes.rows[0] as any).total_billed);
        const totalOpdPaid = parseFloat((paidRes.rows[0] as any).total_paid);
        const billingStatus = totalOpdPaid >= totalBilled && totalBilled > 0 ? "paid" : totalOpdPaid > 0 ? "partial" : "unpaid";

        await db.execute(sql`
          UPDATE opd_visits SET
            total_paid = ${String(totalOpdPaid)},
            billing_status = ${billingStatus},
            updated_at = NOW()
          WHERE id = ${bill.visit_id}
        `);

        if (billingStatus === "paid") {
          const visitRes = await db.execute(sql`SELECT visit_status, doctor_id, branch_id, patient_id FROM opd_visits WHERE id = ${bill.visit_id}`);
          if (visitRes.rows.length && (visitRes.rows[0] as any).visit_status === "registered_unpaid") {
            await db.execute(sql`
              UPDATE opd_visits SET visit_status = 'registered_paid', updated_at = NOW() WHERE id = ${bill.visit_id}
            `);
          }
          // Make sure the patient lands on the doctor's OPD queue once paid.
          if (visitRes.rows.length) {
            const v = visitRes.rows[0] as any;
            await ensureOpdQueueEntry({
              patientId: Number(v.patient_id),
              doctorId: v.doctor_id != null ? Number(v.doctor_id) : null,
              branchId: v.branch_id != null ? Number(v.branch_id) : null,
              visitId: Number(bill.visit_id),
            });
          }
        }

        if (billingStatus === "paid") {
          await db.execute(sql`
            UPDATE opd_investigation_orders SET payment_status = 'paid'
            WHERE visit_id = ${bill.visit_id} AND payment_status != 'paid'
          `);
          await db.execute(sql`
            UPDATE opd_procedures SET payment_status = 'paid'
            WHERE visit_id = ${bill.visit_id} AND payment_status != 'paid'
          `);
        }
      } catch (syncErr: any) {
        console.error("[Billing->OPD sync] Error syncing payment to OPD visit:", syncErr.message);
      }
    }

    const orgIdForEvents = Number(req.user?.orgId ?? bill.org_id ?? 0);

    {
      let runningPaid = previousPaid;
      for (let i = 0; i < receipts.length; i++) {
        const r = receipts[i] as any;
        const rAmount = Number(r.amount) || 0;
        runningPaid = Math.round((runningPaid + rAmount) * 100) / 100;
        const runningBalance = Math.max(0, Math.round((netAmount - runningPaid) * 100) / 100);
        const runningStatus = runningBalance <= 0 ? "paid" : runningPaid > 0 ? "partial" : "pending";
        emitBillingPaymentReceived({
          orgId: orgIdForEvents,
          bill: {
            id: Number(bill.id),
            bill_number: bill.bill_number,
            patient_id: bill.patient_id,
            bill_type: bill.bill_type,
            branch_id: bill.branch_id,
            net_amount: bill.net_amount,
          },
          receipt: {
            id: Number(r.id),
            receipt_number: r.receipt_number,
            payment_mode: r.payment_mode,
            amount: r.amount,
            card_last_4: r.card_last_4,
            is_advance_payment: r.is_advance_payment,
            created_at: r.created_at,
          },
          amountPaidAfter: String(runningPaid),
          balanceDueAfter: String(runningBalance),
          paymentStatusAfter: runningStatus,
        });
      }
    }

    if (newStatus === "paid") {
      emitBillingPaid({
        orgId: orgIdForEvents,
        bill: {
          id: Number(bill.id),
          bill_number: bill.bill_number,
          patient_id: bill.patient_id,
          bill_type: bill.bill_type,
          branch_id: bill.branch_id,
          net_amount: bill.net_amount,
          amount_paid: String(Math.round(newPaid * 100) / 100),
          balance_due: String(newBalance),
          payment_status: newStatus,
        },
        paymentMode: payments.length === 1 ? (payments[0].paymentMode || "cash") : "mixed",
      });
    }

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


router.get("/billing/engine/receipts", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const billId = req.query.billId ? parseInt(req.query.billId as string) : undefined;
    const patientId = req.query.patientId ? parseInt(req.query.patientId as string) : undefined;

    // Cancelled receipts are hidden by default so existing consumers keep
    // seeing only active receipts in their dashboards. Partners reconciling
    // reversals can opt in via `status=cancelled` (only reversed receipts)
    // or `status=all` (both). The legacy `includeCancelled=true` flag is a
    // convenience alias for `status=all`. Anything else falls back to the
    // default active-only view.
    const statusRaw = typeof req.query.status === "string"
      ? req.query.status.trim().toLowerCase()
      : "";
    const includeCancelled = req.query.includeCancelled === "true";
    let cancelledFilter: any | null = sql`pr.is_cancelled = false`;
    if (statusRaw === "all" || includeCancelled) {
      cancelledFilter = null;
    } else if (statusRaw === "cancelled") {
      cancelledFilter = sql`pr.is_cancelled = true`;
    }

    // Seed with TRUE so `status=all` with no bill/patient filter still
    // produces a valid WHERE clause (sql.join over an empty array would not).
    let conditions: any[] = [sql`TRUE`];
    if (cancelledFilter) conditions.push(cancelledFilter);
    if (billId) conditions.push(sql`pr.bill_id = ${billId}`);
    if (patientId) conditions.push(sql`pr.patient_id = ${patientId}`);

    const whereClause = sql.join(conditions, sql` AND `);

    // Resolve the reverser's display name and role alongside each receipt
    // so partners reconciling refunds see the same canceller shape that the
    // cancelled-bill read endpoint exposes (cancelledByName /
    // cancelledByRole). Both are NULL on receipts that have never been
    // cancelled. The default filter excludes cancelled receipts, but the
    // columns are still projected so the response shape stays uniform if
    // the filter is widened.
    const result = await db.execute(sql`
      SELECT pr.*,
        pb.bill_number,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn,
        u.full_name as cashier_name,
        cu.full_name as "cancelledByName",
        cu.role      as "cancelledByRole"
      FROM payment_receipts pr
      LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
      LEFT JOIN patients p ON pr.patient_id = p.id
      LEFT JOIN auth_users u  ON pr.cashier_id   = u.id
      LEFT JOIN auth_users cu ON pr.cancelled_by = cu.id
      WHERE ${whereClause}
      ORDER BY pr.created_at DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/receipts/:id", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    // Resolve the reverser's display name and role alongside the receipt
    // so partners reconciling refunds see the same canceller shape that the
    // cancelled-bill read endpoint exposes (cancelledByName /
    // cancelledByRole). Both are NULL on receipts that have never been
    // cancelled.
    //
    // Per-tenant org-letterhead lookup keys on `org_settings.org_id`
    // (Task #1148). The legacy `os.id = 1` join only worked because the
    // historical seed pinned id == orgId for the default tenant; in a
    // real multi-tenant deploy that pattern silently leaks one tenant's
    // letterhead onto another tenant's receipt. Source the orgId from
    // the JWT, with a `1` fallback for legacy tokens that pre-date the
    // orgId claim.
    const receiptOrgId = Number(req.user?.orgId ?? 1) || 1;
    const result = await db.execute(sql`
      SELECT pr.*,
        pb.bill_number, pb.items, pb.subtotal, pb.discount_amount,
        pb.gst_amount, pb.net_amount, pb.bill_type,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn, p.phone as patient_phone,
        u.full_name as cashier_name,
        cu.full_name as "cancelledByName",
        cu.role      as "cancelledByRole",
        os.org_name, os.address as org_address, os.city as org_city,
        os.phone as org_phone, os.gstin
      FROM payment_receipts pr
      LEFT JOIN patient_bills pb ON pr.bill_id = pb.id
      LEFT JOIN patients p ON pr.patient_id = p.id
      LEFT JOIN auth_users u  ON pr.cashier_id   = u.id
      LEFT JOIN auth_users cu ON pr.cancelled_by = cu.id
      LEFT JOIN org_settings os ON os.org_id = ${receiptOrgId}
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


router.post("/billing/engine/receipts/:id/cancel", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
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

    // Reverse the auto-posted accounting journal (Task #853) so the cancelled
    // receipt no longer shows as an unmatched incoming bank line. Best-effort:
    // receipts collected before auto-posting have no journal to reverse, and a
    // finance gap must not block the cancellation.
    try {
      await reverseReceiptJournal({
        orgId: Number(req.user.orgId ?? receipt.org_id ?? 1) || 1,
        branchId:
          Number(req.user.branchId ?? receipt.branch_id ?? 0) || (receipt.branch_id ?? null),
        userId: req.user.userId ?? null,
        sourceModule: "patient_receipt",
        sourceId: Number(id),
        reason,
      });
    } catch (journalErr: unknown) {
      req.log?.error(
        { err: journalErr, receiptId: id },
        "Reverse receipt journal failed (receipt still cancelled)",
      );
    }

    const billResult = await db.execute(sql`SELECT * FROM patient_bills WHERE id = ${receipt.bill_id}`);
    let postRefundBill: any = null;
    let postRefundPaid = 0;
    let postRefundBalance = 0;
    let postRefundStatus = "pending";
    if (billResult.rows.length) {
      const bill = billResult.rows[0] as any;
      postRefundBill = bill;
      postRefundPaid = Math.max(0, Number(bill.amount_paid) - Number(receipt.amount));
      const rawBalance = Number(bill.net_amount) - postRefundPaid;
      postRefundBalance = Math.round(Math.max(0, rawBalance) * 100) / 100;
      postRefundPaid = Math.round(postRefundPaid * 100) / 100;
      postRefundStatus = postRefundPaid <= 0 ? "pending" : "partial";

      await db.execute(sql`
        UPDATE patient_bills SET
          amount_paid = ${String(postRefundPaid)},
          balance_due = ${String(postRefundBalance)},
          payment_status = ${postRefundStatus},
          last_updated_at = NOW()
        WHERE id = ${receipt.bill_id}
      `);
    }

    if (postRefundBill) {
      // Resolve canceller name/role so the refund webhook carries the same
      // actor identity as the cancellation event family (task-810).
      let cancelledByName: string | null = null;
      let cancelledByRole: string | null = null;
      try {
        const u = await db.execute(sql`
          SELECT full_name, role FROM auth_users WHERE id = ${req.user.userId} LIMIT 1
        `);
        const row = u.rows[0] as any;
        if (row) {
          cancelledByName = row.full_name ?? null;
          cancelledByRole = row.role ?? null;
        }
      } catch (e: any) {
        console.error("[billing.receipt-cancel] user lookup failed:", e?.message || e);
      }

      emitBillingRefunded({
        orgId: Number(req.user?.orgId ?? postRefundBill.org_id ?? 0),
        bill: {
          id: Number(postRefundBill.id),
          bill_number: postRefundBill.bill_number,
          patient_id: postRefundBill.patient_id,
          bill_type: postRefundBill.bill_type,
          branch_id: postRefundBill.branch_id,
          net_amount: postRefundBill.net_amount,
        },
        originalReceipt: {
          id: Number(receipt.id),
          receipt_number: receipt.receipt_number,
          payment_mode: receipt.payment_mode,
          amount: receipt.amount,
          card_last_4: receipt.card_last_4,
        },
        reversalReceiptNumber,
        reason,
        cancelledByName,
        cancelledByRole,
        amountPaidAfter: String(postRefundPaid),
        balanceDueAfter: String(postRefundBalance),
        paymentStatusAfter: postRefundStatus,
      });
    }

    res.json({ success: true, reversalReceipt: reversalReceiptNumber });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/engine/gate/check/:serviceType/:serviceId", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const { serviceType, serviceId } = req.params;

    const billResult = await db.execute(sql`
      SELECT pb.id, pb.bill_number, pb.net_amount, pb.amount_paid, pb.balance_due, pb.payment_status
      FROM patient_bills pb
      WHERE pb.bill_type = ${serviceType}
        AND pb.is_cancelled = false
        AND (pb.visit_id = ${parseInt(String(serviceId))} OR pb.admission_id = ${parseInt(String(serviceId))} OR pb.id = ${parseInt(String(serviceId))})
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
      WHERE service_type = ${serviceType} AND service_id = ${parseInt(String(serviceId))}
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

router.get("/billing/engine/gate/log", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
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


router.get("/billing/engine/stats", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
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

// Cancelled-bill counts grouped by resolved cancellation_category over a
// configurable trailing window (default 30 days). Powers the finance
// dashboard "Cancellations by Category" tile so leadership can spot trends
// (e.g. spike in 'duplicate' = front-desk training issue). Branch-scoped the
// same way as the bills list, and gated by billing:view.
router.get("/billing/engine/cancellation-summary", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    // `days` clamps to 1..365 so a pasted huge value can't run an unbounded
    // scan; defaults to 30 to match the dashboard tile's default range.
    const rawDays = Number(req.query.days);
    const days = Number.isFinite(rawDays) ? Math.min(365, Math.max(1, Math.trunc(rawDays))) : 30;

    const conditions: any[] = [
      sql`pb.is_cancelled = true`,
      sql`pb.cancelled_at >= (now() - (${days}::int * interval '1 day'))`,
    ];

    // Same branch-scope rules as GET /billing/engine/bills: legacy NULL-branch
    // rows stay visible to everyone, scoped users also see their branches.
    const scope = req.allowedBranchIds;
    if (scope !== undefined && scope !== null) {
      if (scope.length === 0) conditions.push(sql`pb.branch_id IS NULL`);
      else conditions.push(sql.raw(`(pb.branch_id IS NULL OR ${branchScopeRawClause(scope, "pb.branch_id")})`));
    }

    const whereClause = sql.join(conditions, sql` AND `);
    const result = await db.execute(sql`
      SELECT COALESCE(NULLIF(TRIM(pb.cancellation_category), ''), 'other') AS category,
             COUNT(*)::int AS count
      FROM patient_bills pb
      WHERE ${whereClause}
      GROUP BY 1
      ORDER BY count DESC, category ASC
    `);

    const categories = (result.rows as any[]).map((r) => ({
      category: String(r.category),
      count: Number(r.count),
    }));
    const total = categories.reduce((sum, c) => sum + c.count, 0);

    res.json({ days, total, categories });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get("/billing/engine/services/search", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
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

router.post("/billing/appointment/create-bill", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { appointmentId, patientId, doctorId, visitType, patientCategory } = req.body;
    if (!appointmentId || !patientId || !doctorId) {
      res.status(400).json({ error: "appointmentId, patientId, and doctorId are required" });
      return;
    }
    const billBranchId = resolveBillBranchId(req, res); if (billBranchId === null) return;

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

    const billNumber = await generateBillNumber(billBranchId || undefined);
    const paymentStatus = isReviewWaived ? "waived" : "pending";

    const billResult = await db.execute(sql`
      INSERT INTO patient_bills (
        bill_number, patient_id, bill_type, patient_category,
        items, subtotal, discount_amount, taxable_amount, gst_amount,
        net_amount, amount_paid, balance_due, payment_status, created_by, branch_id
      ) VALUES (
        ${billNumber}, ${patientId}, ${"OPD_consultation"}, ${pc},
        ${JSON.stringify(items)}::jsonb,
        ${String(consultationRate)}, ${"0"}, ${String(consultationRate)},
        ${String(gstAmount)}, ${String(netAmount)},
        ${isReviewWaived ? String(netAmount) : "0"},
        ${isReviewWaived ? "0" : String(netAmount)},
        ${paymentStatus}, ${req.user?.userId || null}, ${billBranchId}
      ) RETURNING *
    `);

    const bill = billResult.rows[0] as any;
    emitBillingPosted({
      orgId: Number(req.user?.orgId ?? bill?.org_id ?? 0),
      bill,
    });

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

    // Auto-create / reuse an OPD visit and link the bill to it so the patient
    // appears in the OPD Visits tab once payment is collected. Best-effort:
    // a failure here must not surface as a bill-creation failure.
    try {
      const autoVisitId = await ensureOpdVisitForBilling({
        patientId: Number(patientId),
        doctorId: Number(doctorId),
        branchId: billBranchId,
        userId: req.user?.userId ?? null,
        billId: bill.id,
        billNetAmount: Number(netAmount) || 0,
      });

      // Waived bills are already "paid" at creation time (amount_paid == netAmount,
      // but no real payment will flow through the pay endpoint) — flip the visit
      // straight to registered_paid so the patient still surfaces correctly.
      if (autoVisitId && isReviewWaived) {
        await pool.query(
          `UPDATE opd_visits SET visit_status = 'registered_paid', billing_status = 'paid', updated_at = NOW()
           WHERE id = $1 AND visit_status = 'registered_unpaid'`,
          [autoVisitId]
        );
        await ensureOpdQueueEntry({
          patientId: Number(patientId),
          doctorId: Number(doctorId),
          branchId: billBranchId,
          visitId: autoVisitId,
        });
      }
    } catch (e: any) {
      console.error("[OPD auto-visit] Failed to ensure visit for appointment bill:", e?.message || e);
    }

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

router.get("/billing/appointment/pending", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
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

router.post("/opd/appointment/payment-confirm", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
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

router.get("/billing/appointment/check-review", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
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

router.post("/billing/appointment/cancel-refund", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { appointmentId, reason } = req.body;
    if (!appointmentId) { res.status(400).json({ error: "appointmentId required" }); return; }

    const abResult = await db.execute(sql`
      SELECT ab.*, pb.payment_status, pb.amount_paid, pb.net_amount, pb.balance_due,
        pb.id as pb_id, pb.bill_number as pb_bill_number, pb.bill_type as pb_bill_type,
        pb.branch_id as pb_branch_id, pb.is_cancelled as pb_is_cancelled,
        pb.org_id as pb_org_id,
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
    const wasAlreadyCancelled = ab.pb_is_cancelled === true;
    const cancelReason = reason || 'Appointment cancelled';

    // Resolve canceller name/role once for the partner payload.
    let cancelledByName: string | null = null;
    let cancelledByRole: string | null = null;
    if (req.user?.userId) {
      try {
        const u = await db.execute(sql`
          SELECT full_name, role FROM auth_users WHERE id = ${req.user.userId} LIMIT 1
        `);
        const row = u.rows[0] as any;
        if (row) {
          cancelledByName = row.full_name ?? null;
          cancelledByRole = row.role ?? null;
        }
      } catch (e: any) {
        console.error("[billing.appointment-cancel] user lookup failed:", e?.message || e);
      }
    }

    const emitCancelled = (paymentStatusAfter: string, balanceDueAfter: string, amountPaidAfter: string) => {
      emitBillingCancelled({
        orgId: Number(req.user?.orgId ?? ab.pb_org_id ?? 0),
        bill: {
          id: Number(ab.pb_id),
          bill_number: ab.pb_bill_number,
          patient_id: ab.patient_id,
          bill_type: ab.pb_bill_type,
          branch_id: ab.pb_branch_id,
          net_amount: ab.net_amount,
          amount_paid: amountPaidAfter,
          balance_due: balanceDueAfter,
          payment_status: paymentStatusAfter,
        },
        reason: cancelReason,
        // This route only fires from appointment cancellations, so the
        // category is always known regardless of what operator typed.
        cancellationCategory: "appointment_cancelled",
        cancelledBy: req.user?.userId ?? null,
        cancelledByName,
        cancelledByRole,
        wasAlreadyCancelled,
      });
    };

    if (ab.payment_status !== "paid" && ab.payment_status !== "partial") {
      await db.execute(sql`
        UPDATE patient_bills SET
          is_cancelled = true,
          cancellation_reason = ${cancelReason},
          cancellation_category = 'appointment_cancelled',
          cancelled_at = NOW()
        WHERE id = ${ab.pb_id}
      `);
      await db.execute(sql`
        UPDATE appointments SET status = 'cancelled', payment_status = 'not_applicable' WHERE id = ${appointmentId}
      `);
      emitCancelled(
        ab.payment_status ?? "pending",
        String(ab.balance_due ?? "0"),
        String(ab.amount_paid ?? "0"),
      );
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

      const newAmountPaid = Math.max(0, Math.round((paid - refundAmount) * 100) / 100);
      await db.execute(sql`
        UPDATE patient_bills SET
          payment_status = 'refunded',
          amount_paid = ${String(newAmountPaid)},
          balance_due = '0',
          is_cancelled = true,
          cancellation_reason = ${cancelReason},
          cancellation_category = 'appointment_cancelled',
          cancelled_at = NOW()
        WHERE id = ${ab.pb_id}
      `);

      await db.execute(sql`
        UPDATE appointment_bills SET
          cancellation_refund_percent = ${refundPercent},
          refund_receipt_id = ${(refundResult.rows[0] as any).id}
        WHERE id = ${ab.id}
      `);

      const refundReceipt = refundResult.rows[0] as any;
      emitBillingRefunded({
        orgId: Number(req.user?.orgId ?? ab.pb_org_id ?? 0),
        bill: {
          id: Number(ab.pb_id),
          bill_number: ab.pb_bill_number,
          patient_id: ab.patient_id,
          bill_type: ab.pb_bill_type,
          branch_id: ab.pb_branch_id,
          net_amount: ab.net_amount,
        },
        originalReceipt: {
          id: Number(refundReceipt.id),
          receipt_number: refundReceipt.receipt_number,
          payment_mode: refundReceipt.payment_mode,
          amount: refundAmount,
          card_last_4: null,
        },
        reversalReceiptNumber: refundReceipt.receipt_number,
        reason: reason || 'Appointment cancelled',
        amountPaidAfter: String(newAmountPaid),
        balanceDueAfter: "0",
        paymentStatusAfter: "refunded",
      });

      emitCancelled(
        "refunded",
        "0",
        String(newAmountPaid),
      );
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

router.get("/billing/appointment/overdue", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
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

router.get("/billing/appointment/gate/:appointmentId", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const appointmentId = (paramId(req.params.appointmentId) ?? NaN);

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
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const branchId = resolveBillBranchId(req, res); if (branchId === null) return;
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
      VALUES (${orgId}, ${branchId}, ${billNumber}, ${patientId}, 'radiology', NOW(),
        ${String(totalAmount)}, '0', '0', ${String(totalAmount)}, '0', ${String(totalAmount)},
        'unpaid', ${(req as any).user?.userId || null}, ${prescribedBy || null})
      RETURNING id, bill_number, net_amount, payment_status
    `);
    const bill = billResult.rows[0] as any;
    emitBillingPosted({
      orgId: Number(orgId),
      bill: { ...bill, branch_id: branchId, bill_type: "radiology" },
    });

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
    const orderId = paramId(req.params.orderId);
    if (orderId === null) { res.status(400).json({ error: "Invalid orderId" }); return; }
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
    const billId = paramId(req.params.billId);
    if (billId === null) { res.status(400).json({ error: "Invalid billId" }); return; }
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

// ─── LAB BILLING INTEGRATION ───────────────────────────────────────────

router.post("/billing/lab/create-bill", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const branchId = resolveBillBranchId(req, res); if (branchId === null) return;
    const { patientId, labOrderId, investigations, doctorId, isEmergency } = req.body;
    if (!patientId || !labOrderId || !investigations || !Array.isArray(investigations) || investigations.length === 0) {
      res.status(400).json({ error: "patientId, labOrderId, and investigations array required" });
      return;
    }

    const existing = await db.execute(sql`
      SELECT id FROM patient_bills WHERE reference_type = 'lab_order' AND reference_id = ${String(labOrderId)}
    `);
    if (existing.rows.length > 0) {
      res.json({ success: true, billId: (existing.rows[0] as any).id, message: "Bill already exists" });
      return;
    }

    const items = investigations.map((inv: any) => ({
      service_code: inv.testCode || inv.code || "LAB",
      service_name: inv.testName || inv.name,
      department: "lab",
      quantity: 1,
      unit_rate: Number(inv.rate || inv.price || 0),
      gross_amount: Number(inv.rate || inv.price || 0),
      discount_amount: 0,
      tax_amount: 0,
      net_amount: Number(inv.rate || inv.price || 0),
    }));

    const totalAmount = items.reduce((s: number, i: any) => s + i.net_amount, 0);

    const billNum = "BILL/" + new Date().getFullYear() + "/1/" + String(labOrderId).padStart(4, "0");
    const deadlineHours = isEmergency ? 2 : 24;
    const deadline = new Date();
    deadline.setHours(deadline.getHours() + deadlineHours);

    const billResult = await db.execute(sql`
      INSERT INTO patient_bills (
        org_id, branch_id, patient_id, bill_number, bill_type,
        items, gross_amount, discount_amount, tax_amount, net_amount,
        amount_paid, balance_due, payment_status,
        reference_type, reference_id, payment_deadline,
        created_by
      ) VALUES (
        ${orgId}, ${branchId}, ${patientId}, ${billNum}, 'lab',
        ${JSON.stringify(items)}::jsonb, ${String(totalAmount)}, '0', '0', ${String(totalAmount)},
        '0', ${String(totalAmount)}, 'pending',
        'lab_order', ${String(labOrderId)}, ${deadline.toISOString()},
        ${(req as any).user?.userId || null}
      )
      RETURNING id, bill_number, net_amount, balance_due
    `);

    const bill = billResult.rows[0] as any;
    emitBillingPosted({
      orgId: Number(orgId),
      bill: { ...bill, branch_id: branchId, bill_type: "lab", payment_status: "pending" },
    });
    res.json({ success: true, billId: bill.id, billNumber: bill.bill_number, netAmount: bill.net_amount, balanceDue: bill.balance_due });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/lab/pending", requireAuth, requireRbac("billing", null, null, "view"), async (req: Request, res: Response): Promise<void> => {
  try {
    // Mirrors /billing/radiology/pending but reads lab bills directly from
    // patient_bills (lab has no separate join table like radiology_order_bills).
    // Org-scoped so a billing user in tenant A can never see tenant B's lab queue.
    const orgId = requireUserOrgId(req, res); if (orgId === null) return;
    const result = await db.execute(sql`
      SELECT pb.id as bill_id, pb.id, pb.bill_number, pb.patient_id, pb.bill_type,
        pb.items, pb.net_amount, pb.amount_paid, pb.balance_due, pb.payment_status,
        pb.reference_id as lab_order_id, pb.payment_deadline, pb.created_at,
        concat(p.first_name, ' ', p.last_name) as patient_name, p.mrn,
        po.doctor_id as prescribed_by,
        (po.priority = 'emergency') as is_emergency,
        concat(d.first_name, ' ', d.last_name) as doctor_name
      FROM patient_bills pb
      JOIN patients p ON pb.patient_id = p.id
      LEFT JOIN path_orders po ON pb.reference_type = 'lab_order'
        AND po.id::text = pb.reference_id
      LEFT JOIN doctors d ON po.doctor_id = d.id
      WHERE pb.bill_type = 'lab'
        AND pb.is_cancelled = false
        AND pb.payment_status IN ('unpaid', 'pending', 'partial')
        AND COALESCE(pb.org_id, 0) = COALESCE(${orgId}::int, 0)
      ORDER BY
        CASE WHEN po.priority = 'emergency' THEN 0 ELSE 1 END,
        CASE WHEN pb.payment_deadline IS NOT NULL AND pb.payment_deadline < NOW() THEN 0 ELSE 1 END,
        pb.created_at ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/gate/check/lab_order/:orderId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { orderId } = req.params;
    const billResult = await db.execute(sql`
      SELECT id, payment_status, balance_due, net_amount, amount_paid, payment_deadline
      FROM patient_bills
      WHERE reference_type = 'lab_order' AND reference_id = ${orderId}
      ORDER BY created_at DESC LIMIT 1
    `);
    if (billResult.rows.length === 0) {
      res.json({ hasBill: false, accessGranted: false, message: "No bill found for this lab order" });
      return;
    }
    const bill = billResult.rows[0] as any;
    const accessGranted = bill.payment_status === "paid" || bill.payment_status === "waived";
    res.json({
      hasBill: true,
      billId: bill.id,
      paymentStatus: bill.payment_status,
      netAmount: bill.net_amount,
      amountPaid: bill.amount_paid,
      balanceDue: bill.balance_due,
      paymentDeadline: bill.payment_deadline,
      accessGranted,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

// ─── IPD CHARGE POSTING INTEGRATION ─────────────────────────────────────

router.post("/billing/ipd/charge/add", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { admissionId, patientId, chargeType, serviceName, amount, serviceDate, sourceModule, sourceReferenceId, quantity } = req.body;
    const parsedAdmissionId = parseInt(admissionId);
    const parsedPatientId = parseInt(patientId);
    const parsedAmount = Number(amount);
    const parsedQty = Math.max(1, parseInt(quantity) || 1);

    if (!parsedAdmissionId || isNaN(parsedAdmissionId)) {
      res.status(400).json({ error: "Valid admissionId required" }); return;
    }
    if (!parsedPatientId || isNaN(parsedPatientId)) {
      res.status(400).json({ error: "Valid patientId required" }); return;
    }
    if (!serviceName || typeof serviceName !== "string") {
      res.status(400).json({ error: "serviceName required" }); return;
    }
    if (!parsedAmount || isNaN(parsedAmount) || parsedAmount <= 0) {
      res.status(400).json({ error: "amount must be a positive number" }); return;
    }

    const result = await db.execute(sql`
      INSERT INTO ipd_running_bills (
        admission_id, patient_id, charge_category, description, quantity,
        unit_rate, amount, charge_date, department_name, ordered_by
      ) VALUES (
        ${parsedAdmissionId}, ${parsedPatientId}, ${chargeType || 'misc'}, ${serviceName}, ${parsedQty},
        ${String(parsedAmount)}, ${String(parsedAmount * parsedQty)},
        ${serviceDate || new Date().toISOString()}, ${sourceModule || null}, ${(req as any).user?.userId || null}
      )
      RETURNING *
    `);

    res.json({ success: true, charge: result.rows[0] || null });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/ipd/running-bill/:admissionId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { admissionId } = req.params;
    const result = await db.execute(sql`
      SELECT * FROM ipd_running_bills
      WHERE admission_id = ${Number(admissionId)}
      ORDER BY charge_date DESC, created_at DESC
    `);
    const items = result.rows;
    const totalAmount = items.reduce((sum: number, item: any) => sum + Number(item.amount), 0);
    res.json({ admissionId: Number(admissionId), items, totalAmount });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/ipd/deposit-balance/:admissionId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const admId = Number(req.params.admissionId);
    if (!admId || isNaN(admId)) {
      res.status(400).json({ error: "Valid admissionId required" }); return;
    }
    const depositResult = await db.execute(sql`
      SELECT COALESCE(SUM(amount), 0) AS total_deposited
      FROM ipd_advance_deposits
      WHERE admission_id = ${admId}
    `);
    const refundResult = await db.execute(sql`
      SELECT COALESCE(SUM(refund_amount), 0) AS total_refunded
      FROM ipd_refunds
      WHERE admission_id = ${admId} AND status IN ('approved', 'processed')
    `);
    const totalDeposited = Number((depositResult.rows[0] as any)?.total_deposited || 0);
    const totalRefunded = Number((refundResult.rows[0] as any)?.total_refunded || 0);
    res.json({ admissionId: admId, totalDeposited, totalRefunded, balance: totalDeposited - totalRefunded });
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

    // ── Partner webhooks ──────────────────────────────────────────────
    // Unlike the OPD/pharmacy/IPD bill cancel and receipt cancel flows,
    // this OT slot cancel previously fired no webhook, so connected
    // billing/CRM systems went out-of-sync the moment an OT booking was
    // cancelled. Emit a `billing.cancelled`-style event for the cancelled
    // OT request, plus a `billing.refunded`-style event when an advance
    // refund is generated. The route already returns 400 for an
    // already-cancelled request, so a re-cancel attempt never reaches here
    // — guaranteeing exactly one delivery per event per real cancel.
    // Event ids are namespaced (`...:ot-advance:<id>`) so they cannot
    // collide with patient_bills / payment_receipts ids (task-803).
    const cancelReason = cancellationReason || 'Cancelled by user';
    const otOrgId = Number(req.user?.orgId ?? request.org_id ?? 0);
    const otBranchId =
      request.branch_id != null
        ? Number(request.branch_id)
        : (req.user?.branchId ?? null);

    // Resolve the canceller's display name + role so partner consumers
    // don't have to translate the user id themselves (mirrors the bill
    // cancel flow).
    let cancelledByName: string | null = null;
    let cancelledByRole: string | null = null;
    if (req.user?.userId) {
      try {
        const u = await db.execute(sql`
          SELECT full_name, role FROM auth_users WHERE id = ${req.user.userId} LIMIT 1
        `);
        const row = u.rows[0] as any;
        if (row) {
          cancelledByName = row.full_name ?? null;
          cancelledByRole = row.role ?? null;
        }
      } catch (e: any) {
        console.error("[billing.ot-cancel] user lookup failed:", e?.message || e);
      }
    }

    emitBillingCancelled({
      orgId: otOrgId,
      eventId: `billing.cancelled:ot-advance:${request.id}`,
      bill: {
        id: Number(request.id),
        bill_number: request.advance_receipt_number ?? null,
        patient_id: request.patient_id ?? null,
        bill_type: 'ot_advance',
        branch_id: otBranchId,
        net_amount: request.estimated_procedure_cost ?? null,
        amount_paid: request.advance_received ?? null,
        balance_due: null,
        payment_status: 'cancelled',
      },
      reason: cancelReason,
      cancelledBy: req.user?.userId ?? null,
      cancelledByName,
      cancelledByRole,
    });

    // Only fire a refund event when an advance refund is actually
    // generated (i.e. an advance had been received and the policy yields a
    // positive refund). `emitBillingRefunded` itself no-ops on a
    // non-positive amount, but we gate explicitly for clarity.
    if (refundAmount > 0) {
      emitBillingRefunded({
        orgId: otOrgId,
        eventId: `billing.refunded:ot-advance:${request.id}`,
        bill: {
          id: Number(request.id),
          bill_number: request.advance_receipt_number ?? null,
          patient_id: request.patient_id ?? null,
          bill_type: 'ot_advance',
          branch_id: otBranchId,
          net_amount: request.estimated_procedure_cost ?? null,
        },
        originalReceipt: {
          id: Number(request.id),
          receipt_number: request.advance_receipt_number ?? null,
          payment_mode: null,
          amount: refundAmount,
          card_last_4: null,
        },
        reason: cancelReason,
        amountPaidAfter: String(Math.max(0, advanceReceived - refundAmount)),
        balanceDueAfter: "0",
        paymentStatusAfter: "refunded",
      });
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

router.get("/billing/engine/counters", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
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

async function generateRefundNumber(branchId?: number): Promise<string> {
  const seqResult = await db.execute(sql`SELECT nextval('refund_request_seq') as seq`);
  const seq = String((seqResult.rows[0] as any).seq).padStart(4, "0");
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  return `REF/${year}/${branch}/${seq}`;
}

router.post("/billing/engine/concession-requests", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { billId, concessionType, lineItemIndex, requestedAmount, requestedPercent, justification } = req.body;
    if (!billId || !requestedAmount || !justification) {
      res.status(400).json({ error: "billId, requestedAmount, and justification are required" });
      return;
    }

    const [bill] = await db.select().from(patientBillsTable).where(eq(patientBillsTable.id, billId));
    if (!bill) { res.status(404).json({ error: "Bill not found" }); return; }

    const grossAmount = Number(bill.netAmount) + Number(bill.concessionAmount || 0);
    if (Number(requestedAmount) > grossAmount) {
      res.status(400).json({ error: "Concession cannot exceed bill gross amount" });
      return;
    }

    const concPercent = requestedPercent || ((Number(requestedAmount) / grossAmount) * 100);
    const role = req.user?.role || "";
    const limits = CONCESSION_LIMITS[role];

    let status = "pending";
    let autoApproved = false;

    if (limits && concPercent <= limits.percent && Number(requestedAmount) <= limits.amount) {
      status = "approved";
      autoApproved = true;
    }

    if (concPercent >= 100 && role !== "org_admin" && role !== "super_admin") {
      status = "pending";
      autoApproved = false;
    }

    const result = await db.execute(sql`
      INSERT INTO concession_requests (
        bill_id, patient_id, concession_type, line_item_index,
        requested_amount, requested_percent, justification, status,
        requested_by, requested_by_role, auto_approved,
        approved_by, approved_at
      ) VALUES (
        ${billId}, ${bill.patientId}, ${concessionType || "bill_level"},
        ${lineItemIndex || null}, ${String(requestedAmount)},
        ${String(Math.round(concPercent * 100) / 100)},
        ${justification}, ${status},
        ${req.user?.userId || null}, ${role}, ${autoApproved},
        ${autoApproved ? req.user?.userId || null : null},
        ${autoApproved ? sql`NOW()` : null}
      ) RETURNING *
    `);

    if (autoApproved) {
      const newNet = Math.round((grossAmount - Number(requestedAmount)) * 100) / 100;
      const paid = Number(bill.amountPaid) || 0;
      await db.execute(sql`
        UPDATE patient_bills SET
          concession_amount = ${String(requestedAmount)},
          concession_reason = ${justification},
          concession_status = 'approved',
          concession_approved_by = ${req.user?.userId || null},
          net_amount = ${String(newNet)},
          balance_due = ${String(Math.max(0, newNet - paid))},
          last_updated_at = NOW()
        WHERE id = ${billId}
      `);
    }

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/concession-requests", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const status = req.query.status as string || "all";
    let statusFilter = sql`1=1`;
    if (status !== "all") statusFilter = sql`cr.status = ${status}`;

    const result = await db.execute(sql`
      SELECT cr.*,
        pb.bill_number, pb.net_amount, pb.concession_amount as current_concession,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn, p.phone as patient_phone,
        u.full_name as requested_by_name,
        u2.full_name as approved_by_name
      FROM concession_requests cr
      JOIN patient_bills pb ON cr.bill_id = pb.id
      JOIN patients p ON cr.patient_id = p.id
      LEFT JOIN auth_users u ON cr.requested_by = u.id
      LEFT JOIN auth_users u2 ON cr.approved_by = u2.id
      WHERE ${statusFilter}
      ORDER BY
        CASE cr.status WHEN 'pending' THEN 0 ELSE 1 END,
        cr.created_at DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/counters", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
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
      res.status(400).json({ error: "counterType must be one of: " + validTypes.join(", ") });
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

router.post("/billing/engine/concession-requests/:id/approve", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { comment } = req.body;
    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can approve concessions" });
      return;
    }

    const crResult = await db.execute(sql`SELECT * FROM concession_requests WHERE id = ${id}`);
    if (!crResult.rows.length) { res.status(404).json({ error: "Request not found" }); return; }
    const cr = crResult.rows[0] as any;
    if (cr.status !== "pending") { res.status(400).json({ error: "Request is not pending" }); return; }

    await db.execute(sql`
      UPDATE concession_requests SET
        status = 'approved', approved_by = ${req.user.userId},
        approved_at = NOW(), approval_comment = ${comment || null}, updated_at = NOW()
      WHERE id = ${id}
    `);

    const [bill] = await db.select().from(patientBillsTable).where(eq(patientBillsTable.id, cr.bill_id));
    if (bill) {
      const grossAmount = Number(bill.netAmount) + Number(bill.concessionAmount || 0);
      const newNet = Math.round((grossAmount - Number(cr.requested_amount)) * 100) / 100;
      const paid = Number(bill.amountPaid) || 0;
      await db.execute(sql`
        UPDATE patient_bills SET
          concession_amount = ${cr.requested_amount},
          concession_reason = ${cr.justification},
          concession_status = 'approved',
          concession_approved_by = ${req.user.userId},
          net_amount = ${String(newNet)},
          balance_due = ${String(Math.max(0, newNet - paid))},
          last_updated_at = NOW()
        WHERE id = ${cr.bill_id}
      `);
    }

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/concession-requests/:id/reject", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { reason } = req.body;
    if (!reason) { res.status(400).json({ error: "Rejection reason required" }); return; }

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can reject concessions" });
      return;
    }

    const crResult = await db.execute(sql`SELECT status FROM concession_requests WHERE id = ${id}`);
    if (!crResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if ((crResult.rows[0] as any).status !== "pending") {
      res.status(400).json({ error: "Only pending requests can be rejected" }); return;
    }

    await db.execute(sql`
      UPDATE concession_requests SET
        status = 'rejected', rejected_by = ${req.user.userId},
        rejected_at = NOW(), rejection_reason = ${reason}, updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/refund-requests", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { billId, patientId, refundReason, refundAmount, description } = req.body;
    if (!patientId || !refundReason || !refundAmount) {
      res.status(400).json({ error: "patientId, refundReason, and refundAmount are required" });
      return;
    }

    const refundNumber = await generateRefundNumber(req.user?.branchId || undefined);

    const result = await db.execute(sql`
      INSERT INTO refund_requests (
        refund_number, bill_id, patient_id, refund_reason,
        refund_amount, description, status, requested_by
      ) VALUES (
        ${refundNumber}, ${billId || null}, ${patientId},
        ${refundReason}, ${String(refundAmount)},
        ${description || null}, 'pending',
        ${req.user?.userId || null}
      ) RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.put("/billing/engine/counters/:id", requireRbac("billing",null,null,"edit"), async (req, res): Promise<void> => {
  try {
    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "branch_admin"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    const id = (paramId(req.params.id) ?? NaN);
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

router.get("/billing/engine/refund-requests", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const status = req.query.status as string || "all";
    let statusFilter = sql`1=1`;
    if (status !== "all") statusFilter = sql`rr.status = ${status}`;

    const result = await db.execute(sql`
      SELECT rr.*,
        pb.bill_number, pb.net_amount,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn, p.phone as patient_phone,
        u.full_name as requested_by_name,
        u2.full_name as approved_by_name,
        u3.full_name as processed_by_name
      FROM refund_requests rr
      LEFT JOIN patient_bills pb ON rr.bill_id = pb.id
      JOIN patients p ON rr.patient_id = p.id
      LEFT JOIN auth_users u ON rr.requested_by = u.id
      LEFT JOIN auth_users u2 ON rr.approved_by = u2.id
      LEFT JOIN auth_users u3 ON rr.processed_by = u3.id
      WHERE ${statusFilter}
      ORDER BY
        CASE rr.status
          WHEN 'pending' THEN 0
          WHEN 'approved' THEN 1
          WHEN 'processing' THEN 2
          WHEN 'ready' THEN 3
          WHEN 'unclaimed' THEN 4
          ELSE 5
        END,
        rr.created_at DESC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/refund-requests/:id/approve", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can approve refunds" });
      return;
    }

    const rrResult = await db.execute(sql`SELECT * FROM refund_requests WHERE id = ${id}`);
    if (!rrResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if ((rrResult.rows[0] as any).status !== "pending") {
      res.status(400).json({ error: "Request is not pending" }); return;
    }

    await db.execute(sql`
      UPDATE refund_requests SET
        status = 'approved', approved_by = ${req.user.userId},
        approved_at = NOW(), updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/refund-requests/:id/reject", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { reason } = req.body;
    if (!reason) { res.status(400).json({ error: "Rejection reason required" }); return; }

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can reject refunds" });
      return;
    }

    const rrResult = await db.execute(sql`SELECT status FROM refund_requests WHERE id = ${id}`);
    if (!rrResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if ((rrResult.rows[0] as any).status !== "pending") {
      res.status(400).json({ error: "Only pending requests can be rejected" }); return;
    }

    await db.execute(sql`
      UPDATE refund_requests SET
        status = 'rejected', rejected_by = ${req.user.userId},
        rejected_at = NOW(), rejection_reason = ${reason}, updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/refund-requests/:id/process", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { refundMode, bankAccountName, bankAccountNumber, bankIfsc, utrNumber, chequeNumber } = req.body;
    if (!refundMode) { res.status(400).json({ error: "refundMode required" }); return; }

    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "billing_cashier"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions to process refunds" });
      return;
    }

    const rrResult = await db.execute(sql`SELECT * FROM refund_requests WHERE id = ${id}`);
    if (!rrResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if ((rrResult.rows[0] as any).status !== "approved") {
      res.status(400).json({ error: "Refund must be approved before processing" }); return;
    }

    await db.execute(sql`
      UPDATE refund_requests SET
        status = 'processing', refund_mode = ${refundMode},
        bank_account_name = ${bankAccountName || null},
        bank_account_number = ${bankAccountNumber || null},
        bank_ifsc = ${bankIfsc || null},
        utr_number = ${utrNumber || null},
        cheque_number = ${chequeNumber || null},
        processed_by = ${req.user?.userId || null},
        processed_at = NOW(), updated_at = NOW()
      WHERE id = ${id}
    `);

    if (refundMode === "cash") {
      await db.execute(sql`
        UPDATE refund_requests SET status = 'ready', unclaimed_since = NOW() WHERE id = ${id}
      `);
    } else {
      await db.execute(sql`
        UPDATE refund_requests SET status = 'ready' WHERE id = ${id}
      `);
    }

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/refund-requests/:id/collect", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { patientAcknowledgement } = req.body;

    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "billing_cashier"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }

    const rrResult = await db.execute(sql`SELECT status FROM refund_requests WHERE id = ${id}`);
    if (!rrResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if ((rrResult.rows[0] as any).status !== "ready") {
      res.status(400).json({ error: "Refund must be ready before collection" }); return;
    }

    await db.execute(sql`
      UPDATE refund_requests SET
        status = 'collected', collected_at = NOW(),
        patient_acknowledgement = ${patientAcknowledgement || false},
        unclaimed_since = NULL, updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/refund-requests/:id/cancel", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { reason } = req.body;

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can cancel refunds" });
      return;
    }

    const rrResult = await db.execute(sql`SELECT status FROM refund_requests WHERE id = ${id}`);
    if (!rrResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const currentStatus = (rrResult.rows[0] as any).status;
    if (["collected", "cancelled", "written_off"].includes(currentStatus)) {
      res.status(400).json({ error: "Cannot cancel a " + currentStatus + " refund" }); return;
    }

    await db.execute(sql`
      UPDATE refund_requests SET
        status = 'cancelled', rejection_reason = ${reason || 'Cancelled'},
        updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/counters/:id/toggle", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "branch_admin"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    const id = (paramId(req.params.id) ?? NaN);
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

router.post("/billing/engine/shifts/open", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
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

router.get("/billing/engine/shifts/current", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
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

router.get("/billing/engine/shifts/:id", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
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

    // Resolve the reverser's display name and role alongside each receipt so
    // supervisors closing a shift see the same canceller shape that the receipt
    // read endpoints expose (cancelledByName / cancelledByRole). Both are NULL
    // on receipts that have never been cancelled. Reversals are intentionally
    // not filtered out here, so cancelled receipts in the shift carry the
    // resolved reverser identity rather than a raw user id.
    const receipts = await db.execute(sql`
      SELECT pr.*, concat(p.first_name, ' ', p.last_name) as patient_name,
        cu.full_name as "cancelledByName",
        cu.role      as "cancelledByRole"
      FROM payment_receipts pr
      LEFT JOIN patients p ON pr.patient_id = p.id
      LEFT JOIN auth_users cu ON pr.cancelled_by = cu.id
      WHERE pr.shift_id = ${id}
      ORDER BY pr.created_at DESC
    `);

    res.json({ ...result.rows[0], receipts: receipts.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/shifts", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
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

router.get("/billing/engine/refund-requests/unclaimed", requireRbac("billing",null,null,"view"), async (_req, res): Promise<void> => {
  try {
    const result = await db.execute(sql`
      SELECT rr.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn, p.phone as patient_phone,
        pb.bill_number,
        EXTRACT(DAY FROM (NOW() - rr.unclaimed_since)) as days_unclaimed
      FROM refund_requests rr
      JOIN patients p ON rr.patient_id = p.id
      LEFT JOIN patient_bills pb ON rr.bill_id = pb.id
      WHERE rr.status = 'ready' AND rr.refund_mode = 'cash'
        AND rr.unclaimed_since IS NOT NULL
      ORDER BY rr.unclaimed_since ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/shifts/:id/close", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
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

router.post("/billing/engine/shifts/:id/reconcile", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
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

router.post("/billing/engine/refund-requests/:id/write-off", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can write off refunds" });
      return;
    }

    const rrResult = await db.execute(sql`SELECT status FROM refund_requests WHERE id = ${id}`);
    if (!rrResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const currentStatus = (rrResult.rows[0] as any).status;
    if (!["ready", "unclaimed"].includes(currentStatus) && currentStatus !== "ready") {
      res.status(400).json({ error: `Cannot write off a ${currentStatus} refund` }); return;
    }

    await db.execute(sql`
      UPDATE refund_requests SET
        status = 'written_off', written_off_at = NOW(), updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/payment-exceptions", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const { patientId, billId, exceptionType, reason, amount, deadline } = req.body;
    if (!patientId || !exceptionType || !reason || !deadline) {
      res.status(400).json({ error: "patientId, exceptionType, reason, and deadline are required" });
      return;
    }

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can grant payment exceptions" });
      return;
    }

    const result = await db.execute(sql`
      INSERT INTO payment_exceptions (
        patient_id, bill_id, exception_type, reason, amount,
        deadline, status, granted_by
      ) VALUES (
        ${patientId}, ${billId || null}, ${exceptionType},
        ${reason}, ${amount ? String(amount) : null},
        ${deadline}, 'active', ${req.user.userId}
      ) RETURNING *
    `);

    res.status(201).json(result.rows[0]);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.get("/billing/engine/counter-dashboard", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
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

router.get("/billing/engine/payment-exceptions", requireRbac("billing",null,null,"view"), async (req, res): Promise<void> => {
  try {
    const status = req.query.status as string || "all";
    let statusFilter = sql`1=1`;
    if (status !== "all") statusFilter = sql`pe.status = ${status}`;

    const result = await db.execute(sql`
      SELECT pe.*,
        concat(p.first_name, ' ', p.last_name) as patient_name,
        p.mrn as patient_mrn, p.phone as patient_phone,
        pb.bill_number, pb.net_amount, pb.balance_due,
        u.full_name as granted_by_name,
        CASE
          WHEN pe.extended_deadline IS NOT NULL THEN pe.extended_deadline
          ELSE pe.deadline
        END as effective_deadline,
        EXTRACT(EPOCH FROM (
          CASE WHEN pe.extended_deadline IS NOT NULL THEN pe.extended_deadline ELSE pe.deadline END
          - NOW()
        )) / 3600 as hours_remaining
      FROM payment_exceptions pe
      JOIN patients p ON pe.patient_id = p.id
      LEFT JOIN patient_bills pb ON pe.bill_id = pb.id
      LEFT JOIN auth_users u ON pe.granted_by = u.id
      WHERE ${statusFilter}
      ORDER BY
        CASE pe.status WHEN 'active' THEN 0 WHEN 'expired' THEN 1 ELSE 2 END,
        pe.deadline ASC
    `);
    res.json(result.rows);
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/payment-exceptions/:id/receive", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { paymentReceiptId } = req.body;

    const allowedRoles = ["org_admin", "super_admin", "billing_manager", "billing_cashier"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }

    const peResult = await db.execute(sql`SELECT status FROM payment_exceptions WHERE id = ${id}`);
    if (!peResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if ((peResult.rows[0] as any).status !== "active") {
      res.status(400).json({ error: "Only active exceptions can receive payment" }); return;
    }

    await db.execute(sql`
      UPDATE payment_exceptions SET
        status = 'resolved', payment_received_at = NOW(),
        payment_receipt_id = ${paymentReceiptId || null}, updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/payment-exceptions/:id/extend", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { newDeadline, reason } = req.body;
    if (!newDeadline) { res.status(400).json({ error: "newDeadline required" }); return; }

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can extend exceptions" });
      return;
    }

    const peResult = await db.execute(sql`SELECT status FROM payment_exceptions WHERE id = ${id}`);
    if (!peResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const currentStatus = (peResult.rows[0] as any).status;
    if (!["active", "expired"].includes(currentStatus)) {
      res.status(400).json({ error: `Cannot extend a ${currentStatus} exception` }); return;
    }

    await db.execute(sql`
      UPDATE payment_exceptions SET
        extended_deadline = ${newDeadline},
        extended_by = ${req.user.userId},
        extended_reason = ${reason || null},
        status = 'active', updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/payment-exceptions/:id/expire", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can expire exceptions" });
      return;
    }

    const peResult = await db.execute(sql`SELECT status FROM payment_exceptions WHERE id = ${id}`);
    if (!peResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    if ((peResult.rows[0] as any).status !== "active") {
      res.status(400).json({ error: "Only active exceptions can be expired" }); return;
    }

    await db.execute(sql`
      UPDATE payment_exceptions SET status = 'expired', updated_at = NOW() WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/payment-exceptions/:id/write-off", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);
    const { reason } = req.body;

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can write off exceptions" });
      return;
    }

    const peResult = await db.execute(sql`SELECT status FROM payment_exceptions WHERE id = ${id}`);
    if (!peResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const currentStatus = (peResult.rows[0] as any).status;
    if (!["active", "expired"].includes(currentStatus)) {
      res.status(400).json({ error: `Cannot write off a ${currentStatus} exception` }); return;
    }

    await db.execute(sql`
      UPDATE payment_exceptions SET
        status = 'written_off', written_off_by = ${req.user.userId},
        written_off_at = NOW(), written_off_reason = ${reason || null},
        updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

router.post("/billing/engine/payment-exceptions/:id/escalate", requireRbac("billing",null,null,"create"), async (req, res): Promise<void> => {
  try {
    const id = (paramId(req.params.id) ?? NaN);

    const allowedRoles = ["org_admin", "super_admin", "billing_manager"];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: "Only billing managers can escalate exceptions" });
      return;
    }

    const peResult = await db.execute(sql`SELECT status FROM payment_exceptions WHERE id = ${id}`);
    if (!peResult.rows.length) { res.status(404).json({ error: "Not found" }); return; }
    const currentStatus = (peResult.rows[0] as any).status;
    if (!["active", "expired"].includes(currentStatus)) {
      res.status(400).json({ error: `Cannot escalate a ${currentStatus} exception` }); return;
    }

    await db.execute(sql`
      UPDATE payment_exceptions SET
        escalated_at = NOW(), updated_at = NOW()
      WHERE id = ${id}
    `);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
