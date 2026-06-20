import {
  pgTable,
  serial,
  integer,
  varchar,
  text,
  bigint,
  timestamp,
  jsonb,
  boolean,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { authOrganizationsTable, authBranchesTable } from "./auth";
import { patientsTable } from "./patients";

/**
 * Payment gateway settings (per org, optionally per branch, per gateway).
 *
 * Secrets are NOT stored here. We only store:
 *   - keyIdMasked: a non-secret identifier the gateway gives you (e.g. Razorpay
 *     "rzp_test_XXXXXX" key id) — safe to display to admins.
 *   - secretRef: the *name* of the env var that actually holds the secret
 *     (e.g. "RAZORPAY_KEY_SECRET"). The runtime reads the value from the
 *     secrets manager. This means the secret is never persisted in the DB,
 *     never returned over the API, and rotating it is a Replit-secrets-manager
 *     operation — no DB migration, no app redeploy.
 *
 * `defaultForCurrencies` lets us auto-route based on bill currency. e.g.
 *   Razorpay → ["INR"], Stripe → ["USD","EUR","GBP","AED"].
 *   At checkout time we look up the gateway whose `defaultForCurrencies`
 *   contains the bill's currency and is `enabled`.
 */
export const paymentsGatewaySettingsTable = pgTable(
  "payments_gateway_settings",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id")
      .notNull()
      .references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    gateway: varchar("gateway", { length: 30 }).notNull(),
    enabled: boolean("enabled").notNull().default(false),
    mode: varchar("mode", { length: 10 }).notNull().default("test"),
    keyIdMasked: varchar("key_id_masked", { length: 100 }),
    secretRef: varchar("secret_ref", { length: 100 }),
    webhookSecretRef: varchar("webhook_secret_ref", { length: 100 }),
    defaultForCurrencies: jsonb("default_for_currencies").$type<string[]>().notNull().default([]),
    captureMode: varchar("capture_mode", { length: 20 }).notNull().default("automatic"),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    lastVerifiedStatus: varchar("last_verified_status", { length: 20 }),
    lastVerifiedError: text("last_verified_error"),
    notes: text("notes"),
    createdBy: integer("created_by"),
    updatedBy: integer("updated_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => ({
    // Postgres unique indexes treat NULLs as distinct, so a plain UNIQUE on
    // (org_id, branch_id, gateway) lets multiple org-wide rows (branch_id=NULL)
    // for the same gateway sneak in. We split into two partial indexes:
    //   - branch-scoped rows: enforce uniqueness on the full triple,
    //   - org-wide rows (branch_id IS NULL): enforce uniqueness on (org_id, gateway).
    uniqOrgBranchGateway: uniqueIndex("payments_settings_uniq_branch_scoped")
      .on(t.orgId, t.branchId, t.gateway)
      .where(sql`${t.branchId} IS NOT NULL`),
    uniqOrgWideGateway: uniqueIndex("payments_settings_uniq_org_wide")
      .on(t.orgId, t.gateway)
      .where(sql`${t.branchId} IS NULL`),
    byOrg: index("payments_settings_by_org").on(t.orgId),
  }),
);

/**
 * A payment intent represents the customer's intent to pay a specific amount
 * for a specific business entity (a bill, an IPD advance, etc).
 *
 * Money convention: `amount` is an integer in the currency's smallest unit
 * (paise for INR, cents for USD). We store integers everywhere and never
 * convert to/from major-units in business logic — that avoids float drift
 * and matches both Razorpay and Stripe API conventions.
 */
