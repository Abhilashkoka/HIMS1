/**
 * VC Subscriptions service (Task #961).
 *
 * The single home for everything subscription-related: plan CRUD,
 * patient subscribe / activate, family-member roster, usage redemption
 * (called from `bookSlot`), pause / resume on module-toggle changes,
 * and the cron handlers for expiry / auto-renewal / upsell.
 *
 * Architectural rules (do NOT deviate):
 *   - Every payment goes through the existing payments service
 *     (`createIntent` + webhook ingestion) — we never talk to a gateway
 *     directly here.
 *   - The zero-invoice (₹0 plan-covered) and pay-per-session invoices
 *     are written by `services/vc/billing.ts`, which mirrors the same
 *     `patient_bills` insert shape `routes/billing-engine.ts` uses, so
 *     finance reports keep working unchanged.
 *   - `checkActiveSubscription(orgId, patientId)` (re-exported from
 *     `subscription-stub.ts` for import-compat) keeps its signature
 *     stable; the booking flow doesn't need to change its call shape.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import {
  db,
  vcSubscriptionPlansTable,
  vcPatientSubscriptionsTable,
  vcSubscriptionMembersTable,
  vcSubscriptionUsageTable,
  vcAppointmentsTable,
  patientsTable,
} from "@workspace/db";
import { createIntent } from "../payments/service";

const ORG_DEFAULT = 1;

/* ─────────────────────────── Types ─────────────────────────── */

/**
 * Cycle aliases: callers (and the Task #961 spec) speak of "annual"
 * subscriptions but the existing schema/data persists "yearly". We
 * normalise on the way in via {@link normaliseCycle} so both spellings
 * are accepted at the API boundary while a single canonical value is
 * stored. Treat them as identical everywhere downstream.
 */
export type Cycle = "monthly" | "quarterly" | "yearly";
export type CycleInput = Cycle | "annual";
/**
 * `corporate` is reserved for B2B sponsored seats — those flow through
 * `vc_corporate_plans` (already wired) but we accept the type here so
 * the admin UI can list "corporate placeholder" rows without the API
 * rejecting them. Family + individual are the only two paths that go
 * through this service today.
 */
export type PlanType = "individual" | "family" | "corporate";

export function normaliseCycle(c: CycleInput): Cycle {
  return c === "annual" ? "yearly" : c;
}

export interface PlanInput {
  planCode: string;
  planName: string;
  description?: string | null;
  planType: PlanType;
  cycle: CycleInput;
  /** null = unlimited */
  visitsPerCycle: number | null;
  maxMembers: number;
  priceAmount: number;
  currency?: string;
  overageFee?: number | null;
  doctorWhitelist?: number[] | null;
  specialtiesAllowed?: string[] | null;
  priorityQueue?: boolean;
  carryForward?: boolean;
  carryForwardMax?: number | null;
  isActive?: boolean;
  displayOrder?: number;
  meta?: Record<string, unknown> | null;
}

export interface ActiveSubscriptionInfo {
  subscribed: boolean;
  /** Plan code snapshot, e.g. "family_quarterly". */
  plan: string | null;
  subscriptionId: number | null;
  planId: number | null;
  /** null = unlimited */
  consultationsRemaining: number | null;
  /**
   * Coverage % for the *next* visit. 100 = fully plan-covered (zero
   * patient charge), 0 = no coverage / over-cap (patient pays full
   * fee). Surfaced for downstream consumers (UI badges, AI Function 11
   * upsell engine) that want a single number rather than computing it
   * from `consultationsRemaining`.
   */
  coveragePct: number;
  /** True when the plan grants priority in the waiting room. */
  priorityQueue: boolean;
  /** Plan name for display in the patient-facing UI. */
  planName: string | null;
  /** End-of-cycle ISO date (YYYY-MM-DD). */
  endDate: string | null;
}

const NOT_SUBSCRIBED: ActiveSubscriptionInfo = {
  subscribed: false,
  plan: null,
  subscriptionId: null,
  planId: null,
  consultationsRemaining: null,
  coveragePct: 0,
  priorityQueue: false,
  planName: null,
  endDate: null,
};

/* ─────────────────────────── Plans CRUD ─────────────────────────── */

export async function listPlans(orgId: number, opts: { includeInactive?: boolean } = {}) {
  const conds = [eq(vcSubscriptionPlansTable.orgId, orgId)];
  if (!opts.includeInactive) conds.push(eq(vcSubscriptionPlansTable.isActive, true));
  return db
    .select()
    .from(vcSubscriptionPlansTable)
    .where(and(...conds))
    .orderBy(vcSubscriptionPlansTable.displayOrder, vcSubscriptionPlansTable.id);
}

export async function getPlan(orgId: number, id: number) {
  const [row] = await db
    .select()
    .from(vcSubscriptionPlansTable)
    .where(and(eq(vcSubscriptionPlansTable.orgId, orgId), eq(vcSubscriptionPlansTable.id, id)))
    .limit(1);
  return row ?? null;
}

