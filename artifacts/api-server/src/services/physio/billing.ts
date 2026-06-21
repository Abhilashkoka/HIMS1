/**
 * Physiotherapy auto-billing — Section 11 of the Physio addon.
 *
 * Two paths:
 *   1. Pay-per-session — `createBillForSession` resolves the rate
 *      from `org_settings.physio_billing_rates` (IPD column when the
 *      session is bedside, the per-session-type rate otherwise) and
 *      writes a fresh `patient_bills` row via the shared
 *      `createPatientBillRow` helper. Mirrors the OPD billing path so
 *      finance reports treat physio bills like any other service.
 *
 *   2. Package-covered — `consumePackageForSession` decrements a
 *      pre-paid package's `sessions_used` counter and reuses the
 *      package's purchase invoice id as the session's
 *      `billing_item_id`, with no new `patient_bills` row created.
 *      Status flips to `consumed` once the counter reaches the
 *      package's `total_sessions`.
 *
 * Both helpers are idempotent w.r.t. the session id: callers must
 * check `physio_session_notes.billing_item_id` before invoking and
 * skip when it's already set.
 *
 * Out of scope (Section 11 explicitly excludes these):
 *   - Insurance / TPA claim adjudication
 *   - Custom invoice templates
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  createPatientBillRow,
  processBillItems,
  type CreatePatientBillItem,
} from "../billing/create-bill";
import {
  emitBillingCancelled,
  resolveCancellationCategory,
} from "../public-api/domain-events";
import {
  DEFAULT_PHYSIO_BILLING_RATES,
  PHYSIO_BILLING_RATE_KEYS,
  type PhysioBillingRates,
  type PhysioSettings,
} from "./settings";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Either the global db or a drizzle transaction handle. Both expose
 * `.execute(sql\`...\`)`, which is all the physio billing helpers
 * need. Used so the sign route can run bill creation + session
 * row-update atomically inside `db.transaction(...)`.
 */
type DbOrTx = Pick<typeof db, "execute">;

/** Canonical session-type values accepted on `physio_session_notes.session_type`. */
export const PHYSIO_SESSION_TYPES = [
  "initial_assessment",
  "treatment_session",
  "progress_review",
  "discharge_assessment",
  "tele_physio_session",
] as const;
export type PhysioSessionType = (typeof PHYSIO_SESSION_TYPES)[number];

/**
 * Map a (sessionType, ipd) pair to the rate-map key actually charged.
 * IPD always wins over the requested session type because the spec
 * has bedside physio as a separate category and IPD orgs price it
 * differently from OPD slots.
 */
export function rateKeyForSession(
  sessionType: PhysioSessionType | null | undefined,
  ipd: boolean,
): keyof PhysioBillingRates {
  if (ipd) return "ipd_session";
  const t = sessionType ?? "treatment_session";
  return PHYSIO_BILLING_RATE_KEYS.includes(t as keyof PhysioBillingRates)
    ? (t as keyof PhysioBillingRates)
    : "treatment_session";
}

/**
 * Quantity used on the bill line. `treatment_session` is per
 * 30-minutes (rounded up; minimum 1) so a 45-minute session bills
 * 2 units. Every other session type is a flat 1-unit charge.
 */
export function quantityForSession(
  rateKey: keyof PhysioBillingRates,
  durationMinutes: number | null | undefined,
): number {
  if (rateKey !== "treatment_session") return 1;
  const mins = Number(durationMinutes);
  if (!Number.isFinite(mins) || mins <= 0) return 1;
  return Math.max(1, Math.ceil(mins / 30));
}

