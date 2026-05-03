import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Locator for a visible Radix toast whose title or description contains
 * `text`. Returns a Playwright `Locator` so callers can chain further
 * assertions (e.g. `.toContainText(...)` for the description body).
 *
 * GOTCHA — why we scope to `li[data-state="open"]`:
 *   The shadcn/Radix Toast pipeline renders the title + description
 *   twice in the DOM:
 *     1. Once inside the visible Toast root — a `<li tabindex="0"
 *        data-state="open" data-swipe-direction="...">` rendered by
 *        Radix as `Primitive.li`. Note: this LI does NOT carry
 *        role="status".
 *     2. Once inside an sr-only "announce" mirror that ToastProvider
 *        injects into the DOM so screen readers pick the toast up via
 *        an aria-live region. The announce mirror is a `<span
 *        role="status" aria-live="assertive">` rendered through
 *        Radix's VisuallyHidden primitive and portalled to <body>;
 *        Radix unmounts it ~1s after the toast opens (when
 *        `isAnnounced` flips true).
 *   A naive `page.getByText(/.../)` therefore resolves to two elements
 *   while the announce mirror is still mounted and trips Playwright's
 *   strict-mode assertion. `page.getByRole("status")` matches the
 *   announce mirror (and any unrelated `role="status"` banner on the
 *   page — e.g. the webhook purge alert) but NOT the visible Toast LI.
 *   Scoping to `li[data-state="open"]` is the unambiguous match for the
 *   visible Toast root: only Radix Toast emits `data-state="open"` on
 *   an `<li>`, and the announce `<span>` lives outside any `<li>`. This
 *   leaves the sr-only region intact for screen readers — see also the
 *   comment in `artifacts/hims/src/components/ui/toast.tsx`.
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
  // Scope by tag (`li`) and `data-state="open"` to pick out the visible
  // Toast root and exclude:
  //   * the sr-only announce mirror (a `<span role="status">` portalled
  //     to <body> by Radix's VisuallyHidden primitive — outside any
  //     `<li>`);
  //   * unrelated `role="status"` banners elsewhere on the page (e.g.
  //     the webhook purge alert);
  //   * the same toast after it dismisses (Radix flips `data-state` to
  //     "closed" during the slide-out animation before unmounting).
  // The visible Toast root is always a `Primitive.li` with
  // `data-state="open"` (Radix Toast 1.2.x).
  return page.locator('li[data-state="open"]').filter({ hasText: text });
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
