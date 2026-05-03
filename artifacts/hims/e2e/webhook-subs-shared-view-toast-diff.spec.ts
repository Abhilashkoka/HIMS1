import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #441 — verify the "what changed" hint in the shared-view toast.
//
// The toast pipeline at WebhookSubscriptions.tsx around line 2750 added
// two new testids on top of the long-standing single-line description
// when an "updated" event arrives:
//
//   - text-shared-view-toast-summary-{id}   the "New filters: ..." line
//   - text-shared-view-toast-diff-{id}      the "(changed: ...)" hint
//
// Both nodes only appear under specific conditions: the summary line
// requires the SSE/poll payload to carry a non-null `snapshot` (Task
// #359 / #434); the diff hint additionally requires the receiving
// admin's local chip cache to be hydrated AND its snapshot to differ
// from the incoming one. A future refactor of the toast block could
// silently regress either node — the existing unit suite stubs the
// SSE client and saved-views cache, so a real wire-level regression
// would not be caught there.
//
// What this spec proves end-to-end:
//
//   1. With both admins on /admin/webhooks and admin B's chip already
//      hydrated, an edit by admin A through the saved-views API
//      surfaces a toast on admin B's page WITH both the summary line
//      AND the diff hint, and the diff text matches the actually-
//      changed fields. Both new testids must be present and visible
//      in the DOM, and the summary line must contain the post-edit
//      values formatted via `formatSnapshotSummary`.
//
//   2. A legacy event (filters_snapshot SQL NULL — Task #359 calls
//      out that pre-#359 rows have NULL here) seeded directly into
//      the `webhook_shared_view_events` table only renders the
//      original single-line description when admin B's first poll
//      returns it — neither the summary nor the diff testid is
//      present in the DOM for that specific event id.
//
// Why this can't be a component test:
//   * The toast pipeline depends on the live SSE/poll feed, the
//     saved-views cache state at the moment the event lands, and the
//     `diffSnapshotFields` comparison wired against real DOM. Any
//     unit-level mock of those layers would assert the mocked shape
//     rather than the wire shape — which is exactly what a refactor
//     could drift away from.

const TAG = `whtd${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_A_USERNAME = `${TAG}-admin-a`;
const ADMIN_B_USERNAME = `${TAG}-admin-b`;
const ADMIN_A_FULL_NAME = `${TAG} Admin A`;
const ADMIN_B_FULL_NAME = `${TAG} Admin B`;
// Distinct view names per test case so test 1's emitted event can't
// be mistaken for the legacy seed in test 2 (and vice-versa) even on
// a dirty dev DB. Tags travel through the view name so the toast
// assertions can scope by the per-run TAG.
const VIEW_NAME = `Diff ${TAG}`;
const LEGACY_VIEW_NAME = `Legacy ${TAG}`;
// Third case (this task): admin B has NEVER seen a chip by this name in
// their local saved-views cache, so the toast handler's
// `savedViews.find(v => v.name === ev.viewName && v.scope === 'org')`
// lookup returns undefined and the diff branch is intentionally
// suppressed. There is deliberately NO matching row inserted into
// `webhook_saved_views` for this name, which is what makes the lookup
// miss — admin B's saved-views query response simply won't contain it.
const NO_LOCAL_CHIP_VIEW_NAME = `Stale ${TAG}`;
// Snapshot values seeded into the event row directly. Distinct from
// SEED_/NEW_ above so a misfire that picked up test 1's event id by
// accident would surface as a values mismatch rather than a silent
// pass on identical text.
const NO_LOCAL_CHIP_MIN_MB = "7.5";
const NO_LOCAL_CHIP_MIN_ROWS = "23";
// Seed values both admins hydrate from. Admin A then changes minMb
// AND minRows so the diff hint must list two changed fields — proves
// `diffSnapshotFields` is iterating the descriptor list, not just
// echoing a single hard-coded key.
const SEED_MIN_MB = "1.0";
const SEED_MIN_ROWS = "1";
const NEW_MIN_MB = "12.5";
const NEW_MIN_ROWS = "42";

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminAId?: number;
  adminBId?: number;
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

  // Pre-create the webhook tables so the SQL seeds below don't race
  // the API server's lazy bootstrap on first hit. Mirrors the
  // pattern the neighbouring shared-view-history spec uses; the
  // saved-views and shared-view-events schemas are required by both
  // the seed (test 1's chip + test 2's legacy event) and by the
  // recordSharedViewEvent path admin A's edit triggers.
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
  await q(`
    CREATE TABLE IF NOT EXISTS webhook_shared_view_events (
      id              SERIAL PRIMARY KEY,
      org_id          INTEGER NOT NULL,
      actor_user_id   INTEGER NOT NULL,
      actor_name      TEXT,
      view_name       TEXT NOT NULL,
      action          TEXT NOT NULL,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Two org-admins in the same org/branch:
  //   * Same org → both pass the SSE/poll tenant filter.
  //   * Distinct user ids → admin A's re-save fires the audit event
  //     (priorAuthor=B, actor=A → A != B → recordSharedViewEvent runs)
  //     AND the SSE/poll skip-self filter doesn't suppress the push
  //     to admin B.
  const [{ id: adminAId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_A_USERNAME, PASSWORD_HASH, ADMIN_A_FULL_NAME, branchId],
  );
  fixtures.adminAId = adminAId;
  const [{ id: adminBId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_B_USERNAME, PASSWORD_HASH, ADMIN_B_FULL_NAME, branchId],
  );
  fixtures.adminBId = adminBId;

  // Seed an org-shared view authored by admin B. Admin A re-saving
  // it satisfies recordSharedViewEvent's "priorAuthor !== actor"
  // gate, which is what fires the SSE/poll event in test 1. Admin B
  // owning the row also means listSavedViews returns it for both
  // admins — admin B sees their own row directly, admin A sees the
  // org-scoped variant via the shared-views projection.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org')`,
    [orgId, adminBId, VIEW_NAME, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
  );

  // One subscription so the table renders in a non-empty state — the
  // toast flow doesn't depend on subscription rows but the page is
  // friendlier to interact with when not in the empty state.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}/hook`,
      `whsec_${TAG}`, `{patient.created}`, adminBId,
    ],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(
        `DELETE FROM webhook_shared_view_events WHERE org_id = $1`,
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
    for (const userId of [fixtures.adminAId, fixtures.adminBId]) {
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
    await pool.end().catch(() => undefined);
  }
});

