import { db } from "@workspace/db";
import { orgSettingsTable } from "@workspace/db";
import { sql, eq, type SQL } from "drizzle-orm";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { validateEgressUrl } from "../abdm/gateway";
import { upsertAdminAlert, resolveAdminAlert } from "../admin-alerts";
import { evaluatePurgerFailureAlert, notifyPurgerTickOutcome } from "./purger-failure-alerts";
import { evaluateDeliveryFailureAlert } from "./delivery-failure-alerts";
import emitter from "../../realtime/realtimeEmitter";
import { ALL_WEBHOOK_EVENT_NAMES, RETIRED_EVENT_NAMES } from "./webhook-events";

export const WEBHOOK_EVENTS_DOCS_PATH = "/api/public-api/docs/webhook-events.md";

const KNOWN_WEBHOOK_EVENT_NAMES: ReadonlySet<string> = new Set<string>([
  ...ALL_WEBHOOK_EVENT_NAMES,
  "*",
]);

/**
 * Maximum Levenshtein (edit) distance at which a catalogue entry is
 * considered a plausible "did you mean…?" for an unknown event name.
 * Two keeps the suggestion tight — `patiet.created` -> `patient.created`
 * (distance 1) lands, but `completely.bogus` stays unmatched rather
 * than being mapped to some superficially similar but wrong event.
 */
const SUGGESTION_MAX_DISTANCE = 2;

/**
 * Classic iterative Levenshtein edit distance between two strings.
 * Used to find the nearest catalogue entry for an unknown event name
 * so the 400 response can carry a "did you mean…?" suggestion. Pure /
 * allocation-light (single rolling row); the inputs here are short
 * event names so cost is negligible.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        prev[j]! + 1, // deletion
        curr[j - 1]! + 1, // insertion
        prev[j - 1]! + cost, // substitution
      );
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length]!;
}

/**
 * Find the closest catalogue event name to `name` within
 * `SUGGESTION_MAX_DISTANCE` edits, or `null` if nothing is close
 * enough. Ties on distance are broken by catalogue order (the first
 * matching entry in `ALL_WEBHOOK_EVENT_NAMES`) so the suggestion is
 * deterministic. The wildcard `*` is never suggested — it is not a
 * thing a partner would have meant to type.
 */
export function suggestClosestEventName(name: string): string | null {
  let best: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of ALL_WEBHOOK_EVENT_NAMES) {
    const d = levenshteinDistance(name, candidate);
    if (d < bestDistance) {
      best = candidate;
      bestDistance = d;
    }
  }
  return bestDistance <= SUGGESTION_MAX_DISTANCE ? best : null;
}

/**
 * Build the `unknownName -> suggestion | null` map for a list of
 * unknown event names. Each entry gets its nearest catalogue match (or
 * `null` when nothing is within `SUGGESTION_MAX_DISTANCE`).
 */
export function buildEventSuggestions(
  unknownEvents: readonly string[],
): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const e of unknownEvents) {
    out[e] = suggestClosestEventName(e);
  }
  return out;
}

/** Subscribe attempt referenced one or more event names not in the catalogue. */
export class UnknownWebhookEventError extends Error {
  readonly code = "unknown_webhook_event" as const;
  readonly unknownEvents: readonly string[];
  /**
   * Per-unknown-name "did you mean…?" hints: maps each entry in
   * `unknownEvents` to the closest catalogue name within a small edit
   * distance, or `null` when nothing is close enough. Lets partners
   * fix a typo (`patiet.created` -> `patient.created`) without scrolling
   * the docs.
   */
  readonly suggestions: Readonly<Record<string, string | null>>;
  readonly docsUrl: string;
  constructor(unknownEvents: readonly string[]) {
    const suggestions = buildEventSuggestions(unknownEvents);
    const hintParts = unknownEvents
      .map((e) => (suggestions[e] ? `${e} (did you mean ${suggestions[e]}?)` : null))
      .filter((p): p is string => p !== null);
    const hint = hintParts.length > 0 ? ` ${hintParts.join("; ")}.` : "";
    super(
      `Unknown webhook event name(s): ${unknownEvents.join(", ")}.${hint} ` +
      `See the published catalogue at ${WEBHOOK_EVENTS_DOCS_PATH} ` +
      `for the list of supported events.`,
    );
    this.name = "UnknownWebhookEventError";
    this.unknownEvents = unknownEvents;
    this.suggestions = suggestions;
    this.docsUrl = WEBHOOK_EVENTS_DOCS_PATH;
  }
}

/**
 * Subscribe attempt referenced one or more event names that have been
 * retired in this release (kept as a deprecated alias for one prior
 * release, then removed). Distinct from `UnknownWebhookEventError` so
 * partners get an actionable diagnostic — the response includes the
 * canonical replacement name for each retired entry rather than just
 * "unknown event". Maps from `RETIRED_EVENT_NAMES`.
 */
export class RetiredWebhookEventError extends Error {
  readonly code = "retired_webhook_event" as const;
  readonly retiredEvents: readonly { event: string; canonical: string }[];
  readonly docsUrl: string;
  constructor(retiredEvents: readonly { event: string; canonical: string }[]) {
    const detail = retiredEvents
      .map((r) => `${r.event} -> ${r.canonical}`)
      .join(", ");
    super(
      `Retired webhook event name(s): ${detail}. ` +
      `These names were renamed in a previous release and are no longer accepted — ` +
      `update your subscription to use the canonical name(s) shown. ` +
      `See the published catalogue at ${WEBHOOK_EVENTS_DOCS_PATH} for details.`,
    );
    this.name = "RetiredWebhookEventError";
    this.retiredEvents = retiredEvents;
    this.docsUrl = WEBHOOK_EVENTS_DOCS_PATH;
  }
}

function collectRetiredEvents(
  eventTypes: readonly string[],
): { event: string; canonical: string }[] {
  const out: { event: string; canonical: string }[] = [];
  for (const e of eventTypes) {
    const canonical = RETIRED_EVENT_NAMES[e];
    if (canonical !== undefined) out.push({ event: e, canonical });
  }
  return out;
}

// Realtime channel for "another admin in this org just created/disabled
// a webhook subscription" pushes (Task #323). Mirrors the saved-views
// SHARED_VIEW_EVENTS_CHANNEL pattern: the SSE endpoint subscribes to
// this channel, filters by the caller's org_id, and skips events the
// caller themselves authored so admins don't toast their own clicks.
// The Active subscriptions table on the WebhookSubscriptions page
// listens and refetches within seconds instead of waiting for the
// next REST poll.
export const WEBHOOK_SUBSCRIPTIONS_CHANNEL = "webhook_subscriptions";

export type WebhookSubscriptionAction = "created" | "updated" | "deleted" | "purged";

async function emitWebhookSubscriptionChange(opts: {
  orgId: number;
  subscriptionId: number;
  branchId: number | null;
  url: string;
  action: WebhookSubscriptionAction;
  actorUserId: number | null;
}): Promise<void> {
  let actorName: string | null = null;
  if (opts.actorUserId != null) {
    try {
      const r = await db.execute(sql`
        SELECT full_name FROM auth_users WHERE id = ${opts.actorUserId} LIMIT 1
      `);
      actorName =
        (r as unknown as { rows: Array<{ full_name: string | null }> }).rows[0]?.full_name
          ?? null;
    } catch {
      // The realtime push is best-effort; if the actor name lookup
      // fails we still emit so the SSE refetch fires — the toast just
      // falls back to "Another admin".
      actorName = null;
    }
  }
  emitter.emitChange(WEBHOOK_SUBSCRIPTIONS_CHANNEL, {
    orgId: opts.orgId,
    subscriptionId: opts.subscriptionId,
    branchId: opts.branchId,
    url: opts.url,
    action: opts.action,
    actorUserId: opts.actorUserId,
    actorName,
  });
}

let bootstrapped = false;

// Cap captured response body at 8KB. Partner endpoints can return
// arbitrarily large payloads (HTML error pages, stack traces, etc.) and
// we don't want to bloat the deliveries table or leak unbounded memory
// into the row update. Truncation is marked so admins know it happened.
const MAX_RESPONSE_BODY_BYTES = 8 * 1024;
function capResponseBody(text: string): string | null {
  if (text == null) return null;
  if (text.length === 0) return "";
  if (Buffer.byteLength(text, "utf8") <= MAX_RESPONSE_BODY_BYTES) return text;
  const buf = Buffer.from(text, "utf8").subarray(0, MAX_RESPONSE_BODY_BYTES);
  return buf.toString("utf8") + "\n…[truncated]";
}

// Cap stored OUTBOUND request body. The flusher records the exact bytes
// it sent so admins can replay a past delivery byte-for-byte (see
// replayDelivery). For high-volume orgs that emit large payloads that
// can grow webhook_deliveries aggressively, so we skip persisting the
// body when it exceeds the configured cap and flag the row as
// `request_body_too_large` — the drawer surfaces "too large to replay"
// and the replay endpoint returns not_replayable. The retention purger
// already nulls bodies after N days; this mirrors that behaviour at
// write time for over-cap rows. Tunable via env.
export const DEFAULT_WEBHOOK_REQUEST_BODY_MAX_BYTES = 64 * 1024;
function readRequestBodyMaxBytes(): number {
  const raw = process.env["WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES"];
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_WEBHOOK_REQUEST_BODY_MAX_BYTES;
  // Hard ceiling at 4 MB so a misconfigured env can't blow out the row.
  return Math.min(Math.floor(n), 4 * 1024 * 1024);
}

// Field-name allow-list for the inline delivery preview. Mirrors the
// response-headers allow-list philosophy below: the safest way to
// avoid leaking a sensitive value into the admin drawer is to not
// even render it. The drawer's GET /webhooks/deliveries/:id route
// runs the persisted payload + the outbound JSON envelope through
// `redactSensitivePayloadFields` before returning, so a partner who
// happens to subscribe to (say) a hypothetical event whose payload
// contains an `apiKey` field never sees that value rendered to a
// branch admin's screen even though the value still exists in the
// stored row (the row is what `replayDelivery` re-signs from). The
// list is intentionally generic — none of the canonical webhook
// payloads in `domain-events.ts` carry these fields today, but
// custom test events (POST /webhooks/test) and any future event
// schema additions are covered by default. Match is case-insensitive
// on the FULL field name; substring matches would be too aggressive
// (`patientToken` would shadow `patient` etc.) and false-positives
// here erase debugging signal.
// Built-in default field-name list. This is the historical hard-coded
// set, now also seeded as the column default for
// `org_settings.webhook_redaction_keys` (migration
// `0015_org_settings_webhook_redaction_keys.sql`). It is used as the
// fallback whenever a per-org list cannot be resolved (e.g. no
// `org_settings` row exists yet) and as the "Reset to defaults" target
// surfaced by the admin UI.
export const DEFAULT_REDACTED_PAYLOAD_FIELD_NAMES: readonly string[] = [
  "password", "passwd", "pwd",
  "secret", "token", "apikey", "api_key", "apitoken", "api_token",
  "accesstoken", "access_token", "refreshtoken", "refresh_token",
  "bearer", "authorization", "auth", "cookie", "set-cookie",
  "otp", "pin", "cvv", "ssn",
];
// Pre-normalised default set (lowercased) used as the default argument
// for the redaction helpers so existing call-sites that pass no key set
// keep the exact historical behaviour.
const DEFAULT_REDACTION_KEY_SET: ReadonlySet<string> = new Set(
  DEFAULT_REDACTED_PAYLOAD_FIELD_NAMES.map((k) => k.toLowerCase()),
);
const REDACTED_PLACEHOLDER = "[redacted]";

/** Max number of redaction keys an org may configure. Generous, but
 * bounded so a malformed PATCH can't store an unbounded array. */
export const MAX_REDACTION_KEYS = 200;
/** Max length of a single redaction key. Field names are short. */
export const MAX_REDACTION_KEY_LENGTH = 100;

/**
 * Normalise a raw list of redaction keys into a deduplicated, lowercased
 * Set suitable for `redactSensitivePayloadFields`. Trims whitespace and
 * drops empty entries. Matching is case-insensitive on the full field
 * name, so storing/comparing in lowercase keeps the helper cheap.
 */
export function normalizeRedactionKeys(keys: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of keys) {
    if (typeof raw !== "string") continue;
    const k = raw.trim().toLowerCase();
    if (k.length > 0) out.add(k);
  }
  return out;
}

/**
 * Recursively walk a JSON-shaped value and replace the values of any
 * keys that match `keys` (a normalised, lowercased set) with the literal
 * string `"[redacted]"`. Keys are compared case-insensitively. Used
 * by the delivery-detail route so admins can debug a failing webhook
 * inline without the response leaking the actual secret value of any
 * sensitive field that may have been embedded in the payload.
 *
 * `keys` defaults to the built-in `DEFAULT_REDACTION_KEY_SET` so legacy
 * call-sites (and unit tests) that pass only the value behave exactly as
 * before; the public-api routes pass the resolved per-org set instead.
 *
 * Pure / side-effect free; the caller-supplied value is never
 * mutated. Deeply nested structures and arrays are handled.
 */
export function redactSensitivePayloadFields(
  value: unknown,
  keys: ReadonlySet<string> = DEFAULT_REDACTION_KEY_SET,
): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => redactSensitivePayloadFields(v, keys));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (keys.has(k.toLowerCase())) {
        out[k] = REDACTED_PLACEHOLDER;
      } else {
        out[k] = redactSensitivePayloadFields(v, keys);
      }
    }
    return out;
  }
  return value;
}

/**
 * Convenience wrapper for the outbound JSON envelope captured in
 * `webhook_deliveries.request_body` / returned via getDelivery's
 * `requestBody`. Parses the bytes as JSON, runs them through
 * `redactSensitivePayloadFields`, and re-stringifies. If the body
 * isn't parseable as JSON (legacy rows, partner that never spoke
 * JSON, etc.) the original string is returned unchanged so the
 * drawer still surfaces *something* — better to show raw bytes than
 * to drop them entirely.
 *
 * `keys` defaults to the built-in set; see `redactSensitivePayloadFields`.
 */
export function redactSensitiveJsonBody(
  body: string,
  keys: ReadonlySet<string> = DEFAULT_REDACTION_KEY_SET,
): string {
  if (typeof body !== "string" || body.length === 0) return body;
  try {
    const parsed = JSON.parse(body);
    return JSON.stringify(redactSensitivePayloadFields(parsed, keys));
  } catch {
    return body;
  }
}

// Single-tenant fallback for legacy tokens that pre-date the orgId
// claim, mirroring the convention in services/vc/settings.ts and the
// admin route layer.
const REDACTION_ORG_ID_FALLBACK = 1;
function resolveRedactionOrgId(orgId: number | null | undefined): number {
  return typeof orgId === "number" && orgId > 0 ? orgId : REDACTION_ORG_ID_FALLBACK;
}

/**
 * Read the per-org redaction key list as a plain string array (the
 * stored, lowercased keys). Falls back to the built-in defaults only
 * when no `org_settings` row exists for the org — an explicitly stored
 * empty array is honoured as "redact nothing". Used by the admin UI to
 * render the current configuration.
 */
export async function getOrgRedactionKeyList(
  orgId: number | null | undefined,
): Promise<string[]> {
  const id = resolveRedactionOrgId(orgId);
  const [row] = await db
    .select({ keys: orgSettingsTable.webhookRedactionKeys })
    .from(orgSettingsTable)
    .where(eq(orgSettingsTable.orgId, id))
    .limit(1);
  if (!row || !Array.isArray(row.keys)) {
    return [...DEFAULT_REDACTED_PAYLOAD_FIELD_NAMES];
  }
  return [...normalizeRedactionKeys(row.keys as string[])];
}

/**
 * Read the per-org redaction key list as a normalised Set, ready to pass
 * to `redactSensitivePayloadFields` / `redactSensitiveJsonBody`. Same
 * fallback semantics as `getOrgRedactionKeyList`.
 */
export async function getOrgRedactionKeySet(
  orgId: number | null | undefined,
): Promise<Set<string>> {
  return normalizeRedactionKeys(await getOrgRedactionKeyList(orgId));
}

/**
 * Replace the per-org redaction key list. Input is normalised
 * (trimmed/lowercased/deduplicated) before storage. Upserts the
 * `org_settings` row keyed on `org_id` (the multi-tenant discriminator;
 * `org_settings.id` is a surrogate PK only — see Task #1148). Returns
 * the stored list.
 */
export async function setOrgRedactionKeys(
  orgId: number | null | undefined,
  keys: readonly string[],
): Promise<string[]> {
  const id = resolveRedactionOrgId(orgId);
  const normalized = [...normalizeRedactionKeys(keys)];
  const [exists] = await db
    .select({ id: orgSettingsTable.id })
    .from(orgSettingsTable)
    .where(eq(orgSettingsTable.orgId, id))
    .limit(1);
  if (exists) {
    await db
      .update(orgSettingsTable)
      .set({ webhookRedactionKeys: normalized, updatedAt: new Date() })
      .where(eq(orgSettingsTable.orgId, id));
  } else {
    // First-run insert into the per-org org_settings row. Only `org_id`
    // and the redaction list are populated; `id` auto-fills from the
    // serial sequence and must not be used as a tenant key.
    const insertValues: typeof orgSettingsTable.$inferInsert = {
      orgId: id,
      webhookRedactionKeys: normalized,
    } as typeof orgSettingsTable.$inferInsert;
    await db.insert(orgSettingsTable).values(insertValues);
  }
  return normalized;
}

// Field names dropped from each row in the delivery list response so
// the heavy / sensitive bytes never reach the browser. The drawer
// fetches these on demand from /webhooks/deliveries/:id, where they
// are first run through the redaction helpers above.
const DELIVERY_LIST_OMITTED_FIELDS = ["payload", "request_body", "response_body"] as const;

export function stripDeliveryListBodyFields<T extends Record<string, unknown>>(
  rows: readonly T[],
): Array<Omit<T, "payload" | "request_body" | "response_body">> {
  return rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      if ((DELIVERY_LIST_OMITTED_FIELDS as readonly string[]).includes(k)) continue;
      out[k] = v;
    }
    return out as Omit<T, "payload" | "request_body" | "response_body">;
  });
}

// Allow-list of response headers we persist. Deliberately narrow:
// avoids storing cookies, auth tokens, or anything else the partner
// might echo back that would be sensitive to keep on disk. These are
// the headers actually useful for triage (correlation, content type,
// retry hints, server identity).
const ALLOWED_RESPONSE_HEADERS = new Set([
  "content-type",
  "content-length",
  "date",
  "server",
  "retry-after",
  "x-request-id",
  "x-correlation-id",
  "x-trace-id",
  "x-amzn-requestid",
]);
function pickAllowedHeaders(
  h: Headers,
): { kept: Record<string, string> | null; dropped: string[] | null } {
  const out: Record<string, string> = {};
  // Use a Set so duplicate header names (e.g. multiple Set-Cookie) are
  // recorded once. Names only — values are deliberately discarded so we
  // don't accidentally end up persisting a cookie/auth value via this path.
  const droppedSet = new Set<string>();
  h.forEach((value, key) => {
    const k = key.toLowerCase();
    if (ALLOWED_RESPONSE_HEADERS.has(k)) {
      out[k] = value.length > 512 ? value.slice(0, 512) + "…" : value;
    } else {
      droppedSet.add(k);
    }
  });
  const dropped = droppedSet.size === 0
    ? null
    // Cap at 32 names to bound the size of the persisted array on
    // chatty endpoints. Sorted for stable display in the drawer.
    : Array.from(droppedSet).sort().slice(0, 32);
  return {
    kept: Object.keys(out).length === 0 ? null : out,
    dropped,
  };
}

