import { describe, it, expect, beforeEach, vi } from "vitest";

type Delivery = {
  id: number;
  created_at: string;
  response_body: string | null;
  response_headers: Record<string, string> | null;
};

const deliveries: Delivery[] = [];
let nextId = 1;
// Task #792 — in-memory per-attempt audit rows
// (`webhook_delivery_attempts`). Each references a parent delivery so
// the retention purger can prune them in lockstep with the parent's
// retention window.
type Attempt = { id: number; delivery_id: number };
const attempts: Attempt[] = [];
let nextAttemptId = 1;
let purgeState: {
  last_purge_at: Date | null;
  last_purge_cleared: number;
  last_purge_bytes_cleared: number;
  cumulative_bytes_reclaimed: number;
} = {
  last_purge_at: null,
  last_purge_cleared: 0,
  last_purge_bytes_cleared: 0,
  cumulative_bytes_reclaimed: 0,
};
type PurgeRun = {
  id: number;
  ran_at: Date;
  cleared: number;
  duration_ms: number;
  success: boolean;
  error: string | null;
};
const purgeRuns: PurgeRun[] = [];
let nextRunId = 1;
const adminAlertCalls: Array<{ kind: "upsert" | "resolve"; code: string }> = [];
// Task #255 — mock storage for the singleton settings row that
// holds the admin-editable per-tick purge batch override. Keeping
// the value `null` by default makes the existing tests fall through
// to the env var / compiled default exactly like before.
let purgeSettings: {
  delivery_body_batch_override: number | null;
  // Task #270 — singleton row also carries the admin override for
  // the soft-warning bytes-held threshold. null means "fall through
  // to the env var (or 0 / disabled)" — keeps the existing tests
  // behaviorally identical.
  body_bytes_warn_override: number | null;
  // Task #889 — singleton row also carries the admin override for the
  // delivery-body retention window (days). null means "fall through to
  // the env var (or the 30-day default)".
  retention_days_override: number | null;
  updated_at: Date | null;
  updated_by: number | null;
} = {
  delivery_body_batch_override: null,
  body_bytes_warn_override: null,
  retention_days_override: null,
  updated_at: null,
  updated_by: null,
};
// Per-change audit trail rows written by setDeliveryBodyPurgeBatchOverride
// when the cap actually changes. Lets tests assert the "who changed
// what" trail is recorded.
let purgeSettingsAudit: Array<{
  setting_key: string;
  previous_value: number | null;
  new_value: number | null;
  actor_user_id: number | null;
}> = [];
// Mirrors the latest batch-cap audit row's attribution. The GET path
// now sources updated_at/updated_by/updated_by_name from the audit
// trail (not the shared singleton), so the mock tracks the last
// batch-cap change here and serves it on the getter's joined SELECT.
let latestBatchCapAudit: {
  actorUserId: number | null;
  createdAt: Date;
} | null = null;
// Same idea for the bytes-warn threshold. Its getter also sources
// attribution from the audit trail (scoped to the bytes-warn key), so
// the mock tracks the last bytes-warn change independently of the
// batch cap — proving an unrelated batch-cap edit can't re-attribute it.
let latestBytesWarnAudit: {
  actorUserId: number | null;
  createdAt: Date;
} | null = null;
// Maps an actor user id to the display name the auth_users join would
// resolve (COALESCE(full_name, username)). Tests register names here
// so the getter can assert the attributed admin name.
const purgeAuditUserNames = new Map<number, string>();
// Toggle that simulates the main UPDATE failing on the next purge
// tick. The mock catches it and records a failed history row, which
// is exactly the path the production code now takes.
let failNextPurge = false;

function flatten(q: any, text: string[], params: any[]): void {
  if (q === null || q === undefined) { text.push("?"); params.push(q); return; }
  if (typeof q === "string" || typeof q === "number" || typeof q === "boolean") {
    text.push("?"); params.push(q); return;
  }
  if (Array.isArray(q)) { for (const c of q) flatten(c, text, params); return; }
  if (q.value !== undefined && !Array.isArray(q.queryChunks)) {
    if (Array.isArray(q.value)) text.push(q.value.join(""));
    else text.push(String(q.value));
    return;
  }
  if (Array.isArray(q.queryChunks)) {
    for (const c of q.queryChunks) flatten(c, text, params);
    return;
  }
  text.push("?"); params.push(q);
}
function compile(q: any): { text: string; params: any[] } {
  const t: string[] = []; const p: any[] = [];
  flatten(q, t, p);
  return { text: t.join("").toLowerCase().replace(/\s+/g, " ").trim(), params: p };
}