// Navigate to the Webhook Subscriptions page AND wait for the SSE
// stream that drives shared-view event toasts to be attached before
// returning. The wait matters because admin A's re-save races against
// this connection — without it, a fast peer Save could land before
// admin B's tab subscribed and the realtime frame would be lost
// (the channel is fire-and-forget; there's no replay until the next
// poll). We start the waitForResponse BEFORE goto() so we can't miss
// the stream request that fires during the page's mount effect.
async function openSubscriptionsPage(page: Page) {
  const sseConnected = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views/events/stream")
      && r.status() === 200,
    { timeout: 15_000 },
  );
  await page.goto("/admin/webhooks");
  // The toolbar Save button is part of the initial paint; waiting on
  // it is enough to know the page mounted (and therefore the SSE
  // useEffect ran). The chip itself hydrates a beat later via the
  // /saved-views poll, asserted explicitly by the caller when needed.
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({
    timeout: 15_000,
  });
  await sseConnected;
}

// Drive admin A's Save dialog to re-save the seeded shared chip with
// new minMb / minRows values. Returns the response status so the
// caller can assert success precisely. Mirrors the helper used in
// webhook-subs-shared-view-history.spec.ts so a regression in the
// dialog flow surfaces consistently across both specs.
async function reSaveSharedViewAsAdminA(
  page: Page,
  minMb: string,
  minRows: string,
): Promise<number> {
  // Apply the existing chip first so its filters become the live
  // toolbar state — without this, clicking Save with an empty filter
  // combo would short-circuit on "Set a sort or filter before saving
  // a view." inside commitSavedView.
  await page.getByTestId(`chip-saved-view-${VIEW_NAME}`).click();
  await expect(page.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);
  await expect(page.getByTestId("input-filter-min-rows")).toHaveValue(SEED_MIN_ROWS);

  // Tweak both thresholds so the diff hint must list TWO changed
  // fields — proves `diffSnapshotFields` iterates the descriptor
  // array rather than echoing a single hard-coded key.
  await page.getByTestId("input-filter-min-mb").fill(minMb);
  await page.getByTestId("input-filter-min-rows").fill(minRows);

  await page.getByTestId("button-save-subs-view").click();
  const nameInput = page.getByTestId("input-saved-view-name");
  await expect(nameInput).toBeVisible({ timeout: 5_000 });
  await nameInput.fill(VIEW_NAME);
  const shareCheckbox = page.getByTestId("checkbox-saved-view-share");
  await expect(shareCheckbox).toBeVisible({ timeout: 5_000 });
  if (!(await shareCheckbox.isChecked())) {
    await shareCheckbox.check();
  }
  await expect(shareCheckbox).toBeChecked();

  const upsertResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views")
      && r.request().method() === "POST"
      // Skip the wholesale-replace migration POST (carries a `views`
      // array body) — we only care about the single-view upsert
      // that the dialog Confirm triggers.
      && !/\bviews\s*:/.test(r.request().postData() ?? "")
      && /"name"/.test(r.request().postData() ?? ""),
    { timeout: 10_000 },
  );
  await page.getByTestId("button-saved-view-confirm").click();
  const resp = await upsertResp;
  return resp.status();
}

