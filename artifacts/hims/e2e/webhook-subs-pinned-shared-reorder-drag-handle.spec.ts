import { test, expect, type Page } from "@playwright/test";
import { login } from "./_helpers/auth";
import { pool } from "@workspace/db";

// End-to-end coverage for the per-user pinned-shared reorder flow as
// driven through the DRAG HANDLE itself (Task #347), rather than the
// Move-up/Move-down arrow buttons that
// `webhook-subs-pinned-shared-reorder.spec.ts` already locks in.
//
// Why a separate spec: the arrow buttons and the drag handle land in
// the same `reorderPinnedSharedDraft` helper, so a regression in the
// shared mutation path is already caught by the arrow spec. What's
// NOT caught there is a regression in the drag-handle wiring itself —
// the dnd-kit-style HTML5 drag listeners on the handle button, the
// `onDragOver`/`onDrop` on the row, and the keyboard pickup/drop
// state machine on the handle (Space + arrows + Space). A future
// refactor that breaks any of those (e.g. drops the `draggable`
// attribute, swaps the keyboard handler, or rewires the row's drop
// target) would silently pass the arrow spec but ship broken to
// drag-handle users.
//
//   1. Keyboard drag: focus the drag handle for Charlie (idx 2),
//      press Space to pick up, ArrowUp twice to slide up to idx 0,
//      Space to drop. Save and the chip row reflects the new order
//      [Charlie, Alpha, Bravo] both immediately and after a reload
//      that has cleared the localStorage write-through cache (so the
//      post-reload chip order can ONLY come from the server).
//
//   2. Mouse drag: synthesise the HTML5 dragstart→dragover→drop
//      sequence on the drag handle button + the destination row.
//      Playwright's `mouse.move`/`mouse.down`/`mouse.up` doesn't
//      enter a real OS drag session under headless Chromium (no
//      pointer capture), so we dispatch the DragEvent objects
//      directly — the same trick the chip-drop-line spec uses.
//      Drag Alpha (idx 0) onto Charlie's row (idx 2), commit the
//      drop, save, and assert chip row [Bravo, Charlie, Alpha]
//      (matching `arrayMove(0, 2)` semantics that
//      `reorderPinnedSharedDraft` runs internally) both immediately
//      and after a clean reload.

