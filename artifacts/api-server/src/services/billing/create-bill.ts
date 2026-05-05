/**
 * Shared bill-row helper used by both the OPD `billing-engine` route
 * and the VC consultation invoice path. Lifted out of
 * `routes/billing-engine.ts` (POST /billing/engine/bills) so any
 * downstream module that needs to write a `patient_bills` row can do
 * so without duplicating bill-number generation, line-totals
 * arithmetic, INSERT shape, or the `billing.posted` domain event.
 *
 * Side-effects intentionally kept INSIDE this helper:
 *   - bill_number sequence allocation (`patient_bill_seq`)
 *   - patient_bills INSERT
 *   - emitBillingPosted({...}) so finance / public-api stay in sync
 *
 * Side-effects deliberately KEPT IN CALLERS (not generic enough):
 *   - OPD visit auto-creation (billing-engine only)
 *   - referral_transactions linking (billing-engine only)
 *   - opd_billing_items copy (billing-engine only)
 *   - subscription visit accounting (vc/billing only)
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { emitBillingPosted } from "../public-api/domain-events";

export interface CreatePatientBillItem {
  serviceId?: number | null;
  serviceName: string;
  quantity: number;
  unitRate: number;
  /** Either pass discountPercent OR a precomputed discountAmount. */
  discountPercent?: number;
  discountAmount?: number;
  gstRate?: number;
}

export interface ProcessedBillItem {
  serviceId: number | null;
  serviceName: string;
  quantity: number;
  unitRate: number;
  discountPercent: number;
  discountAmount: number;
  taxableAmount: number;
  gstRate: number;
  gstAmount: number;
  netAmount: number;
}

export interface CreatePatientBillInput {
  orgId: number;
  branchId: number | null;
  patientId: number;
  doctorId: number | null;
  visitId?: number | null;
  admissionId?: number | null;
  /** Bill type — `vc_consultation`, `OPD_consultation`, etc. */
  billType: string;
  patientCategory?: string;
  items: CreatePatientBillItem[];
  concessionAmount?: number;
  concessionReason?: string | null;
  insuranceProfileId?: number | null;
  tpaId?: number | null;
  isDraft?: boolean;
  referralPartnerId?: number | null;
  createdBy: number | null;
  /**
   * Override payment status. Defaults to `draft` when isDraft, else
   * `pending`. VC subscription-covered consults pass `PLAN_COVERED`.
   */
  paymentStatus?: string;
  /**
   * When the bill is "paid at creation" (subscription credit covers
   * the entire amount), pass amountPaid = netAmount and balanceDue=0.
   * Default: amountPaid=0, balanceDue=netAmount.
   */
  amountPaid?: number;
  balanceDue?: number;
  /**
   * Optional pre-computed totals override. When provided, line-item
   * totals are NOT recomputed — required for VC where the discount
   * line nets the bill to ₹0 and we need that to be reflected in
   * subtotal/discount/net columns regardless of item arithmetic.
   */
  totalsOverride?: {
    subtotal: number;
    discountAmount: number;
    taxableAmount: number;
    gstAmount: number;
    netAmount: number;
  };
}