test("admin B's toast for an SSE-delivered shared-view edit shows BOTH the new-filters summary and the (changed: ...) diff hint", async ({ browser }) => {
  // Two completely independent BrowserContexts — separate cookies,
  // separate localStorage, separate EventSource. Required so the
  // SSE skip-self filter (actorUserId === callerUserId) doesn't
  // silence the conversation: admin A's edit must reach admin B's
  // open SSE connection and trigger the toast pipeline.
  const ctxA: BrowserContext = await browser.newContext();
  const ctxB: BrowserContext = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    await Promise.all([
      login(pageA, { username: ADMIN_A_USERNAME, password: PASSWORD }),
      login(pageB, { username: ADMIN_B_USERNAME, password: PASSWORD }),
    ]);

    // Admin B opens the page first and waits for the seeded chip to
    // hydrate locally. Hydration is the precondition for the diff
    // hint: the toast handler reads `savedViews` to find a matching
    // local chip and only renders the diff line when one is found
    // AND its snapshot differs from the incoming one. Asserting the
    // chip locator is visible is sufficient — it's rendered from
    // the same `savedViews` array the toast handler reads.
    await openSubscriptionsPage(pageB);
    await expect(
      pageB.getByTestId(`chip-saved-view-${VIEW_NAME}`),
    ).toBeVisible({ timeout: 15_000 });

    // Admin A opens the page in their own context and re-saves the
    // shared chip with new minMb / minRows. The 200 response
    // confirms the upsert took; the SSE push from
    // recordSharedViewEvent should reach admin B's open connection
    // within seconds and the toast handler will render BOTH testids.
    await openSubscriptionsPage(pageA);
    const status = await reSaveSharedViewAsAdminA(pageA, NEW_MIN_MB, NEW_MIN_ROWS);
    expect(status).toBe(200);

    // Look up the event id the upsert just emitted so the toast
    // assertions can target this specific event by id rather than
    // matching any "summary" testid in the DOM (which could be a
    // leftover from an earlier run on a dirty dev DB). The ORDER
    // BY id DESC LIMIT 1 picks the most recent event for our
    // (org, view) tuple, which is the one we just generated.
    const evRows = await q<{ id: number; filters_snapshot: unknown }>(
      `SELECT id, filters_snapshot
       FROM webhook_shared_view_events
       WHERE org_id = $1 AND view_name = $2 AND action = 'updated'
       ORDER BY id DESC
       LIMIT 1`,
      [fixtures.orgId, VIEW_NAME],
    );
    expect(
      evRows.length,
      "the shared-view upsert should have emitted exactly one updated event",
    ).toBe(1);
    const eventId = evRows[0]!.id;
    // Sanity: the event row should carry a non-null snapshot — the
    // diff hint isn't rendered for snapshot-less rows, so the test
    // assertion below depends on this precondition. If the
    // snapshot were silently dropped server-side a regression
    // there would manifest as a stuck "diff hint never appears"
    // assertion — we make the cause explicit instead.
    expect(
      evRows[0]!.filters_snapshot,
      "the emitted event must persist the post-edit snapshot for the diff line to render",
    ).not.toBeNull();

    // ── Toast appears on admin B's page ────────────────────────────
    // Two distinct DOM nodes must both render and both must reference
    // OUR specific event id. Asserting on the dynamic `eventId`
    // guards against accidentally matching a toast left over from
    // an earlier run on a shared dev DB.
    const summaryToast = pageB.getByTestId(
      `text-shared-view-toast-summary-${eventId}`,
    );
    const diffToast = pageB.getByTestId(
      `text-shared-view-toast-diff-${eventId}`,
    );
    await expect(summaryToast).toBeVisible({ timeout: 15_000 });
    await expect(diffToast).toBeVisible({ timeout: 15_000 });

    // ── Summary line carries the post-edit values ──────────────────
    // formatSnapshotSummary joins the four field descriptors with
    // " · ". We assert on the two values admin A actually changed
    // so the test is robust to the join character or unrelated
    // descriptor copy drifting (which would show up as a separate
    // failure, not a false positive here). The "New filters:"
    // prefix is part of the static toast template and asserting
    // it locks in that the summary line wasn't stripped to just
    // raw values.
    await expect(summaryToast).toContainText("New filters:");
    await expect(summaryToast).toContainText(`≥${NEW_MIN_MB} MB`);
    await expect(summaryToast).toContainText(`≥${NEW_MIN_ROWS} rows`);

    // ── Diff hint lists EXACTLY the two changed field keys ─────────
    // diffSnapshotFields returns the keys whose values differ
    // between the incoming and local snapshots. Admin A only
    // changed minMb and minRows, so neither `sort` nor `urlQuery`
    // should appear. The "(changed:" prefix is the static template
    // the toast renders; asserting it locks in the parenthesised
    // formatting (a refactor that dropped the parens would surface
    // here even if the field list itself was still right).
    await expect(diffToast).toContainText("(changed:");
    await expect(diffToast).toContainText("minMb");
    await expect(diffToast).toContainText("minRows");
    // Negative checks: a regression that always emitted "all four
    // fields" or accidentally included unchanged descriptor keys
    // would slip past the contains-text assertions above unless we
    // explicitly assert their absence.
    await expect(diffToast).not.toContainText("sort");
    await expect(diffToast).not.toContainText("urlQuery");
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});

