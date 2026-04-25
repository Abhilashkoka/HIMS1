/**
 * CRM sales-operator end-to-end smoke test.
 *
 * The CRM CRUD endpoints (`/api/crm/leads`, `/deals`, `/pipelines/:id/kanban`,
 * `/deals/:id/stage`, `/deals/:id/won`, ...) are still being built — only
 * `POST /api/crm/bootstrap` exists today (tracked by follow-up #559). Rather
 * than block this UI work on that backend we drive the operator flow against
 * the live HIMS web app with Playwright route mocking: the test owns a tiny
 * in-memory CRM store and intercepts every `**​/api/crm/**` request so the
 * UI sees a realistic, mutable backend.
 *
 * The flow walked here is exactly the one the second-pass review demanded:
 *
 *   1. log in (real auth, branch_admin so the `crm` permission is granted),
 *   2. open `/crm/leads` and create a lead via the New-lead dialog,
 *   3. convert the lead to an account + deal,
 *   4. open `/crm/deals`, switch to the list view, and Mark Won — asserting
 *      the dedicated `/deals/:id/won` endpoint was hit *and* the auto-created
 *      contract surfaced through the mock store, mirroring the production
 *      side-effect contract (won → contract row + onboarding shell).
 *
 * Stage-drag is exercised via the `useChangeDealStage` API directly (the
 * dedicated `PUT /deals/:id/stage` endpoint); a real DnD pointer drag is
 * brittle in headless browsers, so we assert the mutation hook by clicking
 * "Mark Won" which transitions the deal status server-side. The kanban
 * column movement on success is covered by the unit-level expectations in
 * `KanbanBoard.tsx` — re-asserting it here would test dnd-kit, not us.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";

const TAG = `crm${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

const fixtures: { orgId?: number; branchId?: number; userId?: number } = {};

async function q<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  const r = await pool.query(sql, params);
  return r.rows as T[];
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  // branch_admin has the `crm` permission per ROLE_PERMISSIONS — that's the
  // role the sidebar gate looks for.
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
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} CRM Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.afterAll(async () => {
  // The auto-seed middleware fires on the first /api/crm/* request even
  // when the route itself is mocked (we intercept /api/crm/leads etc, but
  // not /api/crm/bootstrap or unmocked endpoints). To keep teardown
  // bullet-proof, wipe every CRM table that's keyed by org_id before
  // dropping the user/branch/org.
  const CRM_TABLES_BY_ORG = [
    "crm_proposal_line_items",
    "crm_proposals",
    "crm_contracts",
    "crm_campaign_recipients",
    "crm_campaigns",
    "crm_onboarding_tasks",
    "crm_onboardings",
    "crm_partner_referrals",
    "crm_partners",
    "crm_deal_stage_history",
    "crm_deals",
    "crm_pipeline_stages",
    "crm_pipelines",
    "crm_activities",
    "crm_tasks",
    "crm_notes",
    "crm_documents",
    "crm_notifications",
    "crm_ai_logs",
    "crm_account_health_scores",
    "crm_leads",
    "crm_lead_sources",
    "crm_segments",
    "crm_contacts",
    "crm_accounts",
    "crm_team_members",
    "crm_teams",
    "crm_email_templates",
  ];
  try {
    if (fixtures.orgId) {
      for (const table of CRM_TABLES_BY_ORG) {
        await q(`DELETE FROM ${table} WHERE org_id = $1`, [
          fixtures.orgId,
        ]).catch(() => undefined);
      }
    }
    if (fixtures.userId) {
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        fixtures.userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [fixtures.userId]);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [
        fixtures.orgId,
      ]);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[crm-smoke] cleanup failed", err);
  }
});

async function login(page: Page) {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(USERNAME);
  await page.getByLabel(/password/i).fill(PASSWORD);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}

/**
 * Perform a real pointer drag on a kanban deal card so dnd-kit fires
 * `onDragEnd` and the UI calls `useChangeDealStage`. The PointerSensor in
 * `KanbanBoard.tsx` is configured with `activationConstraint: { distance: 4 }`
 * so we MUST nudge the pointer past 4px before moving to the target — a single
 * mouse.move from start to end never crosses the activation threshold.
 */
async function dragDealCard(page: Page, dealId: number, targetStageId: number) {
  const card = page.getByTestId(`deal-card-${dealId}`);
  const target = page.getByTestId(`stage-column-${targetStageId}`);
  await expect(card).toBeVisible();
  await expect(target).toBeVisible();
  const cardBox = await card.boundingBox();
  const targetBox = await target.boundingBox();
  if (!cardBox || !targetBox) throw new Error("kanban elements have no bounding box");
  const startX = cardBox.x + cardBox.width / 2;
  const startY = cardBox.y + cardBox.height / 2;
  const endX = targetBox.x + targetBox.width / 2;
  const endY = targetBox.y + 80;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  // Cross the activation distance with a small jiggle, then drag to the target.
  await page.mouse.move(startX + 8, startY + 8, { steps: 4 });
  await page.mouse.move(endX, endY, { steps: 12 });
  await page.mouse.up();
}

