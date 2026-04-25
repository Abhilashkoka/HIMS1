import "./setup";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("../services/email", () => ({
  isEmailConfigured: () => true,
  sendMail: vi.fn(async () => true),
  getMailTransport: () => null,
}));

import * as emailService from "../services/email";
const sentMail = emailService.sendMail as unknown as ReturnType<typeof vi.fn>;

import { db, pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  collectPurgerActivity,
  getPurgerDigestRecipients,
  getPurgerDigestSettings,
  listPurgerDigestLog,
  runPurgerDigest,
  updatePurgerDigestSettings,
} from "../services/webhook-purger-digest";

const TAG = `__pdtest__${process.pid}`;
const userEmail = `${TAG}-fin@example.com`;
const otherOrgUserEmail = `${TAG}-fin2@example.com`;
let orgId = 0;
let otherOrgId = 0;
let userId = 0;
let otherUserId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  // Importing the app triggers webhook bootstrap (creates webhook_purge_runs +
  // webhook_shared_view_events_purge_history).
  await import("../app");

  // Ensure the purger history tables actually exist before we seed into
  // them — bootstrap runs asynchronously during app import.
  for (let i = 0; i < 30; i++) {
    const r = await db.execute(sql`
      SELECT
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_purge_runs') AS d,
        (SELECT 1 FROM information_schema.tables WHERE table_name='webhook_shared_view_events_purge_history') AS s
    `);
    const row = r.rows[0] as { d: number | null; s: number | null };
    if (row?.d && row?.s) break;
    await new Promise(res => setTimeout(res, 100));
  }

  const oa = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org`}, ${`${TAG}O`}, true) RETURNING id
  `);
  orgId = Number((oa.rows[0] as any).id);

  const ua = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES (${orgId}, ${`${TAG}-fin`}, 'x', 'Finance', ${userEmail}, 'finance_manager', true)
    RETURNING id
  `);
  userId = Number((ua.rows[0] as any).id);

  // Second org with its own finance lead — used to assert that the
  // global purger digest never leaks org A's recipient email into
  // org B's inbox (or vice versa) via a shared `To` header.
  const ob = await exec(sql`
    INSERT INTO auth_organizations (name, short_code, is_active)
    VALUES (${`${TAG}-org2`}, ${`${TAG}P`}, true) RETURNING id
  `);
  otherOrgId = Number((ob.rows[0] as any).id);
  const ub = await exec(sql`
    INSERT INTO auth_users (org_id, username, password_hash, full_name, email, role, is_active)
    VALUES (${otherOrgId}, ${`${TAG}-fin2`}, 'x', 'Finance B', ${otherOrgUserEmail}, 'finance_manager', true)
    RETURNING id
  `);
  otherUserId = Number((ub.rows[0] as any).id);

  // Seed purger run rows: a recent successful tick + a recent failed tick
  // for delivery-body, and one recent successful shared-view-events tick.
  await pool.query(
    `INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '1 hour', 100, 50, true, NULL),
            (NOW() - INTERVAL '2 hours', 0, 5, false, $1)`,
    [`${TAG}-boom`],
  );
  await pool.query(
    `INSERT INTO webhook_shared_view_events_purge_history
       (ran_at, cleared, duration_ms, success, error)
     VALUES (NOW() - INTERVAL '90 minutes', 7, 12, true, NULL)`,
  );
});

afterAll(async () => {
  await pool.query(`DELETE FROM webhook_purge_runs WHERE error = $1`, [`${TAG}-boom`]);
  // Best-effort: prune log rows created during the test.
  await db.execute(sql`
    DELETE FROM webhook_purger_digest_log
     WHERE period_id LIKE ${`${TAG}%`}
  `);
  await exec(sql`DELETE FROM auth_users WHERE username LIKE ${`${TAG}-%`}`);
  await exec(sql`DELETE FROM auth_organizations WHERE short_code LIKE ${`${TAG}%`}`);
});

describe("webhook purger digest activity collection", () => {
  it("aggregates the previous 24h of ticks across both purger types", async () => {
    const to = new Date();
    const from = new Date(to.getTime() - 24 * 60 * 60 * 1000);
    const a = await collectPurgerActivity(from, to);
    expect(a.deliveryBody.ticks).toBeGreaterThanOrEqual(2);
    expect(a.deliveryBody.cleared).toBeGreaterThanOrEqual(100);
    expect(a.deliveryBody.failures).toBeGreaterThanOrEqual(1);
    expect(a.sharedViewEvents.ticks).toBeGreaterThanOrEqual(1);
    expect(a.sharedViewEvents.cleared).toBeGreaterThanOrEqual(7);
  });
});

describe("webhook purger digest recipient resolution", () => {
  it("includes the seeded finance lead", async () => {
    const r = await getPurgerDigestRecipients([]);
    expect(r).toContain(userEmail.toLowerCase());
  });

  it("unions in operator-configured extras and dedupes case-insensitively", async () => {
    const r = await getPurgerDigestRecipients(["Ops@Example.COM", userEmail.toUpperCase()]);
    expect(r).toContain("ops@example.com");
    expect(r).toContain(userEmail.toLowerCase());
    // No dupes from case differences
    expect(r.filter(e => e === userEmail.toLowerCase())).toHaveLength(1);
  });
});

describe("webhook purger digest settings persistence", () => {
  let originalEnabled = true;
  let originalHour = 7;
  let originalMinute = 0;
  let originalTz = "UTC";
  let originalExtras: string[] = [];

  beforeAll(async () => {
    const cur = await getPurgerDigestSettings();
    originalEnabled = cur.enabled;
    originalHour = cur.hourOfDay;
    originalMinute = cur.minuteOfHour;
    originalTz = cur.timezone;
    originalExtras = cur.extraRecipients;
  });

  afterAll(async () => {
    await updatePurgerDigestSettings({
      enabled: originalEnabled,
      hourOfDay: originalHour,
      minuteOfHour: originalMinute,
      timezone: originalTz,
      extraRecipients: originalExtras,
    });
  });

  it("normalises and persists extra recipients", async () => {
    const u = await updatePurgerDigestSettings({
      extraRecipients: ["Ops@Example.COM", "  finance-watch@example.com  ", "not-an-email"],
    });
    expect(u.extraRecipients).toEqual([
      "finance-watch@example.com",
      "ops@example.com",
    ]);
    const re = await getPurgerDigestSettings();
    expect(re.extraRecipients).toEqual([
      "finance-watch@example.com",
      "ops@example.com",
    ]);
  });

  it("rejects an invalid timezone", async () => {
    await expect(
      updatePurgerDigestSettings({ timezone: "Mars/Olympus_Mons" }),
    ).rejects.toThrow(/Unknown timezone/);
  });
});

describe("webhook purger digest force-send", () => {
  it("sends a digest, writes a log row and reports the recipient count", async () => {
    sentMail.mockClear();
    await updatePurgerDigestSettings({ extraRecipients: ["ops@example.com"] });

    const r = await runPurgerDigest({ force: true });
    expect(r.status).toBe("sent");
    // Org A's finance lead + Org B's finance lead + ops extra = at least 3
    expect(r.recipientCount).toBeGreaterThanOrEqual(3);

    // Each recipient must receive their own send so that one tenant's
    // admin email never appears in another tenant's `To` header. Verify:
    //   1. sendMail was called once per resolved recipient.
    //   2. Each call's `to` is a single address (string or 1-element array),
    //      never a multi-address list.
    //   3. Both org A's user, org B's user and the ops extra each got
    //      exactly one delivery, with no recipient receiving someone else's
    //      address in their To header.
    expect(sentMail.mock.calls.length).toBe(r.recipientCount);
    const recipientsFlat: string[] = [];
    for (const call of sentMail.mock.calls) {
      const arg = (call as unknown as Array<{ to: string | string[]; subject: string }>)[0];
      const toList = Array.isArray(arg.to) ? arg.to : [arg.to];
      expect(toList.length).toBe(1);
      expect(arg.subject).toContain("Webhook purger");
      recipientsFlat.push(toList[0]!);
    }
    expect(recipientsFlat).toContain("ops@example.com");
    expect(recipientsFlat).toContain(userEmail.toLowerCase());
    expect(recipientsFlat).toContain(otherOrgUserEmail.toLowerCase());
    // No recipient appears more than once (UNION-deduped earlier).
    expect(new Set(recipientsFlat).size).toBe(recipientsFlat.length);

    const log = await listPurgerDigestLog(20);
    const today = new Date().toISOString().slice(0, 10);
    const todays = log.filter(e => e.digestDate === today && (e.status === "sent" || e.status === "sent_partial"));
    expect(todays.length).toBeGreaterThanOrEqual(1);
  });
});
