import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #1323 — Browser-level coverage for the org-level delivery-alert
// thresholds card on the WebhookSubscriptions (/admin/webhooks) page.
//
// The API tests in `delivery-alert-thresholds-resolve.test.ts` and the
// REST tests for `GET|PUT /public-api/webhooks/delivery-alert-thresholds`
// already prove the resolution chain (env defaults < org overrides <
// per-subscription overrides) and the persistence + role gates. None
// of them can catch UI regressions on the org card itself: a CSS
// regression that hides the "Using env default" hint, a refactor that
// drops the Save-button disable when inputs are invalid, or a missing
// reload of the saved values into the inputs would slip through every
// existing suite.
//
// This spec exercises three end-to-end behaviours:
//
//   1. Happy path — sign in as an org_admin, open /admin/webhooks,
//      type three valid integers into the threshold inputs, click
//      Save, and assert (a) the PUT 200 actually fires, (b) the
//      success toast renders, and (c) the card reloads with the
//      persisted values (the "In effect" chip reflects them, and the
//      DB row was written with those exact integers).
//
//   2. Out-of-range validation — typing "0" into one input surfaces
//      the inline `text-delivery-alert-threshold-<field>-error`
//      message, the Save button is disabled, and no PUT request is
//      made even if a stale dirty flag would otherwise allow it. We
//      use `page.route` to fail any PUT to the thresholds endpoint
//      so a regression that drops the client-side guard fails fast
//      with a visible request count.
//
//   3. Fallback hint — clearing all three inputs and saving restores
//      the per-input "Using env default" hint text (driven by the
//      empty-string state) and the persisted overrides become null
//      on the server, so the "In effect" chip equals the platform
//      default again.