export async function bootstrapWebhooks(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id           BIGSERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL,
      branch_id    INTEGER,
      url          TEXT NOT NULL,
      secret       TEXT NOT NULL,
      event_types  TEXT[] NOT NULL DEFAULT '{}',
      active       BOOLEAN NOT NULL DEFAULT true,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_by   INTEGER
    );
    ALTER TABLE webhook_subscriptions ADD COLUMN IF NOT EXISTS branch_id INTEGER;
    CREATE INDEX IF NOT EXISTS webhook_subs_org_idx    ON webhook_subscriptions (org_id) WHERE active;
    CREATE INDEX IF NOT EXISTS webhook_subs_branch_idx ON webhook_subscriptions (org_id, branch_id) WHERE active;
    CREATE INDEX IF NOT EXISTS webhook_subs_events_idx ON webhook_subscriptions USING GIN (event_types) WHERE active;
    -- Non-partial btree on branch_id used by listSubscriptions: that
    -- query LEFT JOINs auth_branches on s.branch_id and does NOT filter
    -- by active, so the partial (org_id, branch_id) WHERE active index
    -- above can't be used to drive the join. On big orgs the page
    -- request fired this on every keystroke / page change (Task #354
    -- pushed branch sorting down to SQL), so an unconditional branch_id
    -- index keeps the join + ORDER BY branch_name from spilling to a
    -- full sort as the subscriptions table grows.
    CREATE INDEX IF NOT EXISTS webhook_subs_branch_id_all_idx
      ON webhook_subscriptions (branch_id);
    -- Functional index supporting listSubscriptions(..., { sort:
    -- "url_asc" | "url_desc" }). Those sorts run
    -- ORDER BY lower(url) and without a matching expression index
    -- Postgres has to materialise the org/branch filtered rows and
    -- external-sort by lower(url) on every page request. On big-org
    -- scenarios with thousands of subscriptions this hits the same
    -- spill cliff that #411 fixed for branch_*: the planner can now
    -- drive the ORDER BY straight from this index. Non-partial so
    -- it covers active and inactive rows alike (the listing surfaces
    -- both).
    CREATE INDEX IF NOT EXISTS webhook_subs_lower_url_idx
      ON webhook_subscriptions (lower(url));

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id              BIGSERIAL PRIMARY KEY,
      subscription_id BIGINT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
      event_id        TEXT NOT NULL,
      event_type      TEXT NOT NULL,
      payload         JSONB NOT NULL,
      status          TEXT NOT NULL DEFAULT 'pending',
      attempts        INTEGER NOT NULL DEFAULT 0,
      last_error      TEXT,
      response_code   INTEGER,
      next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      delivered_at    TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS request_body     TEXT;
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS response_body    TEXT;
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS response_headers JSONB;
    -- Names only of response headers the partner returned that were
    -- not on the persistence allow-list. Surfaced in the admin drawer
    -- so partners can see HIMS specifically saw and discarded headers
    -- like x-debug-trace. Values are never recorded.
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS dropped_response_headers TEXT[];
    -- Unix epoch seconds used as the t= component when signing the
    -- last attempt. Together with request_body and the subscription
    -- secret it is enough to recompute the exact x-hims-signature
    -- that hit the partner endpoint, so admins can replay a past
    -- delivery byte-for-byte (see getDelivery / replayDelivery).
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS signed_at_ts     BIGINT;
    -- Set when the outbound JSON exceeded the configured cap and the
    -- flusher deliberately skipped persisting request_body. Replay
    -- is impossible for these rows; the drawer surfaces "too large to
    -- replay" and replayDelivery returns not_replayable.
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS request_body_too_large BOOLEAN NOT NULL DEFAULT false;
    -- Byte size of the outbound JSON envelope the flusher built for
    -- this delivery, captured at write time whether or not the body
    -- itself was persisted. Lets the drawer surface "Body too large
    -- to replay (87 KB, cap 64 KB)" so admins can decide whether to
    -- raise the cap or trim the upstream payload — the old
    -- request_body_too_large flag only said it happened, not by how
    -- much. Nullable for legacy rows written before this column
    -- existed.
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS request_body_bytes BIGINT;
    -- True when signed_at_ts was reconstructed by the one-off
    -- backfill (see backfillWebhookSignedAtTs) rather than recorded
    -- by the flusher at original send time. Replay still works for
    -- these rows -- the body bytes are preserved verbatim, only the
    -- t= component of the signature is best-effort (taken from
    -- delivered_at / created_at). Surfaced in the admin drawer so
    -- partners can see the signature was reconstructed, not original.
    -- Reset to false on every successful flusher write so a retry of
    -- a previously-backfilled row promotes it back to natively
    -- signed once a real send happens.
    ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS signed_at_backfilled BOOLEAN NOT NULL DEFAULT false;
    CREATE INDEX IF NOT EXISTS webhook_deliv_status_idx ON webhook_deliveries (status, next_attempt_at);
    CREATE INDEX IF NOT EXISTS webhook_deliv_event_idx  ON webhook_deliveries (event_id);
    CREATE UNIQUE INDEX IF NOT EXISTS webhook_deliv_subevent_uq
      ON webhook_deliveries (subscription_id, event_id);
    -- Compact expression index for the bytes_*/rows_* aggregation
    -- in listSubscriptions. Those sorts wrap webhook_deliveries in a
    -- subquery that selects subscription_id with SUM(octet_length(
    -- response_body)) + SUM(octet_length(response_headers::text))
    -- and COUNT(*), grouped by subscription_id, then joins back
    -- onto webhook_subscriptions. The existing
    -- webhook_deliv_subevent_uq (subscription_id, event_id) leads
    -- with subscription_id but doesn't carry the byte sizes, so the
    -- planner has to do a heap fetch per row to compute the SUMs.
    -- We avoid INCLUDE-ing response_body / response_headers
    -- themselves: response_body is capped at 8KB and partner-returned
    -- headers can be similarly chunky, which would push individual
    -- btree tuples over the per-leaf-page size limit and either
    -- abort CREATE INDEX or break a future write. Instead we index
    -- the precomputed octet_length expressions (compact integers)
    -- as additional key columns alongside subscription_id, so the
    -- SUM aggregates can be satisfied index-only without the heap
    -- fetch — the same effect a covering index would give but with
    -- bounded leaf-tuple size. The expressions are written exactly
    -- as the listSubscriptions query so the planner matches them.
    -- octet_length on TEXT and on JSONB::text are both IMMUTABLE in
    -- PG 12+, so they're legal in an expression index.
    CREATE INDEX IF NOT EXISTS webhook_deliv_sub_bytes_idx
      ON webhook_deliveries (
        subscription_id,
        (COALESCE(octet_length(response_body), 0)),
        (COALESCE(octet_length(response_headers::text), 0))
      );

    -- Precomputed sort key for listSubscriptions(..., { sort:
    -- "events_*" }). The query orders by event_count then by the
    -- alphabetically-first event name (lower-cased). event_count
    -- maps to COALESCE(array_length(event_types, 1), 0); the
    -- first-event component requires unnest + MIN, which is a
    -- subquery and therefore not directly usable in an expression
    -- index. We wrap it in an IMMUTABLE SQL function (deterministic
    -- for a fixed input array) so the planner can match the
    -- expression in the inner SELECT against an expression index
    -- below. STRICT-equivalent: a NULL or empty array yields ''
    -- (matches the original lower(COALESCE(MIN(...), '')) wrap).
    CREATE OR REPLACE FUNCTION webhook_subs_first_event(arr text[])
      RETURNS text
      LANGUAGE sql
      IMMUTABLE
      PARALLEL SAFE
    AS $$
      SELECT lower(COALESCE(MIN(e), '')) FROM unnest(arr) e
    $$;
    -- Two btree indexes (one per ORDER BY direction) covering the
    -- events_desc / events_asc sort keys. Postgres can scan a btree
    -- forward or backward, but not in mixed directions, so we need
    -- separate indexes for (count DESC, first ASC) vs (count ASC,
    -- first ASC). The expression on the second column matches the
    -- IMMUTABLE wrapper exactly so the planner recognises it when
    -- listSubscriptions' inner SELECT projects first_event via the
    -- same function.
    CREATE INDEX IF NOT EXISTS webhook_subs_events_desc_idx
      ON webhook_subscriptions
        (
          (COALESCE(array_length(event_types, 1), 0)) DESC,
          (webhook_subs_first_event(event_types)) ASC,
          id DESC
        );
    CREATE INDEX IF NOT EXISTS webhook_subs_events_asc_idx
      ON webhook_subscriptions
        (
          (COALESCE(array_length(event_types, 1), 0)) ASC,
          (webhook_subs_first_event(event_types)) ASC,
          id DESC
        );

    -- Per-attempt audit trail. webhook_deliveries only
    -- holds the LAST attempt's response_body / response_headers /
    -- signed_at_ts (each retry overwrites the previous values), and
    -- the detail dialog used to synthesise the request headers at
    -- view time because nothing on disk recorded what was actually
    -- sent. This table stores one row per fetch the flusher makes
    -- (success, failure, or local error) so admins can see the exact
    -- headers + response body the partner received on every try.
    --
    -- Sized to mirror the per-row caps used elsewhere: request_body
    -- and response_body honour the same byte ceilings as their
    -- counterparts on webhook_deliveries; the request/response
    -- headers go in JSONB so the drawer can render them as a map.
    -- attempt_number tracks the 1-indexed try counter at write time;
    -- it is NOT unique-per-delivery because a manual retryDelivery()
    -- resets the counter back to 0 and a fresh round of attempts
    -- starts from 1 again.
    CREATE TABLE IF NOT EXISTS webhook_delivery_attempts (
      id                       BIGSERIAL PRIMARY KEY,
      delivery_id              BIGINT NOT NULL REFERENCES webhook_deliveries(id) ON DELETE CASCADE,
      attempt_number           INTEGER NOT NULL,
      attempted_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      request_headers          JSONB NOT NULL,
      request_body             TEXT,
      request_body_too_large   BOOLEAN NOT NULL DEFAULT false,
      signed_at_ts             BIGINT,
      response_code            INTEGER,
      response_headers         JSONB,
      dropped_response_headers TEXT[],
      response_body            TEXT,
      error                    TEXT
    );
    CREATE INDEX IF NOT EXISTS webhook_deliv_attempt_delivery_idx
      ON webhook_delivery_attempts (delivery_id, attempted_at DESC, id DESC);

    -- Per-edit audit trail for webhook subscriptions: one row per
    -- updateSubscription call where url / event_types / active
    -- actually changed. previous_*/new_* columns store both sides of
    -- the diff so the History panel renders without reconstruction.
    CREATE TABLE IF NOT EXISTS webhook_subscription_audit (
      id                    BIGSERIAL PRIMARY KEY,
      org_id                INTEGER NOT NULL,
      branch_id             INTEGER,
      subscription_id       BIGINT NOT NULL,
      action                TEXT NOT NULL DEFAULT 'updated',
      previous_url          TEXT,
      new_url               TEXT,
      previous_event_types  TEXT[],
      new_event_types       TEXT[],
      previous_active       BOOLEAN,
      new_active            BOOLEAN,
      actor_user_id         INTEGER,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS webhook_sub_audit_sub_idx
      ON webhook_subscription_audit (subscription_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS webhook_sub_audit_org_idx
      ON webhook_subscription_audit (org_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS webhook_delivery_audit (
      id              BIGSERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL,
      branch_id       INTEGER,
      delivery_id     BIGINT NOT NULL,
      subscription_id BIGINT NOT NULL,
      action          TEXT NOT NULL,
      previous_status TEXT,
      previous_attempts INTEGER,
      actor_user_id   INTEGER,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- Outcome of a manual_replay: HTTP status code the partner
    -- returned (or NULL if the request never completed) and a short
    -- error string when the send failed locally (timeout / SSRF /
    -- connection refused). Surfaced in the delivery drawer's audit
    -- list so admins can see at a glance how each replay was
    -- received without diving into server logs. NULL on
    -- manual_retry rows since those just re-queue the delivery and
    -- have no immediate outcome.
    ALTER TABLE webhook_delivery_audit ADD COLUMN IF NOT EXISTS response_code INTEGER;
    ALTER TABLE webhook_delivery_audit ADD COLUMN IF NOT EXISTS error TEXT;
    CREATE INDEX IF NOT EXISTS webhook_audit_delivery_idx ON webhook_delivery_audit (delivery_id);
    CREATE INDEX IF NOT EXISTS webhook_audit_org_idx ON webhook_delivery_audit (org_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS webhook_purge_state (
      id                 INTEGER PRIMARY KEY DEFAULT 1,
      last_purge_at      TIMESTAMPTZ,
      last_purge_cleared INTEGER NOT NULL DEFAULT 0,
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT webhook_purge_state_singleton CHECK (id = 1)
    );
    CREATE TABLE IF NOT EXISTS webhook_purge_runs (
      id           BIGSERIAL PRIMARY KEY,
      ran_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cleared      INTEGER NOT NULL DEFAULT 0,
      duration_ms  INTEGER NOT NULL DEFAULT 0
    );
    -- Outcome of the tick. success=false means the SQL/state write
    -- threw and the tick is effectively a stall; the error message is
    -- captured so admins can see it in the retention history without
    -- diving into server logs.
    ALTER TABLE webhook_purge_runs ADD COLUMN IF NOT EXISTS success BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE webhook_purge_runs ADD COLUMN IF NOT EXISTS error   TEXT;
    CREATE INDEX IF NOT EXISTS webhook_purge_runs_ran_at_idx
      ON webhook_purge_runs (ran_at DESC);

    -- Bytes-reclaimed columns added in task-216. Persisted alongside
    -- the row counts so admins keep seeing real numbers across restarts
    -- and across multi-replica deployments. cumulative_bytes_reclaimed
    -- is monotonically increased by each tick's freed bytes.
    ALTER TABLE webhook_purge_state
      ADD COLUMN IF NOT EXISTS last_purge_bytes_cleared   BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE webhook_purge_state
      ADD COLUMN IF NOT EXISTS cumulative_bytes_reclaimed BIGINT NOT NULL DEFAULT 0;

    -- Task #484: instrumentation for the "filter is hiding rows" rescue
    -- banners on both the Active subscriptions table (Task #356) and
    -- the Recent deliveries log (Task #414). Each row captures one
    -- banner show OR one Show-all click with the active filter shape
    -- (categorical flags only — no PII like the literal URL substring).
    -- The combo signature is computed client-side and de-duplicated
    -- so support and engineering can see which filter combinations
    -- are responsible for the bulk of the rescues. Org-scoped so the
    -- top-3 panel only shows the caller's tenant.
    CREATE TABLE IF NOT EXISTS webhook_filter_rescue_events (
      id              BIGSERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL,
      surface         TEXT    NOT NULL,
      action          TEXT    NOT NULL,
      filter_shape    JSONB   NOT NULL,
      filter_signature TEXT   NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    -- Task #596: capture which admin tripped the banner so the
    -- drill-down panel can show a distinct-actor count ("one admin
    -- hit this 50 times" vs "50 admins hit it once") without ever
    -- surfacing names. Nullable to keep ingest best-effort and to
    -- cover legacy rows written before this column existed.
    ALTER TABLE webhook_filter_rescue_events
      ADD COLUMN IF NOT EXISTS actor_user_id INTEGER;
    CREATE INDEX IF NOT EXISTS webhook_filter_rescue_org_idx
      ON webhook_filter_rescue_events (org_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS webhook_filter_rescue_surface_idx
      ON webhook_filter_rescue_events (org_id, surface, created_at DESC);
    -- Task #596: supports the drill-down panel's per-combo lookups
    -- (daily counts, distinct actors, recent timestamps). The
    -- existing org/surface/created_at indexes don't carry the
    -- signature, so the panel's GROUP BY filter_signature would
    -- otherwise scan the full org window.
    CREATE INDEX IF NOT EXISTS webhook_filter_rescue_combo_idx
      ON webhook_filter_rescue_events
        (org_id, surface, filter_signature, created_at DESC);

    -- Task #538: singleton state row written by the filter-rescue
    -- events purger after each tick. The summary panel only ever
    -- reads the last 30 days from webhook_filter_rescue_events,
    -- so anything older is dead weight that bloats backups and
    -- slows the GROUP BY query. A small periodic job deletes rows
    -- older than the configured retention window (default 90d) and
    -- records the timestamp + cleared count here so the existing
    -- retention card can confirm the job is healthy. Mirrors
    -- webhook_shared_view_events_purge_state.
    CREATE TABLE IF NOT EXISTS webhook_filter_rescue_purge_state (
      id                 INTEGER PRIMARY KEY DEFAULT 1,
      last_purge_at      TIMESTAMPTZ,
      last_purge_cleared INTEGER NOT NULL DEFAULT 0,
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT webhook_filter_rescue_purge_state_singleton CHECK (id = 1)
    );

    -- Task #604: failure tracking for the filter-rescue events purger so
    -- the existing out-of-band failure-alert pipeline (Task #500) can
    -- consider this purger too. The shared-view-events + delivery-body
    -- purgers both keep a per-tick history table; here we deliberately
    -- don't (the summary panel only needs the last-tick signal — see
    -- Task #538), so we instead carry enough state on the singleton row
    -- for the alert evaluator to synthesize a streak:
    --   last_attempt_at       — wall-clock of the most recent tick,
    --                           regardless of outcome (so admins can
    --                           tell a stalled purger from a freshly-
    --                           errored one -- last_purge_at only
    --                           advances on success)
    --   last_attempt_success  — outcome of that most recent tick
    --   last_error            — captured error message of the most
    --                           recent failure (cleared on the next
    --                           successful tick)
    --   consecutive_failures  — count of failures since last success;
    --                           resets to 0 on success. Maps directly
    --                           to FailureStreak.count so the alerter
    --                           can reuse the same threshold logic.
    --   streak_started_at     — timestamp of the first failure in the
    --                           current streak; NULL when the latest
    --                           tick succeeded. Maps to
    --                           FailureStreak.startedAt for the
    --                           "failing for >Xh" threshold.
    ALTER TABLE webhook_filter_rescue_purge_state
      ADD COLUMN IF NOT EXISTS last_attempt_at      TIMESTAMPTZ;
    ALTER TABLE webhook_filter_rescue_purge_state
      ADD COLUMN IF NOT EXISTS last_attempt_success BOOLEAN;
    ALTER TABLE webhook_filter_rescue_purge_state
      ADD COLUMN IF NOT EXISTS last_error           TEXT;
    ALTER TABLE webhook_filter_rescue_purge_state
      ADD COLUMN IF NOT EXISTS consecutive_failures INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE webhook_filter_rescue_purge_state
      ADD COLUMN IF NOT EXISTS streak_started_at    TIMESTAMPTZ;

    -- Task #688 — rolling per-tick history for the filter-rescue
    -- events purger. Mirrors webhook_shared_view_events_purge_history
    -- on the shared-view side: each prune tick (success or failure)
    -- appends a row carrying the timestamp, rows cleared, duration,
    -- outcome, and captured error so the admin Webhooks UI can render
    -- a multi-tick trend chart instead of just the latest tick from
    -- the singleton state row above. A short cap (200 rows) keeps
    -- the table tiny — at the default 24h tick interval that's ~6
    -- months of trend data per replica. The singleton state row is
    -- kept too because the alerter and "last ran X ago" stat boxes
    -- still read from it; the history table is purely additive.
    CREATE TABLE IF NOT EXISTS webhook_filter_rescue_purge_history (
      id          BIGSERIAL PRIMARY KEY,
      ran_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      cleared     INTEGER     NOT NULL DEFAULT 0,
      duration_ms INTEGER     NOT NULL DEFAULT 0,
      success     BOOLEAN     NOT NULL DEFAULT true,
      error       TEXT
    );
    CREATE INDEX IF NOT EXISTS webhook_filter_rescue_purge_history_ran_at_idx
      ON webhook_filter_rescue_purge_history (ran_at DESC);

    -- Task #255: admin-editable overrides for the delivery-body purger
    -- knobs that previously required redeploying with a new env var.
    -- Singleton row keyed on id=1; columns are nullable so an unset
    -- override falls back to the env var (or the compiled-in default).
    -- Today only the per-tick batch cap is editable; the table is
    -- shaped so future overrides (interval, retention) can be added
    -- without another migration.
    CREATE TABLE IF NOT EXISTS webhook_purge_settings (
      id                           INTEGER PRIMARY KEY DEFAULT 1,
      delivery_body_batch_override INTEGER,
      updated_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by                   INTEGER,
      CONSTRAINT webhook_purge_settings_singleton CHECK (id = 1)
    );
    INSERT INTO webhook_purge_settings (id) VALUES (1)
      ON CONFLICT (id) DO NOTHING;
    -- Task #270 — admin-editable override for the soft-warning
    -- threshold (in bytes) on un-purged response body + header
    -- storage. Previously the only knob was the
    -- WEBHOOK_DELIVERY_BODY_BYTES_WARN env var, which required a
    -- redeploy to tweak. Stored in the same singleton settings row
    -- as the purge-batch override so a single GET / PATCH can
    -- surface every retention knob the page exposes. Nullable so an
    -- unset override falls through to the env var (or the
    -- compiled-in "feature off" default).
    ALTER TABLE webhook_purge_settings
      ADD COLUMN IF NOT EXISTS body_bytes_warn_override BIGINT;

    -- Task #889 — admin-editable override for the delivery-body
    -- retention window (in days). Previously the only knob was the
    -- WEBHOOK_DELIVERY_BODY_RETENTION_DAYS env var, which required a
    -- redeploy to tweak. Stored on the same singleton settings row as
    -- the batch cap and bytes-warn override so a single GET / PATCH
    -- can surface every retention knob the page exposes. Nullable so
    -- an unset override falls through to the env var (or the
    -- compiled-in 30-day default).
    ALTER TABLE webhook_purge_settings
      ADD COLUMN IF NOT EXISTS retention_days_override INTEGER;

    -- Per-change audit trail for the admin-editable purger overrides
    -- (currently the per-tick batch cap). One row per setDelivery*
    -- override write where the value actually changed, mirroring the
    -- webhook_subscription_audit pattern: previous/new value + the
    -- actor so an admin can see "who last changed the cap and when"
    -- even after the singleton row's updated_by has been overwritten
    -- by a later edit.
    CREATE TABLE IF NOT EXISTS webhook_purge_settings_audit (
      id             BIGSERIAL PRIMARY KEY,
      setting_key    TEXT NOT NULL,
      previous_value INTEGER,
      new_value      INTEGER,
      actor_user_id  INTEGER,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS webhook_purge_settings_audit_key_idx
      ON webhook_purge_settings_audit (setting_key, created_at DESC);

    -- Task #681 — short-lived staging table for the row-delete "Undo"
    -- toast on the Active Subscriptions table. Mirrors
    -- webhook_saved_view_undo_staging (Task #614): one row per
    -- (admin, delete) pair, keyed by a one-shot opaque token, with a
    -- JSONB snapshot of the deleted subscription (url, secret,
    -- event_types, branch, original id, timestamps) so the undo can
    -- re-INSERT with the original id and secret intact. Bounded by
    -- SUBSCRIPTION_UNDO_WINDOW_MS — see opportunistic sweep inside
    -- deleteSubscriptionWithUndo.
    CREATE TABLE IF NOT EXISTS webhook_subscription_undo_staging (
      token        TEXT PRIMARY KEY,
      org_id       INTEGER NOT NULL,
      user_id      INTEGER NOT NULL,
      payload      JSONB   NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at   TIMESTAMPTZ NOT NULL
    );
    CREATE INDEX IF NOT EXISTS webhook_subscription_undo_staging_expires_idx
      ON webhook_subscription_undo_staging (expires_at);
  `);

  // Functional index on auth_branches(lower(name)) — companion to the
  // webhook_subs_branch_id_all_idx above. listSubscriptions(..., {
  // sort: "branch_asc" }) joins auth_branches and orders by
  // lower(br.name); without this index Postgres has to materialise the
  // join and external-sort the lower(name) projection on every page
  // request. The index lets the planner drive the sort from an index
  // scan on auth_branches as orgs grow into hundreds of branches.
  //
  // Wrapped in a DO block + information_schema check because the
  // auth_branches table is owned by the main schema migration; in
  // unusual init orders (e.g. a public-API request landing before the
  // schema migrations finish) we'd rather skip the index than abort
  // bootstrap. CREATE INDEX IF NOT EXISTS keeps it idempotent across
  // restarts.
  await db.execute(sql`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_name = 'auth_branches'
      ) THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS auth_branches_lower_name_idx ON auth_branches (lower(name))';
      END IF;
    END $$;
  `);

  // Singleton summary of the last signed_at_ts backfill run (see
  // backfillWebhookSignedAtTs). The backfill reconstructs the t=
  // signing component for legacy webhook_deliveries rows on every API
  // boot and used to only log the count to stdout, so admins had no
  // UI-visible way to tell whether old deliveries became replayable
  // after a deploy. This latest-wins row records when the backfill
  // last ran, how many rows it reconstructed on that run, how long it
  // took, plus cumulative totals across all runs so the admin
  // Webhooks page can surface a "Replay backfill" status card. The
  // backfill is a process-wide, all-orgs operation, so this state is
  // global (not org-scoped) — a single id=1 row.
  // Wrapped for the same reason as webhook_export_jobs below: bootstrapWebhooks
  // runs concurrently from the main bootstrap and the signed_at_ts backfill, and
  // CREATE TABLE IF NOT EXISTS is not atomic against a racing transaction
  // creating the same relation/type — the loser aborts with a pg_type unique
  // violation (23505) or "relation already exists" (42P07). Both are benign
  // (the winner created the table), so swallow only those two codes.
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS webhook_signed_at_backfill_state (
        id                   SMALLINT PRIMARY KEY DEFAULT 1,
        last_run_at          TIMESTAMPTZ,
        last_run_rows        BIGINT NOT NULL DEFAULT 0,
        last_run_duration_ms BIGINT NOT NULL DEFAULT 0,
        cumulative_rows      BIGINT NOT NULL DEFAULT 0,
        run_count            BIGINT NOT NULL DEFAULT 0,
        CONSTRAINT webhook_signed_at_backfill_state_singleton CHECK (id = 1)
      );
    `);
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code
      ?? (e as { code?: string })?.code;
    if (code !== "23505" && code !== "42P07") throw e;
  }

  // Background CSV export jobs (Task #796). Heavy deliveries.csv exports
  // for very large / slow tenants are promoted to the background job
  // runner instead of streaming over a single HTTP request that can time
  // out at the proxy. Each row tracks one queued export: the filters it
  // was created with, its lifecycle state, and — once ready — the App
  // Storage object key plus the short-lived signed download URL the
  // requesting admin is emailed. Scoped by org_id + branch_id for branch
  // isolation and by requested_by_user_id so the "Recent exports" panel
  // only surfaces the admin's own jobs.
  // The CREATE TABLE is split from the indexes and wrapped because
  // bootstrapWebhooks runs concurrently from two startup paths (the main
  // bootstrap and the signed_at_ts backfill). Postgres CREATE TABLE IF
  // NOT EXISTS is NOT atomic against another transaction creating the
  // same relation/type — on the very first deploy both racers can run
  // simultaneously and the loser aborts with a pg_type unique violation
  // (23505) or "relation already exists" (42P07). Both are benign here:
  // the winner has created the table, so we swallow only those two codes
  // and re-throw anything else.
  try {
    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS webhook_export_jobs (
        id                   BIGSERIAL PRIMARY KEY,
        org_id               INTEGER NOT NULL,
        branch_id            INTEGER,
        subscription_id      BIGINT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
        requested_by_user_id INTEGER,
        requested_by_email   TEXT,
        filters              JSONB NOT NULL DEFAULT '{}'::jsonb,
        status               TEXT NOT NULL DEFAULT 'queued',
        row_count            BIGINT,
        byte_size            BIGINT,
        object_key           TEXT,
        download_url         TEXT,
        expires_at           TIMESTAMPTZ,
        error                TEXT,
        created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        started_at           TIMESTAMPTZ,
        completed_at         TIMESTAMPTZ
      );
    `);
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string })?.cause?.code
      ?? (e as { code?: string })?.code;
    if (code !== "23505" && code !== "42P07") throw e;
  }
  // Backfill the byte_size column on tables created before it existed.
  // ADD COLUMN IF NOT EXISTS is idempotent and safe to run every boot.
  await db.execute(sql`
    ALTER TABLE webhook_export_jobs ADD COLUMN IF NOT EXISTS byte_size BIGINT;
  `);
  // Indexes are independently idempotent (IF NOT EXISTS) and run after the
  // table is guaranteed to exist by whichever racer won above.
  await db.execute(sql`
    -- Drives the "Recent exports" panel query: newest-first jobs for one
    -- subscription requested by one admin.
    CREATE INDEX IF NOT EXISTS webhook_export_jobs_sub_user_idx
      ON webhook_export_jobs (subscription_id, requested_by_user_id, id DESC);
    CREATE INDEX IF NOT EXISTS webhook_export_jobs_org_idx
      ON webhook_export_jobs (org_id, id DESC);
  `);

  bootstrapped = true;
  console.log("[Webhooks] subscriptions + deliveries tables ready");
}

// Latest summary of the signed_at_ts backfill (see
// backfillWebhookSignedAtTs). Read by the admin Webhooks page's
// "Replay backfill" status card so non-engineers can tell whether the
// last server start re-enabled legacy deliveries for replay without
// diving into stdout. Global (not org-scoped) because the backfill is
// a process-wide, all-orgs operation. Returns zeroed defaults when the
// backfill has never run on this database yet.
export async function getSignedAtBackfillStatus(): Promise<{
  lastRunAt: string | null;
  lastRunRows: number;
  lastRunDurationMs: number;
  cumulativeRows: number;
  runCount: number;
}> {
  await bootstrapWebhooks();
  const res = await db.execute(sql`
    SELECT last_run_at, last_run_rows, last_run_duration_ms,
           cumulative_rows, run_count
    FROM webhook_signed_at_backfill_state
    WHERE id = 1
  `);
  const row = (res as unknown as {
    rows: {
      last_run_at: string | Date | null;
      last_run_rows: string | number;
      last_run_duration_ms: string | number;
      cumulative_rows: string | number;
      run_count: string | number;
    }[];
  }).rows[0];
  if (!row) {
    return {
      lastRunAt: null,
      lastRunRows: 0,
      lastRunDurationMs: 0,
      cumulativeRows: 0,
      runCount: 0,
    };
  }
  return {
    lastRunAt: row.last_run_at ? new Date(row.last_run_at).toISOString() : null,
    lastRunRows: Number(row.last_run_rows ?? 0),
    lastRunDurationMs: Number(row.last_run_duration_ms ?? 0),
    cumulativeRows: Number(row.cumulative_rows ?? 0),
    runCount: Number(row.run_count ?? 0),
  };
}

export async function createSubscription(opts: {
  orgId: number;
  branchId?: number | null;
  url: string;
  eventTypes: string[];
  createdBy?: number | null;
}): Promise<{ id: number; secret: string; branchId: number | null }> {
  await bootstrapWebhooks();
  // Same SSRF egress validator we use for ABDM HIU push: blocks
  // private/loopback/link-local/metadata IPs and requires https
  // outside dev mode. Defends against an attacker registering a
  // webhook URL pointing at our own internal services.
  const egress = validateEgressUrl(opts.url);
  if (!egress.ok) throw new Error(`invalid webhook URL: ${egress.reason}`);
  const secret = `whsec_${randomBytes(24).toString("base64url")}`;
  // Validate event types — defence against array-literal injection
  // since we serialise as a Postgres array literal below.
  for (const e of opts.eventTypes) {
    if (!/^[a-z0-9._:*-]{1,64}$/i.test(e)) {
      throw new Error(`invalid eventType: ${e}`);
    }
  }
  // Reject names that were renamed in a previous release and have now
  // been retired (kept as a deprecated alias for one release, then
  // removed). Surfaced as a distinct error so the response can point
  // at the canonical replacement instead of the generic
  // "unknown_webhook_event" message — partners migrating off the old
  // `billing.*` names get an actionable diagnostic.
  const retiredEvents = collectRetiredEvents(opts.eventTypes);
  if (retiredEvents.length > 0) {
    throw new RetiredWebhookEventError(retiredEvents);
  }
  // Reject names not in the published catalogue. Collect every
  // offender in one pass so the response lists them all.
  const unknownEvents: string[] = [];
  for (const e of opts.eventTypes) {
    if (!KNOWN_WEBHOOK_EVENT_NAMES.has(e)) unknownEvents.push(e);
  }
  if (unknownEvents.length > 0) {
    throw new UnknownWebhookEventError(unknownEvents);
  }
  const eventsLit = `{${opts.eventTypes.join(",")}}`;
  const branchId = opts.branchId == null ? null : Number(opts.branchId);
  if (branchId !== null && (!Number.isInteger(branchId) || branchId <= 0)) {
    throw new Error(`invalid branchId`);
  }
  const ins = await db.execute(sql`
    INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, created_by)
    VALUES (${opts.orgId}, ${branchId}, ${opts.url}, ${secret}, ${eventsLit}::text[], ${opts.createdBy ?? null})
    RETURNING id
  `);
  const id = (ins as unknown as { rows: { id: number }[] }).rows[0]!.id;
  // Push the change onto the realtime channel so peer admins on the
  // Webhook Subscriptions page refetch within seconds (Task #323).
  // Best-effort: a misbehaving emitter handler must not block the
  // creation HTTP response, so the await above already persisted the
  // row — any throw here would only affect the toast.
  await emitWebhookSubscriptionChange({
    orgId: opts.orgId,
    subscriptionId: Number(id),
    branchId,
    url: opts.url,
    action: "created",
    actorUserId: opts.createdBy ?? null,
  }).catch((e) => console.error("[Webhooks] subscription push (created) failed:", e));
  return { id, secret, branchId };
}

export interface UpdateSubscriptionFields {
  // Each field is optional — only provided fields are updated. Passing
  // an empty `opts` is a no-op and returns the current row unchanged
  // (no realtime push). Mirrors the inputs accepted by createSubscription
  // so admins can change anything they could set at create time.
  url?: string;
  eventTypes?: string[];
  active?: boolean;
}

/**
 * Edit an existing subscription's URL, event types, or active flag.
 * Only fields present in `opts` are updated; missing fields are left
 * alone. Returns the post-update row, or `null` if the subscription
 * doesn't exist or isn't in the caller's branch scope (mirrors
 * `deactivateSubscription`'s 404 contract).
 *
 * `actorUserId` is the admin doing the edit; it propagates onto the
 * realtime "updated" push (Task #374) so peer admins on the Webhook
 * Subscriptions page can filter out their own click and surface a
 * toast naming the actor + URL within seconds.
 */
export async function updateSubscription(
  orgId: number,
  id: number,
  branchScope: number[] | null | undefined,
  opts: UpdateSubscriptionFields,
  actorUserId?: number | null,
): Promise<SubscriptionRow | null> {
  await bootstrapWebhooks();
  if (!Number.isInteger(id) || id <= 0) return null;

  // Validate URL up-front so we never half-apply an edit (URL written
  // but eventTypes rejected later, etc.). Same SSRF egress validator
  // we use on create — defends against an admin re-pointing a webhook
  // at our own internal services after the fact.
  if (opts.url !== undefined) {
    if (typeof opts.url !== "string" || opts.url.length === 0) {
      throw new Error("invalid webhook URL");
    }
    const egress = validateEgressUrl(opts.url);
    if (!egress.ok) throw new Error(`invalid webhook URL: ${egress.reason}`);
  }
  if (opts.eventTypes !== undefined) {
    if (!Array.isArray(opts.eventTypes) || opts.eventTypes.length === 0) {
      throw new Error("eventTypes must be a non-empty array");
    }
    for (const e of opts.eventTypes) {
      if (typeof e !== "string" || !/^[a-z0-9._:*-]{1,64}$/i.test(e)) {
        throw new Error(`invalid eventType: ${String(e)}`);
      }
    }
    // Reject retired aliases up-front (same contract as createSubscription)
    // so admins editing an existing row get the same actionable error
    // pointing at the canonical replacement, not the generic
    // "unknown_webhook_event" fall-through.
    const retiredEvents = collectRetiredEvents(opts.eventTypes);
    if (retiredEvents.length > 0) {
      throw new RetiredWebhookEventError(retiredEvents);
    }
    // Reject names not in the published catalogue. Mirrors the
    // createSubscription guard so a PATCH can't smuggle in an event
    // name that POST would have rejected.
    const unknownEvents: string[] = [];
    for (const e of opts.eventTypes) {
      if (!KNOWN_WEBHOOK_EVENT_NAMES.has(e)) unknownEvents.push(e);
    }
    if (unknownEvents.length > 0) {
      throw new UnknownWebhookEventError(unknownEvents);
    }
  }
  if (opts.active !== undefined && typeof opts.active !== "boolean") {
    throw new Error("active must be a boolean");
  }

  // No-op shortcut: a stray empty PATCH must not fire a realtime push.
  if (
    opts.url === undefined &&
    opts.eventTypes === undefined &&
    opts.active === undefined
  ) {
    return getSubscription(orgId, id, branchScope);
  }

  // Build the SET clause from only the provided fields, with full
  // parameter binding throughout (eventTypes is validated above so the
  // Postgres array literal can't contain `,` or `}`).
  const sets: ReturnType<typeof sql>[] = [];
  if (opts.url !== undefined) sets.push(sql`url = ${opts.url}`);
  if (opts.eventTypes !== undefined) {
    const eventsLit = `{${opts.eventTypes.join(",")}}`;
    sets.push(sql`event_types = ${eventsLit}::text[]`);
  }
  if (opts.active !== undefined) sets.push(sql`active = ${opts.active}`);
  const setClause = sql.join(sets, sql`, `);

  // Pre-validate the branch-scope clause once, outside the tx, so we
  // bail early on a malformed scope without opening a transaction.
  let scopeClause: ReturnType<typeof sql> | null;
  if (branchScope === undefined || branchScope === null) {
    scopeClause = null;
  } else {
    if (branchScope.length === 0) return null;
    const ids = branchScope
      .map((n) => Number(n))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return null;
    const arrLit = `{${ids.join(",")}}`;
    scopeClause = sql`AND branch_id = ANY(${arrLit}::int[])`;
  }

  // Snapshot pre-edit state, write the row, and (when at least one
  // field actually changed) record the audit row in a single
  // transaction. SELECT ... FOR UPDATE locks the row so a concurrent
  // edit can't slip a different actor's diff into our audit entry,
  // and the audit insert shares the tx so a failed write rolls back
  // the UPDATE — the audit trail is mandatory, not best-effort.
  const result = await db.transaction(async (tx) => {
    const prevQ = await tx.execute(sql`
      SELECT id, branch_id, url, event_types, active, created_at
      FROM webhook_subscriptions
      WHERE id = ${id} AND org_id = ${orgId} ${scopeClause ?? sql``}
      FOR UPDATE
    `);
    const previous = (prevQ as unknown as { rows: SubscriptionRow[] }).rows[0];
    if (!previous) return null;

    const updQ = await tx.execute(sql`
      UPDATE webhook_subscriptions SET ${setClause}
      WHERE id = ${id} AND org_id = ${orgId} ${scopeClause ?? sql``}
      RETURNING id, branch_id, url, event_types, active, created_at
    `);
    const row = (updQ as unknown as { rows: SubscriptionRow[] }).rows[0];
    if (!row) return null;

    const urlChanged =
      opts.url !== undefined && opts.url !== previous.url;
    const eventTypesChanged =
      opts.eventTypes !== undefined &&
      !sameStringArray(opts.eventTypes, previous.event_types);
    const activeChanged =
      opts.active !== undefined && opts.active !== previous.active;

    if (urlChanged || eventTypesChanged || activeChanged) {
      // Persist all previous_*/new_* pairs (not just the changed
      // ones) so the History panel can render full context per row.
      const prevEventsLit = `{${previous.event_types.join(",")}}`;
      const newEventsLit = `{${row.event_types.join(",")}}`;
      await tx.execute(sql`
        INSERT INTO webhook_subscription_audit
          (org_id, branch_id, subscription_id, action,
           previous_url, new_url,
           previous_event_types, new_event_types,
           previous_active, new_active,
           actor_user_id)
        VALUES
          (${orgId}, ${row.branch_id}, ${Number(row.id)}, 'updated',
           ${previous.url}, ${row.url},
           ${prevEventsLit}::text[], ${newEventsLit}::text[],
           ${previous.active}, ${row.active},
           ${actorUserId ?? null})
      `);
    }

    return row;
  });

  if (!result) return null;

  // Realtime push is best-effort — the row is already committed, so a
  // misbehaving emitter must not affect the HTTP response.
  await emitWebhookSubscriptionChange({
    orgId,
    subscriptionId: Number(result.id),
    branchId: result.branch_id,
    url: result.url,
    action: "updated",
    actorUserId: actorUserId ?? null,
  }).catch((e) => console.error("[Webhooks] subscription push (updated) failed:", e));

  return result;
}

// Order-sensitive equality on string arrays. event_types is a
// Postgres TEXT[] whose order is meaningful to the partner (the
// dispatcher iterates the array as written), so re-saving the same
// set in a different order is treated as a real change for audit
// purposes.
function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * List subscriptions for an org. When `branchScope` is provided (i.e. the
 * caller is branch-scoped) only subscriptions pinned to one of those
 * branches are returned — org-wide (NULL) subscriptions are intentionally
 * hidden from branch admins so they cannot tamper with org-level config.
 *
 * `opts` lets callers push the Active subscriptions table's sort and
 * threshold filters down to the database. Without these, large orgs
 * (hundreds of subscriptions) would download the full payload only to
 * filter most rows out client-side. `total` in the return shape is the
 * pre-filter count for the org/branch scope so the UI can render
 * "X of Y match the filter" without an extra round trip.
 */
export type SubscriptionSort =
  | "bytes_desc" | "bytes_asc" | "rows_desc" | "rows_asc"
  | "url_desc" | "url_asc"
  | "branch_desc" | "branch_asc"
  | "events_desc" | "events_asc";
export interface ListSubscriptionsOptions {
  sort?: SubscriptionSort | null;
  // Strict ">" semantics — a sub at exactly the threshold is hidden.
  // Matches the previous client-side filter behaviour.
  minBytes?: number | null;
  minRows?: number | null;
  // Case-insensitive substring filter on `url`. Lets admins jump
  // straight to a known partner endpoint (e.g. "the webhook hitting
  // acme.com/hooks") without paging through the full list. Falsy /
  // whitespace-only values are treated as "no filter".
  urlQuery?: string | null;
  // Limit/offset pagination so orgs with hundreds of subscriptions
  // don't ship the full list (and render one giant table) on every
  // load. `limit` is clamped to [1, 200]; `null`/missing keeps the
  // historical "all rows" behaviour for backwards compatibility with
  // callers that haven't been updated. `offset` is floored at 0.
  limit?: number | null;
  offset?: number | null;
}

export const DEFAULT_SUBSCRIPTIONS_PAGE_SIZE = 25;
export const MAX_SUBSCRIPTIONS_PAGE_SIZE = 200;

const ALLOWED_SUB_SORTS = new Set<SubscriptionSort>([
  "bytes_desc", "bytes_asc", "rows_desc", "rows_asc",
  "url_desc", "url_asc",
  "branch_desc", "branch_asc",
  "events_desc", "events_asc",
]);

export async function listSubscriptions(
  orgId: number,
  branchScope?: number[] | null,
  opts: ListSubscriptionsOptions = {},
): Promise<{
  rows: unknown[];
  total: number;
  // Pre-filter total stays in `total`; `filteredTotal` reflects the
  // count after threshold/url filters so the pager can render
  // "X of Y match the filter" without a second round trip.
  filteredTotal: number;
  // Echoed back so callers can verify the server clamped/honoured
  // their pagination request. `limit: null` means "no limit applied"
  // (historical all-rows behaviour preserved for older callers).
  limit: number | null;
  offset: number;
}> {
  await bootstrapWebhooks();
  // bytes_held: per-subscription approximation of disk used by un-purged
  // delivery rows. Mirrors the org-wide bytesHeld figure surfaced by
  // getDeliveryBodyRetentionStats — sums octet_length of response_body
  // and response_headers across this subscription's deliveries — so
  // admins can see which subscription is the biggest contributor to
  // the retention card's total. NULL bodies (already purged) contribute
  // 0 via COALESCE. Computed in SQL via a LEFT JOIN against a grouped
  // aggregation so it scales to many subscriptions without N+1.
  //
  // delivery_rows: COUNT(*) of webhook_deliveries rows the subscription
  // is currently holding (regardless of whether their bodies are still
  // present). Surfaced alongside bytes_held so admins can tell "one
  // giant payload" from "thousands of small deliveries" at a glance —
  // a 3 MB sub with 12,000 rows is a chatty partner, while a 3 MB sub
  // with 2 rows is a misbehaving one. Computed in the same grouped
  // aggregation so it stays single-query.
  // Build the branch-scope clause once and reuse it for both the row
  // query and the pre-filter total. Branch admins with an empty scope
  // legitimately see nothing — short-circuit with the same shape the
  // row query returns so callers don't have to special-case the early
  // out.
  const emptyResult = { rows: [], total: 0, filteredTotal: 0, limit: null, offset: 0 };
  let branchClause = sql``;
  if (branchScope !== undefined && branchScope !== null) {
    if (branchScope.length === 0) return emptyResult;
    const ids = branchScope.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return emptyResult;
    const arrLit = `{${ids.join(",")}}`;
    branchClause = sql`AND s.branch_id = ANY(${arrLit}::int[])`;
  }

  // Sort: validated against an allow-list so the ORDER BY can never be
  // attacker-controlled. `null` keeps the historical newest-first order.
  //
  // url/branch/events sorts mirror the client-side comparators that
  // used to run after the page returned (Tasks #272, #274). Pushing
  // them down to SQL means a "sort by Events" on an org with hundreds
  // of subscriptions actually surfaces the chattiest one — not just
  // the chattiest visible on the current page (Task #354).
  //   - url_*    : case-insensitive on the URL string.
  //   - branch_* : org-wide (NULL branch_id) rows are grouped together
  //                at the top for asc / bottom for desc, matching the
  //                client's "all-branches first" treatment. Ties
  //                inside each group break on lower(branch_name) with
  //                a stable `Branch #<id>` fallback when the branches
  //                row is missing (e.g. soft-deleted).
  //   - events_* : event-type fan-out (count). Tie-breaker is the
  //                alphabetically-first event name (lower-cased,
  //                always ascending) so equally-noisy subscribers are
  //                grouped predictably — same rule as the previous
  //                client-side comparator.
  const sortKey = opts.sort && ALLOWED_SUB_SORTS.has(opts.sort) ? opts.sort : null;
  let orderClause = sql`ORDER BY id DESC`;
  if (sortKey === "bytes_desc") orderClause = sql`ORDER BY bytes_held DESC, id DESC`;
  else if (sortKey === "bytes_asc") orderClause = sql`ORDER BY bytes_held ASC, id DESC`;
  else if (sortKey === "rows_desc") orderClause = sql`ORDER BY delivery_rows DESC, id DESC`;
  else if (sortKey === "rows_asc") orderClause = sql`ORDER BY delivery_rows ASC, id DESC`;
  else if (sortKey === "url_desc") orderClause = sql`ORDER BY lower(url) DESC, id DESC`;
  else if (sortKey === "url_asc") orderClause = sql`ORDER BY lower(url) ASC, id DESC`;
  else if (sortKey === "branch_asc") orderClause = sql`ORDER BY (branch_id IS NULL) DESC, branch_name_sortkey ASC, id DESC`;
  else if (sortKey === "branch_desc") orderClause = sql`ORDER BY (branch_id IS NULL) ASC, branch_name_sortkey DESC, id DESC`;
  else if (sortKey === "events_desc") orderClause = sql`ORDER BY event_count DESC, first_event ASC, id DESC`;
  else if (sortKey === "events_asc") orderClause = sql`ORDER BY event_count ASC, first_event ASC, id DESC`;

  // Threshold filters: applied in the outer SELECT so they can reference
  // the bytes_held / delivery_rows aliases. Strict ">" matches the
  // previous client-side behaviour. Non-finite/negative values are
  // treated as "no filter".
  const minBytes = Number(opts.minBytes);
  const minRows = Number(opts.minRows);
  const minBytesClause = Number.isFinite(minBytes) && minBytes > 0
    ? sql`AND bytes_held > ${Math.floor(minBytes)}`
    : sql``;
  const minRowsClause = Number.isFinite(minRows) && minRows > 0
    ? sql`AND delivery_rows > ${Math.floor(minRows)}`
    : sql``;

  // URL substring filter — case-insensitive, applied in the inner
  // SELECT alongside the org/branch clauses so it can use the existing
  // index scan and avoids aggregating bytes/rows for rows the admin
  // is going to hide anyway. The user-supplied substring is escaped
  // for ILIKE so `%` and `_` typed into the search input behave as
  // literals (an admin pasting "v1/hooks_in" should not accidentally
  // match every URL with "in"). Whitespace-only is treated as "no
  // filter" so an empty search input doesn't change the result set.
  const urlQueryRaw = typeof opts.urlQuery === "string" ? opts.urlQuery.trim() : "";
  const hasUrlFilter = urlQueryRaw.length > 0;
  let urlClause = sql``;
  if (hasUrlFilter) {
    const escaped = urlQueryRaw
      .replace(/\\/g, "\\\\")
      .replace(/%/g, "\\%")
      .replace(/_/g, "\\_");
    urlClause = sql`AND s.url ILIKE ${"%" + escaped + "%"}`;
  }

  // Pagination. `limit == null` keeps the historical "all rows"
  // behaviour for backwards compatibility (older callers, tests).
  // When the caller does pass a limit, clamp to a sane window so a
  // misconfigured client can't ask for the world.
  const rawLimit = opts.limit;
  const paginated = rawLimit != null && Number.isFinite(Number(rawLimit));
  const limit = paginated
    ? Math.min(Math.max(Math.floor(Number(rawLimit)), 1), MAX_SUBSCRIPTIONS_PAGE_SIZE)
    : null;
  const offset = paginated
    ? Math.max(Math.floor(Number(opts.offset) || 0), 0)
    : 0;
  const limitClause = limit != null ? sql`LIMIT ${limit} OFFSET ${offset}` : sql``;

  // event_count / first_event / branch_name_sortkey are surfaced from
  // the inner SELECT so the outer ORDER BY can reference them by alias
  // — see the events/branch ORDER BY clauses above. They're computed
  // unconditionally (rather than gated on the active sort) because the
  // cost is negligible vs. the maintenance cost of keeping the
  // sort/projection branches in sync, and Postgres prunes unused
  // expressions in the planner. The branches LEFT JOIN is similarly
  // cheap — webhook_subscriptions is a small table, the join is on the
  // PK, and most listings touch under a thousand rows.
  const rowsRes = await db.execute(sql`
    SELECT id, branch_id, url, event_types, active, created_at,
           bytes_held, delivery_rows
    FROM (
      SELECT s.id, s.branch_id, s.url, s.event_types, s.active, s.created_at,
             COALESCE(b.bytes_held, 0)::bigint AS bytes_held,
             COALESCE(b.delivery_rows, 0)::bigint AS delivery_rows,
             COALESCE(array_length(s.event_types, 1), 0) AS event_count,
             webhook_subs_first_event(s.event_types) AS first_event,
             CASE
               WHEN s.branch_id IS NULL THEN ''
               ELSE lower(COALESCE(br.name, 'branch #' || s.branch_id::text))
             END AS branch_name_sortkey
      FROM webhook_subscriptions s
      LEFT JOIN (
        SELECT subscription_id,
               SUM(COALESCE(octet_length(response_body), 0))
                 + SUM(COALESCE(octet_length(response_headers::text), 0))
                 AS bytes_held,
               COUNT(*) AS delivery_rows
        FROM webhook_deliveries
        GROUP BY subscription_id
      ) b ON b.subscription_id = s.id
      LEFT JOIN auth_branches br ON br.id = s.branch_id
      WHERE s.org_id = ${orgId}
        ${branchClause}
        ${urlClause}
    ) s
    WHERE TRUE
      ${minBytesClause}
      ${minRowsClause}
    ${orderClause}
    ${limitClause}
  `);

  // Pre-filter total so the UI can render "X of Y match the filter"
  // without an extra round trip. Cheap COUNT(*) over the same scope —
  // no LEFT JOIN needed since thresholds are not applied here. The
  // URL filter is intentionally NOT applied here so `total` continues
  // to reflect the absolute org/branch scope size; the URL filter is
  // a search-style narrowing and contributes to filteredTotal only.
  const totalRes = await db.execute(sql`
    SELECT COUNT(*)::bigint AS total
    FROM webhook_subscriptions s
    WHERE s.org_id = ${orgId}
      ${branchClause}
  `);
  const totalRow = (totalRes as unknown as { rows: { total: number | string }[] }).rows[0];
  const total = totalRow ? Number(totalRow.total) || 0 : 0;

  // Post-filter total — i.e. the count after minBytes/minRows are
  // applied. Required so the pager knows how many pages exist when
  // a threshold filter is active. When no thresholds are set this is
  // the same as `total` and we skip the second COUNT to keep the
  // common (unfiltered) listing single-COUNT cheap.
  let filteredTotal = total;
  const hasThresholdFilter =
    (Number.isFinite(minBytes) && minBytes > 0) ||
    (Number.isFinite(minRows) && minRows > 0) ||
    hasUrlFilter;
  if (hasThresholdFilter) {
    const filteredRes = await db.execute(sql`
      SELECT COUNT(*)::bigint AS total
      FROM (
        SELECT s.id,
               COALESCE(b.bytes_held, 0)::bigint AS bytes_held,
               COALESCE(b.delivery_rows, 0)::bigint AS delivery_rows
        FROM webhook_subscriptions s
        LEFT JOIN (
          SELECT subscription_id,
                 SUM(COALESCE(octet_length(response_body), 0))
                   + SUM(COALESCE(octet_length(response_headers::text), 0))
                   AS bytes_held,
                 COUNT(*) AS delivery_rows
          FROM webhook_deliveries
          GROUP BY subscription_id
        ) b ON b.subscription_id = s.id
        WHERE s.org_id = ${orgId}
          ${branchClause}
          ${urlClause}
      ) s
      WHERE TRUE
        ${minBytesClause}
        ${minRowsClause}
    `);
    const fRow = (filteredRes as unknown as { rows: { total: number | string }[] }).rows[0];
    filteredTotal = fRow ? Number(fRow.total) || 0 : 0;
  }

  // Annotate each row with any retired event names it still references
  // (Task #783). The migration script that rewrote `billing.*` rows onto
  // the canonical `bill.*` names is now a no-op, so a row inserted via a
  // late backfill could still carry a retired name — the dispatcher
  // silently won't match it and the partner quietly stops receiving
  // deliveries. Flagging it on the listing lets the page render a banner
  // (and a one-click swap to the canonical name) without a per-row client
  // check. Computed here in JS — `event_types` is already projected, so
  // no extra DB round trip — and only attached when non-empty so the
  // common (clean) row stays unchanged.
  const annotatedRows = (rowsRes as unknown as {
    rows: Array<{ event_types?: unknown }>;
  }).rows.map((row) => {
    const eventTypes = Array.isArray(row.event_types)
      ? (row.event_types as string[])
      : [];
    const retired = collectRetiredEvents(eventTypes);
    return retired.length > 0 ? { ...row, retired_events: retired } : row;
  });

  return {
    rows: annotatedRows as unknown[],
    total,
    filteredTotal,
    limit,
    offset,
  };
}

/**
 * Fetch a single subscription by id, scoped to org and (optionally) to a
 * caller's branch list. Returns `null` if not found or out of scope —
 * callers should treat that as a 404.
 */
export interface SubscriptionRow {
  id: number;
  branch_id: number | null;
  url: string;
  event_types: string[];
  active: boolean;
  created_at: string;
}

export async function getSubscription(
  orgId: number, id: number, branchScope?: number[] | null,
): Promise<SubscriptionRow | null> {
  await bootstrapWebhooks();
  if (!Number.isInteger(id) || id <= 0) return null;
  let result: { rows: SubscriptionRow[] };
  if (branchScope === undefined || branchScope === null) {
    result = (await db.execute(sql`
      SELECT id, branch_id, url, event_types, active, created_at
      FROM webhook_subscriptions
      WHERE id = ${id} AND org_id = ${orgId}
      LIMIT 1
    `)) as unknown as { rows: SubscriptionRow[] };
  } else {
    if (branchScope.length === 0) return null;
    const ids = branchScope.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return null;
    const arrLit = `{${ids.join(",")}}`;
    result = (await db.execute(sql`
      SELECT id, branch_id, url, event_types, active, created_at
      FROM webhook_subscriptions
      WHERE id = ${id} AND org_id = ${orgId} AND branch_id = ANY(${arrLit}::int[])
      LIMIT 1
    `)) as unknown as { rows: SubscriptionRow[] };
  }
  return result.rows[0] ?? null;
}

/**
 * List deliveries for a single subscription with optional filters and
 * cursor-based pagination. The caller MUST first verify the subscription
 * is in scope via `getSubscription` (this function does not re-check
 * branch scope).
 *
 * Filters (all optional):
 *   - status:    one of pending|retry|failed|delivered|sending|cancelled
 *   - eventType: case-insensitive substring match on event_type
 *   - since:     ISO timestamp; only rows with created_at >= since
 *   - until:     ISO timestamp; only rows with created_at <= until
 *   - cursor:    delivery id; only rows with id < cursor (for paging
 *                older rows). Works with the default ORDER BY id DESC.
 *
 * Returns `{ rows, nextCursor }`. `nextCursor` is the id of the last
 * row when the page is full (so the caller can request the next page),
 * or `null` when there are no more rows.
 *
 * For backwards compatibility with older callers, a numeric third arg
 * is treated as `{ limit }`.
 */
export interface ListDeliveriesOptions {
  limit?: number;
  status?: string;
  eventType?: string;
  since?: string;
  until?: string;
  cursor?: number;
  // Task #248: which timestamp the `since`/`until` bounds apply to.
  // Mirrors the GET /v1/bills `dateField` vocabulary so partners
  // reconciling "every bill that landed in the system this week"
  // can use the same toggle on both surfaces:
  //   - "created_at" (default) — the delivery row's own created_at;
  //                              when the event was queued. Existing
  //                              behaviour, preserved for older
  //                              integrations that don't pass this.
  //   - "effective"            — COALESCE(delivered_at, created_at);
  //                              when the delivery actually landed at
  //                              the partner endpoint, falling back to
  //                              created_at for rows that haven't been
  //                              delivered yet (pending/retry/failed).
  // Anything else degrades silently to "created_at" so a stale
  // querystring can't lock the admin out of their own log; the route
  // layer is what 400s on unknown values.
  dateField?: string;
  sort?: string;
  offset?: number;
  // Task #824: when true, restrict the result to rows where HIMS
  // dropped one or more response headers off the partner's reply
  // (i.e. `dropped_response_headers` is a non-empty array). Lets
  // admins triage a misconfigured endpoint without scrolling past
  // thousands of clean deliveries. Anything falsy is "no filter".
  droppedOnly?: boolean;
}

const ALLOWED_DELIVERY_STATUSES = new Set([
  "pending", "retry", "failed", "delivered", "sending", "cancelled",
]);

// Server-side sort vocabulary for the deliveries table. The default
// (no `sort`) keeps the historical newest-first `ORDER BY id DESC`,
// which also drives the cheap id-based keyset pagination. Every entry
// here is an explicit column sort that CANNOT ride that keyset (the
// ordering column isn't the cursor), so these all fall back to
// OFFSET-based paging — same trade-off the payload-size sort (#905)
// already made. Each ORDER BY appends `id` as a deterministic
// tiebreaker so equal-keyed rows (same status, same event type, same
// second) page stably.
//   - size_*   : payload bytes (request_body_bytes), NULLs treated as 0
//   - status_* : delivery status string
//   - event_*  : event_type string
//   - date_*   : created_at; date_asc surfaces oldest-first, the inverse
//                of the default view
const DELIVERY_SORT_ORDER: Readonly<Record<string, SQL>> = {
  size_asc: sql`ORDER BY COALESCE(request_body_bytes, 0) ASC, id DESC`,
  size_desc: sql`ORDER BY COALESCE(request_body_bytes, 0) DESC, id DESC`,
  status_asc: sql`ORDER BY status ASC, id DESC`,
  status_desc: sql`ORDER BY status DESC, id DESC`,
  event_asc: sql`ORDER BY event_type ASC, id DESC`,
  event_desc: sql`ORDER BY event_type DESC, id DESC`,
  date_asc: sql`ORDER BY created_at ASC, id ASC`,
  date_desc: sql`ORDER BY created_at DESC, id DESC`,
};

// Public allow-list of accepted `sort` values, exported so the route
// layer validates against exactly the keys the service understands.
export const ALLOWED_DELIVERY_SORTS = [
  "size_asc", "size_desc",
  "status_asc", "status_desc",
  "event_asc", "event_desc",
  "date_asc", "date_desc",
] as const;
export type DeliverySort = (typeof ALLOWED_DELIVERY_SORTS)[number];

// Task #248: shared allow-list for `dateField` on the deliveries
// list/CSV/SSE filters. Kept as a tuple-typed constant so the
// route's 400 response can echo the exact vocabulary. The values
// match the partner-facing GET /v1/bills?dateField= surface even
// though the underlying columns differ — same word, parallel
// meaning, different table.
export const ALLOWED_DELIVERY_DATE_FIELDS = ["created_at", "effective"] as const;
export type DeliveryDateField = (typeof ALLOWED_DELIVERY_DATE_FIELDS)[number];

// Resolve a caller-supplied dateField string to the SQL column
// expression the since/until bounds should be applied to. Unknown
// values silently degrade to the "created_at" default — the route
// layer is responsible for 400ing on bad input so a malformed
// cached query string can't lock the panel out.
function resolveDeliveryDateColumn(dateField: string | undefined): SQL {
  const v = typeof dateField === "string" ? dateField.trim().toLowerCase() : "";
  if (v === "effective") return sql`COALESCE(delivered_at, created_at)`;
  return sql`created_at`;
}

function parseIsoOrNull(v: string | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

export async function listDeliveriesForSubscription(
  orgId: number,
  subscriptionId: number,
  optsOrLimit: ListDeliveriesOptions | number = {},
): Promise<{ rows: unknown[]; nextCursor: number | null }> {
  await bootstrapWebhooks();
  const opts: ListDeliveriesOptions =
    typeof optsOrLimit === "number" ? { limit: optsOrLimit } : (optsOrLimit ?? {});
  const lim = Math.min(Math.max(Number(opts.limit) || 100, 1), 500);

  const statusRaw = typeof opts.status === "string" ? opts.status.trim().toLowerCase() : "";
  const statusClause = ALLOWED_DELIVERY_STATUSES.has(statusRaw)
    ? sql`AND status = ${statusRaw}`
    : sql``;

  const eventQ = typeof opts.eventType === "string" ? opts.eventType.trim() : "";
  const eventClause = eventQ
    ? sql`AND event_type ILIKE ${"%" + eventQ + "%"}`
    : sql``;

  // Task #824: only rows where one or more response headers were dropped.
  const droppedClause = opts.droppedOnly
    ? sql`AND dropped_response_headers IS NOT NULL AND array_length(dropped_response_headers, 1) > 0`
    : sql``;

  const since = parseIsoOrNull(opts.since);
  const until = parseIsoOrNull(opts.until);
  // Task #248: pick which timestamp column the bounds apply to.
  // Default `created_at` preserves existing behaviour; `effective`
  // (COALESCE(delivered_at, created_at)) lets partners reconcile
  // by when the delivery actually landed at their endpoint.
  const dateCol = resolveDeliveryDateColumn(opts.dateField);
  const sinceClause = since ? sql`AND ${dateCol} >= ${since.toISOString()}::timestamptz` : sql``;
  const untilClause = until ? sql`AND ${dateCol} <= ${until.toISOString()}::timestamptz` : sql``;

  const sortKey = typeof opts.sort === "string" ? opts.sort.trim().toLowerCase() : "";
  // Any recognised explicit sort uses OFFSET-based paging; only the
  // default (no sort) rides the cheap id-based keyset cursor.
  const customOrder = Object.prototype.hasOwnProperty.call(DELIVERY_SORT_ORDER, sortKey)
    ? DELIVERY_SORT_ORDER[sortKey]
    : null;
  const useOffsetSort = customOrder !== null;

  const cursorN = Number(opts.cursor);
  const cursorClause = !useOffsetSort && Number.isInteger(cursorN) && cursorN > 0
    ? sql`AND id < ${cursorN}`
    : sql``;

  const offsetVal = typeof opts.offset === "number" && opts.offset > 0 ? opts.offset : 0;
  const offsetClause = useOffsetSort && offsetVal > 0
    ? sql`OFFSET ${offsetVal}`
    : sql``;

  const orderClause = customOrder ?? sql`ORDER BY id DESC`;

  const rowsRes = await db.execute(sql`
    SELECT id, subscription_id, event_id, event_type, status,
           attempts, response_code, last_error, payload,
           request_body, response_body,
           request_body_bytes,
           next_attempt_at, delivered_at, created_at,
           COALESCE(array_length(dropped_response_headers, 1), 0)
             AS dropped_response_headers_count
    FROM webhook_deliveries
    WHERE subscription_id = ${subscriptionId}
      AND subscription_id IN (SELECT id FROM webhook_subscriptions WHERE org_id = ${orgId})
      ${statusClause}
      ${eventClause}
      ${droppedClause}
      ${sinceClause}
      ${untilClause}
      ${cursorClause}
    ${orderClause}
    LIMIT ${lim + 1}
    ${offsetClause}
  `);
  const rows = (rowsRes as unknown as { rows: { id: number }[] }).rows;
  let nextCursor: number | null = null;
  if (rows.length > lim) {
    rows.pop();
    nextCursor = useOffsetSort
      ? (offsetVal + lim)
      : (rows[rows.length - 1]?.id ?? null);
  }
  return { rows, nextCursor };
}

/**
 * Cheap COUNT(*) companion to `listDeliveriesForSubscription` /
 * `streamDeliveriesForSubscription`. Reuses the exact same
 * status / eventType / since / until (with the `dateField` toggle)
 * filter clauses so the admin panel can show "(~N matching rows)"
 * next to the Download CSV button before committing to a potentially
 * multi-minute export.
 *
 * Pagination/sort options (limit, cursor, offset, sort) are
 * deliberately ignored — the count reflects the entire filtered set,
 * the same population the CSV export streams. Like the list/stream
 * functions, this only enforces the org_id boundary in SQL; the
 * caller MUST first verify branch scope via `getSubscription`.
 */
export async function countDeliveriesForSubscription(
  orgId: number,
  subscriptionId: number,
  opts: Pick<ListDeliveriesOptions, "status" | "eventType" | "since" | "until" | "dateField"> = {},
): Promise<number> {
  await bootstrapWebhooks();

  const statusRaw = typeof opts.status === "string" ? opts.status.trim().toLowerCase() : "";
  const statusClause = ALLOWED_DELIVERY_STATUSES.has(statusRaw)
    ? sql`AND status = ${statusRaw}`
    : sql``;

  const eventQ = typeof opts.eventType === "string" ? opts.eventType.trim() : "";
  const eventClause = eventQ
    ? sql`AND event_type ILIKE ${"%" + eventQ + "%"}`
    : sql``;

  const since = parseIsoOrNull(opts.since);
  const until = parseIsoOrNull(opts.until);
  const dateCol = resolveDeliveryDateColumn(opts.dateField);
  const sinceClause = since ? sql`AND ${dateCol} >= ${since.toISOString()}::timestamptz` : sql``;
  const untilClause = until ? sql`AND ${dateCol} <= ${until.toISOString()}::timestamptz` : sql``;

  const res = await db.execute(sql`
    SELECT COUNT(*)::bigint AS count
    FROM webhook_deliveries
    WHERE subscription_id = ${subscriptionId}
      AND subscription_id IN (SELECT id FROM webhook_subscriptions WHERE org_id = ${orgId})
      ${statusClause}
      ${eventClause}
      ${sinceClause}
      ${untilClause}
  `);
  const raw = (res as unknown as { rows: Array<{ count: number | string | null }> }).rows[0]?.count;
  return Number(raw ?? 0);
}

/**
 * Streaming companion to `listDeliveriesForSubscription` for the
 * "Download CSV" button on /admin/webhooks/:id (Task #186). Yields
 * deliveries in batches (newest-first) so a multi-thousand-row export
 * doesn't materialise the whole table in API memory before the route
 * starts writing the response.
 *
 * Filter shape mirrors `ListDeliveriesOptions` (status / eventType /
 * since / until). The caller MUST first verify the subscription is in
 * scope via `getSubscription` (this function only enforces the org_id
 * boundary in SQL, not branch scope — same contract as
 * `listDeliveriesForSubscription`).
 *
 * Pagination keys off the primary-key `id` (descending), the same
 * column the JSON list endpoint paginates on, so the existing
 * `webhook_deliv_subevent_uq` / PK indexes drive each batch in
 * O(log n) time. A defensive batch cap protects against a runaway
 * cursor pinning the API process if a future schema change broke the
 * monotonic id assumption.
 */
/**
 * Canonical column order for the deliveries CSV export. Shared by the
 * synchronous streaming route and the background export job so both
 * produce byte-identical files. `request_body_bytes` (Task #833) and
 * `dropped_response_headers_count` (Task #238) are deliberately last,
 * in that order, so consumers reading by leading column index don't
 * break.
 */
export const WEBHOOK_DELIVERY_CSV_COLUMNS = [
  "id", "subscription_id", "event_id", "event_type", "status",
  "attempts", "response_code", "created_at", "next_attempt_at",
  "delivered_at", "last_error", "request_body_bytes",
  "dropped_response_headers_count",
] as const;

export const WEBHOOK_DELIVERY_CSV_HEADER = WEBHOOK_DELIVERY_CSV_COLUMNS.join(",");

// RFC-4180 escape + spreadsheet-formula-injection neutraliser. OWASP
// CSV-injection guidance: a leading =, +, -, @, tab, or CR can be
// interpreted as a formula by Excel / LibreOffice / Google Sheets.
// `last_error` (and to a lesser extent event_id / event_type) can carry
// externally-supplied partner text, and the BOM the writers prepend
// explicitly opts users into Excel auto-detection — so we prefix any
// cell starting with a dangerous char with a single quote and quote the
// cell defensively. The single quote is stripped by Excel on display but
// disables formula parsing.
const WEBHOOK_CSV_FORMULA_LEADERS = /^[=+\-@\t\r]/;
export function escapeWebhookCsvCell(val: unknown): string {
  let s = val == null ? "" : String(val);
  const dangerous = WEBHOOK_CSV_FORMULA_LEADERS.test(s);
  if (dangerous) s = "'" + s;
  if (dangerous || s.includes(",") || s.includes('"') || s.includes("\n") || s.includes("\r")) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

/** One CSV row line (no trailing newline) for a streamed delivery row. */
export function webhookDeliveryCsvLine(row: {
  id: number;
  subscription_id: number;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  response_code: number | null;
  created_at: string;
  next_attempt_at: string | null;
  delivered_at: string | null;
  last_error: string | null;
  request_body_bytes: number | null;
  dropped_response_headers_count: number;
}): string {
  return [
    row.id,
    row.subscription_id,
    escapeWebhookCsvCell(row.event_id),
    escapeWebhookCsvCell(row.event_type),
    escapeWebhookCsvCell(row.status),
    row.attempts,
    row.response_code ?? "",
    row.created_at,
    row.next_attempt_at ?? "",
    row.delivered_at ?? "",
    escapeWebhookCsvCell(row.last_error),
    row.request_body_bytes ?? "",
    row.dropped_response_headers_count,
  ].join(",");
}

export interface StreamDeliveriesFilter {
  status?: string;
  eventType?: string;
  since?: string;
  until?: string;
  batchSize?: number;
  // Task #248: same `created_at` (default) | `effective` toggle as
  // ListDeliveriesOptions, applied to the same column expression so
  // a CSV export bounded by `since=`/`until=` matches the JSON list
  // page-for-page.
  dateField?: string;
}
export async function* streamDeliveriesForSubscription(
  orgId: number,
  subscriptionId: number,
  opts: StreamDeliveriesFilter = {},
): AsyncGenerator<Array<{
  id: number;
  subscription_id: number;
  event_id: string;
  event_type: string;
  status: string;
  attempts: number;
  response_code: number | null;
  last_error: string | null;
  next_attempt_at: string | null;
  delivered_at: string | null;
  created_at: string;
  // Task #833: surfaced in the deliveries CSV export so admins can
  // sort and audit large payloads without opening every drawer.
  // BIGINT in Postgres → number | null after coercion.
  request_body_bytes: number | null;
  // Task #238: count of response headers HIMS discarded for this
  // delivery, mirroring the JSON list endpoints' projection so the
  // CSV export carries the same triage signal. Always a number
  // (0 when no headers were dropped) via COALESCE(array_length...).
  dropped_response_headers_count: number;
}>> {
  await bootstrapWebhooks();
  const batchSize = Math.min(Math.max(Number(opts.batchSize) || 500, 1), 1000);

  const statusRaw = typeof opts.status === "string" ? opts.status.trim().toLowerCase() : "";
  const statusClause = ALLOWED_DELIVERY_STATUSES.has(statusRaw)
    ? sql`AND status = ${statusRaw}`
    : sql``;

  const eventQ = typeof opts.eventType === "string" ? opts.eventType.trim() : "";
  const eventClause = eventQ
    ? sql`AND event_type ILIKE ${"%" + eventQ + "%"}`
    : sql``;

  const since = parseIsoOrNull(opts.since);
  const until = parseIsoOrNull(opts.until);
  // Task #248: shared with the JSON list endpoint. `created_at`
  // (default) bounds by the row's queued time; `effective`
  // (COALESCE(delivered_at, created_at)) bounds by the time the
  // delivery actually landed at the partner endpoint.
  const dateCol = resolveDeliveryDateColumn(opts.dateField);
  const sinceClause = since ? sql`AND ${dateCol} >= ${since.toISOString()}::timestamptz` : sql``;
  const untilClause = until ? sql`AND ${dateCol} <= ${until.toISOString()}::timestamptz` : sql``;

  let beforeId: number | null = null;
  // Hard ceiling on iteration count — far above any realistic single
  // subscription feed, but defends against a runaway loop.
  const MAX_BATCHES = 10000;
  // Explicit row type avoids implicit-any inside the async generator.
  type DeliveryDbRow = {
    id: number | string;
    subscription_id: number | string;
    event_id: string;
    event_type: string;
    status: string;
    attempts: number | string;
    response_code: number | null;
    last_error: string | null;
    next_attempt_at: string | Date | null;
    delivered_at: string | Date | null;
    created_at: string | Date;
    // BIGINT — pg returns either a JS number (when it fits in
    // Number.MAX_SAFE_INTEGER) or a string. NULL on legacy rows that
    // pre-date the request_body_bytes backfill.
    request_body_bytes: number | string | null;
    // COALESCE(array_length(...), 0) so it's always present; pg may
    // hand back a string for the int expression.
    dropped_response_headers_count: number | string | null;
  };
  for (let i = 0; i < MAX_BATCHES; i++) {
    const cursorClause: SQL = beforeId !== null
      ? sql`AND id < ${beforeId}`
      : sql``;
    const r = await db.execute(sql`
      SELECT id, subscription_id, event_id, event_type, status,
             attempts, response_code, last_error,
             next_attempt_at, delivered_at, created_at,
             request_body_bytes,
             COALESCE(array_length(dropped_response_headers, 1), 0)
               AS dropped_response_headers_count
      FROM webhook_deliveries
      WHERE subscription_id = ${subscriptionId}
        AND subscription_id IN (SELECT id FROM webhook_subscriptions WHERE org_id = ${orgId})
        ${statusClause}
        ${eventClause}
        ${sinceClause}
        ${untilClause}
        ${cursorClause}
      ORDER BY id DESC
      LIMIT ${batchSize}
    `);
    const rows: DeliveryDbRow[] = (r as unknown as { rows: DeliveryDbRow[] }).rows;
    if (rows.length === 0) break;
    yield rows.map((row: DeliveryDbRow) => ({
      id: Number(row.id),
      subscription_id: Number(row.subscription_id),
      event_id: row.event_id,
      event_type: row.event_type,
      status: row.status,
      attempts: Number(row.attempts ?? 0),
      response_code: row.response_code == null ? null : Number(row.response_code),
      last_error: row.last_error ?? null,
      next_attempt_at: row.next_attempt_at == null
        ? null
        : row.next_attempt_at instanceof Date
          ? row.next_attempt_at.toISOString()
          : new Date(row.next_attempt_at).toISOString(),
      delivered_at: row.delivered_at == null
        ? null
        : row.delivered_at instanceof Date
          ? row.delivered_at.toISOString()
          : new Date(row.delivered_at).toISOString(),
      created_at: row.created_at instanceof Date
        ? row.created_at.toISOString()
        : new Date(row.created_at).toISOString(),
      // Coerce BIGINT — pg may hand back a string when the value
      // exceeds Number.MAX_SAFE_INTEGER. Realistically request bodies
      // fit in a JS number, but coerce defensively and fall back to
      // null if the conversion produces NaN.
      request_body_bytes: (() => {
        if (row.request_body_bytes == null) return null;
        const n = Number(row.request_body_bytes);
        return Number.isFinite(n) ? n : null;
      })(),
      // COALESCE guarantees a value; coerce defensively and floor at 0
      // so a malformed string can't surface as NaN in the export.
      dropped_response_headers_count: (() => {
        const n = Number(row.dropped_response_headers_count ?? 0);
        return Number.isFinite(n) ? n : 0;
      })(),
    }));
    if (rows.length < batchSize) break;
    beforeId = Number(rows[rows.length - 1]!.id);
    if (i === MAX_BATCHES - 1) {
      console.error(
        `[Webhooks] streamDeliveriesForSubscription hit MAX_BATCHES=${MAX_BATCHES} `
          + `(orgId=${orgId} subscriptionId=${subscriptionId} lastBeforeId=${beforeId}); `
          + `export was truncated.`,
      );
    }
  }
}

/**
 * Re-queue a FAILED delivery for another attempt. Resets status to
 * 'retry', next_attempt_at to NOW(), and clears the previous error so
 * the flusher will pick it up on the next tick.
 *
 * Returns false (callers should treat as 404) when:
 *   - the delivery doesn't exist or isn't in the caller's branch scope,
 *   - the parent subscription has been deactivated (the flusher would
 *     just cancel the row anyway),
 *   - the delivery is not in a terminal-failed state. We deliberately
 *     restrict this to status='failed' so an admin cannot re-fire an
 *     already-delivered webhook (would cause the partner to receive
 *     the same event twice) or pile on top of a row the flusher is
 *     about to retry on its own ('pending' / 'retry' / 'sending' /
 *     'cancelled' are all out of bounds).
 */
export async function redeliverDelivery(
  orgId: number, deliveryId: number, branchScope?: number[] | null,
): Promise<boolean> {
  await bootstrapWebhooks();
  if (!Number.isInteger(deliveryId) || deliveryId <= 0) return false;
  let branchClause = sql``;
  if (branchScope !== undefined && branchScope !== null) {
    if (branchScope.length === 0) return false;
    const ids = branchScope.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return false;
    const arrLit = `{${ids.join(",")}}`;
    branchClause = sql`AND s.branch_id = ANY(${arrLit}::int[])`;
  }
  const r = await db.execute(sql`
    UPDATE webhook_deliveries d
    SET status = 'retry', next_attempt_at = NOW(), last_error = NULL
    FROM webhook_subscriptions s
    WHERE d.id = ${deliveryId}
      AND d.subscription_id = s.id
      AND d.status = 'failed'
      AND s.org_id = ${orgId}
      AND s.active = true
      ${branchClause}
    RETURNING d.id
  `);
  const ok = ((r as unknown as { rows: unknown[] }).rows.length) > 0;
  if (ok) {
    void flushPending().catch((e) => console.error("[Webhooks] redeliver flush error:", e));
  }
  return ok;
}

/**
 * Deactivate a subscription. When `branchScope` is provided the row must
 * additionally belong to one of the caller's branches; org-wide (NULL)
 * subscriptions can only be deactivated by org/super admins.
 *
 * `actorUserId` (optional) is the admin clicking Delete in the UI; it
 * propagates onto the realtime push so peer admins' SSE handlers can
 * filter out the actor's own click and the toast can read "X removed
 * the subscription Y" instead of just "Another admin".
 */
export async function deactivateSubscription(
  orgId: number, id: number, branchScope?: number[] | null,
  actorUserId?: number | null,
): Promise<boolean> {
  let row: { id: number; url: string; branch_id: number | null } | undefined;
  if (branchScope === undefined || branchScope === null) {
    const r = await db.execute(sql`
      UPDATE webhook_subscriptions SET active = false
      WHERE id = ${id} AND org_id = ${orgId}
      RETURNING id, url, branch_id
    `);
    row = (r as unknown as { rows: Array<{ id: number; url: string; branch_id: number | null }> }).rows[0];
  } else {
    if (branchScope.length === 0) return false;
    const ids = branchScope.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return false;
    const arrLit = `{${ids.join(",")}}`;
    const r = await db.execute(sql`
      UPDATE webhook_subscriptions SET active = false
      WHERE id = ${id} AND org_id = ${orgId} AND branch_id = ANY(${arrLit}::int[])
      RETURNING id, url, branch_id
    `);
    row = (r as unknown as { rows: Array<{ id: number; url: string; branch_id: number | null }> }).rows[0];
  }
  if (!row) return false;
  // Push the change onto the realtime channel so peer admins on the
  // Webhook Subscriptions page refetch within seconds (Task #323). The
  // row is already updated above — best-effort, see createSubscription.
  await emitWebhookSubscriptionChange({
    orgId,
    subscriptionId: Number(row.id),
    branchId: row.branch_id,
    url: row.url,
    action: "deleted",
    actorUserId: actorUserId ?? null,
  }).catch((e) => console.error("[Webhooks] subscription push (deleted) failed:", e));
  return true;
}

/**
 * Hard-delete a subscription that has already been soft-deleted
 * (active=false). Companion to `deactivateSubscription` — the soft
 * delete leaves the row in place so admins can still see what was
 * recently disabled, but eventually the row is just clutter and
 * counts against the org's subscription totals. This purges the
 * row; webhook_deliveries.subscription_id has ON DELETE CASCADE so
 * the delivery history is removed in the same statement.
 *
 * Refuses to purge an active subscription — admins must disable
 * first so a partner that's currently receiving events doesn't
 * vanish without warning. Returns false (404 to the route) when
 * the row doesn't exist, is out of branch scope, or is still
 * active. Emits a `purged` SSE frame so peer admins on the same
 * org refetch and see the row vanish.
 */
export async function hardDeleteSubscription(
  orgId: number, id: number, branchScope?: number[] | null,
  actorUserId?: number | null,
): Promise<boolean> {
  let row: { id: number; url: string; branch_id: number | null } | undefined;
  if (branchScope === undefined || branchScope === null) {
    const r = await db.execute(sql`
      DELETE FROM webhook_subscriptions
      WHERE id = ${id} AND org_id = ${orgId} AND active = false
      RETURNING id, url, branch_id
    `);
    row = (r as unknown as { rows: Array<{ id: number; url: string; branch_id: number | null }> }).rows[0];
  } else {
    if (branchScope.length === 0) return false;
    const ids = branchScope.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
    if (ids.length === 0) return false;
    const arrLit = `{${ids.join(",")}}`;
    const r = await db.execute(sql`
      DELETE FROM webhook_subscriptions
      WHERE id = ${id} AND org_id = ${orgId} AND active = false
        AND branch_id = ANY(${arrLit}::int[])
      RETURNING id, url, branch_id
    `);
    row = (r as unknown as { rows: Array<{ id: number; url: string; branch_id: number | null }> }).rows[0];
  }
  if (!row) return false;
  await emitWebhookSubscriptionChange({
    orgId,
    subscriptionId: Number(row.id),
    branchId: row.branch_id,
    url: row.url,
    action: "purged",
    actorUserId: actorUserId ?? null,
  }).catch((e) => console.error("[Webhooks] subscription push (purged) failed:", e));
  return true;
}

// ─────────────────────────────────────────────────────────────────────
// Task #681 — row-delete "Undo" toast for the Active Subscriptions
// table. Mirrors the saved-views chip-delete undo flow (Task #614):
// DELETE stages a JSONB snapshot of the row (url, secret, event_types,
// branch, original id, timestamps, created_by) under a one-shot
// `undoToken` keyed to the caller, and the companion POST replays
// that snapshot back into webhook_subscriptions with the original id
// + secret intact so partners using the same endpoint don't suddenly
// see a different signing secret. Deliveries cascade on hard-delete
// and aren't recovered — the `pendingDeliveries` count in the
// response is informational (the toast can mention "N pending
// deliveries were dropped") rather than something the undo replays.

export const SUBSCRIPTION_UNDO_WINDOW_MS = 12_000;

function generateSubscriptionUndoToken(): string {
  return randomBytes(18).toString("base64url");
}

function toIsoForSubscriptionUndo(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  const d = new Date(v as string);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

interface SubscriptionUndoSnapshot {
  id: number;
  orgId: number;
  branchId: number | null;
  url: string;
  secret: string;
  eventTypes: string[];
  active: boolean;
  createdAt: string | null;
  createdBy: number | null;
}

export interface DeleteSubscriptionWithUndoResult {
  ok: boolean;
  undoToken: string | null;
  url: string | null;
  pendingDeliveries: number;
}

/**
 * Hard-delete a subscription and stage a one-shot undo token so the
 * row (with its original id + secret) can be restored within
 * SUBSCRIPTION_UNDO_WINDOW_MS. Mirrors the route+service contract of
 * `deleteSavedView` (Task #614). Refuses to act when the row is out
 * of branch scope or doesn't exist (returns `ok: false`).
 *
 * Unlike `hardDeleteSubscription`, this path does NOT require the
 * row to already be soft-deleted (`active=false`) — the undo
 * affordance replaces the two-step disable+purge with a single
 * fat-finger-safe delete. webhook_deliveries cascade on the DELETE;
 * `pendingDeliveries` reports the count of un-delivered rows that
 * went with it so the toast can be honest about what was dropped.
 */
export async function deleteSubscriptionWithUndo(
  orgId: number,
  id: number,
  branchScope: number[] | null | undefined,
  callerUserId: number,
): Promise<DeleteSubscriptionWithUndoResult> {
  await bootstrapWebhooks();
  return await db.transaction(async (tx) => {
    // Pending deliveries count is captured BEFORE the cascade DELETE
    // wipes them, so the toast can report "N pending deliveries
    // were dropped" — informational only; the undo does not replay
    // deliveries.
    const pendingRes = await tx.execute(sql`
      SELECT COUNT(*)::int AS n
      FROM webhook_deliveries
      WHERE subscription_id = ${id}
        AND status IN ('pending', 'failed')
    `);
    const pendingDeliveries = Number(
      (pendingRes as unknown as { rows: Array<{ n: number }> }).rows[0]?.n ?? 0,
    );

    let row:
      | {
          id: number;
          org_id: number;
          branch_id: number | null;
          url: string;
          secret: string;
          event_types: string[];
          active: boolean;
          created_at: unknown;
          created_by: number | null;
        }
      | undefined;
    if (branchScope === undefined || branchScope === null) {
      const r = await tx.execute(sql`
        DELETE FROM webhook_subscriptions
        WHERE id = ${id} AND org_id = ${orgId}
        RETURNING id, org_id, branch_id, url, secret, event_types,
                  active, created_at, created_by
      `);
      row = (
        r as unknown as { rows: Array<NonNullable<typeof row>> }
      ).rows[0];
    } else {
      if (branchScope.length === 0) {
        return {
          ok: false,
          undoToken: null,
          url: null,
          pendingDeliveries: 0,
        };
      }
      const ids = branchScope
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (ids.length === 0) {
        return {
          ok: false,
          undoToken: null,
          url: null,
          pendingDeliveries: 0,
        };
      }
      const arrLit = `{${ids.join(",")}}`;
      const r = await tx.execute(sql`
        DELETE FROM webhook_subscriptions
        WHERE id = ${id} AND org_id = ${orgId}
          AND branch_id = ANY(${arrLit}::int[])
        RETURNING id, org_id, branch_id, url, secret, event_types,
                  active, created_at, created_by
      `);
      row = (
        r as unknown as { rows: Array<NonNullable<typeof row>> }
      ).rows[0];
    }
    if (!row) {
      return { ok: false, undoToken: null, url: null, pendingDeliveries: 0 };
    }

    // Opportunistic sweep — same cheap pattern as deleteSavedView, keeps
    // the staging table bounded without a dedicated background job.
    await tx.execute(sql`
      DELETE FROM webhook_subscription_undo_staging WHERE expires_at <= NOW()
    `);

    const undoToken = generateSubscriptionUndoToken();
    const payload: SubscriptionUndoSnapshot = {
      id: Number(row.id),
      orgId: Number(row.org_id),
      branchId: row.branch_id == null ? null : Number(row.branch_id),
      url: row.url,
      secret: row.secret,
      eventTypes: Array.isArray(row.event_types) ? row.event_types : [],
      active: row.active,
      createdAt: toIsoForSubscriptionUndo(row.created_at),
      createdBy: row.created_by == null ? null : Number(row.created_by),
    };
    await tx.execute(sql`
      INSERT INTO webhook_subscription_undo_staging
        (token, org_id, user_id, payload, expires_at)
      VALUES
        (${undoToken}, ${orgId}, ${callerUserId},
         ${JSON.stringify(payload)}::jsonb,
         NOW() + (${SUBSCRIPTION_UNDO_WINDOW_MS} || ' milliseconds')::interval)
    `);

    // Best-effort realtime push so peer admins on the Subscriptions
    // page see the row vanish in real time, matching the existing
    // hardDeleteSubscription contract. Outside the transaction would
    // be cleaner but the saved-views path also pushes inside the
    // critical section and the channel handler is fire-and-forget.
    await emitWebhookSubscriptionChange({
      orgId,
      subscriptionId: Number(row.id),
      branchId: row.branch_id,
      url: row.url,
      action: "purged",
      actorUserId: callerUserId,
    }).catch((e) =>
      console.error("[Webhooks] subscription push (purged+undo) failed:", e),
    );

    return {
      ok: true,
      undoToken,
      url: row.url,
      pendingDeliveries,
    };
  });
}

export interface UndoDeleteSubscriptionSuccess {
  ok: true;
  id: number;
  url: string;
}
export type UndoDeleteSubscriptionFailureReason =
  | "expired"
  | "consumed"
  | "not_yours"
  | "name_taken"
  | "url_taken";
export interface UndoDeleteSubscriptionFailure {
  ok: false;
  reason: UndoDeleteSubscriptionFailureReason;
}
export type UndoDeleteSubscriptionResult =
  | UndoDeleteSubscriptionSuccess
  | UndoDeleteSubscriptionFailure;

/**
 * Replay a staged subscription delete: re-INSERT the row with its
 * original id + secret so partners using the same endpoint don't
 * suddenly see a different signing secret on the next event.
 * Mirrors `undoDeleteSavedView` (Task #614) — probe first, then
 * claim-and-restore inside a transaction. Returns one of:
 *
 *   - { ok:true, id, url }                   row restored
 *   - { ok:false, reason: "expired" }        staging row aged out
 *   - { ok:false, reason: "consumed" }       token unknown / already used
 *   - { ok:false, reason: "not_yours" }      token belongs to another admin
 *   - { ok:false, reason: "url_taken" }      a fresh subscription with the
 *                                            SAME id was created in the
 *                                            gap; the PK conflict makes
 *                                            the restore impossible
 *                                            without clobbering it.
 *   - { ok:false, reason: "name_taken" }     reserved for future unique-
 *                                            constraint additions on the
 *                                            subscriptions table so the
 *                                            failure-mode contract lines
 *                                            up with the saved-views one.
 */
export async function undoDeleteSubscription(
  orgId: number,
  callerUserId: number,
  token: string,
): Promise<UndoDeleteSubscriptionResult> {
  await bootstrapWebhooks();
  const probe = await db.execute(sql`
    SELECT org_id, user_id, payload, expires_at <= NOW() AS is_expired
    FROM webhook_subscription_undo_staging
    WHERE token = ${token}
    LIMIT 1
  `);
  const probeRow = (
    probe as unknown as {
      rows: Array<{
        org_id: number;
        user_id: number;
        payload: unknown;
        is_expired: boolean;
      }>;
    }
  ).rows[0];
  if (!probeRow) return { ok: false, reason: "consumed" };
  if (probeRow.org_id !== orgId || probeRow.user_id !== callerUserId) {
    return { ok: false, reason: "not_yours" };
  }
  if (probeRow.is_expired) return { ok: false, reason: "expired" };

  const snapshot = probeRow.payload as SubscriptionUndoSnapshot;
  let restored: { id: number; url: string } | null = null;
  try {
    await db.transaction(async (tx) => {
      const claim = await tx.execute(sql`
        DELETE FROM webhook_subscription_undo_staging
        WHERE token = ${token}
          AND org_id = ${orgId}
          AND user_id = ${callerUserId}
          AND expires_at > NOW()
        RETURNING token
      `);
      const claimed =
        (claim as unknown as { rows: unknown[] }).rows.length > 0;
      if (!claimed) {
        const err = new Error("undo_consumed_race") as Error & {
          undoSentinel?: string;
        };
        err.undoSentinel = "consumed";
        throw err;
      }
      // Re-INSERT with the ORIGINAL id so partners replaying signed
      // deliveries against this subscription continue to see the
      // same id (and same secret). event_types is preserved as-is.
      const ins = await tx.execute(sql`
        INSERT INTO webhook_subscriptions
          (id, org_id, branch_id, url, secret, event_types, active,
           created_at, created_by)
        VALUES
          (${snapshot.id}, ${snapshot.orgId}, ${snapshot.branchId},
           ${snapshot.url}, ${snapshot.secret},
           ${snapshot.eventTypes}::text[],
           ${snapshot.active},
           COALESCE(${snapshot.createdAt}::timestamptz, NOW()),
           ${snapshot.createdBy})
        RETURNING id, url
      `);
      const insRow = (
        ins as unknown as { rows: Array<{ id: number; url: string }> }
      ).rows[0];
      restored = insRow
        ? { id: Number(insRow.id), url: insRow.url }
        : null;
      // Keep the BIGSERIAL sequence ahead of the restored id so a
      // future createSubscription doesn't try to mint the same id
      // and PK-conflict. setval(..., MAX(id), true) is a no-op when
      // the sequence is already ahead.
      await tx.execute(sql`
        SELECT setval(
          pg_get_serial_sequence('webhook_subscriptions', 'id'),
          GREATEST(
            (SELECT COALESCE(MAX(id), 0) FROM webhook_subscriptions),
            1
          ),
          true
        )
      `);
    });
  } catch (e: unknown) {
    const sentinel = (e as { undoSentinel?: string }).undoSentinel;
    if (sentinel === "consumed") return { ok: false, reason: "consumed" };
    const err = e as { code?: string; cause?: { code?: string } };
    const code = err.code ?? err.cause?.code;
    // 23505 = unique_violation. The only unique constraint on
    // webhook_subscriptions today is the PK on id, so a conflict
    // here means a row with the original id was minted in the
    // gap. Surface as `url_taken` (the partner-visible
    // consequence) rather than `name_taken`, since these rows are
    // keyed by url for admins.
    if (code === "23505") return { ok: false, reason: "url_taken" };
    throw e;
  }
  if (!restored) return { ok: false, reason: "consumed" };

  // Emit a "created" SSE frame so peer admins' tables reflect the
  // restored row in real time, matching the createSubscription
  // realtime contract.
  await emitWebhookSubscriptionChange({
    orgId,
    subscriptionId: (restored as { id: number; url: string }).id,
    branchId: snapshot.branchId,
    url: (restored as { id: number; url: string }).url,
    action: "created",
    actorUserId: callerUserId,
  }).catch((e) =>
    console.error("[Webhooks] subscription push (undo restore) failed:", e),
  );

  return {
    ok: true,
    id: (restored as { id: number; url: string }).id,
    url: (restored as { id: number; url: string }).url,
  };
}

/**
 * Test-only hook for forcing the subscription-undo window closed
 * without sleeping SUBSCRIPTION_UNDO_WINDOW_MS. Mirrors
 * `_expireAllSavedViewUndoEntriesForTest`.
 */
export async function _expireAllSubscriptionUndoEntriesForTest(): Promise<void> {
  await bootstrapWebhooks();
  await db.execute(sql`
    UPDATE webhook_subscription_undo_staging
    SET expires_at = NOW() - interval '1 second'
  `);
}

/**
 * Emit an event to all matching subscriptions for an org. Persists one
 * delivery row per subscription with status='pending' and dispatches
 * them asynchronously via flushPending() — failures retry with
 * exponential backoff up to 8 attempts.
 *
 * Idempotency: callers MUST pass a stable eventId. If a (subscription,
 * eventId) pair already exists, the duplicate row is silently skipped
 * (UNIQUE constraint).
 */
export async function emitEvent(opts: {
  orgId: number;
  eventType: string;
  eventId?: string;
  payload: Record<string, unknown>;
  /**
   * Branch the event originated from. REQUIRED — every caller must
   * either supply the branch id of the record being acted on (so
   * branch-pinned subscribers receive it) or explicitly pass `null`
   * for genuine org-level events (only NULL subscribers receive it).
   *
   * Marking this required (rather than optional) is deliberate: it
   * forces a code-review decision at every call site and prevents a
   * future caller from silently fanning a branch event out to ONLY
   * org-wide subscribers by simply forgetting the field. See
   * task-112: "Pass originating branch when internal events trigger
   * webhooks".
   */
  sourceBranchId: number | null;
  /**
   * Optional extra branches to fan out to in addition to
   * `sourceBranchId`. Used for events that legitimately straddle
   * multiple branches — currently only `admission.transferred` for
   * inter-branch transfers, where partners pinned to either the old
   * OR the new branch should see the move (see task-171). Subscribers
   * are deduplicated by subscription id at the SELECT level, and the
   * (subscription_id, event_id) UNIQUE index on `webhook_deliveries`
   * guarantees no double delivery even if a sub matches more than one
   * branch via this list. Org-wide (NULL) subscribers continue to
   * receive the event exactly once.
   */
  additionalBranchIds?: ReadonlyArray<number | null> | null;
}): Promise<{ subscriptions: number; eventId: string }> {
  await bootstrapWebhooks();
  const eventId = opts.eventId ?? `evt_${randomBytes(12).toString("base64url")}`;
  // Build a deduplicated, validated list of branch ids the event
  // should fan out to (in addition to NULL/org-wide subscribers).
  // Both `sourceBranchId` and any `additionalBranchIds` flow through
  // the same filter: positive integers only, nulls/garbage dropped.
  const branchIds = new Set<number>();
  const addBranch = (b: number | null | undefined): void => {
    if (b == null) return;
    const n = Number(b);
    if (Number.isInteger(n) && n > 0) branchIds.add(n);
  };
  addBranch(opts.sourceBranchId);
  if (opts.additionalBranchIds) {
    for (const b of opts.additionalBranchIds) addBranch(b);
  }
  let branchClause: SQL;
  if (branchIds.size === 0) {
    branchClause = sql`AND branch_id IS NULL`;
  } else if (branchIds.size === 1) {
    // Preserve the single-branch SQL shape so existing query plans
    // and index usage are unchanged for the overwhelmingly common
    // single-branch fan-out path.
    const [only] = branchIds;
    branchClause = sql`AND (branch_id IS NULL OR branch_id = ${only})`;
  } else {
    // Multi-branch fan-out (e.g. inter-branch transfers): match any
    // branch in the set. Deterministic ordering keeps the array
    // literal stable for log/test diffing.
    const lit = `{${Array.from(branchIds).sort((a, b) => a - b).join(",")}}`;
    branchClause = sql`AND (branch_id IS NULL OR branch_id = ANY(${lit}::int[]))`;
  }
  const subs = await db.execute(sql`
    SELECT id FROM webhook_subscriptions
    WHERE org_id = ${opts.orgId} AND active = true
      ${branchClause}
      AND (${opts.eventType} = ANY(event_types) OR '*' = ANY(event_types))
  `);
  const subRows = (subs as unknown as { rows: { id: number }[] }).rows;
  if (subRows.length === 0) return { subscriptions: 0, eventId };
  // Persist a delivery row per subscription. ON CONFLICT keeps idempotency.
  for (const s of subRows) {
    await db.execute(sql`
      INSERT INTO webhook_deliveries
        (subscription_id, event_id, event_type, payload, status, next_attempt_at)
      VALUES (${s.id}, ${eventId}, ${opts.eventType}, ${JSON.stringify(opts.payload)}::jsonb, 'pending', NOW())
      ON CONFLICT (subscription_id, event_id) DO NOTHING
    `);
  }
  // Fire-and-forget background flush
  void flushPending().catch((e) => console.error("[Webhooks] flush error:", e));
  return { subscriptions: subRows.length, eventId };
}

export function signPayload(secret: string, body: string, timestamp: string): string {
  const mac = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

/**
 * Verify a signature from header value `X-HIMS-Signature: t=...,v1=...`.
 * Constant-time; rejects timestamps older than 5 minutes by default.
 */
export function verifySignature(
  secret: string, body: string, header: string, toleranceSec = 300,
): boolean {
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const [k, v] = p.trim().split("=");
      return [k, v];
    })
  ) as { t?: string; v1?: string };
  if (!parts.t || !parts.v1) return false;
  const ts = Number(parts.t);
  if (!Number.isFinite(ts)) return false;
  const ageSec = Math.abs(Date.now() / 1000 - ts);
  if (ageSec > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${parts.t}.${body}`).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(parts.v1, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const MAX_ATTEMPTS = 8;
// Exponential backoff (seconds): 30s, 1m, 2m, 5m, 15m, 1h, 4h, 16h
// Total horizon to terminal failure ≈ 21h 23m — within the 24h
// guarantee documented in the partner-facing webhook docs.
const BACKOFF_SECONDS = [30, 60, 120, 300, 900, 3_600, 14_400, 57_600];

let flushing = false;
// Set when `flushPending()` is called while a flush is already in progress.
// The in-progress flush checks this at the end of each pass and re-enters
// its claim loop so any rows enqueued AFTER the original SELECT (the common
// case: a single API request emits several webhook events back-to-back —
// e.g. POSTing 3 receipts in one billing payment) ship on the same request
// cycle instead of waiting up to 15s for the periodic timer.
let pendingReflush = false;
export async function flushPending(): Promise<{ delivered: number; failed: number; retried: number }> {
  if (flushing) {
    pendingReflush = true;
    return { delivered: 0, failed: 0, retried: 0 };
  }
  flushing = true;
  let delivered = 0, failed = 0, retried = 0;
  try {
   do {
    // Clear before doing the work. If another caller hits flushPending()
    // while we're inside the pass below, pendingReflush flips back to true
    // and the do/while picks up its rows on the next iteration.
    pendingReflush = false;
    const pass = await runFlushPass();
    delivered += pass.delivered;
    failed += pass.failed;
    retried += pass.retried;
   } while (pendingReflush);
  } finally {
    flushing = false;
  }
  return { delivered, failed, retried };
}

async function runFlushPass(): Promise<{ delivered: number; failed: number; retried: number }> {
  let delivered = 0, failed = 0, retried = 0;
  {
    // ATOMIC CLAIM via FOR UPDATE SKIP LOCKED — multiple API replicas
    // can run this flusher concurrently without picking the same row.
    // Each row is moved to status='sending' inside the transaction;
    // even if the worker crashes before completion, the row stays
    // locked for the duration of *that* transaction only — but since
    // we update status synchronously, a crashed worker just leaves
    // 'sending' rows orphaned. We sweep those into 'retry' below.
    const due = await db.execute(sql`
      WITH locked AS (
        SELECT id FROM webhook_deliveries
        WHERE status IN ('pending','retry') AND next_attempt_at <= NOW()
        ORDER BY id ASC
        LIMIT 100
        FOR UPDATE SKIP LOCKED
      )
      UPDATE webhook_deliveries d
      SET status = 'sending'
      FROM locked
      WHERE d.id = locked.id
      RETURNING d.id, d.subscription_id, d.event_id, d.event_type, d.payload, d.attempts,
                (SELECT url FROM webhook_subscriptions WHERE id = d.subscription_id) AS url,
                (SELECT secret FROM webhook_subscriptions WHERE id = d.subscription_id) AS secret,
                (SELECT active FROM webhook_subscriptions WHERE id = d.subscription_id) AS active,
                (SELECT branch_id FROM webhook_subscriptions WHERE id = d.subscription_id) AS branch_id
    `);
    // Also: any row left in 'sending' for >5 minutes is from a crashed
    // worker — bring it back into the retry queue so it doesn't get stuck.
    await db.execute(sql`
      UPDATE webhook_deliveries
      SET status = 'retry', next_attempt_at = NOW()
      WHERE status = 'sending' AND created_at < NOW() - INTERVAL '5 minutes'
    `);
    const rows = (due as unknown as { rows: Array<{
      id: number; subscription_id: number; event_id: string; event_type: string;
      payload: Record<string, unknown>; attempts: number;
      url: string; secret: string; active: boolean; branch_id: number | null;
    }> }).rows;
    // Task #507: subscriptions whose attempts in this pass landed in
    // a non-success terminal state (failed permanently or queued for
    // retry). After the pass we re-evaluate the trailing failure
    // streak for each one and dispatch out-of-band alerts via the
    // delivery-failure alerter (best-effort; never aborts the loop).
    const subsToReevaluate = new Map<number, { url: string }>();
    for (const r of rows) {
      if (!r.active) {
        await db.execute(sql`UPDATE webhook_deliveries SET status='cancelled' WHERE id = ${r.id}`);
        continue;
      }
      const body = JSON.stringify({
        id: r.event_id, type: r.event_type, created: new Date().toISOString(),
        data: r.payload,
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = signPayload(r.secret, body, ts);
      const checksum = createHash("sha256").update(body).digest("hex");
      // Snapshot of the application-level headers we explicitly set on
      // the outbound fetch (signature, event id, checksum, content-type,
      // user-agent). Captured up-front so the per-attempt audit row
      // records what the partner saw HIMS send — even on local errors
      // where `resp` never lands. Implicit transport headers added by
      // the runtime (host, content-length, accept, connection, etc.)
      // are NOT captured here.
      const requestHeadersSent: Record<string, string> = {
        "content-type": "application/json",
        "x-hims-signature": sig,
        "x-hims-event-type": r.event_type,
        "x-hims-event-id": r.event_id,
        "x-hims-checksum-sha256": checksum,
        "user-agent": "HIMS-Webhooks/1.0",
      };
      // Surface the branch this subscription is pinned to so partners
      // that run a single endpoint behind multiple branch-pinned
      // subscriptions can route on the *matched* branch — not just the
      // source/old/new branch ids carried in the payload. This matters
      // for multi-branch fan-out events like `admission.transferred`,
      // where the same partner endpoint may receive the move once via
      // its old-branch subscription and once via its new-branch one;
      // the header tells each delivery which subscription matched.
      // Org-wide (NULL branch) subscriptions have no branch context to
      // surface, so the header is omitted entirely for them.
      if (r.branch_id != null) {
        requestHeadersSent["x-hims-branch-id"] = String(r.branch_id);
      }
      let ok = false; let respCode: number | null = null; let errStr: string | null = null;
      // Capture the partner response body (capped) and an allow-list of
      // response headers so admins can debug 4xx/5xx responses without
      // querying the DB. Stored on every attempt, success or failure.
      let respBody: string | null = null;
      let respHeaders: Record<string, string> | null = null;
      let droppedHeaders: string[] | null = null;
      // Unfiltered headers exactly as the partner sent them — recorded
      // verbatim into the per-attempt audit table so the drawer can
      // show what really came back, not just the allow-listed subset
      // copied onto the deliveries row.
      let respHeadersExact: Record<string, string> | null = null;
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 10_000);
        const resp = await fetch(r.url, {
          method: "POST",
          headers: requestHeadersSent,
          body, signal: ctrl.signal,
        });
        clearTimeout(t);
        respCode = resp.status;
        ok = resp.status >= 200 && resp.status < 300;
        const text = await resp.text().catch(() => "");
        respBody = capResponseBody(text);
        const picked = pickAllowedHeaders(resp.headers);
        respHeaders = picked.kept;
        droppedHeaders = picked.dropped;
        respHeadersExact = {};
        resp.headers.forEach((v, k) => { respHeadersExact![k.toLowerCase()] = v; });
        if (!ok) errStr = `HTTP ${resp.status}: ${text.slice(0, 200)}`;
      } catch (e) {
        errStr = (e as Error).message.slice(0, 200);
      }
      const newAttempts = r.attempts + 1;
      // Snapshot of the exact JSON body sent over the wire (envelope
      // included). Stored in full so admins can replay a past attempt
      // byte-for-byte — the recorded `signed_at_ts` lets us recompute
      // the original x-hims-signature deterministically.
      //
      // BUT: skip persisting the body when it exceeds the configured
      // cap (default 64 KB, env-tunable). Over-cap rows are flagged
      // `request_body_too_large=true` so the drawer surfaces "too
      // large to replay" and replayDelivery returns not_replayable —
      // mirroring the retention purger's behaviour at write time so
      // the deliveries table doesn't bloat for high-volume orgs.
      const maxReqBytes = readRequestBodyMaxBytes();
      const reqBytes = Buffer.byteLength(body, "utf8");
      const tooLarge = reqBytes > maxReqBytes;
      const reqBody = tooLarge ? null : body;
      const signedAtTs = tooLarge ? null : Number(ts);
      const respHeadersJson = respHeaders ? JSON.stringify(respHeaders) : null;
      // Build a Postgres array literal for dropped header names. The
      // names come straight from the partner Headers object, so we
      // sanitise: lower-case ASCII token chars only (matching RFC 7230
      // header-name grammar) and bounded length, to defend against
      // anything that could break out of the array literal.
      const droppedSafe = (droppedHeaders ?? [])
        .map(s => String(s).toLowerCase().replace(/[^a-z0-9!#$%&'*+\-.^_`|~]/g, ""))
        .filter(s => s.length > 0 && s.length <= 128);
      const droppedLit = droppedSafe.length === 0 ? null : `{${droppedSafe.join(",")}}`;
      // Persist one audit row per try with the application-level
      // request headers we sent and the response headers + body the
      // partner returned (both verbatim). If this INSERT throws, the
      // outcome UPDATE below is skipped and the delivery row stays
      // in 'sending' until the existing stuck-worker sweep
      // (`update webhook_deliveries set status = 'retry' where
      // status = 'sending' and ...`) recovers it on the next flush —
      // we never want to silently drop the audit trail.
      const respHeadersExactJson = respHeadersExact ? JSON.stringify(respHeadersExact) : null;
      await db.execute(sql`
        INSERT INTO webhook_delivery_attempts
          (delivery_id, attempt_number, attempted_at,
           request_headers, request_body, request_body_too_large,
           signed_at_ts, response_code, response_headers,
           dropped_response_headers, response_body, error)
        VALUES (
          ${r.id}, ${newAttempts}, NOW(),
          ${JSON.stringify(requestHeadersSent)}::jsonb,
          ${reqBody}, ${tooLarge},
          ${signedAtTs}, ${respCode},
          ${respHeadersExactJson}::jsonb,
          ${droppedLit}::text[],
          ${respBody}, ${errStr}
        )
      `);
      if (ok) {
        await db.execute(sql`
          UPDATE webhook_deliveries SET status='delivered', attempts=${newAttempts},
                 response_code=${respCode}, delivered_at=NOW(), last_error=NULL,
                 request_body=${reqBody},
                 request_body_too_large=${tooLarge},
                 request_body_bytes=${reqBytes},
                 signed_at_ts=${signedAtTs},
                 signed_at_backfilled=false,
                 response_body=${respBody},
                 response_headers=${respHeadersJson}::jsonb,
                 dropped_response_headers=${droppedLit}::text[]
          WHERE id=${r.id}
        `);
        delivered++;
      } else if (newAttempts >= MAX_ATTEMPTS) {
        await db.execute(sql`
          UPDATE webhook_deliveries SET status='failed', attempts=${newAttempts},
                 response_code=${respCode}, last_error=${errStr},
                 request_body=${reqBody},
                 request_body_too_large=${tooLarge},
                 request_body_bytes=${reqBytes},
                 signed_at_ts=${signedAtTs},
                 signed_at_backfilled=false,
                 response_body=${respBody},
                 response_headers=${respHeadersJson}::jsonb,
                 dropped_response_headers=${droppedLit}::text[]
          WHERE id=${r.id}
        `);
        failed++;
        subsToReevaluate.set(r.subscription_id, { url: r.url });
      } else {
        const backoff = BACKOFF_SECONDS[Math.min(newAttempts - 1, BACKOFF_SECONDS.length - 1)];
        await db.execute(sql`
          UPDATE webhook_deliveries SET status='retry', attempts=${newAttempts},
                 response_code=${respCode}, last_error=${errStr},
                 request_body=${reqBody},
                 request_body_too_large=${tooLarge},
                 request_body_bytes=${reqBytes},
                 signed_at_ts=${signedAtTs},
                 signed_at_backfilled=false,
                 response_body=${respBody},
                 response_headers=${respHeadersJson}::jsonb,
                 dropped_response_headers=${droppedLit}::text[],
                 next_attempt_at=NOW() + (${backoff} || ' seconds')::interval
          WHERE id=${r.id}
        `);
        retried++;
        subsToReevaluate.set(r.subscription_id, { url: r.url });
      }
    }
    // Task #507: fan out the delivery-failure alerter for every
    // subscription that just had a non-success outcome in this pass.
    // Each call enforces its own per-subscription cooldown + admin
    // snooze so this never spams; any thrown error is swallowed so an
    // alerting hiccup can't abort the loop (the loop's outcome was
    // already persisted above).
    if (subsToReevaluate.size > 0) {
      const owners = await db.execute(sql`
        SELECT id, org_id FROM webhook_subscriptions
         WHERE id = ANY(${[...subsToReevaluate.keys()]}::bigint[])
      `);
      const ownerRows = (owners as unknown as {
        rows: Array<{ id: number | string; org_id: number | string }>;
      }).rows;
      for (const o of ownerRows) {
        const subId = Number(o.id);
        const orgId = Number(o.org_id);
        const meta = subsToReevaluate.get(subId);
        if (!meta || !Number.isFinite(orgId)) continue;
        try {
          await evaluateDeliveryFailureAlert({
            subscriptionId: subId,
            orgId,
            subscriptionUrl: meta.url,
          });
        } catch (e) {
          console.error("[Webhooks] delivery-failure alert evaluation failed:", e);
        }
      }
    }
  }
  return { delivered, failed, retried };
}

/**
 * One row from `webhook_delivery_attempts` — the exact headers,
 * response body, and response headers that hit the wire on a single
 * try. Surfaced to the admin drawer so the displayed values match
 * what the partner actually saw rather than a fresh sample
 * recomputed at view time.
 */
export interface DeliveryAttemptRow {
  id: number;
  attempt_number: number;
  attempted_at: string;
  request_headers: Record<string, string>;
  request_body: string | null;
  request_body_too_large: boolean;
  signed_at_ts: number | null;
  response_code: number | null;
  response_headers: Record<string, string> | null;
  dropped_response_headers: string[] | null;
  response_body: string | null;
  error: string | null;
}

/**
 * Fetch a single delivery row including the full payload JSONB and
 * the EXACT headers + body sent on the latest attempt — pulled from
 * `webhook_delivery_attempts` so admins see what the partner actually
 * received, not a value synthesised at view time. Honours the same
 * RBAC as the list endpoint: the delivery's subscription must belong
 * to `orgId`, and when `branchScope` is provided (branch-scoped
 * admin) the subscription's branch_id must be in the caller's branch
 * list — org-wide (NULL) subscriptions are intentionally NOT visible
 * to branch admins, mirroring listSubscriptions/retryDelivery.
 *
 * Legacy rows with no per-attempt audit row fall back to the
 * previous behaviour: a freshly-recomputed signature using the
 * persisted `signed_at_ts` + `request_body` if both are present,
 * otherwise a sample using NOW(). The drawer flags the difference
 * via `latestAttempt` (null for legacy rows) and the existing
 * `replayable` boolean.
 *
 * Rows whose `signed_at_ts` was reconstructed by the one-off
 * backfill (see `backfillWebhookSignedAtTs`) are still replayable —
 * the body bytes are the original ones — but `signedAtTsBackfilled`
 * is true so admins see the signature was reconstructed, not
 * recorded by the flusher at original send time.
 */
export async function getDelivery(
  orgId: number, deliveryId: number, branchScope?: number[] | null,
): Promise<
  | {
      ok: true;
      row: Record<string, unknown> & {
        response_body: string | null;
        response_headers: Record<string, string> | null;
        dropped_response_headers: string[] | null;
        request_body: string | null;
        request_body_too_large: boolean;
        request_body_bytes: number | null;
        signed_at_ts: number | null;
        signed_at_backfilled: boolean;
      };
      requestHeaders: Record<string, string>;
      requestBody: string;
      /** True when the original signed bytes are on file and the
       *  delivery can be replayed byte-for-byte (see replayDelivery). */
      replayable: boolean;
      /** True when the outbound body exceeded the configured cap and
       *  was deliberately not persisted. Distinct from "legacy row"
       *  (pre signed_at_ts column): we know the body existed, we
       *  just chose not to keep it. */
      requestBodyTooLarge: boolean;
      /** Byte size of the outbound JSON envelope at write time, even
       *  when `request_body` itself was not persisted. Lets the
       *  drawer surface "Body too large to replay (87 KB, cap 64 KB)"
       *  without recomputing from the (possibly missing) body. Null
       *  for legacy rows written before the column existed. */
      requestBodyBytes: number | null;
      /** The unix-epoch second used as `t=` in the original signature,
       *  or null for legacy rows that pre-date this column. */
      signedAtTs: number | null;
      /** True when the `signedAtTs` we are returning was reconstructed
       *  by the one-off backfill rather than recorded by the flusher
       *  at original send time. The body bytes are still the
       *  original ones, but the `t=` component of the signature is
       *  best-effort (taken from delivered_at / created_at). Always
       *  false when `latestAttempt` carries the signed bytes — those
       *  are always the real values. */
      signedAtTsBackfilled: boolean;
      /** The exact bytes recorded for the most recent attempt — null
       *  for legacy rows that pre-date the per-attempt audit table.
       *  When present, `requestHeaders` / `requestBody` /
       *  `signedAtTs` above echo this row's values verbatim. */
      latestAttempt: DeliveryAttemptRow | null;
    }
  | { ok: false; reason: "not_found" }
> {
  await bootstrapWebhooks();
  const branchClause = branchScope === undefined || branchScope === null
    ? sql``
    : branchScope.length === 0
      ? sql`AND FALSE`
      : sql`AND s.branch_id = ANY(${`{${branchScope
          .map(Number).filter(n => Number.isInteger(n) && n > 0).join(",")}}`}::int[])`;
  const found = await db.execute(sql`
    SELECT d.id, d.subscription_id, d.event_id, d.event_type, d.status,
           d.attempts, d.response_code, d.last_error,
           d.response_body, d.response_headers, d.dropped_response_headers,
           d.request_body, d.request_body_too_large, d.request_body_bytes,
           d.signed_at_ts, d.signed_at_backfilled,
           d.next_attempt_at, d.delivered_at, d.created_at,
           d.payload,
           s.url, s.branch_id, s.secret
    FROM webhook_deliveries d
    JOIN webhook_subscriptions s ON s.id = d.subscription_id
    WHERE d.id = ${deliveryId} AND s.org_id = ${orgId}
    ${branchClause}
  `);
  const rows = (found as unknown as { rows: Array<{
    id: number; subscription_id: number; event_id: string; event_type: string;
    status: string; attempts: number; response_code: number | null;
    last_error: string | null;
    response_body: string | null; response_headers: Record<string, string> | null;
    dropped_response_headers: string[] | null;
    request_body: string | null; request_body_too_large: boolean | null;
    request_body_bytes: number | string | null;
    signed_at_ts: number | string | null;
    signed_at_backfilled: boolean | null;
    next_attempt_at: string | null;
    delivered_at: string | null; created_at: string;
    payload: Record<string, unknown>;
    url: string; branch_id: number | null; secret: string;
  }> }).rows;
  if (rows.length === 0) return { ok: false, reason: "not_found" };
  const r = rows[0]!;
  // Pull the most recent per-attempt audit row. Its captured request
  // headers are the literal bytes we sent, so the drawer renders
  // them verbatim — even when the request body itself was capped /
  // unreplayable. Header display and replayability are independent.
  const attRes = await db.execute(sql`
    SELECT id, attempt_number, attempted_at,
           request_headers, request_body, request_body_too_large,
           signed_at_ts, response_code, response_headers,
           dropped_response_headers, response_body, error
    FROM webhook_delivery_attempts
    WHERE delivery_id = ${deliveryId}
    ORDER BY attempted_at DESC, id DESC
    LIMIT 1
  `);
  const attRows = (attRes as unknown as { rows: Array<{
    id: number; attempt_number: number; attempted_at: string;
    request_headers: Record<string, string> | null;
    request_body: string | null; request_body_too_large: boolean | null;
    signed_at_ts: number | string | null;
    response_code: number | null;
    response_headers: Record<string, string> | null;
    dropped_response_headers: string[] | null;
    response_body: string | null; error: string | null;
  }> }).rows;
  let latestAttempt: DeliveryAttemptRow | null = null;
  if (attRows.length > 0) {
    const a = attRows[0]!;
    const aTsRaw = a.signed_at_ts == null ? null : Number(a.signed_at_ts);
    latestAttempt = {
      id: Number(a.id),
      attempt_number: Number(a.attempt_number),
      attempted_at: a.attempted_at,
      request_headers: a.request_headers ?? {},
      request_body: a.request_body ?? null,
      request_body_too_large: a.request_body_too_large === true,
      signed_at_ts: aTsRaw != null && Number.isFinite(aTsRaw) ? aTsRaw : null,
      response_code: a.response_code,
      response_headers: a.response_headers ?? null,
      dropped_response_headers: a.dropped_response_headers ?? null,
      response_body: a.response_body ?? null,
      error: a.error ?? null,
    };
  }
  // Headers come from the latest attempt whenever one exists — even
  // for capped / network-failure attempts. Body comes from the
  // attempt when it was small enough to persist; otherwise we fall
  // back to the deliveries row's stored body, then to a fresh
  // synthesised sample if neither is available.
  const storedBody = typeof r.request_body === "string" && r.request_body.length > 0 ? r.request_body : null;
  const storedTsRaw = r.signed_at_ts == null ? null : Number(r.signed_at_ts);
  const storedTs = storedTsRaw != null && Number.isFinite(storedTsRaw) ? storedTsRaw : null;
  let requestHeaders: Record<string, string>;
  let body: string;
  let signedAtTsOut: number | null;
  let replayable: boolean;
  const attemptHasHeaders = latestAttempt !== null && Object.keys(latestAttempt.request_headers).length > 0;
  const attemptHasBody =
    latestAttempt !== null &&
    typeof latestAttempt.request_body === "string" &&
    latestAttempt.request_body.length > 0 &&
    latestAttempt.signed_at_ts !== null;
  // The "backfilled" flag is meaningful only when we end up serving
  // the deliveries-row's stored timestamp; the per-attempt audit row
  // is always natively recorded by the flusher, so attempts win the
  // backfilled flag back to false.
  const rowSignedAtBackfilled = r.signed_at_backfilled === true;
  let signedAtTsBackfilled = false;
  if (attemptHasBody) {
    requestHeaders = latestAttempt!.request_headers;
    body = latestAttempt!.request_body!;
    signedAtTsOut = latestAttempt!.signed_at_ts;
    replayable = true;
  } else if (storedBody !== null && storedTs !== null) {
    body = storedBody;
    signedAtTsOut = storedTs;
    if (attemptHasHeaders) {
      requestHeaders = latestAttempt!.request_headers;
    } else {
      const ts = String(storedTs);
      const sig = signPayload(r.secret, body, ts);
      const checksum = createHash("sha256").update(body).digest("hex");
      requestHeaders = {
        "content-type": "application/json",
        "x-hims-signature": sig,
        "x-hims-event-type": r.event_type,
        "x-hims-event-id": r.event_id,
        "x-hims-checksum-sha256": checksum,
        "user-agent": "HIMS-Webhooks/1.0",
      };
    }
    replayable = true;
    // We're serving the deliveries-row's stored ts; propagate the
    // backfilled bit so the drawer can flag the signature as
    // reconstructed-not-original.
    signedAtTsBackfilled = rowSignedAtBackfilled;
  } else {
    body = JSON.stringify({
      id: r.event_id, type: r.event_type, created: new Date().toISOString(),
      data: r.payload,
    });
    signedAtTsOut = null;
    if (attemptHasHeaders) {
      requestHeaders = latestAttempt!.request_headers;
    } else {
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = signPayload(r.secret, body, ts);
      const checksum = createHash("sha256").update(body).digest("hex");
      requestHeaders = {
        "content-type": "application/json",
        "x-hims-signature": sig,
        "x-hims-event-type": r.event_type,
        "x-hims-event-id": r.event_id,
        "x-hims-checksum-sha256": checksum,
      "user-agent": "HIMS-Webhooks/1.0",
      };
    }
    replayable = false;
  }
  // Strip the secret before returning — admins should never see the
  // signing secret in this surface (it has its own reveal flow).
  const { secret: _omit, ...safeRow } = r;
  const tooLarge = r.request_body_too_large === true;
  // Coerce request_body_bytes — pg can hand back BIGINT as either a
  // JS number or a numeric string depending on the driver path. Null
  // for legacy rows written before the column existed; the drawer
  // handles that by hiding the size suffix.
  const reqBytesRaw = r.request_body_bytes == null ? null : Number(r.request_body_bytes);
  const requestBodyBytesOut =
    reqBytesRaw != null && Number.isFinite(reqBytesRaw) && reqBytesRaw >= 0
      ? reqBytesRaw
      : null;
  return {
    ok: true,
    row: {
      ...safeRow,
      signed_at_ts: signedAtTsOut,
      request_body_too_large: tooLarge,
      request_body_bytes: requestBodyBytesOut,
      signed_at_backfilled: rowSignedAtBackfilled,
    },
    requestHeaders,
    requestBody: body,
    replayable,
    requestBodyTooLarge: tooLarge,
    requestBodyBytes: requestBodyBytesOut,
    signedAtTs: signedAtTsOut,
    signedAtTsBackfilled,
    latestAttempt,
  };
}

/**
 * List the audit trail for a single delivery — every manual_retry and
 * manual_replay event recorded against it, in chronological order
 * (oldest first). RBAC mirrors getDelivery: the parent subscription
 * must belong to `orgId`, and when `branchScope` is provided the
 * subscription's branch_id must be in the caller's list.
 *
 * Returns `null` when the delivery is out of scope (treat as 404) so
 * the caller distinguishes "no rows" from "not allowed".
 */
export interface DeliveryAuditRow {
  id: number;
  action: string;
  previous_status: string | null;
  previous_attempts: number | null;
  actor_user_id: number | null;
  actor_name: string | null;
  actor_email: string | null;
  response_code: number | null;
  error: string | null;
  created_at: string;
}

export async function listDeliveryAudit(
  orgId: number, deliveryId: number, branchScope?: number[] | null,
): Promise<DeliveryAuditRow[] | null> {
  await bootstrapWebhooks();
  if (!Number.isInteger(deliveryId) || deliveryId <= 0) return null;
  // Re-use the existing scope check on the parent delivery — keeps
  // the RBAC story identical to GET /deliveries/:id and avoids
  // re-implementing the branch_id filter here.
  const detail = await getDelivery(orgId, deliveryId, branchScope);
  if (!detail.ok) return null;
  const r = await db.execute(sql`
    SELECT a.id, a.action, a.previous_status, a.previous_attempts,
           a.actor_user_id,
           COALESCE(u.full_name, u.username) AS actor_name,
           u.email AS actor_email,
           a.response_code, a.error, a.created_at
    FROM webhook_delivery_audit a
    LEFT JOIN auth_users u ON u.id = a.actor_user_id
    WHERE a.delivery_id = ${deliveryId}
      AND a.org_id = ${orgId}
      AND a.action IN ('manual_retry', 'manual_replay')
    ORDER BY a.created_at ASC, a.id ASC
  `);
  return (r as unknown as { rows: DeliveryAuditRow[] }).rows;
}

/**
 * List every recorded attempt for a single delivery, newest first.
 * Each row is the exact request headers + body sent on that try and
 * the response (code, headers, body) or error captured for it —
 * pulled verbatim from `webhook_delivery_attempts` so admins see the
 * full retry timeline of what the partner actually received, not a
 * value synthesised at view time. RBAC mirrors getDelivery: the
 * parent subscription must belong to `orgId`, and when `branchScope`
 * is provided (branch-scoped admin) the subscription's branch_id must
 * be in the caller's list.
 *
 * Returns `null` when the delivery is out of scope (treat as 404) so
 * the caller distinguishes "no rows" (`[]`, e.g. a legacy delivery
 * that pre-dates the per-attempt audit table) from "not allowed".
 */
export async function listDeliveryAttempts(
  orgId: number, deliveryId: number, branchScope?: number[] | null,
): Promise<DeliveryAttemptRow[] | null> {
  await bootstrapWebhooks();
  if (!Number.isInteger(deliveryId) || deliveryId <= 0) return null;
  // Re-use the parent-row scope check so this endpoint's RBAC matches
  // GET /deliveries/:id and out-of-scope probes get the same 404.
  const detail = await getDelivery(orgId, deliveryId, branchScope);
  if (!detail.ok) return null;
  const r = await db.execute(sql`
    SELECT id, attempt_number, attempted_at,
           request_headers, request_body, request_body_too_large,
           signed_at_ts, response_code, response_headers,
           dropped_response_headers, response_body, error
    FROM webhook_delivery_attempts
    WHERE delivery_id = ${deliveryId}
    ORDER BY attempted_at DESC, id DESC
  `);
  const rows = (r as unknown as { rows: Array<{
    id: number; attempt_number: number; attempted_at: string;
    request_headers: Record<string, string> | null;
    request_body: string | null; request_body_too_large: boolean | null;
    signed_at_ts: number | string | null;
    response_code: number | null;
    response_headers: Record<string, string> | null;
    dropped_response_headers: string[] | null;
    response_body: string | null; error: string | null;
  }> }).rows;
  return rows.map((a) => {
    const aTsRaw = a.signed_at_ts == null ? null : Number(a.signed_at_ts);
    return {
      id: Number(a.id),
      attempt_number: Number(a.attempt_number),
      attempted_at: a.attempted_at,
      request_headers: a.request_headers ?? {},
      request_body: a.request_body ?? null,
      request_body_too_large: a.request_body_too_large === true,
      signed_at_ts: aTsRaw != null && Number.isFinite(aTsRaw) ? aTsRaw : null,
      response_code: a.response_code,
      response_headers: a.response_headers ?? null,
      dropped_response_headers: a.dropped_response_headers ?? null,
      response_body: a.response_body ?? null,
      error: a.error ?? null,
    };
  });
}

/**
 * List the per-edit audit trail for a single subscription, newest
 * first. RBAC mirrors getSubscription; returns `null` when the
 * subscription is out of scope so callers can distinguish "no rows
 * yet" (`[]`) from "not allowed" (`null` → 404).
 */
export interface SubscriptionAuditRow {
  id: number;
  action: string;
  previous_url: string | null;
  new_url: string | null;
  previous_event_types: string[] | null;
  new_event_types: string[] | null;
  previous_active: boolean | null;
  new_active: boolean | null;
  actor_user_id: number | null;
  actor_name: string | null;
  created_at: string;
}

// Hard ceiling on a single subscription-audit page. The History
// dialog pages through edits with "Load older" so it never asks for
// more than this at once, and the CSV export caps at
// SUBSCRIPTION_AUDIT_CSV_MAX_ROWS below. Keeps any single query from
// materialising an unbounded result set on a noisy webhook that has
// racked up thousands of edits.
export const SUBSCRIPTION_AUDIT_MAX_PAGE = 200;
// Default page size when the caller doesn't specify a limit. Mirrors
// the shared-view audit panel's HISTORY_PAGE_SIZE so the two history
// surfaces page identically.
export const SUBSCRIPTION_AUDIT_DEFAULT_PAGE = 50;
// Upper bound on a CSV export. The export honours the same actor/date
// filters as the on-screen list, but we still cap the row count so a
// "download everything" click on a chatty webhook can't stream an
// unbounded file. Comfortably larger than any realistic compliance
// window an admin would actually review by eye.
export const SUBSCRIPTION_AUDIT_CSV_MAX_ROWS = 10_000;

/**
 * Optional filters + cursor pagination for {@link listSubscriptionAudit}.
 *   - `actorUserId` narrows to edits made by one user.
 *   - `afterCreatedAt` / `beforeCreatedAt` bound the window (inclusive)
 *     against the row's `created_at`.
 *   - `beforeId` is the "load older" cursor: only rows with a smaller
 *     id than this are returned. Ids are BIGSERIAL and monotonic with
 *     creation order, so `id <` is a stable cursor that matches the
 *     `created_at DESC, id DESC` ordering.
 *   - `limit` caps the page (clamped to SUBSCRIPTION_AUDIT_MAX_PAGE).
 */
export interface ListSubscriptionAuditOptions {
  actorUserId?: number | null;
  afterCreatedAt?: Date | null;
  beforeCreatedAt?: Date | null;
  beforeId?: number | null;
  limit?: number | null;
}

export async function listSubscriptionAudit(
  orgId: number,
  subscriptionId: number,
  branchScope?: number[] | null,
  options?: ListSubscriptionAuditOptions,
): Promise<SubscriptionAuditRow[] | null> {
  await bootstrapWebhooks();
  if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) return null;
  // Reuse the parent-row scope check so this endpoint's RBAC matches
  // GET /webhooks/:id and out-of-scope probes get the same 404.
  const sub = await getSubscription(orgId, subscriptionId, branchScope);
  if (!sub) return null;

  const actorUserId = options?.actorUserId;
  const actorClause =
    actorUserId != null && Number.isInteger(actorUserId)
      ? sql`AND a.actor_user_id = ${actorUserId}`
      : sql``;
  const afterClause = options?.afterCreatedAt
    ? sql`AND a.created_at >= ${options.afterCreatedAt.toISOString()}`
    : sql``;
  const beforeClause = options?.beforeCreatedAt
    ? sql`AND a.created_at <= ${options.beforeCreatedAt.toISOString()}`
    : sql``;
  const beforeId = options?.beforeId;
  const cursorClause =
    beforeId != null && Number.isInteger(beforeId) && beforeId > 0
      ? sql`AND a.id < ${beforeId}`
      : sql``;

  const rawLimit = options?.limit;
  const limit =
    rawLimit != null && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), SUBSCRIPTION_AUDIT_MAX_PAGE)
      : SUBSCRIPTION_AUDIT_DEFAULT_PAGE;

  const r = await db.execute(sql`
    SELECT a.id, a.action,
           a.previous_url, a.new_url,
           a.previous_event_types, a.new_event_types,
           a.previous_active, a.new_active,
           a.actor_user_id,
           COALESCE(u.full_name, u.username) AS actor_name,
           a.created_at
    FROM webhook_subscription_audit a
    LEFT JOIN auth_users u ON u.id = a.actor_user_id
    WHERE a.subscription_id = ${subscriptionId}
      AND a.org_id = ${orgId}
      ${actorClause}
      ${afterClause}
      ${beforeClause}
      ${cursorClause}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT ${limit}
  `);
  return (r as unknown as { rows: SubscriptionAuditRow[] }).rows;
}

/**
 * Distinct actors who have ever edited a single subscription, used to
 * populate the actor dropdown in the History dialog's filter bar.
 * RBAC mirrors {@link listSubscriptionAudit} — returns null (→ 404)
 * when the subscription is out of the caller's scope. System edits
 * (null actor_user_id) are excluded since there's nothing to filter
 * by; the dialog offers an explicit "All actors" reset instead.
 */
export interface SubscriptionAuditActor {
  actor_user_id: number;
  actor_name: string | null;
}

export async function listSubscriptionAuditActors(
  orgId: number,
  subscriptionId: number,
  branchScope?: number[] | null,
): Promise<SubscriptionAuditActor[] | null> {
  await bootstrapWebhooks();
  if (!Number.isInteger(subscriptionId) || subscriptionId <= 0) return null;
  const sub = await getSubscription(orgId, subscriptionId, branchScope);
  if (!sub) return null;
  const r = await db.execute(sql`
    SELECT DISTINCT a.actor_user_id,
           COALESCE(u.full_name, u.username) AS actor_name
    FROM webhook_subscription_audit a
    LEFT JOIN auth_users u ON u.id = a.actor_user_id
    WHERE a.subscription_id = ${subscriptionId}
      AND a.org_id = ${orgId}
      AND a.actor_user_id IS NOT NULL
    ORDER BY actor_name ASC NULLS LAST, a.actor_user_id ASC
  `);
  return (r as unknown as { rows: SubscriptionAuditActor[] }).rows;
}

/**
 * Replay a past delivery byte-for-byte against its original URL using
 * the exact stored body and a freshly-recomputed (but deterministic)
 * x-hims-signature derived from the stored `signed_at_ts`. Does NOT
 * mutate the original delivery row — this is a one-shot manual send,
 * not a re-queue. Use `retryDelivery` when you want the row to enter
 * the normal retry pipeline instead.
 *
 * RBAC mirrors getDelivery / retryDelivery: the delivery's
 * subscription must belong to `orgId`, and when `branchScope` is
 * provided (branch-scoped admin) the subscription's branch_id must
 * be in the caller's branch list.
 *
 * Records a `manual_replay` row in `webhook_delivery_audit` capturing
 * who triggered it.
 */
export async function replayDelivery(
  orgId: number, deliveryId: number,
  branchScope?: number[] | null,
  actorUserId?: number | null,
): Promise<
  | { ok: true; status: number; responseBody: string | null }
  | { ok: false; reason: "not_found" | "not_replayable" | "send_failed"; error?: string }
> {
  await bootstrapWebhooks();
  if (!Number.isInteger(deliveryId) || deliveryId <= 0) {
    return { ok: false, reason: "not_found" };
  }
  const detail = await getDelivery(orgId, deliveryId, branchScope);
  if (!detail.ok) return { ok: false, reason: "not_found" };
  const subscriptionId = Number(detail.row.subscription_id);
  const branchId = detail.row.branch_id == null ? null : Number(detail.row.branch_id);
  const previousStatus = String(detail.row.status ?? "");
  const previousAttempts = Number(detail.row.attempts ?? 0);

  // Single audit-write helper used by every replay outcome — partner
  // success, partner failure, and local refusals (body not stored /
  // too large, URL missing, or egress validator rejection). Every
  // call to replayDelivery must leave a row in webhook_delivery_audit
  // so a teammate looking at the delivery drawer later can see that
  // *someone* tried to replay it, even when we never spoke to the
  // partner. Task #240 documents the contract; task #254 added the
  // URL-missing / egress-blocked branches; task #835 added the
  // unreplayable-body branch below.
  const writeAudit = (responseCode: number | null, error: string | null) =>
    db.execute(sql`
      INSERT INTO webhook_delivery_audit
        (org_id, branch_id, delivery_id, subscription_id, action,
         previous_status, previous_attempts, actor_user_id,
         response_code, error)
      VALUES (${orgId}, ${branchId}, ${deliveryId}, ${subscriptionId},
              'manual_replay', ${previousStatus},
              ${previousAttempts}, ${actorUserId ?? null},
              ${responseCode}, ${error})
    `);

  if (!detail.replayable) {
    // The stored request body is missing or was too large to persist,
    // so we can't reproduce the original signed payload byte-for-byte.
    // Record the refusal before returning so the delivery drawer's
    // history shows who tried, instead of going silent.
    const error = detail.requestBodyTooLarge
      ? "request body too large to replay"
      : "request body not stored";
    await writeAudit(null, error);
    return { ok: false, reason: "not_replayable" };
  }

  const url = String(detail.row.url ?? "");
  if (!url) {
    // Subscription URL was cleared after the original send — surface
    // the refusal in the audit log so admins see who tried.
    await writeAudit(null, "missing url");
    return { ok: false, reason: "not_replayable" };
  }
  // Re-validate egress at replay time — the destination URL on the
  // subscription might have been edited since the original attempt,
  // and we don't want a replay to bypass the SSRF guard. Audit the
  // refusal before returning so the delivery drawer's history shows
  // the blocked attempt instead of going silent.
  const egress = validateEgressUrl(url);
  if (!egress.ok) {
    const error = `invalid url: ${egress.reason}`;
    await writeAudit(null, error);
    return { ok: false, reason: "send_failed", error };
  }
  let status = 0;
  let responseBody: string | null = null;
  let errorStr: string | null = null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10_000);
    const resp = await fetch(url, {
      method: "POST",
      headers: detail.requestHeaders,
      body: detail.requestBody,
      signal: ctrl.signal,
    });
    clearTimeout(t);
    status = resp.status;
    const text = await resp.text().catch(() => "");
    responseBody = capResponseBody(text);
  } catch (e) {
    errorStr = (e as Error).message.slice(0, 200);
  }
  // Audit the replay regardless of outcome so admins have a record.
  // Persist the partner's HTTP status (or NULL if the request never
  // completed) and the local error string when the send failed —
  // this is what the delivery drawer surfaces in its audit history.
  const auditStatus = errorStr === null && status > 0 ? status : null;
  await writeAudit(auditStatus, errorStr);
  if (errorStr !== null) {
    return { ok: false, reason: "send_failed", error: errorStr };
  }
  return { ok: true, status, responseBody };
}

