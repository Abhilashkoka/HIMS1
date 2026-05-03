import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

// Task #469 — proactive "teammate just saved this view" warning race.
//
// Task #350 added an inline amber warning inside the Webhook
// Subscriptions "Save view" dialog that appears when the shared-view-
// events SSE pipeline (or its 60s fallback poll) lands an "updated"
// frame for the same view name while the dialog is open. The warning
// is the last line of defence between the OCC stale_view modal
// (which only fires AFTER the admin clicks Save) and a silent
// clobber, so a regression here would be a quiet UX failure that
// only surfaces in a real two-admin race.
//
// The warning was verified manually in Task #350 but every attempt to
// cover it with the testing tool's runtime budget timed out: login +
// navigate + open chip + open dialog + peer-update + SSE wait took
// well over 10 iterations of the harness's polling loop. A dedicated
// Playwright spec sidesteps that by:
//
//   1. Pre-seeding both admins (Alice + Bailey) and the shared view
//      directly in SQL — no UI signup / sharing dance.
//   2. Driving Bailey's "peer update" via a direct API POST with her
//      own access token, instead of running a second browser tab
//      through the dialog. That removes ~20s of UI ceremony from the
//      race window so the SSE arrival is observable inside Alice's
//      timeout budget.
//   3. Capturing pageerror events on Alice's tab so a regression that
//      reintroduces the "Maximum update depth exceeded" loop the
//      Task #350 effect was carefully designed to avoid would fail
//      the spec loud rather than silently.

