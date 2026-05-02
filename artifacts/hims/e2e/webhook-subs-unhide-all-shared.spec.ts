import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// End-to-end coverage for the bulk "Unhide all" affordance on the
// Manage views dialog (Task #353). The integration suite covers the
// per-chip PUT round-trip; this spec locks in the browser-visible
// contract that ties those mutations to the chip row repaint:
//
//   1. With at least two hidden shared chips the admin sees the
//      "N hidden" indicator next to the chip row, opens Manage views
//      via that indicator, clicks "Unhide all", and the dialog
//      tears down the Hidden shared views block while the chip row
//      repopulates with every previously-hidden chip. The "N hidden"
//      indicator must also disappear because there's nothing left
//      to surface.
//
//   2. With a single hidden shared chip the "Unhide all" button is
//      NOT rendered — a one-click bulk button is redundant when
//      the per-row Unhide is already a one-click action, and the
//      page is intentionally gated on `hiddenShared.length > 1`.
//
// We seed two distinct admins in the same org so the two cases stay
// independent of each other (no UI re-hide between tests, which
// would leak the first test's state into the second).

const TAG = `whun${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_MULTI_USERNAME = `${TAG}-multi`;
const ADMIN_SINGLE_USERNAME = `${TAG}-single`;
// View names carry the per-run TAG so they're unambiguous if a
// previous run leaked rows. Three shared chips total: the multi-
// hidden admin starts with Alpha+Bravo hidden, the single-hidden
// admin starts with only Alpha hidden. Charlie is left visible to
// both so the chip row never falls into the "no chips at all" empty
// state — keeps the assertions focused on the hidden-shared bucket
// rather than on whether the chip row block renders at all.
const VIEW_ALPHA = `Alpha ${TAG}`;
const VIEW_BRAVO = `Bravo ${TAG}`;
const VIEW_CHARLIE = `Charlie ${TAG}`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  authorUserId?: number;
  multiUserId?: number;
  singleUserId?: number;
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

  // Make sure the webhook tables exist before we seed — the API
  // server bootstraps them lazily on first hit, which would race our
  // SQL seed below if Playwright wins the boot race. Mirrors the
  // pattern used in the other webhook specs.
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
      hidden_at       TIMESTAMPTZ,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (org_id, user_id, name)
    );
  `);
  // Defensive ADD COLUMN IF NOT EXISTS — neighbouring webhook specs
  // pre-create webhook_shared_view_prefs WITHOUT the hidden_at column
  // (it was bolted on for Task #403). If one of those specs runs
  // first in a clean dev DB and wins the bootstrap race, our INSERT
  // below would otherwise blow up on "column hidden_at does not
  // exist". Harmonising the schema here keeps the suite robust to
  // run order without forcing a cross-spec edit.
  await q(`
    ALTER TABLE webhook_shared_view_prefs
      ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
  `);

  // The chips' author — distinct from the two test admins so the
  // hide flow exercises the "I'm hiding someone else's shared chip"
  // path that real admins hit. The author is marked as an org_admin
  // because shared-view authoring is gated on org_admin/super_admin.
  const [{ id: authorUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, `${TAG}-author`, PASSWORD_HASH, `${TAG} Author`, branchId],
  );
  fixtures.authorUserId = authorUserId;

  const [{ id: multiUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_MULTI_USERNAME, PASSWORD_HASH, `${TAG} Multi`, branchId],
  );
  fixtures.multiUserId = multiUserId;

  const [{ id: singleUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_SINGLE_USERNAME, PASSWORD_HASH, `${TAG} Single`, branchId],
  );
  fixtures.singleUserId = singleUserId;

  // One subscription so the page renders in a non-empty state — the
  // unhide flow doesn't depend on subscription rows but the page is
  // friendlier to interact with when not in the empty state.
  const [{ id: subscriptionId }] = await q<{ id: number }>(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}/hook`,
      `whsec_${TAG}`, `{patient.created}`, authorUserId,
    ],
  );
  fixtures.subscriptionId = subscriptionId;

  // Three shared chips authored by the dedicated author. sort_order
  // is set explicitly so document order is deterministic between
  // runs (the page falls back to created_at + name for ties, but
  // pinning sort_order down here removes the ambiguity entirely).
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 0)`,
    [orgId, authorUserId, VIEW_ALPHA, "bytes_desc", "1.0", "", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 1)`,
    [orgId, authorUserId, VIEW_BRAVO, "rows_desc", "", "5", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 2)`,
    [orgId, authorUserId, VIEW_CHARLIE, "url_asc", "", "", ""],
  );

  // Pre-seed the per-user hide state. Going straight at the prefs
  // table — rather than driving the per-chip Hide button twice in the
  // UI — keeps the spec focused on the Unhide-all flow and makes
  // each test independent of the other (the multi-admin starting in
  // a hidden state never touches the single-admin's prefs and vice
  // versa). hidden_at is stamped explicitly so the dev DB doesn't
  // surface a NULL timestamp later in unrelated assertions.
  await q(
    `INSERT INTO webhook_shared_view_prefs
       (org_id, user_id, name, hidden, hidden_at)
     VALUES
       ($1, $2, $3, true, NOW()),
       ($1, $2, $4, true, NOW())`,
    [orgId, multiUserId, VIEW_ALPHA, VIEW_BRAVO],
  );
  await q(
    `INSERT INTO webhook_shared_view_prefs
       (org_id, user_id, name, hidden, hidden_at)
     VALUES ($1, $2, $3, true, NOW())`,
    [orgId, singleUserId, VIEW_ALPHA],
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
    for (const userId of [
      fixtures.authorUserId,
      fixtures.multiUserId,
      fixtures.singleUserId,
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
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Returns the visible shared-chip names from the chip row, in
// document order. Filters to the seeded TAG so unrelated chips left
// behind by other tests in the same dev DB can't pollute the
// assertion. Hidden chips are filtered out of the chip row by the
// page (see WebhookSubscriptions.tsx around line 6392) so they
// won't appear here even if their underlying saved-view row exists.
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

test("admin with multiple hidden shared chips can restore every one with a single click", async ({ page }) => {
  await login(page, { username: ADMIN_MULTI_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the toolbar to render — the Active subscriptions card
  // sits below the create form so the initial paint can take a
  // moment on a cold dev server.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });

  // ── Baseline: chip row hides Alpha + Bravo, Charlie still shows ──
  // The "N hidden" indicator surfaces because hiddenShared.length === 2.
  // We assert both the count attribute and the visible label so a
  // refactor that flips one but not the other (e.g. plumbing the
  // count through a different prop) still trips the assertion.
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_CHARLIE]);
  const hiddenIndicator = page.getByTestId("button-show-hidden-shared-views");
  await expect(hiddenIndicator).toBeVisible({ timeout: 10_000 });
  await expect(hiddenIndicator).toHaveAttribute("data-count", "2");
  await expect(hiddenIndicator).toContainText("2 hidden");

  // ── Open Manage views via the indicator ─────────────────────────
  // Going through the indicator (rather than the standalone Manage
  // views button) is the path admins actually take when they're
  // restoring a chip — and it also exercises the focusHiddenShared
  // open option, which scrolls the dialog to the Hidden shared
  // views section.
  await hiddenIndicator.click();
  const dialog = page.getByTestId("dialog-manage-saved-views");
  await expect(dialog).toBeVisible({ timeout: 5_000 });
  const hiddenBlock = page.getByTestId("block-hidden-shared-views");
  await expect(hiddenBlock).toBeVisible({ timeout: 5_000 });

  // Both hidden chips are listed under "Hidden shared views" with
  // their per-row Unhide buttons. Asserting both rows exist before
  // we click Unhide all is the precondition that makes the post-
  // click "block disappeared" assertion meaningful.
  await expect(
    page.getByTestId(`row-hidden-shared-view-${VIEW_ALPHA}`),
  ).toBeVisible();
  await expect(
    page.getByTestId(`row-hidden-shared-view-${VIEW_BRAVO}`),
  ).toBeVisible();

  // The bulk Unhide all button is the gate the task is locking in:
  // it MUST render when the caller has more than one hidden shared
  // chip.
  const unhideAll = page.getByTestId("button-unhide-all-shared-views");
  await expect(unhideAll).toBeVisible({ timeout: 5_000 });

  // ── Click Unhide all → both per-chip PUTs land successfully ─────
  // Listen for both PUT responses BEFORE clicking so we can't miss
  // them. The handler dispatches the two mutations via Promise.all
  // so they fire concurrently, but the order responses arrive in is
  // not guaranteed; we collect by name and assert the set rather
  // than the order.
  const seenResponses = new Set<string>();
  const responseDone = page.waitForEvent("response", {
    predicate: (r) => {
      const url = r.url();
      const m = url.match(/\/saved-views\/shared-prefs\/([^/?]+)$/);
      if (!m) return false;
      if (r.request().method() !== "PUT") return false;
      const decoded = decodeURIComponent(m[1] ?? "");
      if (decoded !== VIEW_ALPHA && decoded !== VIEW_BRAVO) return false;
      if (r.status() !== 200) return false;
      seenResponses.add(decoded);
      return seenResponses.size === 2;
    },
    timeout: 15_000,
  });
  await unhideAll.click();
  await responseDone;
  expect(seenResponses).toEqual(new Set([VIEW_ALPHA, VIEW_BRAVO]));

  // ── Hidden block is torn down inside the still-open dialog ──────
  // The (() => { ... })() that renders the block returns null when
  // hiddenShared.length === 0, so the block disappears entirely —
  // not just the rows inside it.
  await expect(hiddenBlock).toHaveCount(0, { timeout: 10_000 });
  await expect(
    page.getByTestId(`row-hidden-shared-view-${VIEW_ALPHA}`),
  ).toHaveCount(0);
  await expect(
    page.getByTestId(`row-hidden-shared-view-${VIEW_BRAVO}`),
  ).toHaveCount(0);

  // ── Chip row repopulates with both restored chips ───────────────
  // Document order is author-set sort_order (Alpha=0, Bravo=1,
  // Charlie=2) since none of these chips are pinned for this user;
  // poll because the savedViews refetch + re-render is async after
  // the mutations settle.
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_ALPHA, VIEW_BRAVO, VIEW_CHARLIE]);

  // ── "N hidden" indicator is gone — nothing left to surface ──────
  // hiddenSharedCount is now 0 so the conditional render around the
  // indicator collapses. Use toHaveCount(0) rather than not.toBeVisible
  // so the assertion is unambiguous about absence vs hidden-but-present.
  await expect(
    page.getByTestId("button-show-hidden-shared-views"),
  ).toHaveCount(0);
});

test("admin with a single hidden shared chip does not see the Unhide all bulk affordance", async ({ page }) => {
  await login(page, { username: ADMIN_SINGLE_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });

  // Baseline: only Alpha is hidden for this admin so the chip row
  // shows Bravo + Charlie and the "N hidden" indicator reads "1".
  await expect
    .poll(() => chipRowOrder(page), { timeout: 10_000 })
    .toEqual([VIEW_BRAVO, VIEW_CHARLIE]);
  const hiddenIndicator = page.getByTestId("button-show-hidden-shared-views");
  await expect(hiddenIndicator).toBeVisible({ timeout: 10_000 });
  await expect(hiddenIndicator).toHaveAttribute("data-count", "1");

  // Open Manage views via the indicator so we land in the same
  // dialog with the Hidden shared views section visible. The single
  // hidden row must still render — the per-row Unhide is the only
  // affordance left when the bulk button is gated off.
  await hiddenIndicator.click();
  await expect(
    page.getByTestId("dialog-manage-saved-views"),
  ).toBeVisible({ timeout: 5_000 });
  await expect(
    page.getByTestId("block-hidden-shared-views"),
  ).toBeVisible({ timeout: 5_000 });
  await expect(
    page.getByTestId(`row-hidden-shared-view-${VIEW_ALPHA}`),
  ).toBeVisible();

  // The bulk Unhide all button MUST NOT render — the page gates it
  // on `hiddenShared.length > 1` (see WebhookSubscriptions.tsx
  // around line 10045). Use toHaveCount(0) so the assertion is
  // unambiguous: the button is absent from the DOM, not merely
  // hidden by CSS.
  await expect(
    page.getByTestId("button-unhide-all-shared-views"),
  ).toHaveCount(0);

  // The per-row Unhide button is still available — that's the
  // intentional fallback the bulk affordance is gated against.
  await expect(
    page.getByTestId(`button-unhide-shared-view-${VIEW_ALPHA}`),
  ).toBeVisible();
});
