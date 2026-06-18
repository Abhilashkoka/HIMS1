import { emitEvent } from "./webhooks";
import { lookupCancellationCategoryFromMappings } from "./cancellation-categories";
import { lookupCareLevelFromMappings } from "./ward-care-levels";

function fire(opts: {
  orgId: number;
  eventType: string;
  eventId: string;
  payload: Record<string, unknown>;
  sourceBranchId: number | null;
  /**
   * Optional extra branches to fan out to alongside `sourceBranchId`.
   * Currently used by `emitAdmissionTransferred` for inter-branch
   * transfers so partners pinned to the destination branch also see
   * the event (task-171). Deduplicated and bounds-checked inside
   * `emitEvent`.
   */
  additionalBranchIds?: ReadonlyArray<number | null> | null;
}): void {
  if (!opts.orgId || !Number.isInteger(opts.orgId) || opts.orgId <= 0) {
    return;
  }
  void emitEvent({
    orgId: opts.orgId,
    eventType: opts.eventType,
    eventId: opts.eventId,
    payload: opts.payload,
    sourceBranchId: opts.sourceBranchId,
    additionalBranchIds: opts.additionalBranchIds ?? null,
  }).catch((e) => {
    console.error(`[Webhooks] emit ${opts.eventType} failed:`, (e as Error).message);
  });
}

/**
 * Derive the `additionalBranchIds` fan-out list for an event that can
 * straddle two branches (a primary "source" branch and a secondary
 * branch the same event also lands in). Returns the secondary branch in
 * a single-element array only when it is a valid, positive integer AND
 * genuinely different from the primary branch; otherwise returns `null`
 * so same-branch / single-branch events keep their original behaviour.
 *
 * Centralised so every cross-branch emitter (transfers, ER-to-ward
 * handoffs, transfer-then-discharge) applies identical guards. The
 * `emitEvent` layer additionally dedups subscription rows, and the
 * (subscription_id, event_id) UNIQUE index on `webhook_deliveries`
 * guarantees no double delivery for a sub that matched both branches
 * (task-171).
 */
export function deriveCrossBranchFanOut(
  primaryBranchId: number | null,
  secondaryBranchId: number | null,
): number[] | null {
  if (primaryBranchId === null || secondaryBranchId === null) return null;
  const primary = Number(primaryBranchId);
  const secondary = Number(secondaryBranchId);
  if (!Number.isInteger(secondary) || secondary <= 0) return null;
  if (secondary === primary) return null;
  return [secondary];
}

export function emitPatientCreated(opts: {
  orgId: number;
  patient: {
    id: number;
    uhid?: string | null;
    mrn?: string | null;
    registration_branch_id?: number | null;
    gender?: string | null;
    age_years?: number | null;
    registration_source?: string | null;
    created_at?: string | Date | null;
  };
}): void {
  const p = opts.patient;
  const branch = p.registration_branch_id == null ? null : Number(p.registration_branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "patient.created",
    eventId: `patient.created:${p.id}`,
    sourceBranchId: branch,
    payload: {
      id: p.id,
      uhid: p.uhid ?? null,
      mrn: p.mrn ?? null,
      branchId: branch,
      gender: p.gender ?? null,
      ageYears: p.age_years ?? null,
      registrationSource: p.registration_source ?? null,
      createdAt: p.created_at ? new Date(p.created_at).toISOString() : new Date().toISOString(),
    },
  });
}

export function emitVisitCreated(opts: {
  orgId: number;
  visit: {
    id: number;
    visit_number?: string | null;
    patient_id?: number | null;
    doctor_id?: number | null;
    department_id?: number | null;
    branch_id?: number | null;
    visit_type?: string | null;
    visit_date?: string | Date | null;
  };
}): void {
  const v = opts.visit;
  const branch = v.branch_id == null ? null : Number(v.branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "visit.created",
    eventId: `visit.created:${v.id}`,
    sourceBranchId: branch,
    payload: {
      id: v.id,
      visitNumber: v.visit_number ?? null,
      patientId: v.patient_id ?? null,
      doctorId: v.doctor_id ?? null,
      departmentId: v.department_id ?? null,
      branchId: branch,
      visitType: v.visit_type ?? null,
      visitDate: v.visit_date ? new Date(v.visit_date).toISOString() : new Date().toISOString(),
    },
  });
}

