import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// End-to-end coverage for the chip-row insertion-line indicator that
// Task #344 added to the saved-views chip row in the Webhook
// subscriptions admin page. The unit suite already exercises the
// underlying reorder commit; this spec locks in the BROWSER-VISIBLE
// affordance so a future refactor of the chip render can't silently
// regress the visual cue:
//
//   1. Personal chip dragged BOTH directions in the chip row — the
//      `chip-drop-line-<name>` element renders with `data-side="right"`
//      when the dragged chip will land AFTER the hovered chip and
//      `data-side="left"` when it will land BEFORE. The hovered chip's
//      `data-chip-drop-side` mirrors that side, and both reset to ""
//      / no-line once the drag ends.
//
//   2. Cross-bucket guard: while a PERSONAL chip is being dragged, a
//      pinned-shared chip in the same row must NOT light up with the
//      insertion line — the two buckets live in different ordering
//      stores so the indicator would be misleading.
//
// HTML5 native drag-and-drop is brittle under headless Chromium when
// driven via Playwright's high-level mouse APIs (the page never enters
// a real drag session because there's no OS-level pointer capture), so
// we synthesise the DragEvent sequence directly via dispatchEvent —
// the same trick the unit suite uses with fireEvent.dragStart in
// WebhookSubscriptions.test.tsx. React 18's delegated event listener
// on the root container picks the bubbled events up and runs the
// component handlers exactly as a real drag would.

const TAG = `whdl${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used by the
// neighbouring webhook specs so the test password stays consistent.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
// View names carry the per-run TAG so they don't collide with chips
// left behind by previous runs against a shared dev DB. Lexical order
// Alpha < Bravo guarantees a deterministic visible-row sequence even
// if a future change ever reads the personal bucket purely by name.
const PERSONAL_ALPHA = `Alpha ${TAG}`;
const PERSONAL_BRAVO = `Bravo ${TAG}`;
const SHARED_DELTA = `Delta ${TAG}`;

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
  // hit. Mirrors webhook-subs-pinned-shared-reorder.spec.ts.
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

  // org_admin so the shared chip's pinned-shared bucket is reachable
  // (chipDragKind === "pinned-shared" is gated on isOrgAdmin in the
  // chip render — see WebhookSubscriptions.tsx around line 5806).
  const [{ id: adminUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.adminUserId = adminUserId;

  // One subscription so the page renders a non-empty Active
  // subscriptions card. The chip-drop-line behaviour is independent
  // of subscription state, but a non-empty page is friendlier to
  // interact with and matches what an admin would see in practice.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [orgId, branchId, `https://example.invalid/${TAG}/hook`, `whsec_${TAG}`, `{patient.created}`, adminUserId],
  );
  fixtures.subscriptionId = subscriptionId;

  // Seed two PERSONAL chips (scope='user') with sort_order 0/1 — the
  // listSavedViews query orders personal chips by sort_order ASC, so
  // the visible row will read [Alpha, Bravo] before any drag begins.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'user', 0)`,
    [orgId, adminUserId, PERSONAL_ALPHA, "bytes_desc", "1.0", "", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'user', 1)`,
    [orgId, adminUserId, PERSONAL_BRAVO, "rows_desc", "", "5", ""],
  );

  // One SHARED chip authored by the admin and pre-pinned for them via
  // webhook_shared_view_prefs. Pinning straight in SQL — rather than
  // clicking the Pin button at the start of the test — keeps the
  // cross-bucket case independent of the reorder UI. The
  // listSavedViews query puts pinned-shared chips ahead of personal
  // chips, so the visible row will read [Delta, Alpha, Bravo].
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 0)`,
    [orgId, adminUserId, SHARED_DELTA, "bytes_desc", "", "", ""],
  );
  await q(
    `INSERT INTO webhook_shared_view_prefs
       (org_id, user_id, name, hidden, pinned_at, pin_sort_order)
     VALUES ($1, $2, $3, false, NOW(), 0)`,
    [orgId, adminUserId, SHARED_DELTA],
  );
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

