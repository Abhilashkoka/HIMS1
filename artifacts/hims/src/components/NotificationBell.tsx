import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { ArrowRight, Bell, Loader2, X } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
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
  const [open, setOpen] = useState(false);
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
        stopPolling();
      });
      es.addEventListener("admin_alert_change", () => {
        void load();
      });
      es.onerror = () => {
        es?.close();
        es = null;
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
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to dismiss");
    } finally {
      setDismissing(prev => {
        const { [code]: _omit, ...rest } = prev;
        return rest;
      });
    }
  };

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

        {error && (
          <div className="px-3 py-2 text-xs text-red-600 border-b bg-red-500/5">
            {error}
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
                return (
                  <li
                    key={alert.code}
                    className="px-3 py-2.5"
                    data-testid={`notification-alert-${alert.code}`}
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
