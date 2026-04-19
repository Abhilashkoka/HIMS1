import { authFetch } from "./authFetch";
import type { ThemeSpec, Scope } from "./appearance";

export interface BrandingPayload {
  organization: { spec: Partial<ThemeSpec>; locked: boolean; updatedAt: string } | null;
  branch: { spec: Partial<ThemeSpec>; locked: boolean; updatedAt: string } | null;
  user: { spec: Partial<ThemeSpec>; updatedAt: string } | null;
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

export async function saveBrandingScope(scope: Scope, spec: Partial<ThemeSpec>): Promise<boolean> {
  try {
    const r = await authFetch("/api/branding", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope, spec }),
    });
    return r.ok;
  } catch {
    return false;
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