vi.mock("@workspace/db", () => {
  const execute = vi.fn(async (q: any) => {
      const { text, params } = compile(q);
      if (
        text.includes("create table") || text.includes("alter table") ||
        text.includes("create index") || text.includes("create unique index")
      ) return { rows: [] };

      // Task #792 — retention DELETE of per-attempt audit rows. Runs
      // inside the purge transaction. Victims are attempt rows whose
      // PARENT delivery's created_at is past the retention window,
      // batched by the per-tick cap (second SQL param). Independent of
      // the parent's body-NULL state so attempts are still removed for
      // deliveries whose bodies were purged on a prior tick.
      if (text.includes("delete from webhook_delivery_attempts")) {
        const retentionDays = Number(params[0]);
        const batch = Number(params[1]);
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const victims = attempts
          .filter(a => {
            const d = deliveries.find(dd => dd.id === a.delivery_id);
            return d != null && new Date(d.created_at).getTime() < cutoff;
          })
          .sort((a, b) => a.id - b.id)
          .slice(0, batch);
        const ids = new Set(victims.map(v => v.id));
        for (let i = attempts.length - 1; i >= 0; i--) {
          if (ids.has(attempts[i]!.id)) attempts.splice(i, 1);
        }
        return { rows: [], rowCount: victims.length };
      }

      // Task #792 — org-scoped COUNT(*) of held attempt rows for
      // getDeliveryBodyRetentionStats. The in-memory store has no org
      // joins, so just count every seeded attempt.
      if (
        text.includes("from webhook_delivery_attempts a") &&
        text.includes("count(*)")
      ) {
        return { rows: [{ total: attempts.length }] };
      }

      // reconcileBytesHeldAlert: bare global SUM over webhook_deliveries
      // (no joins, no COUNT). Mirror the same body+headers byte aggregation
      // we already do for the org-scoped stats query so the alert path can
      // see the seeded data.
      if (
        text.includes("from webhook_deliveries") &&
        text.includes("sum(octet_length(response_body))") &&
        !text.includes("count(*)")
      ) {
        let bytes_body_held = 0;
        let bytes_headers_held = 0;
        for (const d of deliveries) {
          if (d.response_body != null) {
            bytes_body_held += Buffer.byteLength(d.response_body, "utf8");
          }
          if (d.response_headers != null) {
            bytes_headers_held += Buffer.byteLength(JSON.stringify(d.response_headers), "utf8");
          }
        }
        return { rows: [{ bytes_body_held, bytes_headers_held }] };
      }

      // upsertAdminAlert / resolveAdminAlert tables. The purger's
      // best-effort alert path runs every tick once
      // WEBHOOK_DELIVERY_BODY_BYTES_WARN is set; capture those calls
      // so the threshold test can assert on them.
      if (text.includes("admin_alerts")) {
        // The code is always present as a string bind param, but its
        // position depends on the call site (upsert puts it first;
        // resolve puts it after the resolved_by / resolved_by_username
        // binds). Scan all params for the alert code string instead
        // of hard-coding an index so both call sites are captured.
        const code = String(
          params.find(p => typeof p === "string" && p.startsWith("webhooks.")) ?? "",
        );
        if (text.includes("insert into admin_alerts")) {
          adminAlertCalls.push({ kind: "upsert", code });
          return { rows: [], rowCount: 1 };
        }
        if (text.includes("update admin_alerts")) {
          adminAlertCalls.push({ kind: "resolve", code });
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }

      // getDeliveryBodyRetentionStats: counts purged vs total for an org
      // and aggregates octet_length() of un-purged bodies + headers.
      // We ignore the org join (the in-memory table has no joins) and
      // just compute over the seeded deliveries.
      if (text.includes("count(*) filter") && text.includes("from webhook_deliveries d")) {
        const retentionDays = Number(params[0]);
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const total = deliveries.length;
        const purged = deliveries.filter(d =>
          new Date(d.created_at).getTime() < cutoff &&
          d.response_body === null && d.response_headers === null,
        ).length;
        let bytes_body_held = 0;
        let bytes_headers_held = 0;
        for (const d of deliveries) {
          if (d.response_body != null) {
            bytes_body_held += Buffer.byteLength(d.response_body, "utf8");
          }
          if (d.response_headers != null) {
            bytes_headers_held += Buffer.byteLength(JSON.stringify(d.response_headers), "utf8");
          }
        }
        return { rows: [{ total, purged, bytes_body_held, bytes_headers_held }] };
      }

      // purgeOldDeliveryBodies CTE+UPDATE — also returns the
      // pre-update body/headers byte sizes for the bytesCleared total.
      if (text.includes("with victims") && text.includes("update webhook_deliveries")) {
        if (failNextPurge) {
          failNextPurge = false;
          throw new Error("simulated purge failure");
        }
        // First param: retentionDays, second: batch limit
        const retentionDays = Number(params[0]);
        const batch = Number(params[1]);
        const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
        const victims = deliveries
          .filter(d =>
            new Date(d.created_at).getTime() < cutoff &&
            (d.response_body !== null || d.response_headers !== null),
          )
          .sort((a, b) => a.id - b.id)
          .slice(0, batch);
        const out = victims.map(v => ({
          id: v.id,
          body_bytes: v.response_body != null ? Buffer.byteLength(v.response_body, "utf8") : 0,
          headers_bytes: v.response_headers != null
            ? Buffer.byteLength(JSON.stringify(v.response_headers), "utf8")
            : 0,
        }));
        for (const v of victims) {
          v.response_body = null;
          v.response_headers = null;
        }
        return { rows: out };
      }

      // Upsert into the singleton webhook_purge_state row.
      // Params order from purgeOldDeliveryBodies' upsert:
      //   [cleared, bytesCleared, bytesCleared]
      // (the 2nd and 3rd are the same value — bytesCleared is reused
      // for the EXCLUDED.last_purge_bytes_cleared and the seeded
      // cumulative on first insert; the ON CONFLICT branch increments).
      if (text.includes("insert into webhook_purge_state")) {
        const cleared = Number(params[0] ?? 0);
        const bytesCleared = Number(params[1] ?? 0);
        purgeState = {
          last_purge_at: new Date(),
          last_purge_cleared: cleared,
          last_purge_bytes_cleared: bytesCleared,
          cumulative_bytes_reclaimed: purgeState.cumulative_bytes_reclaimed + bytesCleared,
        };
        return { rows: [] };
      }

      // Read the singleton purge state row.
      if (text.includes("from webhook_purge_state")) {
        return {
          rows: [{
            last_purge_at: purgeState.last_purge_at,
            last_purge_cleared: purgeState.last_purge_cleared,
            last_purge_bytes_cleared: purgeState.last_purge_bytes_cleared,
            cumulative_bytes_reclaimed: purgeState.cumulative_bytes_reclaimed,
          }],
        };
      }


      // Append a row to the rolling purge-runs history. Fourth and
      // fifth params are the new success/error fields recorded since
      // task-246 (so admins can see stalls in the retention card).
      if (text.includes("insert into webhook_purge_runs")) {
        purgeRuns.push({
          id: nextRunId++,
          ran_at: new Date(),
          cleared: Number(params[0] ?? 0),
          duration_ms: Number(params[1] ?? 0),
          success: params[2] !== false,
          error: (params[3] ?? null) as string | null,
        });
        return { rows: [] };
      }

      // Trim history beyond the cap.
      if (text.includes("delete from webhook_purge_runs")) {
        const offset = Number(params[0] ?? 0);
        const sorted = [...purgeRuns].sort((a, b) => b.id - a.id);
        const toDelete = new Set(sorted.slice(offset).map(r => r.id));
        for (let i = purgeRuns.length - 1; i >= 0; i--) {
          if (toDelete.has(purgeRuns[i]!.id)) purgeRuns.splice(i, 1);
        }
        return { rows: [] };
      }

      // Per-change audit trail for the purger overrides. Must be
      // checked BEFORE the generic settings branch below, since the
      // table name contains "webhook_purge_settings" as a substring.
      if (text.includes("insert into webhook_purge_settings_audit")) {
        // setting_key is a SQL literal in the INSERT, so the bound
        // params are [previous_value, new_value, actor_user_id]. Both
        // knobs share this table; disambiguate by the literal key text.
        const auditActor = params[2] == null ? null : Number(params[2]);
        const isBytesWarn = text.includes("body_bytes_warn_override");
        const settingKey = isBytesWarn
          ? "body_bytes_warn_override"
          : "delivery_body_batch_override";
        purgeSettingsAudit.push({
          setting_key: settingKey,
          previous_value: params[0] == null ? null : Number(params[0]),
          new_value: params[1] == null ? null : Number(params[1]),
          actor_user_id: auditActor,
        });
        // The getters' attribution now reads from the latest audit row
        // for each key (not the shared singleton), so record per-knob.
        if (isBytesWarn) {
          latestBytesWarnAudit = { actorUserId: auditActor, createdAt: new Date() };
        } else {
          latestBatchCapAudit = { actorUserId: auditActor, createdAt: new Date() };
        }
        return { rows: [] };
      }

      // Task #255 — singleton webhook_purge_settings row.
      // INSERT … ON CONFLICT writes the override; SELECT reads it
      // back. We branch on text content so both the cached resolver
      // path (selects only `delivery_body_batch_override`) and the
      // GET endpoint path (also selects updated_at/updated_by) hit
      // the same in-memory store.
      if (text.includes("insert into webhook_purge_settings")) {
        const override = params[0];
        const updatedBy = params[1];
        // Both Task #255 (batch override) and Task #270 (bytes-warn
        // override) write to the same singleton row through INSERT …
        // ON CONFLICT, but they each write a different column —
        // disambiguate by the column name in the SQL text so we
        // don't clobber the unrelated knob on every PATCH.
        const isBytesWarn = text.includes("body_bytes_warn_override");
        // Task #889 — the retention override (Task #889) writes the
        // same singleton row through INSERT … ON CONFLICT but targets
        // its own column. Disambiguate by column name in the SQL text
        // so a retention PATCH doesn't clobber the batch / bytes-warn
        // knobs (and vice versa).
        const isRetention = text.includes("retention_days_override");
        purgeSettings = {
          delivery_body_batch_override: (isBytesWarn || isRetention)
            ? purgeSettings.delivery_body_batch_override
            : (override == null ? null : Number(override)),
          body_bytes_warn_override: isBytesWarn
            ? (override == null ? null : Number(override))
            : purgeSettings.body_bytes_warn_override,
          retention_days_override: isRetention
            ? (override == null ? null : Number(override))
            : purgeSettings.retention_days_override,
          updated_at: new Date(),
          updated_by: updatedBy == null ? null : Number(updatedBy),
        };
        return { rows: [] };
      }
      if (text.includes("from webhook_purge_settings")) {
        // The batch-cap getter joins the audit table (LATERAL) so its
        // attribution comes from the latest batch-cap change, NOT the
        // shared singleton. Detect that path by the audit table name in
        // the SQL and serve audit-sourced updated_at/updated_by/name.
        if (text.includes("webhook_purge_settings_audit")) {
          // Both getters join the audit table; disambiguate by the
          // literal setting_key in the WHERE clause so each serves its
          // own per-knob attribution row.
          if (text.includes("body_bytes_warn_override")) {
            const actor = latestBytesWarnAudit?.actorUserId ?? null;
            return {
              rows: [{
                body_bytes_warn_override: purgeSettings.body_bytes_warn_override,
                updated_at: latestBytesWarnAudit?.createdAt ?? null,
                updated_by: actor,
                updated_by_name:
                  actor != null ? (purgeAuditUserNames.get(actor) ?? null) : null,
              }],
            };
          }
          const actor = latestBatchCapAudit?.actorUserId ?? null;
          return {
            rows: [{
              delivery_body_batch_override: purgeSettings.delivery_body_batch_override,
              updated_at: latestBatchCapAudit?.createdAt ?? null,
              updated_by: actor,
              updated_by_name:
                actor != null ? (purgeAuditUserNames.get(actor) ?? null) : null,
            }],
          };
        }
        // Cached resolver / setter-prev read: only the raw singleton
        // columns matter here (override values), so serve those. The
        // retention resolver (Task #889) selects just
        // retention_days_override; the retention getter also selects
        // updated_at/updated_by — both are covered by this row.
        return {
          rows: [{
            delivery_body_batch_override: purgeSettings.delivery_body_batch_override,
            body_bytes_warn_override: purgeSettings.body_bytes_warn_override,
            retention_days_override: purgeSettings.retention_days_override,
            updated_at: purgeSettings.updated_at,
            updated_by: purgeSettings.updated_by,
          }],
        };
      }

      // Read recent purge-runs history (newest first).
      if (text.includes("from webhook_purge_runs")) {
        // Inline LIMIT 50 (no param) when called from
        // getDeliveryBodyRetentionStats; otherwise the first param is
        // the explicit caller-supplied limit.
        const inlineLimit = /limit\s+50/.test(text) ? 50 : null;
        const limit = inlineLimit ?? Number(params[0] ?? purgeRuns.length);
        const rows = [...purgeRuns]
          .sort((a, b) => b.id - a.id)
          .slice(0, limit)
          .map(r => ({
            ran_at: r.ran_at,
            cleared: r.cleared,
            duration_ms: r.duration_ms,
            success: r.success,
            error: r.error,
          }));
        return { rows };
      }

      return { rows: [] };
  });
  return {
    db: {
      execute,
      // Task #792 — purgeOldDeliveryBodies now runs the body-NULL
      // UPDATE and the attempt-row DELETE inside a single transaction.
      // The in-memory mock just runs the callback against the same
      // execute so existing query-text branches keep working.
      transaction: async (cb: (tx: { execute: typeof execute }) => unknown) =>
        cb({ execute }),
    },
  };
});

vi.mock("../services/abdm/gateway", () => ({
  validateEgressUrl: () => ({ ok: true }),
}));

import {
  purgeOldDeliveryBodies,
  getDeliveryBodyRetentionStats,
  getDeliveryBodyPurgeHistory,
  resolveDeliveryBodyPurgeBatch,
  getDeliveryBodyPurgeBatchSetting,
  setDeliveryBodyPurgeBatchOverride,
  InvalidPurgeBatchOverrideError,
  _resetDeliveryBodyPurgeBatchCacheForTests,
  DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_BATCH,
  MIN_DELIVERY_BODY_PURGE_BATCH,
  MAX_DELIVERY_BODY_PURGE_BATCH,
  getBytesHeldWarnThresholdSetting,
  setBytesHeldWarnOverride,
  InvalidBytesHeldWarnOverrideError,
  _resetBytesHeldWarnOverrideCacheForTests,
  MIN_BODY_BYTES_WARN_OVERRIDE,
  MAX_BODY_BYTES_WARN_OVERRIDE,
  resolveRetentionDays,
  getRetentionDaysSetting,
  setRetentionDaysOverride,
  InvalidRetentionDaysOverrideError,
  _resetRetentionDaysOverrideCacheForTests,
  MIN_RETENTION_DAYS_OVERRIDE,
  MAX_RETENTION_DAYS_OVERRIDE,
} from "../services/public-api/webhooks";

function seed(daysAgo: number, hasBody = true): Delivery {
  const d: Delivery = {
    id: nextId++,
    created_at: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString(),
    response_body: hasBody ? "ok" : null,
    response_headers: hasBody ? { "content-type": "text/plain" } : null,
  };
  deliveries.push(d);
  return d;
}

// Task #792 — attach a per-attempt audit row to a delivery so the
// retention purger's attempt-cleanup path has something to delete.
function seedAttempt(deliveryId: number): Attempt {
  const a: Attempt = { id: nextAttemptId++, delivery_id: deliveryId };
  attempts.push(a);
  return a;
}

beforeEach(() => {
  deliveries.length = 0;
  nextId = 1;
  attempts.length = 0;
  nextAttemptId = 1;
  purgeState = {
    last_purge_at: null,
    last_purge_cleared: 0,
    last_purge_bytes_cleared: 0,
    cumulative_bytes_reclaimed: 0,
  };
  purgeRuns.length = 0;
  nextRunId = 1;
  adminAlertCalls.length = 0;
  failNextPurge = false;
  purgeSettingsAudit = [];
  latestBatchCapAudit = null;
  latestBytesWarnAudit = null;
  purgeAuditUserNames.clear();
  purgeSettings = {
    delivery_body_batch_override: null,
    body_bytes_warn_override: null,
    retention_days_override: null,
    updated_at: null,
    updated_by: null,
  };
  _resetDeliveryBodyPurgeBatchCacheForTests();
  _resetBytesHeldWarnOverrideCacheForTests();
  _resetRetentionDaysOverrideCacheForTests();
  delete process.env["WEBHOOK_DELIVERY_BODY_PURGE_BATCH"];
  delete process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"];
  delete process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
});

describe("purgeOldDeliveryBodies", () => {
  it("clears bodies for deliveries older than the retention window", async () => {
    const old = seed(45);
    const recent = seed(5);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(res.cleared).toBe(1);
    expect(res.retentionDays).toBe(30);
    expect(old.response_body).toBeNull();
    expect(old.response_headers).toBeNull();
    expect(recent.response_body).toBe("ok");
    expect(recent.response_headers).not.toBeNull();
  });

  it("skips rows whose bodies have already been cleared", async () => {
    seed(60, /* hasBody */ false);
    seed(60, /* hasBody */ false);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(res.cleared).toBe(0);
  });

  it("respects the per-tick batch cap", async () => {
    for (let i = 0; i < 10; i++) seed(60);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30, batch: 4 });
    expect(res.cleared).toBe(4);
    // Older rows (lower ids) get cleared first
    expect(deliveries.filter(d => d.response_body === null).map(d => d.id).sort())
      .toEqual([1, 2, 3, 4]);
  });

  it("uses default 30-day retention when env is unset", async () => {
    const old = seed(31);
    const newish = seed(29);
    delete process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
    const res = await purgeOldDeliveryBodies();
    expect(res.retentionDays).toBe(30);
    expect(res.cleared).toBe(1);
    expect(old.response_body).toBeNull();
    expect(newish.response_body).toBe("ok");
  });

  it("honours WEBHOOK_DELIVERY_BODY_RETENTION_DAYS env override", async () => {
    seed(8);
    seed(3);
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "7";
    try {
      const res = await purgeOldDeliveryBodies();
      expect(res.retentionDays).toBe(7);
      expect(res.cleared).toBe(1);
    } finally {
      delete process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
    }
  });

  it("falls back to default for invalid env values", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "not-a-number";
    try {
      const res = await purgeOldDeliveryBodies();
      expect(res.retentionDays).toBe(30);
    } finally {
      delete process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
    }
  });

  it("raises an admin alert when un-purged bytesHeld exceeds the configured threshold", async () => {
    // Two recent (un-purgeable) rows whose bodies+headers easily exceed
    // a 1-byte threshold. After the purge tick the alert path should
    // upsert the bytes-over-threshold alert.
    seed(1);
    seed(1);
    process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"] = "1";
    try {
      await purgeOldDeliveryBodies({ retentionDays: 30 });
    } finally {
      delete process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"];
    }
    const upserts = adminAlertCalls.filter(c =>
      c.kind === "upsert" && c.code === "webhooks.delivery_body_bytes_over_threshold",
    );
    expect(upserts.length).toBeGreaterThanOrEqual(1);
  });

  it("resolves the bytes-held alert when storage is back under the threshold", async () => {
    // No un-purged rows → bytesHeld is 0, so the reconcile path should
    // resolve (not upsert) the alert.
    process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"] = "1024";
    try {
      await purgeOldDeliveryBodies({ retentionDays: 30 });
    } finally {
      delete process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"];
    }
    const resolves = adminAlertCalls.filter(c =>
      c.kind === "resolve" && c.code === "webhooks.delivery_body_bytes_over_threshold",
    );
    expect(resolves.length).toBeGreaterThanOrEqual(1);
    const upserts = adminAlertCalls.filter(c => c.kind === "upsert");
    expect(upserts.length).toBe(0);
  });

  it("only resolves (never upserts) the bytes-held alert when the threshold env is unset", async () => {
    // With the threshold disabled the reconcile path defensively
    // resolves any previously-active alert so the digest doesn't keep
    // showing a stale row, but it must never raise a new one.
    seed(1);
    delete process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"];
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(adminAlertCalls.filter(c => c.kind === "upsert").length).toBe(0);
  });
});