const TAG = `whpsdh${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash every other
// webhook spec uses so the seeded test password stays consistent
// across the suite.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
// Three views (rather than two) so a single move can land at a
// non-adjacent slot — that's what proves the drag/drop and the
// keyboard arrows actually traverse the list rather than just
// swapping neighbours. Lexical Alpha < Bravo < Charlie keeps the
// pre-test bucket order deterministic if the test ever fell back
// to name-sorted output.
const VIEW_ALPHA = `Alpha ${TAG}`;
const VIEW_BRAVO = `Bravo ${TAG}`;
const VIEW_CHARLIE = `Charlie ${TAG}`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminUserId?: number;
  subscriptionId?: number;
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

  // Create the webhook tables before seeding rows in case Playwright
  // wins the race against the API server's lazy bootstrap on first
  // hit. Mirrors `webhook-subs-pinned-shared-reorder.spec.ts`.
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id BIGSERIAL PRIMARY KEY, org_id INTEGER NOT NULL,
      branch_id INTEGER, url TEXT NOT NULL, secret TEXT NOT NULL,
      event_types TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_by INTEGER
    );
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_saved_views (
      id           BIGSERIAL PRIMARY KEY,
      org_id       INTEGER NOT NULL,
      user_id      INTEGER NOT NULL,
      name         TEXT NOT NULL,
      sub_sort     TEXT,
      min_mb       TEXT NOT NULL DEFAULT '',
      min_rows     TEXT NOT NULL DEFAULT '',
      sub_url_query TEXT NOT NULL DEFAULT '',
      sort_order   INTEGER NOT NULL DEFAULT 0,
      scope        TEXT NOT NULL DEFAULT 'user',
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_prefs (
      org_id          INTEGER     NOT NULL,
      user_id         INTEGER     NOT NULL,
      name            TEXT        NOT NULL,
      hidden          BOOLEAN     NOT NULL DEFAULT false,
      pinned_at       TIMESTAMPTZ,
      pin_sort_order  INTEGER,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
  `);

  // org_admin so the caller can author shared chips. Pinning itself
  // is per-user and works for any role that can see the chips, but
  // we want the seeding to happen via the org admin who owns the
  // shared rows.
  const [{ id: adminUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.adminUserId = adminUserId;

  // One subscription so the page renders a non-empty Active
  // subscriptions card. The reorder behaviour is independent of
  // subscription state, but a non-empty page is friendlier to
  // interact with and matches what an admin would actually see.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, `https://example.invalid/${TAG}/hook`, `whsec_${TAG}`, `{patient.created}`, adminUserId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Seed three SHARED chips authored by the admin. Doing this
  // directly in SQL — rather than driving the Save-view dialog three
  // times — keeps the spec focused on the reorder flow (the upsert
  // path is already covered by webhook-subs-saved-views-collision
  // and the arrow-button spec).
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 0)`,
    [orgId, adminUserId, VIEW_ALPHA, "bytes_desc", "1.0", "", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 1)`,
    [orgId, adminUserId, VIEW_BRAVO, "rows_desc", "", "5", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 2)`,
    [orgId, adminUserId, VIEW_CHARLIE, "bytes_desc", "", "10", ""],
  );
});

// Reset the caller's pinned-shared order to [Alpha, Bravo, Charlie]
// before each test. We seed straight into webhook_shared_view_prefs
// (rather than clicking the Pin button at the start of every test)
// so each test starts from an identical, known DB baseline regardless
// of which test ran before it. ON CONFLICT lets the previous test's
// reordered values be overwritten in place — the per-user PK on
// `(org_id, user_id, name)` makes this an in-place upsert.
test.beforeEach(async () => {
  if (!fixtures.orgId || !fixtures.adminUserId) return;
  for (const [name, sortOrder] of [
    [VIEW_ALPHA, 0],
    [VIEW_BRAVO, 1],
    [VIEW_CHARLIE, 2],
  ] as const) {
    await q(
      `INSERT INTO webhook_shared_view_prefs
         (org_id, user_id, name, hidden, pinned_at, pin_sort_order)
       VALUES ($1, $2, $3, false, NOW(), $4)
       ON CONFLICT (org_id, user_id, name) DO UPDATE
       SET hidden = EXCLUDED.hidden,
           pinned_at = EXCLUDED.pinned_at,
           pin_sort_order = EXCLUDED.pin_sort_order,
           updated_at = NOW()`,
      [fixtures.orgId, fixtures.adminUserId, name, sortOrder],
    );
  }
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_shared_view_prefs WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    if (fixtures.adminUserId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [fixtures.adminUserId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [fixtures.adminUserId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.adminUserId]).catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Returns the chip names from the chip row, in document order,
// filtered to the seeded TAG so chips left behind by neighbouring
// suites in the same dev DB can't pollute the assertion. Mirrors the
// helper in `webhook-subs-pinned-shared-reorder.spec.ts`.
async function chipRowOrder(page: Page): Promise<string[]> {
  return page.evaluate((tag: string) => {
    const out: string[] = [];
    const els = document.querySelectorAll<HTMLElement>(
      '[data-testid^="chip-saved-view-"]',
    );
    els.forEach((el) => {
      const t = el.getAttribute("data-testid") ?? "";
      const name = t.replace(/^chip-saved-view-/, "");
      if (name.includes(tag)) out.push(name);
    });
    return out;
  }, TAG);
}

// Same idea but for the Manage views dialog's pinned-shared block.
async function pinnedSharedDialogOrder(page: Page): Promise<string[]> {
  return page.evaluate((tag: string) => {
    const out: string[] = [];
    const els = document.querySelectorAll<HTMLElement>(
      '[data-testid^="row-pinned-shared-view-"]',
    );
    els.forEach((el) => {
      const t = el.getAttribute("data-testid") ?? "";
      const name = t.replace(/^row-pinned-shared-view-/, "");
      if (name.includes(tag)) out.push(name);
    });
    return out;
  }, TAG);
}

// Open the Manage views dialog from a freshly-loaded page, wait for
// the pinned-shared block to render with the [Alpha, Bravo, Charlie]
// baseline, and confirm the chip row matches it. Shared by both
// tests so the pre-condition guard is identical.
async function openDialogAtBaseline(page: Page): Promise<void> {
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_ALPHA}`)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_BRAVO}`)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_CHARLIE}`)).toBeVisible({ timeout: 10_000 });
  // All three should be marked as pinned for the calling admin (the
  // beforeEach seeded `pinned_at` and `pin_sort_order` for them).
  // If the gate ever flips this catches it before the test starts
  // dispatching drag events the chip ignores.
  for (const name of [VIEW_ALPHA, VIEW_BRAVO, VIEW_CHARLIE]) {
    await expect(page.getByTestId(`chip-saved-view-${name}`)).toHaveAttribute(
      "data-pinned",
      "1",
      { timeout: 10_000 },
    );
  }
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO, VIEW_CHARLIE]);

  await page.getByTestId("button-manage-saved-views").click();
  await expect(page.getByTestId("dialog-manage-saved-views")).toBeVisible({ timeout: 5_000 });
  await expect(page.getByTestId("block-pinned-shared-views")).toBeVisible({ timeout: 5_000 });
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO, VIEW_CHARLIE]);
}