// Synthesises the dragstart→dragover sequence that the chip render
// listens for. We share a single DataTransfer across both events so
// the chip's `setData("text/plain", ...)` in dragstart and the
// dropEffect/effectAllowed bookkeeping in dragover both see the same
// payload — exactly as a real drag would. Both events bubble so
// React 18's delegated listener on the document root picks them up.
//
// CRITICAL: dragstart and dragover are dispatched in TWO separate
// `page.evaluate` round-trips. The chip's onDragOver closure
// short-circuits when `chipRowDragName === null`, and that React
// state is only refreshed on the chip's next render. If we fire both
// events in the same evaluate (i.e. same browser microtask) React
// hasn't re-rendered yet, the closure still sees the pre-dragstart
// value, and the dragover bails before setting chipRowDragOverName —
// so the insertion line never appears. The round-trip between calls
// gives React a chance to flush the state queued by dragstart
// before dragover runs against the new closure. The shared
// DataTransfer is recreated per call (Playwright can't ferry it
// across the boundary), but neither chip handler reads from it
// after dragstart, so a fresh instance behaves identically.
async function dragOverChip(page: Page, sourceName: string, targetName: string) {
  await page.evaluate((sourceName) => {
    const source = document.querySelector(
      `[data-testid="chip-saved-view-${sourceName}"]`,
    );
    if (!source) throw new Error(`Missing source chip ${sourceName}`);
    const dt = new DataTransfer();
    source.dispatchEvent(
      new DragEvent("dragstart", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      }),
    );
  }, sourceName);
  // Wait for the dragstart-driven setChipRowDragName to land in the
  // DOM before firing dragover. data-chip-dragging="1" on the source
  // is the chip render's observable proxy for that state, so polling
  // it is more reliable than a fixed waitForTimeout.
  await expect(
    page.locator(`[data-testid="chip-saved-view-${sourceName}"]`),
  ).toHaveAttribute("data-chip-dragging", "1", { timeout: 5_000 });
  await page.evaluate((targetName) => {
    const target = document.querySelector(
      `[data-testid="chip-saved-view-${targetName}"]`,
    );
    if (!target) throw new Error(`Missing target chip ${targetName}`);
    const dt = new DataTransfer();
    target.dispatchEvent(
      new DragEvent("dragover", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      }),
    );
  }, targetName);
}

// Ends the in-flight drag without committing a drop. The chip's
// onDragEnd handler clears chipRowDragName/Over/Kind, which is what
// removes the insertion line from the DOM. We deliberately do NOT
// dispatch `drop` here — the spec is asserting the visual indicator,
// not the reorder commit (the reorder is already covered by the
// component-level tests and webhook-subs-pinned-shared-reorder.spec).
async function endChipDrag(page: Page, sourceName: string) {
  await page.evaluate((sourceName) => {
    const source = document.querySelector(
      `[data-testid="chip-saved-view-${sourceName}"]`,
    );
    if (!source) throw new Error(`Missing source chip ${sourceName}`);
    const dt = new DataTransfer();
    source.dispatchEvent(
      new DragEvent("dragend", {
        bubbles: true,
        cancelable: true,
        dataTransfer: dt,
      }),
    );
  }, sourceName);
}

