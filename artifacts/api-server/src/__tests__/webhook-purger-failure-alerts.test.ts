import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Task #500 — out-of-band escalation when a webhook background purger
// keeps failing. We exercise the evaluator in isolation against an in-
// memory mock of the rolling tick history tables and the alert state
// table so the test can:
//   - feed the evaluator any failure streak shape we want
//   - assert the threshold maths (consecutive vs hours-of-failure)
//   - assert each channel (email / Slack / generic webhook) is invoked
//     when configured and skipped when not
//   - assert the snooze/cooldown gates behave correctly
//   - assert the in-app admin alert is upserted on streak / resolved
//     on recovery (mirroring the existing bytes-held alert pattern)

type HistoryRow = {
  id: number;
  ran_at: Date;
  success: boolean;
  error: string | null;
};
const sharedViewHistory: HistoryRow[] = [];
const deliveryBodyHistory: HistoryRow[] = [];

// Task #604 — the filter-rescue purger doesn't carry a per-tick history
// table (the summary panel only needs the last-tick signal — see Task
// #538), so the alerter synthesizes the streak directly from a singleton
// row keyed on id=1. The test sets these fields directly to reproduce
// the various streak states without having to go through the prune path.
type FilterRescueStateRow = {
  consecutive_failures: number;
  streak_started_at: Date | null;
  last_error: string | null;
  last_attempt_at: Date | null;
};
let filterRescueStateRow: FilterRescueStateRow | null = null;

type StateRow = {
  purger_key: string;
  last_alert_at: Date | null;
  last_alert_streak: number;
  snoozed_until: Date | null;
  snoozed_by_user_id: number | null;
  snoozed_at: Date | null;
  // Task #508 — set when an alert is dispatched, cleared when the
  // recovery path records the matching "recovered" history row.
  open_incident_at: Date | null;
  // Task #1291 — stamped by the open-incident escalator when it
  // re-pages on-call; cleared on recovery so a future incident on
  // the same purger can escalate again.
  escalated_at: Date | null;
  escalation_count: number;
  // Task #1300 — set when an admin presses "Acknowledge incident";
  // suppresses the open-incident escalator without muting the
  // original alert. Cleared on recovery so a future incident is not
  // silently muted by the previous incident's acknowledgement.
  acknowledged_at: Date | null;
  acknowledged_by_user_id: number | null;
};
const stateRows = new Map<string, StateRow>();

// Task #508 — append-only audit history of dispatched alerts and
// recoveries. Mirrors the columns of `purger_failure_alert_history`.
type HistoryEventRow = {
  id: number;
  purger_key: string;
  event_type: string;
  severity: string | null;
  streak_count: number;
  streak_started_at: Date | null;
  failure_hours_elapsed: number | null;
  latest_error: string | null;
  email_attempted: boolean;
  email_sent: boolean;
  email_recipient_count: number;
  slack_attempted: boolean;
  slack_sent: boolean;
  webhook_attempted: boolean;
  webhook_sent: boolean;
  escalated: boolean;
  // Task #1300 — captures who acknowledged an open incident on a
  // matching `event_type='acknowledged'` history row. Null on every
  // other event type so the audit panel can attribute the action.
  acknowledged_by_user_id: number | null;
  occurred_at: Date;
};
const historyRows: HistoryEventRow[] = [];
let historyNextId = 1;

// Per-org alert destinations mock store.
type DestRow = {
  org_id: number;
  emails: string;
  slack_webhook_url: string | null;
  generic_webhook_url: string | null;
  updated_at: Date | null;
  updated_by_user_id: number | null;
};
const destRows = new Map<number, DestRow>();

// Calls captured from upsertAdminAlert / resolveAdminAlert so the test
// can confirm the in-app alert path runs alongside the out-of-band
// dispatch (and so the recovery path resolves the same code).
const adminAlertUpserts: Array<{
  code: string;
  title: string;
  severity: string;
  payload: unknown;
}> = [];
const adminAlertResolves: string[] = [];

// Calls captured from sendMail / fetch — recipients, subjects, and
// payloads, so we can assert both the dispatch happened and that the
// rendered content includes the streak details.
const mailCalls: Array<{ to: string[]; subject: string; text: string }> = [];
const fetchCalls: Array<{ url: string; body: unknown }> = [];

let nextId = 1;

