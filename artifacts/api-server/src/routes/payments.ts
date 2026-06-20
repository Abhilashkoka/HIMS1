/**
 * Payments REST surface.
 *
 * Two clearly-separated route groups:
 *   1. Admin / settings: list, upsert, verify gateway configurations. Always
 *      JSON, always RBAC-protected. The `secret_ref` and `webhook_secret_ref`
 *      values name env vars — never the secrets themselves.
 *   2. Runtime: create intents, look up status, refund, and receive webhooks.
 *      Webhook route is *unauthenticated* and verifies the gateway-supplied
 *      HMAC signature against the raw request bytes captured by the
 *      `express.json({ verify })` hook in `app.ts`.
 */

import { Router, type IRouter } from "express";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  db,
  authBranchesTable,
  paymentIntentsTable,
  paymentRefundsTable,
  paymentTransactionsTable,
  paymentsGatewaySettingsTable,
  paymentWebhookEventsTable,
  paymentNotificationsLogTable,
  PAYMENT_GATEWAYS,
  type PaymentGateway,
} from "@workspace/db";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, branchScopeWhere } from "../lib/branch-scope";
import { logAuditTrail } from "../lib/audit-logger";
import {
  getAdapter,
  isGatewayImplemented,
  listSupportedGateways,
  loadCredentialsStrict,
} from "../services/payments/gateway-router";
import {
  createIntent,
  ingestWebhook,
  issueRefund,
  PaymentsNotConfiguredError,
  reconcileIntent,
  replayWebhookEvent,
  WebhookEventNotFoundError,
  WebhookReplayUnverifiableError,
  verifyWebhookAgainstSettings,
} from "../services/payments/service";
import { getReconcilerState } from "../services/payment-reconciler";
import {
  recordSandboxProbe,
  getLatestSandboxProbe,
  listSandboxProbes,
  classifyProbe,
  getProbeStatus,
  probeFreshnessThresholdDays,
  isProbeRequiredGateway,
  type SandboxProbeRow,
  type ProbeStatus,
} from "../services/payments/sandbox-probe";
import {
  isValidSecretRef,
  maskKeyId,
  MissingSecretError,
  readSecretOptional,
  InvalidSecretRefError,
} from "../services/payments/secret-store";

const ORG_ID_DEFAULT = 1;

const router: IRouter = Router();

function getOrgId(req: any): number {
  return Number(req.user?.orgId ?? req.user?.org_id ?? ORG_ID_DEFAULT);
}

function isKnownGateway(g: string): g is PaymentGateway {
  return (PAYMENT_GATEWAYS as readonly string[]).includes(g);
}

/**
 * Sanitised settings row safe to return to the browser. Strips
 * `secret_ref` / `webhook_secret_ref` to env-var name only and adds a
 * `secretPresent` boolean so the UI can show "Set" / "Missing" without
 * ever seeing the value.
 */
function publicSettings(row: typeof paymentsGatewaySettingsTable.$inferSelect) {
  return {
    id: row.id,
    orgId: row.orgId,
    branchId: row.branchId,
    gateway: row.gateway,
    enabled: row.enabled,
    mode: row.mode,
    keyIdMasked: maskKeyId(row.keyIdMasked),
    keyIdPresent: !!row.keyIdMasked,
    secretRef: row.secretRef,
    secretPresent: !!row.secretRef && !!readSecretOptional(row.secretRef),
    webhookSecretRef: row.webhookSecretRef,
    webhookSecretPresent: !!row.webhookSecretRef && !!readSecretOptional(row.webhookSecretRef),
    defaultForCurrencies: row.defaultForCurrencies ?? [],
    captureMode: row.captureMode,
    lastVerifiedAt: row.lastVerifiedAt,
    lastVerifiedStatus: row.lastVerifiedStatus,
    lastVerifiedError: row.lastVerifiedError,
    notes: row.notes,
    updatedAt: row.updatedAt,
    implemented: isGatewayImplemented(row.gateway as PaymentGateway),
  };
}

// ---------------------------------------------------------------------------
// Admin: list + upsert + verify gateway settings
// ---------------------------------------------------------------------------

/**
 * Parse the `?branchId=` query param into our scope tri-state:
 *   - missing or `org`  → `null`  (org-wide / "all branches" default config)
 *   - any positive int  → the branch id (branch-scoped override)
 *   - anything else     → throw (caller turns into 400)
 *
 * We deliberately accept the literal string "org" so the frontend can pass it
 * explicitly and we don't have to rely on omitting the param. That makes the
 * intent obvious from the URL when debugging.
 */