/**
 * Re-queue a terminal-failed (or operator-cancelled) delivery for a
 * fresh attempt cycle. Honours RBAC: the delivery's subscription must
 * belong to `orgId`, and when `branchScope` is provided (branch-scoped
 * admin) the subscription's branch_id must be one of the caller's
 * branches — org-wide (NULL) subscriptions are intentionally NOT
 * retryable by branch admins.
 *
 * Only deliveries in 'failed' or 'cancelled' state are retryable:
 *   - 'delivered'           — already succeeded, would double-fire the partner
 *   - 'pending' / 'retry'   — already on the queue, the flusher will pick it up
 *   - 'sending'             — actively in flight on another worker
 * For any of those the caller gets `not_retryable` (HTTP 409).
 *
 * Resets attempts back to 0, status to 'pending', clears last_error
 * and next_attempt_at to NOW() so the next flush picks it up with a
 * full fresh budget of 8 attempts. Records an audit row capturing
 * who triggered the retry and what state the delivery was in.
 */
export async function retryDelivery(
  orgId: number, deliveryId: number,
  branchScope?: number[] | null,
  actorUserId?: number | null,
): Promise<{ ok: boolean; reason?: "not_found" | "not_retryable"; row?: unknown }> {
  await bootstrapWebhooks();
  if (!Number.isInteger(deliveryId) || deliveryId <= 0) {
    return { ok: false, reason: "not_found" };
  }
  const branchClause = branchScope === undefined || branchScope === null
    ? sql``
    : branchScope.length === 0
      ? sql`AND FALSE`
      : sql`AND s.branch_id = ANY(${`{${branchScope
          .map(Number).filter(n => Number.isInteger(n) && n > 0).join(",")}}`}::int[])`;
  const found = await db.execute(sql`
    SELECT d.id, d.status, d.attempts, d.subscription_id, s.branch_id
    FROM webhook_deliveries d
    JOIN webhook_subscriptions s ON s.id = d.subscription_id
    WHERE d.id = ${deliveryId} AND s.org_id = ${orgId}
    ${branchClause}
  `);
  const rows = (found as unknown as { rows: {
    id: number; status: string; attempts: number;
    subscription_id: number; branch_id: number | null;
  }[] }).rows;
  if (rows.length === 0) return { ok: false, reason: "not_found" };
  const prior = rows[0]!;
  if (prior.status !== "failed" && prior.status !== "cancelled") {
    return { ok: false, reason: "not_retryable" };
  }
  // Atomically gate the reset on the row still being failed/cancelled
  // — guards against a concurrent admin or the flusher having already
  // moved it. RETURNING tells us if the update actually fired.
  const updated = await db.execute(sql`
    UPDATE webhook_deliveries
    SET status = 'pending', attempts = 0, next_attempt_at = NOW(),
        last_error = NULL, response_code = NULL, delivered_at = NULL
    WHERE id = ${deliveryId} AND status IN ('failed','cancelled')
    RETURNING id
  `);
  if (((updated as unknown as { rows: unknown[] }).rows.length) === 0) {
    return { ok: false, reason: "not_retryable" };
  }
  // Audit who triggered the retry and from what terminal state.
  await db.execute(sql`
    INSERT INTO webhook_delivery_audit
      (org_id, branch_id, delivery_id, subscription_id, action,
       previous_status, previous_attempts, actor_user_id)
    VALUES (${orgId}, ${prior.branch_id}, ${deliveryId}, ${prior.subscription_id},
            'manual_retry', ${prior.status}, ${prior.attempts}, ${actorUserId ?? null})
  `);
  // Kick the flusher in the background so the partner sees the retry
  // promptly without blocking the HTTP response.
  void flushPending().catch((e) => console.error("[Webhooks] retry flush error:", e));
  const after = await db.execute(sql`
    SELECT d.id, d.subscription_id, d.event_id, d.event_type, d.status,
           d.attempts, d.response_code, d.last_error,
           d.next_attempt_at, d.delivered_at, d.created_at,
           s.url, s.branch_id
    FROM webhook_deliveries d
    JOIN webhook_subscriptions s ON s.id = d.subscription_id
    WHERE d.id = ${deliveryId}
  `);
  const row = (after as unknown as { rows: unknown[] }).rows[0];
  return { ok: true, row };
}

