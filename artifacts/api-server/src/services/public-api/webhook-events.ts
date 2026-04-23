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
 * ## Deprecated aliases
 *
 * The `BILLING_POSTED` / `BILLING_PAID` constants below are aliases
 * retained for ONE release so that subscribers who registered against
 * the now-retired `billing.*` prefix can still be enumerated and
 * migrated. The canonical wire names are `bill.created` / `bill.paid`
 * — see the `@deprecated` notes on each constant. Nothing inside the
 * codebase should emit a `billing.*` name; the migration script at
 * `scripts/migrate-webhook-event-renames.ts` rewrites any lingering
 * subscription rows in-place. The aliases will be removed in the
 * next release.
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
  /**
   * @deprecated Use {@link WebhookEvents.BILL_CREATED} (`bill.created`).
   * Retained for one release as an alias so existing subscriptions
   * referencing `billing.posted` can be enumerated and migrated.
   * Nothing in this repo should emit this name — the emit sites have
   * already been switched to `bill.created`. Will be removed in the
   * next release.
   */
  BILLING_POSTED:               "billing.posted",
  /**
   * @deprecated Use {@link WebhookEvents.BILL_PAID} (`bill.paid`).
   * Retained for one release as an alias so existing subscriptions
   * referencing `billing.paid` can be enumerated and migrated.
   * Nothing in this repo should emit this name — the emit sites have
   * already been switched to `bill.paid`. Will be removed in the next
   * release.
   */
  BILLING_PAID:                 "billing.paid",
  BILLING_PAYMENT_RECEIVED:     "billing.payment_received",
  BILLING_REFUNDED:             "billing.refunded",
  LAB_RESULT_FINALISED:         "lab.result.finalised",
  RADIOLOGY_RESULT_FINALISED:   "radiology.result.finalised",
  ADMISSION_CREATED:            "admission.created",
  ADMISSION_DISCHARGED:         "admission.discharged",
  ADMISSION_TRANSFERRED:        "admission.transferred",
  PING_TEST:                    "ping.test",
} as const;

export type WebhookEventName = typeof WebhookEvents[keyof typeof WebhookEvents];

/**
 * Event names that have been renamed and are kept as deprecated
 * aliases for one release. Maps the old (deprecated) name to the
 * canonical name. The migration script in
 * `scripts/migrate-webhook-event-renames.ts` rewrites
 * `webhook_subscriptions.event_types` rows using this map.
 */
export const DEPRECATED_EVENT_ALIASES: Readonly<Record<string, WebhookEventName>> = {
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
  // Deprecated aliases — same scope as their canonical counterparts.
  "billing.posted":   "branch",
  "billing.paid":     "branch",
  "billing.payment_received": "branch",
  "billing.refunded": "branch",
  "visit.cancelled":  "branch",
  "lab.result.finalised":       "branch",
  "radiology.result.finalised": "branch",
  "admission.created":          "branch",
  "admission.discharged":       "branch",
  "admission.transferred":      "branch",
  // ping.test scope is decided per-call by the admin issuing the
  // test: branch-scoped admins pin it to their own branch; org /
  // super admins may either pin it to a branchId or omit branchId
  // for an org-wide test (NULL subscribers only).
  "ping.test":        "either",
};

export const ALL_WEBHOOK_EVENT_NAMES: readonly WebhookEventName[] =
  Object.values(WebhookEvents);