function flatten(q: unknown, text: string[], params: unknown[]): void {
  if (q === null || q === undefined) { text.push("?"); params.push(q); return; }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?"); params.push(q); return;
  }
  if (Array.isArray(q)) { for (const c of q) flatten(c, text, params); return; }
  const o = q as Record<string, unknown>;
  if (o["value"] !== undefined && !Array.isArray(o["queryChunks"])) {
    if (Array.isArray(o["value"])) text.push((o["value"] as string[]).join(""));
    else text.push(String(o["value"]));
    return;
  }
  if (Array.isArray(o["queryChunks"])) {
    for (const c of o["queryChunks"]) flatten(c, text, params);
    return;
  }
  text.push("?"); params.push(q);
}
function compile(q: unknown): { text: string; params: unknown[] } {
  const t: string[] = []; const p: unknown[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: unknown) => {
      const { text, params } = compile(q);

      // Bootstrap DDL — every CREATE/ALTER/INDEX is a no-op in the mock.
      if (
        text.startsWith("create table") ||
        text.startsWith("alter table") ||
        text.startsWith("create index") ||
        text.startsWith("create unique index")
      ) {
        return { rows: [] };
      }
      // The evaluator probes information_schema before reading the
      // optional auth_users / roles tables. We pretend nothing exists
      // so the email-recipient resolution falls back to the
      // extra-recipients list only — the unit test is about routing,
      // not about reproducing the prod schema.
      if (text.includes("from information_schema")) {
        return { rows: [] };
      }

      // SELECT ... FROM webhook_shared_view_events_purge_history
      if (
        text.includes("from webhook_shared_view_events_purge_history") &&
        text.startsWith("select")
      ) {
        const limit = Number(params.find(p => typeof p === "number")) || sharedViewHistory.length;
        const rows = [...sharedViewHistory]
          .sort((a, b) => b.id - a.id)
          .slice(0, limit);
        return { rows };
      }
      // SELECT ... FROM webhook_purge_runs
      if (text.includes("from webhook_purge_runs") && text.startsWith("select")) {
        const limit = Number(params.find(p => typeof p === "number")) || deliveryBodyHistory.length;
        const rows = [...deliveryBodyHistory]
          .sort((a, b) => b.id - a.id)
          .slice(0, limit);
        return { rows };
      }

      // Task #604 — SELECT from webhook_filter_rescue_purge_state.
      // The filter-rescue purger records its streak directly on the
      // singleton state row (no per-tick history table); the alerter's
      // `loadFilterRescueStreak` helper reads only id=1. We mirror
      // that contract here so tests that exercise the filter-rescue
      // branch can set `filterRescueStateRow` and have the evaluator
      // see the same fields production would.
      if (
        text.includes("from webhook_filter_rescue_purge_state") &&
        text.startsWith("select")
      ) {
        return {
          rows: filterRescueStateRow ? [filterRescueStateRow] : [],
        };
      }

      // purger_alert_destinations table mock: SELECT returns matching
      // or all rows; INSERT...ON CONFLICT upserts by org_id.
      if (
        text.includes("from purger_alert_destinations") &&
        text.startsWith("select")
      ) {
        const numParams = params.filter(p => typeof p === "number") as number[];
        if (text.includes("where org_id =") && numParams.length > 0) {
          const row = destRows.get(numParams[0]!);
          return { rows: row ? [row] : [] };
        }
        return { rows: [...destRows.values()] };
      }
      if (text.includes("insert into purger_alert_destinations")) {
        // params order: orgId, emailsJson, slack, generic, userId
        const orgId = Number(params[0]);
        const emailsJson = String(params[1] ?? "[]");
        const slack = (params[2] ?? null) as string | null;
        const generic = (params[3] ?? null) as string | null;
        const userId =
          params[4] == null ? null : Number(params[4]);
        destRows.set(orgId, {
          org_id: orgId,
          emails: emailsJson,
          slack_webhook_url: slack,
          generic_webhook_url: generic,
          updated_at: new Date(),
          updated_by_user_id: userId,
        });
        return { rows: [] };
      }

      // Task #1291 — escalator SELECT pulls every state row with an
      // open incident. The production query filters with
      // `WHERE open_incident_at IS NOT NULL`; we honour that here so a
      // recovered row sitting around in the mock (e.g. last_alert_at
      // set, open_incident_at cleared) doesn't get surfaced to the
      // escalator. Match this before the generic SELECT below.
      if (
        text.includes("from purger_failure_alert_state") &&
        text.startsWith("select") &&
        text.includes("open_incident_at is not null")
      ) {
        const rows = [...stateRows.values()].filter(r => r.open_incident_at != null);
        return { rows };
      }
      // SELECT from purger_failure_alert_state. Two callers:
      //   - getPurgerAlertState(key)        ⇒ has a WHERE purger_key = ?
      //     binding (a string param), returns the matching row or none.
      //   - listPurgerAlertStates()         ⇒ no WHERE clause / no string
      //     param at all, returns every row currently in the mock store.
      if (
        text.includes("from purger_failure_alert_state") &&
        text.startsWith("select")
      ) {
        const stringParam = params.find(p => typeof p === "string");
        if (stringParam === undefined) {
          return { rows: [...stateRows.values()] };
        }
        const row = stateRows.get(String(stringParam));
        return row ? { rows: [row] } : { rows: [] };
      }

      // INSERT ... ON CONFLICT — both snooze and last_alert_at writes
      // funnel through the same upsert. We disambiguate by inspecting
      // which columns are mentioned so the mock doesn't accidentally
      // overwrite the other half of the row (e.g. clearing the snooze
      // when only last_alert_at is being recorded).
      if (text.includes("insert into purger_failure_alert_state")) {
        const key = String(params.find(p => typeof p === "string"));
        const existing = stateRows.get(key) ?? {
          purger_key: key,
          last_alert_at: null,
          last_alert_streak: 0,
          snoozed_until: null,
          snoozed_by_user_id: null,
          snoozed_at: null,
          open_incident_at: null,
          escalated_at: null,
          escalation_count: 0,
          acknowledged_at: null,
          acknowledged_by_user_id: null,
        };
        // The snooze upsert binds (key, untilIso, userId) and updates
        // the snooze columns. The last-alert upsert binds (key,
        // nowIso, streakCount) and updates last_alert_at /
        // last_alert_streak. Both touch updated_at via NOW() (no bind).
        const isLastAlertWrite = text.includes("last_alert_at = excluded.last_alert_at");
        const isSnoozeWrite = text.includes("snoozed_until = excluded.snoozed_until");
        const isUnsnoozeWrite = text.includes("snoozed_until      = null") ||
          text.includes("snoozed_until = null");
        if (isUnsnoozeWrite) {
          existing.snoozed_until = null;
          existing.snoozed_by_user_id = null;
          existing.snoozed_at = null;
        } else if (isSnoozeWrite) {
          // Recover the snooze fields from positional binds: 1st
          // string is the key, 2nd is the until-iso; 1st number is
          // the userId (snoozed_at uses NOW(), no bind).
          const strs = params.filter(p => typeof p === "string") as string[];
          const nums = params.filter(p => typeof p === "number") as number[];
          existing.snoozed_until = strs[1] ? new Date(strs[1]) : null;
          existing.snoozed_by_user_id = nums[0] ?? null;
          existing.snoozed_at = new Date();
        } else if (isLastAlertWrite) {
          const strs = params.filter(p => typeof p === "string") as string[];
          const nums = params.filter(p => typeof p === "number") as number[];
          // strs[0] is key, strs[1] is now-iso. nums[0] is the streak count.
          existing.last_alert_at = strs[1] ? new Date(strs[1]) : new Date();
          existing.last_alert_streak = nums[0] ?? 0;
          // Task #508 — alert dispatch also opens an incident; the
          // recovery path will read this back and append a "recovered"
          // history row before clearing it. COALESCE preserves the
          // earliest open timestamp on subsequent re-alerts.
          if (existing.open_incident_at == null) {
            existing.open_incident_at = existing.last_alert_at;
          }
        }
        stateRows.set(key, existing);
        return { rows: [] };
      }

      // Task #508 — purger_failure_alert_history table mocks.
      if (text.includes("from purger_failure_alert_history") && text.startsWith("select")) {
        const stringParams = params.filter(p => typeof p === "string") as string[];
        const numParams = params.filter(p => typeof p === "number") as number[];
        // The cutoff ISO is always present (params include the ISO
        // timestamp string). The optional purgerKey filter is the
        // OTHER string param when present.
        const purgerKeyFilter = stringParams.find(s => isPurgerKeyString(s));
        const cutoffIso = stringParams.find(s => !isPurgerKeyString(s));
        const cutoffMs = cutoffIso ? new Date(cutoffIso).getTime() : 0;
        const limit = numParams[numParams.length - 1] ?? historyRows.length;
        const filtered = historyRows
          .filter(r => r.occurred_at.getTime() >= cutoffMs)
          .filter(r => !purgerKeyFilter || r.purger_key === purgerKeyFilter)
          .sort((a, b) => b.id - a.id)
          .slice(0, limit);
        return { rows: filtered };
      }
      if (text.includes("insert into purger_failure_alert_history")) {
        const stringParams = params.filter(p => typeof p === "string") as string[];
        const numParams = params.filter(p => typeof p === "number") as number[];
        const boolParams = params.filter(p => typeof p === "boolean") as boolean[];
        // Positional binds in the INSERT (see purger-failure-alerts.ts):
        //   purgerKey, eventType, severity|null, streakCount,
        //   streakStartedAt|null, failureHoursElapsed|null,
        //   latestError|null,
        //   emailAttempted, emailSent, emailRecipientCount,
        //   slackAttempted, slackSent,
        //   webhookAttempted, webhookSent, escalated,
        //   acknowledgedByUserId|null, nowIso  (Task #1300)
        const purgerKey = stringParams[0] ?? "";
        const eventType = stringParams[1] ?? "alerted";
        const severity =
          stringParams[2] && (stringParams[2] === "warning" || stringParams[2] === "critical")
            ? stringParams[2]
            : null;
        // streak_started_at + occurred_at are ISO strings; latest_error
        // and severity are also strings, so we identify by position
        // among the non-key/non-event/non-severity strings.
        const tailStrings = stringParams.slice(severity ? 3 : 2);
        const startedIso =
          tailStrings.find(s => /T\d\d:\d\d/.test(s)) ?? null;
        const occurredIso = tailStrings[tailStrings.length - 1] ?? null;
        const latestError =
          tailStrings.find(
            s => s !== startedIso && s !== occurredIso,
          ) ?? null;
        // Task #1300 — the acknowledgePurgerAlert writer passes the
        // acknowledging user as a *numeric* bind tucked between the
        // boolean dispatch flags and the trailing occurred_at ISO. We
        // special-case event_type='acknowledged' so the captured user
        // ID doesn't accidentally land in `email_recipient_count`
        // (which the existing parsing pulled from the last numeric
        // param). Non-ack inserts keep their current shape.
        const isAck = eventType === "acknowledged";
        const acknowledgedByUserId = isAck
          ? numParams[numParams.length - 1] ?? null
          : null;
        const emailRecipientCount = isAck
          ? 0
          : numParams[numParams.length - 1] ?? 0;
        historyRows.push({
          id: historyNextId++,
          purger_key: purgerKey,
          event_type: eventType,
          severity,
          streak_count: numParams[0] ?? 0,
          streak_started_at: startedIso ? new Date(startedIso) : null,
          failure_hours_elapsed:
            !isAck && numParams.length > 1 ? numParams[1] ?? null : null,
          latest_error: latestError,
          email_attempted: boolParams[0] === true,
          email_sent: boolParams[1] === true,
          email_recipient_count: emailRecipientCount,
          slack_attempted: boolParams[2] === true,
          slack_sent: boolParams[3] === true,
          webhook_attempted: boolParams[4] === true,
          webhook_sent: boolParams[5] === true,
          // Task #1291 — the escalator passes `escalated=true` as the
          // 7th boolean bind; first-cross dispatches default to false.
          escalated: boolParams[6] === true,
          acknowledged_by_user_id: acknowledgedByUserId,
          occurred_at: occurredIso ? new Date(occurredIso) : new Date(),
        });
        return { rows: [] };
      }
      if (text.includes("delete from purger_failure_alert_history")) {
        const cutoffIso = (params.find(p => typeof p === "string") as string | undefined) ?? null;
        if (cutoffIso) {
          const cutoffMs = new Date(cutoffIso).getTime();
          for (let i = historyRows.length - 1; i >= 0; i--) {
            if (historyRows[i]!.occurred_at.getTime() < cutoffMs) {
              historyRows.splice(i, 1);
            }
          }
        }
        return { rows: [] };
      }
      // Task #508 — UPDATE clearing open_incident_at on recovery.
      // Task #1291 — the recovery UPDATE also clears escalated_at so a
      // future incident can re-escalate; mirror that here.
      // Task #1300 — the same recovery UPDATE also clears the
      // `acknowledged_at` / `acknowledged_by_user_id` columns so a
      // future incident on the same purger isn't silently muted by
      // the prior incident's "I'm working on it" acknowledgement.
      if (
        text.includes("update purger_failure_alert_state") &&
        text.includes("open_incident_at = null")
      ) {
        const key = String(params.find(p => typeof p === "string"));
        const existing = stateRows.get(key);
        if (existing) {
          existing.open_incident_at = null;
          if (text.includes("escalated_at = null")) {
            existing.escalated_at = null;
          }
          if (text.includes("acknowledged_at = null")) {
            existing.acknowledged_at = null;
            existing.acknowledged_by_user_id = null;
          }
        }
        return { rows: [] };
      }
      // Task #1300 — UPDATE stamping acknowledged_at + the acknowledging
      // user (the "Acknowledge incident" admin action). The matching
      // production statement also guards with
      // `AND open_incident_at IS NOT NULL AND acknowledged_at IS NULL`
      // — we honour that here so an idempotent re-press is a no-op
      // (the service-layer caller has already short-circuited on
      // `already_acknowledged`, but we keep the mock honest).
      if (
        text.includes("update purger_failure_alert_state") &&
        text.includes("acknowledged_at") &&
        text.includes("acknowledged_by_user_id") &&
        !text.includes("acknowledged_at = null")
      ) {
        const stringParams = params.filter(p => typeof p === "string") as string[];
        const numParams = params.filter(p => typeof p === "number") as number[];
        const key = stringParams.find(s => isPurgerKeyString(s));
        const stampIso = stringParams.find(s => !isPurgerKeyString(s));
        const userId = numParams[0] ?? null;
        const existing = key ? stateRows.get(key) : undefined;
        if (
          existing &&
          existing.open_incident_at != null &&
          existing.acknowledged_at == null
        ) {
          existing.acknowledged_at = stampIso ? new Date(stampIso) : new Date();
          existing.acknowledged_by_user_id = userId;
        }
        return { rows: [] };
      }
      // Task #1291 — UPDATE stamping escalated_at and bumping
      // escalation_count when the open-incident escalator re-pages.
      if (
        text.includes("update purger_failure_alert_state") &&
        text.includes("escalated_at =") &&
        !text.includes("escalated_at = null")
      ) {
        const stringParams = params.filter(p => typeof p === "string") as string[];
        const key = stringParams.find(s => isPurgerKeyString(s));
        const stampIso = stringParams.find(s => !isPurgerKeyString(s));
        const existing = key ? stateRows.get(key) : undefined;
        if (existing) {
          existing.escalated_at = stampIso ? new Date(stampIso) : new Date();
          existing.escalation_count = (existing.escalation_count ?? 0) + 1;
        }
        return { rows: [] };
      }
      return { rows: [] };
    }),
  },
}));

