/**
 * Integration test for Task #1119:
 * "Email or push-notify clinicians about overdue physio reviews".
 *
 * Confirms the J4 daily scheduler tick:
 *   1. Selects pending `physio_progress_reviews` rows whose
 *      `scheduled_date <= CURRENT_DATE` and writes one `physio_review_due`
 *      audit row per registered channel (in_app + email post-Task-1119)
 *      for the assigned primary physio.
 *   2. The email row carries a deep-link to the episode's Progress
 *      tab in `payload.link` so a single click takes the clinician
 *      straight to the right place.
 *   3. Re-running the same tick on the same day is a no-op — the
 *      per-(org, episode, day) dedup against `physio_notifications_log`
 *      keeps each overdue review to one notification per calendar day.
 *   4. Reviews with a NULL primary_physio_id are skipped (they have
 *      nobody to notify) and counted in the audit summary so ops can
 *      see the gap without having to trawl logs.
 *
 * The dispatcher's actual SMTP send is covered by
 * `physio-notifications-dispatcher.integration.test.ts`. This test
 * only asserts the audit row + payload shape, which is what J4 owns.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensurePhysioTables } from "../services/physio/bootstrap";
import {
  __scheduler,
  buildPhysioEpisodeReviewsUrl,
} from "../services/physio/scheduler";

const TAG = `1119_${process.pid}`;
const ORG_ID = 1_119_001;
const PATIENT_WITH_PHYSIO = 1_119_010;
const PATIENT_WITHOUT_PHYSIO = 1_119_011;
const PHYSIO_DOCTOR_ID = 1_119_020;

// Each scenario gets its OWN episode because the J4 dedup key is
// (org, episode, day): two pending reviews on the same episode on
// the same calendar day intentionally produce only one notification
// — that's the "at most once per day" guarantee in Task #1119. So
// to assert both `<` (overdue) and `=` (due-today) branches fire we
// need them on distinct episodes.
let episodeOverdue = 0;
let episodeDueToday = 0;
let episodeNoPhysio = 0;
let reviewIdOverdue = 0;
let reviewIdDueToday = 0;
let reviewIdNoPhysio = 0;

async function cleanup(): Promise<void> {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_ai_logs WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_progress_reviews WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID}`);
}

beforeAll(async () => {
  await ensurePhysioTables();

  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${'Physio Review-Due Org ' + TAG}, ${'PHY1119-' + ORG_ID}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  // Module enablement is required so `forEachEnabledOrg` (used by the
  // outer scheduler tick) would let this org through; we call the per-
  // org job directly so we still seed it for symmetry with prod.
  // Per Task #1148 we key on `org_id` (the multi-tenant discriminator
  // from migration 0005); the surrogate `id` PK is not referenced.
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG_ID}, TRUE)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE
  `);

  // Doctor row backs the assigned physio. The dispatcher resolves
  // recipient email from `doctors.email`, but this test only asserts
  // the queued log row, so the email column is set defensively.
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id,
                         phone, email, license_number, org_id)
    VALUES (${PHYSIO_DOCTOR_ID}, 'Phy', 'Sio', 'Physiotherapy', 1,
            '+910001119020', ${'physio-1119-' + PHYSIO_DOCTOR_ID + '@example.test'},
            ${'LIC-1119-' + PHYSIO_DOCTOR_ID}, ${ORG_ID})
    ON CONFLICT (id) DO UPDATE SET org_id = ${ORG_ID}
  `);

  // Patient rows so the FK on physio_care_episodes is happy.
  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                          gender, date_of_birth)
    VALUES (${PATIENT_WITH_PHYSIO}, ${ORG_ID}, ${'MRN-1119-' + PATIENT_WITH_PHYSIO},
            'Patient', 'WithPhys', '+910001119001',
            ${'p-1119a@example.test'}, 'other', '1990-01-01')
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                          gender, date_of_birth)
    VALUES (${PATIENT_WITHOUT_PHYSIO}, ${ORG_ID}, ${'MRN-1119-' + PATIENT_WITHOUT_PHYSIO},
            'Patient', 'NoPhys', '+910001119002',
            ${'p-1119b@example.test'}, 'other', '1990-01-01')
    ON CONFLICT (id) DO NOTHING
  `);

  await cleanup();

  // Three episodes:
  //   • episodeOverdue   — assigned physio, will host an overdue review
  //   • episodeDueToday  — assigned physio, will host a due-today review
  //   • episodeNoPhysio  — NO primary physio, exercises the skip path
  // Distinct episodes are required so the per-(org, episode, day)
  // dedup doesn't collapse the overdue + due-today scenarios.
  const [epA] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, patient_id, primary_physio_id, episode_status, episode_number)
    VALUES (${ORG_ID}, ${PATIENT_WITH_PHYSIO}, ${PHYSIO_DOCTOR_ID},
            'active', ${'PHY-EP-1119-A'})
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  episodeOverdue = epA!.id;

  const [epB] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, patient_id, primary_physio_id, episode_status, episode_number)
    VALUES (${ORG_ID}, ${PATIENT_WITH_PHYSIO}, ${PHYSIO_DOCTOR_ID},
            'active', ${'PHY-EP-1119-B'})
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  episodeDueToday = epB!.id;

  const [epC] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, patient_id, primary_physio_id, episode_status, episode_number)
    VALUES (${ORG_ID}, ${PATIENT_WITHOUT_PHYSIO}, NULL,
            'active', ${'PHY-EP-1119-C'})
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  episodeNoPhysio = epC!.id;
});

afterAll(async () => {
  await cleanup();
  await db
    .execute(sql`DELETE FROM doctors WHERE id = ${PHYSIO_DOCTOR_ID}`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM patients WHERE id IN (${PATIENT_WITH_PHYSIO}, ${PATIENT_WITHOUT_PHYSIO})`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM org_settings WHERE org_id = ${ORG_ID}`)
    .catch(() => {});
  await db
    .execute(sql`DELETE FROM auth_organizations WHERE id = ${ORG_ID}`)
    .catch(() => {});
});

beforeEach(async () => {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_ai_logs WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_progress_reviews WHERE org_id = ${ORG_ID}`);
  // Task #1157 — wipe snooze/mute state too so each test starts from
  // an audible baseline. Otherwise a snooze inserted by an earlier
  // test (or a mute) bleeds into the next one and produces ghost
  // skips that look identical to legitimate dedup.
  await db.execute(sql`DELETE FROM physio_review_snoozes WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_notification_mutes WHERE org_id = ${ORG_ID}`);

  // Three pending placeholder reviews on three distinct episodes:
  //   • episodeOverdue   — overdue by 5 days  (should notify, `<` branch)
  //   • episodeDueToday  — due today          (should notify, `=` branch)
  //   • episodeNoPhysio  — overdue by 1 day, NO assigned physio (skipped)
  const [rowA] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
    VALUES (${ORG_ID}, ${episodeOverdue}, ${PATIENT_WITH_PHYSIO},
            ${PHYSIO_DOCTOR_ID}, (CURRENT_DATE - INTERVAL '5 days')::date, 'pending')
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  reviewIdOverdue = rowA!.id;

  const [rowB] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
    VALUES (${ORG_ID}, ${episodeDueToday}, ${PATIENT_WITH_PHYSIO},
            ${PHYSIO_DOCTOR_ID}, CURRENT_DATE, 'pending')
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  reviewIdDueToday = rowB!.id;

  const [rowC] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_progress_reviews
      (org_id, episode_id, patient_id, physio_id, scheduled_date, review_status)
    VALUES (${ORG_ID}, ${episodeNoPhysio}, ${PATIENT_WITHOUT_PHYSIO},
            NULL, (CURRENT_DATE - INTERVAL '1 day')::date, 'pending')
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  reviewIdNoPhysio = rowC!.id;
});

describe("J4 — overdue physio progress reviews", () => {
  it("notifies the assigned physio in-app and via email for each overdue/due review", async () => {
    await __scheduler.runReviewDueCheck(ORG_ID);

    const r = await db.execute<{
      notification_type: string;
      channel: string;
      recipient_id: number | null;
      episode_id: number | null;
      payload: Record<string, unknown> | null;
      message: string | null;
    }>(sql`
      SELECT notification_type, channel, recipient_id, episode_id, payload, message
        FROM physio_notifications_log
       WHERE org_id = ${ORG_ID}
       ORDER BY id
    `);
    const rows = (r as unknown as {
      rows: Array<{
        notification_type: string;
        channel: string;
        recipient_id: number | null;
        episode_id: number | null;
        payload: Record<string, unknown> | null;
        message: string | null;
      }>;
    }).rows;

    // Two notifiable reviews (one overdue, one due-today, on distinct
    // episodes) × two channels (in_app + email) = 4 rows. The "no
    // primary physio" review is skipped entirely.
    expect(rows).toHaveLength(4);
    const channels = rows.map((x) => x.channel).sort();
    expect(channels).toEqual(["email", "email", "in_app", "in_app"]);

    // Each notifiable episode should have produced exactly one in_app
    // and one email row; the no-physio episode should have produced
    // none. This is the core "≤ today, once per episode per day, both
    // channels" invariant from Task #1119.
    const byEpisode = new Map<number, string[]>();
    for (const row of rows) {
      expect(row.notification_type).toBe("physio_review_due");
      expect(row.recipient_id).toBe(PHYSIO_DOCTOR_ID);
      const epId = row.episode_id ?? -1;
      const existing = byEpisode.get(epId) ?? [];
      existing.push(row.channel);
      byEpisode.set(epId, existing);

      // Deep-link payload — the dispatcher renders this as "Open in HIMS"
      // in the email body. The path includes ?tab=reviews so the
      // PhysioEpisodeDetail page lands on the Progress tab.
      const link =
        row.payload && typeof row.payload["link"] === "string"
          ? (row.payload["link"] as string)
          : "";
      expect(link).toContain(`/physio/episodes/${epId}`);
      expect(link).toContain("tab=reviews");
      // Human-readable message stays in `message` for the in-app bell
      // and `payload.detail` for the email renderer.
      expect(row.message).toMatch(/Progress review for/);
    }
    expect(byEpisode.has(episodeNoPhysio)).toBe(false);
    expect(byEpisode.get(episodeOverdue)?.sort()).toEqual(["email", "in_app"]);
    expect(byEpisode.get(episodeDueToday)?.sort()).toEqual(["email", "in_app"]);

    // Audit summary written to physio_ai_logs reflects the per-row
    // counters (notified=2, skippedAlreadySent=0, skippedNoPhysio=1).
    const auditR = await db.execute<{ response_preview: string }>(sql`
      SELECT response_preview FROM physio_ai_logs
       WHERE org_id = ${ORG_ID} AND ai_function = 'scheduler:reviewDue'
       ORDER BY id DESC LIMIT 1
    `);
    const auditRows = (auditR as unknown as {
      rows: Array<{ response_preview: string }>;
    }).rows;
    expect(auditRows).toHaveLength(1);
    const summary = JSON.parse(auditRows[0]!.response_preview);
    expect(summary).toMatchObject({
      overdue: 3,
      notified: 2,
      skippedAlreadySent: 0,
      skippedNoPhysio: 1,
    });
  });

  it("does not double-notify when the tick fires twice the same day", async () => {
    await __scheduler.runReviewDueCheck(ORG_ID);
    const firstCount = (
      (await db.execute<{ n: number }>(sql`
        SELECT COUNT(*)::int AS n FROM physio_notifications_log WHERE org_id = ${ORG_ID}
      `)) as unknown as { rows: Array<{ n: number }> }
    ).rows[0]!.n;
    expect(Number(firstCount)).toBe(4);

    await __scheduler.runReviewDueCheck(ORG_ID);

    const secondCount = (
      (await db.execute<{ n: number }>(sql`
        SELECT COUNT(*)::int AS n FROM physio_notifications_log WHERE org_id = ${ORG_ID}
      `)) as unknown as { rows: Array<{ n: number }> }
    ).rows[0]!.n;
    // Same-day re-tick must NOT add new rows — the per-(org, episode,
    // day) dedup against `physio_notifications_log` short-circuits.
    expect(Number(secondCount)).toBe(4);

    const auditR = await db.execute<{ response_preview: string }>(sql`
      SELECT response_preview FROM physio_ai_logs
       WHERE org_id = ${ORG_ID} AND ai_function = 'scheduler:reviewDue'
       ORDER BY id DESC LIMIT 1
    `);
    const summary = JSON.parse(
      (
        (auditR as unknown as { rows: Array<{ response_preview: string }> })
          .rows[0]!
      ).response_preview,
    );
    // Second tick saw the two `with-physio` reviews still pending and
    // already-notified-today, plus the no-physio review still skipped.
    expect(summary).toMatchObject({
      overdue: 3,
      notified: 0,
      skippedAlreadySent: 2,
      skippedNoPhysio: 1,
    });
  });

  it("re-notifies the next calendar day so a still-pending review does not slip silently", async () => {
    await __scheduler.runReviewDueCheck(ORG_ID);
    // Simulate "yesterday's notifications" by back-dating the rows so
    // the date-trunc('day', NOW()) dedup window no longer covers them.
    await db.execute(sql`
      UPDATE physio_notifications_log
         SET created_at = NOW() - INTERVAL '1 day'
       WHERE org_id = ${ORG_ID}
    `);

    await __scheduler.runReviewDueCheck(ORG_ID);

    const totalCount = (
      (await db.execute<{ n: number }>(sql`
        SELECT COUNT(*)::int AS n FROM physio_notifications_log WHERE org_id = ${ORG_ID}
      `)) as unknown as { rows: Array<{ n: number }> }
    ).rows[0]!.n;
    // 4 from yesterday + 4 fresh today = 8 rows.
    expect(Number(totalCount)).toBe(8);
  });

  it("buildPhysioEpisodeReviewsUrl honours PUBLIC_BASE_URL and falls back gracefully", () => {
    const original = process.env["PUBLIC_BASE_URL"];
    const originalDev = process.env["REPLIT_DEV_DOMAIN"];
    try {
      process.env["PUBLIC_BASE_URL"] = "https://hims.example/";
      delete process.env["REPLIT_DEV_DOMAIN"];
      expect(buildPhysioEpisodeReviewsUrl(42)).toBe(
        "https://hims.example/physio/episodes/42?tab=reviews",
      );

      delete process.env["PUBLIC_BASE_URL"];
      process.env["REPLIT_DEV_DOMAIN"] = "abc.spock.replit.dev";
      expect(buildPhysioEpisodeReviewsUrl(7)).toBe(
        "https://abc.spock.replit.dev/physio/episodes/7?tab=reviews",
      );

      delete process.env["PUBLIC_BASE_URL"];
      delete process.env["REPLIT_DEV_DOMAIN"];
      expect(buildPhysioEpisodeReviewsUrl(7)).toBe(
        "/physio/episodes/7?tab=reviews",
      );
    } finally {
      if (original === undefined) delete process.env["PUBLIC_BASE_URL"];
      else process.env["PUBLIC_BASE_URL"] = original;
      if (originalDev === undefined) delete process.env["REPLIT_DEV_DOMAIN"];
      else process.env["REPLIT_DEV_DOMAIN"] = originalDev;
    }
  });

  // Touch the otherwise-unused review id constants so the test setup's
  // RETURNING ids don't get flagged as dead by lint. They're useful
  // for diagnostic logging when a future failure needs to inspect
  // which placeholder row was the culprit.
  it("captures the review ids the test seeded for diagnostics", () => {
    expect(reviewIdOverdue).toBeGreaterThan(0);
    expect(reviewIdDueToday).toBeGreaterThan(0);
    expect(reviewIdNoPhysio).toBeGreaterThan(0);
  });

  // ── Task #1157 — snooze + mute silencing ────────────────────────
  //
  // The same J4 tick must honour two new silence sources:
  //   1. `physio_review_snoozes` — per-(physio, episode), parks the
  //      nag until `snoozed_until > NOW()`.
  //   2. `physio_notification_mutes` — per-(physio, type), parks
  //      every episode for that type until cleared.
  //
  // The existing same-day dedup already covers "don't notify again
  // today", so these tests use a fresh `beforeEach` (no prior log
  // rows) and assert (a) silenced episodes produce NO log rows,
  // (b) the audit summary counts them, (c) the email payload for
  // a non-silenced episode still carries `snoozeLinks`, and (d) an
  // expired snooze stops silencing.
  describe("J4 — snooze + mute silencing (Task #1157)", () => {
    it("skips an episode the physio has snoozed and counts it in the audit", async () => {
      // Snooze the OVERDUE episode for 7 days; the DUE-TODAY one is
      // left alone so we can assert that one episode silenced doesn't
      // accidentally silence the rest.
      await db.execute(sql`
        INSERT INTO physio_review_snoozes
          (org_id, physio_id, episode_id, snoozed_until, reason)
        VALUES (${ORG_ID}, ${PHYSIO_DOCTOR_ID}, ${episodeOverdue},
                NOW() + INTERVAL '7 days', 'awaiting imaging')
      `);

      await __scheduler.runReviewDueCheck(ORG_ID);

      const r = await db.execute<{ episode_id: number; channel: string }>(sql`
        SELECT episode_id, channel
          FROM physio_notifications_log
         WHERE org_id = ${ORG_ID}
         ORDER BY id
      `);
      const rows = (r as unknown as {
        rows: Array<{ episode_id: number; channel: string }>;
      }).rows;
      // Only the DUE-TODAY episode should produce notifications
      // (in_app + email). The snoozed OVERDUE episode is silent.
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.episode_id).toBe(episodeDueToday);
      }
      expect(rows.map((x) => x.channel).sort()).toEqual(["email", "in_app"]);

      const auditR = await db.execute<{ response_preview: string }>(sql`
        SELECT response_preview FROM physio_ai_logs
         WHERE org_id = ${ORG_ID} AND ai_function = 'scheduler:reviewDue'
         ORDER BY id DESC LIMIT 1
      `);
      const summary = JSON.parse(
        (
          (auditR as unknown as { rows: Array<{ response_preview: string }> })
            .rows[0]!
        ).response_preview,
      );
      expect(summary).toMatchObject({
        overdue: 3,
        notified: 1,
        skippedSnoozed: 1,
        skippedMuted: 0,
        skippedNoPhysio: 1,
        skippedAlreadySent: 0,
      });
    });

    it("skips every episode for a physio who has muted physio_review_due", async () => {
      // The mute is per-(physio, notification_type) and uses
      // row-presence semantics: a row in physio_notification_mutes
      // means muted, no row means audible. So a single INSERT silences
      // every episode this physio covers; the no-physio episode is
      // still skipped for its own reason.
      await db.execute(sql`
        INSERT INTO physio_notification_mutes
          (org_id, physio_id, notification_type)
        VALUES (${ORG_ID}, ${PHYSIO_DOCTOR_ID}, 'physio_review_due')
      `);

      await __scheduler.runReviewDueCheck(ORG_ID);

      const count = (
        (await db.execute<{ n: number }>(sql`
          SELECT COUNT(*)::int AS n FROM physio_notifications_log WHERE org_id = ${ORG_ID}
        `)) as unknown as { rows: Array<{ n: number }> }
      ).rows[0]!.n;
      expect(Number(count)).toBe(0);

      const auditR = await db.execute<{ response_preview: string }>(sql`
        SELECT response_preview FROM physio_ai_logs
         WHERE org_id = ${ORG_ID} AND ai_function = 'scheduler:reviewDue'
         ORDER BY id DESC LIMIT 1
      `);
      const summary = JSON.parse(
        (
          (auditR as unknown as { rows: Array<{ response_preview: string }> })
            .rows[0]!
        ).response_preview,
      );
      expect(summary).toMatchObject({
        overdue: 3,
        notified: 0,
        skippedMuted: 2,
        skippedSnoozed: 0,
        skippedNoPhysio: 1,
      });
    });

    it("re-fires once a snooze has expired", async () => {
      // Park the OVERDUE episode with a snooze that already expired
      // — the silence helper must compare against NOW() and let the
      // notification through.
      await db.execute(sql`
        INSERT INTO physio_review_snoozes
          (org_id, physio_id, episode_id, snoozed_until, reason)
        VALUES (${ORG_ID}, ${PHYSIO_DOCTOR_ID}, ${episodeOverdue},
                NOW() - INTERVAL '1 minute', 'expired')
      `);

      await __scheduler.runReviewDueCheck(ORG_ID);

      const r = await db.execute<{ episode_id: number }>(sql`
        SELECT DISTINCT episode_id FROM physio_notifications_log
         WHERE org_id = ${ORG_ID} ORDER BY episode_id
      `);
      const episodes = (r as unknown as {
        rows: Array<{ episode_id: number }>;
      }).rows.map((x) => x.episode_id);
      // Both notifiable episodes should fire — the expired snooze
      // doesn't count, so OVERDUE is back on the nag list.
      expect(episodes.sort((a, b) => a - b)).toEqual(
        [episodeOverdue, episodeDueToday].sort((a, b) => a - b),
      );

      const auditR = await db.execute<{ response_preview: string }>(sql`
        SELECT response_preview FROM physio_ai_logs
         WHERE org_id = ${ORG_ID} AND ai_function = 'scheduler:reviewDue'
         ORDER BY id DESC LIMIT 1
      `);
      const summary = JSON.parse(
        (
          (auditR as unknown as { rows: Array<{ response_preview: string }> })
            .rows[0]!
        ).response_preview,
      );
      expect(summary).toMatchObject({
        overdue: 3,
        notified: 2,
        skippedSnoozed: 0,
        skippedMuted: 0,
        skippedNoPhysio: 1,
      });
    });

    it("embeds snoozeLinks in the email payload so CTAs render", async () => {
      await __scheduler.runReviewDueCheck(ORG_ID);

      const r = await db.execute<{ payload: Record<string, unknown> | null }>(sql`
        SELECT payload FROM physio_notifications_log
         WHERE org_id = ${ORG_ID}
           AND channel = 'email'
           AND episode_id = ${episodeOverdue}
         LIMIT 1
      `);
      const rows = (r as unknown as {
        rows: Array<{ payload: Record<string, unknown> | null }>;
      }).rows;
      expect(rows).toHaveLength(1);
      const payload = rows[0]!.payload!;
      const links = payload["snoozeLinks"] as Array<{ days: number; label: string; url: string }>;
      expect(Array.isArray(links)).toBe(true);
      // Both presets surface as CTAs, in order, with `&snooze=N`
      // tacked onto the existing `?tab=reviews` deep-link.
      expect(links).toHaveLength(2);
      expect(links[0]).toMatchObject({ days: 3, label: "3 days" });
      expect(links[1]).toMatchObject({ days: 7, label: "1 week" });
      for (const l of links) {
        expect(l.url).toContain(`/physio/episodes/${episodeOverdue}`);
        expect(l.url).toContain("tab=reviews");
        expect(l.url).toContain(`snooze=${l.days}`);
      }
    });
  });
});
