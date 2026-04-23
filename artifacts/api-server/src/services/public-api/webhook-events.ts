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
  BILLING_POSTED:               "billing.posted",
  BILLING_PAID:                 "billing.paid",
  LAB_RESULT_FINALISED:         "lab.result.finalised",
  RADIOLOGY_RESULT_FINALISED:   "radiology.result.finalised",
  ADMISSION_CREATED:            "admission.created",
  ADMISSION_DISCHARGED:         "admission.discharged",
  PING_TEST:                    "ping.test",
} as const;

export type WebhookEventName = typeof WebhookEvents[keyof typeof WebhookEvents];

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
  "billing.posted":   "branch",
  "billing.paid":     "branch",
  "visit.cancelled":  "branch",
  "lab.result.finalised":       "branch",
  "radiology.result.finalised": "branch",
  "admission.created":          "branch",
  "admission.discharged":       "branch",
  // ping.test scope is decided per-call by the admin issuing the
  // test: branch-scoped admins pin it to their own branch; org /
  // super admins may either pin it to a branchId or omit branchId
  // for an org-wide test (NULL subscribers only).
  "ping.test":        "either",
};

export const ALL_WEBHOOK_EVENT_NAMES: readonly WebhookEventName[] =
  Object.values(WebhookEvents);