// Save the dialog and wait for the shared-prefs-order PUT to land
// with HTTP 200, then for the dialog to close and the chip row to
// match `expectedOrder`. The PUT listener is registered BEFORE the
// click so we can't miss the response. Mirrors the arrow-spec's
// commit step.
async function saveAndExpectChipRowOrder(
  page: Page,
  expectedOrder: string[],
): Promise<void> {
  const reorderResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/shared-prefs-order")
      && r.request().method() === "PUT",
    { timeout: 10_000 },
  );
  await page.getByTestId("button-manage-views-save").click();
  const resp = await reorderResp;
  expect(resp.status()).toBe(200);
  await expect(page.getByTestId("dialog-manage-saved-views")).toBeHidden({ timeout: 5_000 });
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual(expectedOrder);
}

// Drop the localStorage write-through cache so the post-reload chip
// row can ONLY come from the server, then reload and re-check the
// row matches `expectedOrder`. Without the LS clear the test could
// pass for the wrong reason (the optimistic snapshot from the
// pre-reload state would survive the refresh).
async function reloadAndExpectChipRowOrder(
  page: Page,
  expectedOrder: string[],
): Promise<void> {
  await page.evaluate(() => {
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith("hims.webhookSubs.")) {
        window.localStorage.removeItem(k);
      }
    }
  });
  await page.reload();
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual(expectedOrder);
}

