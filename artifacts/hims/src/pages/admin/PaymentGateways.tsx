import { useState } from "react";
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
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";

// Shape returned by GET /api/payments/gateways
interface GatewayRow {
  id: number;
  orgId: number;
  branchId: number | null;
  gateway: "razorpay" | "stripe";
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
}

interface ListResponse {
  gateways: GatewayRow[];
  supportedNow: string[];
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
};

export default function PaymentGateways() {
  const { data, isLoading, error } = useQuery<ListResponse>({
    queryKey: ["payments-gateways"],
    queryFn: () =>
      authFetch(`${API}/payments/gateways`).then((r) => {
        if (!r.ok) throw new Error("Failed to load");
        return r.json();
      }),
  });

  if (isLoading) {
    return (
      <div className="container mx-auto p-6 max-w-5xl">
        <div className="h-8 w-64 bg-muted animate-pulse rounded mb-4" />
        <div className="h-48 bg-muted animate-pulse rounded mb-3" />
        <div className="h-48 bg-muted animate-pulse rounded" />
      </div>
    );
  }
  if (error) {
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

  const orgWide = (data?.gateways ?? []).filter((g) => g.branchId == null);

  return (
    <div className="container mx-auto p-6 max-w-5xl space-y-6" data-testid="page-payment-gateways">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-semibold flex items-center gap-2">
            <CreditCard className="h-6 w-6" /> Payment Gateways
          </h1>
          <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
            Configure payment providers used to collect bills, IPD advances, and pharmacy payments. Secrets live in the
            Replit Secrets Manager — this page only stores the <em>name</em> of each env var, never the value itself.
            That means you can rotate keys without a redeploy and a leaked database backup never leaks payment keys.
          </p>
        </div>
      </div>

      <Alert>
        <Info className="h-4 w-4" />
        <AlertTitle>Don't have an account yet? That's fine.</AlertTitle>
        <AlertDescription className="text-sm">
          You can leave both gateways disabled and the rest of the HMS will keep working — calls to{" "}
          <code>/api/payments/intents</code> will return a 503 "Payments not configured" until you finish setup. To enable
          a gateway later: (1) sign up with the provider, (2) open the Secrets pane in Replit and set the env vars listed
          on each card below, (3) come back here and toggle <strong>Enabled</strong> on.
        </AlertDescription>
      </Alert>

      {orgWide.map((g) => (
        <GatewayCard key={`${g.gateway}-${g.branchId ?? "org"}`} row={g} />
      ))}
    </div>
  );
}

function GatewayCard({ row }: { row: GatewayRow }) {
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
    secretRef: row.secretRef ?? meta.suggestedSecretRef,
    webhookSecretRef: row.webhookSecretRef ?? meta.suggestedWebhookSecretRef,
    defaultForCurrencies: row.defaultForCurrencies?.length ? row.defaultForCurrencies : meta.suggestedCurrencies,
    captureMode: row.captureMode,
  });
  const [currenciesText, setCurrenciesText] = useState(draft.defaultForCurrencies.join(", "));

  const Icon = meta.icon;

  const saveMutation = useMutation({
    mutationFn: async () => {
      // Strip keyIdMasked from the payload when the field is empty so the
      // server preserves whatever is already stored. The server treats a
      // missing key as "no change" — see the PUT route in payments.ts.
      const trimmedKey = draft.keyIdMasked.trim();
      const body: Record<string, unknown> = {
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
      toast({ title: "Saved", description: `${meta.label} settings updated.` });
      queryClient.invalidateQueries({ queryKey: ["payments-gateways"] });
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
        body: JSON.stringify({}),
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
      queryClient.invalidateQueries({ queryKey: ["payments-gateways"] });
    },
    onError: (e: any) => {
      toast({ variant: "destructive", title: "Could not verify", description: e?.error ?? "Unknown error" });
    },
  });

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
            {implementedBadge}
            {enabledBadge}
            {verifiedBadge}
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
              placeholder={meta.suggestedSecretRef}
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
              placeholder={meta.suggestedWebhookSecretRef}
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
              Comma-separated ISO currency codes. When a bill in one of these currencies needs payment, this gateway will
              be picked automatically.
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
              2. Add a secret named <code className="px-1 py-0.5 bg-muted rounded">{draft.secretRef || meta.suggestedSecretRef}</code>{" "}
              with the API secret you copied from the {meta.label} dashboard.
            </p>
            <p>
              3. Add another secret named{" "}
              <code className="px-1 py-0.5 bg-muted rounded">{draft.webhookSecretRef || meta.suggestedWebhookSecretRef}</code> with
              the webhook signing secret.
            </p>
            <p>
              4. Come back here, click <strong>Verify keys</strong>, then flip <strong>Enabled</strong> on.
            </p>
            <p>
              Webhook URL to register in the {meta.label} dashboard:
              <code className="ml-1 px-1 py-0.5 bg-muted rounded">/api/payments/webhooks/{row.gateway}</code>
            </p>
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