function parseBranchScopeQuery(q: unknown): number | null {
  if (q == null || q === "" || q === "org") return null;
  // Accept only string/number that parse to a positive int. Reject "1.5",
  // "1abc", "-1", "0", "[1,2]", etc — any of these would otherwise become
  // a junk lookup and be silently treated as 1 by `Number()`.
  if (typeof q !== "string" && typeof q !== "number") {
    throw new Error(`Invalid branchId "${String(q)}" — expected a positive integer or "org".`);
  }
  const s = String(q).trim();
  if (!/^\d+$/.test(s)) {
    throw new Error(`Invalid branchId "${String(q)}" — expected a positive integer or "org".`);
  }
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid branchId "${String(q)}" — expected a positive integer or "org".`);
  }
  return n;
}

/**
 * Throws (caught by callers and turned into 403/404) if the supplied branch
 * doesn't belong to this org. Org-wide scope (null) is always allowed.
 *
 * Without this check, an admin in org A could pass `branchId=<branch-from-org-B>`
 * and read or write that branch's payment-gateway settings — `auth_branches.id`
 * is globally unique but the FK on `payments_gateway_settings.branch_id`
 * doesn't enforce that branch.org_id == settings.org_id, so the database
 * would happily accept the cross-tenant write. Belt-and-braces at the
 * route layer.
 */
async function assertBranchInOrg(orgId: number, branchId: number | null): Promise<void> {
  if (branchId == null) return;
  const found = await db
    .select({ id: authBranchesTable.id })
    .from(authBranchesTable)
    .where(and(eq(authBranchesTable.id, branchId), eq(authBranchesTable.orgId, orgId)))
    .limit(1);
  if (found.length === 0) {
    const err = new Error(`Branch ${branchId} not found in this org.`) as Error & { status?: number };
    err.status = 404;
    throw err;
  }
}

function gatewayDefaultCurrencies(g: PaymentGateway): string[] {
  if (g === "razorpay" || g === "payu" || g === "phonepe") return ["INR"];
  return ["USD", "EUR", "GBP", "AED"];
}

router.get("/payments/gateways", requireAuth, requireRbac("admin", null, null, "view"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);
  let branchScope: number | null;
  try {
    branchScope = parseBranchScopeQuery(req.query.branchId);
    await assertBranchInOrg(orgId, branchScope);
  } catch (e: unknown) {
    const status = (e as { status?: number })?.status ?? 400;
    res.status(status).json({ error: e instanceof Error ? e.message : "Invalid branchId" });
    return;
  }

  // Scope rows to the requested branch (or org-wide when null). We explicitly
  // do NOT mix branch-scoped rows into the org-wide view here — the picker on
  // the admin page narrows the view, and the summary endpoint provides the
  // cross-branch matrix when the admin needs to see everything at once.
  const rows = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(
      and(
        eq(paymentsGatewaySettingsTable.orgId, orgId),
        branchScope == null
          ? sql`${paymentsGatewaySettingsTable.branchId} IS NULL`
          : eq(paymentsGatewaySettingsTable.branchId, branchScope),
      ),
    )
    .orderBy(asc(paymentsGatewaySettingsTable.gateway));

  const byGateway = new Map<string, ReturnType<typeof publicSettings>>();
  for (const row of rows) byGateway.set(row.gateway, publicSettings(row));
  const supported = listSupportedGateways();
  // Always emit one card per supported gateway — even if no row exists yet —
  // so the admin UI can render "Not configured" placeholders.
  const all: ReturnType<typeof publicSettings>[] = [];
  for (const g of PAYMENT_GATEWAYS) {
    if (byGateway.has(g)) {
      all.push(byGateway.get(g)!);
    } else {
      all.push({
        id: 0,
        orgId,
        branchId: branchScope,
        gateway: g,
        enabled: false,
        mode: "test",
        keyIdMasked: "",
        keyIdPresent: false,
        secretRef: null,
        secretPresent: false,
        webhookSecretRef: null,
        webhookSecretPresent: false,
        defaultForCurrencies: gatewayDefaultCurrencies(g),
        captureMode: "automatic",
        lastVerifiedAt: null,
        lastVerifiedStatus: null,
        lastVerifiedError: null,
        notes: null,
        updatedAt: null as unknown as Date,
        implemented: supported.includes(g),
      });
    }
  }
  // Attach the latest sandbox probe + freshness classification per gateway so
  // the admin UI can surface "fresh / stale / missing" inline (Task #862). We
  // only bother for gateways that are actually probe-gated (PayU/PhonePe).
  const thresholdDays = probeFreshnessThresholdDays();
  const withProbes = await Promise.all(
    all.map(async (g) => {
      if (!isProbeRequiredGateway(g.gateway)) {
        return { ...g, sandboxProbe: null as ProbeStatusDto | null };
      }
      const last = await getLatestSandboxProbe({ orgId, branchId: branchScope, gateway: g.gateway });
      return { ...g, sandboxProbe: toProbeStatusDto(classifyProbe(last, thresholdDays)) };
    }),
  );
  res.json({
    gateways: withProbes,
    supportedNow: supported,
    scope: { branchId: branchScope },
    probeThresholdDays: thresholdDays,
  });
});

/**
 * Browser-safe DTO for a probe classification. Mirrors `ProbeStatus` from the
 * service but flattens the last-probe row into the fields the UI renders.
 */
interface ProbeStatusDto {
  status: "fresh" | "stale" | "missing";
  thresholdDays: number;
  ageDays: number | null;
  lastProbeAt: string | null;
  operatorId: number | null;
  operatorName: string | null;
  capturedAmount: number | null;
  refundedAmount: number | null;
  currency: string | null;
}

function toProbeStatusDto(p: ProbeStatus): ProbeStatusDto {
  return {
    status: p.status,
    thresholdDays: p.thresholdDays,
    ageDays: p.ageDays,
    lastProbeAt: p.last?.createdAt ?? null,
    operatorId: p.last?.operatorId ?? null,
    operatorName: p.last?.operatorName ?? null,
    capturedAmount: p.last?.capturedAmount ?? null,
    refundedAmount: p.last?.refundedAmount ?? null,
    currency: p.last?.currency ?? null,
  };
}

function publicProbe(row: SandboxProbeRow) {
  return {
    id: row.id,
    gateway: row.gateway,
    branchId: row.branchId,
    operatorId: row.operatorId,
    operatorName: row.operatorName,
    currency: row.currency,
    capturedAmount: row.capturedAmount,
    refundedAmount: row.refundedAmount,
    intentId: row.intentId,
    notes: row.notes,
    createdAt: row.createdAt,
  };
}

/**
 * Cross-branch summary. Returns one row per (branch × gateway) showing the
 * configured / enabled / verified state — used by the admin page's overview
 * table so finance can see at a glance which branches have which gateways
 * live, without clicking through every branch in the picker.
 *
 * Branches with NO configured gateways still appear in the matrix (we list
 * every active branch from `auth_branches`), so the admin can immediately
 * spot a branch that hasn't been set up yet. The `org` pseudo-branch sits at
 * the top and represents the org-wide fallback row.
 */
router.get("/payments/gateways/summary", requireAuth, requireRbac("admin", null, null, "view"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);

  const settingsRows = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(eq(paymentsGatewaySettingsTable.orgId, orgId));

  // Active branches in THIS org only. The org_id filter is mandatory — without
  // it an admin in org A would see (and could click into) branches belonging
  // to org B, which is a tenant-isolation break. The earlier raw-SQL version
  // omitted this filter; the typed query makes it impossible to forget.
  const branchRowsTyped = await db
    .select({
      id: authBranchesTable.id,
      name: authBranchesTable.name,
      code: authBranchesTable.code,
    })
    .from(authBranchesTable)
    .where(and(eq(authBranchesTable.orgId, orgId), eq(authBranchesTable.isActive, true)))
    .orderBy(asc(authBranchesTable.id));
  const branches = branchRowsTyped.map((r) => ({ id: r.id, name: r.name, code: r.code }));

  type Cell = {
    gateway: PaymentGateway;
    enabled: boolean;
    mode: "test" | "live";
    lastVerifiedStatus: "ok" | "failed" | null;
    lastVerifiedAt: string | null;
    defaultForCurrencies: string[];
    configured: boolean; // a row exists at all
  };

  const buildRow = (branchId: number | null) => {
    const cells: Cell[] = [];
    for (const g of PAYMENT_GATEWAYS) {
      const r = settingsRows.find((s) => s.gateway === g && (s.branchId ?? null) === branchId);
      cells.push({
        gateway: g,
        enabled: !!r?.enabled,
        mode: (r?.mode === "live" ? "live" : "test"),
        lastVerifiedStatus: (r?.lastVerifiedStatus as "ok" | "failed" | null) ?? null,
        lastVerifiedAt: r?.lastVerifiedAt ? new Date(r.lastVerifiedAt as unknown as Date).toISOString() : null,
        defaultForCurrencies: r?.defaultForCurrencies ?? [],
        configured: !!r,
      });
    }
    return cells;
  };

  res.json({
    rows: [
      { scope: "org" as const, branchId: null, name: "Org-wide default", code: "ORG", cells: buildRow(null) },
      ...branches.map((b) => ({ scope: "branch" as const, branchId: b.id, name: b.name, code: b.code, cells: buildRow(b.id) })),
    ],
    supportedNow: listSupportedGateways(),
  });
});

router.put("/payments/gateways/:gateway", requireAuth, requireRbac("admin", null, null, "edit"), async (req, res): Promise<void> => {
  const gateway = String(req.params.gateway);
  if (!isKnownGateway(gateway)) {
    res.status(400).json({ error: `Unknown gateway "${gateway}". Allowed: ${PAYMENT_GATEWAYS.join(", ")}` });
    return;
  }
  const orgId = getOrgId(req);
  const userId = (req as any).user?.userId ?? null;
  // Strict parse + tenant-ownership check on the supplied branch. We can't
  // trust an integer cast alone — the FK on payments_gateway_settings does
  // not enforce that branch.org_id == settings.org_id, so a malicious or
  // bug-generated branchId from another org would otherwise be quietly
  // accepted.
  let branchId: number | null;
  try {
    branchId = parseBranchScopeQuery(req.body?.branchId);
    await assertBranchInOrg(orgId, branchId);
  } catch (e: unknown) {
    const status = (e as { status?: number })?.status ?? 400;
    res.status(status).json({ error: e instanceof Error ? e.message : "Invalid branchId" });
    return;
  }

  const enabled = !!req.body?.enabled;
  const mode = req.body?.mode === "live" ? "live" : "test";
  const captureMode = req.body?.captureMode === "manual" ? "manual" : "automatic";
  // `keyIdMasked` semantics on PUT:
  //   - undefined / empty → preserve existing value (browser sent back nothing,
  //     usually because the input was empty and the user didn't change it)
  //   - any value containing the U+2026 ellipsis "…" → reject; this is the
  //     masked display value bouncing back, which would corrupt the stored
  //     real key id.
  const rawKeyId = typeof req.body?.keyIdMasked === "string" ? req.body.keyIdMasked.trim() : undefined;
  if (rawKeyId !== undefined && rawKeyId !== "" && rawKeyId.includes("\u2026")) {
    res.status(400).json({
      error:
        "It looks like you saved the masked display value (e.g. \"rzp_test_…1234\") back to the server. " +
        "Please clear the field and paste the full key id from the gateway dashboard, " +
        "or leave the field blank to keep the currently-stored value.",
      code: "MASKED_KEY_ID_ROUNDTRIP",
    });
    return;
  }
  const keyIdMasked = rawKeyId ?? "";
  const secretRef = typeof req.body?.secretRef === "string" ? req.body.secretRef.trim() : "";
  const webhookSecretRef = typeof req.body?.webhookSecretRef === "string" ? req.body.webhookSecretRef.trim() : "";
  const defaultForCurrencies = Array.isArray(req.body?.defaultForCurrencies)
    ? (req.body.defaultForCurrencies as unknown[]).filter((x): x is string => typeof x === "string").map((s) => s.toUpperCase())
    : [];
  const notes = typeof req.body?.notes === "string" ? req.body.notes : null;

  // Reject obviously-bad env-var names early so a typo doesn't get silently
  // saved and then make every subsequent verify fail mysteriously.
  if (secretRef && !isValidSecretRef(secretRef)) {
    res.status(400).json({ error: `secretRef "${secretRef}" must be uppercase letters, digits, and underscores only.` });
    return;
  }
  if (webhookSecretRef && !isValidSecretRef(webhookSecretRef)) {
    res.status(400).json({ error: `webhookSecretRef "${webhookSecretRef}" must be uppercase letters, digits, and underscores only.` });
    return;
  }
  // Look up existing row first so we can preserve fields the client omitted
  // (notably keyIdMasked, where an empty input means "don't change").
  const existing = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(
      and(
        eq(paymentsGatewaySettingsTable.orgId, orgId),
        eq(paymentsGatewaySettingsTable.gateway, gateway),
        branchId == null
          ? sql`${paymentsGatewaySettingsTable.branchId} IS NULL`
          : eq(paymentsGatewaySettingsTable.branchId, branchId),
      ),
    );

  // Effective values used for validation + persistence: client-supplied
  // overrides existing, but if client sent nothing for keyIdMasked, keep
  // whatever is in the DB.
  const effectiveKeyIdMasked = keyIdMasked || existing[0]?.keyIdMasked || "";
  const effectiveSecretRef = secretRef || existing[0]?.secretRef || "";
  const effectiveWebhookSecretRef = webhookSecretRef || existing[0]?.webhookSecretRef || "";

  // Guard: block flipping into live mode without a recent successful sandbox
  // probe (Task #862). We only enforce on the *transition* into live (the
  // stored mode was not already "live") so an admin can still edit other
  // fields on an already-live row even if the probe later goes stale. Scoped
  // to gateways the runbook + probe script actually exercise over the wire
  // (PayU/PhonePe) — Razorpay/Stripe have no probe path and are not gated.
  if (mode === "live" && existing[0]?.mode !== "live" && isProbeRequiredGateway(gateway)) {
    const probe = await getProbeStatus({ orgId, branchId, gateway });
    if (probe.status !== "fresh") {
      const thresholdDays = probe.thresholdDays;
      const detail =
        probe.status === "missing"
          ? `No successful sandbox probe has ever been recorded for ${gateway} in this scope.`
          : `The most recent successful sandbox probe is ${probe.ageDays} day(s) old, ` +
            `older than the ${thresholdDays}-day freshness window.`;
      res.status(422).json({
        error:
          `Cannot switch ${gateway} to live mode: ${detail} ` +
          `Run the sandbox probe (docs/runbooks/payments-sandbox-probe.md) — verify keys, ` +
          `create an order, complete the payment, confirm the capture webhook, and issue a ` +
          `partial refund — then record the result before going live.`,
        code: "SANDBOX_PROBE_REQUIRED",
        probeStatus: probe.status,
        thresholdDays,
        lastProbeAt: probe.last?.createdAt ?? null,
        runbook: "docs/runbooks/payments-sandbox-probe.md",
      });
      return;
    }
  }

  // Guard: cannot enable a gateway whose secrets aren't actually present in
  // the env. This is the "fail-closed" promise — we never let the admin flip
  // enabled=true while the secret is still unset.
  if (enabled) {
    if (!effectiveKeyIdMasked) { res.status(400).json({ error: "Cannot enable gateway: key id is empty." }); return; }
    if (!effectiveSecretRef || !readSecretOptional(effectiveSecretRef)) {
      res.status(422).json({
        error: `Cannot enable gateway: secret env var "${effectiveSecretRef || "(unset)"}" is not set in the secrets manager. ` +
          `Add it under the Secrets pane and try again — no app restart needed.`,
        code: "MISSING_SECRET",
        envVar: effectiveSecretRef || null,
      });
      return;
    }
    if (!effectiveWebhookSecretRef || !readSecretOptional(effectiveWebhookSecretRef)) {
      res.status(422).json({
        error: `Cannot enable gateway: webhook secret env var "${effectiveWebhookSecretRef || "(unset)"}" is not set in the secrets manager.`,
        code: "MISSING_SECRET",
        envVar: effectiveWebhookSecretRef || null,
      });
      return;
    }
  }
  if (!isGatewayImplemented(gateway) && enabled) {
    res.status(400).json({ error: `Gateway "${gateway}" is not implemented yet — only ${listSupportedGateways().join(", ")} can be enabled today.` });
    return;
  }

  // Currency-default conflict check. Within a single scope (a specific branch
  // OR the org-wide row), no two enabled gateways may claim the same currency
  // as a default — otherwise `resolveGateway` would pick non-deterministically
  // (it falls back to ordering by id desc) and bills would settle to whichever
  // merchant happened to win the tie. We only block when this row is enabled
  // (or being enabled) AND another enabled row in the same scope already has
  // an overlapping currency. Disabled rows can hold any currency list.
  if (enabled && defaultForCurrencies.length > 0) {
    const peers = await db
      .select()
      .from(paymentsGatewaySettingsTable)
      .where(
        and(
          eq(paymentsGatewaySettingsTable.orgId, orgId),
          eq(paymentsGatewaySettingsTable.enabled, true),
          branchId == null
            ? sql`${paymentsGatewaySettingsTable.branchId} IS NULL`
            : eq(paymentsGatewaySettingsTable.branchId, branchId),
        ),
      );
    for (const p of peers) {
      if (p.gateway === gateway) continue; // self
      const overlap = (p.defaultForCurrencies ?? []).filter((c) => defaultForCurrencies.includes(c));
      if (overlap.length > 0) {
        const scopeLabel = branchId == null ? "the org-wide default" : `this branch`;
        res.status(409).json({
          error:
            `Currency conflict: ${p.gateway} is already the default for ${overlap.join(", ")} in ${scopeLabel}. ` +
            `Either remove ${overlap.join(", ")} from this gateway's default currencies, ` +
            `or disable ${p.gateway} first so this gateway can take over.`,
          code: "CURRENCY_CONFLICT",
          conflictingGateway: p.gateway,
          conflictingCurrencies: overlap,
        });
        return;
      }
    }
  }

  let row;
  if (existing.length > 0) {
    [row] = await db
      .update(paymentsGatewaySettingsTable)
      .set({
        enabled,
        mode,
        captureMode,
        keyIdMasked: effectiveKeyIdMasked || null,
        secretRef: effectiveSecretRef || null,
        webhookSecretRef: effectiveWebhookSecretRef || null,
        defaultForCurrencies,
        notes,
        updatedBy: userId,
      })
      .where(eq(paymentsGatewaySettingsTable.id, existing[0].id))
      .returning();
  } else {
    [row] = await db
      .insert(paymentsGatewaySettingsTable)
      .values({
        orgId,
        branchId,
        gateway,
        enabled,
        mode,
        captureMode,
        keyIdMasked: keyIdMasked || null,
        secretRef: secretRef || null,
        webhookSecretRef: webhookSecretRef || null,
        defaultForCurrencies,
        notes,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
  }

  if (row) {
    await logAuditTrail(req, {
      entityType: "payments_gateway_settings",
      entityId: row.id,
      action: existing.length > 0 ? "update" : "create",
      metadata: { gateway, mode, enabled, defaultForCurrencies },
    });
  }

  res.json({ settings: row ? publicSettings(row) : null });
});