test("a legacy event with snapshot=null only renders the original single-line description — neither the summary nor the diff testid is in the DOM", async ({ browser }) => {
  // Seed a legacy event row directly in SQL with filters_snapshot
  // SET TO NULL (the pre-#359 wire shape). recordSharedViewEvent on
  // the live API path always passes a non-null snapshot today, so
  // exercising the legacy branch requires bypassing the route layer.
  // The toast handler reads `ev.snapshot ?? null`, so a SQL NULL
  // turns into a JS null and forces the description to fall through
  // to the plain-string `baseLine` branch.
  //
  // We use a distinct view name so this event can't be confused
  // with anything test 1 emitted, and we INSERT after test 1 so this
  // row claims a higher id and lands on admin B's "first poll" batch
  // (the server returns the most recent capped batch when sinceId=0).
  const [{ id: legacyEventId }] = await q<{ id: number }>(
    `INSERT INTO webhook_shared_view_events
       (org_id, actor_user_id, actor_name, view_name, action, filters_snapshot, target_user_id)
     VALUES ($1, $2, $3, $4, 'updated', NULL, NULL)
     RETURNING id`,
    [
      fixtures.orgId,
      fixtures.adminAId,
      ADMIN_A_FULL_NAME,
      LEGACY_VIEW_NAME,
    ],
  );

  // Fresh BrowserContext for admin B so the per-user sinceId in
  // localStorage is empty (sinceId=0 → server returns the most
  // recent capped batch on first poll, which includes our seeded
  // legacy row).
  const ctxB: BrowserContext = await browser.newContext();
  const pageB = await ctxB.newPage();

  try {
    await login(pageB, { username: ADMIN_B_USERNAME, password: PASSWORD });

    // We need to verify the toast for the legacy event was actually
    // rendered (not just absent because the events poll silently
    // dropped it). Wait for the events poll response and parse it
    // before asserting on the DOM — if our legacy row isn't in the
    // batch at all, the absence of the summary/diff testids would
    // be vacuously true and the test would pass for the wrong
    // reason. Starting the wait before goto() avoids missing the
    // initial poll request that fires during page mount.
    const eventsResp = pageB.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/events?")
        && r.request().method() === "GET"
        && r.status() === 200,
      { timeout: 15_000 },
    );
    await openSubscriptionsPage(pageB);
    const eventsJson = (await (await eventsResp).json().catch(() => null)) as
      | { events?: Array<{ id: number; viewName?: string; snapshot?: unknown }> }
      | null;
    const legacyInBatch = (eventsJson?.events ?? []).find(
      (e) => e.id === legacyEventId,
    );
    expect(
      legacyInBatch,
      "admin B's first events poll must include the seeded legacy row",
    ).toBeTruthy();
    // Wire-shape sanity: the API serialises a SQL NULL as JS null
    // (or omits the property entirely — the toast handler accepts
    // both via `ev.snapshot ?? null`). If a future migration
    // backfilled NULL rows server-side, this assertion would surface
    // the cause cleanly rather than failing on a downstream toast
    // assertion that says "diff testid was unexpectedly visible".
    expect(legacyInBatch?.snapshot ?? null).toBeNull();

    // ── Original single-line description still renders ─────────────
    // The plain-string `baseLine` is rendered as the toast's
    // description. We assert on the actor name + view name fragment
    // so we know SOME toast for this event landed; this is the
    // "not vacuously absent" guard for the negative assertions
    // below. Scoped to Radix's visible toast viewport (role=region,
    // aria-label="Notifications (F8)") so we don't strict-mode-fail
    // on the screen-reader-only `aria-live` status span Radix also
    // renders for the same toast.
    const toastRegion = pageB.getByRole("region", {
      name: /Notifications/i,
    });
    await expect(
      toastRegion.getByText(
        new RegExp(
          `${ADMIN_A_FULL_NAME}.*updated the shared view "${LEGACY_VIEW_NAME}"`,
        ),
      ),
    ).toBeVisible({ timeout: 15_000 });

    // ── Neither the summary nor the diff testid is in the DOM ──────
    // The two new testids are scoped per event id, so we target the
    // legacy event's id specifically — a stray summary/diff node
    // belonging to a DIFFERENT event id (e.g. test 1's event still
    // visible in the toast viewport) wouldn't make this assertion
    // false-pass. `toHaveCount(0)` is the strict assertion; using
    // `toBeHidden` would be wrong because the elements should not
    // exist at all, not merely be invisible.
    await expect(
      pageB.getByTestId(`text-shared-view-toast-summary-${legacyEventId}`),
    ).toHaveCount(0);
    await expect(
      pageB.getByTestId(`text-shared-view-toast-diff-${legacyEventId}`),
    ).toHaveCount(0);
  } finally {
    await ctxB.close();
  }
});

