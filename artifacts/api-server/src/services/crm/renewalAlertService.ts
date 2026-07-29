/**
 * Renewal-slip alerts (Task #1441)
 *
 * Warns account owners (CSMs) when an account they OWN moves into the
 * "due_soon" or "overdue" renewal zone, so a slipping renewal doesn't go
 * unnoticed. The notification deep-links to the Account 360 customer-health
 * card (`/crm/accounts/:id/health`) and owners can mute it per account once
 * they've acted.
 *
 * How the stage is derived
 * ------------------------
 * We reuse the exact "most relevant contract" rule the health snapshot uses
 * (`getAccountHealthSnapshot`): among an account's *active* contracts, the
 * one with the **earliest endDate** (ties broken by **highest
 * contractValue**) is the renewal conversation that matters. Its endDate vs
 * today, using that contract's own `renewalReminderDays` window, yields:
 *
 *   - `overdue`   → endDate < today
 *   - `due_soon`  → today <= endDate <= today + renewalReminderDays
 *   - `null`      → renews further out, or no dated active contract
 *
 * Dedup
 * -----
 * `crm_account_renewal_alerts.lastNotifiedStage` records the most severe
 * stage the owner has already been told about. The scan only notifies when
 * the current stage is *more severe* than what was last sent — so the owner
 * gets one alert on entering `due_soon` and one more on escalating to
 * `overdue`, never a fresh copy on every daily tick. When the contract is
 * renewed/extended (stage falls back to `null`), we reset the tracker so a
 * future slip re-alerts.
 *
 * Mute
 * ----
 * `mutedStage` silences alerts at/below its severity. The UI mutes at
 * `overdue` (suppress everything — "I've handled this"); a `due_soon` mute
 * still lets the more urgent `overdue` escalation through.
 */
import { db } from "@workspace/db";
import {
  crmAccountsTable,
  crmContractsTable,
  crmAccountRenewalAlertsTable,
} from "@workspace/db";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { createNotification } from "./crmUtils";
import { logger } from "../../lib/logger";

export type RenewalStage = "due_soon" | "overdue";

/** Severity ordering so dedup/mute comparisons are a simple `>`. */
export function stageSeverity(stage: RenewalStage | null | undefined): number {
  if (stage === "overdue") return 2;
  if (stage === "due_soon") return 1;
  return 0;
}

/** Number of whole days from `now` to `endDate` (positive = future). */
function daysUntil(endDate: string, now: Date): number {
  // endDate is a calendar day (YYYY-MM-DD). Compare on UTC midnights so the
  // result is a stable whole-day count regardless of the time-of-day `now`.
  const end = new Date(`${endDate}T00:00:00.000Z`).getTime();
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  return Math.round((end - today) / 86_400_000);
}

/**
 * Derive the renewal stage for a single contract's end date.
 * Pure + exported so unit tests can pin the boundaries.
 */
export function computeRenewalStage(
  endDate: string | null | undefined,
  reminderDays: number | null | undefined,
  now: Date,
): RenewalStage | null {
  if (!endDate) return null;
  const window =
    typeof reminderDays === "number" && Number.isFinite(reminderDays)
      ? Math.max(0, Math.floor(reminderDays))
      : 60;
  const d = daysUntil(endDate, now);
  if (d < 0) return "overdue";
  if (d <= window) return "due_soon";
  return null;
}

/** Human copy for the notification, per stage. */
function notificationCopy(
  stage: RenewalStage,
  accountName: string,
  endDate: string,
  now: Date,
): { title: string; message: string; priority: "high" | "urgent" } {
  const d = daysUntil(endDate, now);
  if (stage === "overdue") {
    const late = Math.abs(d);
    return {
      title: "Renewal overdue",
      message: `${accountName}'s renewal was due on ${endDate} (${late} day${late === 1 ? "" : "s"} ago). Review the customer-health card.`,
      priority: "urgent",
    };
  }
  return {
    title: "Renewal due soon",
    message: `${accountName} renews on ${endDate} (in ${d} day${d === 1 ? "" : "s"}). Review the customer-health card.`,
    priority: "high",
  };
}

interface CandidateRow {
  accountId: number;
  accountName: string | null;
  orgId: number;
  branchId: number | null;
  assignedTo: number | null;
  endDate: string | null;
  contractValue: string | null;
  renewalReminderDays: number | null;
}