const TAG = `whst${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same hash used in the
// neighbouring webhook specs for parity.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ALICE_USERNAME = `${TAG}-alice`;
const BAILEY_USERNAME = `${TAG}-bailey`;
const BAILEY_FULL_NAME = `${TAG} Bailey`;
const VIEW_NAME = `Stale ${TAG}`;
// Initial seed values stored on the shared chip — Alice's dialog will
// pre-fill from these. Bailey's API updates change min_mb to a value
// that's distinct on each step so "Reload latest" can be asserted by
// reading the live filter input value rather than a fuzzy DOM match.
const SEED_MIN_MB = "1.0";
const SEED_MIN_ROWS = "1";
const PEER_MIN_MB_FIRST = "5.0";
const PEER_MIN_MB_SECOND = "9.0";

const fixtures: {
  orgId?: number;
  branchId?: number;
  aliceId?: number;
  baileyId?: number;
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

  // Pre-create the webhook tables so our SQL seed below can't lose a
  // race with the API server's lazy bootstrap on the first hit.
  // Mirrors the pattern in webhook-subs-saved-views-collision.spec.ts.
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

  const [{ id: aliceId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, ALICE_USERNAME, PASSWORD_HASH, `${TAG} Alice`, branchId],
  );
  fixtures.aliceId = aliceId;

  const [{ id: baileyId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, BAILEY_USERNAME, PASSWORD_HASH, BAILEY_FULL_NAME, branchId],
  );
  fixtures.baileyId = baileyId;

  // One subscription so the page renders out of its empty state — the
  // warning flow doesn't strictly need it, but the toolbar is friendlier
  // to interact with when there's a row in the table.
  await q(
    `INSERT INTO webhook_subscriptions (org_id, branch_id, url, secret, event_types, active, created_by)
     VALUES ($1, $2, $3, $4, $5::text[], true, $6)`,
    [
      orgId, branchId,
      `https://example.invalid/${TAG}/hook`,
      `whsec_${TAG}`, `{patient.created}`, aliceId,
    ],
  );

  // Pre-seed the SHARED (org-scope) saved view both admins will edit.
  // Author = Alice; either admin in the org can re-save it via the
  // OCC path, which is what makes Task #350's race possible at all.
  await q(
    `INSERT INTO webhook_saved_views
       (org_id, user_id, name, sub_sort, min_mb, min_rows, sub_url_query, scope)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'org')`,
    [orgId, aliceId, VIEW_NAME, "bytes_desc", SEED_MIN_MB, SEED_MIN_ROWS, ""],
  );
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      await q(`DELETE FROM webhook_saved_views WHERE org_id = $1`, [fixtures.orgId])
        .catch(() => undefined);
      await q(`DELETE FROM webhook_subscriptions WHERE org_id = $1`, [fixtures.orgId])
        .catch(() => undefined);
      // Audit-event rows the peer update emits — clear so re-runs don't
      // accumulate. The table is bootstrapped lazily by the API server,
      // so the DELETE may target a non-existent table on the very first
      // run; tolerate that.
      await q(
        `DELETE FROM webhook_shared_view_events WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
    }
    for (const userId of [fixtures.aliceId, fixtures.baileyId]) {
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

// Read the shared view's current `updated_at` watermark — Bailey's
// peer POSTs need to send it as `expectedUpdatedAt` so the OCC
// conditional UPDATE matches. Returns an ISO string at the same
// precision the API/DB round-trip uses.
async function readWatermark(): Promise<string> {
  const rows = await q<{ updated_at: string }>(
    `SELECT updated_at::text AS updated_at FROM webhook_saved_views
       WHERE org_id = $1 AND name = $2 AND scope = 'org'`,
    [fixtures.orgId, VIEW_NAME],
  );
  expect(rows).toHaveLength(1);
  return rows[0].updated_at;
}

// Open Alice's Save dialog targeting the seeded shared view. Done in
// three small steps so the warning's preconditions are all met:
//   * Click the chip → activeView = the shared view, so opening Save
//     auto-checks "Share with my org" (the warning is gated on
//     saveViewShared===true).
//   * Click "Save view" → opens the dialog with name="" and shared=true.
//   * Type VIEW_NAME → the events effect filters by `ev.viewName ===
//     trimmedDialogName`, so the warning won't arm without it.
async function openSaveDialogForSharedView(page: Page): Promise<void> {
  await expect(page.getByTestId("button-save-subs-view")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId(`chip-saved-view-${VIEW_NAME}`)).toBeVisible({ timeout: 15_000 });
  await page.getByTestId(`chip-saved-view-${VIEW_NAME}`).click();
  await expect(page.getByTestId("input-filter-min-mb")).toHaveValue(SEED_MIN_MB);

  await page.getByTestId("button-save-subs-view").click();
  const nameInput = page.getByTestId("input-saved-view-name");
  await expect(nameInput).toBeVisible({ timeout: 5_000 });
  await nameInput.fill(VIEW_NAME);
  await expect(page.getByTestId("checkbox-saved-view-share")).toBeChecked();
}

test("stale-peer warning surfaces when a teammate updates the same shared view", async ({ page, request }) => {
  // Alice's tab — capture pageerror so a regression that reintroduces
  // the "Maximum update depth exceeded" loop the Task #350 effect was
  // designed to avoid fails the test loud rather than silently. The
  // events effect runs on every shared-view-events refetch, so the
  // chance of an off-by-one render storm is real if a future refactor
  // moves the staleSavePeer setter into a useEffect that also depends
  // on `sharedViewEventsQuery.data`.
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));

  // ── Sign Alice in via the UI and open the dialog ─────────────────
  await login(page, { username: ALICE_USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");
  await openSaveDialogForSharedView(page);

  // ── Wait until Alice's shared-view-events SSE stream is connected ─
  // The whole point of this spec is the sub-30s warning, which only
  // ever arrives via the SSE push path — the REST fallback poll runs
  // every 60s, so triggering Bailey's update before the EventSource
  // is wired would race the push against itself and either silently
  // fall through to the slower poll (test flakes/false-fails on a
  // working feature) or pass for the wrong reason. The page renders
  // a "Reconnecting…" badge with testid `badge-shared-view-history-
  // realtime-offline` whenever `sharedSseConnected` is false; once
  // the EventSource open handler flips the flag the badge is
  // unmounted, so its absence is the same readiness signal the
  // user-visible UI uses.
  await expect(
    page.getByTestId("badge-shared-view-history-realtime-offline"),
  ).toHaveCount(0, { timeout: 15_000 });

  // ── Get Bailey an API access token (no UI login needed) ──────────
  // Direct fetch is the whole point of this spec: it shaves the ~20s
  // a second-tab-through-the-dialog peer would cost off the race
  // window, so the SSE arrival fits in Alice's 30s warning budget.
  const baileyLogin = await request.post("/api/auth/login", {
    data: { username: BAILEY_USERNAME, password: PASSWORD },
  });
  expect(baileyLogin.ok()).toBeTruthy();
  const baileyAuth = (await baileyLogin.json()) as { accessToken: string };
  expect(baileyAuth.accessToken).toBeTruthy();

  // Helper that performs a peer "update" on the shared view from
  // Bailey's account using the OCC token path the dialog itself
  // would use. We always send the FRESH watermark so the upsert
  // succeeds (we're playing the role of "the teammate who just
  // saved", not "a teammate trying to clobber an even-newer
  // version"); the sub_url_query string carries the TAG so the
  // resulting `webhook_shared_view_events` row is unmistakably ours
  // even if the dev DB has noise from prior runs.
  async function baileyUpdates(minMb: string): Promise<void> {
    const expectedUpdatedAt = await readWatermark();
    const resp = await request.post(
      "/api/public-api/webhooks/saved-views",
      {
        headers: {
          Authorization: `Bearer ${baileyAuth.accessToken}`,
          "Content-Type": "application/json",
        },
        data: {
          name: VIEW_NAME,
          subSort: "bytes_desc",
          minMb,
          minRows: SEED_MIN_ROWS,
          subUrlQuery: "",
          scope: "org",
          expectedUpdatedAt,
        },
      },
    );
    expect(resp.status(), `peer update with minMb=${minMb}`).toBe(200);
  }

  // ── Step 1: Bailey saves while Alice's dialog is open ────────────
  await baileyUpdates(PEER_MIN_MB_FIRST);

  // ── Step 2: Alice's warning banner appears within ~30s ───────────
  // The shared-view-events SSE channel pushes the update on the
  // happy path; the 60s fallback poll will catch it otherwise. Both
  // paths land in the same `sharedViewEventsQuery.data` effect that
  // sets `staleSavePeer`, so a 30s timeout is plenty for SSE while
  // still being a hard failure if SSE silently drops the frame and
  // we'd otherwise hide the regression behind the slower poll.
  const warning = page.getByTestId("block-saved-view-stale-warning");
  await expect(warning).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("text-saved-view-stale-actor")).toHaveText(
    BAILEY_FULL_NAME,
  );
  // The dialog itself stays open — the warning is inline, not a
  // modal that would steal focus and obscure Alice's pending edit.
  await expect(page.getByTestId("input-saved-view-name")).toBeVisible();

  // ── Step 3: "Reload latest" clears the warning and pulls fresh values ─
  // After Reload latest the live `input-filter-min-mb` should hold
  // Bailey's just-saved value (PEER_MIN_MB_FIRST) rather than the
  // seed value Alice loaded when she clicked the chip — proving
  // applySavedView ran against the freshly-invalidated query data.
  await page.getByTestId("button-saved-view-reload-latest").click();
  await expect(warning).toBeHidden({ timeout: 10_000 });
  await expect(page.getByTestId("input-filter-min-mb")).toHaveValue(
    PEER_MIN_MB_FIRST,
  );

  // ── Step 4: a second peer update re-arms the warning ─────────────
  // The dialog is still open; only the watermark cursor advanced.
  // Bailey's next save (with a different minMb so step 5 below can
  // unambiguously assert the in-flight POST body if it logs the
  // value) should re-surface the warning — this guards against a
  // bug where Reload latest accidentally tore down the events
  // subscription or set the cursor too far into the future.
  await baileyUpdates(PEER_MIN_MB_SECOND);
  await expect(warning).toBeVisible({ timeout: 30_000 });

  // ── Step 5: saving over the warning is allowed ───────────────────
  // The Save button is NOT disabled while the warning is shown — the
  // warning is advisory; Alice can still commit her edit if she
  // really wants to, and the OCC stale_view modal (#334) catches
  // the actual race on the server. We assert the upsert request
  // fires (regardless of the resulting status: with the watermark
  // Alice still has from Reload latest, it'll be 409 → opens the
  // OCC modal; the point is the Save click wasn't blocked).
  const upsertResp = page.waitForResponse(
    (r) =>
      r.url().includes("/public-api/webhooks/saved-views")
      && r.request().method() === "POST"
      && /expectedUpdatedAt/.test(r.request().postData() ?? ""),
    { timeout: 15_000 },
  );
  await page.getByTestId("button-saved-view-confirm").click();
  await upsertResp;

  // ── No "Maximum update depth" overlays appeared along the way ────
  // Pageerror is React's render-loop signal in dev — even a single
  // one means the Task #350 effect started looping. The list ought
  // to be empty for this spec; if it isn't, surface every error so
  // the failure points at the offending stack trace directly.
  expect(
    pageErrors.map((e) => e.message),
    "no React render-loop overlays should appear during the warning flow",
  ).toEqual([]);
});
