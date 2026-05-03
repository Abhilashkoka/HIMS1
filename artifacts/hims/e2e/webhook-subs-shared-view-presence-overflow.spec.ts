import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// End-to-end coverage for the chip-row "+N" overflow bubble (Task
// #450 / #965). Three admins (A, B, C) all open the Save dialog for
// the same org-shared view; a fourth admin (D) observes the chip
// row. With three live editors and the visible avatar stack
// rendering only `liveEditors.slice(0, 2)`, exactly one editor (C —
// the most recently joined) ends up hidden behind the bubble:
// `liveEditors.slice(2)` flows into <SharedViewOverflowEditorBubble
// hidden=… />.
//
// Why this can't be a unit / component test:
//   * Task #450 ships `summarizeHiddenEditorsForOverflow` (pure
//     helper) and a focused component test for the bubble in
//     isolation. Neither pins the bubble onto a real chip with a
//     real `liveEditors.slice(2)` — so a regression in how the
//     parent threads the slice (off-by-one, swapping in slice(1),
//     dropping the title prop, renaming `data-editor-idle`, the
//     server's editors-array ordering changing under us) would slip
//     past every existing test.
//   * The unit-level idle band (Task #400) takes its `nowMs` as a
//     parameter; in the real page it's `Date.now()`. A regression
//     where the JSX accidentally hard-codes the idle flag, or
//     forgets to wire the 30s `presenceClockTick` re-render so the
//     bubble never re-evaluates idle, would also slip past unit
//     coverage.
//
// Strategy:
//   * Three editors keep heartbeating in real time so the server's
//     presence map carries three rows for the view. The fourth
//     admin observes — `otherEditorsFor` returns all three (no
//     self-filter applies since D isn't editing).
//   * D installs Playwright's fake clock to drive the idle flip
//     deterministically. The server stamps `lastActivityAt` from
//     real wall-clock time; the chip-row reads that string and
//     compares against the page's `Date.now()`. Fast-forwarding D's
//     clock past the 120s idle threshold is what crosses every
//     editor's `lastActivityAt` into the idle band — including the
//     hidden one — without waiting two minutes of real time.
//   * Only D installs a fake clock. The editors heartbeat on real
//     time so their pings hit the server with sane wall-clock
//     timestamps; mocking their clock would clamp `activityAt` and
//     poison the server-side state shared across pages.