/**
 * Bulk-requeue deliveries for retry. Accepts EITHER an explicit list of
 * delivery ids OR the same filter set used by the GET deliveries endpoint
 * (status / eventType / url / branchId). RBAC is enforced exactly as for
 * the single-row retry: branch-scoped admins may only touch deliveries
 * whose subscription is pinned to one of their branches; org/super
 * admins can touch any delivery in their org. Already-delivered or
 * currently-sending rows are silently skipped (filtered out by the
 * UPDATE's WHERE clause).
 *
 * When `dryRun` is true the function returns the count of rows that
 * would be requeued without modifying anything — used by the API layer
 * to drive the >25-row confirmation prompt.
 */
export async function retryDeliveriesBulk(opts: {
  orgId: number;
  branchScope?: number[] | null;
  ids?: number[] | null;
  filters?: {
    status?: string;
    eventType?: string;
    url?: string;
    branchId?: string;
  } | null;
  dryRun?: boolean;
}): Promise<{ matched: number; requeued: number; ids: number[] }> {
  await bootstrapWebhooks();
  const { orgId, branchScope, ids, filters, dryRun } = opts;

  // RBAC branch scope (mirrors retryDelivery / GET deliveries)
  const branchScopeClause = branchScope === undefined || branchScope === null
    ? sql``
    : branchScope.length === 0
      ? sql`AND FALSE`
      : sql`AND s.branch_id = ANY(${`{${branchScope
          .map(Number).filter(n => Number.isInteger(n) && n > 0).join(",")}}`}::int[])`;

  // Path A: explicit id list. Validate, dedupe, cap at 1000 to keep
  // single requests bounded.
  let idClause = sql``;
  let usingIds = false;
  if (Array.isArray(ids) && ids.length > 0) {
    const cleaned = Array.from(new Set(
      ids.map(Number).filter(n => Number.isInteger(n) && n > 0)
    )).slice(0, 1000);
    if (cleaned.length === 0) return { matched: 0, requeued: 0, ids: [] };
    idClause = sql`AND d.id = ANY(${`{${cleaned.join(",")}}`}::bigint[])`;
    usingIds = true;
  }

  // Path B: filter set (only when not using ids)
  let statusClause = sql``;
  let eventClause = sql``;
  let urlClause = sql``;
  let branchFilterClause = sql``;
  if (!usingIds && filters) {
    const statusRaw = (filters.status ?? "").trim().toLowerCase();
    if (["delivered", "failed", "pending"].includes(statusRaw)) {
      statusClause = sql`AND d.status = ${statusRaw}`;
    }
    const eventQ = (filters.eventType ?? "").trim();
    if (eventQ) eventClause = sql`AND d.event_type ILIKE ${"%" + eventQ + "%"}`;
    const urlQ = (filters.url ?? "").trim();
    if (urlQ) urlClause = sql`AND s.url ILIKE ${"%" + urlQ + "%"}`;
    const branchRaw = (filters.branchId ?? "").trim();
    if (branchRaw === "__all__") {
      branchFilterClause = sql`AND s.branch_id IS NULL`;
    } else if (branchRaw !== "") {
      const n = Number(branchRaw);
      if (Number.isInteger(n) && n > 0) {
        branchFilterClause = sql`AND s.branch_id = ${n}`;
      }
    }
  }

  // Always restrict to retryable statuses so we never disturb
  // already-delivered or in-flight rows.
  const retryableClause = sql`AND d.status IN ('failed','pending','retry','cancelled')`;

  if (dryRun) {
    const c = await db.execute(sql`
      SELECT COUNT(*)::int AS total
      FROM webhook_deliveries d
      JOIN webhook_subscriptions s ON s.id = d.subscription_id
      WHERE s.org_id = ${orgId}
      ${branchScopeClause}
      ${idClause}
      ${statusClause}
      ${eventClause}
      ${urlClause}
      ${branchFilterClause}
      ${retryableClause}
    `);
    const total = Number(((c as unknown as { rows: { total: number }[] }).rows[0]?.total) ?? 0);
    return { matched: total, requeued: 0, ids: [] };
  }

  const updated = await db.execute(sql`
    WITH targets AS (
      SELECT d.id
      FROM webhook_deliveries d
      JOIN webhook_subscriptions s ON s.id = d.subscription_id
      WHERE s.org_id = ${orgId}
      ${branchScopeClause}
      ${idClause}
      ${statusClause}
      ${eventClause}
      ${urlClause}
      ${branchFilterClause}
      ${retryableClause}
    )
    UPDATE webhook_deliveries d
    SET status = 'pending', next_attempt_at = NOW(), last_error = NULL
    FROM targets
    WHERE d.id = targets.id
    RETURNING d.id
  `);
  const updatedIds = (updated as unknown as { rows: { id: number }[] }).rows.map(r => Number(r.id));

  if (updatedIds.length > 0) {
    void flushPending().catch((e) => console.error("[Webhooks] bulk-retry flush error:", e));
  }
  return { matched: updatedIds.length, requeued: updatedIds.length, ids: updatedIds };
}