test("keyboard drag (Space + arrows + Space) on the drag handle reorders pinned shared chips and persists across reload", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await openDialogAtBaseline(page);

  // ── Pick up Charlie via the drag handle ─────────────────────────
  // Focus the handle directly (rather than tabbing to it) so the
  // test isn't coupled to the dialog's tab-stop ordering, which has
  // many controls before the pinned-shared block. Same approach the
  // chip-drop-line keyboard spec uses for the chip row.
  const charlieHandle = page.getByTestId(
    `drag-handle-pinned-shared-view-${VIEW_CHARLIE}`,
  );
  await charlieHandle.evaluate((el) => (el as HTMLElement).focus());
  await page.keyboard.press(" ");

  // The row exposes `data-keyboard-grabbed="1"` once
  // pinnedKeyboardDragOriginal is set — that's the observable signal
  // that the Space pickup landed in React state. The handle button
  // also flips `aria-pressed` to "true", so we double-check that
  // here as a tripwire against a future regression that breaks the
  // ARIA wiring even though the row attribute still updates.
  const charlieRow = page.getByTestId(`row-pinned-shared-view-${VIEW_CHARLIE}`);
  await expect(charlieRow).toHaveAttribute("data-keyboard-grabbed", "1", {
    timeout: 5_000,
  });
  await expect(charlieHandle).toHaveAttribute("aria-pressed", "true");

  // ── Slide Charlie up two positions: idx 2 → 0 ───────────────────
  // Each ArrowUp invokes reorderPinnedSharedDraft(curr, curr-1) and
  // re-renders with the new draft order. Polling between presses
  // proves both that the move actually happened and that the index
  // closure correctly re-resolves from the latest order on each
  // event (the handler does `pinnedSharedDraftOrder.indexOf(name)`
  // every keydown for exactly this reason).
  await page.keyboard.press("ArrowUp");
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_ALPHA, VIEW_CHARLIE, VIEW_BRAVO]);
  await page.keyboard.press("ArrowUp");
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_CHARLIE, VIEW_ALPHA, VIEW_BRAVO]);

  // ── Drop Charlie at its new home with Space ─────────────────────
  // Drop must clear the keyboard-grabbed flag so the row exits its
  // grabbed visual state. The handle's aria-pressed should flip
  // back to "false" too — same tripwire as the pickup assertion.
  await page.keyboard.press(" ");
  await expect(charlieRow).toHaveAttribute("data-keyboard-grabbed", "0", {
    timeout: 5_000,
  });
  await expect(charlieHandle).toHaveAttribute("aria-pressed", "false");

  // ── Save and confirm the new order persisted ────────────────────
  await saveAndExpectChipRowOrder(page, [VIEW_CHARLIE, VIEW_ALPHA, VIEW_BRAVO]);

  // DB tripwire — same idea as the arrow spec. If the wire format
  // ever drifts, optimistic state could keep the chip row looking
  // right while the server sees stale values.
  const prefRows = await q<{ name: string; pin_sort_order: number | null }>(
    `SELECT name, pin_sort_order
       FROM webhook_shared_view_prefs
      WHERE org_id = $1 AND user_id = $2 AND pinned_at IS NOT NULL
      ORDER BY pin_sort_order ASC NULLS LAST`,
    [fixtures.orgId, fixtures.adminUserId],
  );
  expect(prefRows.map((r) => r.name)).toEqual([
    VIEW_CHARLIE,
    VIEW_ALPHA,
    VIEW_BRAVO,
  ]);

  // Full reload — chip row still matches the saved order, sourced
  // from the server (not from a stale optimistic snapshot).
  await reloadAndExpectChipRowOrder(page, [VIEW_CHARLIE, VIEW_ALPHA, VIEW_BRAVO]);
});

// Synthesises a `dragstart` on the drag-handle button. We share a
// fresh DataTransfer per evaluate (Playwright can't ferry one across
// the page boundary, and the handler only reads/writes during the
// dispatch itself, so a new instance behaves identically to a real
// drag's dataTransfer at this point). Bubbles so React 18's
// delegated listener on the document root sees it.
async function dispatchDragStart(page: Page, name: string): Promise<void> {
  await page.evaluate((name) => {
    const handle = document.querySelector(
      `[data-testid="drag-handle-pinned-shared-view-${name}"]`,
    );
    if (!handle) throw new Error(`Missing drag handle for ${name}`);
    const dt = new DataTransfer();
    handle.dispatchEvent(
      new DragEvent("dragstart", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      }),
    );
  }, name);
}

// Synthesises a `dragover` on the destination row. The row's handler
// short-circuits when `pinnedDragIndex === null`, so this MUST be
// called only after a `dragstart` has been dispatched AND React has
// re-rendered with the new `pinnedDragIndex` so the handler closure
// sees the non-null value (the closure was captured at render time;
// the previous render still saw null). The caller is responsible for
// awaiting that re-render — see `waitForPinnedDragSource` below.
async function dispatchDragOverRow(page: Page, name: string): Promise<void> {
  await page.evaluate((name) => {
    const row = document.querySelector(
      `[data-testid="row-pinned-shared-view-${name}"]`,
    );
    if (!row) throw new Error(`Missing row for ${name}`);
    const dt = new DataTransfer();
    row.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      }),
    );
  }, name);
}

// Synthesises a `drop` on the destination row. Same closure caveat
// as `dispatchDragOverRow`: requires the row to have re-rendered
// with `pinnedDragIndex` set, otherwise its onDrop bails early.
async function dispatchDropOnRow(page: Page, name: string): Promise<void> {
  await page.evaluate((name) => {
    const row = document.querySelector(
      `[data-testid="row-pinned-shared-view-${name}"]`,
    );
    if (!row) throw new Error(`Missing row for ${name}`);
    const dt = new DataTransfer();
    row.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      }),
    );
  }, name);
}