test("personal chip drag renders the insertion line on the correct side and clears it on drag end", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the saved-views toolbar to render — the Active
  // subscriptions card sits below the create form so the initial
  // paint can take a moment on a cold dev server.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  const alpha = page.getByTestId(`chip-saved-view-${PERSONAL_ALPHA}`);
  const bravo = page.getByTestId(`chip-saved-view-${PERSONAL_BRAVO}`);
  await expect(alpha).toBeVisible({ timeout: 10_000 });
  await expect(bravo).toBeVisible({ timeout: 10_000 });
  // Sanity: both personal chips advertise themselves as draggable in
  // the personal bucket. If a future refactor flips this gate the
  // spec should fail loudly here rather than silently dispatching
  // drag events the chip ignores.
  await expect(alpha).toHaveAttribute("data-draggable", "1");
  await expect(alpha).toHaveAttribute("data-chip-drag-kind", "personal");
  await expect(bravo).toHaveAttribute("data-chip-drag-kind", "personal");

  // ── Rightward drag: Alpha (idx 0) over Bravo (idx 1). ──────────
  // draggedChipIdx (0) < idx (1) → dropRight=true → the insertion
  // line should sit on Bravo's RIGHT edge with data-side="right".
  await dragOverChip(page, PERSONAL_ALPHA, PERSONAL_BRAVO);
  const lineRight = page.getByTestId(`chip-drop-line-${PERSONAL_BRAVO}`);
  await expect(lineRight).toBeVisible({ timeout: 5_000 });
  await expect(lineRight).toHaveAttribute("data-side", "right");
  await expect(bravo).toHaveAttribute("data-chip-drop-side", "right");
  // The dragged chip itself should NOT carry the indicator — only
  // the hovered drop target does. Asserting the negative here
  // catches the regression where chipRowDragOverName accidentally
  // points back at the source.
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_ALPHA}`),
  ).toHaveCount(0);
  await expect(alpha).toHaveAttribute("data-chip-drop-side", "");

  // End the drag — both the line and the data-chip-drop-side
  // attribute must reset so the chip row returns to its idle state.
  await endChipDrag(page, PERSONAL_ALPHA);
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_BRAVO}`),
  ).toHaveCount(0);
  await expect(bravo).toHaveAttribute("data-chip-drop-side", "");

  // ── Leftward drag: Bravo (idx 1) over Alpha (idx 0). ───────────
  // draggedChipIdx (1) > idx (0) → dropLeft=true → the insertion
  // line should sit on Alpha's LEFT edge with data-side="left".
  await dragOverChip(page, PERSONAL_BRAVO, PERSONAL_ALPHA);
  const lineLeft = page.getByTestId(`chip-drop-line-${PERSONAL_ALPHA}`);
  await expect(lineLeft).toBeVisible({ timeout: 5_000 });
  await expect(lineLeft).toHaveAttribute("data-side", "left");
  await expect(alpha).toHaveAttribute("data-chip-drop-side", "left");
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_BRAVO}`),
  ).toHaveCount(0);
  await expect(bravo).toHaveAttribute("data-chip-drop-side", "");

  await endChipDrag(page, PERSONAL_BRAVO);
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_ALPHA}`),
  ).toHaveCount(0);
  await expect(alpha).toHaveAttribute("data-chip-drop-side", "");
});

test("Task #436: keyboard reorder renders the insertion line on the would-land neighbour and clears it on Escape", async ({ page }) => {
  // Mirror of the mouse-drag spec above, but driven through the
  // keyboard pickup/move/cancel flow that Tasks #343 and #377
  // added. Sighted keyboard users used to get only a screen-reader
  // announcement when reordering chips; Task #436 wires up the
  // same `chip-drop-line-<name>` indicator so the visual cue is
  // available regardless of input device. We assert:
  //   - Pickup alone does NOT render the cue (no movement yet).
  //   - ArrowRight from the leftmost personal chip lights the line
  //     up on Bravo's RIGHT edge — same `data-side="right"` shape
  //     the mouse-drag rightward case produces.
  //   - Escape clears the cue and the grabbed flag together so the
  //     row returns to its idle state.
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  const alpha = page.getByTestId(`chip-saved-view-${PERSONAL_ALPHA}`);
  const bravo = page.getByTestId(`chip-saved-view-${PERSONAL_BRAVO}`);
  await expect(alpha).toBeVisible({ timeout: 10_000 });
  await expect(bravo).toBeVisible({ timeout: 10_000 });
  // Personal chips are focusable for keyboard drag (tabIndex=0)
  // and advertise the keyboard-actionable role attributes so
  // assistive tech announces "Press Space to pick up". If a
  // future change drops this gating the test should fail loudly
  // here rather than silently ignoring our key presses.
  await expect(alpha).toHaveAttribute("data-chip-drag-kind", "personal");

  // Focus Alpha and pick it up. Use a DOM .focus() rather than Tab
  // to avoid coupling the test to the page's tab-stop ordering
  // (which has many controls before the chip row and shifts
  // around with feature flags).
  await alpha.evaluate((el) => (el as HTMLElement).focus());
  await page.keyboard.press(" ");

  await expect(alpha).toHaveAttribute("data-chip-keyboard-grabbed", "1", {
    timeout: 5_000,
  });
  // Pickup alone is not a move — the cue must stay off until the
  // first arrow press, mirroring the mouse-drag pattern of "no
  // hovered drop target, no line".
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_ALPHA}`),
  ).toHaveCount(0);
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_BRAVO}`),
  ).toHaveCount(0);
  await expect(bravo).toHaveAttribute("data-chip-keyboard-drop-side", "");

  // ArrowRight: Alpha (idx 0) slides past Bravo (idx 1). Bravo is
  // now to the LEFT of grabbed Alpha, so the gap (where Alpha
  // would land on Space) is on Bravo's RIGHT edge. The cue
  // should appear on Bravo with data-side="right".
  await page.keyboard.press("ArrowRight");
  const lineRight = page.getByTestId(`chip-drop-line-${PERSONAL_BRAVO}`);
  await expect(lineRight).toBeVisible({ timeout: 5_000 });
  await expect(lineRight).toHaveAttribute("data-side", "right");
  await expect(bravo).toHaveAttribute("data-chip-keyboard-drop-side", "right");
  // The grabbed chip itself never carries the cue — only the
  // neighbour it slid past does. Same negative the mouse-drag
  // spec asserts above.
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_ALPHA}`),
  ).toHaveCount(0);
  await expect(alpha).toHaveAttribute("data-chip-keyboard-drop-side", "");

  // Escape cancels the grab. Both the keyboard-grabbed flag and
  // the insertion-line cue must reset together so the chip row
  // returns to its idle state — a stale cue surviving cancel
  // would mislead the next user about where their next pickup
  // would land.
  await page.keyboard.press("Escape");
  await expect(alpha).toHaveAttribute("data-chip-keyboard-grabbed", "0", {
    timeout: 5_000,
  });
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_BRAVO}`),
  ).toHaveCount(0);
  await expect(bravo).toHaveAttribute("data-chip-keyboard-drop-side", "");

  // ── Space (drop) path: pick up Alpha again, slide it past
  // Bravo so the cue is showing, then commit with Space. The
  // task spec calls out Space and Escape as separate clear
  // points; the cue must reset on commit too so the row
  // doesn't carry a stale hint into the next interaction.
  await alpha.evaluate((el) => (el as HTMLElement).focus());
  await page.keyboard.press(" ");
  await expect(alpha).toHaveAttribute("data-chip-keyboard-grabbed", "1", {
    timeout: 5_000,
  });
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_BRAVO}`),
  ).toBeVisible({ timeout: 5_000 });
  await page.keyboard.press(" ");
  await expect(alpha).toHaveAttribute("data-chip-keyboard-grabbed", "0", {
    timeout: 5_000,
  });
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_BRAVO}`),
  ).toHaveCount(0);
  await expect(bravo).toHaveAttribute("data-chip-keyboard-drop-side", "");
});

