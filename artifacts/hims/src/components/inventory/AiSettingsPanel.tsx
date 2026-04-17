import { authFetch } from "@/lib/authFetch";
import { useState, useEffect, useCallback } from "react";
import {
  Brain,
  Power,
  PowerOff,
  Settings2,
  Building2,
  GitBranch,
  TrendingUp,
  Shield,
  FileCheck,
  Star,
  Search,
  Newspaper,
  Pill,
  AlertTriangle,
  Loader2,
  Check,
  ChevronDown,
  ChevronRight,
  Activity,
  Sparkles,
} from "lucide-react";

const API = (import.meta as any).env.VITE_API_URL || "/api";

function authHeaders(json = false) {
  const t = localStorage.getItem("hims_access_token") || "";
  const h: Record<string, string> = { Authorization: `Bearer ${t}` };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

const ZONE_META: Record<string, { label: string; description: string; icon: any }> = {
  demand_forecast: {
    label: "Demand Forecast Explainer",
    description: "AI explains consumption predictions and recommends reorder actions",
    icon: TrendingUp,
  },
  anomaly_detection: {
    label: "Anomaly Detection",
    description: "Detect price spikes, split POs, vendor favoritism, and procurement fraud",
    icon: Shield,
  },
  indent_validation: {
    label: "Smart Indent Validation",
    description: "Validate indent quantities against historical usage and stock levels",
    icon: FileCheck,
  },
  vendor_scoring: {
    label: "Vendor AI Scoring",
    description: "Generate composite scores and risk assessments for vendors",
    icon: Star,
  },
  nl_query: {
    label: "Natural Language Query",
    description: "Ask inventory questions in plain language and get SQL-backed answers",
    icon: Search,
  },
  daily_narrative: {
    label: "Daily Narrative Briefing",
    description: "AI-generated morning briefing on inventory health and alerts",
    icon: Newspaper,
  },
  drug_interaction: {
    label: "Drug Interaction Check",
    description: "Check for clinically significant drug interactions in indent items",
    icon: Pill,
  },
  expiry_risk: {
    label: "Expiry Risk Analysis",
    description: "Analyze batch expiry dates and recommend disposal or transfer actions",
    icon: AlertTriangle,
  },
};

const ZONES = Object.keys(ZONE_META);

interface SettingsData {
  scope: string;
  scope_id: number;
  master_enabled: boolean;
  [key: string]: any;
}

interface BranchRow {
  id: number;
  name: string;
  code: string;
  is_active: boolean;
  master_enabled: boolean | null;
  [key: string]: any;
}

export default function AiSettingsPanel() {
  const [orgSettings, setOrgSettings] = useState<SettingsData | null>(null);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [expandedBranch, setExpandedBranch] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"org" | "branches">("org");

  const fetchOrgSettings = useCallback(async () => {
    try {
      const res = await authFetch(`${API}/inventory/ai/settings?scope=org&scopeId=1`, { headers: authHeaders() });
      if (res.ok) setOrgSettings(await res.json());
    } catch {}
  }, []);

  const fetchBranches = useCallback(async () => {
    try {
      const res = await authFetch(`${API}/inventory/ai/settings/all-branches`, { headers: authHeaders() });
      if (res.ok) setBranches(await res.json());
    } catch {}
  }, []);

  useEffect(() => {
    Promise.all([fetchOrgSettings(), fetchBranches()]).then(() => setLoading(false));
  }, [fetchOrgSettings, fetchBranches]);

  const saveSettings = async (scope: "org" | "branch", scopeId: number, updates: Record<string, any>) => {
    setSaving(true);
    try {
      const res = await authFetch(`${API}/inventory/ai/settings`, {
        method: "PUT",
        headers: authHeaders(true),
        body: JSON.stringify({ scope, scopeId, ...updates }),
      });
      if (res.ok) {
        setSaved(true);
        setTimeout(() => setSaved(false), 2000);
        if (scope === "org") await fetchOrgSettings();
        await fetchBranches();
      }
    } catch {} finally {
      setSaving(false);
    }
  };

  const toggleOrgMaster = () => {
    if (!orgSettings) return;
    saveSettings("org", 1, { master_enabled: !orgSettings.master_enabled });
  };

  const toggleOrgZone = (zone: string) => {
    if (!orgSettings) return;
    saveSettings("org", 1, { [zone]: !orgSettings[zone] });
  };

  const toggleBranchMaster = (branchId: number, current: boolean | null) => {
    saveSettings("branch", branchId, { master_enabled: !(current ?? true) });
  };

  const toggleBranchZone = (branchId: number, zone: string, current: boolean | null) => {
    saveSettings("branch", branchId, { [zone]: !(current ?? true) });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const masterOn = orgSettings?.master_enabled || false;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-violet-500 to-indigo-600 flex items-center justify-center">
            <Brain className="h-5 w-5 text-white" />
          </div>
          <div>
            <h3 className="font-semibold text-lg">Inventory AI Engine</h3>
            <p className="text-xs text-muted-foreground">
              Manage AI-powered features across the organization and branches
            </p>
          </div>
        </div>
        {saved && (
          <div className="flex items-center gap-1 text-green-600 text-xs font-medium">
            <Check className="h-3.5 w-3.5" />
            Saved
          </div>
        )}
      </div>

      <div
        className={`rounded-xl border-2 p-5 transition-colors ${
          masterOn ? "border-green-200 bg-green-50/50" : "border-gray-200 bg-gray-50"
        }`}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {masterOn ? (
              <Power className="h-5 w-5 text-green-600" />
            ) : (
              <PowerOff className="h-5 w-5 text-gray-400" />
            )}
            <div>
              <p className="font-semibold text-sm">
                Organization AI Master Switch
              </p>
              <p className="text-xs text-muted-foreground">
                {masterOn
                  ? "AI features are active across the organization"
                  : "All AI features are disabled organization-wide"}
              </p>
            </div>
          </div>
          <button
            onClick={toggleOrgMaster}
            disabled={saving}
            className={`relative inline-flex h-7 w-12 items-center rounded-full transition-colors ${
              masterOn ? "bg-green-500" : "bg-gray-300"
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                masterOn ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
        </div>
      </div>

      {masterOn && (
        <>
          <div className="flex gap-1 border-b">
            <button
              onClick={() => setTab("org")}
              className={`flex items-center gap-1.5 px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
                tab === "org"
                  ? "border-indigo-600 text-indigo-600"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <Building2 className="h-3.5 w-3.5" />
              Organization Zones
            </button>
            <button
              onClick={() => setTab("branches")}
              className={`flex items-center gap-1.5 px-4 py-2 text-xs font-medium border-b-2 transition-colors ${
                tab === "branches"
                  ? "border-indigo-600 text-indigo-600"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              <GitBranch className="h-3.5 w-3.5" />
              Branch Overrides
            </button>
          </div>

          {tab === "org" && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground mb-3">
                Enable or disable specific AI zones for the entire organization.
                Branch-level overrides can further restrict these.
              </p>
              {ZONES.map((zone) => {
                const meta = ZONE_META[zone];
                const Icon = meta.icon;
                const enabled = orgSettings?.[zone] ?? true;
                return (
                  <div
                    key={zone}
                    className={`flex items-center justify-between rounded-lg border p-3 transition-colors ${
                      enabled ? "bg-white" : "bg-gray-50 opacity-60"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={`h-8 w-8 rounded-md flex items-center justify-center ${
                          enabled ? "bg-indigo-50 text-indigo-600" : "bg-gray-100 text-gray-400"
                        }`}
                      >
                        <Icon className="h-4 w-4" />
                      </div>
                      <div>
                        <p className="text-sm font-medium">{meta.label}</p>
                        <p className="text-xs text-muted-foreground">{meta.description}</p>
                      </div>
                    </div>
                    <button
                      onClick={() => toggleOrgZone(zone)}
                      disabled={saving}
                      className={`relative inline-flex h-6 w-10 items-center rounded-full transition-colors ${
                        enabled ? "bg-indigo-500" : "bg-gray-300"
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                          enabled ? "translate-x-5" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {tab === "branches" && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground mb-3">
                Override AI settings per branch. If a branch has no override, it inherits organization settings.
                Disabling AI for a branch will turn off all AI features at that branch regardless of org settings.
              </p>
              {branches.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">No active branches found</p>
              ) : (
                branches.map((branch) => {
                  const branchMasterOn = branch.master_enabled ?? true;
                  const hasOverride = branch.master_enabled !== null;
                  const isExpanded = expandedBranch === branch.id;

                  return (
                    <div key={branch.id} className="rounded-lg border">
                      <div className="flex items-center justify-between p-3">
                        <button
                          onClick={() => setExpandedBranch(isExpanded ? null : branch.id)}
                          className="flex items-center gap-2 text-left flex-1"
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          ) : (
                            <ChevronRight className="h-4 w-4 text-muted-foreground" />
                          )}
                          <div>
                            <p className="text-sm font-medium">{branch.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {branch.code}
                              {!hasOverride && " -- Using org defaults"}
                            </p>
                          </div>
                        </button>
                        <div className="flex items-center gap-3">
                          {hasOverride && (
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                                branchMasterOn
                                  ? "bg-green-100 text-green-700"
                                  : "bg-red-100 text-red-700"
                              }`}
                            >
                              {branchMasterOn ? "AI On" : "AI Off"}
                            </span>
                          )}
                          <button
                            onClick={() => toggleBranchMaster(branch.id, branch.master_enabled)}
                            disabled={saving}
                            className={`relative inline-flex h-6 w-10 items-center rounded-full transition-colors ${
                              branchMasterOn ? "bg-green-500" : "bg-gray-300"
                            }`}
                          >
                            <span
                              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                                branchMasterOn ? "translate-x-5" : "translate-x-1"
                              }`}
                            />
                          </button>
                        </div>
                      </div>

                      {isExpanded && hasOverride && branchMasterOn && (
                        <div className="border-t px-3 pb-3 pt-2 space-y-1.5">
                          {ZONES.map((zone) => {
                            const meta = ZONE_META[zone];
                            const Icon = meta.icon;
                            const zoneEnabled = branch[zone] ?? true;
                            return (
                              <div
                                key={zone}
                                className="flex items-center justify-between py-1.5"
                              >
                                <div className="flex items-center gap-2">
                                  <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                                  <span className="text-xs">{meta.label}</span>
                                </div>
                                <button
                                  onClick={() => toggleBranchZone(branch.id, zone, branch[zone])}
                                  disabled={saving}
                                  className={`relative inline-flex h-5 w-8 items-center rounded-full transition-colors ${
                                    zoneEnabled ? "bg-indigo-500" : "bg-gray-300"
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-sm transition-transform ${
                                      zoneEnabled ? "translate-x-4" : "translate-x-0.5"
                                    }`}
                                  />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </>
      )}

      <div className="rounded-lg border bg-muted/30 p-4">
        <div className="flex items-center gap-2 mb-2">
          <Activity className="h-4 w-4 text-muted-foreground" />
          <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
            How it works
          </h4>
        </div>
        <ul className="space-y-1.5 text-xs text-muted-foreground">
          <li className="flex items-start gap-2">
            <Sparkles className="h-3 w-3 mt-0.5 text-indigo-400 flex-shrink-0" />
            <span>The <strong>Organization Master Switch</strong> is the global kill switch. When off, no AI features run anywhere.</span>
          </li>
          <li className="flex items-start gap-2">
            <Sparkles className="h-3 w-3 mt-0.5 text-indigo-400 flex-shrink-0" />
            <span><strong>Zone toggles</strong> let you enable/disable specific AI capabilities (e.g., turn off Drug Interaction Check but keep Anomaly Detection).</span>
          </li>
          <li className="flex items-start gap-2">
            <Sparkles className="h-3 w-3 mt-0.5 text-indigo-400 flex-shrink-0" />
            <span><strong>Branch overrides</strong> further restrict AI at specific branches. A branch cannot enable AI if the org has it disabled.</span>
          </li>
        </ul>
      </div>
    </div>
  );
}
