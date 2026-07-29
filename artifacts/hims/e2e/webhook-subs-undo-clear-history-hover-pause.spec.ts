import { test, expect, type Page, type Locator } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { toastLocator } from "./_helpers/toast";

// Task #1443 — real-browser coverage for the Undo toast's pause-on-hover
// behaviour on the WebhookSubscriptions Default-view history clear flow.
//
// Task #576 already pins the hover/focus pause logic with Vitest + jsdom,
// but jsdom doesn't dispatch real mouseenter/mouseleave the way a browser
// does — the unit tests have to fire those events by hand. The failure
// mode those tests can't catch is the pause listener's "closest toast
// root" traversal: `<UndoCountdownAction>` walks up from the action
// button to the nearest `[role="status"]` / `[role="alert"]` / `<li>` and
// binds hover/focus listeners there. In a real Radix Toast DOM the
// visible toast root is a `<li data-state="open">` that does NOT carry
// role="status" (the role="status" node is an sr-only announce mirror
// portalled elsewhere and unmounted ~1s after open), so the traversal
// must fall through to the `<li>`. This spec drives a genuine mouse over
// that real `<li>` and proves both timers actually freeze — the exact
// thing jsdom can't exercise.
//
// Flow under test:
//   1. Seed a couple of Default-view history rows directly in the DB so
//      the "Clear history" affordance renders and the server-side DELETE
//      stages an undo token (the toast's Undo button only mounts when
//      the clear removed something AND a token came back).
//   2. Open the Manage views dialog, clear the history, confirm.
//   3. Hover the resulting toast, wait PAST the auto-dismiss window, and
//      assert the toast is still visible and the "Undo (Ns)" label has
//      not advanced (both the visible countdown and the paired
//      auto-dismiss are held).
//   4. Move the mouse away, assert the countdown resumes (the label
//      advances downward) and eventually reaches the disabled "Expired"
//      terminal state.

const TAG = `whucp${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// A pre-seeded personal saved view exists purely so the "Manage views"
// button renders — the toolbar gates that affordance behind
// `savedViews.length > 0`. The name carries the tag so a leaked row from
// a previous run can't collide.
const SEED_VIEW_NAME = `seed ${TAG}`;

// UNDO_COUNTDOWN_SECONDS = 11, UNDO_TOAST_DISMISS_MS = 12_000 in
// undo-countdown-action.tsx. We wait comfortably past the 12s dismiss
// window while hovering to prove the pause holds even beyond the point
// where the toast would otherwise have auto-closed.
const DISMISS_MS = 12_000;
const HOLD_PAST_DISMISS_MS = DISMISS_MS + 3_000;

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

  // Bootstrap the Default-view tables ourselves so the SQL seed below
  // doesn't race the API server's lazy bootstrap on the very first
  // request. Schema mirrors the service's own bootstrap in
  // artifacts/api-server/src/services/public-api/default-view.ts — only
  // the columns this spec's seed / clear touch are required here.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_saved_views (
      org_id        INTEGER NOT NULL,
      user_id       INTEGER NOT NULL,
      name          TEXT    NOT NULL,
      sub_sort      TEXT,
      min_mb        TEXT NOT NULL DEFAULT '',
      min_rows      TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      sort_order    INTEGER NOT NULL DEFAULT 0,
      scope         TEXT NOT NULL DEFAULT 'user',
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_default_view_history (
      id BIGSERIAL PRIMARY KEY,
      org_id        INTEGER NOT NULL,
      user_id       INTEGER NOT NULL,
      sub_sort      TEXT,
      min_mb        TEXT NOT NULL DEFAULT '',
      min_rows      TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      page_size     INTEGER NOT NULL DEFAULT 20,
      device_label  TEXT,
      set_at        TIMESTAMPTZ,
      archived_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const [{ id: userId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;

  // Seed one personal saved view so the "Manage views" button renders
  // (the toolbar gates that button behind a non-empty savedViews list).
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'user')`,
    [orgId, userId, SEED_VIEW_NAME, "rows_desc", "1", "1", ""],
  );

  // Seed two archived defaults so the history list renders the "Clear
  // history" affordance AND the server-side clear removes >0 rows and
  // hands back an undo token (the precondition for the Undo toast).
  for (let i = 0; i < 2; i++) {
    await q(
      `INSERT INTO webhook_default_view_history
         (org_id, user_id, sub_sort, min_mb, min_rows, sub_url_query,
          page_size, device_label, set_at, archived_at)
       VALUES ($1, $2, $3, '', '', $4, 25, $5,
               NOW() - ($6 || ' minutes')::interval,
               NOW() - ($7 || ' minutes')::interval)`,
      [
        orgId,
        userId,
        i === 0 ? "bytes_desc" : "rows_desc",
        `${TAG}-${i}`,
        `${TAG} device ${i}`,
        String((i + 1) * 20),
        String((i + 1) * 10),
      ],
    );
  }
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_default_view_undo_staging WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_default_view_history WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_default_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`,
        [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`,
        [fixtures.userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`,
        [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from
    // @workspace/db shared across every spec in the same Playwright
    // worker. Closing it here would break every spec that runs after
    // this one; Playwright tears the worker (and pool) down at the end.
  }
});

// Extract the integer N from an "Undo (Ns)" label. Returns null when the
// button is showing anything else (e.g. "Expired").
function parseUndoSeconds(text: string | null): number | null {
  const m = (text ?? "").match(/Undo \((\d+)s\)/);
  return m ? Number(m[1]) : null;
}

// Trigger the cleared-history Undo toast and return the toast's undo
// button locator once it is visible and showing a live "Undo (Ns)"
// label.
async function triggerClearHistoryUndoToast(page: Page): Promise<Locator> {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // The toolbar has to settle and the seeded saved view must hydrate so
  // the Manage views button is mountable.
  await expect(page.getByTestId("button-set-default-view"))
    .toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${SEED_VIEW_NAME}`))
    .toBeVisible({ timeout: 10_000 });

  // Open the Manage views dialog — its history query is gated on the
  // dialog being open, so this is what fetches the seeded rows.
  const historyResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "GET",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-saved-views").click();
  expect((await historyResp).status()).toBe(200);

  // The history block renders with the two seeded rows; the "Clear
  // history" link only shows while rows.length > 0.
  const historyBlock = page.getByTestId("block-default-view-history");
  await expect(historyBlock).toBeVisible({ timeout: 10_000 });
  await expect(
    historyBlock.locator('[data-testid^="row-default-view-history-"]'),
  ).toHaveCount(2, { timeout: 10_000 });

  // Open the confirm dialog and confirm the wipe. The DELETE stages the
  // undo token that the toast's Undo button replays.
  await page.getByTestId("button-clear-default-view-history").click();
  await expect(page.getByTestId("dialog-confirm-clear-default-view-history"))
    .toBeVisible({ timeout: 10_000 });

  const clearResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/default-view/history")
      && r.request().method() === "DELETE",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-confirm-clear-default-view-history").click();
  expect((await clearResp).status()).toBe(200);

  // The success toast mounts the countdown Undo button.
  const undoBtn = page.getByTestId("button-undo-clear-default-view-history");
  await expect(undoBtn).toBeVisible({ timeout: 10_000 });
  await expect(undoBtn).toHaveText(/Undo \(\d+s\)/, { timeout: 10_000 });
  return undoBtn;
}