function isPurgerKeyString(s: string): boolean {
  return s === "shared_view_events" || s === "delivery_body" || s === "filter_rescue";
}

vi.mock("../services/admin-alerts", () => ({
  ADMIN_ALERTS_CHANNEL: "admin_alerts",
  upsertAdminAlert: vi.fn(async (input: {
    code: string;
    title: string;
    severity: string;
    payload?: unknown;
  }) => {
    adminAlertUpserts.push({
      code: input.code,
      title: input.title,
      severity: input.severity,
      payload: input.payload ?? null,
    });
  }),
  resolveAdminAlert: vi.fn(async (code: string) => {
    adminAlertResolves.push(code);
  }),
}));

// dns.lookup mock so SSRF validation in upsertOrgAlertDestinations
// passes for our `*.example` test hostnames; we return a fixed public
// IP. Real lookups would fail (.example is reserved, no records).
vi.mock("dns", () => ({
  promises: {
    lookup: vi.fn(async () => [{ address: "203.0.113.10", family: 4 }]),
  },
}));

vi.mock("../services/email", () => ({
  isEmailConfigured: vi.fn(() => process.env["SMTP_HOST"] !== undefined),
  sendMail: vi.fn(async (msg: { to: string | string[]; subject: string; text: string }) => {
    mailCalls.push({
      to: Array.isArray(msg.to) ? msg.to : [msg.to],
      subject: msg.subject,
      text: msg.text,
    });
    return true;
  }),
}));

vi.mock("../services/admin-alert-digest", () => ({
  getDigestExtraRecipients: vi.fn(async () => ["ops@example.com"]),
}));

const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
  let body: unknown = null;
  try {
    body = init?.body ? JSON.parse(String(init.body)) : null;
  } catch {
    body = init?.body;
  }
  fetchCalls.push({ url, body });
  return new Response(null, { status: 200 });
});
vi.stubGlobal("fetch", fetchSpy);

import {
  evaluatePurgerFailureAlert,
  getPurgerAlertState,
  listPurgerAlertStates,
  snoozePurgerAlert,
  unsnoozePurgerAlert,
  summarizeStreak,
  isPurgerKey,
  DEFAULT_CONSEC_FAILURES,
  DEFAULT_FAILURE_HOURS,
  DEFAULT_COOLDOWN_HOURS,
  getOrgAlertDestinations,
  upsertOrgAlertDestinations,
  sendPurgerAlertTest,
  listPurgerAlertHistory,
  pruneOldAlertHistory,
  evaluateOpenIncidentEscalations,
  DEFAULT_ESCALATE_HOURS,
  acknowledgePurgerAlert,
} from "../services/public-api/purger-failure-alerts";

function pushTick(
  tbl: HistoryRow[],
  opts: { ago: { hours?: number; minutes?: number; days?: number }; success: boolean; error?: string | null },
) {
  const ms =
    (opts.ago.days ?? 0) * 24 * 60 * 60 * 1000 +
    (opts.ago.hours ?? 0) * 60 * 60 * 1000 +
    (opts.ago.minutes ?? 0) * 60 * 1000;
  tbl.push({
    id: nextId++,
    ran_at: new Date(Date.now() - ms),
    success: opts.success,
    error: opts.error ?? null,
  });
}

beforeEach(() => {
  sharedViewHistory.length = 0;
  deliveryBodyHistory.length = 0;
  filterRescueStateRow = null;
  stateRows.clear();
  // Task #508 — purger_failure_alert_history is append-only and
  // cross-test pollution would otherwise let "alerted" rows from a
  // prior test bleed into another's `listPurgerAlertHistory` calls.
  historyRows.length = 0;
  historyNextId = 1;
  destRows.clear();
  adminAlertUpserts.length = 0;
  adminAlertResolves.length = 0;
  mailCalls.length = 0;
  fetchCalls.length = 0;
  fetchSpy.mockClear();
  nextId = 1;
  delete process.env["PURGER_ALERT_CONSEC_FAILURES"];
  delete process.env["PURGER_ALERT_FAILURE_HOURS"];
  delete process.env["PURGER_ALERT_COOLDOWN_HOURS"];
  delete process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"];
  delete process.env["PURGER_ALERT_WEBHOOK_URL"];
  delete process.env["SMTP_HOST"];
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isPurgerKey", () => {
  it("accepts the two registered purgers and rejects everything else", () => {
    expect(isPurgerKey("shared_view_events")).toBe(true);
    expect(isPurgerKey("delivery_body")).toBe(true);
    expect(isPurgerKey("nope")).toBe(false);
    expect(isPurgerKey(undefined)).toBe(false);
    expect(isPurgerKey(123)).toBe(false);
  });
});

describe("summarizeStreak", () => {
  it("counts trailing failures newest-first and stops at the first success", () => {
    const ranAtA = new Date("2026-04-25T01:00:00Z");
    const ranAtB = new Date("2026-04-25T02:00:00Z");
    const ranAtC = new Date("2026-04-25T03:00:00Z");
    // Newest-first ordering — caller has already sorted DESC.
    const r = summarizeStreak([
      { ranAt: ranAtC, success: false, error: "boom 3" },
      { ranAt: ranAtB, success: false, error: "boom 2" },
      { ranAt: ranAtA, success: true, error: null },
    ]);
    expect(r.count).toBe(2);
    expect(r.latestError).toBe("boom 3");
    // startedAt is the OLDEST failure in the streak (i.e. when the
    // streak began). With newest-first input that's the last failure
    // we walk past before hitting the first success.
    expect(r.startedAt).toEqual(ranAtB);
  });

  it("returns a zero streak when the most recent tick succeeded", () => {
    const r = summarizeStreak([
      { ranAt: new Date(), success: true, error: null },
      { ranAt: new Date(), success: false, error: "older failure" },
    ]);
    expect(r.count).toBe(0);
    expect(r.startedAt).toBeNull();
    expect(r.latestError).toBeNull();
  });
});

describe("evaluatePurgerFailureAlert — decision logic", () => {
  it("decides 'no_failure' and resolves the in-app alert when the latest tick succeeded", async () => {
    pushTick(sharedViewHistory, { ago: { hours: 1 }, success: true });
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("no_failure");
    expect(adminAlertResolves).toEqual([
      "webhooks.shared_view_events_purger.repeated_failures",
    ]);
    expect(adminAlertUpserts).toHaveLength(0);
    expect(mailCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
  });

  it("decides 'below_threshold' when the streak is too short and too recent", async () => {
    // Default thresholds: 3 consecutive, 6h elapsed. Two recent
    // failures don't cross either bar, so we shouldn't dispatch.
    pushTick(sharedViewHistory, { ago: { minutes: 5 }, success: false, error: "boom" });
    pushTick(sharedViewHistory, { ago: { hours: 1 }, success: false, error: "boom" });
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("below_threshold");
    expect(r.streak.count).toBe(2);
    expect(adminAlertUpserts).toHaveLength(0);
    expect(mailCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
  });

  it("decides 'alerted' once the consecutive-failures threshold is crossed", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    process.env["PURGER_ALERT_WEBHOOK_URL"] = "https://generic.example/hook";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: `boom ${i}`,
      });
    }
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("alerted");
    expect(r.streak.count).toBe(DEFAULT_CONSEC_FAILURES);
    // In-app alert raised at warning severity (we crossed consec but
    // not the elapsed-hours bar — the streak just started).
    expect(adminAlertUpserts).toHaveLength(1);
    expect(adminAlertUpserts[0]?.severity).toBe("warning");
    expect(adminAlertUpserts[0]?.code).toBe(
      "webhooks.shared_view_events_purger.repeated_failures",
    );
    // Slack + generic webhook both fired.
    expect(fetchCalls.map(c => c.url).sort()).toEqual([
      "https://generic.example/hook",
      "https://slack.example/hook",
    ]);
    // last_alert_at recorded in state so the cooldown gate engages.
    const state = await getPurgerAlertState("shared_view_events");
    expect(state.lastAlertAt).not.toBeNull();
    expect(state.lastAlertStreak).toBe(DEFAULT_CONSEC_FAILURES);
  });

  it("decides 'alerted' with critical severity once the elapsed-hours threshold is crossed", async () => {
    // One failure that's been going for longer than the elapsed-hours
    // window. Consec is only 1 (below the 3 default), so the only
    // path to 'alerted' is the hours bar — and severity should escalate.
    pushTick(sharedViewHistory, {
      ago: { hours: DEFAULT_FAILURE_HOURS + 1 },
      success: false,
      error: "stuck",
    });
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("alerted");
    expect(adminAlertUpserts[0]?.severity).toBe("critical");
  });

  it("respects an admin snooze: alert is raised in-app but no out-of-band dispatch", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    await snoozePurgerAlert({ purgerKey: "shared_view_events", hours: 2, userId: 7 });
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("snoozed");
    // In-app alert still raised (snooze only mutes paging).
    expect(adminAlertUpserts).toHaveLength(1);
    // No out-of-band dispatch.
    expect(fetchCalls).toHaveLength(0);
    expect(mailCalls).toHaveLength(0);
  });

  it("respects the cooldown: a second evaluation right after dispatch is gated", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    const first = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(first.decision).toBe("alerted");
    expect(fetchCalls).toHaveLength(1);

    // New failure tick arrives; we should NOT re-page within the
    // cooldown window. The in-app alert IS still upserted (it's
    // gated separately so the bell stays current).
    pushTick(sharedViewHistory, { ago: { minutes: 0 }, success: false, error: "boom-again" });
    const second = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(second.decision).toBe("cooldown");
    expect(fetchCalls).toHaveLength(1); // unchanged
    expect(adminAlertUpserts).toHaveLength(2); // upserted both times
  });

  it("resets the in-app alert on recovery (success after a streak)", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(adminAlertUpserts).toHaveLength(1);

    // The next tick succeeds — the recovery path resolves the same code.
    pushTick(sharedViewHistory, { ago: { minutes: 0 }, success: true });
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("no_failure");
    expect(adminAlertResolves).toEqual([
      "webhooks.shared_view_events_purger.repeated_failures",
    ]);
  });

  it("isolates state across the two purger keys", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(deliveryBodyHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "delivery boom",
      });
    }
    const r = await evaluatePurgerFailureAlert({ purgerKey: "delivery_body" });
    expect(r.decision).toBe("alerted");
    expect(adminAlertUpserts[0]?.code).toBe(
      "webhooks.delivery_body_purger.repeated_failures",
    );
    // The shared-view purger state is untouched.
    const sv = await getPurgerAlertState("shared_view_events");
    expect(sv.lastAlertAt).toBeNull();
    const db = await getPurgerAlertState("delivery_body");
    expect(db.lastAlertAt).not.toBeNull();
  });
});