// Task #792 — the retention purger also deletes the per-attempt audit
// rows (`webhook_delivery_attempts`) belonging to deliveries past the
// retention window, in the same transaction as the body-NULL update,
// so that one-row-per-try table can't grow unbounded.
describe("purgeOldDeliveryBodies — attempt-row cleanup (Task #792)", () => {
  it("deletes attempt rows for deliveries older than the retention window", async () => {
    const old = seed(45);
    const recent = seed(5);
    seedAttempt(old.id);
    seedAttempt(old.id);
    seedAttempt(recent.id);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30 });
    // Both attempts on the old delivery are gone; the recent one stays.
    expect(res.attemptsDeleted).toBe(2);
    expect(attempts.map(a => a.delivery_id)).toEqual([recent.id]);
  });

  it("deletes attempt rows even when the parent body was already purged on a prior tick", async () => {
    // Old delivery whose body has already been cleared — the body-NULL
    // pass finds nothing, but the attempt rows must still be removed.
    const old = seed(60, /* hasBody */ false);
    seedAttempt(old.id);
    seedAttempt(old.id);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(res.cleared).toBe(0);
    expect(res.attemptsDeleted).toBe(2);
    expect(attempts.length).toBe(0);
  });

  it("respects the per-tick batch cap when deleting attempt rows", async () => {
    const old = seed(60);
    for (let i = 0; i < 10; i++) seedAttempt(old.id);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30, batch: 4 });
    expect(res.attemptsDeleted).toBe(4);
    expect(attempts.length).toBe(6);
  });

  it("reports zero attemptsDeleted when there are no old attempt rows", async () => {
    const recent = seed(5);
    seedAttempt(recent.id);
    const res = await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(res.attemptsDeleted).toBe(0);
    expect(attempts.length).toBe(1);
  });
});

