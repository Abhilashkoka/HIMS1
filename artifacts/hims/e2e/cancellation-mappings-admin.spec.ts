import { test, expect, type Page } from "@playwright/test";
import { pool } from "@workspace/db";
import { login } from "./_helpers/auth";
import { expectToast } from "./_helpers/toast";

const TAG = `ccm${Math.random().toString(36).slice(2, 8)}`;
const PASSWORD = "TestPass123!";
// bcrypt hash of "TestPass123!" (cost 10) — matches indent-approval-flow.spec.ts
const PASSWORD_HASH =
  "$2b$10$0FpmDB1apI37.wJbL.iwT.CEjphhwtwjGAx6dpBDBA8VcFjKCxU4G";
const USERNAME = `${TAG}-admin`;

// Phrase / category fixtures used through the add → edit → delete flow.
// All values are tagged so concurrent runs against the shared dev DB
// don't collide on the (org_id, lower(phrase)) unique index.
const PHRASE_INITIAL = `${TAG} re-billed`;
const PHRASE_EDITED = `${TAG} pt walked out`;
const CATEGORY_INITIAL = `${TAG.toLowerCase()}_re_billed`;
const CATEGORY_EDITED = `${TAG.toLowerCase()}_walked_out`;
// Fails the server-side regex /^[a-z0-9_][a-z0-9_-]{0,63}$/ — uppercase
// + space — so the API responds 400 and the UI must surface the error
// as a destructive toast.
const CATEGORY_BAD = "Bad Category!";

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
  // The mappings live per-org (org_id) and the route requires the
  // `org_admin` (or `super_admin`) role, so we provision a fresh org
  // and admin user dedicated to this spec.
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
     VALUES ($1, $2, $3, $4, 'org_admin', $5, true) RETURNING id`,
    [orgId, USERNAME, PASSWORD_HASH, `${TAG} Admin`, branchId],
  );
  fixtures.userId = userId;
});

test.afterAll(async () => {
  try {
    if (fixtures.orgId) {
      // The mappings table is bootstrapped lazily on first request, so
      // a guarded delete keeps cleanup safe even if no test wrote a
      // row (e.g. early failure in beforeAll).
      await q(
        `DELETE FROM cancellation_category_mappings WHERE org_id = $1`,
        [fixtures.orgId],
      ).catch(() => undefined);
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
      ]).catch(() => undefined);
    }
  } finally {
    // pool.end() intentionally omitted: pool is a process-singleton from @workspace/db and is shared across every spec in the same Playwright worker. Closing it here would break every spec that runs after this one. Playwright tears the worker down when the suite ends, which closes the pool implicitly.
  }
});

// Find the row for a given phrase. The row id is dynamic (BIGSERIAL),
// so we locate by the rendered phrase text inside the active-mappings
// table and walk back up to the <tr data-testid="row-mapping-…">.
function rowForPhrase(page: Page, phrase: string) {
  return page
    .locator('tr[data-testid^="row-mapping-"]')
    .filter({ hasText: phrase });
}

test("admin can navigate from webhooks → mappings page", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks");

  // The link is gated on `isOrgAdmin`; our fixture user is org_admin so
  // it must render and be the documented entry point into this page.
  const link = page.getByTestId("link-cancellation-mappings");
  await expect(link).toBeVisible({ timeout: 15_000 });
  await link.click();

  await expect(page).toHaveURL(/\/admin\/webhooks\/cancellation-mappings$/);
  await expect(
    page.getByRole("heading", { name: /cancellation phrase mappings/i }),
  ).toBeVisible();
  // The built-in categories card lists the fallback vocabulary the
  // API returns alongside the rows; if the GET call works we should
  // see at least one badge here.
  await expect(page.getByText(/built-in categories/i)).toBeVisible();
});

test("admin can add, edit, and delete a mapping", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks/cancellation-mappings");

  // ── Add ──────────────────────────────────────────────────────────────
  await page.getByTestId("input-mapping-phrase").fill(PHRASE_INITIAL);
  await page.getByTestId("input-mapping-category").fill(CATEGORY_INITIAL);
  await page.getByTestId("button-add-mapping").click();

  // Success toast from the create mutation. Scoped through the
  // shared expectToast helper because the Radix announce mirror
  // duplicates toast copy in the DOM (see _helpers/toast.ts).
  await expectToast(page, "Mapping added");

  // The new row appears in the active-mappings table.
  const addedRow = rowForPhrase(page, PHRASE_INITIAL);
  await expect(addedRow).toBeVisible();
  await expect(addedRow).toContainText(CATEGORY_INITIAL);

  // The form clears after a successful add so the admin can chain
  // entries without re-clearing the inputs themselves.
  await expect(page.getByTestId("input-mapping-phrase")).toHaveValue("");
  await expect(page.getByTestId("input-mapping-category")).toHaveValue("");

  // ── Edit ─────────────────────────────────────────────────────────────
  // Resolve the row's numeric id from data-testid so we can target the
  // inline edit inputs/buttons (which are id-suffixed).
  const rowTestId = await addedRow.getAttribute("data-testid");
  const mappingId = rowTestId!.replace("row-mapping-", "");

  await page.getByTestId(`button-edit-mapping-${mappingId}`).click();

  const editPhrase = page.getByTestId(`input-edit-phrase-${mappingId}`);
  const editCategory = page.getByTestId(`input-edit-category-${mappingId}`);
  await expect(editPhrase).toHaveValue(PHRASE_INITIAL);
  await expect(editCategory).toHaveValue(CATEGORY_INITIAL);

  await editPhrase.fill(PHRASE_EDITED);
  await editCategory.fill(CATEGORY_EDITED);
  await page.getByTestId(`button-save-mapping-${mappingId}`).click();

  await expectToast(page, "Mapping updated");
  const editedRow = rowForPhrase(page, PHRASE_EDITED);
  await expect(editedRow).toBeVisible();
  await expect(editedRow).toContainText(CATEGORY_EDITED);
  // Old phrase should no longer be present.
  await expect(rowForPhrase(page, PHRASE_INITIAL)).toHaveCount(0);

  // ── Delete ───────────────────────────────────────────────────────────
  // The delete handler uses window.confirm, which Playwright must
  // accept via a one-shot dialog handler.
  page.once("dialog", (d) => d.accept());
  await page.getByTestId(`button-delete-mapping-${mappingId}`).click();

  await expectToast(page, "Mapping removed");
  await expect(rowForPhrase(page, PHRASE_EDITED)).toHaveCount(0);
});

test("admin can bulk-preview a list of reasons (Task #257)", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks/cancellation-mappings");

  // Seed an org-level mapping so the bulk preview has at least one
  // "mapping" hit alongside built-ins, an `other` fallback, and a
  // blank line. The phrase is tagged so concurrent runs don't collide
  // on the unique index.
  const mappingPhrase = `${TAG} re-billed`;
  const mappingCategory = `${TAG.toLowerCase()}_re_billed`;
  await page.getByTestId("input-mapping-phrase").fill(mappingPhrase);
  await page.getByTestId("input-mapping-category").fill(mappingCategory);
  await page.getByTestId("button-add-mapping").click();
  await expectToast(page, "Mapping added");

  // Compose a batch covering every result branch. The blank row sits
  // in the *middle* (rather than as a trailing newline) because the
  // parser intentionally trims trailing blanks — only an interior
  // blank line is treated as a "stray" the admin should be told about.
  //   row 1 -> mapping match (uses substring of the seeded phrase)
  //   row 2 -> built-in keyword categoriser (duplicate)
  //   row 3 -> blank line, must be flagged "skipped"
  //   row 4 -> falls back to `other`
  const batch = [
    `Bill was ${mappingPhrase} today`,
    "duplicate bill raised in error",
    "",
    `${TAG} mystery operator phrase`,
  ].join("\n");

  await page.getByTestId("textarea-bulk-preview").fill(batch);
  await page.getByTestId("button-bulk-preview").click();

  // Result panel must render with a row per non-blank input plus the
  // skipped blank.
  const result = page.getByTestId("bulk-preview-result");
  await expect(result).toBeVisible();
  await expect(page.getByTestId("bulk-preview-total")).toHaveText(/4 rows/);
  await expect(page.getByTestId("bulk-preview-mapping-count")).toHaveText(
    /1 matched a mapping/,
  );
  await expect(page.getByTestId("bulk-preview-builtin-count")).toHaveText(
    /2 matched a built-in/,
  );
  // Row 3 is the only "fell back to other" hit — destructive badge.
  await expect(page.getByTestId("bulk-preview-other-count")).toHaveText(
    /1 fell back to/,
  );
  await expect(page.getByTestId("bulk-preview-empty-count")).toHaveText(
    /1 blank row skipped/,
  );

  // Per-row spot checks — the matched phrase + category badges must
  // reflect the live matcher's output, not stale UI state.
  await expect(page.getByTestId("bulk-preview-matched-1")).toHaveText(
    mappingPhrase,
  );
  await expect(page.getByTestId("bulk-preview-category-1")).toHaveText(
    mappingCategory,
  );
  await expect(page.getByTestId("bulk-preview-category-2")).toHaveText(
    "duplicate",
  );
  // Row 3 is the blank — its category cell renders an em-dash, not a
  // badge — so the explicit `bulk-preview-category-3` test ID is
  // intentionally absent. Row 4 is the `other` fallback.
  await expect(page.getByTestId("bulk-preview-category-3")).toHaveCount(0);
  await expect(page.getByTestId("bulk-preview-category-4")).toHaveText(
    "other",
  );

  // Cleanup: remove the mapping we seeded so a re-run starts clean.
  page.once("dialog", (d) => d.accept());
  await page
    .locator(`tr[data-testid^="row-mapping-"]`)
    .filter({ hasText: mappingPhrase })
    .locator(`button[data-testid^="button-delete-mapping-"]`)
    .click();
  await expectToast(page, "Mapping removed");
});

test("admin can download bulk-preview results as CSV (Task #910)", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks/cancellation-mappings");

  const mappingPhrase = `${TAG} re-billed`;
  const mappingCategory = `${TAG.toLowerCase()}_re_billed`;
  await page.getByTestId("input-mapping-phrase").fill(mappingPhrase);
  await page.getByTestId("input-mapping-category").fill(mappingCategory);
  await page.getByTestId("button-add-mapping").click();
  await expectToast(page, "Mapping added");

  const batch = [
    `Bill was ${mappingPhrase} today`,
    "duplicate bill raised in error",
    "",
    `${TAG} mystery operator phrase`,
  ].join("\n");

  await page.getByTestId("textarea-bulk-preview").fill(batch);
  await page.getByTestId("button-bulk-preview").click();

  const result = page.getByTestId("bulk-preview-result");
  await expect(result).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("button-bulk-preview-download-csv").click(),
  ]);

  const filename = download.suggestedFilename();
  expect(filename).toMatch(
    /^cancel-reason-preview-\d{4}-\d{2}-\d{2}\.csv$/,
  );

  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  const fs = await import("fs");
  const raw = fs.readFileSync(filePath!, "utf-8");

  const noBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const lines = noBom.split("\r\n");

  expect(lines[0]).toBe("row,reason,source,matched_phrase,category");

  expect(lines[1]).toContain("mapping");
  expect(lines[1]).toContain(mappingPhrase);
  expect(lines[1]).toContain(mappingCategory);

  expect(lines[2]).toContain("builtin");
  expect(lines[2]).toContain("duplicate");

  expect(lines[3]).toBe("3,,empty,,");

  expect(lines[4]).toContain("builtin");
  expect(lines[4]).toContain("other");

  const dataRows = lines.filter(
    (l) => l.length > 0 && !l.startsWith("row,"),
  );
  expect(dataRows).toHaveLength(4);

  page.once("dialog", (d) => d.accept());
  await page
    .locator(`tr[data-testid^="row-mapping-"]`)
    .filter({ hasText: mappingPhrase })
    .locator(`button[data-testid^="button-delete-mapping-"]`)
    .click();
  await expectToast(page, "Mapping removed");
});

test("admin can download bulk-preview results as CSV on a mobile viewport (Task #1046)", async ({
  page,
}) => {
  // Regression guard for narrow screens: the CSV button lives in a
  // `flex flex-wrap` toolbar above an `overflow-x-auto` table, so on a
  // phone-width viewport it can wrap below the badges (and out of the
  // initial fold). This repeats the desktop download flow at 400px to
  // prove the button stays reachable and the download still completes
  // for mobile/tablet admins.
  await page.setViewportSize({ width: 400, height: 800 });

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks/cancellation-mappings");

  const mappingPhrase = `${TAG} re-billed`;
  const mappingCategory = `${TAG.toLowerCase()}_re_billed`;
  await page.getByTestId("input-mapping-phrase").fill(mappingPhrase);
  await page.getByTestId("input-mapping-category").fill(mappingCategory);
  await page.getByTestId("button-add-mapping").click();
  await expectToast(page, "Mapping added");

  const batch = [
    `Bill was ${mappingPhrase} today`,
    "duplicate bill raised in error",
    "",
    `${TAG} mystery operator phrase`,
  ].join("\n");

  await page.getByTestId("textarea-bulk-preview").fill(batch);
  await page.getByTestId("button-bulk-preview").click();

  const result = page.getByTestId("bulk-preview-result");
  await expect(result).toBeVisible();

  // The button must be reachable even at phone width. scrollIntoView is
  // a no-op if it's already on screen, but guards against the wrapped
  // toolbar pushing it below the fold; the visibility assertion proves
  // it isn't clipped by the overflow container.
  const downloadBtn = page.getByTestId("button-bulk-preview-download-csv");
  await downloadBtn.scrollIntoViewIfNeeded();
  await expect(downloadBtn).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    downloadBtn.click(),
  ]);

  const filename = download.suggestedFilename();
  expect(filename).toMatch(/^cancel-reason-preview-\d{4}-\d{2}-\d{2}\.csv$/);

  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  const fs = await import("fs");
  const raw = fs.readFileSync(filePath!, "utf-8");

  const noBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const lines = noBom.split("\r\n");

  expect(lines[0]).toBe("row,reason,source,matched_phrase,category");

  expect(lines[1]).toContain("mapping");
  expect(lines[1]).toContain(mappingPhrase);
  expect(lines[1]).toContain(mappingCategory);

  expect(lines[2]).toContain("builtin");
  expect(lines[2]).toContain("duplicate");

  expect(lines[3]).toBe("3,,empty,,");

  expect(lines[4]).toContain("builtin");
  expect(lines[4]).toContain("other");

  const dataRows = lines.filter((l) => l.length > 0 && !l.startsWith("row,"));
  expect(dataRows).toHaveLength(4);

  page.once("dialog", (d) => d.accept());
  await page
    .locator(`tr[data-testid^="row-mapping-"]`)
    .filter({ hasText: mappingPhrase })
    .locator(`button[data-testid^="button-delete-mapping-"]`)
    .click();
  await expectToast(page, "Mapping removed");
});

test("admin can copy bulk-preview results as TSV to the clipboard (Task #1047)", async ({
  page,
  context,
}) => {
  // Chromium needs explicit permission for the async Clipboard API;
  // without it navigator.clipboard.writeText silently rejects in
  // headless mode and the copy button would hit its execCommand
  // fallback (which doesn't expose readback for assertions).
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);

  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks/cancellation-mappings");

  const mappingPhrase = `${TAG} re-billed`;
  const mappingCategory = `${TAG.toLowerCase()}_re_billed`;
  await page.getByTestId("input-mapping-phrase").fill(mappingPhrase);
  await page.getByTestId("input-mapping-category").fill(mappingCategory);
  await page.getByTestId("button-add-mapping").click();
  await expectToast(page, "Mapping added");

  // Same batch shape as the CSV download test so the TSV path is
  // exercised against every result branch: a mapping hit, a built-in
  // keyword hit, an interior blank (source "empty"), and an `other`
  // fallback.
  const batch = [
    `Bill was ${mappingPhrase} today`,
    "duplicate bill raised in error",
    "",
    `${TAG} mystery operator phrase`,
  ].join("\n");

  await page.getByTestId("textarea-bulk-preview").fill(batch);
  await page.getByTestId("button-bulk-preview").click();

  const result = page.getByTestId("bulk-preview-result");
  await expect(result).toBeVisible();

  await page.getByTestId("button-bulk-preview-copy-tsv").click();

  // The copy handler toasts on success — wait for it so we know the
  // clipboard write resolved before reading it back.
  await expectToast(page, "Results copied");

  const copied = await page.evaluate(() =>
    navigator.clipboard.readText(),
  );
  expect(copied).toBeTruthy();

  // TSV is tab-delimited, LF-joined, no BOM and no trailing newline
  // (so a single-cell paste leaves no blank row beneath the data).
  expect(copied.charCodeAt(0)).not.toBe(0xfeff);
  expect(copied.endsWith("\n")).toBe(false);
  const lines = copied.split("\n");

  expect(lines[0]).toBe("row\treason\tsource\tmatched_phrase\tcategory");

  // Row 1 — the seeded mapping match carries both the matched phrase
  // and its category.
  const row1 = lines[1].split("\t");
  expect(row1[0]).toBe("1");
  expect(row1[2]).toBe("mapping");
  expect(lines[1]).toContain(mappingPhrase);
  expect(lines[1]).toContain(mappingCategory);

  // Row 2 — built-in keyword categoriser ("duplicate").
  const row2 = lines[2].split("\t");
  expect(row2[2]).toBe("builtin");
  expect(row2[4]).toBe("duplicate");

  // Row 3 — interior blank line surfaces as an empty row.
  expect(lines[3]).toBe("3\t\tempty\t\t");

  // Row 4 — falls back to `other` (still source "builtin").
  const row4 = lines[4].split("\t");
  expect(row4[2]).toBe("builtin");
  expect(row4[4]).toBe("other");

  // Exactly four data rows beyond the header.
  const dataRows = lines.filter(
    (l) => l.length > 0 && !l.startsWith("row\t"),
  );
  expect(dataRows).toHaveLength(4);

  page.once("dialog", (d) => d.accept());
  await page
    .locator(`tr[data-testid^="row-mapping-"]`)
    .filter({ hasText: mappingPhrase })
    .locator(`button[data-testid^="button-delete-mapping-"]`)
    .click();
  await expectToast(page, "Mapping removed");
});

test("admin can map an `other` row directly from the bulk preview (Task #865)", async ({
  page,
}) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks/cancellation-mappings");

  // A reason that won't match any mapping or built-in keyword so the
  // bulk preview is guaranteed to show it as `other`. The `${TAG}`
  // prefix keeps it unique across concurrent runs.
  const otherReason = `${TAG} weather event closure`;
  const newCategory = `${TAG.toLowerCase()}_weather`;

  await page.getByTestId("textarea-bulk-preview").fill(otherReason);
  await page.getByTestId("button-bulk-preview").click();

  const result = page.getByTestId("bulk-preview-result");
  await expect(result).toBeVisible();
  // Sanity: the row landed in the `other` bucket, which is what
  // unlocks the new "Map this" button on this row.
  await expect(page.getByTestId("bulk-preview-other-count")).toHaveText(
    /1 fell back to/,
  );
  await expect(page.getByTestId("bulk-preview-category-1")).toHaveText("other");

  // The action only appears on `other` rows — clicking it pre-fills
  // the Add form's phrase input and focuses the category input.
  const mapBtn = page.getByTestId("button-map-bulk-preview-1");
  await expect(mapBtn).toBeVisible();
  await mapBtn.click();

  await expect(page.getByTestId("input-mapping-phrase")).toHaveValue(
    otherReason,
  );
  // Category input is the focused element after startMapping().
  await expect(page.getByTestId("input-mapping-category")).toBeFocused();

  // Finish the mapping. The success path should auto re-run the
  // bulk preview against the same batch so the row flips from
  // `other` → the new category without the admin re-clicking
  // "Preview all".
  await page.getByTestId("input-mapping-category").fill(newCategory);
  await page.getByTestId("button-add-mapping").click();
  await expectToast(page, "Mapping added");

  await expect(page.getByTestId("bulk-preview-mapping-count")).toHaveText(
    /1 matched a mapping/,
  );
  await expect(page.getByTestId("bulk-preview-other-count")).toHaveText(
    /0 fell back to/,
  );
  await expect(page.getByTestId("bulk-preview-category-1")).toHaveText(
    newCategory,
  );
  // Once the row matches a mapping, the per-row action goes away —
  // there's nothing left to fix on this line.
  await expect(page.getByTestId("button-map-bulk-preview-1")).toHaveCount(0);

  // Cleanup: remove the mapping we just created so a re-run starts
  // from a clean slate.
  page.once("dialog", (d) => d.accept());
  await page
    .locator(`tr[data-testid^="row-mapping-"]`)
    .filter({ hasText: otherReason })
    .locator(`button[data-testid^="button-delete-mapping-"]`)
    .click();
  await expectToast(page, "Mapping removed");
});

test("validation errors surface as destructive toasts", async ({ page }) => {
  await login(page, { username: USERNAME, password: PASSWORD });
  await page.goto("/admin/webhooks/cancellation-mappings");

  // Empty-phrase guard: the Add button is disabled while either
  // input is blank, which is the UI's primary defence against the
  // server's "phrase required" error. We assert the guard rather than
  // bypassing it, because the frontend never lets you POST an empty
  // phrase from the form.
  const addBtn = page.getByTestId("button-add-mapping");
  await page.getByTestId("input-mapping-category").fill("ok_category");
  await expect(addBtn).toBeDisabled();
  await page.getByTestId("input-mapping-phrase").fill("   "); // whitespace only
  await expect(addBtn).toBeDisabled();

  // Malformed category: the regex check
  // (`^[a-z0-9_][a-z0-9_-]{0,63}$`) lives on the server, so we have
  // to actually POST it. The mutation's onError surfaces the API's
  // "category must be lowercase letters, digits, _ or -" message
  // inside a destructive toast.
  await page.getByTestId("input-mapping-phrase").fill(`${TAG} bad-input`);
  await page.getByTestId("input-mapping-category").fill(CATEGORY_BAD);
  await expect(addBtn).toBeEnabled();
  await addBtn.click();

  // Destructive variant still mounts with role="status" (Radix only
  // toggles the className via cva, not the underlying ARIA role), so
  // the same expectToast scoping works here. Asserting the title and
  // the description body in one scoped locator avoids the announce-
  // mirror duplicate match for the description regex.
  const errorToast = await expectToast(page, "Could not add");
  await expect(errorToast).toContainText(
    /category must be lowercase letters, digits, _ or -/i,
  );

  // The bad row must not have been persisted.
  await expect(rowForPhrase(page, `${TAG} bad-input`)).toHaveCount(0);
});