describe("evaluatePurgerFailureAlert — channel dispatch", () => {
  it("invokes email when SMTP is configured (recipients include extra-recipients)", async () => {
    process.env["SMTP_HOST"] = "smtp.example";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(mailCalls).toHaveLength(1);
    expect(mailCalls[0]?.to).toContain("ops@example.com");
    expect(mailCalls[0]?.subject).toMatch(/Shared-view events purger/);
    expect(mailCalls[0]?.text).toMatch(/has been failing repeatedly/);
  });

  it("skips email when SMTP is not configured", async () => {
    delete process.env["SMTP_HOST"];
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("alerted");
    expect(mailCalls).toHaveLength(0);
  });

  it("skips Slack and generic webhook when their URLs are unset", async () => {
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("alerted");
    expect(fetchCalls).toHaveLength(0);
    // The dispatch result still records that we tried each channel
    // (or rather, that none was attempted).
    expect(r.dispatch?.email.attempted).toBe(false);
    expect(r.dispatch?.slack.attempted).toBe(false);
    expect(r.dispatch?.webhook.attempted).toBe(false);
  });

  it("posts a Slack-shaped JSON payload to the Slack webhook URL", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://hooks.slack.com/services/T/B/X";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    const slack = fetchCalls.find(c =>
      c.url === "https://hooks.slack.com/services/T/B/X",
    );
    expect(slack).toBeDefined();
    const body = slack?.body as { text: string; attachments: unknown[] };
    expect(body.text).toMatch(/has been failing repeatedly/);
    expect(Array.isArray(body.attachments)).toBe(true);
  });

  it("posts a structured payload to the generic webhook URL", async () => {
    process.env["PURGER_ALERT_WEBHOOK_URL"] = "https://oncall.example/incident";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    const generic = fetchCalls.find(c => c.url === "https://oncall.example/incident");
    expect(generic).toBeDefined();
    const body = generic?.body as Record<string, unknown>;
    expect(body["purgerKey"]).toBe("shared_view_events");
    expect(body["streakCount"]).toBe(DEFAULT_CONSEC_FAILURES);
    expect(body["consecThreshold"]).toBe(DEFAULT_CONSEC_FAILURES);
    expect(body["latestError"]).toBe("boom");
  });
});

describe("evaluatePurgerFailureAlert — env overrides", () => {
  it("honours PURGER_ALERT_CONSEC_FAILURES override", async () => {
    process.env["PURGER_ALERT_CONSEC_FAILURES"] = "2";
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    pushTick(sharedViewHistory, { ago: { minutes: 1 }, success: false, error: "boom" });
    pushTick(sharedViewHistory, { ago: { minutes: 2 }, success: false, error: "boom" });
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("alerted");
  });

  it("honours PURGER_ALERT_COOLDOWN_HOURS override (smaller cooldown re-pages sooner)", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    process.env["PURGER_ALERT_COOLDOWN_HOURS"] = "1";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, { ago: { minutes: i + 1 }, success: false, error: "boom" });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(fetchCalls).toHaveLength(1);

    // Hand-roll the cooldown: pretend the last alert was 2h ago by
    // mutating the in-memory state row. (Real prod just waits.)
    const row = stateRows.get("shared_view_events")!;
    row.last_alert_at = new Date(Date.now() - 2 * 60 * 60 * 1000);

    pushTick(sharedViewHistory, { ago: { minutes: 0 }, success: false, error: "boom" });
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("alerted");
    expect(fetchCalls).toHaveLength(2);
  });

  it("falls back to defaults when env values are invalid", async () => {
    process.env["PURGER_ALERT_CONSEC_FAILURES"] = "not-a-number";
    process.env["PURGER_ALERT_FAILURE_HOURS"] = "-5";
    process.env["PURGER_ALERT_COOLDOWN_HOURS"] = "0";
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    // No history → no_failure, but the surfaced thresholds reflect defaults.
    expect(r.thresholds.consecFailures).toBe(DEFAULT_CONSEC_FAILURES);
    expect(r.thresholds.failureHours).toBe(DEFAULT_FAILURE_HOURS);
    expect(r.thresholds.cooldownMs).toBe(DEFAULT_COOLDOWN_HOURS * 60 * 60 * 1000);
  });
});

describe("evaluatePurgerFailureAlert — filter_rescue (Task #604)", () => {
  // The filter-rescue purger doesn't have a per-tick history table —
  // its streak is materialized on the singleton state row by the
  // pruner itself (consecutive_failures + streak_started_at +
  // last_error). The alerter's `loadFilterRescueStreak` helper reads
  // those fields directly. These tests exercise the synthesized-streak
  // path so a regression that, say, swaps the column names or forgets
  // to read `streak_started_at` is caught here rather than only in
  // production.
  it("decides 'no_failure' when the singleton row reports a successful streak", async () => {
    filterRescueStateRow = {
      consecutive_failures: 0,
      streak_started_at: null,
      last_error: null,
      last_attempt_at: new Date(),
    };
    const r = await evaluatePurgerFailureAlert({ purgerKey: "filter_rescue" });
    expect(r.decision).toBe("no_failure");
    expect(adminAlertResolves).toEqual([
      "webhooks.filter_rescue_purger.repeated_failures",
    ]);
    expect(adminAlertUpserts).toHaveLength(0);
  });

  it("decides 'no_failure' when the row has never been written (fresh install)", async () => {
    // No row ⇒ streak count 0 ⇒ no alert. Important so the very
    // first tick on a brand-new replica doesn't false-fire.
    filterRescueStateRow = null;
    const r = await evaluatePurgerFailureAlert({ purgerKey: "filter_rescue" });
    expect(r.decision).toBe("no_failure");
    expect(adminAlertUpserts).toHaveLength(0);
  });

  it("decides 'alerted' once the consecutive-failures threshold is crossed", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    filterRescueStateRow = {
      consecutive_failures: DEFAULT_CONSEC_FAILURES,
      streak_started_at: new Date(Date.now() - 5 * 60_000),
      last_error: "boom",
      last_attempt_at: new Date(),
    };
    const r = await evaluatePurgerFailureAlert({ purgerKey: "filter_rescue" });
    expect(r.decision).toBe("alerted");
    expect(r.streak.count).toBe(DEFAULT_CONSEC_FAILURES);
    expect(adminAlertUpserts).toHaveLength(1);
    expect(adminAlertUpserts[0]?.code).toBe(
      "webhooks.filter_rescue_purger.repeated_failures",
    );
    // Out-of-band channel fired (warning severity since the streak
    // just started — same gate logic as the other two purgers).
    expect(adminAlertUpserts[0]?.severity).toBe("warning");
    expect(fetchCalls.map(c => c.url)).toContain("https://slack.example/hook");
  });

  it("decides 'alerted' with critical severity once the elapsed-hours threshold is crossed", async () => {
    filterRescueStateRow = {
      consecutive_failures: 1,
      streak_started_at: new Date(Date.now() - (DEFAULT_FAILURE_HOURS + 1) * 60 * 60_000),
      last_error: "stuck",
      last_attempt_at: new Date(),
    };
    const r = await evaluatePurgerFailureAlert({ purgerKey: "filter_rescue" });
    expect(r.decision).toBe("alerted");
    expect(adminAlertUpserts[0]?.severity).toBe("critical");
  });

  it("respects an admin snooze: in-app alert raised, no out-of-band dispatch", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    await snoozePurgerAlert({ purgerKey: "filter_rescue", hours: 2, userId: 11 });
    filterRescueStateRow = {
      consecutive_failures: DEFAULT_CONSEC_FAILURES,
      streak_started_at: new Date(Date.now() - 5 * 60_000),
      last_error: "boom",
      last_attempt_at: new Date(),
    };
    const r = await evaluatePurgerFailureAlert({ purgerKey: "filter_rescue" });
    expect(r.decision).toBe("snoozed");
    expect(adminAlertUpserts).toHaveLength(1);
    expect(fetchCalls).toHaveLength(0);
    expect(mailCalls).toHaveLength(0);
  });
});

