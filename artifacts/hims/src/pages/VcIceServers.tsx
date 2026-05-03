import { useEffect, useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { authFetch } from "@/lib/authFetch";
import { Server, Plus, Trash2, Save, ArrowLeft } from "lucide-react";
import { Link } from "wouter";

const API = import.meta.env.VITE_API_URL || "/api";

interface VcIceServer {
  id: number;
  orgId: number;
  label: string | null;
  urls: string[];
  username: string | null;
  credential: string | null;
  isActive: boolean;
}

interface DraftServer {
  label: string;
  urls: string;
  username: string;
  credential: string;
  isActive: boolean;
}

const EMPTY_DRAFT: DraftServer = {
  label: "",
  urls: "",
  username: "",
  credential: "",
  isActive: true,
};

function parseUrlsField(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * VC TURN/STUN configuration screen (Task #981).
 *
 * The doctor and patient WebRTC rooms read the active rows here at
 * join time and pass them to simple-peer's RTCIceServer config.
 * Most home networks work fine on the default public STUN, but
 * strict corporate firewalls require an operator-provided TURN
 * relay — that's what this screen exists to set up.
 */
export default function VcIceServers() {
  const { toast } = useToast();
  const [servers, setServers] = useState<VcIceServer[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState<DraftServer>(EMPTY_DRAFT);
  const [edits, setEdits] = useState<Record<number, DraftServer>>({});

  async function load() {
    setLoading(true);
    try {
      const res = await authFetch(`${API}/vc/settings/ice-servers`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: { iceServers: VcIceServer[] } = await res.json();
      setServers(data.iceServers);
      const next: Record<number, DraftServer> = {};
      for (const s of data.iceServers) {
        next[s.id] = {
          label: s.label ?? "",
          urls: s.urls.join("\n"),
          username: s.username ?? "",
          credential: s.credential ?? "",
          isActive: s.isActive,
        };
      }
      setEdits(next);
    } catch (err) {
      toast({
        title: "Failed to load ICE servers",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addServer() {
    const urls = parseUrlsField(draft.urls);
    if (urls.length === 0) {
      toast({
        title: "URLs required",
        description: "Enter at least one stun: or turn: URL.",
        variant: "destructive",
      });
      return;
    }
    setSavingId("new");
    try {
      const res = await authFetch(`${API}/vc/settings/ice-servers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: draft.label.trim() || null,
          urls,
          username: draft.username.trim() || null,
          credential: draft.credential.trim() || null,
          isActive: draft.isActive,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.code || `HTTP ${res.status}`);
      }
      setDraft(EMPTY_DRAFT);
      await load();
      toast({ title: "ICE server added" });
    } catch (err) {
      toast({
        title: "Failed to add ICE server",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setSavingId(null);
    }
  }

  async function saveServer(id: number) {
    const e = edits[id];
    if (!e) return;
    const urls = parseUrlsField(e.urls);
    if (urls.length === 0) {
      toast({
        title: "URLs required",
        description: "Enter at least one stun: or turn: URL.",
        variant: "destructive",
      });
      return;
    }
    setSavingId(id);
    try {
      const res = await authFetch(`${API}/vc/settings/ice-servers/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: e.label.trim() || null,
          urls,
          username: e.username.trim() || null,
          credential: e.credential.trim() || null,
          isActive: e.isActive,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.code || `HTTP ${res.status}`);
      }
      await load();
      toast({ title: "ICE server saved" });
    } catch (err) {
      toast({
        title: "Failed to save ICE server",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setSavingId(null);
    }
  }

  async function deleteServer(id: number) {
    if (!window.confirm("Delete this ICE server?")) return;
    setSavingId(id);
    try {
      const res = await authFetch(`${API}/vc/settings/ice-servers/${id}`, {
        method: "DELETE",
      });
      if (!res.ok && res.status !== 204) {
        throw new Error(`HTTP ${res.status}`);
      }
      await load();
      toast({ title: "ICE server deleted" });
    } catch (err) {
      toast({
        title: "Failed to delete ICE server",
        description: err instanceof Error ? err.message : String(err),
        variant: "destructive",
      });
    } finally {
      setSavingId(null);
    }
  }

  function setEdit(id: number, patch: Partial<DraftServer>) {
    setEdits((prev) => ({
      ...prev,
      [id]: { ...prev[id]!, ...patch },
    }));
  }

  if (loading || !servers) {
    return (
      <div className="p-6" data-testid="vc-ice-servers-loading">
        <p className="text-muted-foreground">Loading ICE servers…</p>
      </div>
    );
  }

  return (
    <div className="p-6 space-y-6 max-w-4xl" data-testid="vc-ice-servers">
      <div className="flex items-start justify-between gap-4">
        <div>
          <Link
            href="/vc/settings"
            className="text-sm text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
            data-testid="link-back-to-vc-settings"
          >
            <ArrowLeft className="h-3 w-3" />
            Back to VC settings
          </Link>
          <h1 className="text-2xl font-bold mt-1">VC TURN / STUN servers</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Configure ICE servers used by the video consultation room. Active
            entries are sent to the doctor and patient browsers at join time
            so calls succeed behind strict corporate firewalls.
          </p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Plus className="h-4 w-4" />
            Add a new server
          </CardTitle>
          <CardDescription>
            Enter one URL per line (or comma-separated). Examples:
            <code className="ml-1 text-xs">stun:stun.l.google.com:19302</code>,{" "}
            <code className="text-xs">turn:turn.example.com:3478</code>,{" "}
            <code className="text-xs">turns:turn.example.com:5349</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="new-label">Label</Label>
              <Input
                id="new-label"
                placeholder="Optional name (e.g. Office TURN)"
                value={draft.label}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, label: e.target.value }))
                }
                data-testid="input-new-label"
              />
            </div>
            <div className="flex items-end gap-2">
              <div className="flex items-center gap-2">
                <Switch
                  id="new-active"
                  checked={draft.isActive}
                  onCheckedChange={(v) =>
                    setDraft((d) => ({ ...d, isActive: v }))
                  }
                  data-testid="toggle-new-active"
                />
                <Label htmlFor="new-active">Active</Label>
              </div>
            </div>
          </div>
          <div>
            <Label htmlFor="new-urls">URLs</Label>
            <textarea
              id="new-urls"
              rows={3}
              className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
              placeholder={"stun:stun.l.google.com:19302\nturn:turn.example.com:3478"}
              value={draft.urls}
              onChange={(e) =>
                setDraft((d) => ({ ...d, urls: e.target.value }))
              }
              data-testid="input-new-urls"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="new-username">Username (TURN only)</Label>
              <Input
                id="new-username"
                placeholder="Optional"
                value={draft.username}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, username: e.target.value }))
                }
                data-testid="input-new-username"
              />
            </div>
            <div>
              <Label htmlFor="new-credential">Credential (TURN only)</Label>
              <Input
                id="new-credential"
                type="password"
                placeholder="Optional"
                value={draft.credential}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, credential: e.target.value }))
                }
                data-testid="input-new-credential"
              />
            </div>
          </div>
          <div>
            <Button
              onClick={addServer}
              disabled={savingId === "new"}
              data-testid="btn-add-ice-server"
            >
              <Plus className="h-4 w-4 mr-1" />
              {savingId === "new" ? "Adding…" : "Add server"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Server className="h-5 w-5" />
          Configured servers
          <Badge variant="outline" data-testid="badge-server-count">
            {servers.length}
          </Badge>
        </h2>

        {servers.length === 0 && (
          <Card>
            <CardContent className="py-6 text-sm text-muted-foreground">
              No ICE servers configured yet. Calls will fall back to the
              system-wide STUN default. Add a TURN server above if your users
              are reporting failed video calls behind firewalls.
            </CardContent>
          </Card>
        )}

        {servers.map((s) => {
          const e = edits[s.id]!;
          return (
            <Card
              key={s.id}
              data-testid={`ice-server-${s.id}`}
              className={s.isActive ? undefined : "opacity-70"}
            >
              <CardHeader>
                <div className="flex items-center justify-between gap-3">
                  <CardTitle className="text-base flex items-center gap-2">
                    {s.label || `Server #${s.id}`}
                    <Badge
                      variant={s.isActive ? "default" : "outline"}
                      data-testid={`badge-status-${s.id}`}
                    >
                      {s.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </CardTitle>
                  <div className="flex items-center gap-2">
                    <Switch
                      checked={e.isActive}
                      onCheckedChange={(v) => setEdit(s.id, { isActive: v })}
                      data-testid={`toggle-active-${s.id}`}
                    />
                    <Label className="text-xs">Active</Label>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div>
                  <Label htmlFor={`label-${s.id}`}>Label</Label>
                  <Input
                    id={`label-${s.id}`}
                    value={e.label}
                    onChange={(ev) => setEdit(s.id, { label: ev.target.value })}
                    data-testid={`input-label-${s.id}`}
                  />
                </div>
                <div>
                  <Label htmlFor={`urls-${s.id}`}>URLs</Label>
                  <textarea
                    id={`urls-${s.id}`}
                    rows={3}
                    className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
                    value={e.urls}
                    onChange={(ev) => setEdit(s.id, { urls: ev.target.value })}
                    data-testid={`input-urls-${s.id}`}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <Label htmlFor={`username-${s.id}`}>Username</Label>
                    <Input
                      id={`username-${s.id}`}
                      value={e.username}
                      onChange={(ev) =>
                        setEdit(s.id, { username: ev.target.value })
                      }
                      data-testid={`input-username-${s.id}`}
                    />
                  </div>
                  <div>
                    <Label htmlFor={`credential-${s.id}`}>Credential</Label>
                    <Input
                      id={`credential-${s.id}`}
                      type="password"
                      value={e.credential}
                      onChange={(ev) =>
                        setEdit(s.id, { credential: ev.target.value })
                      }
                      data-testid={`input-credential-${s.id}`}
                    />
                  </div>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <Button
                    variant="outline"
                    onClick={() => deleteServer(s.id)}
                    disabled={savingId === s.id}
                    data-testid={`btn-delete-${s.id}`}
                  >
                    <Trash2 className="h-4 w-4 mr-1" />
                    Delete
                  </Button>
                  <Button
                    onClick={() => saveServer(s.id)}
                    disabled={savingId === s.id}
                    data-testid={`btn-save-${s.id}`}
                  >
                    <Save className="h-4 w-4 mr-1" />
                    {savingId === s.id ? "Saving…" : "Save"}
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