const TAG = `whov${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" — same hash used by the neighbouring
// presence specs.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_C_USERNAME = `${TAG}-admin-c`;
const ADMIN_D_USERNAME = `${TAG}-admin-d`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;
const ADMIN_C_FULL_NAME = `${TAG} Admin C`;
const ADMIN_D_FULL_NAME = `${TAG} Admin D`;
const VIEW_NAME = `Overflow ${TAG}`;
const SEED_MIN_MB = "1.5";
const SEED_MIN_ROWS = "4";

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminAId?: number;
  adminBId?: number;
  adminCId?: number;
  adminDId?: number;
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

  // Pre-create webhook tables — same race-avoidance pattern the
  // neighbouring presence specs use.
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
      id           BIGSERIAL,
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

  // Four org-admins in the same org/branch. Three editors + one
  // observer is the minimum that exercises the slice(2) overflow
  // path AND keeps the observer outside `otherEditorsFor`'s
  // self-filter so it sees every editor.
  const seedAdmin = async (username: string, fullName: string) => {
    const [{ id }] = await q<{ id: number }>(
      `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
       VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
      [orgId, username, PASSWORD_HASH, fullName, branchId],
    );
    return id;
  };
  fixtures.adminAId = await seedAdmin(ADMIN_A_USERNAME, ADMIN_A_FULL_NAME);
  fixtures.adminBId = await seedAdmin(ADMIN_B_USERNAME, ADMIN_B_FULL_NAME);
  fixtures.adminCId = await seedAdmin(ADMIN_C_USERNAME, ADMIN_C_FULL_NAME);
  fixtures.adminDId = await seedAdmin(ADMIN_D_USERNAME, ADMIN_D_FULL_NAME);

  // Org-shared view so all four admins' chip rows hydrate the same
  // chip. The presence ping route only accepts pings against names
  // that resolve to a `scope='org'` row, so this row is what makes
  // the heartbeat path engage.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org')`,
    [orgId, fixtures.adminAId, VIEW_NAME, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
  );

  // One subscription so the page renders out of the empty state.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}/hook`,
      `whsec_${TAG}`, `{patient.created}`, fixtures.adminAId,
    ],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_saved_views WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
      await q(
        `DELETE FROM webhook_subscriptions WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    for (const userId of [
      fixtures.adminAId,
      fixtures.adminBId,
      fixtures.adminCId,
      fixtures.adminDId,
    ]) {
      if (!userId) continue;
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [userId]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(() => undefined);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]).catch(() => undefined);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted — see the neighbouring
    // presence spec for the rationale (process-singleton pool).
  }
});

// Mirrors the neighbouring presence spec: open the page AND wait for
// the SSE stream that carries presence pushes to attach before we
// rely on receiving frames. Done in one place to keep the four-page
// orchestration below readable.
async function openSubscriptionsPage(page: Page) {
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });
  await sseConnected;
}

// Walk an editor admin through the click → apply chip → open Save
// dialog → toggle share on → fill name path that flips
// `presencePingTarget` from "" to VIEW_NAME and triggers their
// first POST /presence. We wait on the 200 response so the test
// isn't racing the network on its way to the multi-editor assertion.
async function startEditing(page: Page) {
  const chip = page.getByTestId(`chip-saved-view-${VIEW_NAME}`);
  await expect(chip).toBeVisible({ timeout: 10_000 });
  await expect(chip).toHaveAttribute("data-scope", "org");
  await chip.getByTestId(`button-apply-saved-view-${VIEW_NAME}`).click();
  await expect(page.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);
  await page.getByTestId("button-save-subs-view").click();
  const dialog = page.getByTestId("dialog-save-subs-view");
  await expect(dialog).toBeVisible({ timeout: 5_000 });
  const shareCheckbox = page.getByTestId("checkbox-saved-view-share");
  await expect(shareCheckbox).toBeVisible({ timeout: 5_000 });
  if (!(await shareCheckbox.isChecked())) {
    await shareCheckbox.check();
  }
  await expect(shareCheckbox).toBeChecked();
  const pingResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/presence")
      && r.request().method() === "POST"
      && r.status() === 200,
    { timeout: 10_000 },
  );
  await page.getByTestId("input-saved-view-name").fill(VIEW_NAME);
  await pingResp;
}

test("chip-row overflow bubble reflects three live editors and flips to idle when the hidden editor goes idle", async ({ browser }) => {
  // Four independent BrowserContexts — separate cookies, separate
  // localStorage, separate EventSource. Three editors + one
  // observer is the minimum that exercises the +N path AND keeps
  // the observer outside `otherEditorsFor`'s self-filter so the
  // chip row sees every editor.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const ctxC: BrowserContext = await browser.newContext();
  const ctxD: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  const pageC = await ctxC.newPage();
  const pageD = await ctxD.newPage();

  // Install the fake clock on the OBSERVER page only, BEFORE any
  // navigation. The chip-row's `isEditorIdle` reads the page's
  // `Date.now()` and compares against the SSE-supplied
  // `lastActivityAt` ISO string (real wall-clock time stamped by the
  // server). Fast-forwarding D's clock past the 120s threshold is
  // what flips the per-editor idle flag — and therefore the
  // overflow bubble's `data-editor-idle` — without standing on a
  // 2+ minute real-time wait. The 30s `presenceClockTick`
  // re-render also lives on this clock, so `runFor` (which advances
  // time AND fires pending timers) is what we want to nudge React
  // into reading the new "now".
  await pageD.clock.install();

  try {
    await Promise.all([
      login(pageA, { username: ADMIN_A_USERNAME, password: PASSWORD }),
      login(pageB, { username: ADMIN_B_USERNAME, password: PASSWORD }),
      login(pageC, { username: ADMIN_C_USERNAME, password: PASSWORD }),
      login(pageD, { username: ADMIN_D_USERNAME, password: PASSWORD }),
    ]);

    // Observer first so its EventSource is already listening when
    // editors A/B/C fire their first POST /presence.
    await openSubscriptionsPage(pageD);

    // Baseline: no live editors yet → indicator absent.
    await expect(
      pageD.getByTestId(`indicator-editing-saved-view-${VIEW_NAME}`),
    ).toHaveCount(0);

    // Editors come online in a fixed order so the resulting
    // `liveEditors` array (which preserves the server-side
    // presence-map insertion order) is A, B, C. That makes
    // `liveEditors.slice(2)` deterministic — admin C is the one
    // hidden behind the +1 bubble — so we can assert that C's
    // name surfaces only via the bubble's `title` and not via the
    // visible avatars (and conversely, A and B surface as visible
    // avatar testids).
    await openSubscriptionsPage(pageA);
    await startEditing(pageA);
    await openSubscriptionsPage(pageB);
    await startEditing(pageB);
    await openSubscriptionsPage(pageC);
    await startEditing(pageC);

    // ── Observer sees three live editors with the +1 overflow ────
    const indicator = pageD.getByTestId(
      `indicator-editing-saved-view-${VIEW_NAME}`,
    );
    await expect(indicator).toBeVisible({ timeout: 10_000 });
    await expect(indicator).toHaveAttribute("data-editor-count", "3");

    // The two visible avatars (slice(0, 2)) carry A and B; admin C
    // — the most recently joined — is the one hidden behind the
    // overflow. Asserting the per-user testids locks in the
    // ordering contract: a regression that swapped slice(0, 2) for
    // slice(1, 3) or reversed the editors array would break this.
    const adminAId = fixtures.adminAId;
    const adminBId = fixtures.adminBId;
    const adminCId = fixtures.adminCId;
    if (adminAId == null || adminBId == null || adminCId == null) {
      throw new Error("editor admin ids missing from fixtures");
    }
    await expect(
      pageD.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminAId}`),
    ).toBeVisible();
    await expect(
      pageD.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminBId}`),
    ).toBeVisible();
    // Admin C is hidden — the per-user avatar testid for C must NOT
    // be in the DOM. Catches an off-by-one in slice(0, 2) (e.g. if
    // it became slice(0, 3) the bubble would never render and C's
    // avatar would appear; if it became slice(0, 1) two editors
    // would be hidden and our +1 hidden-count assertion would
    // catch the other half).
    await expect(
      pageD.getByTestId(`avatar-editing-saved-view-${VIEW_NAME}-${adminCId}`),
    ).toHaveCount(0);

    // ── The overflow bubble itself ───────────────────────────────
    const overflow = pageD.getByTestId(
      `avatar-overflow-editing-saved-view-${VIEW_NAME}`,
    );
    await expect(overflow).toBeVisible();
    await expect(overflow).toHaveAttribute("data-hidden-editor-count", "1");
    // Active mix: every editor just joined, none has crossed the
    // 120s idle threshold, so the bubble reads as ACTIVE.
    await expect(overflow).toHaveAttribute("data-editor-idle", "0");
    // The bubble's `title` summarises the HIDDEN editors only — so
    // admin C's name appears here, while admins A and B (who are
    // visible bubbles) do NOT. This pins the slice(2) → title flow:
    // a regression that passed `liveEditors` (instead of
    // `liveEditors.slice(2)`) into `hidden` would leak A and B
    // into the title; a regression that dropped the prop would
    // leave the title empty.
    await expect(overflow).toHaveAttribute(
      "title",
      new RegExp(ADMIN_C_FULL_NAME.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    const initialTitle = (await overflow.getAttribute("title")) ?? "";
    expect(initialTitle).not.toContain(ADMIN_A_FULL_NAME);
    expect(initialTitle).not.toContain(ADMIN_B_FULL_NAME);
    // Active editor's title must NOT carry the "(idle)" marker yet
    // — that's the half of the active/idle mix we flip below.
    expect(initialTitle).not.toMatch(/idle/i);

    // ── Walk the hidden editor across the idle threshold ─────────
    // Fast-forward D's clock past PRESENCE_IDLE_AFTER_MS (120s).
    // 150_000 ms gives a comfortable 30s margin so a slightly
    // slower SSE frame for C's first ping (where lastActivityAt
    // lags wall-clock-zero by a few ms) still lands in the idle
    // band. `runFor` advances time AND runs pending timers, which
    // includes the page's 30s `presenceClockTick` interval — that
    // re-render is what nudges the chip row to re-evaluate
    // `isEditorIdle` against the new "now".
    //
    // Note: we are NOT asking the editors to stop heartbeating.
    // The server-side `lastActivityAt` is still anchored to each
    // editor's first ping (their `lastActivityRef` only moves when
    // an admin actually interacts with the dialog, and we left
    // those dialogs untouched after `fill(VIEW_NAME)`), so as far
    // as D's frozen-future clock is concerned every editor crosses
    // the threshold in lockstep. The bubble only depends on the
    // hidden editors; whether the visible bubbles also flipped
    // doesn't matter for THIS assertion. What matters is that the
    // bubble correctly detects "the hidden editor C is now idle"
    // and flips its own `data-editor-idle`.
    await pageD.clock.runFor(150_000);

    await expect(overflow).toHaveAttribute("data-editor-idle", "1", {
      timeout: 10_000,
    });
    // Title now carries the "(idle)" marker for the hidden editor —
    // the same per-editor "(~Xm, idle)" copy
    // `summarizeHiddenEditorsForOverflow` produces. A regression
    // that wired `data-editor-idle` correctly but forgot to thread
    // the same `nowMs` into the title summary would fail here.
    await expect(overflow).toHaveAttribute("title", /idle/i);
    const idleTitle = (await overflow.getAttribute("title")) ?? "";
    expect(idleTitle).toContain(ADMIN_C_FULL_NAME);
  } finally {
    // Detach the fake clock before contexts close so any lingering
    // teardown timers don't trip on a paused timer source.
    await pageD.clock.uninstall().catch(() => undefined);
    await ctxA.close();
    await ctxB.close();
    await ctxC.close();
    await ctxD.close();
  }
});
