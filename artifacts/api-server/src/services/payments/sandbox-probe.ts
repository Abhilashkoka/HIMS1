/**
 * Sandbox probe outcomes (Task #862).
 *
 * The runbook at `docs/runbooks/payments-sandbox-probe.md` and the one-shot
 * helper `scripts/src/payments-sandbox-probe.ts` walk an operator through the
 * full PayU/PhonePe sandbox happy-path (verify → create order → pay → capture
 * webhook → partial refund → refund webhook) before a tenant flips a gateway
 * from `test` to `live`. Nothing used to *enforce* that the probe ran — an
 * admin could edit the settings row straight to `mode: "live"` without ever
 * having proved the gateway works end-to-end.
 *
 * This module records each successful probe (operator, timestamp, captured +
 * refunded amounts), scoped to the gateway settings row, and classifies the
 * most recent probe as `fresh` / `stale` / `missing` so the PUT guard in
 * `routes/payments.ts` can refuse the live-mode switch when no fresh probe
 * exists.
 *
 * Money convention mirrors the rest of payments: integer minor units
 * (paise/cents).
 *
 * Table creation follows the lazy `CREATE TABLE IF NOT EXISTS` pattern used by
 * other recently-added tables (e.g. `crm_followup_digest_log`) so deployments
 * that haven't run the (currently blocked) Drizzle migration pipeline still
 * get the enforcement for free.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

/**
 * Gateways for which a sandbox probe is *required* before going live. These
 * are the gateways the runbook + probe script actually exercise over the wire
 * (PayU & PhonePe). Razorpay and Stripe ship with their own mature hosted
 * flows and have no sandbox-probe path, so we don't gate them here — doing so
 * would permanently lock them out of live mode.
 */
export const PROBE_REQUIRED_GATEWAYS: ReadonlySet<string> = new Set(["payu", "phonepe"]);

export function isProbeRequiredGateway(gateway: string): boolean {
  return PROBE_REQUIRED_GATEWAYS.has(gateway);
}

const DEFAULT_MAX_AGE_DAYS = 30;

/**
 * Freshness threshold in days. Configurable via
 * `PAYMENTS_SANDBOX_PROBE_MAX_AGE_DAYS`. A probe older than this is `stale`
 * and no longer satisfies the live-mode guard. Falls back to 30 days for an
 * unset / malformed value.
 */
export function probeFreshnessThresholdDays(): number {
  const raw = process.env.PAYMENTS_SANDBOX_PROBE_MAX_AGE_DAYS?.trim();
  if (!raw) return DEFAULT_MAX_AGE_DAYS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_AGE_DAYS;
  return Math.floor(n);
}

export interface SandboxProbeRow {
  id: number;
  settingsId: number | null;
  orgId: number;
  branchId: number | null;
  gateway: string;
  operatorId: number | null;
  operatorName: string | null;
  currency: string;
  capturedAmount: number;
  refundedAmount: number;
  intentId: number | null;
  notes: string | null;
  createdAt: string;
}

export type ProbeFreshness = "fresh" | "stale" | "missing";

export interface ProbeStatus {
  status: ProbeFreshness;
  thresholdDays: number;
  last: SandboxProbeRow | null;
  /** Whole days since the last probe (null when no probe exists). */
  ageDays: number | null;
}

let probeTableReady: Promise<void> | null = null;

/**
 * Idempotently ensures `payments_sandbox_probes` exists. Mirrors the lazy
 * table-creation pattern used elsewhere so it works even if migrations are
 * behind.
 */
export function ensureSandboxProbesTable(): Promise<void> {
  if (!probeTableReady) {
    probeTableReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS payments_sandbox_probes (
          id              SERIAL PRIMARY KEY,
          settings_id     INTEGER,
          org_id          INTEGER NOT NULL,
          branch_id       INTEGER,
          gateway         VARCHAR(30) NOT NULL,
          operator_id     INTEGER,
          operator_name   TEXT,
          currency        VARCHAR(10) NOT NULL DEFAULT 'INR',
          captured_amount BIGINT NOT NULL DEFAULT 0,
          refunded_amount BIGINT NOT NULL DEFAULT 0,
          intent_id       INTEGER,
          notes           TEXT,
          created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await db.execute(sql`
        CREATE INDEX IF NOT EXISTS payments_sandbox_probes_by_scope
          ON payments_sandbox_probes (org_id, branch_id, gateway, created_at DESC)
      `);
    })().catch((err) => {
      probeTableReady = null;
      throw err;
    });
  }
  return probeTableReady;
}