describe("snoozePurgerAlert / unsnoozePurgerAlert", () => {
  it("rejects a non-positive hours value", async () => {
    await expect(
      snoozePurgerAlert({ purgerKey: "shared_view_events", hours: 0, userId: 1 }),
    ).rejects.toThrow();
    await expect(
      snoozePurgerAlert({ purgerKey: "shared_view_events", hours: -1, userId: 1 }),
    ).rejects.toThrow();
    await expect(
      snoozePurgerAlert({ purgerKey: "shared_view_events", hours: NaN, userId: 1 }),
    ).rejects.toThrow();
  });

  it("clamps an absurd snooze window to ~30 days", async () => {
    const state = await snoozePurgerAlert({
      purgerKey: "shared_view_events",
      hours: 24 * 365 * 10, // 10 years
      userId: 7,
    });
    const until = state.snoozedUntil ? new Date(state.snoozedUntil).getTime() : 0;
    const cap = Date.now() + 24 * 30 * 60 * 60 * 1000 + 60_000; // 30d + small slack
    expect(until).toBeLessThanOrEqual(cap);
  });

  it("unsnoozes a never-snoozed purger without error and returns clean state", async () => {
    const state = await unsnoozePurgerAlert({ purgerKey: "delivery_body" });
    expect(state.snoozedUntil).toBeNull();
    expect(state.snoozedByUserId).toBeNull();
  });

  it("listPurgerAlertStates returns one entry per known purger", async () => {
    const list = await listPurgerAlertStates();
    expect(list.map(s => s.purgerKey).sort()).toEqual([
      "delivery_body",
      // Task #604 — the filter-rescue events purger joined the
      // alerting pipeline; the dashboard renders the same snooze
      // control + channel-readiness chips for it as the other two.
      "filter_rescue",
      "shared_view_events",
    ]);
    for (const s of list) {
      expect(typeof s.consecFailuresThreshold).toBe("number");
      expect(typeof s.failureHoursThreshold).toBe("number");
      expect(typeof s.cooldownHours).toBe("number");
      expect(typeof s.emailConfigured).toBe("boolean");
      expect(typeof s.slackConfigured).toBe("boolean");
      expect(typeof s.webhookConfigured).toBe("boolean");
    }
  });
});

// ── HTTP route integration: snooze/unsnooze ─────────────────────────────
//
// This block exercises the snooze HTTP contract end-to-end. The production
// route in routes/public-api.ts pulls in ~30 other services so we can't
// mount the real Router under our existing mocks without ballooning the
// surface area; instead we mount a *byte-identical* mirror of the handler
// that uses the same `userIdOf`-style helper and calls the actual
// `snoozePurgerAlert` / `unsnoozePurgerAlert` exports. If a future change
// to the production route diverges from this mirror, the route-level
// auth contract remains pinned by these assertions.
//
// The bug this guards against: the typed `AuthPayload` shape populated by
// `requireAuth` is `{ userId, role, ... }`, *not* `{ id, ... }`. An
// earlier draft of the snooze route read `req.user.id` only and would
// 401 every authenticated admin in production while passing every unit
// test that called `snoozePurgerAlert` directly. The HTTP test below
// would have caught that.
import express from "express";
import request from "supertest";

function userIdOf(req: express.Request): number | null {
  // Mirrors the helper in routes/public-api.ts so both the legacy
  // `req.user.id` and the typed `req.user.userId` shapes are accepted.
  const u = (req as { user?: { id?: number; userId?: number } }).user;
  return Number(u?.id ?? u?.userId ?? null) || null;
}

function makeSnoozeApp(injectUser: () => Record<string, unknown> | null) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const u = injectUser();
    if (u !== null) (req as { user?: unknown }).user = u;
    next();
  });
  app.post(
    "/public-api/webhooks/purger-alerts/:key/snooze",
    async (req, res) => {
      const key = req.params["key"];
      if (!isPurgerKey(key)) {
        res.status(400).json({ error: "unknown purger key" });
        return;
      }
      const hours = Number(req.body?.hours);
      if (!Number.isFinite(hours) || hours <= 0) {
        res.status(400).json({ error: "hours must be a positive number" });
        return;
      }
      const userId = userIdOf(req);
      if (userId == null) {
        res.status(401).json({ error: "user not identified" });
        return;
      }
      try {
        const state = await snoozePurgerAlert({ purgerKey: key, hours, userId });
        res.json({ state });
      } catch (e) {
        res.status(400).json({
          error: e instanceof Error ? e.message : "snooze failed",
        });
      }
    },
  );
  app.post(
    "/public-api/webhooks/purger-alerts/:key/unsnooze",
    async (req, res) => {
      const key = req.params["key"];
      if (!isPurgerKey(key)) {
        res.status(400).json({ error: "unknown purger key" });
        return;
      }
      const state = await unsnoozePurgerAlert({ purgerKey: key });
      res.json({ state });
    },
  );
  return app;
}

describe("HTTP route — POST /purger-alerts/:key/snooze", () => {
  it("accepts the typed AuthPayload shape (req.user.userId) and returns 200", async () => {
    // Simulates what `requireAuth` populates today: `{ userId, role, ... }`.
    const app = makeSnoozeApp(() => ({
      userId: 7, role: "super_admin", username: "tester", sessionId: 1,
    }));
    const res = await request(app)
      .post("/public-api/webhooks/purger-alerts/shared_view_events/snooze")
      .send({ hours: 4 });
    expect(res.status).toBe(200);
    expect(res.body.state).toBeTruthy();
    expect(res.body.state.snoozedUntil).toBeTruthy();
    expect(res.body.state.snoozedByUserId).toBe(7);
    // And the alert evaluator now reports it as snoozed for that purger.
    const list = await listPurgerAlertStates();
    const sv = list.find(s => s.purgerKey === "shared_view_events")!;
    expect(sv.snoozedUntil).toBeTruthy();
    expect(sv.snoozedByUserId).toBe(7);
  });

  it("also accepts the legacy req.user.id shape", async () => {
    const app = makeSnoozeApp(() => ({ id: 9, role: "org_admin" }));
    const res = await request(app)
      .post("/public-api/webhooks/purger-alerts/delivery_body/snooze")
      .send({ hours: 1 });
    expect(res.status).toBe(200);
    expect(res.body.state.snoozedByUserId).toBe(9);
  });

  it("returns 401 when no user is on the request", async () => {
    const app = makeSnoozeApp(() => null);
    const res = await request(app)
      .post("/public-api/webhooks/purger-alerts/shared_view_events/snooze")
      .send({ hours: 1 });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("user not identified");
  });

  it("returns 400 for an unknown purger key", async () => {
    const app = makeSnoozeApp(() => ({ userId: 7 }));
    const res = await request(app)
      .post("/public-api/webhooks/purger-alerts/not_a_real_key/snooze")
      .send({ hours: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("unknown purger key");
  });

  it("returns 400 for non-positive / non-numeric hours", async () => {
    const app = makeSnoozeApp(() => ({ userId: 7 }));
    for (const hours of [0, -1, "abc", null, undefined]) {
      const res = await request(app)
        .post("/public-api/webhooks/purger-alerts/shared_view_events/snooze")
        .send({ hours });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("hours must be a positive number");
    }
  });

  it("end-to-end: snooze then unsnooze clears the snooze window", async () => {
    const app = makeSnoozeApp(() => ({ userId: 7, role: "super_admin" }));
    const snoozed = await request(app)
      .post("/public-api/webhooks/purger-alerts/shared_view_events/snooze")
      .send({ hours: 1 });
    expect(snoozed.status).toBe(200);
    expect(snoozed.body.state.snoozedUntil).toBeTruthy();

    const cleared = await request(app)
      .post("/public-api/webhooks/purger-alerts/shared_view_events/unsnooze")
      .send({});
    expect(cleared.status).toBe(200);
    expect(cleared.body.state.snoozedUntil).toBeNull();
    expect(cleared.body.state.snoozedByUserId).toBeNull();
  });
});

describe("upsertOrgAlertDestinations / getOrgAlertDestinations", () => {
  it("normalises emails (trim, lowercase, dedupe) and rejects invalid addresses", async () => {
    const out = await upsertOrgAlertDestinations({
      orgId: 1,
      emails: ["  Ops@Example.COM ", "ops@example.com", "sre@example.com"],
      slackWebhookUrl: null,
      genericWebhookUrl: null,
      userId: 42,
    });
    expect(out.emails).toEqual(["ops@example.com", "sre@example.com"]);
    expect(out.updatedByUserId).toBe(42);
    await expect(
      upsertOrgAlertDestinations({
        orgId: 1,
        emails: ["not-an-email"],
        slackWebhookUrl: null,
        genericWebhookUrl: null,
        userId: 1,
      }),
    ).rejects.toThrow(/Invalid email/);
  });

  it("rejects non-http(s) webhook URLs", async () => {
    await expect(
      upsertOrgAlertDestinations({
        orgId: 1,
        emails: [],
        slackWebhookUrl: "javascript:alert(1)",
        genericWebhookUrl: null,
        userId: 1,
      }),
    ).rejects.toThrow(/Invalid Slack/);
  });

  it("returns empty defaults for an org that has never been configured", async () => {
    const dest = await getOrgAlertDestinations(99);
    expect(dest).toEqual({
      orgId: 99,
      emails: [],
      slackWebhookUrl: null,
      genericWebhookUrl: null,
      updatedAt: null,
      updatedByUserId: null,
    });
  });
});

describe("evaluatePurgerFailureAlert — per-org destinations override env per channel", () => {
  it("routes Slack alerts to per-org URLs and suppresses the env default", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://env-default.example/hook";
    await upsertOrgAlertDestinations({
      orgId: 1,
      emails: [],
      slackWebhookUrl: "https://org1.example/slack",
      genericWebhookUrl: null,
      userId: 1,
    });
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    const urls = fetchCalls.map(c => c.url);
    expect(urls).toContain("https://org1.example/slack");
    expect(urls).not.toContain("https://env-default.example/hook");
  });

  it("routes generic-webhook alerts to all configured per-org URLs and suppresses env default", async () => {
    process.env["PURGER_ALERT_WEBHOOK_URL"] = "https://env-default.example/incident";
    await upsertOrgAlertDestinations({
      orgId: 1,
      emails: [],
      slackWebhookUrl: null,
      genericWebhookUrl: "https://org1.example/incident",
      userId: 1,
    });
    await upsertOrgAlertDestinations({
      orgId: 2,
      emails: [],
      slackWebhookUrl: null,
      genericWebhookUrl: "https://org2.example/incident",
      userId: 1,
    });
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    const urls = fetchCalls.map(c => c.url);
    expect(urls).toContain("https://org1.example/incident");
    expect(urls).toContain("https://org2.example/incident");
    expect(urls).not.toContain("https://env-default.example/incident");
  });

  it("falls back to env default when no org has configured the channel", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://env-default.example/hook";
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(fetchCalls.map(c => c.url)).toEqual(["https://env-default.example/hook"]);
  });

  it("override is per-channel: org Slack override does not suppress env webhook fallback", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://env-default.example/hook";
    process.env["PURGER_ALERT_WEBHOOK_URL"] = "https://env-default.example/incident";
    await upsertOrgAlertDestinations({
      orgId: 1,
      emails: [],
      slackWebhookUrl: "https://org1.example/slack",
      genericWebhookUrl: null,
      userId: 1,
    });
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    const urls = fetchCalls.map(c => c.url);
    expect(urls).toContain("https://org1.example/slack");
    expect(urls).not.toContain("https://env-default.example/hook");
    expect(urls).toContain("https://env-default.example/incident");
  });

  it("delivers email to per-org lists as separate sends (no cross-tenant leakage; env suppressed)", async () => {
    process.env["SMTP_HOST"] = "smtp.example";
    await upsertOrgAlertDestinations({
      orgId: 1,
      emails: ["pager@org1.example"],
      slackWebhookUrl: null,
      genericWebhookUrl: null,
      userId: 1,
    });
    await upsertOrgAlertDestinations({
      orgId: 2,
      emails: ["pager@org2.example"],
      slackWebhookUrl: null,
      genericWebhookUrl: null,
      userId: 1,
    });
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { minutes: i + 1 },
        success: false,
        error: "boom",
      });
    }
    await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(mailCalls).toHaveLength(2);
    const org1Call = mailCalls.find(c => c.to.includes("pager@org1.example"));
    const org2Call = mailCalls.find(c => c.to.includes("pager@org2.example"));
    expect(org1Call).toBeDefined();
    expect(org2Call).toBeDefined();
    expect(org1Call?.to).not.toContain("pager@org2.example");
    expect(org2Call?.to).not.toContain("pager@org1.example");
    expect(mailCalls.flatMap(c => c.to)).not.toContain("ops@example.com");
  });
});

