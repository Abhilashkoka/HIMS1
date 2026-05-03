import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";

// Task #462 — daily/weekly opt-in author hide-digest.

const sendMailMock = vi.fn(
  async (_msg: { to: string | string[]; subject: string; text: string }) =>
    true,
);
vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: (msg: { to: string | string[]; subject: string; text: string }) =>
    sendMailMock(msg),
  getMailTransport: () => null,
}));

const TAG = `__svadg462__${process.pid}`;
const ORG_ID = 991_462;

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
    VALUES (${`${TAG}-author`}, 'x', 'Author Person', 'org_admin', NULL, true, ${authorEmail})
    RETURNING id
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

  // Force the digest service's prefs table to bootstrap so the
  // beforeEach DELETE doesn't 42P01 on a fresh schema.
  const dg = await import("../services/public-api/saved-views-author-digest");
  await dg.getAuthorDigestPreference(authorId);
});

afterAll(async () => {
  try {
    await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
    await exec(sql`DELETE FROM webhook_shared_view_author_digest_prefs WHERE user_id IN (${authorId}, ${peerOneId}, ${peerTwoId})`);
    await exec(sql`DELETE FROM auth_users WHERE id IN (${authorId}, ${peerOneId}, ${peerTwoId})`);
  } catch { /* best-effort */ }
});

beforeEach(async () => {
  sendMailMock.mockClear();
  await exec(sql`DELETE FROM webhook_shared_view_events WHERE org_id = ${ORG_ID}`);
  await exec(sql`DELETE FROM webhook_shared_view_author_digest_prefs WHERE user_id IN (${authorId}, ${peerOneId}, ${peerTwoId})`);
  await exec(sql`DELETE FROM webhook_shared_view_author_digest_log WHERE user_id IN (${authorId}, ${peerOneId}, ${peerTwoId})`);
});

async function seedHide(
  actorUserId: number,
  actorName: string,
  viewName: string,
  reason: string | null,
  createdAt?: Date,
) {
  if (createdAt) {
    await exec(sql`
      INSERT INTO webhook_shared_view_events
        (org_id, actor_user_id, actor_name, view_name, action,
         target_user_id, hide_reason, snapshot_is_backfilled, created_at, notified_at)
      VALUES
        (${ORG_ID}, ${actorUserId}, ${actorName}, ${viewName}, 'hidden_by',
         ${authorId}, ${reason}, false, ${createdAt.toISOString()}::timestamptz, NOW())
    `);
  } else {
    await exec(sql`
      INSERT INTO webhook_shared_view_events
        (org_id, actor_user_id, actor_name, view_name, action,
         target_user_id, hide_reason, snapshot_is_backfilled, notified_at)
      VALUES
        (${ORG_ID}, ${actorUserId}, ${actorName}, ${viewName}, 'hidden_by',
         ${authorId}, ${reason}, false, NOW())
    `);
  }
}

