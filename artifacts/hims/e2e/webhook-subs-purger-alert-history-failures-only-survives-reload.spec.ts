import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1421 — Browser-level companion to the Vitest coverage landed by
// Task #1361 (and the per-admin persistence keying added by Task #1399).
//
// Task #1361 pinned, in isolation with a mocked storage, that the per-URL
// delivery-history "Failures only" toggle is backed by localStorage.
// Nothing exercises the real wiring end-to-end: a regression in how the
// Administration page mounts PurgerAlertTab, or in how the storage key is
// read on a *cold* start, would slip through the component test but break
// the live triage workflow.
//
// The persisted key is per-admin:
//   `hims:purger-alert:history-failures-only:<userId>`  (value "1" = on)
// (Task #1399 keyed it by user id; the original Task #1361 key was the
// unsuffixed `hims:purger-alert:history-failures-only`.) This spec cleans
// up *any* key under that prefix before and after so nothing leaks
// between runs.
//
// What this spec proves, against the real Express + Postgres + Vite stack:
//   1. Open the per-URL history dialog and flip "Failures only" ON; wait
//      for the success=false refetch so we know the preference is set.
//   2. `page.reload()` — a true browser reload that drops all in-memory
//      React state but keeps localStorage.
//   3. Reopen the dialog. Assert the switch is STILL checked AND that the
//      very first /admin/webhook-purger-alert-deliveries request fired
//      after the reload already carries `success=false` — i.e. the cold
//      mount read the stored preference before the first fetch, not after.

const TAG = `fo${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// Pre-computed bcrypt hash for "TestPass123!" — same value reused by the
// neighbouring webhook admin specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Distinctive per-run URL so the seeded rows don't collide with any URLs
// already present in the dev DB.
const URL_A = `https://example.com/__pad1421__/${TAG}`;

const FAILURES = 3;
const SUCCESSES = 5;

// Prefix shared by both the legacy unsuffixed key and the per-admin key.
const STORAGE_KEY_PREFIX = "hims:purger-alert:history-failures-only";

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

async function seedDelivery(opts: {
  url: string;
  kind: "stall" | "consecutive_failures" | "recovery" | "test";
  success: boolean;
  statusCode: number | null;
  error: string | null;
  minAgo: number;
}) {
  await q(
    `INSERT INTO webhook_purger_alert_delivery
       (url, purger, kind, success, status_code, error, sent_at)
     VALUES
       ($1, 'delivery_body', $2, $3, $4, $5,
        NOW() - ($6 || ' minutes')::interval)`,
    [opts.url, opts.kind, opts.success, opts.statusCode, opts.error, opts.minAgo],
  );
}

// Remove every localStorage entry under the failures-only prefix (legacy
// unsuffixed key + any per-admin keys) so a stored preference never leaks
// across runs in either direction.
async function clearFailuresOnlyKeys(page: Page): Promise<void> {
  await page
    .evaluate((prefix) => {
      try {
        const doomed: string[] = [];
        for (let i = 0; i < window.localStorage.length; i++) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith(prefix)) doomed.push(k);
        }
        for (const k of doomed) window.localStorage.removeItem(k);
      } catch {
        // Storage unavailable — nothing to clean.
      }
    }, STORAGE_KEY_PREFIX)
    .catch(() => undefined);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // Defensive bootstrap of the singleton settings row + array column.
  // Identical to neighbouring webhook admin specs because the API server
  // only materialises these lazily.
  await q(
    `ALTER TABLE webhook_purger_digest_settings
       ADD COLUMN IF NOT EXISTS alert_webhook_urls TEXT[] NOT NULL DEFAULT '{}'`,
  ).catch(() => undefined);
  await q(
    `INSERT INTO webhook_purger_digest_settings (id) VALUES (1)
     ON CONFLICT (id) DO NOTHING`,
  ).catch(() => undefined);

  // Snapshot the existing webhook URL list so we can restore it after the
  // run — the dev DB may have unrelated URLs configured.
  const cur = await q<{ alert_webhook_urls: string[] | null }>(
    `SELECT alert_webhook_urls FROM webhook_purger_digest_settings WHERE id = 1`,
  );
  fixtures.savedWebhookUrls = cur[0]?.alert_webhook_urls ?? [];

  // Make sure our URL is in the saved list so PurgerAlertTab renders the
  // Per-URL grid row (and therefore the "view history" button). Append to
  // the existing list to avoid disturbing other configured URLs.
  const merged = Array.from(
    new Set([...(fixtures.savedWebhookUrls ?? []), URL_A]),
  );
  await q(
    `UPDATE webhook_purger_digest_settings
        SET alert_webhook_urls = $1::text[], updated_at = NOW()
      WHERE id = 1`,
    [merged],
  );

  // Seed a deterministic failures/successes mix for URL_A so the dialog
  // has rows to filter and the success=false refetch visibly shrinks the
  // list. Failures are older, successes newer — all inside the default
  // limit=20 window the dialog opens with.
  for (let i = 0; i < FAILURES; i++) {
    await seedDelivery({
      url: URL_A,
      kind: "stall",
      success: false,
      statusCode: 500,
      error: `HTTP 500: fail-${i}`,
      minAgo: 200 + i,
    });
  }
  for (let i = 0; i < SUCCESSES; i++) {
    await seedDelivery({
      url: URL_A,
      kind: "recovery",
      success: true,
      statusCode: 200,
      error: null,
      minAgo: 100 - i,
    });
  }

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
    // Targeted clean-up of the rows our run seeded — URL_A is unique per
    // run so an exact `url =` match is safe.
    await q(`DELETE FROM webhook_purger_alert_delivery WHERE url = $1`, [
      URL_A,
    ]).catch(() => undefined);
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
    // pool.end() intentionally omitted — see the neighbouring specs.
  }
});