/**
 * Resolve the unit rate from settings. Falls back to the spec
 * defaults when the JSONB column is empty or the requested key is
 * missing — keeps fresh installs billable without a prior settings
 * write.
 *
 * Design note — why JSONB on org_settings instead of rows in
 * `service_rate_master`:
 *   The Task #1012 spec calls out "GST per org settings" and a
 *   fixed enum of session-type rate keys (initial_assessment,
 *   treatment_session, progress_review, discharge_assessment,
 *   tele_physio_session, ipd_session). That is a closed set of
 *   org-level dials, not an open-ended per-service catalogue, so
 *   storing them as a single JSONB column on `org_settings` keeps
 *   the read path one row per request and avoids forcing every
 *   org to seed six `service_rate_master` rows before they can
 *   sign the first session. A future task can layer
 *   `service_rate_master` overrides on top of these defaults
 *   without changing the function signature here — `settings`
 *   already takes precedence over `DEFAULT_PHYSIO_BILLING_RATES`.
 */
export function unitRateFromSettings(
  settings: Pick<PhysioSettings, "physioBillingRates">,
  rateKey: keyof PhysioBillingRates,
): number {
  const v = settings.physioBillingRates?.[rateKey];
  if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  return DEFAULT_PHYSIO_BILLING_RATES[rateKey];
}

/** Human-readable line description shown on the printed bill. */
function descriptionFor(rateKey: keyof PhysioBillingRates, quantity: number): string {
  switch (rateKey) {
    case "initial_assessment":
      return "Physiotherapy — Initial Assessment";
    case "progress_review":
      return "Physiotherapy — Progress Review";
    case "discharge_assessment":
      return "Physiotherapy — Discharge Assessment";
    case "tele_physio_session":
      return "Tele-Physio Session";
    case "ipd_session":
      return "Physiotherapy — IPD Bedside Session";
    case "treatment_session":
    default:
      return quantity > 1
        ? `Physiotherapy — Treatment Session (${quantity} × 30 min)`
        : "Physiotherapy — Treatment Session";
  }
}

export interface SessionForBilling {
  id: number;
  orgId: number;
  branchId: number | null;
  patientId: number;
  physioId: number | null;
  sessionType: PhysioSessionType | null;
  durationMinutes: number | null;
  ipdSession: boolean;
}

export interface CreateBillForSessionResult {
  billId: number;
  netAmount: number;
  rateKey: keyof PhysioBillingRates;
  unitRate: number;
  quantity: number;
  /**
   * When the caller passed a `tx` runner, the `billing.posted` event
   * has been deferred so it can fire after the outer transaction
   * commits. Caller MUST invoke this exactly once after the
   * `db.transaction(...)` call returns successfully — otherwise
   * downstream finance/public-api consumers will miss the bill.
   */
  emitDeferredEvent?: () => void;
}

/**
 * Per-session billing path — resolve the rate + GST from settings,
 * insert a `patient_bills` row, and stamp `billing_item_id` on the
 * session note. Returns enough metadata for the route handler to
 * include in the response.
 */
export async function createBillForSession(
  session: SessionForBilling,
  settings: PhysioSettings,
  createdBy: number | null,
  tx?: DbOrTx,
): Promise<CreateBillForSessionResult> {
  const runner: DbOrTx = tx ?? db;
  const rateKey = rateKeyForSession(session.sessionType, session.ipdSession);
  const unitRate = unitRateFromSettings(settings, rateKey);
  const quantity = quantityForSession(rateKey, session.durationMinutes);
  const gstRate = Number(settings.physioBillingGstRate) || 0;

  const items: CreatePatientBillItem[] = [
    {
      serviceName: descriptionFor(rateKey, quantity),
      quantity,
      unitRate,
      gstRate,
    },
  ];

  const created = await createPatientBillRow(
    {
      orgId: session.orgId,
      branchId: session.branchId,
      patientId: session.patientId,
      doctorId: session.physioId,
      billType: "physio_session",
      items,
      createdBy,
    },
    runner,
  );

  await runner.execute(sql`
    UPDATE physio_session_notes
       SET billing_item_id = ${created.id}, updated_at = NOW()
     WHERE id = ${session.id} AND org_id = ${session.orgId}
  `);

  return {
    billId: created.id,
    netAmount: Number(created.net_amount),
    rateKey,
    unitRate,
    quantity,
    emitDeferredEvent: created.emitDeferredEvent,
  };
}