router.post("/payments/gateways/:gateway/verify", requireAuth, requireRbac("admin", null, null, "edit"), async (req, res): Promise<void> => {
  const gateway = String(req.params.gateway);
  if (!isKnownGateway(gateway)) { res.status(400).json({ error: "Unknown gateway" }); return; }
  const orgId = getOrgId(req);
  // Same strict parse + ownership check as PUT — verify writes to
  // lastVerifiedAt/lastVerifiedStatus on the row, so a foreign branch's
  // status would otherwise be mutable from another org.
  let verifyBranchId: number | null;
  try {
    verifyBranchId = parseBranchScopeQuery(req.body?.branchId);
    await assertBranchInOrg(orgId, verifyBranchId);
  } catch (e: unknown) {
    const status = (e as { status?: number })?.status ?? 400;
    res.status(status).json({ error: e instanceof Error ? e.message : "Invalid branchId" });
    return;
  }

  const [row] = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(
      and(
        eq(paymentsGatewaySettingsTable.orgId, orgId),
        eq(paymentsGatewaySettingsTable.gateway, gateway),
        verifyBranchId == null
          ? sql`${paymentsGatewaySettingsTable.branchId} IS NULL`
          : eq(paymentsGatewaySettingsTable.branchId, verifyBranchId),
      ),
    );
  if (!row) { res.status(404).json({ error: "Settings row not found — save the configuration first." }); return; }

  const adapter = getAdapter(gateway);
  if (!adapter) { res.status(400).json({ error: `Gateway "${gateway}" is not implemented yet.` }); return; }

  let creds;
  try {
    creds = loadCredentialsStrict(row);
  } catch (e: unknown) {
    if (e instanceof MissingSecretError || e instanceof InvalidSecretRefError) {
      const env = (e as MissingSecretError).envVar ?? null;
      const updated = await db.update(paymentsGatewaySettingsTable)
        .set({ lastVerifiedAt: new Date(), lastVerifiedStatus: "failed", lastVerifiedError: e.message })
        .where(eq(paymentsGatewaySettingsTable.id, row.id))
        .returning();
      res.status(422).json({ ok: false, error: e.message, envVar: env, settings: updated[0] ? publicSettings(updated[0]) : null });
      return;
    }
    throw e;
  }

  const result = await adapter.verifyCredentials(creds);
  const [updated] = await db
    .update(paymentsGatewaySettingsTable)
    .set({
      lastVerifiedAt: new Date(),
      lastVerifiedStatus: result.ok ? "ok" : "failed",
      lastVerifiedError: result.ok ? null : result.details ?? "Unknown error",
    })
    .where(eq(paymentsGatewaySettingsTable.id, row.id))
    .returning();

  res.json({ ok: result.ok, details: result.details, settings: updated ? publicSettings(updated) : null });
});

