import "./setup";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";

// Task #435 — `backfillSharedViewEventSnapshots` populates
// `webhook_shared_view_events.filters_snapshot` for legacy rows that
// pre-date Task #359 by copying the CURRENT filters off the matching
// live `webhook_saved_views` row. Without this backfill, the audit
// panel renders pre-deploy edits with no filter summary AND its
// Apply button silently falls back to the live chip — exactly the
// friction Task #359 was supposed to remove.
//
// We exercise the function directly (rather than going through a
// route) because there is no public endpoint — bootstrap calls it
// once per process at startup.

const TAG = `__svev435__${process.pid}`;
const ORG_ID = 991_435;

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: SQL): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

let savedViewsTable = "webhook_saved_views";
let actorUserId = 0;

beforeAll(async () => {
  const sv = await import("../services/public-api/saved-views");
  await sv.bootstrapSavedViews();
  savedViewsTable = sv.getSavedViewsTable();

  const u = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-actor`}, 'x', ${"Backfill Bailey"}, 'org_admin', NULL, true)
    RETURNING id
  `);
  actorUserId = Number(u.rows[0]!.id);
});

afterAll(async () => {
  try {
    await exec(sql`
      DELETE FROM ${sql.identifier(savedViewsTable)}
      WHERE org_id = ${ORG_ID}
    `);
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM auth_users WHERE id = ${actorUserId}`);
  } catch { /* best-effort */ }
});

async function clearOrgState(): Promise<void> {
  await exec(sql`
    DELETE FROM ${sql.identifier(savedViewsTable)}
    WHERE org_id = ${ORG_ID}
  `);
  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
}

async function insertSharedView(opts: {
  name: string;
  subSort: string | null;
  minMb: string;
  minRows: string;
  subUrlQuery: string;
}): Promise<void> {
  await exec(sql`
    INSERT INTO ${sql.identifier(savedViewsTable)}
      (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, sort_order, scope)
    VALUES
      (${ORG_ID}, ${actorUserId}, ${opts.name}, ${opts.subSort},
       ${opts.minMb}, ${opts.minRows}, ${opts.subUrlQuery}, 0, 'org')
  `);
}

async function insertLegacyEvent(opts: {
  viewName: string;
  action: "updated" | "deleted";
}): Promise<number> {
  // Insert a row WITHOUT a snapshot, simulating a pre-Task-#359 event.
  // Going through the table directly rather than `recordSharedViewEvent`
  // because the helper would still write NULL snapshots for callers
  // that omit the field — both shapes are equivalent for backfill
  // purposes, but a direct INSERT keeps the test independent of the
  // helper's write contract.
  const r = await exec<{ id: number }>(sql`
    INSERT INTO webhook_shared_view_events
      (org_id, actor_user_id, actor_name, view_name, action, filters_snapshot)
    VALUES
      (${ORG_ID}, ${actorUserId}, ${"Backfill Bailey"},
       ${opts.viewName}, ${opts.action}, NULL)
    RETURNING id
  `);
  return Number(r.rows[0]!.id);
}

async function readSnapshot(eventId: number): Promise<unknown> {
  const r = await exec<{ filters_snapshot: unknown }>(sql`
    SELECT filters_snapshot FROM webhook_shared_view_events WHERE id = ${eventId}
  `);
  const raw = r.rows[0]?.filters_snapshot;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    try { return JSON.parse(raw); } catch { return null; }
  }
  return raw;
}

// Task #439: read the per-row provenance flag so the tests can assert
// the backfill stamps `snapshot_is_backfilled = true` at write time
// (not inferred at read time) and that an event-time insert leaves
// the column FALSE — i.e. the distinction survives a re-run of the
// backfill.
async function readSnapshotIsBackfilled(eventId: number): Promise<boolean> {
  const r = await exec<{ snapshot_is_backfilled: boolean | null }>(sql`
    SELECT snapshot_is_backfilled FROM webhook_shared_view_events WHERE id = ${eventId}
  `);
  return r.rows[0]?.snapshot_is_backfilled === true;
}

describe("Task #435: backfillSharedViewEventSnapshots", () => {
  it("populates filters_snapshot from the matching live shared view", async () => {
    await clearOrgState();
    await insertSharedView({
      name: "Backfill view A",
      subSort: "bytes_desc",
      minMb: "10",
      minRows: "5",
      subUrlQuery: "stripe.com",
    });
    const eventId = await insertLegacyEvent({
      viewName: "Backfill view A", action: "updated",
    });
    expect(await readSnapshot(eventId)).toBeNull();
    // Task #439: pre-backfill the row sits at the column DEFAULT
    // (false). Asserting this baseline isolates "the backfill flipped
    // it to true" from "the column defaults to true and we missed it".
    expect(await readSnapshotIsBackfilled(eventId)).toBe(false);

    const sv = await import("../services/public-api/saved-views");
    const updated = await sv.backfillSharedViewEventSnapshots();
    expect(updated).toBeGreaterThanOrEqual(1);

    expect(await readSnapshot(eventId)).toEqual({
      subSort: "bytes_desc",
      minMb: "10",
      minRows: "5",
      subUrlQuery: "stripe.com",
    });
    // Task #439: the same UPDATE that populated the snapshot also
    // stamped `snapshot_is_backfilled = true` so the audit panel can
    // render the "approximated" badge. Captured at write time
    // (not inferred from snapshot+timestamp on the read path), so
    // the column directly reflects the row's provenance.
    expect(await readSnapshotIsBackfilled(eventId)).toBe(true);
  });

  it("leaves snapshot NULL when the matching shared view no longer exists", async () => {
    await clearOrgState();
    // No shared view inserted — only a legacy event whose view has
    // since been deleted. The backfill should NOT invent a snapshot.
    const eventId = await insertLegacyEvent({
      viewName: "Backfill orphan view", action: "deleted",
    });

    const sv = await import("../services/public-api/saved-views");
    await sv.backfillSharedViewEventSnapshots();

    expect(await readSnapshot(eventId)).toBeNull();
  });

  it("is idempotent: never overwrites a snapshot captured at event time", async () => {
    await clearOrgState();
    await insertSharedView({
      name: "Backfill view B",
      subSort: "rows_asc",
      // The LIVE shared view's filters are deliberately different from
      // the snapshot the legacy event already carries. After the
      // backfill, the existing snapshot must remain unchanged — i.e.
      // the WHERE filters_snapshot IS NULL guard is doing its job.
      minMb: "999",
      minRows: "999",
      subUrlQuery: "live.example.com",
    });
    // A row written BEFORE backfill ran but WITH a snapshot of its
    // own (e.g. recorded by a post-#359 deploy). We model this by
    // inserting the row directly with a non-null snapshot.
    const captured = {
      subSort: "bytes_desc",
      minMb: "1",
      minRows: "1",
      subUrlQuery: "captured.example.com",
    };
    const r = await exec<{ id: number }>(sql`
      INSERT INTO webhook_shared_view_events
        (org_id, actor_user_id, actor_name, view_name, action, filters_snapshot)
      VALUES
        (${ORG_ID}, ${actorUserId}, ${"Backfill Bailey"},
         ${"Backfill view B"}, ${"updated"},
         ${JSON.stringify(captured)}::jsonb)
      RETURNING id
    `);
    const eventId = Number(r.rows[0]!.id);

    const sv = await import("../services/public-api/saved-views");
    await sv.backfillSharedViewEventSnapshots();
    // Re-run to prove a second invocation is also a no-op for this row.
    await sv.backfillSharedViewEventSnapshots();

    expect(await readSnapshot(eventId)).toEqual(captured);
    // Task #439: the idempotency guarantee also covers the new
    // provenance flag — a row that already had a real snapshot must
    // never be re-stamped as "approximated", even after multiple
    // backfill runs. The WHERE clause's `filters_snapshot IS NULL`
    // guard is what enforces this; the assertion locks the
    // behaviour in so a future refactor of the UPDATE can't quietly
    // mark all rows backfilled.
    expect(await readSnapshotIsBackfilled(eventId)).toBe(false);
  });

  it("skips events whose matching saved view is scope='user' (personal chips never log audit events but the WHERE guard must still hold)", async () => {
    await clearOrgState();
    // Insert a personal saved view with the same name as a legacy
    // event. The backfill must NOT match it because audit events only
    // exist for shared views — joining against a personal row would
    // surface an unrelated user's filters as the snapshot.
    await exec(sql`
      INSERT INTO ${sql.identifier(savedViewsTable)}
        (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, sort_order, scope)
      VALUES
        (${ORG_ID}, ${actorUserId}, ${"Backfill view C"}, ${"bytes_asc"},
         ${"42"}, ${"42"}, ${"personal.example.com"}, 0, 'user')
    `);
    const eventId = await insertLegacyEvent({
      viewName: "Backfill view C", action: "updated",
    });

    const sv = await import("../services/public-api/saved-views");
    await sv.backfillSharedViewEventSnapshots();

    expect(await readSnapshot(eventId)).toBeNull();
  });

  it("preserves NULL subSort in the JSON snapshot (route's parseSnapshot accepts it)", async () => {
    await clearOrgState();
    await insertSharedView({
      name: "Backfill view D",
      subSort: null,
      minMb: "",
      minRows: "",
      subUrlQuery: "",
    });
    const eventId = await insertLegacyEvent({
      viewName: "Backfill view D", action: "updated",
    });

    const sv = await import("../services/public-api/saved-views");
    await sv.backfillSharedViewEventSnapshots();

    // jsonb_build_object emits SQL NULL as JSON null, which parseSnapshot
    // explicitly tolerates for the subSort field. The other three are
    // empty strings — the documented "no filter" sentinel.
    expect(await readSnapshot(eventId)).toEqual({
      subSort: null,
      minMb: "",
      minRows: "",
      subUrlQuery: "",
    });
  });
});