let flushTimer: NodeJS.Timeout | null = null;
export function startWebhookFlusher(intervalMs = 15_000): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    void flushPending().catch((e) => console.error("[Webhooks] periodic flush error:", e));
  }, intervalMs);
  if (typeof flushTimer.unref === "function") flushTimer.unref();
  console.log(`[Webhooks] periodic flusher armed (every ${intervalMs}ms)`);
}

// ─── Delivery body retention ──────────────────────────────────────────
// The flusher captures up to 8 KB of partner response body and an
// allow-list of response headers on every delivery attempt. That's
// invaluable for triaging recent failures, but for orgs subscribed
// to high-volume events those rows add up fast. Older deliveries
// rarely need their bodies — the row metadata (status /
// response_code / last_error / timestamps) is enough for audit.
// So on a schedule we NULL out the heavy response columns for any
// delivery older than the configured retention window. The row
// itself (and `request_body`) is preserved.
//
// Tunables (env):
//   WEBHOOK_DELIVERY_BODY_RETENTION_DAYS      — default 30
//   WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS   — default 3_600_000 (1h)
//   WEBHOOK_DELIVERY_BODY_PURGE_BATCH         — default 5000
//
// We cap the per-tick batch so a backlog can never lock the table
// for too long; the scheduler will simply chip away at it over
// successive ticks.
export const DEFAULT_WEBHOOK_DELIVERY_BODY_RETENTION_DAYS = 30;
export const DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS = 60 * 60 * 1000;
export const DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_BATCH = 5000;
// Task #255 — safe bounds the admin UI editor enforces and the
// resolver clamps to. The lower bound keeps a misclick from setting
// the cap to 0/1 and silently halting the purger; the upper bound
// matches the existing env-var hard ceiling so an in-DB override
// can never raise the cap above what an env-var operator could.
export const MIN_DELIVERY_BODY_PURGE_BATCH = 100;
export const MAX_DELIVERY_BODY_PURGE_BATCH = 50_000;