// ---------------------------------------------------------------------------
// Admin: sandbox probe outcomes (Task #862)
//
// A successful sandbox probe — verify keys → create order → complete payment →
// capture webhook → partial refund → refund webhook (see
// docs/runbooks/payments-sandbox-probe.md) — must be recorded before a gateway
// can be flipped from test to live. These endpoints let the runbook script and
// the admin UI record an outcome and read back the latest probe + history.
// ---------------------------------------------------------------------------

/**
 * Record a successful sandbox probe for a gateway in a given scope. Called by
 * the runbook script after it confirms the capture + refund webhooks, and by
 * the admin UI's "Record sandbox probe" affordance. Captured/refunded amounts
 * are integer minor units. Requires an existing (test-mode) settings row so we
 * can attribute the probe to a concrete configuration.
 */
router.post("/payments/gateways/:gateway/sandbox-probe", requireAuth, requireRbac("admin", null, null, "edit"), async (req, res): Promise<void> => {
  const gateway = String(req.params.gateway);
  if (!isKnownGateway(gateway)) { res.status(400).json({ error: "Unknown gateway" }); return; }
  if (!isProbeRequiredGateway(gateway)) {
    res.status(400).json({
      error: `Gateway "${gateway}" does not use a sandbox probe — only ${[...["payu", "phonepe"]].join(", ")} are probe-gated.`,
    });
    return;
  }
  const orgId = getOrgId(req);
  const userId = (req as any).user?.userId ?? null;
  const operatorName =
    (req as any).user?.fullName ?? (req as any).user?.username ?? null;

  let branchId: number | null;
  try {
    branchId = parseBranchScopeQuery(req.body?.branchId);
    await assertBranchInOrg(orgId, branchId);
  } catch (e: unknown) {
    const status = (e as { status?: number })?.status ?? 400;
    res.status(status).json({ error: e instanceof Error ? e.message : "Invalid branchId" });
    return;
  }

  const [settings] = await db
    .select()
    .from(paymentsGatewaySettingsTable)
    .where(
      and(
        eq(paymentsGatewaySettingsTable.orgId, orgId),
        eq(paymentsGatewaySettingsTable.gateway, gateway),
        branchId == null
          ? sql`${paymentsGatewaySettingsTable.branchId} IS NULL`
          : eq(paymentsGatewaySettingsTable.branchId, branchId),
      ),
    );
  if (!settings) {
    res.status(404).json({ error: "Settings row not found — save the configuration first, then run the probe." });
    return;
  }

  const capturedAmount = Number(req.body?.capturedAmount);
  const refundedAmount = Number(req.body?.refundedAmount);
  if (!Number.isInteger(capturedAmount) || capturedAmount < 0) {
    res.status(400).json({ error: "capturedAmount must be a non-negative integer in minor units." });
    return;
  }
  if (!Number.isInteger(refundedAmount) || refundedAmount < 0) {
    res.status(400).json({ error: "refundedAmount must be a non-negative integer in minor units." });
    return;
  }
  const intentId =
    req.body?.intentId != null && Number.isInteger(Number(req.body.intentId))
      ? Number(req.body.intentId)
      : null;
  const currency = typeof req.body?.currency === "string" ? req.body.currency : settings.defaultForCurrencies?.[0] ?? "INR";
  const notes = typeof req.body?.notes === "string" ? req.body.notes.slice(0, 2000) : null;

  const probe = await recordSandboxProbe({
    settingsId: settings.id,
    orgId,
    branchId,
    gateway,
    operatorId: userId,
    operatorName,
    currency,
    capturedAmount,
    refundedAmount,
    intentId,
    notes,
  });

  await logAuditTrail(req, {
    entityType: "payments_sandbox_probe",
    entityId: probe.id,
    action: "create",
    metadata: { gateway, branchId, capturedAmount, refundedAmount, intentId },
  });

  const status = classifyProbe(probe);
  res.status(201).json({ probe: publicProbe(probe), status: toProbeStatusDto(status) });
});

