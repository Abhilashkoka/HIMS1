/**
 * Task #1082 — integration coverage for the physio background scheduler.
 *
 * Each of the six cron jobs (Section 9 of the spec) is exercised against
 * a real, seeded Postgres and asserted on the two durable side-effects
 * every job shares:
 *   • the notification audit rows it writes to `physio_notifications_log`
 *   • the per-tick summary row it writes to `physio_ai_logs`
 *     (`ai_function = 'scheduler:<job>'`).
 *
 * J4 (review-due) already has dedicated coverage in
 * `physio-review-due-notification.integration.test.ts`, so this file
 * focuses on the other five jobs plus the cross-cutting guarantee that
 * `forEachEnabledOrg` skips any org whose `physio_module_enabled` toggle
 * is off — the addon must never poke a tenant that switched it off.
 *
 * Jobs are invoked directly through the `__scheduler` test export rather
 * than the wall-clock tick, so the assertions are deterministic and don't
 * depend on the UTC hour.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { __scheduler } from "../services/physio/scheduler";
import { setNotificationMute } from "../services/physio/snoozes";

const TAG = `1082sched_${process.pid}`;
const ORG_ID = 1_082_100;
const ORG_DISABLED = 1_082_200;
const PATIENT_A = 1_082_110;
const PATIENT_HIGHRISK = 1_082_111;
const PATIENT_DISABLED = 1_082_112;
const PHYSIO_DOC = 1_082_120;

let epReminder = 0;
let epHep = 0;
let epStale = 0;
let epDisabled = 0;

interface LogRow extends Record<string, unknown> {
  notification_type: string;
  channel: string;
  recipient_type: string | null;
  recipient_id: number | null;
  appointment_id: number | null;
  episode_id: number | null;
}

async function readLog(orgId: number): Promise<LogRow[]> {
  const r = await db.execute<LogRow>(sql`
    SELECT notification_type, channel, recipient_type, recipient_id,
           appointment_id, episode_id
      FROM physio_notifications_log
     WHERE org_id = ${orgId}
     ORDER BY id
  `);
  return (r as unknown as { rows: LogRow[] }).rows;
}

async function readAuditSummary(
  orgId: number,
  job: string,
): Promise<Record<string, unknown> | null> {
  const r = await db.execute<{ response_preview: string }>(sql`
    SELECT response_preview FROM physio_ai_logs
     WHERE org_id = ${orgId} AND ai_function = ${"scheduler:" + job}
     ORDER BY id DESC LIMIT 1
  `);
  const rows = (r as unknown as { rows: Array<{ response_preview: string }> }).rows;
  if (rows.length === 0) return null;
  return JSON.parse(rows[0]!.response_preview) as Record<string, unknown>;
}

async function wipeDynamic(): Promise<void> {
  // The per-org/per-day notification + audit rows plus the per-job seed
  // rows (appointments / hep logs / session notes) reset between tests so
  // each job starts from a clean, predictable slate.
  for (const org of [ORG_ID, ORG_DISABLED]) {
    await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${org}`);
    await db.execute(sql`DELETE FROM physio_ai_logs WHERE org_id = ${org}`);
    await db.execute(sql`DELETE FROM physio_appointments WHERE org_id = ${org}`);
  }
  await db.execute(sql`
    DELETE FROM physio_hep_compliance_logs
     WHERE hep_id IN (SELECT id FROM physio_hep_programs WHERE org_id = ${ORG_ID})
  `);
  await db.execute(sql`DELETE FROM physio_hep_programs WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_session_notes WHERE org_id = ${ORG_ID}`);
}

beforeAll(async () => {

  // Two orgs: one with the addon ON, one with it OFF.
  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${"Physio Sched Org " + TAG}, ${"PHYSC-" + ORG_ID}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_DISABLED}, ${"Physio Sched Off " + TAG}, ${"PHYSCOFF-" + ORG_DISABLED}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG_ID}, TRUE)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG_DISABLED}, FALSE)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = FALSE
  `);

  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id,
                         phone, email, license_number, org_id)
    VALUES (${PHYSIO_DOC}, 'Phy', 'Sio', 'Physiotherapy', 1,
            '+910001082120', ${"physc-1082@example.test"},
            ${"LIC-1082S-" + PHYSIO_DOC}, ${ORG_ID})
    ON CONFLICT (id) DO UPDATE SET org_id = ${ORG_ID}
  `);
  for (const [pid, org] of [
    [PATIENT_A, ORG_ID],
    [PATIENT_HIGHRISK, ORG_ID],
    [PATIENT_DISABLED, ORG_DISABLED],
  ] as Array<[number, number]>) {
    await db.execute(sql`
      INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                            gender, date_of_birth)
      VALUES (${pid}, ${org}, ${"MRN-1082S-" + pid},
              'Pat', ${"P" + pid}, ${"+9100010" + pid}, ${"p-1082s-" + pid + "@example.test"},
              'other', '1990-01-01')
      ON CONFLICT (id) DO NOTHING
    `);
  }

  const mkEpisode = async (
    org: number,
    patient: number,
    physio: number | null,
    number_: string,
  ): Promise<number> => {
    const [row] = (await db.execute<{ id: number }>(sql`
      INSERT INTO physio_care_episodes
        (org_id, patient_id, primary_physio_id, episode_status, episode_number)
      VALUES (${org}, ${patient}, ${physio}, 'active', ${number_})
      RETURNING id
    `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
    return row!.id;
  };
  epReminder = await mkEpisode(ORG_ID, PATIENT_A, PHYSIO_DOC, "PHY-EP-1082S-RMD");
  epHep = await mkEpisode(ORG_ID, PATIENT_A, PHYSIO_DOC, "PHY-EP-1082S-HEP");
  epStale = await mkEpisode(ORG_ID, PATIENT_A, PHYSIO_DOC, "PHY-EP-1082S-STALE");
  epDisabled = await mkEpisode(
    ORG_DISABLED,
    PATIENT_DISABLED,
    null,
    "PHY-EP-1082S-OFF",
  );

  await wipeDynamic();
});

afterAll(async () => {
  await wipeDynamic();
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id IN (${ORG_ID}, ${ORG_DISABLED})`).catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id = ${PHYSIO_DOC}`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id IN (${PATIENT_A}, ${PATIENT_HIGHRISK}, ${PATIENT_DISABLED})`).catch(() => {});
  await db.execute(sql`DELETE FROM org_settings WHERE org_id IN (${ORG_ID}, ${ORG_DISABLED})`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_organizations WHERE id IN (${ORG_ID}, ${ORG_DISABLED})`).catch(() => {});
});

beforeEach(async () => {
  await wipeDynamic();
});

// ── J1a — Appointment reminders T-24h ────────────────────────────
describe("J1a — runAppointmentReminders24h", () => {
  async function seedTomorrowAppt(): Promise<number> {
    const [row] = (await db.execute<{ id: number }>(sql`
      INSERT INTO physio_appointments
        (org_id, episode_id, patient_id, physio_id, appointment_date,
         start_time, appointment_status)
      VALUES (${ORG_ID}, ${epReminder}, ${PATIENT_A}, ${PHYSIO_DOC},
              (CURRENT_DATE + INTERVAL '1 day')::date, '10:00', 'scheduled')
      RETURNING id
    `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
    return row!.id;
  }

  it("queues one 24h reminder per tomorrow appointment and audits the count", async () => {
    const apptId = await seedTomorrowAppt();
    await __scheduler.runAppointmentReminders24h(ORG_ID);

    const rows = await readLog(ORG_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.notification_type).toBe("physio_reminder_24h");
    expect(rows[0]!.channel).toBe("whatsapp");
    expect(rows[0]!.recipient_type).toBe("patient");
    expect(rows[0]!.recipient_id).toBe(PATIENT_A);
    expect(rows[0]!.appointment_id).toBe(apptId);

    expect(await readAuditSummary(ORG_ID, "appointmentReminders24h")).toMatchObject({
      queued24: 1,
    });
  });

  it("is idempotent — re-running does not double-queue the same appointment", async () => {
    await seedTomorrowAppt();
    await __scheduler.runAppointmentReminders24h(ORG_ID);
    await __scheduler.runAppointmentReminders24h(ORG_ID);

    const rows = await readLog(ORG_ID);
    expect(rows.filter((x) => x.notification_type === "physio_reminder_24h")).toHaveLength(1);
    // The second tick saw the appointment already notified, so it queued
    // nothing.
    expect(await readAuditSummary(ORG_ID, "appointmentReminders24h")).toMatchObject({
      queued24: 0,
    });
  });

  it("ignores appointments that are not for tomorrow", async () => {
    await db.execute(sql`
      INSERT INTO physio_appointments
        (org_id, episode_id, patient_id, physio_id, appointment_date,
         start_time, appointment_status)
      VALUES (${ORG_ID}, ${epReminder}, ${PATIENT_A}, ${PHYSIO_DOC},
              (CURRENT_DATE + INTERVAL '5 days')::date, '10:00', 'scheduled')
    `);
    await __scheduler.runAppointmentReminders24h(ORG_ID);
    expect(await readLog(ORG_ID)).toHaveLength(0);
  });
});

// ── J1b — Appointment reminders T-1h ─────────────────────────────
describe("J1b — runAppointmentReminders1h", () => {
  // The job selects appointments whose start_time falls in
  // [NOW()+45min, NOW()+75min]. That window wraps past midnight for a
  // ~20-minute band each day, during which a single fixed start_time
  // cannot reliably land inside it. We detect the wrap in SQL (using the
  // same session timezone the job runs under) and relax the positive
  // assertion in that rare band so the test stays deterministic.
  async function windowWraps(): Promise<boolean> {
    const r = await db.execute<{ wraps: boolean }>(sql`
      SELECT ((NOW() + INTERVAL '45 minutes')::time
                > (NOW() + INTERVAL '75 minutes')::time) AS wraps
    `);
    return Boolean((r as unknown as { rows: Array<{ wraps: boolean }> }).rows[0]!.wraps);
  }

  async function seedSoonAppt(): Promise<number> {
    const [row] = (await db.execute<{ id: number }>(sql`
      INSERT INTO physio_appointments
        (org_id, episode_id, patient_id, physio_id, appointment_date,
         start_time, appointment_status)
      VALUES (${ORG_ID}, ${epReminder}, ${PATIENT_A}, ${PHYSIO_DOC},
              CURRENT_DATE, ((NOW() + INTERVAL '60 minutes')::time), 'scheduled')
      RETURNING id
    `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
    return row!.id;
  }

  it("queues exactly one 1h reminder for an appointment ~1h out", async () => {
    const apptId = await seedSoonAppt();
    await __scheduler.runAppointmentReminders1h(ORG_ID);
    const rows = await readLog(ORG_ID);

    if (await windowWraps()) {
      // Rare midnight-wrap band: the job ran (audit row written) but the
      // fixed +60min start_time may fall outside the wrapped window.
      expect(await readAuditSummary(ORG_ID, "appointmentReminders1h")).not.toBeNull();
      return;
    }

    expect(rows).toHaveLength(1);
    expect(rows[0]!.notification_type).toBe("physio_reminder_1h");
    expect(rows[0]!.channel).toBe("whatsapp");
    expect(rows[0]!.recipient_id).toBe(PATIENT_A);
    expect(rows[0]!.appointment_id).toBe(apptId);
    expect(await readAuditSummary(ORG_ID, "appointmentReminders1h")).toMatchObject({
      queued1: 1,
    });
  });

  it("does not re-ping an appointment that already has a 1h reminder", async () => {
    if (await windowWraps()) return; // skip during the wrap band
    await seedSoonAppt();
    await __scheduler.runAppointmentReminders1h(ORG_ID);
    await __scheduler.runAppointmentReminders1h(ORG_ID);
    const rows = await readLog(ORG_ID);
    expect(rows.filter((x) => x.notification_type === "physio_reminder_1h")).toHaveLength(1);
  });
});

// ── J2 — No-show risk scoring ────────────────────────────────────
describe("J2 — runNoShowRiskScoring", () => {
  it("scores tomorrow's appointments and alerts the coordinator on high risk", async () => {
    // Seed a poor attendance history so the fallback predictor returns a
    // score >= 70 (attendance_rate 0 alone adds +50 to the base 30).
    for (let i = 0; i < 3; i++) {
      await db.execute(sql`
        INSERT INTO physio_session_notes
          (org_id, episode_id, patient_id, physio_id, session_number,
           session_date, attendance_status, hep_compliance)
        VALUES (${ORG_ID}, ${epReminder}, ${PATIENT_HIGHRISK}, ${PHYSIO_DOC},
                ${i + 1}, (CURRENT_DATE - INTERVAL '7 days')::date, 'no_show', 'missed')
      `);
    }
    const [appt] = (await db.execute<{ id: number }>(sql`
      INSERT INTO physio_appointments
        (org_id, episode_id, patient_id, physio_id, appointment_date,
         start_time, appointment_status)
      VALUES (${ORG_ID}, ${epReminder}, ${PATIENT_HIGHRISK}, ${PHYSIO_DOC},
              (CURRENT_DATE + INTERVAL '1 day')::date, '08:00', 'scheduled')
      RETURNING id
    `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));

    await __scheduler.runNoShowRiskScoring(ORG_ID);

    // The appointment's risk score is persisted.
    const scoreR = await db.execute<{ no_show_risk_score: number | null }>(sql`
      SELECT no_show_risk_score FROM physio_appointments WHERE id = ${appt!.id}
    `);
    const score = (scoreR as unknown as {
      rows: Array<{ no_show_risk_score: number | null }>;
    }).rows[0]!.no_show_risk_score;
    expect(Number(score)).toBeGreaterThanOrEqual(70);

    // A coordinator-facing high-risk alert was written.
    const rows = await readLog(ORG_ID);
    const highRisk = rows.filter((x) => x.notification_type === "physio_noshow_risk_high");
    expect(highRisk).toHaveLength(1);
    expect(highRisk[0]!.channel).toBe("in_app");
    expect(highRisk[0]!.recipient_type).toBe("coordinator");
    expect(highRisk[0]!.appointment_id).toBe(appt!.id);

    const summary = await readAuditSummary(ORG_ID, "noShowRisk");
    expect(summary).toMatchObject({ scored: 1, highRisk: 1 });
  });

  it("scores low-risk appointments without raising an alert", async () => {
    // No prior history → attendance defaults to 1.0 → low score.
    await db.execute(sql`
      INSERT INTO physio_appointments
        (org_id, episode_id, patient_id, physio_id, appointment_date,
         start_time, appointment_status, patient_confirmed_at)
      VALUES (${ORG_ID}, ${epReminder}, ${PATIENT_A}, ${PHYSIO_DOC},
              (CURRENT_DATE + INTERVAL '1 day')::date, '11:00', 'scheduled', NOW())
    `);
    await __scheduler.runNoShowRiskScoring(ORG_ID);

    const rows = await readLog(ORG_ID);
    expect(rows.filter((x) => x.notification_type === "physio_noshow_risk_high")).toHaveLength(0);
    expect(await readAuditSummary(ORG_ID, "noShowRisk")).toMatchObject({
      scored: 1,
      highRisk: 0,
    });
  });
});

// ── J3 — HEP compliance check ────────────────────────────────────
describe("J3 — runHepComplianceCheck", () => {
  it("nudges the patient and alerts the physio for a silent active HEP", async () => {
    // Active HEP with no compliance logs at all → silent > 3 days.
    await db.execute(sql`
      INSERT INTO physio_hep_programs
        (org_id, episode_id, patient_id, physio_id, hep_name, hep_status)
      VALUES (${ORG_ID}, ${epHep}, ${PATIENT_A}, ${PHYSIO_DOC},
              'Knee HEP', 'active')
    `);

    await __scheduler.runHepComplianceCheck(ORG_ID);

    const rows = await readLog(ORG_ID);
    const nudge = rows.filter((x) => x.notification_type === "physio_hep_noncompliance");
    const alert = rows.filter((x) => x.notification_type === "physio_hep_alert");

    // Patient-facing non-compliance nudge (whatsapp → patient).
    expect(nudge).toHaveLength(1);
    expect(nudge[0]!.channel).toBe("whatsapp");
    expect(nudge[0]!.recipient_type).toBe("patient");
    expect(nudge[0]!.recipient_id).toBe(PATIENT_A);

    // Physio inbox alert (in_app → physio).
    expect(alert).toHaveLength(1);
    expect(alert[0]!.channel).toBe("in_app");
    expect(alert[0]!.recipient_type).toBe("physio");
    expect(alert[0]!.recipient_id).toBe(PHYSIO_DOC);

    const summary = await readAuditSummary(ORG_ID, "hepCompliance");
    expect(summary).toMatchObject({ flagged: 1 });
    expect(Number((summary as { messagesGenerated: number }).messagesGenerated)).toBeGreaterThanOrEqual(1);
  });

  it("does not flag a HEP with a recent compliance log", async () => {
    const [hep] = (await db.execute<{ id: number }>(sql`
      INSERT INTO physio_hep_programs
        (org_id, episode_id, patient_id, physio_id, hep_name, hep_status)
      VALUES (${ORG_ID}, ${epHep}, ${PATIENT_A}, ${PHYSIO_DOC}, 'Knee HEP', 'active')
      RETURNING id
    `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
    await db.execute(sql`
      INSERT INTO physio_hep_compliance_logs
        (hep_id, patient_id, log_date, overall_compliance, logged_via)
      VALUES (${hep!.id}, ${PATIENT_A}, CURRENT_DATE, 'done', 'portal')
    `);

    await __scheduler.runHepComplianceCheck(ORG_ID);
    expect(await readLog(ORG_ID)).toHaveLength(0);
    expect(await readAuditSummary(ORG_ID, "hepCompliance")).toMatchObject({ flagged: 0 });
  });

  it("still nudges the patient but silences the physio alert when the physio muted physio_hep_alert (Task #1210)", async () => {
    // Active HEP with no compliance logs at all → silent > 3 days, so
    // the job would normally write BOTH the patient non-compliance
    // nudge AND the physio inbox alert.
    await db.execute(sql`
      INSERT INTO physio_hep_programs
        (org_id, episode_id, patient_id, physio_id, hep_name, hep_status)
      VALUES (${ORG_ID}, ${epHep}, ${PATIENT_A}, ${PHYSIO_DOC},
              'Knee HEP', 'active')
    `);

    // The assigned physio has muted the inbox alert org-wide via their
    // personal Notification preferences. The mutes table is not touched
    // by wipeDynamic(), so we clear the mute in `finally` to keep the
    // next test's slate clean.
    await setNotificationMute({
      orgId: ORG_ID,
      physioId: PHYSIO_DOC,
      notificationType: "physio_hep_alert",
      muted: true,
    });
    try {
      await __scheduler.runHepComplianceCheck(ORG_ID);

      const rows = await readLog(ORG_ID);
      const nudge = rows.filter((x) => x.notification_type === "physio_hep_noncompliance");
      const alert = rows.filter((x) => x.notification_type === "physio_hep_alert");

      // Patient-facing non-compliance nudge still ships — the mute only
      // silences the physio inbox alert, not the patient comms.
      expect(nudge).toHaveLength(1);
      expect(nudge[0]!.recipient_type).toBe("patient");
      expect(nudge[0]!.recipient_id).toBe(PATIENT_A);

      // Physio inbox alert is suppressed before any audit row is written.
      expect(alert).toHaveLength(0);

      // The episode is still counted as flagged — the mute suppresses
      // comms, not the clinical detection.
      expect(await readAuditSummary(ORG_ID, "hepCompliance")).toMatchObject({ flagged: 1 });

      // Un-mute and confirm the next run resumes the physio alert.
      await setNotificationMute({
        orgId: ORG_ID,
        physioId: PHYSIO_DOC,
        notificationType: "physio_hep_alert",
        muted: false,
      });
      await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID}`);
      await __scheduler.runHepComplianceCheck(ORG_ID);
      const resumed = (await readLog(ORG_ID)).filter(
        (x) => x.notification_type === "physio_hep_alert",
      );
      expect(resumed).toHaveLength(1);
      expect(resumed[0]!.recipient_type).toBe("physio");
      expect(resumed[0]!.recipient_id).toBe(PHYSIO_DOC);
    } finally {
      await setNotificationMute({
        orgId: ORG_ID,
        physioId: PHYSIO_DOC,
        notificationType: "physio_hep_alert",
        muted: false,
      });
    }
  });
});

// ── J5 — Weekly population analytics ─────────────────────────────
describe("J5 — runWeeklyAnalytics", () => {
  it("writes a weekly-analytics audit row (pre-warm tick)", async () => {
    await __scheduler.runWeeklyAnalytics(ORG_ID);
    // The job pre-warms the AI recap; its durable trace is the audit row.
    expect(await readAuditSummary(ORG_ID, "weeklyAnalytics")).not.toBeNull();
  });
});

// ── J6 — Stale episode sweep ─────────────────────────────────────
describe("J6 — runStaleEpisodeSweep", () => {
  it("flags an active episode with no recent session and notifies the physio", async () => {
    // epStale has no session notes at all → stale. The sweep reuses the
    // physio_review_due type (in_app + email) for the assigned physio.
    await __scheduler.runStaleEpisodeSweep(ORG_ID);

    const rows = (await readLog(ORG_ID)).filter((x) => x.episode_id === epStale);
    expect(rows.map((x) => x.channel).sort()).toEqual(["email", "in_app"]);
    for (const row of rows) {
      expect(row.notification_type).toBe("physio_review_due");
      expect(row.recipient_id).toBe(PHYSIO_DOC);
    }

    const summary = await readAuditSummary(ORG_ID, "staleEpisodes");
    expect(Number((summary as { stale: number }).stale)).toBeGreaterThanOrEqual(1);
    expect(Number((summary as { notified: number }).notified)).toBeGreaterThanOrEqual(1);
  });

  it("does not flag an episode with a session in the last 30 days", async () => {
    // Give epStale a recent session so it drops off the stale list. The
    // other seeded episodes (epReminder, epHep) have no sessions either,
    // so we assert specifically that epStale produced no rows.
    await db.execute(sql`
      INSERT INTO physio_session_notes
        (org_id, episode_id, patient_id, physio_id, session_number,
         session_date, attendance_status)
      VALUES (${ORG_ID}, ${epStale}, ${PATIENT_A}, ${PHYSIO_DOC}, 1,
              (CURRENT_DATE - INTERVAL '2 days')::date, 'present')
    `);
    await __scheduler.runStaleEpisodeSweep(ORG_ID);
    const rows = (await readLog(ORG_ID)).filter((x) => x.episode_id === epStale);
    expect(rows).toHaveLength(0);
  });
});

// ── Module-disabled no-op guarantee ──────────────────────────────
describe("forEachEnabledOrg — physio_module_enabled gate", () => {
  it("invokes the job for an enabled org but skips a disabled one", async () => {
    const visited: number[] = [];
    await __scheduler.forEachEnabledOrg(async (orgId) => {
      visited.push(orgId);
    });
    // The enabled org is visited; the disabled org is never handed to the
    // job fn even though it owns physio episodes.
    expect(visited).toContain(ORG_ID);
    expect(visited).not.toContain(ORG_DISABLED);
  });

  it("writes no notification or audit rows for a disabled org when a job runs through the gate", async () => {
    // Seed a tomorrow appointment for the DISABLED org, then drive the
    // reminder job through forEachEnabledOrg (the path the real tick
    // uses). The disabled org must be skipped entirely — no rows.
    await db.execute(sql`
      INSERT INTO physio_appointments
        (org_id, episode_id, patient_id, physio_id, appointment_date,
         start_time, appointment_status)
      VALUES (${ORG_DISABLED}, ${epDisabled}, ${PATIENT_DISABLED}, NULL,
              (CURRENT_DATE + INTERVAL '1 day')::date, '10:00', 'scheduled')
    `);

    await __scheduler.forEachEnabledOrg((orgId) =>
      __scheduler.runAppointmentReminders24h(orgId),
    );

    expect(await readLog(ORG_DISABLED)).toHaveLength(0);
    expect(await readAuditSummary(ORG_DISABLED, "appointmentReminders24h")).toBeNull();
    // Meanwhile the enabled org still got serviced (no appt seeded for it
    // here, so just the audit row with queued24: 0).
    expect(await readAuditSummary(ORG_ID, "appointmentReminders24h")).toMatchObject({
      queued24: 0,
    });
  });
});