export function emitBillingPaid(opts: {
  orgId: number;
  bill: {
    id: number;
    bill_number?: string | null;
    patient_id?: number | null;
    bill_type?: string | null;
    branch_id?: number | null;
    net_amount?: string | number | null;
    amount_paid?: string | number | null;
    balance_due?: string | number | null;
    payment_status?: string | null;
  };
  paidAt?: string | Date | null;
  paymentMode?: string | null;
}): void {
  const b = opts.bill;
  const branch = b.branch_id == null ? null : Number(b.branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "bill.paid",
    eventId: `bill.paid:${b.id}`,
    sourceBranchId: branch,
    payload: {
      id: b.id,
      billNumber: b.bill_number ?? null,
      patientId: b.patient_id ?? null,
      billType: b.bill_type ?? null,
      branchId: branch,
      netAmount: b.net_amount == null ? null : String(b.net_amount),
      amountPaid: b.amount_paid == null ? null : String(b.amount_paid),
      balanceDue: b.balance_due == null ? null : String(b.balance_due),
      paymentStatus: b.payment_status ?? "paid",
      paymentMode: opts.paymentMode ?? null,
      paidAt: opts.paidAt
        ? new Date(opts.paidAt).toISOString()
        : new Date().toISOString(),
    },
  });
}

export function emitBillingPaymentReceived(opts: {
  orgId: number;
  bill: {
    id: number;
    bill_number?: string | null;
    patient_id?: number | null;
    bill_type?: string | null;
    branch_id?: number | null;
    net_amount?: string | number | null;
  };
  receipt: {
    id: number;
    receipt_number?: string | null;
    payment_mode?: string | null;
    amount?: string | number | null;
    card_last_4?: string | null;
    is_advance_payment?: boolean | null;
    created_at?: string | Date | null;
  };
  amountPaidAfter: string | number;
  balanceDueAfter: string | number;
  paymentStatusAfter: string;
}): void {
  const r = opts.receipt;
  const amount = r.amount == null ? 0 : Number(r.amount);
  if (!Number.isFinite(amount) || amount <= 0) return;
  const b = opts.bill;
  const branch = b.branch_id == null ? null : Number(b.branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "billing.payment_received",
    eventId: `billing.payment_received:${r.id}`,
    sourceBranchId: branch,
    payload: {
      receiptId: r.id,
      receiptNumber: r.receipt_number ?? null,
      billId: b.id,
      billNumber: b.bill_number ?? null,
      patientId: b.patient_id ?? null,
      billType: b.bill_type ?? null,
      branchId: branch,
      paymentMode: r.payment_mode ?? null,
      amount: String(amount),
      cardLast4: r.card_last_4 ?? null,
      isAdvancePayment: r.is_advance_payment ?? false,
      netAmount: b.net_amount == null ? null : String(b.net_amount),
      amountPaid: String(opts.amountPaidAfter),
      balanceDue: String(opts.balanceDueAfter),
      paymentStatus: opts.paymentStatusAfter,
      receivedAt: r.created_at
        ? new Date(r.created_at).toISOString()
        : new Date().toISOString(),
    },
  });
}

export function emitBillingRefunded(opts: {
  orgId: number;
  bill: {
    id: number;
    bill_number?: string | null;
    patient_id?: number | null;
    bill_type?: string | null;
    branch_id?: number | null;
    net_amount?: string | number | null;
  };
  originalReceipt: {
    id: number;
    receipt_number?: string | null;
    payment_mode?: string | null;
    amount?: string | number | null;
    card_last_4?: string | null;
  };
  reversalReceiptNumber?: string | null;
  reason?: string | null;
  cancelledByName?: string | null;
  cancelledByRole?: string | null;
  amountPaidAfter: string | number;
  balanceDueAfter: string | number;
  paymentStatusAfter: string;
  refundedAt?: string | Date | null;
  /**
   * Override the deduplication event id. Defaults to
   * `billing.refunded:${originalReceipt.id}`, which is keyed off the
   * `payment_receipts` id-space. Sources that are NOT payment_receipts
   * rows (e.g. the OT advance cancel/refund flow, which keys off
   * `ot_advance_requests`) must pass a namespaced id so their event ids
   * cannot collide with a real receipt refund that happens to share the
   * same numeric id (task-803).
   */
  eventId?: string;
}): void {
  const r = opts.originalReceipt;
  const amount = r.amount == null ? 0 : Math.abs(Number(r.amount));
  if (!Number.isFinite(amount) || amount <= 0) return;
  const b = opts.bill;
  const branch = b.branch_id == null ? null : Number(b.branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "billing.refunded",
    eventId: opts.eventId ?? `billing.refunded:${r.id}`,
    sourceBranchId: branch,
    payload: {
      originalReceiptId: r.id,
      originalReceiptNumber: r.receipt_number ?? null,
      reversalReceiptNumber: opts.reversalReceiptNumber ?? null,
      billId: b.id,
      billNumber: b.bill_number ?? null,
      patientId: b.patient_id ?? null,
      billType: b.bill_type ?? null,
      branchId: branch,
      paymentMode: r.payment_mode ?? null,
      amount: String(amount),
      cardLast4: r.card_last_4 ?? null,
      netAmount: b.net_amount == null ? null : String(b.net_amount),
      amountPaid: String(opts.amountPaidAfter),
      balanceDue: String(opts.balanceDueAfter),
      paymentStatus: opts.paymentStatusAfter,
      reason: opts.reason ?? null,
      cancelledByName: opts.cancelledByName ?? null,
      cancelledByRole: opts.cancelledByRole ?? null,
      refundedAt: opts.refundedAt
        ? new Date(opts.refundedAt).toISOString()
        : new Date().toISOString(),
    },
  });
}

