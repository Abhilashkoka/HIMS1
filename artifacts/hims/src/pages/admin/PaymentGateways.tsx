import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  CreditCard,
  CheckCircle2,
  AlertTriangle,
  Info,
  ShieldCheck,
  Globe2,
  KeyRound,
  Loader2,
  ExternalLink,
  Building2,
  Network,
  XCircle,
  Wallet,
  Smartphone,
  FlaskConical,
  BookOpen,
} from "lucide-react";
import { AdminSubNav } from "./components/AdminSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

// Shape returned by GET /api/payments/gateways
interface GatewayRow {
  id: number;
  orgId: number;
  branchId: number | null;
  gateway: "razorpay" | "stripe" | "payu" | "phonepe";
  enabled: boolean;
  mode: "test" | "live";
  keyIdMasked: string;
  keyIdPresent: boolean;
  secretRef: string | null;
  secretPresent: boolean;
  webhookSecretRef: string | null;
  webhookSecretPresent: boolean;
  defaultForCurrencies: string[];
  captureMode: "automatic" | "manual";
  lastVerifiedAt: string | null;
  lastVerifiedStatus: "ok" | "failed" | null;
  lastVerifiedError: string | null;
  notes: string | null;
  updatedAt: string | null;
  implemented: boolean;
  sandboxProbe: ProbeStatusDto | null;
}

interface ProbeStatusDto {
  status: "fresh" | "stale" | "missing";
  thresholdDays: number;
  ageDays: number | null;
  lastProbeAt: string | null;
  operatorId: number | null;
  operatorName: string | null;
  capturedAmount: number | null;
  refundedAmount: number | null;
  currency: string | null;
}

interface ListResponse {
  gateways: GatewayRow[];
  supportedNow: string[];
  scope: { branchId: number | null };
  probeThresholdDays: number;
}

interface SummaryRow {
  scope: "org" | "branch";
  branchId: number | null;
  name: string;
  code: string;
  cells: Array<{
    gateway: "razorpay" | "stripe" | "payu" | "phonepe";
    enabled: boolean;
    mode: "test" | "live";
    lastVerifiedStatus: "ok" | "failed" | null;
    lastVerifiedAt: string | null;
    defaultForCurrencies: string[];
    configured: boolean;
  }>;
}

interface SummaryResponse {
  rows: SummaryRow[];
  supportedNow: string[];
}

interface BranchRow {
  id: number;
  name: string;
  code: string;
  isActive?: boolean;
}

const GATEWAY_META: Record<
  GatewayRow["gateway"],
  {
    label: string;
    blurb: string;
    docsUrl: string;
    suggestedSecretRef: string;
    suggestedWebhookSecretRef: string;
    keyIdHint: string;
    suggestedCurrencies: string[];
    icon: typeof CreditCard;
  }
