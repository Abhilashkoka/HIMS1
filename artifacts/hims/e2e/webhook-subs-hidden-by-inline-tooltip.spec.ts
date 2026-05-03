import { test, expect } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #974 — end-to-end coverage for the inline "Hidden by …"
// chip tooltip that Task #452 wired up on the Webhook subscriptions
// page. The server side is already covered by
// webhook-saved-views-hidden-by-sample.integration.test.ts (7 cases,
// including ordering, role gating, the 3-cap, and the personal-chip
// exclusion). What the integration suite cannot prove is that the
// browser-side formatter actually stitches the inline names + their
// "Hidden N <unit> ago" timestamps into the apply-button `title`
// attribute, and that the click-through "+N more" popover trigger
// only renders once the hider count exceeds the inline 3-sample.
// A regression in `formatHiddenAgo`, in the lowercase-and-strip
// transform that flattens "Hidden 2 days ago" → "2 days ago", or in
// the `hiddenByExtra > 0` gate around <HiddenBySharedChipPopover>
// would slip past typecheck without this spec.
//
// Two distinct shared chips so the two tests are independent of each
// other (no UI mutation between them) — both are authored by the
// same logged-in admin so the role gate (`isAuthor || isOrgAdmin`)
// passes on both. The inline-sample tooltip is gated server-side on
// the same predicate the /hiders drill-in route uses, which the
// integration suite already exercises; here we just need the author
// to see the names + timestamps the formatter is supposed to render.

const TAG = `whht${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash the
// neighbouring webhook specs use for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const AUTHOR_USERNAME = `${TAG}-author`;

// Two chips, one per test case. The two-hider chip exercises the
// "inline names + timestamps" branch (count <= 3, no overflow).
// The four-hider chip exercises the "+N more" branch (count > 3,
// inline sample stays at 3, popover trigger renders alongside).
const VIEW_TWO = `Two hiders ${TAG}`;
const VIEW_FOUR = `Four hiders ${TAG}`;

// Hider names are spelled out distinctly so the tooltip assertions
// can pin them to specific full-name strings rather than just "any
// admin". The integration suite sorts by hidden_at DESC; this spec
// asserts inclusion rather than ordering so it stays robust to a
// future ORDER BY tweak as long as every hider is still surfaced.
const HIDER_TWO_RECENT = `${TAG} Alice Recent`;
const HIDER_TWO_OLDER = `${TAG} Bob Older`;
const HIDER_FOUR_NAMES = [
  `${TAG} Carol`,
  `${TAG} Dave`,
  `${TAG} Erin`,
  `${TAG} Frank`,
];

const fixtures: {
  orgId?: number;
  branchId?: number;
  authorUserId?: number;
  hiderUserIds: number[];
} = { hiderUserIds: [] };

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

  // Lazy-bootstrap the webhook tables so this spec is robust to
  // running on a clean dev DB before the API server has had a chance
  // to create them. Same defensive pattern the unhide-all spec uses.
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
  await q(`
    ALTER TABLE webhook_shared_view_prefs
      ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ;
  `);

  // Author is org_admin because the shared-view authoring path is
  // gated on org_admin/super_admin. They're also the caller in both
  // tests, so the (isAuthor || isOrgAdmin) gate that unlocks the
  // hiddenBySample names is satisfied either way.
  const [{ id: authorUserId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, AUTHOR_USERNAME, PASSWORD_HASH, `${TAG} Author`, branchId],
  );
  fixtures.authorUserId = authorUserId;

  // Six distinct hider users — 2 for VIEW_TWO and 4 for VIEW_FOUR.
  // Their full_name strings are what the chip tooltip is supposed to
  // surface verbatim, so they are the assertion target. Branch-admin
  // role keeps them out of the "is org_admin → would also see names"
  // path on their own login, but since they don't log in here that
  // gate is incidental — they only need an auth_users row to be
  // referenced as user_id by the webhook_shared_view_prefs INSERT.
  for (const fullName of [HIDER_TWO_RECENT, HIDER_TWO_OLDER, ...HIDER_FOUR_NAMES]) {
    const [{ id }] = await q<{ id: number }>(
      `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
       VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
      [orgId, `${TAG}-${fullName.replace(/\s+/g, "-").toLowerCase()}`, PASSWORD_HASH, fullName, branchId],
    );
    fixtures.hiderUserIds.push(id);
  }
  const [aliceId, bobId, carolId, daveId, erinId, frankId] = fixtures.hiderUserIds;

  // One subscription so the page renders in a non-empty state.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6) RETURNING id`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}/hook`,
      `whsec_${TAG}`, `{patient.created}`, authorUserId,
    ],
  );

  // Two shared chips authored by the test admin. Explicit sort_order
  // for stable document ordering.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 0)`,
    [orgId, authorUserId, VIEW_TWO, "bytes_desc", "1.0", "", ""],
  );
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org', 1)`,
    [orgId, authorUserId, VIEW_FOUR, "rows_desc", "", "5", ""],
  );

  // VIEW_TWO: Alice hidden today, Bob hidden 2 days ago. We
  // explicitly seed hidden_at relative to NOW() so the formatter's
  // bucket boundaries (today / yesterday / N days) are deterministic
  // regardless of when this spec runs. Alice's "today" stays under
  // the 1-day floor; Bob's 2-day offset lands cleanly inside the
  // "Hidden N days ago" branch (>=2, <7).
  await q(
    `INSERT INTO webhook_shared_view_prefs
       (org_id, user_id, name, hidden, hidden_at)
     VALUES
       ($1, $2, $3, true, NOW() - interval '5 minutes'),
       ($1, $4, $3, true, NOW() - interval '2 days')`,
    [orgId, aliceId, VIEW_TWO, bobId],
  );

  // VIEW_FOUR: 4 distinct hiders, all stamped today so the inline
  // sample is filled deterministically (count=4 → sample=3, extra=1).
  // Slight per-row stagger keeps the SQL ORDER BY hidden_at DESC
  // stable — but the assertions intentionally don't depend on which
  // 3 of the 4 names land in the sample, only that "+1 more" is
  // emitted and the popover trigger renders.
  await q(
    `INSERT INTO webhook_shared_view_prefs
       (org_id, user_id, name, hidden, hidden_at)
     VALUES
       ($1, $2, $3, true, NOW() - interval '1 minute'),
       ($1, $4, $3, true, NOW() - interval '2 minutes'),
       ($1, $5, $3, true, NOW() - interval '3 minutes'),
       ($1, $6, $3, true, NOW() - interval '4 minutes')`,
    [orgId, carolId, VIEW_FOUR, daveId, erinId, frankId],
  );
});

