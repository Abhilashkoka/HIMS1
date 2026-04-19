import { useEffect, useRef, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAppearance } from "@/contexts/AppearanceContext";
import { THEME_PRESETS, ThemeSpec, Mode, Density, SidebarVariant, Scope, isSafeImageDataUrl } from "@/lib/appearance";
import { Sun, Moon, Monitor, Lock, Unlock, Upload, RotateCcw, Palette, Building2, User, Globe, Image as ImageIcon, LayoutPanelTop, ShieldAlert } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { TAB_STYLES, TabStyleId, MODULE_CATALOG, type ModuleCatalogEntry } from "@/lib/tab-styles";
import { ModuleTabsView } from "@/components/ModuleTabs";
import { authFetch } from "@/lib/authFetch";

const API_BASE = (import.meta as any).env?.VITE_API_URL || "";

const MODES: { id: Mode; label: string; icon: any }[] = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "System", icon: Monitor },
];

const DENSITIES: { id: Density; label: string }[] = [
  { id: "compact", label: "Compact" },
  { id: "comfortable", label: "Comfortable" },
  { id: "spacious", label: "Spacious" },
];

const SIDEBAR_VARIANTS: { id: SidebarVariant; label: string; description: string }[] = [
  { id: "light", label: "Light", description: "Default neutral sidebar" },
  { id: "dark", label: "Dark", description: "Slate dark sidebar regardless of theme" },
  { id: "branded", label: "Branded", description: "Sidebar painted with your primary brand color" },
];

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <div className="flex gap-2 items-center">
        <Input type="color" value={value} onChange={e => onChange(e.target.value)} className="h-10 w-14 p-1 cursor-pointer" />
        <Input value={value} onChange={e => onChange(e.target.value)} className="flex-1 font-mono text-xs uppercase" maxLength={7} />
      </div>
    </div>
  );
}

async function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Downscale a raster image to fit within `maxDim` px on the longest side and
// re-encode as PNG/JPEG so the resulting data URL stays comfortably under the
// server's ~525KB cap. SVGs are returned unchanged. Returns the smaller of
// the original or the resized version.
async function downscaleImageDataUrl(file: File, maxDim: number): Promise<string> {
  const original = await fileToDataUrl(file);
  if (file.type === "image/svg+xml") return original;
  if (typeof window === "undefined" || !("createImageBitmap" in window)) return original;
  try {
    const bitmap = await createImageBitmap(file);
    const longest = Math.max(bitmap.width, bitmap.height);
    if (longest <= maxDim && original.length < 200 * 1024) return original;
    const scale = Math.min(1, maxDim / longest);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const isJpeg = file.type === "image/jpeg";
    const out = canvas.toDataURL(isJpeg ? "image/jpeg" : "image/png", isJpeg ? 0.9 : undefined);
    return out.length < original.length ? out : original;
  } catch {
    return original;
  }
}

