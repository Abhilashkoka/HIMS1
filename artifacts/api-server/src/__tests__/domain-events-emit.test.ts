import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../services/public-api/webhooks", () => ({
  emitEvent: vi.fn(async () => ({ subscriptions: 0, eventId: "x" })),
}));

// `emitBillingCancelled` consults the per-org admin-defined phrase mapping
// table (async DB lookup) before the built-in keyword categoriser. These
// tests exercise the built-in fallback and the explicit-override path, so
// stub the lookup to "no mapping" to keep them deterministic and DB-free.
vi.mock("../services/public-api/cancellation-categories", () => ({
  lookupCancellationCategoryFromMappings: vi.fn(async () => null),
}));

// `emitAdmissionTransferred` consults the per-org admin-defined ward-name →
// care-level mapping table (async DB lookup) before the built-in keyword
// matcher. Default the mock to "no mapping" so the built-in fallback tests
// stay deterministic and DB-free; individual tests override it to assert the
// per-org override path.
vi.mock("../services/public-api/ward-care-levels", () => ({
  lookupCareLevelFromMappings: vi.fn(async () => null),
}));

import { emitEvent } from "../services/public-api/webhooks";
import { lookupCareLevelFromMappings } from "../services/public-api/ward-care-levels";
const emitMock = emitEvent as unknown as ReturnType<typeof vi.fn>;
const careLevelLookupMock =
  lookupCareLevelFromMappings as unknown as ReturnType<typeof vi.fn>;

// `emitBillingCancelled` / `emitAdmissionTransferred` run an async IIFE
// before calling `emitEvent`, because category / care-level resolution may
// consult the per-org mapping table. Helper: yield enough microtasks for
// that IIFE to settle before assertions.
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

import {
  emitPatientCreated,
  emitVisitCreated,
  emitBillingPosted,
  emitBillingPaid,
  emitBillingPaymentReceived,
  emitBillingRefunded,
  emitBillingCancelled,
  categoriseCancellationReason,
  emitVisitCancelled,
  emitLabResultFinalised,
  emitRadiologyResultFinalised,
  emitAdmissionCreated,
  emitAdmissionDischarged,
  emitAdmissionTransferred,
  deriveCareLevel,
  emitAdvanceDepositReceived,
  emitAdvanceDepositRefunded,
} from "../services/public-api/domain-events";