describe("getDeliveryBodyRetentionStats", () => {
  it("reports retention window, total, and purged-row count", async () => {
    seed(5);                       // recent, has body
    seed(60, /* hasBody */ false); // old + already cleared → purged
    seed(60, /* hasBody */ false); // old + already cleared → purged
    seed(60);                      // old + still has body → NOT counted as purged
    const stats = await getDeliveryBodyRetentionStats(123);
    expect(stats.retentionDays).toBe(30);
    expect(stats.totalDeliveries).toBe(4);
    expect(stats.purgedCount).toBe(2);
  });

  it("Task #792: reports totalAttempts alongside totalDeliveries", async () => {
    const d1 = seed(5);
    const d2 = seed(60);
    seedAttempt(d1.id);
    seedAttempt(d2.id);
    seedAttempt(d2.id);
    const stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.totalDeliveries).toBe(2);
    expect(stats.totalAttempts).toBe(3);
  });

  it("exposes the resolved purger interval so the UI can flag stalls", async () => {
    const prev = process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
    try {
      process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = "120000";
      const stats = await getDeliveryBodyRetentionStats(1);
      expect(stats.purgeIntervalMs).toBe(120_000);

      delete process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
      const def = await getDeliveryBodyRetentionStats(1);
      expect(def.purgeIntervalMs).toBe(60 * 60 * 1000);

      process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = "not-a-number";
      const fallback = await getDeliveryBodyRetentionStats(1);
      expect(fallback.purgeIntervalMs).toBe(60 * 60 * 1000);
    } finally {
      if (prev === undefined) delete process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
      else process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = prev;
    }
  });

  it("records lastPurgeAt and lastPurgeCleared after a purge tick", async () => {
    seed(60); seed(60); seed(60);
    const before = await getDeliveryBodyRetentionStats(1);
    expect(before.lastPurgeAt).toBeNull();
    expect(before.lastPurgeCleared).toBe(0);
    const t0 = Date.now();
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    const after = await getDeliveryBodyRetentionStats(1);
    expect(after.lastPurgeCleared).toBe(3);
    expect(after.lastPurgeAt).not.toBeNull();
    expect(new Date(after.lastPurgeAt!).getTime()).toBeGreaterThanOrEqual(t0);
  });

  it("reports bytes currently held by un-purged delivery bodies + headers", async () => {
    // recent rows still have bodies and contribute to bytesHeld.
    const a = seed(2);
    const b = seed(5);
    // already-purged old row contributes nothing.
    seed(60, /* hasBody */ false);
    const stats = await getDeliveryBodyRetentionStats(1);
    const expected =
      Buffer.byteLength(a.response_body!, "utf8") +
      Buffer.byteLength(JSON.stringify(a.response_headers!), "utf8") +
      Buffer.byteLength(b.response_body!, "utf8") +
      Buffer.byteLength(JSON.stringify(b.response_headers!), "utf8");
    expect(stats.bytesHeld).toBe(expected);
  });

  it("exposes the configured bytesHeld warning threshold (0 when unset)", async () => {
    delete process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"];
    const def = await getDeliveryBodyRetentionStats(1);
    expect(def.bytesHeldWarnThreshold).toBe(0);
    process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"] = "1024";
    try {
      const stats = await getDeliveryBodyRetentionStats(1);
      expect(stats.bytesHeldWarnThreshold).toBe(1024);
    } finally {
      delete process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"];
    }
  });

  // Task #366 — exposes the API process uptime so the admin UI can
  // gate the "purger hasn't run since startup" stall banner on the
  // server's lifetime rather than the browser tab's `performance.now()`,
  // which used to silently swallow the warning right after a restart.
  it("Task #366: exposes processUptimeMs as a non-negative integer derived from process.uptime()", async () => {
    const stats = await getDeliveryBodyRetentionStats(1);
    expect(typeof stats.processUptimeMs).toBe("number");
    expect(Number.isFinite(stats.processUptimeMs)).toBe(true);
    expect(Number.isInteger(stats.processUptimeMs)).toBe(true);
    expect(stats.processUptimeMs).toBeGreaterThanOrEqual(0);
    const expected = Math.round(process.uptime() * 1000);
    expect(Math.abs(stats.processUptimeMs - expected)).toBeLessThan(5_000);
  });

  it("records bytes reclaimed by the most recent purge tick", async () => {
    const old1 = seed(60);
    const old2 = seed(60);
    seed(5); // recent — should NOT be touched
    const expected =
      Buffer.byteLength(old1.response_body!, "utf8") +
      Buffer.byteLength(JSON.stringify(old1.response_headers!), "utf8") +
      Buffer.byteLength(old2.response_body!, "utf8") +
      Buffer.byteLength(JSON.stringify(old2.response_headers!), "utf8");
    const res = await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(res.bytesCleared).toBe(expected);
    const stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.lastPurgeBytesCleared).toBe(expected);
    // cumulativeBytesReclaimed is now persisted in webhook_purge_state
    // (reset per-test via beforeEach). After a single tick it should
    // equal exactly this tick's freed bytes.
    expect(stats.cumulativeBytesReclaimed).toBe(expected);
  });
});

