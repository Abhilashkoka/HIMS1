/**
 * Regression test for Task #1199: when a public HEP log POST arrives
 * with a stale `hepVersion` (a queued offline submission that survived
 * a programme re-publish), the server must:
 *
 *   1. Reject the row with HTTP 409 + `code: "HEP_VERSION_STALE"`
 *      (no compliance row inserted).
 *   2. Queue a one-shot patient email via the existing physio
 *      notifications dispatcher, with the body naming the affected
 *      day in the same patient-language phrasing
 *      `formatRejectedNotice` produces.
 *
 * Pinning both the dispatch (audit row) AND the rendered body keeps
 * the wording in lockstep with the in-page notice the patient sees
 * when they reopen the portal first.
 */
import "./setup";

import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

process.env.DISABLE_RATE_LIMIT = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET ?? "physio-portal-test-secret";

import physioPublicRouter, { signHepToken } from "../routes/physio-public";
import { ensurePhysioTables } from "../services/physio/bootstrap";
import { __testing as physioTesting } from "../services/physio/notifications-dispatcher";

const ORG_ID = 991_991;
const BRANCH_ID = 992_091;
const PATIENT_ID = 992_191;
const EPISODE_ID = 992_291;
const HEP_ID = 992_391;

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use(physioPublicRouter);
  return app;
}

