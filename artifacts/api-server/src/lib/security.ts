import crypto from "crypto";

const FALLBACK_SECRET = "fallback-dev-secret";
const MIN_SECRET_LEN = 32;

export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret === FALLBACK_SECRET) {
    const msg = `[SECURITY] SESSION_SECRET is not set or uses the fallback value. Refusing to start.`;
    console.error(msg);
    throw new Error(msg);
  }
  return secret;
}

export function assertSessionSecret(): void {
  const secret = getSessionSecret();
  const env = process.env.NODE_ENV ?? "development";
  if (secret.length < MIN_SECRET_LEN) {
    const msg = `[SECURITY] SESSION_SECRET must be at least ${MIN_SECRET_LEN} characters (got ${secret.length}).`;
    if (env === "production") {
      console.error(msg);
      throw new Error(msg);
    }
    console.warn(`[SECURITY][warn] ${msg}`);
  }
}

export function hashRefreshToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export const PASSWORD_POLICY = {
  minLength: 10,
  requireUpper: true,
  requireLower: true,
  requireDigit: true,
  requireSymbol: true,
  description:
    "At least 10 characters, including uppercase, lowercase, a digit, and a symbol.",
} as const;

export interface PasswordCheckResult {
  ok: boolean;
  errors: string[];
}

export function validatePassword(password: string, username?: string): PasswordCheckResult {
  const errors: string[] = [];
  const p = password ?? "";
  if (p.length < PASSWORD_POLICY.minLength)
    errors.push(`Must be at least ${PASSWORD_POLICY.minLength} characters.`);
  if (PASSWORD_POLICY.requireUpper && !/[A-Z]/.test(p))
    errors.push("Must contain at least one uppercase letter.");
  if (PASSWORD_POLICY.requireLower && !/[a-z]/.test(p))
    errors.push("Must contain at least one lowercase letter.");
  if (PASSWORD_POLICY.requireDigit && !/[0-9]/.test(p))
    errors.push("Must contain at least one digit.");
  if (PASSWORD_POLICY.requireSymbol && !/[^A-Za-z0-9]/.test(p))
    errors.push("Must contain at least one symbol.");
  if (username && p.toLowerCase().includes(username.toLowerCase()))
    errors.push("Must not contain your username.");
  const common = ["password", "admin123", "qwerty", "12345678", "welcome", "letmein"];
  if (common.some(c => p.toLowerCase().includes(c)))
    errors.push("Must not contain a common/leaked password fragment.");
  return { ok: errors.length === 0, errors };
}

/* Account lockout policy */
export const LOCKOUT_POLICY = {
  maxAttempts: 5,
  lockMinutes: 15,
} as const;

export function shouldLock(currentFailedAttempts: number): boolean {
  return currentFailedAttempts + 1 >= LOCKOUT_POLICY.maxAttempts;
}

export function lockUntil(): Date {
  return new Date(Date.now() + LOCKOUT_POLICY.lockMinutes * 60 * 1000);
}

export function isLocked(lockedUntil: Date | string | null | undefined): boolean {
  if (!lockedUntil) return false;
  const d = typeof lockedUntil === "string" ? new Date(lockedUntil) : lockedUntil;
  return d.getTime() > Date.now();
}

/* ------------------------------------------------------------------ */
/* MFA secret encryption (AES-256-GCM, key derived from SESSION_SECRET) */
/* ------------------------------------------------------------------ */

function mfaKey(): Buffer {
  const secret = getSessionSecret();
  return crypto.createHash("sha256").update(`mfa:${secret}`).digest();
}

export function encryptSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", mfaKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Invalid encrypted payload");
  const iv = Buffer.from(parts[1], "base64");
  const tag = Buffer.from(parts[2], "base64");
  const enc = Buffer.from(parts[3], "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", mfaKey(), iv, { authTagLength: 16 });
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

export function hashBackupCode(code: string): string {
  return crypto.createHash("sha256").update(code.replace(/\s+/g, "").toLowerCase()).digest("hex");
}

export function generateBackupCodes(count = 8): string[] {
  // 10-char codes, formatted XXXX-XXXX (excludes 0/O/1/I to avoid confusion)
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: count }, () => {
    const buf = crypto.randomBytes(8);
    let s = "";
    for (let i = 0; i < 8; i++) s += alphabet[buf[i] % alphabet.length];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}