/**
 * Latest sandbox probe + recent history + freshness classification for a
 * gateway scope. Drives the inline "fresh / stale / missing" badge on the
 * admin Payment Gateways page.
 */
router.get("/payments/gateways/:gateway/sandbox-probe", requireAuth, requireRbac("admin", null, null, "view"), async (req, res): Promise<void> => {
  const gateway = String(req.params.gateway);
  if (!isKnownGateway(gateway)) { res.status(400).json({ error: "Unknown gateway" }); return; }
  const orgId = getOrgId(req);
  let branchId: number | null;
  try {
    branchId = parseBranchScopeQuery(req.query.branchId);
    await assertBranchInOrg(orgId, branchId);
  } catch (e: unknown) {
    const status = (e as { status?: number })?.status ?? 400;
    res.status(status).json({ error: e instanceof Error ? e.message : "Invalid branchId" });
    return;
  }

  const scope = { orgId, branchId, gateway };
  const history = await listSandboxProbes(scope, 20);
  const status = classifyProbe(history[0] ?? null);
  res.json({
    gateway,
    branchId,
    required: isProbeRequiredGateway(gateway),
    thresholdDays: probeFreshnessThresholdDays(),
    status: toProbeStatusDto(status),
    history: history.map(publicProbe),
    runbook: "docs/runbooks/payments-sandbox-probe.md",
  });
});

// ---------------------------------------------------------------------------
// Runtime: intents, status, refund
// ---------------------------------------------------------------------------

router.post("/payments/intents", requireAuth, requireRbac("billing", null, null, "create"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);
  const branchId = (req as any).user?.branchId ?? null;

  const amountRaw = req.body?.amount;
  const currency = (req.body?.currency as string | undefined)?.toUpperCase() ?? "INR";
  const amount = typeof amountRaw === "string" ? Number(amountRaw) : amountRaw;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount <= 0) {
    res.status(400).json({
      error:
        "amount must be a positive integer in the currency's smallest unit (paise for INR, cents for USD). " +
        "e.g. ₹499.00 → 49900.",
      code: "INVALID_AMOUNT",
    });
    return;
  }

  try {
    const result = await createIntent({
      orgId,
      branchId,
      currency,
      amount,
      linkedEntity: req.body?.linkedEntity,
      patientId: req.body?.patientId,
      description: req.body?.description,
      metadata: req.body?.metadata,
      preferredGateway: req.body?.gateway,
      createdBy: (req as any).user?.userId,
      patient: req.body?.patient,
    });
    res.status(201).json({
      intentId: result.intent.id,
      gateway: result.intent.gateway,
      gatewayOrderId: result.intent.gatewayOrderId,
      publicKeyId: result.publicKeyId,
      checkoutUrl: result.checkoutUrl,
      amount: result.intent.amount,
      currency: result.intent.currency,
      status: result.intent.status,
      extra: result.extra,
    });
  } catch (e: unknown) {
    if (e instanceof PaymentsNotConfiguredError) {
      res.status(503).json({ error: e.message, code: e.code });
      return;
    }
    const msg = e instanceof Error ? e.message : String(e);
    req.log?.error?.({ err: e }, "createIntent failed");
    res.status(502).json({ error: `Gateway error: ${msg}` });
  }
});