export async function createPlan(orgId: number, input: PlanInput) {
  const [row] = await db
    .insert(vcSubscriptionPlansTable)
    .values({
      orgId,
      planCode: input.planCode,
      planName: input.planName,
      description: input.description ?? null,
      planType: input.planType,
      cycle: normaliseCycle(input.cycle),
      visitsPerCycle: input.visitsPerCycle ?? null,
      maxMembers: input.maxMembers,
      priceAmount: String(input.priceAmount),
      currency: input.currency ?? "INR",
      overageFee: input.overageFee != null ? String(input.overageFee) : null,
      doctorWhitelist: input.doctorWhitelist ?? null,
      specialtiesAllowed: input.specialtiesAllowed ?? null,
      priorityQueue: input.priorityQueue ?? false,
      carryForward: input.carryForward ?? false,
      carryForwardMax: input.carryForwardMax ?? null,
      isActive: input.isActive ?? true,
      displayOrder: input.displayOrder ?? 0,
      meta: input.meta ?? null,
    })
    .returning();
  return row!;
}

export async function updatePlan(orgId: number, id: number, input: Partial<PlanInput>) {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (input.planCode !== undefined) set.planCode = input.planCode;
  if (input.planName !== undefined) set.planName = input.planName;
  if (input.description !== undefined) set.description = input.description;
  if (input.planType !== undefined) set.planType = input.planType;
  if (input.cycle !== undefined) set.cycle = normaliseCycle(input.cycle);
  if (input.visitsPerCycle !== undefined) set.visitsPerCycle = input.visitsPerCycle;
  if (input.maxMembers !== undefined) set.maxMembers = input.maxMembers;
  if (input.priceAmount !== undefined) set.priceAmount = String(input.priceAmount);
  if (input.currency !== undefined) set.currency = input.currency;
  if (input.overageFee !== undefined) set.overageFee = input.overageFee != null ? String(input.overageFee) : null;
  if (input.doctorWhitelist !== undefined) set.doctorWhitelist = input.doctorWhitelist;
  if (input.specialtiesAllowed !== undefined) set.specialtiesAllowed = input.specialtiesAllowed;
  if (input.priorityQueue !== undefined) set.priorityQueue = input.priorityQueue;
  if (input.carryForward !== undefined) set.carryForward = input.carryForward;
  if (input.carryForwardMax !== undefined) set.carryForwardMax = input.carryForwardMax;
  if (input.isActive !== undefined) set.isActive = input.isActive;
  if (input.displayOrder !== undefined) set.displayOrder = input.displayOrder;
  if (input.meta !== undefined) set.meta = input.meta;
  const [row] = await db
    .update(vcSubscriptionPlansTable)
    .set(set)
    .where(and(eq(vcSubscriptionPlansTable.orgId, orgId), eq(vcSubscriptionPlansTable.id, id)))
    .returning();
  return row ?? null;
}

export async function deactivatePlan(orgId: number, id: number) {
  const [row] = await db
    .update(vcSubscriptionPlansTable)
    .set({ isActive: false, updatedAt: new Date() })
    .where(and(eq(vcSubscriptionPlansTable.orgId, orgId), eq(vcSubscriptionPlansTable.id, id)))
    .returning();
  return row ?? null;
}

/* ─────────────────────── Active subscription lookup ─────────────────────── */

/**
 * Walks both the primary subscription row AND the family-member table to
 * find the patient's currently-active plan, if any. Returns `null` when
 * no active row exists (or when none of the active rows still have
 * remaining visits — overage is not an automatic plan-covered visit).
 *
 * Pause semantics: a row in `suspended` status is treated as not-active
 * for booking purposes (the module is off, so the patient cannot book
 * anyway). The pause window is preserved on the row so resuming extends
 * `end_date` by exactly the suspension duration.
 */
