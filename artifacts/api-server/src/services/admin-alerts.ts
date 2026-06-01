import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import emitter from "../realtime/realtimeEmitter";

export const ADMIN_ALERTS_CHANNEL = "admin_alerts";

/**
 * Lightweight in-app alert center for org/super admins.
 *
 * Alerts are keyed by a stable `code` so a recurring producer can call
 * `upsertAdminAlert` repeatedly without creating duplicate rows. When the
 * underlying condition clears, callers should call `resolveAdminAlert` so
 * the alert disappears from the notification list.
 *
 * Storage is intentionally simple — a single table created on first use so
 * this service can be dropped in without a separate Drizzle migration.
 */

let tableReady: Promise<void> | null = null;

function ensureTable(): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS admin_alerts (
          code            TEXT PRIMARY KEY,
          title           TEXT NOT NULL,
          severity        TEXT NOT NULL DEFAULT 'warning',
          payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
          status          TEXT NOT NULL DEFAULT 'active',
          first_raised_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          resolved_at     TIMESTAMPTZ
        )
      `);
      // Lazy migration: add nullable org_id so org-scoped alerts (e.g. AP
      // invoice override) can be filtered to their tenant by read paths.
      // NULL means "global" (legacy alerts produced before multi-tenant
      // tagging existed continue to surface to all admins).
      await db.execute(sql`
        ALTER TABLE admin_alerts ADD COLUMN IF NOT EXISTS org_id INTEGER
      `);
      // Lazy migration: capture who acknowledged the alert so the inbox has
      // a permanent audit trail (combined with the existing resolved_at
      // timestamp). Both columns are nullable to remain backwards-compatible
      // with rows resolved by background services without a user context.
      await db.execute(sql`
        ALTER TABLE admin_alerts ADD COLUMN IF NOT EXISTS resolved_by INTEGER
      `);
      await db.execute(sql`
        ALTER TABLE admin_alerts ADD COLUMN IF NOT EXISTS resolved_by_username TEXT
      `);
      // Lazy migration: capture who re-opened a previously resolved alert
      // (and when) so admins can recover an alert that was acknowledged by
      // mistake — e.g. during a bulk "select all" dismiss — while keeping a
      // permanent audit trail of the re-open. All nullable to remain
      // backwards-compatible with rows that were never re-opened.
      await db.execute(sql`
        ALTER TABLE admin_alerts ADD COLUMN IF NOT EXISTS reopened_by INTEGER
      `);
      await db.execute(sql`
        ALTER TABLE admin_alerts ADD COLUMN IF NOT EXISTS reopened_by_username TEXT
      `);
      await db.execute(sql`
        ALTER TABLE admin_alerts ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS admin_alerts_status_idx
          ON admin_alerts(status)
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS admin_alerts_org_idx
          ON admin_alerts(org_id)
      `);
    })().catch(err => {
      tableReady = null;
      throw err;
    });
  }
  return tableReady;
}

export interface AdminAlertInput {
  code: string;
  title: string;
  severity?: "info" | "warning" | "critical";
  payload?: Record<string, unknown>;
  /**
   * Tenant scope for the alert. Pass the caller's `orgId` when the alert
   * carries org-scoped data (supplier names, invoice details, etc.) so read
   * paths can filter it to that tenant. Omit (NULL) only for genuinely
   * cross-tenant infra alerts.
   */
  orgId?: number | null;
}

export async function upsertAdminAlert(input: AdminAlertInput): Promise<void> {
  await ensureTable();
  const severity = input.severity ?? "warning";
  const payload = JSON.stringify(input.payload ?? {});
  const orgId = input.orgId ?? null;
  await db.execute(sql`
    INSERT INTO admin_alerts (code, title, severity, payload, status, org_id, first_raised_at, last_seen_at, resolved_at)
    VALUES (${input.code}, ${input.title}, ${severity}, ${payload}::jsonb, 'active', ${orgId}, NOW(), NOW(), NULL)
    ON CONFLICT (code) DO UPDATE SET
      title           = EXCLUDED.title,
      severity        = EXCLUDED.severity,
      payload         = EXCLUDED.payload,
      org_id          = EXCLUDED.org_id,
      status          = 'active',
      last_seen_at    = NOW(),
      resolved_at     = NULL,
      first_raised_at = CASE
        WHEN admin_alerts.status = 'active' THEN admin_alerts.first_raised_at
        ELSE NOW()
      END
  `);
  emitter.emitChange(ADMIN_ALERTS_CHANNEL, {
    action: "upsert",
    code: input.code,
    severity,
    orgId,
  });
}

export interface AdminAlertResolver {
  userId: number;
  username?: string | null;
}

/**
 * Resolve an active alert by code.
 *
 * Tenant scope mirrors `listActiveAdminAlerts` / `resolveAdminAlertsBulk`:
 *   - `orgId: number` — also resolves untagged (`org_id IS NULL`) infra
 *     alerts so admins of that tenant can clear them.
 *   - `orgId: null` — only resolves untagged alerts (legacy admin tokens
 *     with no org context fail closed and cannot acknowledge another
 *     tenant's org-scoped alerts).
 *   - `opts` omitted — global resolve, used only by background services
 *     that genuinely have no request context (e.g. when a producer
 *     auto-clears its own alert because the underlying condition
 *     resolved).
 *
 * Returns `true` when an active row was flipped to resolved, `false`
 * when no matching active row existed (idempotent no-op).
 */
export async function resolveAdminAlert(
  code: string,
  opts?: {
    orgId: number | null;
    resolvedBy?: AdminAlertResolver;
  },
): Promise<boolean> {
  await ensureTable();
  const resolvedBy = opts?.resolvedBy?.userId ?? null;
  const resolvedByUsername = opts?.resolvedBy?.username ?? null;
  const orgClause = opts === undefined
    ? sql``
    : opts.orgId === null
      ? sql`AND org_id IS NULL`
      : sql`AND (org_id IS NULL OR org_id = ${opts.orgId})`;
  const r = await db.execute(sql`
    UPDATE admin_alerts
       SET status = 'resolved',
           resolved_at = NOW(),
           resolved_by = ${resolvedBy},
           resolved_by_username = ${resolvedByUsername}
     WHERE code = ${code} AND status = 'active'
       ${orgClause}
  `);
  const resolved = (r.rowCount ?? 0) > 0;
  if (resolved) {
    emitter.emitChange(ADMIN_ALERTS_CHANNEL, {
      action: "resolve",
      code,
    });
  }
  return resolved;
}

/**
 * Bulk-resolve active alerts. Selection is the intersection of `codes`
 * and `kind` (when both provided). Tenant scoping matches
 * `resolveAdminAlert` / `listActiveAdminAlerts`. Returns the codes that
 * were actually flipped (caller-supplied codes that were already
 * resolved or out of tenant scope are silently dropped). At least one
 * of `codes`/`kind` must be provided.
 */
export async function resolveAdminAlertsBulk(opts: {
  codes?: readonly string[];
  kind?: string;
  orgId: number | null;
  resolvedBy?: AdminAlertResolver;
}): Promise<string[]> {
  await ensureTable();
  const codes = (opts.codes ?? []).filter(c => typeof c === "string" && c.length > 0);
  const kind = opts.kind && opts.kind.length > 0 ? opts.kind : null;
  if (codes.length === 0 && kind === null) {
    return [];
  }
  const resolvedById = opts.resolvedBy?.userId ?? null;
  const resolvedByUsername = opts.resolvedBy?.username ?? null;
  const orgClause = opts.orgId === null
    ? sql`org_id IS NULL`
    : sql`(org_id IS NULL OR org_id = ${opts.orgId})`;
  // `code IN (...)` with each code as its own bound parameter — drizzle's
  // sql template does not coerce a JS string[] into a Postgres text[].
  const codeClause = codes.length > 0
    ? sql`AND code IN (${sql.join(codes.map(c => sql`${c}`), sql`, `)})`
    : sql``;
  const kindClause = kind !== null
    ? sql`AND payload->>'kind' = ${kind}`
    : sql``;
  const r = await db.execute(sql`
    UPDATE admin_alerts
       SET status = 'resolved',
           resolved_at = NOW(),
           resolved_by = ${resolvedById},
           resolved_by_username = ${resolvedByUsername}
     WHERE status = 'active'
       AND ${orgClause}
       ${codeClause}
       ${kindClause}
     RETURNING code
  `);
  const resolvedCodes = r.rows.map(row => String((row as { code: string }).code));
  if (resolvedCodes.length > 0) {
    emitter.emitChange(ADMIN_ALERTS_CHANNEL, {
      action: "resolve_bulk",
      codes: resolvedCodes,
    });
  }
  return resolvedCodes;
}

/**
 * Re-open a previously resolved alert by code, flipping it back to
 * `status='active'` so it returns to the inbox. Use this to recover an
 * alert that was acknowledged by mistake (e.g. cleared via "select all").
 *
 * Tenant scope mirrors `resolveAdminAlert`:
 *   - `orgId: number` — also re-opens untagged (`org_id IS NULL`) infra
 *     alerts so admins of that tenant can recover them.
 *   - `orgId: null` — only re-opens untagged alerts (legacy admin tokens
 *     with no org context fail closed).
 *
 * Only rows currently in `status='resolved'` are eligible, so the call is
 * idempotent — re-opening an already-active alert (or one outside the
 * caller's tenant) is a no-op. `resolved_by`/`resolved_at` are preserved
 * as the dismissal audit record; `reopened_by`/`reopened_at` record the
 * recovery. Returns `true` when a resolved row was flipped back to active.
 */
export async function reopenAdminAlert(
  code: string,
  opts: {
    orgId: number | null;
    reopenedBy?: AdminAlertResolver;
  },
): Promise<boolean> {
  await ensureTable();
  const reopenedBy = opts.reopenedBy?.userId ?? null;
  const reopenedByUsername = opts.reopenedBy?.username ?? null;
  const orgClause = opts.orgId === null
    ? sql`AND org_id IS NULL`
    : sql`AND (org_id IS NULL OR org_id = ${opts.orgId})`;
  const r = await db.execute(sql`
    UPDATE admin_alerts
       SET status = 'active',
           last_seen_at = NOW(),
           reopened_by = ${reopenedBy},
           reopened_by_username = ${reopenedByUsername},
           reopened_at = NOW()
     WHERE code = ${code} AND status = 'resolved'
       ${orgClause}
  `);
  const reopened = (r.rowCount ?? 0) > 0;
  if (reopened) {
    emitter.emitChange(ADMIN_ALERTS_CHANNEL, {
      action: "reopen",
      code,
    });
  }
  return reopened;
}

export interface AdminAlertRow {
  code: string;
  title: string;
  severity: string;
  payload: Record<string, unknown>;
  status: string;
  orgId: number | null;
  firstRaisedAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
}

export interface ResolvedAdminAlertRow extends AdminAlertRow {
  resolvedBy: number | null;
  resolvedByUsername: string | null;
}

/**
 * List resolved (acknowledged) admin alerts so finance/admin leadership can
 * see "who cleared what, and when" without raw SQL. Pairs the existing
 * `resolved_at` timestamp with the `resolved_by`/`resolved_by_username`
 * columns stamped by the dismiss/bulk-dismiss endpoints.
 *
 * Tenant scoping mirrors `listActiveAdminAlerts`:
 *   - `orgId: number` — untagged (`org_id IS NULL`) alerts OR alerts for the
 *     caller's tenant.
 *   - `orgId: null` — only untagged alerts (legacy tokens fail closed).
 *
 * Optional filters:
 *   - `kind` — match `payload->>'kind'` (e.g. "ap_invoice_override").
 *   - `search` — case-insensitive substring match on code, title, or the
 *     acknowledging username.
 *   - `limit` / `offset` — pagination (limit clamped 1..200, default 50).
 *
 * Ordered most-recently-resolved first. Returns one extra row beyond the
 * requested page is NOT done here; callers should request `limit + 1` if they
 * want a cheap "has more" probe, or rely on the returned length.
 */
export async function listResolvedAdminAlerts(opts: {
  orgId: number | null;
  kind?: string | null;
  search?: string | null;
  limit?: number;
  offset?: number;
}): Promise<ResolvedAdminAlertRow[]> {
  await ensureTable();
  const limitRaw = Number(opts.limit);
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 200) : 50;
  const offsetRaw = Number(opts.offset);
  const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;

  const orgClause = opts.orgId === null
    ? sql`AND org_id IS NULL`
    : sql`AND (org_id IS NULL OR org_id = ${opts.orgId})`;

  const kind = opts.kind && opts.kind.length > 0 ? opts.kind : null;
  const kindClause = kind !== null ? sql`AND payload->>'kind' = ${kind}` : sql``;

  const search = opts.search && opts.search.trim().length > 0 ? opts.search.trim() : null;
  const searchClause = search !== null
    ? sql`AND (code ILIKE ${"%" + search + "%"} OR title ILIKE ${"%" + search + "%"} OR COALESCE(resolved_by_username, '') ILIKE ${"%" + search + "%"})`
    : sql``;

  const r = await db.execute(sql`
    SELECT code, title, severity, payload, status, org_id,
           first_raised_at, last_seen_at, resolved_at,
           resolved_by, resolved_by_username
      FROM admin_alerts
     WHERE status = 'resolved' AND resolved_at IS NOT NULL
       ${orgClause}
       ${kindClause}
       ${searchClause}
     ORDER BY resolved_at DESC
     LIMIT ${limit} OFFSET ${offset}
  `);

  return r.rows.map(row => {
    const x = row as Record<string, unknown>;
    return {
      code: String(x.code),
      title: String(x.title),
      severity: String(x.severity),
      payload: (x.payload as Record<string, unknown>) ?? {},
      status: String(x.status),
      orgId: x.org_id == null ? null : Number(x.org_id),
      firstRaisedAt: new Date(x.first_raised_at as string | Date).toISOString(),
      lastSeenAt: new Date(x.last_seen_at as string | Date).toISOString(),
      resolvedAt: x.resolved_at ? new Date(x.resolved_at as string | Date).toISOString() : null,
      resolvedBy: x.resolved_by == null ? null : Number(x.resolved_by),
      resolvedByUsername: x.resolved_by_username == null ? null : String(x.resolved_by_username),
    };
  });
}

/**
 * List active admin alerts.
 *
 * Scoping rules (fail-closed for request paths):
 * - `listActiveAdminAlerts()` — no `opts` at all: returns EVERY active alert
 *   regardless of tenant. Reserved for background tasks that have no request
 *   context (e.g. the email digest scheduler).
 * - `listActiveAdminAlerts({ orgId: number })` — returns alerts whose
 *   `org_id IS NULL` (genuinely cross-tenant infra alerts) OR whose
 *   `org_id` matches the caller's tenant.
 * - `listActiveAdminAlerts({ orgId: null })` — returns ONLY untagged
 *   (`org_id IS NULL`) alerts. Use this when a request reaches the inbox
 *   without an org context (legacy tokens) so org-scoped finance/HR data
 *   never leaks to a caller whose tenant cannot be determined.
 */
export async function listActiveAdminAlerts(opts?: {
  orgId: number | null;
}): Promise<AdminAlertRow[]> {
  await ensureTable();
  const r = opts === undefined
    ? await db.execute(sql`
        SELECT code, title, severity, payload, status, org_id,
               first_raised_at, last_seen_at, resolved_at
          FROM admin_alerts
         WHERE status = 'active'
         ORDER BY first_raised_at DESC
      `)
    : opts.orgId === null
      ? await db.execute(sql`
          SELECT code, title, severity, payload, status, org_id,
                 first_raised_at, last_seen_at, resolved_at
            FROM admin_alerts
           WHERE status = 'active' AND org_id IS NULL
           ORDER BY first_raised_at DESC
        `)
      : await db.execute(sql`
          SELECT code, title, severity, payload, status, org_id,
                 first_raised_at, last_seen_at, resolved_at
            FROM admin_alerts
           WHERE status = 'active' AND (org_id IS NULL OR org_id = ${opts.orgId})
           ORDER BY first_raised_at DESC
        `);
  return r.rows.map(row => {
    const x = row as Record<string, unknown>;
    return {
      code: String(x.code),
      title: String(x.title),
      severity: String(x.severity),
      payload: (x.payload as Record<string, unknown>) ?? {},
      status: String(x.status),
      orgId: x.org_id == null ? null : Number(x.org_id),
      firstRaisedAt: new Date(x.first_raised_at as string | Date).toISOString(),
      lastSeenAt: new Date(x.last_seen_at as string | Date).toISOString(),
      resolvedAt: x.resolved_at ? new Date(x.resolved_at as string | Date).toISOString() : null,
    };
  });
}

export interface ResolvedAdminAlertRow extends AdminAlertRow {
  resolvedBy: number | null;
  resolvedByUsername: string | null;
}

/**
 * List recently resolved admin alerts so admins can re-open one that was
 * acknowledged by mistake. Ordered most-recently-resolved first and capped
 * to a recent window (default 7 days) plus a row limit, so the UI never has
 * to page through the full historical archive.
 *
 * Tenant scoping mirrors `listActiveAdminAlerts`:
 *   - `{ orgId: number }` — untagged (`org_id IS NULL`) alerts OR the
 *     caller's own tenant.
 *   - `{ orgId: null }` — ONLY untagged alerts (fail-closed for legacy
 *     tokens with no org context).
 */
export async function listRecentlyResolvedAdminAlerts(opts: {
  orgId: number | null;
  limit?: number;
  withinHours?: number;
}): Promise<ResolvedAdminAlertRow[]> {
  await ensureTable();
  const limitRaw = opts.limit ?? 50;
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 200) : 50;
  const withinHoursRaw = opts.withinHours ?? 24 * 7;
  const withinHours = Number.isFinite(withinHoursRaw) && withinHoursRaw > 0
    ? Math.min(Math.floor(withinHoursRaw), 24 * 90)
    : 24 * 7;
  const orgClause = opts.orgId === null
    ? sql`AND org_id IS NULL`
    : sql`AND (org_id IS NULL OR org_id = ${opts.orgId})`;
  const r = await db.execute(sql`
    SELECT code, title, severity, payload, status, org_id,
           first_raised_at, last_seen_at, resolved_at,
           resolved_by, resolved_by_username
      FROM admin_alerts
     WHERE status = 'resolved'
       AND resolved_at IS NOT NULL
       AND resolved_at >= NOW() - (${withinHours} * INTERVAL '1 hour')
       ${orgClause}
     ORDER BY resolved_at DESC
     LIMIT ${limit}
  `);
  return r.rows.map(row => {
    const x = row as Record<string, unknown>;
    return {
      code: String(x.code),
      title: String(x.title),
      severity: String(x.severity),
      payload: (x.payload as Record<string, unknown>) ?? {},
      status: String(x.status),
      orgId: x.org_id == null ? null : Number(x.org_id),
      firstRaisedAt: new Date(x.first_raised_at as string | Date).toISOString(),
      lastSeenAt: new Date(x.last_seen_at as string | Date).toISOString(),
      resolvedAt: x.resolved_at ? new Date(x.resolved_at as string | Date).toISOString() : null,
      resolvedBy: x.resolved_by == null ? null : Number(x.resolved_by),
      resolvedByUsername: x.resolved_by_username == null ? null : String(x.resolved_by_username),
    };
  });
}
