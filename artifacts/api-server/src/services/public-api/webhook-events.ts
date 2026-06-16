/**
 * Canonical webhook event names.
 *
 * All internal callers of `emitEvent({ eventType, ... })` MUST import
 * a constant from here instead of hand-typing the string. This keeps
 * the public catalogue (artifacts/api-server/docs/webhook-events.md)
 * and the wire format in lock-step and prevents accidental drift like
 * `patient.created` vs `patient_created` vs `patient:created`.
 *
 * Naming convention: lowercase `<resource>.<past-tense-verb>`, dot
 * separated. Resource is singular. Verbs are: `created`, `updated`,
 * `deleted`, `paid`, `cancelled`, `test`.
 *
 * If you need a brand-new event:
 *   1. Add the constant below.
 *   2. Document it in docs/webhook-events.md (when it fires, payload
 *      schema, branch semantics).
 *   3. Use the constant at the emit site.
 *
 * ## Retired aliases
 *
 * The previous release temporarily kept `BILLING_POSTED` /
 * `BILLING_PAID` constants as deprecated aliases for one release so
 * partners could migrate from the old `billing.*` prefix onto the
 * canonical `bill.*` names. Those aliases have now been removed —
 * subscribing with `billing.posted` / `billing.paid` is rejected by
 * the public-API endpoints with a `retired_webhook_event` error
 * pointing at the canonical name (see `RETIRED_EVENT_NAMES` and
 * `RetiredWebhookEventError` in `webhooks.ts`). The migration script
 * at `scripts/migrate-webhook-event-renames.ts` was used during the
 * one-release alias window to rewrite any lingering subscription rows
 * onto the canonical names; with `DEPRECATED_EVENT_ALIASES` now empty
 * it is a no-op.
 */
export const WebhookEvents = {
  PATIENT_CREATED:              "patient.created",
  PATIENT_UPDATED:              "patient.updated",
  VISIT_CREATED:                "visit.created",
  VISIT_UPDATED:                "visit.updated",
  VISIT_CANCELLED:              "visit.cancelled",
  BILL_CREATED:                 "bill.created",
  BILL_UPDATED:                 "bill.updated",
  BILL_PAID:                    "bill.paid",
  BILLING_CANCELLED:            "billing.cancelled",
  BILLING_PAYMENT_RECEIVED:     "billing.payment_received",
  BILLING_REFUNDED:             "billing.refunded",
  LAB_RESULT_FINALISED:         "lab.result.finalised",
  RADIOLOGY_RESULT_FINALISED:   "radiology.result.finalised",
  ADMISSION_CREATED:            "admission.created",
  ADMISSION_DISCHARGED:         "admission.discharged",
  ADMISSION_TRANSFERRED:        "admission.transferred",
  IPD_ADVANCE_DEPOSIT_RECEIVED: "ipd.advance_deposit.received",
  IPD_ADVANCE_DEPOSIT_APPLIED:  "ipd.advance_deposit.applied",
  IPD_ADVANCE_DEPOSIT_REFUNDED: "ipd.advance_deposit.refunded",
  PING_TEST:                    "ping.test",
} as const;

export type WebhookEventName = typeof WebhookEvents[keyof typeof WebhookEvents];

/**
 * Event names that have been renamed and are kept as deprecated
 * aliases for one release. Maps the old (deprecated) name to the
 * canonical name. The migration script in
 * `scripts/migrate-webhook-event-renames.ts` rewrites
 * `webhook_subscriptions.event_types` rows using this map.
 *
 * Empty in this release — no rename is currently being rolled out.
 * The previous `billing.posted` / `billing.paid` -> `bill.*` aliases
 * lived here for one release and have now been retired (see
 * `RETIRED_EVENT_NAMES`).
 */
export const DEPRECATED_EVENT_ALIASES: Readonly<Record<string, WebhookEventName>> = {};

/**
 * Event names that were once accepted but have been removed in this
 * release. Subscribing to one of these returns a `retired_webhook_event`
 * error pointing at the canonical replacement so partners who haven't
 * yet migrated get an actionable diagnostic instead of the generic
 * `unknown_webhook_event` response.
 *
 * Differs from `DEPRECATED_EVENT_ALIASES` (which lists names that are
 * still accepted as live aliases for one release): entries here are
 * no longer accepted at all.
 */
export const RETIRED_EVENT_NAMES: Readonly<Record<string, WebhookEventName>> = {
  "billing.posted": "bill.created",
  "billing.paid":   "bill.paid",
};

/**
 * Whether an event is branch-scoped (fan-out goes to subscribers
 * pinned to the originating branch + org-wide subscribers) or
 * strictly org-wide (only NULL-branch subscribers receive it).
 *
 * This is descriptive metadata for the published catalogue — the
 * actual fan-out decision lives in `emitEvent` and is driven by the
 * `sourceBranchId` argument supplied by the caller.
 */
export const WEBHOOK_EVENT_SCOPE: Record<WebhookEventName, "branch" | "org" | "either"> = {
  "patient.created":  "branch",
  "patient.updated":  "branch",
  "visit.created":    "branch",
  "visit.updated":    "branch",
  "bill.created":     "branch",
  "bill.updated":     "branch",
  "bill.paid":        "branch",
  "billing.cancelled": "branch",
  "billing.payment_received": "branch",
  "billing.refunded": "branch",
  "visit.cancelled":  "branch",
  "lab.result.finalised":       "branch",
  "radiology.result.finalised": "branch",
  "admission.created":          "branch",
  "admission.discharged":       "branch",
  "admission.transferred":      "branch",
  "ipd.advance_deposit.received": "branch",
  "ipd.advance_deposit.applied": "branch",
  "ipd.advance_deposit.refunded": "branch",
  // ping.test scope is decided per-call by the admin issuing the
  // test: branch-scoped admins pin it to their own branch; org /
  // super admins may either pin it to a branchId or omit branchId
  // for an org-wide test (NULL subscribers only).
  "ping.test":        "either",
};

export const ALL_WEBHOOK_EVENT_NAMES: readonly WebhookEventName[] =
  Object.values(WebhookEvents);