async function seedFixtures() {
  await db.execute(sql`
    INSERT INTO patients (id, mrn, first_name, last_name, date_of_birth, gender, phone, email, status)
    VALUES (${PATIENT_ID}, ${"PHYSIO-1199-MRN"}, 'Stale', 'Patient', '1985-01-01', 'other', '+19990001199', 'physio1199@test.local', 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  await db.execute(sql`
    INSERT INTO physio_care_episodes (id, org_id, branch_id, patient_id, episode_status)
    VALUES (${EPISODE_ID}, ${ORG_ID}, ${BRANCH_ID}, ${PATIENT_ID}, 'active')
    ON CONFLICT (id) DO NOTHING;
  `);
  // hep_version = 2 — the queued submission below was prepared
  // against version 1 and is therefore stale.
  await db.execute(sql`
    INSERT INTO physio_hep_programs (id, org_id, episode_id, patient_id, hep_status, hep_version)
    VALUES (${HEP_ID}, ${ORG_ID}, ${EPISODE_ID}, ${PATIENT_ID}, 'active', 2)
    ON CONFLICT (id) DO UPDATE SET hep_version = 2, hep_status = 'active';
  `);
}

async function waitForDroppedNotification(timeoutMs = 1500): Promise<
  Array<{ id: number; message: string | null; payload: unknown; channel: string }>
> {
  const start = Date.now();
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const r = await db.execute(sql`
      SELECT id, message, payload, channel FROM physio_notifications_log
      WHERE recipient_id = ${PATIENT_ID}
        AND notification_type = 'physio_queued_log_dropped';
    `);
    const rows = ((r as { rows?: any[] }).rows ?? []) as Array<{
      id: number;
      message: string | null;
      payload: unknown;
      channel: string;
    }>;
    if (rows.length > 0) return rows;
    if (Date.now() - start > timeoutMs) return rows;
    await new Promise((res) => setTimeout(res, 25));
  }
}

let app: express.Express;
let token: string;

beforeAll(async () => {
  await ensurePhysioTables();
  await seedFixtures();
  app = buildApp();
  token = signHepToken(HEP_ID);
});

beforeEach(async () => {
  await db.execute(sql`
    DELETE FROM physio_notifications_log
    WHERE recipient_id = ${PATIENT_ID}
      AND notification_type = 'physio_queued_log_dropped';
  `);
  await db.execute(sql`
    DELETE FROM physio_hep_compliance_logs WHERE hep_id = ${HEP_ID};
  `);
});

describe("POST /physio/public/hep/:token/log — stale HEP version (Task #1199)", () => {
  it("rejects with HEP_VERSION_STALE 409 and queues the patient email", async () => {
    // Use a logDate far enough in the past that it's never "today"
    // or "yesterday" relative to whenever the test runs — the
    // formatter would otherwise relativise it and we need to pin
    // the absolute "Mon 4 May" / weekday-day-month wording too.
    const STALE_LOG_DATE = "2020-05-04"; // Mon 4 May 2020
    const r = await request(app)
      .post(`/physio/public/hep/${token}/log`)
      .send({
        overallCompliance: "done",
        hepVersion: 1,
        logDate: STALE_LOG_DATE,
      });

    expect(r.status).toBe(409);
    expect(r.body.code).toBe("HEP_VERSION_STALE");
    expect(r.body.currentHepVersion).toBe(2);

    // No compliance row inserted — the stale submission is dropped,
    // never persisted against the new programme.
    const inserted = await db.execute(sql`
      SELECT id FROM physio_hep_compliance_logs WHERE hep_id = ${HEP_ID};
    `);
    expect(((inserted as { rows?: any[] }).rows ?? []).length).toBe(0);

    const rows = await waitForDroppedNotification();
    expect(rows.length).toBe(1);
    expect(rows[0].channel).toBe("email");

    // Body uses the same patient-language phrasing
    // `formatRejectedNotice` produces — names the affected day,
    // and explains the reason in plain language about a re-published
    // programme.
    const message = String(rows[0].message);
    expect(message).toMatch(/Your update for/);
    expect(message).toMatch(/Mon 4 May/);
    expect(message).toMatch(/couldn't be saved/);
    expect(message).toMatch(/updated your programme/i);

    // Pin the rendered email body so a future regression in the
    // dispatcher's renderForRow that drops the `detail` paragraph
    // (and therefore the day-specific line) is caught here.
    const rendered = physioTesting.renderForRow({
      id: rows[0].id,
      org_id: ORG_ID,
      episode_id: EPISODE_ID,
      appointment_id: null,
      recipient_type: "patient",
      recipient_id: PATIENT_ID,
      recipient: "physio1199@test.local",
      notification_type: "physio_queued_log_dropped",
      channel: "email",
      message,
      payload: rows[0].payload as Record<string, unknown> | null,
    });
    expect(rendered.subject).toBe("Your saved updates couldn't be carried over");
    expect(rendered.text).toMatch(/updated your programme/);
    expect(rendered.text).toMatch(/4 May/);
    expect(rendered.html).toMatch(/4 May/);
  });

  it("accepts the same body when hepVersion matches the live programme", async () => {
    const r = await request(app)
      .post(`/physio/public/hep/${token}/log`)
      .send({
        overallCompliance: "done",
        hepVersion: 2,
        logDate: "2026-05-04",
      });
    expect(r.status).toBe(201);

    // No notification should have fired on the happy path — the
    // dispatch is gated strictly behind the stale-version branch.
    const rows = await waitForDroppedNotification(250);
    expect(rows.length).toBe(0);
  });

  // Task #1229 — when a patient's offline queue flushes back several
  // stale-HEP days in quick succession (e.g. 4/5/6 May) the dispatcher
  // must collapse them into a single queued email naming every
  // affected day, instead of three near-identical messages.
  it("collapses multiple stale-HEP POSTs in a flush window into one queued email", async () => {
    const days = ["2020-05-04", "2020-05-05", "2020-05-06"]; // Mon/Tue/Wed
    for (const d of days) {
      const r = await request(app)
        .post(`/physio/public/hep/${token}/log`)
        .send({
          overallCompliance: "done",
          hepVersion: 1,
          logDate: d,
        });
      expect(r.status).toBe(409);
      expect(r.body.code).toBe("HEP_VERSION_STALE");
    }

    const rows = await waitForDroppedNotification();
    // Exactly one queued email, not three.
    expect(rows.length).toBe(1);
    expect(rows[0].channel).toBe("email");

    const message = String(rows[0].message);
    // Each affected day still appears in the body so the patient
    // knows which ones need re-entering.
    expect(message).toMatch(/4 May/);
    expect(message).toMatch(/5 May/);
    expect(message).toMatch(/6 May/);
    // Reason wording survives the merge.
    expect(message).toMatch(/updated your programme/i);

    const payload = rows[0].payload as Record<string, unknown> | null;
    expect(payload).not.toBeNull();
    expect(payload?.["logDates"]).toEqual(days);

    // The dispatcher's renderer still ships a single coherent email
    // body with every day named.
    const rendered = physioTesting.renderForRow({
      id: rows[0].id,
      org_id: ORG_ID,
      episode_id: EPISODE_ID,
      appointment_id: null,
      recipient_type: "patient",
      recipient_id: PATIENT_ID,
      recipient: "physio1199@test.local",
      notification_type: "physio_queued_log_dropped",
      channel: "email",
      message,
      payload,
    });
    expect(rendered.subject).toBe("Your saved updates couldn't be carried over");
    for (const fragment of ["4 May", "5 May", "6 May"]) {
      expect(rendered.text).toMatch(fragment);
      expect(rendered.html).toMatch(fragment);
    }
  });

  // Task #1229 — once the dispatcher has shipped the first email,
  // a follow-up dropped day must enqueue a *new* row instead of
  // being silently merged into the already-sent one. This pins the
  // boundary between "still in the flush window" and "this is a
  // genuinely new incident".
  it("does not merge a follow-up day into a row the dispatcher already sent", async () => {
    const r1 = await request(app)
      .post(`/physio/public/hep/${token}/log`)
      .send({ overallCompliance: "done", hepVersion: 1, logDate: "2020-05-04" });
    expect(r1.status).toBe(409);

    const first = await waitForDroppedNotification();
    expect(first.length).toBe(1);

    // Simulate the dispatcher having claimed and shipped this row.
    await db.execute(sql`
      UPDATE physio_notifications_log
         SET status = 'sent', sent_at = NOW()
       WHERE id = ${first[0].id};
    `);

    const r2 = await request(app)
      .post(`/physio/public/hep/${token}/log`)
      .send({ overallCompliance: "done", hepVersion: 1, logDate: "2020-05-05" });
    expect(r2.status).toBe(409);

    const after = await waitForDroppedNotification();
    // A second queued row exists alongside the already-sent first row.
    expect(after.length).toBe(2);
    const statuses = await db.execute(sql`
      SELECT status FROM physio_notifications_log
       WHERE recipient_id = ${PATIENT_ID}
         AND notification_type = 'physio_queued_log_dropped'
       ORDER BY id ASC;
    `);
    const statusList = (
      (statuses as unknown as { rows?: Array<{ status: string }> }).rows ?? []
    ).map((s) => s.status);
    expect(statusList).toEqual(["sent", "queued"]);
  });

  it("accepts the body when hepVersion is omitted (back-compat for old clients)", async () => {
    const r = await request(app)
      .post(`/physio/public/hep/${token}/log`)
      .send({
        overallCompliance: "partial",
        logDate: "2026-05-05",
      });
    expect(r.status).toBe(201);
  });
});