/**
 * Built-in cancellation categories. Admins may extend this set with their
 * own per-org categories via the cancellation-mappings admin UI; therefore
 * the wire-format type is a plain `string` rather than a closed union.
 * Partner consumers should treat unknown values as `"other"`.
 */
export const BUILTIN_CANCELLATION_CATEGORIES = [
  "duplicate",
  "appointment_cancelled",
  "patient_request",
  "other",
] as const;
export type BuiltinCancellationCategory =
  typeof BUILTIN_CANCELLATION_CATEGORIES[number];
export type CancellationCategory = string;

/**
 * Map a free-text cancellation reason into the controlled vocabulary partners
 * can branch on, using only the built-in keyword list. Operator text is noisy
 * ("dup bill", "Appointment cancelled", blanks) so we use simple keyword
 * checks; if nothing matches we fall back to `"other"` rather than guessing.
 *
 * Production code should prefer {@link resolveCancellationCategory}, which
 * additionally consults the per-org admin-defined phrase mapping table
 * before falling back to this categoriser.
 */
export function categoriseCancellationReason(
  reason?: string | null,
): BuiltinCancellationCategory {
  const text = (reason ?? "").toLowerCase().trim();
  if (!text) return "other";
  if (/\bdup(licate|e)?\b/.test(text)) return "duplicate";
  if (text.includes("appointment cancel")) return "appointment_cancelled";
  if (
    text.includes("patient request") ||
    text.includes("patient requested") ||
    text.includes("patient asked") ||
    text.includes("at patient") // e.g. "at patient's request"
  ) {
    return "patient_request";
  }
  return "other";
}

/**
 * Resolve a cancellation reason to a category, consulting the per-org
 * admin-defined phrase mapping table first and falling back to the built-in
 * keyword categoriser when nothing matches. Mapping lookups are cached
 * in-memory and invalidated on admin mutations, so changes take effect on
 * the next emit without a deploy.
 */
export async function resolveCancellationCategory(
  orgId: number,
  reason?: string | null,
): Promise<CancellationCategory> {
  try {
    const mapped = await lookupCancellationCategoryFromMappings(orgId, reason);
    if (mapped) return mapped;
  } catch (e) {
    // Mapping lookup failures must never block webhook emission. Fall
    // through to the built-in categoriser and log for triage.
    console.error(
      "[domain-events] cancellation mapping lookup failed:",
      (e as Error).message,
    );
  }
  return categoriseCancellationReason(reason);
}

export function emitBillingCancelled(opts: {
  orgId: number;
  bill: {
    id: number;
    bill_number?: string | null;
    patient_id?: number | null;
    bill_type?: string | null;
    branch_id?: number | null;
    net_amount?: string | number | null;
    amount_paid?: string | number | null;
    balance_due?: string | number | null;
    payment_status?: string | null;
  };
  reason?: string | null;
  cancelledBy?: number | null;
  cancelledByName?: string | null;
  cancelledByRole?: string | null;
  cancellationCategory?: CancellationCategory | null;
  cancelledAt?: string | Date | null;
  wasAlreadyCancelled?: boolean;
  /**
   * Override the deduplication event id. Defaults to
   * `billing.cancelled:${bill.id}`, which is keyed off the `patient_bills`
   * id-space. Sources that are NOT patient_bills rows (e.g. the OT advance
   * cancel flow, which keys off `ot_advance_requests`) must pass a
   * namespaced id so their event ids cannot collide with a real bill
   * cancellation that happens to share the same numeric id (task-803).
   */
  eventId?: string;
}): void {
  if (opts.wasAlreadyCancelled) return;
  const b = opts.bill;
  const branch = b.branch_id == null ? null : Number(b.branch_id);
  // Categorisation may consult the per-org admin-defined phrase mapping
  // table (async DB lookup, in-memory cached). Resolve it before the
  // fan-out so the wire payload always carries the final category. The
  // overall emit remains fire-and-forget — callers do not await us.
  void (async () => {
    const category =
      opts.cancellationCategory ??
      (await resolveCancellationCategory(opts.orgId, opts.reason));
    fire({
      orgId: opts.orgId,
      eventType: "billing.cancelled",
      eventId: opts.eventId ?? `billing.cancelled:${b.id}`,
      sourceBranchId: branch,
      payload: {
        id: b.id,
        billNumber: b.bill_number ?? null,
        patientId: b.patient_id ?? null,
        billType: b.bill_type ?? null,
        branchId: branch,
        netAmount: b.net_amount == null ? null : String(b.net_amount),
        amountPaid: b.amount_paid == null ? null : String(b.amount_paid),
        balanceDue: b.balance_due == null ? null : String(b.balance_due),
        paymentStatus: b.payment_status ?? null,
        reason: opts.reason ?? null,
        cancellationCategory: category,
        cancelledBy: opts.cancelledBy ?? null,
        cancelledByName: opts.cancelledByName ?? null,
        cancelledByRole: opts.cancelledByRole ?? null,
        cancelledAt: opts.cancelledAt
          ? new Date(opts.cancelledAt).toISOString()
          : new Date().toISOString(),
      },
    });
  })().catch((e) => {
    console.error(
      "[domain-events] emitBillingCancelled failed:",
      (e as Error).message,
    );
  });
}