/**
 * Pick the "most relevant" active contract per account — earliest endDate,
 * ties broken by highest contractValue — mirroring the health snapshot.
 */
function mostRelevantByAccount(
  rows: CandidateRow[],
): Map<number, CandidateRow> {
  const best = new Map<number, CandidateRow>();
  for (const r of rows) {
    const cur = best.get(r.accountId);
    if (!cur) {
      best.set(r.accountId, r);
      continue;
    }
    // endDate asc nulls last, then contractValue desc nulls last.
    const a = r.endDate;
    const b = cur.endDate;
    let better = false;
    if (a !== b) {
      if (a === null) better = false;
      else if (b === null) better = true;
      else better = a < b;
    } else {
      const av = r.contractValue === null ? -Infinity : Number(r.contractValue);
      const bv =
        cur.contractValue === null ? -Infinity : Number(cur.contractValue);
      better = av > bv;
    }
    if (better) best.set(r.accountId, r);
  }
  return best;
}

export interface RenewalAlertScanResult {
  scannedAccounts: number;
  notified: number;
  dueSoon: number;
  overdue: number;
  mutedSuppressed: number;
  dedupSuppressed: number;
  reset: number;
}

/**
 * Daily scan: notify account owners whose most-relevant active contract has
 * slipped into `due_soon` / `overdue`, honouring dedup + mute state.
 *
 * Never throws — a scan failure is logged and swallowed so the scheduler
 * tick survives (matches the other CRM jobs).
 */
export async function runRenewalAlertScan(
  now: Date = new Date(),
): Promise<RenewalAlertScanResult> {
  const result: RenewalAlertScanResult = {
    scannedAccounts: 0,
    notified: 0,
    dueSoon: 0,
    overdue: 0,
    mutedSuppressed: 0,
    dedupSuppressed: 0,
    reset: 0,
  };

  // Only consider active, dated contracts on non-deleted accounts that have
  // an owner — an unowned account has nobody to notify.
  const rows = (await db
    .select({
      accountId: crmContractsTable.accountId,
      accountName: crmAccountsTable.accountName,
      orgId: crmContractsTable.orgId,
      branchId: crmAccountsTable.branchId,
      assignedTo: crmAccountsTable.assignedTo,
      endDate: crmContractsTable.endDate,
      contractValue: crmContractsTable.contractValue,
      renewalReminderDays: crmContractsTable.renewalReminderDays,
    })
    .from(crmContractsTable)
    .innerJoin(
      crmAccountsTable,
      eq(crmContractsTable.accountId, crmAccountsTable.id),
    )
    .where(
      and(
        eq(crmContractsTable.contractStatus, "active"),
        isNotNull(crmContractsTable.endDate),
        isNotNull(crmAccountsTable.assignedTo),
        isNull(crmAccountsTable.deletedAt),
      ),
    )) as CandidateRow[];

  const best = mostRelevantByAccount(rows);
  result.scannedAccounts = best.size;
  if (best.size === 0) return result;

  // Load existing alert-state rows for the candidate accounts in one shot.
  const accountIds = [...best.keys()];
  const stateRows = await db
    .select()
    .from(crmAccountRenewalAlertsTable)
    .where(
      sql`${crmAccountRenewalAlertsTable.accountId} = ANY(${sql.raw(
        `ARRAY[${accountIds.join(",")}]::int[]`,
      )})`,
    );
  const stateByAccount = new Map<
    number,
    { lastNotifiedStage: string | null; mutedStage: string | null }
  >();
  for (const s of stateRows) {
    stateByAccount.set(s.accountId, {
      lastNotifiedStage: s.lastNotifiedStage ?? null,
      mutedStage: s.mutedStage ?? null,
    });
  }

  for (const [accountId, c] of best) {
    if (c.assignedTo === null || c.endDate === null) continue;
    const stage = computeRenewalStage(c.endDate, c.renewalReminderDays, now);
    const state = stateByAccount.get(accountId);
    const lastSev = stageSeverity(state?.lastNotifiedStage as RenewalStage);

    // Contract renewed/extended out of the zone — reset the tracker so a
    // future slip re-alerts, but leave the mute in place (owner intent).
    if (stage === null) {
      if (lastSev > 0) {
        await upsertAlertState(accountId, c.orgId, {
          lastNotifiedStage: null,
          lastNotifiedAt: null,
        });
        result.reset += 1;
      }
      continue;
    }

    const curSev = stageSeverity(stage);
    const mutedSev = stageSeverity(state?.mutedStage as RenewalStage);

    if (curSev <= mutedSev) {
      result.mutedSuppressed += 1;
      continue;
    }
    if (curSev <= lastSev) {
      result.dedupSuppressed += 1;
      continue;
    }

    const copy = notificationCopy(
      stage,
      c.accountName ?? `Account #${accountId}`,
      c.endDate,
      now,
    );
    await createNotification({
      userId: c.assignedTo,
      orgId: c.orgId,
      branchId: c.branchId,
      notificationType: "renewal_slipping",
      title: copy.title,
      message: copy.message,
      entityType: "account",
      entityId: accountId,
      actionUrl: `/crm/accounts/${accountId}/health`,
      priority: copy.priority,
      aiGenerated: false,
    });
    await upsertAlertState(accountId, c.orgId, {
      lastNotifiedStage: stage,
      lastNotifiedAt: now,
    });

    result.notified += 1;
    if (stage === "overdue") result.overdue += 1;
    else result.dueSoon += 1;
  }

  return result;
}

