/**
 * Tiny fetch wrapper for the VC patient portal pages (Task #958).
 *
 * The portal is unauthenticated — the patient proves identity via the
 * one-time `join_token` URL — so the staff `authFetch` helper is the
 * wrong shape (it would attach a stale Bearer token if the same
 * browser had previously signed into the HMS app, which the public
 * portal endpoints would then reject).
 *
 * `BASE_URL` here resolves through Vite's `import.meta.env.BASE_URL`
 * which already includes the artifact's path prefix (e.g. `/hims/`),
 * so callers can pass plain `api/public/vc/...` paths and they'll be
 * prefixed correctly in both dev and production builds.
 */

function withBase(path: string): string {
  // BASE_URL is always set by Vite ("/" by default) and ends with a
  // trailing slash, so trim any leading slash on the caller's path
  // to avoid double slashes (which the proxy treats as a different
  // route).
  const base = (import.meta.env.BASE_URL ?? "/").replace(/\/+$/, "");
  return `${base}/${path.replace(/^\/+/, "")}`;
}

export interface PortalApiError {
  status: number;
  /** Server-side error code, e.g. "INVALID_JOIN_TOKEN", "OTP_EXPIRED". */
  code: string;
  /** Optional human-readable hint to surface verbatim to the patient. */
  message?: string;
  /** Server-provided remaining attempts (OTP verify). */
  remainingAttempts?: number;
}

async function readError(res: Response): Promise<PortalApiError> {
  let body: { error?: string; message?: string; remainingAttempts?: number } = {};
  try {
    body = await res.json();
  } catch {
    /* not JSON — fall through */
  }
  return {
    status: res.status,
    code: body?.error ?? `HTTP_${res.status}`,
    message: body?.message,
    remainingAttempts: body?.remainingAttempts ?? undefined,
  };
}

export async function portalGet<T>(path: string): Promise<T> {
  const res = await fetch(withBase(path), { credentials: "omit" });
  if (!res.ok) throw await readError(res);
  return res.json() as Promise<T>;
}

export async function portalPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(withBase(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw await readError(res);
  return res.json() as Promise<T>;
}

/**
 * Task #975 — payload returned by the public payment-intent endpoint.
 * `publicKeyId` + `checkoutUrl` may be null when reusing a stale intent
 * whose original launch metadata wasn't captured; callers should fall
 * back to recreating the intent in that case.
 */
export interface VcPaymentIntentResponse {
  intentId: number;
  gateway: string;
  gatewayOrderId: string | null;
  amount: number;
  currency: string;
  publicKeyId: string | null;
  checkoutUrl: string | null;
  extra: unknown;
  reused?: boolean;
}

/**
 * Upload a single image (JPEG/PNG, ≤5MB) to a public-portal endpoint.
 * The body is sent as raw bytes with the file's MIME as
 * `Content-Type` so the server can both validate the type and reject
 * oversized payloads at the edge before parsing.
 */
export async function portalUploadImage<T>(path: string, file: File): Promise<T> {
  const res = await fetch(withBase(path), {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    credentials: "omit",
    body: file,
  });
  if (!res.ok) throw await readError(res);
  return res.json() as Promise<T>;
}

export interface JoinAppointmentResponse {
  appointment: {
    id: number;
    scheduledAt: string;
    status: string;
    joinTokenExpiresAt: string | null;
    joinTokenUsedAt: string | null;
    /** Numeric string from Postgres NUMERIC, or null when no fee was set. */
    feeAmount: string | null;
    /**
     * Task #975 — one of `pending`, `paid`, `covered_by_subscription`,
     * `payment_failed`. Drives the join-page CTA: anything other than
     * `paid` or `covered_by_subscription` shows the "Pay now" button
     * instead of "Start pre-consult check-in".
     */
    paymentStatus: string;
  };
  patient: {
    firstName: string;
    lastInitial: string;
    phoneMasked: string | null;
    emailMasked: string | null;
  } | null;
  doctor: {
    displayName: string;
    specialization: string;
  } | null;
  branch: {
    name: string;
    city: string | null;
  } | null;
}
