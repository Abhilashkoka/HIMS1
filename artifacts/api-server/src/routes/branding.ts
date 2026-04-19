import { Router, type IRouter } from "express";
import { z } from "zod";
import { db } from "@workspace/db";
import { brandingSettingsTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";
import { requireAuth } from "../middleware/auth";

const router: IRouter = Router();

type Scope = "organization" | "branch" | "user";
const SCOPES: Scope[] = ["organization", "branch", "user"];

// Strict whitelist of theme fields. Unknown keys are stripped, sizes are
// capped to defend against CSS injection, oversized payloads, and DB bloat.
const HEX = /^#[0-9a-fA-F]{3,8}$/;
const DATA_URL = /^data:image\/(png|jpeg|jpg|svg\+xml|webp|x-icon|vnd\.microsoft\.icon);[a-zA-Z0-9;=,\-+/]*?,[A-Za-z0-9+/=\s]+$/;
const MAX_DATA_URL = 700_000; // ~525 KB after base64 decode

const TAB_STYLE_IDS = ["underline", "segmented", "boxed", "folder", "minimal"] as const;
const MODULE_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;

const specSchema = z
  .object({
    mode: z.enum(["light", "dark", "system"]).optional(),
    primary: z.string().regex(HEX).optional(),
    accent: z.string().regex(HEX).optional(),
    success: z.string().regex(HEX).optional(),
    warning: z.string().regex(HEX).optional(),
    destructive: z.string().regex(HEX).optional(),
    radius: z.number().int().min(0).max(32).optional(),
    fontScale: z.number().min(0.6).max(1.6).optional(),
    density: z.enum(["compact", "comfortable", "spacious"]).optional(),
    sidebarVariant: z.enum(["light", "dark", "branded"]).optional(),
    brandName: z.string().max(80).optional(),
    brandTagline: z.string().max(160).optional(),
    logoDataUrl: z.string().max(MAX_DATA_URL).regex(DATA_URL).nullable().optional(),
    faviconDataUrl: z.string().max(MAX_DATA_URL).regex(DATA_URL).nullable().optional(),
    showSidebarLogo: z.boolean().optional(),
    compactTabs: z.boolean().optional(),
    preset: z.string().max(40).nullable().optional(),
    tabStyleMode: z.enum(["global", "per_module"]).optional(),
    globalTabStyle: z.enum(TAB_STYLE_IDS).optional(),
    moduleTabStyles: z
      .record(z.string().regex(MODULE_ID_RE), z.enum(TAB_STYLE_IDS))
      .refine((r) => Object.keys(r).length <= 64, { message: "Too many module styles" })
      .optional(),
  })
  .strict();

// Module tab styling at the organization scope is reserved for super_admin
// and org_admin so only org-level admins can finalize the default look.
// branch_admin / users can still customize at branch / user scope.
const TAB_STYLE_KEYS = ["tabStyleMode", "globalTabStyle", "moduleTabStyles"] as const;
function specTouchesTabStyles(spec: Record<string, unknown>): boolean {
  return TAB_STYLE_KEYS.some((k) => k in spec);
}
function canEditTabStylesAtOrg(role: string): boolean {
  return role === "super_admin" || role === "org_admin";
}

function canEditScope(role: string, scope: Scope): boolean {
  if (role === "super_admin" || role === "org_admin") return true;
  if (scope === "branch" && (role === "branch_admin" || role === "admin")) return true;
  if (scope === "user") return true;
  return false;
}

function canEditLock(role: string, scope: Scope): boolean {
  if (role === "super_admin" || role === "org_admin") return true;
  if (scope === "branch" && (role === "branch_admin" || role === "admin")) return true;
  return false;
}

async function loadScope(scope: Scope, scopeId: number | null) {
  const rows = await db
    .select()
    .from(brandingSettingsTable)
    .where(
      and(
        eq(brandingSettingsTable.scope, scope),
        scopeId == null ? isNull(brandingSettingsTable.scopeId) : eq(brandingSettingsTable.scopeId, scopeId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

// Public, unauthenticated endpoint that returns ONLY the organization-scope
// branding so the login screen, favicon, and other pre-auth surfaces can
// render the customer's brand. No user/branch info is exposed.
router.get("/branding/public", async (_req, res) => {
  try {
    const org = await loadScope("organization", null);
    res.set("Cache-Control", "public, max-age=60");
    if (!org) {
      res.json({ spec: {}, locked: false });
      return;
    }
    const s = (org.spec || {}) as Record<string, unknown>;
    const publicSpec = {
      brandName: s.brandName,
      brandTagline: s.brandTagline,
      logoDataUrl: s.logoDataUrl,
      faviconDataUrl: s.faviconDataUrl,
      primary: s.primary,
      accent: s.accent,
      mode: s.mode,
    };
    res.json({ spec: publicSpec, locked: org.locked });
  } catch (err) {
    console.error("[branding] PUBLIC GET error", err);
    res.json({ spec: {}, locked: false });
  }
});

router.get("/branding", requireAuth, async (req, res) => {
  try {
    const userId = req.user!.userId;
    const branchId = req.user!.branchId ?? null;

    const [org, branch, user] = await Promise.all([
      loadScope("organization", null),
      branchId != null ? loadScope("branch", branchId) : Promise.resolve(null),
      loadScope("user", userId),
    ]);

    res.json({
      organization: org ? { spec: org.spec, locked: org.locked, updatedAt: org.updatedAt } : null,
      branch: branch ? { spec: branch.spec, locked: branch.locked, updatedAt: branch.updatedAt } : null,
      user: user ? { spec: user.spec, updatedAt: user.updatedAt } : null,
    });
  } catch (err) {
    console.error("[branding] GET error", err);
    res.status(500).json({ error: "Failed to load branding" });
  }
});

router.put("/branding", requireAuth, async (req, res) => {
  try {
    const { scope, spec } = req.body ?? {};
    if (!SCOPES.includes(scope)) {
      res.status(400).json({ error: "Invalid scope" });
      return;
    }
    const parsed = specSchema.safeParse(spec);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid spec", issues: parsed.error.issues });
      return;
    }
    const cleanSpec = parsed.data;
    const role = req.user!.role;
    if (!canEditScope(role, scope)) {
      res.status(403).json({ error: "Not allowed to edit this scope" });
      return;
    }
    // Module tab styles at organization scope are reserved for org-level admins.
    if (scope === "organization" && specTouchesTabStyles(cleanSpec) && !canEditTabStylesAtOrg(role)) {
      res.status(403).json({
        error: "Only the organization admin or super admin can change module tab styles at the organization scope",
      });
      return;
    }
    const userId = req.user!.userId;
    const branchId = req.user!.branchId ?? null;

    let scopeId: number | null = null;
    if (scope === "branch") {
      if (branchId == null) {
        res.status(400).json({ error: "User has no branch" });
        return;
      }
      scopeId = branchId;
    } else if (scope === "user") {
      scopeId = userId;
    }

    const existing = await loadScope(scope, scopeId);
    if (existing) {
      await db
        .update(brandingSettingsTable)
        .set({ spec: cleanSpec, updatedBy: userId })
        .where(eq(brandingSettingsTable.id, existing.id));
    } else {
      await db.insert(brandingSettingsTable).values({
        scope,
        scopeId,
        spec: cleanSpec,
        updatedBy: userId,
      });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("[branding] PUT error", err);
    res.status(500).json({ error: "Failed to save branding" });
  }
});

router.delete("/branding/:scope", requireAuth, async (req, res) => {
  try {
    const scope = req.params.scope as Scope;
    if (!SCOPES.includes(scope)) {
      res.status(400).json({ error: "Invalid scope" });
      return;
    }
    const role = req.user!.role;
    if (!canEditScope(role, scope)) {
      res.status(403).json({ error: "Not allowed to edit this scope" });
      return;
    }
    const userId = req.user!.userId;
    const branchId = req.user!.branchId ?? null;
    let scopeId: number | null = null;
    if (scope === "branch") {
      if (branchId == null) {
        res.status(400).json({ error: "User has no branch" });
        return;
      }
      scopeId = branchId;
    } else if (scope === "user") {
      scopeId = userId;
    }
    await db
      .delete(brandingSettingsTable)
      .where(
        and(
          eq(brandingSettingsTable.scope, scope),
          scopeId == null ? isNull(brandingSettingsTable.scopeId) : eq(brandingSettingsTable.scopeId, scopeId),
        ),
      );
    res.json({ ok: true });
  } catch (err) {
    console.error("[branding] DELETE error", err);
    res.status(500).json({ error: "Failed to reset branding" });
  }
});

router.put("/branding/lock", requireAuth, async (req, res) => {
  try {
    const { scope, locked } = req.body ?? {};
    if (scope !== "organization" && scope !== "branch") {
      res.status(400).json({ error: "Lock only applies to organization or branch" });
      return;
    }
    const role = req.user!.role;
    if (!canEditLock(role, scope)) {
      res.status(403).json({ error: "Not allowed to change lock" });
      return;
    }
    const userId = req.user!.userId;
    const branchId = req.user!.branchId ?? null;
    const scopeId = scope === "branch" ? branchId : null;
    if (scope === "branch" && scopeId == null) {
      res.status(400).json({ error: "User has no branch" });
      return;
    }
    const existing = await loadScope(scope, scopeId);
    if (existing) {
      await db
        .update(brandingSettingsTable)
        .set({ locked: !!locked, updatedBy: userId })
        .where(eq(brandingSettingsTable.id, existing.id));
    } else {
      await db.insert(brandingSettingsTable).values({
        scope,
        scopeId,
        spec: {},
        locked: !!locked,
        updatedBy: userId,
      });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error("[branding] LOCK error", err);
    res.status(500).json({ error: "Failed to update lock" });
  }
});

export default router;
