import { describe, it, expect, beforeEach, vi } from "vitest";

// Task #1290 — direct coverage for the per-subscription delivery-failure
// alerter shipped under Task #507. The evaluator was added without
// dedicated tests, so the cooldown / snooze / threshold-crossing /
// channel-fanout logic could regress silently and mute on-call paging.
//
// Strategy mirrors the Task #500 purger-alert unit suite
// (`webhook-purger-failure-alerts.test.ts`):
//   - mock `@workspace/db` with an in-memory store keyed on the SQL text
//     so we can feed the evaluator any streak shape we want
//   - mock the `./purger-failure-alerts` neighbour (whose helpers the
//     delivery alerter delegates to for channel snapshot + dispatch) so
//     we can assert on the dispatch payload directly without going
//     through email / Slack / fetch plumbing
//   - exercise the four exported decision branches
//     (no_failure / below_threshold / snoozed / cooldown / alerted),
//     the snooze + unsnooze writes, and the bulk-state hydrator used
//     by the WebhookSubscriptions page
//
// The evaluator must NEVER throw out of the delivery loop's wrapper,
// but happy-path correctness is what these tests pin: the loop's
// try/catch only protects against bugs, it doesn't excuse them.

type DeliveryRow = {
  id: number;
  subscription_id: number;
  status: "delivered" | "failed" | "retry" | "cancelled";
  last_error: string | null;
  response_code: number | null;
  observed_at: Date;
};
const deliveryRows: DeliveryRow[] = [];

type StateRow = {
  subscription_id: number;
  last_alert_at: Date | null;
  last_alert_streak: number;
  snoozed_until: Date | null;
  snoozed_by_user_id: number | null;
  snoozed_at: Date | null;
};
const stateRows = new Map<number, StateRow>();

let nextDeliveryId = 1;

function flatten(q: unknown, text: string[], params: unknown[]): void {
  if (q === null || q === undefined) {
    text.push("?");
    params.push(q);
    return;
  }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?");
    params.push(q);
    return;
  }
  if (Array.isArray(q)) {
    for (const c of q) flatten(c, text, params);
    return;
  }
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
  text.push("?");
  params.push(q);
}
function compile(q: unknown): { text: string; params: unknown[] } {
  const t: string[] = [];
  const p: unknown[] = [];
  flatten(q, t, p);
  return {
    text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(),
    params: p,
  };
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: unknown) => {
      const { text, params } = compile(q);

      if (
        text.startsWith("create table") ||
        text.startsWith("alter table") ||
        text.startsWith("create index")
      ) {
        return { rows: [] };
      }

      // Streak read: SELECT ... FROM webhook_deliveries WHERE
      // subscription_id = ? AND status IN (...) ORDER BY id DESC LIMIT ?
      if (
        text.includes("from webhook_deliveries") &&
        text.startsWith("select")
      ) {
        const numericParams = params.filter(
          (v): v is number => typeof v === "number",
        );
        const subId = numericParams[0]!;
        const limit = numericParams[numericParams.length - 1] ?? 200;
        const rows = deliveryRows
          .filter(r => r.subscription_id === subId)
          .sort((a, b) => b.id - a.id)
          .slice(0, limit)
          .map(r => ({
            id: r.id,
            status: r.status,
            last_error: r.last_error,
            response_code: r.response_code,
            observed_at: r.observed_at,
          }));
        return { rows };
      }

      // SELECT from webhook_subscription_alert_state. Two callers:
      //   - getDeliveryFailureAlertState  → WHERE subscription_id = ?
      //   - listDeliveryFailureAlertStatesForOrg → joins
      //     webhook_subscriptions and uses ANY(?::bigint[])
      if (
        text.includes("from webhook_subscription_alert_state") &&
        text.startsWith("select")
      ) {
        // Bulk hydrator path joins webhook_subscriptions and binds
        // ANY(${ids}::bigint[]) — drizzle flattens that array into
        // individual numeric binds, so we identify the bulk path by
        // the JOIN keyword rather than by sniffing for a literal
        // array param.
        const isBulk = text.includes("join webhook_subscriptions");
        const numericParams = params.filter(
          (v): v is number => typeof v === "number",
        );
        if (isBulk) {
          // First numeric bind is org_id; the rest are the requested
          // subscription ids (the array spread).
          const ids = new Set(numericParams.slice(1).map(Number));
          const rows = [...stateRows.values()]
            .filter(r => ids.has(r.subscription_id))
            .map(r => ({
              subscription_id: r.subscription_id,
              last_alert_at: r.last_alert_at,
              last_alert_streak: r.last_alert_streak,
              snoozed_until: r.snoozed_until,
              snoozed_by_user_id: r.snoozed_by_user_id,
              snoozed_at: r.snoozed_at,
            }));
          return { rows };
        }
        const subId = Number(numericParams[0]);
        const row = stateRows.get(subId);
        return { rows: row ? [row] : [] };
      }

      // INSERT ... ON CONFLICT for webhook_subscription_alert_state.
      // Three call sites:
      //   - snoozeDeliveryFailureAlert        (sets snoozed_*)
      //   - unsnoozeDeliveryFailureAlert      (clears snoozed_*)
      //   - evaluateDeliveryFailureAlert      (records last_alert_*)
      if (text.includes("insert into webhook_subscription_alert_state")) {
        const numericParams = params.filter(
          (v): v is number => typeof v === "number",
        );
        const stringParams = params.filter(
          (v): v is string => typeof v === "string",
        );
        const subId = numericParams[0]!;
        const existing: StateRow = stateRows.get(subId) ?? {
          subscription_id: subId,
          last_alert_at: null,
          last_alert_streak: 0,
          snoozed_until: null,
          snoozed_by_user_id: null,
          snoozed_at: null,
        };
        const isLastAlertWrite = text.includes(
          "last_alert_at      = excluded.last_alert_at",
        ) || text.includes("last_alert_at = excluded.last_alert_at");
        const isUnsnoozeWrite =
          text.includes("snoozed_until      = null") ||
          text.includes("snoozed_until = null");
        const isSnoozeWrite =
          !isUnsnoozeWrite &&
          (text.includes("snoozed_until      = excluded.snoozed_until") ||
            text.includes("snoozed_until = excluded.snoozed_until"));

        if (isUnsnoozeWrite) {
          existing.snoozed_until = null;
          existing.snoozed_by_user_id = null;
          existing.snoozed_at = null;
        } else if (isSnoozeWrite) {
          // bind order: subId, untilIso, userId
          const untilIso = stringParams[0];
          existing.snoozed_until = untilIso ? new Date(untilIso) : null;
          existing.snoozed_by_user_id = numericParams[1] ?? null;
          existing.snoozed_at = new Date();
        } else if (isLastAlertWrite) {
          // bind order: subId, nowIso, streakCount
          const nowIso = stringParams[0];
          existing.last_alert_at = nowIso ? new Date(nowIso) : new Date();
          existing.last_alert_streak = numericParams[1] ?? 0;
        }
        stateRows.set(subId, existing);
        return { rows: [] };
      }

      return { rows: [] };
    }),
  },
}));