function readRetentionDays(): number {
  const raw = process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_WEBHOOK_DELIVERY_BODY_RETENTION_DAYS;
  return Math.floor(n);
}

// Task #889 — env reader that distinguishes "unset/invalid" (null)
// from a real value so the retention-days setting GET can surface the
// override → env → default fallback chain to the editor. The legacy
// readRetentionDays() above keeps returning the compiled default for
// the startup-log path that just wants a concrete number.
function readRetentionDaysEnv(): number | null {
  const raw = process.env["WEBHOOK_DELIVERY_BODY_RETENTION_DAYS"];
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

// Task #889 — safe bounds the admin UI editor enforces and the
// resolver clamps to. Lower bound of 1 day keeps a misclick from
// setting the window to 0 (which the env reader treats as invalid and
// would silently fall back to the default); upper bound of 365 days
// caps the retained tail at a year so an override can't accidentally
// disable purging by parking the window absurdly far out.
export const MIN_RETENTION_DAYS_OVERRIDE = 1;
export const MAX_RETENTION_DAYS_OVERRIDE = 365;

function readPurgeBatchEnv(): number | null {
  const raw = process.env["WEBHOOK_DELIVERY_BODY_PURGE_BATCH"];
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(Math.floor(n), MAX_DELIVERY_BODY_PURGE_BATCH);
}

// Task #255 — admin-editable override for the per-tick batch cap.
// We read the singleton settings row directly each call but cache the
// result for a short window so the hot purger path doesn't hammer the
// DB. The cache TTL is intentionally short (30s) so an admin tweak
// from the Webhooks page takes effect well within a single tick of
// the default 1h purge interval without restarting the API.
const PURGE_BATCH_CACHE_TTL_MS = 30_000;
let purgeBatchOverrideCache: { value: number | null; loadedAt: number } | null = null;

/**
 * Test-only: clear the cached override so a unit test can flip the
 * stored value and observe the next read pick it up immediately. The
 * production path relies on the 30s TTL above.
 */
export function _resetDeliveryBodyPurgeBatchCacheForTests(): void {
  purgeBatchOverrideCache = null;
}

async function readDeliveryBodyPurgeBatchOverride(): Promise<number | null> {
  const now = Date.now();
  if (
    purgeBatchOverrideCache !== null
    && now - purgeBatchOverrideCache.loadedAt < PURGE_BATCH_CACHE_TTL_MS
  ) {
    return purgeBatchOverrideCache.value;
  }
  try {
    const r = await db.execute(sql`
      SELECT delivery_body_batch_override
        FROM webhook_purge_settings
        WHERE id = 1
    `);
    const row = (r as unknown as {
      rows: { delivery_body_batch_override: number | string | null }[];
    }).rows[0];
    const raw = row?.delivery_body_batch_override;
    let value: number | null = null;
    if (raw !== null && raw !== undefined) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) {
        // Defensive clamp: even though the PUT validates, a hand-edited
        // row could fall outside [MIN, MAX]. Keep the cap honest.
        value = Math.min(
          Math.max(Math.floor(n), MIN_DELIVERY_BODY_PURGE_BATCH),
          MAX_DELIVERY_BODY_PURGE_BATCH,
        );
      }
    }
    purgeBatchOverrideCache = { value, loadedAt: now };
    return value;
  } catch (e) {
    // Best-effort: if the lookup fails (table not yet bootstrapped on
    // a fresh deployment, transient connection blip) we fall back to
    // the env var / compiled default rather than crashing the purger.
    console.error("[Webhooks] failed to read purge batch override:", e);
    return null;
  }
}

/**
 * Resolve the effective per-tick batch cap the purger should use on
 * its next run. Precedence: admin override (if set) → env var → the
 * compiled-in default. Surfaced to the admin Webhooks page as
 * `batchCap` on the trend chart, so the reference line and "near
 * cap" highlight stay in sync with whatever the purger is actually
 * using.
 */
export async function resolveDeliveryBodyPurgeBatch(): Promise<number> {
  const override = await readDeliveryBodyPurgeBatchOverride();
  if (override !== null) return override;
  return readPurgeBatchEnv() ?? DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_BATCH;
}

export interface DeliveryBodyPurgeBatchSetting {
  /** The cap the purger will use on its next tick. */
  effective: number;
  /** Admin override stored in the DB, or null when unset. */
  override: number | null;
  /** Resolved env var value (after clamping), or null when unset/invalid. */
  envValue: number | null;
  /** Compiled-in default (used when neither override nor env are set). */
  defaultValue: number;
  /** Min/max bounds the editor and resolver enforce. */
  min: number;
  max: number;
  /** When the override was last written (ISO), or null if never. */
  updatedAt: string | null;
  /** Auth user id of the last admin to write the override, or null. */
  updatedBy: number | null;
  /** Display name of the last admin to write the override, or null. */
  updatedByName: string | null;
}

export async function getDeliveryBodyPurgeBatchSetting(): Promise<DeliveryBodyPurgeBatchSetting> {
  await bootstrapWebhooks();
  // The live override value lives on the singleton, but "who last
  // changed it and when" must come from the per-change audit trail —
  // the singleton's updated_at/updated_by are SHARED with the
  // bytes-warn override path (setBytesHeldWarnOverride writes the same
  // row), so reading attribution off the singleton would mis-report a
  // bytes-warn edit as the last batch-cap change. We instead source
  // it from the latest webhook_purge_settings_audit row scoped to the
  // batch-cap key, which only moves when the cap itself changes.
  const r = await db.execute(sql`
    SELECT s.delivery_body_batch_override,
           a.created_at AS updated_at,
           a.actor_user_id AS updated_by,
           COALESCE(u.full_name, u.username) AS updated_by_name
      FROM webhook_purge_settings s
      LEFT JOIN LATERAL (
        SELECT created_at, actor_user_id
          FROM webhook_purge_settings_audit
          WHERE setting_key = 'delivery_body_batch_override'
          ORDER BY created_at DESC, id DESC
          LIMIT 1
      ) a ON TRUE
      LEFT JOIN auth_users u ON u.id = a.actor_user_id
      WHERE s.id = 1
  `);
  const row = (r as unknown as {
    rows: {
      delivery_body_batch_override: number | string | null;
      updated_at: string | Date | null;
      updated_by: number | string | null;
      updated_by_name: string | null;
    }[];
  }).rows[0];
  let override: number | null = null;
  if (row?.delivery_body_batch_override != null) {
    const n = Number(row.delivery_body_batch_override);
    if (Number.isFinite(n) && n > 0) {
      override = Math.min(
        Math.max(Math.floor(n), MIN_DELIVERY_BODY_PURGE_BATCH),
        MAX_DELIVERY_BODY_PURGE_BATCH,
      );
    }
  }
  const envValue = readPurgeBatchEnv();
  const effective = override ?? envValue ?? DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_BATCH;
  let updatedAt: string | null = null;
  if (row?.updated_at) {
    updatedAt = row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : new Date(row.updated_at).toISOString();
  }
  const updatedBy = row?.updated_by != null && Number.isFinite(Number(row.updated_by))
    ? Number(row.updated_by)
    : null;
  // updatedAt/updatedBy/updatedByName now come from the batch-cap
  // audit row (see the query above), so they already reflect the last
  // change to THIS setting — no need to gate on the override being set.
  // (The editor still only renders the attribution line when an
  // override is present, but the data here is accurate either way.)
  const updatedByName = row?.updated_by_name?.trim() || null;
  return {
    effective,
    override,
    envValue,
    defaultValue: DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_BATCH,
    min: MIN_DELIVERY_BODY_PURGE_BATCH,
    max: MAX_DELIVERY_BODY_PURGE_BATCH,
    updatedAt,
    updatedBy,
    updatedByName,
  };
}

export class InvalidPurgeBatchOverrideError extends Error {
  readonly code = "invalid_purge_batch_override" as const;
  constructor(message: string) {
    super(message);
    this.name = "InvalidPurgeBatchOverrideError";
  }
}

/**
 * Update (or clear, when `override` is null) the admin-editable
 * per-tick batch cap. Validates the requested value against the
 * declared [MIN, MAX] window so a bad PUT can't park the purger at
 * 0 or accidentally raise the cap into the millions. Bumps the cache
 * TTL so the next purger tick picks up the new value immediately
 * instead of waiting up to 30 s.
 */
export async function setDeliveryBodyPurgeBatchOverride(opts: {
  override: number | null;
  actorUserId?: number | null;
}): Promise<DeliveryBodyPurgeBatchSetting> {
  await bootstrapWebhooks();
  let nextOverride: number | null = null;
  if (opts.override !== null && opts.override !== undefined) {
    const n = Number(opts.override);
    if (!Number.isFinite(n) || !Number.isInteger(n)) {
      throw new InvalidPurgeBatchOverrideError(
        "override must be an integer or null",
      );
    }
    if (n < MIN_DELIVERY_BODY_PURGE_BATCH || n > MAX_DELIVERY_BODY_PURGE_BATCH) {
      throw new InvalidPurgeBatchOverrideError(
        `override must be between ${MIN_DELIVERY_BODY_PURGE_BATCH} and ${MAX_DELIVERY_BODY_PURGE_BATCH}`,
      );
    }
    nextOverride = n;
  }
  const actor = opts.actorUserId != null && Number.isFinite(Number(opts.actorUserId))
    ? Number(opts.actorUserId)
    : null;
  // Read the value we're about to overwrite so the audit row records
  // both sides of the change (and so we can skip a no-op write).
  const prevRes = await db.execute(sql`
    SELECT delivery_body_batch_override
      FROM webhook_purge_settings
      WHERE id = 1
  `);
  const prevRaw = (prevRes as unknown as {
    rows: { delivery_body_batch_override: number | string | null }[];
  }).rows[0]?.delivery_body_batch_override;
  const previousOverride = prevRaw != null && Number.isFinite(Number(prevRaw))
    ? Number(prevRaw)
    : null;
  await db.execute(sql`
    INSERT INTO webhook_purge_settings (id, delivery_body_batch_override, updated_at, updated_by)
    VALUES (1, ${nextOverride}, NOW(), ${actor})
    ON CONFLICT (id) DO UPDATE
      SET delivery_body_batch_override = EXCLUDED.delivery_body_batch_override,
          updated_at = EXCLUDED.updated_at,
          updated_by = EXCLUDED.updated_by
  `);
  // Append an audit row when the cap actually changed (mirrors the
  // webhook_subscription_audit trail) so "who last changed the cap and
  // when" survives a later edit overwriting the singleton's updated_by.
  if (previousOverride !== nextOverride) {
    await db.execute(sql`
      INSERT INTO webhook_purge_settings_audit
        (setting_key, previous_value, new_value, actor_user_id)
      VALUES ('delivery_body_batch_override', ${previousOverride}, ${nextOverride}, ${actor})
    `);
  }
  // Invalidate the cache so the next purger tick (and the GET that
  // probably follows the PUT) immediately sees the new value.
  purgeBatchOverrideCache = null;
  return await getDeliveryBodyPurgeBatchSetting();
}

// Soft warning threshold (in bytes) for the un-purged response body +
// header storage held by the webhook_deliveries table. When the actual
// bytesHeld figure crosses this value the admin retention card lights
// up with a warning badge + suggested next step (lower
// WEBHOOK_DELIVERY_BODY_RETENTION_DAYS), and a global admin alert is
// raised so it shows up in the alert digest. 0 / unset disables the
// feature entirely. Hard ceiling at ~1 PB so a misconfigured env can't
// silently overflow Number arithmetic later.
//
// Task #270 — the resolver is now `resolveBytesHeldWarnThreshold()`
// (async) which prefers an admin override stored in
// webhook_purge_settings, falling back to this env reader and finally
// to 0 (feature disabled). The env reader is exported as
// readBytesHeldWarnThresholdEnv so the GET endpoint can surface the
// fallback chain to the editor.
export function readBytesHeldWarnThresholdEnv(): number {
  const raw = process.env["WEBHOOK_DELIVERY_BODY_BYTES_WARN"];
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), Number.MAX_SAFE_INTEGER);
}

// Bounds for the admin-editable override. Lower bound matches the
// smallest sensible warning (~1 KB — anything smaller fires
// constantly on a healthy system); upper bound at 1 PB caps the
// arithmetic so a malformed PATCH can't overflow Number math.
export const MIN_BODY_BYTES_WARN_OVERRIDE = 1024;
export const MAX_BODY_BYTES_WARN_OVERRIDE = 1_000_000_000_000_000; // 1 PB

// Mirrors the purge-batch override cache pattern — short TTL so
// admin tweaks take effect well within the next purge tick without
// hammering the DB on the hot reconcile path. 30s aligns with the
// purge-batch cache so both knobs respond on the same cadence.
//
// Multi-replica note: the cache is per-process. The replica that
// served the PATCH gets the new value on the very next call (the
// setter clears its own cache). Other replicas pick it up within
// the TTL — typically <= 30s. Acceptable for an alerting threshold
// that's evaluated once per purge tick (default 6h), but worth
// documenting for operators who expect globally-immediate effect.
const BYTES_WARN_OVERRIDE_CACHE_TTL_MS = 30_000;
let bytesWarnOverrideCache: { value: number | null; loadedAt: number } | null = null;

/**
 * Test-only: clear the cached override so a unit test can flip the
 * stored value and observe the next read pick it up immediately.
 */
export function _resetBytesHeldWarnOverrideCacheForTests(): void {
  bytesWarnOverrideCache = null;
}

async function readBytesHeldWarnOverride(): Promise<number | null> {
  const now = Date.now();
  if (
    bytesWarnOverrideCache !== null
    && now - bytesWarnOverrideCache.loadedAt < BYTES_WARN_OVERRIDE_CACHE_TTL_MS
  ) {
    return bytesWarnOverrideCache.value;
  }
  try {
    const r = await db.execute(sql`
      SELECT body_bytes_warn_override
        FROM webhook_purge_settings
        WHERE id = 1
    `);
    const row = (r as unknown as {
      rows: { body_bytes_warn_override: number | string | null }[];
    }).rows[0];
    const raw = row?.body_bytes_warn_override;
    let value: number | null = null;
    if (raw !== null && raw !== undefined) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) {
        // Defensive clamp matches the PATCH validator. A hand-edited
        // row could fall outside the declared window — keep the
        // resolver honest so the alerting path can never see a 0 or
        // a value larger than the declared upper bound.
        value = Math.min(
          Math.max(Math.floor(n), MIN_BODY_BYTES_WARN_OVERRIDE),
          MAX_BODY_BYTES_WARN_OVERRIDE,
        );
      }
    }
    bytesWarnOverrideCache = { value, loadedAt: now };
    return value;
  } catch (e) {
    // Best-effort: a fresh deployment that hasn't yet bootstrapped
    // the table, or a transient DB blip, must not break the alert
    // path. Fall back to the env var.
    console.error("[Webhooks] failed to read bytes-warn override:", e);
    return null;
  }
}

/**
 * Resolve the effective soft-warning threshold (in bytes) the
 * reconcile path and the retention-stats payload should use.
 * Precedence: admin override (if set) → env var → 0 (feature off).
 */
export async function resolveBytesHeldWarnThreshold(): Promise<number> {
  const override = await readBytesHeldWarnOverride();
  if (override !== null) return override;
  return readBytesHeldWarnThresholdEnv();
}

export interface BytesHeldWarnThresholdSetting {
  /** The threshold (in bytes) the alerting/UI path will use. 0 when disabled. */
  effective: number;
  /** Admin override stored in the DB, or null when unset. */
  override: number | null;
  /** Resolved env var value (after clamping), or 0 when unset/invalid. */
  envValue: number;
  /** Min/max bounds the editor and resolver enforce on overrides. */
  min: number;
  max: number;
  /** When the override was last written (ISO), or null if never. */
  updatedAt: string | null;
  /** Auth user id of the last admin to write the override, or null. */
  updatedBy: number | null;
  /** Display name of the last admin to write the override, or null. */
  updatedByName: string | null;
}

export async function getBytesHeldWarnThresholdSetting(): Promise<BytesHeldWarnThresholdSetting> {
  await bootstrapWebhooks();
  // "Who last changed the bytes-warn knob and when" must come from the
  // per-change audit trail — the singleton's updated_at/updated_by are
  // SHARED with the purge-batch override path (setDeliveryBodyPurgeBatchOverride
  // writes the same row), so reading attribution off the singleton would
  // mis-report a batch-cap edit as the last bytes-warn change. We source
  // it from the latest webhook_purge_settings_audit row scoped to the
  // bytes-warn key, which only moves when this threshold itself changes,
  // and resolve the actor's display name (COALESCE full_name → username)
  // so the editor needs no second round-trip.
  const r = await db.execute(sql`
    SELECT s.body_bytes_warn_override,
           a.created_at AS updated_at,
           a.actor_user_id AS updated_by,
           COALESCE(u.full_name, u.username) AS updated_by_name
      FROM webhook_purge_settings s
      LEFT JOIN LATERAL (
        SELECT created_at, actor_user_id
          FROM webhook_purge_settings_audit
          WHERE setting_key = 'body_bytes_warn_override'
          ORDER BY created_at DESC, id DESC
          LIMIT 1
      ) a ON TRUE
      LEFT JOIN auth_users u ON u.id = a.actor_user_id
      WHERE s.id = 1
  `);
  const row = (r as unknown as {
    rows: {
      body_bytes_warn_override: number | string | null;
      updated_at: string | Date | null;
      updated_by: number | string | null;
      updated_by_name: string | null;
    }[];
  }).rows[0];
  let override: number | null = null;
  if (row?.body_bytes_warn_override != null) {
    const n = Number(row.body_bytes_warn_override);
    if (Number.isFinite(n) && n > 0) {
      override = Math.min(
        Math.max(Math.floor(n), MIN_BODY_BYTES_WARN_OVERRIDE),
        MAX_BODY_BYTES_WARN_OVERRIDE,
      );
    }
  }
  const envValue = readBytesHeldWarnThresholdEnv();
  // Effective is the override first, then env var, then 0 (disabled).
  // updated_at/updated_by/updated_by_name are sourced from the latest
  // bytes-warn-keyed audit row above (not the shared singleton), so they
  // reflect the last change to THIS threshold specifically — they stay
  // null until this knob is first overridden.
  const effective = override ?? envValue;
  let updatedAt: string | null = null;
  if (row?.updated_at) {
    updatedAt = row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : new Date(row.updated_at).toISOString();
  }
  const updatedBy = row?.updated_by != null && Number.isFinite(Number(row.updated_by))
    ? Number(row.updated_by)
    : null;
  const updatedByName = row?.updated_by_name?.trim() || null;
  return {
    effective,
    override,
    envValue,
    min: MIN_BODY_BYTES_WARN_OVERRIDE,
    max: MAX_BODY_BYTES_WARN_OVERRIDE,
    updatedAt,
    updatedBy,
    updatedByName,
  };
}

export class InvalidBytesHeldWarnOverrideError extends Error {
  readonly code = "invalid_bytes_held_warn_override" as const;
  constructor(message: string) {
    super(message);
    this.name = "InvalidBytesHeldWarnOverrideError";
  }
}

/**
 * Update (or clear, when `override` is null) the admin-editable
 * soft-warning threshold (in bytes) for un-purged response body +
 * header storage. Validates the requested value against the declared
 * [MIN, MAX] window so a bad PATCH can't park the warning at 0 (which
 * would silently disable the feature) or set it to an absurd value
 * that overflows arithmetic. Bumps the cache TTL so the next
 * reconcile tick (and the GET that probably follows the PATCH) picks
 * up the new value immediately instead of waiting up to 30 s.
 */
export async function setBytesHeldWarnOverride(opts: {
  override: number | null;
  actorUserId?: number | null;
}): Promise<BytesHeldWarnThresholdSetting> {
  await bootstrapWebhooks();
  let nextOverride: number | null = null;
  if (opts.override !== null && opts.override !== undefined) {
    const n = Number(opts.override);
    if (!Number.isFinite(n) || !Number.isInteger(n)) {
      throw new InvalidBytesHeldWarnOverrideError(
        "override must be an integer (bytes) or null",
      );
    }
    if (n < MIN_BODY_BYTES_WARN_OVERRIDE || n > MAX_BODY_BYTES_WARN_OVERRIDE) {
      throw new InvalidBytesHeldWarnOverrideError(
        `override must be between ${MIN_BODY_BYTES_WARN_OVERRIDE} and ${MAX_BODY_BYTES_WARN_OVERRIDE} bytes`,
      );
    }
    nextOverride = n;
  }
  const actor = opts.actorUserId != null && Number.isFinite(Number(opts.actorUserId))
    ? Number(opts.actorUserId)
    : null;
  // Read the value we're about to overwrite so the audit row records
  // both sides of the change (and so we can skip a no-op write).
  const prevRes = await db.execute(sql`
    SELECT body_bytes_warn_override
      FROM webhook_purge_settings
      WHERE id = 1
  `);
  const prevRaw = (prevRes as unknown as {
    rows: { body_bytes_warn_override: number | string | null }[];
  }).rows[0]?.body_bytes_warn_override;
  const previousOverride = prevRaw != null && Number.isFinite(Number(prevRaw))
    ? Number(prevRaw)
    : null;
  // INSERT … ON CONFLICT keeps this idempotent and lets the singleton
  // row be created on first PATCH if bootstrap was racing. We still
  // touch updated_at/updated_by so the singleton has a coarse "row last
  // touched" marker, but per-knob attribution is sourced from the
  // audit trail below (the getter reads it), not these shared columns.
  await db.execute(sql`
    INSERT INTO webhook_purge_settings (id, body_bytes_warn_override, updated_at, updated_by)
    VALUES (1, ${nextOverride}, NOW(), ${actor})
    ON CONFLICT (id) DO UPDATE
      SET body_bytes_warn_override = EXCLUDED.body_bytes_warn_override,
          updated_at = EXCLUDED.updated_at,
          updated_by = EXCLUDED.updated_by
  `);
  // Append an audit row when the threshold actually changed (mirrors
  // the purge-batch path) so "who last changed the bytes-warn knob and
  // when" is accurate per-field and survives a later batch-cap edit
  // overwriting the singleton's shared updated_by/updated_at.
  if (previousOverride !== nextOverride) {
    await db.execute(sql`
      INSERT INTO webhook_purge_settings_audit
        (setting_key, previous_value, new_value, actor_user_id)
      VALUES ('body_bytes_warn_override', ${previousOverride}, ${nextOverride}, ${actor})
    `);
  }
  bytesWarnOverrideCache = null;
  return await getBytesHeldWarnThresholdSetting();
}

// Task #889 — admin-editable override for the delivery-body retention
// window (in days). Mirrors the bytes-warn override (Task #270): the
// resolver prefers an admin override stored on the singleton
// webhook_purge_settings row, falling back to the
// WEBHOOK_DELIVERY_BODY_RETENTION_DAYS env var and finally the
// compiled-in 30-day default. A short cache keeps the hot purger path
// from hammering the DB while still letting an admin tweak take effect
// within ~30s (well inside the default 1h purge interval) with no
// redeploy.
const RETENTION_DAYS_OVERRIDE_CACHE_TTL_MS = 30_000;
let retentionDaysOverrideCache: { value: number | null; loadedAt: number } | null = null;

/**
 * Test-only: clear the cached override so a unit test can flip the
 * stored value and observe the next read pick it up immediately. The
 * production path relies on the 30s TTL above.
 */
export function _resetRetentionDaysOverrideCacheForTests(): void {
  retentionDaysOverrideCache = null;
}

async function readRetentionDaysOverride(): Promise<number | null> {
  const now = Date.now();
  if (
    retentionDaysOverrideCache !== null
    && now - retentionDaysOverrideCache.loadedAt < RETENTION_DAYS_OVERRIDE_CACHE_TTL_MS
  ) {
    return retentionDaysOverrideCache.value;
  }
  try {
    const r = await db.execute(sql`
      SELECT retention_days_override
        FROM webhook_purge_settings
        WHERE id = 1
    `);
    const row = (r as unknown as {
      rows: { retention_days_override: number | string | null }[];
    }).rows[0];
    const raw = row?.retention_days_override;
    let value: number | null = null;
    if (raw !== null && raw !== undefined) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) {
        // Defensive clamp: even though the PATCH validates, a
        // hand-edited row could fall outside [MIN, MAX]. Keep the
        // resolved window honest.
        value = Math.min(
          Math.max(Math.floor(n), MIN_RETENTION_DAYS_OVERRIDE),
          MAX_RETENTION_DAYS_OVERRIDE,
        );
      }
    }
    retentionDaysOverrideCache = { value, loadedAt: now };
    return value;
  } catch (e) {
    // Best-effort: if the lookup fails (table not yet bootstrapped on
    // a fresh deployment, transient connection blip) we fall back to
    // the env var / compiled default rather than crashing the purger.
    console.error("[Webhooks] failed to read retention-days override:", e);
    return null;
  }
}

/**
 * Resolve the effective retention window (in days) the purger and the
 * retention-stats payload should use. Precedence: admin override (if
 * set) → env var → the compiled-in 30-day default.
 */
export async function resolveRetentionDays(): Promise<number> {
  const override = await readRetentionDaysOverride();
  if (override !== null) return override;
  return readRetentionDaysEnv() ?? DEFAULT_WEBHOOK_DELIVERY_BODY_RETENTION_DAYS;
}

export interface RetentionDaysSetting {
  /** The window (in days) the purger will use on its next tick. */
  effective: number;
  /** Admin override stored in the DB, or null when unset. */
  override: number | null;
  /** Resolved env var value, or null when unset/invalid. */
  envValue: number | null;
  /** Compiled-in default (used when neither override nor env are set). */
  defaultValue: number;
  /** Min/max bounds the editor and resolver enforce on overrides. */
  min: number;
  max: number;
  /** When the override was last written (ISO), or null if never. */
  updatedAt: string | null;
  /** Auth user id of the last admin to write the override, or null. */
  updatedBy: number | null;
}

export async function getRetentionDaysSetting(): Promise<RetentionDaysSetting> {
  await bootstrapWebhooks();
  const r = await db.execute(sql`
    SELECT retention_days_override, updated_at, updated_by
      FROM webhook_purge_settings
      WHERE id = 1
  `);
  const row = (r as unknown as {
    rows: {
      retention_days_override: number | string | null;
      updated_at: string | Date | null;
      updated_by: number | string | null;
    }[];
  }).rows[0];
  let override: number | null = null;
  if (row?.retention_days_override != null) {
    const n = Number(row.retention_days_override);
    if (Number.isFinite(n) && n > 0) {
      override = Math.min(
        Math.max(Math.floor(n), MIN_RETENTION_DAYS_OVERRIDE),
        MAX_RETENTION_DAYS_OVERRIDE,
      );
    }
  }
  const envValue = readRetentionDaysEnv();
  // Note: the updated_at/updated_by columns are shared with the
  // purge-batch and bytes-warn overrides on the same singleton row —
  // they reflect whichever knob was written most recently, not
  // specifically this override. The editor surfaces them as a "last
  // touched" hint rather than "last touched THIS field"; good enough
  // for an audit breadcrumb without adding per-field timestamps.
  const effective = override
    ?? envValue
    ?? DEFAULT_WEBHOOK_DELIVERY_BODY_RETENTION_DAYS;
  let updatedAt: string | null = null;
  if (row?.updated_at) {
    updatedAt = row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : new Date(row.updated_at).toISOString();
  }
  const updatedBy = row?.updated_by != null && Number.isFinite(Number(row.updated_by))
    ? Number(row.updated_by)
    : null;
  return {
    effective,
    override,
    envValue,
    defaultValue: DEFAULT_WEBHOOK_DELIVERY_BODY_RETENTION_DAYS,
    min: MIN_RETENTION_DAYS_OVERRIDE,
    max: MAX_RETENTION_DAYS_OVERRIDE,
    updatedAt,
    updatedBy,
  };
}

export class InvalidRetentionDaysOverrideError extends Error {
  readonly code = "invalid_retention_days_override" as const;
  constructor(message: string) {
    super(message);
    this.name = "InvalidRetentionDaysOverrideError";
  }
}

/**
 * Update (or clear, when `override` is null) the admin-editable
 * delivery-body retention window (in days). Validates the requested
 * value against the declared [MIN, MAX] window so a bad PATCH can't
 * park the purger at 0 days (which would immediately purge everything)
 * or push the window absurdly far out. Bumps the cache so the next
 * purger tick (and the GET that probably follows the PATCH) picks up
 * the new value immediately instead of waiting up to 30 s.
 */
export async function setRetentionDaysOverride(opts: {
  override: number | null;
  actorUserId?: number | null;
}): Promise<RetentionDaysSetting> {
  await bootstrapWebhooks();
  let nextOverride: number | null = null;
  if (opts.override !== null && opts.override !== undefined) {
    const n = Number(opts.override);
    if (!Number.isFinite(n) || !Number.isInteger(n)) {
      throw new InvalidRetentionDaysOverrideError(
        "override must be an integer (days) or null",
      );
    }
    if (n < MIN_RETENTION_DAYS_OVERRIDE || n > MAX_RETENTION_DAYS_OVERRIDE) {
      throw new InvalidRetentionDaysOverrideError(
        `override must be between ${MIN_RETENTION_DAYS_OVERRIDE} and ${MAX_RETENTION_DAYS_OVERRIDE} days`,
      );
    }
    nextOverride = n;
  }
  const actor = opts.actorUserId != null && Number.isFinite(Number(opts.actorUserId))
    ? Number(opts.actorUserId)
    : null;
  // INSERT … ON CONFLICT keeps this idempotent and lets the singleton
  // row be created on first PATCH if bootstrap was racing. We touch
  // updated_at/updated_by even when only this column changed so the
  // editor's "last touched" hint reflects the most recent admin action
  // on the row (consistent with the bytes-warn / batch-cap paths).
  await db.execute(sql`
    INSERT INTO webhook_purge_settings (id, retention_days_override, updated_at, updated_by)
    VALUES (1, ${nextOverride}, NOW(), ${actor})
    ON CONFLICT (id) DO UPDATE
      SET retention_days_override = EXCLUDED.retention_days_override,
          updated_at = EXCLUDED.updated_at,
          updated_by = EXCLUDED.updated_by
  `);
  retentionDaysOverrideCache = null;
  return await getRetentionDaysSetting();
}

const BYTES_HELD_ALERT_CODE = "webhooks.delivery_body_bytes_over_threshold";

/**
 * Compare the global, server-wide bytesHeld figure (un-purged response
 * bodies + headers across every org) against the configured warning
 * threshold and raise/resolve a global admin alert accordingly.
 *
 * Called from the purger at the end of each tick so the alert state
 * follows reality without an admin having to load the page. Errors are
 * swallowed: alerting is best-effort and must never break the purge.
 */
