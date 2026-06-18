/**
 * Payments sandbox probe — one-shot helper for the runbook at
 *   docs/runbooks/payments-sandbox-probe.md
 *
 * Walks an operator through the API-callable half of the PayU/PhonePe
 * sandbox happy-path:
 *
 *   1. POST /payments/gateways/:gateway/verify  (Verify Keys)
 *   2. POST /payments/intents                   (createOrder)
 *   3. PAUSE — operator pays in a browser using the printed checkout URL
 *   4. Poll  GET  /payments/intents/:id         until intent.status = succeeded
 *   5. POST /payments/intents/:id/refund        (partial)
 *   6. Poll  GET  /payments/intents/:id         until refund.status = succeeded
 *   7. GET  /payments/webhook-events            (audit)
 *
 * Usage:
 *
 *   pnpm --filter @workspace/scripts run payments-sandbox-probe -- \
 *     --base-url "https://$REPLIT_DEV_DOMAIN" \
 *     --gateway payu \
 *     --auth "Bearer $ADMIN_TOKEN" \
 *     --amount 49900
 *
 * Flags:
 *   --base-url <url>     Required. e.g. "https://my-app.replit.dev"
 *   --gateway <name>     Required. One of: payu, phonepe
 *   --auth <header>      Required. Full value of the `Authorization` header
 *                        (or pass --cookie instead).
 *   --cookie <header>    Optional. Full `Cookie` header value, used in place
 *                        of --auth for session-cookie auth.
 *   --amount <minor>     Optional. Intent amount in minor units (default 49900).
 *   --currency <iso>     Optional. ISO currency code (default INR).
 *   --refund <minor>     Optional. Partial refund amount (default = floor(amount/2)).
 *   --skip-refund        Optional. Stop after the payment.captured webhook.
 *   --poll-timeout <s>   Optional. Seconds to wait for each webhook (default 120).
 *   --success-url <url>  Optional. PayU surl / PhonePe redirectUrl.
 *   --callback-url <url> Optional. PhonePe callbackUrl. Defaults to
 *                        <base-url>/api/payments/webhooks/phonepe.
 *   --failure-url <url>  Optional. PayU furl. Defaults to --success-url.
 *
 * The script intentionally has zero non-stdlib dependencies — it only
 * uses Node 20+ globals (fetch, parseArgs, setTimeout).
 */

import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";

type GatewayName = "payu" | "phonepe";

interface Args {
  baseUrl: string;
  gateway: GatewayName;
  auth?: string;
  cookie?: string;
  amount: number;
  currency: string;
  refund?: number;
  skipRefund: boolean;
  pollTimeoutMs: number;
  successUrl: string;
  failureUrl: string;
  callbackUrl: string;
}

function die(msg: string): never {
  process.stderr.write(`\n[probe] ERROR: ${msg}\n\n`);
  process.exit(1);
}

