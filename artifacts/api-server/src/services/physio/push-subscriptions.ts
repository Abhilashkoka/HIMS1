/**
 * Persistence helpers for `physio_push_subscriptions` (Task #1209).
 *
 * The table stores one row per browser install (or future Expo
 * device) belonging to a therapist. The route handlers in
 * `routes/physio/push-subscriptions.ts` use these helpers; the
 * dispatcher (`notifications-dispatcher.ts`) calls
 * `listSubscriptionsForUser` to fan a single push row out.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import type { PhysioPushSubscription } from "./push-provider";

export interface StoredPushSubscription extends PhysioPushSubscription {
  id: number;
  orgId: number;
  userId: number;
  userAgent: string | null;
  createdAt: string | null;
  lastSeenAt: string | null;
}

interface RawRow {
  id: number;
  org_id: number;
  user_id: number;
  kind: string;
  endpoint: string;
  p256dh_key: string | null;
  auth_key: string | null;
  user_agent: string | null;
  created_at: Date | string | null;
  last_seen_at: Date | string | null;
}

function mapRow(r: RawRow): StoredPushSubscription {
  return {
    id: Number(r.id),
    orgId: Number(r.org_id),
    userId: Number(r.user_id),
    kind: (r.kind === "expo" ? "expo" : "web") as "web" | "expo",
    endpoint: r.endpoint,
    p256dhKey: r.p256dh_key,
    authKey: r.auth_key,
    userAgent: r.user_agent,
    createdAt:
      r.created_at instanceof Date
        ? r.created_at.toISOString()
        : (r.created_at as string | null) ?? null,
    lastSeenAt:
      r.last_seen_at instanceof Date
        ? r.last_seen_at.toISOString()
        : (r.last_seen_at as string | null) ?? null,
  };
}

export interface UpsertSubscriptionInput {
  orgId: number;
  userId: number;
  kind: "web" | "expo";
  endpoint: string;
  p256dhKey: string | null;
  authKey: string | null;
  userAgent: string | null;
}

/**
 * Idempotent upsert keyed on (org_id, endpoint). Re-registering the
 * same browser install refreshes its keys + user-agent + last_seen
 * stamp without creating a duplicate row.
 *
 * Note the unique key is (org_id, endpoint), NOT (user_id, endpoint):
 * a shared browser that signs in as user A and then user B will
 * overwrite the user_id binding, which is the correct behaviour —
 * the most-recently-signed-in therapist owns the device.
 */
export async function upsertPushSubscription(
  input: UpsertSubscriptionInput,
): Promise<StoredPushSubscription> {
  const r = await db.execute(sql`
    INSERT INTO physio_push_subscriptions
      (org_id, user_id, kind, endpoint, p256dh_key, auth_key, user_agent)
    VALUES
      (${input.orgId}, ${input.userId}, ${input.kind}, ${input.endpoint},
       ${input.p256dhKey}, ${input.authKey}, ${input.userAgent})
    ON CONFLICT (org_id, endpoint) DO UPDATE SET
      user_id      = EXCLUDED.user_id,
      kind         = EXCLUDED.kind,
      p256dh_key   = EXCLUDED.p256dh_key,
      auth_key     = EXCLUDED.auth_key,
      user_agent   = EXCLUDED.user_agent,
      last_seen_at = NOW()
    RETURNING id, org_id, user_id, kind, endpoint, p256dh_key, auth_key,
              user_agent, created_at, last_seen_at
  `);
  const rows = (r as unknown as { rows: RawRow[] }).rows;
  return mapRow(rows[0]!);
}

export async function listSubscriptionsForUser(
  orgId: number,
  userId: number,
): Promise<StoredPushSubscription[]> {
  const r = await db.execute(sql`
    SELECT id, org_id, user_id, kind, endpoint, p256dh_key, auth_key,
           user_agent, created_at, last_seen_at
      FROM physio_push_subscriptions
     WHERE org_id = ${orgId} AND user_id = ${userId}
     ORDER BY id ASC
  `);
  const rows = (r as unknown as { rows: RawRow[] }).rows;
  return rows.map(mapRow);
}

/**
 * Delete a subscription. Tenant- AND user-scoped so a caller can
 * never tear down another therapist's subscription. Returns the
 * number of rows deleted (0 or 1).
 */
export async function deleteSubscriptionByEndpoint(
  orgId: number,
  userId: number,
  endpoint: string,
): Promise<number> {
  const r = await db.execute(sql`
    DELETE FROM physio_push_subscriptions
     WHERE org_id = ${orgId}
       AND user_id = ${userId}
       AND endpoint = ${endpoint}
     RETURNING id
  `);
  return (r as unknown as { rows: Array<{ id: number }> }).rows.length;
}

/**
 * Drop a subscription that the push service told us is gone (HTTP
 * 404 / 410). Called by the dispatcher; intentionally NOT scoped to
 * a user since the push service's authority on a dead endpoint is
 * absolute — whoever owns the row, the endpoint cannot be reached
 * anymore.
 */
export async function deleteSubscriptionByEndpointAdmin(
  orgId: number,
  endpoint: string,
): Promise<number> {
  const r = await db.execute(sql`
    DELETE FROM physio_push_subscriptions
     WHERE org_id = ${orgId} AND endpoint = ${endpoint}
     RETURNING id
  `);
  return (r as unknown as { rows: Array<{ id: number }> }).rows.length;
}

/**
 * Refresh the `last_seen_at` timestamp on a successful send so
 * operators can see which subscriptions are still active.
 */
export async function touchSubscription(id: number): Promise<void> {
  await db.execute(sql`
    UPDATE physio_push_subscriptions
       SET last_seen_at = NOW()
     WHERE id = ${id}
  `);
}
