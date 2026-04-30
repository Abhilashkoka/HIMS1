import { expect, type Page } from "@playwright/test";

export interface LoginCredentials {
  username: string;
  password: string;
}

/**
 * Sign a user in through the /login page.
 *
 * This is the single source of truth for the e2e sign-in flow — every
 * spec must use it instead of redeclaring its own helper. When the
 * sign-in step changes (form fields, submit label, success signal, etc.)
 * this is the only place that needs to be updated.
 *
 * Success signal: the URL leaves /login. The Login page redirects away
 * from /login on a successful sign-in (see Task #378), so this also
 * proves the redirect itself is wired up.
 */
export async function login(
  page: Page,
  credentials: LoginCredentials,
): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(credentials.username);
  await page.getByLabel(/password/i).fill(credentials.password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).not.toHaveURL(/\/login$/, { timeout: 15_000 });
}