test.afterAll(async () => {
  if (!fixtures.orgId) return;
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
  for (const userId of [fixtures.authorUserId, ...fixtures.hiderUserIds]) {
    if (!userId) continue;
    await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(() => undefined);
    await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [userId]).catch(() => undefined);
    await q(`DELETE FROM auth_users WHERE id = $1`, [userId]).catch(() => undefined);
  }
  if (fixtures.branchId) {
    await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]).catch(() => undefined);
  }
  await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]).catch(() => undefined);
  // pool.end() intentionally omitted — the @workspace/db pool is
  // shared across every spec in the worker and Playwright closes it
  // on worker teardown.
});

test("inline tooltip lists every hider's name and relative timestamp when count <= 3", async ({ page }) => {
  await login(page, { username: AUTHOR_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // Wait for the page to settle. The Active subscriptions toolbar
  // renders alongside the chip row, so its presence is a reliable
  // "first paint complete" signal.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });

  // The author hasn't hidden either chip themselves, so both are in
  // the visible chip row. Wait for the apply button to appear before
  // grabbing its title attribute — the saved-views payload is async.
  const applyTwo = page.getByTestId(`button-apply-saved-view-${VIEW_TWO}`);
  await expect(applyTwo).toBeVisible({ timeout: 15_000 });

  // Poll the title because hiddenBySample arrives asynchronously
  // with the saved-views payload — the apply button paints with the
  // bare "Shared with org" title first and then re-renders once the
  // hint is materialised. Without polling we'd race that re-render.
  await expect
    .poll(async () => (await applyTwo.getAttribute("title")) ?? "", {
      timeout: 15_000,
    })
    .toMatch(/Hidden by /);

  const titleTwo = (await applyTwo.getAttribute("title")) ?? "";

  // Inline summary lists BOTH hider names, each followed by a
  // parenthesised relative timestamp. The formatter lowercases and
  // strips the leading "Hidden " when inlining, so "Hidden today" →
  // "today" and "Hidden 2 days ago" → "2 days ago".
  expect(titleTwo).toContain(`${HIDER_TWO_RECENT} (today)`);
  expect(titleTwo).toContain(`${HIDER_TWO_OLDER} (2 days ago)`);
  expect(titleTwo).toMatch(/Hidden by /);

  // No "+N more" overflow with only 2 hiders — the inline sample
  // (cap 3) covers the full set, so the formatter must omit the
  // extra suffix entirely.
  expect(titleTwo).not.toMatch(/\+\d+ more/);

  // The "+N more" popover trigger is gated on `hiddenByExtra > 0`
  // (count exceeds the inline sample). With 2 hiders and a 3-cap
  // sample, hiddenByExtra is 0 → the trigger MUST NOT render. Use
  // toHaveCount(0) so the assertion is unambiguous about absence.
  await expect(
    page.getByTestId(`button-hidden-by-saved-view-${VIEW_TWO}`),
  ).toHaveCount(0);
});

test("inline tooltip ends with '+1 more' and the popover trigger renders when count > 3", async ({ page }) => {
  await login(page, { username: AUTHOR_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });

  const applyFour = page.getByTestId(`button-apply-saved-view-${VIEW_FOUR}`);
  await expect(applyFour).toBeVisible({ timeout: 15_000 });

  // Poll until the hint has been stitched in — same async-payload
  // race the count<=3 case handles. Once the hint is materialised
  // it must end with "+1 more" because count(4) - sample(3) = 1.
  await expect
    .poll(async () => (await applyFour.getAttribute("title")) ?? "", {
      timeout: 15_000,
    })
    .toMatch(/Hidden by .+, \+1 more/);

  const titleFour = (await applyFour.getAttribute("title")) ?? "";

  // The hidden-by hint segment of the title MUST end with ", +1 more"
  // (no other "+N more" variant should slip through). The full title
  // continues with `. Apply view "..."` so we anchor on the hint
  // boundary rather than the tail of the whole string.
  expect(titleFour).toMatch(/Hidden by [^.]*, \+1 more\./);

  // The popover "drill-down" trigger renders alongside the chip when
  // (and only when) hiddenByExtra > 0. Its `data-count` exposes the
  // raw count, which the integration suite confirms is the unfiltered
  // total (4 here, not the sample size of 3).
  const popoverTrigger = page.getByTestId(`button-hidden-by-saved-view-${VIEW_FOUR}`);
  await expect(popoverTrigger).toBeVisible({ timeout: 5_000 });
  await expect(popoverTrigger).toHaveAttribute("data-count", "4");
});
