import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";

// Chip-author hide-notification email digest (Task #970).

const sendMailMock = vi.fn(async (_msg: { to: string | string[]; subject: string; text: string }) => true);
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: (msg: { to: string | string[]; subject: string; text: string }) => sendMailMock(msg),
  getMailTransport: () => null,
}));

const TAG = `__svdv970d__${process.pid}`;
const ORG_ID = 991_970;

interface ExecResult<T = Record<string, unknown>> { rows: T[] }
async function exec<T = Record<string, unknown>>(q: SQL): Promise<ExecResult<T>> {
  return (await db.execute(q)) as unknown as ExecResult<T>;
}

let authorId = 0;
let peerOneId = 0;
let peerTwoId = 0;
const authorEmail = `${TAG}-author@example.com`;

beforeAll(async () => {
  const sv = await import("../services/public-api/saved-views");
  await sv.bootstrapSavedViews();

  const ua = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active, email)
    VALUES (${`${TAG}-author`}, 'x', 'Author Person', 'org_admin', NULL, true, ${authorEmail}) RETURNING id
  `);
  authorId = Number(ua.rows[0]!.id);
  const u1 = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-peer1`}, 'x', 'Peer One', 'org_admin', NULL, true) RETURNING id
  `);
  peerOneId = Number(u1.rows[0]!.id);
  const u2 = await exec<{ id: number }>(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, is_active)
    VALUES (${`${TAG}-peer2`}, 'x', 'Peer Two', 'org_admin', NULL, true) RETURNING id
  `);
  peerTwoId = Number(u2.rows[0]!.id);

  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM auth_users WHERE id IN (${authorId}, ${peerOneId}, ${peerTwoId})`);
  } catch { /* best-effort */ }
});

beforeEach(async () => {
  sendMailMock.mockClear();
  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
});

async function seedHide(actorUserId: number, actorName: string, viewName: string, reason: string | null) {
  await exec(sql`
    INSERT INTO webhook_shared_view_events
      (org_id, actor_user_id, actor_name, view_name, action,
       target_user_id, hide_reason, snapshot_is_backfilled)
    VALUES
      (${ORG_ID}, ${actorUserId}, ${actorName}, ${viewName}, 'hidden_by',
       ${authorId}, ${reason}, false)
  `);
}

describe("Task #970: hide-notification email digest", () => {
  it("emits one email per (author, chip) and renders the reason inline when present", async () => {
    await seedHide(peerOneId, "Peer One", "Quarterly chip", "duplicates Acme");
    const { runSharedViewHideDigest } = await import("../services/public-api/saved-views-hide-digest");
    const result = await runSharedViewHideDigest({ orgId: ORG_ID });

    expect(result.groups).toBe(1);
    expect(result.sent).toBe(1);
    expect(sendMailMock).toHaveBeenCalledTimes(1);

    const msg = sendMailMock.mock.calls[0]![0];
    expect(msg.to).toBe(authorEmail);
    expect(msg.subject).toContain("Quarterly chip");
    // Body lists the hider's name AND their reason — the reason
    // text appears verbatim and the "no reason given" fallback
    // does NOT appear because the reason is present.
    expect(msg.text).toContain("Peer One");
    expect(msg.text).toContain("duplicates Acme");
    expect(msg.text).not.toContain("no reason given");
  });

  it("omits the reason text and falls back to 'no reason given' when hide_reason is null", async () => {
    await seedHide(peerOneId, "Peer One", "Null-reason chip", null);
    const { runSharedViewHideDigest } = await import("../services/public-api/saved-views-hide-digest");
    const result = await runSharedViewHideDigest({ orgId: ORG_ID });

    expect(result.sent).toBe(1);
    const msg = sendMailMock.mock.calls[0]![0];
    expect(msg.text).toContain("Peer One");
    // The fallback renders so the body still lists each hider.
    expect(msg.text).toContain("no reason given");
  });

  it("groups multiple new hiders of the same chip into one email, listing each name+reason", async () => {
    await seedHide(peerOneId, "Peer One", "Group chip", "duplicates Acme");
    await seedHide(peerTwoId, "Peer Two", "Group chip", null);
    const { runSharedViewHideDigest } = await import("../services/public-api/saved-views-hide-digest");
    const result = await runSharedViewHideDigest({ orgId: ORG_ID });

    expect(result.groups).toBe(1);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const msg = sendMailMock.mock.calls[0]![0];
    // Both hiders listed; reason for Peer One present; Peer Two
    // gets the "no reason given" fallback.
    expect(msg.text).toContain("Peer One: duplicates Acme");
    expect(msg.text).toContain("Peer Two: no reason given");
  });

  it("end-to-end: real setSharedViewPref hide path emits an event the digest then turns into an email", async () => {
    const sv = await import("../services/public-api/saved-views");
    const viewName = "E2E hide chip";
    await exec(sql`DELETE FROM ${sql.identifier(sv.getSavedViewsTable())} WHERE org_id = ${ORG_ID} AND name = ${viewName}`);
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND name = ${viewName}`);
    await exec(sql`
      INSERT INTO ${sql.identifier(sv.getSavedViewsTable())}
        (org_id, user_id, name, scope, sub_sort, min_mb, min_rows, sub_url_query, notify_on_hide)
      VALUES (${ORG_ID}, ${authorId}, ${viewName}, 'org', NULL, '', '', '', true)
    `);
    await sv.setSharedViewPref({
      orgId: ORG_ID,
      userId: peerOneId,
      name: viewName,
      hidden: true,
      hideReason: "duplicates Acme",
    });
    const evResult = await sv.listSharedViewEvents({ orgId: ORG_ID, targetedFor: authorId });
    expect(evResult.events.some((e) => e.action === "hidden_by" && e.viewName === viewName)).toBe(true);

    const { runSharedViewHideDigest } = await import("../services/public-api/saved-views-hide-digest");
    const result = await runSharedViewHideDigest({ orgId: ORG_ID });
    expect(result.sent).toBe(1);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const msg = sendMailMock.mock.calls[0]![0];
    expect(msg.to).toBe(authorEmail);
    expect(msg.subject).toContain(viewName);
    expect(msg.text).toContain("duplicates Acme");
    expect(msg.text).not.toContain("no reason given");

    await exec(sql`DELETE FROM ${sql.identifier(sv.getSavedViewsTable())} WHERE org_id = ${ORG_ID} AND name = ${viewName}`);
    await exec(sql`DELETE FROM webhook_shared_view_prefs WHERE org_id = ${ORG_ID} AND name = ${viewName}`);
  });

  it("does not email pre-existing hidden_by rows that exist before notified_at was introduced", async () => {
    // Simulate the pre-migration state: insert a hidden_by row, drop
    // the notified_at column, then re-bootstrap. The migration's
    // backfill should mark the legacy row handled so the digest
    // skips it instead of flooding authors after a deploy.
    await exec(sql`
      INSERT INTO webhook_shared_view_events
        (org_id, actor_user_id, actor_name, view_name, action,
         target_user_id, hide_reason, snapshot_is_backfilled)
      VALUES (${ORG_ID}, ${peerOneId}, 'Peer One', 'Legacy chip', 'hidden_by',
              ${authorId}, 'old reason', false)
    `);
    await exec(sql`ALTER TABLE webhook_shared_view_events DROP COLUMN IF EXISTS notified_at`);
    const sv = await import("../services/public-api/saved-views");
    sv.__resetSavedViewsBootstrapForTests?.();
    await sv.bootstrapSavedViews();
    const after = await exec<{ notified_at: string | null }>(sql`
      SELECT notified_at FROM webhook_shared_view_events
       WHERE org_id = ${ORG_ID} AND view_name = 'Legacy chip'
    `);
    expect(after.rows[0]!.notified_at).not.toBeNull();

    const { runSharedViewHideDigest } = await import("../services/public-api/saved-views-hide-digest");
    const result = await runSharedViewHideDigest({ orgId: ORG_ID });
    expect(result.sent).toBe(0);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("is idempotent: a second run does not re-send already-notified events", async () => {
    await seedHide(peerOneId, "Peer One", "Idempotent chip", "noisy");
    const { runSharedViewHideDigest } = await import("../services/public-api/saved-views-hide-digest");
    const first = await runSharedViewHideDigest({ orgId: ORG_ID });
    expect(first.sent).toBe(1);
    sendMailMock.mockClear();
    const second = await runSharedViewHideDigest({ orgId: ORG_ID });
    expect(second.groups).toBe(0);
    expect(sendMailMock).not.toHaveBeenCalled();
  });
});