// The evaluator delegates channel routing to the purger-alerts module.
// Keep the spies hoisted so tests can assert "alerted" really did call
// dispatchAlertToOrg with the rendered payload. `vi.hoisted` is needed
// because `vi.mock` factories run before module-level `const`s.
const { dispatchSpy, channelSnapshotSpy } = vi.hoisted(() => ({
  dispatchSpy: vi.fn(async (_opts: unknown) => ({
    email: { attempted: true, sent: true, recipientCount: 1 },
    slack: { attempted: false, sent: false },
    webhook: { attempted: false, sent: false },
  })),
  channelSnapshotSpy: vi.fn(async (_orgId: number) => ({
    emailConfigured: true,
    slackConfigured: false,
    webhookConfigured: false,
  })),
}));

vi.mock("../services/public-api/purger-failure-alerts", () => ({
  dispatchAlertToOrg: dispatchSpy,
  snapshotOrgChannelConfig: channelSnapshotSpy,
}));

import {
  evaluateDeliveryFailureAlert,
  getDeliveryFailureAlertState,
  listDeliveryFailureAlertStatesForOrg,
  snoozeDeliveryFailureAlert,
  unsnoozeDeliveryFailureAlert,
} from "../services/public-api/delivery-failure-alerts";

const SUB_ID = 4242;
const ORG_ID = 99;
const SUB_URL = "https://partner.example/hook";

function pushDelivery(opts: {
  status: DeliveryRow["status"];
  ago: { hours?: number; minutes?: number };
  subscriptionId?: number;
  error?: string | null;
  code?: number | null;
}) {
  const ms =
    (opts.ago.hours ?? 0) * 60 * 60 * 1000 +
    (opts.ago.minutes ?? 0) * 60 * 1000;
  deliveryRows.push({
    id: nextDeliveryId++,
    subscription_id: opts.subscriptionId ?? SUB_ID,
    status: opts.status,
    last_error: opts.error ?? null,
    response_code: opts.code ?? null,
    observed_at: new Date(Date.now() - ms),
  });
}

beforeEach(() => {
  deliveryRows.length = 0;
  stateRows.clear();
  nextDeliveryId = 1;
  dispatchSpy.mockClear();
  channelSnapshotSpy.mockClear();
  delete process.env["WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES"];
  delete process.env["WEBHOOK_DELIVERY_ALERT_FAILURE_HOURS"];
  delete process.env["WEBHOOK_DELIVERY_ALERT_COOLDOWN_HOURS"];
});