export function emitVisitCancelled(opts: {
  orgId: number;
  visit: {
    id: number;
    visit_number?: string | null;
    patient_id?: number | null;
    doctor_id?: number | null;
    department_id?: number | null;
    branch_id?: number | null;
    visit_type?: string | null;
    visit_date?: string | Date | null;
  };
  cancelledAt?: string | Date | null;
  reason?: string | null;
}): void {
  const v = opts.visit;
  const branch = v.branch_id == null ? null : Number(v.branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "visit.cancelled",
    eventId: `visit.cancelled:${v.id}`,
    sourceBranchId: branch,
    payload: {
      id: v.id,
      visitNumber: v.visit_number ?? null,
      patientId: v.patient_id ?? null,
      doctorId: v.doctor_id ?? null,
      departmentId: v.department_id ?? null,
      branchId: branch,
      visitType: v.visit_type ?? null,
      visitDate: v.visit_date ? new Date(v.visit_date).toISOString() : null,
      cancelledAt: opts.cancelledAt
        ? new Date(opts.cancelledAt).toISOString()
        : new Date().toISOString(),
      reason: opts.reason ?? null,
    },
  });
}

export function emitLabResultFinalised(opts: {
  orgId: number;
  report: {
    id: number;
    patient_id?: number | null;
    doctor_id?: number | null;
    test_name?: string | null;
    test_category?: string | null;
    branch_id?: number | null;
    completed_at?: string | Date | null;
  };
}): void {
  const r = opts.report;
  const branch = r.branch_id == null ? null : Number(r.branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "lab.result.finalised",
    eventId: `lab.result.finalised:${r.id}`,
    sourceBranchId: branch,
    payload: {
      id: r.id,
      patientId: r.patient_id ?? null,
      doctorId: r.doctor_id ?? null,
      testName: r.test_name ?? null,
      testCategory: r.test_category ?? null,
      branchId: branch,
      finalisedAt: r.completed_at
        ? new Date(r.completed_at).toISOString()
        : new Date().toISOString(),
    },
  });
}

export function emitRadiologyResultFinalised(opts: {
  orgId: number;
  report: {
    id: number;
    order_id?: number | null;
    patient_id?: number | null;
    modality?: string | null;
    branch_id?: number | null;
    is_critical?: boolean | null;
    finalized_at?: string | Date | null;
  };
}): void {
  const r = opts.report;
  const branch = r.branch_id == null ? null : Number(r.branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "radiology.result.finalised",
    eventId: `radiology.result.finalised:${r.id}`,
    sourceBranchId: branch,
    payload: {
      id: r.id,
      orderId: r.order_id ?? null,
      patientId: r.patient_id ?? null,
      modality: r.modality ?? null,
      branchId: branch,
      isCritical: r.is_critical ?? false,
      finalisedAt: r.finalized_at
        ? new Date(r.finalized_at).toISOString()
        : new Date().toISOString(),
    },
  });
}

