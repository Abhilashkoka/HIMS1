import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1423 — end-to-end coverage for the inline amber warning the
// Administration → Purger Digest panel renders next to malformed
// Discord webhook URLs (parallel to the Slack/Teams warnings locked in
// by Task #1419).
//
// The companion vitest spec
// (`webhook-purger-alert-slack-teams-detection.test.ts`) locks in the
// server-side detection rule (`detectDiscordPathMalformed`) at the unit
// level. This Playwright spec proves the rendering survives end-to-end:
// that the server surfaces the `discordPathMalformed` flag via
// `/admin/webhook-purger-alert-settings`, and that the React panel
// actually renders the warning row with the documented
// `data-testid="warning-purger-alert-discord-path-<url>"` shape called
// out in the task. A CSS regression that hides the warning, or a
// refactor that drops the per-URL grid, would fail this spec.
//
// The per-URL warnings are rendered from the per-URL grid, which is
// built from `merged.webhookDeliveries`. The settings endpoint always
// returns one entry per configured `alert_webhook_urls` value even when
// no deliveries exist, so we can exercise the warning surface without
// actually firing a test alert — keeping the spec fast and independent
// of outbound network behaviour.

const TAG = `pw${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// Pre-computed bcrypt hash for "TestPass123!" — same value used in
// neighbouring webhook admin specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// A Discord host with a path that stops at the webhook id (drops the
// token suffix) → flagged by `detectDiscordPathMalformed`. Made unique
// per run so the per-URL grid row we assert on can't collide with a
// leftover row from another spec/dev session. The id stays numeric so
// only the missing-token rule trips it.
const DISCORD_BAD_URL = `https://discord.com/api/webhooks/1234567890${TAG.replace(
  /\D/g,
  "0",
)}`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  savedWebhookUrls?: string[];
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Defensive bootstrap — same shape neighbouring webhook admin specs
  // use, since the API server creates these lazily on first request.
  await q(
    `ALTER TABLE webhook_purger_digest_settings
       ADD COLUMN IF NOT EXISTS alert_webhook_urls TEXT[] NOT NULL DEFAULT '{}'`,
  ).catch(() => undefined);
  await q(
    `INSERT INTO webhook_purger_digest_settings (id) VALUES (1)
     ON CONFLICT (id) DO NOTHING`,
  ).catch(() => undefined);

  const cur = await q<{ alert_webhook_urls: string[] | null }>(
    `SELECT alert_webhook_urls FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  fixtures.savedWebhookUrls = cur[0]?.alert_webhook_urls ?? [];

  await q(
    `UPDATE webhook_purger_digest_settings
        SET alert_webhook_urls = $1::text[], updated_at = NOW()
      WHERE id = 1`,
    [[DISCORD_BAD_URL]],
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
    if (fixtures.savedWebhookUrls !== undefined) {
      await q(
        `UPDATE webhook_purger_digest_settings
            SET alert_webhook_urls = $1::text[], updated_at = NOW()
          WHERE id = 1`,
        [fixtures.savedWebhookUrls],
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
    // pool.end() intentionally omitted — neighbouring specs reuse it.
  }
});

test("admin sees an inline warning row for a malformed Discord URL in the Per-URL delivery grid", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  const initialSettings = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings") &&
      !r.url().includes("/send-test") &&
      !r.url().includes("/rotate-secret") &&
      !r.url().includes("/stall-count") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.goto("/admin");
  await page.getByRole("button", { name: /Purger Digest/i }).click();
  await initialSettings;

  // The Per-URL delivery grid only renders when the URL list is
  // non-empty — wait for it before asserting on row contents.
  const grid = page.getByTestId("card-purger-alert-webhook-deliveries");
  await expect(grid).toBeVisible({ timeout: 15_000 });

  // Discord row: warning is present with the documented testid shape.
  const discordRow = page.getByTestId(
    `row-purger-alert-webhook-delivery-${DISCORD_BAD_URL}`,
  );
  await expect(discordRow).toBeVisible();
  const discordWarning = page.getByTestId(
    `warning-purger-alert-discord-path-${DISCORD_BAD_URL}`,
  );
  await expect(discordWarning).toBeVisible();
  await expect(discordWarning).toContainText(/Discord URL looks incomplete/i);

  // Cross-warning negative assertion — the Discord-path warning must not
  // bleed into the Slack/Teams warning testids for the same row. This
  // catches a regression where the warnings get hoisted out of their
  // per-row, per-provider scope.
  await expect(
    page.getByTestId(`warning-purger-alert-slack-path-${DISCORD_BAD_URL}`),
  ).toHaveCount(0);
  await expect(
    page.getByTestId(`warning-purger-alert-teams-host-${DISCORD_BAD_URL}`),
  ).toHaveCount(0);
});
