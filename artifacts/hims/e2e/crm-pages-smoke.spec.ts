/**
 * CRM pages smoke suite.
 *
 * Sister spec to `crm-sales-operator-smoke.spec.ts`. Where the operator
 * smoke walks the lead → convert → kanban-drag → mark-won happy path,
 * this file covers the rest of the surface area called out in
 * follow-up #561 so the CRM pages can't silently regress:
 *
 *   1. login (real auth via the API server),
 *   2. sidebar CRM nav visibility per role
 *      (branch_admin sees it, nurse — who has no `crm` permission — does not),
 *   3. lead create + convert flow (CRM core — kept here too so this file
 *      can be re-run in isolation as the canonical CRM smoke),
 *   4. deal create via the New-deal dialog + kanban stage drag,
 *   5. pipeline stage creation,
 *   6. proposal create + send + accept,
 *   7. onboarding project create,
 *   8. partner create,
 *   9. reports navigation (catalog renders, forecast pane mounts).
 *
 * Like the sister spec, the CRM CRUD endpoints are still being built
 * (`POST /api/crm/bootstrap` is the only one wired today — follow-up
 * #559) so we install Playwright route mocks that drive a tiny
 * in-memory store. The shapes match what the typed `crm/api.ts` client
 * expects so the UI exercises the real React Query / RHF wiring.
 */
import { test, expect, type Page, type Route } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";

const TAG = `crmpg${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — same canned hash used by the
// sister CRM spec and the cancellation-mappings spec.
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const ADMIN_USERNAME = `${TAG}-admin`;
const NURSE_USERNAME = `${TAG}-nurse`;

const fixtures: {
  orgId?: number;
  branchId?: number;
  adminId?: number;
  nurseId?: number;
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

  // branch_admin → has `crm` permission per ROLE_PERMISSIONS, sees the CRM
  // sidebar group and may use every CRM page.
  const [{ id: adminId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'branch_admin', $5, true) RETURNING id`,
    [orgId, ADMIN_USERNAME, PASSWORD_HASH, `${TAG} CRM Admin`, branchId],
  );
  fixtures.adminId = adminId;

  // nurse → has no `crm` permission (only dashboard/patients/etc.).  Used to
  // assert the sidebar visibility gate hides the CRM group entirely.
  const [{ id: nurseId }] = await q<{ id: number }>(
    `INSERT INTO auth_users (org_id, username, password_hash, full_name, role, branch_id, is_active)
     VALUES ($1, $2, $3, $4, 'nurse', $5, true) RETURNING id`,
    [orgId, NURSE_USERNAME, PASSWORD_HASH, `${TAG} Nurse`, branchId],
  );
  fixtures.nurseId = nurseId;
});

test.afterAll(async () => {
  // Mirror the sister spec's defensive cleanup: the live /api/crm/*
  // bootstrap may have written rows even though the rest of the API is
  // mocked, so wipe every CRM table keyed by org_id before dropping the
  // user/branch/org.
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
        await q(`DELETE FROM ${table} WHERE org_id = $1`, [fixtures.orgId]).catch(
          () => undefined,
        );
      }
    }
    for (const userId of [fixtures.adminId, fixtures.nurseId]) {
      if (!userId) continue;
      await q(`DELETE FROM auth_sessions WHERE user_id = $1`, [userId]).catch(
        () => undefined,
      );
      await q(`DELETE FROM auth_refresh_tokens WHERE user_id = $1`, [
        userId,
      ]).catch(() => undefined);
      await q(`DELETE FROM auth_users WHERE id = $1`, [userId]);
    }
    if (fixtures.branchId) {
      await q(`DELETE FROM auth_branches WHERE id = $1`, [fixtures.branchId]);
    }
    if (fixtures.orgId) {
      await q(`DELETE FROM auth_organizations WHERE id = $1`, [fixtures.orgId]);
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("[crm-pages-smoke] cleanup failed", err);
  }
});