test("an event with a non-null snapshot whose view_name has no matching local chip renders the summary line but suppresses the diff hint", async ({ browser }) => {
  // Third branch of the toast block (~WebhookSubscriptions.tsx:3220):
  //
  //   const localChip =
  //     ev.action === "updated"
  //       ? savedViews.find(
  //           (v) => v.name === ev.viewName && (v.scope ?? "user") === "org",
  //         )
  //       : undefined;
  //   const localSnapshot = localChip ? {...} : null;
  //   const changedFields =
  //     newSnapshot && localSnapshot ? diffSnapshotFields(...) : [];
  //
  // When the receiving admin has no local chip matching the event's
  // view name (e.g. they hid it via a per-user prefs tweak that
  // dropped it from their cache, or they simply never had it loaded
  // — a peer published the chip after this admin's last poll) the
  // diff branch must short-circuit to an empty list and the toast
  // must render the "New filters: …" summary alone. A future
  // refactor of the local-chip lookup could silently regress this
  // path two ways: the summary disappears (lookup is mis-conditioned
  // on `localChip` instead of `newSnapshot`), or the diff falsely
  // renders by treating an empty fallback as a diffable shape.
  //
  // We exercise the branch by seeding the event row directly in SQL
  // (mirroring test 2's legacy seed) with a non-null snapshot AND a
  // view_name that has NO matching `webhook_saved_views` row in the
  // org. The saved-views query admin B issues on page mount will not
  // return a chip for this name, so `savedViews.find(...)` returns
  // undefined and the diff branch is suppressed.
  const SEEDED_SNAPSHOT = {
    subSort: "bytes_desc",
    minMb: NO_LOCAL_CHIP_MIN_MB,
    minRows: NO_LOCAL_CHIP_MIN_ROWS,
    subUrlQuery: "",
  };
  const [{ id: orphanEventId }] = await q<{ id: number }>(
    `INSERT INTO webhook_shared_view_events
       (org_id, actor_user_id, actor_name, view_name, action, filters_snapshot, target_user_id)
     VALUES ($1, $2, $3, $4, 'updated', $5::jsonb, NULL)
     RETURNING id`,
    [
      fixtures.orgId,
      fixtures.adminAId,
      ADMIN_A_FULL_NAME,
      NO_LOCAL_CHIP_VIEW_NAME,
      JSON.stringify(SEEDED_SNAPSHOT),
    ],
  );

  // Fresh BrowserContext for admin B so the per-user sinceId in
  // localStorage is empty. With sinceId=0 the server returns the
  // most recent capped batch on first poll, which includes our
  // seeded orphan row.
  const ctxB: BrowserContext = await browser.newContext();
  const pageB = await ctxB.newPage();

  try {
    await login(pageB, { username: ADMIN_B_USERNAME, password: PASSWORD });

    // Same poll-intercept dance as test 2: confirm the orphan event
    // actually landed in admin B's first batch BEFORE asserting the
    // summary/diff testid presence/absence. Without this guard, an
    // assertion that "the diff testid is absent" would vacuously
    // pass if the events poll silently dropped the row entirely.
    const eventsResp = pageB.waitForResponse(
      (r) =>
        r.url().includes("/public-api/webhooks/saved-views/events?")
        && r.request().method() === "GET"
        && r.status() === 200,
      { timeout: 15_000 },
    );
    await openSubscriptionsPage(pageB);
    const eventsJson = (await (await eventsResp).json().catch(() => null)) as
      | { events?: Array<{ id: number; viewName?: string; snapshot?: unknown }> }
      | null;
    const orphanInBatch = (eventsJson?.events ?? []).find(
      (e) => e.id === orphanEventId,
    );
    expect(
      orphanInBatch,
      "admin B's first events poll must include the seeded orphan row",
    ).toBeTruthy();
    // Wire-shape sanity: the toast handler reads `ev.snapshot`, so
    // a server-side reshape that stripped the snapshot from the API
    // response would surface here cleanly rather than as a stuck
    // "summary never renders" assertion below.
    expect(
      orphanInBatch?.snapshot ?? null,
      "the orphan event must carry the seeded snapshot through the API for the summary line to render",
    ).not.toBeNull();

    // Cross-check the precondition that makes this test interesting:
    // admin B's saved-views response contains NO chip whose name
    // matches the orphan event. If a future migration started
    // auto-creating placeholder chips on the receiver side, the
    // diff branch would start firing and the negative assertion
    // below would (correctly) fail — but it's worth pinning the
    // cause explicitly so the failure message points at the
    // saved-views query rather than at the toast block.
    const savedViewsRows = await q<{ name: string }>(
      `SELECT name FROM webhook_saved_views
       WHERE org_id = $1 AND name = $2`,
      [fixtures.orgId, NO_LOCAL_CHIP_VIEW_NAME],
    );
    expect(
      savedViewsRows.length,
      "no webhook_saved_views row should exist for the orphan view name — the missing local chip is the whole point of this case",
    ).toBe(0);

    // ── Summary line renders with the seeded post-edit values ──────
    // The "New filters:" prefix proves the static template wasn't
    // stripped; the two value fragments prove the snapshot reached
    // formatSnapshotSummary intact. Scoped by the dynamic
    // `orphanEventId` so a leftover summary toast from another
    // event id (test 1's event still visible in the toast viewport
    // on a fast machine) can't false-positive this assertion.
    const summaryToast = pageB.getByTestId(
      `text-shared-view-toast-summary-${orphanEventId}`,
    );
    await expect(summaryToast).toBeVisible({ timeout: 15_000 });
    await expect(summaryToast).toContainText("New filters:");
    await expect(summaryToast).toContainText(`≥${NO_LOCAL_CHIP_MIN_MB} MB`);
    await expect(summaryToast).toContainText(`≥${NO_LOCAL_CHIP_MIN_ROWS} rows`);

    // ── Diff hint is NOT in the DOM for this event id ──────────────
    // `toHaveCount(0)` is the strict assertion: the diff node should
    // not exist at all (the conditional in JSX is `changedFields.length > 0`
    // — when empty, React renders nothing, not a hidden node).
    // Targeted by orphanEventId so test 1's diff toast (still on
    // screen if its 5-second auto-dismiss hasn't fired) cannot
    // make this false-pass.
    await expect(
      pageB.getByTestId(`text-shared-view-toast-diff-${orphanEventId}`),
    ).toHaveCount(0);
  } finally {
    await ctxB.close();
  }
});