// Note: keep the param plain `:id` (Express 5 / path-to-regexp v8 no
// longer supports inline regex like `:id(\\d+)`). Non-numeric ids
// (e.g. the literal `/intents/pending`) call `next("route")` so the
// dedicated `/payments/intents/pending` listing handler below can match.
router.get("/payments/intents/:id", requireAuth, requireRbac("billing", null, null, "view"), async (req, res, next): Promise<void> => {
  const raw = String(req.params.id);
  if (!/^\d+$/.test(raw)) { next("route"); return; }
  const id = Number(raw);
  if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ error: "invalid id" }); return; }
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(paymentIntentsTable.branchId, scope);
  const conds = [eq(paymentIntentsTable.id, id), eq(paymentIntentsTable.orgId, orgId)];
  if (branchClause) conds.push(branchClause);
  const [intent] = await db.select().from(paymentIntentsTable).where(and(...conds));
  if (!intent) { res.status(404).json({ error: "Not found" }); return; }
  const txns = await db.select().from(paymentTransactionsTable).where(eq(paymentTransactionsTable.intentId, id));
  const refunds = await db.select().from(paymentRefundsTable).where(eq(paymentRefundsTable.intentId, id));
  const notifications = await db
    .select()
    .from(paymentNotificationsLogTable)
    .where(eq(paymentNotificationsLogTable.intentId, id))
    .orderBy(asc(paymentNotificationsLogTable.sentAt));
  res.json({ intent, transactions: txns, refunds, notifications });
});

/**
 * POST /payments/intents/:id/reconcile
 *
 * Re-query the gateway directly for the current state of this intent and
 * apply any terminal answer. Called by the patient-facing PaymentReturn
 * page when client-side polling hits its 90s deadline (the webhook never
 * arrived or the browser-redirect handoff dropped the verification ping)
 * and by the periodic reconciler worker.
 *
 * Authentication mirrors GET /payments/intents/:id — billing:view, plus
 * branch-scope enforcement so a user in branch A can't reconcile an intent
 * that belongs to branch B (cross-branch IDOR).
 *
 * The handler is intentionally idempotent and cheap to call repeatedly:
 * already-terminal intents short-circuit before any gateway call. That's
 * what powers the "Check again" retry button on the still-pending UI.
 */
router.post(
  "/payments/intents/:id/reconcile",
  requireAuth,
  requireRbac("billing", null, null, "view"),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ error: "invalid id" }); return; }
    const orgId = getOrgId(req);
    const scope = resolveRequestBranchScope(req);
    const branchClause = branchScopeWhere(paymentIntentsTable.branchId, scope);
    const conds = [eq(paymentIntentsTable.id, id), eq(paymentIntentsTable.orgId, orgId)];
    if (branchClause) conds.push(branchClause);
    const [pre] = await db.select().from(paymentIntentsTable).where(and(...conds));
    if (!pre) { res.status(404).json({ error: "Not found" }); return; }

    try {
      const r = await reconcileIntent({ intentId: id, orgId });
      // Return the full intent + transactions/refunds in the same shape as
      // GET /payments/intents/:id so the client can drop the response
      // straight into its existing snapshot state without a follow-up GET.
      const txns = await db
        .select()
        .from(paymentTransactionsTable)
        .where(eq(paymentTransactionsTable.intentId, id));
      const refunds = await db
        .select()
        .from(paymentRefundsTable)
        .where(eq(paymentRefundsTable.intentId, id));
      res.json({
        intent: r.intent,
        transactions: txns,
        refunds,
        reconcile: { outcome: r.outcome, message: r.message },
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      req.log.warn({ err: e, intentId: id }, "reconcile-intent failed");
      res.status(502).json({ error: msg, code: "RECONCILE_FAILED" });
    }
  },
);