export async function lookupActiveSubscription(
  orgId: number,
  patientId: number,
  opts: { doctorId?: number } = {},
): Promise<ActiveSubscriptionInfo> {
  // Direct primary-holder match first (fast path covers the individual
  // plan case which is the overwhelming majority).
  const today = sql`CURRENT_DATE`;
  const candidates = await db.execute(sql`
    SELECT s.id           AS sub_id,
           s.plan_id      AS plan_id,
           s.plan_code_snapshot AS plan_code,
           s.visits_allowed     AS visits_allowed,
           s.visits_used        AS visits_used,
           s.carry_forward_visits AS carry_forward_visits,
           s.end_date     AS end_date,
           p.plan_name    AS plan_name,
           p.priority_queue AS priority_queue,
           p.doctor_whitelist AS doctor_whitelist
      FROM vc_patient_subscriptions s
      JOIN vc_subscription_plans p ON p.id = s.plan_id
     WHERE s.org_id = ${orgId}
       AND s.status = 'active'
       AND s.start_date <= ${today}
       AND s.end_date   >= ${today}
       AND (
            s.patient_id = ${patientId}
         OR EXISTS (
              SELECT 1 FROM vc_subscription_members m
               WHERE m.subscription_id = s.id
                 AND m.patient_id = ${patientId}
                 AND m.removed_at IS NULL
            )
       )
     ORDER BY s.end_date ASC
     LIMIT 5
  `);
  const rows = (candidates as unknown as { rows: Array<Record<string, unknown>> }).rows;
  for (const r of rows) {
    const visitsAllowed = r.visits_allowed == null ? null : Number(r.visits_allowed);
    const visitsUsed = Number(r.visits_used ?? 0);
    const carryForwardVisits = Number(r.carry_forward_visits ?? 0);
    const effectiveAllowed = visitsAllowed == null ? null : visitsAllowed + carryForwardVisits;
    const remaining = effectiveAllowed == null ? null : Math.max(0, effectiveAllowed - visitsUsed);
    if (remaining != null && remaining <= 0) continue;
    // Doctor whitelist check (when caller provided a doctorId at booking).
    if (opts.doctorId != null && r.doctor_whitelist != null) {
      const wl = r.doctor_whitelist as unknown;
      if (Array.isArray(wl) && wl.length > 0 && !wl.map(Number).includes(opts.doctorId)) {
        continue;
      }
    }
    // Coverage %: unlimited plans always 100, capped plans 100 while
    // visits remain (we already `continue`d above when remaining <= 0
    // for capped plans) — i.e. any return from this branch means the
    // next visit is plan-covered.
    const coveragePct = 100;
    return {
      subscribed: true,
      plan: String(r.plan_code),
      subscriptionId: Number(r.sub_id),
      planId: Number(r.plan_id),
      consultationsRemaining: remaining,
      coveragePct,
      priorityQueue: Boolean(r.priority_queue),
      planName: r.plan_name == null ? null : String(r.plan_name),
      endDate: r.end_date == null ? null : String(r.end_date),
    };
  }
  return NOT_SUBSCRIBED;
}

/* ────────────────────────── Subscribe / activate ────────────────────────── */

export interface SubscribeInput {
  orgId: number;
  branchId: number | null;
  patientId: number;
  planId: number;
  /** Currency to charge in (defaults to plan currency). */
  currency?: string;
  /** When true, schedule auto-renewal at end-of-cycle. */
  autoRenew?: boolean;
  /** Optional "successUrl" / "failureUrl" to be stamped into the gateway return URLs. */
  returnUrls?: { successUrl?: string; failureUrl?: string };
  createdBy?: number | null;
}

export interface SubscribeResult {
  subscriptionId: number;
  status: "draft" | "active";
  paymentIntentId: number | null;
  checkoutUrl?: string;
  publicKeyId?: string;
  /** True when `priceAmount = 0` and no payment intent was needed. */
  freePlan?: boolean;
}

/**
 * Creates a `draft`-status subscription row + (when priced > 0) a payment
 * intent linked to it. The webhook ingestion path calls
 * `activateSubscriptionForIntent` to flip the row from draft → active
 * after the gateway captures the payment.
 *
 * Free plans (priceAmount = 0) skip the gateway entirely and activate
 * immediately so admin-assigned trial plans still work end-to-end.
 */
