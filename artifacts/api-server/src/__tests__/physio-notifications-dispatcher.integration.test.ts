/**
 * Integration test for Task #1080: physio notifications dispatcher.
 *
 * Confirms `recordPhysioNotification` writes one audit row per
 * channel and queues sms/whatsapp/email rows; the dispatcher honours
 * the SMS / WhatsApp / email seams; and the row's `status` flips
 * queued → sent (or → failed when the provider rejects, with a
 * legible `error_message`). Also confirms the admin viewer route
 * surfaces the rows + per-channel summary.
 */
import "./setup";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { db, doctorsTable, patientsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

// Task #1159 — mock the SMTP `sendMail` seam so the email dispatch
// path can be exercised end-to-end without actually opening an SMTP
// connection. `isEmailConfigured` is preserved from the real module so
// the existing "SMTP not configured → failed" test below keeps
// asserting the env-var contract unchanged.
vi.mock("../services/email", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/email")>();
  return {
    ...actual,
    sendMail: vi.fn(async () => true),
  };
});
import * as emailService from "../services/email";

import {
  recordPhysioNotification,
  recordPhysioEvent,
} from "../services/physio/notificationTypes";
import {
  dispatchPendingPhysioNotifications,
  dispatchPhysioNotificationById,
  __testing as physioTesting,
} from "../services/physio/notifications-dispatcher";
import {
  setSmsProvider,
  resetSmsProvider,
  type SmsProvider,
} from "../services/vc/sms-provider";
import {
  setWhatsAppProvider,
  resetWhatsAppProvider,
  type WhatsAppProvider,
} from "../services/vc/notifications-dispatcher";

const ORG = 1_080_001;
const PATIENT_ID = 1_080_010;
const DOCTOR_ID = 1_080_020;
const TAG = `1080_${process.pid}`;

let app: import("express").Express;
let authUserId = 0;
let authSessionId = 0;