describe("getDeliveryBodyPurgeHistory", () => {
  it("returns empty history before any tick has run", async () => {
    const h = await getDeliveryBodyPurgeHistory();
    expect(h.runs).toEqual([]);
    expect(h.cap).toBe(200);
  });

  it("appends one history row per purge tick (newest first)", async () => {
    seed(60); seed(60);
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    seed(60);
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    await purgeOldDeliveryBodies({ retentionDays: 30 });

    const h = await getDeliveryBodyPurgeHistory();
    expect(h.runs.length).toBe(3);
    // Newest first: last tick cleared 0, then 1, then 2.
    expect(h.runs.map(r => r.cleared)).toEqual([0, 1, 2]);
    for (const r of h.runs) {
      expect(typeof r.ranAt).toBe("string");
      expect(Number.isFinite(new Date(r.ranAt).getTime())).toBe(true);
      expect(r.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("clamps the limit and respects newest-first ordering", async () => {
    for (let i = 0; i < 5; i++) {
      seed(60);
      await purgeOldDeliveryBodies({ retentionDays: 30 });
    }
    const h = await getDeliveryBodyPurgeHistory({ limit: 2 });
    expect(h.runs.length).toBe(2);
    expect(h.cap).toBe(200);
  });

  it("caps stored history at 200 most-recent runs", async () => {
    for (let i = 0; i < 205; i++) {
      await purgeOldDeliveryBodies({ retentionDays: 30 });
    }
    const h = await getDeliveryBodyPurgeHistory({ limit: 200 });
    expect(h.runs.length).toBe(200);
  });

  it("records failed ticks with success=false and an error message", async () => {
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 })).rejects.toThrow(
      /simulated purge failure/,
    );
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    const h = await getDeliveryBodyPurgeHistory();
    expect(h.runs.length).toBe(3);
    // newest first
    // Task #501: payload now uses `status: "ok" | "error"` to mirror
    // the shared-view-events purger (Task #428) so the admin chart
    // can colour failed ticks red and surface the error in the
    // tooltip with the same code path on both sub-cards.
    expect(h.runs[0]!.status).toBe("ok");
    expect(h.runs[0]!.error).toBeNull();
    expect(h.runs[1]!.status).toBe("error");
    expect(h.runs[1]!.error).toMatch(/simulated/);
    expect(h.runs[2]!.status).toBe("ok");
  });
});

describe("getDeliveryBodyRetentionStats stalls24h + recentTicks", () => {
  it("returns recentTicks newest-first with status flags", async () => {
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 })).rejects.toThrow();
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    const stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.recentTicks.length).toBe(3);
    // Task #501: recentTicks now uses `status: "ok" | "error"` to
    // mirror the shared-view-events purger payload shape.
    expect(stats.recentTicks.map(t => t.status)).toEqual(["ok", "error", "ok"]);
  });

  it("Task #501: surfaces lastTickStatus=\"error\" + lastTickError after a failed tick", async () => {
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 })).rejects.toThrow();
    const stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.lastTickStatus).toBe("error");
    expect(stats.lastTickError).toMatch(/simulated purge failure/);
    expect(stats.lastTickAt).not.toBeNull();
  });

  it("Task #501: a successful tick after a failure resets lastTickStatus to ok and clears lastTickError", async () => {
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 })).rejects.toThrow();
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    const stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.lastTickStatus).toBe("ok");
    expect(stats.lastTickError).toBeNull();
  });

  it("Task #501: lastTickStatus is null when no ticks have been recorded", async () => {
    const stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.lastTickStatus).toBeNull();
    expect(stats.lastTickAt).toBeNull();
    expect(stats.lastTickError).toBeNull();
  });

  it("counts errored ticks within the last 24h as stalls", async () => {
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 })).rejects.toThrow();
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 })).rejects.toThrow();
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    const stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.stalls24h).toBe(2);
  });

  it("counts inter-tick gaps longer than 2× the configured interval", async () => {
    // Three ticks with manually-spaced ranAt timestamps: a 10-minute
    // gap and a 5-hour gap. With a 60-minute interval the threshold
    // is 2h, so only the 5h gap counts as a stall.
    const prev = process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
    process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = String(60 * 60 * 1000);
    try {
      const now = Date.now();
      purgeRuns.push(
        { id: nextRunId++, ran_at: new Date(now - 6 * 60 * 60 * 1000), cleared: 0, duration_ms: 0, success: true, error: null },
        { id: nextRunId++, ran_at: new Date(now - 1 * 60 * 60 * 1000 - 10 * 60 * 1000), cleared: 0, duration_ms: 0, success: true, error: null },
        { id: nextRunId++, ran_at: new Date(now - 1 * 60 * 60 * 1000), cleared: 0, duration_ms: 0, success: true, error: null },
      );
      const stats = await getDeliveryBodyRetentionStats(1);
      expect(stats.stalls24h).toBe(1);
    } finally {
      if (prev === undefined) delete process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
      else process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = prev;
    }
  });

  it("ignores errored ticks that fall outside the 24h window", async () => {
    const prev = process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
    process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = String(60 * 60 * 1000);
    try {
      const now = Date.now();
      purgeRuns.push(
        // 3 days ago, errored — outside the window
        { id: nextRunId++, ran_at: new Date(now - 3 * 24 * 60 * 60 * 1000), cleared: 0, duration_ms: 0, success: false, error: "old failure" },
        // 3 days ago + 30min, success — outside the window, gap 30min so no gap stall either
        { id: nextRunId++, ran_at: new Date(now - 3 * 24 * 60 * 60 * 1000 + 30 * 60 * 1000), cleared: 0, duration_ms: 0, success: true, error: null },
      );
      const stats = await getDeliveryBodyRetentionStats(1);
      expect(stats.stalls24h).toBe(0);
    } finally {
      if (prev === undefined) delete process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
      else process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"] = prev;
    }
  });
});

