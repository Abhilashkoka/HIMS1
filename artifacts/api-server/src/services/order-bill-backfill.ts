import { pool } from "@workspace/db";

/**
 * Idempotent backfill for pathology and radiology orders that exist
 * without a corresponding `patient_bills` row.
 *
 * Why this exists:
 *   The billing queues (/api/billing/lab/pending and
 *   /api/billing/radiology/pending) read from `patient_bills` joined
 *   with the order tables. If an order was created via a path that
 *   skipped bill creation (early seed data, the walk-in radiology
 *   pre-fix code path, etc.) it is invisible to the cashier — even
 *   though the test is sitting in the lab/radiology worklist waiting
 *   to be performed or has already been performed unpaid.
 *
 * What this does (per branch, both blocks gated by a cheap count so
 * this is a no-op once everything is patched up):
 *
 *   1. Pathology: for every active `path_orders` row missing its
 *      `patient_bills` (joined via reference_type='lab_order'), build
 *      line items from `path_order_tests` × `path_test_master`, then
 *      insert a `patient_bills` row with bill_type='lab',
 *      payment_status='unpaid'. The lab cashier queue picks this up
 *      immediately.
 *
 *   2. Radiology: for every active `radiology_orders` row with
 *      `bill_id IS NULL` and not in IPD-running-bill mode, build a
 *      single-line bill from `investigation_master`, insert
 *      `patient_bills` (bill_type='radiology'), backfill `bill_id` onto
 *      the order, and insert the matching `radiology_order_bills` join
 *      row that the radiology cashier queue reads from. If the order
 *      is already marked `payment_status='paid'` we mark the bill paid
 *      too (amount_paid=net, balance_due=0) so reconciliation isn't
 *      broken.
 *
 * Implementation note: this runs at startup alongside many other
 * bootstrap tasks (DDL, seeds, etc.) that all share the same pg pool.
 * Earlier versions used per-order BEGIN/COMMIT transactions and saw
 * spurious "current transaction is aborted" failures because pooled
 * connections were occasionally handed back to us in a tainted state
 * by concurrent Drizzle calls. Since each step is already idempotent
 * (we re-check existence before insert, and the schema's unique
 * constraints would catch a true duplicate), we now issue plain
 * pool.query() statements without an explicit transaction. The
 * worst-case partial-failure scenario for radiology is a bill row with
 * no matching `radiology_order_bills` join row — which the next
 * startup run will detect (bill_id stays NULL on the order if the
 * UPDATE failed, and the join-row check is independent).
 *
 * Safe to run at every boot. Logs counts only; emits a warning per
 * failure but never throws to the caller.
 */
export async function backfillOrderBills(): Promise<void> {
  await backfillPathologyOrderBills();
  await backfillRadiologyOrderBills();
}

async function backfillPathologyOrderBills(): Promise<void> {
  // patients has no entity_id of its own; entity tagging happens at
  // the bill level via the user's session. For orphan backfill we
  // leave entity_id NULL — admin can reassign later if needed.
  const orphans = await pool.query(`
    SELECT po.id AS order_id, po.patient_id, po.doctor_id, po.created_at,
           p.org_id, p.registration_branch_id AS branch_id
      FROM path_orders po
      LEFT JOIN patients p ON p.id = po.patient_id
      LEFT JOIN patient_bills pb
        ON pb.reference_type = 'lab_order'
       AND pb.reference_id = po.id::text
       AND pb.is_cancelled = false
     WHERE pb.id IS NULL
       AND po.status NOT IN ('cancelled','void')
     ORDER BY po.id ASC
  `);

  if (orphans.rows.length === 0) return;

  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (const o of orphans.rows) {
    try {
      // Re-check just before insert in case another worker raced ahead.
      const racecheck = await pool.query(
        `SELECT 1 FROM patient_bills
          WHERE reference_type = 'lab_order'
            AND reference_id = $1::text
            AND is_cancelled = false
          LIMIT 1`,
        [String(o.order_id)]
      );
      if (racecheck.rowCount && racecheck.rowCount > 0) {
        skipped++;
        continue;
      }

      const items = await pool.query(
        `SELECT ptm.id AS test_id, ptm.name, COALESCE(ptm.price, 0)::float AS price
           FROM path_order_tests pot
           JOIN path_test_master ptm ON ptm.id = pot.test_id
          WHERE pot.order_id = $1
          ORDER BY pot.id ASC`,
        [o.order_id]
      );

      if (items.rows.length === 0) {
        // No tests on the order — nothing meaningful to bill.
        skipped++;
        continue;
      }

      const lineItems = items.rows.map(r => ({
        test_id: Number(r.test_id),
        name: String(r.name),
        qty: 1,
        rate: Number(r.price),
        amount: Number(r.price),
      }));
      const total = lineItems.reduce((s, li) => s + li.amount, 0);

      const billN = await nextBillSeq();
      const billNumber = `BILL-${String(billN).padStart(6, "0")}`;

      await pool.query(
        `INSERT INTO patient_bills
           (org_id, branch_id, bill_number, patient_id, doctor_id,
            bill_type, items, subtotal, net_amount, gross_amount, balance_due,
            payment_status, payment_deadline, reference_type, reference_id,
            created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,'lab',$6::jsonb,$7,$7,$7,$7,
                 'unpaid',NULL,'lab_order',$8,NULL,$9)`,
        [
          o.org_id ?? null,
          o.branch_id ?? null,
          billNumber,
          o.patient_id,
          o.doctor_id,
          JSON.stringify(lineItems),
          total,
          String(o.order_id),
          o.created_at,
        ]
      );
      created++;
    } catch (err) {
      failed++;
      console.warn(`[Order Bill Backfill] pathology order ${o.order_id} failed:`, (err as Error).message);
    }
  }

  console.log(`[Order Bill Backfill] pathology: ${created} bills created, ${skipped} skipped, ${failed} failed (${orphans.rows.length} orphans found)`);
}

