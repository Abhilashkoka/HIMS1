import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `sc${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const SEED_COUNT = 7;
const SEED_THRESHOLD = 5;
const SEED_WINDOW_HOURS = 12;
const SEED_LAST_ALERT = new Date(Date.now() - 3_600_000).toISOString();
const SEED_LAST_RECOVERY = new Date(Date.now() - 7_200_000).toISOString();
const SEED_STATE_SINCE = new Date(Date.now() - 1_800_000).toISOString();

type StallCountStateSnapshot = {
  state: string;
  state_since: string | Date;
  last_count: number | string;
  last_threshold: number | string;
  last_window_hours: number | string;
  last_alert_sent_at: string | Date | null;
  last_recovery_sent_at: string | Date | null;
};

type DigestSettingsSnapshot = {
  stall_count_alert_enabled: boolean;
  stall_count_threshold: number | string;
  stall_count_window_hours: number | string;
};

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  stateExisted?: boolean;
  stateSnapshot?: StallCountStateSnapshot;
  settingsExisted?: boolean;
  settingsSnapshot?: DigestSettingsSnapshot;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_body_purger_stall_count_alert_state (
      id                     INTEGER PRIMARY KEY DEFAULT 1,
      state                  TEXT NOT NULL DEFAULT 'healthy',
      state_since            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_count             INTEGER NOT NULL DEFAULT 0,
      last_threshold         INTEGER NOT NULL DEFAULT 0,
      last_window_hours      INTEGER NOT NULL DEFAULT 0,
      last_alert_sent_at     TIMESTAMPTZ,
      last_recovery_sent_at  TIMESTAMPTZ,
      updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT webhook_body_purger_stall_count_alert_state_singleton CHECK (id = 1)
    )
  `);

  await q(`
    CREATE TABLE IF NOT EXISTS webhook_purger_digest_settings (
      id              INTEGER PRIMARY KEY DEFAULT 1,
      enabled         BOOLEAN NOT NULL DEFAULT TRUE,
      hour_of_day     INTEGER NOT NULL DEFAULT 7,
      minute_of_hour  INTEGER NOT NULL DEFAULT 0,
      timezone        TEXT NOT NULL DEFAULT 'UTC',
      last_sent_at    TIMESTAMPTZ,
      last_period_id  TEXT,
      extra_recipients TEXT[] NOT NULL DEFAULT '{}',
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT webhook_purger_digest_settings_singleton CHECK (id = 1)
    )
  `);
  await q(`ALTER TABLE webhook_purger_digest_settings
            ADD COLUMN IF NOT EXISTS stall_count_alert_enabled BOOLEAN NOT NULL DEFAULT TRUE`);
  await q(`ALTER TABLE webhook_purger_digest_settings
            ADD COLUMN IF NOT EXISTS stall_count_threshold INTEGER NOT NULL DEFAULT 3`);
  await q(`ALTER TABLE webhook_purger_digest_settings
            ADD COLUMN IF NOT EXISTS stall_count_window_hours INTEGER NOT NULL DEFAULT 24`);
  await q(`INSERT INTO webhook_purger_digest_settings (id) VALUES (1)
           ON CONFLICT (id) DO NOTHING`);

  const existingState = await q<StallCountStateSnapshot>(
    `SELECT state, state_since, last_count, last_threshold,
            last_window_hours, last_alert_sent_at, last_recovery_sent_at
       FROM webhook_body_purger_stall_count_alert_state WHERE id = 1`,
  );
  fixtures.stateExisted = existingState.length > 0;
  fixtures.stateSnapshot = existingState[0];

  const existingSettings = await q<DigestSettingsSnapshot>(
    `SELECT stall_count_alert_enabled, stall_count_threshold, stall_count_window_hours
       FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  fixtures.settingsExisted = existingSettings.length > 0;
  fixtures.settingsSnapshot = existingSettings[0];

  await q(
    `INSERT INTO webhook_body_purger_stall_count_alert_state
       (id, state, state_since, last_count, last_threshold,
        last_window_hours, last_alert_sent_at, last_recovery_sent_at, updated_at)
     VALUES (1, 'alerting', $1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (id) DO UPDATE SET
       state                 = 'alerting',
       state_since           = EXCLUDED.state_since,
       last_count            = EXCLUDED.last_count,
       last_threshold        = EXCLUDED.last_threshold,
       last_window_hours     = EXCLUDED.last_window_hours,
       last_alert_sent_at    = EXCLUDED.last_alert_sent_at,
       last_recovery_sent_at = EXCLUDED.last_recovery_sent_at,
       updated_at            = NOW()`,
    [
      SEED_STATE_SINCE,
      SEED_COUNT,
      SEED_THRESHOLD,
      SEED_WINDOW_HOURS,
      SEED_LAST_ALERT,
      SEED_LAST_RECOVERY,
    ],
  );

  await q(
    `UPDATE webhook_purger_digest_settings SET
       stall_count_alert_enabled = true,
       stall_count_threshold     = $1,
       stall_count_window_hours  = $2,
       updated_at                = NOW()
     WHERE id = 1`,
    [SEED_THRESHOLD, SEED_WINDOW_HOURS],
  );

  const [{ id: orgId }] = await q<{ id: number }>(
    `INSERT INTO auth_organizations (name, short_code, is_active)
     VALUES ($1, $2, true) RETURNING id`,
    [`${TAG} Org`, `${TAG.slice(0, 12)}o`],
  );
  fixtures.orgId = orgId;

  const [{ id: branchId }] = await q<{ id: number }>(
    `INSERT INTO auth_branches (org_id, code, name, branch_type, is_active)
     VALUES ($1, $2, $3, 'branch', true) RETURNING id`,
    [orgId, `${TAG}-br`, `${TAG} branch`],
  );
  fixtures.branchId = branchId;

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.afterAll(async () => {
  try {
    if (fixtures.stateExisted && fixtures.stateSnapshot) {
      const s = fixtures.stateSnapshot;
      await q(
        `INSERT INTO webhook_body_purger_stall_count_alert_state
           (id, state, state_since, last_count, last_threshold,
            last_window_hours, last_alert_sent_at, last_recovery_sent_at, updated_at)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7, NOW())
         ON CONFLICT (id) DO UPDATE SET
           state                 = EXCLUDED.state,
           state_since           = EXCLUDED.state_since,
           last_count            = EXCLUDED.last_count,
           last_threshold        = EXCLUDED.last_threshold,
           last_window_hours     = EXCLUDED.last_window_hours,
           last_alert_sent_at    = EXCLUDED.last_alert_sent_at,
           last_recovery_sent_at = EXCLUDED.last_recovery_sent_at,
           updated_at            = NOW()`,
        [
          s.state,
          s.state_since,
          Number(s.last_count ?? 0),
          Number(s.last_threshold ?? 0),
          Number(s.last_window_hours ?? 0),
          s.last_alert_sent_at,
          s.last_recovery_sent_at,
        ],
      ).catch(() => undefined);
    } else {
      await q(
        `DELETE FROM webhook_body_purger_stall_count_alert_state WHERE id = 1`,
      ).catch(() => undefined);
    }

    if (fixtures.settingsExisted && fixtures.settingsSnapshot) {
      const s = fixtures.settingsSnapshot;
      await q(
        `UPDATE webhook_purger_digest_settings SET
           stall_count_alert_enabled = $1,
           stall_count_threshold     = $2,
           stall_count_window_hours  = $3,
           updated_at                = NOW()
         WHERE id = 1`,
        [
          s.stall_count_alert_enabled,
          Number(s.stall_count_threshold ?? 3),
          Number(s.stall_count_window_hours ?? 24),
        ],
      ).catch(() => undefined);
    }

    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]).catch(
        () => undefined,
      );
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [
        fixtures.branchId,
      ]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [
        fixtures.orgId,
      ]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from
    // @workspace/db and is shared across every spec in the same Playwright
    // worker. Closing it here would break every spec that runs after this
    // one. Playwright tears the worker down when the suite ends, which
    // closes the pool implicitly.
  }
});

test("admin sees the stall-count alert card with seeded alerting state and can edit threshold, window, and enable flag", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  const alertSettingsResp = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings") &&
      !r.url().includes("/stall-count") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );

  await page.goto("/admin");

  await page.getByRole("button", { name: /Purger Digest/i }).click();

  await alertSettingsResp;

  // ── 1. The card renders with the seeded "alerting" state ──────────
  const card = page.getByTestId("card-purger-stall-count-alert");
  await expect(card).toBeVisible({ timeout: 15_000 });

  const stateBadge = card.getByTestId("badge-purger-stall-count-state");
  await expect(stateBadge).toBeVisible();
  await expect(stateBadge).toHaveText("Alerting");

  const stateSince = card.getByTestId("text-purger-stall-count-state-since");
  await expect(stateSince).toBeVisible();
  await expect(stateSince).toContainText(/Since/i);

  const currentCount = card.getByTestId("text-purger-stall-count-current");
  await expect(currentCount).toBeVisible();
  await expect(currentCount).toContainText(String(SEED_COUNT));
  await expect(currentCount).toContainText(String(SEED_THRESHOLD));
  await expect(currentCount).toContainText(`${SEED_WINDOW_HOURS}`);

  const lastAlert = card.getByTestId("text-purger-stall-count-last-alert");
  await expect(lastAlert).toBeVisible();
  await expect(lastAlert).not.toContainText("Never");

  const lastRecovery = card.getByTestId(
    "text-purger-stall-count-last-recovery",
  );
  await expect(lastRecovery).toBeVisible();
  await expect(lastRecovery).not.toContainText("Never");

  // ── 2. The inline editors show the seeded settings ────────────────
  const thresholdInput = card.getByTestId("input-purger-stall-count-threshold");
  await expect(thresholdInput).toBeVisible();
  await expect(thresholdInput).toHaveValue(String(SEED_THRESHOLD));

  const windowInput = card.getByTestId(
    "input-purger-stall-count-window-hours",
  );
  await expect(windowInput).toBeVisible();
  await expect(windowInput).toHaveValue(String(SEED_WINDOW_HOURS));

  const enableSwitch = card.getByTestId("switch-purger-stall-count-enabled");
  await expect(enableSwitch).toBeVisible();
  await expect(enableSwitch).toHaveAttribute("data-state", "checked");

  // ── 3. Edit threshold, window, and enable flag ────────────────────
  const NEW_THRESHOLD = 10;
  const NEW_WINDOW = 48;

  await thresholdInput.fill(String(NEW_THRESHOLD));
  await windowInput.fill(String(NEW_WINDOW));
  await enableSwitch.click();

  const patchResp = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings/stall-count") &&
      r.request().method() === "PATCH",
    { timeout: 15_000 },
  );

  const saveBtn = card.getByTestId("button-save-purger-stall-count");
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();

  const resp = await patchResp;
  expect(resp.status()).toBe(200);

  // ── 4. Assert the success toast ───────────────────────────────────
  // `exact: true` scopes to the visible ToastDescription only; the sr-only
  // aria-live announce mirror wraps the same text in a longer "Notification
  // Saved…" string, so a non-exact match resolves to two elements.
  await expect(
    page.getByText("Stall-count alert settings updated.", { exact: true }),
  ).toBeVisible({ timeout: 10_000 });

  // ── 5. Assert the DB was updated ──────────────────────────────────
  const [updated] = await q<{
    stall_count_alert_enabled: boolean;
    stall_count_threshold: number | string;
    stall_count_window_hours: number | string;
  }>(
    `SELECT stall_count_alert_enabled, stall_count_threshold, stall_count_window_hours
       FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  expect(updated).toBeTruthy();
  expect(updated.stall_count_alert_enabled).toBe(false);
  expect(Number(updated.stall_count_threshold)).toBe(NEW_THRESHOLD);
  expect(Number(updated.stall_count_window_hours)).toBe(NEW_WINDOW);
});

