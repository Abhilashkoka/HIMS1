import { useState } from "react";
import { useGetSettings, useUpdateSettings, getGetSettingsQueryKey } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import {
  Building2,
  Clock,
  Bell,
  Palette,
  Stethoscope,
  Bed,
  Scissors,
  Microscope,
  ScanLine,
  Calendar,
  CreditCard,
  Users,
  Globe,
  ClipboardList,
  ShieldCheck,
  Power,
  Sparkles,
} from "lucide-react";
import SettingsOrganization from "./SettingsOrganization";
import { lazy, Suspense, useEffect } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { authFetch } from "@/lib/authFetch";
import {
  useUndoPauseStyle,
  setUndoPauseStyle,
  type UndoPauseStyle,
} from "@/components/ui/undo-countdown-action";
const SettingsProcedureMaster = lazy(() => import("./SettingsProcedureMaster"));
const SettingsAppearance = lazy(() => import("./SettingsAppearance"));
const SettingsMfa = lazy(() => import("./SettingsMfa"));
const SettingsEntities = lazy(() => import("./SettingsEntities"));
const SettingsModuleToggles = lazy(() => import("./SettingsModuleToggles"));
const SettingsAiModels = lazy(() => import("./SettingsAiModels"));

const API = import.meta.env.VITE_API_URL || "/api";

interface NotificationPrefsUpdatedBy {
  userId: number;
  username: string | null;
  fullName: string | null;
  isSelf: boolean;
}

interface NotificationPrefs {
  followupDigestEmail: boolean;
  healthDropDigestEmail: boolean;
  healthDropThreshold: number | null;
  healthDropThresholdDefault: number;
  overrideDigestEmail: boolean;
  alertDigestEmail: boolean;
  updatedAt: string | null;
  updatedBy: NotificationPrefsUpdatedBy | null;
}