export const paymentIntentsTable = pgTable(
  "payment_intents",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id")
      .notNull()
      .references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    gateway: varchar("gateway", { length: 30 }).notNull(),
    gatewayOrderId: varchar("gateway_order_id", { length: 200 }),
    currency: varchar("currency", { length: 10 }).notNull().default("INR"),
    amount: bigint("amount", { mode: "number" }).notNull(), // minor units (paise/cents)
    status: varchar("status", { length: 30 }).notNull().default("created"),
    linkedEntityType: varchar("linked_entity_type", { length: 40 }),
    linkedEntityId: integer("linked_entity_id"),
    patientId: integer("patient_id").references(() => patientsTable.id),
    description: text("description"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    failureReason: text("failure_reason"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    createdBy: integer("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => ({
    byOrgBranch: index("payment_intents_by_org_branch").on(t.orgId, t.branchId),
    byGatewayOrder: uniqueIndex("payment_intents_uniq_gateway_order")
      .on(t.gateway, t.gatewayOrderId),
    byLinkedEntity: index("payment_intents_by_linked_entity")
      .on(t.linkedEntityType, t.linkedEntityId),
    byStatus: index("payment_intents_by_status").on(t.status),
  }),
);

export const paymentTransactionsTable = pgTable(
  "payment_transactions",
  {
    id: serial("id").primaryKey(),
    intentId: integer("intent_id")
      .notNull()
      .references(() => paymentIntentsTable.id),
    orgId: integer("org_id")
      .notNull()
      .references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    gateway: varchar("gateway", { length: 30 }).notNull(),
    gatewayTxnId: varchar("gateway_txn_id", { length: 200 }).notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(), // minor units
    currency: varchar("currency", { length: 10 }).notNull().default("INR"),
    fee: bigint("fee", { mode: "number" }), // minor units
    tax: bigint("tax", { mode: "number" }), // minor units
    status: varchar("status", { length: 30 }).notNull(),
    method: varchar("method", { length: 30 }),
    methodDetails: jsonb("method_details").$type<Record<string, unknown>>(),
    rawPayload: jsonb("raw_payload").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    uniqGatewayTxn: uniqueIndex("payment_txns_uniq_gateway_txn")
      .on(t.gateway, t.gatewayTxnId),
    byIntent: index("payment_txns_by_intent").on(t.intentId),
  }),
);

