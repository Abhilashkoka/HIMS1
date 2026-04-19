export type Mode = "light" | "dark" | "system";
export type Density = "compact" | "comfortable" | "spacious";
export type SidebarVariant = "light" | "dark" | "branded";
export type Scope = "user" | "branch" | "organization";
import type { TabStyleId, TabStyleMode } from "./tab-styles";

export interface ThemeSpec {
  mode: Mode;
  primary: string;
  accent: string;
  success: string;
  warning: string;
  destructive: string;
  radius: number;
  fontScale: number;
  density: Density;
  sidebarVariant: SidebarVariant;
  brandName: string;
  brandTagline: string;
  logoDataUrl: string | null;
  faviconDataUrl: string | null;
  showSidebarLogo: boolean;
  compactTabs: boolean;
  preset: string | null;
  // Module tab styling. `tabStyleMode === "global"` applies `globalTabStyle`
  // to every module; `"per_module"` consults `moduleTabStyles[moduleId]` with
  // `globalTabStyle` as the fallback.
  tabStyleMode: TabStyleMode;
  globalTabStyle: TabStyleId;
  moduleTabStyles: Record<string, TabStyleId>;
}

export const DEFAULT_THEME: ThemeSpec = {
  mode: "system",
  primary: "#1A8FCF",
  accent: "#E26A9E",
  success: "#3DA66D",
  warning: "#E5A53A",
  destructive: "#E04E4E",
  radius: 8,
  fontScale: 1,
  density: "comfortable",
  sidebarVariant: "light",
  brandName: "MedCore HIMS",
  brandTagline: "Hospital Information Management System",
  logoDataUrl: null,
  faviconDataUrl: null,
  showSidebarLogo: true,
  compactTabs: false,
  preset: "sky",
  tabStyleMode: "global",
  globalTabStyle: "underline",
  moduleTabStyles: {},
};

export interface ThemePreset {
  id: string;
  name: string;
  description: string;
  spec: Partial<ThemeSpec>;
}

export const THEME_PRESETS: ThemePreset[] = [
  {
    id: "sky",
    name: "Clinical Sky",
    description: "Calm blue palette for everyday clinical use.",
    spec: { primary: "#1A8FCF", accent: "#E26A9E", success: "#3DA66D", warning: "#E5A53A", sidebarVariant: "light", radius: 8 },
  },
  {
    id: "emerald",
    name: "Wellness Emerald",
    description: "Fresh green palette for wellness & outpatient teams.",
    spec: { primary: "#10A37F", accent: "#5B8DEF", success: "#3DA66D", warning: "#E5A53A", sidebarVariant: "light", radius: 10 },
  },
  {
    id: "violet",
    name: "Modern Violet",
    description: "Bold violet palette with high contrast.",
    spec: { primary: "#7C3AED", accent: "#F59E0B", success: "#3DA66D", warning: "#E5A53A", sidebarVariant: "branded", radius: 12 },
  },
  {
    id: "slate",
    name: "Executive Slate",
    description: "Neutral grayscale for admin and reporting dashboards.",
    spec: { primary: "#475569", accent: "#0EA5E9", success: "#3DA66D", warning: "#E5A53A", sidebarVariant: "dark", radius: 6 },
  },
  {
    id: "crimson",
    name: "Critical Crimson",
    description: "High-urgency palette for ICU / emergency consoles.",
    spec: { primary: "#DC2626", accent: "#F59E0B", success: "#3DA66D", warning: "#E5A53A", sidebarVariant: "dark", radius: 6 },
  },
  {
    id: "midnight",
    name: "Midnight Care",
    description: "Dark-first palette ideal for night-shift staff.",
    spec: { mode: "dark", primary: "#60A5FA", accent: "#F472B6", success: "#34D399", warning: "#FBBF24", sidebarVariant: "dark", radius: 10 },
  },
];

export const SCOPE_KEYS: Record<Scope, (id?: string | number) => string> = {
  user: (id) => `hims_theme_user_${id ?? "anon"}`,
  branch: (id) => `hims_theme_branch_${id ?? "default"}`,
  organization: () => `hims_theme_org`,
};

export const ORG_LOCK_KEY = "hims_theme_org_locked";
export const BRANCH_LOCK_KEY_PREFIX = "hims_theme_branch_locked_";
export const EVENT_NAME = "hims:appearance-changed";

export function loadTheme(scope: Scope, id?: string | number): Partial<ThemeSpec> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SCOPE_KEYS[scope](id));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function saveTheme(scope: Scope, id: string | number | undefined, spec: Partial<ThemeSpec> | null) {
  if (typeof window === "undefined") return;
  const key = SCOPE_KEYS[scope](id);
  if (spec === null) {
    window.localStorage.removeItem(key);
  } else {
    window.localStorage.setItem(key, JSON.stringify(spec));
  }
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { scope, id } }));
}

export function loadOrgLocked(): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(ORG_LOCK_KEY) === "1";
}

export function saveOrgLocked(locked: boolean) {
  if (typeof window === "undefined") return;
  if (locked) window.localStorage.setItem(ORG_LOCK_KEY, "1");
  else window.localStorage.removeItem(ORG_LOCK_KEY);
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { scope: "organization" } }));
}

export function loadBranchLocked(branchId: number | string): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(BRANCH_LOCK_KEY_PREFIX + branchId) === "1";
}

