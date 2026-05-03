/**
 * Integration test for Task #984: subscription notifications dispatcher.
 *
 * Confirms an enqueued `vc_subscription_expiry_7d` row is picked up
 * by the dispatcher, handed to the (mocked) WhatsApp provider, and
 * the row's status flips queued → sent with sent_at + provider_message_id.
 * Also verifies a provider failure flips the row to `failed` with
 * error_message recorded.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { db, vcNotificationsLogTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

const ORG = 999_984;

import { ensureVcTables } from "../services/vc/bootstrap";
import {
  dispatchPendingSubscriptionNotifications,
  setWhatsAppProvider,
  resetWhatsAppProvider,
  type WhatsAppProvider,
} from "../services/vc/notifications-dispatcher";

beforeAll(async () => {
  await ensureVcTables();
});

beforeEach(async () => {
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, ORG));
  resetWhatsAppProvider();
});

afterAll(async () => {
  await db.delete(vcNotificationsLogTable).where(eq(vcNotificationsLogTable.orgId, ORG));
  resetWhatsAppProvider();
});

async function enqueueExpiry(opts: { channel: "whatsapp" | "email"; recipient: string }) {
  const r = await db.execute(sql`
    INSERT INTO vc_notifications_log
      (org_id, branch_id, appointment_id, patient_id,
       notification_type, channel, status, recipient,
       template_key, payload)
    VALUES
      (${ORG}, NULL, NULL, 1,
       'vc_subscription_expiry_7d', ${opts.channel}, 'queued', ${opts.recipient},
       'vc_subscription_expiry_7d',
       ${JSON.stringify({
         subscriptionId: 42,
         planName: "Individual Monthly (4 visits)",
         endDate: "2026-05-10",
         autoRenew: false,
         priceAmount: "999.00",
         currency: "INR",
       })}::jsonb)
    RETURNING id
  `);
  return Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
}

async function enqueueUpsell(opts: { recipient: string; talkingPoints?: string | null }) {
  const r = await db.execute(sql`
    INSERT INTO vc_notifications_log
      (org_id, branch_id, appointment_id, patient_id,
       notification_type, channel, status, recipient,
       template_key, payload)
    VALUES
      (${ORG}, NULL, NULL, 1,
       'vc_subscription_upsell', 'whatsapp', 'queued', ${opts.recipient},
       'vc_subscription_upsell',
       ${JSON.stringify({
         planId: 7,
         planName: "Individual Monthly (4 visits)",
         priceAmount: "999.00",
         currency: "INR",
         talkingPoints: opts.talkingPoints ?? null,
         message: opts.talkingPoints ?? "Switch and save on consultations.",
       })}::jsonb)
    RETURNING id
  `);
  return Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
}

describe("VC notifications dispatcher", () => {
  it("dispatches a queued expiry-warning row via the WhatsApp seam and flips status to sent", async () => {
    const send = vi.fn(async () => ({
      ok: true as const,
      providerMessageId: "wa-test-1",
    }));
    const provider: WhatsAppProvider = { send };
    setWhatsAppProvider(provider);

    const id = await enqueueExpiry({ channel: "whatsapp", recipient: "+910000000984" });

    const result = await dispatchPendingSubscriptionNotifications();
    expect(result.scanned).toBeGreaterThanOrEqual(1);
    expect(result.sent).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);

    expect(send).toHaveBeenCalledTimes(1);
    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    const arg = calls[0]?.[0];
    if (!arg) throw new Error("expected one provider call");
    expect(arg.to).toBe("+910000000984");
    // The rendered body should include plan name, end date, AND price.
    expect(arg.body).toContain("Individual Monthly (4 visits)");
    expect(arg.body).toContain("2026-05-10");
    expect(arg.body).toContain("INR 999.00");

    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("sent");
    expect(row?.sentAt).not.toBeNull();
    expect(row?.providerMessageId).toBe("wa-test-1");
    expect(row?.errorMessage).toBeNull();
  });

  it("marks a row failed when the WhatsApp provider rejects it", async () => {
    setWhatsAppProvider({
      async send() {
        return { ok: false, error: "rate limited" };
      },
    });

    const id = await enqueueExpiry({ channel: "whatsapp", recipient: "+910000000984" });
    const result = await dispatchPendingSubscriptionNotifications();
    expect(result.failed).toBeGreaterThanOrEqual(1);

    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("failed");
    expect(row?.failedAt).not.toBeNull();
    expect(row?.errorMessage).toBe("rate limited");
  });

  it("is idempotent: a second dispatch pass does not re-send an already-sent row", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "wa-test-2" }));
    setWhatsAppProvider({ send });

    await enqueueExpiry({ channel: "whatsapp", recipient: "+910000000984" });
    await dispatchPendingSubscriptionNotifications();
    const second = await dispatchPendingSubscriptionNotifications();

    expect(second.scanned).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("marks an email expiry row failed when SMTP is not configured (no fake-sent)", async () => {
    // SMTP env vars are unset in the test environment, so the
    // dispatcher must NOT pretend the email was sent — it flips the
    // row to `failed` with a clear error_message instead.
    const id = await enqueueExpiry({ channel: "email", recipient: "patient@example.test" });
    const result = await dispatchPendingSubscriptionNotifications();
    expect(result.failed).toBeGreaterThanOrEqual(1);

    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(and(eq(vcNotificationsLogTable.id, id), eq(vcNotificationsLogTable.orgId, ORG)));
    expect(row?.status).toBe("failed");
    expect(row?.errorMessage).toContain("email transport not configured");
  });

  it("marks a WhatsApp row failed when no provider env vars are configured", async () => {
    // Use the default (HTTP) provider with no env vars set.
    resetWhatsAppProvider();
    const prevUrl = process.env["VC_WHATSAPP_PROVIDER_URL"];
    const prevTok = process.env["VC_WHATSAPP_API_TOKEN"];
    delete process.env["VC_WHATSAPP_PROVIDER_URL"];
    delete process.env["VC_WHATSAPP_API_TOKEN"];
    try {
      const id = await enqueueExpiry({ channel: "whatsapp", recipient: "+910000000984" });
      const result = await dispatchPendingSubscriptionNotifications();
      expect(result.failed).toBeGreaterThanOrEqual(1);
      const [row] = await db
        .select()
        .from(vcNotificationsLogTable)
        .where(eq(vcNotificationsLogTable.id, id));
      expect(row?.status).toBe("failed");
      expect(row?.errorMessage).toContain("whatsapp provider not configured");
    } finally {
      if (prevUrl !== undefined) process.env["VC_WHATSAPP_PROVIDER_URL"] = prevUrl;
      if (prevTok !== undefined) process.env["VC_WHATSAPP_API_TOKEN"] = prevTok;
    }
  });

  it("HTML-escapes payload fields when rendering the email body", async () => {
    // Payload contains characters that would break HTML if not escaped.
    const r = await db.execute(sql`
      INSERT INTO vc_notifications_log
        (org_id, branch_id, appointment_id, patient_id,
         notification_type, channel, status, recipient,
         template_key, payload)
      VALUES
        (${ORG}, NULL, NULL, 1,
         'vc_subscription_expiry_7d', 'email', 'queued', 'patient@example.test',
         'vc_subscription_expiry_7d',
         ${JSON.stringify({
           subscriptionId: 99,
           planName: "<script>alert('x')</script> & Co.",
           endDate: "2026-05-10",
           autoRenew: false,
           priceAmount: "999.00",
           currency: "INR",
         })}::jsonb)
      RETURNING id
    `);
    const id = Number((r as unknown as { rows: Array<{ id: number }> }).rows[0]!.id);
    // SMTP unconfigured -> row will end up failed; we still verify
    // rendering via __testing exports.
    const { __testing } = await import("../services/vc/notifications-dispatcher");
    const rendered = __testing.renderExpiry({
      id,
      org_id: ORG,
      branch_id: null,
      appointment_id: null,
      patient_id: 1,
      notification_type: "vc_subscription_expiry_7d",
      channel: "email",
      recipient: "patient@example.test",
      payload: {
        planName: "<script>alert('x')</script> & Co.",
        endDate: "2026-05-10",
        autoRenew: false,
        priceAmount: "999.00",
        currency: "INR",
      },
    });
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).toContain("&lt;script&gt;");
    expect(rendered.html).toContain("&amp; Co.");
    // Plain-text body keeps the original characters.
    expect(rendered.text).toContain("<script>alert('x')</script> & Co.");
  });

  it("renders an upsell row with plan name, price, and AI talking points", async () => {
    const send = vi.fn(async () => ({ ok: true as const, providerMessageId: "wa-upsell-1" }));
    setWhatsAppProvider({ send });

    const id = await enqueueUpsell({
      recipient: "+910000000984",
      talkingPoints: "Save up to 30% with monthly visits.",
    });
    const result = await dispatchPendingSubscriptionNotifications();
    expect(result.sent).toBeGreaterThanOrEqual(1);

    const calls = send.mock.calls as unknown as Array<[{ to: string; body: string }]>;
    const arg = calls[0]?.[0];
    if (!arg) throw new Error("expected one provider call");
    const body = arg.body;
    expect(body).toContain("Individual Monthly (4 visits)");
    expect(body).toContain("INR 999.00");
    expect(body).toContain("Save up to 30% with monthly visits.");

    const [row] = await db
      .select()
      .from(vcNotificationsLogTable)
      .where(eq(vcNotificationsLogTable.id, id));
    expect(row?.status).toBe("sent");
    expect(row?.providerMessageId).toBe("wa-upsell-1");
  });
});
