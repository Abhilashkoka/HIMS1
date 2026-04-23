import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../services/public-api/webhooks", () => ({
  emitEvent: vi.fn(async () => ({ subscriptions: 0, eventId: "x" })),
}));

import { emitEvent } from "../services/public-api/webhooks";
const emitMock = emitEvent as unknown as ReturnType<typeof vi.fn>;

import {
  emitPatientCreated,
  emitVisitCreated,
  emitBillingPosted,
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

  it("emits billing.posted for finalised bills only (skips drafts)", async () => {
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
    expect(arg.eventType).toBe("billing.posted");
    expect(arg.eventId).toBe("billing.posted:555");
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