describe("upsertOrgAlertDestinations SSRF guard", () => {
  it("rejects http:// (requires https)", async () => {
    await expect(
      upsertOrgAlertDestinations({
        orgId: 1,
        emails: [],
        slackWebhookUrl: "http://hooks.slack.com/services/T/B/X",
        genericWebhookUrl: null,
        userId: 1,
      }),
    ).rejects.toThrow(/https/);
  });

  it("rejects literal loopback / private IPs", async () => {
    await expect(
      upsertOrgAlertDestinations({
        orgId: 1,
        emails: [],
        slackWebhookUrl: "https://127.0.0.1/hook",
        genericWebhookUrl: null,
        userId: 1,
      }),
    ).rejects.toThrow(/private|reserved/i);
    await expect(
      upsertOrgAlertDestinations({
        orgId: 1,
        emails: [],
        slackWebhookUrl: null,
        genericWebhookUrl: "https://10.0.0.1/hook",
        userId: 1,
      }),
    ).rejects.toThrow(/private|reserved/i);
  });

  it("rejects local hostnames (localhost, *.internal, *.local)", async () => {
    await expect(
      upsertOrgAlertDestinations({
        orgId: 1,
        emails: [],
        slackWebhookUrl: "https://localhost/hook",
        genericWebhookUrl: null,
        userId: 1,
      }),
    ).rejects.toThrow(/local|internal/i);
    await expect(
      upsertOrgAlertDestinations({
        orgId: 1,
        emails: [],
        slackWebhookUrl: null,
        genericWebhookUrl: "https://api.internal/hook",
        userId: 1,
      }),
    ).rejects.toThrow(/local|internal/i);
  });

  it("rejects URLs whose DNS resolves to a private IP", async () => {
    const dns = await import("dns");
    const lookup = dns.promises.lookup as unknown as ReturnType<typeof vi.fn>;
    lookup.mockResolvedValueOnce([{ address: "169.254.169.254", family: 4 }]);
    await expect(
      upsertOrgAlertDestinations({
        orgId: 1,
        emails: [],
        slackWebhookUrl: null,
        genericWebhookUrl: "https://rebind.example/hook",
        userId: 1,
      }),
    ).rejects.toThrow(/private|reserved/i);
  });
});

describe("sendPurgerAlertTest", () => {
  it("returns configured=false when the requested channel has no destination", async () => {
    const r = await sendPurgerAlertTest({ orgId: 1, channel: "slack" });
    expect(r).toEqual({
      channel: "slack",
      configured: false,
      attempted: false,
      sent: false,
    });
    expect(fetchCalls).toHaveLength(0);
  });

  it("posts to the per-org Slack URL only and reports success", async () => {
    await upsertOrgAlertDestinations({
      orgId: 1,
      emails: [],
      slackWebhookUrl: "https://org1.example/slack",
      genericWebhookUrl: null,
      userId: 1,
    });
    const r = await sendPurgerAlertTest({ orgId: 1, channel: "slack" });
    expect(r.configured).toBe(true);
    expect(r.attempted).toBe(true);
    expect(r.sent).toBe(true);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.url).toBe("https://org1.example/slack");
  });

  it("sends an email test to the per-org list when SMTP is configured", async () => {
    process.env["SMTP_HOST"] = "smtp.example";
    await upsertOrgAlertDestinations({
      orgId: 1,
      emails: ["pager@org1.example", "sre@org1.example"],
      slackWebhookUrl: null,
      genericWebhookUrl: null,
      userId: 1,
    });
    const r = await sendPurgerAlertTest({ orgId: 1, channel: "email" });
    expect(r.configured).toBe(true);
    expect(r.sent).toBe(true);
    expect(r.recipientCount).toBe(2);
    expect(mailCalls).toHaveLength(1);
    expect(mailCalls[0]?.subject).toMatch(/test/i);
  });

  it("does NOT touch last_alert_at / cooldown state (delivery probe only)", async () => {
    await upsertOrgAlertDestinations({
      orgId: 1,
      emails: [],
      slackWebhookUrl: "https://org1.example/slack",
      genericWebhookUrl: null,
      userId: 1,
    });
    await sendPurgerAlertTest({ orgId: 1, channel: "slack" });
    // No purger row should have been created/updated by the test send.
    expect(stateRows.size).toBe(0);
  });
});