async function cleanup() {
  await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${ORG}`);
}

beforeAll(async () => {
  process.env["SESSION_SECRET"] = process.env["SESSION_SECRET"] ?? "test-secret-1080";

  // Seed a patient + doctor so the dispatcher can resolve recipient
  // contact addresses. Both rows are idempotent across reruns.
  await db
    .delete(patientsTable)
    .where(eq(patientsTable.id, PATIENT_ID))
    .catch(() => {});
  await db
    .delete(doctorsTable)
    .where(eq(doctorsTable.id, DOCTOR_ID))
    .catch(() => {});
  await db.execute(sql`
    INSERT INTO patients (id, org_id, mrn, first_name, last_name, phone, email,
                          gender, date_of_birth)
    VALUES (${PATIENT_ID}, ${ORG}, ${'MRN-1080-' + PATIENT_ID},
            'Phys', 'Test', '+910001081010',
            'phys-1080@example.test', 'other', '1990-01-01')
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO doctors (id, first_name, last_name, specialization, department_id,
                         phone, email, license_number, org_id)
    VALUES (${DOCTOR_ID}, 'Surg', 'Test', 'Ortho', 1,
            '+910001081020', 'doc-1080@example.test', 'LIC-1080', ${ORG})
    ON CONFLICT (id) DO NOTHING
  `);

  // Org row + physio module enablement so the feature guard lets
  // /api/physio/notifications requests through. Per Task #1148 we key
  // on `org_settings.org_id` (the multi-tenant discriminator from
  // migration 0005); the surrogate `id` PK is not referenced. We also
  // need a parent `auth_organizations` row because `auth_users.org_id`
  // FKs into it.
  await db.execute(sql`
    INSERT INTO auth_organizations (id, name, short_code, is_active)
    VALUES (${ORG}, 'Physio Test Org 1080', ${'PHY1080-' + ORG}, true)
    ON CONFLICT (id) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO org_settings (org_id, physio_module_enabled)
    VALUES (${ORG}, TRUE)
    ON CONFLICT (org_id) DO UPDATE SET physio_module_enabled = TRUE
  `);

  // Seed an auth user + active session so requireAuth's session
  // lookup succeeds.
  const u = await db.execute(sql`
    INSERT INTO auth_users (username, password_hash, full_name, role, branch_id, org_id, is_active)
    VALUES (${TAG + "-u"}, 'x', ${TAG + "-u"}, 'org_admin', null, ${ORG}, true)
    ON CONFLICT (username) DO UPDATE SET is_active = true
    RETURNING id
  `);
  authUserId = Number((u as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
  const s = await db.execute(sql`
    INSERT INTO auth_sessions (user_id, branch_id, last_active_at, expires_at, is_active)
    VALUES (${authUserId}, null, now(), now() + interval '1 hour', true)
    RETURNING id
  `);
  authSessionId = Number((s as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);

  await cleanup();
  const mod = await import("../app");
  app = mod.default as import("express").Express;
});

beforeEach(async () => {
  await cleanup();
  resetSmsProvider();
  resetWhatsAppProvider();
});

afterAll(async () => {
  await cleanup();
  resetSmsProvider();
  resetWhatsAppProvider();
  if (authSessionId) {
    await db.execute(sql`DELETE FROM auth_sessions WHERE id = ${authSessionId}`).catch(() => {});
  }
  if (authUserId) {
    await db.execute(sql`DELETE FROM auth_users WHERE id = ${authUserId}`).catch(() => {});
  }
});

function authHeader(): string {
  const token = jwt.sign(
    {
      userId: authUserId,
      username: TAG + "-u",
      role: "org_admin",
      branchId: null,
      sessionId: authSessionId,
      orgId: ORG,
    },
    process.env["SESSION_SECRET"] ?? "test-secret-1080",
    { expiresIn: "1h" },
  );
  return `Bearer ${token}`;
}

describe("Physio notifications dispatcher", () => {
  it("renderForRow includes the per-type subject + intro", () => {
    const out = physioTesting.renderForRow({
      id: 1,
      org_id: ORG,
      episode_id: null,
      appointment_id: null,
      recipient_type: "patient",
      recipient_id: PATIENT_ID,
      recipient: "+910001081010",
      notification_type: "physio_reminder_24h",
      channel: "sms",
      message: null,
      payload: null,
    });
    expect(out.subject).toContain("tomorrow");
    expect(out.text).toContain("physiotherapy");
  });

  it("recordPhysioNotification queues an sms row with the patient's phone resolved", async () => {
    await recordPhysioNotification({
      orgId: ORG,
      notificationType: "physio_reminder_24h",
      channel: "sms",
      recipientType: "patient",
      recipientId: PATIENT_ID,
    });
    const r = await db.execute(sql`
      SELECT status, recipient FROM physio_notifications_log
       WHERE org_id = ${ORG} AND channel = 'sms'
       ORDER BY id DESC LIMIT 1
    `);
    const row = (r as unknown as { rows: Array<{ status: string; recipient: string }> }).rows[0]!;
    expect(row.status).toBe("queued");
    expect(row.recipient).toBe("+910001081010");
  });

  it("in_app rows are written as status=sent (audit row IS the delivery)", async () => {
    await recordPhysioNotification({
      orgId: ORG,
      notificationType: "physio_referral_created",
      channel: "in_app",
      recipientType: "coordinator",
      recipientId: 1,
    });
    const r = await db.execute(sql`
      SELECT status, sent_at, delivered FROM physio_notifications_log
       WHERE org_id = ${ORG} AND channel = 'in_app'
       ORDER BY id DESC LIMIT 1
    `);
    const row = (r as unknown as { rows: Array<{ status: string; sent_at: Date | null; delivered: boolean }> }).rows[0]!;
    expect(row.status).toBe("sent");
    expect(row.sent_at).not.toBeNull();
    expect(row.delivered).toBe(true);
  });

  it("rows whose recipient cannot be resolved are written as status=failed", async () => {
    await recordPhysioNotification({
      orgId: ORG,
      notificationType: "physio_reminder_24h",
      channel: "sms",
      recipientType: "patient",
      recipientId: 999_999_999, // does not exist
    });
    const r = await db.execute(sql`
      SELECT status, error_message, failed_at FROM physio_notifications_log
       WHERE org_id = ${ORG} AND channel = 'sms'
       ORDER BY id DESC LIMIT 1
    `);
    const row = (r as unknown as { rows: Array<{ status: string; error_message: string; failed_at: Date | null }> }).rows[0]!;
    expect(row.status).toBe("failed");
    expect(row.error_message).toContain("no recipient");
    expect(row.failed_at).not.toBeNull();
  });

  it("dispatches a queued sms row via the sms seam and flips status to sent", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "physio-sms-1" }));
    setSmsProvider({ send } as SmsProvider);

    await recordPhysioNotification({
      orgId: ORG,
      notificationType: "physio_reminder_1h",
      channel: "sms",
      recipientType: "patient",
      recipientId: PATIENT_ID,
    });
    const result = await dispatchPendingPhysioNotifications();
    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
    const arg = (send.mock.calls as unknown as Array<[{ to: string; body: string }]>)[0]![0];
    expect(arg.to).toBe("+910001081010");
    expect(arg.body).toContain("1 hour");

    const r = await db.execute(sql`
      SELECT status, provider_message_id, error_message FROM physio_notifications_log
       WHERE org_id = ${ORG} AND channel = 'sms' ORDER BY id DESC LIMIT 1
    `);
    const row = (r as unknown as { rows: Array<{ status: string; provider_message_id: string; error_message: string | null }> }).rows[0]!;
    expect(row.status).toBe("sent");
    expect(row.provider_message_id).toBe("physio-sms-1");
    expect(row.error_message).toBeNull();
  });

  it("dispatches a queued whatsapp row via the whatsapp seam", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "physio-wa-1" }));
    setWhatsAppProvider({ send } as WhatsAppProvider);

    await recordPhysioNotification({
      orgId: ORG,
      notificationType: "physio_appointment_booked",
      channel: "whatsapp",
      recipientType: "patient",
      recipientId: PATIENT_ID,
    });
    const result = await dispatchPendingPhysioNotifications();
    expect(result.sent).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("marks an sms row failed with error_message when provider rejects it", async () => {
    setSmsProvider({
      async send() {
        return { ok: false, error: "physio-carrier rejected" };
      },
    });
    await recordPhysioNotification({
      orgId: ORG,
      notificationType: "physio_reminder_1h",
      channel: "sms",
      recipientType: "patient",
      recipientId: PATIENT_ID,
    });
    const result = await dispatchPendingPhysioNotifications();
    expect(result.failed).toBe(1);
    const r = await db.execute(sql`
      SELECT status, error_message, failed_at FROM physio_notifications_log
       WHERE org_id = ${ORG} AND channel = 'sms' ORDER BY id DESC LIMIT 1
    `);
    const row = (r as unknown as { rows: Array<{ status: string; error_message: string; failed_at: Date | null }> }).rows[0]!;
    expect(row.status).toBe("failed");
    expect(row.error_message).toBe("physio-carrier rejected");
    expect(row.failed_at).not.toBeNull();
  });

  it("dispatches a physio_review_due email through the SMTP seam with the deep-link anchor and clinician copy (Task #1159)", async () => {
    // Stand the SMTP env vars up so the dispatcher's
    // `isEmailConfigured()` gate passes; the mocked `sendMail` returns
    // true without touching the network.
    const prev = {
      host: process.env["SMTP_HOST"],
      port: process.env["SMTP_PORT"],
      from: process.env["SMTP_FROM"],
    };
    process.env["SMTP_HOST"] = "smtp.test.invalid";
    process.env["SMTP_PORT"] = "587";
    process.env["SMTP_FROM"] = "noreply@hims.test";
    const sendMailMock = vi.mocked(emailService.sendMail);
    sendMailMock.mockClear();
    sendMailMock.mockResolvedValue(true);

    try {
      const link = `https://hims.example.test/physio/episodes/4242?tab=reviews`;
      // Mirror the J4 scheduler's payload shape so this test catches
      // any drift between the row J4 writes and the body the
      // dispatcher actually ships (subject, intro, deep-link anchor).
      await recordPhysioNotification({
        orgId: ORG,
        notificationType: "physio_review_due",
        channel: "email",
        recipientType: "physio",
        recipientId: DOCTOR_ID,
        episodeId: 4242,
        message: "Progress review for episode #4242 is overdue.",
        payload: {
          link,
          detail: "Progress review for episode #4242 is overdue.",
        },
      });

      const result = await dispatchPendingPhysioNotifications();
      expect(result.sent).toBe(1);
      expect(result.failed).toBe(0);

      // Exactly one SMTP send, addressed to the seeded physio's
      // mailbox, with the rendered subject + body shipped through.
      expect(sendMailMock).toHaveBeenCalledTimes(1);
      const msg = sendMailMock.mock.calls[0]![0] as {
        to: string;
        subject: string;
        text: string;
        html?: string;
      };
      expect(msg.to).toBe("doc-1080@example.test");
      // Subject + intro come from `copyFor("physio_review_due")`.
      // Asserting the literal strings (not just a substring of one
      // word) catches future copy edits that would silently drift the
      // clinician-facing wording.
      expect(msg.subject).toBe("Physio progress review overdue");
      expect(msg.text).toContain(
        "A scheduled physiotherapy progress review is overdue. Please complete it as soon as possible so the patient's plan stays on track.",
      );
      // The deep-link rides in `payload.link` — plaintext renders it
      // as `Open: <url>` and HTML wraps it in an "Open in HIMS"
      // anchor. Both must point at the exact `?tab=reviews` URL the
      // J4 scheduler builds via `buildPhysioEpisodeReviewsUrl`.
      expect(msg.text).toContain(`Open: ${link}`);
      expect(msg.html).toBeDefined();
      expect(msg.html!).toContain(`<a href="${link}">Open in HIMS</a>`);
      // The renderer also forwards the `payload.detail` line so the
      // clinician sees which episode is overdue at a glance.
      expect(msg.text).toContain("Progress review for episode #4242 is overdue.");

      // Row flips to `sent` with `error_message` cleared so the
      // admin notifications viewer shows it as delivered.
      const r = await db.execute(sql`
        SELECT status, sent_at, error_message FROM physio_notifications_log
         WHERE org_id = ${ORG} AND notification_type = 'physio_review_due'
         ORDER BY id DESC LIMIT 1
      `);
      const row = (r as unknown as {
        rows: Array<{ status: string; sent_at: Date | null; error_message: string | null }>;
      }).rows[0]!;
      expect(row.status).toBe("sent");
      expect(row.sent_at).not.toBeNull();
      expect(row.error_message).toBeNull();
    } finally {
      if (prev.host === undefined) delete process.env["SMTP_HOST"];
      else process.env["SMTP_HOST"] = prev.host;
      if (prev.port === undefined) delete process.env["SMTP_PORT"];
      else process.env["SMTP_PORT"] = prev.port;
      if (prev.from === undefined) delete process.env["SMTP_FROM"];
      else process.env["SMTP_FROM"] = prev.from;
      sendMailMock.mockClear();
    }
  });

  it("marks an email row failed when SMTP is not configured", async () => {
    // The doctor seed has an email address; the dispatcher must hit
    // the SMTP seam and (when unconfigured) mark the row failed.
    const prevHost = process.env["SMTP_HOST"];
    delete process.env["SMTP_HOST"];
    try {
      await recordPhysioNotification({
        orgId: ORG,
        notificationType: "physio_progress_report",
        channel: "email",
        recipientType: "doctor",
        recipientId: DOCTOR_ID,
      });
      const result = await dispatchPendingPhysioNotifications();
      expect(result.failed).toBe(1);
      const r = await db.execute(sql`
        SELECT status, error_message FROM physio_notifications_log
         WHERE org_id = ${ORG} AND channel = 'email' ORDER BY id DESC LIMIT 1
      `);
      const row = (r as unknown as { rows: Array<{ status: string; error_message: string }> }).rows[0]!;
      expect(row.status).toBe("failed");
      expect(row.error_message).toContain("email transport not configured");
    } finally {
      if (prevHost !== undefined) process.env["SMTP_HOST"] = prevHost;
    }
  });

  it("is idempotent: a second dispatch pass does not re-send an already-sent row", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "physio-sms-id" }));
    setSmsProvider({ send });
    await recordPhysioNotification({
      orgId: ORG,
      notificationType: "physio_reminder_1h",
      channel: "sms",
      recipientType: "patient",
      recipientId: PATIENT_ID,
    });
    await dispatchPendingPhysioNotifications();
    const second = await dispatchPendingPhysioNotifications();
    expect(second.scanned).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("dispatchPhysioNotificationById drains a single queued row", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "physio-by-id" }));
    setSmsProvider({ send });
    await recordPhysioNotification({
      orgId: ORG,
      notificationType: "physio_reminder_1h",
      channel: "sms",
      recipientType: "patient",
      recipientId: PATIENT_ID,
    });
    const r = await db.execute(sql`
      SELECT id FROM physio_notifications_log
       WHERE org_id = ${ORG} AND channel = 'sms' ORDER BY id DESC LIMIT 1
    `);
    const id = Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    const result = await dispatchPhysioNotificationById(id);
    expect(result.sent).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("recordPhysioEvent fans out to all channels in the registry", async () => {
    // physio_appointment_booked → patient/sms + patient/whatsapp + patient/email
    setSmsProvider({ async send() { return { ok: true, providerMessageId: "fanout-sms" }; } });
    setWhatsAppProvider({ async send() { return { ok: true, providerMessageId: "fanout-wa" }; } } as WhatsAppProvider);
    await recordPhysioEvent("physio_appointment_booked", {
      orgId: ORG,
      recipientType: "patient",
      recipientId: PATIENT_ID,
    });
    const r = await db.execute(sql`
      SELECT channel, status FROM physio_notifications_log
       WHERE org_id = ${ORG} AND notification_type = 'physio_appointment_booked'
       ORDER BY id ASC
    `);
    const rows = (r as unknown as { rows: Array<{ channel: string; status: string }> }).rows;
    expect(rows.length).toBeGreaterThanOrEqual(2); // at minimum sms + whatsapp
    const channels = new Set(rows.map((x) => x.channel));
    expect(channels.has("sms")).toBe(true);
    expect(channels.has("whatsapp")).toBe(true);
  });

  describe("queue handler path", () => {
    it("queue handler drains a queued row through the sms seam (success path)", async () => {
      const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "queue-ok-1" }));
      setSmsProvider({ send });
      await recordPhysioNotification({
        orgId: ORG,
        notificationType: "physio_reminder_1h",
        channel: "sms",
        recipientType: "patient",
        recipientId: PATIENT_ID,
      });
      // Drive the registered job handler exactly the way the queue would.
      const { getQueueAdapter, JOB_NAMES } = await import("../lib/queue");
      const q = getQueueAdapter();
      // Ensure handlers are registered for this test process.
      const { initJobHandlers } = await import("../services/jobs/index");
      initJobHandlers();
      const r = await db.execute(sql`
        SELECT id FROM physio_notifications_log
         WHERE org_id = ${ORG} AND channel = 'sms' ORDER BY id DESC LIMIT 1
      `);
      const id = Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
      await q.enqueue(JOB_NAMES.PHYSIO_NOTIFICATION_DISPATCH, { logId: id });
      // For the in-memory queue used in tests, enqueue runs the
      // handler synchronously. Either way, give it a tick to settle.
      await new Promise((r) => setTimeout(r, 100));
      const r2 = await db.execute(sql`
        SELECT status FROM physio_notifications_log WHERE id = ${id}
      `);
      const row = (r2 as unknown as { rows: Array<{ status: string }> }).rows[0]!;
      expect(row.status).toBe("sent");
      expect(send).toHaveBeenCalledTimes(1);
    });

    it("queue handler leaves the row terminally `failed` when the provider rejects (no perpetual queued)", async () => {
      setSmsProvider({
        async send() {
          return { ok: false, error: "queue-test rejected" };
        },
      });
      await recordPhysioNotification({
        orgId: ORG,
        notificationType: "physio_reminder_1h",
        channel: "sms",
        recipientType: "patient",
        recipientId: PATIENT_ID,
      });
      const { getQueueAdapter, JOB_NAMES } = await import("../lib/queue");
      const { initJobHandlers } = await import("../services/jobs/index");
      initJobHandlers();
      const q = getQueueAdapter();
      const r = await db.execute(sql`
        SELECT id FROM physio_notifications_log
         WHERE org_id = ${ORG} AND channel = 'sms' ORDER BY id DESC LIMIT 1
      `);
      const id = Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
      await q.enqueue(JOB_NAMES.PHYSIO_NOTIFICATION_DISPATCH, { logId: id });
      await new Promise((r) => setTimeout(r, 100));
      // Critical: the row must persist as `failed` with the error
      // message — NOT be reset to `queued` for an unbounded retry.
      const r2 = await db.execute(sql`
        SELECT status, error_message, failed_at FROM physio_notifications_log
         WHERE id = ${id}
      `);
      const row = (r2 as unknown as {
        rows: Array<{ status: string; error_message: string; failed_at: Date | null }>;
      }).rows[0]!;
      expect(row.status).toBe("failed");
      expect(row.error_message).toBe("queue-test rejected");
      expect(row.failed_at).not.toBeNull();
    });
  });

  describe("admin viewer routes", () => {
    it("GET /api/physio/notifications returns recent rows scoped to the caller's org", async () => {
      await recordPhysioNotification({
        orgId: ORG,
        notificationType: "physio_reminder_24h",
        channel: "in_app",
        recipientType: "physio",
        recipientId: DOCTOR_ID,
      });
      const res = await request(app)
        .get("/api/physio/notifications?channel=in_app")
        .set("Authorization", authHeader());
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.rows)).toBe(true);
      expect(res.body.rows.length).toBeGreaterThan(0);
      expect(res.body.rows[0].channel).toBe("in_app");
      expect(res.body.rows[0].status).toBe("sent");
    });

    it("GET /api/physio/notifications rejects tokens missing orgId (no cross-tenant leak)", async () => {
      const tokenNoOrg = jwt.sign(
        {
          userId: authUserId,
          username: TAG + "-u",
          role: "org_admin",
          branchId: null,
          sessionId: authSessionId,
          // orgId deliberately omitted
        },
        process.env["SESSION_SECRET"] ?? "test-secret-1080",
        { expiresIn: "1h" },
      );
      const res = await request(app)
        .get("/api/physio/notifications")
        .set("Authorization", `Bearer ${tokenNoOrg}`);
      expect(res.status).toBe(401);
      expect(res.body?.code).toBe("TOKEN_MISSING_ORG");
    });

    it("POST /api/physio/notifications/run-dispatch only drains the caller's org (no cross-tenant dispatch)", async () => {
      const OTHER_ORG = ORG + 999;
      // Reset state: clear any leftover queued rows for the caller's
      // org from prior tests so we can assert exact send counts below.
      await db.execute(sql`
        DELETE FROM physio_notifications_log
         WHERE org_id = ${ORG} AND status IN ('queued','sending')
      `);
      // Seed a parallel queued row for a *different* org with the
      // same patient recipient so the dispatcher would resolve a
      // phone if the row were drained.
      await db.execute(sql`
        INSERT INTO auth_organizations (id, name, short_code, is_active)
        VALUES (${OTHER_ORG}, 'Other Org 1080', ${'O' + OTHER_ORG}, true)
        ON CONFLICT (id) DO NOTHING
      `);
      await db.execute(sql`
        INSERT INTO physio_notifications_log
          (org_id, recipient_type, recipient_id, recipient,
           notification_type, channel, message, status, created_at, updated_at)
        VALUES (${OTHER_ORG}, 'patient', ${PATIENT_ID}, '+910001081010',
                'physio_reminder_1h', 'sms', 'do not send me', 'queued', NOW(), NOW())
      `);
      // Caller's own queued row — record it via direct INSERT to
      // avoid the in-process enqueue side effect that may immediately
      // drain it before this endpoint runs.
      await db.execute(sql`
        INSERT INTO physio_notifications_log
          (org_id, recipient_type, recipient_id, recipient,
           notification_type, channel, message, status, created_at, updated_at)
        VALUES (${ORG}, 'patient', ${PATIENT_ID}, '+919999999000',
                'physio_reminder_1h', 'sms', 'caller-org row', 'queued', NOW(), NOW())
      `);

      const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "tenant-scoped" }));
      setSmsProvider({ send });

      const res = await request(app)
        .post("/api/physio/notifications/run-dispatch")
        .set("Authorization", authHeader())
        .send({ limit: 100 });
      expect(res.status).toBe(200);
      // Exactly one row drained — the caller's own. The OTHER_ORG row
      // must remain untouched in `queued` and must NOT have hit the
      // provider.
      expect(res.body.sent).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);

      const r = await db.execute(sql`
        SELECT status FROM physio_notifications_log
         WHERE org_id = ${OTHER_ORG} AND notification_type = 'physio_reminder_1h'
         ORDER BY id DESC LIMIT 1
      `);
      const row = (r as unknown as { rows: Array<{ status: string }> }).rows[0]!;
      expect(row.status).toBe("queued");

      // Cleanup the other-org fixture.
      await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${OTHER_ORG}`);
      await db.execute(sql`DELETE FROM auth_organizations WHERE id = ${OTHER_ORG}`).catch(() => {});
    });

    it("POST /api/physio/notifications/:id/retry re-queues a failed row and re-sends it (Task #1106)", async () => {
      // Seed a row that's already in the terminal `failed` state.
      const ins = await db.execute(sql`
        INSERT INTO physio_notifications_log
          (org_id, recipient_type, recipient_id, recipient,
           notification_type, channel, message, status,
           error_message, failed_at, created_at, updated_at)
        VALUES (${ORG}, 'patient', ${PATIENT_ID}, '+910001081010',
                'physio_reminder_1h', 'sms', 'retry me', 'failed',
                'carrier rejected first time', NOW(), NOW(), NOW())
        RETURNING id
      `);
      const id = Number(
        (ins as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );

      const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "retry-ok" }));
      setSmsProvider({ send } as SmsProvider);

      const res = await request(app)
        .post(`/api/physio/notifications/${id}/retry`)
        .set("Authorization", authHeader())
        .send({});
      expect(res.status).toBe(200);
      expect(res.body.sent).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);

      const r = await db.execute(sql`
        SELECT status, error_message, failed_at, provider_message_id
          FROM physio_notifications_log WHERE id = ${id}
      `);
      const row = (r as unknown as {
        rows: Array<{
          status: string;
          error_message: string | null;
          failed_at: Date | null;
          provider_message_id: string | null;
        }>;
      }).rows[0]!;
      expect(row.status).toBe("sent");
      expect(row.error_message).toBeNull();
      expect(row.provider_message_id).toBe("retry-ok");

      // An audit row was written naming who retried.
      const a = await db.execute(sql`
        SELECT response_preview FROM physio_ai_logs
         WHERE org_id = ${ORG} AND ai_function = 'admin:notification-retry'
         ORDER BY id DESC LIMIT 1
      `);
      const auditRow = (a as unknown as {
        rows: Array<{ response_preview: string | null }>;
      }).rows[0];
      expect(auditRow?.response_preview).toBeTruthy();
      const parsed = JSON.parse(auditRow!.response_preview!) as {
        notificationId: number;
        retriedBy: number | null;
      };
      expect(parsed.notificationId).toBe(id);
      expect(parsed.retriedBy).toBe(authUserId);
    });

    it("POST /api/physio/notifications/:id/retry can overwrite the recipient before retrying", async () => {
      const ins = await db.execute(sql`
        INSERT INTO physio_notifications_log
          (org_id, recipient_type, recipient_id, recipient,
           notification_type, channel, message, status,
           error_message, failed_at, created_at, updated_at)
        VALUES (${ORG}, 'patient', ${PATIENT_ID}, NULL,
                'physio_reminder_1h', 'sms', 'no recipient on file', 'failed',
                'no recipient address resolved', NOW(), NOW(), NOW())
        RETURNING id
      `);
      const id = Number(
        (ins as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );

      const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "retry-edited" }));
      setSmsProvider({ send } as SmsProvider);

      const res = await request(app)
        .post(`/api/physio/notifications/${id}/retry`)
        .set("Authorization", authHeader())
        .send({ recipient: "+919876500000" });
      expect(res.status).toBe(200);
      expect(res.body.sent).toBe(true);
      const arg = (send.mock.calls as unknown as Array<[{ to: string }]>)[0]![0];
      expect(arg.to).toBe("+919876500000");

      const r = await db.execute(sql`
        SELECT status, recipient FROM physio_notifications_log WHERE id = ${id}
      `);
      const row = (r as unknown as {
        rows: Array<{ status: string; recipient: string }>;
      }).rows[0]!;
      expect(row.status).toBe("sent");
      expect(row.recipient).toBe("+919876500000");
    });

    it("POST /api/physio/notifications/:id/retry rejects a non-failed row with 409", async () => {
      const ins = await db.execute(sql`
        INSERT INTO physio_notifications_log
          (org_id, recipient_type, recipient_id, recipient,
           notification_type, channel, message, status, created_at, updated_at)
        VALUES (${ORG}, 'patient', ${PATIENT_ID}, '+910001081010',
                'physio_reminder_1h', 'sms', 'already sent', 'sent', NOW(), NOW())
        RETURNING id
      `);
      const id = Number(
        (ins as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
      const res = await request(app)
        .post(`/api/physio/notifications/${id}/retry`)
        .set("Authorization", authHeader())
        .send({});
      expect(res.status).toBe(409);
      expect(res.body?.code).toBe("NOT_FAILED");
    });

    it("POST /api/physio/notifications/:id/retry will not retry another org's row (404)", async () => {
      const OTHER_ORG = ORG + 888;
      await db.execute(sql`
        INSERT INTO auth_organizations (id, name, short_code, is_active)
        VALUES (${OTHER_ORG}, 'Other Org 1106', ${'O' + OTHER_ORG}, true)
        ON CONFLICT (id) DO NOTHING
      `);
      const ins = await db.execute(sql`
        INSERT INTO physio_notifications_log
          (org_id, recipient_type, recipient_id, recipient,
           notification_type, channel, message, status,
           error_message, failed_at, created_at, updated_at)
        VALUES (${OTHER_ORG}, 'patient', ${PATIENT_ID}, '+910001081010',
                'physio_reminder_1h', 'sms', 'other org row', 'failed',
                'carrier rejected', NOW(), NOW(), NOW())
        RETURNING id
      `);
      const id = Number(
        (ins as unknown as { rows: Array<{ id: number }> }).rows[0]!.id,
      );
      const res = await request(app)
        .post(`/api/physio/notifications/${id}/retry`)
        .set("Authorization", authHeader())
        .send({});
      expect(res.status).toBe(404);
      // The other org's row is untouched.
      const r = await db.execute(sql`
        SELECT status FROM physio_notifications_log WHERE id = ${id}
      `);
      const row = (r as unknown as { rows: Array<{ status: string }> }).rows[0]!;
      expect(row.status).toBe("failed");
      await db.execute(sql`DELETE FROM physio_notifications_log WHERE org_id = ${OTHER_ORG}`);
      await db.execute(sql`DELETE FROM auth_organizations WHERE id = ${OTHER_ORG}`).catch(() => {});
    });

    it("POST /api/physio/notifications/run-dispatch rejects tokens missing orgId", async () => {
      const tokenNoOrg = jwt.sign(
        {
          userId: authUserId,
          username: TAG + "-u",
          role: "org_admin",
          branchId: null,
          sessionId: authSessionId,
        },
        process.env["SESSION_SECRET"] ?? "test-secret-1080",
        { expiresIn: "1h" },
      );
      const res = await request(app)
        .post("/api/physio/notifications/run-dispatch")
        .set("Authorization", `Bearer ${tokenNoOrg}`)
        .send({ limit: 50 });
      expect(res.status).toBe(401);
    });

    it("GET /api/physio/notifications/summary returns per-channel counts", async () => {
      await recordPhysioNotification({
        orgId: ORG,
        notificationType: "physio_reminder_24h",
        channel: "in_app",
        recipientType: "physio",
        recipientId: DOCTOR_ID,
      });
      const res = await request(app)
        .get("/api/physio/notifications/summary?lookbackHours=24")
        .set("Authorization", authHeader());
      expect(res.status).toBe(200);
      expect(res.body.lookbackHours).toBe(24);
      expect(res.body.channels).toBeDefined();
      expect(res.body.channels.in_app.sent).toBeGreaterThan(0);
    });

    it("GET /api/physio/notifications/summary sums scheduler snooze/mute counts into the silenced chip (Task #1252)", async () => {
      // The silenced chip is fed by the scheduler's audit JSON in
      // `physio_ai_logs` (ai_function='scheduler:<job>'), NOT by
      // `physio_notifications_log` — the scheduler never queues a row
      // when it snoozes/mutes a reminder. Clear any scheduler audit
      // rows for this org first so the assertions below are exact.
      await db.execute(sql`
        DELETE FROM physio_ai_logs
         WHERE org_id = ${ORG} AND ai_function LIKE 'scheduler:%'
      `);

      // Seed two scheduler ticks 2 hours in the past (inside the 24h
      // window, outside a 1h window) with known snooze/mute counters.
      // Totals across the two rows: snoozed = 3 + 5 = 8, muted = 2 + 1 = 3.
      const tick1 = JSON.stringify({ skippedSnoozed: 3, skippedMuted: 2 });
      const tick2 = JSON.stringify({ skippedSnoozed: 5, skippedMuted: 1 });
      await db.execute(sql`
        INSERT INTO physio_ai_logs
          (org_id, ai_function, model_used, endpoint_called, latency_ms,
           success, response_preview, created_at)
        VALUES
          (${ORG}, 'scheduler:physio_review_due', 'scheduler',
           'inproc:scheduler', 0, TRUE, ${tick1}, NOW() - INTERVAL '2 hours'),
          (${ORG}, 'scheduler:physio_review_due', 'scheduler',
           'inproc:scheduler', 0, TRUE, ${tick2}, NOW() - INTERVAL '2 hours')
      `);

      try {
        // Window covers both ticks → counters sum across rows.
        const res = await request(app)
          .get("/api/physio/notifications/summary?lookbackHours=24")
          .set("Authorization", authHeader());
        expect(res.status).toBe(200);
        expect(res.body.silenced).toBeDefined();
        expect(res.body.silenced.snoozed).toBe(8);
        expect(res.body.silenced.muted).toBe(3);
        // total rolls up snoozed + muted + unspecified silences.
        expect(res.body.silenced.total).toBe(11);

        // A lookback window that ends before the seeded ticks (they are
        // 2h old) must report zero — the chip should not surface stale
        // silences from outside the window.
        const resNarrow = await request(app)
          .get("/api/physio/notifications/summary?lookbackHours=1")
          .set("Authorization", authHeader());
        expect(resNarrow.status).toBe(200);
        expect(resNarrow.body.silenced.snoozed).toBe(0);
        expect(resNarrow.body.silenced.muted).toBe(0);
        expect(resNarrow.body.silenced.total).toBe(0);
      } finally {
        await db.execute(sql`
          DELETE FROM physio_ai_logs
           WHERE org_id = ${ORG} AND ai_function LIKE 'scheduler:%'
        `);
      }
    });
  });
});