function parseCli(): Args {
  // pnpm forwards the literal `--` separator from `pnpm run script -- args`
  // straight into argv, which Node's parseArgs interprets as POSIX
  // end-of-options and would then treat every flag after it as positional.
  // Strip those separators so both invocation styles work:
  //   pnpm --filter @workspace/scripts run payments-sandbox-probe -- --base-url …
  //   pnpm --filter @workspace/scripts exec tsx ./src/payments-sandbox-probe.ts --base-url …
  const argv = process.argv.slice(2).filter((a) => a !== "--");
  const { values } = parseArgs({
    args: argv,
    options: {
      "base-url": { type: "string" },
      gateway: { type: "string" },
      auth: { type: "string" },
      cookie: { type: "string" },
      amount: { type: "string", default: "49900" },
      currency: { type: "string", default: "INR" },
      refund: { type: "string" },
      "skip-refund": { type: "boolean", default: false },
      "poll-timeout": { type: "string", default: "120" },
      "success-url": { type: "string" },
      "failure-url": { type: "string" },
      "callback-url": { type: "string" },
      help: { type: "boolean", default: false, short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  const baseUrl = (values["base-url"] ?? "").replace(/\/+$/, "");
  if (!baseUrl) die("--base-url is required (e.g. https://my-app.replit.dev)");
  const gateway = values.gateway as GatewayName | undefined;
  if (gateway !== "payu" && gateway !== "phonepe") {
    die("--gateway must be one of: payu, phonepe");
  }
  if (!values.auth && !values.cookie) {
    die("one of --auth or --cookie is required");
  }
  const amount = Number(values.amount);
  if (!Number.isInteger(amount) || amount <= 0) {
    die("--amount must be a positive integer in minor units");
  }
  const refund = values.refund != null ? Number(values.refund) : undefined;
  if (refund != null && (!Number.isInteger(refund) || refund <= 0)) {
    die("--refund must be a positive integer in minor units");
  }
  const pollSeconds = Number(values["poll-timeout"]);
  if (!Number.isFinite(pollSeconds) || pollSeconds <= 0) {
    die("--poll-timeout must be a positive number of seconds");
  }
  const successUrl = values["success-url"] ?? `${baseUrl}/payments/return?status=ok`;
  const failureUrl = values["failure-url"] ?? `${baseUrl}/payments/return?status=fail`;
  const callbackUrl = values["callback-url"] ?? `${baseUrl}/api/payments/webhooks/${gateway}`;

  const result: Args = {
    baseUrl,
    gateway,
    amount,
    currency: (values.currency ?? "INR").toUpperCase(),
    skipRefund: Boolean(values["skip-refund"]),
    pollTimeoutMs: pollSeconds * 1000,
    successUrl,
    failureUrl,
    callbackUrl,
  };
  if (values.auth) result.auth = values.auth;
  if (values.cookie) result.cookie = values.cookie;
  if (refund != null) result.refund = refund;
  return result;
}

function printHelp(): void {
  process.stdout.write(
    `payments-sandbox-probe — exercise the PayU/PhonePe sandbox happy-path.\n\n` +
      `Usage:\n` +
      `  pnpm --filter @workspace/scripts run payments-sandbox-probe -- \\\n` +
      `    --base-url <url> --gateway <payu|phonepe> --auth "Bearer <token>"\n\n` +
      `See docs/runbooks/payments-sandbox-probe.md for the full walkthrough.\n`,
  );
}

function authHeaders(args: Args): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", accept: "application/json" };
  if (args.auth) h["Authorization"] = args.auth;
  if (args.cookie) h["Cookie"] = args.cookie;
  return h;
}

interface ApiCall {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
}

async function callApi(args: Args, call: ApiCall): Promise<{ status: number; json: unknown; text: string }> {
  const url = `${args.baseUrl}${call.path.startsWith("/") ? "" : "/"}${call.path}`;
  const init: RequestInit = { method: call.method, headers: authHeaders(args) };
  if (call.body !== undefined) init.body = JSON.stringify(call.body);
  let r: Response;
  try {
    r = await fetch(url, init);
  } catch (e: unknown) {
    // Network-layer failures (DNS, refused, TLS) bubble out of fetch as a
    // generic TypeError. Surface a friendlier message rather than dumping
    // an undici stack trace at the operator.
    const msg = e instanceof Error ? e.message : String(e);
    die(`Network error talking to ${url}: ${msg}`);
  }
  const text = await r.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // leave json null
  }
  return { status: r.status, json, text };
}

function header(s: string): void {
  process.stdout.write(`\n${"=".repeat(72)}\n${s}\n${"=".repeat(72)}\n`);
}

function step(s: string): void {
  process.stdout.write(`\n--- ${s} ---\n`);
}

function pretty(o: unknown): string {
  try {
    return JSON.stringify(o, null, 2);
  } catch {
    return String(o);
  }
}

interface IntentDetail {
  intent: { id: number; status: string; amount: number | string; gatewayOrderId?: string | null };
  transactions: Array<{ id: number; status: string; gatewayTxnId?: string | null; amount?: number | string | null }>;
  refunds: Array<{ id: number; status: string; gatewayRefundId?: string | null; amount?: number | string | null }>;
}

async function pollIntent(
  args: Args,
  intentId: number,
  predicate: (d: IntentDetail) => boolean,
  label: string,
): Promise<IntentDetail> {
  const start = Date.now();
  const intervalMs = 3000;
  let lastSnapshot: IntentDetail | null = null;
  while (Date.now() - start < args.pollTimeoutMs) {
    const r = await callApi(args, { method: "GET", path: `/api/payments/intents/${intentId}` });
    if (r.status !== 200 || r.json == null) {
      process.stdout.write(
        `[poll] ${label}: GET intent returned ${r.status}: ${r.text.slice(0, 200)}\n`,
      );
    } else {
      const d = r.json as IntentDetail;
      lastSnapshot = d;
      const elapsed = Math.round((Date.now() - start) / 1000);
      process.stdout.write(
        `[poll ${elapsed}s] ${label}: intent.status=${d.intent.status} ` +
          `transactions=${d.transactions.length} refunds=${d.refunds.length}\n`,
      );
      if (predicate(d)) return d;
    }
    await sleep(intervalMs);
  }
  if (lastSnapshot) {
    process.stdout.write(`\n[poll] last snapshot:\n${pretty(lastSnapshot)}\n`);
  }
  die(`Timed out after ${args.pollTimeoutMs / 1000}s waiting for: ${label}`);
}

async function runVerify(args: Args): Promise<void> {
  step(`1. Verify Keys (${args.gateway})`);
  const r = await callApi(args, {
    method: "POST",
    path: `/api/payments/gateways/${args.gateway}/verify`,
    body: {},
  });
  process.stdout.write(`HTTP ${r.status}\n${pretty(r.json ?? r.text)}\n`);
  if (r.status !== 200) die(`Verify Keys returned HTTP ${r.status} — fix the gateway settings before continuing.`);
  const j = r.json as { ok?: boolean; details?: string } | null;
  if (!j?.ok) die(`Verify Keys reported failure: ${j?.details ?? "unknown"}`);
  process.stdout.write(`✓ Verify Keys OK\n`);
}

async function runCreateIntent(
  args: Args,
): Promise<{ intentId: number; checkoutUrl?: string; extra?: Record<string, unknown> }> {
  step(`2. Create intent (${args.gateway}, ${args.amount} ${args.currency})`);
  const metadata =
    args.gateway === "payu"
      ? { successUrl: args.successUrl, failureUrl: args.failureUrl }
      : { redirectUrl: args.successUrl, callbackUrl: args.callbackUrl };
  const body = {
    amount: args.amount,
    currency: args.currency,
    gateway: args.gateway,
    description: "sandbox probe (scripts/src/payments-sandbox-probe.ts)",
    patient: { name: "Probe Patient", email: "probe@example.invalid", phone: "9999999999" },
    metadata,
  };
  const r = await callApi(args, { method: "POST", path: `/api/payments/intents`, body });
  process.stdout.write(`HTTP ${r.status}\n${pretty(r.json ?? r.text)}\n`);
  if (r.status !== 201) die(`createIntent failed (HTTP ${r.status}).`);
  const j = r.json as {
    intentId: number;
    checkoutUrl?: string;
    extra?: Record<string, unknown>;
  } | null;
  if (!j?.intentId) die("createIntent response did not include an intentId.");
  const result: { intentId: number; checkoutUrl?: string; extra?: Record<string, unknown> } = {
    intentId: j.intentId,
  };
  if (j.checkoutUrl) result.checkoutUrl = j.checkoutUrl;
  if (j.extra) result.extra = j.extra;
  return result;
}

function printCheckoutInstructions(
  gateway: GatewayName,
  checkoutUrl: string | undefined,
  extra: Record<string, unknown> | undefined,
): void {
  step(`3. Pay in a browser (sandbox)`);
  if (gateway === "phonepe") {
    if (!checkoutUrl) {
      process.stdout.write(
        `[warn] PhonePe did not return a redirect URL. Inspect the create-intent response above.\n`,
      );
      return;
    }
    process.stdout.write(`Open this URL in a browser and pay with a PhonePe sandbox UPI handle:\n\n  ${checkoutUrl}\n\n`);
    return;
  }
  // PayU: needs a form POST. Build a tiny HTML scratch page the operator
  // can paste into a browser.
  const formFields = (extra?.formFields ?? {}) as Record<string, string>;
  const action = checkoutUrl ?? "https://test.payu.in/_payment";
  process.stdout.write(
    `PayU's checkout is a form POST. Save the HTML below to a file (or paste\n` +
      `into a browser DevTools console as a data: URL) and submit it:\n\n`,
  );
  const inputs = Object.entries(formFields)
    .map(([k, v]) => `  <input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(String(v))}">`)
    .join("\n");
  process.stdout.write(
    `<!doctype html>\n<form id="f" method="POST" action="${action}">\n${inputs}\n</form>\n` +
      `<script>document.getElementById('f').submit();</script>\n\n`,
  );
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function runRefund(args: Args, intentId: number, capturedAmount: number): Promise<{ refundId: number }> {
  const refundAmount = args.refund ?? Math.floor(capturedAmount / 2);
  if (refundAmount <= 0 || refundAmount > capturedAmount) {
    die(
      `Refund amount ${refundAmount} is invalid (captured = ${capturedAmount}). Pass --refund <minor> to override.`,
    );
  }
  step(`5. Issue partial refund (${refundAmount} of ${capturedAmount})`);
  const idempotencyKey = `probe-${Date.now()}`;
  const url = `${args.baseUrl}/api/payments/intents/${intentId}/refund`;
  const r = await fetch(url, {
    method: "POST",
    headers: { ...authHeaders(args), "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({ amount: refundAmount, reason: "sandbox probe partial refund" }),
  });
  const text = await r.text();
  let j: unknown = null;
  try {
    j = text ? JSON.parse(text) : null;
  } catch {
    /* ignore */
  }
  process.stdout.write(`HTTP ${r.status}\n${pretty(j ?? text)}\n`);
  if (r.status !== 200) die(`refund failed (HTTP ${r.status}).`);
  // service.ts::issueRefund returns { refundId, gatewayRefundId, status, idempotent? }
  // and the route does res.json(r) — so the fields live at the top level.
  const refundId = (j as { refundId?: number } | null)?.refundId;
  if (!refundId) die("refund response did not include a refundId.");
  return { refundId };
}

async function listRecentEvents(args: Args): Promise<void> {
  step(`7. Recent webhook events`);
  const r = await callApi(args, {
    method: "GET",
    path: `/api/payments/webhook-events?gateway=${args.gateway}&limit=10`,
  });
  if (r.status !== 200) {
    process.stdout.write(`[warn] webhook-events returned HTTP ${r.status}: ${r.text.slice(0, 200)}\n`);
    return;
  }
  const events = (r.json as { events?: Array<Record<string, unknown>> } | null)?.events ?? [];
  if (events.length === 0) {
    process.stdout.write(`(no events for ${args.gateway})\n`);
    return;
  }
  for (const e of events) {
    const summary = {
      receivedAt: e.receivedAt ?? e.received_at,
      eventType: e.eventType ?? e.event_type,
      eventId: e.eventId ?? e.event_id,
      processedStatus: e.processedStatus ?? e.processed_status,
      processingError: e.processingError ?? e.processing_error,
    };
    process.stdout.write(`${pretty(summary)}\n`);
  }
}

async function waitForOperator(prompt: string): Promise<void> {
  if (!process.stdin.isTTY) {
    process.stdout.write(
      `[non-tty] not pausing — assuming the operator is watching the logs. ` +
        `Re-run with a TTY to get an interactive pause.\n`,
    );
    return;
  }
  process.stdout.write(`\n${prompt}\nPress ENTER once you've done that... `);
  await new Promise<void>((resolve) => {
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    const onData = (): void => {
      process.stdin.removeListener("data", onData);
      process.stdin.pause();
      resolve();
    };
    process.stdin.on("data", onData);
  });
}

async function main(): Promise<void> {
  const args = parseCli();
  header(`Payments sandbox probe — gateway=${args.gateway} base=${args.baseUrl}`);

  await runVerify(args);
  const created = await runCreateIntent(args);
  printCheckoutInstructions(args.gateway, created.checkoutUrl, created.extra);

  await waitForOperator(
    `Complete the sandbox payment in your browser. The probe will then poll\n` +
      `GET /payments/intents/${created.intentId} until the captured webhook lands.`,
  );

  step(`4. Poll for payment.captured webhook`);
  const captured = await pollIntent(
    args,
    created.intentId,
    (d) => d.intent.status === "succeeded" && d.transactions.some((t) => t.status === "captured"),
    "intent.status=succeeded + captured transaction",
  );
  const capturedTxn = captured.transactions.find((t) => t.status === "captured");
  const capturedAmount = Number(capturedTxn?.amount ?? captured.intent.amount);
  process.stdout.write(`✓ Captured: gatewayTxnId=${capturedTxn?.gatewayTxnId ?? "(none)"} amount=${capturedAmount}\n`);

  if (args.skipRefund) {
    header(`Skipping refund (--skip-refund). Probe complete.`);
    await listRecentEvents(args);
    return;
  }

  const { refundId } = await runRefund(args, created.intentId, capturedAmount);

  step(`6. Poll for refund.processed webhook`);
  const refunded = await pollIntent(
    args,
    created.intentId,
    (d) => d.refunds.some((r) => r.id === refundId && r.status === "succeeded"),
    `refunds[id=${refundId}].status=succeeded`,
  );
  const refundRow = refunded.refunds.find((r) => r.id === refundId);
  const refundedAmount = Number(refundRow?.amount ?? 0);
  process.stdout.write(
    `✓ Refunded: gatewayRefundId=${refundRow?.gatewayRefundId ?? "(none)"} amount=${refundRow?.amount}\n`,
  );

  await recordProbe(args, {
    capturedAmount,
    refundedAmount,
    intentId: created.intentId,
  });

  await listRecentEvents(args);
  header(`✓ Probe complete for ${args.gateway}. Safe to consider live mode for this gateway.`);
}

/**
 * Persist the successful probe outcome so the PUT guard will allow flipping
 * this gateway to live mode. Non-fatal: a recording failure shouldn't mask the
 * fact that the happy-path itself succeeded, but we warn loudly so the operator
 * knows the live-mode switch will still be blocked until a probe is recorded.
 */
async function recordProbe(
  args: Args,
  outcome: { capturedAmount: number; refundedAmount: number; intentId: number },
): Promise<void> {
  step(`8. Record sandbox probe outcome`);
  const r = await callApi(args, {
    method: "POST",
    path: `/api/payments/gateways/${args.gateway}/sandbox-probe`,
    body: {
      capturedAmount: Math.round(outcome.capturedAmount),
      refundedAmount: Math.round(outcome.refundedAmount),
      intentId: outcome.intentId,
      notes: "Recorded automatically by payments-sandbox-probe script.",
    },
  });
  if (r.status === 201) {
    process.stdout.write(`✓ Probe recorded — ${args.gateway} can now be switched to live mode.\n`);
    return;
  }
  process.stdout.write(
    `[warn] Could not record the probe (HTTP ${r.status}): ${r.text.slice(0, 300)}\n` +
      `       The sandbox happy-path PASSED, but live mode stays blocked until a probe is recorded.\n` +
      `       Record one from the admin Payment Gateways page (Record sandbox probe), or re-run this script.\n`,
  );
}

main().catch((e: unknown) => {
  const msg = e instanceof Error ? e.stack ?? e.message : String(e);
  process.stderr.write(`\n[probe] uncaught error:\n${msg}\n`);
  process.exit(1);
});
