/**
 * Integration test for Task #979: booking notifications dispatcher.
 *
 * Confirms queued vc_booking_confirmed / reminder rows are picked up,
 * SMS / WhatsApp / email seams are invoked with a body that includes
 * the patient join URL, and the row's status flips queued → sent
 * (or → failed when the provider rejects, with error_message).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import {
  db,
  vcAppointmentsTable,
  vcSlotsTable,
  vcNotificationsLogTable,
} from "@workspace/db";
import { eq, sql } from "drizzle-orm";

const ORG = 999_979;

import { ensureVcTables } from "../services/vc/bootstrap";
import {
  dispatchPendingBookingNotifications,
  buildJoinUrl,
  __testing as bookingTesting,
} from "../services/vc/booking-notifications-dispatcher";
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

const SCHEDULED_AT = new Date("2026-06-01T10:00:00Z");
let APPT_ID = 0;
const JOIN_TOKEN = "11111111-2222-3333-4444-555555555555";

beforeAll(async () => {
  await ensureVcTables();
  process.env["PUBLIC_BASE_URL"] = "https://hims.test";

  // Clean any prior test rows.
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, ORG));
  await db.delete(vcAppointmentsTable).where(eq(vcAppointmentsTable.orgId, ORG));
  await db.delete(vcSlotsTable).where(eq(vcSlotsTable.orgId, ORG));

  // Seed a slot then an appointment with a known join_token.
  const [slot] = await db
    .insert(vcSlotsTable)
    .values({
      orgId: ORG,
      doctorId: 1,
      slotDate: SCHEDULED_AT.toISOString().slice(0, 10),
      startAt: SCHEDULED_AT,
      endAt: new Date(SCHEDULED_AT.getTime() + 15 * 60 * 1000),
      status: "booked",
    })
    .returning({ id: vcSlotsTable.id });
  const [appt] = await db
    .insert(vcAppointmentsTable)
    .values({
      orgId: ORG,
      slotId: slot!.id,
      patientId: 1,
      doctorId: 1,
      status: "scheduled",
      scheduledAt: SCHEDULED_AT,
      joinToken: JOIN_TOKEN,
      joinTokenExpiresAt: new Date(SCHEDULED_AT.getTime() + 24 * 60 * 60 * 1000),
    })
    .returning({ id: vcAppointmentsTable.id });
  APPT_ID = appt!.id;
});

beforeEach(async () => {
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, ORG));
  resetSmsProvider();
  resetWhatsAppProvider();
});

afterAll(async () => {
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, ORG));
  await db.delete(vcAppointmentsTable).where(eq(vcAppointmentsTable.orgId, ORG));
  await db.delete(vcSlotsTable).where(eq(vcSlotsTable.orgId, ORG));
  resetSmsProvider();
  resetWhatsAppProvider();
});

async function enqueue(opts: {
  type:
    | "vc_booking_confirmed"
    | "vc_cancelled"
    | "vc_reminder_24h"
    | "vc_reminder_1h"
    | "vc_ready_15min";
  channel: "sms" | "email" | "whatsapp";
  recipient: string;
  payload?: Record<string, unknown>;
}): Promise<number> {
  const r = await db.execute(sql`
    INSERT INTO vc_notifications_log
      (org_id, branch_id, appointment_id, patient_id,
       notification_type, channel, status, recipient,
       template_key, payload)
    VALUES
      (${ORG}, NULL, ${APPT_ID}, 1,
       ${opts.type}, ${opts.channel}, 'queued', ${opts.recipient},
       ${opts.type},
       ${JSON.stringify(opts.payload ?? {})}::jsonb)
    RETURNING id
  `);
  return Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
}

describe("VC booking notifications dispatcher", () => {
  it("buildJoinUrl uses PUBLIC_BASE_URL", () => {
    expect(buildJoinUrl(JOIN_TOKEN)).toBe(`https://hims.test/vc/join/${JOIN_TOKEN}`);
  });

  it("rendering includes join URL for booking confirmation", () => {
    const rendered = bookingTesting.renderForRow(
      {
        id: 1,
        org_id: ORG,
        branch_id: null,
        appointment_id: APPT_ID,
        patient_id: 1,
        notification_type: "vc_booking_confirmed",
        channel: "sms",
        recipient: "+910000000979",
        payload: null,
      },
      { joinToken: JOIN_TOKEN, scheduledAt: SCHEDULED_AT, joinUrl: buildJoinUrl(JOIN_TOKEN) },
    );
    expect(rendered.text).toContain(`https://hims.test/vc/join/${JOIN_TOKEN}`);
    expect(rendered.subject).toContain("booked");
  });

  it("dispatches a queued booking-confirmed SMS via the sms seam and flips status to sent", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "sms-1" }));
    const provider: SmsProvider = { send };
    setSmsProvider(provider);

    const id = await enqueue({
      type: "vc_booking_confirmed",
      channel: "sms",
      recipient: "+910000000979",
    });

    const result = await dispatchPendingBookingNotifications();
    expect(result.sent).toBe(1);
    expect(result.failed).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    const arg = calls[0]![0];
    expect(arg.to).toBe("+910000000979");
    expect(arg.body).toContain(`https://hims.test/vc/join/${JOIN_TOKEN}`);

    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("sent");
    expect(row?.sentAt).not.toBeNull();
    expect(row?.providerMessageId).toBe("sms-1");
    expect(row?.errorMessage).toBeNull();
  });

  it("dispatches a 15-min reminder via the whatsapp seam with the join link", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "wa-15m-1" }));
    setWhatsAppProvider({ send } as WhatsAppProvider);

    await enqueue({
      type: "vc_ready_15min",
      channel: "whatsapp",
      recipient: "+910000000979",
    });

    const result = await dispatchPendingBookingNotifications();
    expect(result.sent).toBe(1);
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    const body = calls[0]![0].body;
    expect(body).toContain(`https://hims.test/vc/join/${JOIN_TOKEN}`);
    expect(body).toContain("15 minutes");
  });

  it("marks an SMS row failed with error_message when provider rejects it", async () => {
    setSmsProvider({
      async send() {
        return { ok: false, error: "carrier rejected" };
      },
    });
    const id = await enqueue({
      type: "vc_booking_confirmed",
      channel: "sms",
      recipient: "+910000000979",
    });
    const result = await dispatchPendingBookingNotifications();
    expect(result.failed).toBe(1);
    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("failed");
    expect(row?.failedAt).not.toBeNull();
    expect(row?.errorMessage).toBe("carrier rejected");
  });

  it("marks an SMS row failed when no provider is configured (no fake-sent)", async () => {
    resetSmsProvider();
    const prevUrl = process.env["VC_SMS_PROVIDER_URL"];
    const prevTok = process.env["VC_SMS_API_TOKEN"];
    delete process.env["VC_SMS_PROVIDER_URL"];
    delete process.env["VC_SMS_API_TOKEN"];
    try {
      const id = await enqueue({
        type: "vc_booking_confirmed",
        channel: "sms",
        recipient: "+910000000979",
      });
      const result = await dispatchPendingBookingNotifications();
      expect(result.failed).toBe(1);
      const [row] = await db
        .select()
        .from(vcNotificationsLogTable)
        .where(eq(vcNotificationsLogTable.id, id));
      expect(row?.status).toBe("failed");
      expect(row?.errorMessage).toContain("sms provider not configured");
    } finally {
      if (prevUrl !== undefined) process.env["VC_SMS_PROVIDER_URL"] = prevUrl;
      if (prevTok !== undefined) process.env["VC_SMS_API_TOKEN"] = prevTok;
    }
  });

  it("marks an email row failed when SMTP is not configured", async () => {
    const id = await enqueue({
      type: "vc_booking_confirmed",
      channel: "email",
      recipient: "patient@example.test",
    });
    const result = await dispatchPendingBookingNotifications();
    expect(result.failed).toBe(1);
    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("failed");
    expect(row?.errorMessage).toContain("email transport not configured");
  });

  it("is idempotent: a second pass does not re-send an already-sent row", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "sms-2" }));
    setSmsProvider({ send });
    await enqueue({
      type: "vc_booking_confirmed",
      channel: "sms",
      recipient: "+910000000979",
    });
    await dispatchPendingBookingNotifications();
    const second = await dispatchPendingBookingNotifications();
    expect(second.scanned).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("enqueueNotification queues a vc:notification-dispatch job that drains the row when processed", async () => {
    const { getQueueAdapter, JOB_NAMES } = await import("../lib/queue");
    const { initJobHandlers } = await import("../services/jobs");
    initJobHandlers();
    const { enqueueNotification } = await import("../services/vc/notifications");

    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "sms-job-1" }));
    setSmsProvider({ send });

    const before = await getQueueAdapter().stats(JOB_NAMES.VC_NOTIFICATION_DISPATCH);

    const id = await enqueueNotification({
      orgId: ORG,
      branchId: null,
      appointmentId: APPT_ID,
      patientId: 1,
      notificationType: "vc_booking_confirmed",
      channel: "sms",
      recipient: "+910000000979",
      payload: { appointmentId: APPT_ID },
    });

    // Wait for the in-memory job to drain.
    const start = Date.now();
    let row: typeof vcNotificationsLogTable.$inferSelect | undefined;
    while (Date.now() - start < 3000) {
      const got = await db
        .select()
        .from(vcNotificationsLogTable)
        .where(eq(vcNotificationsLogTable.id, id));
      row = got[0];
      if (row?.status === "sent") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(row?.status).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    expect(calls[0]![0].body).toContain(`https://hims.test/vc/join/${JOIN_TOKEN}`);

    // The queue actually saw the job — confirms we went through the job system.
    const after = await getQueueAdapter().stats(JOB_NAMES.VC_NOTIFICATION_DISPATCH);
    expect(after.completed).toBeGreaterThan(before.completed);
  });

  it("enqueueVcReminder15Min handler creates 15-min log rows for sms+email at fire time", async () => {
    const { initJobHandlers } = await import("../services/jobs");
    initJobHandlers();
    const { patientsTable } = await import("@workspace/db");

    // Seed patient contact info for the existing test appointment.
    await db
      .update(patientsTable)
      .set({ email: "patient979@example.test", phone: "+910000000979" })
      .where(eq(patientsTable.id, 1));

    // Pre-clear any prior rows.
    await db
      .delete(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.appointmentId, APPT_ID));

    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "sms-15m" }));
    setSmsProvider({ send });

    const { getQueueAdapter, JOB_NAMES } = await import("../lib/queue");
    await getQueueAdapter().enqueue(
      JOB_NAMES.VC_REMINDER_15MIN,
      { appointmentId: APPT_ID },
    );

    // Wait for the handler to insert the rows.
    const start = Date.now();
    let smsRow: typeof vcNotificationsLogTable.$inferSelect | undefined;
    while (Date.now() - start < 3000) {
      const rows = await db
        .select()
        .from(vcNotificationsLogTable)
        .where(eq(vcNotificationsLogTable.appointmentId, APPT_ID));
      smsRow = rows.find(
        (r) => r.notificationType === "vc_ready_15min" && r.channel === "sms",
      );
      if (smsRow && smsRow.status === "sent") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(smsRow).toBeDefined();
    expect(smsRow!.status).toBe("sent");
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    expect(calls.at(-1)![0].body).toContain(`https://hims.test/vc/join/${JOIN_TOKEN}`);
    expect(calls.at(-1)![0].body).toContain("15 minutes");
  });

  it("renders cancellation body with reason from payload (no join link required)", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "sms-cx" }));
    setSmsProvider({ send });
    await enqueue({
      type: "vc_cancelled",
      channel: "sms",
      recipient: "+910000000979",
      payload: { reason: "doctor unavailable" },
    });
    const result = await dispatchPendingBookingNotifications();
    expect(result.sent).toBe(1);
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    const body = calls[0]![0].body;
    expect(body).toContain("cancelled");
    expect(body).toContain("doctor unavailable");
  });
});