describe("domain-event emits", () => {
  beforeEach(() => {
    emitMock.mockClear();
  });

  it("emits patient.created with stable eventId, branch, and no PII", async () => {
    emitPatientCreated({
      orgId: 7,
      patient: {
        id: 42,
        uhid: "HH/2026/MAIN/0000042",
        mrn: "MRN-XYZ",
        registration_branch_id: 3,
        gender: "M",
        age_years: 30,
        registration_source: "walk_in",
        // PII fields that must NOT appear in payload
        // (caller may pass them or not — helper only picks high-level fields)
      } as any,
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.orgId).toBe(7);
    expect(arg.eventType).toBe("patient.created");
    expect(arg.eventId).toBe("patient.created:42");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 42,
      uhid: "HH/2026/MAIN/0000042",
      mrn: "MRN-XYZ",
      branchId: 3,
      gender: "M",
      ageYears: 30,
    });
    // PII must not leak
    expect(JSON.stringify(arg.payload)).not.toMatch(/aadhaar/i);
    expect(JSON.stringify(arg.payload)).not.toMatch(/phone/i);
    expect(JSON.stringify(arg.payload)).not.toMatch(/address/i);
    expect(JSON.stringify(arg.payload)).not.toMatch(/email/i);
  });

  it("emits visit.created with stable eventId and source branch", async () => {
    emitVisitCreated({
      orgId: 7,
      visit: {
        id: 99,
        visit_number: "OPD/2026/MAIN/0000099",
        patient_id: 42,
        doctor_id: 5,
        department_id: 2,
        branch_id: 3,
        visit_type: "new",
        visit_date: new Date("2026-04-23T10:00:00Z"),
      },
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("visit.created");
    expect(arg.eventId).toBe("visit.created:99");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 99,
      visitNumber: "OPD/2026/MAIN/0000099",
      patientId: 42,
      doctorId: 5,
      branchId: 3,
      visitType: "new",
    });
  });

  it("emits bill.created for finalised bills only (skips drafts)", async () => {
    emitBillingPosted({
      orgId: 7,
      bill: {
        id: 555,
        bill_number: "BILL/26/0001",
        patient_id: 42,
        bill_type: "OPD_consultation",
        branch_id: 3,
        net_amount: "500.00",
        amount_paid: "0",
        balance_due: "500.00",
        payment_status: "pending",
        is_draft: false,
      },
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("bill.created");
    expect(arg.eventId).toBe("bill.created:555");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 555,
      billNumber: "BILL/26/0001",
      patientId: 42,
      billType: "OPD_consultation",
      branchId: 3,
      netAmount: "500.00",
      paymentStatus: "pending",
    });

    emitMock.mockClear();
    emitBillingPosted({
      orgId: 7,
      bill: {
        id: 556,
        bill_number: "BILL/26/0002",
        patient_id: 42,
        bill_type: "OPD_consultation",
        branch_id: 3,
        net_amount: "500.00",
        is_draft: true,
        payment_status: "draft",
      },
    });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it("uses the same eventId for repeat emits (idempotency at source)", async () => {
    emitPatientCreated({
      orgId: 7,
      patient: { id: 42, registration_branch_id: 3 } as any,
    });
    emitPatientCreated({
      orgId: 7,
      patient: { id: 42, registration_branch_id: 3 } as any,
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0]![0]!.eventId).toBe("patient.created:42");
    expect(emitMock.mock.calls[1]![0]!.eventId).toBe("patient.created:42");
  });

  it("skips emit when orgId is missing/invalid (defensive)", async () => {
    emitPatientCreated({
      orgId: 0,
      patient: { id: 42, registration_branch_id: 3 } as any,
    });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it("emits bill.paid with stable eventId, branch, payment mode, and no PII", async () => {
    emitBillingPaid({
      orgId: 7,
      bill: {
        id: 555,
        bill_number: "BILL/26/0001",
        patient_id: 42,
        bill_type: "OPD_consultation",
        branch_id: 3,
        net_amount: "500.00",
        amount_paid: "500.00",
        balance_due: "0",
        payment_status: "paid",
      },
      paymentMode: "upi",
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("bill.paid");
    expect(arg.eventId).toBe("bill.paid:555");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 555,
      billNumber: "BILL/26/0001",
      patientId: 42,
      branchId: 3,
      netAmount: "500.00",
      amountPaid: "500.00",
      balanceDue: "0",
      paymentStatus: "paid",
      paymentMode: "upi",
    });
    expect(typeof arg.payload.paidAt).toBe("string");
    // PII must not leak
    expect(JSON.stringify(arg.payload)).not.toMatch(/aadhaar|phone|address|email/i);
  });

  it("emits billing.payment_received per receipt with running balance and no PII", async () => {
    emitBillingPaymentReceived({
      orgId: 7,
      bill: {
        id: 555,
        bill_number: "BILL/26/0001",
        patient_id: 42,
        bill_type: "OPD_consultation",
        branch_id: 3,
        net_amount: "500.00",
      },
      receipt: {
        id: 9912,
        receipt_number: "RCP-9912",
        payment_mode: "card",
        amount: "200.00",
        card_last_4: "4242",
        is_advance_payment: false,
        created_at: new Date("2026-04-23T11:01:12Z"),
      },
      amountPaidAfter: "200.00",
      balanceDueAfter: "300.00",
      paymentStatusAfter: "partial",
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("billing.payment_received");
    expect(arg.eventId).toBe("billing.payment_received:9912");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      receiptId: 9912,
      receiptNumber: "RCP-9912",
      billId: 555,
      billNumber: "BILL/26/0001",
      patientId: 42,
      branchId: 3,
      paymentMode: "card",
      amount: "200",
      cardLast4: "4242",
      isAdvancePayment: false,
      netAmount: "500.00",
      amountPaid: "200.00",
      balanceDue: "300.00",
      paymentStatus: "partial",
      receivedAt: "2026-04-23T11:01:12.000Z",
    });
    // Strict PII guards: no patient name, no full PAN, no contact info
    expect(JSON.stringify(arg.payload)).not.toMatch(
      /aadhaar|phone|address|email|first_?name|last_?name|patientName|cardNumber|pan/i,
    );
  });

  it("skips billing.payment_received when amount is zero or negative", async () => {
    emitBillingPaymentReceived({
      orgId: 7,
      bill: { id: 555, branch_id: 3 } as any,
      receipt: { id: 1, amount: "0" } as any,
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
    });
    emitBillingPaymentReceived({
      orgId: 7,
      bill: { id: 555, branch_id: 3 } as any,
      receipt: { id: 2, amount: -10 } as any,
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
    });
    emitBillingPaymentReceived({
      orgId: 7,
      bill: { id: 555, branch_id: 3 } as any,
      receipt: { id: 3, amount: null } as any,
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
    });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it("uses receipt id as billing.payment_received eventId for idempotency", async () => {
    const opts = {
      orgId: 7,
      bill: { id: 555, branch_id: 3, net_amount: "500.00" } as any,
      receipt: { id: 9912, amount: "200.00", payment_mode: "cash" } as any,
      amountPaidAfter: "200.00",
      balanceDueAfter: "300.00",
      paymentStatusAfter: "partial",
    };
    emitBillingPaymentReceived(opts);
    emitBillingPaymentReceived(opts);
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0]![0]!.eventId).toBe("billing.payment_received:9912");
    expect(emitMock.mock.calls[1]![0]!.eventId).toBe("billing.payment_received:9912");
  });

  it("emits billing.refunded with absolute amount, reason, and post-refund balance", async () => {
    emitBillingRefunded({
      orgId: 7,
      bill: {
        id: 555,
        bill_number: "BILL/26/0001",
        patient_id: 42,
        bill_type: "OPD_consultation",
        branch_id: 3,
        net_amount: "500.00",
      },
      originalReceipt: {
        id: 9912,
        receipt_number: "RCP-9912",
        payment_mode: "card",
        amount: "200.00",
        card_last_4: "4242",
      },
      reversalReceiptNumber: "RCP-9920",
      reason: "Card chargeback",
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
      refundedAt: new Date("2026-04-23T15:22:00Z"),
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("billing.refunded");
    expect(arg.eventId).toBe("billing.refunded:9912");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      originalReceiptId: 9912,
      originalReceiptNumber: "RCP-9912",
      reversalReceiptNumber: "RCP-9920",
      billId: 555,
      patientId: 42,
      branchId: 3,
      paymentMode: "card",
      amount: "200",
      cardLast4: "4242",
      amountPaid: "0",
      balanceDue: "500.00",
      paymentStatus: "pending",
      reason: "Card chargeback",
      refundedAt: "2026-04-23T15:22:00.000Z",
    });
    expect(JSON.stringify(arg.payload)).not.toMatch(
      /aadhaar|phone|address|email|patientName|cardNumber|pan/i,
    );
  });

  it("emits billing.refunded with resolved canceller name and role", async () => {
    emitBillingRefunded({
      orgId: 7,
      bill: { id: 555, branch_id: 3, net_amount: "500.00" } as any,
      originalReceipt: { id: 9912, amount: "200.00", payment_mode: "cash" } as any,
      reason: "Card chargeback",
      cancelledByName: "Dr Asha Rao",
      cancelledByRole: "billing_manager",
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("billing.refunded");
    expect(arg.payload.cancelledByName).toBe("Dr Asha Rao");
    expect(arg.payload.cancelledByRole).toBe("billing_manager");
    // PII guard: only the canceller's staff name should appear.
    expect(JSON.stringify(arg.payload)).not.toMatch(
      /aadhaar|phone|address|email|patientName/i,
    );
  });

  it("billing.refunded defaults canceller name/role to null when not resolved", async () => {
    emitBillingRefunded({
      orgId: 7,
      bill: { id: 555, branch_id: 3, net_amount: "500.00" } as any,
      originalReceipt: { id: 9912, amount: "200.00", payment_mode: "cash" } as any,
      reason: "Card chargeback",
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload.cancelledByName).toBeNull();
    expect(arg.payload.cancelledByRole).toBeNull();
  });

  it("normalises negative receipt amounts into positive refund amount", async () => {
    emitBillingRefunded({
      orgId: 7,
      bill: { id: 555, branch_id: 3, net_amount: "500.00" } as any,
      originalReceipt: { id: 9912, amount: "-200.00", payment_mode: "cash" } as any,
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload.amount).toBe("200");
  });

  it("skips billing.refunded when original receipt amount is zero", async () => {
    emitBillingRefunded({
      orgId: 7,
      bill: { id: 555, branch_id: 3, net_amount: "500.00" } as any,
      originalReceipt: { id: 9912, amount: "0" } as any,
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
    });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it("uses original receipt id as billing.refunded eventId for idempotency", async () => {
    const opts = {
      orgId: 7,
      bill: { id: 555, branch_id: 3, net_amount: "500.00" } as any,
      originalReceipt: { id: 9912, amount: "200.00", payment_mode: "cash" } as any,
      amountPaidAfter: "0",
      balanceDueAfter: "500.00",
      paymentStatusAfter: "pending",
    };
    emitBillingRefunded(opts);
    emitBillingRefunded(opts);
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0]![0]!.eventId).toBe("billing.refunded:9912");
    expect(emitMock.mock.calls[1]![0]!.eventId).toBe("billing.refunded:9912");
  });

  it("emits billing.cancelled with stable eventId, branch, reason, actor, and resolved name/role", async () => {
    emitBillingCancelled({
      orgId: 7,
      bill: {
        id: 555,
        bill_number: "BILL/26/0001",
        patient_id: 42,
        bill_type: "OPD_consultation",
        branch_id: 3,
        net_amount: "500.00",
        amount_paid: "0",
        balance_due: "500.00",
        payment_status: "refunded",
      },
      reason: "Duplicate bill raised in error",
      cancelledBy: 27,
      cancelledByName: "Dr Asha Rao",
      cancelledByRole: "billing_manager",
      cancelledAt: new Date("2026-04-23T16:05:00Z"),
    });
    await flushMicrotasks();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.orgId).toBe(7);
    expect(arg.eventType).toBe("billing.cancelled");
    expect(arg.eventId).toBe("billing.cancelled:555");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 555,
      billNumber: "BILL/26/0001",
      patientId: 42,
      billType: "OPD_consultation",
      branchId: 3,
      netAmount: "500.00",
      amountPaid: "0",
      balanceDue: "500.00",
      paymentStatus: "refunded",
      reason: "Duplicate bill raised in error",
      cancellationCategory: "duplicate",
      cancelledBy: 27,
      cancelledByName: "Dr Asha Rao",
      cancelledByRole: "billing_manager",
      cancelledAt: "2026-04-23T16:05:00.000Z",
    });
    // PII guard: only the canceller's staff name should appear; no patient
    // name, contact info, or aadhaar may leak.
    expect(JSON.stringify(arg.payload)).not.toMatch(
      /aadhaar|phone|address|email|patientName/i,
    );
  });

  it("billing.cancelled defaults name/role to null when not resolved", async () => {
    emitBillingCancelled({
      orgId: 7,
      bill: { id: 600, branch_id: 3, payment_status: "refunded" } as any,
      reason: "Operator error",
      cancelledBy: 27,
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload.cancelledByName).toBeNull();
    expect(arg.payload.cancelledByRole).toBeNull();
    // Free-form reason that doesn't match any category falls back to "other".
    expect(arg.payload.cancellationCategory).toBe("other");
  });

  it("billing.cancelled lets the caller override the category", async () => {
    emitBillingCancelled({
      orgId: 7,
      bill: { id: 601, branch_id: 3, payment_status: "refunded" } as any,
      // Reason text matches "duplicate" — but the appointment-cancel flow
      // overrides with the canonical category for that route.
      reason: "Duplicate bill raised in error",
      cancellationCategory: "appointment_cancelled",
      cancelledBy: 27,
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload.cancellationCategory).toBe("appointment_cancelled");
  });

  it("categoriseCancellationReason maps free-text to the controlled vocabulary", () => {
    expect(categoriseCancellationReason(null)).toBe("other");
    expect(categoriseCancellationReason("")).toBe("other");
    expect(categoriseCancellationReason("   ")).toBe("other");
    expect(categoriseCancellationReason("Duplicate bill raised in error")).toBe(
      "duplicate",
    );
    expect(categoriseCancellationReason("dup bill")).toBe("duplicate");
    expect(categoriseCancellationReason("Appointment cancelled")).toBe(
      "appointment_cancelled",
    );
    expect(
      categoriseCancellationReason("Cancelled at patient's request"),
    ).toBe("patient_request");
    expect(categoriseCancellationReason("Patient requested cancel")).toBe(
      "patient_request",
    );
    expect(categoriseCancellationReason("Wrong department")).toBe("other");
  });

  it("skips billing.cancelled when the bill was already cancelled", async () => {
    emitBillingCancelled({
      orgId: 7,
      bill: { id: 555, branch_id: 3 } as any,
      reason: "second cancel attempt",
      wasAlreadyCancelled: true,
    });
    await flushMicrotasks();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it("uses bill id as billing.cancelled eventId for idempotency", async () => {
    const opts = {
      orgId: 7,
      bill: {
        id: 555,
        branch_id: 3,
        net_amount: "500.00",
        payment_status: "refunded",
      } as any,
      reason: "Duplicate",
    };
    emitBillingCancelled(opts);
    emitBillingCancelled(opts);
    await flushMicrotasks();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0]![0]!.eventId).toBe("billing.cancelled:555");
    expect(emitMock.mock.calls[1]![0]!.eventId).toBe("billing.cancelled:555");
  });

  it("emits visit.cancelled with stable eventId and source branch", async () => {
    emitVisitCancelled({
      orgId: 7,
      visit: {
        id: 99,
        visit_number: "OPD/2026/MAIN/0000099",
        patient_id: 42,
        doctor_id: 5,
        department_id: 2,
        branch_id: 3,
        visit_type: "new",
        visit_date: new Date("2026-04-23T10:00:00Z"),
      },
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("visit.cancelled");
    expect(arg.eventId).toBe("visit.cancelled:99");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 99,
      visitNumber: "OPD/2026/MAIN/0000099",
      patientId: 42,
      doctorId: 5,
      branchId: 3,
      reason: null,
    });
    expect(typeof arg.payload.cancelledAt).toBe("string");
  });

  it("emits lab.result.finalised excluding result values (PII safe)", async () => {
    emitLabResultFinalised({
      orgId: 7,
      report: {
        id: 8821,
        patient_id: 42,
        doctor_id: 17,
        test_name: "CBC",
        test_category: "haematology",
        branch_id: 3,
        completed_at: new Date("2026-04-23T12:40:00Z"),
      },
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("lab.result.finalised");
    expect(arg.eventId).toBe("lab.result.finalised:8821");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 8821,
      patientId: 42,
      doctorId: 17,
      testName: "CBC",
      testCategory: "haematology",
      branchId: 3,
      finalisedAt: "2026-04-23T12:40:00.000Z",
    });
    // Result values must not leak in payload
    expect(JSON.stringify(arg.payload)).not.toMatch(/results?["']?\s*:/i);
  });

  it("emits radiology.result.finalised with criticality flag and modality", async () => {
    emitRadiologyResultFinalised({
      orgId: 7,
      report: {
        id: 442,
        order_id: 9001,
        patient_id: 42,
        modality: "CT",
        branch_id: 3,
        is_critical: true,
        finalized_at: new Date("2026-04-23T13:15:00Z"),
      },
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("radiology.result.finalised");
    expect(arg.eventId).toBe("radiology.result.finalised:442");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 442,
      orderId: 9001,
      patientId: 42,
      modality: "CT",
      branchId: 3,
      isCritical: true,
      finalisedAt: "2026-04-23T13:15:00.000Z",
    });
    // Findings/impression must not leak
    expect(JSON.stringify(arg.payload)).not.toMatch(/findings|impression/i);
  });

  it("emits admission.created with stable eventId and branch", async () => {
    emitAdmissionCreated({
      orgId: 7,
      admission: {
        id: 312,
        patient_id: 42,
        doctor_id: 17,
        case_id: 7720,
        bed_id: 88,
        branch_id: 3,
        admission_date: new Date("2026-04-23T09:00:00Z"),
      },
      wardName: "Medical ICU",
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("admission.created");
    expect(arg.eventId).toBe("admission.created:312");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 312,
      patientId: 42,
      doctorId: 17,
      caseId: 7720,
      bedId: 88,
      branchId: 3,
      careLevel: "icu",
      admittedAt: "2026-04-23T09:00:00.000Z",
    });
  });

  it("emits admission.created with careLevel null for bed-less admissions", async () => {
    emitAdmissionCreated({
      orgId: 7,
      admission: {
        id: 313,
        patient_id: 42,
        doctor_id: 17,
        case_id: 7721,
        bed_id: null,
        branch_id: null,
        admission_date: new Date("2026-04-23T09:00:00Z"),
      },
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("admission.created");
    expect(arg.payload.bedId).toBeNull();
    expect(arg.payload.careLevel).toBeNull();
  });

  it("emits admission.discharged with admit and discharge timestamps", async () => {
    emitAdmissionDischarged({
      orgId: 7,
      admission: {
        id: 312,
        patient_id: 42,
        doctor_id: 17,
        case_id: 7720,
        bed_id: 88,
        branch_id: 3,
        admission_date: new Date("2026-04-23T09:00:00Z"),
        discharge_date: new Date("2026-04-26T11:30:00Z"),
      },
      wardName: "General Ward A",
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("admission.discharged");
    expect(arg.eventId).toBe("admission.discharged:312");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      id: 312,
      patientId: 42,
      branchId: 3,
      careLevel: "general",
      admittedAt: "2026-04-23T09:00:00.000Z",
      dischargedAt: "2026-04-26T11:30:00.000Z",
    });
  });

  it("admission.created fans out to the origin branch on a cross-branch ER-to-ward handoff", async () => {
    // task-778: same dual fan-out mechanism as admission.transferred —
    // a patient seen in Branch 3's casualty but admitted into a ward in
    // Branch 5 should reach partners pinned to either branch.
    emitAdmissionCreated({
      orgId: 7,
      admission: {
        id: 400,
        patient_id: 42,
        doctor_id: 17,
        case_id: 7720,
        bed_id: 88,
        branch_id: 5,
        admission_date: new Date("2026-04-23T09:00:00Z"),
      },
      originBranchId: 3,
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("admission.created");
    expect(arg.eventId).toBe("admission.created:400");
    // Source branch stays the admitting (ward) branch.
    expect(arg.sourceBranchId).toBe(5);
    // Origin (casualty) branch is added so partners there see the handoff.
    expect(arg.additionalBranchIds).toEqual([3]);
    expect(arg.payload).toMatchObject({ id: 400, patientId: 42, branchId: 5 });
  });

  it("admission.created does NOT fan out when origin branch matches or is omitted", async () => {
    // Same-branch admission (origin === admitting): no extra fan-out.
    emitAdmissionCreated({
      orgId: 7,
      admission: { id: 401, patient_id: 42, bed_id: 88, branch_id: 5 },
      originBranchId: 5,
    });
    // Origin omitted entirely (the common case): single-branch fan-out.
    emitAdmissionCreated({
      orgId: 7,
      admission: { id: 402, patient_id: 42, bed_id: 88, branch_id: 5 },
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0]![0]!.additionalBranchIds).toBeNull();
    expect(emitMock.mock.calls[1]![0]!.additionalBranchIds).toBeNull();
  });

  it("admission.discharged fans out to the original admitting branch after a cross-branch transfer", async () => {
    // task-778: a patient admitted in Branch 3, transferred to Branch 5,
    // and discharged from Branch 5 should still close out for partners
    // pinned to the original admitting branch.
    emitAdmissionDischarged({
      orgId: 7,
      admission: {
        id: 312,
        patient_id: 42,
        doctor_id: 17,
        case_id: 7720,
        bed_id: 142,
        branch_id: 5,
        admission_date: new Date("2026-04-23T09:00:00Z"),
        discharge_date: new Date("2026-04-26T11:30:00Z"),
      },
      admittingBranchId: 3,
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("admission.discharged");
    expect(arg.eventId).toBe("admission.discharged:312");
    // Source branch is the discharging branch.
    expect(arg.sourceBranchId).toBe(5);
    // Original admitting branch is added to the fan-out.
    expect(arg.additionalBranchIds).toEqual([3]);
  });

  it("admission.discharged does NOT fan out when admitting branch matches or is omitted", async () => {
    emitAdmissionDischarged({
      orgId: 7,
      admission: { id: 312, branch_id: 5 } as any,
      admittingBranchId: 5,
    });
    emitAdmissionDischarged({
      orgId: 7,
      admission: { id: 313, branch_id: 5 } as any,
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0]![0]!.additionalBranchIds).toBeNull();
    expect(emitMock.mock.calls[1]![0]!.additionalBranchIds).toBeNull();
  });

  it("emits admission.discharged with careLevel null when ward name is absent", async () => {
    emitAdmissionDischarged({
      orgId: 7,
      admission: {
        id: 314,
        patient_id: 42,
        doctor_id: 17,
        case_id: 7722,
        bed_id: null,
        branch_id: 3,
        admission_date: new Date("2026-04-23T09:00:00Z"),
        discharge_date: new Date("2026-04-26T11:30:00Z"),
      },
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("admission.discharged");
    expect(arg.payload.careLevel).toBeNull();
  });

  it("emits admission.transferred with old/new bed and branch ids; cross-branch transfer fans out to dest branch too", async () => {
    emitAdmissionTransferred({
      orgId: 7,
      admission: {
        id: 312,
        patient_id: 42,
        doctor_id: 17,
        case_id: 7720,
        admission_date: new Date("2026-04-23T09:00:00Z"),
      },
      oldBedId: 88,
      newBedId: 142,
      oldBranchId: 3,
      newBranchId: 5,
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("admission.transferred");
    expect(arg.eventId).toBe(
      "admission.transferred:312:2026-04-24T14:20:00.000Z",
    );
    // Source branch is still the OLD branch for backwards compat.
    expect(arg.sourceBranchId).toBe(3);
    // task-171: inter-branch transfer also fans out to the destination
    // branch so partners pinned to branch 5 see the incoming patient.
    expect(arg.additionalBranchIds).toEqual([5]);
    expect(arg.payload).toMatchObject({
      id: 312,
      patientId: 42,
      doctorId: 17,
      caseId: 7720,
      oldBedId: 88,
      newBedId: 142,
      oldBranchId: 3,
      newBranchId: 5,
      admittedAt: "2026-04-23T09:00:00.000Z",
      transferredAt: "2026-04-24T14:20:00.000Z",
    });
    // Without ward names, both care levels are null and the
    // changed-flag is false (null === null).
    expect(arg.payload.oldCareLevel).toBeNull();
    expect(arg.payload.newCareLevel).toBeNull();
    expect(arg.payload.careLevelChanged).toBe(false);
  });

  it("admission.transferred intra-branch bed swap does NOT add an additional branch", async () => {
    // task-171: intra-branch (same old/new branch) and bed-only edits
    // keep the original single-branch fan-out — no dest-branch
    // duplication needed.
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 314, patient_id: 42 },
      oldBedId: 88,
      newBedId: 99,
      oldBranchId: 3,
      newBranchId: 3,
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.additionalBranchIds).toBeNull();
  });

  it("admission.transferred handles bed clearing (newBedId/newBranchId null)", async () => {
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 313, patient_id: 42 },
      oldBedId: 88,
      newBedId: null,
      oldBranchId: 3,
      newBranchId: null,
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("admission.transferred");
    expect(arg.sourceBranchId).toBe(3);
    // task-171: bed-clearing transfer (no destination branch) keeps
    // single-branch fan-out — no additionalBranchIds required.
    expect(arg.additionalBranchIds).toBeNull();
    expect(arg.payload).toMatchObject({
      id: 313,
      oldBedId: 88,
      newBedId: null,
      oldBranchId: 3,
      newBranchId: null,
      oldCareLevel: null,
      newCareLevel: null,
      careLevelChanged: false,
    });
  });

  it("admission.transferred from null oldBranchId (bed-less → bed) does NOT fan out to dest", async () => {
    // task-171 deliberately requires BOTH branches non-null before
    // adding the destination to the fan-out list, so a bed-less
    // admission first being assigned a bed in a specific branch
    // keeps the original single-branch / org-wide-only behaviour
    // (the source branch is null, so only NULL subscribers receive
    // the event today). Documenting that here as a regression guard.
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 315, patient_id: 42 },
      oldBedId: null,
      newBedId: 99,
      oldBranchId: null,
      newBranchId: 5,
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.sourceBranchId).toBeNull();
    expect(arg.additionalBranchIds).toBeNull();
  });

  it("admission.transferred derives ICU step-down care levels from ward names", async () => {
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 320, patient_id: 42 },
      oldBedId: 88,
      newBedId: 142,
      oldBranchId: 3,
      newBranchId: 3,
      oldWardName: "Cardiac ICU",
      newWardName: "General Ward A",
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload).toMatchObject({
      oldCareLevel: "icu",
      newCareLevel: "general",
      careLevelChanged: true,
    });
  });

  it("admission.transferred derives ICU step-up care levels from ward names", async () => {
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 321, patient_id: 42 },
      oldBedId: 142,
      newBedId: 88,
      oldBranchId: 3,
      newBranchId: 3,
      oldWardName: "General Ward B",
      newWardName: "Medical ICU",
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload).toMatchObject({
      oldCareLevel: "general",
      newCareLevel: "icu",
      careLevelChanged: true,
    });
  });

  it("admission.transferred flags intra-ICU bed swaps as careLevelChanged: false", async () => {
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 322, patient_id: 42 },
      oldBedId: 88,
      newBedId: 89,
      oldBranchId: 3,
      newBranchId: 3,
      oldWardName: "Cardiac ICU",
      newWardName: "Medical ICU",
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload).toMatchObject({
      oldCareLevel: "icu",
      newCareLevel: "icu",
      careLevelChanged: false,
    });
  });

  it("admission.transferred care level is null on the bed-less side of a transfer", async () => {
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 323, patient_id: 42 },
      oldBedId: null,
      newBedId: 88,
      oldBranchId: null,
      newBranchId: 3,
      oldWardName: null,
      newWardName: "Cardiac ICU",
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload).toMatchObject({
      oldCareLevel: null,
      newCareLevel: "icu",
      careLevelChanged: true,
    });
  });

  it("admission.transferred prefers a per-org ward mapping over the built-in matcher", async () => {
    // A ward the built-in matcher would bucket as `general` ("Critical
    // Care Unit") is mapped by the org admin to `icu`, while the new ward
    // ("Step-Down Unit") maps to a custom `step_down` slug. The resolver
    // must consult the per-org mapping table first.
    careLevelLookupMock.mockImplementation(async (_orgId: number, ward?: string | null) => {
      const t = (ward ?? "").toLowerCase();
      if (t.includes("critical care")) return "icu";
      if (t.includes("step-down")) return "step_down";
      return null;
    });
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 324, patient_id: 42 },
      oldBedId: 88,
      newBedId: 142,
      oldBranchId: 3,
      newBranchId: 3,
      oldWardName: "Critical Care Unit",
      newWardName: "Step-Down Unit",
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload).toMatchObject({
      oldCareLevel: "icu",
      newCareLevel: "step_down",
      careLevelChanged: true,
    });
    careLevelLookupMock.mockReset();
    careLevelLookupMock.mockImplementation(async () => null);
  });

  it("admission.transferred falls back to the built-in matcher when no org mapping matches", async () => {
    // Mapping lookup returns null (no match) → built-in keyword matcher
    // still classifies the seeded ward names.
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 325, patient_id: 42 },
      oldBedId: 88,
      newBedId: 142,
      oldBranchId: 3,
      newBranchId: 3,
      oldWardName: "Cardiac ICU",
      newWardName: "Post-Op Recovery",
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload).toMatchObject({
      oldCareLevel: "icu",
      newCareLevel: "recovery",
      careLevelChanged: true,
    });
  });

  it("admission.transferred never blocks emission when the mapping lookup throws", async () => {
    // A DB hiccup in the mapping lookup must not stop the webhook. The
    // resolver swallows the error and falls back to the built-in matcher.
    careLevelLookupMock.mockImplementationOnce(async () => {
      throw new Error("db down");
    });
    emitAdmissionTransferred({
      orgId: 7,
      admission: { id: 326, patient_id: 42 },
      oldBedId: 88,
      newBedId: 142,
      oldBranchId: 3,
      newBranchId: 3,
      oldWardName: "Medical ICU",
      newWardName: "General Ward A",
      transferredAt: new Date("2026-04-24T14:20:00Z"),
    });
    await flushMicrotasks();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload).toMatchObject({
      oldCareLevel: "icu",
      newCareLevel: "general",
    });
    careLevelLookupMock.mockReset();
    careLevelLookupMock.mockImplementation(async () => null);
  });
});