describe("evaluateDeliveryFailureAlert — decision branches", () => {
  it("returns 'no_failure' when the latest delivery succeeded and writes nothing", async () => {
    pushDelivery({ status: "delivered", ago: { minutes: 1 } });
    const r = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(r.decision).toBe("no_failure");
    expect(r.streak.count).toBe(0);
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(stateRows.get(SUB_ID)).toBeUndefined();
  });

  it("returns 'below_threshold' for short, recent failure runs", async () => {
    // Default thresholds: 5 consecutive failures or 1h. Two recent
    // failures cross neither bar.
    pushDelivery({ status: "failed", ago: { minutes: 10 }, error: "boom" });
    pushDelivery({ status: "failed", ago: { minutes: 5 }, error: "boom" });
    const r = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(r.decision).toBe("below_threshold");
    expect(r.streak.count).toBe(2);
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(stateRows.get(SUB_ID)).toBeUndefined();
  });

  it("alerts after N consecutive failures, dispatches on every configured channel, and updates the state row", async () => {
    // Seed 5 consecutive failures (all within the last hour so the
    // hours-of-failure threshold is irrelevant — we want the consec
    // bar specifically). Push oldest first; the evaluator walks
    // newest-first and counts the trailing run.
    for (let i = 5; i >= 1; i--) {
      pushDelivery({
        status: i === 1 ? "failed" : "retry",
        ago: { minutes: i * 5 },
        error: i === 1 ? "503 Service Unavailable" : "timeout",
        code: i === 1 ? 503 : null,
      });
    }
    const r = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(r.decision).toBe("alerted");
    expect(r.streak.count).toBe(5);
    expect(r.streak.latestError).toBe("503 Service Unavailable");
    expect(r.streak.latestStatusCode).toBe(503);

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    const call = dispatchSpy.mock.calls[0]![0] as {
      orgId: number;
      subject: string;
      text: string;
      slackText: string;
      payload: Record<string, unknown>;
    };
    expect(call.orgId).toBe(ORG_ID);
    expect(call.subject).toContain(SUB_URL);
    expect(call.subject).toContain("5 consecutive failed deliveries");
    expect(call.text).toContain("503 Service Unavailable");
    expect(call.payload["kind"]).toBe("webhook_delivery_failure");
    expect(call.payload["subscriptionId"]).toBe(SUB_ID);
    expect(call.payload["streakCount"]).toBe(5);

    const row = stateRows.get(SUB_ID);
    expect(row).toBeTruthy();
    expect(row!.last_alert_at).toBeInstanceOf(Date);
    expect(row!.last_alert_streak).toBe(5);
  });

  it("alerts when the failure window crosses the hours threshold even with fewer attempts", async () => {
    // Only 2 failed attempts but spanning 90 minutes — crosses the
    // 1h hours-of-failure default while staying below the 5-consec bar.
    pushDelivery({ status: "failed", ago: { minutes: 90 }, error: "old boom" });
    pushDelivery({ status: "failed", ago: { minutes: 1 }, error: "new boom" });
    const r = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(r.decision).toBe("alerted");
    expect(r.streak.count).toBe(2);
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    const subject = (dispatchSpy.mock.calls[0]![0] as { subject: string })
      .subject;
    expect(subject).toMatch(/failing for .*h/i);
  });

  it("returns 'cooldown' on a second call inside the cooldown window without re-dispatching", async () => {
    for (let i = 6; i >= 1; i--) {
      pushDelivery({ status: "failed", ago: { minutes: i }, error: "boom" });
    }
    const first = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(first.decision).toBe("alerted");
    expect(dispatchSpy).toHaveBeenCalledTimes(1);

    // Same evaluator immediately: cooldown gate must hold.
    const second = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(second.decision).toBe("cooldown");
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });

  it("returns 'snoozed' when an admin snooze is in effect and never dispatches", async () => {
    for (let i = 6; i >= 1; i--) {
      pushDelivery({ status: "failed", ago: { minutes: i }, error: "boom" });
    }
    await snoozeDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      hours: 4,
      userId: 17,
    });
    const r = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(r.decision).toBe("snoozed");
    expect(dispatchSpy).not.toHaveBeenCalled();
    // last_alert_at stays NULL — the snooze gate skips dispatch and
    // skips the cooldown bookkeeping in lockstep, so an unsnooze
    // doesn't immediately page on a stale cooldown record.
    expect(stateRows.get(SUB_ID)?.last_alert_at).toBeNull();
  });

  it("dispatches normally once the snooze window has passed", async () => {
    for (let i = 6; i >= 1; i--) {
      pushDelivery({ status: "failed", ago: { minutes: i }, error: "boom" });
    }
    // Force-write an expired snooze directly into the mock store.
    stateRows.set(SUB_ID, {
      subscription_id: SUB_ID,
      last_alert_at: null,
      last_alert_streak: 0,
      snoozed_until: new Date(Date.now() - 60 * 1000),
      snoozed_by_user_id: 1,
      snoozed_at: new Date(Date.now() - 60 * 60 * 1000),
    });
    const r = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(r.decision).toBe("alerted");
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });

  it("treats a 'delivered' row as a streak terminator — earlier failures don't count", async () => {
    // Oldest first: F F F D F. Newest is one failure, then a delivered
    // row that should stop the walk: streak is 1.
    pushDelivery({ status: "failed", ago: { hours: 5 }, error: "old" });
    pushDelivery({ status: "failed", ago: { hours: 4 }, error: "old" });
    pushDelivery({ status: "failed", ago: { hours: 3 }, error: "old" });
    pushDelivery({ status: "delivered", ago: { hours: 2 } });
    pushDelivery({ status: "failed", ago: { minutes: 1 }, error: "fresh" });
    const r = await evaluateDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      orgId: ORG_ID,
      subscriptionUrl: SUB_URL,
    });
    expect(r.streak.count).toBe(1);
    expect(r.decision).toBe("below_threshold");
  });
});

