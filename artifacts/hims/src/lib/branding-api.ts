import { authFetch } from "./authFetch";
import type { ThemeSpec, Scope } from "./appearance";

export interface BrandingPayload {
  organization: { spec: Partial<ThemeSpec>; locked: boolean; updatedAt: string } | null;
  branch: { spec: Partial<ThemeSpec>; locked: boolean; updatedAt: string } | null;
  user: { spec: Partial<ThemeSpec>; updatedAt: string } | null;
}

export interface PublicBranding {
  spec: Partial<ThemeSpec>;
  locked: boolean;
}

export async function fetchPublicBranding(): Promise<PublicBranding | null> {
  try {
    const r = await fetch("/api/branding/public");
    if (!r.ok) return null;
    return (await r.json()) as PublicBranding;
  } catch {
    return null;
  }
}

export async function fetchBranding(): Promise<BrandingPayload | null> {
  try {
    const r = await authFetch("/api/branding");
    if (!r.ok) return null;
    return (await r.json()) as BrandingPayload;
  } catch {
    return null;
  }
}

export interface SaveResult {
  ok: boolean;
  error?: string;
}

export async function saveBrandingScope(scope: Scope, spec: Partial<ThemeSpec>): Promise<SaveResult> {
  try {
    const r = await authFetch("/api/branding", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope, spec }),
    });
    if (r.ok) return { ok: true };
    let msg = `Save failed (${r.status})`;
    try {
      const body = await r.json();
      if (body?.error) msg = body.error;
      if (Array.isArray(body?.issues) && body.issues[0]?.path) {
        msg += `: ${body.issues[0].path.join(".") || "spec"}`;
      }
    } catch {}
    return { ok: false, error: msg };
  } catch (err: any) {
    return { ok: false, error: err?.message || "Network error" };
  }
}

export async function deleteBrandingScope(scope: Scope): Promise<boolean> {
  try {
    const r = await authFetch(`/api/branding/${scope}`, { method: "DELETE" });
    return r.ok;
  } catch {
    return false;
  }
}

export async function setBrandingLock(scope: "organization" | "branch", locked: boolean): Promise<boolean> {
  try {
    const r = await authFetch("/api/branding/lock", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope, locked }),
    });
    return r.ok;
  } catch {
    return false;
  }
}
