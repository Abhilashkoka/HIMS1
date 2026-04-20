import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { createHash, randomBytes, timingSafeEqual } from "crypto";

let bootstrapped = false;

export async function bootstrapApiKeys(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS public_api_keys (
      id            BIGSERIAL PRIMARY KEY,
      org_id        INTEGER NOT NULL,
      branch_id     INTEGER,
      name          TEXT NOT NULL,
      key_prefix    TEXT NOT NULL,
      key_hash      TEXT NOT NULL,
      scopes        TEXT[] NOT NULL DEFAULT '{}',
      created_by    INTEGER,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_used_at  TIMESTAMPTZ,
      revoked_at    TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS public_api_keys_prefix_idx ON public_api_keys (key_prefix) WHERE revoked_at IS NULL;
    CREATE INDEX IF NOT EXISTS public_api_keys_org_idx    ON public_api_keys (org_id);
  `);
  bootstrapped = true;
  console.log("[PublicAPI] api-keys table ready");
}

/**
 * Format: hims_<env>_<32 random b64url chars>
 * Stored: prefix (first 12 chars, indexed) + sha256 hash of full key.
 * Returned: full key — shown ONCE on creation, never recoverable.
 */
export function generateApiKey(envTag = "live"): { fullKey: string; prefix: string; hash: string } {
  const rand = randomBytes(24).toString("base64url");
  const fullKey = `hims_${envTag}_${rand}`;
  const prefix = fullKey.slice(0, 12);
  const hash = createHash("sha256").update(fullKey).digest("hex");
  return { fullKey, prefix, hash };
}

export async function createApiKey(opts: {
  orgId: number;
  branchId?: number | null;
  name: string;
  scopes: string[];
  createdBy?: number | null;
  envTag?: string;
}): Promise<{ id: number; fullKey: string; prefix: string }> {
  await bootstrapApiKeys();
  const { fullKey, prefix, hash } = generateApiKey(opts.envTag ?? "live");
  // Postgres array literal — caller-side scopes are pre-validated to
  // [a-z0-9:_*-] so we can safely build the literal without escaping.
  const scopesLit = `{${opts.scopes.join(",")}}`;
  const ins = await db.execute(sql`
    INSERT INTO public_api_keys (org_id, branch_id, name, key_prefix, key_hash, scopes, created_by)
    VALUES (${opts.orgId}, ${opts.branchId ?? null}, ${opts.name},
            ${prefix}, ${hash}, ${scopesLit}::text[], ${opts.createdBy ?? null})
    RETURNING id
  `);
  const id = (ins as unknown as { rows: { id: number }[] }).rows[0]!.id;
  return { id, fullKey, prefix };
}

/**
 * Revoke a key. The org_id constraint is REQUIRED — without it an
 * org_admin from one tenant could revoke another tenant's keys by ID.
 * Returns true iff a row was actually updated.
 */
export async function revokeApiKey(id: number, orgId: number): Promise<boolean> {
  const r = await db.execute(sql`
    UPDATE public_api_keys SET revoked_at = NOW()
    WHERE id = ${id} AND org_id = ${orgId} AND revoked_at IS NULL
    RETURNING id
  `);
  return ((r as unknown as { rows: unknown[] }).rows.length ?? 0) > 0;
}

export async function listApiKeys(orgId: number): Promise<Array<{
  id: number; name: string; prefix: string; scopes: string[];
  created_at: Date; last_used_at: Date | null; revoked_at: Date | null;
}>> {
  const rows = await db.execute(sql`
    SELECT id, name, key_prefix AS prefix, scopes, created_at, last_used_at, revoked_at
    FROM public_api_keys WHERE org_id = ${orgId} ORDER BY id DESC
  `);
  return (rows as unknown as { rows: Array<{
    id: number; name: string; prefix: string; scopes: string[];
    created_at: Date; last_used_at: Date | null; revoked_at: Date | null;
  }> }).rows;
}

export interface VerifiedKey {
  id: number;
  orgId: number;
  branchId: number | null;
  scopes: string[];
}

/**
 * Verify a presented API key. Constant-time hash comparison; index on
 * key_prefix narrows the candidate set so we don't scan the table.
 * Updates last_used_at on success (best-effort, no transaction).
 */
export async function verifyApiKey(presented: string): Promise<VerifiedKey | null> {
  if (!presented || !presented.startsWith("hims_") || presented.length < 16) return null;
  await bootstrapApiKeys();
  const prefix = presented.slice(0, 12);
  const presentedHash = createHash("sha256").update(presented).digest("hex");
  const rows = await db.execute(sql`
    SELECT id, org_id, branch_id, scopes, key_hash FROM public_api_keys
    WHERE key_prefix = ${prefix} AND revoked_at IS NULL
  `);
  const candidates = (rows as unknown as { rows: Array<{
    id: number; org_id: number; branch_id: number | null; scopes: string[]; key_hash: string;
  }> }).rows;
  for (const c of candidates) {
    const a = Buffer.from(c.key_hash, "hex");
    const b = Buffer.from(presentedHash, "hex");
    if (a.length === b.length && timingSafeEqual(a, b)) {
      // best-effort touch; failure here must not break the request
      void db.execute(sql`UPDATE public_api_keys SET last_used_at = NOW() WHERE id = ${c.id}`)
        .catch(() => undefined);
      return { id: c.id, orgId: c.org_id, branchId: c.branch_id, scopes: c.scopes ?? [] };
    }
  }
  return null;
}
