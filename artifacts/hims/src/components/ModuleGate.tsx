import { useLocation } from "wouter";
import { findModuleForPath } from "@workspace/shared";
import { useAuth } from "@/contexts/AuthContext";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PowerOff } from "lucide-react";

/**
 * Route-level guard for module on/off toggles.
 *
 * Wraps the inner Switch in App.tsx so direct URL navigation to a
 * disabled module renders a friendly "module disabled" screen instead
 * of loading the (now broken) page that would just see 403s from the
 * API. Admins (`org_admin`, `super_admin`) always pass so they can
 * still configure or re-enable disabled modules from the Settings UI.
 *
 * The gate uses the shared `findModuleForPath` so the same prefix map
 * drives both the frontend guard and the backend `moduleGate`
 * middleware. Paths that don't match any module (dashboard root,
 * settings, admin pages, payment returns, etc.) always pass through.
 */
export function ModuleGate({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const { disabledModules, hasRole, isAuthenticated } = useAuth();

  // Modules that are billed addons rather than free-tier features. The
  // admin bypass below does NOT apply to these — even an org_admin in an
  // org that has not subscribed to the addon must see the "module
  // unavailable" screen at /vc, otherwise the page would just spin on
  // 403s from the API edge guard.
  const STRICT_TOGGLE_MODULES = new Set(["vc", "physio"]);

  // Don't gate before auth resolves — Login is rendered above this anyway.
  if (!isAuthenticated) return <>{children}</>;

  const moduleKey = findModuleForPath(location);
  if (!moduleKey) return <>{children}</>;
  const disabled = disabledModules.includes(moduleKey);

  // Admins bypass the gate so they can administer/re-enable —
  // EXCEPT for strict-toggle (paid-addon) modules, which they must
  // subscribe to before accessing.
  if (hasRole("org_admin", "super_admin") && !STRICT_TOGGLE_MODULES.has(moduleKey)) {
    return <>{children}</>;
  }

  if (!disabled) return <>{children}</>;

  return (
    <div className="p-8 flex items-start justify-center" data-testid="module-disabled-screen">
      <Card className="max-w-xl w-full">
        <CardHeader className="flex flex-row items-start gap-3">
          <PowerOff className="h-6 w-6 text-muted-foreground mt-1" />
          <div>
            <CardTitle data-testid="module-disabled-title">Module unavailable</CardTitle>
            <CardDescription>
              The <strong>{moduleKey}</strong> module is currently turned off for
              your branch.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-2">
          <p>
            Your administrator has disabled this module. If you believe you should
            have access, please contact your Org Admin to re-enable it from
            Settings → Modules.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

export default ModuleGate;
