/**
 * ABDM Health-Information delivery handler (Phase 3 batch 3c).
 *
 * Background-job handler that runs when the gateway sends an
 * /v1/health-information/hip/request webhook. The route persists the request
 * row and enqueues a job; this handler does the heavy lifting:
 *
 *   1. Load the abdm_data_requests row + its abdm_consent_artefacts row.
 *   2. Validate consent is GRANTED and not past data_erase_at.
 *   3. Build a FHIR Bundle filtered by hi_types + dateRange.
 *   4. POST the bundle to dataPushUrl.
 *   5. Notify the gateway via /v0.5/health-information/notify with TRANSFERRED
 *      (or FAILED with reason on error).
 *   6. Update abdm_data_requests row.
 *
 * Encryption note: real ABDM uses ECDH X25519 + AES-GCM keyed off the HIU's
 * public key in keyMaterial. For batch 3c we send the bundle as JSON and
 * log a warning when keyMaterial is present — encryption is a Phase 4
 * (compliance hardening) follow-up, since the sandbox flow we're modelling
 * runs in an HTTPS-only environment with mTLS.
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { buildConsentedBundle } from "./bundle-builder";
import { postToGateway, validateEgressUrl } from "./gateway";
import { encryptForHiu, type HiuKeyMaterial } from "./crypto";
import { appendLedger } from "./consent-ledger";

export interface DeliverHiPayload {
  transactionId: string;
}

interface DataRequestRow {
  id: number;
  transaction_id: string;
  consent_id: string;
  data_push_url: string | null;
  key_material: Record<string, unknown> | null;
  status: string;
  requested_from: Date | null;
  requested_to: Date | null;
}

interface ConsentRow {
  consent_id: string;
  patient_id: number | null;
  hi_types: string[] | null;
  status: string;
  from_date: Date | null;
  to_date: Date | null;
  data_erase_at: Date | null;
}

async function loadDataRequest(txn: string): Promise<DataRequestRow | null> {
  const r = await db.execute(sql`
    SELECT id, transaction_id, consent_id, data_push_url, key_material, status,
           requested_from, requested_to
    FROM abdm_data_requests WHERE transaction_id = ${txn} LIMIT 1
  `);
  return ((r as unknown as { rows: DataRequestRow[] }).rows[0]) ?? null;
}

function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(a) > new Date(b) ? new Date(a) : new Date(b);
}
function minDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return new Date(a) < new Date(b) ? new Date(a) : new Date(b);
}

async function loadConsent(consentId: string): Promise<ConsentRow | null> {
  const r = await db.execute(sql`
    SELECT consent_id, patient_id, hi_types, status, from_date, to_date, data_erase_at
    FROM abdm_consent_artefacts WHERE consent_id = ${consentId} LIMIT 1
  `);
  return ((r as unknown as { rows: ConsentRow[] }).rows[0]) ?? null;
}

async function markFailed(rowId: number, reason: string): Promise<void> {
  await db.execute(sql`
    UPDATE abdm_data_requests
    SET status = 'failed', error_text = ${reason}
    WHERE id = ${rowId}
  `);
}

async function markDelivered(rowId: number, count: number): Promise<void> {
  await db.execute(sql`
    UPDATE abdm_data_requests
    SET status = 'delivered', bundle_count = ${count}, delivered_at = NOW()
    WHERE id = ${rowId}
  `);
}

async function notifyGateway(
  consentId: string,
  txn: string,
  status: "TRANSFERRED" | "FAILED",
  description?: string,
): Promise<void> {
  void postToGateway("/v0.5/health-information/notify", {
    requestId: `notify-${txn}`,
    timestamp: new Date().toISOString(),
    notification: {
      consentId,
      transactionId: txn,
      doneAt: new Date().toISOString(),
      notifier: { type: "HIP", id: process.env.ABDM_HIP_ID ?? "hims-hip" },
      statusNotification: {
        sessionStatus: status,
        hipId: process.env.ABDM_HIP_ID ?? "hims-hip",
        ...(description ? { description } : {}),
      },
    },
  }, txn);
}

/**
 * Job handler: deliver health information for a single transaction.
 * Throws on transient failures so the queue can retry; returns on terminal
 * states (consent revoked, expired, no HIU push URL — those won't change on
 * retry).
 */