function MyNotificationPreferences() {
  const { isAuthenticated, hasRole } = useAuth();
  const { toast } = useToast();
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null);
  const [savingFollowup, setSavingFollowup] = useState(false);
  const [savingHealthDrop, setSavingHealthDrop] = useState(false);
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [savingOverride, setSavingOverride] = useState(false);
  const [savingAlert, setSavingAlert] = useState(false);
  const [thresholdInput, setThresholdInput] = useState<string>("");

  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await authFetch(`${API}/auth/me/notification-prefs`);
        if (!r.ok) {
          if (!cancelled) {
            setPrefs({
              followupDigestEmail: true,
              healthDropDigestEmail: true,
              healthDropThreshold: null,
              healthDropThresholdDefault: 5,
              overrideDigestEmail: true,
              alertDigestEmail: true,
              updatedAt: null,
              updatedBy: null,
            });
          }
          return;
        }
        const data = (await r.json()) as Partial<NotificationPrefs>;
        if (!cancelled) {
          const next: NotificationPrefs = {
            followupDigestEmail: data.followupDigestEmail !== false,
            healthDropDigestEmail: data.healthDropDigestEmail !== false,
            healthDropThreshold:
              data.healthDropThreshold == null
                ? null
                : Number(data.healthDropThreshold),
            healthDropThresholdDefault:
              data.healthDropThresholdDefault ?? 5,
            overrideDigestEmail: data.overrideDigestEmail !== false,
            alertDigestEmail: data.alertDigestEmail !== false,
            updatedAt: data.updatedAt ?? null,
            updatedBy: data.updatedBy ?? null,
          };
          setPrefs(next);
          setThresholdInput(
            next.healthDropThreshold == null
              ? ""
              : String(next.healthDropThreshold),
          );
        }
      } catch {
        if (!cancelled) {
          setPrefs({
            followupDigestEmail: true,
            healthDropDigestEmail: true,
            healthDropThreshold: null,
            healthDropThresholdDefault: 5,
            overrideDigestEmail: true,
            alertDigestEmail: true,
            updatedAt: null,
            updatedBy: null,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  const patch = async (
    body: Record<string, unknown>,
  ): Promise<NotificationPrefs | null> => {
    const r = await authFetch(`${API}/auth/me/notification-prefs`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error("save failed");
    const data = (await r.json()) as Partial<NotificationPrefs>;
    return {
      followupDigestEmail: data.followupDigestEmail !== false,
      healthDropDigestEmail: data.healthDropDigestEmail !== false,
      healthDropThreshold:
        data.healthDropThreshold == null
          ? null
          : Number(data.healthDropThreshold),
      healthDropThresholdDefault: data.healthDropThresholdDefault ?? 5,
      overrideDigestEmail: data.overrideDigestEmail !== false,
      alertDigestEmail: data.alertDigestEmail !== false,
      updatedAt: data.updatedAt ?? null,
      updatedBy: data.updatedBy ?? null,
    };
  };

  const onFollowupChange = async (next: boolean) => {
    if (!prefs) return;
    const prev = prefs;
    setPrefs({ ...prefs, followupDigestEmail: next });
    setSavingFollowup(true);
    try {
      const updated = await patch({ followupDigestEmail: next });
      if (updated) setPrefs(updated);
      toast({
        title: "Saved",
        description: next
          ? "You'll receive the daily follow-up email digest."
          : "You'll no longer receive the daily follow-up email digest.",
      });
    } catch {
      setPrefs(prev);
      toast({
        title: "Error",
        description: "Failed to save your preference.",
        variant: "destructive",
      });
    } finally {
      setSavingFollowup(false);
    }
  };

  const onHealthDropChange = async (next: boolean) => {
    if (!prefs) return;
    const prev = prefs;
    setPrefs({ ...prefs, healthDropDigestEmail: next });
    setSavingHealthDrop(true);
    try {
      const updated = await patch({ healthDropDigestEmail: next });
      if (updated) setPrefs(updated);
      toast({
        title: "Saved",
        description: next
          ? "You'll receive the weekly health-drop email digest."
          : "You'll no longer receive the weekly health-drop email digest.",
      });
    } catch {
      setPrefs(prev);
      toast({
        title: "Error",
        description: "Failed to save your preference.",
        variant: "destructive",
      });
    } finally {
      setSavingHealthDrop(false);
    }
  };

  const onOverrideDigestChange = async (next: boolean) => {
    if (!prefs) return;
    const prev = prefs;
    setPrefs({ ...prefs, overrideDigestEmail: next });
    setSavingOverride(true);
    try {
      const updated = await patch({ overrideDigestEmail: next });
      if (updated) setPrefs(updated);
      toast({
        title: "Saved",
        description: next
          ? "You'll receive the weekly finance override email digest."
          : "You'll no longer receive the weekly finance override email digest.",
      });
    } catch {
      setPrefs(prev);
      toast({
        title: "Error",
        description: "Failed to save your preference.",
        variant: "destructive",
      });
    } finally {
      setSavingOverride(false);
    }
  };

  const onAlertDigestChange = async (next: boolean) => {
    if (!prefs) return;
    const prev = prefs;
    setPrefs({ ...prefs, alertDigestEmail: next });
    setSavingAlert(true);
    try {
      const updated = await patch({ alertDigestEmail: next });
      if (updated) setPrefs(updated);
      toast({
        title: "Saved",
        description: next
          ? "You'll receive admin alert email digests."
          : "You'll no longer receive admin alert email digests.",
      });
    } catch {
      setPrefs(prev);
      toast({
        title: "Error",
        description: "Failed to save your preference.",
        variant: "destructive",
      });
    } finally {
      setSavingAlert(false);
    }
  };

  const onThresholdSave = async () => {
    if (!prefs) return;
    const trimmed = thresholdInput.trim();
    let value: number | null;
    if (trimmed === "") {
      value = null;
    } else {
      const n = Number(trimmed);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        toast({
          title: "Invalid threshold",
          description: "Enter a whole number between 1 and 100, or leave blank for the default.",
          variant: "destructive",
        });
        return;
      }
      value = n;
    }
    const prev = prefs;
    setPrefs({ ...prefs, healthDropThreshold: value });
    setSavingThreshold(true);
    try {
      const updated = await patch({ healthDropThreshold: value });
      if (updated) {
        setPrefs(updated);
        setThresholdInput(
          updated.healthDropThreshold == null
            ? ""
            : String(updated.healthDropThreshold),
        );
      }
      toast({
        title: "Saved",
        description:
          value == null
            ? `Using the default health-drop threshold (${prefs.healthDropThresholdDefault} pts).`
            : `Health-drop threshold set to ${value} pts.`,
      });
    } catch {
      setPrefs(prev);
      toast({
        title: "Error",
        description: "Failed to save your threshold.",
        variant: "destructive",
      });
    } finally {
      setSavingThreshold(false);
    }
  };

  const loading = prefs === null;

  return (
    <div className="space-y-5">
      <div data-testid="toggle-followup-digest-email">
        <div className="flex items-center justify-between">
          <div>
            <p className="font-medium">Daily Follow-up Email Digest</p>
            <p className="text-sm text-muted-foreground">
              Send me the daily follow-up email digest summarising my overdue
              and upcoming CRM tasks. Turning this off does not affect the in-app
              "My Follow-ups" widget.
            </p>
          </div>
          <Switch
            checked={prefs?.followupDigestEmail ?? true}
            disabled={loading || savingFollowup}
            onCheckedChange={onFollowupChange}
            data-testid="switch-followup-digest-email"
          />
        </div>
        {prefs?.updatedAt && (
          <p
            className="text-xs text-muted-foreground mt-1.5"
            data-testid="text-followup-digest-last-changed"
          >
            Last changed{" "}
            {prefs.updatedBy && !prefs.updatedBy.isSelf
              ? `by ${prefs.updatedBy.fullName || prefs.updatedBy.username || `user #${prefs.updatedBy.userId}`} `
              : prefs.updatedBy && prefs.updatedBy.isSelf
                ? "by you "
                : ""}
            on{" "}
            {new Date(prefs.updatedAt).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </p>
        )}
      </div>

      <div
        className="flex items-center justify-between"
        data-testid="toggle-health-drop-digest-email"
      >
        <div>
          <p className="font-medium">Weekly Health-Drop Email Digest</p>
          <p className="text-sm text-muted-foreground">
            Send me a Monday-morning email listing my customer accounts whose
            biggest sub-score health drop crossed my threshold this week.
          </p>
        </div>
        <Switch
          checked={prefs?.healthDropDigestEmail ?? true}
          disabled={loading || savingHealthDrop}
          onCheckedChange={onHealthDropChange}
          data-testid="switch-health-drop-digest-email"
        />
      </div>

      <div
        className="flex items-end justify-between gap-4"
        data-testid="field-health-drop-threshold"
      >
        <div className="flex-1">
          <Label htmlFor="health-drop-threshold-input" className="font-medium">
            Health-Drop Threshold (points)
          </Label>
          <p className="text-sm text-muted-foreground mb-2">
            Only include accounts whose biggest sub-score drop is at least this
            many points. Leave blank to use the default
            ({prefs?.healthDropThresholdDefault ?? 5} pts).
          </p>
          <Input
            id="health-drop-threshold-input"
            type="number"
            min={1}
            max={100}
            step={1}
            value={thresholdInput}
            placeholder={`${prefs?.healthDropThresholdDefault ?? 5}`}
            onChange={(e) => setThresholdInput(e.target.value)}
            disabled={loading || savingThreshold}
            className="max-w-[120px]"
            data-testid="input-health-drop-threshold"
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          onClick={onThresholdSave}
          disabled={loading || savingThreshold}
          data-testid="button-save-health-drop-threshold"
        >
          {savingThreshold ? "Saving…" : "Save threshold"}
        </Button>
      </div>

      <div
        className="flex items-center justify-between"
        data-testid="toggle-override-digest-email"
      >
        <div>
          <p className="font-medium">Weekly Finance Override Email Digest</p>
          <p className="text-sm text-muted-foreground">
            Send me the weekly per-branch summary of three-way-match
            overrides on supplier invoices, plus the immediate alert when a
            high-value override is approved. Turn this off if you don't
            review finance approvals.
          </p>
        </div>
        <Switch
          checked={prefs?.overrideDigestEmail ?? true}
          disabled={loading || savingOverride}
          onCheckedChange={onOverrideDigestChange}
          data-testid="switch-override-digest-email"
        />
      </div>

      <div
        className="flex items-center justify-between"
        data-testid="toggle-alert-digest-email"
      >
        <div>
          <p className="font-medium">Admin Alert Email Digest</p>
          <p className="text-sm text-muted-foreground">
            Send me the rolled-up admin alert email digest (failed jobs,
            backup issues, integration outages, queue backlogs). The in-app
            alerts banner is unaffected.
          </p>
        </div>
        <Switch
          checked={prefs?.alertDigestEmail ?? true}
          disabled={loading || savingAlert}
          onCheckedChange={onAlertDigestChange}
          data-testid="switch-alert-digest-email"
        />
      </div>
    </div>
  );
}

// Task #1445 — admin-facing toggle for how the held Undo countdown
// renders its paused state. Lives in Settings → Display under an
// "Accessibility" subheading so it sits with the other personal
// rendering preferences (date/time/currency). Stored client-side via
// localStorage; the SR announcement is identical across choices so
// switching styles never changes what assistive tech hears.
function UndoPauseStylePreference() {
  const style = useUndoPauseStyle();
  const options: { id: UndoPauseStyle; label: string; description: string }[] = [
    {
      id: "text",
      label: "Text pip (default)",
      description: 'Shows "· paused" next to the dimmed countdown.',
    },
    {
      id: "glyph",
      label: "Pause glyph",
      description: "Shows a single ⏸ glyph instead of the inline word.",
    },
    {
      id: "dim-only",
      label: "Dim only",
      description: "No inline pip — only the countdown dims while held.",
    },
  ];
  return (
    <div className="space-y-3" data-testid="field-undo-pause-style">
      <div>
        <Label htmlFor="undo-pause-style-select" className="font-medium">
          Undo toast pause indicator
        </Label>
        <p className="text-sm text-muted-foreground mb-2">
          Choose what the Undo countdown shows while you're hovering or
          focused on the toast. Screen-reader announcements are the same
          for all three.
        </p>
        <Select
          value={style}
          onValueChange={(v) => setUndoPauseStyle(v as UndoPauseStyle)}
        >
          <SelectTrigger
            id="undo-pause-style-select"
            className="max-w-sm"
            data-testid="select-undo-pause-style"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((o) => (
              <SelectItem
                key={o.id}
                value={o.id}
                data-testid={`option-undo-pause-style-${o.id}`}
              >
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p
          className="text-xs text-muted-foreground mt-1.5"
          data-testid="hint-undo-pause-style"
        >
          {options.find((o) => o.id === style)?.description}
        </p>
      </div>
    </div>
  );
}

export default function Settings() {
  const { data: settings, isLoading } = useGetSettings();
  const updateSettings = useUpdateSettings();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { hasRole: settingsHasRole } = useAuth();
  // Per Task #943: only Org Admin / Super Admin may see (or open) the
  // Modules toggle tab. The page itself also renders a Restricted card
  // for deep-link safety, but the trigger is hidden so non-admins never
  // see the option in the Settings tab strip.
  const canManageModules = settingsHasRole("org_admin", "super_admin");

  const [form, setForm] = useState<Record<string, unknown>>({});

  const handleSave = (updates: Record<string, unknown>) => {
    updateSettings.mutate(
      { data: updates as any },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getGetSettingsQueryKey() });
          setForm({});
          toast({ title: "Settings saved", description: "Your changes have been applied." });
        },
        onError: () => {
          toast({ title: "Error", description: "Failed to save settings.", variant: "destructive" });
        },
      }
    );
  };

  if (isLoading) {
    return (
      <div className="p-8 space-y-4">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        <div className="h-64 bg-muted animate-pulse rounded-lg" />
      </div>
    );
  }

  return (
    <div className="p-8 max-w-5xl" data-testid="settings-page">
      <div className="mb-8">
        <h1 className="text-2xl font-bold tracking-tight" data-testid="text-settings-title">Settings</h1>
        <p className="text-muted-foreground">Configure your hospital management system and individual modules.</p>
      </div>

      <Tabs defaultValue="organization" className="space-y-6">
        <TabsList className="flex flex-wrap h-auto gap-1 bg-muted p-1" data-testid="settings-tabs">
          <TabsTrigger value="organization" className="text-xs" data-testid="tab-organization">
            <Globe className="h-3.5 w-3.5 mr-1.5" />
            Organization
          </TabsTrigger>
          <TabsTrigger value="entities" className="text-xs" data-testid="tab-entities">
            <Building2 className="h-3.5 w-3.5 mr-1.5" />
            Entities
          </TabsTrigger>
          <TabsTrigger value="hospital" className="text-xs" data-testid="tab-hospital">
            <Building2 className="h-3.5 w-3.5 mr-1.5" />
            Hospital
          </TabsTrigger>
          <TabsTrigger value="schedule" className="text-xs" data-testid="tab-schedule">
            <Clock className="h-3.5 w-3.5 mr-1.5" />
            Schedule
          </TabsTrigger>
          <TabsTrigger value="notifications" className="text-xs" data-testid="tab-notifications">
            <Bell className="h-3.5 w-3.5 mr-1.5" />
            Notifications
          </TabsTrigger>
          <TabsTrigger value="display" className="text-xs" data-testid="tab-display">
            <Palette className="h-3.5 w-3.5 mr-1.5" />
            Display
          </TabsTrigger>
          <TabsTrigger value="appearance" className="text-xs" data-testid="tab-appearance">
            <Palette className="h-3.5 w-3.5 mr-1.5" />
            Appearance
          </TabsTrigger>
          <TabsTrigger value="security" className="text-xs" data-testid="tab-security">
            <ShieldCheck className="h-3.5 w-3.5 mr-1.5" />
            Security
          </TabsTrigger>
          <TabsTrigger value="patients" className="text-xs" data-testid="tab-patients">
            <Users className="h-3.5 w-3.5 mr-1.5" />
            Patients
          </TabsTrigger>
          <TabsTrigger value="opd" className="text-xs" data-testid="tab-opd">
            <Stethoscope className="h-3.5 w-3.5 mr-1.5" />
            OPD
          </TabsTrigger>
          <TabsTrigger value="ipd" className="text-xs" data-testid="tab-ipd">
            <Bed className="h-3.5 w-3.5 mr-1.5" />
            IPD
          </TabsTrigger>
          <TabsTrigger value="ot" className="text-xs" data-testid="tab-ot">
            <Scissors className="h-3.5 w-3.5 mr-1.5" />
            OT
          </TabsTrigger>
          <TabsTrigger value="pathology" className="text-xs" data-testid="tab-pathology">
            <Microscope className="h-3.5 w-3.5 mr-1.5" />
            Pathology
          </TabsTrigger>
          <TabsTrigger value="radiology" className="text-xs" data-testid="tab-radiology">
            <ScanLine className="h-3.5 w-3.5 mr-1.5" />
            Radiology
          </TabsTrigger>
          <TabsTrigger value="appointments" className="text-xs" data-testid="tab-appointments">
            <Calendar className="h-3.5 w-3.5 mr-1.5" />
            Appointments
          </TabsTrigger>
          <TabsTrigger value="billing" className="text-xs" data-testid="tab-billing">
            <CreditCard className="h-3.5 w-3.5 mr-1.5" />
            Billing
          </TabsTrigger>
          <TabsTrigger value="procedure-master" className="text-xs" data-testid="tab-procedure-master">
            <ClipboardList className="h-3.5 w-3.5 mr-1.5" />
            Procedure Masters
          </TabsTrigger>
          {canManageModules && (
            <TabsTrigger value="modules" className="text-xs" data-testid="tab-modules">
              <Power className="h-3.5 w-3.5 mr-1.5" />
              Modules
            </TabsTrigger>
          )}
          {canManageModules && (
            <TabsTrigger value="ai-models" className="text-xs" data-testid="tab-ai-models">
              <Sparkles className="h-3.5 w-3.5 mr-1.5" />
              AI Models
            </TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="organization">
          <Card>
            <CardHeader>
              <CardTitle>Organization Geography</CardTitle>
              <CardDescription>Manage the enterprise hierarchy: Continents, Countries, States, Cities, and Branches for your multi-branch hospital network.</CardDescription>
            </CardHeader>
            <CardContent>
              <SettingsOrganization />
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="entities">
          <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading…</div>}>
            <SettingsEntities />
          </Suspense>
        </TabsContent>

        <TabsContent value="hospital">
          <Card>
            <CardHeader>
              <CardTitle>Hospital Information</CardTitle>
              <CardDescription>Basic details about your hospital.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="hospitalName">Hospital Name</Label>
                  <Input
                    id="hospitalName"
                    data-testid="input-hospital-name"
                    defaultValue={settings?.hospitalName || ""}
                    onChange={(e) => setForm({ ...form, hospitalName: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="phone">Phone</Label>
                  <Input
                    id="phone"
                    data-testid="input-hospital-phone"
                    defaultValue={settings?.phone || ""}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    data-testid="input-hospital-email"
                    defaultValue={settings?.email || ""}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="website">Website</Label>
                  <Input
                    id="website"
                    data-testid="input-hospital-website"
                    defaultValue={settings?.website || ""}
                    onChange={(e) => setForm({ ...form, website: e.target.value })}
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="address">Address</Label>
                <Textarea
                  id="address"
                  data-testid="input-hospital-address"
                  defaultValue={settings?.address || ""}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
              </div>
              <Button
                data-testid="button-save-hospital"
                onClick={() => handleSave(form)}
                disabled={updateSettings.isPending}
              >
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="schedule">
          <Card>
            <CardHeader>
              <CardTitle>Working Hours</CardTitle>
              <CardDescription>Configure hospital working schedule.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="workingHoursStart">Working Hours Start</Label>
                  <Input
                    id="workingHoursStart"
                    type="time"
                    data-testid="input-working-start"
                    defaultValue={settings?.workingHoursStart || "08:00"}
                    onChange={(e) => setForm({ ...form, workingHoursStart: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="workingHoursEnd">Working Hours End</Label>
                  <Input
                    id="workingHoursEnd"
                    type="time"
                    data-testid="input-working-end"
                    defaultValue={settings?.workingHoursEnd || "18:00"}
                    onChange={(e) => setForm({ ...form, workingHoursEnd: e.target.value })}
                  />
                </div>
              </div>
              <Button
                data-testid="button-save-schedule"
                onClick={() => handleSave(form)}
                disabled={updateSettings.isPending}
              >
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="notifications">
          <Card>
            <CardHeader>
              <CardTitle>Notification Preferences</CardTitle>
              <CardDescription>Manage how notifications are sent.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between" data-testid="toggle-email-notifications">
                <div>
                  <p className="font-medium">Email Notifications</p>
                  <p className="text-sm text-muted-foreground">Receive email alerts for appointments and reports.</p>
                </div>
                <Switch
                  defaultChecked={settings?.enableEmailNotifications}
                  onCheckedChange={(checked) =>
                    handleSave({ enableEmailNotifications: checked })
                  }
                />
              </div>
              <div className="flex items-center justify-between" data-testid="toggle-sms-notifications">
                <div>
                  <p className="font-medium">SMS Notifications</p>
                  <p className="text-sm text-muted-foreground">Send SMS reminders to patients.</p>
                </div>
                <Switch
                  defaultChecked={settings?.enableSmsNotifications}
                  onCheckedChange={(checked) =>
                    handleSave({ enableSmsNotifications: checked })
                  }
                />
              </div>

              <div className="pt-4 border-t">
                <p className="text-sm font-medium mb-3">My Notifications</p>
                <MyNotificationPreferences />
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="display">
          <Card>
            <CardHeader>
              <CardTitle>Display Preferences</CardTitle>
              <CardDescription>Customize date, time, and regional settings.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Date Format</Label>
                  <Select
                    defaultValue={settings?.dateFormat || "MM/DD/YYYY"}
                    onValueChange={(val) => handleSave({ dateFormat: val })}
                  >
                    <SelectTrigger data-testid="select-date-format">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="MM/DD/YYYY">MM/DD/YYYY</SelectItem>
                      <SelectItem value="DD/MM/YYYY">DD/MM/YYYY</SelectItem>
                      <SelectItem value="YYYY-MM-DD">YYYY-MM-DD</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Time Format</Label>
                  <Select
                    defaultValue={settings?.timeFormat || "12h"}
                    onValueChange={(val) => handleSave({ timeFormat: val })}
                  >
                    <SelectTrigger data-testid="select-time-format">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="12h">12-hour</SelectItem>
                      <SelectItem value="24h">24-hour</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Currency</Label>
                  <Select
                    defaultValue={settings?.currency || "USD"}
                    onValueChange={(val) => handleSave({ currency: val })}
                  >
                    <SelectTrigger data-testid="select-currency">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="USD">USD ($)</SelectItem>
                      <SelectItem value="EUR">EUR</SelectItem>
                      <SelectItem value="GBP">GBP</SelectItem>
                      <SelectItem value="INR">INR</SelectItem>
                      <SelectItem value="JPY">JPY</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Timezone</Label>
                  <Select
                    defaultValue={settings?.timezone || "UTC"}
                    onValueChange={(val) => handleSave({ timezone: val })}
                  >
                    <SelectTrigger data-testid="select-timezone">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="UTC">UTC</SelectItem>
                      <SelectItem value="America/New_York">Eastern (US)</SelectItem>
                      <SelectItem value="America/Chicago">Central (US)</SelectItem>
                      <SelectItem value="America/Los_Angeles">Pacific (US)</SelectItem>
                      <SelectItem value="Europe/London">London</SelectItem>
                      <SelectItem value="Asia/Kolkata">India (IST)</SelectItem>
                      <SelectItem value="Asia/Tokyo">Tokyo</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="primaryColor">Primary Color</Label>
                  <div className="flex gap-2 items-center">
                    <Input
                      id="primaryColor"
                      type="color"
                      className="h-10 w-16 p-1"
                      data-testid="input-primary-color"
                      defaultValue={settings?.primaryColor || "#7CB9E8"}
                      onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    />
                    <Input
                      defaultValue={settings?.primaryColor || "#7CB9E8"}
                      className="flex-1"
                      onChange={(e) => setForm({ ...form, primaryColor: e.target.value })}
                    />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="accentColor">Accent Color</Label>
                  <div className="flex gap-2 items-center">
                    <Input
                      id="accentColor"
                      type="color"
                      className="h-10 w-16 p-1"
                      data-testid="input-accent-color"
                      defaultValue={settings?.accentColor || "#F9A8D4"}
                      onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
                    />
                    <Input
                      defaultValue={settings?.accentColor || "#F9A8D4"}
                      className="flex-1"
                      onChange={(e) => setForm({ ...form, accentColor: e.target.value })}
                    />
                  </div>
                </div>
              </div>
              <Button
                data-testid="button-save-display"
                onClick={() => handleSave(form)}
                disabled={updateSettings.isPending}
              >
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>

              <div className="pt-4 border-t">
                <p className="text-sm font-medium mb-1">Accessibility</p>
                <p className="text-xs text-muted-foreground mb-3">
                  Personal preferences for how interface affordances are rendered. Saved on this device.
                </p>
                <UndoPauseStylePreference />
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="security">
          <Suspense fallback={<div className="h-64 bg-muted animate-pulse rounded-lg" />}>
            <SettingsMfa />
          </Suspense>
        </TabsContent>

        <TabsContent value="appearance">
          <Suspense fallback={<div className="h-64 bg-muted animate-pulse rounded-lg" />}>
            <SettingsAppearance />
          </Suspense>
        </TabsContent>

        <TabsContent value="patients">
          <Card>
            <CardHeader>
              <CardTitle>Patient Module</CardTitle>
              <CardDescription>Configure patient registration and record defaults.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>MRN Prefix</Label>
                  <Input
                    defaultValue={settings?.patientMrnPrefix || "MRN"}
                    onChange={(e) => setForm({ ...form, patientMrnPrefix: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Prefix for Medical Record Numbers (e.g., MRN-00001)</p>
                </div>
                <div className="space-y-2">
                  <Label>Default Blood Group</Label>
                  <Select
                    defaultValue={settings?.patientDefaultBloodGroup || ""}
                    onValueChange={(val) => setForm({ ...form, patientDefaultBloodGroup: val === "none" ? null : val })}
                  >
                    <SelectTrigger><SelectValue placeholder="None" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">None</SelectItem>
                      <SelectItem value="A+">A+</SelectItem>
                      <SelectItem value="A-">A-</SelectItem>
                      <SelectItem value="B+">B+</SelectItem>
                      <SelectItem value="B-">B-</SelectItem>
                      <SelectItem value="O+">O+</SelectItem>
                      <SelectItem value="O-">O-</SelectItem>
                      <SelectItem value="AB+">AB+</SelectItem>
                      <SelectItem value="AB-">AB-</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-4 pt-2">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium">Auto-generate MRN</p>
                    <p className="text-sm text-muted-foreground">Automatically assign Medical Record Numbers to new patients.</p>
                  </div>
                  <Switch
                    defaultChecked={settings?.patientAutoGenerateMrn ?? true}
                    onCheckedChange={(checked) => handleSave({ patientAutoGenerateMrn: checked })}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium">Require Government ID</p>
                    <p className="text-sm text-muted-foreground">Make Aadhaar or ABHA ID mandatory during patient registration.</p>
                  </div>
                  <Switch
                    defaultChecked={settings?.patientRequireGovId ?? false}
                    onCheckedChange={(checked) => handleSave({ patientRequireGovId: checked })}
                  />
                </div>
              </div>
              <Button onClick={() => handleSave(form)} disabled={updateSettings.isPending}>
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="opd">
          <Card>
            <CardHeader>
              <CardTitle>OPD Module</CardTitle>
              <CardDescription>Configure Outpatient Department settings.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Token Prefix</Label>
                  <Input
                    defaultValue={settings?.opdTokenPrefix || "OPD"}
                    onChange={(e) => setForm({ ...form, opdTokenPrefix: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Prefix for OPD tokens (e.g., OPD-001)</p>
                </div>
                <div className="space-y-2">
                  <Label>Max Tokens Per Day</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.opdMaxTokensPerDay || 100}
                    onChange={(e) => setForm({ ...form, opdMaxTokensPerDay: parseInt(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">Maximum number of OPD tokens issued per day.</p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Default Consultation Fee</Label>
                  <Input
                    type="number"
                    step="0.01"
                    defaultValue={settings?.opdDefaultConsultationFee || "500.00"}
                    onChange={(e) => setForm({ ...form, opdDefaultConsultationFee: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Follow-up Period (days)</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.opdFollowUpDays || 7}
                    onChange={(e) => setForm({ ...form, opdFollowUpDays: parseInt(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">Days within which a revisit counts as a follow-up.</p>
                </div>
              </div>
              <div className="flex items-center justify-between pt-2">
                <div>
                  <p className="font-medium">Auto-assign Doctor</p>
                  <p className="text-sm text-muted-foreground">Automatically assign the next available doctor to OPD patients.</p>
                </div>
                <Switch
                  defaultChecked={settings?.opdAutoAssignDoctor ?? false}
                  onCheckedChange={(checked) => handleSave({ opdAutoAssignDoctor: checked })}
                />
              </div>
              <Button onClick={() => handleSave(form)} disabled={updateSettings.isPending}>
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="ipd">
          <Card>
            <CardHeader>
              <CardTitle>IPD Module</CardTitle>
              <CardDescription>Configure Inpatient Department settings.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Bed Number Prefix</Label>
                  <Input
                    defaultValue={settings?.ipdBedNumberPrefix || "BED"}
                    onChange={(e) => setForm({ ...form, ipdBedNumberPrefix: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Prefix for bed numbering system.</p>
                </div>
                <div className="space-y-2">
                  <Label>Default Daily Rate</Label>
                  <Input
                    type="number"
                    step="0.01"
                    defaultValue={settings?.ipdDefaultDailyRate || "2000.00"}
                    onChange={(e) => setForm({ ...form, ipdDefaultDailyRate: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Default daily bed charge for IPD admissions.</p>
                </div>
              </div>
              <div className="space-y-2">
                <Label>Max Stay Alert (days)</Label>
                <Input
                  type="number"
                  className="max-w-xs"
                  defaultValue={settings?.ipdMaxStayAlertDays || 30}
                  onChange={(e) => setForm({ ...form, ipdMaxStayAlertDays: parseInt(e.target.value) })}
                />
                <p className="text-xs text-muted-foreground">Alert when a patient exceeds this number of stay days.</p>
              </div>
              <div className="flex items-center justify-between pt-2">
                <div>
                  <p className="font-medium">Require Discharge Summary</p>
                  <p className="text-sm text-muted-foreground">Mandate a discharge summary before releasing patients.</p>
                </div>
                <Switch
                  defaultChecked={settings?.ipdDischargeSummaryRequired ?? true}
                  onCheckedChange={(checked) => handleSave({ ipdDischargeSummaryRequired: checked })}
                />
              </div>
              <Button onClick={() => handleSave(form)} disabled={updateSettings.isPending}>
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="ot">
          <Card>
            <CardHeader>
              <CardTitle>Operation Theater Module</CardTitle>
              <CardDescription>Configure OT scheduling and procedural requirements.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Default Surgery Duration (minutes)</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.otDefaultSurgeryDuration || 60}
                    onChange={(e) => setForm({ ...form, otDefaultSurgeryDuration: parseInt(e.target.value) })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Post-op Review Period (hours)</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.otPostOpReviewHours || 24}
                    onChange={(e) => setForm({ ...form, otPostOpReviewHours: parseInt(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">Hours after surgery to schedule a post-op review.</p>
                </div>
              </div>
              <div className="space-y-4 pt-2">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium">Require Pre-op Checklist</p>
                    <p className="text-sm text-muted-foreground">Mandate pre-operative checklist completion before surgery.</p>
                  </div>
                  <Switch
                    defaultChecked={settings?.otPreOpChecklistRequired ?? true}
                    onCheckedChange={(checked) => handleSave({ otPreOpChecklistRequired: checked })}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-medium">Require Consent Form</p>
                    <p className="text-sm text-muted-foreground">Require signed patient consent before scheduling surgery.</p>
                  </div>
                  <Switch
                    defaultChecked={settings?.otConsentFormRequired ?? true}
                    onCheckedChange={(checked) => handleSave({ otConsentFormRequired: checked })}
                  />
                </div>
              </div>
              <Button onClick={() => handleSave(form)} disabled={updateSettings.isPending}>
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="pathology">
          <Card>
            <CardHeader>
              <CardTitle>Pathology Module</CardTitle>
              <CardDescription>Configure pathology test and reporting settings.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Report Number Prefix</Label>
                  <Input
                    defaultValue={settings?.pathReportPrefix || "PATH"}
                    onChange={(e) => setForm({ ...form, pathReportPrefix: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Prefix for pathology report numbers (e.g., PATH-00001)</p>
                </div>
                <div className="space-y-2">
                  <Label>Default Turnaround Time (hours)</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.pathDefaultTatHours || 24}
                    onChange={(e) => setForm({ ...form, pathDefaultTatHours: parseInt(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">Expected time to complete a pathology report.</p>
                </div>
              </div>
              <div className="space-y-2">
                <Label>Sample Collection Instructions</Label>
                <Textarea
                  defaultValue={settings?.pathSampleInstructions || ""}
                  onChange={(e) => setForm({ ...form, pathSampleInstructions: e.target.value })}
                  placeholder="Default instructions for sample collection..."
                  rows={3}
                />
              </div>
              <div className="flex items-center justify-between pt-2">
                <div>
                  <p className="font-medium">Auto-notify Results</p>
                  <p className="text-sm text-muted-foreground">Automatically notify doctors when pathology results are ready.</p>
                </div>
                <Switch
                  defaultChecked={settings?.pathAutoNotifyResults ?? true}
                  onCheckedChange={(checked) => handleSave({ pathAutoNotifyResults: checked })}
                />
              </div>
              <Button onClick={() => handleSave(form)} disabled={updateSettings.isPending}>
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="radiology">
          <Card>
            <CardHeader>
              <CardTitle>Radiology Module</CardTitle>
              <CardDescription>Configure radiology imaging and reporting settings.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Report Number Prefix</Label>
                  <Input
                    defaultValue={settings?.radReportPrefix || "RAD"}
                    onChange={(e) => setForm({ ...form, radReportPrefix: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Prefix for radiology report numbers (e.g., RAD-00001)</p>
                </div>
                <div className="space-y-2">
                  <Label>Default Turnaround Time (hours)</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.radDefaultTatHours || 48}
                    onChange={(e) => setForm({ ...form, radDefaultTatHours: parseInt(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">Expected time to complete a radiology report.</p>
                </div>
              </div>
              <div className="flex items-center justify-between pt-2">
                <div>
                  <p className="font-medium">Auto-notify Results</p>
                  <p className="text-sm text-muted-foreground">Automatically notify doctors when radiology results are ready.</p>
                </div>
                <Switch
                  defaultChecked={settings?.radAutoNotifyResults ?? true}
                  onCheckedChange={(checked) => handleSave({ radAutoNotifyResults: checked })}
                />
              </div>
              <Button onClick={() => handleSave(form)} disabled={updateSettings.isPending}>
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="appointments">
          <Card>
            <CardHeader>
              <CardTitle>Appointments Module</CardTitle>
              <CardDescription>Configure appointment scheduling behavior.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Default Appointment Duration (min)</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.appointmentDuration || 30}
                    onChange={(e) => setForm({ ...form, appointmentDuration: parseInt(e.target.value) })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Slot Duration (min)</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.apptSlotDuration || 15}
                    onChange={(e) => setForm({ ...form, apptSlotDuration: parseInt(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">Length of each time slot in the appointment calendar.</p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Max Appointments Per Doctor/Day</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.apptMaxPerDoctorPerDay || 20}
                    onChange={(e) => setForm({ ...form, apptMaxPerDoctorPerDay: parseInt(e.target.value) })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Reminder Lead Time (hours)</Label>
                  <Input
                    type="number"
                    defaultValue={settings?.apptReminderHours || 24}
                    onChange={(e) => setForm({ ...form, apptReminderHours: parseInt(e.target.value) })}
                  />
                  <p className="text-xs text-muted-foreground">Hours before the appointment to send reminders.</p>
                </div>
              </div>
              <div className="flex items-center justify-between pt-2">
                <div>
                  <p className="font-medium">Allow Walk-ins</p>
                  <p className="text-sm text-muted-foreground">Allow walk-in appointments without prior booking.</p>
                </div>
                <Switch
                  defaultChecked={settings?.apptAllowWalkIns ?? true}
                  onCheckedChange={(checked) => handleSave({ apptAllowWalkIns: checked })}
                />
              </div>
              <Button onClick={() => handleSave(form)} disabled={updateSettings.isPending}>
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="billing">
          <Card>
            <CardHeader>
              <CardTitle>Billing Module</CardTitle>
              <CardDescription>Configure invoicing, taxes, and payment methods.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>Invoice Prefix</Label>
                  <Input
                    defaultValue={settings?.billingInvoicePrefix || "BILL"}
                    onChange={(e) => setForm({ ...form, billingInvoicePrefix: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Prefix for invoice numbers (e.g., BILL-00001)</p>
                </div>
                <div className="space-y-2">
                  <Label>Tax Rate (%)</Label>
                  <Input
                    type="number"
                    step="0.01"
                    defaultValue={settings?.billingTaxRate || "18.00"}
                    onChange={(e) => setForm({ ...form, billingTaxRate: e.target.value })}
                  />
                  <p className="text-xs text-muted-foreground">Default GST/tax rate applied to invoices.</p>
                </div>
              </div>
              <div className="pt-2">
                <p className="font-medium mb-3">Accepted Payment Methods</p>
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-sm">Cash</p>
                    <Switch
                      defaultChecked={settings?.billingEnableCash ?? true}
                      onCheckedChange={(checked) => handleSave({ billingEnableCash: checked })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <p className="text-sm">Card (Debit/Credit)</p>
                    <Switch
                      defaultChecked={settings?.billingEnableCard ?? true}
                      onCheckedChange={(checked) => handleSave({ billingEnableCard: checked })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <p className="text-sm">UPI</p>
                    <Switch
                      defaultChecked={settings?.billingEnableUpi ?? true}
                      onCheckedChange={(checked) => handleSave({ billingEnableUpi: checked })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <p className="text-sm">Insurance</p>
                    <Switch
                      defaultChecked={settings?.billingEnableInsurance ?? true}
                      onCheckedChange={(checked) => handleSave({ billingEnableInsurance: checked })}
                    />
                  </div>
                </div>
              </div>
              <Button onClick={() => handleSave(form)} disabled={updateSettings.isPending}>
                {updateSettings.isPending ? "Saving..." : "Save Changes"}
              </Button>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="procedure-master">
          <Card>
            <CardHeader>
              <CardTitle>Procedure Masters</CardTitle>
              <CardDescription>Manage the master catalog of medical and surgical procedures across all departments. These are used to auto-populate procedure details and costs during OPD and IPD ordering.</CardDescription>
            </CardHeader>
            <CardContent>
              <Suspense fallback={<div className="text-sm text-gray-500 py-4">Loading...</div>}>
                <SettingsProcedureMaster />
              </Suspense>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="modules">
          <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading…</div>}>
            <SettingsModuleToggles />
          </Suspense>
        </TabsContent>

        <TabsContent value="ai-models">
          <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading…</div>}>
            <SettingsAiModels />
          </Suspense>
        </TabsContent>

      </Tabs>
    </div>
  );
}