describe("Task #462: per-author daily/weekly hide digest", () => {
  it("does not email authors who have not opted in", async () => {
    await seedHide(peerOneId, "Peer One", "Quiet chip", "noisy");
    const { runAuthorHideDigest } = await import(
      "../services/public-api/saved-views-author-digest"
    );
    const r = await runAuthorHideDigest();
    expect(r.considered).toBe(0);
    expect(r.sent).toBe(0);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("emails one summary per opted-in author with all chips/hiders rolled up", async () => {
    const svc = await import(
      "../services/public-api/saved-views-author-digest"
    );
    await svc.setAuthorDigestPreference(authorId, {
      enabled: true,
      frequency: "daily",
    });
    // Anchor watermark to 0 so freshly-seeded events flow through (the
    // setter normally anchors to MAX(id) for first-time opt-in).
    await exec(sql`
      UPDATE webhook_shared_view_author_digest_prefs
         SET last_event_id = 0
       WHERE user_id = ${authorId}
    `);
    await seedHide(peerOneId, "Peer One", "Chip A", "duplicates Acme");
    await seedHide(peerTwoId, "Peer Two", "Chip A", null);
    await seedHide(peerOneId, "Peer One", "Chip B", "stale query");

    const r = await svc.runAuthorHideDigest();
    expect(r.due).toBe(1);
    expect(r.sent).toBe(1);
    expect(r.authors).toEqual([authorId]);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const msg = sendMailMock.mock.calls[0]![0];
    expect(msg.to).toBe(authorEmail);
    expect(msg.subject).toContain("2 of your shared chips");
    // Both chips appear, all three hiders listed.
    expect(msg.text).toContain('"Chip A"');
    expect(msg.text).toContain('"Chip B"');
    expect(msg.text).toContain("Peer One");
    expect(msg.text).toContain("Peer Two");
    expect(msg.text).toContain("duplicates Acme");
    expect(msg.text).toContain("stale query");
    expect(msg.text).toContain("no reason given");
  });

  it("is idempotent: a second run inside the same period does not re-send", async () => {
    const svc = await import(
      "../services/public-api/saved-views-author-digest"
    );
    await svc.setAuthorDigestPreference(authorId, {
      enabled: true,
      frequency: "daily",
    });
    await exec(sql`
      UPDATE webhook_shared_view_author_digest_prefs SET last_event_id = 0 WHERE user_id = ${authorId}
    `);
    await seedHide(peerOneId, "Peer One", "Idempotent chip", "noisy");
    const first = await svc.runAuthorHideDigest();
    expect(first.sent).toBe(1);
    sendMailMock.mockClear();
    const second = await svc.runAuthorHideDigest();
    expect(second.sent).toBe(0);
    // Author was not even due (last_period_id == today).
    expect(second.due).toBe(0);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("only includes events strictly after the watermark on the next period", async () => {
    const svc = await import(
      "../services/public-api/saved-views-author-digest"
    );
    await svc.setAuthorDigestPreference(authorId, {
      enabled: true,
      frequency: "daily",
    });
    await exec(sql`
      UPDATE webhook_shared_view_author_digest_prefs SET last_event_id = 0 WHERE user_id = ${authorId}
    `);
    // Day 1: one hide, send.
    await seedHide(peerOneId, "Peer One", "Day1 chip", "old");
    const day1 = new Date("2026-05-03T09:00:00Z");
    const r1 = await svc.runAuthorHideDigest({ now: day1 });
    expect(r1.sent).toBe(1);
    sendMailMock.mockClear();

    // Day 2: a new hide arrives. The previous one must NOT be in the
    // new email — only the new event is.
    await seedHide(peerOneId, "Peer One", "Day2 chip", "fresh");
    const day2 = new Date("2026-05-04T09:00:00Z");
    const r2 = await svc.runAuthorHideDigest({ now: day2 });
    expect(r2.sent).toBe(1);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const msg = sendMailMock.mock.calls[0]![0];
    expect(msg.text).toContain('"Day2 chip"');
    expect(msg.text).not.toContain('"Day1 chip"');
  });

  it("first-time opt-in anchors the watermark to the current max event id (no backfill flood)", async () => {
    // Pre-seed historical hides BEFORE the author opts in.
    await seedHide(peerOneId, "Peer One", "Old chip 1", "x");
    await seedHide(peerOneId, "Peer One", "Old chip 2", "y");
    const svc = await import(
      "../services/public-api/saved-views-author-digest"
    );
    const pref = await svc.setAuthorDigestPreference(authorId, {
      enabled: true,
      frequency: "daily",
    });
    expect(pref.enabled).toBe(true);
    expect(pref.lastEventId).toBeGreaterThan(0);
    const r = await svc.runAuthorHideDigest();
    // No NEW events since opt-in → due, but no email.
    expect(r.due).toBe(1);
    expect(r.sent).toBe(0);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("respects the per-chip notify_on_hide=false suppression (no event row → no digest entry)", async () => {
    const svc = await import(
      "../services/public-api/saved-views-author-digest"
    );
    await svc.setAuthorDigestPreference(authorId, {
      enabled: true,
      frequency: "daily",
    });
    await exec(sql`
      UPDATE webhook_shared_view_author_digest_prefs SET last_event_id = 0 WHERE user_id = ${authorId}
    `);
    // Only chip A has an event; chip B was opted out at notify_on_hide
    // time, so the route layer never recorded an event for it.
    await seedHide(peerOneId, "Peer One", "Chip A only", "loud");
    const r = await svc.runAuthorHideDigest();
    expect(r.sent).toBe(1);
    const msg = sendMailMock.mock.calls[0]![0];
    expect(msg.text).toContain('"Chip A only"');
    expect(msg.text).not.toContain("Chip B");
  });

  it("weekly frequency uses ISO week period ids and skips a same-week re-run", async () => {
    const svc = await import(
      "../services/public-api/saved-views-author-digest"
    );
    await svc.setAuthorDigestPreference(authorId, {
      enabled: true,
      frequency: "weekly",
    });
    await exec(sql`
      UPDATE webhook_shared_view_author_digest_prefs SET last_event_id = 0 WHERE user_id = ${authorId}
    `);
    await seedHide(peerOneId, "Peer One", "Weekly chip", "old");
    const monday = new Date("2026-04-27T09:00:00Z"); // ISO 2026-W18
    const r1 = await svc.runAuthorHideDigest({ now: monday });
    expect(r1.sent).toBe(1);
    sendMailMock.mockClear();
    const wednesday = new Date("2026-04-29T09:00:00Z"); // same ISO week
    const r2 = await svc.runAuthorHideDigest({ now: wednesday });
    expect(r2.sent).toBe(0);
    expect(r2.due).toBe(0);
  });

  it("a send failure leaves the watermark in place so the next run retries the same events", async () => {
    const svc = await import(
      "../services/public-api/saved-views-author-digest"
    );
    await svc.setAuthorDigestPreference(authorId, {
      enabled: true,
      frequency: "daily",
    });
    await exec(sql`
      UPDATE webhook_shared_view_author_digest_prefs SET last_event_id = 0 WHERE user_id = ${authorId}
    `);
    await seedHide(peerOneId, "Peer One", "Retry chip", "transient");
    sendMailMock.mockImplementationOnce(async () => false);
    const r1 = await svc.runAuthorHideDigest();
    expect(r1.sent).toBe(0);
    expect(r1.skipped).toBe(1);
    sendMailMock.mockClear();
    // Same period — still due because last_period_id was NOT stamped
    // on a failed send.
    const r2 = await svc.runAuthorHideDigest();
    expect(r2.sent).toBe(1);
    const msg = sendMailMock.mock.calls[0]![0];
    expect(msg.text).toContain('"Retry chip"');
  });

  it("opt-out via setAuthorDigestPreference({enabled:false}) silences future digests", async () => {
    const svc = await import(
      "../services/public-api/saved-views-author-digest"
    );
    await svc.setAuthorDigestPreference(authorId, {
      enabled: true,
      frequency: "daily",
    });
    await svc.setAuthorDigestPreference(authorId, { enabled: false });
    await seedHide(peerOneId, "Peer One", "Silenced chip", "x");
    const r = await svc.runAuthorHideDigest();
    expect(r.considered).toBe(0);
    expect(r.sent).toBe(0);
    expect(sendMailMock).not.toHaveBeenCalled();
  });
});