async function logout(page: Page) {
  // The auth context keeps the access/refresh token in localStorage and
  // its in-memory React state is hydrated from there at mount time —
  // clearing storage alone leaves `isAuthenticated=true` until the app
  // remounts. Clearing storage on a blank origin and then forcing a
  // full reload to /login flushes both layers and surfaces the login
  // form deterministically, regardless of which sidebar layout is up.
  await page.goto("/");
  await page.evaluate(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  await page.goto("/login");
  await page.reload();
  await expect(page.getByLabel(/username/i)).toBeVisible({ timeout: 10_000 });
}

interface MockStore {
  leads: any[];
  accounts: any[];
  deals: any[];
  pipelines: any[];
  proposals: any[];
  partners: any[];
  onboardings: any[];
  log: { method: string; path: string }[];
  seq: number;
}

/**
 * In-memory CRM backend. Returns the store so tests can assert on
 * mutations made by the UI.  Endpoint shapes mirror the typed CRM
 * client in `src/lib/crm/api.ts`.
 */
async function installCrmMockBackend(page: Page): Promise<MockStore> {
  const store: MockStore = {
    leads: [],
    accounts: [
      // Seed a single account so the proposal/onboarding/deal pickers
      // have something to choose; these flows do not need full account
      // CRUD coverage themselves.
      {
        id: 200,
        accountNumber: "A200",
        accountName: `${TAG} Seeded Hospital`,
        status: "active",
      },
    ],
    deals: [],
    pipelines: [
      {
        id: 1,
        pipelineName: "Sales pipeline",
        isDefault: true,
        isActive: true,
        pipelineType: "sales",
        stages: [
          {
            id: 11,
            pipelineId: 1,
            stageName: "Discovery",
            stageKey: "discovery",
            stageType: "open",
            displayOrder: 1,
            probabilityPct: 10,
            color: "#94a3b8",
          },
          {
            id: 12,
            pipelineId: 1,
            stageName: "Proposal",
            stageKey: "proposal",
            stageType: "open",
            displayOrder: 2,
            probabilityPct: 50,
            color: "#3b82f6",
          },
          {
            id: 13,
            pipelineId: 1,
            stageName: "Won",
            stageKey: "won",
            stageType: "won",
            displayOrder: 99,
            probabilityPct: 100,
            color: "#10b981",
            isWon: true,
          },
        ],
      },
    ],
    proposals: [],
    partners: [],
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

  // Context-level route so it survives the post-login redirect — page-level
  // routes raced the initial useLeads GET in the sister spec.
  await page.context().route(/\/api\/crm(\/|$|\?)/, async (route) => {
    const req = route.request();
    let url: URL;
    try {
      url = new URL(req.url());
    } catch {
      return route.continue();
    }
    const path = url.pathname.replace(/.*\/api\/crm/, "") || "/";
    const method = req.method();
    store.log.push({ method, path });
    let body: any;
    try {
      body = req.postData() ? JSON.parse(req.postData()!) : undefined;
    } catch {
      body = undefined;
    }

    // ── Pipelines ─────────────────────────────────────────────────────
    if (method === "GET" && path === "/pipelines") {
      return json(route, 200, { rows: store.pipelines });
    }
    const kanbanMatch = path.match(/^\/pipelines\/(\d+)\/kanban$/);
    if (method === "GET" && kanbanMatch) {
      const pid = Number(kanbanMatch[1]);
      const pipeline = store.pipelines.find((p) => p.id === pid);
      const stages = (pipeline?.stages ?? []).map((s: any) => ({
        ...s,
        deals: store.deals.filter(
          (d) => d.pipelineId === pid && d.stageId === s.id,
        ),
      }));
      return json(route, 200, { pipeline, stages });
    }
    const stageCreateMatch = path.match(/^\/pipelines\/(\d+)\/stages$/);
    if (method === "POST" && stageCreateMatch) {
      const pid = Number(stageCreateMatch[1]);
      const pipeline = store.pipelines.find((p) => p.id === pid);
      if (!pipeline) return json(route, 404, { error: "Pipeline not found" });
      const stage = {
        id: nextId(),
        pipelineId: pid,
        stageName: body.stageName,
        stageType: body.stageType ?? "open",
        displayOrder: (pipeline.stages?.length ?? 0) + 1,
        probabilityPct: body.probabilityPct ?? 0,
        color: body.color ?? "#94a3b8",
        autoCreateTask: !!body.autoCreateTask,
      };
      pipeline.stages = [...(pipeline.stages ?? []), stage];
      return json(route, 201, stage);
    }

    // ── Leads ─────────────────────────────────────────────────────────
    if (method === "GET" && path === "/leads") {
      return json(route, 200, {
        rows: store.leads,
        total: store.leads.length,
      });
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
        assignedTo: fixtures.adminId ?? null,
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
          accountName:
            body?.accountName || lead.companyName || lead.leadName,
          status: "active",
        };
        const deal = {
          id: nextId(),
          dealNumber: `D${nextId()}`,
          dealName:
            body?.dealName ||
            `${lead.productInterest ?? "Deal"} – ${lead.leadName}`,
          accountId: account.id,
          accountName: account.accountName,
          pipelineId: 1,
          stageId: 11,
          stageName: "Discovery",
          stageColor: "#94a3b8",
          stageProbability: 10,
          dealStatus: "open",
          status: "open",
          estimatedValue:
            body?.estimatedValue ?? lead.estimatedValue ?? "0",
          weightedValue: "0",
        };
        store.accounts.push(account);
        store.deals.push(deal);
        lead.leadStatus = "converted";
        lead.convertedAccountId = account.id;
        lead.convertedDealId = deal.id;
        lead.convertedAt = new Date().toISOString();
        return json(route, 200, {
          accountId: account.id,
          dealId: deal.id,
        });
      }
    }

    // ── Accounts ──────────────────────────────────────────────────────
    if (method === "GET" && path === "/accounts") {
      return json(route, 200, {
        rows: store.accounts,
        total: store.accounts.length,
      });
    }

    // ── Deals ─────────────────────────────────────────────────────────
    if (method === "GET" && path === "/deals") {
      return json(route, 200, {
        rows: store.deals,
        total: store.deals.length,
      });
    }
    if (method === "POST" && path === "/deals") {
      const stage = store.pipelines[0].stages.find(
        (s: any) => s.id === Number(body.stageId),
      );
      const account = store.accounts.find(
        (a) => a.id === Number(body.accountId),
      );
      const deal = {
        id: nextId(),
        dealNumber: `D${nextId()}`,
        dealName: body.dealName,
        accountId: body.accountId ?? null,
        accountName: account?.accountName ?? null,
        pipelineId: Number(body.pipelineId),
        stageId: Number(body.stageId),
        stageName: stage?.stageName ?? null,
        stageColor: stage?.color ?? null,
        stageProbability: stage?.probabilityPct ?? null,
        dealStatus: "open",
        status: "open",
        estimatedValue: body.estimatedValue ?? "0",
        weightedValue: "0",
        expectedCloseDate: body.expectedCloseDate ?? null,
      };
      store.deals.push(deal);
      return json(route, 201, deal);
    }
    const dealIdMatch = path.match(/^\/deals\/(\d+)(?:\/(\w+))?$/);
    if (dealIdMatch) {
      const id = Number(dealIdMatch[1]);
      const sub = dealIdMatch[2];
      const deal = store.deals.find((d) => d.id === id);
      if (!deal) return json(route, 404, { error: "Deal not found" });
      if (method === "GET" && !sub) return json(route, 200, deal);
      if (method === "PUT" && sub === "stage") {
        const stage = store.pipelines[0].stages.find(
          (s: any) => s.id === body.stageId,
        );
        if (!stage) return json(route, 400, { error: "Unknown stage" });
        deal.stageId = stage.id;
        deal.stageName = stage.stageName;
        deal.stageColor = stage.color;
        deal.stageProbability = stage.probabilityPct;
        return json(route, 200, deal);
      }
    }

    // ── Proposals ─────────────────────────────────────────────────────
    if (method === "GET" && path === "/proposals") {
      return json(route, 200, {
        rows: store.proposals,
        total: store.proposals.length,
      });
    }
    if (method === "POST" && path === "/proposals") {
      const proposal = {
        id: nextId(),
        proposalNumber: `P${nextId()}`,
        proposalTitle: body.proposalTitle,
        proposalStatus: "draft",
        status: "draft",
        accountId: body.accountId ?? null,
        accountName:
          store.accounts.find((a) => a.id === body.accountId)?.accountName ??
          null,
        dealId: body.dealId ?? null,
        totalAmount: body.totalAmount ?? "0",
        subtotal: body.subtotal ?? "0",
        validUntil: body.validUntil ?? null,
        lineItems: body.lineItems ?? [],
      };
      store.proposals.push(proposal);
      return json(route, 201, proposal);
    }
    const proposalIdMatch = path.match(/^\/proposals\/(\d+)(?:\/(\w+))?$/);
    if (proposalIdMatch) {
      const id = Number(proposalIdMatch[1]);
      const sub = proposalIdMatch[2];
      const proposal = store.proposals.find((p) => p.id === id);
      if (!proposal) return json(route, 404, { error: "Proposal not found" });
      if (method === "GET" && !sub) return json(route, 200, proposal);
      if (method === "POST" && sub === "send") {
        proposal.proposalStatus = "sent";
        proposal.status = "sent";
        proposal.sentAt = new Date().toISOString();
        return json(route, 200, proposal);
      }
      if (method === "POST" && sub === "accept") {
        proposal.proposalStatus = "accepted";
        proposal.status = "accepted";
        proposal.acceptedAt = new Date().toISOString();
        return json(route, 200, proposal);
      }
      if (method === "POST" && sub === "reject") {
        proposal.proposalStatus = "rejected";
        proposal.status = "rejected";
        return json(route, 200, proposal);
      }
    }

    // ── Onboardings ───────────────────────────────────────────────────
    if (method === "GET" && path === "/onboardings") {
      return json(route, 200, {
        rows: store.onboardings,
        total: store.onboardings.length,
      });
    }
    if (method === "POST" && path === "/onboardings") {
      const account = store.accounts.find((a) => a.id === body.accountId);
      const onboarding = {
        id: nextId(),
        onboardingNumber: `O${nextId()}`,
        accountId: body.accountId,
        accountName: account?.accountName ?? null,
        kickoffDate: body.kickoffDate ?? null,
        targetGoliveDate: body.targetGoliveDate ?? null,
        onboardingStatus: "pending",
        status: "pending",
        progressPercent: 0,
      };
      store.onboardings.push(onboarding);
      return json(route, 201, onboarding);
    }

    // ── Partners ──────────────────────────────────────────────────────
    if (method === "GET" && path === "/partners") {
      return json(route, 200, {
        rows: store.partners,
        total: store.partners.length,
      });
    }
    if (method === "POST" && path === "/partners") {
      const partner = {
        id: nextId(),
        partnerNumber: `PT${nextId()}`,
        partnerName: body.partnerName,
        partnerType: body.partnerType,
        contactName: body.contactName ?? null,
        email: body.email ?? null,
        phone: body.phone ?? null,
        partnerStatus: "prospect",
        status: "prospect",
        totalReferrals: 0,
        totalConversions: 0,
        totalCommissionEarned: "0",
      };
      store.partners.push(partner);
      return json(route, 201, partner);
    }

    // ── Reports ───────────────────────────────────────────────────────
    if (method === "GET" && path === "/reports/forecast") {
      return json(route, 200, {
        period: "this_quarter",
        pipelineValue: 100000,
        weightedForecast: 50000,
        aiForecast: 60000,
        commitForecast: 40000,
        bestCaseForecast: 90000,
        aiInsight: "Pipeline trending up 12% week-over-week.",
      });
    }

    // Catch-all: return safe empty payload so any other CRM endpoint the
    // page polls (campaigns list, contacts, etc.) doesn't error out.
    if (method === "GET") return json(route, 200, { rows: [], total: 0 });
    return json(route, 200, { ok: true });
  });

  // The Reassign / owner-picker dialogs hit /api/admin/users — return the
  // seeded admin user so the dropdown isn't empty.
  await page.route("**/api/admin/users**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: fixtures.adminId,
          username: ADMIN_USERNAME,
          fullName: `${TAG} CRM Admin`,
          role: "branch_admin",
        },
      ]),
    }),
  );

  return store;
}

