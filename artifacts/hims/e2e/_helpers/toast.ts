import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Locator for a visible Radix toast whose title or description contains
 * `text`. Returns a Playwright `Locator` so callers can chain further
 * assertions (e.g. `.toContainText(...)` for the description body).
 *
 * GOTCHA — why we scope to role="status":
 *   The shadcn/Radix Toast pipeline renders the title + description
 *   twice in the DOM:
 *     1. Once inside the visible Toast root, which Radix tags with
 *        role="status" (foreground type, the default).
 *     2. Once inside an sr-only "announce" mirror that ToastProvider
 *        injects into the DOM so screen readers pick the toast up via
 *        an aria-live region. The announce mirror is a plain
 *        aria-live container with NO role="status".
 *   A naive `page.getByText(/.../)` against a toast title or
 *   description therefore resolves to two elements and trips
 *   Playwright's strict-mode assertion. Scoping to role="status"
 *   filters the announce mirror out and leaves a single, unambiguous
 *   match — see also the comment in
 *   `artifacts/hims/src/components/ui/toast.tsx`.
 *
 * The `lint:toast-assertions` script
 * (`pnpm --filter @workspace/hims run lint:toast-assertions`) enforces
 * this convention statically. It bans `page.getByRole("status")` and
 * `page.getByText("<known toast title>")` outside this helper. If you
 * have a genuine non-toast use case, add
 * `// allow-direct-toast-locator` on the offending line (or the line
 * above) and explain why.
 */
export function toastLocator(
  page: Page,
  text: string | RegExp,
): Locator {
  return page.getByRole("status").filter({ hasText: text });
}

/**
 * Assert that a toast matching `text` becomes visible within `timeout`
 * (default 10s). Returns the resolved locator so callers can keep
 * asserting on the same scoped node — e.g. `.toContainText(...)` for
 * the description, `.locator("button", ...)` for an in-toast action.
 *
 * Always prefer this helper over a bare `page.getByText(...)` when
 * asserting toast copy. See `toastLocator` above for the strict-mode
 * rationale.
 */
export async function expectToast(
  page: Page,
  text: string | RegExp,
  options: { timeout?: number } = {},
): Promise<Locator> {
  const toast = toastLocator(page, text);
  await expect(toast).toBeVisible({ timeout: options.timeout ?? 10_000 });
  return toast;
}
