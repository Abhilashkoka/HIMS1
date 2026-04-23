import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Task #206: Cover the cancelled-bill backfill with an end-to-end test.
 *
 * Seeds cancelled `patient_bills` rows with reasons covering each built-in
 * category plus an empty/NULL reason, runs `backfillBillCancellationCategories`,
 * and asserts every row receives the expected category. Re-running the
 * backfill must be a no-op for rows that already have a category — we prove
 * that by manually overwriting one row's category with a sentinel string and
 * verifying the second invocation does not touch it.
 */

const TAG = `__bcatback__${process.pid}_${Date.now().toString(36)}`;
const SHORT = `B${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 5)}`;

let branchId = 0;
let patientId = 0;
const seededBillIds: number[] = [];

async function exec(q: ReturnType<typeof sql>) { return db.execute(q); }

async function insertCancelledBill(reason: string | null): Promise<number> {
  const billNumber = `${TAG}-${seededBillIds.length}-${Math.random().toString(36).slice(2, 8)}`;
  const r = await exec(sql`
    INSERT INTO patient_bills (
      org_id, branch_id, bill_number, patient_id, bill_type,
      items, subtotal, net_amount, amount_paid, balance_due, payment_status,
      is_cancelled, cancellation_reason, cancellation_category
    )
    VALUES (
      1, ${branchId}, ${billNumber}, ${patientId}, 'opd',
      '[]'::jsonb, 0, 0, 0, 0, 'pending',
      true, ${reason}, NULL
    ) RETURNING id
  `);
  const id = Number((r.rows[0] as any).id);
  seededBillIds.push(id);
  return id;
}

beforeAll(async () => {
  // Ensure the column exists before our INSERTs (the backfill itself adds it
  // on first run, but tests may execute before that initial run).
  await exec(sql`
    ALTER TABLE patient_bills
      ADD COLUMN IF NOT EXISTS cancellation_category varchar(30)
  `);

  const b = await exec(sql`
    INSERT INTO auth_branches (code, name, branch_type, is_active)
    VALUES (${`${TAG}-br`.slice(0, 20)}, ${`${TAG} branch`}, 'branch', true) RETURNING id
  `);
  branchId = Number((b.rows[0] as any).id);

  const p = await exec(sql`
    INSERT INTO patients (mrn, first_name, last_name, date_of_birth, gender, phone, status, registration_branch_id)
    VALUES (${`${SHORT}-pt`}, 'Back', 'Fill', '1990-01-01', 'M', '0000000000', 'active', ${branchId})
    RETURNING id
  `);
  patientId = Number((p.rows[0] as any).id);
});

afterAll(async () => {
  if (seededBillIds.length) {
    await exec(sql`DELETE FROM patient_bills WHERE id = ANY(${sql.raw(`ARRAY[${seededBillIds.join(",")}]::int[]`)})`);
  }
  if (patientId) await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
  if (branchId)  await exec(sql`DELETE FROM auth_branches WHERE id = ${branchId}`);
});

describe("Task #206: backfillBillCancellationCategories — end-to-end", () => {
  it("categorises each cancelled bill from its free-text reason", async () => {
    const cases: Array<{ reason: string | null; expected: string }> = [
      { reason: "duplicate bill",                     expected: "duplicate" },
      { reason: "Dup entry from front desk",          expected: "duplicate" },
      { reason: "Appointment cancelled by patient",   expected: "appointment_cancelled" },
      { reason: "Cancelled at patient's request",     expected: "patient_request" },
      { reason: "Patient requested cancellation",     expected: "patient_request" },
      { reason: "Wrong department billed",            expected: "other" },
      { reason: "",                                   expected: "other" },
      { reason: null,                                 expected: "other" },
    ];

    const ids: number[] = [];
    for (const c of cases) ids.push(await insertCancelledBill(c.reason));

    const { backfillBillCancellationCategories } = await import(
      "../services/cancellation-category-backfill"
    );
    await backfillBillCancellationCategories();

    const r = await exec(sql`
      SELECT id, cancellation_category
      FROM patient_bills
      WHERE id = ANY(${sql.raw(`ARRAY[${ids.join(",")}]::int[]`)})
    `);
    const byId = new Map<number, string | null>();
    for (const row of r.rows as Array<{ id: number; cancellation_category: string | null }>) {
      byId.set(Number(row.id), row.cancellation_category);
    }
    cases.forEach((c, i) => {
      expect(byId.get(ids[i])).toBe(c.expected);
    });
  });

  it("re-running the backfill is a no-op for rows that already have a category", async () => {
    // Seed two fresh bills *for this test* so the assertion does not depend
    // on state from the previous `it`. One starts with a sentinel category
    // (must be left untouched), the other starts NULL with a known reason
    // (must be categorised on the first run AND not changed on the second).
    const sentinelId = await insertCancelledBill("Wrong department billed");
    const nullId     = await insertCancelledBill("duplicate bill");

    await exec(sql`
      UPDATE patient_bills SET cancellation_category = 'sentinel_no_op'
      WHERE id = ${sentinelId}
    `);

    const { backfillBillCancellationCategories } = await import(
      "../services/cancellation-category-backfill"
    );
    // First run: should categorise nullId (duplicate) and leave sentinelId alone.
    await backfillBillCancellationCategories();
    // Second run: must be a no-op for both rows.
    await backfillBillCancellationCategories();

    const r = await exec(sql`
      SELECT id, cancellation_category FROM patient_bills
      WHERE id = ANY(${sql.raw(`ARRAY[${sentinelId},${nullId}]::int[]`)})
    `);
    const byId = new Map<number, string | null>();
    for (const row of r.rows as Array<{ id: number; cancellation_category: string | null }>) {
      byId.set(Number(row.id), row.cancellation_category);
    }
    expect(byId.get(sentinelId)).toBe("sentinel_no_op");
    expect(byId.get(nullId)).toBe("duplicate");
  });
});
