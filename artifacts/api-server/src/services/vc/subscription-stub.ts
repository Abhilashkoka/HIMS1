/**
 * VC subscription gate — stub implementation.
 *
 * Task #957 (booking flow) needs a "is this patient on an active VC
 * plan?" check at booking time so the fee snapshot can either come from
 * the slot or be redeemed against the plan. Task #7 (subscription
 * engine) ships the real implementation that reads
 * `vc_patient_subscriptions` + `vc_plan_usage`. Until then this stub
 * returns "not subscribed" so every booking goes through the pay-per-
 * visit path.
 *
 * The shape is fixed by the spec so callers can swap to the real
 * implementation in #7 with a single import change.
 */

export interface VcSubscriptionStatus {
  /** True when the patient currently has an active VC plan. */
  subscribed: boolean;
  /** Plan key (e.g. "monthly", "annual") or null when not subscribed. */
  plan: string | null;
}

/**
 * Returns the patient's current VC subscription status.
 *
 * Always `{ subscribed: false, plan: null }` until Task #7 lands the
 * real subscription tables. The signature keeps `orgId` + `patientId`
 * up front so the swap to the real implementation is a one-line edit.
 */
export async function checkActiveSubscription(
  _orgId: number,
  _patientId: number,
): Promise<VcSubscriptionStatus> {
  return { subscribed: false, plan: null };
}