async function reconcileBytesHeldAlert(): Promise<void> {
  // Task #270 — prefer the admin-editable override stored in
  // webhook_purge_settings, then fall back to the env var. Async so
  // a fresh PATCH takes effect on the next tick (within the 30s
  // cache TTL) without needing a redeploy.
  const threshold = await resolveBytesHeldWarnThreshold();
  if (threshold <= 0) {
    // Threshold was disabled (env unset or 0). Make sure any previously
    // raised alert is resolved so the digest doesn't keep showing a
    // stale row after an operator turns the warning off.
    try {
      await resolveAdminAlert(BYTES_HELD_ALERT_CODE);
    } catch (e) {
      console.error("[Webhooks] failed to resolve disabled bytes-held alert:", e);
    }
    return;
  }
  try {
    const r = await db.execute(sql`
      SELECT
        COALESCE(SUM(octet_length(response_body)), 0)::bigint AS bytes_body_held,
        COALESCE(SUM(octet_length(response_headers::text)), 0)::bigint AS bytes_headers_held
      FROM webhook_deliveries
    `);
    const row = (r as unknown as { rows: {
      bytes_body_held: string | number;
      bytes_headers_held: string | number;
    }[] }).rows[0];
    const bytesHeld =
      Number(row?.bytes_body_held ?? 0) + Number(row?.bytes_headers_held ?? 0);
    // Task #889: resolve through the admin override → env → default
    // chain so the alert's "currently Nd" hint reflects an admin
    // override, not just the env var.
    const retentionDays = await resolveRetentionDays();
    if (bytesHeld > threshold) {
      await upsertAdminAlert({
        code: BYTES_HELD_ALERT_CODE,
        title: `Webhook delivery bodies are holding ~${bytesHeld.toLocaleString()} bytes (threshold ${threshold.toLocaleString()}). Consider lowering WEBHOOK_DELIVERY_BODY_RETENTION_DAYS (currently ${retentionDays}d) to reclaim storage.`,
        severity: "warning",
        payload: {
          bytesHeld,
          threshold,
          retentionDays,
        },
      });
    } else {
      await resolveAdminAlert(BYTES_HELD_ALERT_CODE);
    }
  } catch (e) {
    console.error("[Webhooks] failed to reconcile bytes-held alert:", e);
  }
}

// The most recent purge tick (timestamp, rows cleared, and bytes
// reclaimed — both for the tick and a running cumulative total) is
// persisted in the singleton `webhook_purge_state` table so the admin
// UI keeps showing real values across API restarts and reports the
// same most-recent tick across multi-replica deployments. Previously
// these lived in module-level memory and reset to "Not yet run since
// startup" on every boot.

// How many recent purge ticks to keep in `webhook_purge_runs`.
// 200 ticks × default 6h interval ≈ 50 days of trend history; plenty
// for admins to eyeball patterns without bloating the table.
const PURGE_RUNS_HISTORY_CAP = 200;

/**
 * Null out `response_body` and `response_headers` for
 * `webhook_deliveries` rows older than `retentionDays`. The row
 * itself (status, attempts, response_code, last_error, timestamps,
 * request_body) is preserved for audit. Skips rows already cleared
 * so repeated runs are cheap. Returns the number of rows cleared
 * this tick.
 */
export async function purgeOldDeliveryBodies(opts: {
  retentionDays?: number;
  batch?: number;
} = {}): Promise<{
  cleared: number;
  retentionDays: number;
  bytesCleared: number;
  attemptsDeleted: number;
}> {
  await bootstrapWebhooks();
  // Task #889: prefer the admin-editable override stored in
  // webhook_purge_settings, fall back to the env var, then to the
  // compiled 30-day default. The resolver caches the override so this
  // is a cheap call on the hot tick path.
  const retentionDays = opts.retentionDays ?? await resolveRetentionDays();
  // Task #255: prefer the admin-editable override stored in
  // webhook_purge_settings, fall back to the env var, then to the
  // compiled default. The resolver caches the override so this is a
  // cheap call on the hot tick path.
  const batch = opts.batch ?? await resolveDeliveryBodyPurgeBatch();
  const startedAt = Date.now();
  let cleared = 0;
  let bytesCleared = 0;
  // Task #792 — count of per-attempt audit rows
  // (`webhook_delivery_attempts`) deleted this tick. That table grows
  // one row per delivery try, forever, so a chatty/retrying partner
  // accumulates gigabytes over time. We prune it in lockstep with the
  // parent delivery's retention window so the two stay in sync.
  let attemptsDeleted = 0;
  let success = true;
  let errorMsg: string | null = null;
  try {
    // Use a CTE + bigint cast so the LIMIT is enforceable in a single
    // statement — without this Postgres does not allow LIMIT on a bare
    // UPDATE. The "still has a body" predicate avoids re-clearing
    // already-purged rows on every tick.
    //
    // We also capture the pre-update octet_length() of the body and
    // headers in the CTE so the RETURNING clause can hand back the
    // bytes we're about to free — RETURNING after the UPDATE would only
    // see the new (NULL) values and report zero. Surfaced to admins so
    // they can see how much storage the purger is reclaiming.
    //
    // Task #792 — the body-NULL UPDATE and the attempt-row DELETE run
    // in a single transaction so the parent delivery and its per-try
    // audit rows are reclaimed atomically (the FK already cascades on a
    // full row delete, but the body purger only NULLs the heavy columns
    // and keeps the row, so the attempt rows would otherwise linger).
    const { rows, attempts } = await db.transaction(async (tx) => {
      const r = await tx.execute(sql`
        WITH victims AS (
          SELECT id,
                 COALESCE(octet_length(response_body), 0) AS body_bytes,
                 COALESCE(octet_length(response_headers::text), 0) AS headers_bytes
          FROM webhook_deliveries
          WHERE created_at < NOW() - (${retentionDays} || ' days')::interval
            AND (response_body IS NOT NULL OR response_headers IS NOT NULL)
          ORDER BY id ASC
          LIMIT ${batch}
        )
        UPDATE webhook_deliveries d
        SET response_body = NULL,
            response_headers = NULL
        FROM victims
        WHERE d.id = victims.id
        RETURNING d.id, victims.body_bytes, victims.headers_bytes
      `);
      // Delete attempt rows belonging to deliveries that are past the
      // retention window. Scoped by the parent delivery's age (not the
      // attempt's own timestamp) so the cleanup tracks the parent
      // delivery's retention exactly. Batched by the same per-tick cap
      // so a large backlog never locks the table for too long — the
      // scheduler chips away at it over successive ticks. Independent of
      // the body-NULL predicate above so attempt rows are still removed
      // for deliveries whose bodies were already purged on a prior tick.
      const ad = await tx.execute(sql`
        DELETE FROM webhook_delivery_attempts
         WHERE id IN (
           SELECT a.id
             FROM webhook_delivery_attempts a
             JOIN webhook_deliveries d ON d.id = a.delivery_id
            WHERE d.created_at < NOW() - (${retentionDays} || ' days')::interval
            ORDER BY a.id ASC
            LIMIT ${batch}
         )
      `);
      return {
        rows: (r as unknown as {
          rows: { id: number; body_bytes: string | number; headers_bytes: string | number }[];
        }).rows,
        attempts: Number(
          (ad as unknown as { rowCount?: number | null }).rowCount ?? 0,
        ),
      };
    });
    cleared = rows.length || 0;
    for (const row of rows) {
      bytesCleared += Number(row.body_bytes) || 0;
      bytesCleared += Number(row.headers_bytes) || 0;
    }
    attemptsDeleted = attempts;
    // Persist the tick so the admin UI (and any other replica) sees the
    // same "last ran" timestamp + rows-cleared + bytes-reclaimed figures
    // even after a restart. Singleton row keyed on id=1. The cumulative
    // byte counter is incremented atomically by adding this tick's
    // bytes onto whatever's already in the row.
    await db.execute(sql`
      INSERT INTO webhook_purge_state
        (id, last_purge_at, last_purge_cleared,
         last_purge_bytes_cleared, cumulative_bytes_reclaimed, updated_at)
      VALUES (1, NOW(), ${cleared}, ${bytesCleared}, ${bytesCleared}, NOW())
      ON CONFLICT (id) DO UPDATE
        SET last_purge_at              = EXCLUDED.last_purge_at,
            last_purge_cleared         = EXCLUDED.last_purge_cleared,
            last_purge_bytes_cleared   = EXCLUDED.last_purge_bytes_cleared,
            cumulative_bytes_reclaimed =
              webhook_purge_state.cumulative_bytes_reclaimed + EXCLUDED.last_purge_bytes_cleared,
            updated_at                 = EXCLUDED.updated_at
    `);
  } catch (e) {
    success = false;
    errorMsg = e instanceof Error ? e.message : String(e);
    if (errorMsg.length > 500) errorMsg = errorMsg.slice(0, 500) + "…";
  }
  const durationMs = Date.now() - startedAt;
  // Append to the rolling history table — including failed ticks —
  // so admins can chart trends (spike in rows cleared, runs hitting
  // the batch cap) and spot recurring stalls. We deliberately try
  // this even when the main purge failed so the stall shows up on
  // the retention card. Wrapped in its own try so a history insert
  // failure can't shadow a real purge error.
  try {
    await db.execute(sql`
      INSERT INTO webhook_purge_runs (ran_at, cleared, duration_ms, success, error)
      VALUES (NOW(), ${cleared}, ${durationMs}, ${success}, ${errorMsg})
    `);
    await db.execute(sql`
      DELETE FROM webhook_purge_runs
      WHERE id IN (
        SELECT id FROM webhook_purge_runs
        ORDER BY id DESC
        OFFSET ${PURGE_RUNS_HISTORY_CAP}
      )
    `);
  } catch (e) {
    console.error("[Webhooks] failed to record purge tick history:", e);
  }
  // Reconcile the bytes-held warning alert against the freshly-updated
  // table state. Best-effort; runs even on failed ticks so a stalling
  // purger that lets storage drift up still gets flagged.
  await reconcileBytesHeldAlert();
  // Task #513: in-app `tick_failed` alert that flips active on the
  // first failed tick and resolves on the next successful tick.
  // Wrapped in its own try so an alerting failure cannot shadow the
  // tick outcome (which is re-thrown below). Runs alongside the
  // threshold-gated `evaluatePurgerFailureAlert` below so admins see
  // the failure in the bell immediately AND on-call gets paged once
  // the streak is long enough to matter. Mirrors the same wiring in
  // `pruneOldSharedViewEvents` so coverage is symmetric across both
  // webhook purgers.
  try {
    await notifyPurgerTickOutcome({
      purgerKey: "delivery_body",
      success,
      error: errorMsg,
    });
  } catch (e) {
    console.error("[Webhooks] purger tick-outcome alert failed:", e);
  }
  // Task #500: out-of-band notification when this purger has been
  // failing repeatedly. Wrapped in its own try/catch so an alerting
  // hiccup can't shadow the underlying purge outcome (re-thrown
  // below). Mirrors the same hook in `pruneOldSharedViewEvents`.
  try {
    await evaluatePurgerFailureAlert({ purgerKey: "delivery_body" });
  } catch (e) {
    console.error("[Webhooks] purger failure-alert evaluation failed:", e);
  }
  if (!success) {
    throw new Error(errorMsg ?? "purge failed");
  }
  return { cleared, retentionDays, bytesCleared, attemptsDeleted };
}

/**
 * Streaming variant of `getDeliveryBodyPurgeHistory` for the admin
 * "Export CSV" download (Task #504). Pages through `webhook_purge_runs`
 * in batches keyed off the BIGSERIAL id so concurrent inserts during a
 * long export never duplicate or skip rows, and so the route handler
 * can write each batch to the response without buffering the whole
 * window in memory. Yields newest-first batches matching the optional
 * [fromIso, toIso) window so a "last 90d" CSV honours the admin's
 * picked range instead of the rolling 60-tick chart cap.
 *
 * `fromIso` / `toIso` are pre-validated ISO strings from the route
 * (or undefined to leave that side of the window open). The toIso
 * comparison is exclusive so back-to-back day pickers don't double-
 * count midnight ticks.
 *
 * Both columns we filter on (ran_at, id) are indexed; the `id < cursor`
 * pagination piggybacks on the primary key so each page is an O(log n)
 * lookup even at the configured PURGE_RUNS_HISTORY_CAP.
 */
export async function* streamDeliveryBodyPurgeHistory(opts: {
  fromIso?: string;
  toIso?: string;
  batchSize?: number;
}): AsyncGenerator<Array<{
  ranAt: string;
  cleared: number;
  durationMs: number;
  success: boolean;
  error: string | null;
}>> {
  await bootstrapWebhooks();
  const batchSize = Math.min(Math.max(Number(opts.batchSize) || 500, 1), 1000);
  const fromClause: SQL = opts.fromIso
    ? sql`AND ran_at >= ${opts.fromIso}::timestamptz`
    : sql``;
  const toClause: SQL = opts.toIso
    ? sql`AND ran_at < ${opts.toIso}::timestamptz`
    : sql``;
  let beforeId: string | null = null;
  // Defensive cap: even at the PURGE_RUNS_HISTORY_CAP (200) the table
  // can never contain more than a few hundred rows, but if a future
  // change raises the cap or a misbehaving cursor fails to advance we
  // don't want to spin forever and pin the API process. 1000 batches ×
  // 1000 rows = a million rows — orders of magnitude beyond the
  // realistic ceiling.
  const MAX_BATCHES = 1000;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const cursorClause: SQL = beforeId !== null
      ? sql`AND id < ${beforeId}::bigint`
      : sql``;
    const r = await db.execute(sql`
      SELECT id, ran_at, cleared, duration_ms, success, error
      FROM webhook_purge_runs
      WHERE 1=1
        ${fromClause}
        ${toClause}
        ${cursorClause}
      ORDER BY id DESC
      LIMIT ${batchSize}
    `);
    const rows = (r as unknown as {
      rows: Array<{
        id: number | string;
        ran_at: string | Date;
        cleared: number | string;
        duration_ms: number | string;
        success: boolean | null;
        error: string | null;
      }>;
    }).rows;
    if (rows.length === 0) break;
    yield rows.map((row) => ({
      ranAt: row.ran_at instanceof Date
        ? row.ran_at.toISOString()
        : new Date(row.ran_at).toISOString(),
      cleared: Number(row.cleared ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      success: row.success !== false,
      error: row.error ?? null,
    }));
    if (rows.length < batchSize) break;
    beforeId = String(rows[rows.length - 1]!.id);
    if (i === MAX_BATCHES - 1) {
      console.error(
        `[Webhooks] streamDeliveryBodyPurgeHistory hit MAX_BATCHES=${MAX_BATCHES} `
          + `(lastBeforeId=${beforeId}); export was truncated.`,
      );
    }
  }
}

/**
 * Count companion to `streamDeliveryBodyPurgeHistory` for the admin
 * "≈ N ticks" preview next to the CSV export confirm button (Task #510).
 * Returns the number of `webhook_purge_runs` rows matching the same
 * optional [fromIso, toIso) window the CSV export honours, alongside
 * the rolling table cap so the UI can render "≈ 200 ticks (table
 * capped)" when an admin picks "All". The table is hard-capped at
 * `PURGE_RUNS_HISTORY_CAP` rows by the prune trigger, so the count is
 * naturally bounded — we still return `cap` so the frontend doesn't
 * have to hard-code the value.
 */
export async function countDeliveryBodyPurgeHistory(opts: {
  fromIso?: string;
  toIso?: string;
}): Promise<{ count: number; cap: number }> {
  await bootstrapWebhooks();
  const fromClause: SQL = opts.fromIso
    ? sql`AND ran_at >= ${opts.fromIso}::timestamptz`
    : sql``;
  const toClause: SQL = opts.toIso
    ? sql`AND ran_at < ${opts.toIso}::timestamptz`
    : sql``;
  const r = await db.execute(sql`
    SELECT COUNT(*)::bigint AS n
    FROM webhook_purge_runs
    WHERE 1=1
      ${fromClause}
      ${toClause}
  `);
  const rows = (r as unknown as { rows: Array<{ n: number | string }> }).rows;
  const count = Number(rows[0]?.n ?? 0);
  return { count, cap: PURGE_RUNS_HISTORY_CAP };
}

/**
 * Recent purge ticks for the admin Webhooks UI. Ordered newest first.
 * Returns up to `limit` rows (clamped to [1, PURGE_RUNS_HISTORY_CAP]).
 * Not org-scoped — the purger itself is global (one process tick
 * affects every org's old delivery rows) so the history is global too.
 *
 * Each run carries a `status: "ok" | "error"` derived from the
 * underlying `success` column plus the captured `error` message.
 * Mirrors the shared-view-events purger payload shape (Task #501)
 * so the admin Webhooks page can consume both purgers' tick history
 * with the same chart code path — failed ticks render as red bars
 * with the error in the tooltip on both sub-cards.
 */
