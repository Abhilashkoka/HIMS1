import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRight, Bell, Loader2, RotateCcw, X } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { authFetch } from "@/lib/authFetch";
import { useAuth } from "@/contexts/AuthContext";
import { getAdminAlertRoute } from "@/lib/admin-alert-routes";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";

const API = import.meta.env.VITE_API_URL || "/api";
const POLL_MS = 60_000;
const SSE_RETRY_BASE_MS = 5_000;
const SSE_RETRY_MAX_MS = 60_000;

interface AdminAlert {
  code: string;
  title: string;
  severity: string;
  payload: Record<string, unknown>;
  status: string;
  firstRaisedAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
}

interface ResolvedAdminAlert extends AdminAlert {
  resolvedBy: number | null;
  resolvedByUsername: string | null;
}

function severityClasses(sev: string): string {
  switch (sev) {
    case "critical":
      return "bg-red-500/10 text-red-700 dark:text-red-400 border-red-500/30";
    case "info":
      return "bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/30";
    case "warning":
    default:
      return "bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30";
  }
}

function PayloadPreview({ payload }: { payload: Record<string, unknown> }) {
  const entries = Object.entries(payload || {});
  if (entries.length === 0) return null;
  return (
    <ul className="mt-1.5 space-y-0.5 text-xs text-muted-foreground">
      {entries.map(([key, value]) => {
        if (Array.isArray(value)) {
          return (
            <li key={key}>
              <span className="font-medium">{key}:</span>{" "}
              {value.length === 0 ? (
                <span className="italic">none</span>
              ) : (
                <span>
                  {value
                    .slice(0, 5)
                    .map(v =>
                      typeof v === "object" && v !== null
                        ? JSON.stringify(v)
                        : String(v),
                    )
                    .join(", ")}
                  {value.length > 5 ? `, +${value.length - 5} more` : ""}
                </span>
              )}
            </li>
          );
        }
        if (value !== null && typeof value === "object") {
          return (
            <li key={key} className="break-all">
              <span className="font-medium">{key}:</span>{" "}
              {JSON.stringify(value)}
            </li>
          );
        }
        return (
          <li key={key} className="break-all">
            <span className="font-medium">{key}:</span> {String(value)}
          </li>
        );
      })}
    </ul>
  );
}