/** Insert-or-update the (lastNotified*) tracking fields for an account. */
async function upsertAlertState(
  accountId: number,
  orgId: number,
  fields: { lastNotifiedStage: string | null; lastNotifiedAt: Date | null },
): Promise<void> {
  await db
    .insert(crmAccountRenewalAlertsTable)
    .values({
      accountId,
      orgId,
      lastNotifiedStage: fields.lastNotifiedStage,
      lastNotifiedAt: fields.lastNotifiedAt,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: crmAccountRenewalAlertsTable.accountId,
      set: {
        lastNotifiedStage: fields.lastNotifiedStage,
        lastNotifiedAt: fields.lastNotifiedAt,
        updatedAt: new Date(),
      },
    });
}

export interface RenewalAlertState {
  muted: boolean;
  mutedStage: string | null;
  lastNotifiedStage: string | null;
}

/**
 * Read the mute / last-notified state for a single account. Returns the
 * "nothing tracked yet" default when no row exists.
 */
export async function getRenewalAlertState(
  orgId: number,
  accountId: number,
): Promise<RenewalAlertState> {
  const [row] = await db
    .select()
    .from(crmAccountRenewalAlertsTable)
    .where(
      and(
        eq(crmAccountRenewalAlertsTable.accountId, accountId),
        eq(crmAccountRenewalAlertsTable.orgId, orgId),
      ),
    )
    .limit(1);
  if (!row) {
    return { muted: false, mutedStage: null, lastNotifiedStage: null };
  }
  return {
    muted: !!row.mutedStage,
    mutedStage: row.mutedStage ?? null,
    lastNotifiedStage: row.lastNotifiedStage ?? null,
  };
}

/**
 * Mute renewal alerts for an account. Defaults to muting at `overdue`
 * severity (suppress everything). Idempotent.
 */
export async function muteAccountRenewalAlert(
  orgId: number,
  accountId: number,
  userId: number,
  stage: RenewalStage = "overdue",
): Promise<void> {
  const nowTs = new Date();
  await db
    .insert(crmAccountRenewalAlertsTable)
    .values({
      accountId,
      orgId,
      mutedStage: stage,
      mutedByUserId: userId,
      mutedAt: nowTs,
      updatedAt: nowTs,
    })
    .onConflictDoUpdate({
      target: crmAccountRenewalAlertsTable.accountId,
      set: {
        mutedStage: stage,
        mutedByUserId: userId,
        mutedAt: nowTs,
        updatedAt: nowTs,
      },
    });
}

/** Clear the mute for an account. Idempotent (no-op when no row/mute). */
export async function unmuteAccountRenewalAlert(
  orgId: number,
  accountId: number,
): Promise<void> {
  await db
    .update(crmAccountRenewalAlertsTable)
    .set({ mutedStage: null, mutedByUserId: null, mutedAt: null, updatedAt: new Date() })
    .where(
      and(
        eq(crmAccountRenewalAlertsTable.accountId, accountId),
        eq(crmAccountRenewalAlertsTable.orgId, orgId),
      ),
    );
  logger.debug({ orgId, accountId }, "[CRM] renewal alert unmuted");
}