export interface PackageRow {
  id: number;
  orgId: number;
  patientId: number;
  totalSessions: number;
  sessionsUsed: number;
  status: string;
  packageBillId: number | null;
  validUntil: string | null;
}

/**
 * Atomically increment `sessions_used` on a package row and (when
 * the bump completes the package) flip status to `consumed`. Returns
 * null when the package is no longer eligible — wrong patient, not
 * active, expired, or already fully consumed — so the caller can
 * surface a precise error.
 *
 * The single UPDATE … WHERE clause is the concurrency guard: two
 * sessions racing to consume the last slot will see exactly one row
 * updated; the loser gets back `rowCount === 0`.
 */
export async function consumePackageForSession(
  packageId: number,
  orgId: number,
  patientId: number,
  tx?: DbOrTx,
): Promise<PackageRow | null> {
  const runner: DbOrTx = tx ?? db;
  const r = await runner.execute(sql`
    UPDATE physio_billing_packages
       SET sessions_used = sessions_used + 1,
           status = CASE
             WHEN sessions_used + 1 >= total_sessions THEN 'consumed'
             ELSE status
           END,
           updated_at = NOW()
     WHERE id = ${packageId}
       AND org_id = ${orgId}
       AND patient_id = ${patientId}
       AND status = 'active'
       AND sessions_used < total_sessions
       AND (valid_until IS NULL OR valid_until >= CURRENT_DATE)
   RETURNING id, org_id AS "orgId", patient_id AS "patientId",
             total_sessions AS "totalSessions", sessions_used AS "sessionsUsed",
             status, package_bill_id AS "packageBillId", valid_until AS "validUntil"
  `);
  const rows = (r as unknown as { rows: PackageRow[] }).rows;
  return rows[0] ?? null;
}

/**
 * Package-billing path — bump the package counter and write the
 * package's purchase bill id back to the session as
 * `billing_item_id`. No new patient_bills row is created here; the
 * package's own bill was created at sale time via the package CRUD
 * routes.
 */
export async function applyPackageToSession(
  session: SessionForBilling,
  packageId: number,
  tx?: DbOrTx,
): Promise<{ packageId: number; sessionsRemaining: number; billId: number | null }> {
  const runner: DbOrTx = tx ?? db;
  const consumed = await consumePackageForSession(
    packageId,
    session.orgId,
    session.patientId,
    runner,
  );
  if (!consumed) {
    throw Object.assign(new Error("package not consumable"), {
      status: 409,
      code: "PACKAGE_NOT_CONSUMABLE",
    });
  }
  await runner.execute(sql`
    UPDATE physio_session_notes
       SET billing_package_id = ${packageId},
           billing_item_id = ${consumed.packageBillId},
           updated_at = NOW()
     WHERE id = ${session.id} AND org_id = ${session.orgId}
  `);
  return {
    packageId,
    sessionsRemaining: consumed.totalSessions - consumed.sessionsUsed,
    billId: consumed.packageBillId,
  };
}

// ── Reversal path (Task #1072) ───────────────────────────────────
// When a *signed* session is later cancelled, unlinked from its
// package, or has its duration amended, the billing side-effects of
// the original sign-off must be undone:
//   - per-session bills are voided/refunded via the shared
//     billing-engine cancellation path (`voidBillForSession`);
//   - package-covered sessions hand their slot back to the package
//     (`revertPackageForSession`);
//   - duration amendments on an unpaid per-session bill re-price the
//     existing row in place (`repriceBillForSession`).

/**
 * Inverse of `consumePackageForSession`: return one slot to a
 * package row. Decrements `sessions_used` (floored at 0) and, when
 * the package had just been exhausted, flips status `consumed` →
 * `active` so it can take the freed slot again. Mirrors the
 * package-only scope of `consumePackageForSession` — the caller is
 * responsible for clearing the session's `billing_package_id` /
 * `billing_item_id` linkage.
 *
 * Returns the post-update package row, or null when no matching
 * active/consumed package was found (already cancelled/expired, or
 * wrong patient) so the caller can decide whether that's an error.
 */
