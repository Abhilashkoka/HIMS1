/**
 * VC subscription gate — kept at the original path so existing imports
 * (`bookSlot` and friends) continue to work unchanged. Task #961
 * replaced the stub with a real implementation backed by
 * `services/vc/subscriptions.ts`.
 *
 * The shape of `VcSubscriptionStatus` was extended to carry the extra
 * fields (`subscriptionId`, `priorityQueue`, etc.) the booking flow now
 * needs. The two original required fields (`subscribed`, `plan`) stay
 * in their existing positions so any older callers compile unchanged.
 */
import { lookupActiveSubscription } from "./subscriptions";

export interface VcSubscriptionStatus {
  subscribed: boolean;
  plan: string | null;
  /** vc_patient_subscriptions.id when subscribed; null otherwise. */
  subscriptionId: number | null;
  /** vc_subscription_plans.id when subscribed; null otherwise. */
  planId: number | null;
  /** Visits remaining in the current cycle (null = unlimited). */
  consultationsRemaining: number | null;
  /**
   * Coverage % for the next visit per the task contract. 100 = fully
   * plan-covered (zero patient charge), 0 = no coverage. Surfaced so
   * downstream callers (UI badges, AI Function 11 upsell engine) can
   * read a single number without recomputing it from
   * `consultationsRemaining`.
   */
  coveragePct: number;
  /** True when the plan grants priority in the live waiting room. */
  priorityQueue: boolean;
}

/**
 * Returns the patient's current VC subscription status.
 *
 * Implementation now reads `vc_patient_subscriptions` +
 * `vc_subscription_members`, accepts an optional `doctorId` so the
 * plan's doctor whitelist is honoured at booking time, and returns
 * `subscribed: false` whenever the subscription is exhausted (no free
 * visits remaining) — pay-per-session billing kicks in for that
 * appointment.
 */
export async function checkActiveSubscription(
  orgId: number,
  patientId: number,
  opts: { doctorId?: number } = {},
): Promise<VcSubscriptionStatus> {
  const info = await lookupActiveSubscription(orgId, patientId, opts);
  return {
    subscribed: info.subscribed,
    plan: info.plan,
    subscriptionId: info.subscriptionId,
    planId: info.planId,
    consultationsRemaining: info.consultationsRemaining,
    coveragePct: info.coveragePct,
    priorityQueue: info.priorityQueue,
  };
}