export async function subscribePatient(input: SubscribeInput): Promise<SubscribeResult> {
  const plan = await getPlan(input.orgId, input.planId);
  if (!plan) throw new Error(`Plan ${input.planId} not found in org ${input.orgId}`);
  if (!plan.isActive) throw new Error(`Plan ${input.planId} is inactive`);

  const today = new Date();
  const startDate = today.toISOString().slice(0, 10);
  const endDate = computeCycleEndDate(today, plan.cycle as Cycle).toISOString().slice(0, 10);
  const priceAmount = Number(plan.priceAmount);
  const currency = input.currency ?? plan.currency;
  const status = priceAmount === 0 ? "active" : "draft";

  const [sub] = await db
    .insert(vcPatientSubscriptionsTable)
    .values({
      orgId: input.orgId,
      branchId: input.branchId,
      patientId: input.patientId,
      planId: input.planId,
      planCodeSnapshot: plan.planCode,
      startDate,
      endDate,
      visitsAllowed: plan.visitsPerCycle ?? null,
      visitsUsed: 0,
      status,
      autoRenew: input.autoRenew ?? false,
      pricePaid: String(priceAmount),
      currency,
      source: "self_purchase",
    })
    .returning();
  if (!sub) throw new Error("Failed to insert subscription row");

  // Primary holder is always a member (so family-plan lookup works
  // uniformly). Idempotent via the (subscription_id, patient_id) unique.
  await db
    .insert(vcSubscriptionMembersTable)
    .values({
      subscriptionId: sub.id,
      patientId: input.patientId,
      relation: "primary",
      isPrimary: true,
    })
    .onConflictDoNothing();

  if (priceAmount === 0) {
    try {
      const { generateSubscriptionInvoice } = await import("./billing");
      await generateSubscriptionInvoice({
        subscriptionId: sub.id,
        isRenewal: false,
        createdBy: input.createdBy ?? null,
      });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Sub] free-plan invoice generation failed:", e);
    }
    return { subscriptionId: sub.id, status: "active", paymentIntentId: null, freePlan: true };
  }

  // Convert to integer minor units (paise / cents). The plan price is a
  // major-unit number stored as NUMERIC(10,2); rounding to the nearest
  // minor unit is safe because the column has at most 2 decimals.
  const minorUnits = Math.round(priceAmount * 100);

  const intent = await createIntent({
    orgId: input.orgId,
    branchId: input.branchId,
    currency,
    amount: minorUnits,
    linkedEntity: { type: "vc_subscription", id: sub.id },
    patientId: input.patientId,
    description: `VC Subscription: ${plan.planName}`,
    metadata: input.returnUrls ?? {},
    createdBy: input.createdBy ?? undefined,
  });
  // Snapshot the intent id so the webhook handler can find the sub.
  await db
    .update(vcPatientSubscriptionsTable)
    .set({ paymentRef: `intent:${intent.intent.id}`, updatedAt: new Date() })
    .where(eq(vcPatientSubscriptionsTable.id, sub.id));

  return {
    subscriptionId: sub.id,
    status: "draft",
    paymentIntentId: intent.intent.id,
    checkoutUrl: intent.checkoutUrl,
    publicKeyId: intent.publicKeyId,
  };
}

/**
 * Webhook entry-point. The payments service calls this whenever a
 * captured event arrives for a `vc_subscription`-linked intent. Safe
 * to call multiple times — only flips draft → active once.
 */
export async function activateSubscription(subscriptionId: number, opts: { paymentRef?: string } = {}) {
  const [row] = await db
    .update(vcPatientSubscriptionsTable)
    .set({
      status: "active",
      paymentRef: opts.paymentRef ?? null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(vcPatientSubscriptionsTable.id, subscriptionId),
        eq(vcPatientSubscriptionsTable.status, "draft"),
      ),
    )
    .returning();
  if (row) {
    try {
      const { generateSubscriptionInvoice } = await import("./billing");
      await generateSubscriptionInvoice({
        subscriptionId,
        isRenewal: row.source === "auto_renewal",
        createdBy: null,
      });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Sub] activation invoice generation failed:", e);
    }
  }
  return row ?? null;
}

export async function cancelSubscription(subscriptionId: number, reason: string) {
  const [row] = await db
    .update(vcPatientSubscriptionsTable)
    .set({
      status: "cancelled",
      cancelledAt: new Date(),
      cancelReason: reason,
      autoRenew: false,
      updatedAt: new Date(),
    })
    .where(eq(vcPatientSubscriptionsTable.id, subscriptionId))
    .returning();
  return row ?? null;
}

/* ───────────────────────── Family members ───────────────────────── */

export async function listFamilyMembers(subscriptionId: number) {
  return db
    .select()
    .from(vcSubscriptionMembersTable)
    .where(eq(vcSubscriptionMembersTable.subscriptionId, subscriptionId));
}

/**
 * Adds a non-primary member to a family-plan subscription. Enforces
 * the plan's `maxMembers` cap server-side (counting only non-removed
 * rows). Returns the inserted member row, or throws when:
 *   - the patient is already a member of this sub
 *   - the cap is reached
 *   - the sub is not on a family-type plan
 */
export async function addFamilyMember(
  subscriptionId: number,
  patientId: number,
  relation: string,
) {
  const [sub] = await db
    .select()
    .from(vcPatientSubscriptionsTable)
    .where(eq(vcPatientSubscriptionsTable.id, subscriptionId))
    .limit(1);
  if (!sub) throw new Error(`Subscription ${subscriptionId} not found`);
  const [plan] = await db
    .select()
    .from(vcSubscriptionPlansTable)
    .where(eq(vcSubscriptionPlansTable.id, sub.planId))
    .limit(1);
  if (!plan) throw new Error(`Plan ${sub.planId} not found`);
  if (plan.planType !== "family") {
    throw new Error("Cannot add family members to an individual plan");
  }
  const existing = await listFamilyMembers(subscriptionId);
  const active = existing.filter((m) => m.removedAt == null);
  // `maxMembers` is the add-on cap (the primary holder is implicit),
  // so we exclude `is_primary = true` rows from the count.
  const activeAddOns = active.filter((m) => !m.isPrimary);
  if (activeAddOns.length >= plan.maxMembers) {
    throw new Error(
      `Family plan ${plan.planCode} is capped at ${plan.maxMembers} add-on members (currently ${activeAddOns.length})`,
    );
  }
  if (active.some((m) => m.patientId === patientId)) {
    throw new Error("Patient is already a member of this subscription");
  }
  const [row] = await db
    .insert(vcSubscriptionMembersTable)
    .values({
      subscriptionId,
      patientId,
      relation,
      isPrimary: false,
    })
    .returning();
  return row!;
}

