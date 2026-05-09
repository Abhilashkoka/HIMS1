import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

/**
 * Task #1333 — Playwright coverage for the Administration → Purger
 * Digest signing-secret panel. The unit + integration suites prove
 * the API rotates and re-signs correctly. This spec proves the UI
 * panel an admin actually clicks through:
 *   - opens the Purger Digest tab
 *   - reveals the masked secret
 *   - copies it via the Copy button (clipboard)
 *   - rotates it with the Rotate button
 *   - sees the input value visibly change to the freshly-minted secret
 */

const TAG = `ss${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// Pre-computed bcrypt hash for "TestPass123!" — same one used by
// webhook-admin-stall-count-alert-card.spec.ts.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
  savedSecret?: string;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Snapshot the singleton signing secret so we can put it back at the
  // end of the suite. Other specs that touch the same row should
  // continue to see whatever value they expected.
  await q(
    `ALTER TABLE webhook_purger_digest_settings
       ADD COLUMN IF NOT EXISTS alert_signing_secret TEXT NOT NULL DEFAULT ''`,
  ).catch(() => undefined);
  const cur = await q<{ alert_signing_secret: string | null }>(
    `SELECT alert_signing_secret FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  fixtures.savedSecret = cur[0]?.alert_signing_secret ?? "";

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
    if (fixtures.savedSecret !== undefined) {
      await q(
        `UPDATE webhook_purger_digest_settings
            SET alert_signing_secret = $1, updated_at = NOW()
          WHERE id = 1`,
        [fixtures.savedSecret],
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
    // pool.end() intentionally omitted — see neighbouring specs.
  }
});

test("admin can reveal, copy, and rotate the webhook signing secret", async ({
  page,
  context,
  browserName,
}) => {
  // Grant clipboard permissions so the Copy button doesn't fall back
  // to the "Select the field and copy manually." toast. Firefox/WebKit
  // do not support the Chromium-only `clipboard-read`/`clipboard-write`
  // permissions; we still exercise the click and assert the input value
  // is identical to the rotated secret in those browsers.
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }

  await login(page, { username: USERNAME, password: PASSWORD });

  const settingsResp = page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings") &&
      !r.url().includes("/stall-count") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );

  await page.goto("/admin");
  await page.getByRole("button", { name: /Purger Digest/i }).click();
  await settingsResp;

  // ── 1. The signing-secret card renders ────────────────────────────
  const card = page.getByTestId("card-purger-alert-signing-secret");
  await expect(card).toBeVisible({ timeout: 15_000 });

  const input = card.getByTestId("input-purger-alert-signing-secret");
  await expect(input).toBeVisible();

  // The secret is a non-empty value (the backend backfills one if the
  // row was created without it).
  const initialValue = await input.inputValue();
  expect(initialValue.length).toBeGreaterThan(0);
  expect(initialValue).toMatch(/^whsec_/);

  // ── 2. Reveal toggles the input type from password → text ─────────
  await expect(input).toHaveAttribute("type", "password");
  await card.getByTestId("button-toggle-signing-secret").click();
  await expect(input).toHaveAttribute("type", "text");

  // ── 3. Copy button writes the secret to the clipboard ─────────────
  // Auto-dismiss the rotate confirm() dialog if the click ever spawns
  // it for some reason; copy itself does not prompt.
  page.on("dialog", (d) => d.accept().catch(() => undefined));

  await card.getByTestId("button-copy-signing-secret").click();

  if (browserName === "chromium") {
    await expect(page.getByText(/Signing secret copied/i)).toBeVisible({
      timeout: 5_000,
    });
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toBe(initialValue);
  }

  // ── 4. Rotate replaces the input value with a freshly-minted one ──
  const rotateResp = page.waitForResponse(
    (r) =>
      r.url().includes(
        "/admin/webhook-purger-alert-settings/rotate-secret",
      ) && r.request().method() === "POST",
    { timeout: 15_000 },
  );

  await card.getByTestId("button-rotate-signing-secret").click();
  const resp = await rotateResp;
  expect(resp.status()).toBe(200);

  // The mutation invalidates the settings query, so wait for the
  // refresh GET to land before reading the input.
  await page.waitForResponse(
    (r) =>
      r.url().includes("/admin/webhook-purger-alert-settings") &&
      !r.url().includes("/stall-count") &&
      !r.url().includes("/rotate-secret") &&
      r.request().method() === "GET",
    { timeout: 15_000 },
  );

  await expect(page.getByText(/Signing secret rotated/i)).toBeVisible({
    timeout: 10_000,
  });

  // The input visibly re-renders with the rotated value.
  await expect(input).not.toHaveValue(initialValue, { timeout: 10_000 });
  const rotatedValue = await input.inputValue();
  expect(rotatedValue.length).toBeGreaterThan(0);
  expect(rotatedValue).toMatch(/^whsec_/);
  expect(rotatedValue).not.toBe(initialValue);

  // ── 5. The DB row matches the displayed rotated value ─────────────
  const [row] = await q<{ alert_signing_secret: string }>(
    `SELECT alert_signing_secret FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  expect(row?.alert_signing_secret).toBe(rotatedValue);
});
