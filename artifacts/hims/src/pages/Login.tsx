import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useLocation, useSearch } from "wouter";
import { getSafeRedirectFromSearch } from "@/lib/loginRedirect";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Activity, LogIn, AlertCircle, Clock, Eye, EyeOff, Package, ShieldCheck, X } from "lucide-react";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { fetchPublicBranding } from "@/lib/branding-api";
import { isSafeImageDataUrl } from "@/lib/appearance";

export default function Login() {
  const { t } = useTranslation();
  const { login, loginWithMfa } = useAuth();
  const [location, setLocation] = useLocation();
  const search = useSearch();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [brand, setBrand] = useState<{
    name?: string;
    tagline?: string;
    logo?: string | null;
    favicon?: string | null;
  }>({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const r = await fetchPublicBranding();
      if (cancelled || !r) return;
      const s = r.spec as any;
      setBrand({
        name: typeof s?.brandName === "string" ? s.brandName : undefined,
        tagline: typeof s?.brandTagline === "string" ? s.brandTagline : undefined,
        logo: typeof s?.logoDataUrl === "string" ? s.logoDataUrl : null,
        favicon: typeof s?.faviconDataUrl === "string" ? s.faviconDataUrl : null,
      });
      if (typeof s?.faviconDataUrl === "string" && isSafeImageDataUrl(s.faviconDataUrl)) {
        let link = document.querySelector("link[rel~='icon']") as HTMLLinkElement | null;
        if (!link) {
          link = document.createElement("link");
          link.rel = "icon";
          document.head.appendChild(link);
        }
        link.href = s.faviconDataUrl;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const brandName = brand.name || t("auth.appName");
  const brandTagline = brand.tagline || t("auth.tagline");
  const showLogo = brand.logo && isSafeImageDataUrl(brand.logo);

  const sessionExpired = (() => {
    if (!search) return false;
    const qs = search.startsWith("?") ? search.slice(1) : search;
    try {
      const params = new URLSearchParams(qs);
      return params.get("reason") === "expired" && !!getSafeRedirectFromSearch(search);
    } catch {
      return false;
    }
  })();

  // After a successful sign-in we have to push the URL away from the
  // standalone /login route so the protected route tree (which has no
  // /login entry) can match a real page.
  //
  // Priority for where to send the admin:
  //   1. A safe `?redirect=<in-app path>` carries explicit intent — used by
  //      logout links, session-expiry kick-outs, and bookmarks like
  //      `/login?redirect=/admin/webhooks`. We always honour this when
  //      present, even if the URL pathname itself happens to be a real route.
  //   2. Otherwise, if the admin landed here because they hit a protected
  //      URL while unauthenticated, the URL already points at that target —
  //      leave it alone so they end up on the page they were trying to reach.
  //   3. Otherwise (bare `/login`, `/`, or empty location), fall back to `/`.
  const redirectAfterLogin = () => {
    const target = getSafeRedirectFromSearch(search);
    if (target) {
      setLocation(target);
      return;
    }
    if (location === "/login" || location === "" || location === "/") {
      setLocation("/");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    const result = await login(username, password);
    setLoading(false);
    if (result.mfaRequired && result.mfaToken) {
      setMfaToken(result.mfaToken);
      setMfaCode("");
      return;
    }
    if (!result.success) {
      setError(result.error || t("auth.loginFailed"));
      return;
    }
    redirectAfterLogin();
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaToken) return;
    setError("");
    setLoading(true);
    const result = await loginWithMfa(mfaToken, mfaCode);
    setLoading(false);
    if (!result.success) {
      const msg = result.error || "Verification failed";
      // Auto-reset to password step if challenge is expired/invalid
      if (/expire|invalid mfa token|invalid token|session/i.test(msg)) {
        setMfaToken(null);
        setMfaCode("");
        setError(`${msg}. Please sign in again.`);
        return;
      }
      setError(msg);
      return;
    }
    redirectAfterLogin();
  };

  const cancelMfa = () => {
    setMfaToken(null);
    setMfaCode("");
    setError("");
    setPassword("");
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-lg border shadow-sm p-8">
          <div className="flex items-center justify-between mb-8 gap-3">
            <div className="flex items-center min-w-0">
              {showLogo ? (
                <img src={brand.logo!} alt={brandName} className="h-9 w-9 object-contain mr-2 flex-shrink-0" />
              ) : (
                <Activity className="h-8 w-8 text-primary mr-2 flex-shrink-0" />
              )}
              <span className="text-2xl font-bold text-gray-900 truncate">{brandName}</span>
            </div>
            <LanguageSwitcher />
          </div>

          <div className="text-center mb-6">
            <h1 className="text-xl font-semibold text-gray-900">{t("auth.signIn")}</h1>
            <p className="text-sm text-muted-foreground mt-1">{brandTagline}</p>
          </div>

          {sessionExpired && !noticeDismissed && (
            <div role="status" className="flex items-center gap-2 p-3 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-sm mb-4">
              <Clock className="h-4 w-4 flex-shrink-0" />
              <span className="flex-1">{t("auth.sessionExpired", "Your session expired — please sign in again.")}</span>
              <button
                type="button"
                onClick={() => setNoticeDismissed(true)}
                className="text-amber-600 hover:text-amber-900 flex-shrink-0"
                aria-label={t("auth.dismissNotice", "Dismiss notice")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {mfaToken ? (
            <form onSubmit={handleMfaSubmit} className="space-y-4">
              <div className="flex flex-col items-center text-center gap-2 py-2">
                <ShieldCheck className="h-10 w-10 text-primary" />
                <h2 className="font-semibold">Two-factor authentication</h2>
                <p className="text-sm text-muted-foreground">
                  Enter the 6-digit code from your authenticator app, or one of your backup codes.
                </p>
              </div>
              {error && (
                <div role="alert" aria-live="assertive" className="flex items-center gap-2 p-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-sm">
                  <AlertCircle className="h-4 w-4 flex-shrink-0" />
                  {error}
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="mfaCode">Verification code</Label>
                <Input
                  id="mfaCode"
                  value={mfaCode}
                  onChange={e => setMfaCode(e.target.value)}
                  placeholder="123456 or XXXX-XXXX"
                  autoComplete="one-time-code"
                  autoFocus
                  required
                />
              </div>
              <div className="flex gap-2">
                <Button type="button" variant="outline" className="flex-1" onClick={cancelMfa} disabled={loading}>
                  Back
                </Button>
                <Button type="submit" className="flex-1" disabled={loading || mfaCode.length < 6}>
                  {loading ? "Verifying..." : "Verify"}
                </Button>
              </div>
            </form>
          ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div role="alert" aria-live="assertive" className="flex items-center gap-2 p-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-sm">
                <AlertCircle className="h-4 w-4 flex-shrink-0" />
                {error}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="username">{t("auth.username")}</Label>
              <Input
                id="username"
                type="text"
                value={username}
                onChange={e => {
                  setUsername(e.target.value);
                  setNoticeDismissed(true);
                }}
                placeholder={t("auth.usernamePlaceholder")}
                autoComplete="username"
                autoFocus
                required
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="password">{t("auth.password")}</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={e => {
                    setPassword(e.target.value);
                    setNoticeDismissed(true);
                  }}
                  placeholder={t("auth.passwordPlaceholder")}
                  autoComplete="current-password"
                  required
                  className="pr-10"
                />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <Button type="submit" className="w-full" disabled={loading || !username || !password}>
              {loading ? (
                <span className="flex items-center gap-2">
                  <span className="h-4 w-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  {t("auth.signingIn")}
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <LogIn className="h-4 w-4" />
                  {t("auth.signInButton")}
                </span>
              )}
            </Button>
          </form>
          )}

          <div className="mt-6 pt-6 border-t">
            <p className="text-xs text-muted-foreground text-center mb-3">{t("auth.demoCredentials")}</p>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {[
                { label: "Admin (All Branches)", u: "admin", p: "admin123" },
                { label: "Branch Admin · North Wing", u: "branch.admin", p: "admin123", accent: true },
                { label: "Doctor", u: "dr.sharma", p: "doctor123" },
                { label: "Receptionist", u: "reception.raj", p: "reception123" },
                { label: "Lab Tech", u: "lab.anita", p: "lab123" },
                { label: "Store Keeper", u: "store.mohan", p: "store123" },
                { label: "Pharmacist", u: "pharma.vikram", p: "pharma123" },
                { label: "Nurse", u: "nurse.priya", p: "nurse123" },
                { label: "Accountant", u: "acc.deepa", p: "acc123" },
              ].map(c => (
                <button
                  key={c.u}
                  type="button"
                  onClick={() => { setUsername(c.u); setPassword(c.p); }}
                  data-testid={`demo-cred-${c.u}`}
                  aria-label={`Fill credentials for ${c.label}`}
                  className={`rounded p-2 text-left transition-colors ${
                    c.accent
                      ? "bg-emerald-50 border border-emerald-200 hover:bg-emerald-100"
                      : "bg-gray-50 hover:bg-gray-100"
                  }`}
                >
                  <p className={`font-medium ${c.accent ? "text-emerald-800" : ""}`}>{c.label}</p>
                  <p className={c.accent ? "text-emerald-700" : "text-muted-foreground"}>{c.u} / {c.p}</p>
                </button>
              ))}
            </div>

            <div className="mt-3 pt-3 border-t border-dashed">
              <p className="text-[10px] text-muted-foreground text-center mb-2">{t("auth.vendorPortal")}</p>
              <button
                onClick={() => setLocation("/vendor-portal/login")}
                className="w-full bg-blue-50 rounded p-2 text-left hover:bg-blue-100 transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Package className="h-3.5 w-3.5 text-blue-600 flex-shrink-0" />
                  <div>
                    <p className="text-xs font-medium text-blue-700">Vendor Admin - MedSupply India</p>
                    <p className="text-[10px] text-blue-500">rajesh@medsupply.in / vendor123</p>
                  </div>
                </div>
              </button>
            </div>
          </div>
        </div>

        <p className="text-xs text-muted-foreground text-center mt-4">
          {t("auth.autoLogout")}
        </p>
      </div>
    </div>
  );
}