export async function removeFamilyMember(subscriptionId: number, memberId: number) {
  const [row] = await db
    .update(vcSubscriptionMembersTable)
    .set({ removedAt: new Date() })
    .where(
      and(
        eq(vcSubscriptionMembersTable.subscriptionId, subscriptionId),
        eq(vcSubscriptionMembersTable.id, memberId),
        eq(vcSubscriptionMembersTable.isPrimary, false),
      ),
    )
    .returning();
  return row ?? null;
}

/* ──────────────────────────── Pause / Resume ──────────────────────────── */

/**
 * Mark all currently-active subscriptions in scope as `suspended` and
 * snapshot the suspension start time so resume can extend `end_date`
 * by the exact downtime (Task #961 §7).
 *
 * `branchId === null` pauses across the whole org (org-wide module
 * toggle); a concrete branchId only pauses subs anchored to that
 * branch (legacy NULL-branch rows survive an org-wide toggle change).
 */
export async function pauseSubscriptions(orgId: number, branchId: number | null) {
  const branchFilter =
    branchId == null
      ? sql`TRUE`
      : sql`(branch_id = ${branchId})`;
  await db.execute(sql`
    UPDATE vc_patient_subscriptions
       SET status = 'suspended',
           paused_at = NOW(),
           updated_at = NOW()
     WHERE org_id = ${orgId}
       AND status = 'active'
       AND ${branchFilter}
  `);
}

export async function resumeSubscriptions(orgId: number, branchId: number | null) {
  const branchFilter =
    branchId == null
      ? sql`TRUE`
      : sql`(branch_id = ${branchId})`;
  // Compute the suspension duration in milliseconds and roll it into
  // the persistent `paused_total_ms` counter so the actual end_date
  // bump happens in one statement that preserves the previous total.
  // Postgres date arithmetic with `+ INTERVAL` accepts a numeric, so
  // we convert ms → seconds with a divide.
  await db.execute(sql`
    UPDATE vc_patient_subscriptions
       SET status = 'active',
           paused_total_ms = paused_total_ms + EXTRACT(EPOCH FROM (NOW() - paused_at)) * 1000,
           end_date = end_date + (EXTRACT(EPOCH FROM (NOW() - paused_at)) || ' seconds')::interval,
           paused_at = NULL,
           updated_at = NOW()
     WHERE org_id = ${orgId}
       AND status = 'suspended'
       AND paused_at IS NOT NULL
       AND ${branchFilter}
  `);
}

/* ──────────────────────────── Usage redemption ──────────────────────────── */

export interface RedeemUsageInput {
  orgId: number;
  branchId: number | null;
  subscriptionId: number;
  appointmentId: number;
  patientId: number;
}

/**
 * Insert the usage row and bump the parent subscription's visits_used
 * counter atomically. Designed to be called from inside `bookSlot`'s
 * transaction so both writes commit together. The unique
 * (appointment_id) index makes this safe against retries — a
 * second redemption for the same appointment is an idempotent no-op.
 *
 * Accepts a Drizzle transaction handle (or the global `db`) via the
 * `tx` parameter so it can participate in callers' transactions
 * without re-entering one.
 */
export async function redeemUsage(
  // Accepts either the global `db` handle or a Drizzle PgTransaction —
  // both expose `.execute(sql\`...\`)`, which is all we need here.
  // Typed structurally to avoid pulling the heavyweight transaction
  // generic into our public signature.
  tx: { execute: (q: ReturnType<typeof sql>) => Promise<unknown> },
  input: RedeemUsageInput,
): Promise<{ usageId: number | null }> {
  const ins = await tx.execute(sql`
    INSERT INTO vc_subscription_usage
      (org_id, branch_id, subscription_id, appointment_id, patient_id)
    VALUES
      (${input.orgId}, ${input.branchId}, ${input.subscriptionId},
       ${input.appointmentId}, ${input.patientId})
    ON CONFLICT (appointment_id) DO NOTHING
    RETURNING id
  `);
  const rows = (ins as unknown as { rows: Array<{ id: number }> }).rows;
  if (rows.length === 0) {
    // Already redeemed for this appointment — find the pre-existing id.
    const existing = await tx.execute(sql`
      SELECT id FROM vc_subscription_usage WHERE appointment_id = ${input.appointmentId} LIMIT 1
    `);
    const ex = (existing as unknown as { rows: Array<{ id: number }> }).rows;
    return { usageId: ex[0]?.id ?? null };
  }
  await tx.execute(sql`
    UPDATE vc_patient_subscriptions
       SET visits_used = visits_used + 1, updated_at = NOW()
     WHERE id = ${input.subscriptionId}
  `);
  return { usageId: rows[0]!.id };
}