export function saveBranchLocked(branchId: number | string, locked: boolean) {
  if (typeof window === "undefined") return;
  const key = BRANCH_LOCK_KEY_PREFIX + branchId;
  if (locked) window.localStorage.setItem(key, "1");
  else window.localStorage.removeItem(key);
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { scope: "branch", id: branchId } }));
}

export interface ResolveContext {
  userId?: string | number;
  branchId?: string | number;
}

export function resolveTheme(ctx: ResolveContext): { spec: ThemeSpec; lockedBy: Scope | null } {
  const orgLocked = loadOrgLocked();
  const branchLocked = ctx.branchId != null && loadBranchLocked(ctx.branchId);
  const org = loadTheme("organization") || {};
  const branch = ctx.branchId != null ? loadTheme("branch", ctx.branchId) || {} : {};
  const user = ctx.userId != null ? loadTheme("user", ctx.userId) || {} : {};

  let merged: ThemeSpec;
  let lockedBy: Scope | null = null;
  if (orgLocked) {
    merged = { ...DEFAULT_THEME, ...org };
    lockedBy = "organization";
  } else if (branchLocked) {
    merged = { ...DEFAULT_THEME, ...org, ...branch };
    lockedBy = "branch";
  } else {
    merged = { ...DEFAULT_THEME, ...org, ...branch, ...user };
  }
  return { spec: merged, lockedBy };
}

export function hexToHsl(hex: string): string {
  const m = hex.replace("#", "").trim();
  const full = m.length === 3 ? m.split("").map(c => c + c).join("") : m;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return "210 40% 50%";
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = ((g - b) / d + (g < b ? 6 : 0)) * 60; break;
      case g: h = ((b - r) / d + 2) * 60; break;
      case b: h = ((r - g) / d + 4) * 60; break;
    }
  }
  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

function relLuminance(hex: string): number {
  const m = hex.replace("#", "");
  const full = m.length === 3 ? m.split("").map(c => c + c).join("") : m;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return 0.5;
  const conv = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const r = conv(parseInt(full.slice(0, 2), 16));
  const g = conv(parseInt(full.slice(2, 4), 16));
  const b = conv(parseInt(full.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function readableForeground(bgHex: string): string {
  return relLuminance(bgHex) > 0.45 ? "0 0% 12%" : "0 0% 100%";
}

export function applyTheme(spec: ThemeSpec) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;

  root.style.setProperty("--primary", hexToHsl(spec.primary));
  root.style.setProperty("--primary-foreground", readableForeground(spec.primary));
  root.style.setProperty("--accent", hexToHsl(spec.accent));
  root.style.setProperty("--accent-foreground", readableForeground(spec.accent));
  root.style.setProperty("--success", hexToHsl(spec.success));
  root.style.setProperty("--success-foreground", readableForeground(spec.success));
  root.style.setProperty("--warning", hexToHsl(spec.warning));
  root.style.setProperty("--warning-foreground", readableForeground(spec.warning));
  root.style.setProperty("--destructive", hexToHsl(spec.destructive));
  root.style.setProperty("--destructive-foreground", readableForeground(spec.destructive));
  root.style.setProperty("--ring", hexToHsl(spec.primary));
  root.style.setProperty("--radius", `${spec.radius}px`);
  root.style.fontSize = `${Math.round(spec.fontScale * 16)}px`;

  const densityVar = spec.density === "compact" ? "0.85" : spec.density === "spacious" ? "1.1" : "1";
  root.style.setProperty("--app-density", densityVar);

  if (spec.sidebarVariant === "dark" || spec.sidebarVariant === "branded") {
    if (spec.sidebarVariant === "branded") {
      root.style.setProperty("--sidebar", hexToHsl(spec.primary));
      root.style.setProperty("--sidebar-foreground", readableForeground(spec.primary));
      root.style.setProperty("--sidebar-accent", "0 0% 100% / 0.12");
      root.style.setProperty("--sidebar-accent-foreground", readableForeground(spec.primary));
      root.style.setProperty("--sidebar-border", "0 0% 100% / 0.15");
    } else {
      root.style.setProperty("--sidebar", "222 22% 14%");
      root.style.setProperty("--sidebar-foreground", "0 0% 95%");
      root.style.setProperty("--sidebar-accent", "222 18% 22%");
      root.style.setProperty("--sidebar-accent-foreground", "0 0% 100%");
      root.style.setProperty("--sidebar-border", "222 14% 22%");
    }
  } else {
    root.style.removeProperty("--sidebar");
    root.style.removeProperty("--sidebar-foreground");
    root.style.removeProperty("--sidebar-accent");
    root.style.removeProperty("--sidebar-accent-foreground");
    root.style.removeProperty("--sidebar-border");
  }

  const effectiveDark = spec.mode === "dark"
    ? true
    : spec.mode === "light"
      ? false
      : window.matchMedia("(prefers-color-scheme: dark)").matches;
  root.classList.toggle("dark", effectiveDark);

  if (spec.faviconDataUrl && /^data:image\/(png|jpeg|jpg|svg\+xml|webp|x-icon|vnd\.microsoft\.icon);/i.test(spec.faviconDataUrl)) {
    let link = document.querySelector("link[rel~='icon']") as HTMLLinkElement | null;
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = spec.faviconDataUrl;
  }
}

export function isSafeImageDataUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^data:image\/(png|jpeg|jpg|svg\+xml|webp|x-icon|vnd\.microsoft\.icon);/i.test(value);
}
