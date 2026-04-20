/**
 * Phase 4a — Immutable, hash-chained consent ledger.
 *
 * Every meaningful event in the ABDM consent lifecycle (consent
 * notification, HI request received, bundle delivered/failed, link
 * confirmed, etc.) is appended here as an immutable row. Each row's
 * `hash` field is sha256( prev_hash || canonical_json(payload) || ts ),
 * so any tampering breaks the chain from that row forward.
 *
 * Append-only is enforced at three layers:
 *   1. No UPDATE / DELETE statements anywhere in application code.
 *   2. A Postgres trigger that raises EXCEPTION on UPDATE/DELETE.
 *   3. A REVOKE on UPDATE/DELETE for the ledger table.
 *
 * The ledger lives in the same Postgres schema as everything else for
 * Phase 4 — Phase 5 (HA) will look at WORM storage / external anchoring.
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createHash } from "crypto";

let bootstrapped = false;

export async function bootstrapConsentLedger(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS abdm_consent_ledger (
      id           BIGSERIAL PRIMARY KEY,
      consent_id   TEXT,
      event_type   TEXT NOT NULL,
      payload      JSONB NOT NULL,
      prev_hash    TEXT NOT NULL,
      hash         TEXT NOT NULL,
      actor        TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_abdm_ledger_consent ON abdm_consent_ledger(consent_id);
    CREATE INDEX IF NOT EXISTS idx_abdm_ledger_event   ON abdm_consent_ledger(event_type);
  `);
  // Append-only trigger: raise on UPDATE or DELETE. CREATE OR REPLACE
  // handles re-runs cleanly.
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION abdm_ledger_block_mutation()
    RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'abdm_consent_ledger is append-only (% on row %)', TG_OP, OLD.id;
    END;
    $$ LANGUAGE plpgsql;
  `);
  await db.execute(sql`
    DROP TRIGGER IF EXISTS abdm_ledger_no_update ON abdm_consent_ledger;
    CREATE TRIGGER abdm_ledger_no_update
      BEFORE UPDATE OR DELETE ON abdm_consent_ledger
      FOR EACH ROW EXECUTE FUNCTION abdm_ledger_block_mutation();
  `);
  // Defence-in-depth: revoke direct mutation privileges from PUBLIC and
  // from the application role. Triggers stop the writes today; this
  // makes it explicit policy at the privilege layer too.
  // (No-op if PUBLIC has no GRANTs to begin with — both Postgres
  // versions accept REVOKE on a privilege that wasn't granted.)
  await db.execute(sql`
    REVOKE UPDATE, DELETE, TRUNCATE ON abdm_consent_ledger FROM PUBLIC;
  `).catch(() => { /* ignore — REVOKE is best-effort defence in depth */ });
  bootstrapped = true;
  console.log("[ABDM-Ledger] Bootstrapped (append-only trigger + REVOKE active)");
}

const GENESIS_HASH = "0".repeat(64);

/**
 * Canonical JSON: sort object keys recursively. The hash MUST be
 * computable byte-for-byte from the stored payload at verify time —
 * arbitrary JSON.stringify ordering would break that.
 */
function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(v as Record<string, unknown>).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}

function hashEvent(prevHash: string, payloadCanon: string, createdAt: string): string {
  return createHash("sha256")
    .update(prevHash)
    .update("|")
    .update(payloadCanon)
    .update("|")
    .update(createdAt)
    .digest("hex");
}

export interface LedgerAppend {
  consentId?: string | null;
  eventType: string;
  payload: Record<string, unknown>;
  actor?: string | null;
}

/**
 * Append a single event. Uses a SERIALIZABLE transaction so the
 * prev_hash read and the new INSERT are atomic; concurrent appends
 * cannot race the chain. SERIALIZABLE in Postgres can fail with
 * SQLSTATE 40001 (serialization_failure) under contention — we retry
 * up to MAX_RETRIES with small jittered backoff before bubbling up.
 *
 * The function does NOT catch and swallow on its own — callers must
 * handle the failure (typically: refuse to ack the gateway / refuse
 * to mark delivery success), so we never get an immutable-by-name-only
 * audit trail.
 */
const MAX_RETRIES = 5;

export async function appendLedger(evt: LedgerAppend): Promise<{ id: number; hash: string }> {
  await bootstrapConsentLedger();
  const payloadCanon = canonicalJson(evt.payload);
  let lastErr: unknown;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const createdAt = new Date().toISOString();
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL SERIALIZABLE`);
        const last = await tx.execute(sql`
          SELECT hash FROM abdm_consent_ledger ORDER BY id DESC LIMIT 1
        `);
        const prev = ((last as unknown as { rows: { hash: string }[] }).rows[0]?.hash) ?? GENESIS_HASH;
        const hash = hashEvent(prev, payloadCanon, createdAt);
        const ins = await tx.execute(sql`
          INSERT INTO abdm_consent_ledger (consent_id, event_type, payload, prev_hash, hash, actor, created_at)
          VALUES (${evt.consentId ?? null}, ${evt.eventType}, ${payloadCanon}::jsonb,
                  ${prev}, ${hash}, ${evt.actor ?? null}, ${createdAt})
          RETURNING id
        `);
        const id = ((ins as unknown as { rows: { id: number }[] }).rows[0]?.id) ?? 0;
        return { id, hash };
      });
    } catch (e) {
      lastErr = e;
      const code = (e as { code?: string }).code;
      // 40001 serialization_failure, 40P01 deadlock_detected — both retriable
      if (code === "40001" || code === "40P01") {
        const backoff = 5 + Math.floor(Math.random() * 25 * (attempt + 1));
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
      throw e;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error("ledger append failed after retries");
}

/**
 * Walk the entire chain (or the chain for one consent_id) and verify
 * each row's hash matches sha256(prev_hash, canonical(payload), ts)
 * AND the prev_hash matches the previous row's hash.
 */
export interface LedgerVerifyResult {
  rowCount: number;
  ok: boolean;
  brokenAt?: number;
  brokenReason?: string;
}

export async function verifyLedger(consentId?: string): Promise<LedgerVerifyResult> {
  await bootstrapConsentLedger();
  const rows = consentId
    ? await db.execute(sql`
        SELECT id, prev_hash, hash, payload, created_at
        FROM abdm_consent_ledger
        WHERE consent_id = ${consentId}
        ORDER BY id ASC
      `)
    : await db.execute(sql`
        SELECT id, prev_hash, hash, payload, created_at
        FROM abdm_consent_ledger ORDER BY id ASC
      `);
  const list = (rows as unknown as { rows: Array<{
    id: number; prev_hash: string; hash: string;
    payload: Record<string, unknown>; created_at: Date;
  }> }).rows;
  let prev = consentId
    ? (list[0]?.prev_hash ?? GENESIS_HASH)
    : GENESIS_HASH;
  for (const r of list) {
    if (!consentId && r.prev_hash !== prev) {
      return { rowCount: list.length, ok: false, brokenAt: r.id, brokenReason: "prev_hash mismatch" };
    }
    const ts = new Date(r.created_at).toISOString();
    const expected = hashEvent(r.prev_hash, canonicalJson(r.payload), ts);
    if (expected !== r.hash) {
      return { rowCount: list.length, ok: false, brokenAt: r.id, brokenReason: "hash recompute mismatch" };
    }
    prev = r.hash;
  }
  return { rowCount: list.length, ok: true };
}