test("admin sees the stall-count alert card in the healthy state with 'Never' timestamps and emerald styling", async ({
  page,
}) => {
  // Re-seed the singleton state row into the "healthy" branch with null
  // alert/recovery timestamps so the green badge + "Never" rendering path
  // is exercised (the first test left it in the "alerting" branch).
  await q(
    `UPDATE webhook_body_purger_stall_count_alert_state SET
       state                 = 'healthy',
       state_since           = $1,
       last_count            = 0,
       last_threshold        = $2,
       last_window_hours     = $3,
       last_alert_sent_at    = NULL,
       last_recovery_sent_at = NULL,
       updated_at            = NOW()
     WHERE id = 1`,
    [SEED_STATE_SINCE, SEED_THRESHOLD, SEED_WINDOW_HOURS],
  );

  await login(page, { username: USERNAME, password: PASSWORD });

  const alertSettingsResp = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings") &&
      !r.url().includes("/stall-count") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );

  await page.goto("/admin");

  await page.getByRole("button", { name: /Purger Digest/i }).click();

  await alertSettingsResp;

  // ── 1. The card renders with the seeded "healthy" state ────────────
  const card = page.getByTestId("card-purger-stall-count-alert");
  await expect(card).toBeVisible({ timeout: 15_000 });

  // ── 2. The badge shows the green "Healthy" variant ────────────────
  const stateBadge = card.getByTestId("badge-purger-stall-count-state");
  await expect(stateBadge).toBeVisible();
  await expect(stateBadge).toHaveText("Healthy");
  await expect(stateBadge).toHaveClass(/text-emerald-700/);
  await expect(stateBadge).toHaveClass(/border-emerald-300/);

  // ── 3. The status block uses the emerald styling ──────────────────
  const statusBlock = card.getByTestId("block-purger-stall-count-status");
  await expect(statusBlock).toBeVisible();
  await expect(statusBlock).toHaveClass(/border-emerald-300/);
  await expect(statusBlock).toHaveClass(/bg-emerald-50/);

  // ── 4. With null timestamps, both rows show "Never" ───────────────
  const lastAlert = card.getByTestId("text-purger-stall-count-last-alert");
  await expect(lastAlert).toBeVisible();
  await expect(lastAlert).toContainText("Never");

  const lastRecovery = card.getByTestId(
    "text-purger-stall-count-last-recovery",
  );
  await expect(lastRecovery).toBeVisible();
  await expect(lastRecovery).toContainText("Never");
});