export default function SettingsAppearance() {
  const { spec, scope, setScope, patch, reset, orgLocked, setOrgLocked, branchLocked, setBranchLocked, canEditOrg, canEditBranch, lockedBy, branchId, syncStatus } = useAppearance();
  const { toast } = useToast();
  const logoInputRef = useRef<HTMLInputElement>(null);
  const faviconInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const lastSyncStatus = useRef(syncStatus);

  // Surface server-sync failures (e.g. payload too big, validation rejected)
  // as a visible toast so users notice when their changes did not persist.
  useEffect(() => {
    if (lastSyncStatus.current !== "error" && syncStatus === "error") {
      toast({
        title: "Couldn't save to server",
        description: "Your changes are saved on this device but didn't sync. Other users won't see them yet.",
        variant: "destructive",
      });
    }
    lastSyncStatus.current = syncStatus;
  }, [syncStatus, toast]);

  const isReadonlyByLock =
    (scope === "user" && (lockedBy === "organization" || lockedBy === "branch")) ||
    (scope === "branch" && lockedBy === "organization");

  const guard = <A extends any[]>(fn: (...args: A) => void) => (...args: A) => {
    if (isReadonlyByLock) {
      toast({ title: "Theme is locked", description: `An ${lockedBy} administrator has locked the theme.`, variant: "destructive" });
      return;
    }
    fn(...args);
  };

  const applyPreset = (presetId: string) => {
    const preset = THEME_PRESETS.find(p => p.id === presetId);
    if (!preset) return;
    patch({ ...preset.spec, preset: presetId });
    toast({ title: "Preset applied", description: preset.name });
  };

  const handleLogo = async (file: File | null, kind: "logo" | "favicon") => {
    if (!file) return;
    if (isReadonlyByLock) {
      toast({ title: "Theme is locked", description: `An ${lockedBy} administrator has locked the theme.`, variant: "destructive" });
      return;
    }
    // Hard upper bound — anything bigger is almost certainly the wrong file.
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: "File too large", description: "Please choose an image under 5MB.", variant: "destructive" });
      return;
    }
    setUploading(true);
    try {
      const maxDim = kind === "logo" ? 256 : 64;
      const dataUrl = await downscaleImageDataUrl(file, maxDim);
      if (!isSafeImageDataUrl(dataUrl)) {
        toast({ title: "Unsupported image", description: "Please upload a PNG, JPEG, SVG, WebP or ICO file.", variant: "destructive" });
        return;
      }
      // Server caps at ~525KB after base64; bail early with a clear message.
      if (dataUrl.length > 520_000) {
        toast({
          title: "Image still too large after compression",
          description: "Try a simpler PNG/SVG, or crop the image to under ~400KB before uploading.",
          variant: "destructive",
        });
        return;
      }
      const wasResized = file.size > dataUrl.length * 0.75 && file.type !== "image/svg+xml";
      patch(kind === "logo" ? { logoDataUrl: dataUrl } : { faviconDataUrl: dataUrl });
      toast({
        title: wasResized ? "Image uploaded and resized" : "Image uploaded",
        description: kind === "logo"
          ? `Logo updated${wasResized ? ` (resized to ${maxDim}px)` : ""}.`
          : `Favicon updated${wasResized ? ` (resized to ${maxDim}px)` : ""}.`,
      });
    } catch {
      toast({ title: "Upload failed", variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  const scopes: { id: Scope; label: string; icon: any; disabled?: boolean; hint?: string }[] = [
    { id: "user", label: "My Preferences", icon: User },
    { id: "branch", label: "Branch", icon: Building2, disabled: !canEditBranch || branchId == null, hint: branchId == null ? "No branch on your account" : !canEditBranch ? "Requires branch admin" : undefined },
    { id: "organization", label: "Organization", icon: Globe, disabled: !canEditOrg, hint: !canEditOrg ? "Requires org admin" : undefined },
  ];

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Palette className="h-4 w-4" />Editing Scope</CardTitle>
          <CardDescription>
            Choose who these changes apply to. Personal preferences only affect your account; branch and organization settings apply system-wide unless overridden.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {scopes.map(s => (
              <button
                key={s.id}
                disabled={s.disabled}
                onClick={() => setScope(s.id)}
                className={`text-left rounded-lg border p-3 transition-colors ${
                  scope === s.id
                    ? "border-primary bg-primary/5"
                    : s.disabled
                      ? "opacity-50 cursor-not-allowed border-border"
                      : "border-border hover:border-primary/50"
                }`}
              >
                <div className="flex items-center gap-2 mb-1">
                  <s.icon className="h-4 w-4" />
                  <span className="font-medium text-sm">{s.label}</span>
                </div>
                <p className="text-xs text-muted-foreground">{s.hint || (s.id === "user" ? "Personal overrides" : s.id === "branch" ? "Default for this branch" : "Default for entire organization")}</p>
              </button>
            ))}
          </div>

          {(canEditOrg || canEditBranch) && (
            <div className="border-t pt-4 space-y-3">
              {canEditOrg && (
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {orgLocked ? <Lock className="h-4 w-4 text-amber-600" /> : <Unlock className="h-4 w-4 text-muted-foreground" />}
                    <div>
                      <p className="text-sm font-medium">Lock organization theme</p>
                      <p className="text-xs text-muted-foreground">When locked, branches and users cannot override the organization theme.</p>
                    </div>
                  </div>
                  <Switch checked={orgLocked} onCheckedChange={setOrgLocked} />
                </div>
              )}
              {canEditBranch && branchId != null && (
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    {branchLocked ? <Lock className="h-4 w-4 text-amber-600" /> : <Unlock className="h-4 w-4 text-muted-foreground" />}
                    <div>
                      <p className="text-sm font-medium">Lock branch theme</p>
                      <p className="text-xs text-muted-foreground">Prevent users in this branch from overriding the branch theme.</p>
                    </div>
                  </div>
                  <Switch checked={branchLocked} onCheckedChange={setBranchLocked} disabled={orgLocked} />
                </div>
              )}
            </div>
          )}

          {isReadonlyByLock && (
            <div className="rounded-md border border-amber-300 bg-amber-50 text-amber-800 px-3 py-2 text-xs flex items-center gap-2">
              <Lock className="h-3.5 w-3.5" />
              The {lockedBy} administrator has locked the theme. You cannot edit at this scope until it is unlocked.
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Theme Presets</CardTitle>
          <CardDescription>Apply a hand-tuned palette in one click. You can customize anything afterwards.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            {THEME_PRESETS.map(p => (
              <button
                key={p.id}
                onClick={guard(() => applyPreset(p.id))}
                className={`text-left rounded-lg border p-3 transition-all hover:shadow-sm ${
                  spec.preset === p.id ? "border-primary ring-2 ring-primary/20" : "border-border"
                }`}
              >
                <div className="flex items-center gap-1.5 mb-2">
                  <span className="h-5 w-5 rounded-full border" style={{ background: p.spec.primary as string }} />
                  <span className="h-5 w-5 rounded-full border" style={{ background: p.spec.accent as string }} />
                  <span className="h-5 w-5 rounded-full border" style={{ background: p.spec.success as string }} />
                </div>
                <div className="text-sm font-medium">{p.name}</div>
                <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{p.description}</p>
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Mode</CardTitle>
          <CardDescription>Switch between light, dark, or follow your operating system.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-3 gap-2">
            {MODES.map(m => (
              <button
                key={m.id}
                onClick={guard(() => patch({ mode: m.id }))}
                className={`rounded-lg border px-3 py-3 flex flex-col items-center gap-1 transition-colors ${
                  spec.mode === m.id ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
                }`}
              >
                <m.icon className="h-4 w-4" />
                <span className="text-sm font-medium">{m.label}</span>
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Color Palette</CardTitle>
          <CardDescription>Tune individual brand and semantic colors. Foreground colors auto-adapt for legibility.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <ColorField label="Primary" value={spec.primary} onChange={guard((v) => patch({ primary: v, preset: null }))} />
            <ColorField label="Accent" value={spec.accent} onChange={guard((v) => patch({ accent: v, preset: null }))} />
            <ColorField label="Success" value={spec.success} onChange={guard((v) => patch({ success: v, preset: null }))} />
            <ColorField label="Warning" value={spec.warning} onChange={guard((v) => patch({ warning: v, preset: null }))} />
            <ColorField label="Destructive" value={spec.destructive} onChange={guard((v) => patch({ destructive: v, preset: null }))} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Layout & Density</CardTitle>
          <CardDescription>Adjust how compact the interface feels and the corner radius.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label>Density</Label>
            <Select value={spec.density} onValueChange={(v) => guard(() => patch({ density: v as Density }))()}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {DENSITIES.map(d => <SelectItem key={d.id} value={d.id}>{d.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Corner radius</Label>
              <span className="text-xs text-muted-foreground">{spec.radius}px</span>
            </div>
            <input
              type="range"
              min={0}
              max={20}
              value={spec.radius}
              onChange={e => guard(() => patch({ radius: parseInt(e.target.value) }))()}
              className="w-full accent-primary"
            />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Font scale</Label>
              <span className="text-xs text-muted-foreground">{Math.round(spec.fontScale * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.85}
              max={1.2}
              step={0.05}
              value={spec.fontScale}
              onChange={e => guard(() => patch({ fontScale: parseFloat(e.target.value) }))()}
              className="w-full accent-primary"
            />
          </div>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium">Compact tabs</p>
              <p className="text-xs text-muted-foreground">Reduces tab padding throughout module pages.</p>
            </div>
            <Switch checked={spec.compactTabs} onCheckedChange={(v) => guard(() => patch({ compactTabs: v }))()} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Sidebar</CardTitle>
          <CardDescription>Choose how the navigation sidebar looks throughout the app.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {SIDEBAR_VARIANTS.map(v => (
              <button
                key={v.id}
                onClick={guard(() => patch({ sidebarVariant: v.id }))}
                className={`text-left rounded-lg border p-3 transition-colors ${
                  spec.sidebarVariant === v.id ? "border-primary bg-primary/5" : "border-border hover:border-primary/50"
                }`}
              >
                <div className="text-sm font-medium mb-0.5">{v.label}</div>
                <p className="text-xs text-muted-foreground">{v.description}</p>
              </button>
            ))}
          </div>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium">Show logo in sidebar</p>
              <p className="text-xs text-muted-foreground">Toggle the brand logo at the top of the sidebar.</p>
            </div>
            <Switch checked={spec.showSidebarLogo} onCheckedChange={(v) => guard(() => patch({ showSidebarLogo: v }))()} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Branding</CardTitle>
          <CardDescription>Change the product name, tagline, logo, and favicon shown across the app.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Brand name</Label>
              <Input value={spec.brandName} onChange={e => guard(() => patch({ brandName: e.target.value }))()} maxLength={40} />
            </div>
            <div className="space-y-2">
              <Label>Tagline</Label>
              <Input value={spec.brandTagline} onChange={e => guard(() => patch({ brandTagline: e.target.value }))()} maxLength={80} />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Logo (sidebar / login)</Label>
              <div className="flex items-center gap-3">
                <div className="h-14 w-14 rounded-md border bg-muted flex items-center justify-center overflow-hidden">
                  {isSafeImageDataUrl(spec.logoDataUrl) ? (
                    <img src={spec.logoDataUrl!} alt="logo" className="max-h-full max-w-full object-contain" />
                  ) : (
                    <ImageIcon className="h-5 w-5 text-muted-foreground" />
                  )}
                </div>
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml,image/webp"
                  className="hidden"
                  onChange={e => handleLogo(e.target.files?.[0] || null, "logo")}
                />
                <Button variant="outline" size="sm" onClick={() => guard(() => logoInputRef.current?.click())()} disabled={uploading}>
                  <Upload className="h-3.5 w-3.5 mr-1.5" /> Upload
                </Button>
                {spec.logoDataUrl && (
                  <Button variant="ghost" size="sm" onClick={() => guard(() => patch({ logoDataUrl: null }))()}>Remove</Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                PNG / JPEG / SVG · Recommended 256×256 px (square), under 400 KB.
                Larger images are automatically resized to 256 px on the longest side.
                {syncStatus === "saving" && <span className="ml-2 text-amber-600">Saving…</span>}
                {syncStatus === "error" && <span className="ml-2 text-red-600">Save failed</span>}
                {syncStatus === "idle" && <span className="ml-2 text-emerald-600">Saved</span>}
              </p>
            </div>
            <div className="space-y-2">
              <Label>Favicon</Label>
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-md border bg-muted flex items-center justify-center overflow-hidden">
                  {spec.faviconDataUrl ? (
                    <img src={spec.faviconDataUrl} alt="favicon" className="max-h-full max-w-full object-contain" />
                  ) : (
                    <ImageIcon className="h-4 w-4 text-muted-foreground" />
                  )}
                </div>
                <input
                  ref={faviconInputRef}
                  type="file"
                  accept="image/png,image/x-icon,image/svg+xml"
                  className="hidden"
                  onChange={e => handleLogo(e.target.files?.[0] || null, "favicon")}
                />
                <Button variant="outline" size="sm" onClick={() => guard(() => faviconInputRef.current?.click())()} disabled={uploading}>
                  <Upload className="h-3.5 w-3.5 mr-1.5" /> Upload
                </Button>
                {spec.faviconDataUrl && (
                  <Button variant="ghost" size="sm" onClick={() => guard(() => patch({ faviconDataUrl: null }))()}>Remove</Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                PNG / ICO / SVG · Recommended 64×64 px (square), under 50 KB.
                Larger images are automatically resized to 64 px.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      <ModuleTabStyleCard />

      <Card>
        <CardHeader>
          <CardTitle>Live Preview</CardTitle>
          <CardDescription>This is roughly how interface elements look with the current settings.</CardDescription>
        </CardHeader>
        <CardContent>
          <PreviewBlock spec={spec} />
        </CardContent>
      </Card>

      <div className="flex items-center justify-between rounded-lg border bg-muted/30 px-4 py-3">
        <div>
          <p className="text-sm font-medium">Reset {scope === "user" ? "personal" : scope === "branch" ? "branch" : "organization"} customizations</p>
          <p className="text-xs text-muted-foreground">Removes overrides for this scope and falls back to inherited defaults.</p>
        </div>
        <Button variant="outline" size="sm" onClick={guard(reset)}>
          <RotateCcw className="h-3.5 w-3.5 mr-1.5" /> Reset
        </Button>
      </div>
    </div>
  );
}

const TAB_PREVIEW: { id: string; label: string; group?: string }[] = [
  { id: "dashboard", label: "Dashboard" },
  { id: "list", label: "List" },
  { id: "create", label: "Create" },
  { id: "reports", label: "Reports", group: "secondary" },
  { id: "settings", label: "Settings", group: "secondary" },
];

function ModuleTabStyleCard() {
  const { spec, scope, patch, lockedBy } = useAppearance();
  const { user } = useAuth();
  const role = user?.role || "guest";
  const isOrgAdmin = role === "super_admin" || role === "org_admin";

  // Org-level admins (super_admin / org_admin) finalize at organization scope;
  // branch_admin and below can still customize at branch / user scope.
  const canEditHere =
    scope === "organization"
      ? isOrgAdmin
      : !(scope === "user" && (lockedBy === "organization" || lockedBy === "branch")) &&
        !(scope === "branch" && lockedBy === "organization");

  const mode = spec.tabStyleMode || "global";
  const globalStyle: TabStyleId = (spec.globalTabStyle as TabStyleId) || "underline";
  const moduleStyles = spec.moduleTabStyles || {};
  const [previewTab, setPreviewTab] = useState("dashboard");

  // Fetch the live module list so newly-added modules show up automatically.
  // Falls back to the static catalog if the endpoint is unreachable.
  const [liveModules, setLiveModules] = useState<ModuleCatalogEntry[] | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await authFetch(`${API_BASE}/api/rbac/modules`);
        if (!r.ok) return;
        const data = await r.json();
        if (!alive || !Array.isArray(data?.modules)) return;
        const catalogById = new Map(MODULE_CATALOG.map((m) => [m.id, m]));
        const merged: ModuleCatalogEntry[] = data.modules.map((m: any) => {
          const fallback = catalogById.get(m.moduleKey);
          return {
            id: m.moduleKey,
            label: fallback?.label || m.moduleName || m.moduleKey,
            description: fallback?.description || m.moduleName || "",
          };
        });
        // Append any catalog-only entries (e.g. legacy aliases) that the
        // server doesn't return so existing per-module settings still render.
        for (const c of MODULE_CATALOG) {
          if (!merged.some((m) => m.id === c.id)) merged.push(c);
        }
        setLiveModules(merged);
      } catch {
        /* keep static fallback */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  const modules = liveModules ?? MODULE_CATALOG;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <LayoutPanelTop className="h-4 w-4" /> Module Tab Styles
            </CardTitle>
            <CardDescription>
              Choose how each module's sub-tabs look. You can apply a single style across the
              whole app or pick a different style per module.
            </CardDescription>
          </div>
          {scope === "organization" && (
            <span className={`text-xs flex items-center gap-1 px-2 py-1 rounded ${isOrgAdmin ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
              <ShieldAlert className="h-3 w-3" />
              {isOrgAdmin ? "Org admin" : "Org admin only"}
            </span>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-center justify-between rounded-md border p-3">
          <div>
            <p className="text-sm font-medium">Apply one style across all modules</p>
            <p className="text-xs text-muted-foreground">
              Turn off to choose a different style for each module.
            </p>
          </div>
          <Switch
            checked={mode === "global"}
            disabled={!canEditHere}
            onCheckedChange={(checked) =>
              patch({ tabStyleMode: checked ? "global" : "per_module" })
            }
          />
        </div>

        {mode === "global" ? (
          <div className="space-y-2">
            <Label className="text-sm">Style for every module</Label>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {TAB_STYLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  disabled={!canEditHere}
                  onClick={() => patch({ globalTabStyle: s.id })}
                  className={`text-left rounded-md border p-3 transition-colors disabled:opacity-60 disabled:cursor-not-allowed ${
                    globalStyle === s.id
                      ? "border-primary ring-2 ring-primary/20 bg-primary/5"
                      : "hover:border-primary/40"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-sm">{s.label}</span>
                    {globalStyle === s.id && (
                      <span className="text-[10px] uppercase tracking-wide text-primary font-semibold">Active</span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">{s.description}</p>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <Label className="text-sm">Per-module styles</Label>
            <p className="text-xs text-muted-foreground">
              Modules left on "Use default" will inherit the global style:{" "}
              <span className="font-medium text-foreground">
                {TAB_STYLES.find((s) => s.id === globalStyle)?.label || globalStyle}
              </span>.
            </p>
            <div className="rounded-md border divide-y max-h-[420px] overflow-y-auto">
              {modules.map((m) => {
                const current = moduleStyles[m.id];
                return (
                  <div key={m.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{m.label}</p>
                      <p className="text-xs text-muted-foreground truncate">{m.description}</p>
                    </div>
                    <Select
                      value={current ?? "__default"}
                      disabled={!canEditHere}
                      onValueChange={(v) => {
                        const next = { ...moduleStyles };
                        if (v === "__default") delete next[m.id];
                        else next[m.id] = v as TabStyleId;
                        patch({ moduleTabStyles: next });
                      }}
                    >
                      <SelectTrigger className="w-[180px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__default">Use default ({globalStyle})</SelectItem>
                        {TAB_STYLES.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="space-y-2">
          <Label className="text-sm">Live preview</Label>
          <div className="rounded-md border overflow-hidden">
            <ModuleTabsView
              variant={mode === "global" ? globalStyle : (moduleStyles["opd"] || globalStyle)}
              tabs={TAB_PREVIEW}
              value={previewTab}
              onChange={setPreviewTab}
            />
            <div className="p-4 text-sm text-muted-foreground bg-muted/20">
              Selected: <span className="font-medium text-foreground">{previewTab}</span>
            </div>
          </div>
        </div>

        {!canEditHere && scope === "organization" && (
          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md p-2">
            Module tab styles at the organization scope can only be changed by the organization
            admin or super admin.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function PreviewBlock({ spec }: { spec: ThemeSpec }) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <Button>Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="destructive">Destructive</Button>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        <div className="rounded-md border p-3">
          <div className="text-xs text-muted-foreground">Patients today</div>
          <div className="text-lg font-semibold mt-1">128</div>
        </div>
        <div className="rounded-md border p-3 bg-primary/10 text-primary">
          <div className="text-xs opacity-80">In consultation</div>
          <div className="text-lg font-semibold mt-1">14</div>
        </div>
        <div className="rounded-md border p-3 bg-accent/10" style={{ color: `hsl(var(--accent))` }}>
          <div className="text-xs opacity-80">Awaiting triage</div>
          <div className="text-lg font-semibold mt-1">9</div>
        </div>
        <div className="rounded-md border p-3" style={{ background: `hsl(var(--success) / 0.1)`, color: `hsl(var(--success))` }}>
          <div className="text-xs opacity-80">Discharged</div>
          <div className="text-lg font-semibold mt-1">42</div>
        </div>
      </div>
      <div className="rounded-md border p-3 text-sm">
        <div className="font-medium mb-1">Sample card · {spec.brandName}</div>
        <p className="text-muted-foreground text-xs">{spec.brandTagline}</p>
      </div>
    </div>
  );
}