test("hovering the cleared-history Undo toast freezes the countdown past the auto-dismiss window, then resumes to Expired on mouseleave", async ({
  page,
}) => {
  const undoBtn = await triggerClearHistoryUndoToast(page);

  // The visible toast root is the Radix `<li data-state="open">` that
  // wraps this toast (see the traversal note at the top of the file).
  const toast = toastLocator(page, "Default view history cleared");
  await expect(toast).toBeVisible({ timeout: 10_000 });

  // ── Hover the real toast with the real mouse ─────────────────────
  // This is the step jsdom can't reproduce: a genuine mouseenter on the
  // `<li>` the pause listener bound to via closest-root traversal.
  await toast.hover();

  // The pause cue flips on in lockstep with the held timer, proving the
  // hover reached the listener bound on the toast root.
  await expect(undoBtn).toHaveAttribute("data-paused", "true", {
    timeout: 5_000,
  });

  // Capture the frozen second. Once paused, the next tick returns early
  // without decrementing, so the label is stable from here.
  const frozenSeconds = parseUndoSeconds(await undoBtn.textContent());
  expect(frozenSeconds).not.toBeNull();

  // ── Wait PAST the auto-dismiss window while still hovering ────────
  // Without the pause the toast would have auto-closed by now (12s), and
  // the countdown would have advanced well below `frozenSeconds`. Both
  // timers are held, so neither happens.
  await page.waitForTimeout(HOLD_PAST_DISMISS_MS);

  // Toast is still on screen (auto-dismiss was held)…
  await expect(toast).toBeVisible();
  await expect(undoBtn).toBeVisible();
  await expect(undoBtn).toHaveAttribute("data-paused", "true");
  // …and the visible countdown has not advanced a single second.
  expect(parseUndoSeconds(await undoBtn.textContent())).toBe(frozenSeconds);

  // ── Move the mouse away → both timers resume ─────────────────────
  await page.mouse.move(2, 2);

  // The pause cue clears the moment the pointer leaves the toast.
  await expect(undoBtn).not.toHaveAttribute("data-paused", "true", {
    timeout: 5_000,
  });

  // The countdown resumes: the label advances downward below the value
  // it was frozen at.
  await expect
    .poll(async () => parseUndoSeconds(await undoBtn.textContent()), {
      timeout: 10_000,
    })
    .toBeLessThan(frozenSeconds as number);

  // …and eventually reaches the disabled "Expired" terminal state once
  // the residual countdown elapses.
  await expect(undoBtn).toHaveText("Expired", { timeout: 20_000 });
  await expect(undoBtn).toBeDisabled();
});