describe("deriveCareLevel", () => {
  it("returns null for missing or blank ward names", () => {
    expect(deriveCareLevel(undefined)).toBeNull();
    expect(deriveCareLevel(null)).toBeNull();
    expect(deriveCareLevel("")).toBeNull();
    expect(deriveCareLevel("   ")).toBeNull();
  });

  it("maps ICU ward names to 'icu'", () => {
    expect(deriveCareLevel("ICU")).toBe("icu");
    expect(deriveCareLevel("Cardiac ICU")).toBe("icu");
    expect(deriveCareLevel("Medical ICU")).toBe("icu");
    expect(deriveCareLevel("Surgical Intensive Care")).toBe("icu");
    // NICU / PICU intentionally collapse to the same acuity tier.
    expect(deriveCareLevel("NICU")).toBe("icu");
    expect(deriveCareLevel("PICU")).toBe("icu");
  });

  it("maps HDU ward names to 'hdu'", () => {
    expect(deriveCareLevel("HDU")).toBe("hdu");
    expect(deriveCareLevel("Cardiac HDU")).toBe("hdu");
    expect(deriveCareLevel("High Dependency Unit")).toBe("hdu");
  });

  it("maps post-op / recovery ward names to 'recovery'", () => {
    expect(deriveCareLevel("Post-Op Recovery")).toBe("recovery");
    expect(deriveCareLevel("Recovery Room")).toBe("recovery");
    expect(deriveCareLevel("Post Op")).toBe("recovery");
    expect(deriveCareLevel("Postop Bay")).toBe("recovery");
  });

  it("maps ER / casualty ward names to 'emergency'", () => {
    expect(deriveCareLevel("Emergency Department")).toBe("emergency");
    expect(deriveCareLevel("Casualty")).toBe("emergency");
  });

  it("falls back to 'general' for any other named ward", () => {
    expect(deriveCareLevel("General Ward A")).toBe("general");
    expect(deriveCareLevel("Maternity Ward")).toBe("general");
    expect(deriveCareLevel("Pediatric Ward")).toBe("general");
    expect(deriveCareLevel("Orthopedic Ward")).toBe("general");
    expect(deriveCareLevel("Oncology Ward")).toBe("general");
  });

  it("matches ICU / HDU on word boundaries to avoid false positives", () => {
    // 'icu' / 'hdu' embedded in a longer non-ICU word should NOT match.
    expect(deriveCareLevel("Strategic Wing")).toBe("general");
    expect(deriveCareLevel("Hindu Cultural Centre")).toBe("general");
    // But hyphen / slash / parens still count as word boundaries.
    expect(deriveCareLevel("ICU-1")).toBe("icu");
    expect(deriveCareLevel("Ward (HDU)")).toBe("hdu");
  });

  it("is case-insensitive and trims surrounding whitespace", () => {
    expect(deriveCareLevel("  cardiac icu  ")).toBe("icu");
    expect(deriveCareLevel("EMERGENCY")).toBe("emergency");
  });
});