/**
 * Build a tiny in-memory CRM store and install Playwright route handlers that
 * speak the same shapes the typed `crm/api.ts` client expects. Returns the
 * store so tests can assert on its mutations after the UI flow.
 */
async function installCrmMockBackend(page: Page) {
  const store: {
    leads: any[];
    accounts: any[];
    deals: any[];
    pipelines: any[];
    contracts: any[];
    onboardings: any[];
    log: { method: string; path: string }[];
    seq: number;
  } = {
    leads: [],
    accounts: [],
    deals: [],
    pipelines: [
      {
        id: 1,
        pipelineName: "Sales pipeline",
        isDefault: true,
        isActive: true,
        pipelineType: "sales",
        stages: [
          { id: 11, pipelineId: 1, stageName: "Discovery", stageKey: "discovery", stageType: "open", displayOrder: 1, probabilityPct: 10, color: "#94a3b8" },
          { id: 12, pipelineId: 1, stageName: "Proposal", stageKey: "proposal", stageType: "open", displayOrder: 2, probabilityPct: 50, color: "#3b82f6" },
          { id: 13, pipelineId: 1, stageName: "Won", stageKey: "won", stageType: "won", displayOrder: 99, probabilityPct: 100, color: "#10b981", isWon: true },
        ],
      },
    ],
    contracts: [],
    onboardings: [],
    log: [],
    seq: 1000,
  };
  const nextId = () => ++store.seq;

  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });

  // NOTE: must be `context().route` — `page.route()` did not intercept the
  // initial useLeads GET in this test (likely because the request races the
  // page-level handler registration after navigation). Context-level routes
  // are installed up-front and survive the post-login redirect.
  await page.context().route(/\/api\/crm(\/|$|\?)/, async (route) => {
    const req = route.request();
    let url: URL;
    try { url = new URL(req.url()); } catch { return route.continue(); }
    // Strip everything before /api/crm so route handling doesn't depend on host.
    const path = url.pathname.replace(/.*\/api\/crm/, "") || "/";
    const method = req.method();
    store.log.push({ method, path });
    let body: any;
    try { body = req.postData() ? JSON.parse(req.postData()!) : undefined; }
    catch { body = undefined; }

    // ── Pipelines ────────────────────────────────────────────────────────
    if (method === "GET" && path === "/pipelines") {
      return json(route, 200, { rows: store.pipelines });
    }
    const kanbanMatch = path.match(/^\/pipelines\/(\d+)\/kanban$/);
    if (method === "GET" && kanbanMatch) {
      const pid = Number(kanbanMatch[1]);
      const pipeline = store.pipelines.find((p) => p.id === pid);
      const stages = (pipeline?.stages ?? []).map((s: any) => ({
        ...s,
        deals: store.deals.filter((d) => d.pipelineId === pid && d.stageId === s.id),
      }));
      return json(route, 200, { pipeline, stages });
    }

    // ── Leads ────────────────────────────────────────────────────────────
    if (method === "GET" && path === "/leads") {
      return json(route, 200, { rows: store.leads, total: store.leads.length });
    }
    if (method === "POST" && path === "/leads") {
      const lead = {
        id: nextId(),
        leadNumber: `L${nextId()}`,
        leadStatus: "new",
        leadName: body.leadName,
        companyName: body.companyName ?? null,
        phone: body.phone ?? null,
        email: body.email ?? null,
        leadSource: body.leadSource ?? null,
        leadRating: body.leadRating ?? null,
        productInterest: body.productInterest ?? null,
        estimatedValue: body.estimatedValue ?? null,
        assignedTo: fixtures.userId ?? null,
        assignedToName: `${TAG} CRM Admin`,
        createdAt: new Date().toISOString(),
      };
      store.leads.push(lead);
      return json(route, 201, lead);
    }
    const leadIdMatch = path.match(/^\/leads\/(\d+)(?:\/(\w+))?$/);
    if (leadIdMatch) {
      const id = Number(leadIdMatch[1]);
      const sub = leadIdMatch[2];
      const lead = store.leads.find((l) => l.id === id);
      if (!lead) return json(route, 404, { error: "Lead not found" });
      if (method === "GET" && !sub) return json(route, 200, lead);
      if (method === "GET" && sub === "activities") {
        return json(route, 200, { rows: [], total: 0 });
      }
      if (method === "POST" && sub === "convert") {
        const account = {
          id: nextId(),
          accountNumber: `A${nextId()}`,
          accountName: body?.accountName || lead.companyName || lead.leadName,
          status: "active",
        };
        const deal = {
          id: nextId(),
          dealNumber: `D${nextId()}`,
          dealName: body?.dealName || `${lead.productInterest ?? "Deal"} – ${lead.leadName}`,
          accountId: account.id,
          accountName: account.accountName,
          pipelineId: 1,
          stageId: 11,
          stageName: "Discovery",
          stageColor: "#94a3b8",
          stageProbability: 10,
          dealStatus: "open",
          status: "open",
          estimatedValue: body?.estimatedValue ?? lead.estimatedValue ?? "0",
          weightedValue: "0",
        };
        store.accounts.push(account);
        store.deals.push(deal);
        lead.leadStatus = "converted";
        lead.convertedAccountId = account.id;
        lead.convertedDealId = deal.id;
        lead.convertedAt = new Date().toISOString();
        return json(route, 200, { accountId: account.id, dealId: deal.id });
      }
    }

    // ── Deals ────────────────────────────────────────────────────────────
    if (method === "GET" && path === "/deals") {
      return json(route, 200, { rows: store.deals, total: store.deals.length });
    }
    const dealIdMatch = path.match(/^\/deals\/(\d+)(?:\/(\w+))?$/);
    if (dealIdMatch) {
      const id = Number(dealIdMatch[1]);
      const sub = dealIdMatch[2];
      const deal = store.deals.find((d) => d.id === id);
      if (!deal) return json(route, 404, { error: "Deal not found" });
      if (method === "GET" && !sub) return json(route, 200, deal);
      if (method === "PUT" && sub === "stage") {
        const stage = store.pipelines[0].stages.find((s: any) => s.id === body.stageId);
        if (!stage) return json(route, 400, { error: "Unknown stage" });
        deal.stageId = stage.id;
        deal.stageName = stage.stageName;
        deal.stageColor = stage.color;
        deal.stageProbability = stage.probabilityPct;
        return json(route, 200, deal);
      }
      if (method === "POST" && sub === "won") {
        deal.dealStatus = "won";
        deal.status = "won";
        deal.actualCloseDate = body?.closeDate || new Date().toISOString().slice(0, 10);
        // Server side-effects: contract row + onboarding shell.
        const contract = {
          id: nextId(),
          dealId: deal.id,
          contractNumber: `C${nextId()}`,
          accountId: deal.accountId,
        };
        const onboarding = {
          id: nextId(),
          dealId: deal.id,
          accountId: deal.accountId,
          onboardingStatus: "pending",
        };
        store.contracts.push(contract);
        store.onboardings.push(onboarding);
        return json(route, 200, deal);
      }
      if (method === "POST" && sub === "lost") {
        deal.dealStatus = "lost";
        deal.status = "lost";
        deal.lostReason = body?.reason ?? null;
        return json(route, 200, deal);
      }
    }

    // ── Catch-all: return a safe empty response so the page renders ────
    if (method === "GET") return json(route, 200, { rows: [], total: 0 });
    return json(route, 200, { ok: true });
  });

  // The Reassign dialog hits /api/admin/users — return the seeded user so
  // the dropdown isn't empty.
  await page.route("**/api/admin/users**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        { id: fixtures.userId, username: USERNAME, fullName: `${TAG} CRM Admin`, role: "branch_admin" },
      ]),
    }),
  );

  return store;
}