export function emitAdmissionCreated(opts: {
  orgId: number;
  admission: {
    id: number;
    patient_id?: number | null;
    doctor_id?: number | null;
    case_id?: number | null;
    bed_id?: number | null;
    branch_id?: number | null;
    admission_date?: string | Date | null;
  };
  /**
   * Branch the patient came FROM when the admission originates in a
   * different branch than the one the bed is in — e.g. an ER-to-ward
   * handoff where the patient was registered/seen in Branch A's casualty
   * but admitted into Branch B's ward. When set and different from the
   * admission branch, the event also fans out to partners pinned to the
   * origin branch so they see the patient leave their care (task-171
   * dual fan-out). Omit / pass `null` for same-branch admissions — the
   * event then keeps its original single-branch fan-out.
   */
  originBranchId?: number | null;
  /**
   * Ward name of the admitting bed. Used to derive `careLevel` on the
   * emitted payload via {@link deriveCareLevel}, consistent with the
   * `oldCareLevel` / `newCareLevel` fields on `admission.transferred`.
   * Pass `null` for bed-less admissions or when the ward name cannot be
   * resolved — the payload will then carry `careLevel: null`.
   */
  wardName?: string | null;
}): void {
  const a = opts.admission;
  const branch = a.branch_id == null ? null : Number(a.branch_id);
  const originBranch =
    opts.originBranchId == null ? null : Number(opts.originBranchId);
  fire({
    orgId: opts.orgId,
    eventType: "admission.created",
    eventId: `admission.created:${a.id}`,
    sourceBranchId: branch,
    additionalBranchIds: deriveCrossBranchFanOut(branch, originBranch),
    payload: {
      id: a.id,
      patientId: a.patient_id ?? null,
      doctorId: a.doctor_id ?? null,
      caseId: a.case_id ?? null,
      bedId: a.bed_id ?? null,
      branchId: branch,
      careLevel: deriveCareLevel(opts.wardName),
      admittedAt: a.admission_date
        ? new Date(a.admission_date).toISOString()
        : new Date().toISOString(),
    },
  });
}

export function emitAdmissionDischarged(opts: {
  orgId: number;
  admission: {
    id: number;
    patient_id?: number | null;
    doctor_id?: number | null;
    case_id?: number | null;
    bed_id?: number | null;
    branch_id?: number | null;
    admission_date?: string | Date | null;
    discharge_date?: string | Date | null;
  };
  /**
   * Branch the patient was originally admitted to, when it differs from
   * the branch they are being discharged from — e.g. the patient was
   * transferred across branch boundaries during the stay (Branch A →
   * Branch B) and is now discharged from Branch B. Passing the original
   * admitting branch here fans the discharge out to partners pinned to
   * that branch too, so they can close out the episode they originally
   * saw (task-171 dual fan-out). Omit / pass `null` when the patient was
   * admitted and discharged from the same branch — the event then keeps
   * its original single-branch fan-out.
   */
  admittingBranchId?: number | null;
  /**
   * Ward name of the bed the patient occupied at discharge time. Used to
   * derive `careLevel` on the emitted payload via {@link deriveCareLevel},
   * consistent with the care-level fields on `admission.transferred`. Pass
   * `null` for bed-less admissions or when the ward name cannot be resolved
   * — the payload will then carry `careLevel: null`.
   */
  wardName?: string | null;
}): void {
  const a = opts.admission;
  const branch = a.branch_id == null ? null : Number(a.branch_id);
  const admittingBranch =
    opts.admittingBranchId == null ? null : Number(opts.admittingBranchId);
  fire({
    orgId: opts.orgId,
    eventType: "admission.discharged",
    eventId: `admission.discharged:${a.id}`,
    sourceBranchId: branch,
    additionalBranchIds: deriveCrossBranchFanOut(branch, admittingBranch),
    payload: {
      id: a.id,
      patientId: a.patient_id ?? null,
      doctorId: a.doctor_id ?? null,
      caseId: a.case_id ?? null,
      bedId: a.bed_id ?? null,
      branchId: branch,
      careLevel: deriveCareLevel(opts.wardName),
      admittedAt: a.admission_date
        ? new Date(a.admission_date).toISOString()
        : null,
      dischargedAt: a.discharge_date
        ? new Date(a.discharge_date).toISOString()
        : new Date().toISOString(),
    },
  });
}

/**
 * Care-level vocabulary surfaced on `admission.transferred` payloads as
 * `oldCareLevel` / `newCareLevel`. Derived from the bed's ward name with
 * the keyword heuristics in {@link deriveCareLevel} so partners that only
 * care about acuity changes (e.g. ICU step-up / step-down) can filter
 * without diffing bed metadata themselves.
 *
 * Intentionally a small, stable set focused on acuity tiers — not a full
 * ward-type catalogue. New tiers may be added in future releases but
 * existing values will not be renamed or removed. Treat unknown values as
 * `"general"`. Unknown / bed-less wards emit `null`.
 */
export const CARE_LEVELS = [
  "icu",
  "hdu",
  "recovery",
  "emergency",
  "general",
] as const;
export type CareLevel = typeof CARE_LEVELS[number];

/**
 * Map a free-text ward name to a care-level tier using simple keyword
 * matching. Wards are seeded by org admins with names like
 * "Cardiac ICU", "Medical ICU", "Post-Op Recovery", "General Ward A" —
 * there is no formal ward-type column to lean on, so we keyword-match
 * the name. Returns `null` when the ward name is missing/empty so that
 * bed-less admissions don't masquerade as `"general"`.
 *
 * The short abbreviations (`icu`, `hdu`) are matched on word boundaries
 * so that an oddly-named ward like "Strategic Wing" doesn't get tagged
 * as ICU just because the substring is present. Phrase matches
 * ("intensive care", "high dependency", "post-op", "casualty") are
 * inherently safer and use plain substring matching.
 *
 * NICU / PICU map to `"icu"` — they are intensive-care units with the
 * same acuity tier; the demographic distinction is not surfaced.
 */
