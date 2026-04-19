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
      remediationUrl: "/operation-theater/rooms",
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
 * Idempotent migration: ensure ot_rooms carries a branch_id column so
 * branch-scoped users only see (and can only book against) operating
 * theaters that belong to their branch. branch_id remains NULLABLE for
 * legacy rows; rooms with NULL branch are treated as org-wide.
 *
 * Backfill is best-effort (mirrors `tpa-branch-bootstrap.ts`):
 *   1. Infer each room's branch from its existing OT bookings' patient
 *      registration branch when unambiguous (all bookings agree).
 *   2. For hospitals with exactly one active branch, fill any remaining
 *      NULL rows with that branch.
 *   3. Once no NULLs remain, promote branch_id to NOT NULL.
 */
export async function bootstrapOtRoomBranchColumn(): Promise<void> {
  await db.execute(sql`ALTER TABLE ot_rooms ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS ot_rooms_branch_id_idx ON ot_rooms(branch_id)`);

  let updated = 0;

  // Step 1: infer branch from OT bookings' patient registration branch when
  // every booking for the room points at the same branch. Ambiguous rooms
  // (bookings spanning multiple branches) are left NULL on purpose.
  const patientBranchCol = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name='patients' AND column_name='registration_branch_id'
  `);
  const otBookingsTbl = await db.execute(sql`
    SELECT 1 FROM information_schema.tables WHERE table_name='ot_bookings'
  `);
  if (patientBranchCol.rows.length > 0 && otBookingsTbl.rows.length > 0) {
    const r: ExecResult = await db.execute(sql`
      UPDATE ot_rooms r SET branch_id = sub.branch_id
      FROM (
        SELECT ob.ot_room_id AS room_id,
               MIN(p.registration_branch_id) AS branch_id,
               COUNT(DISTINCT p.registration_branch_id) AS n
        FROM ot_bookings ob
        JOIN patients p ON p.id = ob.patient_id
        WHERE p.registration_branch_id IS NOT NULL
        GROUP BY ob.ot_room_id
      ) sub
      WHERE r.id = sub.room_id AND r.branch_id IS NULL AND sub.n = 1
    `);
    updated += r.rowCount ?? 0;
  }

  // Step 2: single-branch fallback. If exactly one active branch exists in
  // this deployment, any remaining NULL rooms unambiguously belong to it.
  const branches = await db.execute(sql`
    SELECT id FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 2
  `);
  if (branches.rows.length === 1) {
    const onlyBranchId = Number((branches.rows[0] as { id: number }).id);
    const r: ExecResult = await db.execute(sql`
      UPDATE ot_rooms SET branch_id = ${onlyBranchId} WHERE branch_id IS NULL
    `);
    updated += r.rowCount ?? 0;
  }

  console.log(`[OT Branch Bootstrap] Column ensured; backfilled ${updated} ot_rooms row(s).`);

  // Surface remaining NULLs (or clear a stale alert) for admins, then keep
  // checking on a recurring cadence so the alert stays accurate.
  await publishUnassignedOtRoomsAlert().catch(e =>
    console.error("[OT Branch Bootstrap] Initial alert publish failed:", e),
  );
  startUnassignedOtRoomsAlertScheduler();

  // Step 3: promote to NOT NULL once every row carries a branch. Skip on
  // multi-branch deployments that still have ambiguous rows so startup
  // doesn't fail — operators can backfill manually and restart to enforce.
  const nulls = await db.execute(sql`SELECT COUNT(*)::int AS n FROM ot_rooms WHERE branch_id IS NULL`);
  const remaining = Number((nulls.rows[0] as { n: number })?.n ?? 0);
  if (remaining > 0) {
    console.warn(
      `[OT Branch Bootstrap] ot_rooms still has ${remaining} row(s) with NULL branch_id; ` +
        `leaving column nullable. Backfill these rows and restart to enforce NOT NULL.`,
    );
    return;
  }
  await db.execute(sql`ALTER TABLE ot_rooms ALTER COLUMN branch_id SET NOT NULL`);
  console.log(`[OT Branch Bootstrap] ot_rooms.branch_id is now NOT NULL.`);
}
