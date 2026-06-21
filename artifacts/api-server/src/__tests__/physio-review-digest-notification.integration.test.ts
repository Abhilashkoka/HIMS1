/**
 * Integration test for Task #1155:
 * "Notify clinicians when a review becomes overdue" (daily digest).
 *
 * Confirms the J4b daily scheduler tick (`runReviewDigest`):
 *   1. Bundles every overdue + due-today pending review into ONE digest
 *      per clinician, scoped by the review's own `physio_id` (the same
 *      rule `/api/physio/reviews/upcoming` uses) — NOT the episode's
 *      `primary_physio_id`. So a review reassigned to a covering
 *      clinician lands in that clinician's digest.
 *   2. Each per-clinician digest rides both channels (in_app + email)
 *      and carries a `payload.digestItems` array (one {label, url} per
 *      review) that the dispatcher renders as a bulleted list.
 *   3. Reviews with a NULL `physio_id` have nobody to digest, so they
 *      are skipped in the per-clinician arm (and counted in the audit),
 *      but still surface in the admin roll-up.
 *   4. The admin roll-up arm is OFF by default and only fires when the
 *      org opts in via `physioReviewDigestAdminRollup`. When on, every
 *      active org admin gets one email summarising all clinicians.
 *   5. Re-running the same tick on the same UTC day is a no-op — the
 *      per-(org, recipient, type, day) dedup against
 *      `physio_notifications_log` keeps each recipient to one digest
 *      per calendar day.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensurePhysioTables } from "../services/physio/bootstrap";
import { __scheduler } from "../services/physio/scheduler";

const TAG = `1155_${process.pid}`;
const ORG_ID = 1_155_001;
const PATIENT_ID = 1_155_010;
const PHYSIO_A = 1_155_020; // clinician A — gets a 2-review digest
const PHYSIO_B = 1_155_021; // clinician B — gets a 1-review digest
const ADMIN_USER = 1_155_030; // org admin for the roll-up arm

let episodeA1 = 0;
let episodeA2 = 0;
let episodeB = 0;
let episodeNoPhysio = 0;

async function cleanup(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_ai_logs WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_progress_reviews WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID}`);
}

async function setRollup(enabled: boolean): Promise<void> {
  await db.execute(sql`
    UPDATE org_settings
       SET physio_review_digest_admin_rollup = ${enabled}
     WHERE org_id = ${ORG_ID}
  `);
}

beforeAll(async () => {
  await ensurePhysioTables();

  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${'Physio Digest Org ' + TAG}, ${'PHY1155-' + ORG_ID}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled, physio_review_digest_admin_rollup)
    VALUES (${ORG_ID}, TRUE, FALSE)
    ON CONFLICT (org_id) DO UPDATE
      SET physio_module_enabled = TRUE,
          physio_review_digest_admin_rollup = FALSE
  `);

  // Two clinician doctor rows (the dispatcher resolves their email from
  // doctors.email; this test only asserts the queued log rows).
  for (const id of [PHYSIO_A, PHYSIO_B]) {
    await db.execute(sql`
      INSERT INTO doctors (id, first_name, last_name, specialization, department_id,
                           phone, email, license_number, org_id)
      VALUES (${id}, 'Phys', ${'Io' + id}, 'Physiotherapy', 1,
              ${'+9100011' + id}, ${'physio-1155-' + id + '@example.test'},
              ${'LIC-1155-' + id}, ${ORG_ID})
      ON CONFLICT (id) DO UPDATE SET org_id = ${ORG_ID}
    `);
  }

  // Active org admin in auth_users — the roll-up arm resolves these.
  await db.execute(sql`
    INSERT INTO auth_users (id, org_id, username, email, password_hash, full_name, role, is_active)
    VALUES (${ADMIN_USER}, ${ORG_ID}, ${'admin1155-' + ADMIN_USER},
            ${'admin-1155@example.test'}, 'x', 'Admin Digest', 'org_admin', TRUE)
    ON CONFLICT (id) DO UPDATE
      SET org_id = ${ORG_ID}, role = 'org_admin', is_active = TRUE,
          email = ${'admin-1155@example.test'}
  `);

  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                          gender, date_of_birth)
    VALUES (${PATIENT_ID}, ${ORG_ID}, ${'MRN-1155-' + PATIENT_ID},
            'Patient', 'Digest', '+910001155001',
            ${'p-1155@example.test'}, 'other', '1990-01-01')
    ON CONFLICT (id) DO NOTHING
  `);

  await cleanup();

  // Four episodes. The digest scopes by the REVIEW's physio_id, so the
  // episode's primary_physio_id is intentionally left NULL on every
  // episode to prove the digest does NOT rely on it.
  const mkEpisode = async (num: string): Promise<number> => {
    const [row] = (await db.execute<{ id: number }>(sql`
      INSERT INTO physio_care_episodes
        (org_id, patient_id, primary_physio_id, episode_status, episode_number)
      VALUES (${ORG_ID}, ${PATIENT_ID}, NULL, 'active', ${num})
      RETURNING id
    `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
    return row!.id;
  };
  episodeA1 = await mkEpisode("PHY-EP-1155-A1");
  episodeA2 = await mkEpisode("PHY-EP-1155-A2");
  episodeB = await mkEpisode("PHY-EP-1155-B");
  episodeNoPhysio = await mkEpisode("PHY-EP-1155-N");
});

afterAll(async () => {
  await cleanup();
  await db
    .execute(sql`DELETE FROM doctors WHERE id IN (${PHYSIO_A}, ${PHYSIO_B})`)
    .catch(() => {});
  await db.execute(sql`DELETE FROM auth_users WHERE id = ${ADMIN_USER}`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id = ${PATIENT_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM org_settings WHERE org_id = ${ORG_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_organizations WHERE id = ${ORG_ID}`).catch(() => {});
});

beforeEach(async () => {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_ai_logs WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_progress_reviews WHERE org_id = ${ORG_ID}`);
  await setRollup(false);

  // Reviews keyed by the reviewer's physio_id:
  //   • PHYSIO_A — two pending reviews (one overdue 5d, one due today)
  //                on distinct episodes → ONE digest with 2 items.
  //   • PHYSIO_B — one pending review (overdue 2d) → ONE digest, 1 item.
  //   • NULL     — one overdue review with no reviewer → skipped in the
  //                per-clinician arm, present in the admin roll-up.
  const mkReview = async (
    episodeId: number,
    physioId: number | null,
    daysAgo: number,
  ): Promise<void> => {
    await db.execute(sql`
      INSERT INTO physio_progress_reviews
        (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
      VALUES (${ORG_ID}, ${episodeId}, ${PATIENT_ID}, ${physioId},
              (CURRENT_DATE - (${daysAgo} || ' days')::interval)::date, 'pending')
    `);
  };
  await mkReview(episodeA1, PHYSIO_A, 5);
  await mkReview(episodeA2, PHYSIO_A, 0);
  await mkReview(episodeB, PHYSIO_B, 2);
  await mkReview(episodeNoPhysio, null, 1);
});

type LogRow = {
  notification_type: string;
  channel: string;
  recipient_id: number | null;
  recipient: string | null;
  episode_id: number | null;
  payload: Record<string, unknown> | null;
  message: string | null;
};

async function readLog(): Promise<LogRow[]> {
  const r = await db.execute<Record<string, unknown>>(sql`
    SELECT notification_type, channel, recipient_id, recipient, episode_id, payload, message
      FROM physio_notifications_log
     WHERE org_id = ${ORG_ID}
     ORDER BY id
  `);
  return (r as unknown as { rows: LogRow[] }).rows;
}

async function readAudit(): Promise<Record<string, unknown>> {
  const r = await db.execute<{ response_preview: string }>(sql`
    SELECT response_preview FROM physio_ai_logs
     WHERE org_id = ${ORG_ID} AND ai_function = 'scheduler:reviewDigest'
     ORDER BY id DESC LIMIT 1
  `);
  const rows = (r as unknown as { rows: Array<{ response_preview: string }> }).rows;
  expect(rows).toHaveLength(1);
  return JSON.parse(rows[0]!.response_preview);
}

describe("J4b — daily review digest (Task #1155)", () => {
  it("sends one per-clinician digest (in_app + email) scoped by reviewer physio_id", async () => {
    await __scheduler.runReviewDigest(ORG_ID);

    const rows = await readLog();
    // Two clinicians × two channels = 4 rows. No admin rows (rollup off).
    expect(rows).toHaveLength(4);
    expect(rows.every((x) => x.notification_type === "physio_review_digest")).toBe(true);
    // Every digest row spans the whole clinician (episode_id is NULL).
    expect(rows.every((x) => x.episode_id == null)).toBe(true);

    const byPhysio = new Map<number, LogRow[]>();
    for (const row of rows) {
      const id = row.recipient_id ?? -1;
      byPhysio.set(id, [...(byPhysio.get(id) ?? []), row]);
    }
    expect([...byPhysio.keys()].sort((a, b) => a - b)).toEqual([PHYSIO_A, PHYSIO_B]);
    expect(byPhysio.get(PHYSIO_A)!.map((x) => x.channel).sort()).toEqual([
      "email",
      "in_app",
    ]);
    expect(byPhysio.get(PHYSIO_B)!.map((x) => x.channel).sort()).toEqual([
      "email",
      "in_app",
    ]);

    // PHYSIO_A's digest bundles BOTH their reviews into digestItems.
    const aEmail = byPhysio.get(PHYSIO_A)!.find((x) => x.channel === "email")!;
    const aItems = (aEmail.payload?.["digestItems"] ?? []) as Array<{
      label: string;
      url: string;
    }>;
    expect(aItems).toHaveLength(2);
    // Each item deep-links to its episode's Progress tab.
    for (const it of aItems) {
      expect(it.url).toContain("tab=reviews");
    }
    const aLabels = aItems.map((i) => i.label).join(" | ");
    expect(aLabels).toContain("5 days overdue");
    expect(aLabels).toContain("due today");
    expect(aEmail.payload?.["reviewCount"]).toBe(2);

    // PHYSIO_B's digest carries a single item.
    const bEmail = byPhysio.get(PHYSIO_B)!.find((x) => x.channel === "email")!;
    const bItems = (bEmail.payload?.["digestItems"] ?? []) as unknown[];
    expect(bItems).toHaveLength(1);

    const audit = await readAudit();
    expect(audit).toMatchObject({
      dueReviews: 4,
      clinicians: 2,
      clinicianDigests: 2,
      skippedNoPhysio: 1,
      rollupEnabled: false,
      adminDigests: 0,
    });
  });

  it("does not send an admin roll-up when the org has not opted in", async () => {
    await __scheduler.runReviewDigest(ORG_ID);
    const rows = await readLog();
    expect(rows.some((x) => x.notification_type === "physio_review_digest_admin")).toBe(
      false,
    );
  });

  it("sends an admin roll-up email covering all clinicians when opted in", async () => {
    await setRollup(true);
    await __scheduler.runReviewDigest(ORG_ID);

    const rows = await readLog();
    const adminRows = rows.filter(
      (x) => x.notification_type === "physio_review_digest_admin",
    );
    // One admin × email-only channel = 1 row.
    expect(adminRows).toHaveLength(1);
    const admin = adminRows[0]!;
    expect(admin.recipient_id).toBe(ADMIN_USER);
    // Admins live in auth_users, so the email is resolved + passed
    // explicitly on the row.
    expect(admin.recipient).toBe("admin-1155@example.test");
    expect(admin.channel).toBe("email");

    // The roll-up covers ALL four due reviews — including the
    // unassigned one that no clinician digest could carry.
    const items = (admin.payload?.["digestItems"] ?? []) as Array<{ label: string }>;
    expect(items).toHaveLength(4);
    const joined = items.map((i) => i.label).join(" || ");
    expect(joined).toContain("Unassigned:");
    expect(admin.payload?.["reviewCount"]).toBe(4);

    const audit = await readAudit();
    expect(audit).toMatchObject({
      rollupEnabled: true,
      adminRecipients: 1,
      adminDigests: 1,
    });
  });

  it("does not double-send when the tick fires twice the same day", async () => {
    await setRollup(true);
    await __scheduler.runReviewDigest(ORG_ID);
    const first = await readLog();
    // 4 per-clinician + 1 admin = 5 rows.
    expect(first).toHaveLength(5);

    await __scheduler.runReviewDigest(ORG_ID);
    const second = await readLog();
    // Same-day re-tick adds nothing — per-(org, recipient, type, day)
    // dedup short-circuits both arms.
    expect(second).toHaveLength(5);

    const audit = await readAudit();
    expect(audit).toMatchObject({
      clinicianDigests: 0,
      clinicianSkippedAlreadySent: 2,
      adminDigests: 0,
      adminSkippedAlreadySent: 1,
    });
  });

  it("persists the admin roll-up opt-in through the settings PUT route, then sends the roll-up", async () => {
    // Drives the REAL supported opt-in path: an org admin flips
    // physioReviewDigestAdminRollup via `PUT /api/physio/settings`
    // (not a direct SQL write), then the digest must honour it.
    const app = (await import("../app")).default;
    const supertest = (await import("supertest")).default;
    const jwt = (await import("jsonwebtoken")).default;
    const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

    const sess = await db.execute<{ id: number }>(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${ADMIN_USER}, NULL, NOW(), NOW() + INTERVAL '1 hour', true)
      RETURNING id
    `);
    const sessionId = Number((sess as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const token = jwt.sign(
      {
        userId: ADMIN_USER,
        username: `admin1155-${ADMIN_USER}`,
        role: "org_admin",
        branchId: null,
        orgId: ORG_ID,
        sessionId,
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );

    const putRes = await supertest(app)
      .put("/api/physio/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ physioReviewDigestAdminRollup: true });
    expect(putRes.status).toBe(200);
    expect(putRes.body.physioReviewDigestAdminRollup).toBe(true);

    // The flag is actually persisted on org_settings.
    const row = await db.execute<{ v: boolean }>(sql`
      SELECT physio_review_digest_admin_rollup AS v FROM org_settings WHERE org_id = ${ORG_ID}
    `);
    expect(Boolean((row as unknown as { rows: Array<{ v: boolean }> }).rows[0]!.v)).toBe(true);

    // …and the digest now emits the admin roll-up email driven purely
    // by the route-set flag.
    await __scheduler.runReviewDigest(ORG_ID);
    const rows = await readLog();
    expect(
      rows.some((x) => x.notification_type === "physio_review_digest_admin"),
    ).toBe(true);

    await db
      .execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`)
      .catch(() => {});
  });

  it("rejects unknown keys on the settings PUT route (strict schema guard)", async () => {
    const app = (await import("../app")).default;
    const supertest = (await import("supertest")).default;
    const jwt = (await import("jsonwebtoken")).default;
    const JWT_SECRET = process.env["SESSION_SECRET"] || "fallback-dev-secret";

    const sess = await db.execute<{ id: number }>(sql`
      INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
      VALUES (${ADMIN_USER}, NULL, NOW(), NOW() + INTERVAL '1 hour', true)
      RETURNING id
    `);
    const sessionId = Number((sess as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const token = jwt.sign(
      {
        userId: ADMIN_USER,
        username: `admin1155-${ADMIN_USER}`,
        role: "org_admin",
        branchId: null,
        orgId: ORG_ID,
        sessionId,
      },
      JWT_SECRET,
      { expiresIn: "1h" },
    );

    const res = await supertest(app)
      .put("/api/physio/settings")
      .set("Authorization", `Bearer ${token}`)
      .send({ physioReviewDigestAdminRollupTYPO: true });
    expect(res.status).toBe(400);

    await db
      .execute(sql`DELETE FROM auth_sessions WHERE id = ${sessionId}`)
      .catch(() => {});
  });

  it("re-sends the next calendar day so still-overdue reviews keep nagging", async () => {
    await __scheduler.runReviewDigest(ORG_ID);
    // Back-date today's digests so the date-trunc('day', NOW()) dedup
    // window no longer covers them.
    await db.execute(sql`
      UPDATE physio_notifications_log
         SET created_at = NOW() - INTERVAL '1 day'
       WHERE org_id = ${ORG_ID}
    `);

    await __scheduler.runReviewDigest(ORG_ID);
    const rows = await readLog();
    // 4 from "yesterday" + 4 fresh today (rollup still off) = 8.
    expect(rows).toHaveLength(8);
  });
});