/* ──────────────────────────── Cron-driven jobs ──────────────────────────── */

/**
 * Compute the natural end date for a cycle started on `start`. Months
 * use calendar arithmetic (so a Feb-29 monthly subscription rolls to
 * Feb-28 the following month, then back to Feb-29 a year later when
 * leap day returns).
 */
export function computeCycleEndDate(start: Date, cycle: Cycle): Date {
  const d = new Date(start);
  switch (cycle) {
    case "monthly":
      d.setMonth(d.getMonth() + 1);
      break;
    case "quarterly":
      d.setMonth(d.getMonth() + 3);
      break;
    case "yearly":
      d.setFullYear(d.getFullYear() + 1);
      break;
  }
  return d;
}

/**
 * Find subscriptions whose cycle ends within `daysAhead` and that
 * have NOT already had a `vc_subscription_expiry_warning` notification
 * dispatched. Returns the rows so the caller can fan-out via the
 * existing notifications service.
 */
export async function findExpiringSubscriptions(now: Date, daysAhead = 7) {
  const r = await db.execute(sql`
    SELECT s.id, s.org_id, s.branch_id, s.patient_id, s.plan_id,
           s.plan_code_snapshot, s.end_date, s.auto_renew,
           p.plan_name
      FROM vc_patient_subscriptions s
      JOIN vc_subscription_plans p ON p.id = s.plan_id
     WHERE s.status = 'active'
       AND s.end_date BETWEEN ${now.toISOString().slice(0, 10)}::date
                          AND (${now.toISOString().slice(0, 10)}::date + (${daysAhead} || ' days')::interval)::date
  `);
  return (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
}

/**
 * Find subscriptions whose cycle ended on or before `now` so the
 * auto-renewal job can either roll them forward (auto_renew=true) or
 * mark them expired.
 */
export async function findRenewableSubscriptions(now: Date) {
  const r = await db.execute(sql`
    SELECT s.id, s.org_id, s.branch_id, s.patient_id, s.plan_id,
           s.plan_code_snapshot, s.end_date, s.auto_renew,
           s.visits_allowed, s.visits_used, s.carry_forward_visits,
           p.cycle, p.price_amount, p.currency, p.plan_name,
           p.carry_forward, p.carry_forward_max
      FROM vc_patient_subscriptions s
      JOIN vc_subscription_plans p ON p.id = s.plan_id
     WHERE s.status = 'active'
       AND s.end_date < ${now.toISOString().slice(0, 10)}::date
  `);
  return (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
}

/**
 * Roll a single subscription forward by one cycle. Closes the old row
 * (status → expired), opens a new row carrying any unused visits up to
 * the plan's `carryForwardMax`. Caller decides whether to attempt a
 * fresh payment intent.
 *
 * Returns the new row's id, or `null` when carry-forward isn't enabled
 * AND auto_renew is also off (i.e. the row stays expired).
 */
export async function renewSubscription(args: {
  oldRow: {
    id: number;
    org_id: number;
    branch_id: number | null;
    patient_id: number;
    plan_id: number;
    plan_code_snapshot: string;
    end_date: string;
    auto_renew: boolean;
    visits_allowed: number | null;
    visits_used: number;
    carry_forward_visits: number;
    cycle: Cycle;
    price_amount: string | number;
    currency: string;
    carry_forward: boolean;
    carry_forward_max: number | null;
  };
}): Promise<{ newSubscriptionId: number | null; carryForwardVisits: number }> {
  const { oldRow } = args;
  await db
    .update(vcPatientSubscriptionsTable)
    .set({ status: "expired", updatedAt: new Date() })
    .where(eq(vcPatientSubscriptionsTable.id, oldRow.id));

  if (!oldRow.auto_renew) {
    return { newSubscriptionId: null, carryForwardVisits: 0 };
  }

  // Compute carry-forward: unused visits from the old row, capped by
  // plan's carry_forward_max (and zero when the plan disables it).
  let carryForwardVisits = 0;
  if (oldRow.carry_forward && oldRow.visits_allowed != null) {
    const totalAvailable = oldRow.visits_allowed + oldRow.carry_forward_visits;
    const unused = Math.max(0, totalAvailable - oldRow.visits_used);
    carryForwardVisits = oldRow.carry_forward_max == null
      ? unused
      : Math.min(unused, oldRow.carry_forward_max);
  }

  // STEP 1: insert the renewal row FIRST in `draft` so we have an id
  // to link the payment intent against. (Linking the intent to the
  // expired old_row.id was the prior bug — the webhook then activated
  // a row already in `expired` status, no-op.) Free plans skip the
  // gateway round-trip and land straight in `active`.
  const renewalAmountMinor = Math.round(Number(oldRow.price_amount) * 100);
  const initialStatus: "active" | "draft" = renewalAmountMinor === 0 ? "active" : "draft";

  const start = new Date(`${oldRow.end_date}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() + 1);
  const newEnd = computeCycleEndDate(start, oldRow.cycle);
  const [newRow] = await db
    .insert(vcPatientSubscriptionsTable)
    .values({
      orgId: oldRow.org_id,
      branchId: oldRow.branch_id,
      patientId: oldRow.patient_id,
      planId: oldRow.plan_id,
      planCodeSnapshot: oldRow.plan_code_snapshot,
      startDate: start.toISOString().slice(0, 10),
      endDate: newEnd.toISOString().slice(0, 10),
      visitsAllowed: oldRow.visits_allowed,
      visitsUsed: 0,
      status: initialStatus,
      autoRenew: true,
      pricePaid: String(oldRow.price_amount),
      currency: oldRow.currency,
      carryForwardVisits,
      source: "auto_renewal",
    })
    .returning({ id: vcPatientSubscriptionsTable.id });
  const newId = newRow!.id;

  // Free renewals: write the renewal invoice now (no webhook will fire).
  if (renewalAmountMinor === 0) {
    try {
      const { generateSubscriptionInvoice } = await import("./billing");
      await generateSubscriptionInvoice({
        subscriptionId: newId,
        isRenewal: true,
        createdBy: null,
      });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[VC Sub] free-renewal invoice generation failed:", e);
    }
  }

  // STEP 2: create the payment intent linked to the *new* draft row,
  // then snapshot intent id onto payment_ref so the webhook activator
  // (`applyWebhookToIntent` → `activateSubscription(linkedEntityId)`)
  // can flip THIS row from draft → active. Failure here leaves the
  // row in `draft` so the next cron tick or a manual retry can issue
  // a fresh intent without losing the carry-forward visits already
  // computed above.
  if (renewalAmountMinor > 0) {
    try {
      const intent = await createIntent({
        orgId: oldRow.org_id,
        branchId: oldRow.branch_id,
        currency: oldRow.currency,
        amount: renewalAmountMinor,
        linkedEntity: { type: "vc_subscription", id: newId },
        patientId: oldRow.patient_id,
        description: `VC Subscription renewal: ${oldRow.plan_code_snapshot}`,
      });
      const intentId = (intent.intent as { id?: number }).id ?? null;
      if (intentId != null) {
        await db
          .update(vcPatientSubscriptionsTable)
          .set({ paymentRef: `intent:${intentId}`, updatedAt: new Date() })
          .where(eq(vcPatientSubscriptionsTable.id, newId));
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.warn("[VC Sub] auto-renewal payment intent failed for sub", oldRow.id, e);
    }
  }

  // STEP 3: copy member roster onto the new row.
  await db.execute(sql`
    INSERT INTO vc_subscription_members (subscription_id, patient_id, relation, is_primary)
    SELECT ${newId}, patient_id, relation, is_primary
      FROM vc_subscription_members
     WHERE subscription_id = ${oldRow.id} AND removed_at IS NULL
    ON CONFLICT DO NOTHING
  `);
  return { newSubscriptionId: newId, carryForwardVisits };
}

/**
 * Pay-per-session patients with ≥4 consults in the last 30 days are
 * the spec's upsell trigger. Returns one row per qualifying patient
 * with the count + suggested plan.
 */
export async function findUpsellCandidates(now: Date, threshold = 4) {
  // fee_charged_amount is NUMERIC(10,2) — sum directly with COALESCE
  // for the rare NULL row.
  const r = await db.execute(sql`
    SELECT a.org_id, a.branch_id, a.patient_id,
           COUNT(*)::int AS consult_count,
           COALESCE(SUM(a.fee_charged_amount), 0)::numeric AS total_spent
      FROM vc_appointments a
     WHERE a.status IN ('completed', 'in_consultation')
       AND a.subscription_covered = FALSE
       AND a.scheduled_at >= ${now.toISOString()}::timestamptz - INTERVAL '30 days'
     GROUP BY a.org_id, a.branch_id, a.patient_id
    HAVING COUNT(*) >= ${threshold}
  `);
  const rows = (r as unknown as { rows: Array<Record<string, unknown>> }).rows;
  // Filter out patients who already have an active subscription —
  // upselling them is noise.
  const out: Array<{ orgId: number; branchId: number | null; patientId: number; consultCount: number; totalSpent: number }> = [];
  for (const row of rows) {
    const orgId = Number(row.org_id);
    const patientId = Number(row.patient_id);
    const sub = await lookupActiveSubscription(orgId, patientId);
    if (sub.subscribed) continue;
    out.push({
      orgId,
      branchId: row.branch_id == null ? null : Number(row.branch_id),
      patientId,
      consultCount: Number(row.consult_count),
      totalSpent: Number(row.total_spent ?? 0),
    });
  }
  return out;
}

/**
 * Snapshot of a patient's last-30d VC spend used by the AI upsell
 * scorer. Pulled out as a helper so the cron sweep AND the
 * post-billing trigger share the same numbers.
 */
export async function getPatientSpendLast30d(orgId: number, patientId: number, now: Date) {
  const r = await db.execute(sql`
    SELECT COUNT(*)::int AS c,
           COALESCE(SUM(fee_charged_amount), 0)::numeric AS total
      FROM vc_appointments
     WHERE org_id = ${orgId}
       AND patient_id = ${patientId}
       AND subscription_covered = FALSE
       AND scheduled_at >= ${now.toISOString()}::timestamptz - INTERVAL '30 days'
  `);
  const row = (r as unknown as { rows: Array<{ c: number; total: string | number }> }).rows[0];
  return {
    consultationsLast30Days: Number(row?.c ?? 0),
    totalSpent: Number(row?.total ?? 0),
  };
}

/**
 * Pick the cheapest active plan in the org that grants ≥`minVisits`
 * visits in its cycle. Used by the upsell trigger so we can offer a
 * concrete tier instead of "subscribe to a plan!".
 */
export async function suggestCheapestPlanFor(orgId: number, minVisits: number) {
  const plans = await listPlans(orgId, { includeInactive: false });
  const candidates = plans.filter(
    (p) => p.visitsPerCycle == null || p.visitsPerCycle >= minVisits,
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => Number(a.priceAmount) - Number(b.priceAmount));
  return candidates[0]!;
}

/* ──────────────────────────── Lookups for routes ──────────────────────────── */

export async function listSubscriptionsForOrg(orgId: number, opts: { patientId?: number } = {}) {
  const conds = [eq(vcPatientSubscriptionsTable.orgId, orgId)];
  if (opts.patientId != null) conds.push(eq(vcPatientSubscriptionsTable.patientId, opts.patientId));
  return db
    .select()
    .from(vcPatientSubscriptionsTable)
    .where(and(...conds))
    .orderBy(desc(vcPatientSubscriptionsTable.id))
    .limit(500);
}

export async function getSubscriptionById(orgId: number, id: number) {
  const [row] = await db
    .select()
    .from(vcPatientSubscriptionsTable)
    .where(
      and(eq(vcPatientSubscriptionsTable.orgId, orgId), eq(vcPatientSubscriptionsTable.id, id)),
    )
    .limit(1);
  return row ?? null;
}

export async function getSubscriptionByPaymentIntentId(intentId: number) {
  const [row] = await db
    .select()
    .from(vcPatientSubscriptionsTable)
    .where(eq(vcPatientSubscriptionsTable.paymentRef, `intent:${intentId}`))
    .limit(1);
  return row ?? null;
}

/* ──────────────────────────── Misc ──────────────────────────── */

export async function getPatientContact(patientId: number) {
  const [row] = await db
    .select({
      id: patientsTable.id,
      name: patientsTable.firstName,
      email: patientsTable.email,
      phone: patientsTable.phone,
    })
    .from(patientsTable)
    .where(eq(patientsTable.id, patientId))
    .limit(1);
  return row ?? null;
}

export async function countActiveAppointmentsToday(orgId: number, patientId: number) {
  const r = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(vcAppointmentsTable)
    .where(
      and(
        eq(vcAppointmentsTable.orgId, orgId),
        eq(vcAppointmentsTable.patientId, patientId),
        sql`scheduled_at::date = CURRENT_DATE`,
      ),
    );
  return Number(r[0]?.count ?? 0);
}

// Tests reach for the default org id directly.
export const __testing = { ORG_DEFAULT };

/**
 * Register the VC subscription pause/resume handler against the
 * module-toggles registry. Idempotent: re-imports of this module
 * (e.g. test-process recycling) won't double-register.
 *
 * The handler treats `vc` flipping off as a pause (snapshot
 * `paused_at`) and `vc` flipping on as a resume (extend `end_date`
 * by exact downtime). Other module keys are ignored.
 */
let toggleHandlerRegistered = false;
export function registerVcSubscriptionToggleHandler(): void {
  if (toggleHandlerRegistered) return;
  toggleHandlerRegistered = true;
  // Lazy import so this file stays free of cycles when the
  // module-toggles service is later imported by other VC code.
  void import("../module-toggles").then(({ onModuleToggleChange }) => {
    onModuleToggleChange(async (event) => {
      if (event.moduleKey !== "vc") return;
      if (event.isEnabled === event.prevEnabled) return;
      try {
        if (!event.isEnabled) {
          await pauseSubscriptions(event.orgId, event.branchId);
        } else {
          await resumeSubscriptions(event.orgId, event.branchId);
        }
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error("[VC Subs] pause/resume on toggle change failed:", e);
      }
    });
  });
}
