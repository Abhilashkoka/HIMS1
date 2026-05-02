/**
 * VC slot service — doctor-side availability CRUD.
 *
 * Slots are the publishable units patients book against. The booking
 * flow uses row-locking on `vc_slots` (see `appointments.ts`) so the
 * status machine here only writes through the public CRUD; the
 * compare-and-swap from `open` → `booked` happens inside the booking
 * transaction.
 *
 * Recurring rules expand client-side into the requested date range
 * and are written via `createSlots` in a single insert with a shared
 * `recurrence_key` so a later "cancel the whole series" call can
 * target every produced row.
 */
import { db, vcSlotsTable } from "@workspace/db";
import { and, eq, gte, lte, inArray, asc, sql } from "drizzle-orm";
import type { BranchScope } from "../../lib/branch-scope";
import { branchScopeWhereNullable } from "../../lib/branch-scope";

export interface CreateSlotInput {
  doctorId: number;
  slotDate: string; // YYYY-MM-DD
  startAt: Date;
  endAt: Date;
  durationMins?: number;
  feeAmount?: string | number | null;
  currency?: string;
  recurrenceKey?: string | null;
  notes?: string | null;
}

export interface CreateSlotsContext {
  orgId: number;
  branchId: number | null;
}

export async function createSlots(
  ctx: CreateSlotsContext,
  inputs: CreateSlotInput[],
): Promise<number[]> {
  if (inputs.length === 0) return [];
  const rows = await db
    .insert(vcSlotsTable)
    .values(
      inputs.map((s) => ({
        orgId: ctx.orgId,
        branchId: ctx.branchId,
        doctorId: s.doctorId,
        slotDate: s.slotDate,
        startAt: s.startAt,
        endAt: s.endAt,
        durationMins: s.durationMins ?? 15,
        feeAmount: s.feeAmount != null ? String(s.feeAmount) : null,
        currency: s.currency ?? "INR",
        recurrenceKey: s.recurrenceKey ?? null,
        notes: s.notes ?? null,
        status: "open",
      })),
    )
    .returning({ id: vcSlotsTable.id });
  return rows.map((r) => r.id);
}

export interface ListSlotsFilter {
  orgId: number;
  branchScope: BranchScope;
  doctorId?: number;
  fromDate?: string;
  toDate?: string;
  status?: string;
}

export async function listSlots(filter: ListSlotsFilter) {
  const where = [eq(vcSlotsTable.orgId, filter.orgId)];
  const branchClause = branchScopeWhereNullable(vcSlotsTable.branchId, filter.branchScope);
  if (branchClause) where.push(branchClause);
  if (filter.doctorId) where.push(eq(vcSlotsTable.doctorId, filter.doctorId));
  if (filter.fromDate) where.push(gte(vcSlotsTable.slotDate, filter.fromDate));
  if (filter.toDate) where.push(lte(vcSlotsTable.slotDate, filter.toDate));
  if (filter.status) where.push(eq(vcSlotsTable.status, filter.status));

  return db
    .select()
    .from(vcSlotsTable)
    .where(and(...where))
    .orderBy(asc(vcSlotsTable.startAt))
    .limit(500);
}

export async function cancelSlot(
  orgId: number,
  slotId: number,
  reason?: string,
  branchScope: BranchScope = null,
): Promise<{ updated: number; appointmentsAffected: number }> {
  // We only cancel `open` or `reserved` slots from this path. A `booked`
  // slot with an active appointment must go through the appointment
  // cancellation flow so the patient gets a notification + the row in
  // vc_appointments transitions correctly.
  //
  // The branchScope filter prevents branch-scoped users from cancelling
  // a slot belonging to another branch by ID. `branchScopeWhereNullable`
  // returns `undefined` for org/super admins (scope === null), in which
  // case we drop the clause and behave exactly as before.
  const branchClause = branchScopeWhereNullable(vcSlotsTable.branchId, branchScope);
  const r = await db.execute(sql`
    UPDATE vc_slots
       SET status = 'cancelled',
           updated_at = NOW(),
           notes = COALESCE(notes, '') ||
                   CASE WHEN ${reason ?? ""} = '' THEN '' ELSE E'\n[cancel] ' || ${reason ?? ""} END
     WHERE id = ${slotId}
       AND org_id = ${orgId}
       AND status IN ('open', 'reserved')
       ${branchClause ? sql`AND ${branchClause}` : sql``}
  `);
  // node-postgres returns rowCount in the result envelope.
  const updated = Number((r as unknown as { rowCount?: number }).rowCount ?? 0);
  return { updated, appointmentsAffected: 0 };
}

export async function cancelRecurrence(
  orgId: number,
  recurrenceKey: string,
): Promise<{ updated: number }> {
  const r = await db.execute(sql`
    UPDATE vc_slots
       SET status = 'cancelled', updated_at = NOW()
     WHERE org_id = ${orgId}
       AND recurrence_key = ${recurrenceKey}
       AND status IN ('open', 'reserved')
  `);
  return { updated: Number((r as unknown as { rowCount?: number }).rowCount ?? 0) };
}

export interface UpdateSlotInput {
  feeAmount?: string | number | null;
  currency?: string;
  notes?: string | null;
  durationMins?: number;
}

/**
 * Patch updateable fields on an `open` slot. Refuses to touch slots
 * that are already booked, cancelled, or blocked — those state
 * transitions go through `cancelSlot` / the booking flow instead.
 * Returns the updated row, or `null` if no row matched the
 * (orgId, id, status='open') predicate.
 */
export async function updateSlot(
  orgId: number,
  slotId: number,
  patch: UpdateSlotInput,
  branchScope: BranchScope = null,
) {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.feeAmount !== undefined) {
    set["feeAmount"] = patch.feeAmount == null ? null : String(patch.feeAmount);
  }
  if (patch.currency !== undefined) set["currency"] = patch.currency;
  if (patch.notes !== undefined) set["notes"] = patch.notes;
  if (patch.durationMins !== undefined) set["durationMins"] = patch.durationMins;
  // No-op when only the implicit `updatedAt` would change.
  if (Object.keys(set).length === 1) {
    return getSlotById(orgId, slotId, branchScope);
  }
  // Branch scope: branch-scoped users may only edit slots in their
  // allowed branches (or branchless org-wide slots). Org/super admins
  // pass scope === null and the branch predicate is dropped.
  const branchClause = branchScopeWhereNullable(vcSlotsTable.branchId, branchScope);
  const conds = [
    eq(vcSlotsTable.id, slotId),
    eq(vcSlotsTable.orgId, orgId),
    eq(vcSlotsTable.status, "open"),
  ];
  if (branchClause) conds.push(branchClause);
  const rows = await db
    .update(vcSlotsTable)
    .set(set)
    .where(and(...conds))
    .returning();
  return rows[0] ?? null;
}

export async function getSlotById(
  orgId: number,
  slotId: number,
  branchScope: BranchScope = null,
) {
  const branchClause = branchScopeWhereNullable(vcSlotsTable.branchId, branchScope);
  const conds = [eq(vcSlotsTable.id, slotId), eq(vcSlotsTable.orgId, orgId)];
  if (branchClause) conds.push(branchClause);
  const [row] = await db
    .select()
    .from(vcSlotsTable)
    .where(and(...conds))
    .limit(1);
  return row ?? null;
}

export async function getSlotsByIds(orgId: number, ids: number[]) {
  if (ids.length === 0) return [];
  return db
    .select()
    .from(vcSlotsTable)
    .where(and(inArray(vcSlotsTable.id, ids), eq(vcSlotsTable.orgId, orgId)));
}