export const paymentRefundsTable = pgTable(
  "payment_refunds",
  {
    id: serial("id").primaryKey(),
    intentId: integer("intent_id")
      .notNull()
      .references(() => paymentIntentsTable.id),
    orgId: integer("org_id")
      .notNull()
      .references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    gateway: varchar("gateway", { length: 30 }).notNull(),
    gatewayRefundId: varchar("gateway_refund_id", { length: 200 }),
    /**
     * Caller-provided idempotency key. If the same key is POSTed twice for the
     * same intent we return the original refund row instead of issuing a
     * duplicate gateway refund. Enforced via a partial unique index below
     * (NULL keys are allowed for non-idempotent calls).
     */
    idempotencyKey: varchar("idempotency_key", { length: 100 }),
    amount: bigint("amount", { mode: "number" }).notNull(), // minor units
    currency: varchar("currency", { length: 10 }).notNull().default("INR"),
    reason: text("reason"),
    status: varchar("status", { length: 30 }).notNull().default("requested"),
    rawPayload: jsonb("raw_payload").$type<Record<string, unknown>>(),
    createdBy: integer("created_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  },
  (t) => ({
    uniqGatewayRefund: uniqueIndex("payment_refunds_uniq_gateway_refund")
      .on(t.gateway, t.gatewayRefundId),
    uniqIntentIdempotency: uniqueIndex("payment_refunds_uniq_intent_idempotency")
      .on(t.intentId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    byIntent: index("payment_refunds_by_intent").on(t.intentId),
  }),
);

/**
 * Webhook receipt log — one row per inbound event from a gateway. Used for
 * idempotency: if the same `(gateway, eventId)` arrives twice we no-op the
 * second one. Org/branch are populated from the matched intent (or the
 * settings row whose webhook secret verified the signature) so admins can
 * scope event listings by tenant.
 */
export const paymentWebhookEventsTable = pgTable(
  "payment_webhook_events",
  {
    id: serial("id").primaryKey(),
    gateway: varchar("gateway", { length: 30 }).notNull(),
    eventId: varchar("event_id", { length: 200 }).notNull(),
    eventType: varchar("event_type", { length: 80 }).notNull(),
    signatureVerified: boolean("signature_verified").notNull().default(false),
    orgId: integer("org_id").references(() => authOrganizationsTable.id),
    branchId: integer("branch_id").references(() => authBranchesTable.id),
    intentId: integer("intent_id").references(() => paymentIntentsTable.id),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    // Verification inputs captured at receipt time so an admin replay can
    // re-run the SAME HMAC check the live receiver did — never bypass it.
    // `rawBody` is the base64 of the exact request bytes the signature was
    // computed over (JSON re-serialization will not round-trip identically).
    // `signatureHeaders` holds the request headers an adapter reads (e.g.
    // Stripe's `stripe-signature`). Both are nullable: rows written before
    // this column existed cannot be re-verified, so replay fails closed.
    rawBody: text("raw_body"),
    signatureHeaders: jsonb("signature_headers").$type<Record<string, string>>(),
    processingStatus: varchar("processing_status", { length: 30 }).notNull().default("received"),
    processingError: text("processing_error"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => ({
    uniqGatewayEvent: uniqueIndex("payment_webhook_events_uniq_gateway_event")
      .on(t.gateway, t.eventId),
    byType: index("payment_webhook_events_by_type").on(t.eventType),
    byOrg: index("payment_webhook_events_by_org").on(t.orgId),
  }),
);

/**
 * Payment notification log — append-only record of every patient-facing
 * notification dispatched by the payment reconciler when a stuck payment
 * resolves to a terminal state (succeeded / failed).
 *
 * `notifyPatientOfReconciledPayment` writes one row per channel it attempts
 * (sms / whatsapp / email) so admins can audit, from the UI, what was sent,
 * to whom, when, and whether it succeeded — without reading server logs.
 *
 * Branch-scoped (org_id + branch_id) like the rest of the payments schema.
 * Modelled on `vc_notifications_log`.
 */
export const paymentNotificationsLogTable = pgTable(
  "payment_notifications_log",
  {
    id: serial("id").primaryKey(),
    orgId: integer("org_id").notNull().default(1),
    branchId: integer("branch_id"),
    intentId: integer("intent_id").notNull(),
    patientId: integer("patient_id"),
    /** sms | whatsapp | email. */
    channel: varchar("channel", { length: 15 }).notNull(),
    /** The reconciled payment outcome that triggered this notification: succeeded | failed. */
    outcome: varchar("outcome", { length: 15 }).notNull(),
    /** sent | failed. */
    status: varchar("status", { length: 15 }).notNull(),
    /** Phone number or email the notification was addressed to. */
    recipient: varchar("recipient", { length: 200 }),
    errorMessage: text("error_message"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    byIntent: index("payment_notifications_log_by_intent").on(t.intentId),
    byPatient: index("payment_notifications_log_by_patient").on(t.patientId),
    byOrgBranch: index("payment_notifications_log_by_org_branch").on(t.orgId, t.branchId),
  }),
);

export const insertPaymentsGatewaySettingsSchema = createInsertSchema(paymentsGatewaySettingsTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  lastVerifiedAt: true,
  lastVerifiedStatus: true,
  lastVerifiedError: true,
});
export type InsertPaymentsGatewaySettings = z.infer<typeof insertPaymentsGatewaySettingsSchema>;
export type PaymentsGatewaySettings = typeof paymentsGatewaySettingsTable.$inferSelect;

export const insertPaymentIntentSchema = createInsertSchema(paymentIntentsTable).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  capturedAt: true,
});
export type InsertPaymentIntent = z.infer<typeof insertPaymentIntentSchema>;
export type PaymentIntent = typeof paymentIntentsTable.$inferSelect;

export type PaymentTransaction = typeof paymentTransactionsTable.$inferSelect;
export type PaymentRefund = typeof paymentRefundsTable.$inferSelect;
export type PaymentWebhookEvent = typeof paymentWebhookEventsTable.$inferSelect;
export type PaymentNotificationLog = typeof paymentNotificationsLogTable.$inferSelect;
export type InsertPaymentNotificationLog = typeof paymentNotificationsLogTable.$inferInsert;

export const PAYMENT_GATEWAYS = ["razorpay", "stripe", "payu", "phonepe"] as const;
export type PaymentGateway = (typeof PAYMENT_GATEWAYS)[number];

export const PAYMENT_INTENT_STATUSES = [
  "created",
  "requires_action",
  "processing",
  "succeeded",
  "failed",
  "cancelled",
  "refunded",
  "partially_refunded",
] as const;
export type PaymentIntentStatus = (typeof PAYMENT_INTENT_STATUSES)[number];

export const PAYMENT_LINKED_ENTITY_TYPES = [
  "bill",
  "ipd_advance",
  "pharmacy_bill",
  "lab_bill",
  "health_checkup",
  "vc_subscription",
  "vc_appointment",
  "other",
] as const;
export type PaymentLinkedEntityType = (typeof PAYMENT_LINKED_ENTITY_TYPES)[number];