const ICU_WORD = /\b(?:n|p)?icu\b/;
const HDU_WORD = /\bhdu\b/;
export function deriveCareLevel(wardName?: string | null): CareLevel | null {
  const text = (wardName ?? "").toLowerCase().trim();
  if (!text) return null;
  if (ICU_WORD.test(text) || text.includes("intensive care")) return "icu";
  if (HDU_WORD.test(text) || text.includes("high dependency")) return "hdu";
  if (
    text.includes("recovery") ||
    text.includes("post-op") ||
    text.includes("post op") ||
    text.includes("postop")
  ) {
    return "recovery";
  }
  if (text.includes("emergency") || text.includes("casualty")) return "emergency";
  return "general";
}

/**
 * Resolve a ward name to a care level, consulting the per-org admin-defined
 * ward-name → care-level mapping table first and falling back to the
 * built-in keyword categoriser ({@link deriveCareLevel}) when nothing
 * matches. Mapping lookups are cached in-memory and invalidated on admin
 * mutations, so changes take effect on the next emit without a deploy.
 *
 * Returns the same wire-format as {@link deriveCareLevel}: the resolved
 * care-level slug, or `null` when the ward name is missing/empty (a
 * bed-less side of a transfer). An empty ward name short-circuits to
 * `null` before any DB lookup so bed-less admissions never masquerade as a
 * mapped/`general` tier.
 */
export async function resolveCareLevel(
  orgId: number,
  wardName?: string | null,
): Promise<CareLevel | string | null> {
  const text = (wardName ?? "").trim();
  if (!text) return null;
  try {
    const mapped = await lookupCareLevelFromMappings(orgId, wardName);
    if (mapped) return mapped;
  } catch (e) {
    // Mapping lookup failures must never block webhook emission. Fall
    // through to the built-in categoriser and log for triage.
    console.error(
      "[domain-events] care-level mapping lookup failed:",
      (e as Error).message,
    );
  }
  return deriveCareLevel(wardName);
}

export function emitAdmissionTransferred(opts: {
  orgId: number;
  admission: {
    id: number;
    patient_id?: number | null;
    doctor_id?: number | null;
    case_id?: number | null;
    admission_date?: string | Date | null;
  };
  oldBedId: number | null;
  newBedId: number | null;
  oldBranchId: number | null;
  newBranchId: number | null;
  /**
   * Ward name of the OLD bed (pre-transfer). Used to derive
   * `oldCareLevel` on the emitted payload. Pass `null` for bed-less
   * admissions or when the ward name cannot be resolved — the payload
   * will then carry `oldCareLevel: null`.
   */
  oldWardName?: string | null;
  /**
   * Ward name of the NEW bed (post-transfer). Used to derive
   * `newCareLevel` on the emitted payload. Pass `null` when the new
   * bed is being cleared or the ward name cannot be resolved — the
   * payload will then carry `newCareLevel: null`.
   */
  newWardName?: string | null;
  transferredAt?: string | Date | null;
}): void {
  const a = opts.admission;
  const oldBranch = opts.oldBranchId == null ? null : Number(opts.oldBranchId);
  const newBranch = opts.newBranchId == null ? null : Number(opts.newBranchId);
  const oldBed = opts.oldBedId == null ? null : Number(opts.oldBedId);
  const newBed = opts.newBedId == null ? null : Number(opts.newBedId);
  const transferredAt = opts.transferredAt
    ? new Date(opts.transferredAt).toISOString()
    : new Date().toISOString();
  // Inter-branch transfer (Branch A → Branch B): also fan out to
  // partners pinned to the destination branch so they see the
  // incoming patient without needing an org-wide subscription
  // (task-171). Only set when both branches are non-null AND
  // different — same-branch bed swaps and bed-clearing transfers
  // (newBranchId == null) keep the original single-branch fan-out.
  const additionalBranchIds = deriveCrossBranchFanOut(oldBranch, newBranch);
  // Care-level resolution consults the per-org admin-defined ward-name →
  // care-level mapping table (async DB lookup, in-memory cached) before
  // the built-in keyword fallback. Resolve both sides before the fan-out
  // so the wire payload always carries the final levels. The overall emit
  // remains fire-and-forget — callers do not await us.
  void (async () => {
    const [oldCareLevel, newCareLevel] = await Promise.all([
      resolveCareLevel(opts.orgId, opts.oldWardName),
      resolveCareLevel(opts.orgId, opts.newWardName),
    ]);
    fire({
      orgId: opts.orgId,
      eventType: "admission.transferred",
      eventId: `admission.transferred:${a.id}:${transferredAt}`,
      sourceBranchId: oldBranch,
      additionalBranchIds,
      payload: {
        id: a.id,
        patientId: a.patient_id ?? null,
        doctorId: a.doctor_id ?? null,
        caseId: a.case_id ?? null,
        oldBedId: oldBed,
        newBedId: newBed,
        oldBranchId: oldBranch,
        newBranchId: newBranch,
        oldCareLevel,
        newCareLevel,
        careLevelChanged: oldCareLevel !== newCareLevel,
        admittedAt: a.admission_date
          ? new Date(a.admission_date).toISOString()
          : null,
        transferredAt,
      },
    });
  })().catch((e) => {
    console.error(
      "[domain-events] emitAdmissionTransferred failed:",
      (e as Error).message,
    );
  });
}