// Sources that owe a per-order patient bill at order-creation time.
// MUST mirror the `needsBill` allowlist in routes/radiology.ts POST
// /radiology/orders. Sources NOT in this list either book against a
// running bill (ipd) or are paid via a different channel
// (walkin_corporate → corporate credit; opd → opd-visits finalize-orders
// creates the bill inside its own transaction).
const RAD_BILLABLE_SOURCES = [
  "walkin_external",
  "walkin_self",
  "walkin_camp",
  "walkin_insurance",
  "health_checkup",
  "emergency",
];

async function backfillRadiologyOrderBills(): Promise<void> {
  // First pass: self-healing repair for partial failures of an earlier
  // run. If a previous attempt inserted patient_bills + updated
  // radiology_orders.bill_id but died before inserting the matching
  // radiology_order_bills row, the order will look "billed" but still
  // be invisible to /api/billing/radiology/pending. Re-insert the
  // join row so the cashier queue can see it.
  await repairRadiologyJoinRows();

  const orphans = await pool.query(
    `
    SELECT ro.id AS order_id, ro.patient_id, ro.org_id, ro.branch_id,
           ro.referring_doctor_id, ro.payment_status,
           ro.investigation_id, ro.investigation_name, ro.modality,
           ro.urgency, ro.created_at, ro.source,
           COALESCE(im.base_price, 0)::float AS price,
           im.investigation_name AS canonical_name
      FROM radiology_orders ro
      LEFT JOIN investigation_master im ON im.id = ro.investigation_id
     WHERE ro.bill_id IS NULL
       AND ro.payment_status NOT IN ('ipd_running_bill','cancelled')
       AND ro.status NOT IN ('cancelled','void')
       AND ro.source = ANY($1::text[])
     ORDER BY ro.id ASC
  `,
    [RAD_BILLABLE_SOURCES]
  );

  if (orphans.rows.length === 0) return;

  let created = 0;
  let skipped = 0;
  let failed = 0;

  for (const o of orphans.rows) {
    try {
      // Re-check just before insert in case another worker raced ahead.
      const racecheck = await pool.query(
        `SELECT bill_id FROM radiology_orders WHERE id = $1`,
        [o.order_id]
      );
      if (!racecheck.rowCount || racecheck.rows[0].bill_id != null) {
        skipped++;
        continue;
      }

      const name = String(o.canonical_name ?? o.investigation_name ?? "Radiology Investigation");
      const rate = Number(o.price);
      const lineItem = {
        investigation_id: Number(o.investigation_id),
        name,
        modality: o.modality ?? null,
        qty: 1,
        rate,
        amount: rate,
      };
      const total = rate;

      // Already-paid orders get an already-paid bill so revenue
      // reconciliation matches reality. Everything else is 'unpaid' and
      // surfaces in the cashier queue.
      const isAlreadyPaid = String(o.payment_status) === "paid";
      const billPaymentStatus = isAlreadyPaid ? "paid" : "unpaid";
      const amountPaid = isAlreadyPaid ? total : 0;
      const balanceDue = isAlreadyPaid ? 0 : total;

      const billN = await nextBillSeq();
      const billNumber = `BILL-${String(billN).padStart(6, "0")}`;

      const billRes = await pool.query(
        `INSERT INTO patient_bills
           (org_id, branch_id, bill_number, patient_id, doctor_id,
            bill_type, items, subtotal, net_amount, gross_amount,
            amount_paid, balance_due,
            payment_status, payment_deadline, reference_type, reference_id,
            created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,'radiology',$6::jsonb,$7,$7,$7,$8,$9,
                 $10,NULL,'radiology_order',$11,NULL,$12)
         RETURNING id`,
        [
          o.org_id ?? null,
          o.branch_id ?? null,
          billNumber,
          o.patient_id,
          o.referring_doctor_id ?? null,
          JSON.stringify([lineItem]),
          total,
          amountPaid,
          balanceDue,
          billPaymentStatus,
          String(o.order_id),
          o.created_at,
        ]
      );
      const billId = Number(billRes.rows[0].id);

      await pool.query(
        `UPDATE radiology_orders
            SET bill_id = $1, updated_at = NOW()
          WHERE id = $2`,
        [billId, o.order_id]
      );

      await pool.query(
        `INSERT INTO radiology_order_bills
           (bill_id, radiology_order_id, patient_id, prescribed_by,
            investigations, payment_deadline, is_emergency, is_ipd,
            payment_status, amount, paid_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,NULL,$6,false,$7,$8,$9)`,
        [
          billId,
          o.order_id,
          o.patient_id,
          o.referring_doctor_id ?? null,
          JSON.stringify([lineItem]),
          String(o.urgency).toUpperCase() === "EMERGENCY" || String(o.urgency).toUpperCase() === "STAT",
          billPaymentStatus,
          total,
          isAlreadyPaid ? new Date() : null,
        ]
      );
      created++;
    } catch (err) {
      failed++;
      console.warn(`[Order Bill Backfill] radiology order ${o.order_id} failed:`, (err as Error).message);
    }
  }

  console.log(`[Order Bill Backfill] radiology: ${created} bills created, ${skipped} skipped, ${failed} failed (${orphans.rows.length} orphans found)`);
}