const TAG = `wsoth${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used across
// every neighbouring webhook admin spec for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  userId?: number;
} = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // The api-server lazily bootstraps webhook_org_delivery_alert_thresholds
  // on first request; create it defensively so the post-save SELECT below
  // is safe to run before the page first touches the endpoint.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_org_delivery_alert_thresholds (
      org_id              INTEGER PRIMARY KEY,
      consec_failures     INTEGER,
      failure_hours       INTEGER,
      cooldown_hours      INTEGER,
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by_user_id  INTEGER
    );
  `).catch(() => undefined);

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
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_org_delivery_alert_thresholds WHERE org_id = $1`,
        [fixtures.orgId],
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

test("org admin can edit, save, validate and clear the org-level delivery-alert thresholds card", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });

  // Wait for the card's GET to settle so the inputs hydrate (the
  // inputs only render once `deliveryAlertThresholdsQuery.data` is
  // truthy, otherwise we'd race on a `Loading thresholds…` skeleton).
  const initialGet = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/delivery-alert-thresholds") &&
      r.request().method() === "GET",
    { timeout: 20_000 },
  );
  await page.goto("/admin/webhooks");
  await initialGet;

  const card = page.getByTestId("delivery-alert-thresholds-card");
  await expect(card).toBeVisible({ timeout: 15_000 });

  const consec = page.getByTestId("input-delivery-alert-threshold-consec");
  const hours = page.getByTestId("input-delivery-alert-threshold-hours");
  const cooldown = page.getByTestId("input-delivery-alert-threshold-cooldown");
  const save = page.getByTestId("button-save-delivery-alert-thresholds");

  // ── Baseline: no overrides yet, so every input shows the
  // "Using env default" hint that the test re-asserts at the end. ─────
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-using-default"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-hours-using-default"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-cooldown-using-default"),
  ).toBeVisible();
  await expect(save).toBeDisabled();

  // ── 1. Happy path: type three valid integers, save, assert reload ─
  await consec.fill("7");
  await hours.fill("12");
  await cooldown.fill("6");

  // "Using env default" hint goes away once the input has a value.
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-using-default"),
  ).toHaveCount(0);

  const putResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/delivery-alert-thresholds") &&
      r.request().method() === "PUT",
    { timeout: 15_000 },
  );
  // The mutation invalidates the same query on success, so a GET
  // fires again. We wait on it so the rehydrate effect has run before
  // we assert the input values are still the ones we typed.
  const refetch = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/delivery-alert-thresholds") &&
      r.request().method() === "GET",
    { timeout: 15_000 },
  );

  await expect(save).toBeEnabled();
  await save.click();

  const put = await putResp;
  expect(put.status()).toBe(200);
  const putBody = (await put.request().postDataJSON()) as {
    consecFailures: number | null;
    failureHours: number | null;
    cooldownHours: number | null;
  };
  expect(putBody).toEqual({
    consecFailures: 7,
    failureHours: 12,
    cooldownHours: 6,
  });
  await refetch;

  // Success toast renders.
  await expect(
    page.getByText(/Org-level alert thresholds saved/i),
  ).toBeVisible({ timeout: 10_000 });

  // Inputs reflect the persisted values after the rehydrate effect.
  await expect(consec).toHaveValue("7");
  await expect(hours).toHaveValue("12");
  await expect(cooldown).toHaveValue("6");
  // "In effect" chip swapped from the env defaults to our overrides.
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-effective"),
  ).toHaveText("7");
  await expect(
    page.getByTestId("text-delivery-alert-threshold-hours-effective"),
  ).toHaveText("12h");
  await expect(
    page.getByTestId("text-delivery-alert-threshold-cooldown-effective"),
  ).toHaveText("6h");

  // Server-side: the override row carries the same integers.
  const persisted = await q<{
    consec_failures: number | null;
    failure_hours: number | null;
    cooldown_hours: number | null;
  }>(
    `SELECT consec_failures, failure_hours, cooldown_hours
       FROM webhook_org_delivery_alert_thresholds WHERE org_id = $1`,
    [fixtures.orgId!],
  );
  expect(persisted[0]).toBeTruthy();
  expect(persisted[0]!.consec_failures).toBe(7);
  expect(persisted[0]!.failure_hours).toBe(12);
  expect(persisted[0]!.cooldown_hours).toBe(6);

  // Save button goes back to disabled now that the dirty flag was
  // cleared by the successful save.
  await expect(save).toBeDisabled();

  // ── 2. Out-of-range entry shows the inline error and doesn't hit
  // the API. We intercept PUTs to the endpoint with a fail-route so
  // any leak past the client-side guard would surface as an aborted
  // request rather than a silent 400 on the server. ─────────────────
  let putCount = 0;
  await page.route(
    "**/public-api/webhooks/delivery-alert-thresholds",
    (route) => {
      if (route.request().method() === "PUT") {
        putCount += 1;
        // Abort so a regression is loudly visible in test logs
        // alongside the `putCount` assertion below.
        void route.abort("failed");
        return;
      }
      void route.continue();
    },
  );

  await consec.fill("0");
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-error"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-error"),
  ).toContainText(/whole number/i);
  await expect(consec).toHaveAttribute("aria-invalid", "true");
  // Save is disabled while any field is invalid, even though the form
  // is dirty.
  await expect(save).toBeDisabled();

  // Force-click in case the disabled gate ever regressed: even a
  // direct click must not produce a PUT.
  await save.click({ force: true }).catch(() => undefined);
  // Give any leaked request a moment to fire before we assert.
  await page.waitForTimeout(500);
  expect(putCount).toBe(0);

  // ── 2b. Above-max entry (Task #1411): the server caps each field at
  // a hard maximum (consecFailures ≤ 1000, failureHours/cooldownHours
  // ≤ 720). Typing a value above the cap must surface the same inline
  // `text-delivery-alert-threshold-<field>-error` element with an
  // "≤ <max>" message, keep Save disabled, and never reach the API. ───
  await consec.fill("5000");
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-error"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-error"),
  ).toContainText("≤ 1000");
  await expect(consec).toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeDisabled();
  // Reset this field; exercise the window + cooldown caps too.
  await consec.fill("7");

  await hours.fill("9999");
  await expect(
    page.getByTestId("text-delivery-alert-threshold-hours-error"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-hours-error"),
  ).toContainText("≤ 720");
  await expect(hours).toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeDisabled();
  await hours.fill("12");

  await cooldown.fill("721");
  await expect(
    page.getByTestId("text-delivery-alert-threshold-cooldown-error"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-cooldown-error"),
  ).toContainText("≤ 720");
  await expect(cooldown).toHaveAttribute("aria-invalid", "true");
  await expect(save).toBeDisabled();

  // Force-click again with an above-max value present: still no PUT.
  await save.click({ force: true }).catch(() => undefined);
  await page.waitForTimeout(500);
  expect(putCount).toBe(0);

  await page.unroute("**/public-api/webhooks/delivery-alert-thresholds");

  // ── 3. Clearing all three restores the "Using env default" hint
  // text on every input and persists nulls on the server. ─────────────
  await consec.fill("");
  await hours.fill("");
  await cooldown.fill("");

  // No error and no value → fallback hint reappears immediately.
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-using-default"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-hours-using-default"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-cooldown-using-default"),
  ).toBeVisible();

  const clearPut = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/delivery-alert-thresholds") &&
      r.request().method() === "PUT",
    { timeout: 15_000 },
  );
  const clearRefetch = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/delivery-alert-thresholds") &&
      r.request().method() === "GET",
    { timeout: 15_000 },
  );

  await expect(save).toBeEnabled();
  await save.click();
  const clearResp = await clearPut;
  expect(clearResp.status()).toBe(200);
  const clearBody = (await clearResp.request().postDataJSON()) as {
    consecFailures: number | null;
    failureHours: number | null;
    cooldownHours: number | null;
  };
  expect(clearBody).toEqual({
    consecFailures: null,
    failureHours: null,
    cooldownHours: null,
  });
  await clearRefetch;

  // Server-side: the override row's columns are NULL.
  const cleared = await q<{
    consec_failures: number | null;
    failure_hours: number | null;
    cooldown_hours: number | null;
  }>(
    `SELECT consec_failures, failure_hours, cooldown_hours
       FROM webhook_org_delivery_alert_thresholds WHERE org_id = $1`,
    [fixtures.orgId!],
  );
  // The row may have been upserted with all-nulls or deleted entirely
  // depending on the service's normalisation strategy — both shapes
  // mean "fall back to env defaults".
  if (cleared.length > 0) {
    expect(cleared[0]!.consec_failures).toBeNull();
    expect(cleared[0]!.failure_hours).toBeNull();
    expect(cleared[0]!.cooldown_hours).toBeNull();
  }

  // Inputs stay blank and the "Using env default" hint is back on
  // every field — the actual UX assertion this whole spec exists for.
  await expect(consec).toHaveValue("");
  await expect(hours).toHaveValue("");
  await expect(cooldown).toHaveValue("");
  await expect(
    page.getByTestId("text-delivery-alert-threshold-consec-using-default"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-hours-using-default"),
  ).toBeVisible();
  await expect(
    page.getByTestId("text-delivery-alert-threshold-cooldown-using-default"),
  ).toBeVisible();
});
