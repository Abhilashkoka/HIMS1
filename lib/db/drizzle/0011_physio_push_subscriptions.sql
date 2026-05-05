-- Task #1209 — Per-therapist push notification subscriptions.
--
-- Stores Web Push subscription endpoints (browser PushManager) and,
-- ahead of a future mobile rollout, Expo push tokens. The dispatcher
-- (notifications-dispatcher.ts) reads this table when handling
-- channel='push' rows in physio_notifications_log so off-app
-- therapists still get the late-arrival nudge wired by Task #1126.
--
-- One row per (org_id, endpoint). A single user may register many
-- endpoints (work laptop + home laptop + phone) — each is a separate
-- subscription that must be pinged individually. Endpoints that the
-- push service rejects with HTTP 404 / 410 are pruned by the
-- dispatcher so dead browser installs don't accumulate.

CREATE TABLE IF NOT EXISTS physio_push_subscriptions (
  id          SERIAL PRIMARY KEY,
  org_id      INTEGER NOT NULL,
  user_id     INTEGER NOT NULL,
  -- 'web' for browser Web Push (PushManager), 'expo' reserved for
  -- the future Expo mobile token shape.
  kind        VARCHAR(16) NOT NULL DEFAULT 'web',
  -- Push service URL for web push, or the Expo push token for expo.
  endpoint    TEXT NOT NULL,
  -- Web Push encryption keys (base64url). NULL for kind='expo'.
  p256dh_key  TEXT,
  auth_key    TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One subscription per endpoint per tenant. The same browser install
-- re-subscribing with the same endpoint becomes an idempotent UPSERT
-- in the route handler.
CREATE UNIQUE INDEX IF NOT EXISTS physio_push_subs_org_endpoint_uq
  ON physio_push_subscriptions (org_id, endpoint);

-- Hot lookup path: dispatcher fetches every active subscription for
-- (org_id, user_id) when a push row becomes ready.
CREATE INDEX IF NOT EXISTS physio_push_subs_org_user_idx
  ON physio_push_subscriptions (org_id, user_id);
