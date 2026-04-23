import { emitEvent } from "./webhooks";

function fire(opts: {
  orgId: number;
  eventType: string;
  eventId: string;
  payload: Record<string, unknown>;
  sourceBranchId: number | null;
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
  }).catch((e) => {
    console.error(`[Webhooks] emit ${opts.eventType} failed:`, (e as Error).message);
  });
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
    eventType: "billing.posted",
    eventId: `billing.posted:${b.id}`,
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