export async function runHiDeliveryJob(payload: DeliverHiPayload): Promise<{ status: string; count?: number; reason?: string; encrypted?: boolean }> {
  const txn = payload.transactionId;
  const dataReq = await loadDataRequest(txn);
  if (!dataReq) {
    return { status: "skipped", reason: `no data request row for txn ${txn}` };
  }
  if (dataReq.status === "delivered") {
    return { status: "already-delivered" };
  }

  const consent = await loadConsent(dataReq.consent_id);
  if (!consent) {
    await markFailed(dataReq.id, "consent artefact not found");
    await notifyGateway(dataReq.consent_id, txn, "FAILED", "consent not found");
    return { status: "failed", reason: "consent not found" };
  }
  if (consent.status !== "GRANTED") {
    await markFailed(dataReq.id, `consent status=${consent.status}`);
    await notifyGateway(dataReq.consent_id, txn, "FAILED", `consent ${consent.status}`);
    return { status: "failed", reason: `consent ${consent.status}` };
  }
  const now = Date.now();
  if (consent.data_erase_at && new Date(consent.data_erase_at).getTime() < now) {
    await markFailed(dataReq.id, "consent expired (dataEraseAt past)");
    await notifyGateway(dataReq.consent_id, txn, "FAILED", "consent expired");
    return { status: "failed", reason: "consent expired" };
  }
  if (consent.to_date && new Date(consent.to_date).getTime() < now) {
    await markFailed(dataReq.id, "consent expired (to_date past)");
    await notifyGateway(dataReq.consent_id, txn, "FAILED", "consent expired");
    return { status: "failed", reason: "consent to_date past" };
  }
  if (!consent.patient_id) {
    await markFailed(dataReq.id, "consent has no resolved patient — ABHA not linked locally");
    await notifyGateway(dataReq.consent_id, txn, "FAILED", "patient not linked at HIP");
    return { status: "failed", reason: "patient not linked" };
  }

  // Intersect consent date range with hiRequest date range — HIU can ask
  // for narrower than consented but never wider.
  const effectiveFrom = maxDate(consent.from_date, dataReq.requested_from);
  const effectiveTo   = minDate(consent.to_date,   dataReq.requested_to);
  if (effectiveFrom && effectiveTo && effectiveFrom > effectiveTo) {
    await markFailed(dataReq.id, "requested date range disjoint from consent");
    await notifyGateway(dataReq.consent_id, txn, "FAILED", "date range mismatch");
    return { status: "failed", reason: "date range disjoint" };
  }

  let built;
  try {
    built = await buildConsentedBundle({
      patientId: consent.patient_id,
      hiTypes: consent.hi_types ?? [],
      fromDate: effectiveFrom,
      toDate: effectiveTo,
      consentId: consent.consent_id,
    });
  } catch (e) {
    const msg = (e as Error).stack ?? (e as Error).message;
    console.error(`[ABDM-Deliver] bundle build failed for txn=${txn}: ${msg}`);
    await markFailed(dataReq.id, `bundle build failed: ${(e as Error).message}`);
    await notifyGateway(dataReq.consent_id, txn, "FAILED", "bundle build error");
    return { status: "failed", reason: "bundle build error" };
  }

  const pushUrl = dataReq.data_push_url;
  if (!pushUrl) {
    await markFailed(dataReq.id, "no dataPushUrl in request");
    await notifyGateway(dataReq.consent_id, txn, "FAILED", "no dataPushUrl");
    return { status: "failed", reason: "no dataPushUrl" };
  }
  // SSRF / private-network egress guard. Production enforces HTTPS and
  // blocks RFC1918 / loopback / link-local / metadata IPs. ABDM_HIP_DEV_MODE
  // disables both for sandbox testing against a local HIU stub.
  const urlCheck = validateEgressUrl(pushUrl);
  if (!urlCheck.ok) {
    await markFailed(dataReq.id, `dataPushUrl rejected: ${urlCheck.reason}`);
    await notifyGateway(dataReq.consent_id, txn, "FAILED", `dataPushUrl rejected: ${urlCheck.reason}`);
    return { status: "failed", reason: urlCheck.reason };
  }

  // Phase 4b — when the HIU has supplied keyMaterial, run the ABDM
  // ECDH+HKDF+AES-GCM flow and ship a single encrypted entry with a
  // sha256 checksum of the plaintext bundle. Caller without keyMaterial
  // (e.g. local sink in dev) still gets plaintext for inspection.
  const plaintext = JSON.stringify(built.bundle);
  let body: Record<string, unknown>;
  let encrypted = false;
  const km = dataReq.key_material as HiuKeyMaterial | null;
  const hasHiuKey = !!km && !!km.dhPublicKey?.keyValue && !!km.nonce;
  if (hasHiuKey) {
    try {
      const enc = encryptForHiu(plaintext, km!);
      encrypted = true;
      body = {
        pageNumber: 1,
        pageCount: 1,
        transactionId: txn,
        entries: [
          {
            content: enc.ciphertextB64,
            media: "application/fhir+json",
            checksum: enc.checksumB64,
            careContextReference: `consent:${dataReq.consent_id}`,
          },
        ],
        keyMaterial: {
          cryptoAlg: "ECDH",
          curve: enc.curve,
          dhPublicKey: {
            expiry: new Date(Date.now() + 5 * 60_000).toISOString(),
            parameters: "ephemeral P-256 uncompressed",
            keyValue: enc.hipPublicKeyB64,
          },
          nonce: enc.hipNonceB64,
        },
      };
    } catch (e) {
      const msg = (e as Error).message;
      await markFailed(dataReq.id, `crypto failed: ${msg}`);
      await notifyGateway(dataReq.consent_id, txn, "FAILED", `crypto: ${msg}`);
      await appendLedger({
        consentId: dataReq.consent_id,
        eventType: "hi.delivery.failed",
        payload: { txn, reason: `crypto: ${msg}` },
      });
      return { status: "failed", reason: `crypto: ${msg}` };
    }
  } else {
    // No HIU keyMaterial. Outside dev/sandbox we MUST refuse to ship
    // PHI in the clear — confidentiality is the whole point of the
    // ABDM ECDH handshake. ABDM_HIP_DEV_MODE=true (set automatically
    // by the dev workflow) allows plaintext for local HIU stubs.
    if (process.env.ABDM_HIP_DEV_MODE !== "true") {
      const reason = "HIU did not provide keyMaterial; refusing plaintext push (fail-closed)";
      await markFailed(dataReq.id, reason);
      await notifyGateway(dataReq.consent_id, txn, "FAILED", "no keyMaterial");
      await appendLedger({
        consentId: dataReq.consent_id,
        eventType: "hi.delivery.failed",
        payload: { txn, reason },
      });
      return { status: "failed", reason };
    }
    body = {
      pageNumber: 1,
      pageCount: 1,
      transactionId: txn,
      entries: [{ content: plaintext, media: "application/fhir+json", checksum: "" }],
      keyMaterial: null,
    };
  }

  let pushResp: Response;
  try {
    pushResp = await fetch(pushUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (e) {
    // Network error → throw so the queue can retry.
    const msg = (e as Error).message;
    console.error(`[ABDM-Deliver] push to ${pushUrl} failed (will retry): ${msg}`);
    await appendLedger({
      consentId: dataReq.consent_id,
      eventType: "hi.delivery.transient_error",
      payload: { txn, reason: msg },
    });
    throw e;
  }

  if (!pushResp.ok) {
    const respBody = await pushResp.text().catch(() => "");
    const reason = `HIU returned ${pushResp.status}: ${respBody.slice(0, 200)}`;
    if (pushResp.status >= 500) {
      // Transient → retry
      throw new Error(reason);
    }
    await markFailed(dataReq.id, reason);
    await notifyGateway(dataReq.consent_id, txn, "FAILED", reason);
    await appendLedger({
      consentId: dataReq.consent_id,
      eventType: "hi.delivery.failed",
      payload: { txn, reason, status: pushResp.status },
    });
    return { status: "failed", reason };
  }

  await markDelivered(dataReq.id, built.resourceCount);
  await notifyGateway(dataReq.consent_id, txn, "TRANSFERRED");
  await appendLedger({
    consentId: dataReq.consent_id,
    eventType: "hi.delivery.completed",
    payload: {
      txn,
      resourceCount: built.resourceCount,
      encrypted,
      skippedHiTypes: built.skippedHiTypes,
      effectiveFrom: effectiveFrom?.toISOString() ?? null,
      effectiveTo:   effectiveTo?.toISOString() ?? null,
    },
  });
  console.log(
    `[ABDM-Deliver] txn=${txn} consent=${dataReq.consent_id} delivered ${built.resourceCount} resource(s) to ${pushUrl} ` +
      `(${encrypted ? "encrypted" : "plaintext"})` +
      (built.skippedHiTypes.length ? ` (skipped hi_types: ${built.skippedHiTypes.join(",")})` : "")
  );
  return { status: "delivered", count: built.resourceCount, encrypted };
}