/**
 * Drag a kanban card past dnd-kit's 4px activation distance and into a
 * target stage column. Mirrors the helper in the sister spec — kept
 * inline so the two files don't depend on each other.
 */
async function dragDealCard(
  page: Page,
  dealId: number,
  targetStageId: number,
) {
  const card = page.getByTestId(`deal-card-${dealId}`);
  const target = page.getByTestId(`stage-column-${targetStageId}`);
  await expect(card).toBeVisible();
  await expect(target).toBeVisible();
  const cardBox = await card.boundingBox();
  const targetBox = await target.boundingBox();
  if (!cardBox || !targetBox) {
    throw new Error("kanban elements have no bounding box");
  }
  const startX = cardBox.x + cardBox.width / 2;
  const startY = cardBox.y + cardBox.height / 2;
  const endX = targetBox.x + targetBox.width / 2;
  const endY = targetBox.y + 80;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 8, startY + 8, { steps: 4 });
  await page.mouse.move(endX, endY, { steps: 12 });
  await page.mouse.up();
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

test("[mocked UI] sidebar CRM nav is visible to branch_admin and hidden from nurse", async ({
  page,
}) => {
  await installCrmMockBackend(page);

  // Branch admin → CRM group present.
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });
  // Wait for the shell to mount before asserting sidebar.
  const crmGroup = page.getByTestId("nav-group-crm");
  await expect(crmGroup).toBeVisible({ timeout: 15_000 });
  // Sidebar groups are collapsed by default; click to expand and then
  // spot-check a few children render so we know the gate isn't only
  // hiding the group button.
  await crmGroup.click();
  await expect(page.getByTestId("nav-crm-leads")).toBeVisible();
  await expect(page.getByTestId("nav-crm-deals")).toBeVisible();
  await expect(page.getByTestId("nav-crm-reports")).toBeVisible();

  await logout(page);

  // Nurse → no `crm` permission, group should be absent.
  await login(page, { username: NURSE_USERNAME, password: PASSWORD });
  // Dashboard nav is always present — wait for the shell, then assert
  // CRM is not rendered.
  await expect(page.locator("nav, [role='navigation']").first()).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("nav-group-crm")).toHaveCount(0);
});