/**
 * IPD advance deposits create payment receipts with `bill_id = NULL` because
 * the money is collected before any patient bill exists. The bill-centric
 * `billing.payment_received` / `billing.refunded` helpers therefore can't
 * model them. This dedicated event lets connected billing/accounting
 * systems book the inflow against the admission (or bed-blocking request)
 * and later correlate it with the final patient bill produced at
 * discharge — both share the same `admissionId`.
 *
 * Skipped silently when `amount` is zero, negative, or non-numeric so
 * accidental no-op writes don't fan out. `eventId` keys on `depositId`
 * for at-most-once delivery semantics.
 */
export function emitAdvanceDepositReceived(opts: {
  orgId: number;
  deposit: {
    id: number;
    deposit_number?: string | null;
    deposit_type?: string | null;
    patient_id?: number | null;
    admission_id?: number | null;
    bed_blocking_id?: number | null;
    amount?: string | number | null;
    payment_mode?: string | null;
    payment_reference?: string | null;
    created_at?: string | Date | null;
  };
  receipt?: {
    id?: number | null;
    receipt_number?: string | null;
  } | null;
  branchId?: number | null;
  /**
   * Running deposit-ledger balance after the entry was applied. Optional
   * — only available for admission/top-up deposits where a ledger row is
   * written; pre-admission (bed-blocking) deposits don't yet have an
   * admission and pass `null`.
   */
  depositBalanceAfter?: string | number | null;
}): void {
  const d = opts.deposit;
  const amount = d.amount == null ? 0 : Number(d.amount);
  if (!Number.isFinite(amount) || amount <= 0) return;
  const branch = opts.branchId == null ? null : Number(opts.branchId);
  fire({
    orgId: opts.orgId,
    eventType: "ipd.advance_deposit.received",
    eventId: `ipd.advance_deposit.received:${d.id}`,
    sourceBranchId: branch,
    payload: {
      depositId: d.id,
      depositNumber: d.deposit_number ?? null,
      depositType: d.deposit_type ?? null,
      patientId: d.patient_id ?? null,
      admissionId: d.admission_id ?? null,
      bedBlockingId: d.bed_blocking_id ?? null,
      branchId: branch,
      amount: String(amount),
      paymentMode: d.payment_mode ?? null,
      paymentReference: d.payment_reference ?? null,
      receiptId: opts.receipt?.id ?? null,
      receiptNumber: opts.receipt?.receipt_number ?? null,
      depositBalanceAfter:
        opts.depositBalanceAfter == null ? null : String(opts.depositBalanceAfter),
      receivedAt: d.created_at
        ? new Date(d.created_at).toISOString()
        : new Date().toISOString(),
    },
  });
}

/**
 * Companion to {@link emitAdvanceDepositReceived}: emits when an IPD
 * advance deposit is *applied* against the patient's final bill at
 * discharge. Fires from `POST /ipd/discharge-billing/clearance` after
 * the `adjustment` entry is written to `ipd_deposit_ledger` — the
 * moment the accumulated deposit balance is netted against the running
 * bill total. Whereas `ipd.advance_deposit.received` tells partners
 * money came in, this tells them the money was consumed by the bill so
 * they can close the loop without polling the deposit ledger.
 *
 * Skipped silently when `amountApplied` is zero, negative, or
 * non-numeric — at discharge this means there were no running-bill
 * charges to apply the deposit against, so no ledger adjustment of
 * substance occurred. `eventId` keys on `admissionId` for at-most-once
 * delivery semantics (clearance is processed once per admission).
 *
 * `residualDepositBalance` is the deposit left over after the bill is
 * settled (`max(0, depositBalance - runningBillTotal)`); when positive
 * it is the amount that becomes refundable to the patient.
 */
