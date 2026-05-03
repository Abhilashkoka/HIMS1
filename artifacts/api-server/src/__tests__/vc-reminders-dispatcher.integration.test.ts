/**
 * Integration test for Task #976: appointment-lifecycle notifications
 * dispatcher.
 *
 * Confirms that queued reminder rows (`vc_reminder_24h`,
 * `vc_reminder_1h`, `vc_ready_15min`) get drained by
 * `dispatchPendingReminderNotifications`, dispatched through the
 * SMS / WhatsApp / email seams, and have their status flipped from
 * `queued` → `sent` (or `failed`) with provider id + error captured.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { db, vcNotificationsLogTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

const ORG = 999_976;

import { ensureVcTables } from "../services/vc/bootstrap";
import {
  dispatchPendingReminderNotifications,
  setWhatsAppProvider,
  resetWhatsAppProvider,
  setSmsProvider,
  resetSmsProvider,
  type MessageProvider,
} from "../services/vc/notifications-dispatcher";

beforeAll(async () => {
  await ensureVcTables();
});

beforeEach(async () => {
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, ORG));
  resetWhatsAppProvider();
  resetSmsProvider();
});

afterAll(async () => {
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, ORG));
  resetWhatsAppProvider();
  resetSmsProvider();
});

async function enqueueReminder(opts: {
  type:
    | "vc_reminder_24h"
    | "vc_reminder_1h"
    | "vc_ready_15min"
    | "vc_booking_confirmed"
    | "vc_cancelled";
  channel: "whatsapp" | "sms" | "email";
  recipient: string;
  scheduledAt?: string;
  reason?: string | null;
}): Promise<number> {
  // appointment_id intentionally left NULL so the test doesn't need
  // to maintain a real vc_appointments row (vc_nlog_appt_fk).
  const r = await db.execute(sql`
    INSERT INTO vc_notifications_log
      (org_id, branch_id, appointment_id, patient_id,
       notification_type, channel, status, recipient,
       template_key, payload)
    VALUES
      (${ORG}, NULL, NULL, 1,
       ${opts.type}, ${opts.channel}, 'queued', ${opts.recipient},
       ${opts.type},
       ${JSON.stringify({
         scheduledAt: opts.scheduledAt ?? "2026-05-10T14:30:00.000Z",
         reason: opts.reason ?? null,
       })}::jsonb)
    RETURNING id
  `);
  return Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
}

describe("VC reminder notifications dispatcher", () => {
  it("dispatches a 24h reminder via the SMS seam and flips status to sent", async () => {
    const send = vi.fn(async () => ({
      ok: true as const,
      providerMessageId: "sms-test-1",
    }));
    const provider: MessageProvider = { send };
    setSmsProvider(provider);

    const id = await enqueueReminder({
      type: "vc_reminder_24h",
      channel: "sms",
      recipient: "+910000000976",
    });

    const result = await dispatchPendingReminderNotifications();
    expect(result.scanned).toBeGreaterThanOrEqual(1);
    expect(result.sent).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);

    expect(send).toHaveBeenCalledTimes(1);
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    const arg = calls[0]?.[0];
    if (!arg) throw new Error("expected one provider call");
    expect(arg.to).toBe("+910000000976");
    expect(arg.body).toMatch(/24-hour|tomorrow/i);

    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("sent");
    expect(row?.sentAt).not.toBeNull();
    expect(row?.providerMessageId).toBe("sms-test-1");
    expect(row?.errorMessage).toBeNull();
  });

  it("dispatches a 1h reminder via the WhatsApp seam", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "wa-1h" }));
    setWhatsAppProvider({ send });

    const id = await enqueueReminder({
      type: "vc_reminder_1h",
      channel: "whatsapp",
      recipient: "+910000000976",
    });
    const result = await dispatchPendingReminderNotifications();
    expect(result.sent).toBeGreaterThanOrEqual(1);

    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("sent");
    expect(row?.providerMessageId).toBe("wa-1h");

    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    expect(calls[0]?.[0]?.body).toMatch(/1 hour/i);
  });

  it("dispatches a 15-minute ready notification via WhatsApp", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "wa-15m" }));
    setWhatsAppProvider({ send });

    await enqueueReminder({
      type: "vc_ready_15min",
      channel: "whatsapp",
      recipient: "+910000000976",
    });
    const result = await dispatchPendingReminderNotifications();
    expect(result.sent).toBeGreaterThanOrEqual(1);
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    expect(calls[0]?.[0]?.body).toMatch(/15 minutes/i);
  });

  it("marks an SMS row failed when provider rejects", async () => {
    setSmsProvider({
      async send() {
        return { ok: false, error: "carrier outage" };
      },
    });
    const id = await enqueueReminder({
      type: "vc_reminder_24h",
      channel: "sms",
      recipient: "+910000000976",
    });
    const result = await dispatchPendingReminderNotifications();
    expect(result.failed).toBeGreaterThanOrEqual(1);
    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("failed");
    expect(row?.failedAt).not.toBeNull();
    expect(row?.errorMessage).toBe("carrier outage");
  });

  it("marks an SMS row failed when no SMS provider env vars are configured (no fake-sent)", async () => {
    resetSmsProvider();
    const prevUrl = process.env["VC_SMS_PROVIDER_URL"];
    const prevTok = process.env["VC_SMS_API_TOKEN"];
    delete process.env["VC_SMS_PROVIDER_URL"];
    delete process.env["VC_SMS_API_TOKEN"];
    try {
      const id = await enqueueReminder({
        type: "vc_reminder_24h",
        channel: "sms",
        recipient: "+910000000976",
      });
      const result = await dispatchPendingReminderNotifications();
      expect(result.failed).toBeGreaterThanOrEqual(1);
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

  it("is idempotent: a second pass does not re-send a sent row", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "wa-once" }));
    setWhatsAppProvider({ send });

    await enqueueReminder({
      type: "vc_reminder_1h",
      channel: "whatsapp",
      recipient: "+910000000976",
    });
    await dispatchPendingReminderNotifications();
    const second = await dispatchPendingReminderNotifications();
    expect(second.scanned).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not touch subscription rows (those are drained by the subscription dispatcher)", async () => {
    // Insert a subscription row alongside a reminder row; only the
    // reminder row should be drained here.
    await db.execute(sql`
      INSERT INTO vc_notifications_log
        (org_id, branch_id, appointment_id, patient_id,
         notification_type, channel, status, recipient,
         template_key, payload)
      VALUES
        (${ORG}, NULL, NULL, 1,
         'vc_subscription_expiry_7d', 'whatsapp', 'queued', '+910000000976',
         'vc_subscription_expiry_7d', '{}'::jsonb)
    `);
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "wa-x" }));
    setWhatsAppProvider({ send });
    await enqueueReminder({
      type: "vc_reminder_1h",
      channel: "whatsapp",
      recipient: "+910000000976",
    });
    const result = await dispatchPendingReminderNotifications();
    expect(result.scanned).toBe(1); // only the reminder row
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("dispatches a cancellation row and renders the reason into the body", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "wa-cxl" }));
    setWhatsAppProvider({ send });
    await enqueueReminder({
      type: "vc_cancelled",
      channel: "whatsapp",
      recipient: "+910000000976",
      reason: "Doctor unavailable",
    });
    const result = await dispatchPendingReminderNotifications();
    expect(result.sent).toBeGreaterThanOrEqual(1);
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    const body = calls[0]?.[0]?.body ?? "";
    expect(body).toMatch(/cancelled/i);
    expect(body).toContain("Doctor unavailable");
  });
});