> = {
  razorpay: {
    label: "Razorpay",
    blurb: "Indian cards, UPI, netbanking, wallets, EMI. Best for INR collection.",
    docsUrl: "https://razorpay.com/docs/payments/dashboard/account-settings/api-keys/",
    suggestedSecretRef: "RAZORPAY_KEY_SECRET",
    suggestedWebhookSecretRef: "RAZORPAY_WEBHOOK_SECRET",
    keyIdHint: "rzp_test_… or rzp_live_…",
    suggestedCurrencies: ["INR"],
    icon: CreditCard,
  },
  stripe: {
    label: "Stripe",
    blurb: "International cards, Apple Pay, Google Pay, ACH, SEPA. Best for non-INR currencies.",
    docsUrl: "https://dashboard.stripe.com/apikeys",
    suggestedSecretRef: "STRIPE_SECRET_KEY",
    suggestedWebhookSecretRef: "STRIPE_WEBHOOK_SECRET",
    keyIdHint: "pk_test_… or pk_live_…",
    suggestedCurrencies: ["USD", "EUR", "GBP", "AED"],
    icon: Globe2,
  },
  payu: {
    label: "PayU",
    blurb: "Indian cards, UPI, netbanking, wallets, EMI. INR-only. Alternative to Razorpay.",
    docsUrl: "https://docs.payu.in/docs/getting-the-merchant-key-and-salt",
    suggestedSecretRef: "PAYU_MERCHANT_SALT",
    suggestedWebhookSecretRef: "PAYU_WEBHOOK_SECRET",
    keyIdHint: "PayU Merchant Key (e.g. gtKFFx)",
    suggestedCurrencies: ["INR"],
    icon: Wallet,
  },
  phonepe: {
    label: "PhonePe",
    blurb: "UPI-first checkout for Indian customers. INR only. Salt index lives in PHONEPE_SALT_INDEX.",
    docsUrl: "https://developer.phonepe.com/v1/docs/setup",
    suggestedSecretRef: "PHONEPE_SALT_KEY",
    suggestedWebhookSecretRef: "PHONEPE_WEBHOOK_SECRET",
    keyIdHint: "PhonePe Merchant Id (e.g. PGTESTPAYUAT)",
    suggestedCurrencies: ["INR"],
    icon: Smartphone,
  },
};

/**
 * Suggested env-var names get a per-branch suffix so admins can keep one env
 * var per (gateway × branch). The org-wide row keeps the bare name (no
 * suffix) because it's the global default. We slugify the branch code into
 * uppercase + underscores; e.g. branch code "north-wing" → "NORTH_WING" →
 * `RAZORPAY_KEY_SECRET_NORTH_WING`.
 *
 * The admin can always override the suggestion in the input — this is just a
 * convention to avoid every branch typing into the same global secret by
 * accident.
 */
function suggestSecretRef(base: string, branch: BranchRow | null): string {
  if (!branch) return base;
  const suffix = branch.code.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return `${base}_${suffix}`;
}

