import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { upsertAdminAlert, resolveAdminAlert } from "./admin-alerts";

type ExecResult = { rowCount?: number | null };

export const UNASSIGNED_OT_ROOMS_ALERT_CODE = "ot_rooms_unassigned_branch";

/**
 * Inspect ot_rooms for any rows with NULL branch_id and either raise (or
 * refresh) an admin alert listing them, or resolve a previously-raised
 * alert when none remain. Safe to call repeatedly.
 */
export async function publishUnassignedOtRoomsAlert(): Promise<number> {
  const otTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='ot_rooms'
  `);
  if (otTbl.rows.length === 0) return 0;
  const branchCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name='ot_rooms' AND column_name='branch_id'
  `);
  if (branchCol.rows.length === 0) {
    await resolveAdminAlert(UNASSIGNED_OT_ROOMS_ALERT_CODE);
    return 0;
  }

  const r = await db.execute(sql`
    SELECT id, name FROM ot_rooms WHERE branch_id IS NULL ORDER BY id ASC
  `);
  const rooms = r.rows.map(row => {
    const x = row as { id: number; name: string };
    return { id: Number(x.id), name: String(x.name) };
  });

  if (rooms.length === 0) {
    await resolveAdminAlert(UNASSIGNED_OT_ROOMS_ALERT_CODE);
    return 0;
  }

  await upsertAdminAlert({
    code: UNASSIGNED_OT_ROOMS_ALERT_CODE,
    title: `${rooms.length} operating theater room(s) are not assigned to a branch`,
    severity: "warning",
    payload: {
      count: rooms.length,
      rooms,
      remediationUrl: "/operation-theater",
    },
  });
  return rooms.length;
}

let recurringStarted = false;
const RECHECK_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Re-check unassigned OT rooms every 30 minutes so the admin alert stays
 * fresh (and gets cleared) without requiring a restart. Idempotent — only
 * the first call schedules the interval.
 */
export function startUnassignedOtRoomsAlertScheduler(): void {
  if (recurringStarted) return;
  recurringStarted = true;
  const tick = () =>
    publishUnassignedOtRoomsAlert().catch(e =>
      console.error("[OT Branch Bootstrap] Recurring alert check failed:", e),
    );
  const t = setInterval(tick, RECHECK_INTERVAL_MS);
  if (typeof t.unref === "function") t.unref();
}

/**
 * Task #1166: the ot_rooms.branch_id column / index / backfill / NOT NULL
 * hardening this function used to run at boot now lives in a versioned Drizzle
 * migration (lib/db/drizzle/0028_ot_room_branch_scoping.sql).
 *
 * The runtime, non-DDL behaviour stays here: surface any rooms still missing a
 * branch as an admin alert (or clear a stale one) and keep the recurring
 * re-check scheduler running.
 */
export async function bootstrapOtRoomBranchColumn(): Promise<void> {
  await publishUnassignedOtRoomsAlert().catch(e =>
    console.error("[OT Branch] Initial alert publish failed:", e),
  );
  startUnassignedOtRoomsAlertScheduler();
}