test("[mocked UI] /crm/leads — create a lead and convert it to account+deal", async ({
  page,
}) => {
  const store = await installCrmMockBackend(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/crm/leads");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /leads/i }),
  ).toBeVisible();

  await page.getByTestId("button-new-lead").click();
  await expect(page.getByTestId("input-leadName")).toBeVisible();
  await page.getByTestId("input-leadName").fill(`${TAG} Apollo Care`);
  await page.getByTestId("button-save-lead").click();

  await expect(page.getByText(`${TAG} Apollo Care`).first()).toBeVisible({
    timeout: 10_000,
  });
  const lead = store.leads[store.leads.length - 1];
  expect(lead).toBeTruthy();

  await page.getByTestId(`button-convert-lead-${lead.id}`).click();
  await expect(page.getByTestId("button-confirm-convert")).toBeVisible();
  await page.getByTestId("button-confirm-convert").click();
  await expect(page.getByTestId("button-confirm-convert")).toBeHidden({
    timeout: 10_000,
  });

  expect(lead.leadStatus).toBe("converted");
  expect(
    store.log.some(
      (l) => l.method === "POST" && l.path === `/leads/${lead.id}/convert`,
    ),
  ).toBe(true);
});

test("[mocked UI] /crm/deals — create a deal via dialog and move it across stages", async ({
  page,
}) => {
  const store = await installCrmMockBackend(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/crm/deals");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /deals/i }),
  ).toBeVisible();
  // Pipeline picker should auto-default to the seeded "Sales pipeline".
  await expect(page.getByTestId("kanban-board")).toBeVisible();

  // ── Create a deal via the New deal dialog ────────────────────────────
  await page.getByTestId("button-new-deal").click();
  await expect(page.getByTestId("input-deal-name")).toBeVisible();
  await page.getByTestId("input-deal-name").fill(`${TAG} Implementation deal`);

  // Account picker (Radix Select) — open then click the seeded option.
  await page.getByTestId("select-deal-account").click();
  await page
    .getByRole("option", { name: `${TAG} Seeded Hospital` })
    .click();

  // Pipeline + stage are required; the pipeline defaulted from the page
  // state, but the stage select needs an explicit choice.
  await page.getByTestId("select-deal-stage").click();
  await page.getByRole("option", { name: "Discovery" }).click();

  await page.getByTestId("button-save-deal").click();
  // The dialog closes on success.
  await expect(page.getByTestId("input-deal-name")).toBeHidden({
    timeout: 10_000,
  });

  expect(store.deals).toHaveLength(1);
  const deal = store.deals[0];
  expect(deal.dealName).toBe(`${TAG} Implementation deal`);
  expect(deal.stageId).toBe(11);

  // ── Drag the new card from Discovery → Proposal ─────────────────────
  await expect(page.getByTestId(`deal-card-${deal.id}`)).toBeVisible();
  await dragDealCard(page, deal.id, 12);
  await expect.poll(() => deal.stageId, { timeout: 5_000 }).toBe(12);

  // Confirm the dedicated stage endpoint was hit (not the generic update).
  expect(
    store.log.some(
      (l) => l.method === "PUT" && l.path === `/deals/${deal.id}/stage`,
    ),
  ).toBe(true);
});