export async function revertPackageForSession(
  packageId: number,
  orgId: number,
  patientId: number,
  tx?: DbOrTx,
): Promise<{ packageId: number; sessionsUsed: number; status: string; reopened: boolean } | null> {
  const runner: DbOrTx = tx ?? db;
  const r = await runner.execute(sql`
    UPDATE physio_billing_packages
       SET sessions_used = GREATEST(sessions_used - 1, 0),
           status = CASE
             WHEN status = 'consumed' AND sessions_used - 1 < total_sessions THEN 'active'
             ELSE status
           END,
           updated_at = NOW()
     WHERE id = ${packageId}
       AND org_id = ${orgId}
       AND patient_id = ${patientId}
       AND status IN ('active', 'consumed')
   RETURNING id, sessions_used AS "sessionsUsed", status,
             (status = 'active') AS "wasReopenedCandidate"
  `);
  const rows = (r as unknown as { rows: Array<{ id: number; sessionsUsed: number; status: string }> }).rows;
  const row = rows[0];
  if (!row) return null;
  return {
    packageId: row.id,
    sessionsUsed: row.sessionsUsed,
    status: row.status,
    // We can't tell from the row alone whether THIS update reopened
    // it, only that it's now active; callers treat `status === active`
    // after a revert as "package is available again".
    reopened: row.status === "active",
  };
}

/**
 * Void/refund a per-session `patient_bills` row using the exact same
 * cancellation side-effects as `POST /billing/engine/bills/:id/cancel`:
 * stamp `is_cancelled` + `cancellation_*`, force `payment_status` to
 * `refunded`, and emit the `billing.cancelled` domain event so finance
 * / public-api consumers stay in sync.
 *
 * Scoped by `patientId` (the bill must belong to the same patient as
 * the session that referenced it) as a tenancy guard, since the
 * caller already proved org/branch visibility of that session.
 *
 * Idempotent: a bill that is already cancelled returns
 * `{ alreadyCancelled: true }` with no second event. When called
 * inside a transaction the `billing.cancelled` emit is deferred via
 * `emitDeferredEvent` so a rolled-back amend can't leave a ghost
 * event — the caller MUST fire it once after the outer tx commits.
 */
export async function voidBillForSession(
  billId: number,
  orgId: number,
  patientId: number,
  opts: { reason: string; cancelledBy: number | null },
  tx?: DbOrTx,
): Promise<{ billId: number; alreadyCancelled: boolean; emitDeferredEvent?: () => void } | null> {
  const runner: DbOrTx = tx ?? db;
  const sel = await runner.execute(sql`
    SELECT id, branch_id, bill_number, patient_id, bill_type, net_amount,
           amount_paid, balance_due, payment_status, is_cancelled
      FROM patient_bills
     WHERE id = ${billId} AND patient_id = ${patientId}
  `);
  const bill = (sel as unknown as { rows: Array<Record<string, any>> }).rows[0];
  if (!bill) return null;
  if (bill.is_cancelled === true) {
    return { billId, alreadyCancelled: true };
  }

  const cancellationCategory = await resolveCancellationCategory(orgId, opts.reason);

  await runner.execute(sql`
    UPDATE patient_bills SET
      is_cancelled = true,
      cancellation_reason = ${opts.reason},
      cancellation_category = ${cancellationCategory},
      cancelled_by = ${opts.cancelledBy},
      cancelled_at = NOW(),
      payment_status = 'refunded',
      last_updated_at = NOW()
    WHERE id = ${billId}
  `);

  // Best-effort resolution of the canceller's display name/role so
  // partner consumers don't have to translate the user id.
  let cancelledByName: string | null = null;
  let cancelledByRole: string | null = null;
  if (opts.cancelledBy != null) {
    try {
      const u = await runner.execute(sql`
        SELECT full_name, role FROM auth_users WHERE id = ${opts.cancelledBy} LIMIT 1
      `);
      const row = (u as unknown as { rows: Array<Record<string, any>> }).rows[0];
      if (row) {
        cancelledByName = row.full_name ?? null;
        cancelledByRole = row.role ?? null;
      }
    } catch {
      // Non-fatal — the event still fires without the display name.
    }
  }

  const emit = () =>
    emitBillingCancelled({
      orgId,
      bill: {
        id: Number(bill.id),
        bill_number: bill.bill_number,
        patient_id: bill.patient_id,
        bill_type: bill.bill_type,
        branch_id: bill.branch_id,
        net_amount: bill.net_amount,
        amount_paid: bill.amount_paid,
        balance_due: bill.balance_due,
        payment_status: "refunded",
      },
      reason: opts.reason,
      cancelledBy: opts.cancelledBy,
      cancelledByName,
      cancelledByRole,
      cancellationCategory,
    });

  // Defer the emit when running inside a transaction so a later
  // rollback can't strand a `billing.cancelled` event; otherwise fire
  // it synchronously to preserve standalone semantics.
  if (tx) {
    return { billId, alreadyCancelled: false, emitDeferredEvent: emit };
  }
  emit();
  return { billId, alreadyCancelled: false };
}