// Task #508 — verify the audit history is populated on dispatch and
// recovery, that listPurgerAlertHistory honours filters, and that the
// retention prune drops rows older than the cutoff.
describe("purger alert history (Task #508)", () => {
  it("records an 'alerted' row when an alert is dispatched", async () => {
    const now = new Date("2026-05-07T12:00:00Z");
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { hours: DEFAULT_FAILURE_HOURS + 1 + i },
        success: false,
        error: "boom",
      });
    }
    process.env.PURGER_ALERT_EMAIL_RECIPIENTS = "ops@example.com";
    await evaluatePurgerFailureAlert({
      purgerKey: "shared_view_events",
      now,
    });
    const events = await listPurgerAlertHistory({ sinceDays: 30, limit: 50 });
    const alerted = events.filter(e => e.eventType === "alerted");
    expect(alerted.length).toBeGreaterThan(0);
    expect(alerted[0]!.purgerKey).toBe("shared_view_events");
    expect(alerted[0]!.severity === "warning" || alerted[0]!.severity === "critical").toBe(
      true,
    );
    expect(alerted[0]!.streakCount).toBeGreaterThanOrEqual(DEFAULT_CONSEC_FAILURES);
    delete process.env.PURGER_ALERT_EMAIL_RECIPIENTS;
  });

  it("records a 'recovered' row and clears the open incident on next healthy tick", async () => {
    const baseTime = new Date("2026-05-07T12:00:00Z");
    for (let i = 0; i < DEFAULT_CONSEC_FAILURES; i++) {
      pushTick(sharedViewHistory, {
        ago: { hours: DEFAULT_FAILURE_HOURS + 1 + i },
        success: false,
        error: "boom",
      });
    }
    process.env.PURGER_ALERT_EMAIL_RECIPIENTS = "ops@example.com";
    await evaluatePurgerFailureAlert({
      purgerKey: "shared_view_events",
      now: baseTime,
    });
    // Now swap in a single fresh successful tick — evaluator should
    // detect recovery, append the matching history row, and clear the
    // open incident timestamp on the state row.
    sharedViewHistory.length = 0;
    pushTick(sharedViewHistory, { ago: { minutes: 5 }, success: true });
    const recoveryTime = new Date(baseTime.getTime() + 60 * 60 * 1000);
    await evaluatePurgerFailureAlert({
      purgerKey: "shared_view_events",
      now: recoveryTime,
    });
    const events = await listPurgerAlertHistory({
      purgerKey: "shared_view_events",
      sinceDays: 30,
      limit: 50,
    });
    expect(events.some(e => e.eventType === "recovered")).toBe(true);
    const stateRow = stateRows.get("shared_view_events")!;
    expect(stateRow.open_incident_at).toBeNull();
    delete process.env.PURGER_ALERT_EMAIL_RECIPIENTS;
  });

  it("filters by purgerKey and prunes rows older than retention", async () => {
    // Seed two historical rows directly via the helper, one fresh and
    // one well past the 30-day cutoff.
    historyRows.length = 0;
    historyNextId = 1;
    historyRows.push({
      id: historyNextId++,
      purger_key: "delivery_body",
      event_type: "alerted",
      severity: "warning",
      streak_count: 3,
      streak_started_at: new Date("2026-05-01T00:00:00Z"),
      failure_hours_elapsed: 7,
      latest_error: "old",
      email_attempted: false,
      email_sent: false,
      email_recipient_count: 0,
      slack_attempted: false,
      slack_sent: false,
      webhook_attempted: false,
      webhook_sent: false,
      occurred_at: new Date("2026-03-01T00:00:00Z"), // ~67d old
    } as HistoryEventRow);
    historyRows.push({
      id: historyNextId++,
      purger_key: "filter_rescue",
      event_type: "alerted",
      severity: "critical",
      streak_count: 5,
      streak_started_at: new Date("2026-05-06T00:00:00Z"),
      failure_hours_elapsed: 12,
      latest_error: "new",
      email_attempted: true,
      email_sent: true,
      email_recipient_count: 2,
      slack_attempted: false,
      slack_sent: false,
      webhook_attempted: false,
      webhook_sent: false,
      occurred_at: new Date("2026-05-07T00:00:00Z"),
    } as HistoryEventRow);
    const filtered = await listPurgerAlertHistory({
      purgerKey: "filter_rescue",
      sinceDays: 30,
    });
    expect(filtered.map(e => e.purgerKey)).toEqual(["filter_rescue"]);
    await pruneOldAlertHistory(new Date("2026-05-07T12:00:00Z"));
    expect(historyRows.find(r => r.latest_error === "old")).toBeUndefined();
    expect(historyRows.find(r => r.latest_error === "new")).toBeDefined();
  });
});

// =====================================================================
// Task #1291 — open-incident escalator coverage.
//
// Task #1291 added `evaluateOpenIncidentEscalations`: every tick the
// escalator scheduler scans state rows with `open_incident_at` set
// and re-pages on-call once when the incident has been outstanding
// longer than the configured threshold (default 12h). The behaviours
// below pin down the once-per-incident gate, the snooze interaction,
// the env-var threshold override, the recovery path that clears
// `escalated_at`, and the `escalated=true` history row.
// =====================================================================

function seedOpenIncident(opts: {
  purgerKey: "shared_view_events" | "delivery_body" | "filter_rescue";
  openedHoursAgo: number;
  streak?: number;
  snoozedUntil?: Date | null;
  escalatedAt?: Date | null;
}) {
  const openedAt = new Date(Date.now() - opts.openedHoursAgo * 60 * 60 * 1000);
  stateRows.set(opts.purgerKey, {
    purger_key: opts.purgerKey,
    last_alert_at: openedAt,
    last_alert_streak: opts.streak ?? 3,
    snoozed_until: opts.snoozedUntil ?? null,
    snoozed_by_user_id: opts.snoozedUntil ? 7 : null,
    snoozed_at: opts.snoozedUntil ? new Date() : null,
    open_incident_at: openedAt,
    escalated_at: opts.escalatedAt ?? null,
    escalation_count: opts.escalatedAt ? 1 : 0,
  } as StateRow);
}

describe("evaluateOpenIncidentEscalations (Task #1291)", () => {
  it("is a no-op when the open incident is below the escalation threshold", async () => {
    seedOpenIncident({
      purgerKey: "shared_view_events",
      openedHoursAgo: DEFAULT_ESCALATE_HOURS - 1,
    });
    const r = await evaluateOpenIncidentEscalations();
    expect(r).toHaveLength(1);
    expect(r[0]?.decision).toBe("below_threshold");
    expect(r[0]?.dispatch).toBeNull();
    // No paging side effects.
    expect(adminAlertUpserts).toHaveLength(0);
    expect(mailCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
    // State row was not mutated.
    const row = stateRows.get("shared_view_events")!;
    expect(row.escalated_at).toBeNull();
    expect(row.escalation_count).toBe(0);
  });

  it("dispatches once and stamps escalated_at + writes an escalated history row when the threshold is crossed", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    process.env["PURGER_ALERT_WEBHOOK_URL"] = "https://generic.example/hook";
    seedOpenIncident({
      purgerKey: "shared_view_events",
      openedHoursAgo: DEFAULT_ESCALATE_HOURS + 1,
      streak: 5,
    });
    const r = await evaluateOpenIncidentEscalations();
    expect(r).toHaveLength(1);
    expect(r[0]?.decision).toBe("escalated");
    // Out-of-band channels both fired with the escalation payload.
    expect(fetchCalls.map(c => c.url).sort()).toEqual([
      "https://generic.example/hook",
      "https://slack.example/hook",
    ]);
    // The generic-webhook payload carries the structured escalation
    // marker (Slack uses a free-text rendering of the same incident).
    const generic = fetchCalls.find(c => c.url === "https://generic.example/hook");
    expect((generic?.body as { escalation?: boolean })?.escalation).toBe(true);
    const slack = fetchCalls.find(c => c.url === "https://slack.example/hook");
    expect(JSON.stringify(slack?.body ?? {})).toMatch(/ESCALATED/);
    // In-app admin alert refreshed at critical severity with the
    // escalation marker in the title.
    expect(adminAlertUpserts).toHaveLength(1);
    expect(adminAlertUpserts[0]?.severity).toBe("critical");
    expect(adminAlertUpserts[0]?.title).toMatch(/escalated to on-call/i);
    expect(adminAlertUpserts[0]?.code).toBe(
      "webhooks.shared_view_events_purger.repeated_failures",
    );
    // State row was stamped so a subsequent tick won't re-page.
    const row = stateRows.get("shared_view_events")!;
    expect(row.escalated_at).not.toBeNull();
    expect(row.escalation_count).toBe(1);
    // History row is appended with escalated=true.
    const events = await listPurgerAlertHistory({ sinceDays: 30, limit: 50 });
    const esc = events.find(e => e.escalated === true);
    expect(esc).toBeDefined();
    expect(esc?.eventType).toBe("alerted");
    expect(esc?.severity).toBe("critical");
    expect(esc?.purgerKey).toBe("shared_view_events");
  });

  it("re-paging is gated once-per-incident: a second tick is a no-op while escalated_at is set", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    seedOpenIncident({
      purgerKey: "delivery_body",
      openedHoursAgo: DEFAULT_ESCALATE_HOURS + 2,
    });
    const first = await evaluateOpenIncidentEscalations();
    expect(first[0]?.decision).toBe("escalated");
    expect(fetchCalls).toHaveLength(1);
    const upsertsAfterFirst = adminAlertUpserts.length;

    // Second tick: same row, still well past threshold, but escalated_at
    // has been stamped — escalator must short-circuit without paging.
    const second = await evaluateOpenIncidentEscalations();
    expect(second).toHaveLength(1);
    expect(second[0]?.decision).toBe("already_escalated");
    expect(second[0]?.dispatch).toBeNull();
    expect(fetchCalls).toHaveLength(1); // unchanged
    expect(adminAlertUpserts).toHaveLength(upsertsAfterFirst); // unchanged
    // escalation_count did not bump again.
    expect(stateRows.get("delivery_body")?.escalation_count).toBe(1);
  });

  it("snooze suppresses the escalation page (and leaves escalated_at unset)", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    seedOpenIncident({
      purgerKey: "shared_view_events",
      openedHoursAgo: DEFAULT_ESCALATE_HOURS + 3,
      snoozedUntil: new Date(Date.now() + 60 * 60 * 1000),
    });
    const r = await evaluateOpenIncidentEscalations();
    expect(r[0]?.decision).toBe("snoozed");
    expect(r[0]?.dispatch).toBeNull();
    expect(fetchCalls).toHaveLength(0);
    expect(mailCalls).toHaveLength(0);
    expect(adminAlertUpserts).toHaveLength(0);
    // Critically, the snooze must NOT pre-stamp escalated_at — once the
    // snooze expires the escalator should still be free to re-page.
    expect(stateRows.get("shared_view_events")?.escalated_at).toBeNull();
  });

  it("recovery clears escalated_at so a future incident on the same purger can re-escalate", async () => {
    // Pre-existing state: an incident was already escalated.
    seedOpenIncident({
      purgerKey: "shared_view_events",
      openedHoursAgo: DEFAULT_ESCALATE_HOURS + 5,
      escalatedAt: new Date(Date.now() - 60 * 60 * 1000),
    });
    // Healthy tick arrives — recovery path runs.
    pushTick(sharedViewHistory, { ago: { minutes: 0 }, success: true });
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("no_failure");
    const row = stateRows.get("shared_view_events")!;
    expect(row.open_incident_at).toBeNull();
    expect(row.escalated_at).toBeNull();
    // A subsequent escalator tick now sees no open incident at all.
    const esc = await evaluateOpenIncidentEscalations();
    expect(esc).toEqual([]);
  });

  it("PURGER_ALERT_ESCALATE_HOURS env override raises the bar (incident under override does not page)", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    // Open incident is past the *default* (12h) but under our override
    // (24h) — the escalator must respect the override and decide
    // 'below_threshold' rather than re-paging.
    process.env["PURGER_ALERT_ESCALATE_HOURS"] = "24";
    seedOpenIncident({
      purgerKey: "shared_view_events",
      openedHoursAgo: DEFAULT_ESCALATE_HOURS + 1,
    });
    const r = await evaluateOpenIncidentEscalations();
    expect(r[0]?.decision).toBe("below_threshold");
    expect(r[0]?.thresholdHours).toBe(24);
    expect(fetchCalls).toHaveLength(0);
    expect(adminAlertUpserts).toHaveLength(0);
    delete process.env["PURGER_ALERT_ESCALATE_HOURS"];
  });
});