test("[mocked UI] /crm/pipelines — add a new stage to an existing pipeline", async ({
  page,
}) => {
  const store = await installCrmMockBackend(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/crm/pipelines");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /pipelines/i }),
  ).toBeVisible();

  await page.getByTestId("card-pipeline-1").scrollIntoViewIfNeeded();
  await page.getByTestId("button-add-stage-1").click();
  await expect(page.getByTestId("input-stage-name")).toBeVisible();
  await page.getByTestId("input-stage-name").fill(`${TAG} Negotiation`);
  await page.getByTestId("button-save-stage").click();

  await expect(page.getByTestId("input-stage-name")).toBeHidden({
    timeout: 10_000,
  });
  // The mock store should have appended a stage to pipeline #1.
  const pipeline = store.pipelines[0];
  expect(pipeline.stages.some((s: any) => s.stageName === `${TAG} Negotiation`)).toBe(
    true,
  );
});

test("[mocked UI] /crm/proposals — create proposals and exercise send + accept + reject", async ({
  page,
}) => {
  const store = await installCrmMockBackend(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/crm/proposals");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /proposals/i }),
  ).toBeVisible();

  // ── Create ──────────────────────────────────────────────────────────
  await page.getByTestId("button-new-proposal").click();
  await expect(page.getByTestId("input-proposal-title")).toBeVisible();
  await page
    .getByTestId("input-proposal-title")
    .fill(`${TAG} HIS rollout quote`);
  // The dialog seeds one empty line item — give it a name so the form
  // submits cleanly (item name is required by the schema).
  await page
    .getByTestId("input-line-item-name-0")
    .fill(`${TAG} HIS module licence`);
  await page.getByTestId("button-save-proposal").click();
  await expect(page.getByTestId("input-proposal-title")).toBeHidden({
    timeout: 10_000,
  });

  expect(store.proposals).toHaveLength(1);
  const proposal = store.proposals[0];
  expect(proposal.proposalStatus).toBe("draft");

  // The new draft row should be in the list with a Send button.
  await expect(page.getByTestId(`row-proposal-${proposal.id}`)).toBeVisible();

  // ── Send ────────────────────────────────────────────────────────────
  await page.getByTestId(`button-send-proposal-${proposal.id}`).click();
  await expect
    .poll(() => proposal.proposalStatus, { timeout: 5_000 })
    .toBe("sent");
  expect(
    store.log.some(
      (l) =>
        l.method === "POST" && l.path === `/proposals/${proposal.id}/send`,
    ),
  ).toBe(true);

  // ── Accept ──────────────────────────────────────────────────────────
  // Once status flips to "sent" the row exposes Accept / Reject.
  await expect(
    page.getByTestId(`button-accept-proposal-${proposal.id}`),
  ).toBeVisible({ timeout: 10_000 });
  await page.getByTestId(`button-accept-proposal-${proposal.id}`).click();
  await expect
    .poll(() => proposal.proposalStatus, { timeout: 5_000 })
    .toBe("accepted");
  expect(
    store.log.some(
      (l) =>
        l.method === "POST" && l.path === `/proposals/${proposal.id}/accept`,
    ),
  ).toBe(true);

  // ── Reject path on a fresh proposal ─────────────────────────────────
  // The accept transition is terminal so we can't reuse the first
  // proposal — create a second one, send it, then reject it from the
  // sent-state action group. Covers the proposals page's reject
  // mutation hook end-to-end.
  await page.getByTestId("button-new-proposal").click();
  await expect(page.getByTestId("input-proposal-title")).toBeVisible();
  await page
    .getByTestId("input-proposal-title")
    .fill(`${TAG} HIS rollout — alt vendor`);
  await page
    .getByTestId("input-line-item-name-0")
    .fill(`${TAG} HIS module licence (alt)`);
  await page.getByTestId("button-save-proposal").click();
  await expect(page.getByTestId("input-proposal-title")).toBeHidden({
    timeout: 10_000,
  });

  expect(store.proposals).toHaveLength(2);
  const rejected = store.proposals[1];
  await page.getByTestId(`button-send-proposal-${rejected.id}`).click();
  await expect
    .poll(() => rejected.proposalStatus, { timeout: 5_000 })
    .toBe("sent");

  await expect(
    page.getByTestId(`button-reject-proposal-${rejected.id}`),
  ).toBeVisible({ timeout: 10_000 });
  await page.getByTestId(`button-reject-proposal-${rejected.id}`).click();
  await expect
    .poll(() => rejected.proposalStatus, { timeout: 5_000 })
    .toBe("rejected");
  expect(
    store.log.some(
      (l) =>
        l.method === "POST" && l.path === `/proposals/${rejected.id}/reject`,
    ),
  ).toBe(true);
});