test("cross-bucket guard: dragging a personal chip over a pinned-shared chip never renders the insertion line", async ({ page }) => {
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });

  const alpha = page.getByTestId(`chip-saved-view-${PERSONAL_ALPHA}`);
  const delta = page.getByTestId(`chip-saved-view-${SHARED_DELTA}`);
  await expect(alpha).toBeVisible({ timeout: 10_000 });
  await expect(delta).toBeVisible({ timeout: 10_000 });
  // Confirm the buckets first so the negative assertion below has
  // teeth: Alpha is in the personal bucket, Delta is in the
  // pinned-shared bucket. A regression that collapsed both into the
  // same bucket would let the cross-bucket guard quietly pass for
  // the wrong reason.
  await expect(alpha).toHaveAttribute("data-chip-drag-kind", "personal");
  await expect(delta).toHaveAttribute("data-chip-drag-kind", "pinned-shared");
  await expect(delta).toHaveAttribute("data-pinned", "1");

  // Drag personal Alpha over pinned-shared Delta. The dragOver
  // handler on Delta returns early because chipRowDragKind
  // ("personal") !== chipDragKind ("pinned-shared"), so
  // setChipRowDragOverName(Delta) is never called and Delta's render
  // condition (chipRowDragOverName === v.name) stays false. No
  // insertion line should appear on the shared chip.
  await dragOverChip(page, PERSONAL_ALPHA, SHARED_DELTA);
  await expect(
    page.getByTestId(`chip-drop-line-${SHARED_DELTA}`),
  ).toHaveCount(0);
  await expect(delta).toHaveAttribute("data-chip-drop-side", "");
  // The dragged personal chip itself also stays line-free — the
  // source is never its own drop target.
  await expect(
    page.getByTestId(`chip-drop-line-${PERSONAL_ALPHA}`),
  ).toHaveCount(0);
  await expect(alpha).toHaveAttribute("data-chip-drop-side", "");

  await endChipDrag(page, PERSONAL_ALPHA);
});
