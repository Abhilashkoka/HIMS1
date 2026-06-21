/**
 * Task #1103 — integration coverage for the J7 "appointment confirm
 * reminder" scheduler sweep.
 *
 * The sweep finds scheduled appointments ~24h out that the patient has
 * not yet confirmed and queues a one-tap confirm nudge. The durable
 * side-effects asserted here are the rows it writes to
 * `physio_notifications_log` (one in_app row always; one sms row only
 * when the patient holds `sms_consent` + a phone) and the per-tick
 * summary on `physio_ai_logs` (`ai_function = 'scheduler:appointment
 * ConfirmReminders'`).
 *
 * The job is invoked directly through the `__scheduler` test export so
 * the assertions don't depend on the wall-clock tick.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensurePhysioTables } from "../services/physio/bootstrap";
import { __scheduler } from "../services/physio/scheduler";

const TAG = `1103confirm_${process.pid}`;
const ORG_ID = 1_103_100;
const PATIENT_CONSENT = 1_103_110; // sms_consent = TRUE
const PATIENT_NOCONSENT = 1_103_111; // sms_consent = FALSE
const PATIENT_NOPHONE = 1_103_112; // sms_consent = TRUE but no phone
const PHYSIO_DOC = 1_103_120;

let episodeId = 0;
let prevPublicBase: string | undefined;

interface LogRow extends Record<string, unknown> {
  notification_type: string;
  channel: string;
  recipient_type: string | null;
  recipient_id: number | null;
  appointment_id: number | null;
  payload: Record<string, unknown> | null;
}

async function readReminderLog(orgId: number): Promise<LogRow[]> {
  const r = await db.execute<LogRow>(sql`
    SELECT notification_type, channel, recipient_type, recipient_id,
           appointment_id, payload
      FROM physio_notifications_log
     WHERE org_id = ${orgId}
       AND notification_type = 'physio_appointment_reminder'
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
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_ai_logs WHERE org_id = ${ORG_ID}`);
  await db.execute(sql`DELETE FROM physio_appointments WHERE org_id = ${ORG_ID}`);
}

async function seedUpcomingAppt(
  patientId: number,
  opts: { confirmed?: boolean } = {},
): Promise<number> {
  const [row] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_appointments
      (org_id, episode_id, patient_id, physio_id, appointment_date,
       start_time, appointment_status, patient_confirmed_at)
    VALUES (${ORG_ID}, ${episodeId}, ${patientId}, ${PHYSIO_DOC},
            (NOW() + INTERVAL '24 hours')::date,
            (NOW() + INTERVAL '24 hours')::time,
            'scheduled',
            ${opts.confirmed ? sql`NOW()` : sql`NULL`})
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  return row!.id;
}

beforeAll(async () => {
  await ensurePhysioTables();

  // PUBLIC_BASE_URL so the confirm + portal links resolve to a real
  // host and we can assert the URL is present in the payload.
  prevPublicBase = process.env["PUBLIC_BASE_URL"];
  process.env["PUBLIC_BASE_URL"] = "https://hims.example.test";

  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG_ID}, ${"Physio Confirm Org " + TAG}, ${"PHYCFM-" + ORG_ID}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG_ID}, TRUE)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE
  `);

  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id,
                         phone, email, license_number, org_id)
    VALUES (${PHYSIO_DOC}, 'Phy', 'Sio', 'Physiotherapy', 1,
            '+910001103120', ${"phycfm-1103@example.test"},
            ${"LIC-1103C-" + PHYSIO_DOC}, ${ORG_ID})
    ON CONFLICT (id) DO UPDATE SET org_id = ${ORG_ID}
  `);

  // PATIENT_CONSENT — sms_consent TRUE + phone.
  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                          gender, date_of_birth, sms_consent)
    VALUES (${PATIENT_CONSENT}, ${ORG_ID}, ${"MRN-1103C-" + PATIENT_CONSENT},
            'Pat', 'Consent', '+910001103110', 'p1103110@example.test',
            'other', '1990-01-01', TRUE)
    ON CONFLICT (id) DO UPDATE SET sms_consent = TRUE, phone = '+910001103110'
  `);
  // PATIENT_NOCONSENT — sms_consent FALSE + phone.
  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                          gender, date_of_birth, sms_consent)
    VALUES (${PATIENT_NOCONSENT}, ${ORG_ID}, ${"MRN-1103C-" + PATIENT_NOCONSENT},
            'Pat', 'NoConsent', '+910001103111', 'p1103111@example.test',
            'other', '1990-01-01', FALSE)
    ON CONFLICT (id) DO UPDATE SET sms_consent = FALSE, phone = '+910001103111'
  `);
  // PATIENT_NOPHONE — sms_consent TRUE but a blank phone (the dev DB
  // enforces NOT NULL on patients.phone, so we use an empty string;
  // the job treats a whitespace-only phone as "no phone").
  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                          gender, date_of_birth, sms_consent)
    VALUES (${PATIENT_NOPHONE}, ${ORG_ID}, ${"MRN-1103C-" + PATIENT_NOPHONE},
            'Pat', 'NoPhone', '', 'p1103112@example.test',
            'other', '1990-01-01', TRUE)
    ON CONFLICT (id) DO UPDATE SET sms_consent = TRUE, phone = ''
  `);

  const [ep] = (await db.execute<{ id: number }>(sql`
    INSERT INTO physio_care_episodes
      (org_id, patient_id, primary_physio_id, episode_status, episode_number)
    VALUES (${ORG_ID}, ${PATIENT_CONSENT}, ${PHYSIO_DOC}, 'active', 'PHY-EP-1103C')
    RETURNING id
  `).then((r) => (r as unknown as { rows: Array<{ id: number }> }).rows));
  episodeId = ep!.id;

  await wipeDynamic();
});

afterAll(async () => {
  await wipeDynamic();
  await db.execute(sql`DELETE FROM physio_care_episodes WHERE org_id = ${ORG_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM doctors WHERE id = ${PHYSIO_DOC}`).catch(() => {});
  await db.execute(sql`DELETE FROM patients WHERE id IN (${PATIENT_CONSENT}, ${PATIENT_NOCONSENT}, ${PATIENT_NOPHONE})`).catch(() => {});
  await db.execute(sql`DELETE FROM org_settings WHERE org_id = ${ORG_ID}`).catch(() => {});
  await db.execute(sql`DELETE FROM auth_organizations WHERE id = ${ORG_ID}`).catch(() => {});
  if (prevPublicBase === undefined) delete process.env["PUBLIC_BASE_URL"];
  else process.env["PUBLIC_BASE_URL"] = prevPublicBase;
});

beforeEach(async () => {
  await wipeDynamic();
});

describe("J7 — runAppointmentConfirmReminders", () => {
  it("queues an in_app + sms nudge for a consenting patient ~24h out", async () => {
    const apptId = await seedUpcomingAppt(PATIENT_CONSENT);
    await __scheduler.runAppointmentConfirmReminders(ORG_ID);

    const rows = await readReminderLog(ORG_ID);
    const channels = rows.map((r) => r.channel).sort();
    expect(channels).toEqual(["in_app", "sms"]);
    for (const row of rows) {
      expect(row.recipient_type).toBe("patient");
      expect(row.recipient_id).toBe(PATIENT_CONSENT);
      expect(row.appointment_id).toBe(apptId);
      // The confirm deep-link is carried in the payload for both channels.
      const confirmUrl = (row.payload as { confirmUrl?: string } | null)?.confirmUrl;
      expect(typeof confirmUrl).toBe("string");
      expect(confirmUrl).toContain(`/api/physio/public/confirm/${apptId}.`);
    }

    expect(await readAuditSummary(ORG_ID, "appointmentConfirmReminders")).toMatchObject({
      queuedInApp: 1,
      queuedSms: 1,
      skippedNoConsent: 0,
    });
  });

  it("falls back to in_app only when the patient has no sms_consent", async () => {
    await seedUpcomingAppt(PATIENT_NOCONSENT);
    await __scheduler.runAppointmentConfirmReminders(ORG_ID);

    const rows = await readReminderLog(ORG_ID);
    expect(rows.map((r) => r.channel)).toEqual(["in_app"]);
    expect(rows[0]!.recipient_id).toBe(PATIENT_NOCONSENT);

    expect(await readAuditSummary(ORG_ID, "appointmentConfirmReminders")).toMatchObject({
      queuedInApp: 1,
      queuedSms: 0,
      skippedNoConsent: 1,
    });
  });

  it("falls back to in_app only when a consenting patient has no phone", async () => {
    await seedUpcomingAppt(PATIENT_NOPHONE);
    await __scheduler.runAppointmentConfirmReminders(ORG_ID);

    const rows = await readReminderLog(ORG_ID);
    expect(rows.map((r) => r.channel)).toEqual(["in_app"]);
    expect(await readAuditSummary(ORG_ID, "appointmentConfirmReminders")).toMatchObject({
      queuedSms: 0,
      skippedNoConsent: 1,
    });
  });

  it("skips an appointment the patient already confirmed", async () => {
    await seedUpcomingAppt(PATIENT_CONSENT, { confirmed: true });
    await __scheduler.runAppointmentConfirmReminders(ORG_ID);

    expect(await readReminderLog(ORG_ID)).toHaveLength(0);
    expect(await readAuditSummary(ORG_ID, "appointmentConfirmReminders")).toMatchObject({
      queuedInApp: 0,
      queuedSms: 0,
    });
  });

  it("is idempotent — re-running does not double-queue the same appointment", async () => {
    await seedUpcomingAppt(PATIENT_CONSENT);
    await __scheduler.runAppointmentConfirmReminders(ORG_ID);
    await __scheduler.runAppointmentConfirmReminders(ORG_ID);

    // Exactly one in_app + one sms across both ticks.
    const rows = await readReminderLog(ORG_ID);
    expect(rows.map((r) => r.channel).sort()).toEqual(["in_app", "sms"]);
    // Second tick saw the appointment already notified → queued nothing.
    expect(await readAuditSummary(ORG_ID, "appointmentConfirmReminders")).toMatchObject({
      queuedInApp: 0,
      queuedSms: 0,
    });
  });

  it("ignores appointments outside the ~24h window", async () => {
    // 5 days out — far outside [now+23h, now+25h].
    await db.execute(sql`
      INSERT INTO physio_appointments
        (org_id, episode_id, patient_id, physio_id, appointment_date,
         start_time, appointment_status)
      VALUES (${ORG_ID}, ${episodeId}, ${PATIENT_CONSENT}, ${PHYSIO_DOC},
              (NOW() + INTERVAL '5 days')::date,
              (NOW() + INTERVAL '5 days')::time, 'scheduled')
    `);
    await __scheduler.runAppointmentConfirmReminders(ORG_ID);
    expect(await readReminderLog(ORG_ID)).toHaveLength(0);
  });
});
