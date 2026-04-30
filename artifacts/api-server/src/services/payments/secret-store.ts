/**
 * Thin wrapper around process.env that:
 *   1) validates the *name* of the env var matches a safe pattern (no
 *      `process.env[userInput]` injection),
 *   2) throws a structured error when the secret is missing — callers turn
 *      that into a 422 telling the admin which env var they need to set,
 *   3) never logs secret values.
 *
 * The DB stores only the *name* of the env var (e.g. "RAZORPAY_KEY_SECRET"),
 * not the value. This means:
 *   - rotating the secret is a Replit Secrets Manager operation; no DB
 *     migration, no app rebuild,
 *   - secrets never appear in DB backups, audit logs, or webhook payloads,
 *   - leaking the DB doesn't leak any keys.
 */

const SAFE_REF = /^[A-Z][A-Z0-9_]{2,63}$/;

export class MissingSecretError extends Error {
  readonly code = "MISSING_SECRET";
  constructor(public readonly envVar: string, message?: string) {
    super(message ?? `Required secret env var "${envVar}" is not set.`);
    this.name = "MissingSecretError";
  }
}

export class InvalidSecretRefError extends Error {
  readonly code = "INVALID_SECRET_REF";
  constructor(public readonly envVar: string) {
    super(
      `"${envVar}" is not a valid secret reference. Use uppercase letters, ` +
        `digits, and underscores only (e.g. RAZORPAY_KEY_SECRET).`,
    );
    this.name = "InvalidSecretRefError";
  }
}

/**
 * Read a secret by env-var name. Returns the value, or throws a structured
 * error the route layer can convert into a clear admin-facing message.
 */
export function readSecret(envVar: string): string {
  if (!SAFE_REF.test(envVar)) throw new InvalidSecretRefError(envVar);
  const v = process.env[envVar];
  if (!v || v.trim() === "") throw new MissingSecretError(envVar);
  return v;
}

/**
 * Non-throwing variant: returns null if the secret is unset. Used for
 * fail-closed checks like "is this gateway actually usable right now?"
 * without surfacing exceptions.
 */
export function readSecretOptional(envVar: string): string | null {
  if (!SAFE_REF.test(envVar)) return null;
  const v = process.env[envVar];
  return v && v.trim() !== "" ? v : null;
}

export function isValidSecretRef(envVar: string): boolean {
  return SAFE_REF.test(envVar);
}

/**
 * Mask a key for safe display, e.g. "rzp_test_AbcDef1234" → "rzp_test_…1234".
 * Never mask a real secret with this — masking is a UX nicety for non-secret
 * key ids; the actual webhook/api secret should never be displayed at all.
 */
export function maskKeyId(keyId: string | null | undefined): string {
  if (!keyId) return "";
  if (keyId.length <= 8) return "…";
  const tail = keyId.slice(-4);
  const head = keyId.slice(0, Math.min(10, keyId.length - 4));
  return `${head}…${tail}`;
}