test("[mocked UI] /crm/onboarding — create an onboarding project for a seeded account", async ({
  page,
}) => {
  const store = await installCrmMockBackend(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/crm/onboarding");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /onboarding/i }),
  ).toBeVisible();

  await page.getByTestId("button-new-onboarding").click();
  await expect(page.getByTestId("select-onboarding-account")).toBeVisible();
  await page.getByTestId("select-onboarding-account").click();
  await page
    .getByRole("option", { name: `${TAG} Seeded Hospital` })
    .click();
  await page.getByTestId("button-save-onboarding").click();

  await expect(page.getByTestId("select-onboarding-account")).toBeHidden({
    timeout: 10_000,
  });
  expect(store.onboardings).toHaveLength(1);
  expect(store.onboardings[0].accountId).toBe(200);
});

test("[mocked UI] /crm/partners — create a channel partner and see it in the list", async ({
  page,
}) => {
  const store = await installCrmMockBackend(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/crm/partners");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /partners/i }),
  ).toBeVisible();

  await page.getByTestId("button-new-partner").click();
  await expect(page.getByTestId("input-partner-name")).toBeVisible();
  await page
    .getByTestId("input-partner-name")
    .fill(`${TAG} ChannelCo`);
  await page
    .getByTestId("input-partner-contact-name")
    .fill(`${TAG} Contact`);
  await page.getByTestId("button-save-partner").click();
  await expect(page.getByTestId("input-partner-name")).toBeHidden({
    timeout: 10_000,
  });

  expect(store.partners).toHaveLength(1);
  expect(store.partners[0].partnerName).toBe(`${TAG} ChannelCo`);
  await expect(
    page.getByTestId(`row-partner-${store.partners[0].id}`),
  ).toBeVisible();
});

test("[mocked UI] /crm/reports — page mounts with catalog and forecast pane", async ({
  page,
}) => {
  await installCrmMockBackend(page);
  await login(page, { username: ADMIN_USERNAME, password: PASSWORD });

  await page.goto("/crm/reports");
  await expect(
    page.getByTestId("page-title").filter({ hasText: /reports/i }),
  ).toBeVisible();
  // Catalog cards from STATIC_REPORT_CATALOG should render — at least one
  // `card-report-*` testId is present.
  await expect(page.locator("[data-testid^='card-report-']").first()).toBeVisible();
  // Forecast pane mounts and its period select is interactive.
  await expect(page.getByTestId("select-forecast-period")).toBeVisible();
});