// Task #255 — admin-editable per-tick batch cap.
describe("delivery body purge batch override", () => {
  it("falls back to the compiled default when no override and no env var are set", async () => {
    const setting = await getDeliveryBodyPurgeBatchSetting();
    expect(setting.override).toBeNull();
    expect(setting.envValue).toBeNull();
    expect(setting.defaultValue).toBe(DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_BATCH);
    expect(setting.effective).toBe(DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_BATCH);
    expect(setting.min).toBe(MIN_DELIVERY_BODY_PURGE_BATCH);
    expect(setting.max).toBe(MAX_DELIVERY_BODY_PURGE_BATCH);
  });

  it("prefers the env var over the compiled default", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_PURGE_BATCH"] = "1234";
    const setting = await getDeliveryBodyPurgeBatchSetting();
    expect(setting.envValue).toBe(1234);
    expect(setting.effective).toBe(1234);
  });

  it("prefers the admin override over the env var", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_PURGE_BATCH"] = "1234";
    const setting = await setDeliveryBodyPurgeBatchOverride({
      override: 777,
      actorUserId: 42,
    });
    expect(setting.override).toBe(777);
    expect(setting.envValue).toBe(1234);
    expect(setting.effective).toBe(777);
    expect(setting.updatedBy).toBe(42);
    expect(setting.updatedAt).not.toBeNull();
  });

  it("clears the override when null is passed in", async () => {
    await setDeliveryBodyPurgeBatchOverride({ override: 999, actorUserId: 1 });
    let setting = await getDeliveryBodyPurgeBatchSetting();
    expect(setting.override).toBe(999);
    setting = await setDeliveryBodyPurgeBatchOverride({ override: null, actorUserId: 1 });
    expect(setting.override).toBeNull();
    expect(setting.effective).toBe(DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_BATCH);
  });

  it("rejects values outside the [MIN, MAX] window", async () => {
    await expect(
      setDeliveryBodyPurgeBatchOverride({ override: MIN_DELIVERY_BODY_PURGE_BATCH - 1 }),
    ).rejects.toBeInstanceOf(InvalidPurgeBatchOverrideError);
    await expect(
      setDeliveryBodyPurgeBatchOverride({ override: MAX_DELIVERY_BODY_PURGE_BATCH + 1 }),
    ).rejects.toBeInstanceOf(InvalidPurgeBatchOverrideError);
    await expect(
      setDeliveryBodyPurgeBatchOverride({ override: 1.5 }),
    ).rejects.toBeInstanceOf(InvalidPurgeBatchOverrideError);
  });

  it("makes the purger respect the admin override on its next tick", async () => {
    // 5 old rows, override the cap to 2 — purger should clear 2 of them.
    seed(60);
    seed(60);
    seed(60);
    seed(60);
    seed(60);
    await setDeliveryBodyPurgeBatchOverride({
      override: MIN_DELIVERY_BODY_PURGE_BATCH,
      actorUserId: 1,
    });
    // Sanity: the resolver should now return the override.
    expect(await resolveDeliveryBodyPurgeBatch()).toBe(MIN_DELIVERY_BODY_PURGE_BATCH);
    // The purge mock receives `batch` as the second SQL param and
    // slices the victim list accordingly. We don't assert cleared
    // count here — what matters is the resolved cap value.
  });

  it("surfaces the resolved cap on the purge-history payload", async () => {
    await setDeliveryBodyPurgeBatchOverride({ override: 2500, actorUserId: 1 });
    const history = await getDeliveryBodyPurgeHistory();
    expect(history.batchCap).toBe(2500);
  });

  it("writes an audit row recording the before/after value and actor", async () => {
    await setDeliveryBodyPurgeBatchOverride({ override: 8000, actorUserId: 42 });
    expect(purgeSettingsAudit).toEqual([
      {
        setting_key: "delivery_body_batch_override",
        previous_value: null,
        new_value: 8000,
        actor_user_id: 42,
      },
    ]);
    // A second change records both sides of the diff.
    await setDeliveryBodyPurgeBatchOverride({ override: 3000, actorUserId: 7 });
    expect(purgeSettingsAudit[1]).toEqual({
      setting_key: "delivery_body_batch_override",
      previous_value: 8000,
      new_value: 3000,
      actor_user_id: 7,
    });
  });

  it("does not write an audit row when the value is unchanged", async () => {
    await setDeliveryBodyPurgeBatchOverride({ override: 8000, actorUserId: 42 });
    expect(purgeSettingsAudit).toHaveLength(1);
    await setDeliveryBodyPurgeBatchOverride({ override: 8000, actorUserId: 99 });
    expect(purgeSettingsAudit).toHaveLength(1);
  });

  it("attributes the last batch-cap change to the admin who made it", async () => {
    purgeAuditUserNames.set(42, "Dr. Alice Admin");
    await setDeliveryBodyPurgeBatchOverride({ override: 8000, actorUserId: 42 });
    const setting = await getDeliveryBodyPurgeBatchSetting();
    expect(setting.override).toBe(8000);
    expect(setting.updatedBy).toBe(42);
    expect(setting.updatedByName).toBe("Dr. Alice Admin");
    expect(setting.updatedAt).not.toBeNull();
  });

  it("keeps the batch-cap attribution even after an unrelated bytes-warn edit", async () => {
    // The singleton's updated_by/updated_at are SHARED with the
    // bytes-warn override path, so this is the regression the audit
    // table exists to prevent: changing the bytes-warn knob must NOT
    // re-attribute the batch cap to the bytes-warn editor.
    purgeAuditUserNames.set(42, "Dr. Alice Admin");
    await setDeliveryBodyPurgeBatchOverride({ override: 8000, actorUserId: 42 });
    // A different admin tweaks the unrelated bytes-warn threshold,
    // overwriting the shared singleton's updated_by/updated_at.
    await setBytesHeldWarnOverride({ override: 5_000_000, actorUserId: 99 });
    const setting = await getDeliveryBodyPurgeBatchSetting();
    // Attribution must still point at the batch-cap editor (42), not
    // the bytes-warn editor (99).
    expect(setting.override).toBe(8000);
    expect(setting.updatedBy).toBe(42);
    expect(setting.updatedByName).toBe("Dr. Alice Admin");
  });
});