describe("snooze + unsnooze writes round-trip through getDeliveryFailureAlertState", () => {
  it("snoozeDeliveryFailureAlert writes snoozed_until / snoozed_by_user_id", async () => {
    await snoozeDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      hours: 2,
      userId: 7,
    });
    const state = await getDeliveryFailureAlertState(SUB_ID, ORG_ID);
    expect(state.snoozedUntil).not.toBeNull();
    expect(state.snoozedByUserId).toBe(7);
    expect(new Date(state.snoozedUntil!).getTime()).toBeGreaterThan(Date.now());
    // Channel hint propagates from the mocked snapshot.
    expect(state.emailConfigured).toBe(true);
    expect(state.slackConfigured).toBe(false);
    expect(state.webhookConfigured).toBe(false);
  });

  it("rejects a non-positive hours argument before touching the DB", async () => {
    await expect(
      snoozeDeliveryFailureAlert({ subscriptionId: SUB_ID, hours: 0, userId: 1 }),
    ).rejects.toThrow(/positive/);
    await expect(
      snoozeDeliveryFailureAlert({ subscriptionId: SUB_ID, hours: -1, userId: 1 }),
    ).rejects.toThrow(/positive/);
    expect(stateRows.get(SUB_ID)).toBeUndefined();
  });

  it("unsnoozeDeliveryFailureAlert clears snoozed_until / snoozed_by_user_id", async () => {
    await snoozeDeliveryFailureAlert({
      subscriptionId: SUB_ID,
      hours: 2,
      userId: 7,
    });
    await unsnoozeDeliveryFailureAlert({ subscriptionId: SUB_ID });
    const state = await getDeliveryFailureAlertState(SUB_ID, ORG_ID);
    expect(state.snoozedUntil).toBeNull();
    expect(state.snoozedByUserId).toBeNull();
    expect(state.snoozedAt).toBeNull();
  });
});

describe("listDeliveryFailureAlertStatesForOrg", () => {
  it("returns one entry per requested id, synthesizing NULL rows for ids that never alerted", async () => {
    await snoozeDeliveryFailureAlert({
      subscriptionId: 1001,
      hours: 1,
      userId: 5,
    });
    const states = await listDeliveryFailureAlertStatesForOrg(ORG_ID, [
      1001,
      1002,
    ]);
    expect(states.map(s => s.subscriptionId)).toEqual([1001, 1002]);
    const seeded = states.find(s => s.subscriptionId === 1001)!;
    const synthetic = states.find(s => s.subscriptionId === 1002)!;
    expect(seeded.snoozedUntil).not.toBeNull();
    expect(synthetic.snoozedUntil).toBeNull();
    expect(synthetic.lastAlertAt).toBeNull();
    expect(synthetic.lastAlertStreak).toBe(0);
    // Channel snapshot is hit exactly once — bulk hydrate must not
    // fan out one snapshot call per row.
    expect(channelSnapshotSpy).toHaveBeenCalledTimes(1);
  });

  it("returns [] when given an empty id list and never touches the channel snapshot", async () => {
    const states = await listDeliveryFailureAlertStatesForOrg(ORG_ID, []);
    expect(states).toEqual([]);
    expect(channelSnapshotSpy).not.toHaveBeenCalled();
  });
});