export interface CreatedPatientBill {
  id: number;
  bill_number: string;
  net_amount: string;
  payment_status: string;
  /** Full inserted row, untyped — consumers may need extra columns. */
  raw: Record<string, unknown>;
  /**
   * Set ONLY when the caller passed a `tx` runner. The `billing.posted`
   * domain event is deferred so the caller can emit it after their
   * outer transaction commits — preventing ghost events for bills
   * that ultimately roll back. Callers that don't pass a tx still
   * see the event fire synchronously inside this helper and
   * `emitDeferredEvent` will be undefined.
   */
  emitDeferredEvent?: () => void;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Compute per-line and aggregate totals from raw item input. Mirrors
 * the math in the existing billing-engine POST handler.
 */
export function processBillItems(items: CreatePatientBillItem[]): {
  processed: ProcessedBillItem[];
  subtotal: number;
  totalDiscount: number;
  totalTaxable: number;
  totalGst: number;
  totalNet: number;
} {
  let subtotal = 0;
  let totalDiscount = 0;
  let totalTaxable = 0;
  let totalGst = 0;
  let totalNet = 0;
  const processed = items.map((item): ProcessedBillItem => {
    const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
    const unitRate = Number(item.unitRate) || 0;
    const lineSubtotal = qty * unitRate;
    let discountPercent = 0;
    let discountAmount = 0;
    if (item.discountAmount != null) {
      discountAmount = Number(item.discountAmount) || 0;
      discountPercent = lineSubtotal !== 0 ? round2((discountAmount / lineSubtotal) * 100) : 0;
    } else {
      discountPercent = Math.min(100, Math.max(0, Number(item.discountPercent) || 0));
      discountAmount = lineSubtotal * (discountPercent / 100);
    }
    const taxableAmount = lineSubtotal - discountAmount;
    const gstRate = Math.max(0, Number(item.gstRate) || 0);
    const gstAmount = taxableAmount * (gstRate / 100);
    const netAmount = taxableAmount + gstAmount;
    subtotal += lineSubtotal;
    totalDiscount += discountAmount;
    totalTaxable += taxableAmount;
    totalGst += gstAmount;
    totalNet += netAmount;
    return {
      serviceId: item.serviceId ?? null,
      serviceName: item.serviceName || "Unknown Service",
      quantity: qty,
      unitRate,
      discountPercent,
      discountAmount: round2(discountAmount),
      taxableAmount: round2(taxableAmount),
      gstRate,
      gstAmount: round2(gstAmount),
      netAmount: round2(netAmount),
    };
  });
  return { processed, subtotal, totalDiscount, totalTaxable, totalGst, totalNet };
}

/**
 * Drizzle's transaction callback parameter has the same `.execute()`
 * surface as the global `db`. We accept either so callers that need
 * to write the bill row inside a wider transaction (e.g. the physio
 * sign-off path which locks the session row first) can do so without
 * us having to re-type the entire drizzle transaction shape here.
 */
type DbOrTx = Pick<typeof db, "execute">;

async function generateBillNumber(branchId: number | null, runner: DbOrTx): Promise<string> {
  const seqResult = await runner.execute(sql`SELECT nextval('patient_bill_seq') as seq`);
  const seq = String(((seqResult as unknown as { rows: Array<{ seq: string }> }).rows[0]?.seq) ?? "0").padStart(4, "0");
  const year = new Date().getFullYear();
  const branch = branchId ? `B${branchId}` : "HQ";
  return `BILL/${year}/${branch}/${seq}`;
}

/**
 * Insert a `patient_bills` row and emit the `billing.posted` event.
 * Returns enough of the new row for callers to chain follow-up work
 * (visit linking, referral transactions, subscription accounting).
 *
 * Pass `tx` to run the INSERT inside an existing transaction so the
 * bill row appears atomically with sibling writes (e.g. claim of
 * `physio_session_notes.signed_at`). When omitted, the helper uses
 * the global pool, preserving existing call-site semantics.
 */
export async function createPatientBillRow(
  input: CreatePatientBillInput,
  tx?: DbOrTx,
): Promise<CreatedPatientBill> {
  const runner: DbOrTx = tx ?? db;
  const totals = input.totalsOverride
    ? {
        processed: processBillItems(input.items).processed,
        subtotal: input.totalsOverride.subtotal,
        totalDiscount: input.totalsOverride.discountAmount,
        totalTaxable: input.totalsOverride.taxableAmount,
        totalGst: input.totalsOverride.gstAmount,
        totalNet: input.totalsOverride.netAmount,
      }
    : processBillItems(input.items);

  const conc = Number(input.concessionAmount) || 0;
  const finalNet = round2(totals.totalNet - conc);
  const isDraft = input.isDraft ?? false;
  const paymentStatus = input.paymentStatus ?? (isDraft ? "draft" : "pending");
  const amountPaid = input.amountPaid != null ? round2(input.amountPaid) : 0;
  const balanceDue = input.balanceDue != null ? round2(input.balanceDue) : finalNet;
  const billNumber = await generateBillNumber(input.branchId, runner);

  const result = await runner.execute(sql`
    INSERT INTO patient_bills (
      bill_number, patient_id, doctor_id, visit_id, admission_id, bill_type, patient_category,
      items, subtotal, discount_amount, concession_amount, taxable_amount, gst_amount,
      net_amount, amount_paid, balance_due, payment_status,
      insurance_profile_id, tpa_id, created_by, is_draft,
      concession_reason, concession_status, referral_partner_id, branch_id
    ) VALUES (
      ${billNumber}, ${input.patientId}, ${input.doctorId ?? null}, ${input.visitId ?? null}, ${input.admissionId ?? null},
      ${input.billType}, ${input.patientCategory ?? "general"},
      ${JSON.stringify(totals.processed)}::jsonb,
      ${String(round2(totals.subtotal))},
      ${String(round2(totals.totalDiscount))},
      ${String(conc)},
      ${String(round2(totals.totalTaxable))},
      ${String(round2(totals.totalGst))},
      ${String(finalNet)},
      ${String(amountPaid)}, ${String(balanceDue)},
      ${paymentStatus},
      ${input.insuranceProfileId ?? null}, ${input.tpaId ?? null},
      ${input.createdBy}, ${isDraft},
      ${input.concessionReason ?? null},
      ${conc > 0 ? "pending" : null},
      ${input.referralPartnerId ?? null},
      ${input.branchId}
    ) RETURNING *
  `);

  const created = (result.rows as Array<Record<string, unknown>>)[0]!;
  const eventPayload = {
    orgId: Number(input.orgId ?? created["org_id"] ?? 0),
    bill: {
      id: Number(created["id"]),
      bill_number: created["bill_number"] == null ? null : String(created["bill_number"]),
      patient_id: created["patient_id"] == null ? null : Number(created["patient_id"]),
      bill_type: created["bill_type"] == null ? null : String(created["bill_type"]),
      branch_id: created["branch_id"] == null ? null : Number(created["branch_id"]),
      net_amount: created["net_amount"] == null ? null : String(created["net_amount"]),
      amount_paid: created["amount_paid"] == null ? null : String(created["amount_paid"]),
      balance_due: created["balance_due"] == null ? null : String(created["balance_due"]),
      payment_status: created["payment_status"] == null ? null : String(created["payment_status"]),
      is_draft: Boolean(created["is_draft"]),
      created_at: created["created_at"] as string | Date | null | undefined,
    },
  };
  // When the caller passed a tx, we MUST defer event emission until
  // after the outer transaction commits — otherwise a rollback would
  // leave subscribers seeing a `bill.created` event for a row that
  // never persisted. Without a tx the legacy synchronous behaviour
  // is preserved so existing call sites are unaffected.
  let emitDeferredEvent: (() => void) | undefined;
  if (tx) {
    emitDeferredEvent = () => emitBillingPosted(eventPayload);
  } else {
    emitBillingPosted(eventPayload);
  }
  return {
    id: Number(created["id"]),
    bill_number: String(created["bill_number"]),
    net_amount: String(created["net_amount"]),
    payment_status: String(created["payment_status"]),
    raw: created,
    emitDeferredEvent,
  };
}
