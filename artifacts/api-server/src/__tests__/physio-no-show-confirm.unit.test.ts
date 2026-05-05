/**
 * Unit tests for the no-show fallback predictor's response to the
 * patient_confirmed signal that the new patient-portal confirm
 * endpoint feeds in (Task #1081).
 *
 * The expectation: a fresh confirmation pulls the score down by a
 * meaningful amount, but doesn't push it below zero or stop the
 * predictor from still flagging genuinely high-risk profiles.
 */
import { describe, it, expect } from "vitest";
import { fallbackInProc } from "../services/physio/aiFallback";

interface NoShowOut {
  no_show_risk_score: number;
}

function predict(input: Record<string, unknown>): number {
  return fallbackInProc<NoShowOut>("predictNoShow", input).no_show_risk_score;
}

describe("predictNoShow patient_confirmed signal", () => {
  const baseHighRisk = {
    attendance_rate: 0.5,
    hep_compliance_rate: 0.4,
    late_cancels_last_2w: 2,
    session_number: 4,
    appointment_hour: 8,
  };

  it("subtracts ~25 points when the patient confirms", () => {
    const without = predict({ ...baseHighRisk, patient_confirmed: false });
    const withConfirm = predict({ ...baseHighRisk, patient_confirmed: true });
    expect(withConfirm).toBeLessThan(without);
    expect(without - withConfirm).toBeGreaterThanOrEqual(20);
  });

  it("never drops the score below zero", () => {
    const score = predict({
      attendance_rate: 1,
      hep_compliance_rate: 1,
      late_cancels_last_2w: 0,
      session_number: 1,
      patient_confirmed: true,
    });
    expect(score).toBeGreaterThanOrEqual(0);
  });

  it("treats undefined patient_confirmed as 'no signal' (no bonus)", () => {
    const undef = predict({ ...baseHighRisk });
    const explicitFalse = predict({ ...baseHighRisk, patient_confirmed: false });
    expect(undef).toBe(explicitFalse);
  });
});