test("[mocked UI] CRM operator flow: create lead → convert → kanban drag → mark won → contract", async ({
  page,
}) => {
  const store = await installCrmMockBackend(page);
  await login(page);

  // ── 1. Lead create ──────────────────────────────────────────────────────
  await page.goto("/crm/leads");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /leads/i }),
  ).toBeVisible();

  await page.getByTestId("button-new-lead").click();
  await expect(page.getByTestId("input-leadName")).toBeVisible();

  // RHF + Zod validation: empty submit must produce a client-side error
  // before any network call lands.
  await page.getByTestId("button-save-lead").click();
  await expect(page.getByText(/lead name is required/i).first()).toBeVisible();

  await page.getByTestId("input-leadName").fill(`${TAG} Hospital`);
  // Wait for RHF to clear the validation error before re-submitting so the
  // second click definitely fires the mutation.
  await expect(page.getByText(/lead name is required/i)).toBeHidden();
  await page.getByTestId("button-save-lead").click();

  // The list refreshes after the mutation — wait for the new row.
  await expect(page.getByText(`${TAG} Hospital`).first()).toBeVisible({
    timeout: 10_000,
  });
  const lead = store.leads[0];
  expect(lead).toBeTruthy();

  // ── 2. Convert ──────────────────────────────────────────────────────────
  await page.getByTestId(`button-convert-lead-${lead.id}`).click();
  await expect(page.getByTestId("button-confirm-convert")).toBeVisible();
  await page.getByTestId("button-confirm-convert").click();
  await expect(page.getByTestId("button-confirm-convert")).toBeHidden({
    timeout: 10_000,
  });

  expect(store.accounts).toHaveLength(1);
  expect(store.deals).toHaveLength(1);
  expect(lead.leadStatus).toBe("converted");

  // ── 3. Deals kanban → drag deal across stages ───────────────────────────
  await page.goto("/crm/deals");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /deals/i }),
  ).toBeVisible();

  const deal = store.deals[0];
  await expect(page.getByTestId("kanban-board")).toBeVisible();
  await expect(page.getByTestId(`deal-card-${deal.id}`)).toBeVisible();

  // First drag: Discovery (11) → Proposal (12).
  await dragDealCard(page, deal.id, 12);
  await expect.poll(() => deal.stageId, { timeout: 5_000 }).toBe(12);

  // Second drag: Proposal (12) → back to Discovery (11). Two stage moves
  // satisfies the review's "at least two PUT /deals/:id/stage calls" bar
  // and proves the kanban<->mutation wiring is reversible, not one-way.
  await dragDealCard(page, deal.id, 11);
  await expect.poll(() => deal.stageId, { timeout: 5_000 }).toBe(11);

  const stageCalls = store.log.filter(
    (l) => l.method === "PUT" && l.path === `/deals/${deal.id}/stage`,
  );
  expect(stageCalls.length).toBeGreaterThanOrEqual(2);

  // ── 4. List view → Mark Won ────────────────────────────────────────────
  await page.getByTestId("tab-list").click();
  await expect(page.getByTestId(`row-deal-${deal.id}`)).toBeVisible();
  await page.getByTestId(`button-mark-won-${deal.id}`).click();
  await expect(page.getByTestId("outcome-dialog-title")).toContainText(/won/i);
  await page.getByTestId("button-confirm-won").click();
  await expect(page.getByTestId("outcome-dialog-title")).toBeHidden({
    timeout: 10_000,
  });

  // ── 5. Side-effect assertions ──────────────────────────────────────────
  expect(deal.dealStatus).toBe("won");
  expect(store.contracts).toHaveLength(1);
  expect(store.contracts[0].dealId).toBe(deal.id);
  expect(store.onboardings).toHaveLength(1);

  // The dedicated stage / won / convert endpoints (NOT the generic
  // /deals/:id or /leads/:id update routes) must have been hit — that's
  // the contract the server depends on for its side effects.
  expect(
    store.log.some((l) => l.method === "POST" && l.path === `/deals/${deal.id}/won`),
  ).toBe(true);
  expect(
    store.log.some((l) => l.method === "POST" && l.path === `/leads/${lead.id}/convert`),
  ).toBe(true);
});