/**
 * Self-healing repair for radiology orders whose patient_bills row was
 * created but whose radiology_order_bills join row is missing — the
 * exact partial-failure footprint of a backfill (or live POST) that
 * crashed between the INSERT-bill / UPDATE-order step and the INSERT-
 * join step. Without this, those orders are permanently invisible to
 * /api/billing/radiology/pending because the order's bill_id is no
 * longer NULL (so the main orphan query skips them) but the cashier
 * queue reads from radiology_order_bills.
 */
async function repairRadiologyJoinRows(): Promise<void> {
  const broken = await pool.query(`
    SELECT ro.id AS order_id, ro.patient_id, ro.bill_id,
           ro.referring_doctor_id, ro.urgency, ro.investigation_id,
           ro.investigation_name, ro.modality,
           pb.payment_status AS bill_payment_status,
           pb.amount_paid::float AS amount_paid,
           pb.net_amount::float AS net_amount,
           COALESCE(im.base_price, 0)::float AS price,
           im.investigation_name AS canonical_name
      FROM radiology_orders ro
      JOIN patient_bills pb
        ON pb.id = ro.bill_id
       AND pb.is_cancelled = false
      LEFT JOIN radiology_order_bills rob
        ON rob.radiology_order_id = ro.id
       AND rob.bill_id = ro.bill_id
      LEFT JOIN investigation_master im ON im.id = ro.investigation_id
     WHERE ro.bill_id IS NOT NULL
       AND rob.id IS NULL
       AND ro.status NOT IN ('cancelled','void')
     ORDER BY ro.id ASC
  `);
  if (broken.rows.length === 0) return;
  let repaired = 0;
  let failed = 0;
  for (const o of broken.rows) {
    try {
      const name = String(o.canonical_name ?? o.investigation_name ?? "Radiology Investigation");
      const rate = Number(o.net_amount ?? o.price);
      const lineItem = {
        investigation_id: Number(o.investigation_id),
        name,
        modality: o.modality ?? null,
        qty: 1,
        rate,
        amount: rate,
      };
      const isPaid = String(o.bill_payment_status) === "paid";
      await pool.query(
        `INSERT INTO radiology_order_bills
           (bill_id, radiology_order_id, patient_id, prescribed_by,
            investigations, payment_deadline, is_emergency, is_ipd,
            payment_status, amount, paid_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,NULL,$6,false,$7,$8,$9)`,
        [
          Number(o.bill_id), Number(o.order_id), o.patient_id, o.referring_doctor_id ?? null,
          JSON.stringify([lineItem]),
          String(o.urgency).toUpperCase() === "EMERGENCY" || String(o.urgency).toUpperCase() === "STAT",
          String(o.bill_payment_status ?? "unpaid"), rate, isPaid ? new Date() : null,
        ]
      );
      repaired++;
    } catch (err) {
      failed++;
      console.warn(`[Order Bill Backfill] radiology join-row repair for order ${o.order_id} failed:`, (err as Error).message);
    }
  }
  console.log(`[Order Bill Backfill] radiology join-row repair: ${repaired} restored, ${failed} failed (${broken.rows.length} broken)`);
}

// Bill number allocator. Mirrors the pattern used by the OPD
// finalize-orders flow: try the named sequence first, fall back to
// MAX(...) + 1 if it doesn't exist on this DB.
async function nextBillSeq(): Promise<number> {
  try {
    const r = await pool.query(`SELECT nextval('patient_bill_number_seq') AS n`);
    return Number(r.rows[0].n);
  } catch {
    const r = await pool.query(
      `SELECT COALESCE(MAX(NULLIF(regexp_replace(bill_number, '\\D', '', 'g'), '')::int), 0) + 1 AS n FROM patient_bills`
    );
    return Number(r.rows[0].n);
  }
}
