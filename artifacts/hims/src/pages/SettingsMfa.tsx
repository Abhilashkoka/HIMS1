import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import { ShieldCheck, ShieldOff, KeyRound, Copy, AlertTriangle } from "lucide-react";

const API_BASE = (import.meta as any).env?.VITE_API_URL || "/api";
const url = (path: string) => `${API_BASE}${path.startsWith("/") ? path : `/${path}`}`;

interface MfaStatus {
  mfaEnabled: boolean;
  mfaEnrolledAt: string | null;
  backupCodesRemaining: number;
}

interface SetupData {
  secret: string;
  otpauthUrl: string;
  qrDataUrl: string;
  issuer: string;
}

export default function SettingsMfa() {
  const { toast } = useToast();
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [setup, setSetup] = useState<SetupData | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [showDisable, setShowDisable] = useState(false);
  const [disablePwd, setDisablePwd] = useState("");
  const [disableCode, setDisableCode] = useState("");

  const loadStatus = async () => {
    setLoading(true);
    try {
      const r = await authFetch(url("/auth/mfa/status"));
      if (r.ok) setStatus(await r.json());
      else toast({ title: "Could not load MFA status", description: `HTTP ${r.status}`, variant: "destructive" });
    } catch (e: any) {
      toast({ title: "Network error", description: e?.message || "Failed to load MFA status", variant: "destructive" });
    } finally { setLoading(false); }
  };

  useEffect(() => { loadStatus(); }, []);

  const startSetup = async () => {
    setBusy(true);
    try {
      const r = await authFetch(url("/auth/mfa/setup"), { method: "POST" });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        toast({ title: "Setup failed", description: e.error || `HTTP ${r.status}`, variant: "destructive" });
        return;
      }
      setSetup(await r.json());
      setVerifyCode("");
    } catch (e: any) {
      toast({ title: "Network error", description: e?.message || "Could not start setup", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const enableMfa = async () => {
    if (verifyCode.length < 6) return;
    setBusy(true);
    try {
      const r = await authFetch(url("/auth/mfa/enable"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: verifyCode.trim() }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast({ title: "Could not enable MFA", description: data.error || `HTTP ${r.status}`, variant: "destructive" });
        return;
      }
      setBackupCodes(data.backupCodes || []);
      setSetup(null);
      setVerifyCode("");
      await loadStatus();
      toast({ title: "MFA enabled", description: "Two-factor authentication is now active." });
    } catch (e: any) {
      toast({ title: "Network error", description: e?.message || "Could not enable MFA", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const disableMfa = async () => {
    setBusy(true);
    try {
      const r = await authFetch(url("/auth/mfa/disable"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: disablePwd, code: disableCode.trim() }),
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast({ title: "Could not disable MFA", description: data.error || `HTTP ${r.status}`, variant: "destructive" });
        return;
      }
      setShowDisable(false);
      setDisablePwd(""); setDisableCode("");
      await loadStatus();
      toast({ title: "MFA disabled", description: "Two-factor authentication has been turned off." });
    } catch (e: any) {
      toast({ title: "Network error", description: e?.message || "Could not disable MFA", variant: "destructive" });
    } finally { setBusy(false); }
  };

  const copyCodes = () => {
    if (!backupCodes) return;
    navigator.clipboard.writeText(backupCodes.join("\n"));
    toast({ title: "Copied", description: "Backup codes copied to clipboard." });
  };

  if (loading) return <div className="p-6 text-sm text-muted-foreground">Loading...</div>;

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h2 className="text-2xl font-semibold flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-primary" />
          Two-factor Authentication
        </h2>
        <p className="text-sm text-muted-foreground mt-1">
          Add an extra layer of protection. After enabling, you'll be asked for a 6-digit code from your authenticator app on every sign-in.
        </p>
      </div>

      <Card className="p-5">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <div className="font-medium">Status</div>
            <div className="text-sm text-muted-foreground mt-1">
              {status?.mfaEnabled ? (
                <>Enabled on {status.mfaEnrolledAt ? new Date(status.mfaEnrolledAt).toLocaleString() : "—"}</>
              ) : (
                <>Not enabled</>
              )}
            </div>
          </div>
          {status?.mfaEnabled ? (
            <Badge className="bg-emerald-100 text-emerald-700 hover:bg-emerald-100">Active</Badge>
          ) : (
            <Badge variant="outline">Disabled</Badge>
          )}
        </div>

        {status?.mfaEnabled && (
          <div className="mt-4 pt-4 border-t flex items-center justify-between gap-4 flex-wrap">
            <div className="text-sm">
              <div className="flex items-center gap-2"><KeyRound className="h-4 w-4" /> Backup codes remaining: <strong>{status.backupCodesRemaining}</strong></div>
              {status.backupCodesRemaining < 3 && (
                <div className="text-amber-700 mt-1 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> Running low — disable & re-enable to regenerate.</div>
              )}
            </div>
            <Button variant="outline" onClick={() => setShowDisable(true)}>
              <ShieldOff className="h-4 w-4 mr-1.5" /> Disable MFA
            </Button>
          </div>
        )}
      </Card>

      {!status?.mfaEnabled && !setup && (
        <Card className="p-5">
          <div className="text-sm space-y-3">
            <p>You'll need an authenticator app such as <strong>Google Authenticator</strong>, <strong>Microsoft Authenticator</strong>, <strong>Authy</strong>, or <strong>1Password</strong>.</p>
            <Button onClick={startSetup} disabled={busy}>Start Setup</Button>
          </div>
        </Card>
      )}

      {setup && (
        <Card className="p-5 space-y-4">
          <div className="font-medium">Step 1 — Scan the QR code</div>
          <div className="flex flex-col sm:flex-row gap-4 items-start">
            <img src={setup.qrDataUrl} alt="MFA QR code" className="border rounded p-2 bg-white" />
            <div className="text-sm space-y-2">
              <div>If you can't scan, enter this secret manually:</div>
              <div className="font-mono text-xs bg-muted px-2 py-1 rounded select-all break-all">{setup.secret}</div>
              <div className="text-muted-foreground">Issuer: {setup.issuer}</div>
            </div>
          </div>
          <div className="pt-2 border-t space-y-2">
            <div className="font-medium">Step 2 — Enter the 6-digit code from your app</div>
            <div className="flex gap-2 items-end max-w-xs">
              <div className="flex-1">
                <Label htmlFor="verifyCode" className="sr-only">Code</Label>
                <Input id="verifyCode" value={verifyCode} onChange={e => setVerifyCode(e.target.value)} placeholder="123456" autoFocus />
              </div>
              <Button onClick={enableMfa} disabled={busy || verifyCode.length < 6}>Enable</Button>
              <Button variant="outline" onClick={() => setSetup(null)} disabled={busy}>Cancel</Button>
            </div>
          </div>
        </Card>
      )}

      {backupCodes && (
        <Card className="p-5 space-y-3 border-amber-300 bg-amber-50">
          <div className="font-medium flex items-center gap-2 text-amber-900">
            <AlertTriangle className="h-4 w-4" /> Save your backup codes
          </div>
          <p className="text-sm text-amber-900">
            Store these somewhere safe. Each code can be used <strong>once</strong> to sign in if you lose your authenticator. They will not be shown again.
          </p>
          <div className="grid grid-cols-2 gap-2 font-mono text-sm bg-white border rounded p-3">
            {backupCodes.map(c => <div key={c}>{c}</div>)}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={copyCodes}><Copy className="h-4 w-4 mr-1.5" /> Copy</Button>
            <Button onClick={() => setBackupCodes(null)}>I've saved them</Button>
          </div>
        </Card>
      )}

      {showDisable && (
        <Card className="p-5 space-y-3 border-red-300">
          <div className="font-medium text-red-700">Disable two-factor authentication</div>
          <p className="text-sm text-muted-foreground">Confirm with your password and a current code.</p>
          <div className="space-y-2">
            <Label htmlFor="mfaDisablePwd">Password</Label>
            <Input id="mfaDisablePwd" type="password" value={disablePwd} onChange={e => setDisablePwd(e.target.value)} autoComplete="current-password" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="mfaDisableCode">Current MFA code or backup code</Label>
            <Input id="mfaDisableCode" value={disableCode} onChange={e => setDisableCode(e.target.value)} placeholder="123456 or XXXX-XXXX" autoComplete="one-time-code" />
          </div>
          <div className="flex gap-2 justify-end">
            <Button variant="outline" onClick={() => { setShowDisable(false); setDisablePwd(""); setDisableCode(""); }}>Cancel</Button>
            <Button variant="destructive" onClick={disableMfa} disabled={busy || !disablePwd || disableCode.length < 6}>Disable</Button>
          </div>
        </Card>
      )}
    </div>
  );
}
