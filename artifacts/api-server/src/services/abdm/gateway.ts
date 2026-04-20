/**
 * ABDM Gateway HTTP client (Phase 3 batch 3b).
 *
 * Wraps the M2 (gateway) sessions/auth + on-discover / on-init / on-notify /
 * on-data-notify callbacks. Mirrors the Redis-/GCS-optional pattern: when the
 * gateway env vars are missing the client is a no-op stub that records the
 * intended call and returns success — code that depends on the gateway will
 * keep working in dev/test.
 *
 * Required env vars to enable real gateway calls:
 *   ABDM_GATEWAY_BASE_URL  (e.g. https://dev.abdm.gov.in/gateway)
 *   ABDM_CLIENT_ID
 *   ABDM_CLIENT_SECRET
 *
 * Token caching: M2 access tokens last 20 minutes; we re-mint at 18 min.
 */

interface SessionToken {
  accessToken: string;
  expiresAt: number; // epoch ms
}

let cachedToken: SessionToken | null = null;
const sentLog: Array<{ at: string; path: string; status: number; ok: boolean }> = [];

export function isGatewayConfigured(): boolean {
  return !!(
    process.env.ABDM_GATEWAY_BASE_URL &&
    process.env.ABDM_CLIENT_ID &&
    process.env.ABDM_CLIENT_SECRET
  );
}

async function fetchAccessToken(): Promise<string> {
  if (!isGatewayConfigured()) {
    throw new Error("ABDM gateway not configured");
  }
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.accessToken;
  }
  const url = `${process.env.ABDM_GATEWAY_BASE_URL}/v0.5/sessions`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      clientId: process.env.ABDM_CLIENT_ID,
      clientSecret: process.env.ABDM_CLIENT_SECRET,
      grantType: "client_credentials",
    }),
  });
  if (!res.ok) throw new Error(`ABDM session failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { accessToken: string; expiresIn?: number };
  cachedToken = {
    accessToken: body.accessToken,
    expiresAt: Date.now() + Math.min((body.expiresIn ?? 1200) - 120, 18 * 60) * 1000,
  };
  return cachedToken.accessToken;
}

/**
 * POST a callback payload back to the ABDM gateway. ABDM callbacks all share
 * the same envelope: requestId, timestamp, transactionId / requestId pointing
 * back to the original incoming request.
 */
export async function postToGateway(
  path: string,
  payload: Record<string, unknown>,
  correlationId?: string,
): Promise<{ ok: boolean; status: number; bodyText?: string }> {
  if (!isGatewayConfigured()) {
    sentLog.unshift({
      at: new Date().toISOString(),
      path,
      status: 0,
      ok: true,
    });
    sentLog.length = Math.min(sentLog.length, 100);
    console.log(`[ABDM] (stub) POST ${path} payload-keys=${Object.keys(payload).join(",")}`);
    return { ok: true, status: 0 };
  }
  const token = await fetchAccessToken();
  const url = `${process.env.ABDM_GATEWAY_BASE_URL}${path}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
  };
  if (correlationId) headers["X-CM-ID"] = correlationId;
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload) });
  const ok = res.ok;
  const status = res.status;
  const bodyText = ok ? undefined : await res.text();
  sentLog.unshift({ at: new Date().toISOString(), path, status, ok });
  sentLog.length = Math.min(sentLog.length, 100);
  if (!ok) console.error(`[ABDM] POST ${path} → ${status} ${bodyText}`);
  return { ok, status, bodyText };
}

export function getRecentGatewayCalls(): typeof sentLog {
  return sentLog;
}

/**
 * Verify an inbound ABDM request token. In production this validates a JWT
 * against ABDM's published JWKS — for now we accept when ABDM_GATEWAY_TOKEN
 * is set and the bearer matches, or accept-and-log when the env is unset
 * (dev/sandbox mode).
 */
export function verifyInboundAuth(authHeader: string | undefined): { ok: boolean; reason?: string } {
  const expected = process.env.ABDM_GATEWAY_TOKEN;
  if (!expected) {
    // Fail-closed: ABDM webhooks deliver PHI metadata; never accept unverified
    // calls outside an explicit dev/sandbox opt-in. Set ABDM_HIP_DEV_MODE=true
    // alongside an unset ABDM_GATEWAY_TOKEN to bypass for local testing only.
    if (process.env.ABDM_HIP_DEV_MODE === "true") {
      console.warn(
        "[ABDM] WARNING: ABDM_HIP_DEV_MODE=true and no ABDM_GATEWAY_TOKEN — accepting inbound webhook unverified (dev/sandbox only)"
      );
      return { ok: true };
    }
    return { ok: false, reason: "ABDM_GATEWAY_TOKEN not configured" };
  }
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { ok: false, reason: "missing bearer token" };
  }
  const token = authHeader.slice(7).trim();
  return token === expected
    ? { ok: true }
    : { ok: false, reason: "token mismatch" };
}

/**
 * Validate an HIU-supplied dataPushUrl before egress. Defends against
 * SSRF and accidental PHI leakage to internal targets:
 *   - HTTPS-only outside dev mode
 *   - reject hostnames that resolve to RFC1918/loopback/link-local/metadata
 *     ranges unless ABDM_HIP_DEV_MODE=true
 */
const PRIVATE_IPV4_REGEX =
  /^(10\.|127\.|0\.0\.0\.0|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.6[4-9]\.|100\.[7-9]\d\.|100\.1[01]\d\.|100\.12[0-7]\.)/;
const PRIVATE_HOSTS = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);

export function validateEgressUrl(raw: string | null | undefined): { ok: boolean; reason?: string } {
  if (!raw) return { ok: false, reason: "empty url" };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid url" };
  }
  const dev = process.env.ABDM_HIP_DEV_MODE === "true";
  if (u.protocol !== "https:" && !dev) {
    return { ok: false, reason: "https required" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    return { ok: false, reason: "unsupported protocol" };
  }
  const host = u.hostname.toLowerCase();
  if (!dev) {
    if (PRIVATE_HOSTS.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
      return { ok: false, reason: "private hostname blocked" };
    }
    if (PRIVATE_IPV4_REGEX.test(host)) {
      return { ok: false, reason: "private ip range blocked" };
    }
    if (host.startsWith("[") || host.includes(":")) {
      // IPv6 literal — disallow loopback/link-local
      if (host === "[::1]" || host.startsWith("[fc") || host.startsWith("[fd") || host.startsWith("[fe80")) {
        return { ok: false, reason: "private ipv6 blocked" };
      }
    }
    if (host === "169.254.169.254") {
      return { ok: false, reason: "metadata endpoint blocked" };
    }
  }
  return { ok: true };
}