/**
 * Navigate to the Purger Digest tab, wait for the settings GET that
 * populates the seeded webhook URLs, and open the per-URL history dialog
 * for URL_A. Assumes the caller is already signed in.
 */
async function openHistoryDialog(page: Page): Promise<void> {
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

  const historyButton = page.getByTestId(
    `button-purger-alert-webhook-history-${URL_A}`,
  );
  await expect(historyButton).toBeVisible({ timeout: 15_000 });
  await historyButton.click();

  const dialog = page.getByTestId("dialog-purger-alert-webhook-history");
  await expect(dialog).toBeVisible();
  await expect(
    page.getByTestId("text-purger-alert-webhook-history-url"),
  ).toHaveText(URL_A);
}

test("the 'Failures only' history toggle survives a real page reload and the first deliveries fetch after reload already filters by success=false", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  // Start from a clean slate so a leftover preference can't mask a
  // regression (the toggle must default to OFF on a cold mount).
  await clearFailuresOnlyKeys(page);

  const rows = page.locator(
    '[data-testid^="row-purger-alert-webhook-history-"]',
  );
  const switchEl = page.getByTestId(
    "switch-purger-alert-webhook-history-failures-only",
  );

  try {
    // ── 1. Open the dialog; the toggle defaults to OFF (full window). ──
    await openHistoryDialog(page);
    await expect(switchEl).not.toBeChecked();
    await expect(rows).toHaveCount(FAILURES + SUCCESSES);

    // ── 2. Flip "Failures only" ON and wait for the success=false
    //       refetch so we know the preference has been written. ────────
    const failuresOnlyFetch = page.waitForResponse(
      (r) =>
        r
          .url()
          .includes(
            `/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}`,
          ) &&
        r.url().includes("success=false") &&
        r.request().method() === "GET",
      { timeout: 20_000 },
    );
    await switchEl.click();
    const failuresOnlyResp = await failuresOnlyFetch;
    expect(failuresOnlyResp.status()).toBe(200);
    await expect(switchEl).toBeChecked();
    await expect(rows).toHaveCount(FAILURES);

    // ── 3. A real browser reload — drops all in-memory React state but
    //       keeps localStorage. The dialog closes on reload. ───────────
    await page.reload();

    // Capture the FIRST deliveries request fired after the reload. If the
    // cold mount read the stored preference before the first fetch, this
    // request already carries success=false. A regression that read the
    // key only after the initial unfiltered fetch would make the first
    // request lack success=false and fail this assertion.
    const firstFetchAfterReload = page.waitForRequest(
      (r) =>
        r
          .url()
          .includes(
            `/admin/webhook-purger-alert-deliveries?url=${encodeURIComponent(URL_A)}`,
          ) && r.method() === "GET",
      { timeout: 20_000 },
    );

    // ── 4. Reopen the dialog and assert the switch rehydrated as ON. ──
    await openHistoryDialog(page);

    const firstReq = await firstFetchAfterReload;
    expect(firstReq.url()).toContain("success=false");

    await expect(switchEl).toBeChecked();
    await expect(rows).toHaveCount(FAILURES);
  } finally {
    // ── Clean up the stored preference so it can't leak into other
    //    specs / future runs sharing this origin. ─────────────────────
    await clearFailuresOnlyKeys(page);
  }
});