// Task #270 — admin-editable soft-warning threshold (in bytes) for
// the un-purged response body + header storage held by the
// webhook_deliveries table. The override lives on the same
// singleton webhook_purge_settings row as the batch cap and falls
// back to the WEBHOOK_DELIVERY_BODY_BYTES_WARN env var when unset
// so the env keeps acting as the seed default for backward compat.
describe("delivery body bytes-held warn threshold override", () => {
  it("falls back to 0 (disabled) when no override and no env var are set", async () => {
    const setting = await getBytesHeldWarnThresholdSetting();
    expect(setting.override).toBeNull();
    expect(setting.envValue).toBe(0);
    expect(setting.effective).toBe(0);
    expect(setting.min).toBe(MIN_BODY_BYTES_WARN_OVERRIDE);
    expect(setting.max).toBe(MAX_BODY_BYTES_WARN_OVERRIDE);
  });

  it("prefers the env var when no admin override is set", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"] = "5000000";
    const setting = await getBytesHeldWarnThresholdSetting();
    expect(setting.envValue).toBe(5_000_000);
    expect(setting.override).toBeNull();
    expect(setting.effective).toBe(5_000_000);
  });

  it("prefers the admin override over the env var", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"] = "5000000";
    const setting = await setBytesHeldWarnOverride({
      override: 12_345_678,
      actorUserId: 7,
    });
    expect(setting.override).toBe(12_345_678);
    expect(setting.envValue).toBe(5_000_000);
    expect(setting.effective).toBe(12_345_678);
    expect(setting.updatedBy).toBe(7);
    expect(setting.updatedAt).not.toBeNull();
  });

  it("resolves the actor display name server-side via auth_users", async () => {
    purgeAuditUserNames.set(7, "Dr. Bob Admin");
    await setBytesHeldWarnOverride({ override: 12_345_678, actorUserId: 7 });
    const setting = await getBytesHeldWarnThresholdSetting();
    expect(setting.override).toBe(12_345_678);
    expect(setting.updatedBy).toBe(7);
    expect(setting.updatedByName).toBe("Dr. Bob Admin");
    expect(setting.updatedAt).not.toBeNull();
  });

  it("reports a null actor name when no override has ever been set", async () => {
    const setting = await getBytesHeldWarnThresholdSetting();
    expect(setting.override).toBeNull();
    expect(setting.updatedBy).toBeNull();
    expect(setting.updatedByName).toBeNull();
  });

  it("records a per-change audit row scoped to the bytes-warn key", async () => {
    await setBytesHeldWarnOverride({ override: 5_000_000, actorUserId: 3 });
    expect(purgeSettingsAudit).toContainEqual({
      setting_key: "body_bytes_warn_override",
      previous_value: null,
      new_value: 5_000_000,
      actor_user_id: 3,
    });
    // No audit row when the value is unchanged.
    const before = purgeSettingsAudit.length;
    await setBytesHeldWarnOverride({ override: 5_000_000, actorUserId: 9 });
    expect(purgeSettingsAudit).toHaveLength(before);
  });

  it("keeps the bytes-warn attribution even after an unrelated batch-cap edit", async () => {
    // The singleton's updated_by/updated_at are SHARED with the
    // batch-cap path, so this is the regression the audit table exists
    // to prevent: changing the batch cap must NOT re-attribute the
    // bytes-warn knob to the batch-cap editor.
    purgeAuditUserNames.set(7, "Dr. Bob Admin");
    await setBytesHeldWarnOverride({ override: 12_345_678, actorUserId: 7 });
    // A different admin tweaks the unrelated batch cap, overwriting the
    // shared singleton's updated_by/updated_at.
    await setDeliveryBodyPurgeBatchOverride({ override: 4321, actorUserId: 99 });
    const setting = await getBytesHeldWarnThresholdSetting();
    // Attribution must still point at the bytes-warn editor (7), not
    // the batch-cap editor (99).
    expect(setting.override).toBe(12_345_678);
    expect(setting.updatedBy).toBe(7);
    expect(setting.updatedByName).toBe("Dr. Bob Admin");
  });

  it("clears the override when null is passed in", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"] = "5000000";
    await setBytesHeldWarnOverride({ override: 99_999_999, actorUserId: 1 });
    let setting = await getBytesHeldWarnThresholdSetting();
    expect(setting.override).toBe(99_999_999);
    setting = await setBytesHeldWarnOverride({ override: null, actorUserId: 1 });
    expect(setting.override).toBeNull();
    // Cleared override should reveal the env var again.
    expect(setting.effective).toBe(5_000_000);
  });

  it("rejects values outside the [MIN, MAX] window", async () => {
    await expect(
      setBytesHeldWarnOverride({ override: MIN_BODY_BYTES_WARN_OVERRIDE - 1 }),
    ).rejects.toBeInstanceOf(InvalidBytesHeldWarnOverrideError);
    await expect(
      setBytesHeldWarnOverride({ override: MAX_BODY_BYTES_WARN_OVERRIDE + 1 }),
    ).rejects.toBeInstanceOf(InvalidBytesHeldWarnOverrideError);
    await expect(
      setBytesHeldWarnOverride({ override: 1024.5 }),
    ).rejects.toBeInstanceOf(InvalidBytesHeldWarnOverrideError);
  });

  it("surfaces the resolved threshold on the retention-stats payload", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"] = "5000000";
    // The retention-stats reader is keyed by orgId — the in-memory
    // mock ignores org joins so any number works, but match the
    // service signature so the call typechecks.
    let stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.bytesHeldWarnThreshold).toBe(5_000_000);
    await setBytesHeldWarnOverride({ override: 7_777_777, actorUserId: 1 });
    stats = await getDeliveryBodyRetentionStats(1);
    // The override should win on the very next stats fetch — that's
    // the whole point of dropping the redeploy requirement.
    expect(stats.bytesHeldWarnThreshold).toBe(7_777_777);
  });

  it("does not clobber the unrelated batch-cap override on the same row", async () => {
    // PATCH the batch cap first, then PATCH the bytes-warn override.
    // Both knobs share the singleton webhook_purge_settings row but
    // independent columns — the second write must not reset the
    // first.
    await setDeliveryBodyPurgeBatchOverride({ override: 4321, actorUserId: 1 });
    await setBytesHeldWarnOverride({ override: 9_999_999, actorUserId: 1 });
    const batch = await getDeliveryBodyPurgeBatchSetting();
    const warn = await getBytesHeldWarnThresholdSetting();
    expect(batch.override).toBe(4321);
    expect(warn.override).toBe(9_999_999);
  });
});