export function NotificationBell() {
  const { hasRole, isAuthenticated, accessToken } = useAuth();
  const isAdmin = isAuthenticated && hasRole("org_admin", "super_admin");

  const [alerts, setAlerts] = useState<AdminAlert[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<Record<string, boolean>>({});
  const [bulkDismissing, setBulkDismissing] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [open, setOpen] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [resolved, setResolved] = useState<ResolvedAdminAlert[]>([]);
  const [resolvedLoading, setResolvedLoading] = useState(false);
  const [resolvedError, setResolvedError] = useState<string | null>(null);
  const [reopening, setReopening] = useState<Record<string, boolean>>({});
  const mounted = useRef(true);
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const seenCodesRef = useRef<Set<string> | null>(null);

  const load = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(`${API}/notifications/admin-alerts`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${res.status})`);
      }
      const data = await res.json();
      if (!mounted.current) return;
      const next: AdminAlert[] = Array.isArray(data.alerts) ? data.alerts : [];
      const prevSeen = seenCodesRef.current;
      if (prevSeen !== null) {
        for (const a of next) {
          if (!prevSeen.has(a.code)) {
            const route = getAdminAlertRoute(a);
            toast({
              title: a.title,
              description: `Severity: ${a.severity}`,
              variant: a.severity === "critical" ? "destructive" : "default",
              action: route ? (
                <ToastAction
                  altText={`Open ${a.title}`}
                  onClick={() => navigate(route)}
                  data-testid={`notification-toast-action-${a.code}`}
                >
                  View
                </ToastAction>
              ) : undefined,
            });
          }
        }
      }
      seenCodesRef.current = new Set(next.map(a => a.code));
      setAlerts(next);
      setSelected(prev => {
        if (prev.size === 0) return prev;
        const live = new Set(next.map(a => a.code));
        let changed = false;
        const nextSel = new Set<string>();
        for (const code of prev) {
          if (live.has(code)) nextSel.add(code);
          else changed = true;
        }
        return changed ? nextSel : prev;
      });
    } catch (e) {
      if (!mounted.current) return;
      setError(e instanceof Error ? e.message : "Failed to load alerts");
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isAdmin) {
      setAlerts([]);
      seenCodesRef.current = null;
      return;
    }
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);

    // Realtime push: subscribe to the admin-alerts SSE stream so the bell
    // updates within seconds instead of waiting for the polling interval.
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let retries = 0;
    let pollTimer: number | null = null;
    let cancelled = false;
    // Tracks whether the SSE is currently live (the server has emitted
    // `ready`). Mirrors the WebhookSubscriptions streams' local flag —
    // the opportunistic-reconnect handlers below need the freshest
    // value within the same effect closure, which a React state read
    // from inside a stale callback wouldn't give us.
    let isConnected = false;

    const startPolling = () => {
      if (pollTimer !== null) return;
      pollTimer = window.setInterval(() => void load(), POLL_MS);
    };
    const stopPolling = () => {
      if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const connect = () => {
      if (cancelled) return;
      if (!accessToken) {
        startPolling();
        return;
      }
      try {
        const url = `${API}/notifications/admin-alerts/stream?token=${encodeURIComponent(accessToken)}`;
        es = new EventSource(url);
      } catch {
        startPolling();
        return;
      }

      es.addEventListener("ready", () => {
        retries = 0;
        isConnected = true;
        stopPolling();
      });
      es.addEventListener("admin_alert_change", () => {
        void load();
      });
      es.onerror = () => {
        es?.close();
        es = null;
        isConnected = false;
        startPolling();
        if (cancelled) return;
        retries += 1;
        const delay = Math.min(
          SSE_RETRY_BASE_MS * Math.pow(2, retries - 1),
          SSE_RETRY_MAX_MS,
        );
        retryTimer = window.setTimeout(connect, delay);
      };
    };

    // Opportunistic reconnect: when the tab regains focus or the
    // browser reports the network came back, short-circuit any
    // in-flight exponential-backoff timer and try a fresh connect
    // immediately. Without this, an admin returning to a backgrounded
    // tab after a long outage waits up to 60s on the backoff ceiling
    // before global notifications resume — the same UX the
    // WebhookSubscriptions saved-views + subscriptions-stream
    // opportunistic listeners (Task #498, Task #518) were added to
    // fix. Same gating + teardown shape so all three streams behave
    // identically under recovery.
    const opportunisticReconnect = () => {
      if (cancelled) return;
      if (isConnected) return;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      retries = 0;
      if (es) {
        try {
          es.close();
        } catch {
          /* close() is safe to call repeatedly; ignore errors */
        }
        es = null;
      }
      connect();
    };
    const onOnline = () => opportunisticReconnect();
    const onVisibilityChange = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "visible") opportunisticReconnect();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("online", onOnline);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    // Polling acts as the safety net while/if SSE is unavailable.
    startPolling();
    connect();

    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      stopPolling();
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      es?.close();
      es = null;
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [isAdmin, load, accessToken]);

  const dismiss = async (code: string) => {
    setDismissing(prev => ({ ...prev, [code]: true }));
    try {
      const res = await authFetch(
        `${API}/notifications/admin-alerts/${encodeURIComponent(code)}/dismiss`,
        { method: "POST" },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Dismiss failed (${res.status})`);
      }
      setAlerts(prev => prev.filter(a => a.code !== code));
      setSelected(prev => {
        if (!prev.has(code)) return prev;
        const next = new Set(prev);
        next.delete(code);
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to dismiss");
    } finally {
      setDismissing(prev => {
        const { [code]: _omit, ...rest } = prev;
        return rest;
      });
    }
  };

  const toggleSelected = (code: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelected(new Set(alerts.map(a => a.code)));
  };

  const clearSelection = () => {
    setSelected(new Set());
  };

  const bulkDismiss = async () => {
    if (selected.size === 0) return;
    const codes = Array.from(selected);
    setBulkDismissing(true);
    setError(null);
    try {
      const res = await authFetch(
        `${API}/notifications/admin-alerts/bulk-dismiss`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ codes }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Bulk dismiss failed (${res.status})`);
      }
      const body = (await res.json().catch(() => ({}))) as {
        dismissed?: string[];
      };
      // Trust the server's `dismissed` list verbatim — codes that were
      // already resolved or out of tenant scope must remain visible
      // until the next refresh confirms otherwise.
      const removed = new Set(Array.isArray(body.dismissed) ? body.dismissed : []);
      setAlerts(prev => prev.filter(a => !removed.has(a.code)));
      setSelected(prev => {
        if (removed.size === 0) return prev;
        const next = new Set<string>();
        for (const code of prev) {
          if (!removed.has(code)) next.add(code);
        }
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to dismiss alerts");
    } finally {
      setBulkDismissing(false);
    }
  };

  const loadResolved = useCallback(async () => {
    if (!isAdmin) return;
    setResolvedLoading(true);
    setResolvedError(null);
    try {
      const res = await authFetch(`${API}/notifications/admin-alerts/resolved`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${res.status})`);
      }
      const data = await res.json();
      if (!mounted.current) return;
      setResolved(Array.isArray(data.alerts) ? data.alerts : []);
    } catch (e) {
      if (!mounted.current) return;
      setResolvedError(e instanceof Error ? e.message : "Failed to load resolved alerts");
    } finally {
      if (mounted.current) setResolvedLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (showResolved) void loadResolved();
  }, [showResolved, loadResolved]);

  const reopen = async (code: string) => {
    setReopening(prev => ({ ...prev, [code]: true }));
    setResolvedError(null);
    try {
      const res = await authFetch(
        `${API}/notifications/admin-alerts/${encodeURIComponent(code)}/reopen`,
        { method: "POST" },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Re-open failed (${res.status})`);
      }
      // Remove from the resolved list and refresh the active inbox so the
      // re-opened alert reappears at the top of the bell.
      setResolved(prev => prev.filter(a => a.code !== code));
      void load();
    } catch (e) {
      setResolvedError(e instanceof Error ? e.message : "Failed to re-open alert");
    } finally {
      setReopening(prev => {
        const { [code]: _omit, ...rest } = prev;
        return rest;
      });
    }
  };

  const allVisibleSelected = useMemo(
    () => alerts.length > 0 && alerts.every(a => selected.has(a.code)),
    [alerts, selected],
  );

  if (!isAdmin) return null;

  const count = alerts.length;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="relative inline-flex items-center justify-center h-8 w-8 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
          aria-label={`Admin alerts${count > 0 ? ` (${count})` : ""}`}
          data-testid="notification-bell"
        >
          <Bell className="h-4.5 w-4.5" />
          {count > 0 && (
            <span
              className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-[10px] font-semibold text-white flex items-center justify-center"
              data-testid="notification-bell-badge"
            >
              {count > 99 ? "99+" : count}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        className="w-80 p-0"
        data-testid="notification-bell-panel"
      >
        <div className="flex items-center justify-between px-3 py-2 border-b">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold">Admin Alerts</span>
            {loading && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
          </div>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className={cn("h-7 px-2 text-xs", showResolved && "bg-accent")}
              onClick={() => setShowResolved(v => !v)}
              aria-pressed={showResolved}
              data-testid="notification-toggle-resolved"
            >
              {showResolved ? "Hide dismissed" : "Recently dismissed"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => void load()}
              disabled={loading}
            >
              Refresh
            </Button>
          </div>
        </div>

        {count > 0 && (
          <div
            className="flex items-center justify-between gap-2 px-3 py-1.5 border-b bg-muted/30"
            data-testid="notification-bulk-toolbar"
          >
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Checkbox
                id="notification-select-all"
                checked={allVisibleSelected}
                onCheckedChange={checked => {
                  if (checked) selectAllVisible();
                  else clearSelection();
                }}
                disabled={bulkDismissing || count === 0}
                aria-label={allVisibleSelected ? "Clear selection" : "Select all visible alerts"}
                data-testid="notification-select-all"
              />
              <label
                htmlFor="notification-select-all"
                className="cursor-pointer select-none"
              >
                {selected.size > 0
                  ? `${selected.size} selected`
                  : `Select all (${count})`}
              </label>
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              onClick={() => void bulkDismiss()}
              disabled={selected.size === 0 || bulkDismissing}
              data-testid="notification-bulk-dismiss"
            >
              {bulkDismissing ? (
                <>
                  <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                  Dismissing…
                </>
              ) : (
                "Dismiss selected"
              )}
            </Button>
          </div>
        )}

        {error && (
          <div className="px-3 py-2 text-xs text-red-600 border-b bg-red-500/5">
            {error}
          </div>
        )}

        {showResolved && (
          <div data-testid="notification-resolved-section" className="border-b bg-muted/10">
            <div className="flex items-center justify-between px-3 py-1.5">
              <span className="text-xs font-semibold text-muted-foreground">
                Recently dismissed
              </span>
              <div className="flex items-center gap-1">
                {resolvedLoading && (
                  <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => void loadResolved()}
                  disabled={resolvedLoading}
                  data-testid="notification-resolved-refresh"
                >
                  Refresh
                </Button>
              </div>
            </div>
            {resolvedError && (
              <div className="px-3 py-2 text-xs text-red-600 bg-red-500/5">
                {resolvedError}
              </div>
            )}
            {resolved.length === 0 && !resolvedLoading ? (
              <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                No recently dismissed alerts.
              </div>
            ) : (
              <ScrollArea className="max-h-56">
                <ul className="divide-y">
                  {resolved.map(alert => (
                    <li
                      key={alert.code}
                      className="px-3 py-2"
                      data-testid={`notification-resolved-${alert.code}`}
                    >
                      <div className="flex items-start gap-2">
                        <span
                          className={cn(
                            "mt-0.5 inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium uppercase tracking-wide flex-shrink-0",
                            severityClasses(alert.severity),
                          )}
                        >
                          {alert.severity}
                        </span>
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium leading-snug break-words text-muted-foreground">
                            {alert.title}
                          </p>
                          <p className="mt-1 text-[10px] text-muted-foreground">
                            Dismissed
                            {alert.resolvedByUsername
                              ? ` by ${alert.resolvedByUsername}`
                              : ""}
                            {alert.resolvedAt
                              ? ` · ${new Date(alert.resolvedAt).toLocaleString()}`
                              : ""}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs flex-shrink-0"
                          onClick={() => void reopen(alert.code)}
                          disabled={!!reopening[alert.code]}
                          aria-label={`Re-open ${alert.title}`}
                          data-testid={`notification-reopen-${alert.code}`}
                        >
                          {reopening[alert.code] ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <>
                              <RotateCcw className="h-3 w-3 mr-1" />
                              Re-open
                            </>
                          )}
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            )}
          </div>
        )}

        {count === 0 && !loading ? (
          <div className="px-3 py-6 text-center text-sm text-muted-foreground">
            No active alerts.
          </div>
        ) : (
          <ScrollArea className="max-h-80">
            <ul className="divide-y">
              {alerts.map(alert => {
                const route = getAdminAlertRoute(alert);
                const goToRoute = () => {
                  if (!route) return;
                  setOpen(false);
                  navigate(route);
                };
                const isSelected = selected.has(alert.code);
                return (
                  <li
                    key={alert.code}
                    className={cn(
                      "px-3 py-2.5",
                      isSelected && "bg-accent/40",
                    )}
                    data-testid={`notification-alert-${alert.code}`}
                  >
                    <div className="flex items-start gap-2">
                      <Checkbox
                        checked={isSelected}
                        onCheckedChange={() => toggleSelected(alert.code)}
                        disabled={bulkDismissing}
                        aria-label={isSelected ? `Unselect ${alert.title}` : `Select ${alert.title}`}
                        className="mt-1 flex-shrink-0"
                        data-testid={`notification-select-${alert.code}`}
                      />
                      <span
                        className={cn(
                          "mt-0.5 inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-medium uppercase tracking-wide flex-shrink-0",
                          severityClasses(alert.severity),
                        )}
                      >
                        {alert.severity}
                      </span>
                      {route ? (
                        <button
                          type="button"
                          onClick={goToRoute}
                          className="flex-1 min-w-0 text-left rounded -mx-1 px-1 py-0.5 hover:bg-accent focus:bg-accent focus:outline-none transition-colors group"
                          data-testid={`notification-alert-link-${alert.code}`}
                          aria-label={`Open ${alert.title}`}
                        >
                          <p className="text-sm font-medium leading-snug break-words flex items-center gap-1">
                            <span className="flex-1">{alert.title}</span>
                            <ArrowRight className="h-3 w-3 flex-shrink-0 text-muted-foreground group-hover:text-foreground" />
                          </p>
                          <PayloadPreview payload={alert.payload} />
                          <p className="mt-1 text-[10px] text-muted-foreground">
                            Since {new Date(alert.firstRaisedAt).toLocaleString()}
                          </p>
                        </button>
                      ) : (
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium leading-snug break-words">
                            {alert.title}
                          </p>
                          <PayloadPreview payload={alert.payload} />
                          <p className="mt-1 text-[10px] text-muted-foreground">
                            Since {new Date(alert.firstRaisedAt).toLocaleString()}
                          </p>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => void dismiss(alert.code)}
                        disabled={!!dismissing[alert.code]}
                        className="text-muted-foreground hover:text-foreground p-1 rounded-md hover:bg-accent disabled:opacity-50"
                        aria-label="Dismiss alert"
                        data-testid={`notification-dismiss-${alert.code}`}
                      >
                        {dismissing[alert.code] ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <X className="h-3.5 w-3.5" />
                        )}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </ScrollArea>
        )}
      </PopoverContent>
    </Popover>
  );
}