export function emitAdvanceDepositApplied(opts: {
  orgId: number;
  admissionId: number;
  patientId?: number | null;
  branchId?: number | null;
  amountApplied: string | number;
  runningBillTotal: string | number;
  residualDepositBalance: string | number;
  dischargedAt?: string | Date | null;
}): void {
  const amount = opts.amountApplied == null ? 0 : Number(opts.amountApplied);
  if (!Number.isFinite(amount) || amount <= 0) return;
  const branch = opts.branchId == null ? null : Number(opts.branchId);
  fire({
    orgId: opts.orgId,
    eventType: "ipd.advance_deposit.applied",
    eventId: `ipd.advance_deposit.applied:${opts.admissionId}`,
    sourceBranchId: branch,
    payload: {
      admissionId: opts.admissionId,
      patientId: opts.patientId ?? null,
      branchId: branch,
      amountApplied: String(amount),
      runningBillTotal: String(Number(opts.runningBillTotal) || 0),
      residualDepositBalance: String(Number(opts.residualDepositBalance) || 0),
      appliedAt: opts.dischargedAt
        ? new Date(opts.dischargedAt).toISOString()
        : new Date().toISOString(),
    },
  });
}

/**
 * Companion to {@link emitAdvanceDepositReceived}: emits when an IPD
 * deposit refund moves to `processed`, i.e. when the money actually
 * leaves and a `refund` entry is written to `ipd_deposit_ledger`.
 * Earlier lifecycle states (`requested`, `approved`) and the post-
 * processing `collected` / `unclaimed` transitions don't change the
 * deposit balance and so don't emit.
 *
 * Skipped when the refund amount is zero, null, or non-numeric.
 * Negative inputs are normalised via {@link Math.abs} so the wire
 * payload always carries a positive `amount` — mirroring the
 * `billing.refunded` convention. `eventId` keys on the refund row id
 * so retries on the `process` action can't double-fire.
 */
export function emitAdvanceDepositRefunded(opts: {
  orgId: number;
  refund: {
    id: number;
    admission_id?: number | null;
    patient_id?: number | null;
    refund_amount?: string | number | null;
    refund_mode?: string | null;
    refund_reference?: string | null;
    reason?: string | null;
    processed_by?: number | null;
    processed_at?: string | Date | null;
  };
  branchId?: number | null;
  /**
   * Running deposit-ledger balance after the refund entry was applied.
   * Floored at zero by the caller to mirror the ledger row.
   */
  depositBalanceAfter?: string | number | null;
}): void {
  const r = opts.refund;
  const amount = r.refund_amount == null ? 0 : Math.abs(Number(r.refund_amount));
  if (!Number.isFinite(amount) || amount <= 0) return;
  const branch = opts.branchId == null ? null : Number(opts.branchId);
  fire({
    orgId: opts.orgId,
    eventType: "ipd.advance_deposit.refunded",
    eventId: `ipd.advance_deposit.refunded:${r.id}`,
    sourceBranchId: branch,
    payload: {
      refundId: r.id,
      admissionId: r.admission_id ?? null,
      patientId: r.patient_id ?? null,
      branchId: branch,
      amount: String(amount),
      refundMode: r.refund_mode ?? null,
      refundReference: r.refund_reference ?? null,
      reason: r.reason ?? null,
      processedBy: r.processed_by ?? null,
      depositBalanceAfter:
        opts.depositBalanceAfter == null ? null : String(opts.depositBalanceAfter),
      refundedAt: r.processed_at
        ? new Date(r.processed_at).toISOString()
        : new Date().toISOString(),
    },
  });
}

export function emitBillingPosted(opts: {
  orgId: number;
  bill: {
    id: number;
    bill_number?: string | null;
    patient_id?: number | null;
    bill_type?: string | null;
    branch_id?: number | null;
    net_amount?: string | number | null;
    amount_paid?: string | number | null;
    balance_due?: string | number | null;
    payment_status?: string | null;
    is_draft?: boolean | null;
    created_at?: string | Date | null;
  };
}): void {
  const b = opts.bill;
  if (b.is_draft) return;
  const branch = b.branch_id == null ? null : Number(b.branch_id);
  fire({
    orgId: opts.orgId,
    eventType: "bill.created",
    eventId: `bill.created:${b.id}`,
    sourceBranchId: branch,
    payload: {
      id: b.id,
      billNumber: b.bill_number ?? null,
      patientId: b.patient_id ?? null,
      billType: b.bill_type ?? null,
      branchId: branch,
      netAmount: b.net_amount == null ? null : String(b.net_amount),
      amountPaid: b.amount_paid == null ? null : String(b.amount_paid),
      balanceDue: b.balance_due == null ? null : String(b.balance_due),
      paymentStatus: b.payment_status ?? null,
      postedAt: b.created_at ? new Date(b.created_at).toISOString() : new Date().toISOString(),
    },
  });
}
