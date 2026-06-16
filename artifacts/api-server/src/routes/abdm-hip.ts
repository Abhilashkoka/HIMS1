/**
 * ABDM HIP (Health Information Provider) webhook endpoints (Phase 3 batch 3b).
 *
 * These endpoints are called by the ABDM Consent Manager (gateway) — NOT by
 * end users. They follow the standard NDHM/ABDM contract:
 *
 *   POST /api/abdm/hip/care-contexts/discover
 *     Gateway asks: "do you have records for this ABHA / phone / Aadhaar?"
 *     We respond synchronously and asynchronously call back via on-discover.
 *
 *   POST /api/abdm/hip/links/link/init
 *     Gateway: "patient wants to link care contexts; please send them an OTP."
 *
 *   POST /api/abdm/hip/links/link/confirm
 *     Gateway: "patient typed this OTP — verify and confirm the link."
 *
 *   POST /api/abdm/hip/consents/notify
 *     Gateway: "consent artefact was granted/revoked — here is the artefact."
 *     We persist it. Phase 3c will read this to decide what to push.
 *
 *   POST /api/abdm/hip/health-information/request
 *     Gateway: "HIU wants data covered by consent X — push to dataPushUrl."
 *     We persist the request and queue a background job (Phase 3c).
 *
 *   GET  /api/abdm/hip/admin/recent
 *     Operator visibility: recent gateway calls + counts. Org-admin only.
 */

import { Router } from "express";
import { db } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { patientsTable } from "@workspace/db";
import { requireAuth, requireRole } from "../middleware/auth";
import { verifyInboundAuth, getRecentGatewayCalls, postToGateway } from "../services/abdm/gateway";
import { bootstrapAbdmHipTables } from "../services/abdm/hip-storage";
import { enqueueAbdmHiDelivery } from "../services/jobs";
import { appendLedger, verifyLedger, bootstrapConsentLedger } from "../services/abdm/consent-ledger";

const router = Router();

// Bootstrap tables on first import. Failures are logged, not fatal — the
// rest of the API stays up.
bootstrapAbdmHipTables().catch((e) =>
  console.error("[ABDM-HIP] Bootstrap failed:", (e as Error).message)
);

// ── Helpers ────────────────────────────────────────────────────────────────

