import { authFetch } from "@/lib/authFetch";
import { Fragment, useState, useMemo, useEffect, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { PasswordPolicyHint, passwordMeetsPolicy } from "@/components/PasswordPolicyHint";
import {
  Building2, GitBranch, Users, Layers, Plus, Search, Pencil,
  Eye, EyeOff, KeyRound, ShieldCheck, MapPin, Phone,
  Check, X, ChevronRight, ChevronDown, Mail, Send, AlertTriangle, Trash2,
  Copy, RefreshCw, Download, History,
} from "lucide-react";
import { AdminSubNav } from "@/pages/admin/components/AdminSubNav";

const API = import.meta.env.VITE_API_URL || "/api";

function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem("hims_access_token");
  return token ? { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } : { "Content-Type": "application/json" };
}

function useFetch<T>(key: string[], url: string) {
  return useQuery<T>({ queryKey: key, queryFn: () => authFetch(`${API}${url}`).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }) });
}

const tabs = [
  { value: "org", label: "Organisation", icon: <Building2 className="h-3.5 w-3.5 mr-1.5" /> },
  { value: "branches", label: "Branches", icon: <GitBranch className="h-3.5 w-3.5 mr-1.5" /> },
  { value: "users", label: "Users", icon: <Users className="h-3.5 w-3.5 mr-1.5" /> },
  { value: "departments", label: "Departments", icon: <Layers className="h-3.5 w-3.5 mr-1.5" /> },
  { value: "alert-digest", label: "Alert Digest", icon: <Mail className="h-3.5 w-3.5 mr-1.5" /> },
  { value: "followup-digest", label: "Follow-up Digest", icon: <Mail className="h-3.5 w-3.5 mr-1.5" /> },
  { value: "purger-digest", label: "Purger Digest", icon: <Mail className="h-3.5 w-3.5 mr-1.5" /> },
];

interface DigestLogEntry {
  digestDate: string;
  fingerprint: string;
  recipients: number;
  alertCount: number;
  sentAt: string;
}

interface DigestLogResponse {
  smtpConfigured: boolean;
  entries: DigestLogEntry[];
}

