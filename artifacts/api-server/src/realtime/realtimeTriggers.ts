import emitter from "./realtimeEmitter";

export const onBillingUpdated = (orgId: number, branchId: number, bill: any) => {
  emitter.emitChange("billing_updated", {
    org_id: orgId,
    branch_id: branchId,
    amount: bill?.total_amount,
    bill_type: bill?.bill_type,
  });
};

export const onPaymentReceived = (orgId: number, branchId: number, payment: any) => {
  emitter.emitChange("payment_received", {
    org_id: orgId,
    branch_id: branchId,
    amount: payment?.amount,
    payment_mode: payment?.payment_mode,
  });
};

export const onOpdVisitCreated = (orgId: number, branchId: number) => {
  emitter.emitChange("opd_visit_created", { org_id: orgId, branch_id: branchId });
};

export const onIpdAdmissionCreated = (orgId: number, branchId: number) => {
  emitter.emitChange("ipd_admission_created", { org_id: orgId, branch_id: branchId });
};

export const onIpdDischargeCreated = (orgId: number, branchId: number) => {
  emitter.emitChange("ipd_discharge_created", { org_id: orgId, branch_id: branchId });
};

export const onLabResultCreated = (orgId: number, branchId: number, isCritical: boolean) => {
  emitter.emitChange("lab_result_created", {
    org_id: orgId,
    branch_id: branchId,
    is_critical: isCritical,
  });
};

export const onPharmacyDispensed = (orgId: number, branchId: number) => {
  emitter.emitChange("pharmacy_dispensed", { org_id: orgId, branch_id: branchId });
};

export const onAttendanceMarked = (orgId: number) => {
  emitter.emitChange("attendance_marked", { org_id: orgId });
};

export const onReferralCreated = (orgId: number) => {
  emitter.emitChange("referral_created", { org_id: orgId });
};

export const onMewsScoreUpdated = (orgId: number, patientId: number, score: number, level: string) => {
  emitter.emitChange("mews_updated", {
    org_id: orgId,
    patient_id: patientId,
    score,
    level,
  });
};