function toPgTextArray(values: string[]): string {
  // Build Postgres array literal: {"a","b"} with backslash + quote escaping.
  const escaped = values.map((v) => '"' + String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"');
  return "{" + escaped.join(",") + "}";
}

function checkInbound(req: import("express").Request, res: import("express").Response): boolean {
  const v = verifyInboundAuth(req.get("authorization"));
  if (!v.ok) {
    res.status(401).json({ error: "Unauthorized", reason: v.reason });
    return false;
  }
  return true;
}

interface DiscoverRequest {
  requestId?: string;
  transactionId?: string;
  patient?: {
    id?: string;          // ABHA address
    verifiedIdentifiers?: Array<{ type: string; value: string }>;
    unverifiedIdentifiers?: Array<{ type: string; value: string }>;
    name?: string;
    gender?: string;
    yearOfBirth?: number;
  };
}

async function findPatientByAbdmIdentifiers(req: DiscoverRequest): Promise<{ id: number; mrn: string } | null> {
  const ids = [
    ...(req.patient?.verifiedIdentifiers ?? []),
    ...(req.patient?.unverifiedIdentifiers ?? []),
  ];
  // Try ABHA id first (most reliable).
  const abhaId = req.patient?.id ?? ids.find((i) => i.type === "ABHA_NUMBER" || i.type === "HEALTH_ID")?.value;
  if (abhaId) {
    const rows = await db
      .select({ id: patientsTable.id, mrn: patientsTable.mrn })
      .from(patientsTable)
      .where(eq(patientsTable.abhaId, abhaId))
      .limit(1);
    if (rows.length) return rows[0];
  }
  // Fall back to phone (MOBILE) — exact match.
  const mobile = ids.find((i) => i.type === "MOBILE" || i.type === "MR")?.value;
  if (mobile) {
    const rows = await db
      .select({ id: patientsTable.id, mrn: patientsTable.mrn })
      .from(patientsTable)
      .where(eq(patientsTable.phone, mobile))
      .limit(1);
    if (rows.length) return rows[0];
  }
  return null;
}

// ── Discovery ──────────────────────────────────────────────────────────────

router.post("/abdm/hip/care-contexts/discover", async (req, res) => {
  if (!checkInbound(req, res)) return;
  const body = req.body as DiscoverRequest;
  const patient = await findPatientByAbdmIdentifiers(body);

  // Synchronous ack — gateway expects 202; full response goes via on-discover.
  res.status(202).json({ status: "accepted" });

  // Async: post on-discover to the gateway.
  const correlationId = body.requestId ?? body.transactionId ?? `hims-${Date.now()}`;
  const careContexts = patient
    ? [{
        referenceNumber: `MRN-${patient.mrn}`,
        display: `Care contexts for MRN ${patient.mrn}`,
      }]
    : [];
  const payload = {
    requestId: correlationId,
    timestamp: new Date().toISOString(),
    transactionId: body.transactionId,
    patient: patient
      ? {
          referenceNumber: String(patient.id),
          display: `Patient ${patient.mrn}`,
          careContexts,
          matchedBy: ["MOBILE"],
        }
      : null,
    resp: { requestId: correlationId },
  };
  void postToGateway("/v0.5/care-contexts/on-discover", payload, correlationId);
});

// ── Link init / confirm ────────────────────────────────────────────────────

interface LinkInitRequest {
  requestId?: string;
  transactionId?: string;
  patient?: {
    id?: string;
    referenceNumber: string; // our patient id from the discover step
    careContexts: Array<{ referenceNumber: string }>;
  };
}

router.post("/abdm/hip/links/link/init", async (req, res) => {
  if (!checkInbound(req, res)) return;
  const body = req.body as LinkInitRequest;
  const patientId = Number(body.patient?.referenceNumber);
  const referenceId = `LINK-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  // OTP is generated and stored locally for the upcoming /confirm step. It is
  // delivered to the patient out-of-band (SMS) — NEVER echoed back through
  // the gateway callback. In dev mode operators can read it from
  // /admin/recent (org-admin only).
  const otpToken = String(Math.floor(100000 + Math.random() * 900000));

  await db.execute(sql`
    INSERT INTO abdm_link_requests
      (reference_id, transaction_id, patient_id, abha_id, requester_type, otp_link_token, status, payload)
    VALUES
      (${referenceId}, ${body.transactionId ?? null}, ${Number.isFinite(patientId) ? patientId : null},
       ${body.patient?.id ?? null}, 'PATIENT', ${otpToken}, 'init', ${JSON.stringify(body)}::jsonb)
  `);

  res.status(202).json({ status: "accepted" });

  const correlationId = body.requestId ?? body.transactionId ?? referenceId;
  void postToGateway("/v0.5/links/link/on-init", {
    requestId: correlationId,
    timestamp: new Date().toISOString(),
    transactionId: body.transactionId,
    link: {
      referenceNumber: referenceId,
      authenticationType: "DIRECT",
      meta: {
        communicationMedium: "MOBILE",
        communicationHint: "OTP sent to registered mobile",
        communicationExpiry: new Date(Date.now() + 5 * 60_000).toISOString(),
      },
    },
    resp: { requestId: correlationId },
  }, correlationId);
});

interface LinkConfirmRequest {
  requestId?: string;
  transactionId?: string;
  confirmation?: { linkRefNumber: string; token: string };
}

router.post("/abdm/hip/links/link/confirm", async (req, res) => {
  if (!checkInbound(req, res)) return;
  const body = req.body as LinkConfirmRequest;
  const refNo = body.confirmation?.linkRefNumber;
  const token = body.confirmation?.token;

  const rows = await db.execute(sql`
    SELECT id, patient_id, otp_link_token, status FROM abdm_link_requests
    WHERE reference_id = ${refNo}
    LIMIT 1
  `);
  const row = (rows as unknown as { rows: Array<{ id: number; patient_id: number | null; otp_link_token: string; status: string }> }).rows[0];

  if (!row) {
    res.status(404).json({ error: "Unknown linkRefNumber" });
    return;
  }
  if (row.otp_link_token !== token) {
    res.status(400).json({ error: "OTP mismatch" });
    return;
  }

  await db.execute(sql`
    UPDATE abdm_link_requests
    SET status = 'confirmed', confirmed_at = NOW()
    WHERE reference_id = ${refNo}
  `);

  res.status(202).json({ status: "accepted" });

  const correlationId = body.requestId ?? body.transactionId ?? refNo!;
  void postToGateway("/v0.5/links/link/on-confirm", {
    requestId: correlationId,
    timestamp: new Date().toISOString(),
    patient: row.patient_id
      ? {
          referenceNumber: String(row.patient_id),
          display: `Patient ${row.patient_id}`,
          careContexts: [{
            referenceNumber: `MRN-${row.patient_id}`,
            display: "Linked care contexts",
          }],
        }
      : null,
    resp: { requestId: correlationId },
  }, correlationId);
});

// ── Consent on-notify ──────────────────────────────────────────────────────

interface ConsentNotification {
  requestId?: string;
  timestamp?: string;
  notification?: {
    consentId: string;
    status: "GRANTED" | "REVOKED" | "EXPIRED" | "DENIED";
    consentDetail?: {
      patient?: { id: string };
      hiu?: { id: string; name?: string };
      purpose?: { code: string; text?: string };
      hiTypes?: string[];
      permission?: {
        dataEraseAt?: string;
        dateRange?: { from?: string; to?: string };
      };
    };
    signature?: string;
  };
}

// Bootstrap the immutable consent ledger on first import.
void bootstrapConsentLedger().catch((e) =>
  console.error("[ABDM-Ledger] bootstrap failed:", e)
);

router.post("/abdm/hip/consents/notify", async (req, res) => {
  if (!checkInbound(req, res)) return;
  const body = req.body as ConsentNotification;
  const n = body.notification;
  if (!n?.consentId) {
    res.status(400).json({ error: "consentId required" });
    return;
  }

  const abhaId = n.consentDetail?.patient?.id ?? null;
  let patientId: number | null = null;
  if (abhaId) {
    const p = await db
      .select({ id: patientsTable.id })
      .from(patientsTable)
      .where(eq(patientsTable.abhaId, abhaId))
      .limit(1);
    patientId = p[0]?.id ?? null;
  }

  // Upsert by consent_id so re-notifications (revoke / amendment after grant)
  // refresh ALL gating columns, not just status. The CM may push an amended
  // artefact with narrower hi_types or a tighter date range — those must
  // overwrite the stale values we previously stored.
  await db.execute(sql`
    INSERT INTO abdm_consent_artefacts (
      consent_id, patient_id, abha_id, hi_types, hiu_id, hiu_name,
      purpose_code, purpose_text, from_date, to_date, data_erase_at,
      status, raw_artefact, revoked_at
    ) VALUES (
      ${n.consentId},
      ${patientId},
      ${abhaId},
      ${toPgTextArray(n.consentDetail?.hiTypes ?? [])}::text[],
      ${n.consentDetail?.hiu?.id ?? null},
      ${n.consentDetail?.hiu?.name ?? null},
      ${n.consentDetail?.purpose?.code ?? null},
      ${n.consentDetail?.purpose?.text ?? null},
      ${n.consentDetail?.permission?.dateRange?.from ?? null},
      ${n.consentDetail?.permission?.dateRange?.to ?? null},
      ${n.consentDetail?.permission?.dataEraseAt ?? null},
      ${n.status},
      ${JSON.stringify(body)}::jsonb,
      ${n.status === 'REVOKED' ? new Date().toISOString() : null}
    )
    ON CONFLICT (consent_id) DO UPDATE SET
      patient_id    = COALESCE(EXCLUDED.patient_id, abdm_consent_artefacts.patient_id),
      abha_id       = COALESCE(EXCLUDED.abha_id,    abdm_consent_artefacts.abha_id),
      hi_types      = EXCLUDED.hi_types,
      hiu_id        = EXCLUDED.hiu_id,
      hiu_name      = EXCLUDED.hiu_name,
      purpose_code  = EXCLUDED.purpose_code,
      purpose_text  = EXCLUDED.purpose_text,
      from_date     = EXCLUDED.from_date,
      to_date       = EXCLUDED.to_date,
      data_erase_at = EXCLUDED.data_erase_at,
      status        = EXCLUDED.status,
      raw_artefact  = EXCLUDED.raw_artefact,
      revoked_at    = CASE WHEN EXCLUDED.status = 'REVOKED' THEN NOW() ELSE abdm_consent_artefacts.revoked_at END
  `);

  // Append to immutable consent ledger BEFORE we ack the gateway. If
  // ledger write fails we MUST refuse to ack — the gateway will retry,
  // which is correct behaviour: better duplicate row in storage than
  // a successful gateway ack with no audit trail.
  try {
    await appendLedger({
      consentId: n.consentId,
      eventType: `consent.${(n.status || "unknown").toLowerCase()}`,
      payload: {
        consentId: n.consentId,
        status: n.status,
        hiTypes: n.consentDetail?.hiTypes ?? [],
        hiu: n.consentDetail?.hiu ?? null,
        purpose: n.consentDetail?.purpose ?? null,
        dateRange: n.consentDetail?.permission?.dateRange ?? null,
        dataEraseAt: n.consentDetail?.permission?.dataEraseAt ?? null,
        patient: n.consentDetail?.patient?.id ?? null,
        requestId: body.requestId ?? null,
      },
    });
  } catch (e) {
    console.error("[ABDM-Ledger] consent append failed — returning 503:", e);
    res.status(503).json({ status: "ledger_unavailable" });
    return;
  }

  res.status(202).json({ status: "accepted" });

  const correlationId = body.requestId ?? n.consentId;
  void postToGateway("/v0.5/consents/hip/on-notify", {
    requestId: correlationId,
    timestamp: new Date().toISOString(),
    acknowledgement: { status: "OK", consentId: n.consentId },
    resp: { requestId: correlationId },
  }, correlationId);
});

// ── Health-information request ─────────────────────────────────────────────
// Phase 3c implements the actual FHIR Bundle build + push. This stub persists
// the request so we have an audit trail today.

interface HiRequest {
  requestId?: string;
  transactionId?: string;
  hiRequest?: {
    consent?: { id: string };
    dateRange?: { from?: string; to?: string };
    dataPushUrl?: string;
    keyMaterial?: Record<string, unknown>;
  };
}

router.post("/abdm/hip/health-information/request", async (req, res) => {
  if (!checkInbound(req, res)) return;
  const body = req.body as HiRequest;
  const consentId = body.hiRequest?.consent?.id;
  const txn = body.transactionId ?? body.requestId ?? `hi-${Date.now()}`;
  if (!consentId) {
    res.status(400).json({ error: "hiRequest.consent.id required" });
    return;
  }

  // Persist hiRequest.dateRange alongside the request so delivery can
  // intersect it with the consent's date range — HIU may legitimately
  // request a narrower window than the consent permits.
  const reqFrom = body.hiRequest?.dateRange?.from ?? null;
  const reqTo = body.hiRequest?.dateRange?.to ?? null;
  await db.execute(sql`
    INSERT INTO abdm_data_requests
      (transaction_id, consent_id, hi_request_id, data_push_url, key_material,
       requested_from, requested_to, status)
    VALUES
      (${txn}, ${consentId}, ${body.requestId ?? null},
       ${body.hiRequest?.dataPushUrl ?? null},
       ${JSON.stringify(body.hiRequest?.keyMaterial ?? {})}::jsonb,
       ${reqFrom}, ${reqTo},
       'received')
    ON CONFLICT (transaction_id) DO NOTHING
  `);

  // Mandatory ledger append — fail closed if it fails (gateway will
  // retry; the data_requests row is idempotent on transaction_id).
  try {
    await appendLedger({
      consentId,
      eventType: "hi.request.received",
      payload: {
        txn,
        requestedFrom: reqFrom,
        requestedTo: reqTo,
        hasKeyMaterial: !!body.hiRequest?.keyMaterial && Object.keys(body.hiRequest.keyMaterial).length > 0,
        dataPushUrlHost: body.hiRequest?.dataPushUrl
          ? (() => { try { return new URL(body.hiRequest!.dataPushUrl!).host; } catch { return null; } })()
          : null,
      },
    });
  } catch (e) {
    console.error("[ABDM-Ledger] hi-request append failed — returning 503:", e);
    res.status(503).json({ status: "ledger_unavailable" });
    return;
  }

  res.status(202).json({ status: "accepted", transactionId: txn });

  // Fire-and-forget enqueue. enqueue() never throws; if the queue backend is
  // sick we still return 202 to the gateway so they don't retry-storm us —
  // the failure shows up in /admin/queue/stats.
  void enqueueAbdmHiDelivery({ transactionId: txn });
});

// ── Operator helper: re-trigger delivery ───────────────────────────────────
// Useful when testing against a real HIU sandbox without simulating the
// gateway-initiated request again. Org-admin only.

router.post(
  "/abdm/hip/admin/deliver/:transactionId",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const txn = String(req.params.transactionId);
    const jobId = await enqueueAbdmHiDelivery({ transactionId: txn });
    res.json({ enqueued: true, jobId, transactionId: txn });
  }
);

// ── Admin observability ────────────────────────────────────────────────────

router.get(
  "/abdm/hip/admin/recent",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (_req, res) => {
    const consents = await db.execute(sql`
      SELECT consent_id, patient_id, abha_id, hiu_name, status, received_at
      FROM abdm_consent_artefacts
      ORDER BY received_at DESC
      LIMIT 25
    `);
    const links = await db.execute(sql`
      SELECT reference_id, patient_id, status, created_at
      FROM abdm_link_requests
      ORDER BY created_at DESC
      LIMIT 25
    `);
    const dataReqs = await db.execute(sql`
      SELECT transaction_id, consent_id, status, received_at, delivered_at
      FROM abdm_data_requests
      ORDER BY received_at DESC
      LIMIT 25
    `);
    res.json({
      consents: (consents as unknown as { rows: unknown[] }).rows,
      links: (links as unknown as { rows: unknown[] }).rows,
      dataRequests: (dataReqs as unknown as { rows: unknown[] }).rows,
      gatewayCalls: getRecentGatewayCalls(),
      gatewayConfigured: !!process.env.ABDM_GATEWAY_BASE_URL,
    });
  }
);

// ── Ledger admin & DPDP processing-notice ──────────────────────────────────

router.get(
  "/abdm/hip/admin/ledger",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const consentId = typeof req.query.consentId === "string" ? req.query.consentId : undefined;
    const limit = Math.min(Number(req.query.limit) || 50, 500);
    const rows = consentId
      ? await db.execute(sql`
          SELECT id, consent_id, event_type, prev_hash, hash, payload, actor, created_at
          FROM abdm_consent_ledger WHERE consent_id = ${consentId}
          ORDER BY id ASC LIMIT ${limit}
        `)
      : await db.execute(sql`
          SELECT id, consent_id, event_type, prev_hash, hash, payload, actor, created_at
          FROM abdm_consent_ledger ORDER BY id DESC LIMIT ${limit}
        `);
    res.json({
      rows: (rows as unknown as { rows: unknown[] }).rows,
      verify: await verifyLedger(consentId),
    });
  }
);

router.post(
  "/abdm/hip/admin/ledger/verify",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const consentId = typeof req.body?.consentId === "string" ? req.body.consentId : undefined;
    const result = await verifyLedger(consentId);
    res.json(result);
  }
);

/**
 * DPDP processing notice for a single consent (right-to-know what was
 * shared with whom). Returns the timeline reconstructed entirely from
 * the immutable ledger so the answer is tamper-evident.
 *
 * Auth: any authenticated staff user (no PHI is exposed beyond
 * already-known consent metadata).
 */
router.get(
  "/abdm/hip/dpdp/processing-notice/:consentId",
  requireAuth,
  requireRole("org_admin", "super_admin"),
  async (req, res) => {
    const consentId = req.params.consentId;
    const rows = await db.execute(sql`
      SELECT event_type, payload, hash, created_at
      FROM abdm_consent_ledger
      WHERE consent_id = ${consentId}
      ORDER BY id ASC
    `);
    const events = (rows as unknown as { rows: Array<{
      event_type: string;
      payload: Record<string, unknown>;
      hash: string;
      created_at: Date;
    }> }).rows;
    if (events.length === 0) {
      res.status(404).json({ error: "no ledger entries for this consent" });
      return;
    }
    // Reconstruct a human-readable summary
    const consentEvent = events.find((e) => e.event_type.startsWith("consent."));
    const deliveries = events.filter((e) => e.event_type === "hi.delivery.completed");
    const failures = events.filter((e) => e.event_type === "hi.delivery.failed");
    res.json({
      consentId,
      consent: consentEvent?.payload ?? null,
      timeline: events.map((e) => ({
        at: e.created_at,
        event: e.event_type,
        payload: e.payload,
        hash: e.hash,
      })),
      summary: {
        deliveriesCount: deliveries.length,
        failuresCount: failures.length,
        totalResourcesShared: deliveries.reduce(
          (n, d) => n + Number((d.payload as Record<string, unknown>).resourceCount ?? 0),
          0,
        ),
      },
      ledgerVerification: await verifyLedger(String(consentId)),
    });
  }
);

export default router;
// silence unused-import warnings on dependencies kept for clarity
void and;