// Wait until the source row picks up the `opacity-50` class that the
// React render adds when `isDragging` becomes true. That's the only
// observable signal that `setPinnedDragIndex` from the dragstart
// handler has flushed through to the DOM — there is no data-* on
// the source row equivalent to the chip-row's `data-chip-dragging`.
// Polling this between dragstart and dragover is what avoids the
// stale-closure short-circuit in the row's onDragOver/onDrop
// (`if (pinnedDragIndex === null) return;`).
async function waitForPinnedDragSource(page: Page, name: string): Promise<void> {
  await expect
    .poll(
      () =>
        page
          .locator(`[data-testid="row-pinned-shared-view-${name}"]`)
          .evaluate((el) => el.classList.contains("opacity-50")),
      { timeout: 5_000 },
    )
    .toBe(true);
}

test("mouse drag on the drag handle reorders pinned shared chips and persists across reload", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await openDialogAtBaseline(page);

  // Sanity-check the drag handle advertises itself as draggable
  // before we dispatch the synthetic events. If a future refactor
  // ever drops the `draggable` attribute from the button (e.g.
  // swapping in a non-native dnd-kit `useDraggable` that doesn't
  // also set the HTML5 attribute) the rest of the test would still
  // dispatch DragEvents but the React handler would never run and
  // the assertion would fail with a confusing "no reorder PUT seen"
  // timeout. Failing here surfaces the root cause directly.
  const alphaHandle = page.getByTestId(
    `drag-handle-pinned-shared-view-${VIEW_ALPHA}`,
  );
  await expect(alphaHandle).toHaveAttribute("draggable", "true");

  // ── Drag Alpha (idx 0) onto Charlie's row (idx 2) ───────────────
  // Three separate page.evaluate calls so React gets a microtask
  // between each event to flush the state queued by the previous
  // one — same pattern the chip-drop-line spec relies on, for
  // exactly the same closure-staleness reason.
  await dispatchDragStart(page, VIEW_ALPHA);
  await waitForPinnedDragSource(page, VIEW_ALPHA);

  await dispatchDragOverRow(page, VIEW_CHARLIE);
  // Charlie's row should now light up as a drop target — that's
  // the observable proxy for `setPinnedDragOverIndex(2)` having
  // landed in state. Without this poll, the immediately-following
  // drop dispatch could race the dragover's setState and land
  // before the over index updates (the drop handler reads the
  // CURRENT pinnedDragOverIndex closure, which would still be the
  // source idx — the source row doesn't render data-drag-over=1
  // because of the `pinnedDragIndex !== idx` guard, so a stale
  // over index would silently no-op the reorder).
  const charlieRow = page.getByTestId(`row-pinned-shared-view-${VIEW_CHARLIE}`);
  await expect(charlieRow).toHaveAttribute("data-drag-over", "1", {
    timeout: 5_000,
  });

  await dispatchDropOnRow(page, VIEW_CHARLIE);
  // The drop handler runs `reorderPinnedSharedDraft(0, 2)`, which
  // does an `arrayMove`-style splice: pulls Alpha out at idx 0 and
  // re-inserts at idx 2 of the post-removal array → final
  // [Bravo, Charlie, Alpha]. Poll the dialog order to confirm.
  await expect
    .poll(() => pinnedSharedDialogOrder(page), { timeout: 5_000 })
    .toEqual([VIEW_BRAVO, VIEW_CHARLIE, VIEW_ALPHA]);

  // ── Save and confirm the new order persisted ────────────────────
  await saveAndExpectChipRowOrder(page, [VIEW_BRAVO, VIEW_CHARLIE, VIEW_ALPHA]);

  // DB tripwire — same as the keyboard-drag test above.
  const prefRows = await q<{ name: string; pin_sort_order: number | null }>(
    `SELECT name, pin_sort_order
       FROM webhook_shared_view_prefs
      WHERE org_id = $1 AND user_id = $2 AND pinned_at IS NOT NULL
      ORDER BY pin_sort_order ASC NULLS LAST`,
    [fixtures.orgId, fixtures.adminUserId],
  );
  expect(prefRows.map((r) => r.name)).toEqual([
    VIEW_BRAVO,
    VIEW_CHARLIE,
    VIEW_ALPHA,
  ]);

  // Full reload — chip row still matches the saved order, sourced
  // from the server (not from a stale optimistic snapshot).
  await reloadAndExpectChipRowOrder(page, [VIEW_BRAVO, VIEW_CHARLIE, VIEW_ALPHA]);
});