function AlertDigestLogTab() {
  const { data, isLoading, error } = useFetch<DigestLogResponse>(
    ["admin-alert-digest-log"],
    "/notifications/admin-alerts/digest-log",
  );

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        <div className="h-64 bg-muted animate-pulse rounded-lg" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          Failed to load digest log. You may not have permission to view this section.
        </CardContent>
      </Card>
    );
  }

  const entries = data?.entries ?? [];
  const smtpConfigured = data?.smtpConfigured ?? false;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Mail className="h-4 w-4" /> Alert Email Digest
          </CardTitle>
          <CardDescription>
            Daily email digest of active admin alerts. Use this log to confirm
            digests are being sent.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {smtpConfigured ? (
            <div className="flex items-center gap-2 text-sm text-green-700 bg-green-50 border border-green-200 rounded-md px-3 py-2">
              <Check className="h-4 w-4" />
              SMTP is configured. Digests can be delivered.
            </div>
          ) : (
            <div className="flex items-start gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
              <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
              <div>
                <div className="font-medium">SMTP is not configured.</div>
                <div className="text-xs mt-0.5">
                  No alert emails will be sent until <code>SMTP_HOST</code>,{" "}
                  <code>SMTP_PORT</code>, and <code>SMTP_FROM</code> are set on
                  the server.
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent Sends</CardTitle>
          <CardDescription>
            The last {entries.length === 0 ? "" : entries.length + " "}digest
            {entries.length === 1 ? "" : "s"} recorded by the server.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {entries.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">
              No digests have been sent yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">Sent At</th>
                    <th className="text-left font-medium px-4 py-2">Digest Date (UTC)</th>
                    <th className="text-right font-medium px-4 py-2">Recipients</th>
                    <th className="text-right font-medium px-4 py-2">Alerts</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map(e => (
                    <tr
                      key={`${e.digestDate}-${e.fingerprint}-${e.sentAt}`}
                      className="border-t"
                    >
                      <td className="px-4 py-2">
                        {new Date(e.sentAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">
                        {e.digestDate}
                      </td>
                      <td className="px-4 py-2 text-right">{e.recipients}</td>
                      <td className="px-4 py-2 text-right">{e.alertCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

interface FollowupDigestLogDay {
  digestDate: string;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  statusBreakdown: Record<string, number>;
  overdueTotal: number;
  upcomingTotal: number;
  lastSentAt: string;
}

interface FollowupDigestOptOutUser {
  userId: number;
  fullName: string | null;
  email: string | null;
  updatedAt: string;
}

interface FollowupDigestLogResponse {
  smtpConfigured: boolean;
  entries: FollowupDigestLogDay[];
  // Task #712: users currently opted out of the digest. The per-day log
  // never includes them (they're skipped upstream of the send loop), so
  // this list closes the "we tried and were declined" vs. "we never
  // tried" ambiguity.
  optedOutUsers?: FollowupDigestOptOutUser[];
}

function formatStatusKey(key: string): string {
  return key.replace(/_/g, " ");
}

interface FollowupDigestResendSummary {
  attempted: number;
  sent: number;
  skipped: number;
  failed: number;
}

interface FollowupDigestLogUserRow {
  digestDate: string;
  userId: number;
  fullName: string | null;
  email: string | null;
  status: string;
  overdueCount: number;
  upcomingCount: number;
  sentAt: string;
}

interface FollowupDigestLogByUserResponse {
  entries: FollowupDigestLogUserRow[];
}

/**
 * Colour-coded pill for the per-user drill-down (Task #643). Matches the
 * sent / failed / skipped split used by the daily rollup so admins can
 * scan a single row and immediately see which bucket the user fell into.
 */
function StatusPill({ status }: { status: string }) {
  const cls =
    status === "sent"
      ? "bg-emerald-100 text-emerald-800 border-emerald-200"
      : status === "send_failed"
        ? "bg-red-100 text-red-800 border-red-200"
        : "bg-amber-100 text-amber-800 border-amber-200";
  return (
    <span
      className={`inline-block px-2 py-0.5 rounded border text-[11px] font-medium ${cls}`}
      data-testid={`pill-followup-digest-status-${status}`}
    >
      {formatStatusKey(status)}
    </span>
  );
}

/**
 * Lazy per-date drill-down. Mounted only when an admin expands a row in
 * the daily table, so the by-user query is never issued unprompted.
 */
function FollowupDigestUserBreakdown({ digestDate }: { digestDate: string }) {
  const { data, isLoading, error } = useFetch<FollowupDigestLogByUserResponse>(
    ["crm-followup-digest-log-by-user", digestDate],
    `/crm/tasks/followup-digest/log/by-user?date=${encodeURIComponent(digestDate)}`,
  );

  if (isLoading) {
    return (
      <div className="px-4 py-3 bg-muted/30" data-testid={`expanded-followup-digest-${digestDate}-loading`}>
        <div className="h-4 w-40 bg-muted animate-pulse rounded" />
      </div>
    );
  }
  if (error) {
    return (
      <div className="px-4 py-3 text-xs text-muted-foreground bg-muted/30">
        Failed to load per-user breakdown.
      </div>
    );
  }
  const rows = data?.entries ?? [];
  if (rows.length === 0) {
    return (
      <div className="px-4 py-3 text-xs text-muted-foreground bg-muted/30">
        No per-user rows recorded for this date.
      </div>
    );
  }
  return (
    <div className="bg-muted/30" data-testid={`expanded-followup-digest-${digestDate}`}>
      <table className="w-full text-xs">
        <thead className="text-[10px] uppercase text-muted-foreground">
          <tr>
            <th className="text-left font-medium px-4 py-1.5">User</th>
            <th className="text-left font-medium px-4 py-1.5">Email</th>
            <th className="text-left font-medium px-4 py-1.5">Status</th>
            <th className="text-right font-medium px-4 py-1.5">Overdue / Upcoming</th>
            <th className="text-left font-medium px-4 py-1.5">Recorded</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr
              key={`${r.digestDate}-${r.userId}`}
              className="border-t border-muted"
              data-testid={`row-followup-digest-user-${r.digestDate}-${r.userId}`}
            >
              <td className="px-4 py-1.5">
                {r.fullName || <span className="text-muted-foreground">(unknown #{r.userId})</span>}
              </td>
              <td className="px-4 py-1.5 text-muted-foreground">
                {r.email || <span className="italic">no email on file</span>}
              </td>
              <td className="px-4 py-1.5">
                <StatusPill status={r.status} />
              </td>
              <td className="px-4 py-1.5 text-right text-muted-foreground">
                {r.overdueCount} / {r.upcomingCount}
              </td>
              <td className="px-4 py-1.5 text-muted-foreground">
                {new Date(r.sentAt).toLocaleString()}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FollowupDigestLogTab() {
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const { data, isLoading, error } = useFetch<FollowupDigestLogResponse>(
    ["crm-followup-digest-log"],
    "/crm/tasks/followup-digest/log",
  );
  const qc = useQueryClient();
  const { toast } = useToast();

  const resend = useMutation<
    FollowupDigestResendSummary,
    Error,
    { userId?: number } | undefined
  >({
    mutationFn: async (body) => {
      const r = await authFetch(`${API}/crm/tasks/followup-digest/resend`, {
        method: "POST",
        body: JSON.stringify(body ?? {}),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        throw new Error(e.error || `Failed (${r.status})`);
      }
      return r.json();
    },
    onSuccess: (summary) => {
      toast({
        title: "Digest resent",
        description:
          `Sent ${summary.sent}, skipped ${summary.skipped}, failed ${summary.failed}` +
          ` (out of ${summary.attempted} recipient${summary.attempted === 1 ? "" : "s"}).`,
      });
      qc.invalidateQueries({ queryKey: ["crm-followup-digest-log"] });
    },
    onError: (e) => {
      toast({
        title: "Resend failed",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="h-8 w-48 bg-muted animate-pulse rounded" />
        <div className="h-64 bg-muted animate-pulse rounded-lg" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          Failed to load follow-up digest log. You may not have permission to
          view this section.
        </CardContent>
      </Card>
    );
  }

  const entries = data?.entries ?? [];
  const smtpConfigured = data?.smtpConfigured ?? false;
  const optedOutUsers = data?.optedOutUsers ?? [];

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Mail className="h-4 w-4" /> CRM Follow-up Email Digest
          </CardTitle>
          <CardDescription>
            Daily email digest sent to each rep with overdue follow-up tasks.
            Use this log to confirm digests are going out and to pinpoint
            why a particular user didn&apos;t receive theirs.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {smtpConfigured ? (
            <div className="flex items-center gap-2 text-sm text-green-700 bg-green-50 border border-green-200 rounded-md px-3 py-2">
              <Check className="h-4 w-4" />
              SMTP is configured. Digests can be delivered.
            </div>
          ) : (
            <div className="flex items-start gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
              <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
              <div>
                <div className="font-medium">SMTP is not configured.</div>
                <div className="text-xs mt-0.5">
                  No follow-up digest emails will be sent until{" "}
                  <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, and{" "}
                  <code>SMTP_FROM</code> are set on the server.
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card data-testid="card-followup-digest-log">
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div>
              <CardTitle>Recent Runs</CardTitle>
              <CardDescription>
                One row per day for the last {entries.length === 0 ? "" : entries.length + " "}
                day{entries.length === 1 ? "" : "s"} of digest activity in your
                organisation. &ldquo;Skipped&rdquo; covers users with no email,
                users already sent their digest, runs while email is disabled,
                and users with no overdue tasks at send-time.
              </CardDescription>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => resend.mutate(undefined)}
              disabled={resend.isPending || !smtpConfigured}
              data-testid="button-followup-digest-resend-all"
              title={
                smtpConfigured
                  ? "Re-run today's digest for every rep with overdue follow-ups"
                  : "SMTP must be configured before a digest can be sent"
              }
            >
              <Send className="h-3.5 w-3.5 mr-1.5" />
              {resend.isPending && resend.variables === undefined
                ? "Sending..."
                : "Send digest now"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {entries.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8" data-testid="text-followup-digest-empty">
              No follow-up digests have been recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="table-followup-digest-log">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="w-8 px-2 py-2"></th>
                    <th className="text-left font-medium px-4 py-2">Digest Date (UTC)</th>
                    <th className="text-left font-medium px-4 py-2">Last Run</th>
                    <th className="text-right font-medium px-4 py-2">Recipients</th>
                    <th className="text-right font-medium px-4 py-2">Sent</th>
                    <th className="text-right font-medium px-4 py-2">Failed</th>
                    <th className="text-right font-medium px-4 py-2">Skipped</th>
                    <th className="text-right font-medium px-4 py-2">Overdue / Upcoming</th>
                    <th className="text-right font-medium px-4 py-2">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map(e => {
                    const skippedDetail = Object.entries(e.statusBreakdown)
                      .filter(([k]) => k !== "sent" && k !== "send_failed")
                      .map(([k, v]) => `${formatStatusKey(k)}: ${v}`)
                      .join(", ");
                    const needsAttention =
                      e.failedCount > 0 || e.skippedCount > 0;
                    const isExpanded = expandedDate === e.digestDate;
                    return (
                      <Fragment key={e.digestDate}>
                        <tr
                          className="border-t cursor-pointer hover:bg-muted/30"
                          data-testid={`row-followup-digest-${e.digestDate}`}
                          onClick={() =>
                            setExpandedDate(prev => (prev === e.digestDate ? null : e.digestDate))
                          }
                        >
                          <td className="px-2 py-2 text-muted-foreground">
                            <button
                              type="button"
                              className="p-1 rounded hover:bg-muted"
                              aria-label={isExpanded ? "Collapse per-user breakdown" : "Expand per-user breakdown"}
                              aria-expanded={isExpanded}
                              data-testid={`button-expand-followup-digest-${e.digestDate}`}
                              onClick={ev => {
                                ev.stopPropagation();
                                setExpandedDate(prev => (prev === e.digestDate ? null : e.digestDate));
                              }}
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </td>
                          <td className="px-4 py-2 font-medium">{e.digestDate}</td>
                          <td className="px-4 py-2 text-muted-foreground">
                            {new Date(e.lastSentAt).toLocaleString()}
                          </td>
                          <td className="px-4 py-2 text-right">{e.totalRecipients}</td>
                          <td className="px-4 py-2 text-right text-emerald-700">{e.sentCount}</td>
                          <td className={`px-4 py-2 text-right ${e.failedCount > 0 ? "text-destructive font-medium" : ""}`}>
                            {e.failedCount}
                          </td>
                          <td
                            className="px-4 py-2 text-right text-muted-foreground"
                            title={skippedDetail || undefined}
                          >
                            {e.skippedCount}
                          </td>
                          <td className="px-4 py-2 text-right text-muted-foreground">
                            {e.overdueTotal} / {e.upcomingTotal}
                          </td>
                          <td className="px-4 py-2 text-right" onClick={ev => ev.stopPropagation()}>
                            <Button
                              size="sm"
                              variant={needsAttention ? "default" : "ghost"}
                              onClick={() => resend.mutate(undefined)}
                              disabled={resend.isPending || !smtpConfigured}
                              data-testid={`button-followup-digest-resend-${e.digestDate}`}
                              title={
                                smtpConfigured
                                  ? "Re-run today's digest for every rep with overdue follow-ups"
                                  : "SMTP must be configured before a digest can be sent"
                              }
                            >
                              <Send className="h-3.5 w-3.5 mr-1.5" />
                              Resend
                            </Button>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="border-t">
                            <td colSpan={9} className="p-0">
                              <FollowupDigestUserBreakdown digestDate={e.digestDate} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/*
        Task #712: roster of users who have flipped their personal
        follow-up digest off in Settings. They never appear in the daily
        log above (the scheduler skips them before the send loop), so
        without this surface an admin debugging "why didn't user X get
        today's email?" can't tell "opted out" from "we never tried at
        all". Always render the card — an empty roster is itself useful
        information ("nobody in your org has opted out").
      */}
      <Card data-testid="card-followup-digest-opt-outs">
        <CardHeader>
          <CardTitle>Opted-out users</CardTitle>
          <CardDescription>
            Users in your organisation who have turned off their personal
            follow-up email digest in Settings. They are intentionally
            skipped before the daily send loop, so they will not appear
            in the Recent Runs log above even when they have overdue
            tasks.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {optedOutUsers.length === 0 ? (
            <p
              className="text-sm text-muted-foreground text-center py-8"
              data-testid="text-followup-digest-opt-outs-empty"
            >
              No users in your organisation have opted out of the daily
              follow-up digest.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table
                className="w-full text-sm"
                data-testid="table-followup-digest-opt-outs"
              >
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">Name</th>
                    <th className="text-left font-medium px-4 py-2">Email</th>
                    <th className="text-left font-medium px-4 py-2">Opted out at</th>
                  </tr>
                </thead>
                <tbody>
                  {optedOutUsers.map(u => (
                    <tr
                      key={u.userId}
                      className="border-t"
                      data-testid={`row-followup-digest-opt-out-${u.userId}`}
                    >
                      <td className="px-4 py-2 font-medium">
                        {u.fullName || <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">
                        {u.email || <span className="italic">no email on file</span>}
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">
                        {new Date(u.updatedAt).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

const ORG_TYPES = [
  { value: "hospital", label: "Hospital" },
  { value: "multi_specialty", label: "Multi-Specialty Hospital" },
  { value: "clinic", label: "Clinic" },
  { value: "nursing_home", label: "Nursing Home" },
  { value: "diagnostic_center", label: "Diagnostic Center" },
  { value: "research_center", label: "Research Center" },
];

const BRANCH_TYPES = [
  { value: "headquarters", label: "Headquarters" },
  { value: "branch", label: "Branch" },
  { value: "clinic", label: "Clinic" },
  { value: "health_center", label: "Health Center" },
  { value: "diagnostic_center", label: "Diagnostic Center" },
  { value: "warehouse", label: "Warehouse" },
];

function OrgTab() {
  const { data: org, isLoading } = useFetch<any>(["admin-org"], "/admin/org");
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<Record<string, any>>({});

  useEffect(() => {
    if (org) {
      setForm({
        orgName: org.orgName || "",
        orgType: org.orgType || "hospital",
        gstin: org.gstin || "",
        pan: org.pan || "",
        cin: org.cin || "",
        drugLicenseNo: org.drugLicenseNo || "",
        registrationNo: org.registrationNo || "",
        address: org.address || "",
        city: org.city || "",
        state: org.state || "",
        pincode: org.pincode || "",
        country: org.country || "India",
        phone: org.phone || "",
        email: org.email || "",
        website: org.website || "",
      });
    }
  }, [org]);

  const saveOrg = useMutation({
    mutationFn: (data: any) => authFetch(`${API}/admin/org`, { method: "PATCH", body: JSON.stringify(data) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin-org"] }); toast({ title: "Organisation details saved" }); },
    onError: () => { toast({ title: "Failed to save", variant: "destructive" }); },
  });

  const upd = (k: string, v: any) => setForm(p => ({ ...p, [k]: v }));

  if (isLoading) return <div className="space-y-4"><div className="h-8 w-48 bg-muted animate-pulse rounded" /><div className="h-64 bg-muted animate-pulse rounded-lg" /></div>;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Organisation Profile</CardTitle>
          <CardDescription>Legal identity, registration numbers, and contact details.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid grid-cols-3 gap-4">
            <div className="col-span-2 space-y-2">
              <Label>Organisation Name</Label>
              <Input value={form.orgName || ""} onChange={e => upd("orgName", e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Organisation Type</Label>
              <Select value={form.orgType || "hospital"} onValueChange={v => upd("orgType", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ORG_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div className="space-y-2">
              <Label>GSTIN</Label>
              <Input value={form.gstin || ""} onChange={e => upd("gstin", e.target.value)} placeholder="27AABCM1234F1Z5" />
            </div>
            <div className="space-y-2">
              <Label>PAN</Label>
              <Input value={form.pan || ""} onChange={e => upd("pan", e.target.value)} placeholder="AABCM1234F" />
            </div>
            <div className="space-y-2">
              <Label>CIN</Label>
              <Input value={form.cin || ""} onChange={e => upd("cin", e.target.value)} placeholder="U85100MH2020PTC123456" />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div className="space-y-2">
              <Label>Drug License No.</Label>
              <Input value={form.drugLicenseNo || ""} onChange={e => upd("drugLicenseNo", e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Registration No.</Label>
              <Input value={form.registrationNo || ""} onChange={e => upd("registrationNo", e.target.value)} />
            </div>
          </div>

          <hr className="my-2" />

          <div className="space-y-2">
            <Label>Address</Label>
            <Textarea value={form.address || ""} onChange={e => upd("address", e.target.value)} rows={2} />
          </div>
          <div className="grid grid-cols-4 gap-4">
            <div className="space-y-2">
              <Label>City</Label>
              <Input value={form.city || ""} onChange={e => upd("city", e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>State</Label>
              <Input value={form.state || ""} onChange={e => upd("state", e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Pincode</Label>
              <Input value={form.pincode || ""} onChange={e => upd("pincode", e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Country</Label>
              <Input value={form.country || ""} onChange={e => upd("country", e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div className="space-y-2">
              <Label>Phone</Label>
              <Input value={form.phone || ""} onChange={e => upd("phone", e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Email</Label>
              <Input value={form.email || ""} onChange={e => upd("email", e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Website</Label>
              <Input value={form.website || ""} onChange={e => upd("website", e.target.value)} />
            </div>
          </div>

          <Button onClick={() => saveOrg.mutate(form)} disabled={saveOrg.isPending}>
            {saveOrg.isPending ? "Saving..." : "Save Organisation Details"}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}

interface BranchDeps {
  branchId: number;
  totalTables: number;
  totalRows: number;
  byCategory: Record<string, { table: string; column: string; count: number }[]>;
}

const BRANCH_DEP_CLEANUP_ORDER = [
  "Auth & access",
  "OPD",
  "IPD & wards",
  "Pharmacy",
  "Inventory & assets",
  "Billing & insurance",
  "Human resources",
  "Other",
];

function BranchesTab() {
  const { data: branches = [], isLoading } = useFetch<any[]>(["admin-branches"], "/admin/branches");
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [depsBranch, setDepsBranch] = useState<any>(null);
  const [deps, setDeps] = useState<BranchDeps | null>(null);
  const [depsLoading, setDepsLoading] = useState(false);

  const loadDeps = async (b: any) => {
    setDepsBranch(b); setDeps(null); setDepsLoading(true);
    try {
      const r = await authFetch(`${API}/admin/branches/${b.id}/dependencies`);
      if (!r.ok) throw new Error("Failed to load dependencies");
      const data = await r.json();
      setDeps(data);
    } catch (e: any) {
      toast({ title: e.message || "Failed to load linked data", variant: "destructive" });
      setDepsBranch(null);
    } finally {
      setDepsLoading(false);
    }
  };

  const filtered = useMemo(() => {
    if (!search) return branches;
    const s = search.toLowerCase();
    return branches.filter((b: any) => b.name.toLowerCase().includes(s) || b.code.toLowerCase().includes(s) || (b.city || "").toLowerCase().includes(s));
  }, [branches, search]);

  const saveBranch = useMutation({
    mutationFn: (data: any) => {
      const url = editing ? `${API}/admin/branches/${editing.id}` : `${API}/admin/branches`;
      const method = editing ? "PATCH" : "POST";
      return authFetch(url, { method, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error || "Failed"); }); return r.json(); });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin-branches"] }); setDialogOpen(false); setEditing(null); setForm({}); toast({ title: editing ? "Branch updated" : "Branch created" }); },
    onError: (err: any) => { toast({ title: err.message || "Failed to save", variant: "destructive" }); },
  });

  const deleteBranch = useMutation({
    mutationFn: (id: number) =>
      authFetch(`${API}/admin/branches/${id}`, { method: "DELETE" }).then(async r => {
        if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed to delete"); }
        return r.json();
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-branches"] });
      setDialogOpen(false); setEditing(null); setForm({});
      toast({ title: "Branch deleted" });
    },
    onError: (err: any) => { toast({ title: err.message || "Failed to delete", variant: "destructive" }); },
  });

  const handleDelete = (b: any) => {
    if (!b?.id) return;
    const ok = window.confirm(`Permanently delete branch "${b.name}" (${b.code})?\n\nThis cannot be undone. If the branch is referenced by users, doctors, patients, visits, beds, or other records, the delete will be blocked — reassign them first or mark the branch inactive instead.`);
    if (!ok) return;
    deleteBranch.mutate(b.id);
  };

  const openCreate = () => { setEditing(null); setForm({ code: "", name: "", branchType: "branch", isCentralWarehouse: false, address: "", city: "", state: "", phone: "", email: "" }); setDialogOpen(true); };
  const openEdit = (b: any) => { setEditing(b); setForm({ code: b.code, name: b.name, branchType: b.branchType || "branch", isCentralWarehouse: b.isCentralWarehouse || false, address: b.address || "", city: b.city || "", state: b.state || "", phone: b.phone || "", email: b.email || "" }); setDialogOpen(true); };
  const upd = (k: string, v: any) => setForm(p => ({ ...p, [k]: v }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="relative w-72">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input placeholder="Search branches..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
        </div>
        <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Branch</Button>
      </div>

      {isLoading ? (
        <div className="space-y-2">{[1,2,3].map(i => <div key={i} className="h-16 bg-muted animate-pulse rounded-lg" />)}</div>
      ) : (
        <div className="grid gap-3">
          {filtered.map((b: any) => (
            <Card key={b.id} className="hover:shadow-sm transition-shadow group">
              <CardContent className="p-4 cursor-pointer" onClick={() => openEdit(b)}>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center">
                      <GitBranch className="h-5 w-5 text-primary" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{b.name}</span>
                        <Badge variant="outline" className="text-xs">{b.code}</Badge>
                        {b.isCentralWarehouse && <Badge variant="secondary" className="text-xs">Central Warehouse</Badge>}
                      </div>
                      <div className="flex items-center gap-3 mt-0.5 text-xs text-muted-foreground">
                        {b.city && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" />{b.city}{b.state ? `, ${b.state}` : ""}</span>}
                        {b.phone && <span className="flex items-center gap-1"><Phone className="h-3 w-3" />{b.phone}</span>}
                        <span className="flex items-center gap-1"><Users className="h-3 w-3" />{b.userCount || 0} users</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={b.isActive ? "default" : "secondary"} className="text-xs">{b.isActive ? "Active" : "Inactive"}</Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs opacity-0 group-hover:opacity-100 transition-opacity"
                      onClick={(e) => { e.stopPropagation(); loadDeps(b); }}
                      title="See what data is linked to this branch"
                      data-testid={`button-view-deps-branch-${b.id}`}
                    >
                      <Eye className="h-3.5 w-3.5 mr-1" />Linked data
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity text-destructive hover:text-destructive hover:bg-destructive/10"
                      onClick={(e) => { e.stopPropagation(); handleDelete(b); }}
                      disabled={deleteBranch.isPending}
                      title="Permanently delete branch"
                      data-testid={`button-delete-branch-${b.id}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
          {filtered.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No branches found.</p>}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing ? "Edit Branch" : "Add Branch"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Branch Code</Label><Input value={form.code || ""} onChange={e => upd("code", e.target.value)} disabled={!!editing} placeholder="BR-EAST" /></div>
              <div className="space-y-2"><Label>Branch Name</Label><Input value={form.name || ""} onChange={e => upd("name", e.target.value)} placeholder="East Wing Clinic" /></div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Branch Type</Label>
                <Select value={form.branchType || "branch"} onValueChange={v => upd("branchType", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{BRANCH_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="flex items-end gap-2 pb-1">
                <Switch checked={form.isCentralWarehouse || false} onCheckedChange={v => upd("isCentralWarehouse", v)} />
                <Label className="text-sm">Central Warehouse</Label>
              </div>
            </div>
            <div className="space-y-2"><Label>Address</Label><Textarea value={form.address || ""} onChange={e => upd("address", e.target.value)} rows={2} /></div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>City</Label><Input value={form.city || ""} onChange={e => upd("city", e.target.value)} /></div>
              <div className="space-y-2"><Label>State</Label><Input value={form.state || ""} onChange={e => upd("state", e.target.value)} /></div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Phone</Label><Input value={form.phone || ""} onChange={e => upd("phone", e.target.value)} /></div>
              <div className="space-y-2"><Label>Email</Label><Input value={form.email || ""} onChange={e => upd("email", e.target.value)} /></div>
            </div>
            {editing && (
              <div className="flex items-center gap-2">
                <Switch checked={form.isActive ?? true} onCheckedChange={v => upd("isActive", v)} />
                <Label className="text-sm">{form.isActive ? "Active" : "Inactive"}</Label>
              </div>
            )}
            <div className="flex justify-between gap-2 pt-2">
              <div className="flex gap-2">
                {editing && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => loadDeps(editing)}
                      data-testid="button-view-deps-branch-dialog"
                    >
                      <Eye className="h-4 w-4 mr-1" /> Linked data
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => handleDelete(editing)}
                      disabled={deleteBranch.isPending}
                      data-testid="button-delete-branch-dialog"
                    >
                      <Trash2 className="h-4 w-4 mr-1" />
                      {deleteBranch.isPending ? "Deleting..." : "Delete"}
                    </Button>
                  </>
                )}
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
                <Button onClick={() => saveBranch.mutate(form)} disabled={saveBranch.isPending}>{saveBranch.isPending ? "Saving..." : editing ? "Update" : "Create"}</Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Linked-data dependency inspector */}
      <Dialog open={!!depsBranch} onOpenChange={(o) => { if (!o) { setDepsBranch(null); setDeps(null); } }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Linked data for {depsBranch?.name} {depsBranch?.code ? <span className="text-muted-foreground font-normal">({depsBranch.code})</span> : null}
            </DialogTitle>
          </DialogHeader>

          {depsLoading && <p className="text-sm text-muted-foreground py-4">Scanning all tables for references…</p>}

          {!depsLoading && deps && (
            <div className="space-y-4">
              {deps.totalRows === 0 ? (
                <div className="rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-900">
                  <div className="flex items-center gap-2 font-medium mb-1"><Check className="h-4 w-4" /> Nothing is linked to this branch.</div>
                  <p>You can safely delete it.</p>
                </div>
              ) : (
                <>
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    <div className="flex items-center gap-2 font-medium">
                      <AlertTriangle className="h-4 w-4" />
                      {deps.totalRows.toLocaleString()} record(s) across {deps.totalTables} table(s) reference this branch.
                    </div>
                    <p className="mt-1">Delete is blocked until all references are removed or reassigned. Suggested cleanup order is shown below — work top to bottom.</p>
                  </div>

                  <div className="space-y-3">
                    {BRANCH_DEP_CLEANUP_ORDER.filter(cat => deps.byCategory[cat]?.length).map((cat, idx) => {
                      const items = deps.byCategory[cat];
                      const catTotal = items.reduce((a, x) => a + x.count, 0);
                      return (
                        <div key={cat} className="rounded-lg border bg-card">
                          <div className="flex items-center justify-between px-3 py-2 border-b bg-muted/40">
                            <div className="flex items-center gap-2">
                              <Badge variant="secondary" className="text-xs">Step {idx + 1}</Badge>
                              <span className="font-medium text-sm">{cat}</span>
                            </div>
                            <span className="text-xs text-muted-foreground">{catTotal.toLocaleString()} record(s) · {items.length} table(s)</span>
                          </div>
                          <div className="p-2 grid grid-cols-2 gap-1 text-xs">
                            {items.map(it => (
                              <div key={`${it.table}.${it.column}`} className="flex items-center justify-between px-2 py-1 rounded hover:bg-muted/40">
                                <span className="font-mono text-muted-foreground truncate" title={`${it.table}.${it.column}`}>{it.table}</span>
                                <span className="font-medium tabular-nums">{it.count.toLocaleString()}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900 space-y-1.5">
                    <p className="font-medium">How to clean up</p>
                    <ol className="list-decimal pl-4 space-y-0.5">
                      <li><strong>Auth & access</strong> — reassign users to another branch (Users tab), end sessions, remove branch–entity links.</li>
                      <li><strong>OPD / IPD / Pharmacy</strong> — close out open visits, discharge admissions, and either move historical records to another branch or archive the branch instead of deleting.</li>
                      <li><strong>Inventory & assets</strong> — transfer remaining stock to another branch (Inventory → Stock Transfers), close open POs/GRNs/indents, then remove ledger entries.</li>
                      <li><strong>Billing & insurance</strong> — settle or void open bills, claims, pre-auths and partner transactions.</li>
                      <li><strong>Human resources</strong> — reassign employees, close payroll and attendance for this branch.</li>
                      <li><strong>Other</strong> — clean up budgets, counters, alerts and remaining miscellaneous rows.</li>
                    </ol>
                    <p className="pt-1">If you don't actually need to remove historical data, the safer choice is to mark the branch <strong>Inactive</strong> — it keeps the audit trail intact and hides it from day-to-day workflows.</p>
                  </div>
                </>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t">
                <Button variant="outline" onClick={() => { setDepsBranch(null); setDeps(null); }}>Close</Button>
                {deps.totalRows === 0 && (
                  <Button variant="destructive" onClick={() => { const b = depsBranch; setDepsBranch(null); setDeps(null); handleDelete(b); }}>
                    <Trash2 className="h-4 w-4 mr-1" /> Delete now
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface AdminNotificationPrefs {
  followupDigestEmail: boolean;
  healthDropDigestEmail: boolean;
  healthDropThreshold: number | null;
  healthDropThresholdDefault: number;
  overrideDigestEmail: boolean;
  alertDigestEmail: boolean;
  updatedAt: string | null;
  updatedBy: { userId: number; username: string | null; fullName: string | null } | null;
}

function AdminUserNotificationPrefs({ userId, username }: { userId: number; username: string }) {
  const { toast } = useToast();
  const [prefs, setPrefs] = useState<AdminNotificationPrefs | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingFollowup, setSavingFollowup] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setPrefs(null);
    setLoadError(null);
    (async () => {
      try {
        const r = await authFetch(`${API}/admin/users/${userId}/notification-prefs`);
        if (!r.ok) {
          if (!cancelled) setLoadError(r.status === 403 ? "Not allowed" : "Failed to load");
          return;
        }
        const data = (await r.json()) as Partial<AdminNotificationPrefs>;
        if (!cancelled) {
          setPrefs({
            followupDigestEmail: data.followupDigestEmail !== false,
            healthDropDigestEmail: data.healthDropDigestEmail !== false,
            healthDropThreshold:
              data.healthDropThreshold == null ? null : Number(data.healthDropThreshold),
            healthDropThresholdDefault: data.healthDropThresholdDefault ?? 5,
            overrideDigestEmail: data.overrideDigestEmail !== false,
            alertDigestEmail: data.alertDigestEmail !== false,
            updatedAt: data.updatedAt ?? null,
            updatedBy: data.updatedBy ?? null,
          });
        }
      } catch {
        if (!cancelled) setLoadError("Failed to load");
      }
    })();
    return () => { cancelled = true; };
  }, [userId]);

  const onFollowupChange = async (next: boolean) => {
    if (!prefs) return;
    const prev = prefs;
    setPrefs({ ...prefs, followupDigestEmail: next });
    setSavingFollowup(true);
    try {
      const r = await authFetch(`${API}/admin/users/${userId}/notification-prefs`, {
        method: "PATCH",
        body: JSON.stringify({ followupDigestEmail: next }),
      });
      if (!r.ok) throw new Error("save failed");
      const data = (await r.json()) as Partial<AdminNotificationPrefs>;
      // Refetch so the "Last changed by …" line reflects the new
      // actor (the PATCH response doesn't include updatedBy).
      let refreshedUpdatedBy = prev.updatedBy;
      try {
        const back = await authFetch(`${API}/admin/users/${userId}/notification-prefs`);
        if (back.ok) {
          const refreshed = (await back.json()) as Partial<AdminNotificationPrefs>;
          refreshedUpdatedBy = refreshed.updatedBy ?? null;
        }
      } catch { /* keep previous */ }
      setPrefs({
        ...prev,
        followupDigestEmail: data.followupDigestEmail !== false,
        updatedAt: data.updatedAt ?? prev.updatedAt,
        updatedBy: refreshedUpdatedBy,
      });
      toast({
        title: "Saved",
        description: next
          ? `${username} will receive the daily follow-up email digest.`
          : `${username} will no longer receive the daily follow-up email digest.`,
      });
    } catch {
      setPrefs(prev);
      toast({ title: "Error", description: "Failed to save preference.", variant: "destructive" });
    } finally {
      setSavingFollowup(false);
    }
  };

  return (
    <div className="border-t pt-3 mt-1" data-testid="admin-user-notification-prefs">
      <p className="text-sm font-medium mb-2">Notification Preferences</p>
      {loadError ? (
        <p className="text-xs text-muted-foreground">{loadError}</p>
      ) : (
        <div className="flex items-start justify-between gap-3">
          <div className="flex-1">
            <p className="text-sm">Daily Follow-up Email Digest</p>
            <p className="text-xs text-muted-foreground">
              Mute or restore this user's daily follow-up email digest. Mirrors the
              toggle they see in Settings → Notifications.
            </p>
            {prefs?.updatedBy && (
              <p
                className="text-xs text-muted-foreground mt-1"
                data-testid="text-admin-followup-last-changed"
              >
                Last changed by{" "}
                {prefs.updatedBy.fullName || prefs.updatedBy.username || `user #${prefs.updatedBy.userId}`}
                {prefs.updatedAt
                  ? ` on ${new Date(prefs.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
                  : ""}
              </p>
            )}
          </div>
          <Switch
            checked={prefs?.followupDigestEmail ?? true}
            disabled={prefs === null || savingFollowup}
            onCheckedChange={onFollowupChange}
            data-testid="switch-admin-followup-digest-email"
          />
        </div>
      )}
    </div>
  );
}

function UsersTab() {
  const { data: users = [], isLoading } = useFetch<any[]>(["admin-users"], "/admin/users");
  const { data: branches = [] } = useFetch<any[]>(["admin-branches"], "/admin/branches");
  const { data: roles = [] } = useFetch<any[]>(["admin-roles"], "/admin/roles");
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [resetUser, setResetUser] = useState<any>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const filtered = useMemo(() => {
    let list = users;
    if (search) { const s = search.toLowerCase(); list = list.filter((u: any) => u.fullName.toLowerCase().includes(s) || u.username.toLowerCase().includes(s) || (u.email || "").toLowerCase().includes(s)); }
    if (roleFilter !== "all") list = list.filter((u: any) => u.role === roleFilter);
    return list;
  }, [users, search, roleFilter]);

  const saveUser = useMutation({
    mutationFn: (data: any) => {
      const url = editing ? `${API}/admin/users/${editing.id}` : `${API}/admin/users`;
      const method = editing ? "PATCH" : "POST";
      return authFetch(url, { method, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error || "Failed"); }); return r.json(); });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin-users"] }); setDialogOpen(false); setEditing(null); setForm({}); toast({ title: editing ? "User updated" : "User created" }); },
    onError: (err: any) => { toast({ title: err.message || "Failed to save", variant: "destructive" }); },
  });

  const resetPasswordMut = useMutation({
    mutationFn: ({ id, newPassword }: { id: number; newPassword: string }) =>
      authFetch(`${API}/admin/users/${id}/reset-password`, { method: "POST", body: JSON.stringify({ newPassword }) }).then(r => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => { setResetOpen(false); setResetUser(null); setNewPassword(""); toast({ title: "Password reset successfully" }); },
    onError: () => { toast({ title: "Failed to reset password", variant: "destructive" }); },
  });

  const openCreate = () => { setEditing(null); setForm({ username: "", password: "", fullName: "", email: "", phone: "", role: "receptionist", branchId: undefined }); setDialogOpen(true); };
  const openEdit = (u: any) => { setEditing(u); setForm({ fullName: u.fullName, email: u.email || "", phone: u.phone || "", role: u.role, branchId: u.branchId || undefined, isActive: u.isActive }); setDialogOpen(true); };
  const openReset = (u: any) => { setResetUser(u); setNewPassword(""); setResetOpen(true); };
  const upd = (k: string, v: any) => setForm(p => ({ ...p, [k]: v }));

  const ROLE_COLORS: Record<string, string> = {
    org_admin: "bg-red-50 text-red-700 border-red-200",
    branch_admin: "bg-orange-50 text-orange-700 border-orange-200",
    branch_manager: "bg-orange-50 text-orange-600 border-orange-200",
    billing_manager: "bg-pink-50 text-pink-700 border-pink-200",
    compliance_officer: "bg-slate-50 text-slate-700 border-slate-200",
    doctor: "bg-blue-50 text-blue-700 border-blue-200",
    nurse: "bg-green-50 text-green-700 border-green-200",
    receptionist: "bg-purple-50 text-purple-700 border-purple-200",
    pharmacist: "bg-teal-50 text-teal-700 border-teal-200",
    pharmacy_manager: "bg-teal-50 text-teal-800 border-teal-300",
    senior_pharmacist: "bg-teal-50 text-teal-600 border-teal-200",
    pharmacy_technician: "bg-emerald-50 text-emerald-700 border-emerald-200",
    billing_cashier: "bg-pink-50 text-pink-600 border-pink-200",
    auditor: "bg-gray-50 text-gray-700 border-gray-200",
    lab_tech: "bg-cyan-50 text-cyan-700 border-cyan-200",
    store_keeper: "bg-amber-50 text-amber-700 border-amber-200",
    accountant: "bg-indigo-50 text-indigo-700 border-indigo-200",
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="relative w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search users..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
          </div>
          <Select value={roleFilter} onValueChange={setRoleFilter}>
            <SelectTrigger className="w-44"><SelectValue placeholder="All Roles" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Roles</SelectItem>
              {(roles as any[]).map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add User</Button>
      </div>

      {isLoading ? (
        <div className="space-y-2">{[1,2,3].map(i => <div key={i} className="h-14 bg-muted animate-pulse rounded-lg" />)}</div>
      ) : (
        <div className="border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr className="text-left">
                <th className="px-4 py-2.5 font-medium text-muted-foreground">User</th>
                <th className="px-4 py-2.5 font-medium text-muted-foreground">Role</th>
                <th className="px-4 py-2.5 font-medium text-muted-foreground">Branch</th>
                <th className="px-4 py-2.5 font-medium text-muted-foreground">Status</th>
                <th className="px-4 py-2.5 font-medium text-muted-foreground">Last Login</th>
                <th className="px-4 py-2.5 font-medium text-muted-foreground text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {filtered.map((u: any) => (
                <tr key={u.id} className="hover:bg-muted/30">
                  <td className="px-4 py-2.5">
                    <div>
                      <p className="font-medium">{u.fullName}</p>
                      <p className="text-xs text-muted-foreground">@{u.username}{u.email ? ` / ${u.email}` : ""}</p>
                    </div>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${ROLE_COLORS[u.role] || "bg-gray-50 text-gray-700 border-gray-200"}`}>
                      <ShieldCheck className="h-3 w-3 mr-1" />
                      {u.role.replace(/_/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">{u.branchName || "All"}</td>
                  <td className="px-4 py-2.5">
                    <Badge variant={u.isActive ? "default" : "secondary"} className="text-xs">{u.isActive ? "Active" : "Inactive"}</Badge>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-muted-foreground">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : "Never"}</td>
                  <td className="px-4 py-2.5 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => openEdit(u)}><Pencil className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => openReset(u)}><KeyRound className="h-3.5 w-3.5" /></Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && <p className="text-sm text-muted-foreground text-center py-8">No users found.</p>}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>{editing ? "Edit User" : "Add User"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            {!editing && (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2"><Label>Username</Label><Input value={form.username || ""} onChange={e => upd("username", e.target.value)} placeholder="john.doe" /></div>
                <div className="space-y-2">
                  <Label>Password</Label>
                  <div className="relative">
                    <Input type={showPassword ? "text" : "password"} value={form.password || ""} onChange={e => upd("password", e.target.value)} placeholder="Strong password" />
                    <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2" onClick={() => setShowPassword(!showPassword)}>
                      {showPassword ? <EyeOff className="h-4 w-4 text-muted-foreground" /> : <Eye className="h-4 w-4 text-muted-foreground" />}
                    </button>
                  </div>
                  <PasswordPolicyHint password={form.password || ""} />
                </div>
              </div>
            )}
            <div className="space-y-2"><Label>Full Name</Label><Input value={form.fullName || ""} onChange={e => upd("fullName", e.target.value)} /></div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2"><Label>Email</Label><Input value={form.email || ""} onChange={e => upd("email", e.target.value)} /></div>
              <div className="space-y-2"><Label>Phone</Label><Input value={form.phone || ""} onChange={e => upd("phone", e.target.value)} /></div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Role</Label>
                <Select value={form.role || "receptionist"} onValueChange={v => upd("role", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>{(roles as any[]).map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Branch</Label>
                <Select value={form.branchId?.toString() || "none"} onValueChange={v => upd("branchId", v === "none" ? null : parseInt(v))}>
                  <SelectTrigger><SelectValue placeholder="All Branches" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">All Branches</SelectItem>
                    {(branches as any[]).map(b => <SelectItem key={b.id} value={b.id.toString()}>{b.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {editing && (
              <div className="flex items-center gap-2">
                <Switch checked={form.isActive ?? true} onCheckedChange={v => upd("isActive", v)} />
                <Label className="text-sm">{form.isActive ? "Active" : "Inactive"}</Label>
              </div>
            )}
            {editing && (
              <AdminUserNotificationPrefs userId={editing.id} username={editing.username} />
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button onClick={() => saveUser.mutate(form)} disabled={saveUser.isPending}>{saveUser.isPending ? "Saving..." : editing ? "Update" : "Create"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Reset Password</DialogTitle></DialogHeader>
          {resetUser && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">Set a new password for <strong>{resetUser.fullName}</strong> (@{resetUser.username}).</p>
              <div className="space-y-2">
                <Label>New Password</Label>
                <div className="relative">
                  <Input type={showPassword ? "text" : "password"} value={newPassword} onChange={e => setNewPassword(e.target.value)} placeholder="Strong password" />
                  <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2" onClick={() => setShowPassword(!showPassword)}>
                    {showPassword ? <EyeOff className="h-4 w-4 text-muted-foreground" /> : <Eye className="h-4 w-4 text-muted-foreground" />}
                  </button>
                </div>
                <PasswordPolicyHint password={newPassword} />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setResetOpen(false)}>Cancel</Button>
                <Button onClick={() => resetPasswordMut.mutate({ id: resetUser.id, newPassword })} disabled={resetPasswordMut.isPending || !passwordMeetsPolicy(newPassword)}>
                  {resetPasswordMut.isPending ? "Resetting..." : "Reset Password"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DepartmentsTab() {
  const { data: departments = [], isLoading } = useFetch<any[]>(["admin-departments"], "/admin/departments");
  const { toast } = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [form, setForm] = useState<Record<string, any>>({});

  const filtered = useMemo(() => {
    if (!search) return departments;
    const s = search.toLowerCase();
    return departments.filter((d: any) => d.name.toLowerCase().includes(s) || (d.description || "").toLowerCase().includes(s));
  }, [departments, search]);

  const saveDept = useMutation({
    mutationFn: (data: any) => {
      const url = editing ? `${API}/admin/departments/${editing.id}` : `${API}/admin/departments`;
      const method = editing ? "PATCH" : "POST";
      return authFetch(url, { method, body: JSON.stringify(data) }).then(r => { if (!r.ok) return r.json().then(e => { throw new Error(e.error || "Failed"); }); return r.json(); });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["admin-departments"] }); setDialogOpen(false); setEditing(null); setForm({}); toast({ title: editing ? "Department updated" : "Department created" }); },
    onError: (err: any) => { toast({ title: err.message || "Failed to save", variant: "destructive" }); },
  });

  const deleteDept = useMutation({
    mutationFn: (id: number) =>
      authFetch(`${API}/admin/departments/${id}`, { method: "DELETE" }).then(async r => {
        if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || "Failed to delete"); }
        return r.json();
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-departments"] });
      setDialogOpen(false); setEditing(null); setForm({});
      toast({ title: "Department deleted" });
    },
    onError: (err: any) => { toast({ title: err.message || "Failed to delete", variant: "destructive" }); },
  });

  const handleDelete = (d: any) => {
    if (!d?.id) return;
    const ok = window.confirm(`Permanently delete department "${d.name}"?\n\nThis cannot be undone. If the department is referenced by doctors or employees, the delete will be blocked — reassign them first or mark it inactive instead.`);
    if (!ok) return;
    deleteDept.mutate(d.id);
  };

  const openCreate = () => { setEditing(null); setForm({ name: "", description: "" }); setDialogOpen(true); };
  const openEdit = (d: any) => { setEditing(d); setForm({ name: d.name, description: d.description || "", isActive: d.isActive }); setDialogOpen(true); };

  const activeCount = departments.filter((d: any) => d.isActive).length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="relative w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search departments..." value={search} onChange={e => setSearch(e.target.value)} className="pl-9" />
          </div>
          <span className="text-xs text-muted-foreground">{activeCount} active / {departments.length} total</span>
        </div>
        <Button size="sm" onClick={openCreate}><Plus className="h-4 w-4 mr-1" /> Add Department</Button>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-3 gap-3">{[1,2,3,4,5,6].map(i => <div key={i} className="h-20 bg-muted animate-pulse rounded-lg" />)}</div>
      ) : (
        <div className="grid grid-cols-3 gap-3">
          {filtered.map((d: any) => (
            <Card key={d.id} className={`hover:shadow-sm transition-shadow group ${!d.isActive ? "opacity-60" : ""}`}>
              <CardContent className="p-4 cursor-pointer" onClick={() => openEdit(d)}>
                <div className="flex items-center justify-between mb-1">
                  <span className="font-medium text-sm">{d.name}</span>
                  <div className="flex items-center gap-1">
                    {d.isActive ? <Check className="h-3.5 w-3.5 text-green-600" /> : <X className="h-3.5 w-3.5 text-muted-foreground" />}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity text-destructive hover:text-destructive hover:bg-destructive/10"
                      onClick={(e) => { e.stopPropagation(); handleDelete(d); }}
                      disabled={deleteDept.isPending}
                      title="Permanently delete department"
                      data-testid={`button-delete-department-${d.id}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground line-clamp-2">{d.description || "No description"}</p>
              </CardContent>
            </Card>
          ))}
          {filtered.length === 0 && <p className="text-sm text-muted-foreground text-center py-8 col-span-3">No departments found.</p>}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{editing ? "Edit Department" : "Add Department"}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2"><Label>Department Name</Label><Input value={form.name || ""} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} placeholder="Dermatology" /></div>
            <div className="space-y-2"><Label>Description</Label><Textarea value={form.description || ""} onChange={e => setForm(p => ({ ...p, description: e.target.value }))} rows={2} /></div>
            {editing && (
              <div className="flex items-center gap-2">
                <Switch checked={form.isActive ?? true} onCheckedChange={v => setForm(p => ({ ...p, isActive: v }))} />
                <Label className="text-sm">{form.isActive ? "Active" : "Inactive"}</Label>
              </div>
            )}
            <div className="flex justify-between gap-2 pt-2">
              <div>
                {editing && (
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => handleDelete(editing)}
                    disabled={deleteDept.isPending}
                    data-testid="button-delete-department-dialog"
                  >
                    <Trash2 className="h-4 w-4 mr-1" />
                    {deleteDept.isPending ? "Deleting..." : "Delete"}
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
                <Button onClick={() => saveDept.mutate(form)} disabled={saveDept.isPending}>{saveDept.isPending ? "Saving..." : editing ? "Update" : "Create"}</Button>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface DigestSettings {
  enabled: boolean;
  frequency: "off" | "hourly" | "daily" | "weekly";
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
  lastSentAt: string | null;
  lastPeriodId: string | null;
  updatedAt: string | null;
  extraRecipients: string[];
  excludedRecipients: string[];
  immediateEmailThreshold: number;
}

type RecipientDropReason = "empty" | "malformed" | "duplicate" | "cap";

interface DroppedRecipient {
  value: string;
  reason: RecipientDropReason;
}

interface RecipientValidationReport {
  accepted: string[];
  dropped: DroppedRecipient[];
}

// PATCH /admin/alert-digest-settings echoes the saved settings and, when
// the recipients list was edited, a per-entry validation report.
type DigestSaveResponse = DigestSettings & {
  extraRecipientsReport?: RecipientValidationReport;
};

const RECIPIENT_DROP_LABELS: Record<RecipientDropReason, string> = {
  empty: "empty",
  malformed: "invalid email",
  duplicate: "duplicate",
  cap: "over the 50-address limit",
};

const TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Africa/Johannesburg",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
];

const WEEKDAYS = [
  { value: 0, label: "Sunday" },
  { value: 1, label: "Monday" },
  { value: 2, label: "Tuesday" },
  { value: 3, label: "Wednesday" },
  { value: 4, label: "Thursday" },
  { value: 5, label: "Friday" },
  { value: 6, label: "Saturday" },
];

function AlertDigestTab() {
  const { data, isLoading, error } = useQuery<DigestSettings>({
    queryKey: ["admin-alert-digest-settings"],
    queryFn: async () => {
      const r = await authFetch(`${API}/admin/alert-digest-settings`);
      if (r.status === 401 || r.status === 403) {
        throw new Error("You don't have permission to view alert digest settings. Sign in as an org or super admin.");
      }
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load settings (HTTP ${r.status}).`);
      }
      return r.json();
    },
    retry: false,
  });
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<Partial<DigestSettings>>({});
  const [recipientsText, setRecipientsText] = useState<string>("");
  const [recipientsTouched, setRecipientsTouched] = useState(false);
  const [recipientsReport, setRecipientsReport] =
    useState<RecipientValidationReport | null>(null);

  useEffect(() => {
    if (data) {
      setForm({});
      setRecipientsText((data.extraRecipients ?? []).join(", "));
      setRecipientsTouched(false);
    }
  }, [data]);

  const merged: DigestSettings | null = useMemo(() => {
    if (!data) return null;
    return { ...data, ...form };
  }, [data, form]);

  const save = useMutation({
    mutationFn: async (patch: Partial<DigestSettings>) => {
      const r = await authFetch(`${API}/admin/alert-digest-settings`, {
        method: "PATCH",
        headers: getAuthHeaders(),
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Failed to save");
      return r.json() as Promise<DigestSaveResponse>;
    },
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["admin-alert-digest-settings"] });
      setForm({});
      setRecipientsTouched(false);
      setRecipientsReport(res.extraRecipientsReport ?? null);
      const report = res.extraRecipientsReport;
      if (report && report.dropped.length > 0) {
        toast({
          title: "Saved with skipped entries",
          description: `${report.accepted.length} recipient${report.accepted.length === 1 ? "" : "s"} saved, ${report.dropped.length} skipped.`,
        });
      } else {
        toast({ title: "Saved", description: "Alert digest settings updated." });
      }
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const sendNow = useMutation({
    mutationFn: async () => {
      const r = await authFetch(`${API}/admin/alert-digest-settings/send-now`, {
        method: "POST",
        headers: getAuthHeaders(),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Send failed");
      return r.json() as Promise<{ status: string; alertCount: number; recipientCount: number }>;
    },
    onSuccess: (r) => {
      const desc = r.status === "sent"
        ? `Sent to ${r.recipientCount} recipient(s); ${r.alertCount} alert(s).`
        : `Skipped: ${r.status.replace(/^skipped_/, "").replace(/_/g, " ")}.`;
      toast({ title: r.status === "sent" ? "Digest sent" : "Digest not sent", description: desc });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Live "what would the next scheduled digest look like" preview. Driven by
  // the merged form state so admins see the next-send timestamp and email
  // body update as they tweak the cadence — without committing changes or
  // triggering an actual send.
  const previewQuery = useQuery<DigestPreviewData>({
    queryKey: [
      "admin-alert-digest-preview",
      merged?.enabled,
      merged?.frequency,
      merged?.hourOfDay,
      merged?.minuteOfHour,
      merged?.dayOfWeek,
      merged?.timezone,
      // Recipient-related edits feed the live recipient list. Extras come
      // from the (possibly-unsaved) textarea; exclusions from the saved
      // settings since this tab has no opt-out editor.
      recipientsText,
      (merged?.excludedRecipients ?? []).join(","),
    ],
    enabled: !!merged,
    queryFn: async () => {
      const params = new URLSearchParams();
      if (merged) {
        params.set("enabled", String(merged.enabled));
        params.set("frequency", merged.frequency);
        params.set("hourOfDay", String(merged.hourOfDay));
        params.set("minuteOfHour", String(merged.minuteOfHour));
        params.set("dayOfWeek", String(merged.dayOfWeek));
        params.set("timezone", merged.timezone);
        // Send the live extras (parsed from the textarea) and the saved
        // exclusion list so the resolved recipient list reflects what
        // the next digest would actually deliver to.
        params.set("extraRecipients", recipientsText);
        params.set(
          "excludedRecipients",
          (merged.excludedRecipients ?? []).join(","),
        );
      }
      const r = await authFetch(
        `${API}/admin/alert-digest-settings/preview?${params.toString()}`,
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load preview (HTTP ${r.status}).`);
      }
      return r.json();
    },
    retry: false,
    // Background refresh covers the "next send" timestamp gracefully crossing
    // a minute boundary while the admin is still editing.
    refetchInterval: 60_000,
  });
  const [bodyOpen, setBodyOpen] = useState(false);

  if (isLoading) {
    return <div className="h-48 bg-muted animate-pulse rounded-lg" />;
  }
  if (error || !merged) {
    return (
      <Card data-testid="card-alert-digest-error">
        <CardHeader>
          <CardTitle>Admin Alert Email Digest</CardTitle>
          <CardDescription className="text-destructive">
            {error instanceof Error ? error.message : "Could not load alert digest settings."}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const parseRecipients = (text: string): string[] =>
    text.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);

  const handleSave = () => {
    const patch: Partial<DigestSettings> = { ...form };
    if (recipientsTouched) {
      patch.extraRecipients = parseRecipients(recipientsText);
    }
    if (Object.keys(patch).length === 0) {
      toast({ title: "No changes", description: "Nothing to save." });
      return;
    }
    save.mutate(patch);
  };

  return (
    <Card data-testid="card-alert-digest-settings">
      <CardHeader>
        <CardTitle>Admin Alert Email Digest</CardTitle>
        <CardDescription>
          Choose when (and how often) the active-alerts email is sent to org and super admins. Changes take effect within a minute without an API restart.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex items-center justify-between" data-testid="toggle-digest-enabled">
          <div>
            <p className="font-medium">Enable digest emails</p>
            <p className="text-sm text-muted-foreground">When off, no scheduled digests are sent. You can still send a test below.</p>
          </div>
          <Switch
            checked={merged.enabled}
            onCheckedChange={(v) => setForm((p) => ({ ...p, enabled: v }))}
            data-testid="switch-digest-enabled"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Frequency</Label>
            <Select
              value={merged.frequency}
              onValueChange={(v) => setForm((p) => ({ ...p, frequency: v as DigestSettings["frequency"] }))}
            >
              <SelectTrigger data-testid="select-digest-frequency"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="off">Off (disabled)</SelectItem>
                <SelectItem value="hourly">Hourly</SelectItem>
                <SelectItem value="daily">Daily</SelectItem>
                <SelectItem value="weekly">Weekly</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Hourly fires once per hour at the configured minute. Daily fires once a day at the configured time. Weekly fires on the configured weekday and time.
            </p>
          </div>

          <div className="space-y-2">
            <Label>Timezone</Label>
            <Select
              value={merged.timezone}
              onValueChange={(v) => setForm((p) => ({ ...p, timezone: v }))}
            >
              <SelectTrigger data-testid="select-digest-timezone"><SelectValue /></SelectTrigger>
              <SelectContent>
                {TIMEZONES.map((tz) => <SelectItem key={tz} value={tz}>{tz}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {merged.frequency !== "hourly" && (
            <div className="space-y-2">
              <Label>Hour of day (0–23)</Label>
              <Input
                type="number" min={0} max={23}
                value={merged.hourOfDay}
                onChange={(e) => setForm((p) => ({ ...p, hourOfDay: parseInt(e.target.value || "0", 10) }))}
                data-testid="input-digest-hour"
              />
            </div>
          )}

          <div className="space-y-2">
            <Label>Minute (0–59)</Label>
            <Input
              type="number" min={0} max={59}
              value={merged.minuteOfHour}
              onChange={(e) => setForm((p) => ({ ...p, minuteOfHour: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-digest-minute"
            />
          </div>

          {merged.frequency === "weekly" && (
            <div className="space-y-2">
              <Label>Day of week</Label>
              <Select
                value={String(merged.dayOfWeek)}
                onValueChange={(v) => setForm((p) => ({ ...p, dayOfWeek: parseInt(v, 10) }))}
              >
                <SelectTrigger data-testid="select-digest-weekday"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {WEEKDAYS.map((d) => <SelectItem key={d.value} value={String(d.value)}>{d.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <div className="space-y-2">
          <Label>Additional recipients</Label>
          <Textarea
            value={recipientsText}
            onChange={(e) => { setRecipientsText(e.target.value); setRecipientsTouched(true); setRecipientsReport(null); }}
            placeholder="oncall@example.com, ops-mailing-list@example.com"
            rows={3}
            data-testid="textarea-digest-recipients"
          />
          <p className="text-xs text-muted-foreground">
            Comma-, semicolon- or newline-separated email addresses. These are added to the auto-resolved org and super admin recipients (de-duplicated). Useful for on-call mailing lists, Slack-to-email bridges, or external stakeholders without admin accounts.
          </p>
          {recipientsReport && (
            <div
              className="rounded-md border bg-muted/40 px-3 py-2 text-xs space-y-1"
              data-testid="recipients-validation-report"
              aria-live="polite"
            >
              <p className="font-medium text-foreground" data-testid="text-recipients-summary">
                {recipientsReport.accepted.length} saved
                {recipientsReport.dropped.length > 0
                  ? `, ${recipientsReport.dropped.length} skipped`
                  : ""}
              </p>
              {recipientsReport.dropped.length > 0 && (
                <ul className="list-disc pl-4 text-muted-foreground" data-testid="list-recipients-skipped">
                  {recipientsReport.dropped.map((d, i) => (
                    <li key={`${d.value}-${i}`}>
                      <span className="font-mono">{d.value || "(blank)"}</span>
                      {" — "}
                      {RECIPIENT_DROP_LABELS[d.reason]}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="space-y-2">
          <Label>High-value override email threshold</Label>
          <Input
            type="number"
            min={0}
            step="0.01"
            value={Number.isFinite(merged.immediateEmailThreshold) ? merged.immediateEmailThreshold : 0}
            onChange={(e) => {
              const raw = e.target.value;
              const n = raw === "" ? 0 : Number(raw);
              setForm((p) => ({ ...p, immediateEmailThreshold: Number.isFinite(n) && n >= 0 ? n : 0 }));
            }}
            data-testid="input-digest-immediate-threshold"
          />
          <p className="text-xs text-muted-foreground">
            When an AP three-way-match override is approved on an invoice whose total exceeds this amount, finance leads receive an email immediately instead of waiting for the next digest. Set to <strong>0</strong> to disable the immediate email and rely on the digest only. Recipients reuse the digest&rsquo;s finance-lead and additional-recipient lists. This threshold is <strong>specific to your organisation</strong> &mdash; other orgs set their own.
          </p>
        </div>

        <DigestPreviewPanel
          merged={merged}
          previewQuery={previewQuery}
          bodyOpen={bodyOpen}
          setBodyOpen={setBodyOpen}
        />

        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            onClick={handleSave}
            disabled={save.isPending || (Object.keys(form).length === 0 && !recipientsTouched)}
            data-testid="button-save-digest"
          >
            {save.isPending ? "Saving..." : "Save settings"}
          </Button>
          <Button
            variant="outline"
            onClick={() => sendNow.mutate()}
            disabled={sendNow.isPending}
            data-testid="button-send-digest-now"
          >
            <Send className="h-3.5 w-3.5 mr-1.5" />
            {sendNow.isPending ? "Sending..." : "Send test now"}
          </Button>
        </div>

        <DigestHistoryPanel />
      </CardContent>
    </Card>
  );
}

interface DigestAuditChange {
  from: unknown;
  to: unknown;
}

interface DigestAuditEntry {
  id: number;
  actorUserId: number | null;
  actorEmail: string | null;
  actorName: string | null;
  changes: Record<string, DigestAuditChange>;
  createdAt: string;
}

const DIGEST_FIELD_LABELS: Record<string, string> = {
  enabled: "Enabled",
  frequency: "Frequency",
  hourOfDay: "Hour of day",
  minuteOfHour: "Minute",
  dayOfWeek: "Day of week",
  timezone: "Timezone",
  extraRecipients: "Additional recipients",
  excludedRecipients: "Opt-out recipients",
  immediateEmailThreshold: "Override email threshold",
};

function formatDigestValue(field: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) {
    return value.length === 0 ? "(none)" : (value as unknown[]).join(", ");
  }
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (field === "dayOfWeek" && typeof value === "number") {
    return WEEKDAYS.find((d) => d.value === value)?.label ?? String(value);
  }
  return String(value);
}

function formatDigestActor(entry: DigestAuditEntry): string {
  if (entry.actorName && entry.actorEmail) {
    return `${entry.actorName} (${entry.actorEmail})`;
  }
  return entry.actorName || entry.actorEmail || "Unknown user";
}

function formatDigestTimestamp(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

const DIGEST_HISTORY_PAGE_SIZE = 20;

function DigestHistoryPanel() {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const offset = page * DIGEST_HISTORY_PAGE_SIZE;
  const { data, isLoading, error, refetch, isFetching } = useQuery<{
    entries: DigestAuditEntry[];
    total: number;
    limit: number;
    offset: number;
  }>({
    queryKey: ["admin-alert-digest-audit", offset],
    queryFn: async () => {
      const r = await authFetch(
        `${API}/admin/alert-digest-settings/audit?limit=${DIGEST_HISTORY_PAGE_SIZE}&offset=${offset}`,
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load history (HTTP ${r.status}).`);
      }
      return r.json();
    },
    enabled: open,
    retry: false,
  });

  const entries = data?.entries ?? [];
  const total = data?.total ?? 0;
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = offset + entries.length;
  const hasOlder = rangeEnd < total;
  const hasNewer = page > 0;

  return (
    <div className="rounded-md border bg-muted/30 p-4" data-testid="panel-digest-history">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center justify-between gap-2">
          <CollapsibleTrigger
            className="flex items-center gap-1.5 text-sm font-medium text-foreground hover:underline"
            data-testid="button-toggle-digest-history"
          >
            <History className="h-4 w-4" />
            {open ? "Hide change history" : "Show change history"}
          </CollapsibleTrigger>
          {open && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => refetch()}
              disabled={isFetching}
              data-testid="button-refresh-digest-history"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground mt-1">
          Who changed the digest settings (recipients, schedule, opt-out list and thresholds) and when.
        </p>
        <CollapsibleContent className="mt-3 space-y-3">
          {isLoading ? (
            <div className="h-16 bg-muted animate-pulse rounded" data-testid="loading-digest-history" />
          ) : error ? (
            <p className="text-xs text-destructive" data-testid="text-digest-history-error">
              {error instanceof Error ? error.message : "Could not load history."}
            </p>
          ) : entries.length === 0 ? (
            <p className="text-xs text-muted-foreground" data-testid="text-digest-history-empty">
              No changes recorded yet.
            </p>
          ) : (
            <>
              <ul className="space-y-3" data-testid="list-digest-history">
                {entries.map((entry) => (
                  <li
                    key={entry.id}
                    className="rounded border bg-background p-3 text-sm"
                    data-testid={`digest-history-entry-${entry.id}`}
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium" data-testid={`digest-history-actor-${entry.id}`}>
                        {formatDigestActor(entry)}
                      </span>
                      <span className="text-xs text-muted-foreground" data-testid={`digest-history-time-${entry.id}`}>
                        {formatDigestTimestamp(entry.createdAt)}
                      </span>
                    </div>
                    <ul className="mt-2 space-y-1">
                      {Object.entries(entry.changes).map(([field, change]) => (
                        <li key={field} className="text-xs text-muted-foreground">
                          <span className="font-medium text-foreground">
                            {DIGEST_FIELD_LABELS[field] ?? field}:
                          </span>{" "}
                          <span className="line-through opacity-70">
                            {formatDigestValue(field, change.from)}
                          </span>{" "}
                          <ChevronRight className="inline h-3 w-3" />{" "}
                          <span className="text-foreground">
                            {formatDigestValue(field, change.to)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between gap-2 pt-1">
                <span
                  className="text-xs text-muted-foreground"
                  data-testid="text-digest-history-range"
                >
                  {`Showing ${rangeStart}–${rangeEnd} of ${total}`}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                    disabled={!hasNewer || isFetching}
                    data-testid="button-digest-history-newer"
                  >
                    Newer
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setPage((p) => p + 1)}
                    disabled={!hasOlder || isFetching}
                    data-testid="button-digest-history-older"
                  >
                    Older
                  </Button>
                </div>
              </div>
            </>
          )}
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

interface DigestPreviewData {
  subject: string;
  text: string;
  html: string;
  alertCount: number;
  hasAlerts: boolean;
  nextTriggerAt: string | null;
  timezone: string;
  recipients: string[];
  recipientCount: number;
  recipientBuckets: { orgId: number | null; recipients: string[] }[];
}

function formatNextTrigger(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString();
  }
}

function DigestRecipientList({ preview }: { preview: DigestPreviewData }) {
  const [expanded, setExpanded] = useState(false);
  const recipients = preview.recipients ?? [];
  const count = preview.recipientCount ?? recipients.length;
  const SAMPLE = 8;
  const visible = expanded ? recipients : recipients.slice(0, SAMPLE);
  const hidden = recipients.length - visible.length;

  if (!preview.hasAlerts) {
    return (
      <p
        className="text-xs text-muted-foreground"
        data-testid="text-digest-recipients-none-alerts"
      >
        No recipients — the next digest won&rsquo;t be sent because there are no active alerts.
      </p>
    );
  }

  return (
    <div className="space-y-1.5" data-testid="panel-digest-recipients">
      <p className="text-sm font-medium">
        Recipients{" "}
        <span
          className="text-muted-foreground font-normal"
          data-testid="text-digest-recipient-count"
        >
          ({count})
        </span>
      </p>
      {count === 0 ? (
        <p
          className="text-xs text-destructive"
          data-testid="text-digest-recipients-empty"
        >
          No one would receive the next digest. Check the role-based admin list, additional recipients, and opt-out list.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5" data-testid="list-digest-recipients">
            {visible.map(email => (
              <span
                key={email}
                className="inline-block rounded bg-background border px-1.5 py-0.5 text-xs font-mono"
                data-testid={`chip-digest-recipient-${email}`}
              >
                {email}
              </span>
            ))}
          </div>
          {hidden > 0 && (
            <button
              type="button"
              className="text-xs font-medium text-foreground hover:underline"
              onClick={() => setExpanded(true)}
              data-testid="button-digest-recipients-show-all"
            >
              Show {hidden} more
            </button>
          )}
          {expanded && recipients.length > SAMPLE && (
            <button
              type="button"
              className="text-xs font-medium text-foreground hover:underline"
              onClick={() => setExpanded(false)}
              data-testid="button-digest-recipients-collapse"
            >
              Show fewer
            </button>
          )}
          <p className="text-xs text-muted-foreground">
            Resolved from org/super admins plus additional recipients, minus opt-outs. Updates as you edit; no email is sent.
          </p>
        </>
      )}
    </div>
  );
}

function DigestPreviewPanel({
  merged,
  previewQuery,
  bodyOpen,
  setBodyOpen,
}: {
  merged: DigestSettings;
  previewQuery: { data?: DigestPreviewData; isLoading: boolean; error: unknown };
  bodyOpen: boolean;
  setBodyOpen: (v: boolean) => void;
}) {
  const preview = previewQuery.data;
  const nextLabel =
    !merged.enabled || merged.frequency === "off"
      ? "No future digest scheduled (digest is off or disabled)."
      : preview?.nextTriggerAt
        ? formatNextTrigger(preview.nextTriggerAt, preview.timezone)
        : previewQuery.isLoading
          ? "Calculating…"
          : "Unavailable";

  return (
    <div
      className="rounded-md border bg-muted/30 p-4 space-y-3"
      data-testid="panel-digest-preview"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Next scheduled send</p>
          <p
            className="text-sm text-muted-foreground"
            data-testid="text-digest-next-send"
          >
            {nextLabel}
          </p>
          {preview && merged.enabled && merged.frequency !== "off" && (
            <p className="text-xs text-muted-foreground mt-1">
              Shown in <span className="font-mono">{preview.timezone}</span>. Updates as you change settings; no email is sent.
            </p>
          )}
        </div>
        <div className="text-xs text-muted-foreground whitespace-nowrap">
          {preview ? (
            preview.hasAlerts ? (
              <span data-testid="text-digest-preview-alert-count">
                {preview.alertCount} active alert{preview.alertCount === 1 ? "" : "s"}
              </span>
            ) : (
              <span data-testid="text-digest-preview-empty">No active alerts</span>
            )
          ) : null}
        </div>
      </div>

      {previewQuery.error ? (
        <p className="text-xs text-destructive" data-testid="text-digest-preview-error">
          Could not load preview: {(previewQuery.error as Error).message}
        </p>
      ) : null}

      {preview && merged.enabled && merged.frequency !== "off" && (
        <DigestRecipientList preview={preview} />
      )}

      {preview && (
        <Collapsible open={bodyOpen} onOpenChange={setBodyOpen}>
          <CollapsibleTrigger
            className="flex items-center gap-1 text-xs font-medium text-foreground hover:underline"
            data-testid="button-toggle-digest-preview-body"
          >
            {bodyOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            {bodyOpen ? "Hide email preview" : "Show email preview"}
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 space-y-2">
            <div className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">Subject:</span>{" "}
              <span data-testid="text-digest-preview-subject">{preview.subject}</span>
            </div>
            <iframe
              title="Admin alert digest preview"
              sandbox=""
              srcDoc={preview.html}
              className="w-full h-64 rounded border bg-background"
              data-testid="iframe-digest-preview-body"
            />
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

const TAB_VALUES = tabs.map(t => t.value);

function getTabFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get("tab");
  return tab && TAB_VALUES.includes(tab) ? tab : "org";
}

export default function Administration() {
  const [activeTab, setActiveTabRaw] = useState(getTabFromUrl);

  const setActiveTab = useCallback((tab: string) => {
    setActiveTabRaw(tab);
    const next = new URLSearchParams(window.location.search);
    if (tab === "org") {
      next.delete("tab");
    } else {
      next.set("tab", tab);
    }
    const qs = next.toString();
    window.history.pushState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
  }, []);

  useEffect(() => {
    const onPopState = () => setActiveTabRaw(getTabFromUrl());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  return (
    <div className="p-8 max-w-6xl">
      <AdminSubNav />
      <div className="mb-8">
        <h1 className="text-2xl font-bold tracking-tight">Administration</h1>
        <p className="text-muted-foreground">Manage organisation profile, branches, users, and departments.</p>
      </div>

      <div className="flex gap-1 bg-muted p-1 rounded-lg mb-6 w-fit">
        {tabs.map(t => (
          <button
            key={t.value}
            onClick={() => setActiveTab(t.value)}
            className={`flex items-center px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
              activeTab === t.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.icon}{t.label}
          </button>
        ))}
      </div>

      {activeTab === "org" && <OrgTab />}
      {activeTab === "branches" && <BranchesTab />}
      {activeTab === "users" && <UsersTab />}
      {activeTab === "departments" && <DepartmentsTab />}
      {activeTab === "alert-digest" && (
        <div className="space-y-6">
          <AlertDigestTab />
          <AlertDigestLogTab />
        </div>
      )}
      {activeTab === "followup-digest" && <FollowupDigestLogTab />}
      {activeTab === "purger-digest" && (
        <div className="space-y-6">
          <PurgerDigestTab />
          <PurgerAlertTab />
          <PurgerStallCountAlertCard />
          <PurgerDigestLogTab />
        </div>
      )}
    </div>
  );
}

interface PurgerDigestSettings {
  enabled: boolean;
  frequency: "daily";
  hourOfDay: number;
  minuteOfHour: number;
  dayOfWeek: number;
  timezone: string;
  lastSentAt: string | null;
  lastPeriodId: string | null;
  updatedAt: string | null;
  extraRecipients: string[];
  overdueGraceHours: number;
  overdueRepeatHours: number;
  smtpConfigured?: boolean;
}

interface PurgerDigestLogEntry {
  digestDate: string;
  periodId: string;
  status: string;
  recipients: number;
  deliveryRuns: number;
  deliveryCleared: number;
  deliveryFailures: number;
  deliveryNearCap: number;
  sharedRuns: number;
  sharedCleared: number;
  sharedFailures: number;
  sentAt: string;
}

interface PurgerDigestLogResponse {
  smtpConfigured: boolean;
  entries: PurgerDigestLogEntry[];
}

function PurgerDigestTab() {
  const { data, isLoading, error } = useQuery<PurgerDigestSettings>({
    queryKey: ["admin-purger-digest-settings"],
    queryFn: async () => {
      const r = await authFetch(`${API}/admin/webhook-purger-digest-settings`);
      if (r.status === 401 || r.status === 403) {
        throw new Error("You don't have permission to view purger digest settings. Sign in as an org or super admin.");
      }
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load settings (HTTP ${r.status}).`);
      }
      return r.json();
    },
    retry: false,
  });
  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<Partial<PurgerDigestSettings>>({});
  const [recipientsText, setRecipientsText] = useState<string>("");
  const [recipientsTouched, setRecipientsTouched] = useState(false);

  useEffect(() => {
    if (data) {
      setForm({});
      setRecipientsText((data.extraRecipients ?? []).join(", "));
      setRecipientsTouched(false);
    }
  }, [data]);

  const merged: PurgerDigestSettings | null = useMemo(() => {
    if (!data) return null;
    return { ...data, ...form };
  }, [data, form]);

  const save = useMutation({
    mutationFn: async (patch: Partial<PurgerDigestSettings>) => {
      const r = await authFetch(`${API}/admin/webhook-purger-digest-settings`, {
        method: "PATCH",
        headers: getAuthHeaders(),
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Failed to save");
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-purger-digest-settings"] });
      setForm({});
      setRecipientsTouched(false);
      toast({ title: "Saved", description: "Purger digest settings updated." });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const sendNow = useMutation({
    mutationFn: async () => {
      const r = await authFetch(`${API}/admin/webhook-purger-digest-settings/send-now`, {
        method: "POST",
        headers: getAuthHeaders(),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Send failed");
      return r.json() as Promise<{ status: string; recipientCount: number }>;
    },
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["admin-purger-digest-log"] });
      let title = "Digest not sent";
      let desc = `Skipped: ${r.status.replace(/^skipped_/, "").replace(/_/g, " ")}.`;
      if (r.status === "sent") {
        title = "Digest sent";
        desc = `Sent to ${r.recipientCount} recipient(s).`;
      } else if (r.status === "sent_partial") {
        title = "Digest partially sent";
        desc = `Delivered to ${r.recipientCount} recipient(s); some sends failed. Check the digest log and SMTP logs for details.`;
      } else if (r.status === "send_failed") {
        title = "Digest failed";
        desc = "All sends failed. Check SMTP configuration and server logs.";
      }
      toast({
        title,
        description: desc,
        variant: r.status === "send_failed" ? "destructive" : undefined,
      });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  if (isLoading) {
    return <div className="h-48 bg-muted animate-pulse rounded-lg" />;
  }
  if (error || !merged) {
    return (
      <Card data-testid="card-purger-digest-error">
        <CardHeader>
          <CardTitle>Webhook Purger Daily Digest</CardTitle>
          <CardDescription className="text-destructive">
            {error instanceof Error ? error.message : "Could not load purger digest settings."}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const parseRecipients = (text: string): string[] => {
    return text
      .split(/[\n,;]+/)
      .map(s => s.trim())
      .filter(Boolean);
  };

  const handleSave = () => {
    const patch: Partial<PurgerDigestSettings> = { ...form };
    if (recipientsTouched) {
      patch.extraRecipients = parseRecipients(recipientsText);
    }
    if (Object.keys(patch).length === 0) {
      toast({ title: "No changes", description: "Nothing to save." });
      return;
    }
    save.mutate(patch);
  };

  return (
    <Card data-testid="card-purger-digest-settings">
      <CardHeader>
        <CardTitle>Webhook Purger Daily Digest</CardTitle>
        <CardDescription>
          Sends a once-a-day email summary of the previous 24 hours of webhook delivery-body purges and shared-view-events prune ticks. Use this to catch slowly-growing backlogs without opening the Webhooks page. Changes take effect within a minute without an API restart.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {merged.smtpConfigured === false && (
          <div className="flex items-start gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
            <div>
              <div className="font-medium">SMTP is not configured.</div>
              <div className="text-xs mt-0.5">
                The digest will only be delivered once <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, and <code>SMTP_FROM</code> are set on the server.
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between" data-testid="toggle-purger-digest-enabled">
          <div>
            <p className="font-medium">Enable daily digest</p>
            <p className="text-sm text-muted-foreground">When off, no scheduled digests are sent. You can still send a test below.</p>
          </div>
          <Switch
            checked={merged.enabled}
            onCheckedChange={(v) => setForm((p) => ({ ...p, enabled: v }))}
            data-testid="switch-purger-digest-enabled"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Hour of day (0–23)</Label>
            <Input
              type="number" min={0} max={23}
              value={merged.hourOfDay}
              onChange={(e) => setForm((p) => ({ ...p, hourOfDay: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-digest-hour"
            />
            <p className="text-xs text-muted-foreground">Hour at which the digest is sent (in the configured timezone).</p>
          </div>
          <div className="space-y-2">
            <Label>Minute (0–59)</Label>
            <Input
              type="number" min={0} max={59}
              value={merged.minuteOfHour}
              onChange={(e) => setForm((p) => ({ ...p, minuteOfHour: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-digest-minute"
            />
          </div>
          <div className="space-y-2 md:col-span-2">
            <Label>Timezone</Label>
            <Select
              value={merged.timezone}
              onValueChange={(v) => setForm((p) => ({ ...p, timezone: v }))}
            >
              <SelectTrigger data-testid="select-purger-digest-timezone"><SelectValue /></SelectTrigger>
              <SelectContent>
                {TIMEZONES.map((tz) => <SelectItem key={tz} value={tz}>{tz}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-3 rounded-md border bg-muted/30 px-3 py-3" data-testid="section-purger-digest-overdue-alert">
          <div>
            <p className="font-medium text-sm">Overdue-alert tuning</p>
            <p className="text-xs text-muted-foreground">
              When a scheduled digest doesn't arrive within the 24h cadence plus the grace window below, admins get an "overdue" email. Relax the grace window during planned maintenance, or quieten the reminder cadence.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Grace window (hours, 0–168)</Label>
              <Input
                type="number" min={0} max={168}
                value={merged.overdueGraceHours}
                onChange={(e) => setForm((p) => ({ ...p, overdueGraceHours: parseInt(e.target.value || "0", 10) }))}
                data-testid="input-purger-digest-overdue-grace"
              />
              <p className="text-xs text-muted-foreground">Extra hours past the 24h cadence before the digest is flagged overdue.</p>
            </div>
            <div className="space-y-2">
              <Label>Reminder cadence (hours, 1–168)</Label>
              <Input
                type="number" min={1} max={168}
                value={merged.overdueRepeatHours}
                onChange={(e) => setForm((p) => ({ ...p, overdueRepeatHours: parseInt(e.target.value || "1", 10) }))}
                data-testid="input-purger-digest-overdue-repeat"
              />
              <p className="text-xs text-muted-foreground">Minimum hours between repeat reminder emails while the digest stays overdue.</p>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <Label>Recipients</Label>
          <Textarea
            value={recipientsText}
            onChange={(e) => { setRecipientsText(e.target.value); setRecipientsTouched(true); }}
            placeholder="ops@example.com, finance-watch@example.com"
            rows={3}
            data-testid="textarea-purger-digest-recipients"
          />
          <p className="text-xs text-muted-foreground">
            Comma-, semicolon- or newline-separated email addresses. These are added to the role-derived recipient list (org/super admins and finance leads).
          </p>
        </div>

        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            onClick={handleSave}
            disabled={save.isPending || (Object.keys(form).length === 0 && !recipientsTouched)}
            data-testid="button-save-purger-digest"
          >
            {save.isPending ? "Saving..." : "Save settings"}
          </Button>
          <Button
            variant="outline"
            onClick={() => sendNow.mutate()}
            disabled={sendNow.isPending}
            data-testid="button-send-purger-digest-now"
          >
            <Send className="h-3.5 w-3.5 mr-1.5" />
            {sendNow.isPending ? "Sending..." : "Send test now"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

interface PurgerAlertStateRow {
  // Task #692 — filter_rescue joins the existing two purgers now that
  // its singleton state row is also fed into `listPurgerAlertState()`.
  purgerType: "delivery_body" | "shared_view_events" | "filter_rescue";
  state: "healthy" | "alerting";
  stateSince: string;
  lastKind: "stall" | "consecutive_failures" | null;
  lastMessage: string | null;
  lastAlertSentAt: string | null;
  lastRecoverySentAt: string | null;
  updatedAt: string;
}

interface StallCountAlertStateDTO {
  state: "healthy" | "alerting";
  stateSince: string;
  lastCount: number;
  lastThreshold: number;
  lastWindowHours: number;
  lastAlertSentAt: string | null;
  lastRecoverySentAt: string | null;
  updatedAt: string;
}

interface StallCountAlertDTO {
  alertEnabled: boolean;
  threshold: number;
  windowHours: number;
  state: StallCountAlertStateDTO;
}

/** Task #1286 — per-URL webhook delivery summary surfaced in the panel. */
interface WebhookDeliverySummary {
  url: string;
  lastSuccessAt: string | null;
  lastSuccessStatusCode: number | null;
  lastErrorAt: string | null;
  lastErrorStatusCode: number | null;
  lastErrorMessage: string | null;
  lastAttemptAt: string | null;
  /** Task #1355 — which formatted payload shape this URL will receive. */
  provider?: "slack" | "teams" | "pagerduty" | "generic";
  /** Task #1355 — PagerDuty URLs missing a routing_key fail every POST. */
  pagerDutyRoutingKeyMissing?: boolean;
  /** Task #1360 — Slack URL on hooks.slack.com whose path is not the
   *  full `/services/<team>/<channel>/<token>` shape. Slack 4xxs. */
  slackPathMalformed?: boolean;
  /** Task #1360 — URL has a Teams-shaped `/webhookb2/...` path but
   *  the hostname is not on the expected `*.webhook.office.com`
   *  pattern. Teams 4xxs. */
  teamsHostUnexpected?: boolean;
  /** Task #1423 — URL is on a Discord webhook host
   *  (`discord.com`/`discordapp.com`) but the path is not the full
   *  `/api/webhooks/<id>/<token>` shape. Discord 4xxs. */
  discordPathMalformed?: boolean;
  /** Task #1417 — URL is on the correct `*.webhook.office.com` host
   *  but the path isn't the full
   *  `/webhookb2/<guid>@<tenant>/IncomingWebhook/<id>/<conn>` shape.
   *  Teams 4xxs. */
  teamsPathMalformed?: boolean;
  /** Task #1374 — trailing window of attempts all came back as 401/403
   *  rejections with a non-empty response body from the receiver, which
   *  almost always means the signing secret on the receiver side is
   *  wrong (or our HMAC isn't being verified the way they expect). */
  signatureRejected?: boolean;
  /** Task #1374 — how many recent attempts were inspected when deriving
   *  `signatureRejected`. Surfaced so the banner can say "all 3 of the
   *  last 3" without hard-coding the number. */
  signatureRejectionWindowSize?: number;
  /** Task #1374 — distinct HTTP status codes seen in the trailing
   *  window (e.g. `[401]` or `[401, 403]`) when `signatureRejected`
   *  is true. */
  signatureRejectionStatusCodes?: number[];
}

/** Task #1355 — small badge label + tone for each detected provider. */
const WEBHOOK_PROVIDER_BADGE: Record<
  NonNullable<WebhookDeliverySummary["provider"]>,
  { label: string; className: string }
> = {
  slack: {
    label: "Slack",
    className: "text-violet-700 border-violet-300 bg-violet-50",
  },
  teams: {
    label: "Teams",
    className: "text-indigo-700 border-indigo-300 bg-indigo-50",
  },
  pagerduty: {
    label: "PagerDuty",
    className: "text-amber-800 border-amber-300 bg-amber-50",
  },
  generic: {
    label: "Generic",
    className: "text-slate-700 border-slate-300 bg-slate-50",
  },
};

/** Task #1302 - trailing per-attempt log row for a single webhook URL. */
interface WebhookDeliveryAttempt {
  id: number;
  url: string;
  purger: "delivery_body" | "shared_view_events" | "filter_rescue";
  kind: string;
  success: boolean;
  statusCode: number | null;
  error: string | null;
  sentAt: string;
}

interface WebhookDeliveryHistoryResponse {
  url: string;
  rows: WebhookDeliveryAttempt[];
  limit: number;
  /** Task #1340 — echoes the success filter the server applied (null = both). */
  success?: boolean | null;
  /**
   * Task #1352 — totals for the trailing `limit` attempts (ignoring the
   * "Failures only" toggle) so the dialog can show "X failures / Y
   * attempts" at a glance. Server returns null on deep-paginated views.
   */
  windowAttempts?: number | null;
  windowFailures?: number | null;
}

interface PurgerAlertSettingsResponse {
  alertEnabled: boolean;
  stallMinutes: number;
  consecutiveFailures: number;
  extraRecipients: string[];
  /** Task #512 — outbound webhook URLs alerts/recoveries POST to. */
  webhookUrls: string[];
  /** Task #1288 — HMAC secret used to sign every outbound POST. */
  signingSecret: string;
  /** Task #1303 — retention window (days) for the per-URL delivery log. */
  deliveryRetentionDays: number;
  /** Task #1317 — retention window (days) for the alert-history table. */
  historyRetentionDays: number;
  /** Task #1317 — absolute row cap for the alert-history table. */
  historyMaxRows: number;
  smtpConfigured: boolean;
  state: PurgerAlertStateRow[];
  /** Task #1286 — last-success / last-error per configured webhook URL. */
  webhookDeliveries: WebhookDeliverySummary[];
  stallCountAlert: StallCountAlertDTO;
  /**
   * Task #692 — true when this replica has
   * `WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0`, which intentionally
   * disarms the filter-rescue events purger on this node. The UI uses
   * this to swap the filter-rescue row's "Healthy" badge for an
   * explanatory disarmed banner so admins don't read the green badge
   * as "everything is fine" when nothing is actually running.
   */
  filterRescueDisarmed?: boolean;
}

const PURGER_LABEL: Record<PurgerAlertStateRow["purgerType"], string> = {
  delivery_body: "Delivery-body purger",
  shared_view_events: "Shared-view-events purger",
  filter_rescue: "Filter-rescue events purger",
};

/**
 * Task #1330 — mirror of the backend `describeWebhookUrl` helper in
 * `artifacts/api-server/src/services/webhook-purger-alert.ts`. We
 * resolve provider client-side so the badge updates live as the admin
 * types in the Webhook URLs textarea, without round-tripping the
 * server. Detection rules MUST stay in lock-step with the backend
 * `detectWebhookProvider` — see the backend file for the canonical
 * list. Anything unrecognised (or an invalid URL) is treated as the
 * generic JSON payload, which is exactly what the dispatcher would
 * actually POST at send time.
 */
type WebhookProvider =
  | "slack"
  | "teams"
  | "pagerduty"
  | "opsgenie"
  | "generic";

interface WebhookUrlDescription {
  provider: WebhookProvider;
  label: string;
  description: string;
}

const WEBHOOK_PROVIDER_INFO: Record<
  WebhookProvider,
  { label: string; description: string }
> = {
  slack: {
    label: "Slack",
    description:
      "Will be delivered as a Slack-native message with a severity-coloured attachment and a 'View dashboard' button.",
  },
  teams: {
    label: "Microsoft Teams",
    description:
      "Will be delivered as a Teams MessageCard with themeColor, sections and a 'View dashboard' action.",
  },
  pagerduty: {
    label: "PagerDuty",
    description:
      "Will be delivered as a PagerDuty Events API v2 incident (trigger on alert, resolve on recovery).",
  },
  opsgenie: {
    label: "Opsgenie",
    description:
      "Will be delivered as an Opsgenie Alert API request (create on alert, close on recovery).",
  },
  generic: {
    label: "Generic JSON",
    description:
      "Will be delivered as the generic HIMS JSON payload (purger, kind, message, since, dashboardUrl).",
  },
};

function describeWebhookUrl(url: string): WebhookUrlDescription {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { provider: "generic", ...WEBHOOK_PROVIDER_INFO.generic };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "hooks.slack.com" && parsed.pathname.startsWith("/services/")) {
    return { provider: "slack", ...WEBHOOK_PROVIDER_INFO.slack };
  }
  if (host === "webhook.office.com" || host.endsWith(".webhook.office.com")) {
    return { provider: "teams", ...WEBHOOK_PROVIDER_INFO.teams };
  }
  if (host === "events.pagerduty.com" || host === "events.eu.pagerduty.com") {
    const path = parsed.pathname.replace(/\/+$/, "");
    if (path === "/v2/enqueue" || path.startsWith("/v2/enqueue/")) {
      return { provider: "pagerduty", ...WEBHOOK_PROVIDER_INFO.pagerduty };
    }
  }
  if (host === "api.opsgenie.com" || host === "api.eu.opsgenie.com") {
    const path = parsed.pathname.replace(/\/+$/, "");
    if (path === "/v2/alerts" || path.startsWith("/v2/alerts/")) {
      return { provider: "opsgenie", ...WEBHOOK_PROVIDER_INFO.opsgenie };
    }
  }
  return { provider: "generic", ...WEBHOOK_PROVIDER_INFO.generic };
}

const WEBHOOK_PROVIDER_BADGE_CLASS: Record<WebhookProvider, string> = {
  slack: "border-purple-300 text-purple-700 bg-purple-50",
  teams: "border-indigo-300 text-indigo-700 bg-indigo-50",
  pagerduty: "border-emerald-300 text-emerald-700 bg-emerald-50",
  opsgenie: "border-orange-300 text-orange-700 bg-orange-50",
  generic: "border-slate-300 text-slate-700 bg-slate-50",
};

function WebhookProviderBadge({ url }: { url: string }) {
  const info = describeWebhookUrl(url);
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge
            variant="outline"
            className={`text-[10px] ${WEBHOOK_PROVIDER_BADGE_CLASS[info.provider]}`}
            data-testid={`badge-webhook-provider-${info.provider}`}
            data-provider={info.provider}
          >
            {info.label}
          </Badge>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs text-xs">
          {info.description}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Task #1412 — mirror of the backend `detectWebhookUrlWarning` helper in
 * `artifacts/api-server/src/services/webhook-purger-alert.ts`. Detection
 * rules MUST stay in lock-step with the backend so the live preview
 * warning matches what the dispatcher would actually do at send time.
 *
 * Flags URLs that look like they were meant for a known provider
 * (Slack/Teams/PagerDuty/Opsgenie) but don't match that provider's
 * expected host+path shape — so the admin gets a clear nudge before the
 * first send silently fails. Returns null when there's nothing to warn
 * about.
 */
type WebhookUrlWarningCode =
  | "slack_browser_url"
  | "slack_path_malformed"
  | "teams_host_unexpected"
  | "pagerduty_path_unexpected"
  | "pagerduty_routing_key_missing"
  | "opsgenie_path_unexpected";

interface WebhookUrlWarning {
  code: WebhookUrlWarningCode;
  label: string;
  hint: string;
}

function detectSlackPathMalformed(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.hostname.toLowerCase() !== "hooks.slack.com") return false;
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length !== 4) return true;
  if (segments[0] !== "services") return true;
  if (segments[3].length < 8) return true;
  return false;
}

function detectTeamsHostUnexpected(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();
  const isExpectedHost =
    host === "webhook.office.com" || host.endsWith(".webhook.office.com");
  if (isExpectedHost) return false;
  return path.startsWith("/webhookb2/");
}

function extractPagerDutyRoutingKey(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  const q = parsed.searchParams.get("routing_key");
  if (q && q.trim()) return q.trim();
  const path = parsed.pathname.replace(/\/+$/, "");
  const prefix = "/v2/enqueue";
  if (path.length > prefix.length && path.startsWith(`${prefix}/`)) {
    return path.slice(prefix.length + 1);
  }
  return "";
}

function detectWebhookUrlWarning(url: string): WebhookUrlWarning | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "");

  if (
    host === "slack.com" ||
    (host.endsWith(".slack.com") && host !== "hooks.slack.com")
  ) {
    return {
      code: "slack_browser_url",
      label: "Check Slack URL",
      hint: "This looks like a Slack page URL, not an incoming-webhook URL. Paste the https://hooks.slack.com/services/… URL from your Slack app's Incoming Webhooks settings.",
    };
  }

  if (detectSlackPathMalformed(url)) {
    return {
      code: "slack_path_malformed",
      label: "Check Slack URL",
      hint: "This Slack webhook URL is missing part of its path. It should look like https://hooks.slack.com/services/T…/B…/… (team, channel and token segments).",
    };
  }

  if (detectTeamsHostUnexpected(url)) {
    return {
      code: "teams_host_unexpected",
      label: "Check Teams URL",
      hint: "This looks like a Microsoft Teams webhook path but the host isn't *.webhook.office.com. Re-copy the URL from the Teams channel connector or Workflow.",
    };
  }

  if (host === "events.pagerduty.com" || host === "events.eu.pagerduty.com") {
    if (path !== "/v2/enqueue" && !path.startsWith("/v2/enqueue/")) {
      return {
        code: "pagerduty_path_unexpected",
        label: "Check PagerDuty URL",
        hint: "This looks like a PagerDuty URL but isn't the Events API v2 enqueue endpoint. Use https://events.pagerduty.com/v2/enqueue with your routing key.",
      };
    }
    if (extractPagerDutyRoutingKey(url) === "") {
      return {
        code: "pagerduty_routing_key_missing",
        label: "Add routing key",
        hint: "This PagerDuty Events URL is missing its routing (integration) key. Append it as ?routing_key=… or as the last path segment (/v2/enqueue/<key>).",
      };
    }
  }

  if (host === "api.opsgenie.com" || host === "api.eu.opsgenie.com") {
    if (path !== "/v2/alerts" && !path.startsWith("/v2/alerts/")) {
      return {
        code: "opsgenie_path_unexpected",
        label: "Check Opsgenie URL",
        hint: "This looks like an Opsgenie URL but isn't the Alert API endpoint. Use https://api.opsgenie.com/v2/alerts (or the EU host api.eu.opsgenie.com).",
      };
    }
  }

  return null;
}

function WebhookUrlWarningChip({ url }: { url: string }) {
  const warning = detectWebhookUrlWarning(url);
  if (!warning) return null;
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge
            variant="outline"
            className="text-[10px] border-amber-300 text-amber-700 bg-amber-50 gap-1"
            data-testid={`badge-webhook-url-warning-${warning.code}`}
            data-warning={warning.code}
          >
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            {warning.label}
          </Badge>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs text-xs">
          {warning.hint}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Task #511 — fully-qualified label map for the history list, which
 *  also includes the filter-rescue purger. We keep the narrower
 *  PURGER_LABEL above for the current-status table because that table
 *  was originally typed for the two long-standing purgers. */
const PURGER_HISTORY_LABEL: Record<string, string> = {
  delivery_body: "Delivery-body purger",
  shared_view_events: "Shared-view-events purger",
  filter_rescue: "Filter-rescue events purger",
};

interface PurgerAlertHistoryRow {
  id: number;
  purgerType: "delivery_body" | "shared_view_events" | "filter_rescue";
  kind: "stall" | "consecutive_failures" | "recovery";
  message: string | null;
  recipientsCount: number;
  sentAt: string;
}

interface PurgerAlertHistoryPruneStatus {
  lastPrunedAt: string | null;
  lastExpiredRemoved: number;
  lastOverflowRemoved: number;
  retentionDays: number;
  maxRows: number;
}

interface PurgerAlertHistoryPage {
  rows: PurgerAlertHistoryRow[];
  hasMore: boolean;
  limit: number;
  offset: number;
  // Task #1318 — last auto-prune outcome + active retention window so the
  // panel can reassure admins that a short history is house-keeping, not
  // a bug. Optional so older API responses still type-check.
  pruneStatus?: PurgerAlertHistoryPruneStatus;
}

function PurgerAlertHistoryTable() {
  // Task #1310 — admins narrow this audit list by purger and date range
  // (or quick presets) so SLA reporting on a single purger over a single
  // window doesn't require eyeballing 50 rows of mixed history.
  const { toast } = useToast();
  const [purgerFilter, setPurgerFilter] = useState<string>("all");
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");

  const applyPreset = (days: number) => {
    const now = new Date();
    const start = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    // <input type="date"> wants YYYY-MM-DD in local time.
    const fmt = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    setFromDate(fmt(start));
    setToDate(fmt(now));
  };
  const clearFilters = () => {
    setPurgerFilter("all");
    setFromDate("");
    setToDate("");
  };

  // Convert the date inputs into ISO timestamps spanning the chosen
  // calendar days end-to-end (00:00 to 23:59:59 local).
  const fromIso = useMemo(() => {
    if (!fromDate) return "";
    const d = new Date(`${fromDate}T00:00:00`);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }, [fromDate]);
  const toIso = useMemo(() => {
    if (!toDate) return "";
    const d = new Date(`${toDate}T23:59:59.999`);
    return Number.isNaN(d.getTime()) ? "" : d.toISOString();
  }, [toDate]);

  const { data, isLoading, error } = useQuery<PurgerAlertHistoryPage>({
    queryKey: [
      "admin-purger-alert-history",
      purgerFilter,
      fromIso,
      toIso,
    ],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: "50" });
      if (purgerFilter !== "all") params.set("purgerType", purgerFilter);
      if (fromIso) params.set("from", fromIso);
      if (toIso) params.set("to", toIso);
      const r = await authFetch(
        `${API}/admin/webhook-purger-alert-history?${params.toString()}`,
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load (HTTP ${r.status}).`);
      }
      return r.json();
    },
    refetchInterval: 60_000,
    retry: false,
  });

  const fmtTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  };

  const kindBadge = (kind: PurgerAlertHistoryRow["kind"]) => {
    if (kind === "recovery") {
      return (
        <Badge
          variant="outline"
          className="text-emerald-700 border-emerald-300"
        >
          Recovery
        </Badge>
      );
    }
    if (kind === "consecutive_failures") {
      return <Badge variant="destructive">Consecutive failures</Badge>;
    }
    return <Badge variant="destructive">Stall</Badge>;
  };

  return (
    <div className="rounded-md border" data-testid="card-purger-alert-history">
      <div className="border-b px-3 py-2 text-xs uppercase tracking-wide text-muted-foreground bg-muted/30">
        Recent purger alerts
      </div>
      <div
        className="border-b px-3 py-2 flex flex-wrap items-end gap-2 bg-muted/10"
        data-testid="filters-purger-alert-history"
      >
        <div className="flex flex-col">
          <label className="text-xs text-muted-foreground mb-1">Purger</label>
          <Select value={purgerFilter} onValueChange={setPurgerFilter}>
            <SelectTrigger
              className="h-8 w-[200px]"
              data-testid="select-purger-alert-history-purger"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All purgers</SelectItem>
              <SelectItem value="delivery_body">Delivery-body</SelectItem>
              <SelectItem value="shared_view_events">Shared-view-events</SelectItem>
              <SelectItem value="filter_rescue">Filter-rescue</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col">
          <label className="text-xs text-muted-foreground mb-1">From</label>
          <Input
            type="date"
            className="h-8 w-[150px]"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            data-testid="input-purger-alert-history-from"
          />
        </div>
        <div className="flex flex-col">
          <label className="text-xs text-muted-foreground mb-1">To</label>
          <Input
            type="date"
            className="h-8 w-[150px]"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            data-testid="input-purger-alert-history-to"
          />
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8"
            onClick={() => applyPreset(7)}
            data-testid="button-purger-alert-history-preset-7d"
          >
            Last 7 days
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8"
            onClick={() => applyPreset(30)}
            data-testid="button-purger-alert-history-preset-30d"
          >
            Last 30 days
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={clearFilters}
            data-testid="button-purger-alert-history-clear"
          >
            Clear
          </Button>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 ml-auto"
          onClick={async () => {
            // Task #1320 — one-click SLA export. Honors the active purger
            // and date-window filters so the spreadsheet matches what's on
            // screen, and pulls the full retained window (not just the
            // 50-row preview page) so incident reports are complete.
            try {
              const params = new URLSearchParams();
              if (purgerFilter !== "all")
                params.set("purgerType", purgerFilter);
              if (fromIso) params.set("from", fromIso);
              if (toIso) params.set("to", toIso);
              const qs = params.toString();
              const r = await authFetch(
                `${API}/admin/webhook-purger-alert-history.csv${
                  qs ? "?" + qs : ""
                }`,
              );
              if (!r.ok) {
                const body = await r.json().catch(() => ({}));
                throw new Error(
                  body?.error || `Download failed (HTTP ${r.status}).`,
                );
              }
              const blob = await r.blob();
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              const stamp = new Date().toISOString().slice(0, 10);
              a.download = `webhook-purger-alert-history-${stamp}.csv`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              URL.revokeObjectURL(url);
            } catch (e) {
              toast({
                title: "Download failed",
                description:
                  e instanceof Error ? e.message : "Could not export CSV.",
                variant: "destructive",
              });
            }
          }}
          data-testid="button-purger-alert-history-csv"
        >
          <Download className="h-3 w-3 mr-1.5" />
          Download CSV
        </Button>
      </div>
      {isLoading ? (
        <div className="px-3 py-3 text-sm text-muted-foreground">Loading…</div>
      ) : error ? (
        <div
          className="px-3 py-3 text-sm text-destructive"
          data-testid="text-purger-alert-history-error"
        >
          {error instanceof Error
            ? error.message
            : "Could not load alert history."}
        </div>
      ) : !data || data.rows.length === 0 ? (
        <div
          className="px-3 py-3 text-sm text-muted-foreground"
          data-testid="text-purger-alert-history-empty"
        >
          No alerts have been delivered yet.
        </div>
      ) : (
        <table
          className="w-full text-sm"
          data-testid="table-purger-alert-history"
        >
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b">
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">
                Time
              </th>
              <th className="px-3 py-2 text-left font-medium">Purger</th>
              <th className="px-3 py-2 text-left font-medium">Kind</th>
              <th className="px-3 py-2 text-left font-medium">Message</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr
                key={row.id}
                className="border-t first:border-t-0 align-top"
                data-testid={`row-purger-alert-history-${row.id}`}
              >
                <td className="px-3 py-2 text-xs whitespace-nowrap">
                  {fmtTime(row.sentAt)}
                </td>
                <td className="px-3 py-2 text-xs">
                  {PURGER_HISTORY_LABEL[row.purgerType] ?? row.purgerType}
                </td>
                <td className="px-3 py-2">{kindBadge(row.kind)}</td>
                <td className="px-3 py-2 text-xs text-muted-foreground break-words max-w-[420px]">
                  {row.message ?? "(no message)"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data?.hasMore && (
        <div className="border-t px-3 py-2 text-xs text-muted-foreground">
          Showing the most recent {data.rows.length} alerts.
        </div>
      )}
      {data?.pruneStatus &&
        (() => {
          const ps = data.pruneStatus;
          const total = ps.lastExpiredRemoved + ps.lastOverflowRemoved;
          return (
            <div
              className="border-t px-3 py-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
              data-testid="text-purger-alert-history-prune-status"
            >
              {ps.lastPrunedAt ? (
                <span>
                  Last pruned:{" "}
                  <span className="font-medium text-foreground">
                    {total.toLocaleString()} {total === 1 ? "row" : "rows"}
                  </span>{" "}
                  on {fmtTime(ps.lastPrunedAt)}
                </span>
              ) : (
                <span>No alert history has been pruned yet.</span>
              )}
              <TooltipProvider delayDuration={150}>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      className="inline-flex items-center cursor-help text-muted-foreground underline decoration-dotted underline-offset-2"
                      data-testid="tooltip-purger-alert-history-retention"
                    >
                      Why?
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="top" className="max-w-xs text-xs">
                    Alert history is trimmed automatically: rows older than{" "}
                    {ps.retentionDays.toLocaleString()}{" "}
                    {ps.retentionDays === 1 ? "day" : "days"} are removed, and
                    only the most recent {ps.maxRows.toLocaleString()} rows are
                    kept. A short history is expected house-keeping, not a bug.
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
          );
        })()}
    </div>
  );
}

/**
 * Task #1332 — full per-delivery audit log. Each row in the table
 * corresponds to one signed POST to a configured webhook URL with the
 * exact `X-HIMS-Signature` header value we sent, the HTTP status code,
 * and a snippet of the response body. The "Copy signature" button
 * lets admins paste the proof straight into a downstream incident
 * ticket without going to the database.
 */
interface PurgerAlertDeliveryRow {
  id: number;
  url: string;
  purger: "delivery_body" | "shared_view_events" | "filter_rescue";
  kind: "stall" | "consecutive_failures" | "recovery" | "test";
  success: boolean;
  statusCode: number | null;
  signature: string | null;
  responseSnippet: string | null;
  error: string | null;
  sentAt: string;
}

interface PurgerAlertDeliveryPage {
  rows: PurgerAlertDeliveryRow[];
  hasMore: boolean;
  limit: number;
  offset: number;
}

function PurgerAlertDeliveriesTable() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [purgerFilter, setPurgerFilter] = useState<string>("all");
  const [successFilter, setSuccessFilter] = useState<string>("all");

  const { data, isLoading, error } = useQuery<PurgerAlertDeliveryPage>({
    queryKey: ["admin-purger-alert-deliveries", purgerFilter, successFilter],
    queryFn: async () => {
      const params = new URLSearchParams({ limit: "50" });
      if (purgerFilter !== "all") params.set("purger", purgerFilter);
      if (successFilter !== "all") params.set("success", successFilter);
      const r = await authFetch(
        `${API}/admin/webhook-purger-alert-deliveries?${params.toString()}`,
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load (HTTP ${r.status}).`);
      }
      return r.json();
    },
    refetchInterval: 60_000,
    retry: false,
  });

  // Task #1369 — fetch the true filtered total so the "Download CSV"
  // button can show "(N rows)" before the admin clicks. The list query
  // above only pulls the 50-row preview page, so it can't tell us how
  // big the export will be. Re-runs whenever the purger/outcome filters
  // change so the count tracks what the export will actually include.
  const { data: csvCount } = useQuery<{ count: number; exportCap: number }>({
    queryKey: [
      "admin-purger-alert-deliveries-count",
      purgerFilter,
      successFilter,
    ],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (purgerFilter !== "all") params.set("purger", purgerFilter);
      if (successFilter !== "all") params.set("success", successFilter);
      const qs = params.toString();
      const r = await authFetch(
        `${API}/admin/webhook-purger-alert-deliveries/count${qs ? "?" + qs : ""}`,
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load (HTTP ${r.status}).`);
      }
      return r.json();
    },
    refetchInterval: 60_000,
    retry: false,
  });

  // Task #1349 — re-POST a failed delivery's original payload to its
  // URL with a fresh signature/timestamp. Backend appends a new audit
  // row for the attempt, so we invalidate the deliveries query to pull
  // the resend row into view.
  const resend = useMutation({
    mutationFn: async (id: number) => {
      const r = await authFetch(
        `${API}/admin/webhook-purger-alert-deliveries/${id}/resend`,
        { method: "POST", headers: getAuthHeaders() },
      );
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(body?.error || `Resend failed (HTTP ${r.status}).`);
      }
      return body as {
        ok: true;
        delivery: PurgerAlertDeliveryRow;
      };
    },
    onSuccess: (body) => {
      qc.invalidateQueries({ queryKey: ["admin-purger-alert-deliveries"] });
      qc.invalidateQueries({
        queryKey: ["admin-purger-alert-deliveries-count"],
      });
      if (body.delivery.success) {
        toast({
          title: "Resent",
          description: `Webhook delivered (HTTP ${body.delivery.statusCode ?? "OK"}).`,
        });
      } else {
        toast({
          title: "Resend attempted",
          description:
            body.delivery.error ||
            `Receiver still rejected the POST (HTTP ${body.delivery.statusCode ?? "—"}).`,
          variant: "destructive",
        });
      }
    },
    onError: (e: Error) =>
      toast({
        title: "Resend failed",
        description: e.message,
        variant: "destructive",
      }),
  });

  const fmtTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString();
  };

  const copySignature = useCallback(
    async (signature: string | null) => {
      if (!signature) return;
      try {
        await navigator.clipboard.writeText(signature);
        toast({
          title: "Signature copied",
          description: "The X-HIMS-Signature header value is on your clipboard.",
        });
      } catch {
        toast({
          title: "Copy failed",
          description: "Select the signature manually and copy it.",
          variant: "destructive",
        });
      }
    },
    [toast],
  );

  const kindBadge = (kind: PurgerAlertDeliveryRow["kind"]) => {
    if (kind === "recovery") {
      return (
        <Badge variant="outline" className="text-emerald-700 border-emerald-300">
          Recovery
        </Badge>
      );
    }
    if (kind === "test") {
      return <Badge variant="outline">Test</Badge>;
    }
    if (kind === "consecutive_failures") {
      return <Badge variant="destructive">Consecutive failures</Badge>;
    }
    return <Badge variant="destructive">Stall</Badge>;
  };

  return (
    <div
      className="rounded-md border"
      data-testid="card-purger-alert-deliveries"
    >
      <div className="border-b px-3 py-2 text-xs uppercase tracking-wide text-muted-foreground bg-muted/30">
        Signed delivery audit log
      </div>
      <div
        className="border-b px-3 py-2 flex flex-wrap items-end gap-2 bg-muted/10"
        data-testid="filters-purger-alert-deliveries"
      >
        <div className="flex flex-col">
          <label className="text-xs text-muted-foreground mb-1">Purger</label>
          <Select value={purgerFilter} onValueChange={setPurgerFilter}>
            <SelectTrigger
              className="h-8 w-[200px]"
              data-testid="select-purger-alert-deliveries-purger"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All purgers</SelectItem>
              <SelectItem value="delivery_body">Delivery-body</SelectItem>
              <SelectItem value="shared_view_events">Shared-view-events</SelectItem>
              <SelectItem value="filter_rescue">Filter-rescue</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col">
          <label className="text-xs text-muted-foreground mb-1">Outcome</label>
          <Select value={successFilter} onValueChange={setSuccessFilter}>
            <SelectTrigger
              className="h-8 w-[160px]"
              data-testid="select-purger-alert-deliveries-success"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All outcomes</SelectItem>
              <SelectItem value="true">Successful only</SelectItem>
              <SelectItem value="false">Failed only</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 ml-auto"
          onClick={async () => {
            // Task #1350 — incident-ticket export. Honors the active
            // purger/outcome filters so the spreadsheet matches what's
            // on screen, and includes the full untruncated signature
            // and response snippet (the panel only shows previews).
            try {
              const params = new URLSearchParams();
              if (purgerFilter !== "all") params.set("purger", purgerFilter);
              if (successFilter !== "all") params.set("success", successFilter);
              const qs = params.toString();
              const r = await authFetch(
                `${API}/admin/webhook-purger-alert-deliveries.csv${
                  qs ? "?" + qs : ""
                }`,
              );
              if (!r.ok) {
                const body = await r.json().catch(() => ({}));
                throw new Error(
                  body?.error || `Download failed (HTTP ${r.status}).`,
                );
              }
              const blob = await r.blob();
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              const stamp = new Date().toISOString().slice(0, 10);
              a.download = `webhook-purger-alert-deliveries-${stamp}.csv`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              URL.revokeObjectURL(url);
            } catch (e) {
              toast({
                title: "Download failed",
                description:
                  e instanceof Error ? e.message : "Could not export CSV.",
                variant: "destructive",
              });
            }
          }}
          data-testid="button-purger-alert-deliveries-csv"
        >
          <Download className="h-3 w-3 mr-1.5" />
          Download CSV
          {typeof csvCount?.count === "number" ? (
            <span
              className="ml-1.5 text-muted-foreground"
              data-testid="text-purger-alert-deliveries-csv-count"
            >
              ({csvCount.count.toLocaleString()}
              {csvCount.count === 1 ? " row" : " rows"})
            </span>
          ) : null}
        </Button>
        {typeof csvCount?.count === "number" &&
        typeof csvCount?.exportCap === "number" &&
        csvCount.count > csvCount.exportCap ? (
          <p
            className="text-xs text-amber-700 self-center"
            data-testid="text-purger-alert-deliveries-csv-cap-warning"
          >
            Export is capped at {csvCount.exportCap.toLocaleString()} rows —
            narrow the filters to include all {csvCount.count.toLocaleString()}{" "}
            matches.
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground self-center">
          Showing the most recent {data?.rows.length ?? 0} deliveries. Older
          rows are pruned automatically.
        </p>
      </div>
      {isLoading ? (
        <div className="px-3 py-3 text-sm text-muted-foreground">Loading…</div>
      ) : error ? (
        <div
          className="px-3 py-3 text-sm text-destructive"
          data-testid="text-purger-alert-deliveries-error"
        >
          {error instanceof Error
            ? error.message
            : "Could not load delivery audit log."}
        </div>
      ) : !data || data.rows.length === 0 ? (
        <div
          className="px-3 py-3 text-sm text-muted-foreground"
          data-testid="text-purger-alert-deliveries-empty"
        >
          No webhook deliveries have been recorded yet.
        </div>
      ) : (
        <table
          className="w-full text-sm"
          data-testid="table-purger-alert-deliveries"
        >
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b">
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">
                Time
              </th>
              <th className="px-3 py-2 text-left font-medium">URL</th>
              <th className="px-3 py-2 text-left font-medium">Kind</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">
                Status
              </th>
              <th className="px-3 py-2 text-left font-medium">Signature</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr
                key={row.id}
                className="border-t first:border-t-0 align-top"
                data-testid={`row-purger-alert-delivery-${row.id}`}
              >
                <td className="px-3 py-2 text-xs whitespace-nowrap">
                  {fmtTime(row.sentAt)}
                  <div className="text-[10px] text-muted-foreground">
                    {PURGER_HISTORY_LABEL[row.purger] ?? row.purger}
                  </div>
                </td>
                <td className="px-3 py-2 font-mono text-[11px] break-all max-w-[260px]">
                  <span title={row.url}>{row.url}</span>
                </td>
                <td className="px-3 py-2">{kindBadge(row.kind)}</td>
                <td className="px-3 py-2 text-xs whitespace-nowrap">
                  {row.success ? (
                    <Badge
                      variant="outline"
                      className="text-emerald-700 border-emerald-300"
                    >
                      {row.statusCode != null
                        ? `HTTP ${row.statusCode}`
                        : "OK"}
                    </Badge>
                  ) : (
                    <Badge variant="destructive">
                      {row.statusCode != null
                        ? `HTTP ${row.statusCode}`
                        : "Network error"}
                    </Badge>
                  )}
                  {row.error && (
                    <div
                      className="text-[10px] text-muted-foreground break-words max-w-[220px] mt-1"
                      title={row.error}
                    >
                      {row.error.length > 100
                        ? row.error.slice(0, 100) + "…"
                        : row.error}
                    </div>
                  )}
                  {row.responseSnippet && (
                    <div
                      className="text-[10px] text-muted-foreground break-words max-w-[220px] mt-1"
                      title={row.responseSnippet}
                      data-testid={`text-purger-alert-delivery-response-${row.id}`}
                    >
                      <span className="font-medium">Response:</span>{" "}
                      {row.responseSnippet.length > 80
                        ? row.responseSnippet.slice(0, 80) + "…"
                        : row.responseSnippet}
                    </div>
                  )}
                </td>
                <td className="px-3 py-2 text-xs">
                  {row.signature ? (
                    <div className="flex items-start gap-1.5">
                      <code
                        className="font-mono text-[10px] break-all max-w-[260px]"
                        title={row.signature}
                        data-testid={`text-purger-alert-delivery-signature-${row.id}`}
                      >
                        {row.signature.length > 60
                          ? row.signature.slice(0, 60) + "…"
                          : row.signature}
                      </code>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2"
                        onClick={() => copySignature(row.signature)}
                        data-testid={`button-purger-alert-delivery-copy-signature-${row.id}`}
                        aria-label="Copy signature"
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>
                  ) : (
                    <span className="text-muted-foreground">
                      (unsigned)
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 text-xs whitespace-nowrap">
                  {!row.success ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2"
                      onClick={() => resend.mutate(row.id)}
                      disabled={
                        resend.isPending && resend.variables === row.id
                      }
                      data-testid={`button-purger-alert-delivery-resend-${row.id}`}
                    >
                      {resend.isPending && resend.variables === row.id
                        ? "Resending…"
                        : "Resend"}
                    </Button>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data?.hasMore && (
        <div className="border-t px-3 py-2 text-xs text-muted-foreground">
          Showing the most recent {data.rows.length} deliveries.
        </div>
      )}
    </div>
  );
}

export function PurgerAlertTab() {
  const { data, isLoading, error } = useQuery<PurgerAlertSettingsResponse>({
    queryKey: ["admin-purger-alert-settings"],
    queryFn: async () => {
      const r = await authFetch(`${API}/admin/webhook-purger-alert-settings`);
      if (r.status === 401 || r.status === 403) {
        throw new Error("You don't have permission to view purger alert settings.");
      }
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load (HTTP ${r.status}).`);
      }
      return r.json();
    },
    refetchInterval: 60_000,
    retry: false,
  });

  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<Partial<PurgerAlertSettingsResponse>>({});
  const [recipientsText, setRecipientsText] = useState<string>("");
  const [recipientsTouched, setRecipientsTouched] = useState(false);
  // Task #512 — webhook URLs textarea, sibling to the recipients
  // textarea. Stored as newline-separated text so each URL stays on its
  // own line and doesn't conflict with `,` or `;` in query strings.
  const [webhooksText, setWebhooksText] = useState<string>("");
  const [webhooksTouched, setWebhooksTouched] = useState(false);
  const [webhooksError, setWebhooksError] = useState<string | null>(null);

  useEffect(() => {
    if (data) {
      setForm({});
      setRecipientsText((data.extraRecipients ?? []).join(", "));
      setRecipientsTouched(false);
      setWebhooksText((data.webhookUrls ?? []).join("\n"));
      setWebhooksTouched(false);
      setWebhooksError(null);
    }
  }, [data]);

  const merged: PurgerAlertSettingsResponse | null = useMemo(() => {
    if (!data) return null;
    return { ...data, ...form };
  }, [data, form]);

  const save = useMutation({
    mutationFn: async (patch: Partial<PurgerAlertSettingsResponse>) => {
      const r = await authFetch(`${API}/admin/webhook-purger-alert-settings`, {
        method: "PATCH",
        headers: getAuthHeaders(),
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Failed to save");
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-purger-alert-settings"] });
      setForm({});
      setRecipientsTouched(false);
      setWebhooksTouched(false);
      toast({ title: "Saved", description: "Purger alert settings updated." });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Task #1288 — rotate the HMAC signing secret used to sign outbound
  // alert webhook POSTs. Returns the new settings shape so the panel
  // re-renders with the freshly-minted secret immediately.
  const rotateSecret = useMutation({
    mutationFn: async () => {
      const r = await authFetch(
        `${API}/admin/webhook-purger-alert-settings/rotate-secret`,
        { method: "POST", headers: getAuthHeaders() },
      );
      if (!r.ok) {
        throw new Error(
          (await r.json().catch(() => ({}))).error ?? "Rotate failed",
        );
      }
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-purger-alert-settings"] });
      toast({
        title: "Signing secret rotated",
        description:
          "Update every receiving service with the new secret — older signatures will fail verification.",
      });
    },
    onError: (e: Error) =>
      toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  const [secretRevealed, setSecretRevealed] = useState(false);
  // Task #1302 - selected URL drives the per-URL trailing delivery
  // history dialog. Null when the dialog is closed.
  const [historyUrl, setHistoryUrl] = useState<string | null>(null);
  const { user: currentUser } = useAuth();
  // Task #1340 — "Failures only" toggle inside the history dialog.
  // Task #1361 — originally persisted per-browser via localStorage.
  // Task #1399 — now persisted per-admin (keyed by user id) so each
  // admin keeps their own preference, mirroring the Window persistence
  // below. Admins triaging a flaky webhook don't have to re-enable it
  // every time they reopen the dialog; it survives reloads and re-mounts
  // of the Administration page. Signed-out / unknown users fall back to a
  // non-persisted in-memory default. Default for new admins stays
  // unchecked.
  const historyFailuresOnlyStorageKey =
    currentUser?.id != null
      ? `hims:purger-alert:history-failures-only:${currentUser.id}`
      : null;
  const [historyFailuresOnly, setHistoryFailuresOnlyState] = useState<boolean>(
    () => {
      if (typeof window === "undefined" || !historyFailuresOnlyStorageKey) {
        return false;
      }
      try {
        return (
          window.localStorage.getItem(historyFailuresOnlyStorageKey) === "1"
        );
      } catch {
        return false;
      }
    },
  );
  // If the signed-in admin changes while this tab is mounted (e.g. after
  // a re-login), re-read their stored preference so we don't keep showing
  // the previous user's value. We always reset to either the new admin's
  // stored value or the unchecked default — never leave the previous
  // admin's selection in place.
  useEffect(() => {
    if (typeof window === "undefined" || !historyFailuresOnlyStorageKey) {
      setHistoryFailuresOnlyState(false);
      return;
    }
    let next = false;
    try {
      next =
        window.localStorage.getItem(historyFailuresOnlyStorageKey) === "1";
    } catch {
      // Storage unavailable — fall back to the unchecked default.
    }
    setHistoryFailuresOnlyState(next);
  }, [historyFailuresOnlyStorageKey]);
  const setHistoryFailuresOnly = (value: boolean) => {
    setHistoryFailuresOnlyState(value);
    if (typeof window === "undefined" || !historyFailuresOnlyStorageKey) return;
    try {
      if (value) {
        window.localStorage.setItem(historyFailuresOnlyStorageKey, "1");
      } else {
        window.localStorage.removeItem(historyFailuresOnlyStorageKey);
      }
    } catch {
      // Ignore storage failures (private mode, quota, etc.) — the toggle
      // still works for the current session.
    }
  };
  // Task #1367 — admin-selectable trailing window size for the per-URL
  // delivery history dialog. Defaults to 20 to preserve prior behaviour.
  // Task #1382 — persisted per-admin in localStorage (keyed by user id)
  // so the choice survives page reloads and re-mounts of the
  // Administration page. Each admin gets their own remembered value
  // because the storage key embeds their user id; signed-out / unknown
  // users fall back to a non-persisted in-memory default. The
  // "Failures only" toggle above is persisted the same way (Task #1399).
  const historyLimitStorageKey =
    currentUser?.id != null
      ? `hims:purger-alert:history-limit:${currentUser.id}`
      : null;
  const [historyLimit, setHistoryLimitState] = useState<20 | 50 | 100>(() => {
    if (typeof window === "undefined" || !historyLimitStorageKey) return 20;
    try {
      const raw = window.localStorage.getItem(historyLimitStorageKey);
      const parsed = raw == null ? NaN : Number(raw);
      if (parsed === 20 || parsed === 50 || parsed === 100) return parsed;
    } catch {
      // Ignore storage access errors (private mode, quota, etc.) and
      // fall back to the default — persistence is a nice-to-have.
    }
    return 20;
  });
  // If the signed-in admin changes while this tab is mounted (e.g.
  // after a re-login), re-read their stored preference so we don't
  // keep showing the previous user's value. We always reset to either
  // the new admin's stored value or the 20-default — never leave the
  // previous admin's selection in place, even when the new admin has
  // no stored preference yet.
  useEffect(() => {
    if (typeof window === "undefined" || !historyLimitStorageKey) {
      setHistoryLimitState(20);
      return;
    }
    let next: 20 | 50 | 100 = 20;
    try {
      const raw = window.localStorage.getItem(historyLimitStorageKey);
      const parsed = raw == null ? NaN : Number(raw);
      if (parsed === 20 || parsed === 50 || parsed === 100) {
        next = parsed;
      }
    } catch {
      // Storage unavailable — fall back to the default.
    }
    setHistoryLimitState(next);
  }, [historyLimitStorageKey]);
  const setHistoryLimit = (value: 20 | 50 | 100) => {
    setHistoryLimitState(value);
    if (typeof window === "undefined" || !historyLimitStorageKey) return;
    try {
      window.localStorage.setItem(historyLimitStorageKey, String(value));
    } catch {
      // ignore
    }
  };
  const historyQuery = useQuery<WebhookDeliveryHistoryResponse>({
    queryKey: [
      "admin-purger-alert-deliveries",
      historyUrl,
      historyFailuresOnly,
      historyLimit,
    ],
    enabled: historyUrl != null,
    queryFn: async () => {
      const r = await authFetch(
        API + "/admin/webhook-purger-alert-deliveries?url=" +
          encodeURIComponent(historyUrl as string) +
          "&limit=" + String(historyLimit) +
          (historyFailuresOnly ? "&success=false" : ""),
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || ("Failed to load (HTTP " + r.status + ")."));
      }
      return r.json();
    },
  });
  const copySigningSecret = useCallback(async () => {
    const s = data?.signingSecret ?? "";
    if (!s) return;
    try {
      await navigator.clipboard.writeText(s);
      toast({ title: "Copied", description: "Signing secret copied to clipboard." });
    } catch {
      toast({
        title: "Copy failed",
        description: "Select the field and copy manually.",
        variant: "destructive",
      });
    }
  }, [data?.signingSecret, toast]);

  const [lastTestResult, setLastTestResult] = useState<{
    status: string;
    recipientCount: number;
    webhookCount?: number;
    webhookConfigured?: number;
    webhookResults?: Array<{
      url: string;
      ok: boolean;
      statusCode: number | null;
      error: string | null;
    }>;
  } | null>(null);

  const sendTest = useMutation({
    mutationFn: async (purgerType: PurgerAlertStateRow["purgerType"]) => {
      const r = await authFetch(`${API}/admin/webhook-purger-alert-settings/send-test`, {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({ purgerType }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Send failed");
      return r.json() as Promise<{
        status: string;
        recipientCount: number;
        webhookCount?: number;
        webhookConfigured?: number;
        webhookResults?: Array<{
          url: string;
          ok: boolean;
          statusCode: number | null;
          error: string | null;
        }>;
      }>;
    },
    onSuccess: (r) => {
      setLastTestResult(r);
      qc.invalidateQueries({ queryKey: ["admin-purger-alert-settings"] });
      let title = "Test alert not sent";
      let desc = `Status: ${r.status.replace(/^skipped_/, "").replace(/_/g, " ")}.`;
      if (r.status === "sent") {
        title = "Test alert sent";
        const webhookConfigured = r.webhookConfigured ?? 0;
        const parts = [`Delivered to ${r.recipientCount} email recipient(s)`];
        if (webhookConfigured > 0) {
          parts.push(`${r.webhookCount ?? 0}/${webhookConfigured} webhook URL(s) reached`);
        }
        desc = `${parts.join("; ")}.`;
        const failed = (r.webhookResults ?? []).filter((w) => !w.ok);
        if (failed.length > 0) {
          desc += ` ${failed.length} URL(s) failed — see the list below.`;
        }
      } else if (r.status === "send_failed") {
        title = "Test alert failed";
        desc = "All deliveries failed. Check SMTP / webhook destinations and server logs.";
      }
      const variant: "destructive" | undefined =
        r.status === "send_failed" ||
        (r.webhookResults ?? []).some((w) => !w.ok)
          ? "destructive"
          : undefined;
      toast({ title, description: desc, variant });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  // Task #1365 — fire the synthetic test payload at a single configured
  // webhook URL so admins iterating on one broken destination can retry
  // just that URL without paging every other on-call channel. The
  // backend records the attempt in the per-URL delivery audit log, so
  // we invalidate the parent settings query (which embeds the
  // `webhookDeliveries` summary) plus the deliveries audit list.
  const sendTestUrl = useMutation({
    mutationFn: async (url: string) => {
      const r = await authFetch(
        `${API}/admin/webhook-purger-alert-settings/send-test-url`,
        {
          method: "POST",
          headers: getAuthHeaders(),
          body: JSON.stringify({ url, purgerType: "delivery_body" }),
        },
      );
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(body?.error || `Retry failed (HTTP ${r.status}).`);
      }
      return body as {
        status: "sent" | "send_failed" | "url_not_configured";
        url: string;
        webhookResult: {
          url: string;
          ok: boolean;
          statusCode: number | null;
          error: string | null;
        } | null;
      };
    },
    onSuccess: (body) => {
      qc.invalidateQueries({ queryKey: ["admin-purger-alert-settings"] });
      qc.invalidateQueries({ queryKey: ["admin-purger-alert-deliveries"] });
      const w = body.webhookResult;
      if (body.status === "sent" && w?.ok) {
        toast({
          title: "Retry succeeded",
          description: `${body.url} accepted the test payload (HTTP ${w.statusCode ?? "OK"}).`,
        });
      } else {
        toast({
          title: "Retry failed",
          description:
            w?.error ||
            `Receiver rejected the test POST (HTTP ${w?.statusCode ?? "—"}).`,
          variant: "destructive",
        });
      }
    },
    onError: (e: Error) =>
      toast({ title: "Retry failed", description: e.message, variant: "destructive" }),
  });
  const sendTestUrlPending = sendTestUrl.isPending
    ? (sendTestUrl.variables as string | undefined) ?? null
    : null;

  if (isLoading) {
    return <div className="h-48 bg-muted animate-pulse rounded-lg" />;
  }
  if (error || !merged) {
    return (
      <Card data-testid="card-purger-alert-error">
        <CardHeader>
          <CardTitle>Purger Stall Alerts</CardTitle>
          <CardDescription className="text-destructive">
            {error instanceof Error ? error.message : "Could not load purger alert settings."}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const parseRecipients = (text: string): string[] =>
    text.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);

  // Task #512 — webhook URLs are newline-separated so query strings with
  // commas/semicolons in them remain intact. Validates http/https client-
  // side too so admins get instant feedback before saving.
  const parseWebhookUrls = (
    text: string,
  ): { urls: string[]; error: string | null } => {
    const urls: string[] = [];
    for (const raw of text.split(/[\n]+/)) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        return { urls: [], error: `Invalid URL: ${trimmed}` };
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return {
          urls: [],
          error: `Only http/https URLs are allowed: ${trimmed}`,
        };
      }
      urls.push(parsed.toString());
    }
    return { urls, error: null };
  };

  const handleSave = () => {
    const patch: Partial<PurgerAlertSettingsResponse> = { ...form };
    if (recipientsTouched) {
      patch.extraRecipients = parseRecipients(recipientsText);
    }
    if (webhooksTouched) {
      const { urls, error: parseErr } = parseWebhookUrls(webhooksText);
      if (parseErr) {
        setWebhooksError(parseErr);
        toast({
          title: "Invalid webhook URL",
          description: parseErr,
          variant: "destructive",
        });
        return;
      }
      setWebhooksError(null);
      patch.webhookUrls = urls;
    }
    if (Object.keys(patch).length === 0) {
      toast({ title: "No changes", description: "Nothing to save." });
      return;
    }
    save.mutate(patch);
  };

  const fmtSince = (iso: string) => {
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return iso;
    const mins = Math.max(0, Math.floor((Date.now() - t) / 60_000));
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} h ${mins % 60} min ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  };

  return (
    <Card data-testid="card-purger-alert-settings">
      <CardHeader>
        <CardTitle>Purger Stall Alerts</CardTitle>
        <CardDescription>
          Sends a near-real-time email and/or webhook (Slack, PagerDuty, Opsgenie, MS Teams, generic JSON sink) when a webhook purger stops succeeding for too long, or when several ticks in a row fail. A "recovered" notification follows once the purger ticks successfully again. Closes the gap between failures and the next daily digest.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {merged.smtpConfigured === false && (
          <div className="flex items-start gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
            <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
            <div>
              <div className="font-medium">SMTP is not configured.</div>
              <div className="text-xs mt-0.5">Email alerts will only be delivered once SMTP is set on the server. Webhook URLs (Slack, PagerDuty, MS Teams, etc.) still work without SMTP.</div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between" data-testid="toggle-purger-alert-enabled">
          <div>
            <p className="font-medium">Enable real-time alerting</p>
            <p className="text-sm text-muted-foreground">When off, no alert or recovery emails are sent regardless of purger health.</p>
          </div>
          <Switch
            checked={merged.alertEnabled}
            onCheckedChange={(v) => setForm((p) => ({ ...p, alertEnabled: v }))}
            data-testid="switch-purger-alert-enabled"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Stall threshold (minutes)</Label>
            <Input
              type="number" min={1} max={7 * 24 * 60}
              value={merged.stallMinutes}
              onChange={(e) => setForm((p) => ({ ...p, stallMinutes: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-alert-stall-minutes"
            />
            <p className="text-xs text-muted-foreground">Alert fires when a purger has gone this long without a successful tick.</p>
          </div>
          <div className="space-y-2">
            <Label>Consecutive failed ticks</Label>
            <Input
              type="number" min={1} max={100}
              value={merged.consecutiveFailures}
              onChange={(e) => setForm((p) => ({ ...p, consecutiveFailures: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-alert-consecutive"
            />
            <p className="text-xs text-muted-foreground">Alert also fires when this many ticks in a row fail.</p>
          </div>
          <div className="space-y-2">
            <Label>Delivery log retention (days)</Label>
            <Input
              type="number" min={1} max={365}
              value={merged.deliveryRetentionDays ?? 30}
              onChange={(e) => setForm((p) => ({ ...p, deliveryRetentionDays: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-alert-delivery-retention-days"
            />
            <p className="text-xs text-muted-foreground">
              How long per-URL webhook POST attempts are kept before automatic
              cleanup. The latest success and latest error per URL are always
              preserved so this panel still works after long quiet periods.
            </p>
          </div>
          <div className="space-y-2">
            <Label>Alert history retention (days)</Label>
            <Input
              type="number" min={1} max={3650}
              value={merged.historyRetentionDays ?? 365}
              onChange={(e) => setForm((p) => ({ ...p, historyRetentionDays: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-alert-history-retention-days"
            />
            <p className="text-xs text-muted-foreground">
              How long the alert/recovery history shown below is kept before
              automatic pruning. Older incidents are removed once they fall
              outside this window (1–3650 days).
            </p>
          </div>
          <div className="space-y-2">
            <Label>Alert history max rows</Label>
            <Input
              type="number" min={100} max={1000000} step={100}
              value={merged.historyMaxRows ?? 5000}
              onChange={(e) => setForm((p) => ({ ...p, historyMaxRows: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-alert-history-max-rows"
            />
            <p className="text-xs text-muted-foreground">
              Hard cap on the number of history rows kept regardless of age, so
              a very chatty install stays bounded. The newest rows are always
              preserved (100–1,000,000 rows).
            </p>
          </div>
        </div>

        <div className="space-y-2">
          <Label>Alert recipients</Label>
          <Textarea
            value={recipientsText}
            onChange={(e) => { setRecipientsText(e.target.value); setRecipientsTouched(true); }}
            placeholder="oncall@example.com, ops-pager@example.com"
            rows={3}
            data-testid="textarea-purger-alert-recipients"
          />
          <p className="text-xs text-muted-foreground">
            Comma-, semicolon- or newline-separated. Org/super admins and finance leads always receive alerts in addition to these.
          </p>
        </div>

        <div className="space-y-2">
          <Label>Webhook URLs</Label>
          <Textarea
            value={webhooksText}
            onChange={(e) => {
              setWebhooksText(e.target.value);
              setWebhooksTouched(true);
              setWebhooksError(null);
            }}
            placeholder={"https://hooks.slack.com/services/T000/B000/xxxx\nhttps://events.pagerduty.com/integration/<key>/enqueue"}
            rows={3}
            data-testid="textarea-purger-alert-webhook-urls"
          />
          <p className="text-xs text-muted-foreground">
            One URL per line. Each transition (alert / recovery) POSTs a small JSON payload (<code>purger</code>, <code>kind</code>, <code>message</code>, <code>since</code>, <code>dashboardUrl</code>) so Slack incoming webhooks, PagerDuty/Opsgenie events, MS Teams connectors, or any generic JSON sink can page on-call.
          </p>
          {webhooksError && (
            <p className="text-xs text-destructive" data-testid="text-purger-alert-webhook-error">
              {webhooksError}
            </p>
          )}
          {/* Task #1330 — live channel-format preview, updates as the
              admin types so they can confirm at a glance whether each
              URL will land as a Slack card, Teams MessageCard, or
              generic JSON BEFORE saving. */}
          {(() => {
            const lines = webhooksText
              .split(/\n+/)
              .map((l) => l.trim())
              .filter(Boolean);
            if (lines.length === 0) return null;
            return (
              <ul
                className="space-y-1 pt-1"
                data-testid="list-purger-alert-webhook-preview"
              >
                {lines.map((url, idx) => (
                  <li
                    key={`${idx}-${url}`}
                    className="flex items-center gap-2 text-xs"
                    data-testid={`row-purger-alert-webhook-preview-${idx}`}
                  >
                    <WebhookProviderBadge url={url} />
                    <WebhookUrlWarningChip url={url} />
                    <span className="font-mono text-muted-foreground truncate">
                      {url}
                    </span>
                  </li>
                ))}
              </ul>
            );
          })()}
        </div>

        <div className="rounded-md border">
          <div className="border-b px-3 py-2 text-xs uppercase tracking-wide text-muted-foreground bg-muted/30">Current status</div>
          <table className="w-full text-sm" data-testid="table-purger-alert-state">
            <tbody>
              {(merged.state ?? []).map((s) => {
                const disarmed =
                  s.purgerType === "filter_rescue" &&
                  merged.filterRescueDisarmed === true;
                return (
                  <tr
                    key={s.purgerType}
                    className="border-t first:border-t-0"
                    data-testid={`row-purger-alert-state-${s.purgerType}`}
                  >
                    <td className="px-3 py-2 font-medium">
                      {PURGER_LABEL[s.purgerType] ?? s.purgerType}
                    </td>
                    <td className="px-3 py-2">
                      {disarmed ? (
                        <Badge
                          variant="outline"
                          className="text-slate-700 border-slate-300 bg-slate-50"
                          data-testid={`badge-purger-alert-state-disarmed-${s.purgerType}`}
                        >
                          Not watched
                        </Badge>
                      ) : s.state === "alerting" ? (
                        <Badge variant="destructive">Alerting</Badge>
                      ) : (
                        <Badge variant="outline" className="text-emerald-700 border-emerald-300">Healthy</Badge>
                      )}
                    </td>
                    <td className="px-3 py-2 text-muted-foreground text-xs">
                      {disarmed ? (
                        <span
                          data-testid={`text-purger-alert-state-disarmed-${s.purgerType}`}
                        >
                          Purger disarmed on this replica
                          (<code>WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0</code>);
                          stall watcher is paused here.
                        </span>
                      ) : (
                        <>
                          {s.lastMessage || "(no evaluation yet)"}
                          {(s.lastAlertSentAt || s.lastRecoverySentAt) && (
                            <div
                              className="mt-1 space-x-2"
                              data-testid={`text-purger-alert-state-timestamps-${s.purgerType}`}
                            >
                              {s.lastAlertSentAt && (
                                <span>
                                  Last alert {fmtSince(s.lastAlertSentAt)}
                                </span>
                              )}
                              {s.lastRecoverySentAt && (
                                <span>
                                  Last recovery {fmtSince(s.lastRecoverySentAt)}
                                </span>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right text-xs text-muted-foreground whitespace-nowrap">
                      {disarmed
                        ? "—"
                        : s.state === "alerting"
                          ? `Alerting since ${fmtSince(s.stateSince)}`
                          : `Healthy since ${fmtSince(s.stateSince)}`}
                    </td>
                  </tr>
                );
              })}
              {(merged.state ?? []).length === 0 && (
                <tr><td className="px-3 py-2 text-muted-foreground text-sm" colSpan={4}>No state recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {(merged.webhookUrls ?? []).length > 0 && (
          <div className="rounded-md border" data-testid="card-purger-alert-webhook-deliveries">
            <div className="border-b px-3 py-2 text-xs uppercase tracking-wide text-muted-foreground bg-muted/30">
              Per-URL delivery status
            </div>
            <table className="w-full text-sm" data-testid="table-purger-alert-webhook-deliveries">
              <thead className="text-xs text-muted-foreground">
                <tr className="border-b">
                  <th className="px-3 py-2 text-left font-medium">URL</th>
                  <th className="px-3 py-2 text-left font-medium">Last success</th>
                  <th className="px-3 py-2 text-left font-medium">Last error</th>
                  <th className="px-3 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {(merged.webhookDeliveries ?? []).map((d) => {
                  const neverDelivered = !d.lastSuccessAt && !d.lastErrorAt;
                  const failingNow =
                    !!d.lastErrorAt &&
                    (!d.lastSuccessAt ||
                      new Date(d.lastErrorAt).getTime() >
                        new Date(d.lastSuccessAt).getTime());
                  return (
                    <tr
                      key={d.url}
                      className="border-t first:border-t-0 align-top"
                      data-testid={`row-purger-alert-webhook-delivery-${d.url}`}
                    >
                      <td className="px-3 py-2 font-mono text-xs break-all max-w-[260px]">
                        <div className="flex items-center gap-2 flex-wrap">
                          {failingNow ? (
                            <Badge variant="destructive" className="text-[10px]">
                              Failing
                            </Badge>
                          ) : neverDelivered ? (
                            <Badge variant="outline" className="text-[10px]">
                              Untested
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="text-emerald-700 border-emerald-300 text-[10px]"
                            >
                              OK
                            </Badge>
                          )}
                          {d.provider && WEBHOOK_PROVIDER_BADGE[d.provider] && (
                            <Badge
                              variant="outline"
                              className={`text-[10px] ${WEBHOOK_PROVIDER_BADGE[d.provider].className}`}
                              title={
                                d.provider === "generic"
                                  ? "POSTs the generic JSON payload — receiver must parse the fields manually."
                                  : `Auto-formatted ${WEBHOOK_PROVIDER_BADGE[d.provider].label} payload.`
                              }
                              data-testid={`badge-purger-alert-webhook-provider-${d.url}`}
                            >
                              {WEBHOOK_PROVIDER_BADGE[d.provider].label}
                            </Badge>
                          )}
                          <button
                            type="button"
                            onClick={() => setHistoryUrl(d.url)}
                            className="truncate text-left hover:underline focus:underline focus:outline-none"
                            title={"View recent delivery history for " + d.url}
                            data-testid={"button-purger-alert-webhook-history-" + d.url}
                          >
                            {d.url}
                          </button>
                        </div>
                        {d.pagerDutyRoutingKeyMissing && (
                          <div
                            className="mt-1 text-[11px] font-sans text-amber-800 bg-amber-50 border border-amber-300 rounded px-2 py-1"
                            data-testid={`warning-purger-alert-pagerduty-routing-key-${d.url}`}
                          >
                            Missing PagerDuty <code>routing_key</code>. Append it as
                            {" "}<code>?routing_key=&lt;integration-key&gt;</code> or
                            {" "}<code>/v2/enqueue/&lt;integration-key&gt;</code> — POSTs will be rejected otherwise.
                          </div>
                        )}
                        {/* Task #1360 — Slack URL on hooks.slack.com whose
                            path isn't the full /services/<team>/<channel>/<token>
                            shape. Slack 4xxs every POST otherwise. */}
                        {d.slackPathMalformed && (
                          <div
                            className="mt-1 text-[11px] font-sans text-amber-800 bg-amber-50 border border-amber-300 rounded px-2 py-1"
                            data-testid={`warning-purger-alert-slack-path-${d.url}`}
                          >
                            Slack URL looks incomplete. Expected
                            {" "}<code>/services/&lt;team&gt;/&lt;channel&gt;/&lt;token&gt;</code>
                            {" "}(e.g.
                            {" "}<code>/services/T000/B000/xxxxxxxxxxxx</code>) — POSTs will be rejected otherwise.
                          </div>
                        )}
                        {/* Task #1360 — Teams-shaped path on the wrong host
                            (anything not *.webhook.office.com). Teams 4xxs
                            every POST otherwise. */}
                        {d.teamsHostUnexpected && (
                          <div
                            className="mt-1 text-[11px] font-sans text-amber-800 bg-amber-50 border border-amber-300 rounded px-2 py-1"
                            data-testid={`warning-purger-alert-teams-host-${d.url}`}
                          >
                            Teams webhook host looks wrong. Expected a
                            {" "}<code>*.webhook.office.com</code> URL
                            {" "}(e.g.
                            {" "}<code>https://&lt;tenant&gt;.webhook.office.com/webhookb2/…</code>) — POSTs will be rejected otherwise.
                          </div>
                        )}
                        {/* Task #1423 — Discord URL on
                            discord.com/discordapp.com whose path isn't the
                            full /api/webhooks/<id>/<token> shape. Discord
                            4xxs every POST otherwise. */}
                        {d.discordPathMalformed && (
                          <div
                            className="mt-1 text-[11px] font-sans text-amber-800 bg-amber-50 border border-amber-300 rounded px-2 py-1"
                            data-testid={`warning-purger-alert-discord-path-${d.url}`}
                          >
                            Discord URL looks incomplete. Expected
                            {" "}<code>/api/webhooks/&lt;id&gt;/&lt;token&gt;</code>
                            {" "}(e.g.
                            {" "}<code>/api/webhooks/123456789012345678/xxxxxxxxxxxx</code>) — POSTs will be rejected otherwise.
                          </div>
                        )}
                        {/* Task #1417 — Teams URL on the correct
                            *.webhook.office.com host whose path isn't the
                            full /webhookb2/<guid>@<tenant>/IncomingWebhook/<id>/<conn>
                            shape. Teams 4xxs every POST otherwise. */}
                        {d.teamsPathMalformed && (
                          <div
                            className="mt-1 text-[11px] font-sans text-amber-800 bg-amber-50 border border-amber-300 rounded px-2 py-1"
                            data-testid={`warning-purger-alert-teams-path-${d.url}`}
                          >
                            Teams URL looks incomplete. Expected
                            {" "}<code>/webhookb2/&lt;guid&gt;@&lt;tenant&gt;/IncomingWebhook/&lt;id&gt;/&lt;conn&gt;</code>
                            {" "}— POSTs will be rejected otherwise.
                          </div>
                        )}
                        {/* Task #1374 — sustained 401/403 with a non-empty
                            response snippet → the receiver is silently
                            rejecting our signature on every alert. Clicking
                            opens the same delivery-history dialog the URL
                            button does so admins can read the receiver's
                            exact rejection reason. */}
                        {d.signatureRejected && (
                          <div
                            className="mt-1 text-[11px] font-sans text-rose-900 bg-rose-50 border border-rose-300 rounded px-2 py-1"
                            data-testid={`warning-purger-alert-signature-rejected-${d.url}`}
                          >
                            <div>
                              <span className="font-medium">
                                Signature rejected by receiver.
                              </span>{" "}
                              All {d.signatureRejectionWindowSize ?? 3} of
                              the last {d.signatureRejectionWindowSize ?? 3}{" "}
                              attempts came back HTTP{" "}
                              {(d.signatureRejectionStatusCodes ?? []).join(
                                "/",
                              ) || "401/403"}{" "}
                              with an error body — re-paste the signing
                              secret on the receiver side, then re-test to
                              confirm the rotation worked.
                            </div>
                            {/* Task #1386 — one-click "I've fixed it"
                                action. Fires the same signed synthetic
                                POST as the row's Retry button (via
                                `sendTestUrl`), which refetches the
                                per-URL summary on success/failure and
                                drops the banner once the trailing window
                                is no longer dominated by 401/403. */}
                            <div className="mt-1.5 flex items-center gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => sendTestUrl.mutate(d.url)}
                                disabled={sendTestUrlPending !== null}
                                className="h-7 px-2 text-[11px] border-rose-400 bg-white text-rose-900 hover:bg-rose-100"
                                title={
                                  "Send a fresh signed test POST to " +
                                  d.url +
                                  " to confirm the new secret works."
                                }
                                data-testid={`button-purger-alert-signature-rejected-retest-${d.url}`}
                              >
                                <RefreshCw className="h-3 w-3 mr-1" />
                                {sendTestUrlPending === d.url
                                  ? "Re-testing…"
                                  : "I've fixed it — re-test now"}
                              </Button>
                              <button
                                type="button"
                                onClick={() => setHistoryUrl(d.url)}
                                className="underline text-rose-900 hover:text-rose-700 focus:outline-none focus:ring-1 focus:ring-rose-400 rounded"
                                title={
                                  "View recent delivery history for " +
                                  d.url
                                }
                                data-testid={`button-purger-alert-signature-rejected-history-${d.url}`}
                              >
                                View delivery history
                              </button>
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs whitespace-nowrap">
                        {d.lastSuccessAt ? (
                          <span className="text-emerald-700">
                            {fmtSince(d.lastSuccessAt)}
                            {d.lastSuccessStatusCode != null && (
                              <span className="text-muted-foreground ml-1">
                                (HTTP {d.lastSuccessStatusCode})
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Never</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {d.lastErrorAt ? (
                          <div className="space-y-0.5">
                            <div className="text-destructive whitespace-nowrap flex items-center gap-1">
                              <span>{fmtSince(d.lastErrorAt)}</span>
                              {d.lastErrorStatusCode != null && (
                                <span className="text-muted-foreground ml-1">
                                  (HTTP {d.lastErrorStatusCode})
                                </span>
                              )}
                              {/* Task #1364 — surface a distinct "Timeout"
                                  badge when the failing POST was aborted on
                                  the WEBHOOK_TIMEOUT_MS deadline so admins
                                  can tell a slow endpoint apart from a real
                                  network / DNS / TCP error without opening
                                  the history drawer. */}
                              {d.lastErrorStatusCode == null &&
                                d.lastErrorMessage &&
                                /^Timed out after/i.test(
                                  d.lastErrorMessage,
                                ) && (
                                  <Badge
                                    variant="outline"
                                    className="text-amber-700 border-amber-300 text-[10px] ml-1"
                                    data-testid={`badge-purger-alert-webhook-timeout-${d.url}`}
                                  >
                                    Timeout
                                  </Badge>
                                )}
                            </div>
                            {d.lastErrorMessage && (
                              <div
                                className="text-muted-foreground break-words max-w-[320px]"
                                title={d.lastErrorMessage}
                              >
                                {d.lastErrorMessage.length > 140
                                  ? d.lastErrorMessage.slice(0, 140) + "…"
                                  : d.lastErrorMessage}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">None</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => sendTestUrl.mutate(d.url)}
                          disabled={sendTestUrlPending !== null}
                          title={
                            failingNow
                              ? "Re-run the synthetic test alert against this URL only — won't page other channels."
                              : "Re-run the synthetic test alert against this URL only."
                          }
                          data-testid={`button-purger-alert-webhook-retry-${d.url}`}
                        >
                          <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                          {sendTestUrlPending === d.url ? "Retrying…" : "Retry"}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div
          className="rounded-md border"
          data-testid="card-purger-alert-signing-secret"
        >
          <div className="border-b px-3 py-2 text-xs uppercase tracking-wide text-muted-foreground bg-muted/30">
            Webhook signing secret
          </div>
          <div className="p-3 space-y-3">
            <p className="text-xs text-muted-foreground">
              Every outbound POST is signed with this HMAC-SHA256 secret so
              receivers can verify the request really came from this HIMS
              install (not a leaked dashboard URL or a typo in someone else's
              webhook config). Two headers are sent on every request:
              <br />
              <code className="font-mono">X-HIMS-Timestamp: &lt;unix-seconds&gt;</code>
              <br />
              <code className="font-mono">
                X-HIMS-Signature: t=&lt;unix-seconds&gt;,v1=&lt;hex-hmac&gt;
              </code>
            </p>
            <div className="flex items-center gap-2">
              <Input
                readOnly
                type={secretRevealed ? "text" : "password"}
                value={merged.signingSecret ?? ""}
                className="font-mono text-xs"
                data-testid="input-purger-alert-signing-secret"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setSecretRevealed((v) => !v)}
                data-testid="button-toggle-signing-secret"
                aria-label={secretRevealed ? "Hide secret" : "Reveal secret"}
              >
                {secretRevealed ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={copySigningSecret}
                disabled={!merged.signingSecret}
                data-testid="button-copy-signing-secret"
              >
                <Copy className="h-3.5 w-3.5 mr-1.5" />
                Copy
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (
                    typeof window !== "undefined" &&
                    !window.confirm(
                      "Rotate the signing secret? Every receiving service will need to be updated with the new value or it will reject signed alerts.",
                    )
                  ) {
                    return;
                  }
                  rotateSecret.mutate();
                }}
                disabled={rotateSecret.isPending}
                data-testid="button-rotate-signing-secret"
              >
                <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
                {rotateSecret.isPending ? "Rotating…" : "Rotate"}
              </Button>
            </div>
            <details
              className="text-xs"
              data-testid="details-signing-recipe"
            >
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                How to verify on the receiving side
              </summary>
              <div className="mt-2 space-y-2 text-muted-foreground">
                <p>
                  Reject anything where <code className="font-mono">X-HIMS-Timestamp</code>{" "}
                  is more than 5 minutes old (replay defence), then recompute
                  the HMAC and compare with the <code className="font-mono">v1=</code>{" "}
                  segment in <code className="font-mono">X-HIMS-Signature</code> using a
                  constant-time comparison.
                </p>
                <pre className="bg-muted/40 rounded p-2 overflow-x-auto font-mono text-[11px] leading-snug">{`# Node.js
const crypto = require("crypto");
const ts = req.headers["x-hims-timestamp"];
const sig = req.headers["x-hims-signature"]; // "t=...,v1=..."
const v1 = sig.split(",").find(p => p.startsWith("v1=")).slice(3);
const expected = crypto
  .createHmac("sha256", SIGNING_SECRET)
  .update(\`\${ts}.\${rawBody}\`)
  .digest("hex");
if (!crypto.timingSafeEqual(Buffer.from(v1, "hex"),
                            Buffer.from(expected, "hex"))) {
  return res.status(401).end();
}`}</pre>
                <pre className="bg-muted/40 rounded p-2 overflow-x-auto font-mono text-[11px] leading-snug">{`# Python
import hmac, hashlib
ts  = request.headers["X-HIMS-Timestamp"]
sig = request.headers["X-HIMS-Signature"]      # "t=...,v1=..."
v1  = dict(p.split("=", 1) for p in sig.split(","))["v1"]
expected = hmac.new(SIGNING_SECRET.encode(),
                    f"{ts}.{raw_body}".encode(),
                    hashlib.sha256).hexdigest()
if not hmac.compare_digest(v1, expected):
    abort(401)`}</pre>
              </div>
            </details>
          </div>
        </div>

        <PurgerAlertHistoryTable />

        <PurgerAlertDeliveriesTable />

        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            onClick={handleSave}
            disabled={save.isPending || (Object.keys(form).length === 0 && !recipientsTouched && !webhooksTouched)}
            data-testid="button-save-purger-alert"
          >
            {save.isPending ? "Saving..." : "Save settings"}
          </Button>
          <Button
            variant="outline"
            onClick={() => sendTest.mutate("delivery_body")}
            disabled={sendTest.isPending}
            data-testid="button-send-purger-alert-test"
          >
            <Send className="h-3.5 w-3.5 mr-1.5" />
            {sendTest.isPending ? "Sending..." : "Send test alert"}
          </Button>
        </div>

        {lastTestResult && (lastTestResult.webhookResults ?? []).length > 0 && (
          <div
            className="rounded-md border"
            data-testid="card-purger-alert-test-results"
          >
            <div className="border-b px-3 py-2 text-xs uppercase tracking-wide text-muted-foreground bg-muted/30">
              Last test results
            </div>
            <ul className="divide-y text-xs">
              {(lastTestResult.webhookResults ?? []).map((w) => (
                <li
                  key={w.url}
                  className="px-3 py-2 flex items-start gap-2"
                  data-testid={`row-purger-alert-test-result-${w.url}`}
                >
                  {w.ok ? (
                    <Badge
                      variant="outline"
                      className="text-emerald-700 border-emerald-300 text-[10px]"
                    >
                      Pass
                    </Badge>
                  ) : (
                    <Badge variant="destructive" className="text-[10px]">
                      Fail
                    </Badge>
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="font-mono break-all">{w.url}</div>
                    {w.ok ? (
                      w.statusCode != null && (
                        <div className="text-muted-foreground">
                          HTTP {w.statusCode}
                        </div>
                      )
                    ) : (
                      <div className="text-destructive break-words flex items-start gap-1.5 flex-wrap">
                        {/* Task #1364 — same Timeout badge as the per-URL
                            grid so the synthetic "Send test alert" result
                            also distinguishes an aborted-on-deadline
                            destination from a generic network failure. */}
                        {w.statusCode == null &&
                          w.error &&
                          /^Timed out after/i.test(w.error) && (
                            <Badge
                              variant="outline"
                              className="text-amber-700 border-amber-300 text-[10px]"
                              data-testid={`badge-purger-alert-test-timeout-${w.url}`}
                            >
                              Timeout
                            </Badge>
                          )}
                        <span>{w.error ?? "Delivery failed"}</span>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>

      <Dialog
        open={historyUrl != null}
        onOpenChange={(o) => {
          if (!o) {
            setHistoryUrl(null);
            // Task #1361 — keep the "Failures only" preference across
            // dialog opens (persisted to localStorage above). Admins
            // triaging a flaky webhook shouldn't have to re-enable it
            // every time. Flipping the toggle off clears it.
          }
        }}
      >
        <DialogContent
          className="max-w-2xl"
          data-testid="dialog-purger-alert-webhook-history"
        >
          <DialogHeader>
            <DialogTitle>Recent delivery history</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <div
              className="text-xs font-mono break-all text-muted-foreground"
              data-testid="text-purger-alert-webhook-history-url"
            >
              {historyUrl}
            </div>
            <div className="flex items-center gap-2 pt-1">
              <Switch
                id="purger-alert-webhook-history-failures-only"
                checked={historyFailuresOnly}
                onCheckedChange={(v) => setHistoryFailuresOnly(!!v)}
                data-testid="switch-purger-alert-webhook-history-failures-only"
              />
              <Label
                htmlFor="purger-alert-webhook-history-failures-only"
                className="text-xs cursor-pointer"
              >
                Failures only
              </Label>
              {/* Task #1367 — admin-selectable trailing window size.
                  The server already supports limit up to 200; we expose
                  the common diagnostic sizes (20 / 50 / 100). */}
              <Label
                htmlFor="purger-alert-webhook-history-limit"
                className="text-xs text-muted-foreground ml-2"
              >
                Window
              </Label>
              <Select
                value={String(historyLimit)}
                onValueChange={(v) =>
                  setHistoryLimit(Number(v) as 20 | 50 | 100)
                }
              >
                <SelectTrigger
                  id="purger-alert-webhook-history-limit"
                  className="h-7 w-24 text-xs"
                  data-testid="select-purger-alert-webhook-history-limit"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="20">Last 20</SelectItem>
                  <SelectItem value="50">Last 50</SelectItem>
                  <SelectItem value="100">Last 100</SelectItem>
                </SelectContent>
              </Select>
              {/* Task #1352 — at-a-glance "X failures / Y attempts" counter
                  for the trailing window. Computed server-side so it stays
                  stable when the "Failures only" toggle hides green rows
                  client-side, and refreshes whenever the query refetches. */}
              {historyQuery.data &&
                typeof historyQuery.data.windowAttempts === "number" &&
                typeof historyQuery.data.windowFailures === "number" &&
                historyQuery.data.windowAttempts > 0 && (
                  <span
                    className={
                      "ml-auto text-xs tabular-nums " +
                      (historyQuery.data.windowFailures > 0
                        ? "text-destructive font-medium"
                        : "text-muted-foreground")
                    }
                    data-testid="text-purger-alert-webhook-history-counter"
                    title="Totals for the trailing window of attempts (alerts, recoveries, and tests)."
                  >
                    {historyQuery.data.windowFailures} failure
                    {historyQuery.data.windowFailures === 1 ? "" : "s"}
                    {" / "}
                    {historyQuery.data.windowAttempts} attempt
                    {historyQuery.data.windowAttempts === 1 ? "" : "s"}
                  </span>
                )}
            </div>
            {historyQuery.isLoading && (
              <div
                className="text-sm text-muted-foreground"
                data-testid="text-purger-alert-webhook-history-loading"
              >
                Loading recent attempts...
              </div>
            )}
            {historyQuery.error && (
              <div
                className="text-sm text-destructive"
                data-testid="text-purger-alert-webhook-history-error"
              >
                {(historyQuery.error as Error).message}
              </div>
            )}
            {historyQuery.data && historyQuery.data.rows.length === 0 && (
              <div
                className="text-sm text-muted-foreground"
                data-testid="text-purger-alert-webhook-history-empty"
              >
                {historyFailuresOnly
                  ? "No failed POSTs recorded for this URL in the recent window."
                  : "No POSTs recorded for this URL yet."}
              </div>
            )}
            {historyQuery.data && historyQuery.data.rows.length > 0 && (
              <div className="rounded-md border max-h-[60vh] overflow-y-auto">
                <table
                  className="w-full text-sm"
                  data-testid="table-purger-alert-webhook-history"
                >
                  <thead className="text-xs text-muted-foreground bg-muted/30">
                    <tr className="border-b">
                      <th className="px-3 py-2 text-left font-medium">When</th>
                      <th className="px-3 py-2 text-left font-medium">Kind</th>
                      <th className="px-3 py-2 text-left font-medium">Status</th>
                      <th className="px-3 py-2 text-left font-medium">Detail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyQuery.data.rows.map((row) => {
                      // Task #1345 — friendly kind label matching the
                      // signed delivery audit log's `kindBadge` so admins
                      // see "Stall" / "Consecutive failures" / "Recovery"
                      // / "Test" rather than the raw enum value.
                      const kindLabel =
                        row.kind === "recovery"
                          ? "Recovery"
                          : row.kind === "test"
                            ? "Test"
                            : row.kind === "consecutive_failures"
                              ? "Consecutive failures"
                              : "Stall";
                      const kindVariant: "outline" | "destructive" =
                        row.kind === "recovery" || row.kind === "test"
                          ? "outline"
                          : "destructive";
                      const kindClass =
                        row.kind === "recovery"
                          ? "text-emerald-700 border-emerald-300 text-[10px]"
                          : "text-[10px]";
                      let absTimestamp = row.sentAt;
                      try {
                        const d = new Date(row.sentAt);
                        if (!Number.isNaN(d.getTime())) {
                          absTimestamp = d.toLocaleString();
                        }
                      } catch {
                        // fall back to raw ISO string in the title
                      }
                      return (
                      <tr
                        key={row.id}
                        className="border-t first:border-t-0 align-top"
                        data-testid={"row-purger-alert-webhook-history-" + row.id}
                      >
                        <td
                          className="px-3 py-2 text-xs whitespace-nowrap"
                          title={absTimestamp}
                        >
                          {fmtSince(row.sentAt)}
                        </td>
                        <td className="px-3 py-2 text-xs">
                          <Badge variant={kindVariant} className={kindClass}>
                            {kindLabel}
                          </Badge>
                        </td>
                        <td className="px-3 py-2 text-xs whitespace-nowrap">
                          {row.success ? (
                            <Badge
                              variant="outline"
                              className="text-emerald-700 border-emerald-300 text-[10px]"
                            >
                              OK{row.statusCode != null ? " " + row.statusCode : ""}
                            </Badge>
                          ) : (
                            <Badge variant="destructive" className="text-[10px]">
                              Fail{row.statusCode != null ? " " + row.statusCode : ""}
                            </Badge>
                          )}
                        </td>
                        <td className="px-3 py-2 text-xs break-words max-w-[280px]">
                          {row.success ? (
                            <span className="text-muted-foreground">-</span>
                          ) : (
                            <span
                              className="text-muted-foreground"
                              title={row.error ?? ""}
                            >
                              {row.error ?? "(no error message)"}
                            </span>
                          )}
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-[11px] text-muted-foreground">
              Showing the most recent {historyQuery.data?.limit ?? 20} attempts (alerts, recoveries, and tests).
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function fmtAgo(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t) || t <= 0) return "Never";
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60_000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ${mins % 60} min ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function PurgerStallCountAlertCard() {
  const { data, isLoading, error } = useQuery<PurgerAlertSettingsResponse>({
    queryKey: ["admin-purger-alert-settings"],
    queryFn: async () => {
      const r = await authFetch(`${API}/admin/webhook-purger-alert-settings`);
      if (r.status === 401 || r.status === 403) {
        throw new Error("You don't have permission to view purger alert settings.");
      }
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `Failed to load (HTTP ${r.status}).`);
      }
      return r.json();
    },
    refetchInterval: 60_000,
    retry: false,
  });

  const qc = useQueryClient();
  const { toast } = useToast();
  const [form, setForm] = useState<Partial<StallCountAlertDTO>>({});

  useEffect(() => {
    if (data) setForm({});
  }, [data]);

  const merged: StallCountAlertDTO | null = useMemo(() => {
    if (!data?.stallCountAlert) return null;
    return { ...data.stallCountAlert, ...form };
  }, [data, form]);

  const save = useMutation({
    mutationFn: async (patch: Partial<StallCountAlertDTO>) => {
      const r = await authFetch(`${API}/admin/webhook-purger-alert-settings/stall-count`, {
        method: "PATCH",
        headers: getAuthHeaders(),
        body: JSON.stringify(patch),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Failed to save");
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["admin-purger-alert-settings"] });
      setForm({});
      toast({ title: "Saved", description: "Stall-count alert settings updated." });
    },
    onError: (e: Error) => toast({ title: "Error", description: e.message, variant: "destructive" }),
  });

  if (isLoading) {
    return <div className="h-48 bg-muted animate-pulse rounded-lg" />;
  }
  if (error || !merged || !data) {
    return (
      <Card data-testid="card-purger-stall-count-alert-error">
        <CardHeader>
          <CardTitle>Rolling Stall-Count Alert</CardTitle>
          <CardDescription className="text-destructive">
            {error instanceof Error ? error.message : "Could not load stall-count alert settings."}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const state = merged.state;
  const isAlerting = state.state === "alerting";
  const handleSave = () => {
    const patch: Partial<StallCountAlertDTO> = {};
    if (form.alertEnabled !== undefined) patch.alertEnabled = form.alertEnabled;
    if (form.threshold !== undefined) patch.threshold = form.threshold;
    if (form.windowHours !== undefined) patch.windowHours = form.windowHours;
    if (Object.keys(patch).length === 0) {
      toast({ title: "No changes", description: "Nothing to save." });
      return;
    }
    if (
      patch.threshold !== undefined &&
      (!Number.isInteger(patch.threshold) || patch.threshold < 1 || patch.threshold > 1000)
    ) {
      toast({ title: "Error", description: "Threshold must be an integer between 1 and 1000.", variant: "destructive" });
      return;
    }
    if (
      patch.windowHours !== undefined &&
      (!Number.isInteger(patch.windowHours) || patch.windowHours < 1 || patch.windowHours > 7 * 24)
    ) {
      toast({ title: "Error", description: "Window must be an integer between 1 and 168 hours.", variant: "destructive" });
      return;
    }
    save.mutate(patch);
  };

  return (
    <Card data-testid="card-purger-stall-count-alert">
      <CardHeader>
        <CardTitle>Rolling Stall-Count Alert</CardTitle>
        <CardDescription>
          Catches the slow-burn pattern the real-time alert misses: the delivery-body purger keeps ticking, but several ticks within a rolling window stall (errored, or a gap larger than 2× the configured interval). Sends one email plus an in-app alert when the count crosses the threshold, and a recovery email once it drops back below.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div
          className={`rounded-md border px-3 py-3 ${
            isAlerting
              ? "border-destructive/40 bg-destructive/5"
              : "border-emerald-300 bg-emerald-50"
          }`}
          data-testid="block-purger-stall-count-status"
        >
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              {isAlerting ? (
                <Badge variant="destructive" data-testid="badge-purger-stall-count-state">Alerting</Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="text-emerald-700 border-emerald-300"
                  data-testid="badge-purger-stall-count-state"
                >
                  Healthy
                </Badge>
              )}
              <span className="text-xs text-muted-foreground" data-testid="text-purger-stall-count-state-since">
                Since {fmtAgo(state.stateSince)}
              </span>
            </div>
            <div className="text-sm" data-testid="text-purger-stall-count-current">
              <span className={`font-semibold ${isAlerting ? "text-destructive" : ""}`}>
                {state.lastCount}
              </span>
              <span className="text-muted-foreground">
                {" "}/ {state.lastThreshold || merged.threshold} stalls
              </span>
              <span className="text-xs text-muted-foreground">
                {" "}in the last {state.lastWindowHours || merged.windowHours} h
              </span>
            </div>
          </div>
          <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <div data-testid="text-purger-stall-count-last-alert">
              Last alert email:{" "}
              <span className="text-foreground">{fmtAgo(state.lastAlertSentAt)}</span>
              {state.lastAlertSentAt && (
                <span className="ml-1">({new Date(state.lastAlertSentAt).toLocaleString()})</span>
              )}
            </div>
            <div data-testid="text-purger-stall-count-last-recovery">
              Last recovery email:{" "}
              <span className="text-foreground">{fmtAgo(state.lastRecoverySentAt)}</span>
              {state.lastRecoverySentAt && (
                <span className="ml-1">({new Date(state.lastRecoverySentAt).toLocaleString()})</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between" data-testid="toggle-purger-stall-count-enabled">
          <div>
            <p className="font-medium">Enable rolling stall-count alerting</p>
            <p className="text-sm text-muted-foreground">
              When off, the rolling count is still tracked but no email or in-app alert is raised when it crosses the threshold.
            </p>
          </div>
          <Switch
            checked={merged.alertEnabled}
            onCheckedChange={(v) => setForm((p) => ({ ...p, alertEnabled: v }))}
            data-testid="switch-purger-stall-count-enabled"
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Stall threshold (count)</Label>
            <Input
              type="number" min={1} max={1000}
              value={merged.threshold}
              onChange={(e) => setForm((p) => ({ ...p, threshold: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-stall-count-threshold"
            />
            <p className="text-xs text-muted-foreground">
              Alert fires when this many stalled ticks occur inside the rolling window.
            </p>
          </div>
          <div className="space-y-2">
            <Label>Rolling window (hours)</Label>
            <Input
              type="number" min={1} max={7 * 24}
              value={merged.windowHours}
              onChange={(e) => setForm((p) => ({ ...p, windowHours: parseInt(e.target.value || "0", 10) }))}
              data-testid="input-purger-stall-count-window-hours"
            />
            <p className="text-xs text-muted-foreground">
              How far back the rolling count looks. Capped at 7 days.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2 pt-2">
          <Button
            onClick={handleSave}
            disabled={save.isPending || Object.keys(form).length === 0}
            data-testid="button-save-purger-stall-count"
          >
            {save.isPending ? "Saving..." : "Save settings"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function PurgerDigestLogTab() {
  const { data, isLoading, error } = useFetch<PurgerDigestLogResponse>(
    ["admin-purger-digest-log"],
    "/admin/webhook-purger-digest-log",
  );

  if (isLoading) {
    return <div className="h-48 bg-muted animate-pulse rounded-lg" />;
  }
  if (error) {
    return (
      <Card>
        <CardContent className="p-6 text-sm text-muted-foreground">
          Failed to load digest log.
        </CardContent>
      </Card>
    );
  }
  const entries = data?.entries ?? [];
  return (
    <Card data-testid="card-purger-digest-log">
      <CardHeader>
        <div className="flex items-center gap-2">
          <CardTitle>Recent Purger Digest Sends</CardTitle>
          <Badge
            variant="secondary"
            className="font-normal"
            data-testid="badge-purger-digest-log-global"
            title="One row per scheduled period, covering activity across every organization."
          >
            Global
          </Badge>
        </div>
        <CardDescription data-testid="text-purger-digest-log-description">
          The last {entries.length === 0 ? "" : entries.length + " "}digest{entries.length === 1 ? "" : "s"} recorded by the server. Unlike the per-org Filter dead-end digest, the purger digest is process-global — each row covers webhook purger activity across every organization, so there is no per-org breakdown to show.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0">
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-8">
            No purger digests have been sent yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                <tr>
                  <th className="text-left font-medium px-4 py-2">Sent At</th>
                  <th className="text-left font-medium px-4 py-2">Status</th>
                  <th className="text-right font-medium px-4 py-2">Recipients</th>
                  <th className="text-right font-medium px-4 py-2">Delivery (cleared / fails / near-cap)</th>
                  <th className="text-right font-medium px-4 py-2">Shared-view (cleared / fails)</th>
                </tr>
              </thead>
              <tbody>
                {entries.map(e => (
                  <tr key={`${e.digestDate}-${e.periodId}-${e.sentAt}`} className="border-t">
                    <td className="px-4 py-2">{new Date(e.sentAt).toLocaleString()}</td>
                    <td className="px-4 py-2">{e.status}</td>
                    <td className="px-4 py-2 text-right">{e.recipients}</td>
                    <td className="px-4 py-2 text-right">
                      {e.deliveryCleared} / <span className={e.deliveryFailures > 0 ? "text-destructive" : ""}>{e.deliveryFailures}</span> / <span className={e.deliveryNearCap > 0 ? "text-amber-600" : ""}>{e.deliveryNearCap}</span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      {e.sharedCleared} / <span className={e.sharedFailures > 0 ? "text-destructive" : ""}>{e.sharedFailures}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