test("the stall-count alert card rejects out-of-range threshold and window values with a destructive toast and never sends a PATCH", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  const alertSettingsResp = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings") &&
      !r.url().includes("/stall-count") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );

  await page.goto("/admin");

  await page.getByRole("button", { name: /Purger Digest/i }).click();

  await alertSettingsResp;

  const card = page.getByTestId("card-purger-stall-count-alert");
  await expect(card).toBeVisible({ timeout: 15_000 });

  const thresholdInput = card.getByTestId("input-purger-stall-count-threshold");
  const windowInput = card.getByTestId(
    "input-purger-stall-count-window-hours",
  );
  const saveBtn = card.getByTestId("button-save-purger-stall-count");

  // The validation path must short-circuit before any network call — record
  // every PATCH to the stall-count endpoint so we can assert none was sent.
  let patchCount = 0;
  page.on("request", (req) => {
    if (
      req.url().includes("/admin/webhook-purger-alert-settings/stall-count") &&
      req.method() === "PATCH"
    ) {
      patchCount++;
    }
  });

  // Capture the seeded, valid values so we can isolate one invalid field at a
  // time (handleSave validates threshold before windowHours).
  const validThreshold = await thresholdInput.inputValue();
  const validWindow = await windowInput.inputValue();

  // `exact: true` scopes to the visible ToastDescription only; the sr-only
  // aria-live announce mirror wraps the same text in a longer "Notification
  // Error…" string, so a non-exact match resolves to two elements.
  const thresholdError = page.getByText(
    "Threshold must be an integer between 1 and 1000.",
    { exact: true },
  );
  const windowError = page.getByText(
    "Window must be an integer between 1 and 168 hours.",
    { exact: true },
  );

  const dismissToast = async () => {
    const close = page.locator("[toast-close]");
    if (await close.count()) {
      await close.first().click({ force: true });
    }
  };

  // ── 1. Threshold below the allowed range (0) ──────────────────────
  await windowInput.fill(validWindow);
  await thresholdInput.fill("0");
  await expect(saveBtn).toBeEnabled();
  await saveBtn.click();
  await expect(thresholdError).toBeVisible({ timeout: 10_000 });
  await dismissToast();

  // ── 2. Window below the allowed range (0) ─────────────────────────
  await thresholdInput.fill(validThreshold);
  await windowInput.fill("0");
  await saveBtn.click();
  await expect(windowError).toBeVisible({ timeout: 10_000 });
  await dismissToast();

  // ── 3. Threshold above the allowed range (1001) ───────────────────
  await windowInput.fill(validWindow);
  await thresholdInput.fill("1001");
  await saveBtn.click();
  await expect(thresholdError).toBeVisible({ timeout: 10_000 });
  await dismissToast();

  // ── 4. Window above the allowed range (169) ───────────────────────
  await thresholdInput.fill(validThreshold);
  await windowInput.fill("169");
  await saveBtn.click();
  await expect(windowError).toBeVisible({ timeout: 10_000 });
  await dismissToast();

  // ── 5. No PATCH should ever have left the page ────────────────────
  await page.waitForTimeout(500);
  expect(patchCount).toBe(0);

  // ── 6. The DB still holds the seeded values (nothing was persisted) ─
  const [unchanged] = await q<{
    stall_count_threshold: number | string;
    stall_count_window_hours: number | string;
  }>(
    `SELECT stall_count_threshold, stall_count_window_hours
       FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  expect(Number(unchanged.stall_count_threshold)).toBe(Number(validThreshold));
  expect(Number(unchanged.stall_count_window_hours)).toBe(Number(validWindow));
});