router.post("/payments/intents/:id/refund", requireAuth, requireRbac("billing", null, null, "edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id) || id <= 0) { res.status(400).json({ error: "invalid id" }); return; }
  const orgId = getOrgId(req);
  // Branch scope is enforced here too — without it a billing user in branch A
  // could refund an intent that belongs to branch B (cross-branch IDOR).
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(paymentIntentsTable.branchId, scope);
  const conds = [eq(paymentIntentsTable.id, id), eq(paymentIntentsTable.orgId, orgId)];
  if (branchClause) conds.push(branchClause);
  const [intent] = await db.select().from(paymentIntentsTable).where(and(...conds));
  if (!intent) { res.status(404).json({ error: "Not found" }); return; }

  // Idempotency: prefer caller-supplied key, fall back to standard
  // `Idempotency-Key` HTTP header. Without one, repeated POSTs from a
  // double-submitted form would issue multiple gateway refunds.
  const idempotencyKeyRaw =
    (typeof req.body?.idempotencyKey === "string" && req.body.idempotencyKey) ||
    (typeof req.headers["idempotency-key"] === "string" && req.headers["idempotency-key"]) ||
    undefined;
  const idempotencyKey = idempotencyKeyRaw ? String(idempotencyKeyRaw).slice(0, 100) : undefined;

  // Amount, when provided, must be a positive integer in minor units.
  let amount: number | undefined;
  if (req.body?.amount != null) {
    const n = typeof req.body.amount === "string" ? Number(req.body.amount) : req.body.amount;
    if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) {
      res.status(400).json({
        error: "amount must be a positive integer in minor units (paise/cents). Omit to refund the full captured amount.",
        code: "INVALID_AMOUNT",
      });
      return;
    }
    amount = n;
  }

  try {
    const r = await issueRefund({
      intentId: id,
      amount,
      reason: req.body?.reason,
      createdBy: (req as any).user?.userId,
      idempotencyKey,
    });
    await logAuditTrail(req, { entityType: "payment_intents", entityId: id, action: "refund", metadata: r });
    res.json(r);
  } catch (e: unknown) {
    const code = (e as { code?: string })?.code;
    const msg = e instanceof Error ? e.message : String(e);
    if (code === "REFUND_EXCEEDS_CAPTURED" || code === "INVALID_REFUND_AMOUNT") {
      res.status(400).json({ error: msg, code });
      return;
    }
    if (code === "PAYMENTS_NOT_CONFIGURED") {
      res.status(503).json({ error: msg, code });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

// ---------------------------------------------------------------------------
// Webhooks (unauthenticated)
// ---------------------------------------------------------------------------
//
// The signature for both Razorpay and Stripe is computed over the *raw* JSON
// bytes — JSON.parse + JSON.stringify will NOT round-trip identically and
// will always fail HMAC. We rely on the `express.json({ verify })` hook in
// `app.ts` to stash a copy of those raw bytes on `req.rawBody`, which we
// then HMAC here.
//
// Auth: none. Authentication is the signature itself. We always return 200
// even on signature failure (logged + stored with signatureVerified=false)
// because gateways aggressively retry on non-2xx responses, which masks the
// actual diagnosis under a flood of duplicates.

router.post(
  "/payments/webhooks/:gateway",
  async (req, res): Promise<void> => {
    const gateway = req.params.gateway;
    if (!isKnownGateway(gateway)) { res.status(404).json({ error: "Unknown gateway" }); return; }
    const adapter = getAdapter(gateway);
    if (!adapter) { res.status(404).json({ error: `Gateway "${gateway}" not implemented` }); return; }

    const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
    if (!rawBody || !Buffer.isBuffer(rawBody)) {
      // Should be impossible if app.ts is wired correctly, but guarding
      // here protects HMAC verification from being silently bypassed.
      res.status(200).json({
        received: true,
        ignored: true,
        reason: "Server misconfigured: raw request body unavailable.",
      });
      return;
    }

    // Verify against every enabled, fully-configured row for this gateway via
    // the shared verifier — the same function a later admin replay re-runs, so
    // the live path and replay can never diverge. The first row whose webhook
    // secret produces a matching HMAC wins, and we attribute the event to that
    // row's org/branch (correct for multi-tenant, safe single-tenant).
    const { matched, candidateCount } = await verifyWebhookAgainstSettings({
      gateway,
      adapter,
      rawBody,
      headers: req.headers,
    });

    if (!matched) {
      // No enabled, fully-configured row exists OR the signature didn't
      // match any of them. Both cases are intentionally a 200 ignored:
      //   - "not configured" so external gateways stop retrying,
      //   - "bad signature" so an attacker can't probe for tenants by
      //     watching status codes. Verification failures are still logged
      //     server-side via the request logger.
      const reason = candidateCount === 0
        ? "Gateway not configured"
        : "Signature did not match any configured webhook secret";
      req.log?.warn?.({ gateway, reason }, "payment webhook not processed");
      res.status(200).json({ received: true, ignored: true, reason });
      return;
    }

    // express.json() has already given us the parsed body. Note that we use
    // the parsed object only for *parsing* the event shape — the HMAC was
    // computed over rawBody above, before we trusted any of this content.
    const parsed: unknown = req.body ?? {};

    const result = await ingestWebhook({
      gateway,
      adapter,
      signatureVerified: true,
      rawJson: parsed,
      orgId: matched.orgId,
      branchId: matched.branchId,
      // Persist the exact bytes + headers so an admin can later re-verify and
      // replay this event without us ever trusting the stored payload blindly.
      rawBody,
      headers: req.headers,
    });
    res.status(200).json({ received: true, ...result, signatureVerified: true });
  },
);

// ---------------------------------------------------------------------------
// Read-only listing (for an admin / finance "all payment intents" tab later)
// ---------------------------------------------------------------------------

/**
 * GET /payments/intents/pending
 *
 * Admin-only listing of payment intents that are still in a non-terminal
 * state (`created` / `requires_action` / `processing`) and have been
 * sitting that way for at least `olderThanMinutes` (default 10, matching
 * the periodic reconciler's `STUCK_AFTER_MS`). Used by the
 * "Payments → Pending" admin page so operators can see what the
 * background reconciler is retrying — and intervene before patients
 * call in.
 *
 * For each row we attach the in-memory `lastAttempt` snapshot from the
 * reconciler so the UI can show "Last attempt 3m ago — pending" without
 * us persisting an extra audit table.
 *
 * Filters:
 *   - `gateway` — restrict to one gateway
 *   - `branchId` — `org` / a positive int (org-wide rows have NULL branch)
 *   - `olderThanMinutes` — clamp 0..1440 (24h); helpful for a "show me
 *     everything currently non-terminal" view set to 0.
 *   - `limit` — clamp 1..200, default 100
 *
 * RBAC: `admin:view`. The intents listing in the runtime block is
 * `billing:view`; this one is admin because it exposes the reconciler's
 * internal state and is only useful to operators.
 */
router.get("/payments/intents/pending", requireAuth, requireRbac("admin", null, null, "view"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);

  // Optional gateway filter.
  const gatewayQ = typeof req.query.gateway === "string" ? req.query.gateway.trim() : "";
  if (gatewayQ && !isKnownGateway(gatewayQ)) {
    res.status(400).json({ error: `Unknown gateway "${gatewayQ}". Allowed: ${PAYMENT_GATEWAYS.join(", ")}` });
    return;
  }

  // Optional branch filter — `org` / positive int. Missing/empty means
  // "all branches in this org" (we don't restrict). This differs from the
  // settings routes because here the admin wants a cross-branch ops view
  // by default.
  let branchFilter: number | null | "all" = "all";
  if (req.query.branchId != null && req.query.branchId !== "") {
    try {
      const parsed = parseBranchScopeQuery(req.query.branchId);
      await assertBranchInOrg(orgId, parsed);
      branchFilter = parsed; // null = org-wide rows; number = that branch
    } catch (e: unknown) {
      const status = (e as { status?: number })?.status ?? 400;
      res.status(status).json({ error: e instanceof Error ? e.message : "Invalid branchId" });
      return;
    }
  }

  const olderThanMinutesRaw = Number(req.query.olderThanMinutes);
  const olderThanMinutes = Number.isFinite(olderThanMinutesRaw)
    ? Math.min(Math.max(Math.trunc(olderThanMinutesRaw), 0), 1440)
    : 10;
  const cutoff = new Date(Date.now() - olderThanMinutes * 60 * 1000);

  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);

  const conds: any[] = [
    eq(paymentIntentsTable.orgId, orgId),
    inArray(paymentIntentsTable.status, ["created", "requires_action", "processing"]),
    sql`${paymentIntentsTable.updatedAt} <= ${cutoff}`,
  ];
  if (gatewayQ) conds.push(eq(paymentIntentsTable.gateway, gatewayQ));
  if (branchFilter !== "all") {
    conds.push(
      branchFilter == null
        ? sql`${paymentIntentsTable.branchId} IS NULL`
        : eq(paymentIntentsTable.branchId, branchFilter),
    );
  }

  const rows = await db
    .select({
      id: paymentIntentsTable.id,
      orgId: paymentIntentsTable.orgId,
      branchId: paymentIntentsTable.branchId,
      gateway: paymentIntentsTable.gateway,
      gatewayOrderId: paymentIntentsTable.gatewayOrderId,
      currency: paymentIntentsTable.currency,
      amount: paymentIntentsTable.amount,
      status: paymentIntentsTable.status,
      linkedEntityType: paymentIntentsTable.linkedEntityType,
      linkedEntityId: paymentIntentsTable.linkedEntityId,
      patientId: paymentIntentsTable.patientId,
      description: paymentIntentsTable.description,
      createdAt: paymentIntentsTable.createdAt,
      updatedAt: paymentIntentsTable.updatedAt,
    })
    .from(paymentIntentsTable)
    .where(and(...conds))
    .orderBy(sql`${paymentIntentsTable.updatedAt} ASC`)
    .limit(limit);

  // Decorate with the in-memory reconciler snapshot. Rows the worker has
  // never touched in this process come back with `null`, which the UI
  // renders as "no attempts yet (will retry)".
  const reconcilerState = getReconcilerState(rows.map((r) => r.id));

  // Active branches in this org for the filter dropdown — we send these
  // alongside so the UI doesn't need a second roundtrip.
  const branchRows = await db
    .select({ id: authBranchesTable.id, name: authBranchesTable.name, code: authBranchesTable.code })
    .from(authBranchesTable)
    .where(and(eq(authBranchesTable.orgId, orgId), eq(authBranchesTable.isActive, true)))
    .orderBy(asc(authBranchesTable.id));

  res.json({
    intents: rows.map((r) => ({
      ...r,
      ageMs: Date.now() - new Date(r.updatedAt as unknown as Date).getTime(),
      lastAttempt: reconcilerState[r.id] ?? null,
    })),
    filters: {
      gateway: gatewayQ || null,
      branchId: branchFilter === "all" ? null : branchFilter,
      branchScope: branchFilter === "all" ? "all" : (branchFilter == null ? "org" : "branch"),
      olderThanMinutes,
      limit,
    },
    branches: branchRows,
    gateways: PAYMENT_GATEWAYS,
  });
});

router.get("/payments/intents/active", requireAuth, requireRbac("billing", null, null, "view"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(paymentIntentsTable.branchId, scope);

  const linkedEntityType = typeof req.query.linkedEntityType === "string" ? req.query.linkedEntityType.trim() : "";
  const linkedEntityId = Number(req.query.linkedEntityId);

  if (!linkedEntityType || !Number.isFinite(linkedEntityId) || linkedEntityId <= 0) {
    res.status(400).json({ error: "linkedEntityType (string) and linkedEntityId (positive integer) are required." });
    return;
  }

  let amountFilter: number | undefined;
  if (req.query.amount != null && req.query.amount !== "") {
    const n = Number(req.query.amount);
    if (!Number.isInteger(n) || n <= 0) {
      res.status(400).json({ error: "amount must be a positive integer in minor units (paise/cents)." });
      return;
    }
    amountFilter = n;
  }

  const NON_TERMINAL = ["created", "requires_action", "processing"];

  const conds: any[] = [
    eq(paymentIntentsTable.orgId, orgId),
    eq(paymentIntentsTable.linkedEntityType, linkedEntityType),
    eq(paymentIntentsTable.linkedEntityId, linkedEntityId),
    inArray(paymentIntentsTable.status, NON_TERMINAL),
    // Never reuse an intent whose gateway order has lapsed, even if the
    // background expiry sweep hasn't flipped it to `expired` yet. Rows with
    // a NULL expiresAt (legacy / processing) are still eligible.
    sql`(${paymentIntentsTable.expiresAt} IS NULL OR ${paymentIntentsTable.expiresAt} > now())`,
  ];
  if (branchClause) conds.push(branchClause);
  if (amountFilter != null) {
    conds.push(eq(paymentIntentsTable.amount, amountFilter));
  }

  const rows = await db
    .select()
    .from(paymentIntentsTable)
    .where(and(...conds))
    .orderBy(sql`${paymentIntentsTable.createdAt} DESC`)
    .limit(5);

  const intent = rows.find((r) => {
    const meta = r.metadata as Record<string, unknown> | undefined;
    return !!meta?._checkout;
  });

  if (!intent) {
    res.json({ intent: null });
    return;
  }

  const checkout = (intent.metadata as Record<string, unknown>)?._checkout as Record<string, unknown> | undefined;

  res.json({
    intent: {
      intentId: intent.id,
      gateway: intent.gateway,
      gatewayOrderId: intent.gatewayOrderId,
      publicKeyId: checkout?.publicKeyId ?? "",
      checkoutUrl: checkout?.checkoutUrl ?? undefined,
      amount: Number(intent.amount),
      currency: intent.currency,
      status: intent.status,
      extra: checkout?.extra ?? undefined,
    },
  });
});

router.get("/payments/intents", requireAuth, requireRbac("billing", null, null, "view"), async (req, res): Promise<void> => {
  const orgId = getOrgId(req);
  const scope = resolveRequestBranchScope(req);
  const branchClause = branchScopeWhere(paymentIntentsTable.branchId, scope);
  const conds = [eq(paymentIntentsTable.orgId, orgId)];
  if (branchClause) conds.push(branchClause);
  const status = (req.query.status as string | undefined)?.trim();
  if (status) conds.push(eq(paymentIntentsTable.status, status));
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const rows = await db
    .select()
    .from(paymentIntentsTable)
    .where(and(...conds))
    .orderBy(sql`${paymentIntentsTable.createdAt} DESC`)
    .limit(limit);
  res.json({ intents: rows });
});

router.get("/payments/webhook-events", requireAuth, requireRbac("admin", null, null, "view"), async (req, res): Promise<void> => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const gateway = req.query.gateway as string | undefined;
  const orgId = getOrgId(req);
  // Webhook events are tenant-scoped: an admin should never see events that
  // landed under another org's webhook secret. Note we deliberately keep
  // org_id NULL events (e.g. unrecognized signatures from a misconfigured
  // gateway) out of the per-tenant view; those are inspected via DB tools.
  const conds: any[] = [eq(paymentWebhookEventsTable.orgId, orgId)];
  if (gateway) conds.push(eq(paymentWebhookEventsTable.gateway, gateway));
  const rows = await db
    .select()
    .from(paymentWebhookEventsTable)
    .where(and(...conds))
    .orderBy(sql`${paymentWebhookEventsTable.receivedAt} DESC`)
    .limit(limit);
  res.json({ events: rows });
});