export default function PaymentGateways() {
  // `null` = org-wide default; otherwise a branch id. The branch picker drives
  // every read and every write below it — the gateway cards reflect ONLY the
  // selected scope, and Save / Verify carry the same branchId.
  const [selectedBranch, setSelectedBranch] = useState<number | null>(null);

  const branchesQ = useQuery<BranchRow[]>({
    queryKey: ["admin-branches"],
    queryFn: () =>
      authFetch(`${API}/admin/branches`).then((r) => {
        if (!r.ok) throw new Error("Failed to load branches");
        return r.json();
      }),
  });

  const summaryQ = useQuery<SummaryResponse>({
    queryKey: ["payments-gateways-summary"],
    queryFn: () =>
      authFetch(`${API}/payments/gateways/summary`).then((r) => {
        if (!r.ok) throw new Error("Failed to load summary");
        return r.json();
      }),
  });

  const scopeQuery = selectedBranch == null ? "org" : String(selectedBranch);
  const gatewaysQ = useQuery<ListResponse>({
    queryKey: ["payments-gateways", scopeQuery],
    queryFn: () =>
      authFetch(`${API}/payments/gateways?branchId=${scopeQuery}`).then((r) => {
        if (!r.ok) throw new Error("Failed to load");
        return r.json();
      }),
  });

  const branches = branchesQ.data ?? [];
  const selectedBranchRow = useMemo(
    () => (selectedBranch == null ? null : branches.find((b) => b.id === selectedBranch) ?? null),
    [branches, selectedBranch],
  );

  if (gatewaysQ.isLoading) {
    return (
      <div className="container mx-auto p-6 max-w-5xl">
        <div className="h-8 w-64 bg-muted animate-pulse rounded mb-4" />
        <div className="h-32 bg-muted animate-pulse rounded mb-3" />
        <div className="h-48 bg-muted animate-pulse rounded mb-3" />
        <div className="h-48 bg-muted animate-pulse rounded" />
      </div>
    );
  }
  if (gatewaysQ.error) {
    return (
      <div className="container mx-auto p-6 max-w-5xl">
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Failed to load</AlertTitle>
          <AlertDescription>You may not have permission to view this page.</AlertDescription>
        </Alert>
      </div>
    );
  }

  const cards = gatewaysQ.data?.gateways ?? [];

  return (
    <div className="container mx-auto p-6 max-w-5xl space-y-6" data-testid="page-payment-gateways">
      <AdminSubNav />
      <div>
        <h1 className="text-2xl font-semibold flex items-center gap-2">
          <CreditCard className="h-6 w-6" /> Payment Gateways
        </h1>
        <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
          Configure payment providers used to collect bills, IPD advances, and pharmacy payments. Each branch can pick
          its own gateway and its own default currencies — the row at <strong>Org-wide default</strong> is the fallback
          used by branches that haven't set up their own. Secrets live in the Replit Secrets Manager — this page only
          stores the <em>name</em> of each env var, never the value itself.
        </p>
      </div>

      <SummaryTable
        summary={summaryQ.data}
        loading={summaryQ.isLoading}
        onPick={(branchId) => setSelectedBranch(branchId)}
        selectedBranch={selectedBranch}
      />

      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Building2 className="h-4 w-4" /> Configuring
              </CardTitle>
              <CardDescription className="text-xs">
                Pick the branch you're configuring. "Org-wide default" applies to any branch that doesn't have its own
                row.
              </CardDescription>
            </div>
            <div className="min-w-[260px]">
              <Select
                value={scopeQuery}
                onValueChange={(v) => setSelectedBranch(v === "org" ? null : Number(v))}
              >
                <SelectTrigger data-testid="select-branch-scope">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="org">
                    <span className="flex items-center gap-2">
                      <Network className="h-4 w-4" /> Org-wide default (all branches)
                    </span>
                  </SelectItem>
                  {branches.map((b) => (
                    <SelectItem key={b.id} value={String(b.id)}>
                      <span className="flex items-center gap-2">
                        <Building2 className="h-4 w-4" /> {b.name}{" "}
                        <span className="text-xs text-muted-foreground">({b.code})</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
      </Card>

      {cards.map((g) => (
        <GatewayCard
          key={`${g.gateway}-${g.branchId ?? "org"}`}
          row={g}
          branchId={selectedBranch}
          branch={selectedBranchRow}
        />
      ))}
    </div>
  );
}

function SummaryTable({
  summary,
  loading,
  onPick,
  selectedBranch,
}: {
  summary: SummaryResponse | undefined;
  loading: boolean;
  onPick: (branchId: number | null) => void;
  selectedBranch: number | null;
}) {
  if (loading) {
    return <div className="h-32 bg-muted animate-pulse rounded" />;
  }
  if (!summary) return null;
  const gateways = summary.rows[0]?.cells.map((c) => c.gateway) ?? [];

  return (
    <Card data-testid="card-summary">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" /> Coverage by branch
        </CardTitle>
        <CardDescription className="text-xs">
          Click a row to configure that branch. A green check means the gateway is enabled and verified for that
          branch; a red cross means it's disabled or unverified; a dash means no row exists yet.
        </CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase text-muted-foreground border-b">
              <th className="py-2 pr-4">Branch</th>
              {gateways.map((g) => (
                <th key={g} className="py-2 px-2">
                  {GATEWAY_META[g]?.label ?? g}
                </th>
              ))}
              <th className="py-2 px-2">Default currencies</th>
            </tr>
          </thead>
          <tbody>
            {summary.rows.map((row) => {
              const isSelected = (row.branchId ?? null) === selectedBranch;
              const allCurrencies = Array.from(
                new Set(row.cells.filter((c) => c.enabled).flatMap((c) => c.defaultForCurrencies)),
              ).sort();
              return (
                <tr
                  key={row.scope + ":" + (row.branchId ?? "org")}
                  className={`border-b hover-elevate cursor-pointer ${isSelected ? "bg-accent" : ""}`}
                  onClick={() => onPick(row.branchId)}
                  data-testid={`row-summary-${row.branchId ?? "org"}`}
                >
                  <td className="py-2 pr-4">
                    <div className="flex items-center gap-2">
                      {row.scope === "org" ? <Network className="h-4 w-4" /> : <Building2 className="h-4 w-4" />}
                      <div>
                        <div className="font-medium">{row.name}</div>
                        <div className="text-xs text-muted-foreground">{row.code}</div>
                      </div>
                    </div>
                  </td>
                  {row.cells.map((c) => (
                    <td key={c.gateway} className="py-2 px-2">
                      <CellBadge cell={c} />
                    </td>
                  ))}
                  <td className="py-2 px-2 text-xs text-muted-foreground">
                    {allCurrencies.length === 0 ? "—" : allCurrencies.join(", ")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function CellBadge({ cell }: { cell: SummaryRow["cells"][number] }) {
  if (!cell.configured) {
    return <span className="text-muted-foreground text-xs">—</span>;
  }
  if (cell.enabled && cell.lastVerifiedStatus === "ok") {
    return (
      <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 gap-1">
        <CheckCircle2 className="h-3 w-3" /> {cell.mode}
      </Badge>
    );
  }
  if (cell.enabled) {
    return (
      <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 gap-1">
        <AlertTriangle className="h-3 w-3" /> on · unverified
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-muted-foreground gap-1">
      <XCircle className="h-3 w-3" /> off
    </Badge>
  );
}

function GatewayCard({
  row,
  branchId,
  branch,
}: {
  row: GatewayRow;
  branchId: number | null;
  branch: BranchRow | null;
}) {
  const meta = GATEWAY_META[row.gateway];
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // IMPORTANT: we never pre-fill keyIdMasked from the server, even though the
  // server returns a masked display string. If we did, the user could hit
  // Save without changing the field and we'd round-trip the masked value
  // back, corrupting the real stored key id. Empty in this draft means
  // "leave the stored value alone"; the server preserves it on PUT.
  const [draft, setDraft] = useState({
    enabled: row.enabled,
    mode: row.mode,
    keyIdMasked: "",
    secretRef: row.secretRef ?? suggestSecretRef(meta.suggestedSecretRef, branch),
    webhookSecretRef: row.webhookSecretRef ?? suggestSecretRef(meta.suggestedWebhookSecretRef, branch),
    defaultForCurrencies: row.defaultForCurrencies?.length ? row.defaultForCurrencies : meta.suggestedCurrencies,
    captureMode: row.captureMode,
  });
  const [currenciesText, setCurrenciesText] = useState(draft.defaultForCurrencies.join(", "));

  const Icon = meta.icon;

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["payments-gateways"] });
    queryClient.invalidateQueries({ queryKey: ["payments-gateways-summary"] });
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      // Strip keyIdMasked from the payload when the field is empty so the
      // server preserves whatever is already stored. The server treats a
      // missing key as "no change" — see the PUT route in payments.ts.
      const trimmedKey = draft.keyIdMasked.trim();
      const body: Record<string, unknown> = {
        // Always send the branchId we're configuring — the server upserts
        // by (orgId, branchId, gateway). Null means the org-wide row.
        branchId: branchId,
        enabled: draft.enabled,
        mode: draft.mode,
        secretRef: draft.secretRef,
        webhookSecretRef: draft.webhookSecretRef,
        captureMode: draft.captureMode,
        defaultForCurrencies: currenciesText
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
      };
      if (trimmedKey) body.keyIdMasked = trimmedKey;
      const r = await authFetch(`${API}/payments/gateways/${row.gateway}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      const json = await r.json();
      if (!r.ok) throw json;
      return json;
    },
    onSuccess: () => {
      toast({
        title: "Saved",
        description: `${meta.label} settings updated for ${branch ? branch.name : "the org-wide default"}.`,
      });
      invalidateAll();
    },
    onError: (e: any) => {
      toast({
        variant: "destructive",
        title: "Could not save",
        description: e?.error ?? "Unknown error",
      });
    },
  });

  const verifyMutation = useMutation({
    mutationFn: async () => {
      const r = await authFetch(`${API}/payments/gateways/${row.gateway}/verify`, {
        method: "POST",
        body: JSON.stringify({ branchId }),
      });
      const json = await r.json();
      if (!r.ok && r.status !== 422) throw json;
      return json;
    },
    onSuccess: (json: any) => {
      if (json?.ok) {
        toast({ title: "Connected", description: json?.details ?? "Gateway accepted the credentials." });
      } else {
        toast({
          variant: "destructive",
          title: "Verification failed",
          description: json?.error ?? json?.details ?? "Gateway rejected the credentials.",
        });
      }
      invalidateAll();
    },
    onError: (e: any) => {
      toast({ variant: "destructive", title: "Could not verify", description: e?.error ?? "Unknown error" });
    },
  });

  const probeRequired = row.gateway === "payu" || row.gateway === "phonepe";

  const recordProbeMutation = useMutation({
    mutationFn: async () => {
      const r = await authFetch(`${API}/payments/gateways/${row.gateway}/sandbox-probe`, {
        method: "POST",
        body: JSON.stringify({
          branchId,
          // Minimal happy-path amounts in minor units: a captured payment with
          // a partial refund. The runbook script records real probe amounts;
          // this UI affordance records the operator-attested manual probe.
          capturedAmount: 10000,
          refundedAmount: 100,
          notes: "Recorded from admin Payment Gateways page (manual sandbox probe attestation).",
        }),
      });
      const json = await r.json();
      if (!r.ok) throw json;
      return json;
    },
    onSuccess: () => {
      toast({
        title: "Sandbox probe recorded",
        description: `${meta.label} can now be switched to live mode for the next ${row.sandboxProbe?.thresholdDays ?? 30} days.`,
      });
      invalidateAll();
    },
    onError: (e: any) => {
      toast({ variant: "destructive", title: "Could not record probe", description: e?.error ?? "Unknown error" });
    },
  });

  const probeBadge = (() => {
    if (!probeRequired) return null;
    const p = row.sandboxProbe;
    if (!p || p.status === "missing") {
      return (
        <Badge variant="outline" className="bg-slate-50 text-slate-600 border-slate-200" data-testid={`badge-probe-${row.gateway}`}>
          <FlaskConical className="h-3 w-3 mr-1" /> No sandbox probe
        </Badge>
      );
    }
    const when = p.lastProbeAt ? new Date(p.lastProbeAt).toLocaleDateString() : "";
    const who = p.operatorName ? ` by ${p.operatorName}` : "";
    if (p.status === "fresh") {
      return (
        <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200" data-testid={`badge-probe-${row.gateway}`}>
          <FlaskConical className="h-3 w-3 mr-1" /> Probe fresh · {when}{who}
        </Badge>
      );
    }
    return (
      <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200" data-testid={`badge-probe-${row.gateway}`}>
        <AlertTriangle className="h-3 w-3 mr-1" /> Probe stale ({p.ageDays}d) · {when}{who}
      </Badge>
    );
  })();

  const verifiedBadge = (() => {
    if (!row.lastVerifiedAt) return <Badge variant="outline">Never verified</Badge>;
    if (row.lastVerifiedStatus === "ok") {
      return (
        <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200">
          <CheckCircle2 className="h-3 w-3 mr-1" /> Verified {new Date(row.lastVerifiedAt).toLocaleString()}
        </Badge>
      );
    }
    return (
      <Badge variant="destructive">
        <AlertTriangle className="h-3 w-3 mr-1" /> Failed {new Date(row.lastVerifiedAt).toLocaleString()}
      </Badge>
    );
  })();

  const enabledBadge = row.enabled ? (
    <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200">
      <ShieldCheck className="h-3 w-3 mr-1" /> Enabled · {row.mode}
    </Badge>
  ) : (
    <Badge variant="secondary">Disabled</Badge>
  );

  const implementedBadge = row.implemented ? null : (
    <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">
      Adapter coming soon
    </Badge>
  );

  const scopeBadge = branch ? (
    <Badge variant="outline" className="gap-1">
      <Building2 className="h-3 w-3" /> {branch.name}
    </Badge>
  ) : (
    <Badge variant="outline" className="gap-1">
      <Network className="h-3 w-3" /> Org-wide default
    </Badge>
  );

  return (
    <Card data-testid={`card-gateway-${row.gateway}`}>
      <CardHeader>
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-3">
            <div className="rounded-md bg-muted p-2">
              <Icon className="h-5 w-5" />
            </div>
            <div>
              <CardTitle className="flex items-center gap-2">
                {meta.label}
                <a
                  href={meta.docsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-0.5"
                >
                  API keys <ExternalLink className="h-3 w-3" />
                </a>
              </CardTitle>
              <CardDescription className="max-w-2xl">{meta.blurb}</CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {scopeBadge}
            {implementedBadge}
            {enabledBadge}
            {verifiedBadge}
            {probeBadge}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!row.implemented && (
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription className="text-sm">
              The {meta.label} adapter is queued as a follow-up task. You can fill in keys here today, but the gateway
              cannot be enabled until the adapter ships.
            </AlertDescription>
          </Alert>
        )}

        {row.lastVerifiedStatus === "failed" && row.lastVerifiedError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertTitle>Last verify attempt failed</AlertTitle>
            <AlertDescription className="text-sm font-mono">{row.lastVerifiedError}</AlertDescription>
          </Alert>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">Public Key ID</Label>
            <Input
              value={draft.keyIdMasked}
              onChange={(e) => setDraft((d) => ({ ...d, keyIdMasked: e.target.value }))}
              placeholder={row.keyIdPresent ? "Leave blank to keep stored value" : meta.keyIdHint}
              data-testid={`input-keyid-${row.gateway}`}
            />
            {row.keyIdPresent ? (
              <p className="text-xs text-muted-foreground">
                Stored:{" "}
                <code className="px-1 py-0.5 bg-muted rounded font-mono" data-testid={`text-stored-keyid-${row.gateway}`}>
                  {row.keyIdMasked}
                </code>
                . Leave the field blank above to keep this value, or paste a new full key id to replace it.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                Non-secret. Safe to store in the database. The browser SDK uses this to identify your account.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">Mode</Label>
            <Select value={draft.mode} onValueChange={(v) => setDraft((d) => ({ ...d, mode: v as "test" | "live" }))}>
              <SelectTrigger data-testid={`select-mode-${row.gateway}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="test">Test</SelectItem>
                <SelectItem value="live">Live</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Use Test until your real account is approved. Live mode actually charges customers.
            </p>
          </div>

          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">Secret Env Var Name</Label>
            <Input
              value={draft.secretRef}
              onChange={(e) => setDraft((d) => ({ ...d, secretRef: e.target.value.toUpperCase() }))}
              placeholder={suggestSecretRef(meta.suggestedSecretRef, branch)}
              data-testid={`input-secretref-${row.gateway}`}
            />
            <div className="flex items-center gap-2 text-xs">
              <KeyRound className="h-3 w-3" />
              {row.secretPresent ? (
                <span className="text-emerald-700">Set in secrets manager</span>
              ) : (
                <span className="text-amber-700">Not set — add this env var to enable</span>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">Webhook Secret Env Var Name</Label>
            <Input
              value={draft.webhookSecretRef}
              onChange={(e) => setDraft((d) => ({ ...d, webhookSecretRef: e.target.value.toUpperCase() }))}
              placeholder={suggestSecretRef(meta.suggestedWebhookSecretRef, branch)}
              data-testid={`input-webhooksecretref-${row.gateway}`}
            />
            <div className="flex items-center gap-2 text-xs">
              <KeyRound className="h-3 w-3" />
              {row.webhookSecretPresent ? (
                <span className="text-emerald-700">Set in secrets manager</span>
              ) : (
                <span className="text-amber-700">Not set — add this env var to enable</span>
              )}
            </div>
          </div>

          <div className="space-y-2 md:col-span-2">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">Default For Currencies</Label>
            <Input
              value={currenciesText}
              onChange={(e) => setCurrenciesText(e.target.value)}
              placeholder={meta.suggestedCurrencies.join(", ")}
              data-testid={`input-currencies-${row.gateway}`}
            />
            <p className="text-xs text-muted-foreground">
              Comma-separated ISO currency codes. When a bill in one of these currencies needs payment, this gateway
              will be picked automatically <strong>for {branch ? branch.name : "any branch without its own override"}</strong>.
              Within the same scope, no two enabled gateways may claim the same currency.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 pt-2 flex-wrap border-t">
          <div className="flex items-center gap-3">
            <Switch
              checked={draft.enabled}
              onCheckedChange={(v) => setDraft((d) => ({ ...d, enabled: v }))}
              disabled={!row.implemented}
              data-testid={`switch-enabled-${row.gateway}`}
            />
            <Label>{draft.enabled ? "Enabled" : "Disabled"}</Label>
          </div>
          <div className="flex items-center gap-2">
            {probeRequired && (
              <a
                href="https://github.com/your-org/hims/blob/main/docs/runbooks/payments-sandbox-probe.md"
                target="_blank"
                rel="noreferrer"
                className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
                data-testid={`link-runbook-${row.gateway}`}
              >
                <BookOpen className="h-3 w-3" /> Sandbox probe runbook
              </a>
            )}
            {probeRequired && (
              <Button
                variant="outline"
                onClick={() => recordProbeMutation.mutate()}
                disabled={recordProbeMutation.isPending || !row.id}
                data-testid={`button-record-probe-${row.gateway}`}
              >
                {recordProbeMutation.isPending ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <FlaskConical className="h-4 w-4 mr-1" />
                )}
                Record sandbox probe
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => verifyMutation.mutate()}
              disabled={!row.implemented || verifyMutation.isPending || !row.id}
              data-testid={`button-verify-${row.gateway}`}
            >
              {verifyMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Verify keys
            </Button>
            <Button
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending}
              data-testid={`button-save-${row.gateway}`}
            >
              {saveMutation.isPending && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Save
            </Button>
          </div>
        </div>

        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
            How to set the secrets in Replit
          </summary>
          <div className="mt-2 space-y-2 text-muted-foreground">
            <p>
              1. Open the <strong>Secrets</strong> pane in your Replit workspace.
            </p>
            <p>
              2. Add a secret named <code className="px-1 py-0.5 bg-muted rounded">{draft.secretRef || suggestSecretRef(meta.suggestedSecretRef, branch)}</code>{" "}
              with the API secret you copied from the {meta.label} dashboard.
            </p>
            <p>
              3. Add another secret named{" "}
              <code className="px-1 py-0.5 bg-muted rounded">{draft.webhookSecretRef || suggestSecretRef(meta.suggestedWebhookSecretRef, branch)}</code>{" "}
              with the webhook signing secret.
            </p>
            <p>
              4. Come back here, click <strong>Verify keys</strong>, then flip <strong>Enabled</strong> on.
            </p>
            <p>
              Webhook URL to register in the {meta.label} dashboard:
              <code className="ml-1 px-1 py-0.5 bg-muted rounded">/api/payments/webhooks/{row.gateway}</code>
            </p>
            <p className="text-xs">
              Tip: keep one env var per branch (e.g. <code className="px-1 py-0.5 bg-muted rounded">{suggestSecretRef(meta.suggestedSecretRef, branch)}</code>)
              so each branch settles to its own merchant account. The same webhook URL works for every branch — the
              receiver tries each branch's webhook secret in turn until one matches.
            </p>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