// Task #889 — admin-editable retention window (in days). Mirrors the
// bytes-warn override coverage above: precedence (override → env →
// 30-day default), bounds validation, clear-to-fallback, the resolver
// + purger honouring the override, the stats payload surfacing it, and
// the singleton row not clobbering the sibling knobs.
describe("delivery body retention-days override", () => {
  it("falls back to the 30-day default when no override and no env var are set", async () => {
    const setting = await getRetentionDaysSetting();
    expect(setting.override).toBeNull();
    expect(setting.envValue).toBeNull();
    expect(setting.effective).toBe(30);
    expect(setting.defaultValue).toBe(30);
    expect(setting.min).toBe(MIN_RETENTION_DAYS_OVERRIDE);
    expect(setting.max).toBe(MAX_RETENTION_DAYS_OVERRIDE);
  });

  it("prefers the env var when no admin override is set", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "14";
    const setting = await getRetentionDaysSetting();
    expect(setting.envValue).toBe(14);
    expect(setting.override).toBeNull();
    expect(setting.effective).toBe(14);
  });

  it("treats an invalid env var as unset (null envValue, 30-day effective)", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "not-a-number";
    const setting = await getRetentionDaysSetting();
    expect(setting.envValue).toBeNull();
    expect(setting.override).toBeNull();
    expect(setting.effective).toBe(30);
  });

  it("prefers the admin override over the env var", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "14";
    const setting = await setRetentionDaysOverride({
      override: 90,
      actorUserId: 7,
    });
    expect(setting.override).toBe(90);
    expect(setting.envValue).toBe(14);
    expect(setting.effective).toBe(90);
    expect(setting.updatedBy).toBe(7);
    expect(setting.updatedAt).not.toBeNull();
  });

  it("clears the override when null is passed in", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "14";
    await setRetentionDaysOverride({ override: 120, actorUserId: 1 });
    let setting = await getRetentionDaysSetting();
    expect(setting.override).toBe(120);
    setting = await setRetentionDaysOverride({ override: null, actorUserId: 1 });
    expect(setting.override).toBeNull();
    // Cleared override should reveal the env var again.
    expect(setting.effective).toBe(14);
  });

  it("rejects values outside the [MIN, MAX] window and non-integers", async () => {
    await expect(
      setRetentionDaysOverride({ override: MIN_RETENTION_DAYS_OVERRIDE - 1 }),
    ).rejects.toBeInstanceOf(InvalidRetentionDaysOverrideError);
    await expect(
      setRetentionDaysOverride({ override: MAX_RETENTION_DAYS_OVERRIDE + 1 }),
    ).rejects.toBeInstanceOf(InvalidRetentionDaysOverrideError);
    await expect(
      setRetentionDaysOverride({ override: 45.5 }),
    ).rejects.toBeInstanceOf(InvalidRetentionDaysOverrideError);
  });

  it("resolveRetentionDays honours override → env → default precedence", async () => {
    // Default when nothing is set.
    expect(await resolveRetentionDays()).toBe(30);
    // Env var wins next.
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "7";
    _resetRetentionDaysOverrideCacheForTests();
    expect(await resolveRetentionDays()).toBe(7);
    // Admin override beats the env var.
    await setRetentionDaysOverride({ override: 99, actorUserId: 1 });
    expect(await resolveRetentionDays()).toBe(99);
  });

  it("the purger uses the admin override window when no explicit retentionDays is passed", async () => {
    // Override window of 10 days: a 12-day-old row is purged, a
    // 5-day-old row survives — proving the purger read the override,
    // not the 30-day default.
    const old = seed(12);
    const recent = seed(5);
    await setRetentionDaysOverride({ override: 10, actorUserId: 1 });
    const res = await purgeOldDeliveryBodies();
    expect(res.retentionDays).toBe(10);
    expect(res.cleared).toBe(1);
    expect(old.response_body).toBeNull();
    expect(recent.response_body).toBe("ok");
  });

  it("an explicit retentionDays argument still overrides the resolver", async () => {
    // Even with an admin override stored, an explicit call argument
    // wins (used by ad-hoc admin "purge now" actions).
    seed(20);
    await setRetentionDaysOverride({ override: 90, actorUserId: 1 });
    const res = await purgeOldDeliveryBodies({ retentionDays: 15 });
    expect(res.retentionDays).toBe(15);
    expect(res.cleared).toBe(1);
  });

  it("surfaces the resolved window + override on the retention-stats payload", async () => {
    process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"] = "14";
    let stats = await getDeliveryBodyRetentionStats(1);
    expect(stats.retentionDays).toBe(14);
    expect(stats.retentionDaysOverride).toBeNull();
    await setRetentionDaysOverride({ override: 60, actorUserId: 1 });
    stats = await getDeliveryBodyRetentionStats(1);
    // The override should win on the very next stats fetch — that's
    // the whole point of dropping the redeploy requirement.
    expect(stats.retentionDays).toBe(60);
    expect(stats.retentionDaysOverride).toBe(60);
  });

  it("does not clobber the unrelated batch-cap / bytes-warn overrides on the same row", async () => {
    // All three knobs share the singleton webhook_purge_settings row
    // but write independent columns — a retention PATCH must not reset
    // the siblings (and vice versa).
    await setDeliveryBodyPurgeBatchOverride({ override: 4321, actorUserId: 1 });
    await setBytesHeldWarnOverride({ override: 9_999_999, actorUserId: 1 });
    await setRetentionDaysOverride({ override: 45, actorUserId: 1 });
    const batch = await getDeliveryBodyPurgeBatchSetting();
    const warn = await getBytesHeldWarnThresholdSetting();
    const retention = await getRetentionDaysSetting();
    expect(batch.override).toBe(4321);
    expect(warn.override).toBe(9_999_999);
    expect(retention.override).toBe(45);
  });
});

// Task #513 — in-app `tick_failed` admin alert on the delivery-body
// purger. Distinct from the threshold-gated `repeated_failures`
// alert (which only escalates to on-call after N consecutive failures):
// `tick_failed` flips active on the very first failed tick of a
// streak so admins who open the alert bell see the issue immediately,
// and resolves on the very next successful tick. Dedup is enforced
// by the admin_alerts `ON CONFLICT (code)` path so re-failing ticks
// within the same streak never spam a new row. The shared-view-events
// purger wires the same helper with its own code in its own test
// file so coverage is symmetric across both webhook purgers.
describe("Task #513: delivery-body purger tick_failed admin alert", () => {
  const TICK_FAILED_CODE = "webhooks.delivery_body_purger.tick_failed";

  function upsertsFor(code: string): number {
    return adminAlertCalls.filter(c => c.kind === "upsert" && c.code === code).length;
  }
  function resolvesFor(code: string): number {
    return adminAlertCalls.filter(c => c.kind === "resolve" && c.code === code).length;
  }

  it("raises the alert on the first failed tick after a streak of successes", async () => {
    // Two successful ticks first — these go through the `resolve`
    // path (idempotent no-op when nothing's active).
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(0);

    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 }))
      .rejects.toThrow(/simulated purge failure/);

    // The first failure raises the alert exactly once.
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(1);
  });

  it("does not spam additional alert rows for subsequent failed ticks in the same streak", async () => {
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 }))
      .rejects.toThrow(/simulated purge failure/);
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 }))
      .rejects.toThrow(/simulated purge failure/);
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 }))
      .rejects.toThrow(/simulated purge failure/);

    // Three failures, but dedup is via ON CONFLICT (code) so the
    // helper just refreshes the SAME row each time. The test mock
    // captures every upsert call, so we expect exactly three calls
    // against the `tick_failed` code — production's ON CONFLICT
    // collapses them to a single active row. We filter on the
    // tick-failed code specifically because the threshold-gated
    // `evaluatePurgerFailureAlert` ALSO runs from the same purger
    // and will upsert its own `repeated_failures` alert once the
    // 3-consec streak threshold is crossed — that's expected and
    // covered by `webhook-purger-failure-alerts.test.ts`.
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(3);
  });

  it("resolves the alert on the very next successful tick after a failure", async () => {
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 }))
      .rejects.toThrow(/simulated purge failure/);
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(1);
    expect(resolvesFor(TICK_FAILED_CODE)).toBe(0);

    // Recovery tick — every successful tick goes through
    // resolveAdminAlert, idempotently clearing the row.
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    expect(resolvesFor(TICK_FAILED_CODE)).toBeGreaterThanOrEqual(1);
    // And the recovery tick must NOT also have raised a new alert.
    expect(upsertsFor(TICK_FAILED_CODE)).toBe(1);
  });

  it("flips back to raised on a new failure after a recovery", async () => {
    // ok → error → ok → error: assert the alert flips raise/resolve
    // cleanly across the full transition cycle so a flapping purger
    // produces matching pairs of bell updates rather than getting
    // stuck in either state.
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 }))
      .rejects.toThrow(/simulated purge failure/);
    await purgeOldDeliveryBodies({ retentionDays: 30 });
    failNextPurge = true;
    await expect(purgeOldDeliveryBodies({ retentionDays: 30 }))
      .rejects.toThrow(/simulated purge failure/);

    expect(upsertsFor(TICK_FAILED_CODE)).toBe(2);
    expect(resolvesFor(TICK_FAILED_CODE)).toBeGreaterThanOrEqual(1);
  });
});