/**
 * POST /payments/webhook-events/:id/replay
 *
 * Re-process a previously-received webhook event against our own ingest path.
 * Operators use this when an event landed but got stuck (typically
 * "No matching intent" from a multi-branch routing miss, or the intent was
 * created after the event arrived). After fixing the underlying config, a
 * replay re-links the stored payload to an intent and applies the state
 * transition — upserting onto the SAME (gateway, event_id) row rather than
 * creating a duplicate.
 *
 * RBAC: `admin:edit` (a state-changing action, unlike the read-only listing).
 * The replay is org-scoped: the event must belong to the caller's org.
 * Every replay is audit-logged against the original webhook event id.
 */
router.post(
  "/payments/webhook-events/:id/replay",
  requireAuth,
  requireRbac("admin", null, null, "edit"),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Invalid webhook event id" });
      return;
    }
    const orgId = getOrgId(req);
    try {
      const result = await replayWebhookEvent({ eventRowId: id, orgId });
      await logAuditTrail(req, {
        entityType: "payment_webhook_events",
        entityId: id,
        action: "replay",
        oldValue: result.previousStatus,
        newValue: result.processingStatus,
        metadata: {
          gateway: result.gateway,
          eventId: result.eventId,
          eventType: result.eventType,
          intentId: result.intentId ?? null,
          branchId: result.branchId,
        },
      });
      res.json({ replay: result });
    } catch (e: unknown) {
      if (e instanceof WebhookEventNotFoundError) {
        res.status(404).json({ error: e.message });
        return;
      }
      if (e instanceof WebhookReplayUnverifiableError) {
        // Fail closed: we could not re-establish the webhook's authenticity,
        // so no payment state was changed. 422 = understood but unprocessable.
        res.status(422).json({ error: e.message, reason: e.reason });
        return;
      }
      req.log?.error?.({ err: e, webhookEventId: id }, "payment webhook replay failed");
      res.status(500).json({ error: e instanceof Error ? e.message : "Replay failed" });
    }
  },
);

export default router;
