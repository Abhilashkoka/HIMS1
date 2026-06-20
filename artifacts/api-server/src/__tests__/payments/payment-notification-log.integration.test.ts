import "../setup";

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Task #1002 — the payment reconciler dispatches SMS/WhatsApp/email to patients
 * when a stuck payment resolves. This test asserts that every channel attempt
 * is persisted to `payment_notifications_log` (one row per channel) with the
 * correct status (sent / failed), outcome, recipient, and error message so the
 * admin UI can audit delivery without reading server logs.
 *
 * The SMS/WhatsApp/email providers are stubbed so the test is deterministic and
 * never makes network calls: SMS succeeds, WhatsApp fails (provider rejected),
 * email is skipped (not configured) — so we expect exactly two rows.
 */

const ORG_ID = 1;
const TAG = `__paynotif__${process.pid}`;

vi.mock("../../services/vc/sms-provider", () => ({
  getSmsProvider: () => ({
    send: vi.fn(async () => ({ ok: true, providerMessageId: "sms-123" })),
  }),
}));

vi.mock("../../services/vc/notifications-dispatcher", () => ({
  getWhatsAppProvider: () => ({
    send: vi.fn(async () => ({ ok: false, error: "provider rejected wa" })),
  }),
}));

vi.mock("../../services/email", () => ({
  isEmailConfigured: () => false,
  sendMail: vi.fn(async () => true),
}));

let notifyPatientOfReconciledPayment: typeof import("../../services/payments/payment-notification").notifyPatientOfReconciledPayment;
let patientId = 0;
let intentId = 0;

async function exec(q: ReturnType<typeof sql>) {
  return db.execute(q);
}

beforeAll(async () => {
  ({ notifyPatientOfReconciledPayment } = await import(
    "../../services/payments/payment-notification"
  ));

  const pat = await exec(sql`
    INSERT INTO patients (org_id, mrn, first_name, last_name, date_of_birth, gender, phone, email, sms_consent, whatsapp_consent, email_consent)
    VALUES (${ORG_ID}, ${TAG}, ${TAG}, 'Test', '1990-01-01', 'male', '+15550001111', NULL, true, true, false)
    RETURNING id
  `);
  patientId = Number((pat.rows[0] as { id: number }).id);

  const intent = await exec(sql`
    INSERT INTO payment_intents (org_id, branch_id, patient_id, gateway, currency, amount, status, linked_entity_type, description)
    VALUES (${ORG_ID}, NULL, ${patientId}, 'razorpay', 'INR', 50000, 'processing', 'bill', ${TAG})
    RETURNING id
  `);
  intentId = Number((intent.rows[0] as { id: number }).id);
});

afterAll(async () => {
  await exec(sql`DELETE FROM payment_notifications_log WHERE intent_id = ${intentId}`);
  await exec(sql`DELETE FROM payment_intents WHERE id = ${intentId}`);
  await exec(sql`DELETE FROM patients WHERE id = ${patientId}`);
});

beforeEach(async () => {
  await exec(sql`DELETE FROM payment_notifications_log WHERE intent_id = ${intentId}`);
});

describe("payment notification logging", () => {
  it("writes one row per channel attempt with status/outcome/recipient/error", async () => {
    const [intent] = (
      await exec(sql`SELECT * FROM payment_intents WHERE id = ${intentId}`)
    ).rows as Array<Record<string, unknown>>;

    await notifyPatientOfReconciledPayment(
      {
        id: intentId,
        orgId: ORG_ID,
        branchId: null,
        patientId,
        amount: 50000,
        currency: "INR",
        description: TAG,
        failureReason: null,
        linkedEntityType: "bill",
        linkedEntityId: null,
        ...intent,
        status: "succeeded",
      } as never,
      "succeeded",
    );

    const rows = (
      await exec(
        sql`SELECT channel, status, outcome, recipient, error_message FROM payment_notifications_log WHERE intent_id = ${intentId} ORDER BY channel`,
      )
    ).rows as Array<{
      channel: string;
      status: string;
      outcome: string;
      recipient: string | null;
      error_message: string | null;
    }>;

    // SMS sent + WhatsApp failed = 2 rows (email skipped: not configured).
    expect(rows).toHaveLength(2);

    const sms = rows.find((r) => r.channel === "sms");
    const wa = rows.find((r) => r.channel === "whatsapp");

    expect(sms).toMatchObject({
      status: "sent",
      outcome: "succeeded",
      recipient: "+15550001111",
    });
    expect(sms?.error_message).toBeNull();

    expect(wa).toMatchObject({
      status: "failed",
      outcome: "succeeded",
      recipient: "+15550001111",
    });
    expect(wa?.error_message).toContain("provider rejected wa");
  });

  it("records the failed outcome for a reconciled failure", async () => {
    await notifyPatientOfReconciledPayment(
      {
        id: intentId,
        orgId: ORG_ID,
        branchId: null,
        patientId,
        amount: 50000,
        currency: "INR",
        status: "failed",
        description: TAG,
        failureReason: "card declined",
        linkedEntityType: "bill",
        linkedEntityId: null,
      } as never,
      "failed",
    );

    const rows = (
      await exec(
        sql`SELECT outcome FROM payment_notifications_log WHERE intent_id = ${intentId}`,
      )
    ).rows as Array<{ outcome: string }>;

    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.outcome === "failed")).toBe(true);
  });
});