/**
 * Re-price an existing per-session `patient_bills` row after the
 * session's duration was amended. Recomputes the single line item
 * (rate × ceil(duration/30) for treatment sessions) and rewrites the
 * bill's totals in place.
 *
 * Refuses (throws 409) when the bill can no longer be safely
 * re-priced — already cancelled, or any money has been collected
 * (`amount_paid > 0` / a paid/partial/refunded status). The caller
 * surfaces these as a warning so the operator issues a manual
 * adjustment instead.
 */
export async function repriceBillForSession(
  session: SessionForBilling,
  billId: number,
  settings: PhysioSettings,
  tx?: DbOrTx,
): Promise<{ billId: number; netAmount: number; quantity: number; unitRate: number; rateKey: keyof PhysioBillingRates }> {
  const runner: DbOrTx = tx ?? db;
  const sel = await runner.execute(sql`
    SELECT id, is_cancelled, payment_status, amount_paid
      FROM patient_bills
     WHERE id = ${billId} AND patient_id = ${session.patientId}
  `);
  const bill = (sel as unknown as { rows: Array<Record<string, any>> }).rows[0];
  if (!bill) {
    throw Object.assign(new Error("bill not found"), { status: 404, code: "BILL_NOT_FOUND" });
  }
  if (bill.is_cancelled === true) {
    throw Object.assign(new Error("bill cancelled"), { status: 409, code: "BILL_LOCKED" });
  }
  const amountPaid = Number(bill.amount_paid) || 0;
  const status = String(bill.payment_status ?? "");
  if (amountPaid > 0 || ["paid", "partial", "refunded"].includes(status)) {
    throw Object.assign(new Error("bill already paid"), {
      status: 409,
      code: "BILL_ALREADY_PAID",
      message: "Bill already has a payment; cancel and re-issue to change the amount",
    });
  }

  const rateKey = rateKeyForSession(session.sessionType, session.ipdSession);
  const unitRate = unitRateFromSettings(settings, rateKey);
  const quantity = quantityForSession(rateKey, session.durationMinutes);
  const gstRate = Number(settings.physioBillingGstRate) || 0;
  const items: CreatePatientBillItem[] = [
    { serviceName: descriptionFor(rateKey, quantity), quantity, unitRate, gstRate },
  ];
  const totals = processBillItems(items);
  const netAmount = round2(totals.totalNet);

  await runner.execute(sql`
    UPDATE patient_bills SET
      items = ${JSON.stringify(totals.processed)}::jsonb,
      subtotal = ${String(round2(totals.subtotal))},
      discount_amount = ${String(round2(totals.totalDiscount))},
      taxable_amount = ${String(round2(totals.totalTaxable))},
      gst_amount = ${String(round2(totals.totalGst))},
      net_amount = ${String(netAmount)},
      balance_due = ${String(netAmount)},
      last_updated_at = NOW()
    WHERE id = ${billId}
  `);

  return { billId, netAmount, quantity, unitRate, rateKey };
}