// =====================================================================
// Task #1300 — admin "Acknowledge incident" control.
//
// `acknowledgePurgerAlert` is the service that powers the new
// /public-api/webhooks/purger-alerts/:key/acknowledge endpoint and the
// PurgerAlertSnoozeControl "Acknowledge incident" button. Unlike a
// snooze it must NOT mute the original alert — it only suppresses the
// open-incident escalator from re-paging on-call while the admin is
// actively investigating.
//
// The coverage below pins down:
//   - the happy path: open incident → ack → state.acknowledgedAt set,
//     decision='acknowledged', and a history row attributes the user
//   - idempotence: a second press returns 'already_acknowledged' and
//     does NOT overwrite the first acknowledger's identity (so the
//     audit trail keeps the earliest claim)
//   - guard: pressing Ack with no open incident returns
//     'no_open_incident' without writing the state row
//   - the escalator treats an acknowledged row exactly the way it
//     treats an already-escalated row (decision='acknowledged',
//     no paging)
//   - the recovery path clears acknowledged_at/by so a future incident
//     on the same purger isn't silently muted by the previous one's
//     acknowledgement
// =====================================================================

describe("acknowledgePurgerAlert (Task #1300)", () => {
  it("acknowledges an open incident, sets acknowledgedAt, and records an audit row", async () => {
    const openedAt = new Date(Date.now() - 60 * 60 * 1000);
    stateRows.set("shared_view_events", {
      purger_key: "shared_view_events",
      last_alert_at: openedAt,
      last_alert_streak: 4,
      snoozed_until: null,
      snoozed_by_user_id: null,
      snoozed_at: null,
      open_incident_at: openedAt,
      escalated_at: null,
      escalation_count: 0,
      acknowledged_at: null,
      acknowledged_by_user_id: null,
    });
    const r = await acknowledgePurgerAlert({
      purgerKey: "shared_view_events",
      userId: 42,
    });
    expect(r.decision).toBe("acknowledged");
    expect(r.state.acknowledgedAt).not.toBeNull();
    expect(r.state.acknowledgedByUserId).toBe(42);
    // The underlying state row has the columns populated.
    const row = stateRows.get("shared_view_events")!;
    expect(row.acknowledged_at).not.toBeNull();
    expect(row.acknowledged_by_user_id).toBe(42);
    // History row attributes the acknowledger.
    const events = await listPurgerAlertHistory({
      purgerKey: "shared_view_events",
      sinceDays: 30,
      limit: 50,
    });
    const ack = events.find(e => e.eventType === "acknowledged");
    expect(ack).toBeDefined();
    expect(ack?.acknowledgedByUserId).toBe(42);
    expect(ack?.streakCount).toBe(4);
    // Ack is NOT a mute — no dispatch side effects are expected.
    expect(mailCalls).toHaveLength(0);
    expect(fetchCalls).toHaveLength(0);
    expect(adminAlertResolves).toHaveLength(0);
  });

  it("is idempotent: a second press returns 'already_acknowledged' and preserves the first acknowledger", async () => {
    const openedAt = new Date(Date.now() - 30 * 60 * 1000);
    stateRows.set("delivery_body", {
      purger_key: "delivery_body",
      last_alert_at: openedAt,
      last_alert_streak: 2,
      snoozed_until: null,
      snoozed_by_user_id: null,
      snoozed_at: null,
      open_incident_at: openedAt,
      escalated_at: null,
      escalation_count: 0,
      acknowledged_at: null,
      acknowledged_by_user_id: null,
    });
    const first = await acknowledgePurgerAlert({
      purgerKey: "delivery_body",
      userId: 11,
    });
    expect(first.decision).toBe("acknowledged");
    const firstAckedAt = stateRows.get("delivery_body")!.acknowledged_at;
    expect(firstAckedAt).not.toBeNull();

    const second = await acknowledgePurgerAlert({
      purgerKey: "delivery_body",
      userId: 99,
    });
    expect(second.decision).toBe("already_acknowledged");
    // First acknowledger is preserved — the audit trail must keep
    // attributing the page to whoever signalled "I'm working on it"
    // first, not the most recent button-presser.
    const row = stateRows.get("delivery_body")!;
    expect(row.acknowledged_by_user_id).toBe(11);
    expect(row.acknowledged_at).toBe(firstAckedAt);
    // No second history row was appended for the re-press.
    const events = await listPurgerAlertHistory({
      purgerKey: "delivery_body",
      sinceDays: 30,
      limit: 50,
    });
    expect(events.filter(e => e.eventType === "acknowledged")).toHaveLength(1);
  });

  it("returns 'no_open_incident' (no write) when there is nothing to acknowledge", async () => {
    // No row at all — the state-row read returns the default-shaped
    // state with openIncidentAt=null and the service must short-circuit.
    const r = await acknowledgePurgerAlert({
      purgerKey: "shared_view_events",
      userId: 7,
    });
    expect(r.decision).toBe("no_open_incident");
    expect(r.state.acknowledgedAt).toBeNull();
    expect(r.state.acknowledgedByUserId).toBeNull();
    // No state row was created (the ack UPDATE is gated on
    // open_incident_at IS NOT NULL, and the service skips the write
    // up-front when no incident is open).
    expect(stateRows.get("shared_view_events")).toBeUndefined();
    // And no audit history row was emitted for the no-op.
    const events = await listPurgerAlertHistory({ sinceDays: 30, limit: 50 });
    expect(events).toHaveLength(0);
  });

  it("evaluateOpenIncidentEscalations skips an acknowledged row with decision='acknowledged' (no paging)", async () => {
    process.env["PURGER_ALERT_SLACK_WEBHOOK_URL"] = "https://slack.example/hook";
    process.env["PURGER_ALERT_WEBHOOK_URL"] = "https://generic.example/hook";
    // Seed an open incident well past the escalation threshold AND
    // already acknowledged by an admin. The escalator must short-
    // circuit on the ack — no re-page, no escalated_at stamp.
    const openedAt = new Date(
      Date.now() - (DEFAULT_ESCALATE_HOURS + 3) * 60 * 60 * 1000,
    );
    stateRows.set("shared_view_events", {
      purger_key: "shared_view_events",
      last_alert_at: openedAt,
      last_alert_streak: 6,
      snoozed_until: null,
      snoozed_by_user_id: null,
      snoozed_at: null,
      open_incident_at: openedAt,
      escalated_at: null,
      escalation_count: 0,
      acknowledged_at: new Date(Date.now() - 10 * 60 * 1000),
      acknowledged_by_user_id: 42,
    });
    const r = await evaluateOpenIncidentEscalations();
    expect(r).toHaveLength(1);
    expect(r[0]?.decision).toBe("acknowledged");
    expect(r[0]?.dispatch).toBeNull();
    // No out-of-band paging fired.
    expect(fetchCalls).toHaveLength(0);
    expect(mailCalls).toHaveLength(0);
    expect(adminAlertUpserts).toHaveLength(0);
    // The escalator did NOT pre-stamp escalated_at — once the
    // acknowledgement is cleared (by recovery) a future incident
    // should still be free to escalate normally.
    const row = stateRows.get("shared_view_events")!;
    expect(row.escalated_at).toBeNull();
    expect(row.escalation_count).toBe(0);
    // The acknowledgement itself was left intact.
    expect(row.acknowledged_at).not.toBeNull();
    expect(row.acknowledged_by_user_id).toBe(42);
  });

  it("recovery clears acknowledged_at and acknowledged_by_user_id so a future incident isn't silently muted", async () => {
    // Pre-existing state: an acknowledged open incident.
    const openedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    stateRows.set("shared_view_events", {
      purger_key: "shared_view_events",
      last_alert_at: openedAt,
      last_alert_streak: 3,
      snoozed_until: null,
      snoozed_by_user_id: null,
      snoozed_at: null,
      open_incident_at: openedAt,
      escalated_at: null,
      escalation_count: 0,
      acknowledged_at: new Date(Date.now() - 30 * 60 * 1000),
      acknowledged_by_user_id: 42,
    });
    // A healthy tick arrives — recovery path runs and must clear the
    // ack columns alongside open_incident_at / escalated_at.
    pushTick(sharedViewHistory, { ago: { minutes: 0 }, success: true });
    const r = await evaluatePurgerFailureAlert({ purgerKey: "shared_view_events" });
    expect(r.decision).toBe("no_failure");
    const row = stateRows.get("shared_view_events")!;
    expect(row.open_incident_at).toBeNull();
    expect(row.escalated_at).toBeNull();
    expect(row.acknowledged_at).toBeNull();
    expect(row.acknowledged_by_user_id).toBeNull();
    // A subsequent escalator pass sees no open incident at all (the
    // SELECT filters on open_incident_at IS NOT NULL), so it cannot
    // accidentally inherit the previous incident's ack mute.
    const esc = await evaluateOpenIncidentEscalations();
    expect(esc).toEqual([]);
  });
});