describe("more domain-event emits", () => {
  beforeEach(() => {
    emitMock.mockClear();
  });

  it("admission emits with null branch when bed-less (org-wide only)", async () => {
    emitAdmissionCreated({
      orgId: 7,
      admission: { id: 313, patient_id: 42, branch_id: null } as any,
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.sourceBranchId).toBeNull();
    expect(arg.payload.branchId).toBeNull();
  });

  it("emits ipd.advance_deposit.received with stable eventId, branch, and correlation ids", async () => {
    emitAdvanceDepositReceived({
      orgId: 7,
      deposit: {
        id: 1234,
        deposit_number: "ADV/2026/B3/0001",
        deposit_type: "admission",
        patient_id: 42,
        admission_id: 88,
        bed_blocking_id: null,
        amount: "5000.00",
        payment_mode: "upi",
        payment_reference: "TXN-XYZ",
        created_at: new Date("2026-04-23T11:00:00Z"),
      },
      receipt: { id: 9001, receipt_number: "RCP/2026/B3/0044" },
      branchId: 3,
      depositBalanceAfter: "5000",
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.orgId).toBe(7);
    expect(arg.eventType).toBe("ipd.advance_deposit.received");
    expect(arg.eventId).toBe("ipd.advance_deposit.received:1234");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      depositId: 1234,
      depositNumber: "ADV/2026/B3/0001",
      depositType: "admission",
      patientId: 42,
      admissionId: 88,
      bedBlockingId: null,
      branchId: 3,
      amount: "5000",
      paymentMode: "upi",
      paymentReference: "TXN-XYZ",
      receiptId: 9001,
      receiptNumber: "RCP/2026/B3/0044",
      depositBalanceAfter: "5000",
      receivedAt: "2026-04-23T11:00:00.000Z",
    });
    expect(JSON.stringify(arg.payload)).not.toMatch(
      /aadhaar|phone|address|email|patientName|cardNumber|pan/i,
    );
  });

  it("emits ipd.advance_deposit.received for pre-admission (bed-blocking) deposits with null admissionId", async () => {
    emitAdvanceDepositReceived({
      orgId: 7,
      deposit: {
        id: 1235,
        deposit_number: "ADV/2026/B3/0002",
        deposit_type: "pre_admission",
        patient_id: 42,
        admission_id: null,
        bed_blocking_id: 17,
        amount: 2500,
        payment_mode: "cash",
      },
      receipt: { id: 9002, receipt_number: "RCP/2026/B3/0045" },
      branchId: 3,
      depositBalanceAfter: null,
    });
    await Promise.resolve();
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.payload).toMatchObject({
      depositId: 1235,
      depositType: "pre_admission",
      admissionId: null,
      bedBlockingId: 17,
      amount: "2500",
      depositBalanceAfter: null,
    });
  });

  it("skips ipd.advance_deposit.received when amount is zero, negative, or null", async () => {
    emitAdvanceDepositReceived({
      orgId: 7,
      deposit: { id: 1, amount: "0" } as any,
    });
    emitAdvanceDepositReceived({
      orgId: 7,
      deposit: { id: 2, amount: -10 } as any,
    });
    emitAdvanceDepositReceived({
      orgId: 7,
      deposit: { id: 3, amount: null } as any,
    });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it("uses depositId as ipd.advance_deposit.received eventId for idempotency", async () => {
    const opts = {
      orgId: 7,
      deposit: { id: 1234, amount: "5000" } as any,
      branchId: 3,
    };
    emitAdvanceDepositReceived(opts);
    emitAdvanceDepositReceived(opts);
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0]![0]!.eventId).toBe("ipd.advance_deposit.received:1234");
    expect(emitMock.mock.calls[1]![0]!.eventId).toBe("ipd.advance_deposit.received:1234");
  });

  it("emits ipd.advance_deposit.refunded with positive amount, processed_at, and post-balance", async () => {
    emitAdvanceDepositRefunded({
      orgId: 7,
      refund: {
        id: 55,
        admission_id: 88,
        patient_id: 42,
        refund_amount: "1500.00",
        refund_mode: "bank_transfer",
        refund_reference: "NEFT-001",
        reason: "Excess deposit after discharge",
        processed_by: 27,
        processed_at: new Date("2026-04-25T09:30:00Z"),
      },
      branchId: 3,
      depositBalanceAfter: "0",
    });
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(1);
    const arg = emitMock.mock.calls[0]![0]!;
    expect(arg.eventType).toBe("ipd.advance_deposit.refunded");
    expect(arg.eventId).toBe("ipd.advance_deposit.refunded:55");
    expect(arg.sourceBranchId).toBe(3);
    expect(arg.payload).toMatchObject({
      refundId: 55,
      admissionId: 88,
      patientId: 42,
      branchId: 3,
      amount: "1500",
      refundMode: "bank_transfer",
      refundReference: "NEFT-001",
      reason: "Excess deposit after discharge",
      processedBy: 27,
      depositBalanceAfter: "0",
      refundedAt: "2026-04-25T09:30:00.000Z",
    });
    expect(JSON.stringify(arg.payload)).not.toMatch(
      /aadhaar|phone|address|email|patientName|cardNumber|pan/i,
    );
  });

  it("normalises negative refund_amount into positive amount", async () => {
    emitAdvanceDepositRefunded({
      orgId: 7,
      refund: { id: 56, admission_id: 88, patient_id: 42, refund_amount: "-500.00" } as any,
      branchId: 3,
    });
    await Promise.resolve();
    expect(emitMock.mock.calls[0]![0]!.payload.amount).toBe("500");
  });

  it("skips ipd.advance_deposit.refunded when refund_amount is zero or null", async () => {
    emitAdvanceDepositRefunded({
      orgId: 7,
      refund: { id: 56, refund_amount: "0" } as any,
    });
    emitAdvanceDepositRefunded({
      orgId: 7,
      refund: { id: 57, refund_amount: null } as any,
    });
    await Promise.resolve();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it("uses refundId as ipd.advance_deposit.refunded eventId for idempotency", async () => {
    const opts = {
      orgId: 7,
      refund: { id: 55, refund_amount: "1500" } as any,
      branchId: 3,
    };
    emitAdvanceDepositRefunded(opts);
    emitAdvanceDepositRefunded(opts);
    await Promise.resolve();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0]![0]!.eventId).toBe("ipd.advance_deposit.refunded:55");
    expect(emitMock.mock.calls[1]![0]!.eventId).toBe("ipd.advance_deposit.refunded:55");
  });

  it("does not block / does not throw if emitEvent rejects", async () => {
    emitMock.mockRejectedValueOnce(new Error("boom"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      emitVisitCreated({
        orgId: 7,
        visit: { id: 1, branch_id: 3 } as any,
      }),
    ).not.toThrow();
    // allow the rejected promise to settle
    await new Promise((r) => setTimeout(r, 5));
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });
});