export async function getDeliveryBodyPurgeHistory(
  opts: { limit?: number } = {},
): Promise<{
  runs: Array<{
    ranAt: string;
    cleared: number;
    durationMs: number;
    // "ok" for a successful purge, "error" when the SQL/state-row
    // write threw. Treat unknown/null as "ok" so legacy rows recorded
    // before the success column was added (Task #428) don't render as
    // a sea of red. The accompanying `error` carries the truncated
    // message; null on successful ticks.
    status: "ok" | "error";
    error: string | null;
  }>;
  cap: number;
  batchCap: number;
}> {
  await bootstrapWebhooks();
  const lim = Math.min(
    Math.max(Number(opts.limit) || PURGE_RUNS_HISTORY_CAP, 1),
    PURGE_RUNS_HISTORY_CAP,
  );
  const r = await db.execute(sql`
    SELECT ran_at, cleared, duration_ms, success, error
    FROM webhook_purge_runs
    ORDER BY id DESC
    LIMIT ${lim}
  `);
  const rows = (r as unknown as {
    rows: Array<{
      ran_at: string | Date;
      cleared: number | string;
      duration_ms: number | string;
      success: boolean | null;
      error: string | null;
    }>;
  }).rows;
  return {
    cap: PURGE_RUNS_HISTORY_CAP,
    // Task #255: report the resolved cap (admin override → env → default)
    // so the trend chart's reference line and "near cap" highlight react
    // to whatever the purger is actually using on its next tick.
    batchCap: await resolveDeliveryBodyPurgeBatch(),
    runs: rows.map((row) => ({
      ranAt: row.ran_at instanceof Date
        ? row.ran_at.toISOString()
        : new Date(row.ran_at).toISOString(),
      cleared: Number(row.cleared ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      // Treat unknown/null as success so legacy rows recorded before
      // the success column was added don't render as a sea of red.
      status: row.success === false ? "error" : "ok",
      error: row.error ?? null,
    })),
  };
}

// Resolve the configured purger interval the same way
// `startWebhookDeliveryBodyPurger` does, so the stats endpoint can
// expose it for the admin UI's "ran X ago" / staleness warning.
//
// Task #651 — explicit `0` disarms the purger on this replica
// (matches the filter-rescue purger's semantics added in Task #632);
// anything else invalid (negative, fractional <1, NaN, non-numeric)
// falls back to the default so a typo can't silently disable the
// purger. Mirrors `readFilterRescuePurgeIntervalMs`.
export function readPurgeIntervalMs(): number {
  const raw = process.env["WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS"];
  if (raw === undefined || raw === "") return DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS;
  const envIv = Number(raw);
  if (!Number.isFinite(envIv)) return DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS;
  if (envIv === 0) return 0;
  if (envIv < 1) return DEFAULT_WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS;
  return Math.floor(envIv);
}

export function isDeliveryBodyPurgerDisarmed(): boolean {
  return readPurgeIntervalMs() === 0;
}

/**
 * Stats surface for the admin Webhooks UI: the configured retention
 * window, when the purger last ran (and how many rows it cleared
 * that tick), plus a snapshot of how many old deliveries currently
 * have purged bodies vs. the total count for the org. Org-scoped so
 * branch-admin tenants only see their own slice.
 *
 * `purgedCount` counts deliveries past the retention window whose
 * body+headers are already NULL — that's the closest proxy for
 * "rows the purger has reclaimed". (Newer-than-retention rows with
 * legitimately empty bodies are excluded so the number reflects
 * the policy, not partner behaviour.)
 *
 * `purgeIntervalMs` is the resolved tick interval so the admin UI can
 * render a relative "ran X ago" indicator and surface a warning when
 * the last tick is older than ~2× the interval — a strong signal the
 * purger has stalled or isn't armed on this replica.
 */
export async function getDeliveryBodyRetentionStats(orgId: number): Promise<{
  retentionDays: number;
  // Task #889: the admin-editable retention override, or null when
  // unset (the window then comes from the env var / 30-day default).
  // Surfaced so the retention card's inline editor can show the
  // current override vs the env/default fallback without a second
  // round-trip to the setting GET.
  retentionDaysOverride: number | null;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  lastPurgeBytesCleared: number;
  cumulativeBytesReclaimed: number;
  purgeIntervalMs: number;
  purgedCount: number;
  totalDeliveries: number;
  // Task #792 — total per-attempt audit rows
  // (`webhook_delivery_attempts`) currently held for this org's
  // deliveries. Surfaced alongside totalDeliveries so operators can
  // see the attempt-table growth the retention purger is keeping in
  // check, not just the parent delivery-row count.
  totalAttempts: number;
  bytesHeld: number;
  // Configured soft-warning threshold (in bytes) for un-purged body
  // storage. 0 means the operator hasn't set
  // WEBHOOK_DELIVERY_BODY_BYTES_WARN — the UI hides the warning UI in
  // that case.
  bytesHeldWarnThreshold: number;
  // Configured per-delivery outbound body cap (bytes). The flusher
  // skips persisting any envelope larger than this and flags the row
  // `request_body_too_large=true`. Surfaced here so the delivery
  // drawer can render "Body too large to replay (87 KB, cap 64 KB)"
  // without hard-coding the cap in the UI — operators can tune
  // WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES at runtime.
  requestBodyMaxBytes: number;
  stalls24h: number;
  recentTicks: Array<{
    ranAt: string;
    cleared: number;
    durationMs: number;
    // "ok" for a successful purge, "error" when the SQL/state-row
    // write threw. Mirrors the shared-view-events purger payload
    // shape (Task #501) so the sparkline/chart consume the same
    // status field on both purgers.
    status: "ok" | "error";
  }>;
  // How long this API process has been up (Task #366). The admin UI
  // gates the "purger hasn't run since startup" stall warning on this
  // rather than the browser's `performance.now()`, which resets on
  // every tab navigation and so used to silently swallow the warning
  // for any admin who opened the page right after a server restart.
  processUptimeMs: number;
  // Outcome of the most recent purge tick (Task #501, mirrors
  // shared-view events Task #428). Pulled from the rolling history
  // table, which records BOTH successful and failed ticks (the
  // singleton state row only advances on success so `lastPurgeAt`
  // alone can't distinguish a stalled purger from a freshly errored
  // one). When the latest tick errored, the admin UI escalates the
  // existing "purger may be stale" amber banner to a red error
  // banner and surfaces the captured error message so admins can act
  // without diving into server logs. Null when no ticks have been
  // recorded yet.
  lastTickStatus: "ok" | "error" | null;
  lastTickAt: string | null;
  lastTickError: string | null;
  // Task #651: true when WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS=0
  // disarms the purger on this replica. Mirrors the filter-rescue
  // retention payload (Task #632) so the admin UI can render the
  // same "purger disarmed on this replica" indicator on this sub-card.
  purgerDisarmed: boolean;
}> {
  await bootstrapWebhooks();
  // Task #889: resolve through the admin override → env → default
  // chain (async, cached) so the card reflects an override within the
  // resolver's 30s TTL. Also read the raw override separately so the
  // payload can show "override set vs falling back" in the editor.
  const retentionDays = await resolveRetentionDays();
  const retentionDaysOverride = await readRetentionDaysOverride();
  const purgeIntervalMs = readPurgeIntervalMs();
  const purgerDisarmed = isDeliveryBodyPurgerDisarmed();
  // bytesHeld is computed on demand: SUM(octet_length(response_body))
  // + SUM(octet_length(response_headers::text)) across the org's
  // un-purged delivery rows. Gives admins a concrete read on how
  // much storage the un-purged tail is currently sitting on so they
  // can decide whether to tighten the retention window.
  const r = await db.execute(sql`
    SELECT
      COUNT(*)::bigint AS total,
      COUNT(*) FILTER (
        WHERE d.created_at < NOW() - (${retentionDays} || ' days')::interval
          AND d.response_body IS NULL
          AND d.response_headers IS NULL
      )::bigint AS purged,
      COALESCE(SUM(octet_length(d.response_body)), 0)::bigint AS bytes_body_held,
      COALESCE(SUM(octet_length(d.response_headers::text)), 0)::bigint AS bytes_headers_held
    FROM webhook_deliveries d
    JOIN webhook_subscriptions s ON s.id = d.subscription_id
    WHERE s.org_id = ${orgId}
  `);
  const row = (r as unknown as { rows: {
    total: string | number;
    purged: string | number;
    bytes_body_held: string | number;
    bytes_headers_held: string | number;
  }[] }).rows[0];
  const bytesHeld =
    Number(row?.bytes_body_held ?? 0) + Number(row?.bytes_headers_held ?? 0);
  // Task #792 — count the per-attempt audit rows held for this org's
  // deliveries. Kept as a separate round-trip rather than joining into
  // the aggregation above so the COUNT/SUM over webhook_deliveries
  // isn't fanned out (multiplied) by the one-to-many attempt join.
  const ar = await db.execute(sql`
    SELECT COUNT(*)::bigint AS total
    FROM webhook_delivery_attempts a
    JOIN webhook_deliveries d ON d.id = a.delivery_id
    JOIN webhook_subscriptions s ON s.id = d.subscription_id
    WHERE s.org_id = ${orgId}
  `);
  const attemptRow = (ar as unknown as { rows: { total: string | number }[] }).rows[0];
  const totalAttempts = Number(attemptRow?.total ?? 0);
  // Read the most recent purge tick from the singleton state table
  // rather than process memory so the figure survives restarts and is
  // consistent across replicas. last_purge_bytes_cleared and
  // cumulative_bytes_reclaimed are persisted alongside the row counts.
  const stateRes = await db.execute(sql`
    SELECT last_purge_at, last_purge_cleared,
           last_purge_bytes_cleared, cumulative_bytes_reclaimed
    FROM webhook_purge_state
    WHERE id = 1
  `);
  const stateRow = (stateRes as unknown as {
    rows: {
      last_purge_at: string | Date | null;
      last_purge_cleared: number | string | null;
      last_purge_bytes_cleared: number | string | null;
      cumulative_bytes_reclaimed: number | string | null;
    }[];
  }).rows[0];
  let lastPurgeAt: string | null = null;
  if (stateRow?.last_purge_at) {
    lastPurgeAt = stateRow.last_purge_at instanceof Date
      ? stateRow.last_purge_at.toISOString()
      : new Date(stateRow.last_purge_at).toISOString();
  }
  const lastPurgeCleared = Number(stateRow?.last_purge_cleared ?? 0);
  const lastPurgeBytesCleared = Number(stateRow?.last_purge_bytes_cleared ?? 0);
  const cumulativeBytesReclaimed = Number(stateRow?.cumulative_bytes_reclaimed ?? 0);

  // Pull the recent tick history (last 50) so the retention card can
  // render a compact sparkline + "N stalls in last 24h" badge without
  // a second round-trip. A "stall" is either an errored tick or a gap
  // between successive ticks longer than 2× the configured interval —
  // both indicate the purger isn't keeping up. We also pull `error`
  // here so the most recent tick's captured error message can be
  // surfaced on the staleness banner (Task #501) without a second
  // round-trip.
  const histRes = await db.execute(sql`
    SELECT ran_at, cleared, duration_ms, success, error
    FROM webhook_purge_runs
    ORDER BY id DESC
    LIMIT 50
  `);
  const histRows = (histRes as unknown as {
    rows: Array<{
      ran_at: string | Date;
      cleared: number | string;
      duration_ms: number | string;
      success: boolean | null;
      error: string | null;
    }>;
  }).rows;
  const recentTicks = histRows.map((rr) => ({
    ranAt: rr.ran_at instanceof Date ? rr.ran_at.toISOString() : new Date(rr.ran_at).toISOString(),
    cleared: Number(rr.cleared ?? 0),
    durationMs: Number(rr.duration_ms ?? 0),
    // Treat unknown/null as success so legacy rows recorded before
    // the success column was added (Task #428) don't render as a
    // sea of red. Mirrors the shared-view-events purger payload
    // shape so the sparkline and chart consume the same status field.
    status: (rr.success === false ? "error" : "ok") as "ok" | "error",
  }));
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const stallGapThreshold = Math.max(purgeIntervalMs, 0) * 2;
  let stalls24h = 0;
  // Walk the (newest-first) tick list. Count any errored tick whose
  // ranAt falls inside the 24h window, plus any gap > 2× interval
  // between successive ticks where the newer tick is inside the
  // window. Gap detection means a stall shows up even when the
  // timer simply skipped firing.
  for (let i = 0; i < recentTicks.length; i++) {
    const t = recentTicks[i]!;
    const tMs = new Date(t.ranAt).getTime();
    if (tMs < cutoff) break;
    if (t.status === "error") stalls24h++;
    const next = recentTicks[i + 1];
    if (next && stallGapThreshold > 0) {
      const gap = tMs - new Date(next.ranAt).getTime();
      if (gap > stallGapThreshold) stalls24h++;
    }
  }

  // Task #501: pull the most recent tick's status + captured error so
  // the staleness banner can escalate to a red error tone when the
  // latest prune failed. The singleton `webhook_purge_state` row only
  // advances on a successful tick, so a freshly-errored tick would
  // otherwise look identical to a stalled one. histRows is already
  // ordered newest-first; reuse the head row instead of issuing
  // another round-trip. Mirrors the shared-view events implementation.
  let lastTickStatus: "ok" | "error" | null = null;
  let lastTickAt: string | null = null;
  let lastTickError: string | null = null;
  const lastTickRow = histRows[0];
  if (lastTickRow) {
    lastTickStatus = lastTickRow.success === false ? "error" : "ok";
    lastTickAt = lastTickRow.ran_at instanceof Date
      ? lastTickRow.ran_at.toISOString()
      : new Date(lastTickRow.ran_at).toISOString();
    lastTickError = lastTickRow.error ?? null;
  }

  return {
    retentionDays,
    retentionDaysOverride,
    lastPurgeAt,
    lastPurgeCleared,
    lastPurgeBytesCleared,
    cumulativeBytesReclaimed,
    purgeIntervalMs,
    purgedCount: Number(row?.purged ?? 0),
    totalDeliveries: Number(row?.total ?? 0),
    totalAttempts,
    bytesHeld,
    // Task #270: prefer the admin override (if set), else fall back
    // to the env reader. Async so the retention card immediately
    // re-evaluates the warning after a PATCH (within the 30s cache
    // TTL of the resolver) without a redeploy.
    bytesHeldWarnThreshold: await resolveBytesHeldWarnThreshold(),
    requestBodyMaxBytes: readRequestBodyMaxBytes(),
    stalls24h,
    recentTicks,
    // Task #366: expose process uptime so the UI can gate the
    // "no tick recorded" stall banner on the API replica's lifetime
    // rather than the browser tab's. process.uptime() is in seconds.
    processUptimeMs: Math.round(process.uptime() * 1000),
    lastTickStatus,
    lastTickAt,
    lastTickError,
    purgerDisarmed,
  };
}

// Task #271 — top N subscriptions by un-purged delivery storage. The
// retention card already surfaces an org-wide bytesHeld total, but
// when that total trips the warning threshold the admin still has to
// guess which subscription is hoarding the bytes. This returns the
// noisiest subscriptions sorted by bytes_held DESC so the panel can
// link the operator straight to the offending integration instead of
// forcing a global retention-window squeeze.
//
// Org-scoped via the join on webhook_subscriptions, mirroring
// getDeliveryBodyRetentionStats. NULL bodies/headers (already purged
// rows) contribute 0 via COALESCE so a subscription that's been quiet
// since the last purge tick honestly reports 0 bytes rather than
// inheriting historical noise. Subscriptions with zero bytes held are
// filtered out — the panel is meant to flag offenders, not list every
// quiet integration.
//
// `lastDeliveryAt` is the most recent created_at across the
// subscription's deliveries (regardless of whether their bodies are
// still present), so admins can tell "actively chatty right now" from
// "stale tail nobody's purged yet". Returned as ISO so the UI can
// render a relative timestamp without TZ surprises.
//
// limit is clamped to a sane window (default 5, max 25) so a tampered
// query can't ask for the world.
export const DEFAULT_TOP_BYTES_HELD_LIMIT = 5;
export const MAX_TOP_BYTES_HELD_LIMIT = 25;

export interface TopBytesHeldSubscription {
  id: number;
  url: string;
  branchId: number | null;
  bytesHeld: number;
  deliveryRows: number;
  lastDeliveryAt: string | null;
}

export async function getTopBytesHeldSubscriptions(
  orgId: number,
  opts: { limit?: number } = {},
): Promise<{
  limit: number;
  rows: TopBytesHeldSubscription[];
}> {
  await bootstrapWebhooks();
  const rawLimit = Number(opts.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0
    ? Math.min(Math.floor(rawLimit), MAX_TOP_BYTES_HELD_LIMIT)
    : DEFAULT_TOP_BYTES_HELD_LIMIT;
  const r = await db.execute(sql`
    SELECT s.id,
           s.url,
           s.branch_id,
           COALESCE(SUM(octet_length(d.response_body)), 0)::bigint
             + COALESCE(SUM(octet_length(d.response_headers::text)), 0)::bigint
             AS bytes_held,
           COUNT(d.id)::bigint AS delivery_rows,
           MAX(d.created_at) AS last_delivery_at
    FROM webhook_subscriptions s
    JOIN webhook_deliveries d ON d.subscription_id = s.id
    WHERE s.org_id = ${orgId}
    GROUP BY s.id, s.url, s.branch_id
    HAVING COALESCE(SUM(octet_length(d.response_body)), 0)
         + COALESCE(SUM(octet_length(d.response_headers::text)), 0) > 0
    ORDER BY bytes_held DESC, s.id DESC
    LIMIT ${limit}
  `);
  const rows = (r as unknown as {
    rows: Array<{
      id: number | string;
      url: string;
      branch_id: number | null;
      bytes_held: number | string;
      delivery_rows: number | string;
      last_delivery_at: string | Date | null;
    }>;
  }).rows;
  return {
    limit,
    rows: rows.map((row) => ({
      id: Number(row.id),
      url: row.url,
      branchId: row.branch_id == null ? null : Number(row.branch_id),
      bytesHeld: Number(row.bytes_held ?? 0),
      deliveryRows: Number(row.delivery_rows ?? 0),
      lastDeliveryAt: row.last_delivery_at == null
        ? null
        : (row.last_delivery_at instanceof Date
            ? row.last_delivery_at.toISOString()
            : new Date(row.last_delivery_at).toISOString()),
    })),
  };
}

let purgeTimer: NodeJS.Timeout | null = null;
/**
 * Start a periodic prune of `webhook_deliveries` response bodies.
 * Runs once an hour by default; override via
 * `WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS`. Set that env var to `0`
 * to disarm the purger on this replica (Task #651, mirrors the
 * filter-rescue purger's semantics from Task #632). No-op if already
 * running.
 */
export function startWebhookDeliveryBodyPurger(intervalMs?: number): void {
  if (purgeTimer) return;
  const iv = intervalMs ?? readPurgeIntervalMs();
  const retentionDays = readRetentionDays();
  if (iv <= 0) {
    console.log(
      "[Webhooks] delivery-body retention purger disarmed (WEBHOOK_DELIVERY_BODY_PURGE_INTERVAL_MS=0)",
    );
    return;
  }
  purgeTimer = setInterval(() => {
    void purgeOldDeliveryBodies()
      .then((res) => {
        if (res.cleared > 0 || res.attemptsDeleted > 0) {
          console.log(
            `[Webhooks] retention purge cleared ${res.cleared} delivery bodies (~${res.bytesCleared} bytes) and deleted ${res.attemptsDeleted} attempt rows older than ${res.retentionDays}d`,
          );
        }
      })
      .catch((e) => console.error("[Webhooks] retention purge error:", e));
  }, iv);
  if (typeof purgeTimer.unref === "function") purgeTimer.unref();
  console.log(
    `[Webhooks] delivery-body retention purger armed (every ${iv}ms, retention ${retentionDays}d)`,
  );
}

export function stopWebhookDeliveryBodyPurger(): void {
  if (purgeTimer) {
    clearInterval(purgeTimer);
    purgeTimer = null;
  }
}

// Task #484 — instrumentation for the "filter is hiding rows" rescue
// banners on Active subscriptions (Task #356) and Recent deliveries
// (Task #414). Each call writes one row capturing the surface
// (subscriptions vs deliveries), the action (banner shown vs Show-all
// click), the categorical filter shape, and a stable signature the
// summary panel can group by. Filter shape is sanitised by the caller
// to categorical flags only — no PII like the literal URL substring.
export type FilterRescueSurface = "deliveries" | "subscriptions";
export type FilterRescueAction = "shown" | "reset";

export async function recordFilterRescueEvent(opts: {
  orgId: number;
  surface: FilterRescueSurface;
  action: FilterRescueAction;
  filterShape: Record<string, unknown>;
  filterSignature: string;
  // Task #596 — captured so the drill-down panel can render a
  // distinct-actor count alongside the daily sparkline. Nullable
  // because the unauthenticated edge of the ingest path may not
  // resolve a user id (very rare; the route requires auth). Names
  // are never exposed in the drill-down response.
  actorUserId?: number | null;
}): Promise<void> {
  await bootstrapWebhooks();
  // Cap signature length defensively so a tampered client can't push
  // unbounded strings into the index.
  const sig = String(opts.filterSignature ?? "").slice(0, 200);
  const actorUserId = opts.actorUserId != null && Number.isFinite(opts.actorUserId)
    ? Math.floor(opts.actorUserId)
    : null;
  await db.execute(sql`
    INSERT INTO webhook_filter_rescue_events
      (org_id, surface, action, filter_shape, filter_signature, actor_user_id)
    VALUES
      (${opts.orgId}, ${opts.surface}, ${opts.action},
       ${JSON.stringify(opts.filterShape ?? {})}::jsonb, ${sig}, ${actorUserId})
  `);
}

export interface FilterRescueCombo {
  surface: FilterRescueSurface;
  filterShape: Record<string, unknown>;
  filterSignature: string;
  shownCount: number;
  resetCount: number;
  totalCount: number;
  lastSeenAt: string;
}

// Returns the top-N filter combos that triggered the rescue banner
// over the last `days` days, grouped by (surface, filter_signature).
// Both the banner-show and the Show-all click count toward the combo's
// totalCount so a combo that fires often but never gets the rescue
// click still surfaces — both signals indicate a foot-gun. The list
// is sorted by totalCount desc, then by most recently seen, so a
// freshly emerging combo doesn't get buried under a long-tail combo
// that hasn't fired in three weeks.
export async function getTopFilterRescueCombos(
  orgId: number,
  opts: { days?: number; limit?: number; surface?: FilterRescueSurface } = {},
): Promise<{
  windowDays: number;
  totals: { deliveries: number; subscriptions: number };
  combos: FilterRescueCombo[];
}> {
  await bootstrapWebhooks();
  // Clamp window + limit so a tampered query can't ask for the full
  // table or N=∞ rows. 30 days matches the task's stated window;
  // limit defaults to 3 for the top-3 panel but we accept up to 20
  // for a future "see more" surface.
  const days = Math.max(1, Math.min(Math.floor(opts.days ?? 30), 365));
  const limit = Math.max(1, Math.min(Math.floor(opts.limit ?? 3), 20));

  // Per-surface totals so the panel can render a "X rescues this
  // month" headline alongside the top-3 combos. Cheap to add since
  // we're already touching the same window.
  const totalsRes = await db.execute(sql`
    SELECT surface, COUNT(*)::bigint AS n
    FROM webhook_filter_rescue_events
    WHERE org_id = ${orgId}
      AND created_at >= NOW() - (${days} || ' days')::interval
    GROUP BY surface
  `);
  const totalsRows = (totalsRes as unknown as {
    rows: Array<{ surface: string; n: string | number }>;
  }).rows;
  const totals = { deliveries: 0, subscriptions: 0 };
  for (const r of totalsRows) {
    if (r.surface === "deliveries") totals.deliveries = Number(r.n ?? 0);
    if (r.surface === "subscriptions") totals.subscriptions = Number(r.n ?? 0);
  }

  // Top combos. We GROUP BY (surface, filter_signature) — the shape
  // payload is functionally determined by the signature, so picking
  // any row's shape via MAX/MIN aggregation would work; using one of
  // the JSONB rows directly keeps the SQL portable. Counts split into
  // shown vs reset so support can spot combos that fire the banner
  // but rarely get the rescue click (a sign the admin is bouncing).
  const surfaceFilter = opts.surface
    ? sql`AND surface = ${opts.surface}`
    : sql``;
  const combosRes = await db.execute(sql`
    SELECT surface,
           filter_signature,
           (ARRAY_AGG(filter_shape ORDER BY id DESC))[1] AS filter_shape,
           COUNT(*) FILTER (WHERE action = 'shown')::bigint AS shown_count,
           COUNT(*) FILTER (WHERE action = 'reset')::bigint AS reset_count,
           COUNT(*)::bigint AS total_count,
           MAX(created_at) AS last_seen_at
    FROM webhook_filter_rescue_events
    WHERE org_id = ${orgId}
      AND created_at >= NOW() - (${days} || ' days')::interval
      ${surfaceFilter}
    GROUP BY surface, filter_signature
    ORDER BY total_count DESC, last_seen_at DESC
    LIMIT ${limit}
  `);
  const combosRows = (combosRes as unknown as {
    rows: Array<{
      surface: string;
      filter_signature: string;
      filter_shape: Record<string, unknown> | string | null;
      shown_count: string | number;
      reset_count: string | number;
      total_count: string | number;
      last_seen_at: string | Date;
    }>;
  }).rows;
  const combos: FilterRescueCombo[] = combosRows.map((r) => {
    // pg returns jsonb as object already; some drivers return string,
    // so be defensive.
    let shape: Record<string, unknown> = {};
    if (r.filter_shape && typeof r.filter_shape === "object") {
      shape = r.filter_shape as Record<string, unknown>;
    } else if (typeof r.filter_shape === "string") {
      try { shape = JSON.parse(r.filter_shape); } catch { shape = {}; }
    }
    const last = r.last_seen_at instanceof Date
      ? r.last_seen_at.toISOString()
      : new Date(r.last_seen_at).toISOString();
    return {
      surface: (r.surface === "subscriptions" ? "subscriptions" : "deliveries") as FilterRescueSurface,
      filterShape: shape,
      filterSignature: r.filter_signature,
      shownCount: Number(r.shown_count ?? 0),
      resetCount: Number(r.reset_count ?? 0),
      totalCount: Number(r.total_count ?? 0),
      lastSeenAt: last,
    };
  });

  return { windowDays: days, totals, combos };
}

// Task #596 — drill-down for a single (surface, filter_signature)
// combo from the "Filter dead-ends" panel. The Top-N card answers
// "which combos fire most"; this answers the natural follow-up
// questions support hits while triaging a row:
//
//   * "is this trend rising or already cooling off?" — `dailyCounts`
//     returns one bucket per day across the configured window so the
//     drawer can render a sparkline.
//   * "is one admin tripping it 50 times or 50 admins tripping it
//     once?" — `distinctActorCount` is the count of distinct
//     `actor_user_id` values that hit this combo, surfaced as a
//     number only (no names, no ids).
//   * "what just happened?" — `recentTimestamps` is the most recent
//     N created_at timestamps for the combo (default 10, capped 50).
//
// PII guarantee: same as `getTopFilterRescueCombos`. We only ever
// return counts and timestamps; the actor_user_id captured at write
// time is collapsed into a COUNT(DISTINCT …) and never echoed back.
// Org-scoped so a tampered query can't peek at another tenant's
// instrumentation. Returns `null` when no events match the
// (surface, signature) combo so the route can surface a 404 rather
// than render an empty drawer.
export interface FilterRescueComboTimeseries {
  surface: FilterRescueSurface;
  filterSignature: string;
  windowDays: number;
  shownCount: number;
  resetCount: number;
  totalCount: number;
  distinctActorCount: number;
  dailyCounts: Array<{
    // ISO calendar date in UTC (YYYY-MM-DD). Each row in
    // webhook_filter_rescue_events is bucketed by its UTC date so
    // the sparkline is consistent regardless of the admin's
    // browser timezone.
    date: string;
    shownCount: number;
    resetCount: number;
    totalCount: number;
  }>;
  recentTimestamps: string[];
  lastSeenAt: string | null;
}

export async function getFilterRescueComboTimeseries(
  orgId: number,
  opts: {
    surface: FilterRescueSurface;
    filterSignature: string;
    days?: number;
    recentLimit?: number;
  },
): Promise<FilterRescueComboTimeseries | null> {
  await bootstrapWebhooks();
  // Same clamps as getTopFilterRescueCombos for the window so the
  // sparkline always matches the parent card's "last 30 days"
  // headline. recentLimit defaults to 10 with a hard ceiling of 50
  // — large enough to spot a burst, small enough that the JSON
  // payload stays compact and the drawer doesn't paginate.
  const days = Math.max(1, Math.min(Math.floor(opts.days ?? 30), 365));
  const recentLimit = Math.max(1, Math.min(Math.floor(opts.recentLimit ?? 10), 50));
  // Defensive clamp matching recordFilterRescueEvent's signature
  // truncation so a tampered query string can't probe with a 4 KB
  // value.
  const sig = String(opts.filterSignature ?? "").slice(0, 200);
  if (!sig) return null;

  // Aggregate stats + per-day bucket + recent timestamps in a single
  // round-trip via three queries — they all filter on the same
  // (org_id, surface, filter_signature, created_at) prefix which the
  // new combo_idx (added above) covers.
  const totalsRes = await db.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE action = 'shown')::bigint   AS shown_count,
      COUNT(*) FILTER (WHERE action = 'reset')::bigint   AS reset_count,
      COUNT(*)::bigint                                    AS total_count,
      COUNT(DISTINCT actor_user_id)::bigint              AS distinct_actors,
      MAX(created_at)                                     AS last_seen_at
    FROM webhook_filter_rescue_events
    WHERE org_id = ${orgId}
      AND surface = ${opts.surface}
      AND filter_signature = ${sig}
      AND created_at >= NOW() - (${days} || ' days')::interval
  `);
  const totalsRow = (totalsRes as unknown as {
    rows: Array<{
      shown_count: string | number;
      reset_count: string | number;
      total_count: string | number;
      distinct_actors: string | number;
      last_seen_at: string | Date | null;
    }>;
  }).rows[0];
  const totalCount = Number(totalsRow?.total_count ?? 0);
  if (totalCount === 0) return null;

  const dailyRes = await db.execute(sql`
    SELECT
      to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
      COUNT(*) FILTER (WHERE action = 'shown')::bigint AS shown_count,
      COUNT(*) FILTER (WHERE action = 'reset')::bigint AS reset_count,
      COUNT(*)::bigint                                  AS total_count
    FROM webhook_filter_rescue_events
    WHERE org_id = ${orgId}
      AND surface = ${opts.surface}
      AND filter_signature = ${sig}
      AND created_at >= NOW() - (${days} || ' days')::interval
    GROUP BY day
    ORDER BY day ASC
  `);
  const dailyRows = (dailyRes as unknown as {
    rows: Array<{
      day: string;
      shown_count: string | number;
      reset_count: string | number;
      total_count: string | number;
    }>;
  }).rows;
  // Densify: emit one bucket per UTC day across the window so the
  // sparkline shows zero-gaps instead of compressing time on quiet
  // days. The window is [today - (days-1), today] in UTC.
  const byDay = new Map<string, { shown: number; reset: number; total: number }>();
  for (const r of dailyRows) {
    byDay.set(r.day, {
      shown: Number(r.shown_count ?? 0),
      reset: Number(r.reset_count ?? 0),
      total: Number(r.total_count ?? 0),
    });
  }
  const dailyCounts: FilterRescueComboTimeseries["dailyCounts"] = [];
  const today = new Date();
  // Anchor at UTC midnight so the bucket key matches Postgres' UTC
  // truncation.
  const anchor = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(anchor - i * 24 * 3600 * 1000);
    const key =
      `${d.getUTCFullYear()}-` +
      `${String(d.getUTCMonth() + 1).padStart(2, "0")}-` +
      `${String(d.getUTCDate()).padStart(2, "0")}`;
    const bucket = byDay.get(key);
    dailyCounts.push({
      date: key,
      shownCount: bucket?.shown ?? 0,
      resetCount: bucket?.reset ?? 0,
      totalCount: bucket?.total ?? 0,
    });
  }

  const recentRes = await db.execute(sql`
    SELECT created_at
    FROM webhook_filter_rescue_events
    WHERE org_id = ${orgId}
      AND surface = ${opts.surface}
      AND filter_signature = ${sig}
      AND created_at >= NOW() - (${days} || ' days')::interval
    ORDER BY created_at DESC, id DESC
    LIMIT ${recentLimit}
  `);
  const recentRows = (recentRes as unknown as {
    rows: Array<{ created_at: string | Date }>;
  }).rows;
  const recentTimestamps = recentRows.map((r) =>
    r.created_at instanceof Date
      ? r.created_at.toISOString()
      : new Date(r.created_at).toISOString(),
  );

  const lastSeen = totalsRow?.last_seen_at ?? null;
  const lastSeenAt = lastSeen == null
    ? null
    : lastSeen instanceof Date
      ? lastSeen.toISOString()
      : new Date(lastSeen).toISOString();

  return {
    surface: opts.surface,
    filterSignature: sig,
    windowDays: days,
    shownCount: Number(totalsRow?.shown_count ?? 0),
    resetCount: Number(totalsRow?.reset_count ?? 0),
    totalCount,
    distinctActorCount: Number(totalsRow?.distinct_actors ?? 0),
    dailyCounts,
    recentTimestamps,
    lastSeenAt,
  };
}

// ─── Filter-rescue events retention ─────────────────────────────────
//
// Task #538 — `webhook_filter_rescue_events` is append-only and the
// summary panel only ever queries the last 30 days, so anything older
// is dead weight that bloats backups and slows the GROUP BY query.
// Mirrors the delivery-body + shared-view-events purger pattern: a
// small periodic background job deletes rows older than the
// configured window (default 90 days), with both the retention
// window and the scheduler interval tunable via env vars.
//
// Tunables (env):
//   WEBHOOK_FILTER_RESCUE_RETENTION_DAYS     — default 90
//   WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS  — default 86_400_000 (24h);
//                                              set to `0` to disarm
//                                              the purger on a replica
//                                              (Task #632).
export const DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS = 90;
export const DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

function clampFilterRescueRetentionDays(n: unknown): number {
  // Accept finite positive numbers only; everything else (NaN, 0,
  // negative, non-numeric strings) collapses to the default. Floored
  // because the SQL interval expects an integer-like value. A bare
  // `0` would otherwise wipe the entire table — defending against
  // a typo in the env var.
  const num = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS;
  return Math.floor(num);
}

function readFilterRescueRetentionDays(): number {
  const raw = process.env["WEBHOOK_FILTER_RESCUE_RETENTION_DAYS"];
  if (raw === undefined || raw === "") return DEFAULT_WEBHOOK_FILTER_RESCUE_RETENTION_DAYS;
  return clampFilterRescueRetentionDays(raw);
}

export function readFilterRescuePurgeIntervalMs(): number {
  // Task #632: only an explicit `0` disarms; anything else
  // (negative, sub-1-ms fractional, NaN, non-numeric) falls back to
  // the default so a typo can't silently disable the purger.
  const raw = process.env["WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS"];
  if (raw === undefined || raw === "") return DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS;
  const envIv = Number(raw);
  if (!Number.isFinite(envIv)) return DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS;
  if (envIv === 0) return 0;
  if (envIv < 1) return DEFAULT_WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS;
  return Math.floor(envIv);
}

export function isFilterRescuePurgerDisarmed(): boolean {
  return readFilterRescuePurgeIntervalMs() === 0;
}

/**
 * Delete `webhook_filter_rescue_events` rows older than `retentionDays`
 * (default 90). Returns the number of rows removed and the resolved
 * retention window so callers and the scheduler log can report what
 * was reclaimed.
 *
 * An explicit `retentionDays` argument is defensively clamped: zero,
 * negative, or non-finite values fall back to the default rather
 * than being interpolated into the SQL interval (which would either
 * no-op or, with `0`, wipe the entire table).
 *
 * The singleton state row is updated atomically after the DELETE so
 * the admin retention card sees the most recent tick across replicas
 * and survives restarts. Mirrors the slimmer of the two existing
 * purger patterns (shared-view-events) — the summary panel only
 * needs the last-tick signal, not the full multi-tick chart, so we
 * deliberately don't carry a per-tick history table here.
 */
export async function pruneOldFilterRescueEvents(
  opts: { retentionDays?: number } = {},
): Promise<{ deleted: number; retentionDays: number }> {
  await bootstrapWebhooks();
  const retentionDays = opts.retentionDays !== undefined
    ? clampFilterRescueRetentionDays(opts.retentionDays)
    : readFilterRescueRetentionDays();
  // Wrap the DELETE so a failed tick still records its outcome on the
  // singleton state row (Task #604) AND appends a row to the per-tick
  // history table (Task #688) so the admin Webhooks UI can render a
  // multi-tick trend chart instead of just the latest snapshot. The
  // singleton state row also gets bumped with `last_attempt_at` /
  // `last_attempt_success` / `last_error` / `consecutive_failures` /
  // `streak_started_at` so the alerter (called by the scheduler
  // wrapper below) can synthesize a streak from a single read.
  const startedAt = Date.now();
  let deleted = 0;
  let success = true;
  let errorMsg: string | null = null;
  try {
    const r = await db.execute(sql`
      DELETE FROM webhook_filter_rescue_events
      WHERE created_at < NOW() - (${retentionDays} || ' days')::interval
      RETURNING id
    `);
    deleted = ((r as unknown as { rows: unknown[] }).rows.length ?? 0);
  } catch (e) {
    success = false;
    errorMsg = e instanceof Error ? e.message : String(e);
    // Long Postgres errors blow up the admin retention card without
    // adding signal — keep the first 500 chars (matches the
    // shared-view-events purger's truncation).
    if (errorMsg.length > 500) errorMsg = errorMsg.slice(0, 500) + "…";
    console.error("[Webhooks] filter-rescue events prune failed:", e);
  }
  const durationMs = Date.now() - startedAt;

  // Persist the tick. Singleton row keyed on id=1. On a SUCCESS we
  // advance `last_purge_at`, reset the failure streak, and clear
  // `last_error`. On a FAILURE we leave `last_purge_at` /
  // `last_purge_cleared` untouched (they reflect the last *successful*
  // tick, matching the shared-view-events purger's behaviour) and
  // bump `consecutive_failures` while pinning `streak_started_at` to
  // the first failure in the streak. Wrapped in its own try so a
  // state-write failure can't shadow the underlying prune outcome.
  try {
    if (success) {
      await db.execute(sql`
        INSERT INTO webhook_filter_rescue_purge_state
          (id, last_purge_at, last_purge_cleared,
           last_attempt_at, last_attempt_success, last_error,
           consecutive_failures, streak_started_at, updated_at)
        VALUES (1, NOW(), ${deleted},
                NOW(), true, NULL,
                0, NULL, NOW())
        ON CONFLICT (id) DO UPDATE
          SET last_purge_at        = EXCLUDED.last_purge_at,
              last_purge_cleared   = EXCLUDED.last_purge_cleared,
              last_attempt_at      = EXCLUDED.last_attempt_at,
              last_attempt_success = EXCLUDED.last_attempt_success,
              last_error           = EXCLUDED.last_error,
              consecutive_failures = 0,
              streak_started_at    = NULL,
              updated_at           = EXCLUDED.updated_at
      `);
    } else {
      await db.execute(sql`
        INSERT INTO webhook_filter_rescue_purge_state
          (id, last_purge_at, last_purge_cleared,
           last_attempt_at, last_attempt_success, last_error,
           consecutive_failures, streak_started_at, updated_at)
        VALUES (1, NULL, 0,
                NOW(), false, ${errorMsg},
                1, NOW(), NOW())
        ON CONFLICT (id) DO UPDATE
          SET last_attempt_at      = EXCLUDED.last_attempt_at,
              last_attempt_success = EXCLUDED.last_attempt_success,
              last_error           = EXCLUDED.last_error,
              consecutive_failures = webhook_filter_rescue_purge_state.consecutive_failures + 1,
              streak_started_at    = COALESCE(webhook_filter_rescue_purge_state.streak_started_at, EXCLUDED.streak_started_at),
              updated_at           = EXCLUDED.updated_at
      `);
    }
  } catch (e) {
    console.error("[Webhooks] filter-rescue events purge state write failed:", e);
  }

  // Task #688: append the tick to the rolling per-tick history so the
  // admin Webhooks UI can render a multi-tick trend chart. Captured on
  // both success and failure (failed ticks render as red bars) so a
  // flaky purger surfaces a recognisable pattern instead of admins
  // only ever seeing whatever the most recent tick happened to be.
  // Wrapped in its own try/catch so a history-write failure can't
  // shadow the underlying prune outcome (re-thrown below) or the
  // singleton state row above (which the alerter still reads from).
  // We trim past the cap in the same try so the history table stays
  // bounded across long-running deployments — mirrors the shared-view-
  // events purger's pattern.
  try {
    await db.execute(sql`
      INSERT INTO webhook_filter_rescue_purge_history
        (ran_at, cleared, duration_ms, success, error)
      VALUES (NOW(), ${deleted}, ${durationMs}, ${success}, ${errorMsg})
    `);
    await db.execute(sql`
      DELETE FROM webhook_filter_rescue_purge_history
      WHERE id IN (
        SELECT id FROM webhook_filter_rescue_purge_history
        ORDER BY id DESC
        OFFSET ${FILTER_RESCUE_PURGE_HISTORY_CAP}
      )
    `);
  } catch (e) {
    console.error("[Webhooks] failed to record filter-rescue events purge tick history:", e);
  }

  // Task #604: out-of-band failure-alert evaluation. Wrapped in its
  // own try/catch so an alerting hiccup (DB blip, slow Slack endpoint)
  // can never propagate back to the prune tick — the tick outcome
  // above is the authoritative result. Awaited so test fakes can
  // observe the call without race conditions.
  try {
    await evaluatePurgerFailureAlert({ purgerKey: "filter_rescue" });
  } catch (e) {
    console.error("[Webhooks] filter-rescue purger failure-alert evaluation failed:", e);
  }

  if (!success) {
    // Re-throw so the scheduler's `.catch` logs the failure and any
    // direct caller sees the real error. The state row has already
    // been written, so admins get the streak even on this tick.
    throw new Error(errorMsg ?? "filter-rescue events prune failed");
  }
  return { deleted, retentionDays };
}

/**
 * Stats surface for the admin Webhooks retention card: the configured
 * retention window for `webhook_filter_rescue_events`, when the purger
 * last ran (and how many rows it cleared that tick), the resolved
 * scheduler interval, and how many rescue rows are currently held for
 * the caller's org. Org-scoped on the row count so branch-admin
 * tenants see their own slice; the policy + last-tick fields are
 * server-wide since the purger itself is process-global. Mirrors
 * `getSharedViewEventsRetentionStats`.
 */
export async function getFilterRescueRetentionStats(orgId: number): Promise<{
  retentionDays: number;
  purgeIntervalMs: number;
  lastPurgeAt: string | null;
  lastPurgeCleared: number;
  totalEvents: number;
  oldestEventAt: string | null;
  // Task #604: process uptime + last-tick outcome so the admin
  // retention card can distinguish a stalled purger from a freshly-
  // errored one and gate its "no tick recorded" stall warning on the
  // API replica's lifetime rather than the browser tab's. Mirrors the
  // shape exposed by `getSharedViewEventsRetentionStats` so the UI
  // can reuse the same staleness/error banners.
  processUptimeMs: number;
  lastTickStatus: "ok" | "error" | null;
  lastTickAt: string | null;
  lastTickError: string | null;
  consecutiveFailures: number;
  // Task #632: true when WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0
  // disarms the purger on this replica.
  purgerDisarmed: boolean;
}> {
  await bootstrapWebhooks();
  const retentionDays = readFilterRescueRetentionDays();
  const purgeIntervalMs = readFilterRescuePurgeIntervalMs();
  const purgerDisarmed = isFilterRescuePurgerDisarmed();

  // Org-scoped row count + oldest row so admins can spot when the
  // table is unexpectedly large or the oldest row is past the
  // configured retention window — both indicators that the purger
  // has stalled or isn't armed on this replica.
  const orgRes = await db.execute(sql`
    SELECT COUNT(*)::bigint AS total,
           MIN(created_at)  AS oldest
    FROM webhook_filter_rescue_events
    WHERE org_id = ${orgId}
  `);
  const orgRow = (orgRes as unknown as {
    rows: Array<{ total: string | number | null; oldest: string | Date | null }>;
  }).rows[0];
  const totalEvents = Number(orgRow?.total ?? 0);
  let oldestEventAt: string | null = null;
  if (orgRow?.oldest) {
    oldestEventAt = orgRow.oldest instanceof Date
      ? orgRow.oldest.toISOString()
      : new Date(orgRow.oldest).toISOString();
  }

  // Read the most recent purge tick from the singleton state row so
  // the figure survives restarts and is consistent across replicas.
  // Task #604: also pull `last_attempt_*` / `consecutive_failures` so
  // the admin retention card can distinguish a stalled purger (no
  // recent attempt) from a freshly-errored one (recent attempt that
  // failed) and so the failure-alert evaluator can synthesize a
  // streak from the same row.
  const stateRes = await db.execute(sql`
    SELECT last_purge_at, last_purge_cleared,
           last_attempt_at, last_attempt_success, last_error,
           consecutive_failures
    FROM webhook_filter_rescue_purge_state
    WHERE id = 1
  `);
  const stateRow = (stateRes as unknown as {
    rows: Array<{
      last_purge_at: string | Date | null;
      last_purge_cleared: number | string | null;
      last_attempt_at: string | Date | null;
      last_attempt_success: boolean | null;
      last_error: string | null;
      consecutive_failures: number | string | null;
    }>;
  }).rows[0];
  let lastPurgeAt: string | null = null;
  if (stateRow?.last_purge_at) {
    lastPurgeAt = stateRow.last_purge_at instanceof Date
      ? stateRow.last_purge_at.toISOString()
      : new Date(stateRow.last_purge_at).toISOString();
  }
  const lastPurgeCleared = Number(stateRow?.last_purge_cleared ?? 0);

  let lastTickAt: string | null = null;
  if (stateRow?.last_attempt_at) {
    lastTickAt = stateRow.last_attempt_at instanceof Date
      ? stateRow.last_attempt_at.toISOString()
      : new Date(stateRow.last_attempt_at).toISOString();
  }
  // Treat unknown success as "ok" — matches the legacy-row coercion
  // applied by the shared-view-events purger so existing rows
  // recorded before the success column was added don't masquerade
  // as errors.
  const lastTickStatus: "ok" | "error" | null = stateRow?.last_attempt_at
    ? (stateRow.last_attempt_success === false ? "error" : "ok")
    : null;
  const lastTickError = stateRow?.last_error ?? null;
  const consecutiveFailures = Number(stateRow?.consecutive_failures ?? 0);

  return {
    retentionDays,
    purgeIntervalMs,
    lastPurgeAt,
    lastPurgeCleared,
    totalEvents,
    oldestEventAt,
    processUptimeMs: Math.round(process.uptime() * 1000),
    lastTickStatus,
    lastTickAt,
    lastTickError,
    consecutiveFailures,
    purgerDisarmed,
  };
}

// Task #688 — rolling history cap for `webhook_filter_rescue_purge_history`.
// 200 ticks at the default 24h interval ≈ 6 months of trend data;
// matches `SHARED_VIEW_EVENTS_PURGE_HISTORY_CAP` so the two trend
// charts in the admin UI keep a comparable window.
export const FILTER_RESCUE_PURGE_HISTORY_CAP = 200;

// Task #688 — recent filter-rescue prune ticks for the admin Webhooks
// UI's multi-tick trend chart and "View full history" diagnostics
// dialog. Mirrors `getSharedViewEventsPurgeHistory` so the page can
// reuse the same Recharts ComposedChart + PurgeTickDiagnosticsDialog
// component verbatim.
//
// Before Task #688 this returned at most a single synthesized run
// derived from the singleton state row because the purger had no
// per-tick history table (Task #538 deliberately kept only the
// state row). Task #688 adds `webhook_filter_rescue_purge_history`
// so a flaky job's pattern (succeeds, fails, succeeds, fails) is
// visible at a glance instead of admins only seeing whatever the
// last tick happened to be.
//
// `batchCap` is reported as 0 because the filter-rescue DELETE is
// unbounded (no LIMIT on the prune SQL) — kept in the payload for
// shape parity with the delivery-body chart so the frontend
// "near cap" highlight is simply gated out via Infinity rather than
// requiring a forked chart component.
//
// Not org-scoped — the purger itself is process-global, so the
// history reflects platform behaviour. Same role gate as the route
// handler (org/super only).
export async function getFilterRescuePurgeHistory(
  opts: { limit?: number } = {},
): Promise<{
  runs: Array<{
    ranAt: string;
    cleared: number;
    durationMs: number;
    // Outcome of the tick. "ok" for a successful prune, "error"
    // when the DELETE / state-row write threw. The accompanying
    // `error` carries the truncated message; null on successful
    // ticks and on legacy rows recorded before the success/error
    // columns existed.
    status: "ok" | "error";
    error: string | null;
  }>;
  cap: number;
  batchCap: number;
}> {
  await bootstrapWebhooks();
  const lim = Math.min(
    Math.max(Number(opts.limit) || FILTER_RESCUE_PURGE_HISTORY_CAP, 1),
    FILTER_RESCUE_PURGE_HISTORY_CAP,
  );
  const r = await db.execute(sql`
    SELECT ran_at, cleared, duration_ms, success, error
    FROM webhook_filter_rescue_purge_history
    ORDER BY id DESC
    LIMIT ${lim}
  `);
  const rows = (r as unknown as {
    rows: Array<{
      ran_at: string | Date;
      cleared: number | string;
      duration_ms: number | string;
      success: boolean | null;
      error: string | null;
    }>;
  }).rows;
  return {
    cap: FILTER_RESCUE_PURGE_HISTORY_CAP,
    // No batch cap on the filter-rescue DELETE (it's unbounded).
    // Reported as 0 so the frontend "near cap" gate (which compares
    // against `batchCap > 0`) simply never fires. Keeps the payload
    // shape symmetrical with the delivery-body / shared-view-events
    // charts so the React component doesn't fork.
    batchCap: 0,
    runs: rows.map((row) => ({
      ranAt: row.ran_at instanceof Date
        ? row.ran_at.toISOString()
        : new Date(row.ran_at).toISOString(),
      cleared: Number(row.cleared ?? 0),
      durationMs: Number(row.duration_ms ?? 0),
      // Treat unknown/null as success so legacy rows recorded before
      // the success column was added don't render as a sea of red.
      status: row.success === false ? "error" : "ok",
      error: row.error ?? null,
    })),
  };
}

let filterRescuePurgeTimer: NodeJS.Timeout | null = null;

/**
 * Start a periodic prune of `webhook_filter_rescue_events`. Runs once
 * a day by default; override via `WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS`.
 * Set that env var to `0` to disarm the purger on this replica
 * (Task #632). No-op if already running.
 */
export function startFilterRescueEventsPurger(intervalMs?: number): void {
  if (filterRescuePurgeTimer) return;
  const iv = intervalMs ?? readFilterRescuePurgeIntervalMs();
  const retentionDays = readFilterRescueRetentionDays();
  if (iv <= 0) {
    console.log(
      "[Webhooks] filter-rescue events purger disarmed (WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0)",
    );
    return;
  }
  filterRescuePurgeTimer = setInterval(() => {
    void pruneOldFilterRescueEvents()
      .then((res) => {
        if (res.deleted > 0) {
          console.log(
            `[Webhooks] filter-rescue events prune deleted ${res.deleted} rows older than ${res.retentionDays}d`,
          );
        }
      })
      .catch((e) => console.error("[Webhooks] filter-rescue events prune error:", e));
  }, iv);
  if (typeof filterRescuePurgeTimer.unref === "function") filterRescuePurgeTimer.unref();
  console.log(
    `[Webhooks] filter-rescue events purger armed (every ${iv}ms, retention ${retentionDays}d)`,
  );
}

export function stopFilterRescueEventsPurger(): void {
  if (filterRescuePurgeTimer) {
    clearInterval(filterRescuePurgeTimer);
    filterRescuePurgeTimer = null;
  }
}