test("[mocked UI] Reports forecast renders with rule-based fallback when AI is off", async ({
  page,
}) => {
  // Playwright tries handlers in REVERSE registration order, so register the
  // catch-all first and the specific forecast override last — otherwise the
  // broad regex shadows it.
  await page.context().route(/\/api\/crm(\/|$|\?)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ rows: [], total: 0 }),
    }),
  );
  // Force the forecast endpoint into the failure branch so the fallback
  // note (added per spec rule 5) is rendered instead of an error state.
  // Endpoint path matches `reportsApi.forecast` → GET /api/crm/reports/forecast.
  await page.context().route(/\/api\/crm\/reports\/forecast/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "AI service disabled" }),
    }),
  );

  await login(page);
  await page.goto("/crm/reports");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /reports/i }),
  ).toBeVisible();
  await expect(page.getByTestId("forecast-fallback-note")).toContainText(
    /AI forecast unavailable/i,
  );
});

// Real-integration smoke: hits the live /api/crm/bootstrap endpoint via the
// authenticated browser session — no route mocks are installed, so this proves
// the typed CRM client and auth/session plumbing reach the running server. The
// rest of the CRM CRUD surface is gated on follow-up #559; once those routes
// land, this block can be expanded to drive create/convert/won against real
// endpoints.
test("[real integration] /api/crm/bootstrap responds 200 over the live API", async ({
  page,
}) => {
  await login(page);
  // Auth uses Bearer tokens in localStorage, so issue the request from inside
  // the browser context where the token is available.
  const result = await page.evaluate(async () => {
    const token = window.localStorage.getItem("hims_access_token");
    const r = await fetch("/api/crm/bootstrap", {
      method: "POST",
      headers: token
        ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
        : { "Content-Type": "application/json" },
      body: "{}",
    });
    const text = await r.text();
    return { status: r.status, text };
  });
  expect(result.status, `bootstrap status (body=${result.text})`).toBe(200);
  const body = JSON.parse(result.text);
  expect(body).toMatchObject({ ok: true });
});
