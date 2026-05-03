import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";

/**
 * Mobile-first chrome for the VC patient portal pages (Task #958).
 *
 * The portal lives outside the authenticated HMS shell — patients reach
 * it via a one-time `join_token` link from SMS/email — so we cannot use
 * the staff `<Layout>` (which assumes an `AuthContext` user, branch
 * picker, etc.).
 *
 * Constraints from the spec:
 *   - Default viewport 375×667 (iPhone SE). The wrapper caps width at
 *     420px and centres so the page also looks intentional on desktop.
 *   - No persistent navigation; each portal step links forward via its
 *     own primary CTA.
 *   - No PHI in the chrome (header just shows the clinic-neutral title);
 *     pages are responsible for masking patient identifiers themselves.
 *   - A language switcher pinned top-right of the header lets patients
 *     change locale at any step (Task #980); the choice persists in
 *     localStorage so subsequent steps stay in the chosen language.
 */
export function PortalLayout({
  title,
  subtitle,
  children,
  step,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  /** Optional step indicator like "Step 2 of 4". */
  step?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100">
      <div className="mx-auto w-full max-w-[420px] px-4 py-6">
        <header className="mb-5">
          <div
            className="mb-2 flex justify-end"
            data-testid="portal-language-switcher"
          >
            <LanguageSwitcher className="rounded-md border border-slate-200 bg-white" />
          </div>
          {step ? (
            <p
              className="text-xs uppercase tracking-wider text-slate-500"
              data-testid="portal-step"
            >
              {step}
            </p>
          ) : null}
          <h1
            className="mt-1 text-2xl font-semibold text-slate-900"
            data-testid="portal-title"
          >
            {title}
          </h1>
          {subtitle ? (
            <p className="mt-2 text-sm text-slate-600" data-testid="portal-subtitle">
              {subtitle}
            </p>
          ) : null}
        </header>
        <main className="rounded-2xl bg-white p-5 shadow-sm">{children}</main>
        <footer className="mt-6 text-center text-xs text-slate-400">
          {t("portal.footer")}
        </footer>
      </div>
    </div>
  );
}

/**
 * Inline-error bar shared across portal pages. Centralised so the
 * styling stays consistent for screen-reader users (role="alert" makes
 * the toast announce as the form transitions to a failure state).
 */
export function PortalError({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
      data-testid="portal-error"
    >
      {children}
    </div>
  );
}

/**
 * Friendly fatal-state screen shown when the portal cannot proceed
 * (token expired, appointment cancelled, etc.). Pages render this
 * instead of a form when the initial join lookup fails.
 */
export function PortalBlocker({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <PortalLayout title={title}>
      <p className="text-sm text-slate-700" data-testid="portal-blocker-message">
        {message}
      </p>
    </PortalLayout>
  );
}