function rowFrom(raw: Record<string, unknown>): SandboxProbeRow {
  return {
    id: Number(raw.id),
    settingsId: raw.settings_id == null ? null : Number(raw.settings_id),
    orgId: Number(raw.org_id),
    branchId: raw.branch_id == null ? null : Number(raw.branch_id),
    gateway: String(raw.gateway),
    operatorId: raw.operator_id == null ? null : Number(raw.operator_id),
    operatorName: raw.operator_name == null ? null : String(raw.operator_name),
    currency: String(raw.currency),
    capturedAmount: Number(raw.captured_amount),
    refundedAmount: Number(raw.refunded_amount),
    intentId: raw.intent_id == null ? null : Number(raw.intent_id),
    notes: raw.notes == null ? null : String(raw.notes),
    createdAt:
      raw.created_at instanceof Date
        ? raw.created_at.toISOString()
        : String(raw.created_at),
  };
}

export interface ProbeScope {
  orgId: number;
  branchId: number | null;
  gateway: string;
}

export interface RecordProbeInput extends ProbeScope {
  settingsId?: number | null;
  operatorId?: number | null;
  operatorName?: string | null;
  currency?: string;
  capturedAmount: number;
  refundedAmount: number;
  intentId?: number | null;
  notes?: string | null;
}

/**
 * Persist a successful sandbox probe outcome, scoped to a gateway settings
 * row. Captured/refunded amounts are integer minor units.
 */
export async function recordSandboxProbe(input: RecordProbeInput): Promise<SandboxProbeRow> {
  await ensureSandboxProbesTable();
  const captured = Number(input.capturedAmount);
  const refunded = Number(input.refundedAmount);
  if (!Number.isInteger(captured) || captured < 0) {
    throw new Error(`capturedAmount must be a non-negative integer in minor units. Got: ${input.capturedAmount}`);
  }
  if (!Number.isInteger(refunded) || refunded < 0) {
    throw new Error(`refundedAmount must be a non-negative integer in minor units. Got: ${input.refundedAmount}`);
  }
  const res = await db.execute(sql`
    INSERT INTO payments_sandbox_probes (
      settings_id, org_id, branch_id, gateway, operator_id, operator_name,
      currency, captured_amount, refunded_amount, intent_id, notes
    ) VALUES (
      ${input.settingsId ?? null}, ${input.orgId}, ${input.branchId ?? null}, ${input.gateway},
      ${input.operatorId ?? null}, ${input.operatorName ?? null},
      ${(input.currency ?? "INR").toUpperCase()}, ${captured}, ${refunded},
      ${input.intentId ?? null}, ${input.notes ?? null}
    ) RETURNING *
  `);
  const raw = (res as { rows?: Record<string, unknown>[] }).rows?.[0];
  if (!raw) throw new Error("Failed to insert sandbox probe row.");
  return rowFrom(raw);
}

/**
 * Most recent probe for a scope (org + branch + gateway). Branch `null`
 * matches the org-wide settings row. Returns null when no probe exists.
 */
export async function getLatestSandboxProbe(scope: ProbeScope): Promise<SandboxProbeRow | null> {
  await ensureSandboxProbesTable();
  const branchCond =
    scope.branchId == null
      ? sql`branch_id IS NULL`
      : sql`branch_id = ${scope.branchId}`;
  const res = await db.execute(sql`
    SELECT * FROM payments_sandbox_probes
    WHERE org_id = ${scope.orgId} AND gateway = ${scope.gateway} AND ${branchCond}
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `);
  const raw = (res as { rows?: Record<string, unknown>[] }).rows?.[0];
  return raw ? rowFrom(raw) : null;
}

/**
 * Probe history for a scope, newest first.
 */
export async function listSandboxProbes(scope: ProbeScope, limit = 20): Promise<SandboxProbeRow[]> {
  await ensureSandboxProbesTable();
  const branchCond =
    scope.branchId == null
      ? sql`branch_id IS NULL`
      : sql`branch_id = ${scope.branchId}`;
  const capped = Math.min(Math.max(Math.floor(limit), 1), 100);
  const res = await db.execute(sql`
    SELECT * FROM payments_sandbox_probes
    WHERE org_id = ${scope.orgId} AND gateway = ${scope.gateway} AND ${branchCond}
    ORDER BY created_at DESC, id DESC
    LIMIT ${capped}
  `);
  const rows = (res as { rows?: Record<string, unknown>[] }).rows ?? [];
  return rows.map(rowFrom);
}

/**
 * Classify a probe (or the absence of one) against the freshness threshold.
 */
export function classifyProbe(
  last: SandboxProbeRow | null,
  thresholdDays = probeFreshnessThresholdDays(),
  now: Date = new Date(),
): ProbeStatus {
  if (!last) {
    return { status: "missing", thresholdDays, last: null, ageDays: null };
  }
  const created = new Date(last.createdAt).getTime();
  const ageMs = Math.max(0, now.getTime() - created);
  const ageDays = Math.floor(ageMs / (24 * 60 * 60 * 1000));
  const status: ProbeFreshness = ageDays <= thresholdDays ? "fresh" : "stale";
  return { status, thresholdDays, last, ageDays };
}

/**
 * Convenience: fetch + classify in one call.
 */
export async function getProbeStatus(scope: ProbeScope): Promise<ProbeStatus> {
  const last = await getLatestSandboxProbe(scope);
  return classifyProbe(last);
}
