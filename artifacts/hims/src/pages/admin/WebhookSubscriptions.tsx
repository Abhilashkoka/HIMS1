import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as React from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/lib/authFetch";
import { SharedViewOverflowEditorBubble } from "@/components/admin/SharedViewOverflowEditorBubble";
import { useCachedImageSrc } from "@/hooks/useCachedImageSrc";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import {
  UndoCountdownAction,
  UNDO_COUNTDOWN_SECONDS,
  UNDO_TOAST_DISMISS_MS,
} from "@/components/ui/undo-countdown-action";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConflictDiffDialog, type ConflictDiffField } from "@/components/ConflictDiffDialog";
import { AdminSubNav } from "./components/AdminSubNav";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Webhook, Plus, Trash2, GitBranch, Globe, Send, RotateCw, RotateCcw, ChevronRight, Copy, Tags, Database, Info, AlertTriangle, LineChart as LineChartIcon, ArrowDown, ArrowUp, ArrowUpDown, Bookmark, X, GripVertical, Users, Pin, PinOff, EyeOff, Eye, Share2, Bell, BellOff, Download, Clock, Filter, Pencil, ExternalLink } from "lucide-react";
import {
  ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, ResponsiveContainer,
  CartesianGrid, ReferenceLine, Cell, Legend,
} from "recharts";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Link, useLocation, useSearch } from "wouter";
import {
  useSavedViewEvents,
} from "./webhook-subscriptions/useSavedViewEvents";
import {
  useSavedViewPresence,
  PRESENCE_IDLE_AFTER_MS,
} from "./webhook-subscriptions/useSavedViewPresence";
import type {
  SharedViewEventDTO,
  SharedViewEventSnapshotDTO,
  SharedViewPresenceEditor,
} from "./webhook-subscriptions/types";
import { SaveViewDialog } from "./webhook-subscriptions/SaveViewDialog";

const API = import.meta.env.VITE_API_URL || "/api";

// localStorage helpers shared by the Active subscriptions table and the
// Recent deliveries log. Hoisted to module scope so the deliveries-log
// useState initializers (which run synchronously on first render) can read
// persisted values too — same lazy-initial-state pattern as the
// subscriptions table, no flash of unfiltered rows.
function readLS(key: string): string | null {
  if (typeof window === "undefined") return null;
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeLS(key: string, value: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (value == null || value === "") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch { /* quota / disabled storage — fall back to in-memory only */ }
}
function readNumericLS(key: string): string {
  const raw = readLS(key);
  if (raw == null || raw === "") return "";
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? raw : "";
}

// Persistence keys for the Recent deliveries log filters. Same admin
// quality-of-life win as the subscriptions table (Task #275): keep the
// Status / Event type / URL / Branch / Page size choices across reloads
// so admins triaging the same partner repeatedly don't have to re-enter
// them.
const DEL_STATUS_KEY = "hims.webhookDeliveries.status";
const DEL_EVENT_KEY = "hims.webhookDeliveries.event";
const DEL_URL_KEY = "hims.webhookDeliveries.url";
const DEL_BRANCH_KEY = "hims.webhookDeliveries.branch";
const DEL_PAGE_SIZE_KEY = "hims.webhookDeliveries.pageSize";
const VALID_DEL_STATUSES = ["all", "delivered", "failed", "pending"];

// Task #426: floor for the "purger hasn't run since startup" stall
// banner. We normally fire the warning once the API replica has been
// up for more than 2× the configured purge interval, but at very short
// intervals (e.g. the 60s test setting from
// WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS=60000) that 2× window
// is shorter than a typical replica restart + first-tick warmup, so
// the banner would flap every time the page is opened just after a
// restart. Five minutes is comfortably past any realistic startup
// hiccup while still being short enough that a genuinely stuck purger
// is surfaced quickly. Default intervals (24h shared-view, 1h
// delivery-body) are well above this floor, so their behaviour is
// unchanged.
const NO_TICK_MIN_THRESHOLD_MS = 5 * 60_000;

interface Subscription {
  id: number;
  url: string;
  branch_id: number | null;
  event_types?: string[];
  eventTypes?: string[];
  // The DB column is `active` (see listSubscriptions in
  // artifacts/api-server/src/services/public-api/webhooks.ts) so the
  // wire format mirrors that. `is_active`/`isActive` are kept for
  // back-compat with any older callers/tests reading the same shape.
  active?: boolean;
  is_active?: boolean;
  isActive?: boolean;
  created_at?: string;
  createdAt?: string;
  // Approximate bytes currently held by this subscription's un-purged
  // delivery rows (response_body + response_headers). Surfaced so admins
  // can see which subscription is the biggest contributor to the
  // org-wide bytesHeld total on the retention card. Numeric on the
  // wire (we cast bigint→number server-side) but coerced defensively
  // here in case PG returns a string for very large values.
  bytes_held?: number | string | null;
  bytesHeld?: number | string | null;
  // Number of webhook_deliveries rows this subscription is currently
  // holding. Surfaced next to bytes_held so admins can distinguish
  // "one giant payload from a misbehaving partner" (large bytes, few
  // rows) from "thousands of small deliveries" (smaller bytes, many
  // rows). bigint on the wire — coerced via Number() at render time.
  delivery_rows?: number | string | null;
  deliveryRows?: number | string | null;
}

interface Delivery {
  id: number;
  subscription_id: number;
  event_id: number;
  event_type: string;
  status: string;
  attempts: number;
  response_code: number | null;
  last_error: string | null;
  next_attempt_at: string | null;
  delivered_at: string | null;
  created_at: string;
  url: string;
  branch_id: number | null;
  // Number of response header names HIMS saw on the partner's reply
  // but did not persist because they weren't on the
  // ALLOWED_RESPONSE_HEADERS allow-list (see picksAllowedHeaders in
  // services/public-api/webhooks.ts). Surfaced in the Recent
  // deliveries table as a small badge so admins can triage rows
  // where headers got discarded without opening the drawer. Optional
  // to stay backwards-compatible with older API responses (a server
  // that doesn't yet send the field renders no badge rather than
  // crashing).
  dropped_response_headers_count?: number;
}

interface DeliveryDetail {
  row: Delivery & {
    payload: unknown;
    response_body: string | null;
    response_headers: Record<string, string> | null;
    dropped_response_headers: string[] | null;
    request_body: string | null;
    request_body_bytes?: number | null;
    signed_at_ts: number | null;
  };
  requestHeaders: Record<string, string>;
  requestBody: string;
  replayable: boolean;
  requestBodyTooLarge?: boolean;
  // Captured-at-write-time byte size of the outbound JSON envelope.
  // Surfaced on the drawer when `requestBodyTooLarge` so admins can
  // see how big the dropped body was vs. the configured cap. Null
  // for legacy rows that pre-date the column.
  requestBodyBytes?: number | null;
  signedAtTs: number | null;
  // True when the served signedAtTs was reconstructed by the one-off
  // backfill (e.g. for rows created before the signed_at_ts column
  // existed) rather than recorded at original send time. Body bytes
  // are still the original ones; only the `t=` component of the
  // signature is best-effort.
  signedAtTsBackfilled?: boolean;
  // Per-attempt audit row for the most recent try. When present,
  // the headers / body / response panes render these exact bytes
  // (the partner's actual view) rather than a value synthesised at
  // view time. NULL for legacy rows.
  latestAttempt?: {
    id: number;
    attempt_number: number;
    attempted_at: string;
    request_headers: Record<string, string>;
    request_body: string | null;
    request_body_too_large: boolean;
    signed_at_ts: number | null;
    response_code: number | null;
    response_headers: Record<string, string> | null;
    dropped_response_headers: string[] | null;
    response_body: string | null;
    error: string | null;
  } | null;
}

interface DeliveryAuditRow {
  id: number;
  action: string;
  previous_status: string | null;
  previous_attempts: number | null;
  actor_user_id: number | null;
  actor_name: string | null;
  response_code: number | null;
  error: string | null;
  created_at: string;
}

// One row per saved edit, surfaced in the per-subscription History
// dialog. previous_*/new_* are populated by the server even for
// fields that didn't change so the diff renderer can show context.
interface SubscriptionAuditRow {
  id: number;
  action: string;
  previous_url: string | null;
  new_url: string | null;
  previous_event_types: string[] | null;
  new_event_types: string[] | null;
  previous_active: boolean | null;
  new_active: boolean | null;
  actor_user_id: number | null;
  actor_name: string | null;
  created_at: string;
}

interface Branch { id: number; name: string }

// Task #481 — convert an HTML <input type="date"> value (YYYY-MM-DD)
// into the inclusive UTC start-of-day or end-of-day ISO timestamp the
// shared-view audit endpoints expect on `afterCreatedAt` /
// `beforeCreatedAt`. Returns null for empty / structurally invalid
// input so the query builder can simply omit the param. We pin to UTC
// rather than the browser's local zone so two admins reviewing the
// same window from different timezones get the same boundary — the
// alternative ("day in my local zone") would silently shift the export
// window by hours when a Mumbai admin and a London admin compare
// notes against the same compliance pack.
function dateInputToBoundary(value: string, edge: "start" | "end"): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d)) return null;
  const ms = edge === "start"
    ? Date.UTC(y, mo - 1, d, 0, 0, 0, 0)
    : Date.UTC(y, mo - 1, d, 23, 59, 59, 999);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  return authFetch(`${API}${url}`, init).then(async (r) => {
    if (!r.ok) {
      const body = await r.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${r.status})`);
    }
    return r.json();
  });
}

// Task #484 — instrumentation for the "filter is hiding rows" rescue
// banners on Active subscriptions (Task #356) and Recent deliveries
// (Task #414). Each banner show + Show-all click fires a single event
// with the active filter pieces sanitised to categorical flags only:
// no PII (no literal URL substring, no event-name substring, no branch
// name) ever leaves the page. Support and engineering use the
// resulting top-3 panel to spot the filter combinations responsible
// for the bulk of the rescues so they can pre-empt or default away.
type RescueSurface = "deliveries" | "subscriptions";
type RescueAction = "shown" | "reset";
type RescueFilterShape = Record<string, unknown>;

// Build a stable signature for grouping. Sort keys so two filter
// shapes with the same fields but different insertion order collapse
// to the same combo on the server. Surface-prefixed so the same
// shape on different surfaces (e.g. {url:true} on both) can never
// collide in the GROUP BY.
function buildRescueFilterSignature(
  surface: RescueSurface,
  shape: RescueFilterShape,
): string {
  const keys = Object.keys(shape).sort();
  const norm: Record<string, unknown> = {};
  for (const k of keys) norm[k] = shape[k];
  return `${surface}:${JSON.stringify(norm)}`;
}

// Task #537 — render the categorical filter shape captured by
// postRescueEvent() as labelled chips for the org-admin top-3
// dead-end panel. The raw shape is accurate but a wall of JSON
// (`{"status":"failed","event":false,"url":false,"branch":"any"}`)
// is hard to scan; chips like "Status: failed" / "Branch: org-wide"
// let an admin pattern-match the foot-gun at a glance. Critically
// this only ever inspects the categorical flags the server stored
// (status bucket, url-set/not, branch bucket) — it has no access
// to the literal URL substring, event-name substring, or branch
// name, so the PII guarantee from Task #484 is preserved by
// construction. Filter pieces that are at their default ("any" /
// false) are omitted so the chip list shows only the levers the
// admin actually pulled, which is the whole point of the panel.
function buildRescueShapeChips(
  surface: RescueSurface,
  shape: RescueFilterShape,
): Array<{ key: string; label: string }> {
  const chips: Array<{ key: string; label: string }> = [];
  if (surface === "deliveries") {
    const status = typeof shape.status === "string" ? shape.status : "all";
    if (status && status !== "all") {
      chips.push({ key: "status", label: `Status: ${status}` });
    }
    if (shape.event === true) {
      chips.push({ key: "event", label: "Event filter set" });
    }
    if (shape.url === true) {
      chips.push({ key: "url", label: "URL filter set" });
    }
    const branch = typeof shape.branch === "string" ? shape.branch : "any";
    if (branch === "org-wide") {
      chips.push({ key: "branch", label: "Branch: org-wide" });
    } else if (branch === "specific") {
      chips.push({ key: "branch", label: "Branch: specific" });
    }
  } else {
    if (shape.url === true) {
      chips.push({ key: "url", label: "URL filter set" });
    }
    if (shape.minMb === true) {
      chips.push({ key: "minMb", label: "Min storage set" });
    }
    if (shape.minRows === true) {
      chips.push({ key: "minRows", label: "Min rows set" });
    }
  }
  return chips;
}

// Fire-and-forget POST. Any error is swallowed because the
// instrumentation must NEVER break the rescue UX itself — a server
// blip that toasts a red error on top of the admin's "Show all"
// click would actively hurt the very workflow this exists to help.
function postRescueEvent(opts: {
  surface: RescueSurface;
  action: RescueAction;
  shape: RescueFilterShape;
  signature: string;
}): void {
  void jsonFetch<void>("/public-api/webhooks/filter-rescue-events", {
    method: "POST",
    body: JSON.stringify({
      surface: opts.surface,
      action: opts.action,
      filterShape: opts.shape,
      filterSignature: opts.signature,
    }),
  }).catch(() => {
    /* swallowed — see comment above */
  });
}

// Compact human-friendly byte formatter (1.2 MB, 340 KB, etc.). Uses
// 1024-based units to match how operators usually reason about disk
// usage; "0 B" for empty so the card never reads "—".
function formatBytes(n: number | null | undefined): string {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let x = v;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i++;
  }
  const decimals = i === 0 || x >= 100 ? 0 : x >= 10 ? 1 : 2;
  return `${x.toFixed(decimals)} ${units[i]}`;
}

// Build the headline label for the delivery drawer when the outbound
// body exceeded the configured cap and was therefore not stored.
// Includes the actual byte size when getDelivery captured it (new
// `request_body_bytes` column) and the configured cap when
// retention-stats has the `requestBodyMaxBytes` field — both fall
// back gracefully so the message still reads sensibly on legacy rows
// or when the stats endpoint hasn't loaded yet.
function tooLargeReplayLabel(
  detail: { requestBodyBytes?: number | null } | undefined | null,
  capBytes: number | null | undefined,
): string {
  const size = detail && typeof detail.requestBodyBytes === "number" && detail.requestBodyBytes > 0
    ? formatBytes(detail.requestBodyBytes)
    : null;
  const cap = typeof capBytes === "number" && capBytes > 0
    ? formatBytes(capBytes)
    : null;
  let suffix = "";
  if (size && cap) suffix = ` (${size}, cap ${cap})`;
  else if (size) suffix = ` (${size})`;
  else if (cap) suffix = ` (cap ${cap})`;
  return `Body too large to replay${suffix} — outbound body exceeded the configured size cap and was not stored.`;
}

// Per-attempt-row variant: appended after the "Captured … the exact
// headers HIMS sent on attempt N." sentence, so it starts with a
// leading space and a verb tying it back to the unreplayability.
function tooLargeReplayNote(
  detail: { requestBodyBytes?: number | null; requestBodyTooLarge?: boolean } | undefined | null,
  capBytes: number | null | undefined,
): string {
  if (!detail?.requestBodyTooLarge) {
    return " Body was capped or never sent, so this delivery cannot be replayed.";
  }
  const size = typeof detail.requestBodyBytes === "number" && detail.requestBodyBytes > 0
    ? formatBytes(detail.requestBodyBytes)
    : null;
  const cap = typeof capBytes === "number" && capBytes > 0
    ? formatBytes(capBytes)
    : null;
  let suffix = "";
  if (size && cap) suffix = ` (${size}, cap ${cap})`;
  else if (size) suffix = ` (${size})`;
  else if (cap) suffix = ` (cap ${cap})`;
  return ` Body too large to replay${suffix} — body was not stored, so this delivery cannot be replayed.`;
}

// Compact "Hidden N <unit> ago" formatter for the shared-chip
// "who hid this" popover (Task #403). Buckets to days/weeks/months
// because the question the author is answering is "is this fresh
// disengagement or an old vote against the chip" — second/minute
// precision adds noise without changing that judgement. Future
// timestamps (clock skew between the API server and the browser)
// collapse to "Hidden today" rather than rendering a nonsensical
// negative duration.
export function formatHiddenAgo(iso: string | null | undefined): string {
  if (!iso) return "Hidden recently";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "Hidden recently";
  const diffMs = Date.now() - t;
  if (diffMs < 0) return "Hidden today";
  const day = 24 * 60 * 60 * 1000;
  const days = Math.floor(diffMs / day);
  if (days < 1) return "Hidden today";
  if (days === 1) return "Hidden yesterday";
  if (days < 7) return `Hidden ${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (weeks === 1) return "Hidden 1 week ago";
  if (weeks < 5) return `Hidden ${weeks} weeks ago`;
  const months = Math.floor(days / 30);
  if (months <= 1) return "Hidden 1 month ago";
  if (months < 12) return `Hidden ${months} months ago`;
  const years = Math.floor(days / 365);
  if (years === 1) return "Hidden 1 year ago";
  return `Hidden ${years} years ago`;
}

// Per-event default payloads for the "Send test" dialog. Shapes mirror
// the samples in artifacts/api-server/docs/webhook-events.md. Unknown
// event names fall back to {hello:"world"}.
const DEFAULT_TEST_PAYLOADS: Record<string, Record<string, unknown>> = {
  "ping.test": { hello: "world" },
  "patient.created": {
    id: 4821,
    mrn: "MRN-0004821",
    first_name: "Asha",
    last_name: "Rao",
    date_of_birth: "1992-07-14",
    gender: "F",
    phone: "+91XXXXXXXXXX",
    registration_branch_id: 3,
    created_at: "2026-04-23T10:15:30.000Z",
  },
  "patient.updated": {
    id: 4821,
    mrn: "MRN-0004821",
    first_name: "Asha",
    last_name: "Rao",
    date_of_birth: "1992-07-14",
    gender: "F",
    phone: "+91XXXXXXXXXX",
    registration_branch_id: 3,
    created_at: "2026-04-23T10:15:30.000Z",
    updated_at: "2026-04-23T11:00:00.000Z",
  },
  "visit.created": {
    id: 99012,
    patient_id: 4821,
    doctor_id: 17,
    case_id: 5520,
    visit_date: "2026-04-23",
    chief_complaint: "Fever, 3 days",
    status: "open",
    branch_id: 3,
    created_at: "2026-04-23T10:20:00.000Z",
  },
  "visit.updated": {
    id: 99012,
    patient_id: 4821,
    doctor_id: 17,
    case_id: 5520,
    visit_date: "2026-04-23",
    chief_complaint: "Fever, 3 days",
    status: "in_progress",
    branch_id: 3,
    created_at: "2026-04-23T10:20:00.000Z",
    updated_at: "2026-04-23T10:55:00.000Z",
  },
  "visit.cancelled": {
    id: 99012,
    patient_id: 4821,
    doctor_id: 17,
    case_id: 5520,
    visit_date: "2026-04-23",
    chief_complaint: "Fever, 3 days",
    status: "cancelled",
    branch_id: 3,
    created_at: "2026-04-23T10:20:00.000Z",
    cancelledAt: "2026-04-23T11:30:00.000Z",
    reason: null,
  },
  "bill.created": {
    id: 73210,
    billNumber: "BILL/2026/B3/0073",
    patientId: 4821,
    billType: "OPD_consultation",
    branchId: 3,
    netAmount: "1942.50",
    amountPaid: "0",
    balanceDue: "1942.50",
    paymentStatus: "pending",
    postedAt: "2026-04-23T10:42:11.000Z",
  },
  "bill.updated": {
    id: 73210,
    billNumber: "BILL/2026/B3/0073",
    patientId: 4821,
    billType: "OPD_consultation",
    branchId: 3,
    netAmount: "1942.50",
    amountPaid: "0",
    balanceDue: "1942.50",
    paymentStatus: "pending",
    postedAt: "2026-04-23T10:42:11.000Z",
    updated_at: "2026-04-23T11:15:00.000Z",
  },
  "bill.paid": {
    id: 73210,
    billNumber: "BILL/2026/B3/0073",
    patientId: 4821,
    billType: "OPD_consultation",
    branchId: 3,
    netAmount: "1942.50",
    amountPaid: "1942.50",
    balanceDue: "0",
    paymentStatus: "paid",
    paymentMode: "upi",
    paidAt: "2026-04-23T11:05:42.000Z",
  },
  "billing.cancelled": {
    id: 73210,
    billNumber: "BILL/2026/B3/0073",
    patientId: 4821,
    billType: "OPD_consultation",
    branchId: 3,
    netAmount: "1942.50",
    amountPaid: "0",
    balanceDue: "0",
    paymentStatus: "refunded",
    reason: "Duplicate bill raised in error",
    cancellationCategory: "duplicate",
    cancelledBy: 27,
    cancelledByName: "Dr Asha Rao",
    cancelledByRole: "billing_manager",
    cancelledAt: "2026-04-23T16:05:00.000Z",
  },
  "billing.payment_received": {
    receiptId: 9912,
    receiptNumber: "RCP-2026-0009912",
    billId: 73210,
    billNumber: "INV-2026-0073210",
    patientId: 4821,
    billType: "OPD_consultation",
    branchId: 3,
    paymentMode: "card",
    amount: "500.00",
    cardLast4: "4242",
    isAdvancePayment: false,
    netAmount: "1942.50",
    amountPaid: "500.00",
    balanceDue: "1442.50",
    paymentStatus: "partial",
    receivedAt: "2026-04-23T11:01:12.000Z",
  },
  "billing.refunded": {
    originalReceiptId: 9912,
    originalReceiptNumber: "RCP-2026-0009912",
    reversalReceiptNumber: "RCP-2026-0009920",
    billId: 73210,
    billNumber: "INV-2026-0073210",
    patientId: 4821,
    billType: "OPD_consultation",
    branchId: 3,
    paymentMode: "card",
    amount: "500.00",
    cardLast4: "4242",
    netAmount: "1942.50",
    amountPaid: "0",
    balanceDue: "1942.50",
    paymentStatus: "pending",
    reason: "Card chargeback",
    refundedAt: "2026-04-23T15:22:00.000Z",
  },
  "lab.result.finalised": {
    id: 8821,
    patientId: 4821,
    doctorId: 17,
    testName: "CBC",
    testCategory: "haematology",
    branchId: 3,
    finalisedAt: "2026-04-23T12:40:00.000Z",
  },
  "radiology.result.finalised": {
    id: 442,
    orderId: 9001,
    patientId: 4821,
    modality: "CT",
    branchId: 3,
    isCritical: false,
    finalisedAt: "2026-04-23T13:15:00.000Z",
  },
  "admission.created": {
    id: 312,
    patientId: 4821,
    doctorId: 17,
    caseId: 7720,
    bedId: 88,
    branchId: 3,
    admittedAt: "2026-04-23T09:00:00.000Z",
  },
  "admission.discharged": {
    id: 312,
    patientId: 4821,
    doctorId: 17,
    caseId: 7720,
    bedId: 88,
    branchId: 3,
    admittedAt: "2026-04-23T09:00:00.000Z",
    dischargedAt: "2026-04-26T11:30:00.000Z",
  },
  "admission.transferred": {
    id: 312,
    patientId: 4821,
    doctorId: 17,
    caseId: 7720,
    oldBedId: 88,
    newBedId: 142,
    oldBranchId: 3,
    newBranchId: 5,
    admittedAt: "2026-04-23T09:00:00.000Z",
    transferredAt: "2026-04-24T14:20:00.000Z",
  },
};

const PING_TEST_DEFAULT_PAYLOAD: Record<string, unknown> = { hello: "world" };

function defaultPayloadFor(eventType: string): Record<string, unknown> {
  return DEFAULT_TEST_PAYLOADS[eventType] ?? PING_TEST_DEFAULT_PAYLOAD;
}

function defaultPayloadJsonFor(eventType: string): string {
  return JSON.stringify(defaultPayloadFor(eventType), null, 2);
}

// Wrapper around `<img>` that warms an in-memory image cache so chip-
// row photos paint instantly on revisits (Task #927). Extracted because
// hooks can't be called inside the `liveEditors.map(...)` callback.
function CachedEditorAvatarImg({ url }: { url: string }) {
  const src = useCachedImageSrc(url);
  return (
    <img
      src={src ?? url}
      alt=""
      aria-hidden="true"
      referrerPolicy="no-referrer"
      className="h-full w-full object-cover"
    />
  );
}

function BranchCell({ branchId, branches }: { branchId: number | null; branches: Branch[] }) {
  if (branchId == null) {
    return (
      <Badge variant="secondary" className="gap-1">
        <Globe className="h-3 w-3" /> All branches
      </Badge>
    );
  }
  const name = branches.find((b) => b.id === branchId)?.name ?? `Branch #${branchId}`;
  return (
    <Badge variant="outline" className="gap-1">
      <GitBranch className="h-3 w-3" /> {name}
    </Badge>
  );
}

/**
 * Drill-down popover for the "N admins have hidden this" hint on a
 * shared chip (Task #403). The aggregate count was already fetched
 * alongside the saved-views payload (and surfaces in the chip's
 * tooltip) but doesn't say WHO; this popover lists the names plus
 * a relative "Hidden N days ago" timestamp so an author can tell
 * whether disengagement is fresh, longstanding, or concentrated in
 * one team. Names are fetched lazily on first open so chip rows
 * with no count, or chips the admin never opens, never trigger the
 * extra round-trip. Org boundaries are enforced server-side via the
 * caller's session — the route is org-scoped and the service layer
 * additionally gates on (author || org admin), matching the
 * frontend's `showHiddenByHint` predicate.
 */
function HiddenBySharedChipPopover({
  viewName,
  count,
  enabled,
  canManage = false,
  onEditChip,
  onDeleteChip,
}: {
  viewName: string;
  count: number;
  enabled: boolean;
  // Task #971: when set (chip's author), each row exposes inline
  // "Edit chip" / "Delete chip" links that close the popover and
  // hand off to the existing edit / delete flows.
  canManage?: boolean;
  onEditChip?: () => void;
  onDeleteChip?: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Use the standard auth wrapper so the request rides the caller's
  // session token; staleTime is short so a re-open after a few minutes
  // refetches and picks up any hide/unhide that landed in the
  // background. The query key includes the count so an unhide elsewhere
  // (which decrements the parent chip's `hiddenByCount`) naturally
  // invalidates the cached list and the next open shows the new
  // truth, without us having to plumb a manual invalidate through
  // every hide/unhide mutation.
  const hidersQuery = useQuery<{ hiders: Array<{
    userId: number; name: string | null; hiddenAt: string;
    // Task #451: optional one-line "why" each hider supplied. Null
    // when the hider skipped the textarea OR when the row predates
    // the column. Surfaced inline under their name below.
    reason: string | null;
  }> }>({
    queryKey: ["public-api-webhooks-saved-view-hiders", viewName, count],
    queryFn: () =>
      jsonFetch<{ hiders: Array<{
        userId: number; name: string | null; hiddenAt: string;
        reason: string | null;
      }> }>(
        `/public-api/webhooks/saved-views/${encodeURIComponent(viewName)}/hiders`,
      ),
    enabled: enabled && open,
    staleTime: 30_000,
  });
  const hiders = hidersQuery.data?.hiders ?? [];
  const isLoading = hidersQuery.isLoading || hidersQuery.isFetching;
  const errorMessage = hidersQuery.isError
    ? (hidersQuery.error instanceof Error
        ? hidersQuery.error.message
        : "Couldn't load the list")
    : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 px-1.5 py-1 text-muted-foreground hover:text-foreground border-l border-inherit"
          title={`${count} ${count === 1 ? "admin has" : "admins have"} hidden "${viewName}". Click to see who.`}
          aria-label={`${count} ${count === 1 ? "admin has" : "admins have"} hidden ${viewName}. Open list of names.`}
          aria-haspopup="dialog"
          aria-expanded={open}
          data-testid={`button-hidden-by-saved-view-${viewName}`}
          data-count={count}
        >
          <EyeOff className="h-3 w-3" aria-hidden="true" />
          <span className="text-[10px] font-semibold leading-none">{count}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-72 text-xs"
        data-testid={`popover-hidden-by-saved-view-${viewName}`}
      >
        <div className="font-medium text-sm mb-1">
          {count} {count === 1 ? "admin has" : "admins have"} hidden this
        </div>
        <p className="text-muted-foreground mb-2">
          You can see who soft-hid &ldquo;{viewName}&rdquo; from their own chip
          row. The chip itself stays published for everyone else.
        </p>
        {isLoading && hiders.length === 0 ? (
          <div
            className="text-muted-foreground py-2"
            data-testid={`text-hidden-by-loading-${viewName}`}
          >
            Loading…
          </div>
        ) : errorMessage ? (
          <div
            className="text-destructive py-2"
            data-testid={`text-hidden-by-error-${viewName}`}
          >
            {errorMessage}
          </div>
        ) : hiders.length === 0 ? (
          // Possible if the count was stale (e.g. someone unhid
          // between the saved-views poll and our drill-in fetch). We
          // surface that honestly instead of leaving a blank panel.
          <div
            className="text-muted-foreground py-2"
            data-testid={`text-hidden-by-empty-${viewName}`}
          >
            Nobody else currently has this chip hidden.
          </div>
        ) : (
          <ul
            className="max-h-64 overflow-y-auto -mx-1"
            data-testid={`list-hidden-by-saved-view-${viewName}`}
          >
            {hiders.map((h) => {
              const display = (h.name ?? "").trim() || "Unknown admin";
              // Task #451: render the per-hider rationale on its own
              // line beneath the name when present. We deliberately
              // keep the reason inline (not behind a hover/expand)
              // because the WHOLE point of the column is to make the
              // signal scannable — making the author hover each row
              // would defeat the purpose. Italic + muted matches the
              // "secondary metadata" treatment used elsewhere on this
              // surface; word-break protects against pathological
              // pastes (URLs, no-space strings) bursting the popover.
              const reason = (h.reason ?? "").trim();
              return (
                <li
                  key={h.userId}
                  className="flex flex-col gap-0.5 px-2 py-1.5 rounded hover:bg-muted/50"
                  data-testid={`row-hidden-by-${viewName}-${h.userId}`}
                  data-user-id={h.userId}
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate" title={display}>{display}</span>
                    <span
                      className="text-muted-foreground whitespace-nowrap"
                      title={new Date(h.hiddenAt).toLocaleString()}
                      data-testid={`text-hidden-at-${viewName}-${h.userId}`}
                    >
                      {formatHiddenAgo(h.hiddenAt)}
                    </span>
                  </div>
                  {reason && (
                    <p
                      className="italic text-muted-foreground break-words pl-0.5"
                      data-testid={`text-hide-reason-${viewName}-${h.userId}`}
                      title={reason}
                    >
                      &ldquo;{reason}&rdquo;
                    </p>
                  )}
                  {canManage && (onEditChip || onDeleteChip) && (
                    // Task #971: per-row close-the-loop affordance —
                    // closes the popover and hands off to the same
                    // edit / delete entry points the chip's toolbar
                    // already uses.
                    <div
                      className="flex items-center gap-2 pl-0.5 pt-0.5"
                      data-testid={`row-manage-chip-${viewName}-${h.userId}`}
                    >
                      {onEditChip && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            onEditChip();
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                          title={`Edit "${viewName}" — apply it and re-save with your tweaks.`}
                          data-testid={`button-edit-chip-from-reason-${viewName}-${h.userId}`}
                          aria-label={`Edit shared view ${viewName}`}
                        >
                          <Pencil className="h-3 w-3" aria-hidden="true" />
                          Edit chip
                        </button>
                      )}
                      {onDeleteChip && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            onDeleteChip();
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-destructive hover:underline"
                          title={`Delete "${viewName}" — retires it for the whole org.`}
                          data-testid={`button-delete-chip-from-reason-${viewName}-${h.userId}`}
                          aria-label={`Delete shared view ${viewName}`}
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                          Delete chip
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

// Task #451: server-side cap on the optional "why" textarea. Mirrors
// HIDE_REASON_MAX_LEN in the API route so the live counter matches
// where the server truncates.
const HIDE_REASON_MAX_LEN = 200;

/**
 * Inline popover that wraps the chip's Hide button (Task #451). Lets
 * the hider optionally tag the soft-hide with a one-line "why" the
 * author can see in the existing hider drill-down ("query is stale",
 * "wrong use case", …) — the count + names alone left the most
 * actionable signal on the table.
 *
 * Designed as a thin enhancement around the existing one-click hide:
 *   - The textarea is OPTIONAL. The Hide button always works without
 *     it; "Skip" is just an alias for an empty submission so the
 *     keyboard path doesn't force the admin to clear the field by
 *     hand to bail out.
 *   - Submitting closes the popover and fires the same
 *     `sharedPrefMut.mutate({ name, hidden: true, hideReason })`
 *     the previous one-click button used, so the offline-sync queue,
 *     conflict surfaces, and refetch wiring all keep working
 *     unchanged.
 *   - Length-capped to HIDE_REASON_MAX_LEN with a live counter so
 *     the admin sees they're nearing the limit before the server
 *     silently truncates. Trim happens client-side too so an "all
 *     spaces" entry collapses to no reason rather than a meaningless
 *     blank line in the drill-down.
 */
function HideSharedChipPopover({
  viewName,
  disabled,
  onConfirm,
}: {
  viewName: string;
  disabled: boolean;
  // Caller fires the actual mutation. Keeps this component free of
  // queue / mutation wiring and lets the same hide path stay
  // canonical across the chip row, the bulk dialog, etc. Receives
  // null when the admin skipped the textarea so the route's
  // null-vs-undefined contract is preserved.
  onConfirm: (hideReason: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  // Reset the textarea every time the popover closes so re-opening
  // it on a different chip (or after a successful hide) starts clean
  // instead of resurrecting a stale draft. We also reset on a
  // successful submit (handleSubmit below) so the next open is a
  // pristine field.
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setReason("");
  };
  const handleSubmit = () => {
    const trimmed = reason.trim().slice(0, HIDE_REASON_MAX_LEN);
    onConfirm(trimmed.length > 0 ? trimmed : null);
    setOpen(false);
    setReason("");
  };
  const remaining = HIDE_REASON_MAX_LEN - reason.length;
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="px-1.5 py-1 text-muted-foreground hover:text-foreground border-l border-inherit"
          title={`Hide "${viewName}" from your chip row. Other admins still see it; restore from Manage views.`}
          data-testid={`button-hide-saved-view-${viewName}`}
          aria-label={`Hide shared view ${viewName}`}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <EyeOff className="h-3 w-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-72 text-xs space-y-2"
        data-testid={`popover-hide-saved-view-${viewName}`}
      >
        <div className="space-y-1">
          <div className="font-medium text-sm">
            Hide &ldquo;{viewName}&rdquo; from your chip row
          </div>
          <p className="text-muted-foreground">
            Optional: tell the chip&rsquo;s author why so they can decide
            whether to retire or rename it.
          </p>
        </div>
        <Textarea
          value={reason}
          onChange={(e) => {
            // Hard-cap on the way in so paste-of-a-paragraph doesn't
            // briefly flash a 1500-char counter — matches the
            // server's slice and keeps the popover tidy.
            const v = e.target.value.slice(0, HIDE_REASON_MAX_LEN);
            setReason(v);
          }}
          onKeyDown={(e) => {
            // Cmd/Ctrl+Enter submits — small power-user nicety so the
            // keyboard path is faster than clicking the button.
            // Plain Enter inserts a newline so a multi-line paste
            // doesn't accidentally fire a partial submit.
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              handleSubmit();
            }
          }}
          rows={2}
          maxLength={HIDE_REASON_MAX_LEN}
          placeholder="e.g. query is stale, wrong use case, duplicates ‘Heavy partners’"
          data-testid={`textarea-hide-reason-${viewName}`}
          aria-label={`Optional reason for hiding ${viewName}`}
          className="text-xs resize-none"
        />
        <div
          className="text-muted-foreground text-[10px] text-right"
          data-testid={`text-hide-reason-counter-${viewName}`}
        >
          {remaining} character{remaining === 1 ? "" : "s"} left
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              // Skip = hide with no reason. Same code path as Hide
              // with an empty textarea — just an explicit, labelled
              // affordance for admins who want to bail out of typing
              // without manually clearing the field first.
              setReason("");
              onConfirm(null);
              setOpen(false);
            }}
            data-testid={`button-hide-skip-reason-${viewName}`}
          >
            Skip
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleSubmit}
            data-testid={`button-hide-confirm-${viewName}`}
          >
            Hide
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Task #972 — "Edit reason" popover for shared chips the caller has
 * already hidden, surfaced from the Manage views dialog so admins can
 * tweak just the rationale they previously supplied (or add one if
 * they originally skipped the textarea) without unhiding and
 * re-hiding the chip. Going through unhide → re-hide would clobber
 * the original `hidden_at`, making the drill-down's "Hidden N days
 * ago" clock lie.
 *
 * Pre-fills with the caller's existing rationale (server returns it
 * on the saved-views payload only when the caller is the hider) and
 * fires the same `sharedPrefMut` the chip-row Hide popover uses --
 * just with `pinned`/`hidden` left undefined so the server takes the
 * reason-only branch. Leaving the textarea empty + Save clears the
 * rationale to NULL (handy for admins who want to retract a stale
 * explanation without unhiding).
 */
function EditHideReasonPopover({
  viewName,
  initialReason,
  disabled,
  onConfirm,
}: {
  viewName: string;
  initialReason: string | null;
  disabled: boolean;
  // Caller fires the actual mutation. null means "clear the reason"
  // (matches the server's null-vs-undefined contract: undefined =
  // "don't touch", null/string = "write this value"). The trim +
  // length-cap is mirrored on the server so we don't have to
  // duplicate it here, but we cap on the way in to keep the counter
  // honest on a paste-of-a-paragraph.
  onConfirm: (hideReason: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(initialReason ?? "");
  // Re-sync the textarea every time the popover opens so a fresh
  // server response (e.g. after another tab edited the reason)
  // shows up on the next open instead of resurrecting a stale draft.
  // Closing without submit also resets so the next open starts from
  // the canonical server value rather than a half-typed edit.
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setReason(initialReason ?? "");
    } else {
      setReason(initialReason ?? "");
    }
  };
  const handleSubmit = () => {
    const trimmed = reason.trim().slice(0, HIDE_REASON_MAX_LEN);
    onConfirm(trimmed.length > 0 ? trimmed : null);
    setOpen(false);
  };
  const remaining = HIDE_REASON_MAX_LEN - reason.length;
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          title={
            initialReason
              ? `Edit your hide reason for "${viewName}". The original hide time is preserved.`
              : `Add a hide reason for "${viewName}". The original hide time is preserved.`
          }
          data-testid={`button-edit-hide-reason-${viewName}`}
          aria-label={`Edit hide reason for ${viewName}`}
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          {initialReason ? "Edit reason" : "Add reason"}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-72 text-xs space-y-2"
        data-testid={`popover-edit-hide-reason-${viewName}`}
      >
        <div className="space-y-1">
          <div className="font-medium text-sm">
            {initialReason ? "Edit reason" : "Add reason"} for &ldquo;{viewName}&rdquo;
          </div>
          <p className="text-muted-foreground">
            Updates only the rationale &mdash; the original hide time
            stays put so the drill-down&rsquo;s &ldquo;Hidden N days
            ago&rdquo; stays accurate.
          </p>
        </div>
        <Textarea
          value={reason}
          onChange={(e) => {
            const v = e.target.value.slice(0, HIDE_REASON_MAX_LEN);
            setReason(v);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              handleSubmit();
            }
          }}
          rows={2}
          maxLength={HIDE_REASON_MAX_LEN}
          placeholder="e.g. query is stale, wrong use case, duplicates ‘Heavy partners’"
          data-testid={`textarea-edit-hide-reason-${viewName}`}
          aria-label={`Hide reason for ${viewName}`}
          className="text-xs resize-none"
        />
        <div
          className="text-muted-foreground text-[10px] text-right"
          data-testid={`text-edit-hide-reason-counter-${viewName}`}
        >
          {remaining} character{remaining === 1 ? "" : "s"} left
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setOpen(false);
              setReason(initialReason ?? "");
            }}
            data-testid={`button-edit-hide-reason-cancel-${viewName}`}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={handleSubmit}
            data-testid={`button-edit-hide-reason-save-${viewName}`}
          >
            Save
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Compact sparkline + "N stalls in last 24h" badge for the retention
 * card. Each bar in the sparkline is one purge tick; height encodes
 * rows cleared (with a min height so empty/zero ticks are still
 * visible) and red fill marks failed ticks. Hovering a bar reveals
 * the exact tick details. Lets admins spot whether stalls are a one-
 * off or a recurring pattern at a glance.
 */
// Task #500 — snooze/mute control for the out-of-band purger failure
// alerts surfaced in `purger_failure_alert_state`. Mounted next to each
// retention card's stale-warning banner so when the same purger that
// just paged on-call also surfaces its red banner, the admin can mute
// further pages with one click while they investigate (the in-app alert
// + email digest stay live so the failure isn't silently hidden).
//
// Kept intentionally minimal: a small popover with three preset durations
// + an "Unmute" button when a snooze is active. Renders an inline status
// chip showing whether each out-of-band channel is wired so the admin
// can confirm at a glance whether their changes would actually reach
// on-call. Pure presentational — all mutations route through the parent's
// `onSnooze`/`onUnsnooze` callbacks so the parent owns the React Query
// cache invalidation.
type PurgerAlertStateDTO = {
  // Task #604: filter_rescue joins shared_view_events + delivery_body
  // so the same snooze control + channel-readiness chips render under
  // the filter-rescue retention sub-card too.
  purgerKey: "shared_view_events" | "delivery_body" | "filter_rescue";
  label: string;
  lastAlertAt: string | null;
  lastAlertStreak: number;
  snoozedUntil: string | null;
  snoozedByUserId: number | null;
  snoozedAt: string | null;
  consecFailuresThreshold: number;
  failureHoursThreshold: number;
  cooldownHours: number;
  emailConfigured: boolean;
  slackConfigured: boolean;
  webhookConfigured: boolean;
};

// Task #507 — per-subscription delivery-failure alert state. Same
// shape as the purger DTO above (so we can lean on the same mental
// model in the UI) but keyed by `subscriptionId`.
type DeliveryAlertStateDTO = {
  subscriptionId: number;
  lastAlertAt: string | null;
  lastAlertStreak: number;
  snoozedUntil: string | null;
  snoozedByUserId: number | null;
  snoozedAt: string | null;
  consecFailuresThreshold: number;
  failureHoursThreshold: number;
  cooldownHours: number;
  emailConfigured: boolean;
  slackConfigured: boolean;
  webhookConfigured: boolean;
};

// Compact inline snooze chip rendered next to each subscription's row
// actions. Three states:
//   - Muted     → amber chip with "Until {time}" + Unmute button
//   - Recently paged → bell icon with last-paged timestamp + Snooze
//   - Quiet     → small Snooze button only
// All three open the same Popover with the canned 1h/4h/24h/7d
// presets used by the purger snooze control above so admins don't
// have to relearn the gesture.
function DeliveryAlertSnoozeControl({
  subscriptionId,
  state,
  onSnooze,
  onUnsnooze,
  isMutating,
}: {
  subscriptionId: number;
  state: DeliveryAlertStateDTO | null;
  onSnooze: (hours: number) => void;
  onUnsnooze: () => void;
  isMutating: boolean;
}) {
  const snoozeUntilMs = state?.snoozedUntil
    ? new Date(state.snoozedUntil).getTime()
    : 0;
  const isSnoozed = snoozeUntilMs > Date.now();
  const lastAlertMs = state?.lastAlertAt
    ? new Date(state.lastAlertAt).getTime()
    : 0;
  // Highlight the row's chip when we paged on this sub in the last
  // 24h — admins skimming the table can spot recently-troubled
  // partners at a glance.
  const recentlyPaged = lastAlertMs > 0 && Date.now() - lastAlertMs < 24 * 60 * 60 * 1000;
  if (isSnoozed) {
    return (
      <span
        className="inline-flex items-center gap-1"
        data-testid={`block-delivery-alert-snooze-${subscriptionId}`}
      >
        <span
          className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
          data-testid={`text-delivery-alert-snoozed-${subscriptionId}`}
          title={`On-call paging muted until ${new Date(snoozeUntilMs).toLocaleString()}`}
        >
          <BellOff className="h-3 w-3" />
          Muted
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-1.5 text-xs"
          disabled={isMutating}
          onClick={onUnsnooze}
          data-testid={`btn-delivery-alert-unsnooze-${subscriptionId}`}
        >
          Unmute
        </Button>
      </span>
    );
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={`h-7 px-1.5 ${recentlyPaged ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}`}
          disabled={isMutating}
          title={recentlyPaged
            ? `Paged on this subscription at ${new Date(lastAlertMs).toLocaleString()} (streak ${state?.lastAlertStreak ?? 0})`
            : "Mute on-call paging for this subscription"}
          data-testid={`btn-delivery-alert-snooze-${subscriptionId}`}
          data-recently-paged={recentlyPaged ? "1" : "0"}
        >
          <BellOff className="h-3.5 w-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 p-2">
        <div className="text-xs text-muted-foreground mb-2">
          Mute on-call paging for this subscription:
        </div>
        {[
          { label: "1 hour", hours: 1 },
          { label: "4 hours", hours: 4 },
          { label: "24 hours", hours: 24 },
          { label: "7 days", hours: 24 * 7 },
        ].map(opt => (
          <Button
            key={opt.hours}
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            disabled={isMutating}
            onClick={() => onSnooze(opt.hours)}
            data-testid={`btn-delivery-alert-snooze-${subscriptionId}-${opt.hours}h`}
          >
            {opt.label}
          </Button>
        ))}
        {state ? (
          <div className="mt-2 border-t pt-2 text-[10px] text-muted-foreground space-y-1">
            <div>
              Pages on {state.consecFailuresThreshold} consecutive failures
              or {state.failureHoursThreshold}h of failures.
              Cooldown {state.cooldownHours}h.
            </div>
            <div className="flex flex-wrap gap-1">
              {(
                [
                  { label: "email", on: state.emailConfigured },
                  { label: "slack", on: state.slackConfigured },
                  { label: "webhook", on: state.webhookConfigured },
                ] as const
              ).map(c => (
                <span
                  key={c.label}
                  className={
                    c.on
                      ? "rounded bg-emerald-100 px-1 py-0.5 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200"
                      : "rounded bg-muted px-1 py-0.5 text-muted-foreground line-through"
                  }
                  data-testid={`badge-delivery-channel-${subscriptionId}-${c.label}`}
                  data-on={c.on ? "1" : "0"}
                >
                  {c.label}
                </span>
              ))}
            </div>
            {state.lastAlertAt ? (
              <div data-testid={`text-delivery-alert-last-${subscriptionId}`}>
                Last paged {new Date(state.lastAlertAt).toLocaleString()} (streak {state.lastAlertStreak})
              </div>
            ) : null}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function PurgerAlertSnoozeControl({
  state,
  onSnooze,
  onUnsnooze,
  isMutating,
}: {
  state: PurgerAlertStateDTO;
  onSnooze: (hours: number) => void;
  onUnsnooze: () => void;
  isMutating: boolean;
}) {
  const snoozeUntilMs = state.snoozedUntil
    ? new Date(state.snoozedUntil).getTime()
    : 0;
  const isSnoozed = snoozeUntilMs > Date.now();
  const channelChips: Array<{ label: string; on: boolean }> = [
    { label: "email", on: state.emailConfigured },
    { label: "slack", on: state.slackConfigured },
    { label: "webhook", on: state.webhookConfigured },
  ];
  const noChannels = channelChips.every(c => !c.on);
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs"
      data-testid={`block-purger-alert-snooze-${state.purgerKey}`}
    >
      <span className="font-medium uppercase tracking-wide text-muted-foreground">
        On-call alerts
      </span>
      <span className="flex items-center gap-1">
        {channelChips.map(c => (
          <span
            key={c.label}
            className={
              c.on
                ? "rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200"
                : "rounded bg-muted px-1.5 py-0.5 text-muted-foreground line-through"
            }
            data-testid={`badge-purger-channel-${state.purgerKey}-${c.label}`}
            data-on={c.on ? "1" : "0"}
            title={c.on ? `${c.label} channel configured` : `${c.label} channel not configured`}
          >
            {c.label}
          </span>
        ))}
      </span>
      {noChannels ? (
        <span className="text-muted-foreground" title="No external channel is configured — the alert still surfaces on the in-app bell + the email digest.">
          (in-app only)
        </span>
      ) : null}
      <span className="ml-auto flex items-center gap-2">
        {isSnoozed ? (
          <>
            <span
              className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
              data-testid={`text-purger-alert-snoozed-${state.purgerKey}`}
              title={`Muted until ${new Date(snoozeUntilMs).toLocaleString()}`}
            >
              <BellOff className="h-3 w-3" />
              Muted until {new Date(snoozeUntilMs).toLocaleString()}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7"
              disabled={isMutating}
              onClick={onUnsnooze}
              data-testid={`btn-purger-alert-unsnooze-${state.purgerKey}`}
            >
              Unmute
            </Button>
          </>
        ) : (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7"
                disabled={isMutating}
                data-testid={`btn-purger-alert-snooze-${state.purgerKey}`}
              >
                <BellOff className="h-3.5 w-3.5 mr-1" />
                Snooze
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-48 p-2">
              <div className="text-xs text-muted-foreground mb-2">
                Mute on-call paging for:
              </div>
              {[
                { label: "1 hour", hours: 1 },
                { label: "4 hours", hours: 4 },
                { label: "24 hours", hours: 24 },
                { label: "7 days", hours: 24 * 7 },
              ].map(opt => (
                <Button
                  key={opt.hours}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => onSnooze(opt.hours)}
                  data-testid={`btn-purger-alert-snooze-${state.purgerKey}-${opt.hours}h`}
                >
                  {opt.label}
                </Button>
              ))}
              <div className="mt-2 border-t pt-2 text-[10px] text-muted-foreground">
                Thresholds: {state.consecFailuresThreshold} consecutive failures
                or {state.failureHoursThreshold}h. Cooldown {state.cooldownHours}h.
              </div>
            </PopoverContent>
          </Popover>
        )}
      </span>
      {state.lastAlertAt && !isSnoozed ? (
        <span
          className="basis-full text-[11px] text-muted-foreground"
          data-testid={`text-purger-alert-last-${state.purgerKey}`}
        >
          Last paged{" "}
          <time dateTime={state.lastAlertAt} title={new Date(state.lastAlertAt).toLocaleString()}>
            {new Date(state.lastAlertAt).toLocaleString()}
          </time>{" "}
          (streak of {state.lastAlertStreak})
        </span>
      ) : null}
    </div>
  );
}

// Task #508 — collapsible audit-history panel for past purger alerts.
// Backed by `/public-api/webhooks/purger-alert-history` (org/super-admin
// only). The component owns its own React Query, expand/collapse, and
// per-purger filter state so it can drop into the Webhooks page without
// threading anything from the parent. Default-collapsed so the long
// timeline doesn't dominate the viewport for healthy installs.
type PurgerAlertHistoryEntry = {
  id: number;
  purgerKey: "shared_view_events" | "delivery_body" | "filter_rescue";
  label: string;
  eventType: "alerted" | "recovered";
  severity: "warning" | "critical" | null;
  streakCount: number;
  streakStartedAt: string | null;
  failureHoursElapsed: number | null;
  latestError: string | null;
  emailAttempted: boolean;
  emailSent: boolean;
  emailRecipientCount: number;
  slackAttempted: boolean;
  slackSent: boolean;
  webhookAttempted: boolean;
  webhookSent: boolean;
  // Task #1291 — true when this row was emitted by the open-incident
  // escalator (re-page after a long-running outage) rather than the
  // first-cross dispatch. Renders as an "Escalated" badge below.
  escalated?: boolean;
  occurredAt: string;
};

export function PurgerAlertHistoryPanel() {
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<
    "all" | "shared_view_events" | "delivery_body" | "filter_rescue"
  >("all");
  // Defer the network call until the admin opens the panel — most page
  // loads will leave it collapsed and we don't want to pay the query
  // cost just to render the chevron.
  const historyQuery = useQuery<{ events: PurgerAlertHistoryEntry[] }>({
    queryKey: ["public-api-webhook-purger-alert-history", filter],
    queryFn: () =>
      jsonFetch(
        filter === "all"
          ? "/public-api/webhooks/purger-alert-history?limit=200"
          : `/public-api/webhooks/purger-alert-history?limit=200&purgerKey=${filter}`,
      ),
    enabled: expanded,
    staleTime: 30_000,
  });
  const events = historyQuery.data?.events ?? [];
  const totalCount = events.length;
  const alertedCount = events.filter(e => e.eventType === "alerted").length;
  const recoveredCount = events.filter(e => e.eventType === "recovered").length;
  return (
    <Card data-testid="card-purger-alert-history">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-5 w-5" /> Past purger alerts
            </CardTitle>
            <CardDescription>
              Audit trail of every dispatched on-call alert and recovery
              for the background purgers, for the last ~30 days.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setExpanded(v => !v)}
            data-testid="btn-purger-alert-history-toggle"
            aria-expanded={expanded}
          >
            {expanded ? "Hide" : "Show"} history
            <ChevronRight
              className={`h-4 w-4 ml-1 transition-transform ${
                expanded ? "rotate-90" : ""
              }`}
            />
          </Button>
        </div>
      </CardHeader>
      {expanded ? (
        <CardContent>
          <div
            className="flex flex-wrap items-center gap-2 mb-3"
            data-testid="block-purger-alert-history-filters"
          >
            {(
              [
                { v: "all", label: "All purgers" },
                { v: "shared_view_events", label: "Shared-view events" },
                { v: "delivery_body", label: "Delivery body" },
                { v: "filter_rescue", label: "Filter rescue" },
              ] as const
            ).map(opt => (
              <Button
                key={opt.v}
                type="button"
                size="sm"
                variant={filter === opt.v ? "default" : "outline"}
                className="h-7"
                onClick={() => setFilter(opt.v)}
                data-testid={`btn-purger-alert-history-filter-${opt.v}`}
              >
                {opt.label}
              </Button>
            ))}
            {historyQuery.data ? (
              <span
                className="ml-auto text-xs text-muted-foreground"
                data-testid="text-purger-alert-history-summary"
              >
                {totalCount} event{totalCount === 1 ? "" : "s"} —{" "}
                {alertedCount} alert{alertedCount === 1 ? "" : "s"},{" "}
                {recoveredCount} recover{recoveredCount === 1 ? "y" : "ies"}
              </span>
            ) : null}
          </div>
          {historyQuery.isLoading ? (
            <p
              className="text-sm text-muted-foreground"
              data-testid="text-purger-alert-history-loading"
            >
              Loading purger alert history…
            </p>
          ) : historyQuery.isError ? (
            <p
              className="text-sm text-destructive"
              data-testid="text-purger-alert-history-error"
            >
              Failed to load purger alert history.
            </p>
          ) : events.length === 0 ? (
            <p
              className="text-sm text-muted-foreground"
              data-testid="text-purger-alert-history-empty"
            >
              No purger alerts dispatched in the last ~30 days. The
              purgers have either been healthy, or the configured
              thresholds haven't been crossed.
            </p>
          ) : (
            <ol
              className="space-y-2"
              data-testid="list-purger-alert-history"
            >
              {events.map(ev => {
                const when = new Date(ev.occurredAt);
                const isAlert = ev.eventType === "alerted";
                const channelChips: Array<{ label: string; on: boolean }> = [
                  { label: "email", on: ev.emailSent },
                  { label: "slack", on: ev.slackSent },
                  { label: "webhook", on: ev.webhookSent },
                ];
                return (
                  <li
                    key={ev.id}
                    className={`rounded-md border p-2 text-sm ${
                      isAlert
                        ? ev.severity === "critical"
                          ? "border-red-300 bg-red-50 dark:border-red-700 dark:bg-red-950"
                          : "border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950"
                        : "border-emerald-300 bg-emerald-50 dark:border-emerald-700 dark:bg-emerald-950"
                    }`}
                    data-testid={`row-purger-alert-history-${ev.id}`}
                    data-event-type={ev.eventType}
                    data-purger-key={ev.purgerKey}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wide"
                        data-testid={`badge-purger-alert-history-event-${ev.id}`}
                      >
                        {isAlert
                          ? ev.severity === "critical"
                            ? "Critical alert"
                            : "Alert"
                          : "Recovered"}
                      </span>
                      <span className="font-medium">{ev.label}</span>
                      {ev.escalated ? (
                        <span
                          className="inline-flex items-center rounded border border-red-400 bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-800 dark:border-red-600 dark:bg-red-900 dark:text-red-100"
                          title="Re-paged on-call because the open incident exceeded the configured threshold"
                          data-testid={`badge-purger-alert-history-escalated-${ev.id}`}
                        >
                          Escalated
                        </span>
                      ) : null}
                      <time
                        className="ml-auto text-xs text-muted-foreground"
                        dateTime={ev.occurredAt}
                        title={when.toISOString()}
                        data-testid={`text-purger-alert-history-time-${ev.id}`}
                      >
                        {when.toLocaleString()}
                      </time>
                    </div>
                    {isAlert ? (
                      <div className="mt-1 text-xs text-muted-foreground">
                        Streak: {ev.streakCount} consecutive failure
                        {ev.streakCount === 1 ? "" : "s"}
                        {ev.failureHoursElapsed != null
                          ? ` over ${ev.failureHoursElapsed.toFixed(1)}h`
                          : ""}
                        {ev.latestError ? ` · Latest: ${ev.latestError}` : ""}
                      </div>
                    ) : null}
                    {isAlert ? (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {channelChips.map(c => (
                          <span
                            key={c.label}
                            className={
                              c.on
                                ? "rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800 dark:bg-emerald-900 dark:text-emerald-200"
                                : "rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground line-through"
                            }
                            data-testid={`badge-purger-alert-history-channel-${ev.id}-${c.label}`}
                            data-on={c.on ? "1" : "0"}
                          >
                            {c.label}
                          </span>
                        ))}
                        {ev.emailRecipientCount > 0 ? (
                          <span className="text-[10px] text-muted-foreground">
                            ({ev.emailRecipientCount} recipient
                            {ev.emailRecipientCount === 1 ? "" : "s"})
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
        </CardContent>
      ) : null}
    </Card>
  );
}

function PurgeTickHistory({
  ticks,
  stalls24h,
  // Task #264: gate the "View full history" trigger on
  // org/super-admin. The /webhooks/purge-history endpoint behind the
  // diagnostics dialog has the same role gate server-side, so showing
  // the button to a branch admin would just lead them to an unloadable
  // dialog. The sparkline itself is fed by retentionQuery.data
  // (a wider-permission endpoint), so branch admins still see the
  // chart — they just don't see the trigger.
  diagnosticsEnabled = false,
}: {
  // Task #501: shape now mirrors the shared-view-events purger payload
  // (`status: "ok" | "error"`) so both purgers' history feeds use the
  // same field names. Failed ticks render as red bars in the sparkline.
  ticks: Array<{ ranAt: string; cleared: number; durationMs: number; status: "ok" | "error" }>;
  stalls24h: number;
  diagnosticsEnabled?: boolean;
}) {
  // Task #264: dedicated diagnostics dialog with a full table of every
  // recorded tick (timestamp, cleared, duration, status, error), a
  // "failed only" filter, and pagination through the rolling 200-row
  // cap. The sparkline below is intentionally lossy (no error message,
  // no exact timestamps) — admins debugging a recurring stall need a
  // fuller view they can scroll and filter.
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  // ticks come newest-first from the API; render oldest-left so the
  // sparkline reads chronologically.
  const ordered = [...ticks].reverse();
  const maxCleared = Math.max(1, ...ordered.map((t) => t.cleared));
  const stallTone =
    stalls24h === 0
      ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-200"
      : stalls24h < 3
      ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
      : "border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-200";
  return (
    <div className="mt-4 space-y-2" data-testid="block-retention-tick-history">
      <div className="flex items-center justify-between gap-3">
        <div className="text-xs text-muted-foreground uppercase tracking-wide">
          Recent purge ticks ({ordered.length})
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium ${stallTone}`}
            data-testid="badge-retention-stalls-24h"
            title="A stall is an errored tick or a gap longer than 2× the configured interval."
          >
            {stalls24h === 0
              ? "No stalls in last 24h"
              : `${stalls24h} stall${stalls24h === 1 ? "" : "s"} in last 24h`}
          </span>
          {diagnosticsEnabled ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setDiagnosticsOpen(true)}
              data-testid="button-open-purge-tick-diagnostics"
            >
              View full history
            </Button>
          ) : null}
        </div>
      </div>
      <div
        className="flex items-end gap-0.5 h-12 w-full bg-muted/30 rounded-sm p-1"
        role="img"
        aria-label={`Sparkline of last ${ordered.length} purge ticks; ${stalls24h} stalls in the last 24 hours.`}
      >
        {ordered.map((t, i) => {
          const heightPct = Math.max(8, Math.round((t.cleared / maxCleared) * 100));
          const failed = t.status === "error";
          const fill = failed
            ? "bg-red-500 dark:bg-red-400"
            : t.cleared === 0
            ? "bg-muted-foreground/30"
            : "bg-primary/70";
          return (
            <div
              key={`${t.ranAt}-${i}`}
              className={`flex-1 min-w-[2px] rounded-sm ${fill}`}
              style={{ height: `${heightPct}%` }}
              title={`${new Date(t.ranAt).toLocaleString()} — ${
                failed ? "failed" : `cleared ${t.cleared} in ${t.durationMs}ms`
              }`}
              data-testid={`bar-purge-tick-${i}`}
              data-status={t.status}
            />
          );
        })}
      </div>
      {diagnosticsEnabled ? (
        <PurgeTickDiagnosticsDialog
          open={diagnosticsOpen}
          onOpenChange={setDiagnosticsOpen}
          endpoint="/public-api/webhooks/purge-history?limit=200"
          queryKey={["public-api-webhook-purge-history-diagnostics"]}
          dialogTitle="Purge tick diagnostics"
          dialogDescriptionPrefix="Every recorded delivery-body purge tick, newest first."
          testIdScope="purge"
        />
      ) : null}
    </div>
  );
}

// Task #264 — full purge-tick diagnostics dialog. Lists every recorded
// tick (newest first) from /public-api/webhooks/purge-history with a
// "failed ticks only" filter and pagination through the rolling cap
// (200) so admins debugging a recurring stall have the timestamps,
// durations, success flags, and error messages all in one place
// instead of having to read them off a sparkline tooltip.
//
// We pull the data from the same endpoint the trend chart already
// uses, but with `limit=200` (the server-side cap) so the dialog
// always covers the full retained window. The query is gated on
// `enabled: open` so the heavier 200-row fetch doesn't fire until the
// admin opens the dialog. When open, a 60s refetch keeps a recurring
// failure visible without an explicit reload.
//
// Task #874 — generalised so the shared-view-events purger sub-card
// can reuse the same dialog UI with its own endpoint and testid
// scope. The two dialogs render side-by-side without testid
// collisions because every testid is suffixed/prefixed by the
// caller-supplied `testIdScope`.
const PURGE_DIAGNOSTICS_PAGE_SIZE = 25;

function PurgeTickDiagnosticsDialog({
  open,
  onOpenChange,
  endpoint,
  queryKey,
  dialogTitle,
  dialogDescriptionPrefix,
  testIdScope,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Backing fetch — the route must respond with the same shape the
  // delivery-body endpoint does (`{ runs, cap, batchCap }`); both
  // existing endpoints (`/public-api/webhooks/purge-history` and
  // `/public-api/webhooks/shared-view-events/purge-history`) already
  // do. The caller provides the full path including any query string
  // so the dialog can stay agnostic to per-purger query knobs.
  endpoint: string;
  // Distinct React Query cache key per purger so opening one dialog
  // doesn't invalidate (or reuse) the other's cached page.
  queryKey: readonly unknown[];
  dialogTitle: string;
  // Sentence prefix surfacing what kind of tick this dialog lists.
  // The dialog appends the rolling cap suffix ("Capped at the rolling
  // history limit of N entries.") so callers don't have to repeat it.
  dialogDescriptionPrefix: string;
  // Slug folded into every testid (e.g. "purge" or
  // "shared-view-events-purge"). Keeps both dialog instances'
  // testids unique when they happen to be open at the same time and
  // preserves the original delivery-body testids for the existing
  // suite.
  testIdScope: string;
}) {
  const [failedOnly, setFailedOnly] = useState(false);
  const [page, setPage] = useState(1);

  const query = useQuery<{
    runs: Array<{
      ranAt: string;
      cleared: number;
      durationMs: number;
      status: "ok" | "error";
      error: string | null;
    }>;
    cap: number;
    batchCap: number;
  }>({
    queryKey,
    queryFn: () => jsonFetch(endpoint),
    enabled: open,
    refetchInterval: open ? 60_000 : false,
  });

  const allRuns = query.data?.runs ?? [];
  const failedTotal = useMemo(
    () => allRuns.filter((r) => r.status === "error").length,
    [allRuns],
  );
  const filtered = useMemo(
    () => (failedOnly ? allRuns.filter((r) => r.status === "error") : allRuns),
    [allRuns, failedOnly],
  );
  const totalPages = Math.max(1, Math.ceil(filtered.length / PURGE_DIAGNOSTICS_PAGE_SIZE));
  // Clamp the active page so flipping the failed-only filter (or a
  // refetch landing fewer rows than before) doesn't leave us stranded
  // on an empty trailing page.
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * PURGE_DIAGNOSTICS_PAGE_SIZE;
  const visible = filtered.slice(start, start + PURGE_DIAGNOSTICS_PAGE_SIZE);

  // Reset to page 1 whenever the filter changes so admins don't end
  // up looking at "page 4 of 1".
  useEffect(() => {
    setPage(1);
  }, [failedOnly]);

  // Also reset whenever the dialog is opened fresh — keeps the
  // "first time you open it" experience predictable across sessions.
  useEffect(() => {
    if (open) setPage(1);
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-3xl"
        data-testid={`dialog-${testIdScope}-tick-diagnostics`}
      >
        <DialogHeader>
          <DialogTitle>{dialogTitle}</DialogTitle>
          <DialogDescription>
            {dialogDescriptionPrefix} Capped at the rolling history limit
            {query.data?.cap ? ` of ${query.data.cap.toLocaleString()} entries` : ""}.
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <label
            className="flex items-center gap-2 text-sm"
            data-testid={`label-${testIdScope}-diagnostics-failed-only`}
          >
            <Checkbox
              checked={failedOnly}
              onCheckedChange={(v) => setFailedOnly(v === true)}
              data-testid={`checkbox-${testIdScope}-diagnostics-failed-only`}
            />
            Show failed ticks only
          </label>
          <div
            className="text-xs text-muted-foreground"
            data-testid={`text-${testIdScope}-diagnostics-totals`}
          >
            {failedTotal} failed of {allRuns.length} loaded
          </div>
        </div>
        {query.isLoading ? (
          <p
            className="text-sm text-muted-foreground py-6 text-center"
            data-testid={`text-${testIdScope}-diagnostics-loading`}
          >
            Loading purge tick history…
          </p>
        ) : query.isError ? (
          <p
            className="text-sm text-destructive py-6 text-center"
            data-testid={`text-${testIdScope}-diagnostics-error`}
          >
            Failed to load purge tick history.
          </p>
        ) : filtered.length === 0 ? (
          <p
            className="text-sm text-muted-foreground py-6 text-center"
            data-testid={`text-${testIdScope}-diagnostics-empty`}
          >
            {failedOnly && allRuns.length > 0
              ? "No failed ticks in the retained window."
              : "No purge ticks recorded yet."}
          </p>
        ) : (
          <div
            className="max-h-[50vh] overflow-auto border rounded-md"
            data-testid={`region-${testIdScope}-diagnostics-table`}
          >
            <table className="w-full text-xs">
              <thead className="bg-muted/50 sticky top-0">
                <tr className="text-left">
                  <th className="px-2 py-1.5 font-medium">Timestamp</th>
                  <th className="px-2 py-1.5 font-medium text-right">Cleared</th>
                  <th className="px-2 py-1.5 font-medium text-right">Duration</th>
                  <th className="px-2 py-1.5 font-medium">Status</th>
                  <th className="px-2 py-1.5 font-medium">Error</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((run, idx) => {
                  const failed = run.status === "error";
                  // Use absolute index within `filtered` for stable
                  // testids that survive paging — `${start + idx}`
                  // tracks the row's global position in the (possibly
                  // filtered) list, so the first row on page 2 of an
                  // unfiltered view is `row-...-25`, not `row-...-0`.
                  const globalIdx = start + idx;
                  return (
                    <tr
                      key={`${run.ranAt}-${globalIdx}`}
                      className="border-t border-border"
                      data-testid={`row-${testIdScope}-diagnostics-${globalIdx}`}
                      data-status={run.status}
                    >
                      <td className="px-2 py-1.5 font-mono whitespace-nowrap">
                        {new Date(run.ranAt).toLocaleString()}
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {run.cleared.toLocaleString()}
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">
                        {run.durationMs.toLocaleString()} ms
                      </td>
                      <td className="px-2 py-1.5">
                        {failed ? (
                          <span className="inline-flex items-center rounded-md border border-red-300 bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-200">
                            failed
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-md border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-200">
                            ok
                          </span>
                        )}
                      </td>
                      <td
                        className="px-2 py-1.5 text-destructive break-words max-w-[280px]"
                        data-testid={`text-${testIdScope}-diagnostics-error-${globalIdx}`}
                      >
                        {failed ? run.error ?? "(no error message recorded)" : ""}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <DialogFooter className="flex items-center justify-between gap-3 sm:justify-between">
          <div
            className="text-xs text-muted-foreground"
            data-testid={`text-${testIdScope}-diagnostics-page-info`}
          >
            {filtered.length === 0
              ? "—"
              : `Showing ${start + 1}–${start + visible.length} of ${filtered.length}`}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              data-testid={`button-${testIdScope}-diagnostics-prev`}
            >
              Previous
            </Button>
            <span
              className="text-xs text-muted-foreground"
              data-testid={`text-${testIdScope}-diagnostics-page`}
            >
              Page {safePage} of {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              data-testid={`button-${testIdScope}-diagnostics-next`}
            >
              Next
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Task #874 — small wrapper that pairs the "View full history"
// trigger with a configured `PurgeTickDiagnosticsDialog` for the
// shared-view-events purger. The trigger and dialog state are kept
// local so the giant WebhookSubscriptions component doesn't need yet
// another `useState` threaded through it. The wrapper takes the
// shared-view-events endpoint and a distinct testid scope so the two
// dialogs (delivery-body + shared-view-events) can render
// side-by-side without testid collisions.
function SharedViewEventsPurgeDiagnostics() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 px-2 text-xs"
        onClick={() => setOpen(true)}
        data-testid="button-open-shared-view-events-purge-tick-diagnostics"
      >
        View full history
      </Button>
      <PurgeTickDiagnosticsDialog
        open={open}
        onOpenChange={setOpen}
        endpoint="/public-api/webhooks/shared-view-events/purge-history?limit=200"
        queryKey={["public-api-shared-view-events-purge-history-diagnostics"]}
        dialogTitle="Shared-view events prune tick diagnostics"
        dialogDescriptionPrefix="Every recorded shared-view-events prune tick, newest first."
        testIdScope="shared-view-events-purge"
      />
    </>
  );
}

// Task #912 — same wrapper as `SharedViewEventsPurgeDiagnostics` above
// but pointed at the filter dead-end events purger's history endpoint.
// The filter-rescue purger has no per-tick history table (Task #538
// keeps only the singleton state row), so the dialog's `runs` array
// is at most a single synthesized entry derived from
// `webhook_filter_rescue_purge_state`. The description prefix calls
// that out so admins aren't surprised when only the most recent tick
// is listed. Distinct testid scope (`filter-rescue-purge`) keeps all
// three purger dialogs' testids disjoint when they happen to render
// side-by-side — see the parallel WebhookSubscriptions.test.tsx
// coverage that pins exactly that.
function FilterRescuePurgeDiagnostics() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 px-2 text-xs"
        onClick={() => setOpen(true)}
        data-testid="button-open-filter-rescue-purge-tick-diagnostics"
      >
        View full history
      </Button>
      <PurgeTickDiagnosticsDialog
        open={open}
        onOpenChange={setOpen}
        endpoint="/public-api/webhooks/filter-rescue/purge-history?limit=200"
        queryKey={["public-api-filter-rescue-purge-history-diagnostics"]}
        dialogTitle="Filter dead-end prune tick diagnostics"
        dialogDescriptionPrefix={
          "Most recent filter dead-end events prune tick. The " +
          "filter-rescue purger only retains its latest tick state " +
          "(no per-tick history table), so this dialog lists at most " +
          "one entry."
        }
        testIdScope="filter-rescue-purge"
      />
    </>
  );
}

// Task #504 — server-side CSV export of the purge-history ticks
// honouring an admin-picked [from, to) window instead of the rolling
// 60-tick chart cap. Hits the dedicated streaming endpoint so a wider
// quarterly window doesn't have to materialise in memory anywhere
// (browser or server). Returns a thrown error on non-OK so the caller
// can surface a toast; otherwise triggers a normal anchor-tag
// download from the response Blob.
//
// Note we cannot point an `<a download>` straight at the URL because
// the route is auth-gated by Bearer token in a header, not a cookie —
// so we fetch with `authFetch` and stream the response body to a Blob,
// which is fine in practice given the table is capped at 200 rows per
// purger.
async function downloadPurgeTicksCsv(opts: {
  endpoint: "purge-history.csv" | "shared-view-events/purge-history.csv";
  filenamePrefix: string;
  fromIso: string | null;
  toIso: string | null;
}): Promise<void> {
  const params = new URLSearchParams();
  if (opts.fromIso) params.set("from", opts.fromIso);
  if (opts.toIso) params.set("to", opts.toIso);
  const qs = params.toString();
  const path = `/public-api/webhooks/${opts.endpoint}${qs ? `?${qs}` : ""}`;
  const r = await authFetch(`${API}${path}`);
  if (!r.ok) {
    let msg: string;
    try {
      const body = await r.json();
      msg = body?.error || `Request failed (${r.status})`;
    } catch {
      msg = `Request failed (${r.status})`;
    }
    throw new Error(msg);
  }
  const blob = await r.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const stamp = new Date().toISOString().slice(0, 10);
  a.download = `${opts.filenamePrefix}-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Task #504 — popover UI for picking a date range before triggering
// the server-side purger CSV export. Quick-range buttons (7d / 30d /
// 90d / all) cover the common ops capacity-planning windows; a
// custom from/to pair lets admins target a specific incident review
// (e.g. "Mar 1 – Mar 31"). The from/to inputs are optional on either
// side so "everything before <date>" and "everything after <date>"
// also work.
//
// Validation is intentionally permissive: invalid date strings short-
// circuit before hitting the server (which would otherwise 400). The
// server is the source of truth for the data window — this UI just
// helps an admin assemble a sensible request.
type QuickRange = "7d" | "30d" | "90d" | "all" | "custom";

// Pure helper extracted for unit testing — translates the popover's
// state (quick-range + custom date inputs) into the [fromIso, toIso)
// pair the server endpoint expects.
//
// Custom date semantics: both `<input type="date">` values are parsed
// at *local* midnight (not UTC, which would drift across timezones)
// and the upper bound is shifted forward by one day so picking
// "Mar 31" includes every tick on Mar 31. Same-day ranges
// (`from = to = Mar 31`) are valid and produce a single-day window.
//
// Quick ranges anchor `from` to (today - Nd) at local midnight so
// admins always get a clean day boundary, and leave `to` open so any
// in-flight purger tick that lands during the export still makes the
// file.
export function resolveCsvExportRange(
  quick: QuickRange,
  fromInput: string,
  toInput: string,
  now: Date = new Date(),
): { fromIso: string | null; toIso: string | null; error: string | null } {
  if (quick === "all") return { fromIso: null, toIso: null, error: null };
  if (quick === "custom") {
    const fromTrim = fromInput.trim();
    const toTrim = toInput.trim();
    if (fromTrim && Number.isNaN(Date.parse(fromTrim))) {
      return { fromIso: null, toIso: null, error: "Invalid 'from' date" };
    }
    if (toTrim && Number.isNaN(Date.parse(toTrim))) {
      return { fromIso: null, toIso: null, error: "Invalid 'to' date" };
    }
    const parseLocalDate = (raw: string): Date => {
      const [y, m, d] = raw.split("-").map((n) => parseInt(n, 10));
      return new Date(y, m - 1, d, 0, 0, 0, 0);
    };
    const fromIso = fromTrim ? parseLocalDate(fromTrim).toISOString() : null;
    let toIso: string | null = null;
    if (toTrim) {
      const t = parseLocalDate(toTrim);
      t.setDate(t.getDate() + 1);
      toIso = t.toISOString();
    }
    if (fromTrim && toTrim && parseLocalDate(toTrim).getTime() < parseLocalDate(fromTrim).getTime()) {
      return { fromIso: null, toIso: null, error: "'to' must be on or after 'from'" };
    }
    return { fromIso, toIso, error: null };
  }
  const days = quick === "7d" ? 7 : quick === "30d" ? 30 : 90;
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() - days);
  return { fromIso: from.toISOString(), toIso: null, error: null };
}

function PurgeHistoryCsvExportButton(props: {
  endpoint: "purge-history.csv" | "shared-view-events/purge-history.csv";
  filenamePrefix: string;
  disabled?: boolean;
  testIdPrefix: string;
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [quick, setQuick] = useState<QuickRange>("30d");
  const [fromInput, setFromInput] = useState<string>("");
  const [toInput, setToInput] = useState<string>("");

  const resolved = useMemo(
    () => resolveCsvExportRange(quick, fromInput, toInput),
    [quick, fromInput, toInput],
  );

  const submit = async () => {
    if (resolved.error) return;
    setBusy(true);
    try {
      await downloadPurgeTicksCsv({
        endpoint: props.endpoint,
        filenamePrefix: props.filenamePrefix,
        fromIso: resolved.fromIso,
        toIso: resolved.toIso,
      });
      setOpen(false);
    } catch (e) {
      toast({
        title: "Export failed",
        description: e instanceof Error ? e.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={props.disabled}
          data-testid={`button-${props.testIdPrefix}-export-csv`}
        >
          <Download className="h-4 w-4 mr-1" />
          Export CSV
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-80 space-y-3"
        data-testid={`popover-${props.testIdPrefix}-export-csv`}
      >
        <div>
          <div className="text-sm font-medium">Export purger ticks</div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Pick a date range — the server streams matching ticks so larger windows are fine.
          </p>
        </div>
        <div>
          <Label className="text-xs uppercase tracking-wide text-muted-foreground">
            Quick range
          </Label>
          <div className="grid grid-cols-4 gap-1 mt-1">
            {(["7d", "30d", "90d", "all"] as const).map((r) => (
              <Button
                key={r}
                size="sm"
                variant={quick === r ? "default" : "outline"}
                className="h-7 px-2 text-xs"
                onClick={() => setQuick(r)}
                data-testid={`button-${props.testIdPrefix}-range-${r}`}
                aria-pressed={quick === r}
              >
                {r === "all" ? "All" : `Last ${r}`}
              </Button>
            ))}
          </div>
        </div>
        <div className="border-t pt-3 space-y-2">
          <Label className="text-xs uppercase tracking-wide text-muted-foreground">
            Custom range
          </Label>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <Label htmlFor={`${props.testIdPrefix}-from`} className="text-xs">From</Label>
              <Input
                id={`${props.testIdPrefix}-from`}
                type="date"
                value={fromInput}
                onChange={(e) => {
                  setFromInput(e.target.value);
                  setQuick("custom");
                }}
                className="h-8 text-xs"
                data-testid={`input-${props.testIdPrefix}-from`}
              />
            </div>
            <div>
              <Label htmlFor={`${props.testIdPrefix}-to`} className="text-xs">To</Label>
              <Input
                id={`${props.testIdPrefix}-to`}
                type="date"
                value={toInput}
                onChange={(e) => {
                  setToInput(e.target.value);
                  setQuick("custom");
                }}
                className="h-8 text-xs"
                data-testid={`input-${props.testIdPrefix}-to`}
              />
            </div>
          </div>
        </div>
        {resolved.error ? (
          <p
            className="text-xs text-destructive"
            data-testid={`text-${props.testIdPrefix}-range-error`}
          >
            {resolved.error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setOpen(false)}
            disabled={busy}
            data-testid={`button-${props.testIdPrefix}-export-cancel`}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={submit}
            disabled={busy || resolved.error !== null}
            data-testid={`button-${props.testIdPrefix}-export-confirm`}
          >
            <Download className="h-4 w-4 mr-1" />
            {busy ? "Downloading…" : "Download CSV"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Inline "Hidden by …" summary for shared-chip rows in the Manage views
 * dialog (Task #973). Mirrors the chip-row treatment landed in Task #452:
 * the same `hiddenBySample` field already shipped on the saved-views
 * payload (gated server-side on author || org admin) is lifted directly
 * into the row so a reviewer can see WHO hid the view without hovering
 * the chip-row tooltip first. The drill-in popover is preserved as a
 * "+N more" affordance whenever the count outgrows the inline sample,
 * and is also used as the rendering for legacy rows where the count is
 * known but the sample hasn't been backfilled yet (cold load before the
 * first poll). Quietly renders nothing when the gate fails or nobody has
 * hidden the chip — peer admins keep the same uncluttered dialog they
 * had before.
 */
function ManageDialogHiddenBySummary({
  viewName,
  hiddenByCount,
  hiddenBySample,
  enabled,
}: {
  viewName: string;
  hiddenByCount: number;
  hiddenBySample: Array<{
    userId: number;
    name: string | null;
    hiddenAt: string;
  }> | undefined;
  enabled: boolean;
}) {
  if (!enabled || hiddenByCount <= 0) return null;
  const sample = hiddenBySample ?? [];
  const extra = Math.max(0, hiddenByCount - sample.length);
  const summary = sample
    .map((h) => {
      const who = (h.name ?? "").trim() || "Unknown admin";
      const ago = formatHiddenAgo(h.hiddenAt)
        .replace(/^Hidden /, "")
        .toLowerCase();
      return `${who} (${ago})`;
    })
    .join(", ");
  const tooltip = sample.length > 0
    ? extra > 0
      ? `Hidden by ${summary}, +${extra} more`
      : `Hidden by ${summary}`
    : `${hiddenByCount} ${hiddenByCount === 1 ? "admin has" : "admins have"} hidden this`;
  return (
    <div
      className="flex items-center gap-1 text-xs text-muted-foreground min-w-0"
      data-testid={`manage-hidden-by-${viewName}`}
      data-hidden-by-count={String(hiddenByCount)}
      data-hidden-by-sample-count={String(sample.length)}
    >
      {sample.length > 0 ? (
        <span className="truncate" title={tooltip}>
          Hidden by {summary}
        </span>
      ) : (
        <span className="truncate" title={tooltip}>
          {hiddenByCount} {hiddenByCount === 1 ? "admin has" : "admins have"} hidden this
        </span>
      )}
      {extra > 0 && (
        <HiddenBySharedChipPopover
          viewName={viewName}
          count={hiddenByCount}
          enabled={enabled}
        />
      )}
    </div>
  );
}

// Task #461 — bulk "notify on hide" pane. Top-level component (kept
// outside the main `WebhookSubscriptions` function so React doesn't
// remount it on every parent render and the local checkbox-selection
// state survives toolbar interactions). The chip type is structural
// rather than the in-component `SavedView` so we don't have to
// hoist that interface out — this pane only cares about the name
// and current `notifyOnHide` flag.
interface NotifyOnHidePaneChip {
  name: string;
  notifyOnHide?: boolean;
}
function NotifyOnHidePane({
  chips,
  defaultOn,
  defaultLoading,
  onChangeDefault,
  onApplyBulk,
  applyPending,
  defaultPending,
}: {
  chips: NotifyOnHidePaneChip[];
  defaultOn: boolean;
  defaultLoading: boolean;
  onChangeDefault: (next: boolean) => void;
  onApplyBulk: (names: string[], notifyOnHide: boolean) => void;
  applyPending: boolean;
  defaultPending: boolean;
}) {
  // Selection set is keyed by chip name; chip names are unique per
  // (org, author) so they're a stable identifier here. We deliberately
  // DON'T seed selection from the chips' current notifyOnHide state —
  // the pane is a bulk apply tool, not a current-state mirror, so the
  // initial state is "nothing selected" to avoid an accidental Apply
  // that resets every chip.
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  // Drop selections for chips that disappeared (unshared elsewhere)
  // so a stale name in `selected` can't slip into a future Apply.
  React.useEffect(() => {
    setSelected((prev) => {
      const live = new Set(chips.map((c) => c.name));
      let changed = false;
      const next = new Set<string>();
      for (const n of prev) {
        if (live.has(n)) next.add(n);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [chips]);
  const selectedNames = React.useMemo(
    () => chips.filter((c) => selected.has(c.name)).map((c) => c.name),
    [chips, selected],
  );
  const allSelected = chips.length > 0 && selectedNames.length === chips.length;
  const noneSelected = selectedNames.length === 0;
  const toggleOne = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };
  const selectAll = () => setSelected(new Set(chips.map((c) => c.name)));
  const clearAll = () => setSelected(new Set());
  return (
    <Card data-testid="card-notify-on-hide-bulk">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Bell className="h-4 w-4" /> Heads-up notifications
        </CardTitle>
        <CardDescription>
          Choose which of your shared chips notify you when other admins
          hide them. Apply to many at once instead of clicking each
          chip's bell.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* User-level default. Brand-new shared chips published by
            this admin inherit this value at insert time. We disable
            the switch while the initial GET is in flight so the
            default doesn't briefly render as "on" before the server
            value loads. */}
        <div
          className="flex items-start justify-between gap-3 rounded-md border bg-muted/30 px-3 py-2"
          data-testid="block-notify-on-hide-default"
        >
          <div className="min-w-0">
            <Label
              htmlFor="switch-notify-on-hide-default"
              className="text-sm font-medium"
            >
              Default for new shared chips
            </Label>
            <p className="mt-0.5 text-xs text-muted-foreground">
              When you publish a brand-new shared chip, it starts with
              heads-ups {defaultOn ? "enabled" : "muted"}.
            </p>
          </div>
          <Switch
            id="switch-notify-on-hide-default"
            checked={defaultOn}
            onCheckedChange={onChangeDefault}
            disabled={defaultLoading || defaultPending}
            data-testid="switch-notify-on-hide-default"
            aria-label="Default heads-up notifications for new shared chips"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={selectAll}
              disabled={allSelected || chips.length === 0}
              data-testid="button-notify-on-hide-select-all"
            >
              Select all
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={clearAll}
              disabled={noneSelected}
              data-testid="button-notify-on-hide-clear-all"
            >
              Clear
            </Button>
            <span
              className="text-xs text-muted-foreground"
              data-testid="text-notify-on-hide-selection-count"
            >
              {selectedNames.length} of {chips.length} selected
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onApplyBulk(selectedNames, false)}
              disabled={noneSelected || applyPending}
              data-testid="button-notify-on-hide-mute-selected"
            >
              <BellOff className="h-3.5 w-3.5 mr-1" />
              Mute selected
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => onApplyBulk(selectedNames, true)}
              disabled={noneSelected || applyPending}
              data-testid="button-notify-on-hide-enable-selected"
            >
              <Bell className="h-3.5 w-3.5 mr-1" />
              Enable selected
            </Button>
          </div>
        </div>
        <ul
          className="divide-y rounded-md border"
          data-testid="list-notify-on-hide-chips"
        >
          {chips.map((c) => {
            const isSelected = selected.has(c.name);
            const on = c.notifyOnHide !== false;
            return (
              <li
                key={c.name}
                className="flex items-center gap-3 px-3 py-2"
                data-testid={`row-notify-on-hide-chip-${c.name}`}
              >
                <Checkbox
                  checked={isSelected}
                  onCheckedChange={() => toggleOne(c.name)}
                  aria-label={`Select shared chip ${c.name}`}
                  data-testid={`checkbox-notify-on-hide-${c.name}`}
                />
                <div className="min-w-0 flex-1 truncate text-sm">
                  {c.name}
                </div>
                <Badge
                  variant={on ? "default" : "outline"}
                  className="gap-1 text-xs"
                  data-testid={`badge-notify-on-hide-state-${c.name}`}
                >
                  {on ? (
                    <>
                      <Bell className="h-3 w-3" /> On
                    </>
                  ) : (
                    <>
                      <BellOff className="h-3 w-3" /> Muted
                    </>
                  )}
                </Badge>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

export default function WebhookSubscriptions() {
  const { user, hasRole, accessToken } = useAuth();
  const isOrgAdmin = hasRole("org_admin", "super_admin");
  const isSuperAdmin = hasRole("super_admin");
  const { toast } = useToast();
  const qc = useQueryClient();

  // Task #708: super-admin cross-org act-as. authFetch sends ?orgId=N
  // as X-Act-As-Org; the server middleware honours it for super_admin
  // only. Invalidate on change so an in-page link switch refetches
  // and never serves the previous org's cache under the new banner.
  const pageSearch = useSearch();
  const scopedOrgId = (() => {
    const raw = new URLSearchParams(pageSearch).get("orgId");
    if (!raw || !/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return n > 0 && n !== (user as any)?.orgId ? n : null;
  })();
  const showActAsBanner = isSuperAdmin && scopedOrgId != null;
  const prevScopedOrgIdRef = useRef<number | null>(scopedOrgId);
  useEffect(() => {
    if (prevScopedOrgIdRef.current !== scopedOrgId) {
      prevScopedOrgIdRef.current = scopedOrgId;
      qc.invalidateQueries();
    }
  }, [scopedOrgId, qc]);

  // Sort state for the Active subscriptions table. `null` keeps the
  // server's default newest-first ordering; clicking the Storage header
  // cycles through sorting by bytes then by row count (desc, then asc
  // for each) before clearing. Letting admins jump straight to the
  // biggest contributor — whether that's a giant payload (bytes) or a
  // chatty partner (rows) — when triaging the retention card's
  // bytesHeld total. Pushed down to the server (see listSubscriptions)
  // so orgs with hundreds of subscriptions don't pay a download/render
  // cost for rows they immediately filter out.
  // All four column sort modes (Storage, URL, Branch, Events) are
  // honoured server-side by listSubscriptions — see the `subsQuery`
  // queryFn below, which forwards every non-null subSort value
  // verbatim. The per-row `subs` lookup further down does no client-
  // side reshuffling, so the order on the page matches the order the
  // database returned for the current limit/offset window (Task #354).
  type SubSort =
    | null
    | "bytes_desc" | "bytes_asc"
    | "rows_desc" | "rows_asc"
    | "url_asc" | "url_desc"
    | "branch_asc" | "branch_desc"
    | "events_asc" | "events_desc";
  // Persist the admin's chosen sort + threshold filters in localStorage
  // so an admin who always wants "subs over 50 MB sorted by row count"
  // doesn't have to set it up again after every reload. Lazy initial
  // state (synchronous read on first render) instead of a post-mount
  // useEffect so the first paint already reflects the persisted choice
  // and there's no flash of unsorted/unfiltered data.
  const SUB_SORT_KEY = "hims.webhookSubs.sort";
  const SUB_MIN_MB_KEY = "hims.webhookSubs.minMb";
  const SUB_MIN_ROWS_KEY = "hims.webhookSubs.minRows";
  // URL search filter — case-insensitive substring matched server-side
  // against the subscription URL. Persisted across reloads so admins
  // troubleshooting the same partner don't have to retype it.
  const SUB_URL_KEY = "hims.webhookSubs.url";
  // Saved filter views (Task #288). Admins can name the current sort +
  // threshold + URL-filter combination so a recurring monitoring view
  // ("Heavy webhooks > 50MB") becomes a one-click chip and a shareable
  // link resolves by name (?view=Heavy%20webhooks%20%3E%2050MB) rather
  // than by opaque param soup.
  //
  // Storage strategy (Task #297): per-user on the server is the source
  // of truth so a view saved on a laptop shows up on the admin's tablet
  // too. localStorage is kept as a same-device fallback that hydrates
  // first paint instantly and keeps the page usable when the API is
  // unreachable; the server payload, once it arrives, replaces the LS
  // snapshot and every subsequent change is pushed back to the server.
  const SUB_SAVED_VIEWS_KEY = "hims.webhookSubs.savedViews";
  // Per-admin "Default view" (Task #300) — a single baseline that the
  // admin can snap back to with one click via the "Default view" chip.
  // Distinct from the named saved views (which are an array) and from
  // the "Reset filters" button (which wipes to factory defaults).
  //
  // Storage strategy (Task #306, mirroring #297 for the named saved
  // views): per-user on the server is the source of truth so an admin
  // who sets a default on a laptop also sees it on their tablet.
  // localStorage is kept as a same-device write-through cache that
  // hydrates first paint instantly and keeps the page usable when the
  // API is unreachable; once the server payload arrives it replaces the
  // LS snapshot and every subsequent set/clear is pushed back to the
  // server.
  const SUB_DEFAULT_VIEW_KEY = "hims.webhookSubs.defaultView";
  // Tracks whether we've already migrated the device-local default up
  // to the server for this admin. Same one-shot migration pattern as
  // SUB_SAVED_VIEWS_MIGRATED_KEY above; scoped per user_id so a
  // different admin signing in on the same browser still gets to
  // migrate their own device-local default once.
  const SUB_DEFAULT_VIEW_MIGRATED_KEY = "hims.webhookSubs.defaultView.migrated";
  // readLS / writeLS / readNumericLS are hoisted to module scope (top of
  // file) so the deliveries-log filters can share them.
  // Includes the URL and Branch sort modes added in #272 so a persisted
  // url_asc / branch_desc choice is restored on reload too.
  const VALID_SORTS: SubSort[] = [
    "bytes_desc", "bytes_asc",
    "rows_desc", "rows_asc",
    "url_asc", "url_desc",
    "branch_asc", "branch_desc",
    "events_asc", "events_desc",
  ];

  // SavedView: a named bundle of (sort + threshold filters + URL
  // substring filter). `name` is user-chosen; the rest mirrors the
  // in-memory filter state. Stored as a JSON array under
  // SUB_SAVED_VIEWS_KEY. `subUrlQuery` was added when this view feature
  // and the per-partner URL filter (#284) were rebased together so a
  // saved view captures the full filter combo, not just sort/thresholds.
  interface SavedView {
    name: string;
    subSort: SubSort;
    minMb: string;
    minRows: string;
    subUrlQuery: string;
    // Task #298: 'user' = personal chip (only the owning admin sees it).
    // 'org' = published org-wide; every admin in the org sees it,
    // distinguished visually from their personal chips. Defaults to
    // 'user' for back-compat when reading legacy localStorage entries.
    scope?: "user" | "org";
    // Author bookkeeping — populated by the server on shared views so
    // the UI can show "by <name>" on hover and so we can decide
    // whether the current admin is allowed to delete the chip
    // (author or org admin per the task spec). Absent on personal
    // chips (the caller is always the author).
    authorUserId?: number;
    authorName?: string | null;
    // Per-caller prefs for shared chips (Task #312). Each admin can
    // pin a shared chip to the front of their personal chip row, or
    // hide one they don't care about. Both are scoped to the calling
    // user and untouched on personal chips. Defaults to false when
    // absent (legacy localStorage payloads) so old cached snapshots
    // keep working until the server response replaces them.
    pinned?: boolean;
    hidden?: boolean;
    // Number of OTHER admins who have hidden this shared chip from
    // their own chip row (Task #352). Authors and org admins see
    // "N admins have hidden this" appended to the chip's hover
    // tooltip so they can tell whether a published view is actually
    // useful. Always 0 (or undefined) for personal chips and for
    // shared chips nobody has hidden — the hint quietly disappears
    // in those cases. Optional because legacy localStorage entries
    // written before this task don't carry it; the per-row merge
    // naturally backfills from the next server response.
    hiddenByCount?: number;
    // Sample of up to the 3 most-recent hiders (Task #452) so the
    // chip's hover tooltip can list names + "Hidden N days ago"
    // inline, removing the click required by the older drill-in
    // popover for the common 1–3 hider case. The popover/drill-down
    // continues to render as a "+N more" affordance when
    // `hiddenByCount > hiddenBySample.length`. Same author/org-admin
    // gate as `hiddenByCount` — for any other caller the server
    // returns an empty array even if the chip has hiders.
    // Optional + not persisted to localStorage: legacy LS rows from
    // before #452 don't carry it, and a refresh will quietly start
    // with the count-only tooltip until the next saved-views poll
    // backfills the sample. That's an intentional graceful
    // degradation rather than a bug.
    hiddenBySample?: Array<{
      userId: number;
      name: string | null;
      hiddenAt: string;
    }>;
    // Per-chip "notify me when admins hide this" toggle (Task #404).
    // Only meaningful for org-shared chips authored by the caller —
    // for every other row this defaults to true (the column default
    // on the server) and the UI hides the toggle. Omitted from the
    // chip payload pre-#404; the per-row merge naturally backfills
    // from the next server response.
    notifyOnHide?: boolean;
    // Caller's own current hide rationale for this shared chip
    // (Task #972). Populated by the server only when the calling
    // admin has hidden the chip; null/undefined otherwise. Used by
    // the Manage views dialog's "Edit reason" affordance to pre-fill
    // its textarea so admins tweak the existing line rather than
    // rewriting from scratch. Other admins' rationales continue to
    // flow through the per-chip `/hiders` drill-down -- this field
    // exposes only the caller's own row.
    hideReason?: string | null;
    // Server-assigned last-modified watermark (Task #307). Returned
    // by every read of the saved-views endpoint and round-tripped
    // back on the next single-view upsert as `expectedUpdatedAt` so
    // the server can detect a concurrent edit from another tab and
    // surface a 409 instead of silently overwriting it. Optional
    // because legacy localStorage entries written before this task
    // don't carry one — those are treated as "no token, last-write-
    // wins" exactly like the pre-307 behaviour. The frontend never
    // synthesises this value: it always reflects what the server
    // most recently told us, which keeps OCC tokens immune to client
    // clock skew (a tab whose clock runs fast can't smuggle a fake
    // future watermark into the server's collision check).
    updatedAt?: string;
    // Client-only "this row has an in-flight optimistic edit that the
    // server hasn't acknowledged yet" flag (Task #307). Set when we
    // optimistically insert/update a chip locally and cleared by the
    // mutation's onSuccess handler. The merge step on hydrate uses
    // this flag (NOT a timestamp comparison) to decide whether to
    // preserve a local row over a server row — that way the merge is
    // immune to client clock skew, which would otherwise let an
    // optimistic local stamp outlive a successful server response.
    // Stripped before persisting to localStorage so refreshes don't
    // resurrect a stale optimistic flag.
    __optimistic?: boolean;
  }
  const sanitizeNumStr = (v: unknown): string => {
    if (typeof v !== "string" || v === "") return "";
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? v : "";
  };
  function readSavedViewsLS(): SavedView[] {
    const raw = readLS(SUB_SAVED_VIEWS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const seen = new Set<string>();
      const out: SavedView[] = [];
      for (const v of parsed) {
        if (!v || typeof v.name !== "string") continue;
        const name = v.name.trim();
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const sort: SubSort = (VALID_SORTS as string[]).includes(v.subSort)
          ? (v.subSort as SubSort)
          : null;
        out.push({
          name,
          subSort: sort,
          minMb: sanitizeNumStr(v.minMb),
          minRows: sanitizeNumStr(v.minRows),
          subUrlQuery: typeof v.subUrlQuery === "string" ? v.subUrlQuery : "",
          scope: v.scope === "org" ? "org" : "user",
          authorUserId:
            typeof v.authorUserId === "number" ? v.authorUserId : undefined,
          authorName: typeof v.authorName === "string" ? v.authorName : null,
          pinned: v.pinned === true,
          hidden: v.hidden === true,
          // Pass through the "how many admins have hidden this"
          // aggregate (Task #352). Defaults to undefined when absent
          // from a legacy LS payload — the per-row merge backfills
          // from the next server response, and the chip tooltip
          // treats undefined the same as 0 (no hint shown).
          hiddenByCount:
            typeof v.hiddenByCount === "number" && v.hiddenByCount >= 0
              ? v.hiddenByCount
              : undefined,
          // Pass through the per-chip notify-on-hide preference
          // (Task #404). Only meaningful for org-shared chips
          // authored by the caller; absent on every other row.
          notifyOnHide:
            typeof v.notifyOnHide === "boolean" ? v.notifyOnHide : undefined,
          // Pass through the caller's own hide rationale (Task #972)
          // so a refresh keeps the Manage views dialog's "Edit
          // reason" textarea pre-filled until the next saved-views
          // poll backfills from the server.
          hideReason:
            typeof v.hideReason === "string" && v.hideReason.length > 0
              ? v.hideReason
              : null,
          // Pass through the OCC watermark when present (Task #307).
          // Legacy LS payloads written before this task don't carry
          // one — that's fine, the upsert path treats undefined as
          // "no expectation" and falls back to last-write-wins.
          updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : undefined,
        });
      }
      return out;
    } catch { return []; }
  }

  // Per-row merge of a server-hydrated saved-views list with the
  // current in-memory list (Task #307). The server is the source of
  // truth, BUT we deliberately preserve any in-flight optimistic edit
  // whose mutation hasn't completed its round-trip yet — otherwise a
  // background polling refetch arriving at the wrong moment would
  // silently discard an admin's just-clicked Save.
  //
  // The merge keys off a client-only `__optimistic` flag set by the
  // commit/edit code paths and cleared by the mutation's onSuccess
  // handler. We DELIBERATELY do not compare client/server timestamps:
  // a client clock that runs fast would otherwise let an optimistic
  // local stamp outlive the authoritative server response indefinitely
  // and corrupt the OCC token sent on the next save.
  //
  // Decision rules (keyed by name + scope):
  //   - present on both: keep local iff `__optimistic`, else server.
  //   - server-only: take the server row (newly created elsewhere).
  //   - local-only: keep iff `__optimistic` (in-flight insert this
  //     tab hasn't flushed yet). Anything else is a stale LS entry
  //     that another device has authoritatively deleted.
  //
  // Result order: server's canonical ordering first, then any local-
  // only optimistic rows appended. The optimistic flag is intentionally
  // not stripped here — that happens in the mutation's onSuccess so
  // the merge is purely structural.
  const SAVED_VIEW_KEY_OF = (v: SavedView): string =>
    `${v.name}|${v.scope ?? "user"}`;
  // Short-lived tombstones for saved-view rows whose DELETE has been
  // dispatched (Task #335 / extended in Task #339). Without this, a
  // background polling refetch that was issued *just before* the admin
  // clicked Delete can complete a moment after — its payload still
  // carries the now-deleted row, and the per-row merge below would
  // happily re-add the chip until the next refetch corrected it.
  //
  // The original Task #335 fix added the key in `onMutate` and cleared
  // it in `onSettled`, but that left a small window between the DELETE
  // confirming and the post-invalidate refetch landing: a *different*
  // in-flight refetch (started before the delete but slower than the
  // delete itself) could complete inside that window and re-add the
  // chip until the post-invalidate refetch overwrote it.
  //
  // Task #339 closes the gap by holding the tombstone until a refetch
  // with the deleted row absent has actually been observed (or a short
  // safety-net timeout, whichever comes first), instead of releasing
  // it the moment the DELETE round-trip ends. The release plumbing
  // lives in the effect watching `savedViewsQuery.dataUpdatedAt` below.
  const pendingDeleteKeysRef = useRef<Set<string>>(new Set());
  // Per-key safety-net timer ids. Keyed identically to
  // `pendingDeleteKeysRef` so we can cancel an in-flight timer if the
  // refetch beats it, and so that re-issuing a delete for the same key
  // resets the budget instead of letting an old timer prematurely
  // release a fresh tombstone.
  const pendingDeleteTimersRef = useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());
  const PENDING_DELETE_TOMBSTONE_MAX_MS = 10_000;
  const addPendingDeleteTombstone = (key: string) => {
    pendingDeleteKeysRef.current.add(key);
    const prev = pendingDeleteTimersRef.current.get(key);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      pendingDeleteKeysRef.current.delete(key);
      pendingDeleteTimersRef.current.delete(key);
    }, PENDING_DELETE_TOMBSTONE_MAX_MS);
    pendingDeleteTimersRef.current.set(key, t);
  };
  const releasePendingDeleteTombstone = (key: string) => {
    pendingDeleteKeysRef.current.delete(key);
    const t = pendingDeleteTimersRef.current.get(key);
    if (t) {
      clearTimeout(t);
      pendingDeleteTimersRef.current.delete(key);
    }
  };
  // Cancel any outstanding safety-net timers if the page unmounts mid-
  // delete, otherwise they'd fire against a stale ref after the
  // component is gone.
  useEffect(() => {
    const timers = pendingDeleteTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);
  // (Task #326 dropped the previously-defined `stripOptimistic` helper
  // that used to live here — the centralized savedViews→LS write-
  // through effect now mirrors in-memory state including __optimistic
  // flags, so no caller needed it any more.)
  function mergeSavedViews(local: SavedView[], server: SavedView[]): SavedView[] {
    const tombstones = pendingDeleteKeysRef.current;
    const localByKey = new Map<string, SavedView>();
    for (const v of local) localByKey.set(SAVED_VIEW_KEY_OF(v), v);
    const out: SavedView[] = [];
    const seen = new Set<string>();
    for (const sv of server) {
      const k = SAVED_VIEW_KEY_OF(sv);
      seen.add(k);
      // Pending-delete tombstone (Task #335): a stale background
      // refetch that started before the DELETE was clicked may still
      // carry this row; honor the in-flight delete and drop it.
      if (tombstones.has(k)) continue;
      const lv = localByKey.get(k);
      if (lv?.__optimistic) {
        out.push(lv);
      } else {
        out.push(sv);
      }
    }
    for (const lv of local) {
      const k = SAVED_VIEW_KEY_OF(lv);
      if (seen.has(k)) continue;
      if (!lv.__optimistic) continue;
      // Same tombstone check on the local-only branch: a row whose
      // DELETE is in flight shouldn't be re-introduced from a stale
      // local entry either.
      if (tombstones.has(k)) continue;
      out.push(lv);
    }
    return out;
  }

  // The URL is the source of truth when any of our params are present
  // (so a pasted link reproduces the view exactly); localStorage is only
  // consulted when the URL is bare. `useSearch` keeps us subscribed so
  // back/forward navigation also re-syncs state below. A `view=<name>`
  // param is preferred over the raw filter params: it resolves against
  // the persisted saved-views list and applies that view's filters
  // verbatim. Unknown view names fall back to whatever raw params are
  // also present, then to "no URL state".
  const search = useSearch();
  function readUrlParams(
    qs: string,
    views: SavedView[],
  ): {
    subSort: SubSort;
    minMb: string;
    minRows: string;
    subUrlQuery: string;
    viewName: string | null;
  } | null {
    const p = new URLSearchParams(qs);
    const viewParam = p.get("view");
    if (viewParam) {
      const v = views.find((x) => x.name === viewParam);
      if (v) {
        return {
          subSort: v.subSort,
          minMb: v.minMb,
          minRows: v.minRows,
          subUrlQuery: v.subUrlQuery,
          viewName: v.name,
        };
      }
    }
    if (
      !p.has("subSort") && !p.has("minMb") && !p.has("minRows") && !p.has("url")
    ) return null;
    const rawSort = p.get("subSort");
    const sort: SubSort = (VALID_SORTS as string[]).includes(rawSort ?? "")
      ? (rawSort as SubSort)
      : null;
    const sanitizeNum = (v: string | null) => {
      if (v == null || v === "") return "";
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? v : "";
    };
    return {
      subSort: sort,
      minMb: sanitizeNum(p.get("minMb")),
      minRows: sanitizeNum(p.get("minRows")),
      subUrlQuery: p.get("url") ?? "",
      viewName: null,
    };
  }

  // The "Default view" baseline (Task #300). A single bundle of
  // (sort + thresholds + URL filter + page size) the admin chose as
  // their personal reset point. `null` = no default set yet (chip is
  // hidden). Page size is included alongside the filter combo because
  // admins frequently treat "show me 50 rows at a time" as part of
  // their default layout. Persisted per-user on the server (Task #306)
  // and write-through-cached to localStorage so first paint has no
  // flicker and the page stays usable when the API is unreachable.
  interface DefaultView {
    subSort: SubSort;
    minMb: string;
    minRows: string;
    subUrlQuery: string;
    pageSize: number;
  }
  // Shared sanitiser for a DefaultView coming from anywhere — local
  // storage, the server payload, or a migration response. Keeps the
  // shape strictly constrained (sort allow-list, numeric strings, page
  // size in the dropdown's options) so a stale/corrupt payload can't
  // corrupt the toolbar state.
  function normalizeDefaultViewClient(v: unknown): DefaultView | null {
    if (!v || typeof v !== "object") return null;
    const r = v as Record<string, unknown>;
    const sort: SubSort = (VALID_SORTS as string[]).includes(r.subSort as string)
      ? (r.subSort as SubSort)
      : null;
    const ps = Number(r.pageSize);
    const pageSize = (SUB_PAGE_SIZE_OPTIONS as readonly number[]).includes(ps)
      ? ps
      : DEFAULT_SUB_PAGE_SIZE;
    return {
      subSort: sort,
      minMb: sanitizeNumStr(r.minMb),
      minRows: sanitizeNumStr(r.minRows),
      subUrlQuery: typeof r.subUrlQuery === "string" ? r.subUrlQuery : "",
      pageSize,
    };
  }
  // Server response shape for the default-view endpoints (Task #310).
  // Kept as a top-level type so the query/mutation callers, the
  // migration effect, and the chip tooltip all share one source of
  // truth for the metadata fields.
  interface DefaultViewResponse {
    view: DefaultView | null;
    updatedAt: string | null;
    deviceLabel: string | null;
  }
  // Task #328 — server-side history of overwrites + clears so the
  // Manage views dialog can show "you used to have THIS as your
  // default" with a one-click restore. Each row is the PREVIOUS
  // baseline (snapshotted at the moment of the overwrite/clear), so
  // `setAt` is when the admin originally made that the active default
  // — not when it was archived.
  interface DefaultViewHistoryEntry {
    id: number;
    view: DefaultView;
    deviceLabel: string | null;
    setAt: string | null;
  }
  interface DefaultViewHistoryResponse {
    rows: DefaultViewHistoryEntry[];
    // Task #421 — the GET caps `rows` at the dialog-friendly window
    // (limit=5), but the underlying table can hold up to 10 rows or
    // anything newer than 30 days. `total` is the unfiltered count so
    // the dialog can surface a "+N more" hint and the "Clear history"
    // confirm can spell out the real blast radius. Older API
    // responses (pre-#421) won't have this field, so callers fall
    // back to `rows.length` when it's missing.
    total?: number;
  }
  function readDefaultViewLS(): DefaultView | null {
    const raw = readLS(SUB_DEFAULT_VIEW_KEY);
    if (!raw) return null;
    try {
      return normalizeDefaultViewClient(JSON.parse(raw));
    } catch { return null; }
  }
  // Saved-views state. Now persisted server-side per-user (Task #294)
  // so an admin who triages on a laptop one day and a tablet the next
  // sees the same chips on both. The localStorage list is still read
  // synchronously at mount as a fast-path cache so the initial paint
  // (and the very first `?view=<name>` URL resolution) doesn't block
  // on the network round-trip; it gets reconciled with the server's
  // list once the query resolves below. localStorage is also kept
  // up-to-date as a write-through cache for the same reason.
  const [savedViews, setSavedViews] = useState<SavedView[]>(() => readSavedViewsLS());
  // Track whether we've already migrated the device-local views up to
  // the server for this admin. Without this we'd re-POST the same
  // list on every page load, which is harmless but noisy in the
  // server logs and wasteful. Scoped per user_id so a different admin
  // signing in on the same browser still gets to migrate their own.
  const SUB_SAVED_VIEWS_MIGRATED_KEY = "hims.webhookSubs.savedViews.migrated";
  // Per-user count of failed migration attempts so we can back off
  // instead of retrying forever on every page load when the POST
  // keeps failing (network blip, server 5xx, misbehaving view).
  // Shape: { [userId]: number }. Cleared on success or on a manual
  // retry from the failure toast.
  const SUB_SAVED_VIEWS_MIGRATION_ATTEMPTS_KEY =
    "hims.webhookSubs.savedViews.migrationAttempts";
  // Set once we've shown the give-up toast for a user so we don't
  // re-nag them on every subsequent page load. Cleared whenever the
  // user clicks "Retry" (or a successful migration completes). Shape:
  // { [userId]: true }.
  const SUB_SAVED_VIEWS_MIGRATION_NOTIFIED_KEY =
    "hims.webhookSubs.savedViews.migrationNotified";
  const SAVED_VIEWS_MIGRATION_MAX_ATTEMPTS = 3;
  const userIdForMigration = user?.id ?? null;
  // Bumped by the "Retry" action on the failure toast to force the
  // migration effect below to re-run with a freshly-zeroed attempt
  // count.
  const [migrationRetryNonce, setMigrationRetryNonce] = useState(0);
  // Guard so the give-up toast only appears once per page load even if
  // the effect re-runs (e.g. after a query refetch).
  const migrationFailureToastShown = useRef(false);
  const savedViewsQuery = useQuery<{ rows: SavedView[] }>({
    queryKey: ["public-api-webhooks-saved-views", userIdForMigration],
    queryFn: () =>
      jsonFetch<{ rows: SavedView[] }>("/public-api/webhooks/saved-views"),
    // The chips are tiny per-user metadata; no need to refetch on focus.
    staleTime: 60_000,
  });
  // Reconcile server list -> local state, and run the one-shot
  // migration of device-local views the first time this admin loads
  // the page after the server-side store rolled out.
  //
  // Ordering matters here: we read the legacy localStorage snapshot
  // BEFORE writing the server's list back into the same key. Otherwise
  // the write-through cache update would clobber the snapshot of
  // device-local-only views we're about to migrate, and `toMigrate`
  // below would always be empty.
  //
  // Reconcile strategy (Task #307): instead of blanket-overwriting the
  // local list with the server's, we *merge* per-row by comparing
  // `updatedAt`. A local row whose `updatedAt` is strictly newer than
  // the server's counterpart is preserved (it's an in-flight optimistic
  // edit whose mutation round-trip hasn't completed yet — clobbering
  // it would silently lose the admin's edit). A local row that has no
  // server counterpart but was just created locally (carries an
  // `updatedAt`) is preserved for the same reason. Rows present only
  // on the server are added; rows present only locally without an
  // `updatedAt` are dropped (a stale LS entry the server has since
  // deleted on another device).
  useEffect(() => {
    const data = savedViewsQuery.data?.rows;
    if (!data) return;
    // Capture the legacy localStorage snapshot first — see comment above.
    const legacyLocal = readSavedViewsLS();
    setSavedViews((prev) => mergeSavedViews(prev, data));
    // The savedViews → LS write-through is now centralised in a single
    // effect that mirrors the in-memory (merged) state, so we no longer
    // explicitly write the server list here. That's deliberate: writing
    // the server list verbatim here used to silently overwrite any
    // optimistic local entry whose retry hadn't landed yet — exactly
    // the cross-device sync gap Task #326 is meant to plug.
    if (userIdForMigration == null) return;
    const migratedRaw = readLS(SUB_SAVED_VIEWS_MIGRATED_KEY);
    let migratedSet: Set<string>;
    try {
      const parsed = migratedRaw ? JSON.parse(migratedRaw) : [];
      migratedSet = new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    } catch { migratedSet = new Set(); }
    if (migratedSet.has(String(userIdForMigration))) return;
    // First load for this admin — push any localStorage-only views up.
    // Server-side names that already exist take precedence (we filter
    // those out so the migration never overwrites a chip the admin
    // already has on the server from another device).
    const serverNames = new Set(data.map((v) => v.name));
    const toMigrate = legacyLocal.filter((v) => !serverNames.has(v.name));
    // Read/write the per-user attempt counter. Bounded to a small
    // ceiling so a permanently-failing migration (e.g. a malformed
    // local view the server rejects) doesn't hammer the API on every
    // page load forever.
    const readAttempts = (): number => {
      const raw = readLS(SUB_SAVED_VIEWS_MIGRATION_ATTEMPTS_KEY);
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        const n = Number(
          parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)[String(userIdForMigration)]
            : 0,
        );
        return Number.isFinite(n) && n >= 0 ? n : 0;
      } catch { return 0; }
    };
    const writeAttempts = (n: number) => {
      const raw = readLS(SUB_SAVED_VIEWS_MIGRATION_ATTEMPTS_KEY);
      let obj: Record<string, number> = {};
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        if (parsed && typeof parsed === "object") {
          obj = parsed as Record<string, number>;
        }
      } catch { /* corrupt — start fresh */ }
      if (n <= 0) delete obj[String(userIdForMigration)];
      else obj[String(userIdForMigration)] = n;
      writeLS(
        SUB_SAVED_VIEWS_MIGRATION_ATTEMPTS_KEY,
        Object.keys(obj).length === 0 ? null : JSON.stringify(obj),
      );
    };
    const readNotified = (): boolean => {
      const raw = readLS(SUB_SAVED_VIEWS_MIGRATION_NOTIFIED_KEY);
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        return Boolean(
          parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)[String(userIdForMigration)]
            : false,
        );
      } catch { return false; }
    };
    const writeNotified = (notified: boolean) => {
      const raw = readLS(SUB_SAVED_VIEWS_MIGRATION_NOTIFIED_KEY);
      let obj: Record<string, boolean> = {};
      try {
        const parsed = raw ? JSON.parse(raw) : {};
        if (parsed && typeof parsed === "object") {
          obj = parsed as Record<string, boolean>;
        }
      } catch { /* corrupt — start fresh */ }
      if (!notified) delete obj[String(userIdForMigration)];
      else obj[String(userIdForMigration)] = true;
      writeLS(
        SUB_SAVED_VIEWS_MIGRATION_NOTIFIED_KEY,
        Object.keys(obj).length === 0 ? null : JSON.stringify(obj),
      );
    };
    const finish = () => {
      migratedSet.add(String(userIdForMigration));
      writeLS(SUB_SAVED_VIEWS_MIGRATED_KEY, JSON.stringify([...migratedSet]));
      writeAttempts(0);
      writeNotified(false);
    };
    const showGiveUpToast = () => {
      if (migrationFailureToastShown.current) return;
      migrationFailureToastShown.current = true;
      writeNotified(true);
      toast({
        title: "Couldn't sync your saved views",
        description:
          `We tried ${SAVED_VIEWS_MIGRATION_MAX_ATTEMPTS} times to copy your device-local saved views to your account and gave up. Your local views are still safe on this device.`,
        variant: "destructive",
        action: (
          <ToastAction
            altText="Retry sync"
            onClick={() => {
              writeAttempts(0);
              writeNotified(false);
              migrationFailureToastShown.current = false;
              setMigrationRetryNonce((n) => n + 1);
            }}
          >
            Retry
          </ToastAction>
        ),
      });
    };
    if (toMigrate.length === 0) { finish(); return; }
    const prevAttempts = readAttempts();
    if (prevAttempts >= SAVED_VIEWS_MIGRATION_MAX_ATTEMPTS) {
      // Already exhausted our budget on previous loads — back off
      // instead of hammering the API. Only nag the admin once: if
      // they've already seen (and dismissed) the give-up toast, stay
      // quiet until they explicitly clear local saved views or hit
      // Retry from the toast (which clears the notified flag).
      if (!readNotified()) showGiveUpToast();
      return;
    }
    void authFetch(`${API}/public-api/webhooks/saved-views`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ views: toMigrate }),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`migrate_failed_${r.status}`);
        const body = (await r.json()) as { rows: SavedView[] };
        setSavedViews(body.rows);
        // savedViews → LS persistence is now handled by a centralised
        // write-through effect, so we don't write here directly.
        qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
        finish();
        toast({
          title: "Saved views synced",
          description:
            toMigrate.length === 1
              ? `Moved 1 device-local view to your account.`
              : `Moved ${toMigrate.length} device-local views to your account.`,
        });
      })
      .catch(() => {
        // Record the failure so we eventually back off. The localStorage
        // list itself is left in place so a future successful retry can
        // still pick the views up.
        const next = prevAttempts + 1;
        writeAttempts(next);
        if (next >= SAVED_VIEWS_MIGRATION_MAX_ATTEMPTS) {
          showGiveUpToast();
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedViewsQuery.data, userIdForMigration, migrationRetryNonce]);

  // ── Shared-view change notifications (Task #311) ──────────────────────
  // When another admin edits or deletes a shared view, the server logs
  // an event so the rest of the org sees an in-app toast on their next
  // poll/visit instead of the change appearing silently next reload.
  //
  // Cursor design: we key off the SERIAL event id (monotonic, snapshot-
  // consistent) rather than wall-clock timestamps. The cursor is stored
  // per-user in localStorage so a given admin won't re-toast the same
  // change on every reload. On first load (no cursor stored) we send 0
  // — the server returns its most-recent capped batch so admins who
  // were offline when a teammate edited a shared view still see the
  // change on their next page load (which is exactly the task spec).
  // Snapshot of the four shared-view filter fields captured server-
  // side at the moment of the event (Task #359). Used by the audit
  // panel to render a compact "what changed" summary per row AND to
  // restore THAT row's exact filters when the admin clicks Apply on
  // an older event (instead of always landing on the live chip's
  // current state, which made earlier rows feel redundant when the
  // same view was edited multiple times in a row). `null` on legacy
  // rows that pre-date the snapshot column — the UI degrades to the
  // pre-#359 behaviour (Apply uses the live chip; no summary line).
  //
  // The realtime pipeline (events query + SSE connection + per-admin
  // since-cursor + presence query + presence clock-tick) is owned by
  // two focused hooks under ./webhook-subscriptions/. Splitting them
  // out keeps the unrelated re-renders on this giant page from
  // perturbing those hooks' effects (the root cause of Task #350's
  // infinite-loop trap) and lets future SSE/saved-view features land
  // their own useEffects without piggybacking on existing ones.
  const sseConnectedRef = useRef(false);
  const {
    sharedViewPresence,
    setSharedViewPresence,
    presenceClockTick,
    formatEditingFor,
    isEditorIdle,
  } = useSavedViewPresence({
    userIdForMigration,
    sseConnectedRef,
    jsonFetch,
  });
  const {
    sharedSseConnected,
    sharedViewEventsQuery,
    sharedViewSinceRef,
    sharedEventToastIds,
    readSharedSince,
    writeSharedSince,
  } = useSavedViewEvents({
    userIdForMigration,
    accessToken,
    apiBase: API,
    jsonFetch,
    setSharedViewPresence,
    // The hook stashes this callback in an internal ref, so we can
    // pass a thin shim here that forwards to a parent-owned ref. This
    // lets the hook's effect run with a fully exhaustive dep list
    // (no eslint-disable) while the actual handler body — which
    // closes over saveViewOpen / saveViewName / savedViews / etc.
    // declared later in this component — is assigned during render
    // below and always sees the freshest closure values.
    onEventsBatch: (events) =>
      sharedViewEventsBatchHandlerRef.current(events),
  });
  const sharedViewEventsBatchHandlerRef = useRef<
    (events: SharedViewEventDTO[]) => void
  >(() => {});
  // Mirror the events hook's connected flag into the ref the presence
  // hook reads from inside its query refetchInterval callback. This
  // happens during render which is fine — the ref is only read when
  // the next interval fires, after commit.
  sseConnectedRef.current = sharedSseConnected;
  // Used by `presenceClockTick`-aware nodes — referencing it here keeps
  // the symbol live for the JSX below while the actual interval lives
  // inside the hook.
  void presenceClockTick;
  // Bind the freshest event-batch handler closure to the ref the
  // useSavedViewEvents hook reads (see onEventsBatch shim above). The
  // assignment runs each render so the closure captures live values
  // of saveViewOpen / saveViewName / savedViews / etc. without
  // forcing the hook's effect to retrigger.
  sharedViewEventsBatchHandlerRef.current = (events) => {
    if (saveViewOpen && saveViewShared && isOrgAdmin) {
      const trimmedDialogName = saveViewName.trim();
      if (trimmedDialogName) {
        let stalest: { actorName: string | null; eventId: number } | null = null;
        for (const ev of events) {
          if (ev.action !== "updated") continue;
          if (ev.viewName !== trimmedDialogName) continue;
          if (ev.id <= dialogOpenedSinceRef.current) continue;
          if (!stalest || ev.id > stalest.eventId) {
            stalest = { actorName: ev.actorName, eventId: ev.id };
          }
        }
        if (stalest) {
          const captured = stalest;
          setStaleSavePeer((prev) =>
            prev && prev.eventId >= captured.eventId ? prev : captured,
          );
        }
      }
    }
    for (const ev of events) {
      if (sharedEventToastIds.current.has(ev.id)) continue;
      sharedEventToastIds.current.add(ev.id);
      const who = ev.actorName?.trim() || "Another admin";
      if (ev.action === "hidden_by") {
        toast({
          title: "Heads-up: shared view hidden",
          description: `${who} hid your shared view "${ev.viewName}" from their chip row.`,
        });
        continue;
      }
      const newSnapshot = ev.snapshot ?? null;
      const localChip =
        ev.action === "updated"
          ? savedViews.find(
              (v) => v.name === ev.viewName && (v.scope ?? "user") === "org",
            )
          : undefined;
      const localSnapshot: SharedViewEventSnapshotDTO | null = localChip
        ? {
            subSort: localChip.subSort,
            minMb: localChip.minMb,
            minRows: localChip.minRows,
            subUrlQuery: localChip.subUrlQuery,
          }
        : null;
      const changedFields =
        newSnapshot && localSnapshot
          ? diffSnapshotFields(newSnapshot, localSnapshot)
          : [];
      const baseLine =
        ev.action === "deleted"
          ? `${who} removed the shared view "${ev.viewName}".`
          : `${who} updated the shared view "${ev.viewName}". Click "Apply" to load the latest filters.`;
      const description =
        ev.action === "updated" && newSnapshot ? (
          <div className="space-y-1">
            <div>{baseLine}</div>
            <div
              className="text-xs"
              data-testid={`text-shared-view-toast-summary-${ev.id}`}
            >
              New filters: {formatSnapshotSummary(newSnapshot)}
            </div>
            {changedFields.length > 0 && (
              <div
                className="text-xs text-amber-600 dark:text-amber-400"
                data-testid={`text-shared-view-toast-diff-${ev.id}`}
              >
                (changed: {changedFields.join(", ")})
              </div>
            )}
          </div>
        ) : (
          baseLine
        );
      toast({
        title:
          ev.action === "deleted"
            ? `Shared view removed`
            : `Shared view updated`,
        description,
        action:
          ev.action === "updated" ? (
            <ToastAction
              altText={`Apply ${ev.viewName}`}
              onClick={() => {
                qc
                  .invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] })
                  .finally(() => {
                    const fresh = (
                      qc.getQueryData<{ rows: SavedView[] }>([
                        "public-api-webhooks-saved-views",
                        userIdForMigration,
                      ])?.rows ?? savedViews
                    ).find(
                      (v) => v.name === ev.viewName && (v.scope ?? "user") === "org",
                    );
                    if (fresh) applySavedView(fresh);
                  });
              }}
            >
              Apply
            </ToastAction>
          ) : undefined,
      });
    }
  };

  // ── Shared-view editor presence (Task #324) ───────────────────────────
  //
  // Lightweight "Bailey is currently editing this shared view…" hint
  // that prevents two admins from silently overwriting each other when
  // they hit Save at almost the same instant. The presence state +
  // poll + the coarse "now" clock-tick that drives the elapsed-time
  // copy live in `useSavedViewPresence`; the SSE push channel that
  // streams updates lives in `useSavedViewEvents`. Both are wired up
  // earlier in this component.

  // ── Active-subscriptions realtime change feed (Task #323) ─────────────
  //
  // Push channel for create/disable on the subscriptions table — same
  // SSE pattern as the shared-views events stream above. When another
  // admin in the org creates or removes a partner subscription the
  // server pushes a `webhook_subscription_changed` frame on the open
  // EventSource and we:
  //   1. Refetch the Active subscriptions list immediately so the row
  //      appears/disappears within a second of the peer's click,
  //   2. Surface a toast naming the actor + URL so admins know what
  //      changed (and why it just appeared/vanished from the table),
  //   3. Briefly mark the row id in `recentlyChangedSubs` so the table
  //      can apply a transient highlight class — admins triaging a busy
  //      list can see at a glance which row is the new arrival.
  //
  // Skip-self filtering happens server-side (see the SSE handler in
  // routes/public-api.ts) so the deleter doesn't toast their own click;
  // we don't repeat that filter here. Toast IDs are de-duped by
  // (action + subscriptionId + actorUserId) — a duplicate frame from a
  // brief reconnect race shouldn't double-toast.
  // "updated" was added in Task #374 — peer admins now also see edits
  // to a subscription's URL / event types / active flag, not just
  // creates and deletes. The same SSE channel carries the new event
  // type; the row highlight + toast fork on the action below.
  type SubscriptionChangeAction = "created" | "updated" | "deleted" | "purged";
  const [recentlyChangedSubs, setRecentlyChangedSubs] = useState<
    Map<number, SubscriptionChangeAction>
  >(() => new Map());
  const subsToastSeenRef = useRef<Set<string>>(new Set());
  // Reset the seen-toast dedupe and any in-flight highlight when the
  // active admin changes (shared browser / user switch) so the next
  // admin's first peer change still toasts.
  useEffect(() => {
    subsToastSeenRef.current = new Set();
    setRecentlyChangedSubs(new Map());
  }, [userIdForMigration]);
  useEffect(() => {
    if (userIdForMigration == null) return;
    if (!accessToken) return;
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let retries = 0;
    let cancelled = false;
    // Tracks whether the stream is currently live (the server has
    // emitted `ready`). Mirrors the saved-views stream's local flag
    // (lines ~1830-1834) — the opportunistic-reconnect handlers below
    // need the freshest value within the same effect closure, which
    // a React state read from inside a stale callback wouldn't give
    // us.
    let isConnected = false;
    const SSE_RETRY_BASE_MS = 5_000;
    const SSE_RETRY_MAX_MS = 60_000;

    const connect = () => {
      if (cancelled) return;
      try {
        const url = `${API}/public-api/webhooks/subscriptions/stream?token=${encodeURIComponent(
          accessToken,
        )}`;
        es = new EventSource(url);
      } catch {
        return;
      }
      es.addEventListener("ready", () => {
        retries = 0;
        isConnected = true;
      });
      es.addEventListener("webhook_subscription_changed", (msg: MessageEvent) => {
        let data: {
          subscriptionId?: number;
          branchId?: number | null;
          url?: string;
          action?: string;
          actorUserId?: number | null;
          actorName?: string | null;
        } = {};
        try {
          data = JSON.parse(msg.data) as typeof data;
        } catch {
          // Refetch even on malformed payloads — the server-side state
          // changed regardless, and the rest of the UI ignores the
          // missing fields safely.
          qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
          return;
        }
        const subscriptionId = Number(data.subscriptionId ?? 0) || 0;
        const action: SubscriptionChangeAction =
          data.action === "deleted"
            ? "deleted"
            : data.action === "purged"
            ? "purged"
            : data.action === "updated"
            ? "updated"
            : "created";
        const dedupeKey = `${action}:${subscriptionId}:${
          data.actorUserId ?? "anon"
        }`;
        // Refetch the page-scoped subs query so the table updates
        // even when the toast itself is suppressed by dedupe.
        qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
        // Refresh the open History dialog inline so a peer's edit
        // shows up without requiring close/reopen.
        if (action === "updated" && subscriptionId > 0) {
          qc.invalidateQueries({
            queryKey: ["public-api-webhook-subscription-audit", subscriptionId],
          });
        }
        if (subsToastSeenRef.current.has(dedupeKey)) return;
        subsToastSeenRef.current.add(dedupeKey);
        const who = (data.actorName ?? "").trim() || "Another admin";
        const url = (data.url ?? "").trim();
        const urlSnippet = url.length > 80 ? url.slice(0, 77) + "…" : url;
        toast({
          title:
            action === "deleted"
              ? "Subscription removed"
              : action === "purged"
              ? "Subscription permanently removed"
              : action === "updated"
              ? "Subscription updated"
              : "New subscription added",
          description:
            action === "deleted"
              ? `${who} disabled the subscription${urlSnippet ? ` for ${urlSnippet}` : ""}.`
              : action === "purged"
              ? `${who} permanently deleted the subscription${urlSnippet ? ` for ${urlSnippet}` : ""} and its delivery history.`
              : action === "updated"
              ? `${who} edited the subscription${urlSnippet ? ` for ${urlSnippet}` : ""}.`
              : `${who} added a new subscription${urlSnippet ? ` for ${urlSnippet}` : ""}.`,
        });
        if (subscriptionId > 0) {
          setRecentlyChangedSubs((prev) => {
            const next = new Map(prev);
            next.set(subscriptionId, action);
            return next;
          });
          // Drop the highlight after a few seconds so a long-lived tab
          // doesn't accumulate stale row tints.
          window.setTimeout(() => {
            setRecentlyChangedSubs((prev) => {
              if (!prev.has(subscriptionId)) return prev;
              const next = new Map(prev);
              next.delete(subscriptionId);
              return next;
            });
          }, 6_000);
        }
      });
      es.onerror = () => {
        es?.close();
        es = null;
        isConnected = false;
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
    // before they see peers' subscription edits — exactly the UX the
    // saved-views stream's matching opportunistic listeners (lines
    // ~1922-1956) were added to fix. Same gating + teardown shape so
    // the two streams behave identically under recovery and a future
    // refactor can safely factor this out into a shared helper.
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
    connect();
    return () => {
      cancelled = true;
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
  }, [userIdForMigration, accessToken, qc, toast]);

  // Heartbeat (declared further down once the Save dialog state exists
  // — `presencePingTarget` is computed there because it depends on the
  // dialog's open + name + scope inputs declared after this block).

  // Helper: list of OTHER editors for a given shared view (excluding
  // the calling admin themselves so an admin doesn't see their own
  // dialog reflected back as a presence hint). Returned in the order
  // the server reports — UI components don't need to re-sort.
  const otherEditorsFor = (viewName: string): SharedViewPresenceEditor[] => {
    const editors = sharedViewPresence.get(viewName);
    if (!editors || editors.length === 0) return [];
    if (user?.id == null) return editors;
    return editors.filter((e) => e.userId !== user.id);
  };
  // Task #349: derive scannable initials for the chip-row presence
  // bubbles. Mirrors the dialog banner's "Another admin" fallback so a
  // missing actorName still renders a stable, readable chip ("?").
  const editorInitials = (name: string | null): string => {
    const trimmed = (name ?? "").trim();
    if (!trimmed) return "?";
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) {
      return parts[0].slice(0, 2).toUpperCase();
    }
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  // ── Shared-view audit history panel (Task #315) ───────────────────────
  // Same `/saved-views/events` endpoint as the toast pipeline, but we
  // pass `includeSelf=1` so admins see their own audit trail (the
  // toast use case excludes self to avoid notifying admins about their
  // own clicks; the history use case is the opposite — they want a
  // recoverable record of "every shared-view change in this org").
  // First page = the most recent HISTORY_PAGE_SIZE events; subsequent
  // pages walk backwards via the `beforeId` cursor returned in
  // `oldestId`. Older pages are held in component state (rather than
  // mutated into the react-query cache) so the first page can refetch
  // freely on SSE/window-focus without us having to merge head + tail
  // ourselves on every refetch — the merge happens in a memo.
  const HISTORY_PAGE_SIZE = 50;
  interface HistoryEventDTO extends SharedViewEventDTO {}
  // Task #358 — admin-scoped filter state for the audit panel.
  // Persisted to localStorage so a refresh of the page survives the
  // admin's filter selection (the task spec calls for "filters …
  // survive a refresh"). Each admin's filters are namespaced under
  // their user id so a shared browser doesn't leak filter state
  // across logins. The filters compose with the `Load older` cursor:
  // changing a filter clears the older-pages buffer so paging picks
  // back up from the freshest server slice for the new filter set,
  // rather than mixing pre-filter rows into a post-filter list.
  type HistoryActionFilter = "all" | "updated" | "deleted";
  interface HistoryFilters {
    actorUserId: number | null;
    viewName: string;
    action: HistoryActionFilter;
    // YYYY-MM-DD or "" — same shape <input type="date"> round-trips.
    fromDate: string;
    toDate: string;
  }
  const HISTORY_FILTERS_LS_KEY = "hims.webhookSubs.sharedViewHistory.filters";
  // Per-user sentinel marking that this device has finished the
  // one-shot Task-#358 → Task-#417 LS-to-server migration for the
  // logged-in admin. Once set, the hydration effect below treats a
  // blank server response as "actually blank" instead of "needs
  // migration from LS" — without this, an admin who CLEARS filters
  // on device A would see the cleared values resurrected on device
  // B, because device B's LS still holds the pre-clear snapshot
  // from its last successful hydration. Mirrors the same pattern
  // SUB_SAVED_VIEWS_MIGRATED_KEY and SUB_DEFAULT_VIEW_MIGRATED_KEY
  // use for the saved-views and default-view chips.
  const HISTORY_FILTERS_MIGRATED_KEY =
    "hims.webhookSubs.sharedViewHistory.migrated";
  const readHistoryFiltersMigrated = (): boolean => {
    if (userIdForMigration == null) return false;
    const raw = readLS(HISTORY_FILTERS_MIGRATED_KEY);
    if (!raw) return false;
    try {
      const parsed = JSON.parse(raw);
      const set = new Set(Array.isArray(parsed) ? parsed.map(String) : []);
      return set.has(String(userIdForMigration));
    } catch { return false; }
  };
  const markHistoryFiltersMigrated = () => {
    if (userIdForMigration == null) return;
    const raw = readLS(HISTORY_FILTERS_MIGRATED_KEY);
    let set: Set<string>;
    try {
      const parsed = raw ? JSON.parse(raw) : [];
      set = new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    } catch { set = new Set(); }
    if (set.has(String(userIdForMigration))) return;
    set.add(String(userIdForMigration));
    writeLS(HISTORY_FILTERS_MIGRATED_KEY, JSON.stringify([...set]));
  };
  const BLANK_HISTORY_FILTERS: HistoryFilters = {
    actorUserId: null, viewName: "", action: "all",
    fromDate: "", toDate: "",
  };
  const isBlankHistoryFilters = (f: HistoryFilters): boolean =>
    f.actorUserId === null && f.viewName === "" && f.action === "all"
      && f.fromDate === "" && f.toDate === "";
  const HISTORY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const readHistoryDateInput = (v: unknown): string =>
    typeof v === "string" && HISTORY_DATE_RE.test(v) ? v : "";
  const readHistoryFilters = (): HistoryFilters => {
    if (userIdForMigration == null) return { ...BLANK_HISTORY_FILTERS };
    const raw = readLS(HISTORY_FILTERS_LS_KEY);
    if (!raw) return { ...BLANK_HISTORY_FILTERS };
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return { ...BLANK_HISTORY_FILTERS };
      const slot = (parsed as Record<string, unknown>)[String(userIdForMigration)];
      if (!slot || typeof slot !== "object") return { ...BLANK_HISTORY_FILTERS };
      const s = slot as Record<string, unknown>;
      const actorRaw = Number(s.actorUserId);
      const actorUserId = Number.isFinite(actorRaw) && actorRaw > 0
        ? Math.floor(actorRaw)
        : null;
      const viewName = typeof s.viewName === "string" ? s.viewName.slice(0, 200) : "";
      const action: HistoryActionFilter =
        s.action === "updated" || s.action === "deleted" ? s.action : "all";
      const fromDate = readHistoryDateInput(s.fromDate);
      const toDate = readHistoryDateInput(s.toDate);
      return { actorUserId, viewName, action, fromDate, toDate };
    } catch { return { ...BLANK_HISTORY_FILTERS }; }
  };
  const writeHistoryFilters = (next: HistoryFilters) => {
    if (userIdForMigration == null) return;
    const raw = readLS(HISTORY_FILTERS_LS_KEY);
    let obj: Record<string, HistoryFilters> = {};
    try {
      const parsed = raw ? JSON.parse(raw) : {};
      if (parsed && typeof parsed === "object") obj = parsed as Record<string, HistoryFilters>;
    } catch { /* corrupt — start fresh */ }
    obj[String(userIdForMigration)] = next;
    writeLS(HISTORY_FILTERS_LS_KEY, JSON.stringify(obj));
  };
  const [historyFilters, setHistoryFiltersState] = useState<HistoryFilters>(
    () => ({ ...BLANK_HISTORY_FILTERS }),
  );
  // Task #486 — opaque per-tab tag attached to every PUT/DELETE we
  // send for this admin's audit-history filter bundle. The server
  // round-trips it on the SSE echo so this tab can drop the push of
  // its own change rather than re-applying server state on top of
  // an in-progress local edit. Generated once per mount so a single
  // tab keeps the same id across many filter tweaks; sibling tabs
  // get their own id and therefore do see each other's pushes.
  const auditFiltersClientIdRef = useRef<string>("");
  if (!auditFiltersClientIdRef.current) {
    auditFiltersClientIdRef.current =
      typeof crypto !== "undefined"
        && typeof (crypto as Crypto).randomUUID === "function"
          ? (crypto as Crypto).randomUUID()
          : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
  // Ref to the view-name <Input> so the SSE handler can detect that
  // the admin is mid-typing in that field and skip overwriting just
  // that slot. Discrete picks (editor dropdown, action toggle) still
  // apply unconditionally — they're not "in the middle of a stroke"
  // shapes the way a free-text input is.
  const historyViewNameInputRef = useRef<HTMLInputElement | null>(null);
  // Task #417 — promote the audit-panel filter set from device-local
  // localStorage to per-user server storage so an admin who narrows
  // to "deletes by Priya" on their laptop sees the same filter set
  // when they reopen the page on a tablet. localStorage is kept as a
  // same-device fallback so first paint stays instant and the panel
  // remains usable when the API is unreachable.
  //
  // `auditFiltersHydrated` flips true exactly once after we've
  // reconciled with the server (or fallen back to LS on error). All
  // pushes to the server are gated on it so the hydration-time state
  // change doesn't immediately echo back as a redundant PUT.
  const auditHistoryFiltersQuery = useQuery<{ filters: HistoryFilters }>({
    queryKey: ["public-api-webhooks-audit-history-filters", userIdForMigration],
    queryFn: () =>
      jsonFetch<{ filters: HistoryFilters }>(
        "/public-api/webhooks/audit-history/filters",
      ),
    enabled: userIdForMigration != null,
    // Tiny per-user metadata, same shape as the saved-views /
    // default-view queries — no need to refetch on focus.
    staleTime: 60_000,
  });
  const [auditFiltersHydrated, setAuditFiltersHydrated] = useState(false);
  // `auditFiltersSkipNextPut` short-circuits the debounced PUT effect
  // for changes that already pushed their truth to the server through
  // a different verb (currently only the explicit Clear-filters path,
  // which fires DELETE). Without this, a Clear immediately followed
  // by a debounced PUT(blank) would re-create a blank row in the
  // server table that the DELETE was supposed to remove. Refs (not
  // state) on purpose: we never want a re-render from flipping the
  // flag, only the next run of the push effect to consume it.
  const auditFiltersSkipNextPut = useRef(false);
  // Reset the hydration gate AND the in-memory filter state whenever
  // the active admin changes (a user switch on a shared browser).
  // Without resetting the state too, the previous admin's filters
  // would briefly stay on screen — and worse, the debounced PUT
  // effect would then attribute them to the new admin's account,
  // breaking the per-user isolation the task spec requires. The
  // `readHistoryFilters` call seeds the new admin's LS snapshot (or
  // blank) for an instant first paint while the server query
  // resolves; the push effect skips this initial seed because the
  // hydration gate is now false.
  useEffect(() => {
    auditFiltersSkipNextPut.current = false;
    setAuditFiltersHydrated(false);
    setHistoryFiltersState(readHistoryFilters());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userIdForMigration]);
  // Hydration: server wins when reachable. If the server has a blank
  // bundle but LS has values (this admin was last on the LS-only
  // path from Task #358), push LS up so the next device sees the
  // same filters too. If the GET errored entirely, fall back to LS
  // so the panel still respects the admin's last-known choices on
  // this device.
  const migrateAuditFiltersFromLs = async (next: HistoryFilters) => {
    try {
      await jsonFetch<{ filters: HistoryFilters }>(
        "/public-api/webhooks/audit-history/filters",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...next,
            // Tag the migration PUT with our tab id (Task #486) so the
            // SSE echo of this LS-promotion doesn't bounce back into
            // our own apply path on first paint.
            clientId: auditFiltersClientIdRef.current,
          }),
        },
      );
      // Migration succeeded — record it so a future cross-device
      // CLEAR can't be misread as "needs migration from LS" on the
      // next mount.
      markHistoryFiltersMigrated();
    } catch {
      // Best-effort; the LS values stay in place and the next change
      // will retry the upsert. We deliberately do NOT mark the
      // sentinel here — a network hiccup shouldn't suppress the
      // retry on the next reload.
    }
  };
  useEffect(() => {
    if (userIdForMigration == null || auditFiltersHydrated) return;
    if (auditHistoryFiltersQuery.isLoading) return;
    const ls = readHistoryFilters();
    if (auditHistoryFiltersQuery.isError) {
      // Server unreachable — fall back to the LS snapshot so the
      // admin still sees their last-known filters on this device.
      // Don't mark "hydrated from server" so the next mount can
      // retry; we still allow local edits, which the change-pusher
      // effect below will attempt to PUT (and silently retry on the
      // next reload if the API is still down).
      setHistoryFiltersState(ls);
      setAuditFiltersHydrated(true);
      return;
    }
    const data = auditHistoryFiltersQuery.data;
    if (!data) return;
    const server = data.filters;
    if (!isBlankHistoryFilters(server)) {
      // Server has authoritative values — use them and overwrite the
      // local LS slot so this device's fallback matches what other
      // devices will see too. Mark the migration sentinel so a
      // later cross-device CLEAR (which leaves us with server=blank
      // and LS=stale-non-blank) is recognised as a real clear
      // instead of being mis-routed back through the LS-migration
      // branch below.
      setHistoryFiltersState(server);
      writeHistoryFilters(server);
      markHistoryFiltersMigrated();
      setAuditFiltersHydrated(true);
      return;
    }
    // Server is blank. Two distinct cases:
    //
    //   * This admin has already migrated on this device at least
    //     once (sentinel set, OR they're a Task-#417-era brand-new
    //     account that never had a Task-#358 LS-only past). In
    //     either case, blank server = blank state. This is the
    //     branch that makes the "Clear filters on device A wipes
    //     device B after a reload" promise hold: device B's LS may
    //     still hold the pre-clear snapshot from its last
    //     successful hydration, but the sentinel records that the
    //     server is the source of truth from here on.
    //
    //   * The admin has NOT migrated yet on this device AND LS has
    //     values (a Task-#358-only client coming up under Task #417
    //     for the first time). We carry their LS values up so the
    //     next device picks them up, then mark the sentinel so
    //     future blank-server reads aren't re-interpreted as a
    //     migration.
    //
    // The blank-LS / blank-sentinel fallback settles on blank
    // EXPLICITLY — without this, a previous admin's in-memory
    // filters could remain on screen on a shared-browser user
    // switch and then be persisted to the new admin's account by
    // the debounced PUT effect below.
    if (readHistoryFiltersMigrated() || isBlankHistoryFilters(ls)) {
      setHistoryFiltersState({ ...BLANK_HISTORY_FILTERS });
      writeHistoryFilters(BLANK_HISTORY_FILTERS);
      markHistoryFiltersMigrated();
    } else {
      setHistoryFiltersState(ls);
      void migrateAuditFiltersFromLs(ls);
    }
    setAuditFiltersHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    auditHistoryFiltersQuery.data,
    auditHistoryFiltersQuery.isLoading,
    auditHistoryFiltersQuery.isError,
    userIdForMigration,
    auditFiltersHydrated,
  ]);
  // Push every post-hydration change to the server. Debounced so a
  // flurry of edits (typing in the view-name input, or several
  // dropdown picks in a row) collapses to one PUT. The cleanup
  // function cancels a pending PUT when state changes again, so the
  // server always sees the latest value rather than a stale
  // intermediate one.
  useEffect(() => {
    if (!auditFiltersHydrated || userIdForMigration == null) return;
    // Consume a one-shot skip flag set by paths that already pushed
    // their own truth to the server (currently only Clear filters,
    // which fires DELETE). Without this, the debounced PUT(blank)
    // would re-create the row the DELETE just removed.
    if (auditFiltersSkipNextPut.current) {
      auditFiltersSkipNextPut.current = false;
      return;
    }
    const id = window.setTimeout(() => {
      void jsonFetch<{ filters: HistoryFilters }>(
        "/public-api/webhooks/audit-history/filters",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...historyFilters,
            // Task #486: round-trips through the SSE echo so this tab
            // skips the push of its own change.
            clientId: auditFiltersClientIdRef.current,
          }),
        },
      ).catch(() => {
        // Best-effort: the LS write already kept the same-device
        // fallback, and the next change will retry. We don't toast
        // on every transient blip — that would be noisier than the
        // panel's value justifies.
      });
    }, 400);
    return () => window.clearTimeout(id);
  }, [historyFilters, auditFiltersHydrated, userIdForMigration]);
  const setHistoryFilters = (updater: (prev: HistoryFilters) => HistoryFilters) => {
    setHistoryFiltersState((prev) => {
      const next = updater(prev);
      writeHistoryFilters(next);
      return next;
    });
  };
  // Explicit "Clear filters" path: blanks state + LS, then DELETEs
  // the server row outright (rather than upserting blanks). DELETE
  // keeps the server table tidy — an admin who tried filters once
  // and reverted shouldn't leave a row behind. We arm
  // `auditFiltersSkipNextPut` BEFORE setting state so the debounced
  // PUT effect, which will fire from this state change, sees the
  // flag and bails — otherwise the PUT(blank) that follows would
  // re-create the row the DELETE just removed.
  const clearHistoryFilters = () => {
    auditFiltersSkipNextPut.current = true;
    setHistoryFiltersState(() => {
      writeHistoryFilters(BLANK_HISTORY_FILTERS);
      return { ...BLANK_HISTORY_FILTERS };
    });
    if (userIdForMigration == null) return;
    // Task #486: tag the DELETE so the SSE echo of our own clear
    // doesn't bounce back into our apply path. DELETE bodies aren't
    // reliably forwarded by every fetch wrapper, so we ride on the
    // query string instead.
    void jsonFetch<{ ok: true }>(
      `/public-api/webhooks/audit-history/filters?clientId=${encodeURIComponent(
        auditFiltersClientIdRef.current,
      )}`,
      { method: "DELETE" },
    ).catch(() => {
      // Best-effort; the next change will PUT, and the next reload
      // will reconcile from the server.
    });
  };
  // ── Cross-tab realtime sync for the audit-history filter bundle ──────
  //
  // Task #486 — when this admin changes the panel's filters in another
  // tab or on another device, the server emits on the
  // AUDIT_HISTORY_FILTERS_CHANNEL and the SSE connection below pushes
  // the post-write state to every other open tab for the same admin
  // within seconds. Without this, the per-account hand-off introduced
  // by Task #417 only ran at page load and a peer-tab edit wouldn't
  // surface here until the admin refreshed.
  //
  // Reuses the SSE-with-token-query pattern already established for
  // /webhooks/subscriptions/stream and /saved-views/events/stream
  // (EventSource cannot send headers so the access token rides on
  // the URL). Auto-reconnects with exponential backoff when the
  // socket drops; nothing here is critical-path because the next
  // mount/poll would hydrate from the same per-user server row.
  //
  // Two pieces of bookkeeping keep local edits safe from the push:
  //   1. The writer's clientId rides through to the SSE payload, so
  //      the originating tab drops its own echo and never re-applies
  //      its own change on top of state that may already be different
  //      due to subsequent local typing.
  //   2. While the view-name <Input> has focus, the incoming push
  //      preserves whatever the admin has typed locally and only
  //      writes the discrete dropdown / action fields. That avoids
  //      stomping a half-typed substring with a peer's bundle.
  useEffect(() => {
    if (userIdForMigration == null) return;
    if (!accessToken) return;
    if (!auditFiltersHydrated) return;
    let es: EventSource | null = null;
    let retryTimer: number | null = null;
    let retries = 0;
    let cancelled = false;
    // Tracks whether the stream is currently live (the server has
    // emitted `ready`). Mirrors the saved-views stream's local flag
    // (lines ~1830-1834) — the opportunistic-reconnect handlers below
    // need the freshest value within the same effect closure, which
    // a React state read from inside a stale callback wouldn't give
    // us.
    let isConnected = false;
    const SSE_RETRY_BASE_MS = 5_000;
    const SSE_RETRY_MAX_MS = 60_000;

    const applyIncoming = (incoming: HistoryFilters) => {
      // Skip our own echo — the server round-trips clientId from the
      // PUT/DELETE we sent, and the writer's own state is already
      // authoritative locally (and may have moved on since the
      // request flushed). The dedupe ref isn't sufficient on its
      // own because two open tabs of the same admin both PUT with
      // the same userId — only the per-tab clientId distinguishes
      // them.
      auditFiltersSkipNextPut.current = true;
      setHistoryFiltersState((prev) => {
        // Preserve in-progress local typing in the view-name input.
        // The dropdown (`actorUserId`) and the action toggle are
        // discrete picks — overwriting them mid-interaction is fine,
        // there's no half-typed shape to lose. Free-text typing is
        // the one slot worth guarding.
        const inputEl = historyViewNameInputRef.current;
        const isViewNameFocused =
          typeof document !== "undefined"
            && inputEl != null
            && document.activeElement === inputEl;
        const next: HistoryFilters = {
          actorUserId: incoming.actorUserId,
          action: incoming.action,
          viewName: isViewNameFocused ? prev.viewName : incoming.viewName,
          // Date inputs commit a complete value on each change, so
          // overwrite them the same way as the dropdown / action.
          fromDate: incoming.fromDate,
          toDate: incoming.toDate,
        };
        writeHistoryFilters(next);
        return next;
      });
    };

    const connect = () => {
      if (cancelled) return;
      try {
        const url = `${API}/public-api/webhooks/audit-history/filters/stream?token=${encodeURIComponent(
          accessToken,
        )}`;
        es = new EventSource(url);
      } catch {
        return;
      }
      es.addEventListener("ready", () => {
        retries = 0;
        isConnected = true;
      });
      es.addEventListener("audit_history_filters_changed", (msg: MessageEvent) => {
        let data: {
          action?: string;
          filters?: Partial<HistoryFilters>;
          clientId?: string | null;
        } = {};
        try {
          data = JSON.parse(msg.data) as typeof data;
        } catch {
          return;
        }
        // Skip our own echo — see applyIncoming for the rationale.
        if (data.clientId
          && data.clientId === auditFiltersClientIdRef.current) {
          return;
        }
        // Normalize the incoming bundle defensively (the server has
        // already validated it, but the SSE payload is just JSON
        // over the wire so we can't trust types).
        const f = (data.filters ?? {}) as Partial<HistoryFilters>;
        const actorRaw = Number((f as Record<string, unknown>).actorUserId);
        const actorUserId = Number.isFinite(actorRaw) && actorRaw > 0
          ? Math.floor(actorRaw)
          : null;
        const viewName = typeof f.viewName === "string"
          ? f.viewName.slice(0, 200)
          : "";
        const action: HistoryActionFilter =
          f.action === "updated" || f.action === "deleted" ? f.action : "all";
        // Defensive YYYY-MM-DD guard on the wire even
        // though the server normalises before emit; the SSE payload
        // is just JSON so we can't trust types past the parse.
        const fromDate = readHistoryDateInput(
          (f as Record<string, unknown>).fromDate,
        );
        const toDate = readHistoryDateInput(
          (f as Record<string, unknown>).toDate,
        );
        applyIncoming({
          actorUserId, viewName, action, fromDate, toDate,
        });
      });
      es.onerror = () => {
        es?.close();
        es = null;
        isConnected = false;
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
    // before peer filter edits resume cross-tab — exactly the UX the
    // saved-views stream's matching opportunistic listeners (lines
    // ~1922-1956) were added to fix. Same gating + teardown shape so
    // the two streams behave identically under recovery.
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
    connect();
    return () => {
      cancelled = true;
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
  }, [userIdForMigration, accessToken, auditFiltersHydrated]);
  // Debounce the view-name input so each keystroke doesn't fire its
  // own request — the dropdown and action toggle apply immediately
  // (they're discrete picks) but the substring match would otherwise
  // hit the API on every character.
  const [debouncedViewName, setDebouncedViewName] = useState(historyFilters.viewName);
  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedViewName(historyFilters.viewName);
    }, 250);
    return () => window.clearTimeout(id);
  }, [historyFilters.viewName]);
  // Task #481 — "From / To" date-range pickers for the audit panel.
  // The values are <input type="date"> strings (YYYY-MM-DD); empty
  // means "no bound on that side". The query builder below converts
  // each non-empty value into a UTC start-of-day / end-of-day ISO
  // timestamp the server can compare with `created_at` directly.
  const activeHistoryFilters = useMemo(
    () => ({
      actorUserId: historyFilters.actorUserId,
      viewName: debouncedViewName.trim(),
      action: historyFilters.action,
      from: historyFilters.fromDate,
      to: historyFilters.toDate,
    }),
    [
      historyFilters.actorUserId,
      historyFilters.action,
      debouncedViewName,
      historyFilters.fromDate,
      historyFilters.toDate,
    ],
  );
  const hasAnyHistoryFilter =
    activeHistoryFilters.actorUserId !== null
    || activeHistoryFilters.viewName.length > 0
    || activeHistoryFilters.action !== "all"
    || activeHistoryFilters.from.length > 0
    || activeHistoryFilters.to.length > 0;
  // Build the filtered query string once per filter set so both the
  // initial fetch and `loadOlderHistory` walk the same slice.
  const buildHistoryQuery = (extra?: { beforeId?: number }): string => {
    const params = new URLSearchParams();
    params.set("includeSelf", "1");
    params.set("limit", String(HISTORY_PAGE_SIZE));
    if (activeHistoryFilters.actorUserId !== null) {
      params.set("actorUserId", String(activeHistoryFilters.actorUserId));
    }
    if (activeHistoryFilters.viewName.length > 0) {
      params.set("viewName", activeHistoryFilters.viewName);
    }
    if (activeHistoryFilters.action !== "all") {
      params.set("action", activeHistoryFilters.action);
    }
    // Task #481 — convert the YYYY-MM-DD date pickers into the
    // boundary timestamps the server compares against `created_at`.
    // Both ends are inclusive (UTC start-of-day for `from`, UTC
    // end-of-day for `to`) so an admin who picks "from 2026-04-01
    // to 2026-04-01" gets every event recorded that calendar day
    // in UTC. Empty strings on either side mean "no bound on that
    // side" — the param is simply omitted.
    const fromStamp = dateInputToBoundary(activeHistoryFilters.from, "start");
    if (fromStamp !== null) params.set("afterCreatedAt", fromStamp);
    const toStamp = dateInputToBoundary(activeHistoryFilters.to, "end");
    if (toStamp !== null) params.set("beforeCreatedAt", toStamp);
    if (extra?.beforeId !== undefined) {
      params.set("beforeId", String(extra.beforeId));
    }
    return `/public-api/webhooks/saved-views/events?${params.toString()}`;
  };
  // Echoed back by the server so we can flag dropped/truncated
  // filters. Optional for forward-compat with an older server.
  type AppliedFiltersDTO = {
    actorUserId: number | null;
    viewName: string | null;
    action: "updated" | "deleted" | "hidden_by" | null;
    afterCreatedAt: string | null;
    beforeCreatedAt: string | null;
  };
  const auditHistoryQuery = useQuery<{
    events: HistoryEventDTO[];
    nextCursor: number;
    oldestId: number | null;
    appliedFilters?: AppliedFiltersDTO;
  }>({
    queryKey: [
      "public-api-webhooks-shared-view-events-history",
      userIdForMigration,
      activeHistoryFilters.actorUserId,
      activeHistoryFilters.viewName,
      activeHistoryFilters.action,
      activeHistoryFilters.from,
      activeHistoryFilters.to,
    ],
    queryFn: () =>
      jsonFetch<{
        events: HistoryEventDTO[];
        nextCursor: number;
        oldestId: number | null;
        appliedFilters?: AppliedFiltersDTO;
      }>(
        buildHistoryQuery(),
      ),
    enabled: userIdForMigration != null,
    refetchOnWindowFocus: true,
    // 60s poll as a safety net; the SSE invalidation above is the
    // primary freshness mechanism so this can stay relaxed.
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  // Distinct actors who appear in the org's audit log, used to
  // populate the editor dropdown. Refetched on focus so an admin who
  // just performed their first shared-view edit sees their own name
  // become a filter option without a hard reload.
  const historyActorsQuery = useQuery<{
    actors: Array<{ actorUserId: number; actorName: string | null }>;
  }>({
    queryKey: ["public-api-webhooks-shared-view-events-actors", userIdForMigration],
    queryFn: () =>
      jsonFetch<{ actors: Array<{ actorUserId: number; actorName: string | null }> }>(
        "/public-api/webhooks/saved-views/events/actors",
      ),
    enabled: userIdForMigration != null,
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });
  // Per-control "filter ignored" flags: request shipped a value but
  // the server's echo shows it didn't survive parsing. Compared
  // against `activeHistoryFilters` (the post-debounce request shape)
  // so the notice doesn't flicker mid-keystroke.
  const auditAppliedFilters = auditHistoryQuery.data?.appliedFilters;
  const auditFilterIgnored = useMemo(() => {
    const blank = {
      actor: false,
      viewName: false,
      action: false,
      from: false,
      to: false,
    };
    if (!auditAppliedFilters) return blank;
    return {
      actor:
        activeHistoryFilters.actorUserId !== null
        && auditAppliedFilters.actorUserId !== activeHistoryFilters.actorUserId,
      viewName:
        activeHistoryFilters.viewName.length > 0
        && (auditAppliedFilters.viewName ?? "") !== activeHistoryFilters.viewName,
      action:
        activeHistoryFilters.action !== "all"
        && auditAppliedFilters.action !== activeHistoryFilters.action,
      from:
        dateInputToBoundary(activeHistoryFilters.from, "start") !== null
        && auditAppliedFilters.afterCreatedAt === null,
      to:
        dateInputToBoundary(activeHistoryFilters.to, "end") !== null
        && auditAppliedFilters.beforeCreatedAt === null,
    };
  }, [auditAppliedFilters, activeHistoryFilters]);
  const [historyOlderPages, setHistoryOlderPages] = useState<HistoryEventDTO[]>([]);
  const [historyHasMoreOlder, setHistoryHasMoreOlder] = useState(true);
  const [historyLoadingOlder, setHistoryLoadingOlder] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  // Task #416 — local "in flight" gate for the Download CSV button so
  // double-clicks don't fire two parallel exports against the
  // streaming server route. Cleared in the button's finally block so
  // a failed download still re-enables the control.
  const [historyDownloading, setHistoryDownloading] = useState(false);
  // Reset older-page state whenever the active admin changes (shared
  // browser / user switch) — otherwise the previous admin's older
  // pages would leak into the next admin's panel.
  useEffect(() => {
    setHistoryOlderPages([]);
    setHistoryHasMoreOlder(true);
    setHistoryError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userIdForMigration]);
  // Filter changes also invalidate the older-pages buffer: the
  // accumulated tail was pulled under the previous filter set and
  // would mix unrelated rows into the new view. Resetting here keeps
  // the panel honest — Load older starts walking from the new
  // filtered head.
  useEffect(() => {
    setHistoryOlderPages([]);
    setHistoryHasMoreOlder(true);
    setHistoryError(null);
  }, [
    activeHistoryFilters.actorUserId,
    activeHistoryFilters.viewName,
    activeHistoryFilters.action,
    activeHistoryFilters.from,
    activeHistoryFilters.to,
  ]);
  // When the first page's `oldestId` shifts we re-derive whether more
  // older rows might exist. If the head batch is short of the cap, the
  // server has nothing older to give us. Guard on `data !== undefined`
  // — without this, the effect would fire on the initial render
  // (before the query resolves), see `head.length === 0 < cap`, and
  // permanently retire the "Load older" button before the head page
  // had a chance to arrive.
  useEffect(() => {
    if (auditHistoryQuery.data === undefined) return;
    const head = auditHistoryQuery.data.events ?? [];
    if (head.length < HISTORY_PAGE_SIZE) {
      setHistoryHasMoreOlder(false);
    } else {
      // Head page is full, so the server may have older rows. Re-arm
      // the cursor button — the previous page may have been short
      // and retired it; a fresh full page should bring it back.
      setHistoryHasMoreOlder(true);
    }
  }, [auditHistoryQuery.data]);
  const combinedAuditEvents = useMemo<HistoryEventDTO[]>(() => {
    const head = auditHistoryQuery.data?.events ?? [];
    const seen = new Set<number>();
    const merged: HistoryEventDTO[] = [];
    for (const ev of [...head, ...historyOlderPages]) {
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      merged.push(ev);
    }
    // Newest-first for the panel — the toast feed sorts ASC for
    // chronological replay; the audit panel reads top-down for "what
    // happened most recently".
    merged.sort((a, b) => b.id - a.id);
    return merged;
  }, [auditHistoryQuery.data, historyOlderPages]);
  // Map each audit row's id to the snapshot of the most-recent prior
  // event for the SAME view name (Task #359). Used by the audit
  // panel to label rows like "(changed: sort, minMb)" so the diff is
  // obvious without forcing the admin to mentally compare two
  // summary strings line-by-line. Walks the (newest-first) merged
  // list once: for each row, scan forward (= older) until we find
  // another event for the same view that has a snapshot we can
  // compare against. Falls back to null (no diff label) if there's
  // no prior event in our window — typical for the oldest entry of
  // each view, or when the prior event was a legacy snapshot-less
  // row that we can't usefully diff against.
  //
  // Task #445 — also tracks whether ANY older event for the same view
  // exists later in the window (`hasOlderInWindow`). Combined with
  // `historyHasMoreOlder` at render time, that lets us tell apart
  // "this really is the first edit ever for this view" from "the
  // prior almost certainly exists, just on a deeper page". The audit
  // row uses the distinction to surface a "From earlier" hint on
  // boundary rows so admins reading the bottom of a page don't
  // mistake a missing diff for "nothing to diff against".
  const auditPriorSnapshots = useMemo(() => {
    const map = new Map<
      number,
      { prior: SharedViewEventSnapshotDTO | null; hasOlderInWindow: boolean }
    >();
    for (let i = 0; i < combinedAuditEvents.length; i++) {
      const cur = combinedAuditEvents[i]!;
      let prior: SharedViewEventSnapshotDTO | null = null;
      let hasOlderInWindow = false;
      for (let j = i + 1; j < combinedAuditEvents.length; j++) {
        const candidate = combinedAuditEvents[j]!;
        if (candidate.viewName === cur.viewName) {
          hasOlderInWindow = true;
          if (candidate.snapshot) {
            prior = candidate.snapshot;
            break;
          }
        }
      }
      map.set(cur.id, { prior, hasOlderInWindow });
    }
    return map;
  }, [combinedAuditEvents]);
  const loadOlderHistory = async () => {
    if (historyLoadingOlder || !historyHasMoreOlder) return;
    if (combinedAuditEvents.length === 0) {
      setHistoryHasMoreOlder(false);
      return;
    }
    const cursor = combinedAuditEvents[combinedAuditEvents.length - 1]!.id;
    if (!Number.isFinite(cursor) || cursor <= 0) {
      setHistoryHasMoreOlder(false);
      return;
    }
    setHistoryLoadingOlder(true);
    setHistoryError(null);
    try {
      const res = await jsonFetch<{
        events: HistoryEventDTO[]; nextCursor: number; oldestId: number | null;
      }>(
        // Re-pass active filters so paging walks the same filtered
        // slice (Task #358). Without this, "Load older" would
        // broaden the result set and a row that the active filter
        // had hidden could reappear in the older block.
        buildHistoryQuery({ beforeId: cursor }),
      );
      const next = res.events ?? [];
      setHistoryOlderPages((prev) => [...prev, ...next]);
      if (next.length < HISTORY_PAGE_SIZE) setHistoryHasMoreOlder(false);
    } catch {
      setHistoryError("Couldn't load older changes. Try again.");
    } finally {
      setHistoryLoadingOlder(false);
    }
  };
  // Per-field descriptors for the audit panel's filter summary line.
  // Originally Task #359 emitted one joined summary string plus a
  // "(changed: sort, minMb)" diff label; Task #433 splits the row
  // back into individual fields so the changed ones can render their
  // PRIOR value alongside the new value ("≥10 MB → ≥25 MB"). Going
  // through a single descriptor table keeps `format` and `equal`
  // co-located per field, which prevents the bug where a future
  // contributor adds a field to the formatter but forgets to teach
  // the diff helper about it.
  //
  // Empty numeric thresholds render as "any" rather than "≥0" so a
  // glance distinguishes "no threshold" from "threshold of zero",
  // which matter differently to admins inspecting a view.
  // `isBlank` is only set on threshold filters whose formatter has a
  // true "any …" sentinel (no filter applied vs filter set). `sort`
  // omits it because "default" is a real sort, not an absence of one.
  const SNAPSHOT_FIELD_DESCRIPTORS: ReadonlyArray<{
    key: "sort" | "minMb" | "minRows" | "urlQuery";
    format: (s: SharedViewEventSnapshotDTO) => string;
    equal: (a: SharedViewEventSnapshotDTO, b: SharedViewEventSnapshotDTO) => boolean;
    isBlank?: (s: SharedViewEventSnapshotDTO) => boolean;
  }> = [
    {
      key: "sort",
      format: (s) => `sort: ${s.subSort ?? "default"}`,
      equal: (a, b) => (a.subSort ?? null) === (b.subSort ?? null),
    },
    {
      key: "minMb",
      format: (s) => (s.minMb.trim() ? `≥${s.minMb} MB` : "any size"),
      equal: (a, b) => a.minMb === b.minMb,
      isBlank: (s) => !s.minMb.trim(),
    },
    {
      key: "minRows",
      format: (s) => (s.minRows.trim() ? `≥${s.minRows} rows` : "any rows"),
      equal: (a, b) => a.minRows === b.minRows,
      isBlank: (s) => !s.minRows.trim(),
    },
    {
      key: "urlQuery",
      format: (s) => (s.subUrlQuery.trim() ? `url~"${s.subUrlQuery}"` : "any url"),
      equal: (a, b) => a.subUrlQuery === b.subUrlQuery,
      isBlank: (s) => !s.subUrlQuery.trim(),
    },
  ];
  // For a changed entry: "added" if prior was the sentinel and
  // current is real, "cleared" if the reverse, otherwise "changed".
  // Fields without an `isBlank` predicate always resolve to "changed".
  const buildSnapshotFieldEntries = (
    current: SharedViewEventSnapshotDTO,
    prior: SharedViewEventSnapshotDTO | null,
  ): Array<{
    key: "sort" | "minMb" | "minRows" | "urlQuery";
    currentLabel: string;
    priorLabel: string | null;
    changed: boolean;
    transition: "added" | "cleared" | "changed" | null;
  }> =>
    SNAPSHOT_FIELD_DESCRIPTORS.map((d) => {
      const currentLabel = d.format(current);
      if (!prior) {
        return {
          key: d.key,
          currentLabel,
          priorLabel: null,
          changed: false,
          transition: null,
        };
      }
      const changed = !d.equal(current, prior);
      if (!changed) {
        return {
          key: d.key,
          currentLabel,
          priorLabel: null,
          changed: false,
          transition: null,
        };
      }
      const priorBlank = d.isBlank?.(prior) ?? false;
      const currentBlank = d.isBlank?.(current) ?? false;
      const transition: "added" | "cleared" | "changed" =
        priorBlank && !currentBlank
          ? "added"
          : !priorBlank && currentBlank
            ? "cleared"
            : "changed";
      return {
        key: d.key,
        currentLabel,
        priorLabel: d.format(prior),
        changed: true,
        transition,
      };
    });
  // Compact one-line snapshot summary shared by the shared-view edit
  // toast and the Default-view sync toast.
  const formatSnapshotSummary = (
    snapshot: SharedViewEventSnapshotDTO,
  ): string =>
    SNAPSHOT_FIELD_DESCRIPTORS.map((d) => d.format(snapshot)).join(" · ");
  // Returns the keys of fields whose value differs between two snapshots.
  const diffSnapshotFields = (
    a: SharedViewEventSnapshotDTO,
    b: SharedViewEventSnapshotDTO,
  ): Array<"sort" | "minMb" | "minRows" | "urlQuery"> =>
    SNAPSHOT_FIELD_DESCRIPTORS.filter((d) => !d.equal(a, b)).map((d) => d.key);
  // Compact "X minutes ago" formatter shared with the audit history
  // rows. Mirrors the bucketing used by `lastPurgeRelative` further
  // down so the two indicators read consistently. Re-derived per
  // render so ages stay live without an interval timer.
  const formatHistoryRelative = (iso: string): string => {
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return "just now";
    const sec = Math.floor(ms / 1000);
    if (sec < 45) return "just now";
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
    const d = Math.floor(hr / 24);
    if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
    const mo = Math.floor(d / 30);
    return `${mo} month${mo === 1 ? "" : "s"} ago`;
  };

  // ── Saved-views sync resilience (Task #301) ───────────────────────────
  // Persisting the saved-views list to the per-user server store is a
  // chatty, fire-and-forget set of operations: every save / rename /
  // reorder / delete / shared-pref flip hits the API. Previously each
  // failure fired a destructive toast AND invalidated the query (which
  // refetched authoritative server truth and silently rolled back the
  // optimistic local insert). The end result was that on a network
  // blip the admin saw a red toast, their chip disappeared, and the
  // next device they signed in on still didn't see the change.
  //
  // Instead, we now keep the optimistic local state in place, surface
  // a quiet inline indicator next to the "Saved views" label, and
  // retry the failed operation on a short exponential backoff (capped
  // at 60s). The admin's *next* successful change clears the indicator
  // naturally because every sync mutation's onSuccess wipes the
  // failure state — matching the task spec ("a retry happens
  // automatically when the next change is made or after a short
  // backoff; once a sync succeeds the indicator clears").
  // Each saved-views sync mutation (upsert / wholesale replace / delete /
  // shared-pref) carries its full retry input here so the backoff retry
  // below can re-issue it byte-for-byte without going back through the
  // UI. `input` for upsert is the same `{ view, expectedUpdatedAt }` shape
  // that `upsertViewMut.mutate(...)` expects, so the OCC token captured
  // on the original Save survives a reload.
  type PendingSyncOp =
    | { type: "upsert"; input: { view: SavedView; expectedUpdatedAt?: string } }
    | { type: "replace"; views: SavedView[] }
    | { type: "delete"; name: string; scope: "user" | "org" }
    | {
        type: "sharedPref"; name: string;
        pinned?: boolean; hidden?: boolean;
        // Task #451: optional one-line "why" the hider supplied. Only
        // meaningful on hide=true ops; pin-only and unhide ops carry
        // it as undefined (the server preserves / clears the column
        // accordingly). The latest queued hide for a given chip wins
        // — same dedupe semantics as the existing pin/hide flags via
        // syncOpId — so a re-Hide overwrites whatever rationale was
        // stuck in the queue for an earlier failed attempt.
        hideReason?: string | null;
      }
    // Task #467: bulk shared-prefs toggle ("Unhide all" / "Hide all")
    // enqueued via the same retry/backoff plumbing as the per-chip
    // ops. `names` is the list the admin clicked at the time the
    // bulk button fired; the latest queued bulk for a given `hidden`
    // value wins (the syncOpId is keyed on hide-vs-unhide, not on
    // the name list, so a re-click after the chip row changed
    // overwrites the stale attempt rather than queueing both).
    | { type: "sharedPrefBulk"; names: string[]; hidden: boolean };
  // Task #326: every queued op is stored independently with its own
  // attempt counter so a later mutation succeeding can clear ONLY its
  // own entry instead of nuking the whole queue. The `id` is a stable
  // key derived from the op so a flapping endpoint that re-fails the
  // same upsert/delete/pref repeatedly collapses into a single queue
  // entry (with bumped attempts) rather than piling up duplicates.
  interface QueuedSyncOp {
    id: string;
    op: PendingSyncOp;
    // Number of failures observed for THIS op. Drives the exponential
    // backoff in the retry effect below; bumped in noteSyncFailure so a
    // flapping endpoint sleeps longer between attempts on this op
    // instead of hammering the API.
    attempts: number;
  }
  // Stable key for the queue. Keyed on (type, identity) so the same
  // logical op (e.g. saving view "Heavy webhooks" twice) collapses into
  // one queue entry. `replace` is wholesale and has no per-name
  // identity, so a single sentinel id is fine — a fresh replace just
  // overwrites the previous one's input.
  //
  // sharedPref: pin/unpin and hide/unhide are independent partial
  // mutations sent as separate calls (`{ pinned }` vs `{ hidden }`),
  // so the id must include WHICH field set this op is touching.
  // Otherwise a successful hide could clear the queued retry for an
  // earlier failed pin on the same chip — the exact class of data-loss
  // bug Task #326 is closing. The field flags also collapse repeated
  // attempts on the same field set (e.g. mashing the pin button) into
  // one queue entry as before.
  const syncOpId = (op: PendingSyncOp): string => {
    switch (op.type) {
      case "upsert":
        return `upsert:${op.input.view.name}|${op.input.view.scope ?? "user"}`;
      case "replace":
        return "replace";
      case "delete":
        return `delete:${op.name}|${op.scope}`;
      case "sharedPref": {
        const flags =
          (op.pinned !== undefined ? "p" : "") +
          (op.hidden !== undefined ? "h" : "");
        return `sharedPref:${op.name}:${flags || "_"}`;
      }
      case "sharedPrefBulk":
        // Task #467: collapse repeated bulk attempts on the same
        // hide-vs-unhide direction into one queue entry. The latest
        // dispatch's `names` list overwrites the earlier one's input
        // via the same setPendingSyncOps replace path the per-chip
        // ops use, so a re-click after the row changed wins.
        return `sharedPrefBulk:${op.hidden ? "h" : "u"}`;
    }
  };
  // Persistence for the pending queue (Task #326). Without this, a
  // page reload would silently drop everything that hadn't synced yet —
  // exactly the cross-device sync gap the inline indicator is meant
  // to surface.
  const SUB_PENDING_SYNC_KEY = "hims.webhookSubs.pendingSyncOps";
  function readPendingSyncOpsLS(): QueuedSyncOp[] {
    const raw = readLS(SUB_PENDING_SYNC_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const out: QueuedSyncOp[] = [];
      const seen = new Set<string>();
      for (const p of parsed) {
        if (!p || typeof p.id !== "string" || !p.op) continue;
        const t = p.op?.type;
        if (
          t !== "upsert" &&
          t !== "replace" &&
          t !== "delete" &&
          t !== "sharedPref" &&
          // Task #467: same persistence whitelist for the bulk shared-
          // prefs op, so a reload mid-retry keeps the queued bulk
          // entry instead of silently dropping it.
          t !== "sharedPrefBulk"
        ) continue;
        const attempts = Number(p.attempts);
        if (!Number.isFinite(attempts) || attempts < 0) continue;
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        out.push({ id: p.id, op: p.op as PendingSyncOp, attempts });
      }
      return out;
    } catch { return []; }
  }
  const [pendingSyncOps, setPendingSyncOps] = useState<QueuedSyncOp[]>(
    () => readPendingSyncOpsLS(),
  );
  // Write-through cache for the queue so a reload mid-retry keeps the
  // op in flight. Cleared key when the queue empties.
  useEffect(() => {
    writeLS(
      SUB_PENDING_SYNC_KEY,
      pendingSyncOps.length === 0 ? null : JSON.stringify(pendingSyncOps),
    );
  }, [pendingSyncOps]);
  // Task #373: keys for queued ops that the admin has explicitly
  // cancelled. Used to suppress noteSyncFailure from re-queueing an
  // op whose mutation was already mid-flight when Cancel was clicked
  // (we can't actually abort the in-flight HTTP request, but we can
  // make sure its eventual onError doesn't quietly resurrect the
  // queue entry the admin just removed). Each entry is consumed
  // (deleted) the first time it's observed in noteSyncFailure or
  // when an op with the same id either succeeds or is freshly
  // re-queued by the UI.
  const cancelledOpKeysRef = useRef<Set<string>>(new Set());
  const noteSyncFailure = (op: PendingSyncOp) => {
    const id = syncOpId(op);
    // Task #373: if this exact op was just cancelled by the admin,
    // swallow the failure instead of re-arming the queue. Consume
    // the cancellation marker so a *fresh* edit on the same chip
    // (which would set up a new optimistic state and a new mutation
    // dispatch) is not silently ignored too.
    if (cancelledOpKeysRef.current.has(id)) {
      cancelledOpKeysRef.current.delete(id);
      return;
    }
    setPendingSyncOps((prev) => {
      const idx = prev.findIndex((p) => p.id === id);
      if (idx === -1) return [...prev, { id, op, attempts: 0 }];
      // Same op id failed again — replace the input (the latest
      // intent wins, e.g. a re-Save with a new sort) and bump the
      // attempt counter so the next backoff is longer.
      const next = prev.slice();
      next[idx] = { id, op, attempts: prev[idx].attempts + 1 };
      return next;
    });
  };
  // Clear ONLY the matching op from the queue. Crucially does not nuke
  // the rest — that was the Task #326 bug: a successful save B used
  // to wipe the indicator and retry timer for an earlier still-failing
  // save A, and on reload A would silently disappear.
  const clearSyncOp = (op: PendingSyncOp) => {
    const id = syncOpId(op);
    // Task #373: a successful round-trip means the cancellation
    // marker (if any) is moot — drop it so the next failure on this
    // op id is observed normally instead of being suppressed.
    cancelledOpKeysRef.current.delete(id);
    setPendingSyncOps((prev) => {
      const next = prev.filter((p) => p.id !== id);
      return next.length === prev.length ? prev : next;
    });
  };
  // Task #373: drop a queued saved-views sync op at the admin's
  // request and roll back the matching optimistic local change so the
  // chip row reflects the server's authoritative state (i.e. as if
  // the edit was never made). Used by the per-op Cancel control in
  // the sync indicator's popover for ops that are stuck retrying
  // against a permanent failure the OCC fallback didn't catch.
  //
  // Per-type rollback strategy:
  //   - upsert: clear the row's __optimistic flag so the per-row
  //     merge prefers the server's copy, then invalidate. A brand-
  //     new chip vanishes (the server has no row for it); an in-
  //     place edit reverts to the server's last-known values.
  //   - replace: invalidate so the server's authoritative ordering /
  //     names overwrite the optimistic local rename/reorder.
  //   - delete: nothing to roll back — delete is non-optimistic, the
  //     chip is still visible. Just release the pending-delete
  //     tombstone so the next refetch can see the row again.
  //   - sharedPref: nothing to roll back — pin/hide updates are not
  //     applied locally until onSuccess merges in the server's row.
  //
  // We also mark the id in cancelledOpKeysRef so an in-flight HTTP
  // request that lands AFTER the admin clicked Cancel doesn't re-
  // queue this op via its onError handler.
  const cancelSyncOp = (op: PendingSyncOp) => {
    const id = syncOpId(op);
    cancelledOpKeysRef.current.add(id);
    setPendingSyncOps((prev) => prev.filter((p) => p.id !== id));
    switch (op.type) {
      case "upsert": {
        const targetKey = SAVED_VIEW_KEY_OF(op.input.view);
        // Drop the optimistic row from local state so the chip
        // disappears immediately. The LS write-through effect then
        // mirrors the cleared state into localStorage, so a follow-
        // up reload (or the queued GET refetch below) won't
        // resurrect the cancelled edit. We only nuke rows tagged
        // __optimistic — a freshly hydrated server row that happens
        // to share the same key (e.g. another tab beat us to a save
        // for the same name) is left intact so the admin doesn't
        // lose someone else's authoritative copy. The follow-up
        // invalidate then refetches authoritative truth, which for
        // an edit case re-introduces the row at its server-known
        // values (i.e. as if the cancelled edit never happened).
        setSavedViews((prev) =>
          prev.filter(
            (v) => !(SAVED_VIEW_KEY_OF(v) === targetKey && v.__optimistic),
          ),
        );
        // Defer the invalidate to a macrotask so the LS write-
        // through effect (which runs after the React commit above)
        // has already cleared the optimistic row from localStorage
        // before any refetch lands. Otherwise a refetch that
        // observes LS prior to the write would re-hydrate the
        // cancelled row through mergeSavedViews and the chip would
        // pop back on screen.
        setTimeout(() => {
          qc.invalidateQueries({
            queryKey: ["public-api-webhooks-saved-views"],
          });
        }, 0);
        break;
      }
      case "replace":
        // Same deferral rationale as upsert above — let any pending
        // savedViews → LS write commit before refetching.
        setTimeout(() => {
          qc.invalidateQueries({
            queryKey: ["public-api-webhooks-saved-views"],
          });
        }, 0);
        break;
      case "delete":
        releasePendingDeleteTombstone(`${op.name}|${op.scope}`);
        break;
      case "sharedPref":
        // No optimistic local state to revert — the chip will simply
        // continue to reflect whatever the server most recently said
        // about its pinned/hidden flags.
        break;
      case "sharedPrefBulk":
        // Task #467: same as the per-chip sharedPref path — the bulk
        // mutation has no optimistic local rollback (the chip row's
        // hidden flags only flip on server success), so cancelling
        // just drops the queued retry.
        break;
    }
  };
  // Task #372: human-friendly description of a queued op for the
  // per-op listing in the sync indicator's popover. Returns a short
  // action verb (the op type — Save / Bulk rename + reorder /
  // Delete / Pin / Hide / Unpin / Unhide) plus the affected target
  // (the saved view's name, or "N saved views" for a wholesale
  // replace) so admins can tell at a glance which view is stuck
  // and what the queued change would do to it. Task #373 reused
  // the same description for the Cancel control's hover tooltip
  // and confirmation prompt, so adding a new op type is a one-
  // stop change here. Kept structurally close to the syncOpId
  // switch above.
  const describePendingOp = (
    op: PendingSyncOp,
  ): { action: string; target: string } => {
    switch (op.type) {
      case "upsert":
        return { action: "Save", target: op.input.view.name };
      case "replace":
        return {
          action: "Bulk rename / reorder",
          target: `${op.views.length} saved view${op.views.length === 1 ? "" : "s"}`,
        };
      case "delete":
        return { action: "Delete", target: op.name };
      case "sharedPref": {
        const parts: string[] = [];
        if (op.pinned !== undefined) parts.push(op.pinned ? "Pin" : "Unpin");
        if (op.hidden !== undefined) parts.push(op.hidden ? "Hide" : "Unhide");
        return {
          action: parts.length > 0 ? parts.join(" + ") : "Update preference",
          target: op.name,
        };
      }
      case "sharedPrefBulk":
        // Task #467: surface the bulk hide/unhide in the popover with
        // the same shape as the per-chip ops so admins can see at a
        // glance which side (and how many chips) is stuck retrying.
        return {
          action: op.hidden ? "Hide all" : "Unhide all",
          target: `${op.names.length} shared view${op.names.length === 1 ? "" : "s"}`,
        };
    }
  };
  // Task #372: open state for the sync indicator's popover, which
  // lists every queued op with its view name, op type, and failed-
  // attempt count. Default closed so the indicator is a quiet
  // status badge until the admin chooses to drill in. Task #373
  // added the per-row Cancel control inside the same popover.
  const [syncOpsListOpen, setSyncOpsListOpen] = useState(false);
  // Task #883: shared restore path used by the per-op and bulk
  // Cancel undo toasts. Replays the snapshot captured immediately
  // before cancelSyncOp(s) ran:
  //   1. Restore savedViews to its pre-cancellation shape so any
  //      optimistic chip the cancel rolled off-screen pops back
  //      into place. The snapshot was taken in the same React tick
  //      as the cancel(s), so a single setSavedViews(snapshot) is
  //      enough — no per-op merge gymnastics required.
  //   2. Re-add any pending-delete tombstones that cancelSyncOp
  //      released, so a refetch landing while the resumed delete
  //      retries can't briefly resurrect the chip we still want
  //      gone.
  //   3. Re-queue each cancelled op (preserving its `attempts` so
  //      the backoff ladder doesn't reset and hammer a still-down
  //      endpoint), but skip any op id that the admin has already
  //      re-saved during the undo window — clobbering a fresher
  //      queue entry with the cancelled one would silently wipe
  //      whatever new intent the admin captured between Cancel
  //      and Undo.
  //   4. Drop each restored op's cancellation marker so the next
  //      noteSyncFailure for this id fires normally instead of
  //      being suppressed (mirrors the same marker-clear the
  //      mutationFn does on a fresh dispatch — see Task #373).
  // The setPendingSyncOps below also re-arms the backoff retry
  // effect, which dispatches each restored op afresh — no need
  // to call mutateAsync ourselves.
  type SyncCancelSnapshot = {
    savedViews: SavedView[];
    tombstoneKeys: string[];
    queued: QueuedSyncOp;
  };
  // Task #938: registry of every currently-mounted cancel-undo toast
  // so any unrelated saved-views edit the admin makes during the
  // brief undo window can dismiss every still-actionable Undo
  // (turning each pending cancel into a permanent commit) instead of
  // letting a later Undo click silently roll that fresh edit back
  // along with the cancellation snapshot. Each snapshot only
  // captures the savedViews/tombstone state at its Cancel time, so
  // any newer optimistic edit would be wiped out by
  // restoreCancelledSyncOps replaying it.
  //
  // We use a Set rather than a single ref because two cancel toasts
  // can briefly coexist (e.g. admin cancels op A on view "Alpha",
  // then immediately cancels op B on view "Beta" before A's window
  // expires). A single-slot ref would silently drop A on B's
  // creation and leave A's stale Undo unguarded against later edits.
  // Each entry is identity-gated: A's own onUndo/onDismiss only
  // removes its own entry, so it can never wipe out B's guard.
  //
  // `baseline === null` is the sentinel for "the cancel's own state
  // mutation has not yet been observed by the watcher effect below"
  // — the first effect run after a fresh entry is registered adopts
  // the post-cancel state as that entry's baseline so cancelSyncOp's
  // own setSavedViews/setPendingSyncOps don't self-dismiss the toast
  // on creation. cancelSyncOp ALWAYS at least mutates pendingSyncOps
  // (it filters out the just-cancelled op id) regardless of op type,
  // so the watcher is guaranteed to fire at least once and seed the
  // baseline before any later admin edit can be misclassified as
  // part of the cancel.
  type CancelUndoEntry = {
    dismiss: () => void;
    baseline: { sv: SavedView[] } | null;
  };
  const cancelUndoToastsRef = useRef<Set<CancelUndoEntry>>(new Set());
  useEffect(() => {
    const entries = cancelUndoToastsRef.current;
    if (entries.size === 0) return;
    for (const entry of Array.from(entries)) {
      if (entry.baseline === null) {
        entry.baseline = { sv: savedViews };
        continue;
      }
      // Only savedViews changes count as "an admin edit that Undo
      // would silently revert" — pendingSyncOps churn from background
      // sync success/failure of unrelated ops does NOT introduce a
      // fresh optimistic chip the snapshot would clobber, so we leave
      // unrelated cancel toasts alone in that case.
      if (entry.baseline.sv !== savedViews) {
        entry.dismiss();
        entries.delete(entry);
      }
    }
  }, [savedViews, pendingSyncOps]);
  const restoreCancelledSyncOps = (snapshots: SyncCancelSnapshot[]) => {
    if (snapshots.length === 0) return;
    // All snapshots in a single bulk batch share the same pre-
    // cancellation savedViews/tombstone state (they were captured
    // in the same tick before the cancel loop ran), so reading
    // from snapshots[0] is correct for both the per-op and bulk
    // entry points.
    for (const key of snapshots[0].tombstoneKeys) {
      if (!pendingDeleteKeysRef.current.has(key)) {
        addPendingDeleteTombstone(key);
      }
    }
    // Targeted savedViews restore. We deliberately avoid a wholesale
    // `setSavedViews(snapshots[0].savedViews)` here so that any
    // unrelated saved-view edits the admin made during the brief
    // undo window are NOT silently rolled back along with the
    // cancelled change(s) (raised in code review for Task #883).
    //
    // Per-op-type strategy:
    //   - replace: the cancelled change WAS the whole savedViews
    //     array (bulk rename / reorder), so unrelated edits to other
    //     entries are not a coherent concept — fall back to the full
    //     snapshot restore.
    //   - upsert: re-add ONLY the affected view's pre-cancel
    //     optimistic row, identified by its (name|scope) key, while
    //     leaving every other entry in `current` alone. If the
    //     admin already re-saved the same view during the undo
    //     window, current will hold a fresh `__optimistic` row for
    //     that key — skip the restore so the most recent intent
    //     wins (mirrors the byId guard on the queue side below).
    //   - delete: pure tombstone restoration above — no savedViews
    //     mutation needed (the chip stays visible while a delete is
    //     pending).
    //   - sharedPref: no optimistic local mutation to undo (the
    //     chip's pinned/hidden flags only change on server success).
    const hasReplace = snapshots.some(
      (s) => s.queued.op.type === "replace",
    );
    if (hasReplace) {
      setSavedViews(snapshots[0].savedViews);
    } else {
      const upsertKeys: string[] = [];
      for (const snap of snapshots) {
        if (snap.queued.op.type === "upsert") {
          upsertKeys.push(SAVED_VIEW_KEY_OF(snap.queued.op.input.view));
        }
      }
      if (upsertKeys.length > 0) {
        const snapByKey = new Map<string, SavedView>();
        for (const v of snapshots[0].savedViews) {
          snapByKey.set(SAVED_VIEW_KEY_OF(v), v);
        }
        setSavedViews((current) => {
          const currentByKey = new Map<string, SavedView>();
          for (const v of current) {
            currentByKey.set(SAVED_VIEW_KEY_OF(v), v);
          }
          let changed = false;
          for (const key of upsertKeys) {
            // Fresh re-save during the undo window? Skip — the
            // admin's most recent intent wins.
            const existing = currentByKey.get(key);
            if (existing && existing.__optimistic) continue;
            const snapView = snapByKey.get(key);
            if (!snapView) continue;
            currentByKey.set(key, snapView);
            changed = true;
          }
          return changed ? Array.from(currentByKey.values()) : current;
        });
      }
    }
    setPendingSyncOps((prev) => {
      const byId = new Map<string, QueuedSyncOp>(prev.map((q) => [q.id, q]));
      let changed = false;
      for (const snap of snapshots) {
        cancelledOpKeysRef.current.delete(snap.queued.id);
        // If a fresh edit on the same op id was queued during the
        // undo window, leave THAT entry alone — its input reflects
        // the admin's most recent intent and re-arming the older
        // cancelled op would clobber it.
        if (byId.has(snap.queued.id)) continue;
        byId.set(snap.queued.id, snap.queued);
        changed = true;
      }
      return changed ? Array.from(byId.values()) : prev;
    });
  };
  // Task #373: confirmation prompt before discarding a queued op.
  // Cancelling rolls back the admin's optimistic local change, so a
  // misclick would silently wipe an edit they may not realise is
  // still queued. Use the same window.confirm pattern as the rest
  // of the admin pages (Administration.tsx, CancellationMappings.tsx).
  //
  // Task #883: pair the discard toast with an UndoCountdownAction so
  // an admin who reflexively confirmed the prompt has the same
  // recovery affordance as the other destructive actions on this
  // page (delete-saved-view, unhide-all-shared-views, clear-default-
  // view-history). Snapshot the pre-cancellation savedViews +
  // tombstone state BEFORE calling cancelSyncOp so the closure
  // captures the rollback target, not the post-cancel emptied state.
  const handleCancelSyncOp = (queued: QueuedSyncOp) => {
    const desc = describePendingOp(queued.op);
    const ok = window.confirm(
      `Discard the pending "${desc.action}" of "${desc.target}"?\n\n` +
      `This drops the queued change and rolls your local view back to ` +
      `the version on the server. You'll have a few seconds to undo.`,
    );
    if (!ok) return;
    const snapshot: SyncCancelSnapshot = {
      savedViews: savedViews.slice(),
      tombstoneKeys: [...pendingDeleteKeysRef.current],
      queued,
    };
    cancelSyncOp(queued.op);
    // Task #938: per-toast registry entry, identity-gated so this
    // toast's onUndo/onDismiss only removes ITS OWN guard — wiping
    // a coexisting cancel toast's entry would leave that toast
    // unguarded against later saved-views edits.
    const entry: CancelUndoEntry = { dismiss: () => {}, baseline: null };
    const t = toast({
      title: "Pending change discarded",
      description: `"${desc.action} ${desc.target}" was removed from the retry queue.`,
      action: (
        <UndoCountdownAction
          seconds={UNDO_COUNTDOWN_SECONDS}
          dismissMs={UNDO_TOAST_DISMISS_MS}
          altText={`Undo discarding the pending ${desc.action} of ${desc.target}`}
          onUndo={() => {
            // Task #938: drop only THIS entry from the registry
            // BEFORE replaying the snapshot so restoreCancelledSyncOps'
            // setSavedViews can't trip the auto-dismiss path and
            // double-fire dismiss on a toast we're already tearing
            // down. Other still-active cancel toasts remain guarded.
            cancelUndoToastsRef.current.delete(entry);
            t.dismiss();
            restoreCancelledSyncOps([snapshot]);
          }}
          onDismiss={() => {
            cancelUndoToastsRef.current.delete(entry);
            t.dismiss();
          }}
          testId={`button-undo-cancel-pending-sync-op-${queued.id}`}
        />
      ),
    });
    // Some tests stub `toast` with a bare vi.fn() that returns
    // undefined; only register the guard when we got a real handle
    // back so production callers (and tests that mock the full
    // useToast result shape) get the auto-dismiss behaviour without
    // breaking the lighter-weight stubs.
    if (t) {
      entry.dismiss = t.dismiss;
      cancelUndoToastsRef.current.add(entry);
    }
  };
  // Task #342: bulk-abandon every queued saved-views sync op in one
  // shot. Same per-op rollback contract as handleCancelSyncOp (each
  // op's optimistic local change is undone via cancelSyncOp's per-
  // type branches), but gated behind a single up-front confirmation
  // that explicitly names the count and warns the edits will be
  // lost. Used during prolonged outages where the queue has piled up
  // and the admin has decided none of the queued changes are worth
  // re-trying — clicking "Cancel" twenty times in a row is a worse
  // UX than one bulk discard. Snapshots `pendingSyncOps` before the
  // loop so the array reference change inside cancelSyncOp doesn't
  // cut the iteration short.
  //
  // Task #883: same UndoCountdownAction recovery as the per-op
  // Cancel — one toast covers the whole batch and a single Undo
  // re-queues every cancelled op while restoring the pre-cancel
  // optimistic chip row.
  const handleCancelAllSyncOps = () => {
    if (pendingSyncOps.length === 0) return;
    const count = pendingSyncOps.length;
    const ok = window.confirm(
      `Discard all ${count} pending saved-views ` +
      `${count === 1 ? "change" : "changes"}?\n\n` +
      `Every queued change will be dropped and your local edits will ` +
      `be rolled back to the version on the server. You'll have a few ` +
      `seconds to undo.`,
    );
    if (!ok) return;
    const ops = pendingSyncOps.slice();
    // Snapshot ONCE before the cancel loop — every snapshot shares
    // the same pre-cancellation savedViews / tombstone state (the
    // restore reads only snapshots[0] for both fields) so this
    // can't drift mid-loop as cancelSyncOp mutates state.
    const baseSavedViews = savedViews.slice();
    const baseTombstones = [...pendingDeleteKeysRef.current];
    const snapshots: SyncCancelSnapshot[] = ops.map((queued) => ({
      savedViews: baseSavedViews,
      tombstoneKeys: baseTombstones,
      queued,
    }));
    for (const queued of ops) {
      cancelSyncOp(queued.op);
    }
    // Task #938: identity-gated entry — see handleCancelSyncOp.
    const entry: CancelUndoEntry = { dismiss: () => {}, baseline: null };
    const t = toast({
      title:
        count === 1
          ? "Pending change discarded"
          : `${count} pending changes discarded`,
      description:
        count === 1
          ? "The queued saved-views change was removed from the retry queue."
          : `${count} queued saved-views changes were removed from the retry queue.`,
      action: (
        <UndoCountdownAction
          seconds={UNDO_COUNTDOWN_SECONDS}
          dismissMs={UNDO_TOAST_DISMISS_MS}
          altText={
            count === 1
              ? "Undo discarding the pending saved-views change"
              : `Undo discarding all ${count} pending saved-views changes`
          }
          onUndo={() => {
            // Task #938: drop only THIS entry — see handleCancelSyncOp.
            cancelUndoToastsRef.current.delete(entry);
            t.dismiss();
            restoreCancelledSyncOps(snapshots);
          }}
          onDismiss={() => {
            cancelUndoToastsRef.current.delete(entry);
            t.dismiss();
          }}
          testId="button-undo-cancel-all-pending-saved-views-sync-ops"
        />
      ),
    });
    // See handleCancelSyncOp for the t-undefined guard rationale.
    if (t) {
      entry.dismiss = t.dismiss;
      cancelUndoToastsRef.current.add(entry);
    }
    // Close the popover — with the queue empty the indicator (and
    // therefore the popover trigger) is about to unmount anyway, but
    // closing explicitly avoids a brief flash of the now-empty list.
    setSyncOpsListOpen(false);
  };

  const upsertViewMut = useMutation({
    // Single-view upsert (Save / Save as / Pin / Hide). Carries an
    // optional `expectedUpdatedAt` watermark so the server can reject
    // a stale write with a 409 instead of silently clobbering a
    // concurrent edit from another tab/browser (Task #307). We hand-
    // roll the fetch here (rather than going through `jsonFetch`) so
    // we can inspect the 409 body, surface a useful toast naming the
    // teammate whose edit collided, and refetch authoritative truth.
    mutationFn: async (
      input: { view: SavedView; expectedUpdatedAt?: string },
    ): Promise<{ rows: SavedView[] }> => {
      // Task #373: a fresh dispatch for this op id supersedes any
      // earlier in-flight op the admin cancelled. Clear the
      // cancellation marker so this attempt's eventual onError is
      // observed normally — otherwise a same-id race (admin cancels
      // V1, immediately re-saves V2, V2's POST fails before V1's)
      // would silently swallow V2's failure and lose the queued
      // retry.
      cancelledOpKeysRef.current.delete(syncOpId({ type: "upsert", input }));
      const r = await authFetch(`${API}/public-api/webhooks/saved-views`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...input.view,
          expectedUpdatedAt: input.expectedUpdatedAt,
        }),
      });
      if (r.status === 409) {
        const body = (await r.json().catch(() => ({}))) as {
          error?: string;
          name?: string;
          current?: SavedView;
        };
        const err = new Error(
          body.error === "stale_view"
            ? "stale_view"
            : body.error || "conflict",
        ) as Error & { code?: string; current?: SavedView; viewName?: string };
        err.code = body.error;
        err.current = body.current;
        err.viewName = body.name ?? input.view.name;
        throw err;
      }
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${r.status})`);
      }
      return r.json();
    },
    onSuccess: (data, vars) => {
      // Clear the `__optimistic` flag for the row we just saved BEFORE
      // merging in the server's response (Task #307). Otherwise the
      // merge would still see the local row as in-flight and prefer it
      // over the server's authoritative copy — keeping a stale local
      // watermark and corrupting the OCC token sent on the next save.
      // Other chips' optimistic flags are intentionally untouched so
      // their concurrent in-flight saves survive this round-trip
      // (Task #326: their queued retries must keep firing).
      const justSavedKey = SAVED_VIEW_KEY_OF(vars.view);
      setSavedViews((prev) => {
        const cleared = prev.map((v) =>
          SAVED_VIEW_KEY_OF(v) === justSavedKey
            ? { ...v, __optimistic: false }
            : v,
        );
        return mergeSavedViews(cleared, data.rows);
      });
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      // Task #326: clear ONLY this op from the queue — earlier failed
      // ops on different views must keep retrying.
      clearSyncOp({ type: "upsert", input: vars });
    },
    onError: (
      e: Error & { code?: string; current?: SavedView; viewName?: string },
      vars,
    ) => {
      if (e.code === "stale_view" && e.current) {
        // OCC collision (Task #307 + Task #334). Another tab (or
        // teammate, on a shared view) saved a newer copy of this chip
        // after we read it. Instead of silently rolling the admin's
        // edit back to the server's copy, capture both sides and
        // surface a "compare and pick" modal — the admin can review
        // exactly which fields differ and choose to keep their edit
        // (re-saved against the new watermark) or discard it for the
        // server's copy. We deliberately do NOT invalidate the saved-
        // views query here: refetching now would stomp the local
        // optimistic row before the admin has even seen the prompt,
        // so the chip would visually flip to the server's values
        // before the modal appears. The "Use theirs" path triggers
        // the refetch instead, and "Keep mine" issues a fresh upsert
        // whose onSuccess does the canonical merge.
        setStaleViewConflict({ pending: vars.view, current: e.current });
        // Task #345: seed merge choices to "mine" for every field
        // so a one-click "Save merged" without touching the toggles
        // matches the conservative "Keep mine" outcome. The actual
        // toggles render off this map; differing fields show both
        // sides with a per-row selector, agreeing fields just show
        // the shared value.
        setMergeChoices({
          sort: "mine",
          minMb: "mine",
          minRows: "mine",
          subUrlQuery: "mine",
        });
        toast({
          title: "View was updated elsewhere",
          description: `"${e.viewName ?? "View"}" changed in another tab — review the differences and pick which version to keep.`,
          variant: "destructive",
        });
        return;
      }
      if (e.code === "stale_view") {
        // Defensive fallback: server returned stale_view but did not
        // hand us a `current` row to diff against (older API shape, or
        // the row was deleted out from under us mid-flight). Fall
        // back to the pre-#334 behaviour — toast + reload — so the
        // admin still sees authoritative truth instead of being
        // stranded with a phantom save.
        // Also drop this op from the retry queue (Task #326) — re-
        // firing it would just collide again until the admin re-applies
        // their edit on top of fresh state.
        toast({
          title: "View was updated elsewhere",
          description: `"${e.viewName ?? "View"}" changed in another tab — your edit wasn't saved. Reloaded the latest version.`,
          variant: "destructive",
        });
        qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
        clearSyncOp({ type: "upsert", input: vars });
        return;
      }
      // Task #301: for *transient* failures (network, 5xx, etc) keep
      // the optimistic local insert visible so the admin can keep
      // working, surface a quiet inline indicator next to the
      // saved-views label, and retry on backoff. We deliberately don't
      // invalidate the query here — invalidating would refetch
      // authoritative server truth and silently roll back the local
      // insert, which is exactly the cross-device sync gap we're
      // trying to make visible.
      noteSyncFailure({ type: "upsert", input: vars });
    },
  });
  // Wholesale replace mutation: used by the "Manage views" dialog so a
  // batch of renames + reorders lands atomically server-side. Sending
  // the dialog's full ordered list (rather than diffing) avoids tricky
  // edge cases like swap-renames (A→B and B→A in the same Save).
  const replaceViewsMut = useMutation({
    mutationFn: (views: SavedView[]) => {
      // Task #373: see upsertViewMut.mutationFn — a fresh replace
      // dispatch supersedes any earlier cancelled in-flight replace.
      cancelledOpKeysRef.current.delete(syncOpId({ type: "replace", views }));
      return jsonFetch<{ rows: SavedView[] }>(
        "/public-api/webhooks/saved-views",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ replace: true, views }),
        },
      );
    },
    onSuccess: (data, views) => {
      // Merge so any unrelated in-flight optimistic edit on a chip
      // not present in the replace payload (e.g. a shared chip a
      // different code path is currently saving) survives this
      // mutation's round-trip (Task #307).
      setSavedViews((prev) => mergeSavedViews(prev, data.rows));
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      // Task #326: clear ONLY the replace op — concurrent failed
      // upsert/delete/sharedPref ops keep retrying.
      clearSyncOp({ type: "replace", views });
    },
    onError: (_e: Error, views) => {
      // Same Task #301 rationale as upsertViewMut.onError above:
      // keep the optimistic local rename/reorder visible and let the
      // backoff retry catch the server back up.
      noteSyncFailure({ type: "replace", views });
    },
  });
  // Task #614 — companion mutation: posts the one-shot undo token
  // returned by the chip-row DELETE so the just-deleted saved view
  // can be restored within the recovery window. Mirrors the
  // `undoClearDefaultViewHistoryMut` shape so the two recovery
  // flows on this page read consistently. Failure-mode mapping
  // (410 expired/consumed/not_yours, 409 name_taken) lines up with
  // the server's discriminated error contract for
  // POST /saved-views/undo.
  const undoDeleteSavedViewMut = useMutation({
    mutationFn: (undoToken: string) =>
      jsonFetch<{ ok: true; scope: "user" | "org"; name: string }>(
        "/public-api/webhooks/saved-views/undo",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: undoToken }),
        },
      ),
    onSuccess: (data) => {
      // The pending-delete tombstone for this row is normally only
      // released by the post-DELETE refetch effect once it observes
      // the row absent (Task #339). On undo we want the restored
      // chip to appear *immediately* in the next merged refetch — if
      // we leave the tombstone in place, mergeSavedViews would
      // filter the just-restored row back out until its 10s safety
      // timer fires, briefly making it look like the undo failed.
      // Release first, *then* invalidate so the in-flight refetch
      // sees a clean slate.
      releasePendingDeleteTombstone(`${data.name}|${data.scope}`);
      // Refetch the saved-views list so the restored chip slots
      // back into its original position (the server preserved
      // `sort_order` in the staging snapshot).
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      toast({
        title: "Saved view restored",
        description:
          data.scope === "org"
            ? `Brought back the shared chip “${data.name}”.`
            : `Brought back “${data.name}”.`,
      });
    },
    onError: (e: Error) => {
      // jsonFetch surfaces the server's `error` code as the Error
      // message, so we exact-match each known failure code to a
      // tailored line and fall back to the raw message otherwise
      // (network blip, 5xx, etc).
      let description = e.message;
      if (e.message === "undo_expired") {
        description =
          "The undo window has expired — that chip is gone for good.";
      } else if (e.message === "undo_consumed") {
        // Covers both "already restored" (likely from a second tab)
        // and "this token was never staged" (typo / stale link).
        description =
          "That undo has already been used (or the link is no longer valid). The chip row is up to date.";
      } else if (e.message === "undo_not_yours") {
        description =
          "That undo link belongs to a different admin and can't be used from this account.";
      } else if (e.message === "undo_name_taken") {
        // Edge case: the admin re-saved a chip with the same name
        // before clicking Undo. The server refuses rather than
        // silently overwriting the freshly-saved chip.
        description =
          "A chip with that name already exists again — rename it first if you still want the original back.";
      }
      toast({
        title: "Couldn't undo the delete",
        description,
        variant: "destructive",
      });
    },
  });
  const deleteViewMut = useMutation({
    mutationFn: ({ name, scope }: { name: string; scope: "user" | "org" }) => {
      // Task #373: see upsertViewMut.mutationFn — a fresh delete
      // dispatch supersedes any earlier cancelled in-flight delete.
      cancelledOpKeysRef.current.delete(
        syncOpId({ type: "delete", name, scope }),
      );
      // Task #614: the DELETE response now carries an `undoToken`
      // (or null when the row was already gone). The toast in
      // onSuccess wires that token into the shared
      // <UndoCountdownAction /> so admins who reflexively confirmed
      // the row's X get the same recovery affordance as the
      // Default-view history clear flow.
      return jsonFetch<{ ok: true; undoToken: string | null }>(
        `/public-api/webhooks/saved-views/${encodeURIComponent(name)}${
          scope === "org" ? "?scope=org" : ""
        }`,
        { method: "DELETE" },
      );
    },
    // Tombstone the row's key the moment a DELETE is dispatched
    // (Task #335). `onMutate` runs synchronously before the request
    // goes out, so any saved-views refetch that *was already in flight*
    // and lands while we're waiting on the server will be filtered by
    // `mergeSavedViews` instead of resurrecting the chip we just told
    // the server to remove. The tombstone is now released by the
    // refetch-observation effect (Task #339) — not on `onSettled` —
    // so a slow background refetch that lands in the gap between the
    // DELETE confirming and the post-invalidate refetch arriving can
    // no longer momentarily resurrect the chip.
    onMutate: (vars) => {
      addPendingDeleteTombstone(`${vars.name}|${vars.scope}`);
    },
    onSuccess: (data, vars) => {
      // Optimistic local trim; the invalidate below re-syncs the truth.
      // Other rows' __optimistic flags are intentionally preserved so a
      // concurrent in-flight save on a different chip survives this
      // round-trip (Task #326).
      setSavedViews((prev) =>
        prev.filter(
          (v) => !(v.name === vars.name && (v.scope ?? "user") === vars.scope),
        ),
      );
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      // Task #326: clear ONLY this delete op — earlier failed ops on
      // other views must keep retrying.
      clearSyncOp({ type: "delete", name: vars.name, scope: vars.scope });
      // Task #614 — wrap a recovery toast around the delete when the
      // server staged an undo token. Reuses the same shared
      // <UndoCountdownAction /> the Default-view history clear flow
      // uses so both destructive admin actions on this page share
      // one "Undo (Ns) → Expired" affordance. The visible
      // countdown's auto-dismiss is sized to UNDO_TOAST_DISMISS_MS,
      // which the server also uses for the staging row's
      // expires_at — so a click on the Expired second 410s rather
      // than appearing to half-work.
      if (data.undoToken) {
        const undoToken = data.undoToken;
        const t = toast({
          title:
            vars.scope === "org"
              ? "Shared view deleted"
              : "Saved view deleted",
          description: `Removed “${vars.name}”.`,
          action: (
            <UndoCountdownAction
              seconds={UNDO_COUNTDOWN_SECONDS}
              dismissMs={UNDO_TOAST_DISMISS_MS}
              altText={`Undo deleting the saved view ${vars.name}`}
              onUndo={() => {
                t.dismiss();
                undoDeleteSavedViewMut.mutate(undoToken);
              }}
              onDismiss={() => t.dismiss()}
              testId={`button-undo-delete-saved-view-${vars.scope}`}
            />
          ),
        });
      }
    },
    onError: (_e: Error, vars) => {
      // The DELETE failed, so the row is still alive on the server.
      // Release the tombstone immediately (Task #339) — keeping it set
      // would silently filter the chip out of the next refetch even
      // though the server still has it. Task #301 then queues a
      // backoff retry instead of toasting; the chip stays on screen
      // (delete is non-optimistic) until that retry actually lands,
      // which is the right UX — the admin can see what's still pending.
      releasePendingDeleteTombstone(`${vars.name}|${vars.scope}`);
      noteSyncFailure({ type: "delete", name: vars.name, scope: vars.scope });
    },
  });
  // Release pending-delete tombstones once a saved-views refetch
  // actually lands without the deleted row (Task #339). `dataUpdatedAt`
  // bumps every time the query resolves with fresh server data, so it
  // is the right signal to look at — `data` itself is referentially
  // stable when the new payload deep-equals the previous one. Until a
  // refetch's payload omits the row, the tombstone stays set, which is
  // the whole point: a stale in-flight refetch that still carries the
  // row keeps getting filtered by `mergeSavedViews`. The safety-net
  // timer registered in `addPendingDeleteTombstone` bounds how long a
  // tombstone can linger if that refetch never arrives (e.g. the
  // invalidate was suppressed, or the post-invalidate refetch errors).
  useEffect(() => {
    const data = savedViewsQuery.data?.rows;
    if (!data) return;
    if (pendingDeleteKeysRef.current.size === 0) return;
    const presentKeys = new Set(data.map(SAVED_VIEW_KEY_OF));
    for (const k of [...pendingDeleteKeysRef.current]) {
      if (!presentKeys.has(k)) releasePendingDeleteTombstone(k);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedViewsQuery.dataUpdatedAt]);

  // Bulk reorder for the caller's pinned shared chips (Task #319).
  // The body is the desired final order of pinned chip names; the
  // server renumbers `pin_sort_order` accordingly. Used by the Manage
  // views dialog so a fresh order lands atomically alongside the
  // personal renames/reorders.
  const reorderPinnedSharedMut = useMutation({
    mutationFn: ({ names }: { names: string[]; rollbackSharedOrder: string[] }) =>
      jsonFetch<{ rows: SavedView[] }>(
        "/public-api/webhooks/saved-views/shared-prefs-order",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ names }),
        },
      ),
    onSuccess: (data) => {
      // Merge so a concurrent in-flight optimistic edit on an
      // unrelated chip (Task #326) survives this round-trip rather
      // than being clobbered by the server's wholesale snapshot.
      setSavedViews((prev) => mergeSavedViews(prev, data.rows));
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      // Task #331: confirm the pinned reorder actually landed on the
      // server. The Manage views dialog's immediate "Views updated"
      // toast only covers the personal renames/reorder — the pinned
      // round-trip is async, so it gets its own confirmation here.
      toast({ title: "Pinned order updated" });
    },
    onError: (e: Error, vars) => {
      // Task #331: roll back ONLY the optimistic shared-pin reshuffle
      // so the chip row matches the server's actual pin order, then
      // surface the failure. We deliberately leave personal chips
      // untouched — replaceViewsMut owns that state and may already
      // have applied the server's authoritative personal list by the
      // time we land here; clobbering with a pre-save snapshot would
      // briefly revert good personal updates until the refetch
      // catches up.
      setSavedViews((prev) => {
        const sharedRank = new Map(
          vars.rollbackSharedOrder.map((name, i) => [name, i] as const),
        );
        const personal = prev.filter((v) => (v.scope ?? "user") === "user");
        const sharedRestored = prev
          .filter((v) => (v.scope ?? "user") === "org")
          .slice()
          .sort((a, b) => {
            const aRank = sharedRank.has(a.name)
              ? sharedRank.get(a.name)!
              : Number.MAX_SAFE_INTEGER;
            const bRank = sharedRank.has(b.name)
              ? sharedRank.get(b.name)!
              : Number.MAX_SAFE_INTEGER;
            return aRank - bRank;
          });
        const restored = [...personal, ...sharedRestored];
        writeLS(
          SUB_SAVED_VIEWS_KEY,
          restored.length === 0 ? null : JSON.stringify(restored),
        );
        return restored;
      });
      toast({
        title: "Couldn't reorder pinned views",
        description: e.message,
        variant: "destructive",
      });
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
    },
  });

  // Per-user prefs for shared chips (Task #312): pin to the front of
  // your row, or hide one you don't care about. Both flags are
  // independent and scoped to the calling admin — the underlying
  // shared row (and every teammate's view of it) is left alone.
  const sharedPrefMut = useMutation({
    mutationFn: ({ name, pinned, hidden, hideReason }: {
      name: string; pinned?: boolean; hidden?: boolean;
      // Task #451: optional one-line "why" supplied via the chip's
      // hide popover. Only meaningful on hide=true; ignored by the
      // server on pin-only and unhide writes (the upsert helper
      // preserves or clears the column accordingly), but plumbed
      // through every code path so a queued retry round-trip
      // captures the same rationale the admin originally typed.
      hideReason?: string | null;
    }) => {
      // Task #373: see upsertViewMut.mutationFn — a fresh shared-pref
      // dispatch supersedes any earlier cancelled in-flight pref op
      // for the same chip + flags shape.
      cancelledOpKeysRef.current.delete(
        syncOpId({ type: "sharedPref", name, pinned, hidden }),
      );
      const body: Record<string, unknown> = {};
      if (pinned !== undefined) body.pinned = pinned;
      if (hidden !== undefined) body.hidden = hidden;
      // Send the rationale only when the admin actually typed one for
      // this hide. Skipping the textarea (`hideReason` undefined) keeps
      // the field off the wire so the server falls back to the upsert
      // helper's "no caller-supplied reason → write NULL" branch on a
      // fresh hide. Explicit null also writes NULL.
      if (hideReason !== undefined) body.hideReason = hideReason;
      return jsonFetch<{ rows: SavedView[] }>(
        `/public-api/webhooks/saved-views/shared-prefs/${encodeURIComponent(name)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
    },
    onSuccess: (data, vars) => {
      // Merge so a different chip's in-flight optimistic save isn't
      // overwritten by this pin/hide round-trip (Task #307).
      setSavedViews((prev) => mergeSavedViews(prev, data.rows));
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      // Also bust the hider drill-down cache for this chip — the
      // popover keys on (viewName, count) so a fresh hide whose
      // count delta hasn't propagated yet would otherwise render a
      // stale list. Cheap broad invalidate (one chip's drill-down
      // is small) keeps the popover honest after every pref write.
      qc.invalidateQueries({
        queryKey: ["public-api-webhooks-saved-view-hiders", vars.name],
      });
      // Task #326: clear ONLY this op — concurrent failed saves on
      // other chips must keep retrying.
      clearSyncOp({
        type: "sharedPref",
        name: vars.name,
        pinned: vars.pinned,
        hidden: vars.hidden,
        hideReason: vars.hideReason,
      });
    },
    onError: (_e: Error, vars) => {
      // Task #301: same backoff-retry treatment as the other saved-
      // views sync mutations.
      noteSyncFailure({
        type: "sharedPref",
        name: vars.name,
        pinned: vars.pinned,
        hidden: vars.hidden,
        hideReason: vars.hideReason,
      });
    },
  });

  // Per-chip "notify me when admins hide this" toggle (Task #404).
  // Author-only — the chip controls only render the button when the
  // caller is the chip's original author, and the route layer
  // re-enforces that on the server. We deliberately do NOT enrol
  // this in the offline sync queue: it's an opt-out preference for a
  // best-effort notification, so a transient failure on toggle is
  // fine to surface as a one-shot toast and let the admin retry —
  // queueing it would risk re-firing a stale toggle long after the
  // admin has left the page, which would be more confusing than a
  // missed toast. The optimistic update keeps the chip controls
  // responsive; the onError rollback puts the previous value back if
  // the server rejects.
  const notifyOnHideMut = useMutation({
    mutationFn: ({ name, notifyOnHide }: {
      name: string; notifyOnHide: boolean;
    }) =>
      jsonFetch<{ rows: SavedView[] }>(
        `/public-api/webhooks/saved-views/notify-on-hide/${encodeURIComponent(name)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notifyOnHide }),
        },
      ),
    onMutate: ({ name, notifyOnHide }) => {
      // Optimistic flip on the matching org-shared row so the icon
      // updates instantly. Snapshot the prior value so onError can
      // restore it without a refetch round-trip.
      let prior: boolean | undefined;
      setSavedViews((prev) =>
        prev.map((row) => {
          if (row.name !== name || (row.scope ?? "user") !== "org") return row;
          prior = row.notifyOnHide;
          return { ...row, notifyOnHide };
        }),
      );
      return { prior };
    },
    onSuccess: (data) => {
      setSavedViews((prev) => mergeSavedViews(prev, data.rows));
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
    },
    onError: (
      _e: Error,
      vars,
      ctx: { prior?: boolean } | undefined,
    ) => {
      // Restore the previous value on the optimistic row so the icon
      // doesn't lie about server state. We re-apply the snapshot
      // rather than refetching to avoid a flash of stale chip data.
      const prior = ctx?.prior;
      setSavedViews((prev) =>
        prev.map((row) =>
          row.name === vars.name && (row.scope ?? "user") === "org"
            ? { ...row, notifyOnHide: prior }
            : row,
        ),
      );
      toast({
        title: "Couldn't update notification preference",
        description: `We couldn't save your "notify on hide" change for "${vars.name}". Please try again.`,
        variant: "destructive",
      });
    },
  });

  // Task #461 — bulk variant of `notifyOnHideMut`. Used by the new
  // "Heads-up notifications" pane so an author who publishes lots of
  // shared chips can opt many of them in/out in a single round-trip
  // instead of clicking through the per-chip Bell on each one. Same
  // optimistic-merge pattern as the per-chip mutation; on success we
  // reconcile against the server's refreshed saved-views list (the
  // route echoes the full list, mirroring the per-chip endpoint) so a
  // partially-applied bulk (some chips skipped because the caller
  // wasn't the author) lands cleanly without a separate refetch.
  const notifyOnHideBulkMut = useMutation({
    mutationFn: ({ names, notifyOnHide }: {
      names: string[]; notifyOnHide: boolean;
    }) =>
      jsonFetch<{
        rows: SavedView[];
        updated: string[];
        skipped: string[];
      }>(
        "/public-api/webhooks/saved-views/notify-on-hide-bulk",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ names, notifyOnHide }),
        },
      ),
    onSuccess: (data, vars) => {
      setSavedViews((prev) => mergeSavedViews(prev, data.rows));
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      const n = data.updated.length;
      if (n === 0) {
        toast({
          title: "No chips updated",
          description:
            "None of the selected chips were yours to change. They may have been unshared or transferred.",
        });
        return;
      }
      toast({
        title: vars.notifyOnHide
          ? `Heads-ups enabled on ${n} chip${n === 1 ? "" : "s"}`
          : `Heads-ups muted on ${n} chip${n === 1 ? "" : "s"}`,
        description: data.skipped.length > 0
          ? `${data.skipped.length} chip${data.skipped.length === 1 ? " was" : "s were"} skipped (not yours, or unshared in another tab).`
          : undefined,
      });
    },
    onError: (e: Error) => {
      toast({
        title: "Couldn't update notifications",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  // Task #461 — caller's user-level "notify on hide" default. Brand-
  // new shared chips the caller publishes inherit this on insert, so
  // an author can flip the default to OFF and stop having to remember
  // to mute each chip individually. Read once on mount; the PUT
  // mutation refreshes the cached value via `qc.setQueryData` so the
  // switch reflects the server's response without a refetch.
  const notifyOnHideDefaultQuery = useQuery<{ notifyOnHide: boolean }>({
    queryKey: ["public-api-webhooks-saved-views-notify-on-hide-default"],
    queryFn: () =>
      jsonFetch<{ notifyOnHide: boolean }>(
        "/public-api/webhooks/saved-views/notify-on-hide-default",
      ),
    // Stale-time long enough that flipping the switch in another tab
    // doesn't immediately invalidate this one's optimistic value, but
    // short enough that a logout/relogin re-reads the server state.
    staleTime: 60_000,
  });
  const notifyOnHideDefaultMut = useMutation({
    mutationFn: (notifyOnHide: boolean) =>
      jsonFetch<{ notifyOnHide: boolean }>(
        "/public-api/webhooks/saved-views/notify-on-hide-default",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notifyOnHide }),
        },
      ),
    onMutate: (next) => {
      // Optimistic flip on the cached default so the switch is
      // responsive even on a slow network. Snapshot the prior value
      // so onError can roll back without a refetch round-trip.
      const prior = qc.getQueryData<{ notifyOnHide: boolean }>([
        "public-api-webhooks-saved-views-notify-on-hide-default",
      ]);
      qc.setQueryData(
        ["public-api-webhooks-saved-views-notify-on-hide-default"],
        { notifyOnHide: next },
      );
      return { prior };
    },
    onSuccess: (data) => {
      qc.setQueryData(
        ["public-api-webhooks-saved-views-notify-on-hide-default"],
        data,
      );
    },
    onError: (e: Error, _vars, ctx) => {
      if (ctx?.prior) {
        qc.setQueryData(
          ["public-api-webhooks-saved-views-notify-on-hide-default"],
          ctx.prior,
        );
      }
      toast({
        title: "Couldn't update default",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  // Task #408: bulk pin/hide toggle for shared chips. Used by the
  // chip-row "Unhide all" affordance so an admin who over-pruned can
  // repopulate the row in a single round-trip instead of N parallel
  // PUTs. The endpoint applies the toggle inside one transaction and
  // returns the refreshed saved-views list once, so we can disable
  // the button against this single in-flight mutation rather than
  // juggling N per-chip pending states.
  //
  // Task #615: the unhide path now also returns a one-shot `undoToken`
  // + the prior hidden snapshot so we can wrap the success toast
  // around an UndoCountdownAction (the same shared component the
  // Default-view history clear uses), giving admins a recovery
  // window before the bulk repopulation becomes permanent. Fields
  // are null on the hide path AND on a no-op unhide (every requested
  // chip was already visible) so the UI suppresses the Undo button
  // rather than dangling one that would no-op.
  const undoSharedPrefBulkMut = useMutation({
    mutationFn: (undoToken: string) =>
      jsonFetch<{ ok: true; restored: number; rows: SavedView[] }>(
        "/public-api/webhooks/saved-views/shared-prefs-bulk/undo",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: undoToken }),
        },
      ),
    onSuccess: (data) => {
      setSavedViews((prev) => mergeSavedViews(prev, data.rows));
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      toast({
        title: "Hidden shared views restored",
        description:
          data.restored === 1
            ? "Re-hid 1 shared chip."
            : `Re-hid ${data.restored} shared chips.`,
      });
    },
    onError: (e: Error) => {
      // jsonFetch surfaces the server's `error` code as the Error
      // message, so we exact-match each known 410 code to a tailored
      // line and fall back to the raw message for anything else
      // (network blip, 5xx, etc). Same three-way mapping as the
      // Default-view history undo (Task #540) so both recovery
      // flows on this page read consistently.
      let description = e.message;
      if (e.message === "undo_expired") {
        description =
          "The undo window has expired — those chips are visible for good now.";
      } else if (e.message === "undo_consumed") {
        description =
          "That undo has already been used (or the link is no longer valid). The chip row is up to date.";
      } else if (e.message === "undo_not_yours") {
        description =
          "That undo link belongs to a different admin and can't be used from this account.";
      }
      toast({
        title: "Couldn't undo the bulk unhide",
        description,
        variant: "destructive",
      });
    },
  });
  const sharedPrefBulkMut = useMutation({
    mutationFn: ({ names, hidden }: { names: string[]; hidden: boolean }) => {
      // Task #467: same fresh-dispatch supersedes-cancellation rule
      // as the per-chip sharedPrefMut — clear any cancellation marker
      // for this bulk op id so a freshly re-clicked Unhide all whose
      // POST fails before the older cancelled one's onError lands
      // doesn't get its failure swallowed.
      cancelledOpKeysRef.current.delete(
        syncOpId({ type: "sharedPrefBulk", names, hidden }),
      );
      return jsonFetch<{
        rows: SavedView[];
        // Task #615: only populated on the unhide path (see service
        // comments). Optional on the wire so the hide path's older-
        // shape response continues to deserialize cleanly.
        undoToken?: string | null;
        // Task #466: per-name breakdown returned by the bulk endpoint
        // — `updated` is the chips actually toggled, `skipped` is the
        // chips whose org-shared row no longer resolves in this org
        // (most commonly: a teammate unshared the chip between
        // dialog-open and click). Optional for backwards compat with
        // any still-cached response from before the partial-success
        // toast landed. Used below to surface a partial-success toast
        // when at least one requested chip didn't actually come back.
        updated?: string[];
        skipped?: string[];
      }>(
        "/public-api/webhooks/saved-views/shared-prefs-bulk",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ names, hidden }),
        },
      );
    },
    onSuccess: (data, variables) => {
      // Same merge pattern as the per-chip sharedPrefMut: a different
      // chip's in-flight optimistic save survives this snapshot
      // instead of being clobbered.
      setSavedViews((prev) => mergeSavedViews(prev, data.rows));
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
      // Task #467: clear ONLY this bulk op from the queue so a
      // concurrently-failing per-chip retry keeps firing on its own
      // backoff. The id is keyed on hide-vs-unhide direction (see
      // syncOpId), matching whatever was queued by an earlier
      // failure on the same direction.
      clearSyncOp({
        type: "sharedPrefBulk",
        names: variables.names,
        hidden: variables.hidden,
      });
      // Task #615: surface the recovery toast only on the unhide
      // path AND only when the server actually staged an undo token
      // (i.e. at least one chip was actually hidden before the
      // click). The hide path keeps its previous silent behaviour
      // because the chip-row UX has no symmetric "Hide all" toast
      // to attach an Undo to, and a noop-unhide (nothing to
      // restore) deliberately suppresses the toast so admins don't
      // see a button that would 410.
      if (variables.hidden === false) {
        // Task #466 — partial-success accounting for chip-row "Unhide
        // all". The bulk endpoint resolves names against the org's
        // current shared rows in one transaction, so any names that
        // didn't resolve come back in `skipped` rather than failing
        // the whole call (most common cause: a teammate unshared the
        // chip between dialog-open and click; another is a transient
        // race against the saved-views cache). To preserve the task
        // brief's "failures still flow through the existing queued-
        // retry plumbing" contract, we re-enqueue each skipped name
        // via `noteSyncFailure` as a per-chip `sharedPref` op. That's
        // the same queue the per-row Unhide button uses on failure,
        // so the retry/backoff useEffect below picks them up
        // automatically and there's no double dispatch (we don't
        // also fire `sharedPrefMut.mutateAsync` ourselves — pushing
        // to the queue is the single, canonical way to enter the
        // backoff ladder). When a queued retry eventually succeeds
        // (e.g. the chip was reshared, or the race resolved), its
        // own onSuccess clears the queue entry; when it permanently
        // fails the existing sync-status indicator surfaces it.
        const requested = variables.names.length;
        const skipped = Array.isArray(data.skipped) ? data.skipped : [];
        const updated = Array.isArray(data.updated) ? data.updated : [];
        const restoredCount =
          updated.length > 0
            ? updated.length
            : Math.max(requested - skipped.length, 0);
        const queuedCount = skipped.length;
        for (const name of skipped) {
          noteSyncFailure({
            type: "sharedPref",
            name,
            hidden: false,
          });
        }
        // All-success path is silent (the chip row repopulating is
        // the feedback). Only surface a toast when at least one
        // chip was skipped.
        if (queuedCount === 0) {
          return;
        }
        const undoToken = data.undoToken;
        const t = toast({
          title: `Restored ${restoredCount} of ${requested} hidden shared views`,
          description:
            queuedCount === 1
              ? "1 chip will retry automatically."
              : `${queuedCount} chips will retry automatically.`,
          // Undo only attaches when the server staged a recovery
          // snapshot (i.e. at least one chip was unhidden).
          action: undoToken ? (
            <UndoCountdownAction
              seconds={UNDO_COUNTDOWN_SECONDS}
              dismissMs={UNDO_TOAST_DISMISS_MS}
              altText="Undo unhiding all shared views"
              onUndo={() => {
                t.dismiss();
                undoSharedPrefBulkMut.mutate(undoToken);
              }}
              onDismiss={() => t.dismiss()}
              testId="button-undo-unhide-all-shared-views"
            />
          ) : undefined,
        });
      }
    },
    onError: (_e: Error, variables) => {
      // Task #467: enrol the bulk shared-prefs failure in the same
      // queued retry / backoff plumbing the per-chip sync ops use,
      // instead of surfacing a one-shot destructive toast that
      // forces the admin to re-click "Unhide all" by hand. The
      // backoff useEffect re-fires this from the queue with the
      // same (names, hidden) payload, and the inline sync indicator
      // / "Retry now" affordance / Cancel popover all flow through
      // the same code paths the per-chip ops do.
      noteSyncFailure({
        type: "sharedPrefBulk",
        names: variables.names,
        hidden: variables.hidden,
      });
    },
  });

  // Task #325: disabled state for the "Retry now" affordance. True
  // whenever any of the saved-views mutations is mid-flight, so the
  // link visibly grays out while a queued retry round-trip is
  // pending. Combined with the synchronous ref guard below, a rapid
  // double-click can't queue a duplicate request even if React
  // hasn't rendered the new disabled state between the two clicks.
  // Task #467: includes sharedPrefBulkMut so the bulk "Unhide all"
  // round-trip disables the manual retry link the same way the per-
  // chip mutations do.
  const isSavedViewSyncRetrying =
    upsertViewMut.isPending ||
    replaceViewsMut.isPending ||
    deleteViewMut.isPending ||
    sharedPrefMut.isPending ||
    sharedPrefBulkMut.isPending;
  // Task #401: ids of the queued saved-views sync ops whose mutation
  // is currently mid-flight. The Details popover (added by Task #373)
  // listed every queued op but didn't show *which* row corresponded
  // to the in-flight HTTP request — a guess admins had to make when
  // two or more ops were stuck retrying. Surfacing the in-flight set
  // also clarifies that the Cancel button on the in-flight row can't
  // actually abort the network call, only suppress its eventual
  // failure handler from re-queueing the op.
  //
  // Task #458: the queue runner (the backoff useEffect and the
  // Retry-now click handler) now tracks in-flight op ids itself, in
  // the `inFlightDispatchIds` state below. Deriving the set purely
  // from each TanStack Query mutation hook's `.variables` was wrong
  // when two same-type ops fired in parallel — the hook only tracks
  // ONE call's variables at a time, so a back-to-back `mutateAsync`
  // on the same hook (e.g. two queued upserts dispatched by Retry
  // now) replaced `.variables` with the latest dispatch's input and
  // only the latest row would light up, even though both POSTs were
  // genuinely in flight. The dispatch path now wraps each call in a
  // "set the id, clear it on settle" pair so the popover can render
  // the full live set. We also keep the `.variables`-derived set as
  // a belt-and-braces fallback for any code path (or future caller)
  // that bypasses the queue runner — e.g. a direct, non-queued
  // mutate from a click handler — so its row still flags correctly.
  const [inFlightDispatchIds, setInFlightDispatchIds] = useState<Set<string>>(
    () => new Set<string>(),
  );
  // Add the op id to the in-flight set just before dispatch. Uses a
  // functional setState so two parallel dispatches in the same tick
  // can both register without one stomping the other's update.
  const markSyncOpInFlight = useCallback((id: string) => {
    setInFlightDispatchIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);
  // Clear the op id from the in-flight set once its mutation settles
  // (success or failure). Idempotent: a duplicate clear from a stray
  // onSettled (or a race with the success-path queue clear) is a
  // harmless no-op.
  const unmarkSyncOpInFlight = useCallback((id: string) => {
    setInFlightDispatchIds((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);
  const inFlightSyncOpIds = useMemo<Set<string>>(() => {
    const ids = new Set<string>(inFlightDispatchIds);
    if (upsertViewMut.isPending && upsertViewMut.variables) {
      ids.add(syncOpId({ type: "upsert", input: upsertViewMut.variables }));
    }
    if (replaceViewsMut.isPending && replaceViewsMut.variables) {
      ids.add(syncOpId({ type: "replace", views: replaceViewsMut.variables }));
    }
    if (deleteViewMut.isPending && deleteViewMut.variables) {
      ids.add(
        syncOpId({
          type: "delete",
          name: deleteViewMut.variables.name,
          scope: deleteViewMut.variables.scope,
        }),
      );
    }
    if (sharedPrefMut.isPending && sharedPrefMut.variables) {
      ids.add(
        syncOpId({
          type: "sharedPref",
          name: sharedPrefMut.variables.name,
          pinned: sharedPrefMut.variables.pinned,
          hidden: sharedPrefMut.variables.hidden,
        }),
      );
    }
    // Task #467: same `.variables`-derived fallback for the bulk op,
    // so a direct (non-queued) Unhide all click still flags the
    // matching queued row in the popover while its round-trip is in
    // flight.
    if (sharedPrefBulkMut.isPending && sharedPrefBulkMut.variables) {
      ids.add(
        syncOpId({
          type: "sharedPrefBulk",
          names: sharedPrefBulkMut.variables.names,
          hidden: sharedPrefBulkMut.variables.hidden,
        }),
      );
    }
    return ids;
    // syncOpId is a stable closure over the component scope; the
    // mutations' isPending + variables drive recomputation alongside
    // the queue-runner-tracked set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    inFlightDispatchIds,
    upsertViewMut.isPending,
    upsertViewMut.variables,
    replaceViewsMut.isPending,
    replaceViewsMut.variables,
    deleteViewMut.isPending,
    deleteViewMut.variables,
    sharedPrefMut.isPending,
    sharedPrefMut.variables,
    sharedPrefBulkMut.isPending,
    sharedPrefBulkMut.variables,
  ]);
  // Synchronous "manual retry just fired, wait for the round-trip
  // before allowing another one" guard. Set in the click handler the
  // moment the first mutation is dispatched, cleared once every
  // dispatched mutation has settled. We need a ref (not a state) so a
  // second click landing in the same tick — before React has had a
  // chance to flush the isPending → disabled re-render — still sees
  // the in-flight signal and returns early.
  const retryNowInFlightRef = useRef(false);
  // Click handler for the "Retry now" link. Resets attempts to 0 on
  // every queued op (so a fresh post-click failure starts the backoff
  // ladder over from the bottom) and dispatches each queued op
  // immediately via mutateAsync — bypassing the up-to-60s backoff
  // setTimeout. The setPendingSyncOps state change re-runs the
  // backoff useEffect, whose cleanup cancels the in-flight setTimeout
  // so the auto-retry doesn't fire a duplicate alongside the manual
  // one. While the round-trip is pending, both `disabled` (driven by
  // isSavedViewSyncRetrying once React renders) and the
  // retryNowInFlightRef (synchronous, blocks even pre-render
  // double-clicks) prevent another retry from being queued.
  const retrySavedViewsSyncNow = () => {
    if (
      pendingSyncOps.length === 0 ||
      isSavedViewSyncRetrying ||
      retryNowInFlightRef.current
    ) {
      return;
    }
    retryNowInFlightRef.current = true;
    // Snapshot the queue before resetting attempts: we need the
    // original ops to dispatch, and the state update below races
    // with the synchronous mutate dispatches — work off a stable
    // local copy so neither path sees a half-updated queue.
    const opsToFire = pendingSyncOps.slice();
    setPendingSyncOps((prev) =>
      prev.every((q) => q.attempts === 0)
        ? prev
        : prev.map((q) => (q.attempts === 0 ? q : { ...q, attempts: 0 })),
    );
    const promises: Promise<unknown>[] = [];
    for (const queued of opsToFire) {
      const op = queued.op;
      // Task #458: register the queued op's id as in-flight before
      // dispatch and clear it once the round-trip settles, so the
      // popover badge reflects every parallel dispatch — not just
      // the latest one each useMutation hook is tracking via
      // `.variables`. The `finally` runs after `.catch`, so a
      // failed retry still clears its in-flight marker.
      const opId = queued.id;
      markSyncOpInFlight(opId);
      const clearInFlight = () => unmarkSyncOpInFlight(opId);
      switch (op.type) {
        case "upsert":
          // .catch on each mutateAsync: errors flow through the
          // mutation's onError (which calls noteSyncFailure to
          // re-arm the backoff queue) — we just need Promise.all
          // to resolve so the in-flight ref clears, even if some
          // of the dispatched retries fail.
          promises.push(
            upsertViewMut
              .mutateAsync(op.input)
              .catch(() => {})
              .finally(clearInFlight),
          );
          break;
        case "replace":
          promises.push(
            replaceViewsMut
              .mutateAsync(op.views)
              .catch(() => {})
              .finally(clearInFlight),
          );
          break;
        case "delete":
          promises.push(
            deleteViewMut
              .mutateAsync({ name: op.name, scope: op.scope })
              .catch(() => {})
              .finally(clearInFlight),
          );
          break;
        case "sharedPref":
          promises.push(
            sharedPrefMut
              .mutateAsync({
                name: op.name,
                pinned: op.pinned,
                hidden: op.hidden,
                // Task #451: replay the same rationale the admin
                // originally typed so the queued retry round-trip
                // doesn't silently downgrade a hide-with-reason into
                // a hide-without-reason against the column.
                hideReason: op.hideReason,
              })
              .catch(() => {})
              .finally(clearInFlight),
          );
          break;
        case "sharedPrefBulk":
          // Task #467: replay the bulk shared-prefs payload byte-for-
          // byte so a manual Retry now fires the same (names, hidden)
          // request the failed click originally sent.
          promises.push(
            sharedPrefBulkMut
              .mutateAsync({ names: op.names, hidden: op.hidden })
              .catch(() => {})
              .finally(clearInFlight),
          );
          break;
      }
    }
    Promise.all(promises).finally(() => {
      retryNowInFlightRef.current = false;
    });
  };

  // Backoff retry for EVERY queued saved-views sync op (Task #326,
  // building on Task #301). Each queued op gets its own timer with a
  // delay derived from its own attempt counter so a stable failure on
  // op A doesn't starve a fresher op B (and vice versa). Each timer is
  // capped at 60s so a permanently failing API doesn't burn cycles.
  // When a mutation succeeds, its onSuccess clears just that op from
  // the queue; the array reference change here cancels and reschedules
  // the surviving timers — those keep their `attempts` so their delays
  // stay correct.
  //
  // Task #325: the cleanup-on-deps-change behaviour is what makes the
  // manual "Retry now" affordance work cleanly. When the click handler
  // calls setPendingSyncOps to reset attempts to 0, this effect re-
  // runs and the cleanup cancels any in-flight setTimeout — so the
  // mutateAsync call the click handler dispatches in parallel doesn't
  // race a duplicate fire from the backoff timer.
  useEffect(() => {
    if (pendingSyncOps.length === 0) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const queued of pendingSyncOps) {
      const delay = Math.min(60_000, 4_000 * 2 ** queued.attempts);
      const timer = setTimeout(() => {
        const op = queued.op;
        // Task #458: same in-flight tracking as retrySavedViewsSyncNow
        // — register the queued op's id before dispatch and clear it
        // via a per-call onSettled so two same-type ops fired by
        // overlapping backoff timers both light up their own row in
        // the popover, instead of only the latest one (which is all
        // the hook's `.variables` would surface).
        const opId = queued.id;
        markSyncOpInFlight(opId);
        const perCallSettle = { onSettled: () => unmarkSyncOpInFlight(opId) };
        switch (op.type) {
          case "upsert":
            upsertViewMut.mutate(op.input, perCallSettle);
            break;
          case "replace":
            replaceViewsMut.mutate(op.views, perCallSettle);
            break;
          case "delete":
            deleteViewMut.mutate(
              { name: op.name, scope: op.scope },
              perCallSettle,
            );
            break;
          case "sharedPref":
            sharedPrefMut.mutate(
              {
                name: op.name,
                pinned: op.pinned,
                hidden: op.hidden,
                // Task #451: see retrySavedViewsSyncNow — backoff path
                // also has to replay the original rationale, otherwise
                // a transiently failed hide would land server-side
                // without the "why" the admin actually typed.
                hideReason: op.hideReason,
              },
              perCallSettle,
            );
            break;
          case "sharedPrefBulk":
            // Task #467: backoff replay of the bulk Unhide all / Hide
            // all click — fires the same (names, hidden) payload the
            // failed dispatch originally sent so a network blip
            // doesn't force the admin to re-click the bulk button.
            sharedPrefBulkMut.mutate(
              { names: op.names, hidden: op.hidden },
              perCallSettle,
            );
            break;
        }
      }, delay);
      timers.push(timer);
    }
    return () => { for (const t of timers) clearTimeout(t); };
    // The four mutate functions are stable references from TanStack
    // Query — listing them here would just churn the dependency
    // array without changing behavior.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSyncOps]);

  // Task #900: re-mark saved-view rows as __optimistic on mount when
  // their name+scope matches a pending upsert in the retry queue.
  // readSavedViewsLS deliberately strips __optimistic to avoid
  // resurrecting stale flags from crash recoveries, but that means a
  // row whose save failed (5xx) and was queued for retry loses its
  // __optimistic flag on reload — mergeSavedViews then drops it because
  // the server never echoed it back. This pass restores the flag ONLY
  // for rows that have an actual pending upsert in the queue, so the
  // chip stays visible until the retry lands or the admin cancels it.
  useEffect(() => {
    setSavedViews((prev) => {
      const upsertKeys = new Set<string>();
      const upsertViewsByKey = new Map<string, SavedView>();
      for (const q of pendingSyncOps) {
        if (q.op.type === "upsert") {
          const v = q.op.input.view;
          const k = `${v.name}|${v.scope ?? "user"}`;
          upsertKeys.add(k);
          upsertViewsByKey.set(k, v);
        }
      }
      if (upsertKeys.size === 0) return prev;
      let changed = false;
      const seen = new Set<string>();
      const next = prev.map((v) => {
        const k = SAVED_VIEW_KEY_OF(v);
        seen.add(k);
        if (upsertKeys.has(k) && !v.__optimistic) {
          changed = true;
          return { ...v, __optimistic: true };
        }
        return v;
      });
      for (const [k, v] of upsertViewsByKey) {
        if (!seen.has(k)) {
          changed = true;
          next.push({ ...v, __optimistic: true });
        }
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Belt-and-braces reconciliation on mount (Task #326): if a previous
  // session crashed mid-mutation and left a savedView with an
  // __optimistic flag in localStorage but its corresponding upsert op
  // never made it into the persisted retry queue, re-queue an upsert
  // op for it now so the work isn't silently dropped on the next
  // refetch. Runs once after savedViews and pendingSyncOps have
  // hydrated from LS; the `[]` deps are intentional — we only want the
  // initial-mount snapshot, not every render.
  useEffect(() => {
    setPendingSyncOps((prevQueue) => {
      let next = prevQueue;
      for (const v of savedViews) {
        if (!v.__optimistic) continue;
        const id = `upsert:${v.name}|${v.scope ?? "user"}`;
        if (next.some((p) => p.id === id)) continue;
        const op: PendingSyncOp = {
          type: "upsert",
          input: { view: v, expectedUpdatedAt: v.updatedAt },
        };
        if (next === prevQueue) next = prevQueue.slice();
        next.push({ id, op, attempts: 0 });
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Single source of truth for the savedViews LS write-through cache
  // (Task #326). Persisting in-memory state directly — instead of
  // writing the server's response in each onSuccess — is what keeps
  // optimistic local entries alive across a page reload until their
  // queued retry actually lands. The hydrate/migration/mutation paths
  // that used to write here directly have been simplified to trust
  // this effect.
  useEffect(() => {
    writeLS(
      SUB_SAVED_VIEWS_KEY,
      savedViews.length === 0 ? null : JSON.stringify(savedViews),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedViews]);

  const [subSort, setSubSort] = useState<SubSort>(() => {
    const fromUrl = readUrlParams(
      typeof window === "undefined" ? "" : window.location.search,
      readSavedViewsLS(),
    );
    if (fromUrl) return fromUrl.subSort;
    const raw = readLS(SUB_SORT_KEY);
    return (VALID_SORTS as string[]).includes(raw ?? "") ? (raw as SubSort) : null;
  });
  function toggleStorageSort() {
    setSubSort((prev) => {
      switch (prev) {
        case "bytes_desc": return "bytes_asc";
        case "bytes_asc": return "rows_desc";
        case "rows_desc": return "rows_asc";
        case "rows_asc": return null;
        default: return "bytes_desc";
      }
    });
  }
  // URL and Branch each cycle asc -> desc -> default. Only one column
  // can be the active sort at a time.
  function cycleSort(first: SubSort, second: SubSort) {
    setSubSort((prev) => (prev === first ? second : prev === second ? null : first));
  }
  const toggleUrlSort = () => cycleSort("url_asc", "url_desc");
  const toggleBranchSort = () => cycleSort("branch_asc", "branch_desc");
  const toggleEventsSort = () => cycleSort("events_asc", "events_desc");
  // Threshold filter for the Active subscriptions table. Empty string
  // = no filter. Pushed to the server alongside the sort. Keep raw
  // strings (rather than numbers) so we can faithfully restore partial
  // input like "" or "0.5" without round-tripping through Number();
  // anything not parseable as a finite non-negative number is dropped
  // on read so garbage in localStorage falls back to "no filter".
  // (readNumericLS is defined at module scope alongside readLS/writeLS.)
  const [minMb, setMinMb] = useState<string>(() => {
    const fromUrl = readUrlParams(
      typeof window === "undefined" ? "" : window.location.search,
      readSavedViewsLS(),
    );
    if (fromUrl) return fromUrl.minMb;
    return readNumericLS(SUB_MIN_MB_KEY);
  });
  const [minRows, setMinRows] = useState<string>(() => {
    const fromUrl = readUrlParams(
      typeof window === "undefined" ? "" : window.location.search,
      readSavedViewsLS(),
    );
    if (fromUrl) return fromUrl.minRows;
    return readNumericLS(SUB_MIN_ROWS_KEY);
  });
  const [subUrlQuery, setSubUrlQuery] = useState<string>(() => {
    const fromUrl = readUrlParams(
      typeof window === "undefined" ? "" : window.location.search,
      readSavedViewsLS(),
    );
    if (fromUrl) return fromUrl.subUrlQuery;
    return readLS(SUB_URL_KEY) ?? "";
  });

  // Pagination for the Active subscriptions table. Pushed to the
  // server via limit/offset so orgs with hundreds of subscriptions
  // never download the full set in one shot.
  //
  // Page index and page size live in the URL query string (`page` is
  // 1-based for human-friendliness, `pageSize` is the literal row
  // count) so an admin who routinely jumps deep into the list while
  // triaging — e.g. always page 5 of failing partners — can bookmark
  // or share that exact view and have a reload land them right back.
  // The URL is the single source of truth; localStorage is kept only
  // as a back-compat fallback for `pageSize` so admins who already
  // had a stored preference before this change still see it on first
  // visit when the URL has no params. Out-of-range pages clamp
  // gracefully (see the effect below the totals computation).
  const SUB_PAGE_SIZE_KEY = "hims.webhookSubs.pageSize";
  const SUB_PAGE_SIZE_OPTIONS = [10, 25, 50, 100] as const;
  const DEFAULT_SUB_PAGE_SIZE = 25;
  // `search` is declared above by the sort/filter URL-sync block; reuse it.
  const [location, navigate] = useLocation();
  const subPageSize = useMemo(() => {
    const params = new URLSearchParams(search);
    const fromUrl = Number(params.get("pageSize"));
    if ((SUB_PAGE_SIZE_OPTIONS as readonly number[]).includes(fromUrl)) return fromUrl;
    const ls = Number(readLS(SUB_PAGE_SIZE_KEY));
    return (SUB_PAGE_SIZE_OPTIONS as readonly number[]).includes(ls) ? ls : DEFAULT_SUB_PAGE_SIZE;
  }, [search]);
  const subPage = useMemo(() => {
    const params = new URLSearchParams(search);
    const raw = params.get("page");
    const n = Number(raw);
    // 1-based in the URL, 0-based internally. Anything non-positive or
    // non-numeric falls back to the first page.
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) - 1 : 0;
  }, [search]);
  // Mutate the URL via wouter's navigate(replace:true). Centralised so
  // every page/pageSize setter — header buttons, page-size dropdown,
  // out-of-range clamp, filter-change reset — funnels through the
  // same code path and the URL stays the single source of truth.
  function updatePagerUrl(next: { page?: number | null; pageSize?: number | null }) {
    const params = new URLSearchParams(window.location.search);
    if (next.pageSize !== undefined) {
      if (next.pageSize == null || next.pageSize === DEFAULT_SUB_PAGE_SIZE) {
        params.delete("pageSize");
      } else {
        params.set("pageSize", String(next.pageSize));
      }
    }
    if (next.page !== undefined) {
      if (next.page == null || next.page <= 0) {
        params.delete("page");
      } else {
        params.set("page", String(next.page + 1));
      }
    }
    const qs = params.toString();
    navigate(qs ? `${location}?${qs}` : location, { replace: true });
  }
  const setSubPage = (updater: number | ((prev: number) => number)) => {
    const nextPage = typeof updater === "function" ? updater(subPage) : updater;
    updatePagerUrl({ page: nextPage });
  };
  const setSubPageSize = (n: number) => {
    // Changing rows-per-page invalidates the current offset, so reset
    // to page 1 at the same time to avoid a momentary out-of-range
    // request before the clamp effect catches up.
    updatePagerUrl({ pageSize: n, page: 0 });
    // Mirror to localStorage so the admin's preferred size still
    // shows up on a fresh visit with no query params.
    writeLS(SUB_PAGE_SIZE_KEY, n === DEFAULT_SUB_PAGE_SIZE ? null : String(n));
  };

  // Default view state (Task #300). Now persisted server-side per-user
  // (Task #306) so an admin who sets a default on a laptop also sees it
  // on their tablet. Lazy-init from localStorage so the chip is on
  // screen on first paint without a flicker, then reconciled with the
  // server's value once `defaultViewQuery` resolves.
  const [defaultView, setDefaultView] = useState<DefaultView | null>(
    () => readDefaultViewLS(),
  );
  // Write-through cache so the next mount can hydrate instantly even
  // before the server query resolves, and so the page stays usable
  // when the API is unreachable.
  useEffect(() => {
    writeLS(
      SUB_DEFAULT_VIEW_KEY,
      defaultView == null ? null : JSON.stringify(defaultView),
    );
  }, [defaultView]);
  // Server-side default view (Task #306). Same query/staleTime shape as
  // savedViewsQuery — these are tiny per-user metadata and don't need
  // to refetch on focus.
  //
  // Task #310 added two sibling fields next to `view` so the chip's
  // tooltip can read "Set N hours ago from <device>": `updatedAt`
  // (ISO-8601, server's NOW() at the last PUT) and `deviceLabel`
  // (best-effort User-Agent → "Chrome on Mac" string parsed
  // server-side). Both are null when the admin has no default yet, or
  // when the row pre-dates the column rollout.
  const defaultViewQuery = useQuery<DefaultViewResponse>({
    queryKey: ["public-api-webhooks-default-view", userIdForMigration],
    queryFn: () =>
      jsonFetch<DefaultViewResponse>(
        "/public-api/webhooks/default-view",
      ),
    staleTime: 60_000,
  });
  // Mirror of the server's last-set metadata. Kept separate from
  // `defaultView` itself because this trio is purely informational —
  // applying the default doesn't depend on it, and a stale tooltip is
  // strictly better than a flickering one if the network blips.
  const [defaultViewMeta, setDefaultViewMeta] = useState<{
    updatedAt: string | null;
    deviceLabel: string | null;
  }>({ updatedAt: null, deviceLabel: null });
  // Task #911 — the per-segment "Use prior" Undo handler is captured
  // in the toast closure at apply-time, but the watermark it needs
  // for the OCC `expectedUpdatedAt` keeps advancing as the apply
  // mutation lands. A ref that mirrors the latest meta lets the Undo
  // handler read the freshest watermark instead of the one that was
  // current when the toast was first rendered, which would otherwise
  // 409 against itself.
  const defaultViewMetaRef = useRef(defaultViewMeta);
  useEffect(() => {
    defaultViewMetaRef.current = defaultViewMeta;
  }, [defaultViewMeta]);
  // Task #948 — track the most recent per-segment "Use prior" patch
  // so the Manage views dialog can offer a persistent "Undo last
  // patch" affordance even if the success toast (Task #911) was
  // dismissed or auto-expired before the admin could click its Undo.
  // Cleared when the admin actually undoes (or supersedes) the patch;
  // visibility is also gated on the live default still being byte-
  // equal to `patched` AND the top archived row still being byte-
  // equal to `rollbackView`, so any other state change (a fresh
  // Set-as-default, a Restore, a clear, a manual save) naturally
  // hides the control without needing dedicated invalidation hooks.
  const [lastPriorPatch, setLastPriorPatch] = useState<{
    field: keyof DefaultView;
    fieldLabel: string;
    rollbackView: DefaultView;
    patched: DefaultView;
  } | null>(null);
  // Reconcile server value -> local state, and run the one-shot
  // migration of the device-local default the first time this admin
  // loads the page after the server-side store rolled out. Mirrors the
  // savedViews migration effect above.
  useEffect(() => {
    const data = defaultViewQuery.data;
    if (!data) return;
    // Capture the legacy localStorage default first so the server
    // write-back below doesn't clobber it before we get a chance to
    // migrate it.
    const legacyLocal = readDefaultViewLS();
    const serverView = data.view ? normalizeDefaultViewClient(data.view) : null;
    // Reflect the server's latest "when + from where" so the chip
    // tooltip is accurate regardless of which device this admin is on
    // right now (Task #310).
    setDefaultViewMeta({
      updatedAt: data.updatedAt ?? null,
      deviceLabel: data.deviceLabel ?? null,
    });
    if (serverView) {
      setDefaultView(serverView);
      writeLS(SUB_DEFAULT_VIEW_KEY, JSON.stringify(serverView));
    } else {
      // Leave the localStorage snapshot in place for the moment — the
      // migration step below may push it up to the server. If there's
      // nothing to migrate either, clear local state too so the chip
      // isn't shown for stale device-local data.
    }
    if (userIdForMigration == null) return;
    const migratedRaw = readLS(SUB_DEFAULT_VIEW_MIGRATED_KEY);
    let migratedSet: Set<string>;
    try {
      const parsed = migratedRaw ? JSON.parse(migratedRaw) : [];
      migratedSet = new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    } catch { migratedSet = new Set(); }
    if (migratedSet.has(String(userIdForMigration))) {
      // Already migrated for this admin: trust the server. If the server
      // has no default but localStorage still does, drop the local copy
      // (the admin may have cleared it from another device).
      if (!serverView && legacyLocal) {
        setDefaultView(null);
        writeLS(SUB_DEFAULT_VIEW_KEY, null);
      }
      return;
    }
    const finish = () => {
      migratedSet.add(String(userIdForMigration));
      writeLS(SUB_DEFAULT_VIEW_MIGRATED_KEY, JSON.stringify([...migratedSet]));
    };
    // Server-side value wins — the admin already set a default from
    // another device, so don't overwrite it with a stale local copy.
    if (serverView) { finish(); return; }
    if (!legacyLocal) { finish(); return; }
    void authFetch(`${API}/public-api/webhooks/default-view`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(legacyLocal),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error(`migrate_failed_${r.status}`);
        const body = (await r.json()) as DefaultViewResponse;
        if (body.view) {
          const v = normalizeDefaultViewClient(body.view);
          if (v) {
            setDefaultView(v);
            writeLS(SUB_DEFAULT_VIEW_KEY, JSON.stringify(v));
          }
        }
        // Migration also stamped this device + now() server-side, so
        // reflect that in the local meta state immediately rather than
        // waiting for the next refetch (Task #310).
        setDefaultViewMeta({
          updatedAt: body.updatedAt ?? null,
          deviceLabel: body.deviceLabel ?? null,
        });
        qc.invalidateQueries({ queryKey: ["public-api-webhooks-default-view"] });
        finish();
        toast({
          title: "Default view synced",
          description: "Moved your device-local default to your account.",
        });
      })
      .catch(() => {
        // Best-effort migration: leave the local copy in place so the
        // next reload tries again. Don't block the UI.
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultViewQuery.data, userIdForMigration]);

  const setDefaultViewMut = useMutation({
    // Single-bundle PUT for the per-admin Default view chip. Carries an
    // optional `expectedUpdatedAt` watermark (Task #346) so the server
    // can reject a stale write with a 409 instead of silently
    // clobbering a concurrent edit from another tab/device. We hand-
    // roll the fetch here (rather than going through `jsonFetch`) so
    // we can inspect the 409 body, capture the server's current row,
    // and surface the same compare-and-pick modal the saved-view chip
    // uses.
    mutationFn: async (
      // Input contract — DO NOT pass a bare DefaultView here. The body
      // we PUT spreads `input.view` and tacks on `expectedUpdatedAt`,
      // so a bare view ends up sending `{ expectedUpdatedAt: undefined }`
      // (i.e. an empty body) and the server's PUT handler treats every
      // missing field as "leave as-is" → silent no-op (Task #371). All
      // seven call sites in this file have been audited (Task #454)
      // and pass `{ view, expectedUpdatedAt?, previousView? }`. New
      // call sites must follow the same shape; the e2e specs in
      // `webhook-subs-default-view-history*.spec.ts` poll the live
      // default row in the DB after each mutation precisely to catch
      // a regression to the empty-body bug.
      input: {
        view: DefaultView;
        expectedUpdatedAt?: string;
        // Snapshot of the previously hydrated Default view captured by
        // the caller BEFORE its optimistic `setDefaultView(next)` so the
        // OCC stale_default_view toast can diff "what was on screen"
        // vs. "what the server now holds" (Task #440). Optional so
        // older call sites and the very-first save (no prior row) keep
        // working — the toast just omits the diff line in that case.
        previousView?: DefaultView | null;
      },
    ): Promise<DefaultViewResponse> => {
      const r = await authFetch(`${API}/public-api/webhooks/default-view`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...input.view,
          expectedUpdatedAt: input.expectedUpdatedAt,
        }),
      });
      if (r.status === 409) {
        const body = (await r.json().catch(() => ({}))) as {
          error?: string;
          current?: DefaultViewResponse;
        };
        const err = new Error(
          body.error === "stale_default_view"
            ? "stale_default_view"
            : body.error || "conflict",
        ) as Error & {
          code?: string;
          current?: DefaultViewResponse;
        };
        err.code = body.error;
        err.current = body.current;
        throw err;
      }
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${r.status})`);
      }
      return r.json();
    },
    onSuccess: (data) => {
      const v = data.view ? normalizeDefaultViewClient(data.view) : null;
      if (v) {
        setDefaultView(v);
        writeLS(SUB_DEFAULT_VIEW_KEY, JSON.stringify(v));
      }
      // Push the just-stamped updatedAt + deviceLabel into local
      // state so the chip's tooltip flips to "Set just now from
      // <this device>" without waiting for a refetch (Task #310).
      setDefaultViewMeta({
        updatedAt: data.updatedAt ?? null,
        deviceLabel: data.deviceLabel ?? null,
      });
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-default-view"] });
      // Task #328 — every PUT either replaces an existing row (which
      // archives the previous one) or no-ops the archive on a fresh
      // user. Either way the history endpoint may have changed, so
      // refetch to keep the Manage views dialog list in sync.
      qc.invalidateQueries({
        queryKey: ["public-api-webhooks-default-view-history"],
      });
    },
    onError: (
      e: Error & { code?: string; current?: DefaultViewResponse },
      vars,
    ) => {
      if (e.code === "stale_default_view" && e.current) {
        // OCC collision (Task #346) — surface the compare-and-pick
        // resolver. We do NOT invalidate the query here; refetching
        // would stomp the optimistic chip before the admin sees the
        // prompt.
        setStaleDefaultViewConflict({
          pending: vars.view,
          current: e.current,
        });
        setDefaultMergeChoices({
          sort: "mine",
          minMb: "mine",
          minRows: "mine",
          subUrlQuery: "mine",
          pageSize: "mine",
        });
        // Task #440: include the same compact filter snapshot the
        // shared-view toast (Task #434) uses, plus a "(changed: ...)"
        // diff line when we have a previously hydrated Default to
        // compare against. The diff is between the prior hydrated
        // Default (passed in via vars.previousView) and the now-
        // authoritative server copy — NOT against vars.view, because
        // vars.view is the pending edit the call site has already
        // optimistically promoted via setDefaultView(next). pageSize
        // is part of DefaultView but not the shared-view snapshot
        // shape; the resolver dialog handles it, the toast stays a
        // one-glance hint over the four shared-view fields.
        const toSnapshot = (
          v: DefaultView | null | undefined,
        ): SharedViewEventSnapshotDTO | null =>
          v
            ? {
                subSort: v.subSort,
                minMb: v.minMb,
                minRows: v.minRows,
                subUrlQuery: v.subUrlQuery,
              }
            : null;
        const newSnapshot = toSnapshot(e.current.view);
        const priorSnapshot = toSnapshot(vars.previousView ?? null);
        const changedFields =
          newSnapshot && priorSnapshot
            ? diffSnapshotFields(newSnapshot, priorSnapshot)
            : [];
        const baseLine =
          "Your default changed in another tab — review the differences and pick which version to keep.";
        const description = newSnapshot ? (
          <div className="space-y-1">
            <div>{baseLine}</div>
            <div
              className="text-xs"
              data-testid="text-default-view-toast-summary"
            >
              New filters: {formatSnapshotSummary(newSnapshot)}
            </div>
            {changedFields.length > 0 && (
              <div
                className="text-xs text-amber-600 dark:text-amber-400"
                data-testid="text-default-view-toast-diff"
              >
                (changed: {changedFields.join(", ")})
              </div>
            )}
          </div>
        ) : (
          baseLine
        );
        toast({
          title: "Default view was updated elsewhere",
          description,
          variant: "destructive",
        });
        return;
      }
      if (e.code === "stale_default_view") {
        // Defensive fallback: server returned stale_default_view but
        // didn't hand us a `current` row to diff against (older API
        // shape, or the row was deleted out from under us mid-flight).
        // Fall back to the pre-#346 behaviour — toast + reload — so the
        // admin still sees authoritative truth instead of being
        // stranded with a phantom save.
        toast({
          title: "Default view was updated elsewhere",
          description:
            "Your default changed in another tab — your edit wasn't saved. Reloaded the latest version.",
          variant: "destructive",
        });
        qc.invalidateQueries({ queryKey: ["public-api-webhooks-default-view"] });
        return;
      }
      toast({
        title: "Couldn't save default view",
        description: e.message,
        variant: "destructive",
      });
      // Roll back the optimistic local state by refetching authoritative truth.
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-default-view"] });
    },
  });
  const clearDefaultViewMut = useMutation({
    mutationFn: () =>
      jsonFetch<{ ok: true }>("/public-api/webhooks/default-view", {
        method: "DELETE",
      }),
    onSuccess: () => {
      setDefaultView(null);
      writeLS(SUB_DEFAULT_VIEW_KEY, null);
      // Clearing the default also clears the "when + from where"
      // metadata — there's nothing left to attribute (Task #310).
      setDefaultViewMeta({ updatedAt: null, deviceLabel: null });
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-default-view"] });
      // Task #328 — clearing also archives a row, so the dialog's
      // history list needs to refetch to surface that breadcrumb.
      qc.invalidateQueries({
        queryKey: ["public-api-webhooks-default-view-history"],
      });
    },
    onError: (e: Error) => {
      toast({
        title: "Couldn't clear default view",
        description: e.message,
        variant: "destructive",
      });
      qc.invalidateQueries({ queryKey: ["public-api-webhooks-default-view"] });
    },
  });
  function applyDefaultView(v: DefaultView) {
    setSubSort(v.subSort);
    setMinMb(v.minMb);
    setMinRows(v.minRows);
    setSubUrlQuery(v.subUrlQuery);
    // Push the entire bundle (sort + thresholds + url filter + page/
    // pageSize) into the URL in a single navigate call. The piecemeal
    // alternative — set the React state for sort/filter/url and then
    // call setSubPageSize() (which only touches page/pageSize in the
    // URL) — leaves the URL's stale subSort/minMb/minRows/url params
    // pointing at whatever the admin had typed before. The URL-parse
    // effect would then re-read those stale values and overwrite the
    // freshly-applied bundle, while the URL-mirror effect would write
    // the bundle back to the URL — flipping URL ↔ state every render
    // until React's max-update-depth kicks in. Atomic write here
    // keeps both effects in agreement on the very first commit.
    if (typeof window === "undefined") {
      setSubPageSize(v.pageSize);
      return;
    }
    const params = new URLSearchParams(window.location.search);
    params.delete("view");
    if (v.subSort) params.set("subSort", v.subSort);
    else params.delete("subSort");
    if (v.minMb) params.set("minMb", v.minMb);
    else params.delete("minMb");
    if (v.minRows) params.set("minRows", v.minRows);
    else params.delete("minRows");
    if (v.subUrlQuery) params.set("url", v.subUrlQuery);
    else params.delete("url");
    if (v.pageSize === DEFAULT_SUB_PAGE_SIZE) params.delete("pageSize");
    else params.set("pageSize", String(v.pageSize));
    // Reset to page 1 — same rationale as setSubPageSize: changing the
    // filter combo invalidates whatever offset the admin was sitting
    // on, and the clamp effect would just race the pager URL update
    // anyway.
    params.delete("page");
    // Mirror to localStorage so the admin's preferred size still
    // sticks across a hard reload (consistent with setSubPageSize).
    writeLS(SUB_PAGE_SIZE_KEY, String(v.pageSize));
    const qs = params.toString();
    navigate(qs ? `${location}?${qs}` : location, { replace: true });
  }
  // Task #310: roll up the server's `updatedAt` + `deviceLabel` into
  // the human sentence the chip's `title` renders. We mirror the
  // bucketing of the lastPurgeRelative formatter further down (just
  // now / N minutes / N hours / N days / N months) so the two hints
  // on this page read consistently.
  const defaultViewSetSuffix = useMemo(() => {
    const iso = defaultViewMeta.updatedAt;
    if (!iso) return null;
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms)) return null;
    let when: string;
    if (ms < 45_000) when = "just now";
    else {
      const min = Math.floor(ms / 60_000);
      if (min < 60) when = `${min} minute${min === 1 ? "" : "s"} ago`;
      else {
        const hr = Math.floor(min / 60);
        if (hr < 24) when = `${hr} hour${hr === 1 ? "" : "s"} ago`;
        else {
          const d = Math.floor(hr / 24);
          if (d < 30) when = `${d} day${d === 1 ? "" : "s"} ago`;
          else {
            const mo = Math.floor(d / 30);
            when = `${mo} month${mo === 1 ? "" : "s"} ago`;
          }
        }
      }
    }
    const device = defaultViewMeta.deviceLabel;
    return device ? `Set ${when} from ${device}` : `Set ${when}`;
    // dataUpdatedAt rerun the memo on each refetch so the tooltip
    // stays fresh without a clock interval — admins hover sporadically
    // so re-rendering on data refresh is plenty.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    defaultViewMeta.updatedAt,
    defaultViewMeta.deviceLabel,
    defaultViewQuery.dataUpdatedAt,
  ]);
  function setCurrentAsDefault() {
    const next: DefaultView = {
      subSort,
      minMb: minMb.trim(),
      minRows: minRows.trim(),
      subUrlQuery: subUrlQuery.trim(),
      pageSize: subPageSize,
    };
    // Capture the prior hydrated default BEFORE the optimistic write
    // so the OCC stale_default_view toast can diff "what was on
    // screen" vs. "what the server now holds" (Task #440).
    const prior = defaultView;
    // Optimistic local update so the chip flips state immediately;
    // the mutation reconciles with the server's authoritative copy.
    setDefaultView(next);
    // Task #346: pass the most recent server watermark so a concurrent
    // save from another tab/device is rejected with 409 instead of
    // silently clobbering it. The watermark is null on the very-first
    // save (no row yet) — undefined in that case keeps the legacy
    // last-write-wins INSERT path.
    setDefaultViewMut.mutate({
      view: next,
      expectedUpdatedAt: defaultViewMeta.updatedAt ?? undefined,
      previousView: prior,
    });
    toast({
      title: "Default view saved",
      description:
        "The Default view chip will snap the Active subscriptions toolbar back to this baseline.",
    });
  }
  function clearDefaultView() {
    setDefaultView(null);
    // Mirror the mutation's onSuccess optimistically so the chip's
    // tooltip metadata blanks out at the same instant the chip itself
    // disappears (Task #310).
    setDefaultViewMeta({ updatedAt: null, deviceLabel: null });
    clearDefaultViewMut.mutate();
    toast({
      title: "Default view cleared",
      description: "Your personal default for Active subscriptions has been removed.",
    });
  }

  // Task #309: build a shareable URL that reproduces a Default view's
  // exact filter combo (sort + thresholds + URL filter + page size)
  // for any teammate who opens it. Uses the same param shape the URL-
  // sync block below already understands so the recipient's toolbar
  // re-hydrates from the link automatically. The extra `adoptDefault=1`
  // flag is the breadcrumb the receiving page uses to surface a one-
  // click "Set this as my Default view" banner — without it the link
  // would just look like any other ad-hoc filter combo and the
  // recipient would have no obvious affordance to promote it to their
  // own personal default.
  function buildDefaultViewShareUrl(v: DefaultView): string {
    if (typeof window === "undefined") return "";
    const params = new URLSearchParams();
    if (v.subSort) params.set("subSort", v.subSort);
    if (v.minMb) params.set("minMb", v.minMb);
    if (v.minRows) params.set("minRows", v.minRows);
    if (v.subUrlQuery) params.set("url", v.subUrlQuery);
    // Page size is part of the Default view bundle (admins routinely
    // treat "show me 50 at a time" as part of their layout) so it
    // belongs in the share link too. Only emit it when it's not the
    // factory default — keeps the link short for the common case.
    if (v.pageSize !== DEFAULT_SUB_PAGE_SIZE) {
      params.set("pageSize", String(v.pageSize));
    }
    params.set("adoptDefault", "1");
    return `${window.location.origin}${window.location.pathname}?${params.toString()}`;
  }
  async function copyDefaultViewShareLink() {
    if (!defaultView) return;
    const url = buildDefaultViewShareUrl(defaultView);
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.setAttribute("readonly", "");
        ta.style.position = "absolute";
        ta.style.left = "-9999px";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      toast({
        title: "Shareable link copied",
        description:
          "Paste it for a teammate — opening the link reproduces this Default view and offers them one-click adoption.",
      });
    } catch {
      toast({
        title: "Could not copy link",
        description: "Copy this URL manually instead: " + url,
        variant: "destructive",
      });
    }
  }

  // Task #309: when an admin opens a shareable Default-view link
  // (`?adoptDefault=1`), surface a banner offering to promote the
  // current toolbar state to their own personal Default view. The
  // toolbar itself is already hydrated from the link's raw filter
  // params via the URL-sync effect below, so "adopt" just snapshots
  // whatever the toolbar currently shows — same code path as the
  // existing "Set as default" button, just front-loaded behind a
  // banner so the recipient doesn't have to hunt for it.
  //
  // Local state (rather than reading the URL on every render) so the
  // banner can be dismissed without a navigation: dismissing strips
  // the param via replaceState and flips the local flag false. The
  // adoption flow does the same so the banner doesn't linger after
  // the click.
  const [adoptBannerVisible, setAdoptBannerVisible] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const p = new URLSearchParams(search);
    if (p.get("adoptDefault") === "1") {
      setAdoptBannerVisible(true);
    } else {
      setAdoptBannerVisible(false);
    }
  }, [search]);
  function stripAdoptDefaultParam() {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("adoptDefault")) return;
    params.delete("adoptDefault");
    const qs = params.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
    window.history.replaceState(window.history.state, "", next);
  }
  function adoptSharedDefaultView() {
    // Snapshot the toolbar's current state — which mirrors what the
    // share link asked for, since the URL-sync effect has already
    // applied the params — and PUT it as this admin's personal
    // Default view. Reuses the same mutation as the "Set as default"
    // button so server-side OCC, error toasts, and write-through
    // cache stay consistent.
    const next: DefaultView = {
      subSort,
      minMb: minMb.trim(),
      minRows: minRows.trim(),
      subUrlQuery: subUrlQuery.trim(),
      pageSize: subPageSize,
    };
    // Task #440: capture prior hydrated default before the optimistic
    // write so the OCC stale_default_view toast can diff correctly.
    const prior = defaultView;
    setDefaultView(next);
    // Task #346: pass the most recent server watermark so adoption
    // from a shared link races safely with another tab also editing
    // this admin's Default — see setCurrentAsDefault for the full note.
    setDefaultViewMut.mutate({
      view: next,
      expectedUpdatedAt: defaultViewMeta.updatedAt ?? undefined,
      previousView: prior,
    });
    stripAdoptDefaultParam();
    setAdoptBannerVisible(false);
    toast({
      title: "Default view adopted",
      description:
        "This shared view is now your personal Default for Active subscriptions.",
    });
  }
  function dismissAdoptBanner() {
    stripAdoptDefaultParam();
    setAdoptBannerVisible(false);
  }

  useEffect(() => { writeLS(SUB_SORT_KEY, subSort); }, [subSort]);
  useEffect(() => { writeLS(SUB_MIN_MB_KEY, minMb.trim()); }, [minMb]);
  useEffect(() => { writeLS(SUB_MIN_ROWS_KEY, minRows.trim()); }, [minRows]);
  useEffect(() => { writeLS(SUB_URL_KEY, subUrlQuery.trim()); }, [subUrlQuery]);
  // savedViews → localStorage write-through is handled by a single
  // dedicated effect alongside the saved-views sync mutations above
  // (Task #326: persisting in-memory state — including in-flight
  // optimistic entries — keeps unsynced edits alive across reloads).
  // Reset to the first page whenever the sort/filter change — otherwise
  // an admin who was on page 7 and then narrows the filter to two
  // matching rows would see an empty table. Page-size resets are
  // handled inside setSubPageSize itself.
  useEffect(() => {
    if (subPage !== 0) updatePagerUrl({ page: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subSort, minMb, minRows, subUrlQuery]);

  // The currently active saved view (if any) is derived from state:
  // the first saved view whose sort + threshold filters match the
  // in-memory ones exactly. Derivation (rather than a separate
  // "selected" state field) means changing any input or sort
  // automatically deselects, and the URL writeback below stays
  // consistent without bookkeeping.
  const activeView = useMemo(() => {
    return savedViews.find(
      (v) =>
        v.subSort === subSort &&
        v.minMb.trim() === minMb.trim() &&
        v.minRows.trim() === minRows.trim() &&
        v.subUrlQuery.trim() === subUrlQuery.trim(),
    ) ?? null;
  }, [savedViews, subSort, minMb, minRows, subUrlQuery]);

  // Whether the toolbar currently matches the saved Default view
  // (Task #300). Used to highlight the "Default view" chip and to
  // disable the "Set as default" button when there's nothing new to
  // capture. Trims string fields the same way setCurrentAsDefault does
  // so the comparison stays symmetric with how the default is stored.
  const isDefaultActive = useMemo(() => {
    if (!defaultView) return false;
    return (
      defaultView.subSort === subSort &&
      defaultView.minMb === minMb.trim() &&
      defaultView.minRows === minRows.trim() &&
      defaultView.subUrlQuery === subUrlQuery.trim() &&
      defaultView.pageSize === subPageSize
    );
  }, [defaultView, subSort, minMb, minRows, subUrlQuery, subPageSize]);

  // Task #420 — one-shot sentinel that flips to `true` the first time
  // the URL-parse effect below successfully resolves the current
  // `?view=<name>` (or any raw filter params) into local state. The
  // URL-mirror effect uses it to gate ONLY the initial hydration
  // window: while the gate is closed (`false`) we hold off on
  // mutating the URL so the saved-view name isn't stripped before
  // the saved-views API has had a chance to make the name
  // resolvable. Once the parse has run, the mirror is free to do
  // its normal job — including legitimately clearing `?view=` when
  // the user edits a filter and the state stops matching the saved
  // combo. Using a ref instead of state on purpose: we don't want
  // flipping the sentinel to re-trigger the mirror effect itself.
  const urlHydratedRef = useRef(false);

  // Re-sync state from the URL whenever it changes post-mount (back/forward,
  // or a sibling component navigating). URL wins when any of our params are
  // present; bare URL leaves the existing in-memory state alone so we don't
  // wipe the localStorage-derived defaults. `savedViews` is included as a
  // dep so a `view=` link that arrived before the views list was loaded
  // (e.g. from a cross-tab storage sync) still resolves once the list
  // shows up.
  useEffect(() => {
    const fromUrl = readUrlParams(search, savedViews);
    if (!fromUrl) return;
    // Successful resolve — the URL has either supplied raw params
    // we just applied, or a `?view=<name>` that just got matched
    // against the now-loaded `savedViews`. Either way, hydration is
    // done from the URL's perspective; the mirror is free to take
    // over. Truly-unknown `?view=` names (no row to match, no raw
    // params to fall back on) leave the ref `false` on purpose: the
    // mirror's own "name not in latest rows" check inside the gate
    // is what cleans them up, and it's still gated by `isFetched`
    // so we don't wipe the param before the API has answered.
    urlHydratedRef.current = true;
    setSubSort((prev) => (prev === fromUrl.subSort ? prev : fromUrl.subSort));
    setMinMb((prev) => (prev === fromUrl.minMb ? prev : fromUrl.minMb));
    setMinRows((prev) => (prev === fromUrl.minRows ? prev : fromUrl.minRows));
    setSubUrlQuery((prev) => (prev === fromUrl.subUrlQuery ? prev : fromUrl.subUrlQuery));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, savedViews]);

  // Mirror state into the URL via replaceState (not push) so history isn't
  // flooded as the admin tweaks knobs. Unrelated query params are preserved.
  // When the current state matches a saved view exactly, prefer the
  // shorter `?view=<name>` form over the raw `subSort/minMb/minRows`
  // soup — same result on resolve, much friendlier to share/read.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    // Task #420 — a freshly opened tab whose localStorage has no
    // saved-views cache starts with `savedViews = []`, so the
    // `activeView` memo above can't resolve the `?view=<name>` in the
    // URL until the saved-views API responds. Without a gate the
    // mirror-to-URL effect runs on first paint, finds no `activeView`,
    // and immediately strips `?view=` from the address bar — by the
    // time the API hydrates the list there's nothing left for the
    // URL-parse effect (which also depends on `savedViews`) to apply,
    // so the shared link silently does nothing.
    //
    // Gate scope is intentionally narrow: it ONLY covers the initial
    // hydration window, signalled by `urlHydratedRef`. Once the
    // URL-parse effect has run with the resolved saved-views list
    // (success or unresolvable), `urlHydratedRef.current` flips to
    // true and the mirror is free to do its normal job — including
    // legitimately stripping `?view=` when the user later edits a
    // filter and the toolbar state diverges from the saved combo.
    // Without this scoping, the gate would fire forever once the
    // saved-views payload contained the named view, and any
    // post-load filter edit would leave a stale `?view=<name>` in
    // the URL contradicting the actual filter state.
    const currentViewParam = params.get("view");
    if (
      currentViewParam &&
      !activeView &&
      !urlHydratedRef.current &&
      (!savedViewsQuery.isFetched
        || savedViewsQuery.data?.rows?.some((v) => v.name === currentViewParam))
    ) {
      return;
    }
    if (activeView) {
      // The view name carries the full filter combo (sort + thresholds
      // + URL filter), so the raw param soup is redundant.
      params.set("view", activeView.name);
      params.delete("subSort");
      params.delete("minMb");
      params.delete("minRows");
      params.delete("url");
    } else {
      params.delete("view");
      if (subSort) params.set("subSort", subSort); else params.delete("subSort");
      const mb = minMb.trim();
      if (mb) params.set("minMb", mb); else params.delete("minMb");
      const rw = minRows.trim();
      if (rw) params.set("minRows", rw); else params.delete("minRows");
      const uq = subUrlQuery.trim();
      if (uq) params.set("url", uq); else params.delete("url");
    }
    const qs = params.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) {
      window.history.replaceState(window.history.state, "", next);
    }
    // `savedViewsQuery.isFetched` and `savedViewsQuery.data` are in
    // the dep list so the effect re-runs exactly once the saved-views
    // query resolves — that's what releases the gate above for an
    // unresolvable `?view=<name>` and lets the unknown name finally
    // get cleaned up. For a resolvable name the gate keeps the param
    // alive while the merge effect copies the row into `savedViews`
    // and the URL-parse effect applies the view's filters; once
    // `activeView` derives, the next run takes the truthy branch.
  }, [
    subSort,
    minMb,
    minRows,
    subUrlQuery,
    activeView,
    savedViewsQuery.isFetched,
    savedViewsQuery.data,
  ]);

  // Apply a saved view to the live filter state. Pulled out so the
  // chip click handler and any future "load view" entry point share
  // one implementation.
  function applySavedView(v: SavedView) {
    setSubSort(v.subSort);
    setMinMb(v.minMb);
    setMinRows(v.minRows);
    setSubUrlQuery(v.subUrlQuery);
  }
  // Wipe every filter/sort/pager control on the Active subscriptions
  // toolbar back to defaults in one click (Task #356). Extracted so the
  // toolbar's "Reset filters" button and the empty-state "Show all"
  // banner share one implementation — the banner exists specifically to
  // rescue admins whose localStorage-rehydrated filter is silently
  // hiding rows after they dropped the URL params, so it must call the
  // exact same setters and not drift from the toolbar reset.
  function resetSubsFilters() {
    setSubSort(null);
    setMinMb("");
    setMinRows("");
    setSubUrlQuery("");
    setSubPageSize(DEFAULT_SUB_PAGE_SIZE);
  }
  function deleteSavedView(view: SavedView) {
    deleteViewMut.mutate({ name: view.name, scope: view.scope ?? "user" });
  }
  // Task #971: "Edit chip" entry from the HiddenBySharedChipPopover.
  // Loads the chip's filters and pre-fills the Save view dialog
  // with the chip's name, then pins the saved scope via
  // `saveViewForceScope` so an author who is no longer org_admin
  // (or never was) keeps their existing org chip org-scoped on
  // re-save instead of getting silently demoted by the
  // new-view-only `&& isOrgAdmin` gate.
  function editSharedChipFromReason(view: SavedView) {
    const scope = (view.scope ?? "user") as "user" | "org";
    applySavedView(view);
    setSaveViewName(view.name);
    setSaveViewError(null);
    setSaveViewShared(scope === "org");
    setSaveViewForceScope(scope);
    setStaleSavePeer(null);
    dialogOpenedSinceRef.current = sharedViewSinceRef.current;
    setSaveViewOpen(true);
  }
  // Save-view dialog state (open + name input). Kept separate from
  // savedViews so opening the dialog with a pre-filled name doesn't
  // accidentally mutate the persisted list.
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [saveViewName, setSaveViewName] = useState("");
  const [saveViewError, setSaveViewError] = useState<string | null>(null);
  // Task #298: org admins can publish a saved view org-wide so every
  // teammate sees it. Defaults to off (personal) so the existing
  // workflow is unchanged for admins who don't care about sharing.
  const [saveViewShared, setSaveViewShared] = useState(false);
  // Task #971: when the dialog is opened to edit a specific
  // existing chip (rather than save a brand-new view), this
  // pins the saved scope so a non-org-admin author re-saving
  // their own org chip keeps it org-scoped instead of getting
  // silently demoted by the `shared && isOrgAdmin` gate. Null
  // for the regular new-view path; cleared on close.
  const [saveViewForceScope, setSaveViewForceScope] = useState<
    "user" | "org" | null
  >(null);

  // Task #334: when the OCC upsert returns 409 stale_view, capture
  // both sides of the collision so the resolve-modal below can render
  // a side-by-side diff and let the admin pick which version to keep.
  // `pending` is the local edit the admin tried to save; `current` is
  // the server's authoritative row at the moment of the conflict (the
  // 409 body's `current` field). Cleared once the admin resolves.
  const [staleViewConflict, setStaleViewConflict] = useState<
    { pending: SavedView; current: SavedView } | null
  >(null);
  // Task #345: per-field merge choices for the collision dialog. Each
  // key is one diff-row field (sort / minMb / minRows / subUrlQuery)
  // and the value is which side the admin currently has selected. We
  // default every field to "mine" when the dialog opens so an admin
  // who clicks "Save merged" without touching the toggles gets the
  // same outcome as the existing "Keep mine" path — a safer default
  // than "theirs", which would silently discard the local edit they
  // were just trying to save. Cleared alongside staleViewConflict in
  // the resolve handlers so a subsequent collision starts fresh.
  const [mergeChoices, setMergeChoices] = useState<
    Record<string, "mine" | "theirs">
  >({});

  // Task #346: same OCC collision shape as the saved-view chip, but
  // for the per-admin Default view chip. `pending` is the local edit
  // the admin tried to save; `current` is the server's authoritative
  // bundle (with metadata) at the moment of the conflict — we keep
  // the response shape (DefaultViewResponse) rather than just the bare
  // view so the resolve-mine path has the fresh `updatedAt` watermark
  // ready to forward as the new OCC token.
  const [staleDefaultViewConflict, setStaleDefaultViewConflict] = useState<
    { pending: DefaultView; current: DefaultViewResponse } | null
  >(null);
  // Per-field merge choices for the Default view collision dialog
  // (Task #346, mirroring Task #345's saved-view behaviour). The
  // Default view bundles a 5th field — pageSize — alongside the
  // saved-view fields, since admins routinely treat "show me 50 at
  // a time" as part of their baseline. Defaults to "mine" for every
  // key so a no-touch "Save merged" matches "Keep mine".
  const [defaultMergeChoices, setDefaultMergeChoices] = useState<
    Record<string, "mine" | "theirs">
  >({});

  // Task #350 — proactive "teammate just saved over this" warning.
  //
  // Task #324 surfaces concurrent presence ("Bailey is editing this
  // shared view…") but doesn't catch the closely related race where a
  // teammate finishes saving and closes their dialog *before* the
  // current admin clicks Save. The OCC stale_view modal (#334) does
  // catch it, but only AFTER the click — by which point the admin has
  // committed to a write they didn't realise would clobber.
  //
  // Instead, when the existing shared-view-events poll/SSE handler
  // (effect at the top of the component) lands a new "updated" event
  // for the same view name as the open Save dialog, it sets
  // `staleSavePeer` here directly. The dialog body shows a warning
  // banner and a one-click "Reload latest" button that pulls the
  // freshly-saved server copy into the live filter inputs. The admin
  // can still Save over the warning — the warning persists until they
  // either Reload or Save, so it can't be dismissed silently by typing
  // or scrolling.
  //
  // Wiring it into the existing events effect (rather than spinning up
  // a new effect that reads the same data) is deliberate: useEffect
  // bodies that depend on TanStack Query's `data` field create render
  // loops in this very large component because the data reference
  // settles to a fresh object across many ambient re-renders. The
  // existing effect already iterates events safely without looping;
  // we piggyback there.
  const [staleSavePeer, setStaleSavePeer] = useState<
    { actorName: string | null; eventId: number } | null
  >(null);
  // Cursor captured when the Save dialog opens; events with id <= this
  // are considered "already seen" and don't surface a warning. After
  // Reload latest or Save, advance to the just-handled peer event so
  // a stale repeat doesn't immediately re-arm the warning either; new
  // edits from teammates still do because their event ids will be
  // higher.
  const dialogOpenedSinceRef = useRef<number>(0);

  // Task #350 — "Reload latest" handler. Refetches the saved-views
  // list so the freshest server copy is in cache, then applies that
  // view's filters into the live editor state (which is what
  // commitSavedView captures on Save). After applying, advance the
  // dialog watermark so the warning isn't immediately re-armed by
  // the same event we just resolved.
  async function reloadLatestForSaveDialog() {
    const trimmed = saveViewName.trim();
    if (!trimmed) {
      setStaleSavePeer(null);
      return;
    }
    try {
      await qc.invalidateQueries({
        queryKey: ["public-api-webhooks-saved-views"],
      });
    } catch {
      /* network failure — fall through to whatever's currently cached */
    }
    const fresh =
      qc.getQueryData<{ rows: SavedView[] }>([
        "public-api-webhooks-saved-views",
        userIdForMigration,
      ])?.rows ?? savedViews;
    const latest = fresh.find(
      (v) => v.name === trimmed && (v.scope ?? "user") === "org",
    );
    if (latest) {
      applySavedView(latest);
      toast({
        title: "Loaded latest version",
        description: `Filters in the dialog now match the version "${trimmed}" was just saved as.`,
      });
    } else {
      // The teammate's "update" event might have actually been a
      // delete elsewhere, or the row hasn't replicated to our cache
      // yet. Either way, the warning isn't actionable anymore.
      toast({
        title: "Couldn't find the latest version",
        description: `"${trimmed}" is no longer in your shared views list. The warning has been cleared so you can save fresh.`,
      });
    }
    dialogOpenedSinceRef.current = Math.max(
      dialogOpenedSinceRef.current,
      staleSavePeer?.eventId ?? 0,
      sharedViewSinceRef.current,
    );
    setStaleSavePeer(null);
  }

  // ── Save-dialog presence heartbeat (Task #324) ────────────────────────
  // While the Save dialog is open and pointed at a non-empty view name,
  // tell the server every 5s that we're editing it so other admins'
  // chip badges and Save dialogs show "Bailey is editing this shared
  // view…". The server keeps the row alive for ~12s after the last
  // ping; explicit DELETE on close so the indicator clears within
  // seconds rather than waiting for the TTL sweep.
  //
  // Personal-scope opens (saveViewShared===false) are intentionally
  // skipped — there's no other admin to notify, and we don't want a
  // private chip's name to appear in the org-wide presence map if a
  // tampered client somehow flipped the scope mid-flight. The same
  // scope guard lives on the server route as a belt-and-braces.
  //
  // We also gate on document.visibilityState — if the editor's tab is
  // hidden (background tab, screen locked, etc.) we stop pinging and
  // explicitly release. Otherwise an editor who Cmd-Tabbed away with
  // the dialog still open would keep their teammates blocked behind a
  // false "currently editing" indicator until the page unloaded.
  // Re-focusing the tab resumes the heartbeat from the visibilitychange
  // listener that drives the windowVisible flag below.
  const [windowVisible, setWindowVisible] = useState(() => {
    if (typeof document === "undefined") return true;
    return document.visibilityState !== "hidden";
  });
  useEffect(() => {
    if (typeof document === "undefined") return;
    // Visibility tracks tab visibility (background tab, screen lock).
    // Window blur is intentionally NOT used — when the admin clicks
    // *inside* the dialog input, the window itself is still focused;
    // we only want to pause when the whole tab is hidden.
    const onVis = () => {
      setWindowVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);
  const presencePingTarget =
    saveViewOpen && saveViewShared && isOrgAdmin && windowVisible
      ? saveViewName.trim()
      : "";
  // Task #400: track the most recent moment the editor actually
  // touched the Save dialog (typed in the name field, toggled the
  // share checkbox). This is forwarded to the server on each
  // heartbeat as `activityAt` so a teammate who has the dialog open
  // but hasn't done anything in a couple of minutes shows up with
  // the faded-amber "stepped away" treatment, while their presence
  // row stays alive (the heartbeat is independent). A ref instead
  // of state so re-renders don't churn on every keystroke.
  const lastActivityRef = useRef<number>(Date.now());
  // Bump activity whenever the user changes the share toggle or the
  // view name. We also seed it when the dialog opens (saveViewOpen
  // edge), since opening the dialog is itself an interaction.
  useEffect(() => {
    if (!saveViewOpen) return;
    lastActivityRef.current = Date.now();
  }, [saveViewOpen, saveViewShared, saveViewName]);
  // Task #449 — wall-clock moment the Save dialog was last opened.
  // Drives the in-dialog "You've been editing this view for ~Xm"
  // self-nudge so an editor who left the dialog open can see their
  // own elapsed time the same way teammates already do on the chip
  // tooltip (Task #400). Mirrors `dialogOpenedSinceRef` (which
  // tracks event ids for the OCC stale-peer warning) — different
  // axis (wall clock vs event cursor), same lifecycle: set on open,
  // cleared on close, so the nudge dismisses cleanly when the
  // dialog goes away. Ref instead of state because the existing
  // `presenceClockTick` already drives a re-render every 30s, which
  // is exactly the cadence the task asks for.
  const dialogOpenedAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (saveViewOpen) {
      dialogOpenedAtRef.current = Date.now();
    } else {
      dialogOpenedAtRef.current = null;
    }
  }, [saveViewOpen]);
  useEffect(() => {
    if (!presencePingTarget) return;
    if (userIdForMigration == null) return;
    let cancelled = false;
    const targetSnapshot = presencePingTarget;
    const ping = () => {
      if (cancelled) return;
      void jsonFetch("/public-api/webhooks/saved-views/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          viewName: targetSnapshot,
          activityAt: lastActivityRef.current,
        }),
      }).catch(() => {
        /* presence is advisory — silent on transient failure */
      });
    };
    ping();
    const id = window.setInterval(ping, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
      // Explicit release so other admins see the indicator clear
      // promptly — fires both on dialog close AND on tab-hide
      // (visibility-driven re-render of presencePingTarget). Best
      // effort: the server's 12s TTL sweep covers the case where this
      // fetch is aborted by the page unloading.
      void jsonFetch(
        `/public-api/webhooks/saved-views/presence?viewName=${encodeURIComponent(
          targetSnapshot,
        )}`,
        { method: "DELETE" },
      ).catch(() => {
        /* nothing actionable on the way out */
      });
    };
  }, [presencePingTarget, userIdForMigration]);

  // "Manage views" dialog state. Both renames and reorders are staged
  // into a local working list (`manageDraftOrder` — array of the
  // *original* names in their proposed order) plus a draft-name map,
  // and only flushed to `savedViews` when the admin hits Save. That
  // way Cancel cleanly discards every change in the dialog (rename
  // and reorder alike), matching the Save/Cancel contract admins
  // expect from a modal.
  const [manageViewsOpen, setManageViewsOpen] = useState(false);
  const [manageDraftOrder, setManageDraftOrder] = useState<string[]>([]);
  const [viewDrafts, setViewDrafts] = useState<Record<string, string>>({});
  const [manageViewsError, setManageViewsError] = useState<string | null>(null);
  // Task #318: when an admin clicks the "N hidden" indicator next to
  // the chip row, we open the Manage views dialog *and* scroll the
  // Hidden shared views section into view so they don't have to hunt
  // for it past the rename/reorder list. Tracked as a one-shot flag
  // consumed by the effect below; reset on every open and on dialog
  // close so a subsequent regular "Manage views" click doesn't
  // accidentally jump-scroll.
  const hiddenSharedSectionRef = useRef<HTMLDivElement | null>(null);
  const [scrollToHiddenSharedOnOpen, setScrollToHiddenSharedOnOpen] = useState(false);
  // Task #407 — when there are a lot of hidden shared chips, the bulk
  // "Unhide all" button is destructive-by-omission: a stray click
  // instantly repopulates the chip row with every chip the admin had
  // pruned, and there's no single-click undo (each chip would have to
  // be re-hidden one by one). For >5 hidden chips we swap the button
  // for an inline "Unhide N? Confirm / Cancel" affordance; the small-N
  // case keeps the existing one-click behaviour. Reset whenever the
  // dialog closes so reopening always starts in the un-armed state.
  const UNHIDE_ALL_CONFIRM_THRESHOLD = 5;
  const [confirmUnhideAllShared, setConfirmUnhideAllShared] = useState(false);
  // Task #328 — recent Default-view changes (overwrites + clears) for
  // the calling admin. Only fetched while the Manage views dialog is
  // open so closed-dialog noise doesn't hit the API; per-user keying
  // lives on the server, so we don't need to thread the user id into
  // the cache key. staleTime mirrors the saved-views/default-view
  // queries (small per-user metadata, refetch on focus is overkill).
  //
  // Task #492 — admins can expand the list to fetch the full archive
  // (up to the service-side cap of 50, which matches the table's
  // 10-row + 30-day keep window in practice). The collapsed view
  // keeps the dialog short for the common case; the "Show all N
  // changes" link below the rows flips `historyExpanded`, which
  // bumps the URL's `limit` query param and re-fetches via the
  // cache key. We deliberately do NOT page incrementally — the
  // service caps at 50 and offers no offset, so fetching the whole
  // window in one shot is both simpler and matches what the admin
  // expects ("show me the rest"). Other cache invalidations key off
  // just the prefix `["public-api-webhooks-default-view-history"]`
  // so they continue to invalidate this query regardless of the
  // expanded flag (React Query uses prefix-matching by default).
  const HISTORY_DEFAULT_LIMIT = 5;
  const HISTORY_EXPANDED_LIMIT = 50;
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const historyFetchLimit = historyExpanded
    ? HISTORY_EXPANDED_LIMIT
    : HISTORY_DEFAULT_LIMIT;
  // Task #949 — keep the dialog's history list fresh on every reopen.
  // The query observer is declared at the page level and only its
  // `enabled` flag toggles when the Manage views dialog opens/closes,
  // so a non-zero `staleTime` would let react-query serve the cached
  // payload on a quick reopen and skip the GET entirely — which is
  // exactly the stale-rows / flaky-spec bug we're fixing. Setting
  // `staleTime: 0` means the moment `manageViewsOpen` flips false →
  // true the cached data is considered stale and react-query fires a
  // fresh GET against /public-api/webhooks/default-view/history. The
  // payload is small (≤ 50 rows) and only fetched while the dialog is
  // open, so the extra trip per open is negligible.
  const defaultViewHistoryQuery = useQuery<DefaultViewHistoryResponse>({
    queryKey: ["public-api-webhooks-default-view-history", historyFetchLimit],
    queryFn: () =>
      jsonFetch<DefaultViewHistoryResponse>(
        `/public-api/webhooks/default-view/history?limit=${historyFetchLimit}`,
      ),
    enabled: manageViewsOpen,
    staleTime: 0,
  });
  // Task #369 — let admins manually wipe the Default-view history list
  // from the bottom of the dialog, gated by the AlertDialog confirm
  // below. Per-user on the server, so this never touches another
  // admin's breadcrumbs in the same org. Idempotent — a second click
  // on an already-empty list still 200s. We invalidate the same query
  // key the dialog reads from so the list collapses to "no recent
  // changes" the moment the wipe lands; the live default + its chip
  // are deliberately untouched (the admin is clearing breadcrumbs,
  // not their current default).
  const [clearHistoryConfirmOpen, setClearHistoryConfirmOpen] = useState(false);
  // Task #422 — companion mutation: posts a one-shot undo token to
  // restore the archive rows that the most recent successful clear
  // staged server-side. Surfaced from a "Clear → Undo" toast (below)
  // so admins who confirmed reflexively can rescue the breadcrumb
  // trail without leaving the dialog. Returns 410 in three cases
  // (Task #540), each with a distinct error code so we can render
  // copy that matches what actually happened instead of telling the
  // admin "expired" when the real reason is different:
  //   - undo_expired   → the wall-clock window slipped past (the only
  //                      failure an honest admin will hit now that
  //                      staging is persisted, Task #495)
  //   - undo_consumed  → the staging row is gone (already used in
  //                      another tab, or the admin replayed an old
  //                      token by hand)
  //   - undo_not_yours → the token belongs to a different admin
  //                      (cross-user replay; the rightful owner can
  //                      still claim it)
  const undoClearDefaultViewHistoryMut = useMutation({
    mutationFn: (undoToken: string) =>
      jsonFetch<{ ok: true; restored: number }>(
        "/public-api/webhooks/default-view/history/undo",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: undoToken }),
        },
      ),
    onSuccess: (data) => {
      qc.invalidateQueries({
        queryKey: ["public-api-webhooks-default-view-history"],
      });
      toast({
        title: "Default view history restored",
        description:
          data.restored === 1
            ? "Brought back 1 archived default."
            : `Brought back ${data.restored} archived defaults.`,
      });
    },
    onError: (e: Error) => {
      // jsonFetch surfaces the server's `error` code as the Error
      // message, so we exact-match each known 410 code to a tailored
      // line and fall back to the raw message for anything else
      // (network blip, 5xx, etc).
      let description = e.message;
      if (e.message === "undo_expired") {
        description =
          "The undo window has expired — those entries are gone for good.";
      } else if (e.message === "undo_consumed") {
        // Covers both "already restored" (likely from a second tab)
        // and "this token was never staged" (typo / stale link).
        // Either way the staging row is gone, and "expired" would be
        // misleading — call out what really happened.
        description =
          "That undo has already been used (or the link is no longer valid). The history is up to date.";
      } else if (e.message === "undo_not_yours") {
        description =
          "That undo link belongs to a different admin and can't be used from this account.";
      }
      toast({
        title: "Couldn't undo the clear",
        description,
        variant: "destructive",
      });
    },
  });
  const clearDefaultViewHistoryMut = useMutation({
    mutationFn: () =>
      jsonFetch<{ ok: true; cleared: number; undoToken: string | null }>(
        "/public-api/webhooks/default-view/history",
        { method: "DELETE" },
      ),
    onSuccess: (data) => {
      qc.invalidateQueries({
        queryKey: ["public-api-webhooks-default-view-history"],
      });
      setClearHistoryConfirmOpen(false);
      // Task #422 — wrap the success toast around an "Undo" action
      // when the wipe actually removed something AND the server
      // staged an undo token. The button mirrors the affordance the
      // saved-views chip already uses (ToastAction → mutation), so
      // both recovery flows on this page read consistently. We also
      // schedule a self-dismiss right after the server-side window
      // (~15s + small buffer for network jitter) so an admin doesn't
      // see a stale Undo button minutes later that would just 410.
      if (data.cleared > 0 && data.undoToken) {
        const undoToken = data.undoToken;
        const t = toast({
          title: "Default view history cleared",
          description: `Removed ${data.cleared} archived default${data.cleared === 1 ? "" : "s"}.`,
          // Task #494 — wrap the Undo affordance in a self-ticking
          // countdown ("Undo (Ns)") so admins can see at a glance
          // how much of the recovery window is left, then flip to a
          // disabled "Expired" state for the final second instead of
          // the button just vanishing. Mirrors Gmail/Slack.
          action: (
            <UndoCountdownAction
              seconds={UNDO_COUNTDOWN_SECONDS}
              // Auto-dismiss is owned by the action so it can be
              // paused/resumed in lockstep with the visible countdown
              // when the admin hovers/focuses the toast (Task #550).
              // Sizing is unchanged: the visible "Undo (Ns)" ticks
              // down to 1, the button shows "Expired" for ~1s, and
              // only then does the toast slide away.
              dismissMs={UNDO_TOAST_DISMISS_MS}
              altText="Undo clearing the Default view history"
              onUndo={() => {
                t.dismiss();
                undoClearDefaultViewHistoryMut.mutate(undoToken);
              }}
              onDismiss={() => t.dismiss()}
              testId="button-undo-clear-default-view-history"
            />
          ),
        });
      } else if (data.cleared === 0) {
        toast({
          title: "Default view history cleared",
          description: "No archived defaults to remove.",
        });
      } else {
        // cleared > 0 but the server didn't hand back an undoToken
        // (shouldn't happen against the current backend, but guards
        // against a future contract regression). Confirm the wipe
        // honestly without dangling a "Undo" button we can't honour.
        toast({
          title: "Default view history cleared",
          description: `Removed ${data.cleared} archived default${data.cleared === 1 ? "" : "s"}. Undo is unavailable for this clear.`,
        });
      }
    },
    onError: (e: Error) => {
      toast({
        title: "Couldn't clear history",
        description: e.message,
        variant: "destructive",
      });
    },
  });
  // Restoring an archived default goes through the same PUT mutation
  // as the toolbar's "Set as default" button so the optimistic local
  // state, the chip metadata, and the history list all reconcile via
  // the existing onSuccess. Also apply it to the live toolbar so the
  // admin sees the restored filters take effect immediately.
  function restoreDefaultViewHistoryEntry(entry: DefaultViewHistoryEntry) {
    const v = entry.view;
    // Task #440: snapshot the prior hydrated default before the
    // optimistic write so the OCC stale_default_view toast can diff
    // correctly if the restore races a concurrent write.
    const prior = defaultView;
    setDefaultView(v);
    applyDefaultView(v);
    // Mutation expects { view, expectedUpdatedAt? } — passing the
    // bare view sends an empty body server-side, so the restore
    // would no-op the live default. Carry the current watermark so
    // the OCC check stays honest (Task #346).
    setDefaultViewMut.mutate({
      view: v,
      expectedUpdatedAt: defaultViewMeta.updatedAt ?? undefined,
      previousView: prior,
    });
    toast({
      title: "Default view restored",
      description:
        "Your toolbar and Default view chip are now using this baseline again.",
    });
  }
  // Task #437 — jump from a Default-view history diff segment to the
  // matching toolbar control. Restore is all-or-nothing; this gives
  // admins a precise alternative when only ONE knob actually needs
  // reverting. Behaviour is intentionally non-destructive: we focus
  // (and pre-select) the field so the next keystroke can overwrite
  // the current value, but we don't mutate state — the admin reads
  // the prior value off the segment they just clicked. A toast spells
  // out the no-mutation contract so a click never feels like a Restore
  // misclick. The lookup uses a `data-testid` to stay decoupled from
  // ref plumbing (the toolbar inputs already carry stable ones for
  // Playwright); falling back to a destructive toast when the control
  // is missing covers the future-proofing case where a layout change
  // moves it out of the toolbar.
  function focusToolbarField(targetTestId: string, fieldLabel: string): void {
    if (typeof document === "undefined") return;
    // The Manage views dialog is a Radix modal that traps focus, so
    // calling focus() on a control underneath it would silently bounce
    // back into the dialog. Close the dialog first, then defer the
    // focus to the next frame so the dialog has actually unmounted
    // before we look for the control. We don't await the close
    // animation explicitly — a single rAF is enough for Radix to
    // remove the focus trap; the toast confirms what just happened
    // either way.
    setManageViewsOpen(false);
    const apply = () => {
      const el = document.querySelector<HTMLElement>(
        `[data-testid="${targetTestId}"]`,
      );
      if (!el) {
        toast({
          title: "Couldn't focus this field",
          description:
            "The matching toolbar control isn't on the page right now. Reset the filters and try again.",
          variant: "destructive",
        });
        return;
      }
      // Center the control so a focus ring under the fold is visible.
      // smooth scrolling is a nicety, not a correctness requirement.
      try {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch {
        el.scrollIntoView();
      }
      // focus() so the focus ring + keyboard caret land on the right
      // input. select() pre-selects the existing value on text/number
      // inputs so a single keystroke can replace it without a manual
      // select-all — this is the closest the focus-only design gets to
      // "make it easy to revert just this knob".
      try {
        el.focus({ preventScroll: true });
      } catch {
        el.focus();
      }
      if (el instanceof HTMLInputElement) {
        try { el.select(); } catch { /* number inputs may throw on some browsers */ }
      }
      toast({
        title: `Focused ${fieldLabel}`,
        description:
          "Edit the value to revert just this one field. Use Restore if you'd rather roll the whole bundle back.",
      });
    };
    // 200ms covers the shadcn/Radix dialog close animation so the
    // focus trap is fully torn down before we look for the toolbar
    // control. A shorter delay (rAF) sometimes loses the race on
    // first paint right after a route transition.
    setTimeout(apply, 200);
  }
  // Task #911 — opt-in single-field revert. Companion to
  // `focusToolbarField` above: that helper is non-destructive
  // (focuses the matching toolbar control so the admin can edit it
  // themselves), this one writes the prior value AND saves a new
  // Default-view bundle that differs from the current one only in
  // that single field. Mirrors the persistence path of
  // `restoreDefaultViewHistoryEntry` (whole-bundle Restore) so the
  // chip metadata, the OCC watermark, and the history list all
  // reconcile through the same `setDefaultViewMut` plumbing. The
  // Undo affordance lives in the success toast and rolls the field
  // back through the same mutation so the recovery itself survives
  // reload — no special-case server hop needed.
  function applyPriorDefaultViewField(
    field: keyof DefaultView,
    priorValue: DefaultView[keyof DefaultView],
    fieldLabel: string,
  ): void {
    // Patching a single field only makes sense when there's a live
    // bundle to merge into. If the admin has cleared their default
    // since the row was archived, the only honest move is to point
    // them at the whole-bundle Restore button — patching `null` with
    // one field would silently invent a fresh default with the other
    // four fields blanked out.
    if (!defaultView) {
      toast({
        title: `Couldn't apply ${fieldLabel}`,
        description:
          "Your Default view is currently cleared, so there's no bundle to patch. Use Restore on this row to bring the whole baseline back instead.",
        variant: "destructive",
      });
      return;
    }
    const rollbackView = defaultView;
    const patched: DefaultView = { ...defaultView, [field]: priorValue };
    // No-op guard: if the toolbar (and live default) already match
    // the prior value — for example two segments both render but the
    // admin already manually reverted one — round-tripping the
    // server would log a confusing "no changes" history row and
    // burn an updated_at watermark for nothing.
    if (
      patched.subSort === defaultView.subSort &&
      patched.minMb === defaultView.minMb &&
      patched.minRows === defaultView.minRows &&
      patched.subUrlQuery === defaultView.subUrlQuery &&
      patched.pageSize === defaultView.pageSize
    ) {
      toast({
        title: `${fieldLabel} already matches`,
        description:
          "Your Default view is already on this prior value — nothing to apply.",
      });
      return;
    }
    // Close the dialog so the toolbar update is visible (otherwise
    // the modal sits in front of the very control the admin came
    // here to revert) and so the focus trap doesn't fight the
    // optimistic re-render.
    setManageViewsOpen(false);
    setDefaultView(patched);
    applyDefaultView(patched);
    setDefaultViewMut.mutate({
      view: patched,
      // Use the live watermark — same OCC contract as
      // restoreDefaultViewHistoryEntry — so a concurrent edit from
      // another tab/device is rejected with a 409 instead of
      // silently clobbering it.
      expectedUpdatedAt: defaultViewMeta.updatedAt ?? undefined,
      previousView: rollbackView,
    });
    // Task #948 — record the patch so the Manage views dialog can
    // expose a persistent "Undo last patch" control. Replaces any
    // prior tracked patch, so applying a second segment always
    // points the dialog affordance at the freshest one.
    setLastPriorPatch({
      field,
      fieldLabel,
      rollbackView,
      patched,
    });
    const t = toast({
      title: `Reverted ${fieldLabel}`,
      description:
        "Just this one field is back to its prior value — your Default view has been re-saved.",
      action: (
        <ToastAction
          altText={`Undo reverting ${fieldLabel}`}
          // Read the watermark off the ref, not the closure: the
          // apply mutation's onSuccess advances `defaultViewMeta` a
          // few hundred ms after the toast renders, so the closure-
          // captured value would 409 against itself when the admin
          // clicks Undo.
          onClick={() => {
            t.dismiss();
            setDefaultView(rollbackView);
            applyDefaultView(rollbackView);
            setDefaultViewMut.mutate({
              view: rollbackView,
              expectedUpdatedAt:
                defaultViewMetaRef.current.updatedAt ?? undefined,
              previousView: patched,
            });
            // Task #948 — clear the tracked patch so the dialog's
            // persistent "Undo last patch" affordance also goes
            // away. Without this it would briefly remain visible
            // (until the rollback PUT settles and the live default
            // no longer equals `patched`) and a second click would
            // try to roll back a roll-back, which is confusing.
            setLastPriorPatch(null);
          }}
          data-testid={`button-undo-default-view-history-diff-segment-apply-${field}`}
        >
          Undo
        </ToastAction>
      ),
    });
  }
  // Drag-to-reorder state for the Manage views dialog. `dragIndex` is the
  // row currently being dragged; `dragOverIndex` is the row the cursor is
  // hovering over so we can show a drop indicator. Both reset on drag end.
  // The pinned-shared section uses its own pair of indices (Task #319) so
  // a drag in one list doesn't accidentally render drop indicators in the
  // other.
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [pinnedDragIndex, setPinnedDragIndex] = useState<number | null>(null);
  const [pinnedDragOverIndex, setPinnedDragOverIndex] = useState<number | null>(null);
  // Task #332/#303: drag-to-reorder for chips directly in the main
  // chip row (the same Kanban-style affordance that the Manage views
  // dialog already exposes, but without forcing the admin to open the
  // dialog first). Two reorder buckets are supported in-row, matching
  // what the dialog itself can edit: PERSONAL chips (every admin can
  // reorder their own — the row is per-user) and PINNED SHARED chips
  // (org admins only, since the underlying PUT is org-admin gated).
  // Unpinned shared chips have no per-user order, so they remain
  // non-draggable in-row. We track by chip name rather than index
  // because the rendered chip row also contains the Default-view chip
  // and unpinned shared chips, so a pinned chip's visible position is
  // not its index in the pinned-shared sub-list. The kind tag lets
  // drag-over/drop ignore cross-bucket hovers — dragging a personal
  // chip over a pinned shared chip (or vice versa) is a no-op since
  // their orderings live in different stores.
  type ChipRowDragKind = "personal" | "pinned-shared";
  const [chipRowDragName, setChipRowDragName] = useState<string | null>(null);
  const [chipRowDragOverName, setChipRowDragOverName] = useState<string | null>(null);
  const [chipRowDragKind, setChipRowDragKind] = useState<ChipRowDragKind | null>(null);
  // Task #343 — keyboard-driven reorder for PINNED shared chips
  // directly in the chip row, mirroring the Manage views dialog's
  // Space/Arrow/Escape pattern (Task #304) so admins on a keyboard
  // or screen reader don't have to open the dialog to reorder. The
  // state is intentionally separate from `keyboardDragOriginal`
  // (which is dialog-scoped) so a row-level drag can't be cancelled
  // by the dialog's Escape handler and vice versa. We track the
  // grabbed chip by name (so React keeps focus on the same DOM node
  // as the chip slides through the row) and remember the starting
  // index so Escape can restore it. The bucket-scoped
  // `chipRowSrAnnouncement{Personal,PinnedShared}` strings (declared
  // a few lines below) are each piped into their own polite live
  // region rendered next to the chip row so screen readers narrate
  // every position change without the two buckets stepping on each
  // other (Task #491).
  const [chipRowKeyboardDragName, setChipRowKeyboardDragName] = useState<string | null>(null);
  const [chipRowKeyboardDragOriginIndex, setChipRowKeyboardDragOriginIndex] = useState<number | null>(null);
  // Snapshot of the FULL shared-chip order (every shared chip name,
  // not just pinned) at pickup time. Used by Escape / blur to revert
  // savedViews locally without a server round-trip, and as the
  // rollback payload for the single Drop-time mutation. We keep the
  // entire shared order — not just pinned names — because
  // commitChipRowReorder reorders shared chips wholesale and the
  // unpinned tail also needs to land back in its pre-grab order on
  // restore.
  const [chipRowKeyboardDragSharedSnapshot, setChipRowKeyboardDragSharedSnapshot] = useState<string[] | null>(null);
  // Task #377: snapshot of the FULL personal-chip order at pickup
  // time, used by Escape / blur to revert savedViews locally without
  // a server round-trip and as the rollback baseline for the single
  // Drop-time mutation. Kept separate from the shared snapshot above
  // so a personal-chip drag can't trample shared-chip restore state
  // (and vice versa) — same belt-and-braces split that
  // chipRowDragKind already enforces for mouse drag.
  const [chipRowKeyboardDragPersonalSnapshot, setChipRowKeyboardDragPersonalSnapshot] = useState<string[] | null>(null);
  // Task #377: which bucket the active keyboard drag belongs to.
  // Only one chip can be grabbed at a time, but a personal chip and
  // a shared chip can share a name (different scopes) — without this
  // discriminator both chips' renders would compute
  // `isChipKeyboardGrabbed === true` off `chipRowKeyboardDragName`
  // alone and the visual "grabbed" ring would light up on both.
  const [chipRowKeyboardDragKind, setChipRowKeyboardDragKind] = useState<ChipRowDragKind | null>(null);
  // Task #436 — keyboard insertion-line cue. Mirrors the mouse-drag
  // `chip-drop-line-<name>` indicator (Task #344) so sighted keyboard
  // users get the same visual hint of where the grabbed chip will
  // land. `chipRowKeyboardDropNeighborName` is the chip the line
  // attaches to (the neighbour the grabbed chip just slid past), and
  // `chipRowKeyboardDropNeighborSide` is the side of that neighbour
  // facing the grabbed chip's new slot — "left" when the grabbed
  // chip is now to the LEFT of the neighbour (so the gap is on the
  // neighbour's left edge) and "right" when grabbed sits to its
  // right. Both reset to null on pickup (no movement yet), drop,
  // Escape, and blur-cancel so the indicator only renders while a
  // grabbed chip has been actively moved by the keyboard.
  const [chipRowKeyboardDropNeighborName, setChipRowKeyboardDropNeighborName] = useState<string | null>(null);
  const [chipRowKeyboardDropNeighborSide, setChipRowKeyboardDropNeighborSide] = useState<"left" | "right" | null>(null);
  // Task #491 — split the chip-row keyboard-drag live region per
  // bucket so a pinned-shared grab's announcements (pickup, position,
  // drop, cancel) never collide with a personal grab's in a single
  // aria-live container. Mirrors the dialog's split between
  // `sr-manage-views-announcement` (personal) and
  // `sr-pinned-shared-announcement` (pinned-shared) so screen readers
  // narrate the in-row UX the same way they narrate the dialog's. The
  // two regions are both rendered in the chip-row block and only one
  // ever has non-empty text at a time (the keyboard handler is gated
  // on `chipDragKind`), but keeping them physically separate avoids
  // the SR-buffer-flushing issue where back-to-back updates to a
  // single live region get coalesced or dropped by some readers.
  const [chipRowSrAnnouncementPersonal, setChipRowSrAnnouncementPersonal] = useState("");
  const [chipRowSrAnnouncementPinnedShared, setChipRowSrAnnouncementPinnedShared] = useState("");
  // Task #391 — third bucket-scoped polite live region for the
  // UNPINNED shared chip affordance. Unpinned shared chips have no
  // per-user pin order so they aren't part of the keyboard-drag state
  // machine the personal / pinned-shared buckets share, but org
  // admins can still pick a focused unpinned chip up with Space (to
  // pin-and-place it inline so the existing pinned-shared drag from
  // Task #343 takes over for further reordering) or hop into the
  // Manage views dialog with "m". Their announcements get their own
  // region for the same reason the personal / pinned-shared regions
  // were split (Task #491) — back-to-back updates on a single live
  // region get coalesced or dropped by some readers, and the three
  // affordances each have their own SR copy that mustn't collide.
  const [chipRowSrAnnouncementUnpinnedShared, setChipRowSrAnnouncementUnpinnedShared] = useState("");
  // Task #319: per-user reorder of PINNED shared chips. Only chips the
  // caller has actually pinned are listed here — unpinned shared chips
  // have no per-user order. The original snapshot is held alongside so
  // commit can detect "no actual change" and skip the round-trip.
  const [pinnedSharedDraftOrder, setPinnedSharedDraftOrder] = useState<string[]>([]);
  const [pinnedSharedSnapshot, setPinnedSharedSnapshot] = useState<string[]>([]);
  // Task #304 — keyboard-driven drag mode. Mirrors the dnd-kit aria
  // pattern: focus the grip handle, hit Space to "pick up" the row,
  // arrow keys to move it, Space again to drop, Escape to cancel
  // (which restores the original index). We track which view is
  // currently grabbed by name so React can keep focus on the same DOM
  // node as the row migrates through the list, and remember its
  // starting index so Escape can put it back. `srAnnouncement` is
  // piped into a polite/assertive live region inside the dialog so
  // screen readers narrate every position change.
  const [keyboardDragOriginal, setKeyboardDragOriginal] = useState<string | null>(null);
  const [keyboardDragOrigIndex, setKeyboardDragOrigIndex] = useState<number | null>(null);
  const [srAnnouncement, setSrAnnouncement] = useState("");
  // Task #423 — same Space/Arrow/Escape keyboard drag mode as the
  // personal-views block above, but scoped to the pinned-shared
  // sub-list so a drag in one block can't be cancelled by the other.
  // Mirrors the personal block's three-state shape: name of the
  // grabbed pinned chip (kept by name so React can keep focus on the
  // same DOM node as the row migrates), origin index for
  // Escape-to-restore, and a separate polite live region buffer so
  // the two lists' announcements don't collide in a single
  // aria-live region.
  const [pinnedKeyboardDragOriginal, setPinnedKeyboardDragOriginal] = useState<string | null>(null);
  const [pinnedKeyboardDragOrigIndex, setPinnedKeyboardDragOrigIndex] = useState<number | null>(null);
  const [pinnedSrAnnouncement, setPinnedSrAnnouncement] = useState("");
  // Task #448 — extend the chip-row insertion-line cue (Task #436) to
  // the Manage views dialog so sighted keyboard users see WHERE the
  // grabbed row will land instead of just a top/bottom border on the
  // grabbed row itself. The cue attaches to the neighbour the grabbed
  // row just slid past — for ArrowUp the previously-above neighbour
  // is now BELOW the grabbed row so the gap (and Space-to-drop slot)
  // is on that neighbour's TOP edge ("above"); for ArrowDown the
  // previously-below neighbour is now ABOVE the grabbed row so the
  // gap is on its BOTTOM edge ("below"). Both reset to null on
  // pickup (no movement yet), drop, Escape, blur out of the dialog,
  // and dialog close so the indicator only renders while the row has
  // been actively moved by the keyboard. Mirrors the chip-row's
  // `chipRowKeyboardDropNeighbor*` pair (see Task #436) so both
  // surfaces use the same visual + state pattern.
  const [manageKbDropNeighborOriginal, setManageKbDropNeighborOriginal] = useState<string | null>(null);
  const [manageKbDropNeighborSide, setManageKbDropNeighborSide] = useState<"above" | "below" | null>(null);
  // Task #448 — same neighbour-line state for the pinned-shared
  // block. Kept distinct from the personal block's pair so a drag in
  // one block can't accidentally light up a neighbour in the other
  // (single-active-drag invariant from Task #423 also applies).
  const [pinnedKbDropNeighborOriginal, setPinnedKbDropNeighborOriginal] = useState<string | null>(null);
  const [pinnedKbDropNeighborSide, setPinnedKbDropNeighborSide] = useState<"above" | "below" | null>(null);
  // Manage-views dialog edits PERSONAL chips for renames/reorders, and
  // (since Task #319) the per-user order of PINNED shared chips. The
  // shared chip *content* and global ordering remain author-owned and
  // are edited via the chip's own controls — only the caller's pin
  // order is in scope here.
  function openManageViewsDialog(opts?: { focusHiddenShared?: boolean }) {
    const personalViews = savedViews.filter((v) => (v.scope ?? "user") === "user");
    const drafts: Record<string, string> = {};
    for (const v of personalViews) drafts[v.name] = v.name;
    setViewDrafts(drafts);
    setManageDraftOrder(personalViews.map((v) => v.name));
    // Snapshot the caller's currently pinned shared chips in the order
    // the server returned them (which is already the live pin order).
    const pinnedShared = savedViews
      .filter((v) => (v.scope ?? "user") === "org" && v.pinned === true)
      .map((v) => v.name);
    setPinnedSharedDraftOrder(pinnedShared);
    setPinnedSharedSnapshot(pinnedShared);
    setManageViewsError(null);
    setDragIndex(null);
    setDragOverIndex(null);
    setPinnedDragIndex(null);
    setPinnedDragOverIndex(null);
    setKeyboardDragOriginal(null);
    setKeyboardDragOrigIndex(null);
    setSrAnnouncement("");
    setPinnedKeyboardDragOriginal(null);
    setPinnedKeyboardDragOrigIndex(null);
    setPinnedSrAnnouncement("");
    // Task #492: every fresh open of the dialog starts with the
    // history list collapsed to its default page-cap so admins
    // don't reopen into a long expanded list from a previous
    // session. The Cancel button bypasses Radix's onOpenChange
    // (it sets manageViewsOpen=false directly), so we can't rely
    // on the close handler alone to reset this — resetting on
    // open closes that gap regardless of which path tore the
    // dialog down.
    setHistoryExpanded(false);
    // Task #318: a regular "Manage views" click opens at the top of
    // the dialog as before; only the "N hidden" indicator path sets
    // this flag so the effect below scrolls to the Hidden shared
    // views section.
    setScrollToHiddenSharedOnOpen(opts?.focusHiddenShared === true);
    setManageViewsOpen(true);
  }
  // Task #318: once the dialog has actually mounted (and the Hidden
  // shared views section's ref is attached), scroll it into view if
  // the open was triggered by the "N hidden" indicator. Radix mounts
  // DialogContent on the next render, so we wait for two animation
  // frames (one for the mount, one for layout) before measuring —
  // this is more deterministic than a fixed setTimeout on slow
  // clients. The flag is cleared after the scroll runs and on dialog
  // close so a subsequent regular open of the dialog stays at the
  // top.
  useEffect(() => {
    if (!manageViewsOpen || !scrollToHiddenSharedOnOpen) return;
    let raf2 = 0;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        const el = hiddenSharedSectionRef.current;
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "start" });
        }
        setScrollToHiddenSharedOnOpen(false);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
    };
  }, [manageViewsOpen, scrollToHiddenSharedOnOpen]);
  function movePinnedSharedDraft(index: number, delta: -1 | 1) {
    setPinnedSharedDraftOrder((prev) => {
      const target = index + delta;
      if (index < 0 || index >= prev.length) return prev;
      if (target < 0 || target >= prev.length) return prev;
      const next = prev.slice();
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }
  function reorderPinnedSharedDraft(from: number, to: number) {
    setPinnedSharedDraftOrder((prev) => {
      if (from < 0 || from >= prev.length) return prev;
      if (to < 0 || to >= prev.length) return prev;
      if (from === to) return prev;
      const next = prev.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }
  function moveManageDraft(index: number, delta: -1 | 1) {
    setManageDraftOrder((prev) => {
      const target = index + delta;
      if (index < 0 || index >= prev.length) return prev;
      if (target < 0 || target >= prev.length) return prev;
      const next = prev.slice();
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }
  function reorderManageDraft(from: number, to: number) {
    setManageDraftOrder((prev) => {
      if (from < 0 || from >= prev.length) return prev;
      if (to < 0 || to >= prev.length) return prev;
      if (from === to) return prev;
      const next = prev.slice();
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }
  function commitManageViews() {
    // Validate every draft first so we either apply them all or none —
    // partial renames would leave the list in a confusing half-applied
    // state if the second name failed validation.
    const resolved: { original: string; next: string }[] = [];
    for (const original of manageDraftOrder) {
      const draft = (viewDrafts[original] ?? original).trim();
      if (!draft) {
        setManageViewsError(`"${original}" needs a name.`);
        return;
      }
      if (draft.length > 60) {
        setManageViewsError(`"${draft}" is too long (max 60 characters).`);
        return;
      }
      resolved.push({ original, next: draft });
    }
    const seen = new Set<string>();
    for (const { next } of resolved) {
      if (seen.has(next)) {
        setManageViewsError(`Two views can't share the name "${next}".`);
        return;
      }
      seen.add(next);
    }
    const personalByOriginal = new Map(
      savedViews
        .filter((v) => (v.scope ?? "user") === "user")
        .map((v) => [v.name, v]),
    );
    const nextPersonal = resolved.map(({ original, next }) => {
      const base = personalByOriginal.get(original);
      // base is guaranteed: manageDraftOrder is seeded from the personal
      // subset of savedViews and the dialog has no entry point for
      // adding new views.
      return { ...(base as SavedView), name: next, scope: "user" as const };
    });
    // Optimistic local update so the chip row reorders/renames
    // immediately. We preserve the shared (org-wide) views as-is —
    // the manage dialog only deals with personal chips, so they must
    // not vanish from the local list while the server round-trip is
    // in flight. The replace mutation will overwrite this with the
    // server's authoritative ordered list (which includes shared
    // chips) on success, or restore on failure via the onError refetch.
    // Pinned shared chips are reordered into the caller's chosen
    // pin order (Task #319) within the shared bucket, with unpinned
    // shared chips kept after them in their existing relative order.
    const sharedAll = savedViews.filter((v) => (v.scope ?? "user") === "org");
    const sharedPinnedIndex = new Map(
      pinnedSharedDraftOrder.map((name, i) => [name, i] as const),
    );
    const sharedReordered = sharedAll.slice().sort((a, b) => {
      const aRank = sharedPinnedIndex.has(a.name)
        ? sharedPinnedIndex.get(a.name)!
        : Number.MAX_SAFE_INTEGER;
      const bRank = sharedPinnedIndex.has(b.name)
        ? sharedPinnedIndex.get(b.name)!
        : Number.MAX_SAFE_INTEGER;
      return aRank - bRank;
    });
    // Snapshot the pre-optimistic shared-pin order so the pinned-
    // reorder mutation can roll back to it on failure (Task #331).
    // We only need the names of pinned shared chips in their pre-save
    // order — the personal renames/reorder is owned by replaceViewsMut
    // and recovers on its own via query invalidation.
    const rollbackSharedOrder = savedViews
      .filter((v) => (v.scope ?? "user") === "org")
      .map((v) => v.name);
    setSavedViews([...nextPersonal, ...sharedReordered]);
    // Skip the personal-replace POST when there's nothing personal to
    // save — Task #319 added a path where the dialog is opened solely
    // to reorder pinned shared chips. Firing replace with an empty
    // array would issue a needless wipe-then-restore round-trip and
    // could race a concurrent personal upsert from another tab.
    if (nextPersonal.length > 0) {
      replaceViewsMut.mutate(nextPersonal);
    }
    // Only fire the pinned-shared reorder if the order actually
    // changed — re-saving the dialog with no pin reshuffle shouldn't
    // generate a needless round-trip (or a "Couldn't reorder pinned
    // views" toast on a transient failure).
    const pinnedChanged =
      pinnedSharedDraftOrder.length !== pinnedSharedSnapshot.length ||
      pinnedSharedDraftOrder.some((n, i) => n !== pinnedSharedSnapshot[i]);
    if (pinnedChanged) {
      reorderPinnedSharedMut.mutate({
        names: pinnedSharedDraftOrder,
        rollbackSharedOrder,
      });
    }
    setManageViewsOpen(false);
    setManageViewsError(null);
    // The immediate toast confirms the personal renames/reorder that
    // were applied optimistically. The pinned-shared reorder is async
    // and gets its own success/failure toast from the mutation
    // handlers (Task #331), so we don't claim it's "synced" here
    // before the API has actually responded.
    toast({
      title: "Views updated",
      description: "Saved view names and order are now synced to your account.",
    });
  }
  // Task #332: in-row reorder of pinned shared chips. Computes the
  // current pinned-shared order from `savedViews` (the server returns
  // pinned chips first, in their `pin_sort_order`), moves `fromName`
  // ahead of `toName`, applies the result optimistically, and pushes
  // the new order through the same mutation the Manage views dialog
  // uses. The optimistic update mirrors the shared/personal split in
  // commitManageViews so personal chips and unpinned shared chips
  // stay in their existing relative positions.
  function commitChipRowReorder(fromName: string, toName: string) {
    if (fromName === toName) return;
    const currentOrder = savedViews
      .filter((v) => (v.scope ?? "user") === "org" && v.pinned === true)
      .map((v) => v.name);
    const fromIdx = currentOrder.indexOf(fromName);
    const toIdx = currentOrder.indexOf(toName);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const next = currentOrder.slice();
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    const personalAll = savedViews.filter((v) => (v.scope ?? "user") === "user");
    const sharedAll = savedViews.filter((v) => (v.scope ?? "user") === "org");
    // Snapshot the pre-optimistic shared order (every shared chip,
    // not just pinned) so `reorderPinnedSharedMut`'s onError handler
    // can restore the row if the server PUT fails. This mirrors the
    // shape the Manage views dialog passes in `commitManageViews`
    // and is required because the mutation reads
    // `vars.rollbackSharedOrder` unconditionally on error.
    const rollbackSharedOrder = sharedAll.map((v) => v.name);
    const sharedRank = new Map(next.map((n, i) => [n, i] as const));
    const sharedReordered = sharedAll.slice().sort((a, b) => {
      const aRank = sharedRank.has(a.name)
        ? sharedRank.get(a.name)!
        : Number.MAX_SAFE_INTEGER;
      const bRank = sharedRank.has(b.name)
        ? sharedRank.get(b.name)!
        : Number.MAX_SAFE_INTEGER;
      return aRank - bRank;
    });
    setSavedViews([...personalAll, ...sharedReordered]);
    reorderPinnedSharedMut.mutate({ names: next, rollbackSharedOrder });
  }
  // Task #343: LOCAL-only sibling swap inside the chip row's
  // pinned-shared bucket while a keyboard drag is in progress. Each
  // arrow press only updates `savedViews` so the chip visibly slides
  // through the row; the server PUT is deferred until Space/Enter
  // drop (`commitChipRowKeyboardDrop`). This avoids two race
  // conditions: (1) multiple in-flight reorder PUTs from rapid arrow
  // presses arriving out of order on the server, and (2) Escape
  // racing earlier moves' PUTs that would still land after the
  // local restore. Returns the new index so the caller can build the
  // live-region announcement.
  function moveChipRowPinnedSharedLocal(name: string, delta: -1 | 1): {
    newIndex: number;
    total: number;
  } | null {
    const order = savedViews
      .filter((v) => (v.scope ?? "user") === "org" && v.pinned === true)
      .map((v) => v.name);
    const idx = order.indexOf(name);
    if (idx < 0) return null;
    const target = idx + delta;
    if (target < 0 || target >= order.length) return null;
    const nextPinned = order.slice();
    const [moved] = nextPinned.splice(idx, 1);
    nextPinned.splice(target, 0, moved);
    setSavedViews((prev) => {
      const personalAll = prev.filter((v) => (v.scope ?? "user") === "user");
      const sharedAll = prev.filter((v) => (v.scope ?? "user") === "org");
      const sharedRank = new Map(nextPinned.map((n, i) => [n, i] as const));
      const sharedReordered = sharedAll.slice().sort((a, b) => {
        const aRank = sharedRank.has(a.name)
          ? sharedRank.get(a.name)!
          : Number.MAX_SAFE_INTEGER;
        const bRank = sharedRank.has(b.name)
          ? sharedRank.get(b.name)!
          : Number.MAX_SAFE_INTEGER;
        return aRank - bRank;
      });
      return [...personalAll, ...sharedReordered];
    });
    return { newIndex: target, total: order.length };
  }
  // Task #343: LOCAL-only restore on Escape / blur. Reverts the
  // shared-chip portion of `savedViews` to the snapshot captured at
  // pickup. No server PUT is fired — any moves the admin made during
  // the grab were also local-only, so nothing has been persisted yet
  // that needs undoing on the server.
  function restoreChipRowKeyboardCancel(snapshot: string[]): void {
    setSavedViews((prev) => {
      const personalAll = prev.filter((v) => (v.scope ?? "user") === "user");
      const sharedAll = prev.filter((v) => (v.scope ?? "user") === "org");
      const rank = new Map(snapshot.map((n, i) => [n, i] as const));
      const sharedRestored = sharedAll.slice().sort((a, b) => {
        const aRank = rank.has(a.name) ? rank.get(a.name)! : Number.MAX_SAFE_INTEGER;
        const bRank = rank.has(b.name) ? rank.get(b.name)! : Number.MAX_SAFE_INTEGER;
        return aRank - bRank;
      });
      return [...personalAll, ...sharedRestored];
    });
  }
  // Task #343: single server commit when the admin drops a grabbed
  // pinned-shared chip with Space/Enter. Computes the final pinned
  // order off the current `savedViews` (which already reflects all
  // local arrow moves) and fires exactly one reorder PUT, passing
  // the pickup-time snapshot as `rollbackSharedOrder` so the
  // mutation can revert the row to its pre-grab order if the server
  // rejects the change. No-op if the final order matches the
  // snapshot's pinned subset (e.g. equal arrows left/right or no
  // arrows at all between pickup and drop) so we don't generate a
  // needless round-trip or a "Couldn't reorder pinned views" toast
  // on a transient failure.
  function commitChipRowKeyboardDrop(snapshot: string[]): void {
    const finalPinned = savedViews
      .filter((v) => (v.scope ?? "user") === "org" && v.pinned === true)
      .map((v) => v.name);
    const snapshotPinned = snapshot.filter((n) => finalPinned.includes(n));
    const unchanged =
      finalPinned.length === snapshotPinned.length &&
      finalPinned.every((n, i) => n === snapshotPinned[i]);
    if (unchanged) return;
    reorderPinnedSharedMut.mutate({
      names: finalPinned,
      rollbackSharedOrder: snapshot,
    });
  }
  // Task #303: in-row reorder of PERSONAL chips, mirroring the
  // pinned-shared in-row reorder above. Pulls the current personal
  // order off `savedViews`, splices the dragged chip ahead of the
  // drop target, applies the result optimistically (keeping shared
  // chips in their existing relative position so unrelated chips
  // don't visually jump), and replays the change through the same
  // wholesale-replace mutation the Manage views dialog uses. Personal
  // chips are per-user, so every admin can reorder their own row —
  // no role gate needed here (the gate lives in the rendered chip's
  // `isChipDraggable` for the pinned-shared branch only).
  function commitPersonalChipRowReorder(fromName: string, toName: string) {
    if (fromName === toName) return;
    const personalAll = savedViews.filter((v) => (v.scope ?? "user") === "user");
    const sharedAll = savedViews.filter((v) => (v.scope ?? "user") === "org");
    const fromIdx = personalAll.findIndex((v) => v.name === fromName);
    const toIdx = personalAll.findIndex((v) => v.name === toName);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const next = personalAll.slice();
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setSavedViews([...next, ...sharedAll]);
    replaceViewsMut.mutate(next);
  }
  // Task #377: LOCAL-only swap of a personal chip while a keyboard
  // drag is in progress — mirror of `moveChipRowPinnedSharedLocal`
  // for the personal bucket. Each arrow press only updates
  // `savedViews`; the server replace is deferred until Space/Enter
  // drop (`commitChipRowPersonalKeyboardDrop`) for the same two
  // reasons as the pinned-shared variant: rapid arrow presses must
  // not stack multiple in-flight reorders that arrive out of order
  // on the server, and Escape must not race earlier moves' PUTs
  // that would still land after the local restore. Returns the new
  // index so the caller can build the live-region announcement.
  function moveChipRowPersonalLocal(name: string, delta: -1 | 1): {
    newIndex: number;
    total: number;
  } | null {
    const order = savedViews
      .filter((v) => (v.scope ?? "user") === "user")
      .map((v) => v.name);
    const idx = order.indexOf(name);
    if (idx < 0) return null;
    const target = idx + delta;
    if (target < 0 || target >= order.length) return null;
    const nextPersonal = order.slice();
    const [moved] = nextPersonal.splice(idx, 1);
    nextPersonal.splice(target, 0, moved);
    setSavedViews((prev) => {
      const personalAll = prev.filter((v) => (v.scope ?? "user") === "user");
      const sharedAll = prev.filter((v) => (v.scope ?? "user") === "org");
      const personalRank = new Map(nextPersonal.map((n, i) => [n, i] as const));
      const personalReordered = personalAll.slice().sort((a, b) => {
        const aRank = personalRank.has(a.name)
          ? personalRank.get(a.name)!
          : Number.MAX_SAFE_INTEGER;
        const bRank = personalRank.has(b.name)
          ? personalRank.get(b.name)!
          : Number.MAX_SAFE_INTEGER;
        return aRank - bRank;
      });
      return [...personalReordered, ...sharedAll];
    });
    return { newIndex: target, total: order.length };
  }
  // Task #377: LOCAL-only restore on Escape / blur for the personal
  // bucket — mirror of `restoreChipRowKeyboardCancel`. Reverts the
  // personal portion of `savedViews` to the snapshot captured at
  // pickup. No server PUT is fired — any moves the admin made
  // during the grab were also local-only, so nothing has been
  // persisted yet that needs undoing on the server.
  function restoreChipRowPersonalKeyboardCancel(snapshot: string[]): void {
    setSavedViews((prev) => {
      const personalAll = prev.filter((v) => (v.scope ?? "user") === "user");
      const sharedAll = prev.filter((v) => (v.scope ?? "user") === "org");
      const rank = new Map(snapshot.map((n, i) => [n, i] as const));
      const personalRestored = personalAll.slice().sort((a, b) => {
        const aRank = rank.has(a.name) ? rank.get(a.name)! : Number.MAX_SAFE_INTEGER;
        const bRank = rank.has(b.name) ? rank.get(b.name)! : Number.MAX_SAFE_INTEGER;
        return aRank - bRank;
      });
      return [...personalRestored, ...sharedAll];
    });
  }
  // Task #377: single server commit when the admin drops a grabbed
  // personal chip with Space/Enter — mirror of
  // `commitChipRowKeyboardDrop`. Computes the final personal order
  // off the current `savedViews` (which already reflects all local
  // arrow moves) and fires exactly one replace mutation. No-op if
  // the final order matches the snapshot (e.g. equal arrows
  // left/right or no arrows at all between pickup and drop) so we
  // don't generate a needless round-trip. The wholesale-replace
  // mutation is the same one `commitPersonalChipRowReorder` uses
  // for mouse drag, so the server handler and optimistic-merge
  // logic are unchanged.
  function commitChipRowPersonalKeyboardDrop(snapshot: string[]): void {
    const finalPersonal = savedViews.filter((v) => (v.scope ?? "user") === "user");
    const finalNames = finalPersonal.map((v) => v.name);
    const unchanged =
      finalNames.length === snapshot.length &&
      finalNames.every((n, i) => n === snapshot[i]);
    if (unchanged) return;
    replaceViewsMut.mutate(finalPersonal);
  }
  function openSaveViewDialog() {
    setSaveViewName("");
    setSaveViewError(null);
    // If the active view is already shared, default the toggle on so
    // re-saving it keeps it shared (org admins routinely tweak shared
    // chips). Otherwise default off — sharing is opt-in.
    setSaveViewShared(activeView?.scope === "org");
    // Task #971: regular new-view path runs through the normal
    // `shared && isOrgAdmin` gate; clear the force-scope override
    // that the "Edit chip" entry might have set on a prior open.
    setSaveViewForceScope(null);
    // Task #350 — clear any leftover stale-peer warning from a prior
    // open and snapshot the events cursor so only events that arrive
    // AFTER this open count toward the inline warning. Without the
    // snapshot, an "updated" event that just toasted moments earlier
    // would surface as a warning the instant the dialog opens.
    setStaleSavePeer(null);
    dialogOpenedSinceRef.current = sharedViewSinceRef.current;
    setSaveViewOpen(true);
  }
  function commitSavedView() {
    const name = saveViewName.trim();
    if (!name) {
      setSaveViewError("Please enter a name for this view.");
      return;
    }
    if (name.length > 60) {
      setSaveViewError("Name is too long (max 60 characters).");
      return;
    }
    if (
      subSort === null &&
      minMb.trim() === "" &&
      minRows.trim() === "" &&
      subUrlQuery.trim() === ""
    ) {
      setSaveViewError("Set a sort or filter before saving a view.");
      return;
    }
    // Sharing is org-admin only for *new* views. The toggle is hidden
    // for everyone else, and we belt-and-braces here so a tampered
    // DOM can't smuggle shared=true past the front door — the server
    // enforces this too.
    //
    // Task #971: an author editing their own existing org chip
    // bypasses the isOrgAdmin gate via `saveViewForceScope` — the
    // server already permits author edits to a shared row even when
    // the author is not currently org_admin, so the UI must preserve
    // org scope on the re-save instead of silently demoting it to a
    // personal chip.
    const shared =
      saveViewForceScope !== null
        ? saveViewForceScope === "org"
        : saveViewShared && isOrgAdmin;
    // Capture the server-known watermark BEFORE mutating local state so
    // we can hand it to the upsert as `expectedUpdatedAt` (Task #307).
    // If the row is brand-new locally OR was created in this session
    // before the server first hydrated, there's no prior server stamp
    // to send — that path skips OCC and falls back to last-write-wins,
    // matching pre-307 behaviour for first-time saves.
    const priorServerStamp = savedViews.find(
      (v) => v.name === name && (v.scope ?? "user") === (shared ? "org" : "user"),
    )?.updatedAt;
    const next: SavedView = {
      name,
      subSort,
      minMb: minMb.trim(),
      minRows: minRows.trim(),
      subUrlQuery: subUrlQuery.trim(),
      scope: shared ? "org" : "user",
      // Author bookkeeping so the optimistic local insert renders the
      // chip with the correct author affordances; the server's
      // response will overwrite this with the authoritative values.
      authorUserId: user?.id,
      authorName: user?.fullName ?? user?.username ?? null,
      // Carry the server's last-known watermark forward verbatim — we
      // intentionally do NOT manufacture a client-side timestamp here
      // because doing so depended on local clock truth and could
      // outlive the server's authoritative response under skew. The
      // mutation's onSuccess replaces the row wholesale with what the
      // server returned, restoring the correct watermark.
      updatedAt: priorServerStamp,
      // Mark the optimistic insert/update so the merge step in the
      // hydrate effect preserves it across a background polling
      // refetch that lands before the upsert mutation completes.
      // Cleared by the mutation's onSuccess handler (Task #307).
      __optimistic: true,
    };
    // Optimistic local update so the chip appears instantly; the
    // mutation will overwrite this with the server's authoritative
    // list (and surface errors via toast) once the round-trip lands.
    setSavedViews((prev) => {
      const idx = prev.findIndex(
        (v) => v.name === name && (v.scope ?? "user") === next.scope,
      );
      if (idx === -1) return [...prev, next];
      const copy = prev.slice();
      copy[idx] = next;
      return copy;
    });
    upsertViewMut.mutate({ view: next, expectedUpdatedAt: priorServerStamp });
    setSaveViewOpen(false);
    // Task #350 — admin chose to commit (possibly over a warning); the
    // OCC stale_view modal will still catch the actual race if the
    // upsert collides on the server, so we advance the watermark past
    // everything we've seen and clear the inline warning so it doesn't
    // reappear if the dialog is reopened with the same name.
    dialogOpenedSinceRef.current = Math.max(
      dialogOpenedSinceRef.current,
      staleSavePeer?.eventId ?? 0,
      sharedViewSinceRef.current,
    );
    setStaleSavePeer(null);
    toast({
      title: "View saved",
      description: shared
        ? `"${name}" is now shared with everyone in your org.`
        : `"${name}" is now a quick-pick chip on every device you sign in to.`,
    });
  }

  // Stable callback wrappers for the extracted SaveViewDialog.
  // The dialog is React.memo'd so unrelated parent re-renders (e.g.
  // deliveries refetches, system-status polls, retention staleness
  // ticks) don't cascade into it. The parent helpers below
  // (commitSavedView, reloadLatestForSaveDialog, otherEditorsFor) are
  // recreated each render and would defeat memoization if passed
  // directly, so we route through a mutable ref + useCallback so the
  // dialog sees a referentially-stable function while still calling
  // the latest closure on click.
  const saveDialogHandlersRef = useRef({
    commitSavedView,
    reloadLatestForSaveDialog,
    otherEditorsFor,
  });
  saveDialogHandlersRef.current = {
    commitSavedView,
    reloadLatestForSaveDialog,
    otherEditorsFor,
  };
  const stableCommitSavedView = useCallback(() => {
    saveDialogHandlersRef.current.commitSavedView();
  }, []);
  const stableReloadLatestForSaveDialog = useCallback(() => {
    return saveDialogHandlersRef.current.reloadLatestForSaveDialog();
  }, []);
  const stableOtherEditorsFor = useCallback((viewName: string) => {
    return saveDialogHandlersRef.current.otherEditorsFor(viewName);
  }, []);
  const onCloseSaveViewDialog = useCallback(() => {
    setSaveViewOpen(false);
    setSaveViewForceScope(null);
  }, []);

  // Task #334 — resolve a stale-view collision by force-overwriting
  // the server's current row with the admin's pending edit. We
  // re-issue the upsert with the *server's* fresh `updatedAt` as the
  // new OCC watermark, so the conditional UPDATE matches the current
  // row exactly and the admin's values land on top of it. The local
  // optimistic insert is left in place so the chip continues to show
  // the admin's values across the round-trip; onSuccess will then
  // merge in the server's response and clear the optimistic flag.
  function resolveStaleViewKeepMine() {
    if (!staleViewConflict) return;
    const { pending, current } = staleViewConflict;
    const next: SavedView = {
      ...pending,
      // Carry the just-observed server watermark forward so the
      // server's OCC check accepts this write. The mutation's
      // onSuccess will replace this with the new authoritative stamp.
      updatedAt: current.updatedAt,
      __optimistic: true,
    };
    setSavedViews((prev) => {
      const idx = prev.findIndex(
        (v) => v.name === next.name && (v.scope ?? "user") === (next.scope ?? "user"),
      );
      if (idx === -1) return [...prev, next];
      const copy = prev.slice();
      copy[idx] = next;
      return copy;
    });
    upsertViewMut.mutate({ view: next, expectedUpdatedAt: current.updatedAt });
    setStaleViewConflict(null);
    setMergeChoices({});
    toast({
      title: "Re-saving your edit",
      description: `"${next.name}" will overwrite the version from the other tab.`,
    });
  }

  // Task #334 — resolve a stale-view collision by discarding the
  // admin's pending edit and accepting the server's current row.
  // We splice the server row into local state (clearing the
  // optimistic flag so a background refetch doesn't preserve our
  // stale local copy), invalidate so the canonical list re-syncs,
  // and — if the conflicting view was the active filter — re-apply
  // the server's filters into the live editor state so the admin
  // sees what they're agreeing to.
  function resolveStaleViewUseTheirs() {
    if (!staleViewConflict) return;
    const { pending, current } = staleViewConflict;
    const cleanCurrent: SavedView = { ...current, __optimistic: false };
    setSavedViews((prev) => {
      const idx = prev.findIndex(
        (v) =>
          v.name === cleanCurrent.name
          && (v.scope ?? "user") === (cleanCurrent.scope ?? "user"),
      );
      if (idx === -1) return [...prev, cleanCurrent];
      const copy = prev.slice();
      copy[idx] = cleanCurrent;
      return copy;
    });
    // If the admin was actively editing this view's filters when the
    // collision happened, sync the live filter inputs to the server's
    // copy so the editor doesn't continue to show the discarded edit.
    const wasActive =
      subSort === pending.subSort
      && minMb.trim() === pending.minMb
      && minRows.trim() === pending.minRows
      && subUrlQuery.trim() === pending.subUrlQuery;
    if (wasActive) {
      setSubSort(cleanCurrent.subSort);
      setMinMb(cleanCurrent.minMb);
      setMinRows(cleanCurrent.minRows);
      setSubUrlQuery(cleanCurrent.subUrlQuery);
    }
    qc.invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] });
    setStaleViewConflict(null);
    setMergeChoices({});
    toast({
      title: "Loaded the other tab's version",
      description: `"${cleanCurrent.name}" now shows the saved values from the other tab.`,
    });
  }

  // Task #345 — resolve a stale-view collision by committing a merged
  // result: each diff field uses whichever side the admin selected
  // (mergeChoices[key]), and the upsert is re-issued with the
  // server's just-observed watermark as the new OCC token. This is
  // the third path alongside Keep mine / Use theirs and lets admins
  // pick per-field rather than all-or-nothing — useful when each
  // tab edited a different filter and both edits should land.
  //
  // Both the live editor state AND the optimistic local row are
  // updated with the merged values so the chip reflects the merge
  // immediately (mirroring the Keep mine path), and the mutation's
  // onSuccess clears the optimistic flag and replaces the row with
  // the server's authoritative copy.
  function resolveStaleViewMerge() {
    if (!staleViewConflict) return;
    const { pending, current } = staleViewConflict;
    const pickSort = mergeChoices.sort === "theirs" ? current.subSort : pending.subSort;
    const pickMinMb = mergeChoices.minMb === "theirs" ? current.minMb : pending.minMb;
    const pickMinRows = mergeChoices.minRows === "theirs" ? current.minRows : pending.minRows;
    const pickSubUrlQuery =
      mergeChoices.subUrlQuery === "theirs" ? current.subUrlQuery : pending.subUrlQuery;
    const merged: SavedView = {
      // Inherit non-filter metadata (name, scope, author bookkeeping,
      // pinned/hidden) from the pending edit — those aren't part of
      // the diff and don't have per-field toggles. Then overlay the
      // four selected filter fields on top.
      ...pending,
      subSort: pickSort,
      minMb: pickMinMb,
      minRows: pickMinRows,
      subUrlQuery: pickSubUrlQuery,
      // Fresh server watermark so the conditional UPDATE on the
      // server matches the row tab A just wrote — same OCC trick
      // the Keep mine path uses.
      updatedAt: current.updatedAt,
      __optimistic: true,
    };
    // Optimistic local insert/update so the chip reflects the merged
    // values immediately. onSuccess will overwrite this with the
    // server's authoritative response once the upsert lands.
    setSavedViews((prev) => {
      const idx = prev.findIndex(
        (v) => v.name === merged.name && (v.scope ?? "user") === (merged.scope ?? "user"),
      );
      if (idx === -1) return [...prev, merged];
      const copy = prev.slice();
      copy[idx] = merged;
      return copy;
    });
    // If the admin was actively editing this view's filters when
    // the collision happened, sync the live filter inputs to the
    // merged values so the editor doesn't continue to show only the
    // pre-merge local edit.
    const wasActive =
      subSort === pending.subSort
      && minMb.trim() === pending.minMb
      && minRows.trim() === pending.minRows
      && subUrlQuery.trim() === pending.subUrlQuery;
    if (wasActive) {
      setSubSort(pickSort);
      setMinMb(pickMinMb);
      setMinRows(pickMinRows);
      setSubUrlQuery(pickSubUrlQuery);
    }
    upsertViewMut.mutate({ view: merged, expectedUpdatedAt: current.updatedAt });
    setStaleViewConflict(null);
    setMergeChoices({});
    toast({
      title: "Saving merged view",
      description: `"${merged.name}" will be saved with the fields you picked from each side.`,
    });
  }

  // ── Task #346: resolve handlers for the Default-view collision ────
  // Mirror the saved-view trio above (Keep mine / Use theirs / Save
  // merged) so the affordance feels identical between the two chips.
  // The Default view bundles a 5th field (pageSize) so each handler
  // also writes/reads it alongside the four shared filter fields.

  function resolveStaleDefaultViewKeepMine() {
    if (!staleDefaultViewConflict) return;
    const { pending, current } = staleDefaultViewConflict;
    // Re-issue the PUT with the *server's* fresh `updatedAt` as the
    // new OCC token so the conditional UPDATE matches the current row
    // exactly and the admin's values land on top of it. The local
    // optimistic chip stays as `pending` across the round-trip; the
    // mutation's onSuccess will replace it with the server's
    // authoritative row.
    setDefaultView(pending);
    setDefaultViewMut.mutate({
      view: pending,
      expectedUpdatedAt: current.updatedAt ?? undefined,
      // Task #440: if this retry races yet another concurrent write,
      // the diff line should compare what the admin just chose to
      // overwrite (the resolver's `current`) against the next
      // server-side snapshot.
      previousView: current.view,
    });
    setStaleDefaultViewConflict(null);
    setDefaultMergeChoices({});
    toast({
      title: "Re-saving your default",
      description:
        "Your default view will overwrite the version from the other tab.",
    });
  }

  function resolveStaleDefaultViewUseTheirs() {
    if (!staleDefaultViewConflict) return;
    const { pending, current } = staleDefaultViewConflict;
    const serverView = current.view
      ? normalizeDefaultViewClient(current.view)
      : null;
    // If the conflicting save was the active toolbar state (i.e. the
    // admin was looking at the values they just tried to save), sync
    // the live editor inputs to the server's copy so the editor
    // doesn't continue to show the discarded edit.
    const wasActive =
      subSort === pending.subSort
      && minMb.trim() === pending.minMb
      && minRows.trim() === pending.minRows
      && subUrlQuery.trim() === pending.subUrlQuery
      && subPageSize === pending.pageSize;
    if (serverView) {
      setDefaultView(serverView);
      writeLS(SUB_DEFAULT_VIEW_KEY, JSON.stringify(serverView));
      if (wasActive) applyDefaultView(serverView);
    } else {
      // Server's row has been deleted — accept that the default is
      // gone now. The chip will hide itself on next render.
      setDefaultView(null);
      writeLS(SUB_DEFAULT_VIEW_KEY, null);
      if (wasActive) {
        applyDefaultView({
          subSort: null,
          minMb: "",
          minRows: "",
          subUrlQuery: "",
          pageSize: pending.pageSize,
        });
      }
    }
    setDefaultViewMeta({
      updatedAt: current.updatedAt ?? null,
      deviceLabel: current.deviceLabel ?? null,
    });
    qc.invalidateQueries({ queryKey: ["public-api-webhooks-default-view"] });
    setStaleDefaultViewConflict(null);
    setDefaultMergeChoices({});
    toast({
      title: "Loaded the other tab's version",
      description:
        "Your default view now shows the saved values from the other tab.",
    });
  }

  function resolveStaleDefaultViewMerge() {
    if (!staleDefaultViewConflict) return;
    const { pending, current } = staleDefaultViewConflict;
    // Treat a deleted server row as the same diff baseline the dialog
    // already rendered: every field on the "theirs" side reads as
    // empty/unset. Merging "theirs" then effectively means "set this
    // field to its empty default" — which lines up with what an admin
    // who chose theirs in the dialog would see.
    const cur = current.view ?? {
      subSort: null as DefaultView["subSort"],
      minMb: "",
      minRows: "",
      subUrlQuery: "",
      pageSize: pending.pageSize,
    };
    const pickSort =
      defaultMergeChoices.sort === "theirs" ? cur.subSort : pending.subSort;
    const pickMinMb =
      defaultMergeChoices.minMb === "theirs" ? cur.minMb : pending.minMb;
    const pickMinRows =
      defaultMergeChoices.minRows === "theirs" ? cur.minRows : pending.minRows;
    const pickSubUrlQuery =
      defaultMergeChoices.subUrlQuery === "theirs"
        ? cur.subUrlQuery
        : pending.subUrlQuery;
    const pickPageSize =
      defaultMergeChoices.pageSize === "theirs" ? cur.pageSize : pending.pageSize;
    const merged: DefaultView = {
      subSort: pickSort,
      minMb: pickMinMb,
      minRows: pickMinRows,
      subUrlQuery: pickSubUrlQuery,
      pageSize: pickPageSize,
    };
    setDefaultView(merged);
    // If the admin was looking at their pending edit when the
    // collision happened, sync the live editor inputs to the merged
    // values so the editor doesn't continue to show only the
    // pre-merge local edit.
    const wasActive =
      subSort === pending.subSort
      && minMb.trim() === pending.minMb
      && minRows.trim() === pending.minRows
      && subUrlQuery.trim() === pending.subUrlQuery
      && subPageSize === pending.pageSize;
    if (wasActive) applyDefaultView(merged);
    setDefaultViewMut.mutate({
      view: merged,
      expectedUpdatedAt: current.updatedAt ?? undefined,
      // Task #440: same rationale as the Keep-mine path — diff against
      // the resolver's `current` if another race fires.
      previousView: current.view,
    });
    setStaleDefaultViewConflict(null);
    setDefaultMergeChoices({});
    toast({
      title: "Saving merged default view",
      description:
        "Your default view will be saved with the fields you picked from each side.",
    });
  }

  const subsQuery = useQuery<{
    rows: Subscription[];
    total?: number;
    filteredTotal?: number;
    limit?: number | null;
    offset?: number | null;
  }>({
    queryKey: ["public-api-webhooks", subSort, minMb, minRows, subUrlQuery, subPageSize, subPage],
    queryFn: () => {
      const qs = new URLSearchParams();
      // All four column sorts are now server-side (Task #354 added
      // url/branch/events alongside the existing bytes/rows storage
      // sorts), so any non-null subSort is forwarded directly. Pushing
      // them down means a "sort by Events" on a paginated org actually
      // surfaces the chattiest subscriber globally, not just the
      // chattiest visible on the current page.
      if (subSort !== null) {
        qs.set("sort", subSort);
      }
      const mb = Number(minMb);
      if (minMb.trim() !== "" && Number.isFinite(mb) && mb > 0) {
        qs.set("minBytes", String(Math.floor(mb * 1024 * 1024)));
      }
      const mr = Number(minRows);
      if (minRows.trim() !== "" && Number.isFinite(mr) && mr > 0) {
        qs.set("minRows", String(Math.floor(mr)));
      }
      const urlQ = subUrlQuery.trim();
      if (urlQ !== "") qs.set("url", urlQ);
      qs.set("limit", String(subPageSize));
      qs.set("offset", String(subPage * subPageSize));
      return jsonFetch<{
        rows: Subscription[]; total?: number; filteredTotal?: number;
        limit?: number | null; offset?: number | null;
      }>(`/public-api/webhooks?${qs.toString()}`);
    },
  });

  // Filters for the deliveries log. Mirrored to the URL so a reload or a
  // shared link lands on the exact same filtered view — same single-
  // source-of-truth benefit the Active subscriptions table got in
  // Task #275. Param names are prefixed with `del` so they don't collide
  // with the subscriptions table's `page`/`pageSize`. localStorage is
  // kept as a back-compat fallback so admins who already had a stored
  // preference still see it on a fresh visit with no query params, and
  // so a freshly opened tab without query params still recalls the
  // admin's last choices. URL wins whenever any deliveries param is
  // present.
  function readDeliveriesUrlParams(qs: string): {
    status: string; event: string; url: string; branch: string; pageSize: number;
  } | null {
    const p = new URLSearchParams(qs);
    if (
      !p.has("delStatus") && !p.has("delEvent") && !p.has("delUrl") &&
      !p.has("delBranch") && !p.has("delPageSize")
    ) return null;
    const rawStatus = p.get("delStatus");
    const status = rawStatus && VALID_DEL_STATUSES.includes(rawStatus) ? rawStatus : "all";
    const event = p.get("delEvent") ?? "";
    const urlF = p.get("delUrl") ?? "";
    const rawBranch = p.get("delBranch");
    let branch = "any";
    if (rawBranch === "any" || rawBranch === "__all__") branch = rawBranch;
    else if (rawBranch && /^\d+$/.test(rawBranch)) branch = rawBranch;
    const rawSize = Number(p.get("delPageSize"));
    const pageSize = Number.isFinite(rawSize) && rawSize >= 50 && rawSize <= 10000
      ? Math.floor(rawSize)
      : 50;
    return { status, event, url: urlF, branch, pageSize };
  }

  const [statusFilter, setStatusFilter] = useState<string>(() => {
    const fromUrl = readDeliveriesUrlParams(typeof window === "undefined" ? "" : window.location.search);
    if (fromUrl) return fromUrl.status;
    const raw = readLS(DEL_STATUS_KEY);
    return raw && VALID_DEL_STATUSES.includes(raw) ? raw : "all";
  });
  const [eventFilter, setEventFilter] = useState<string>(() => {
    const fromUrl = readDeliveriesUrlParams(typeof window === "undefined" ? "" : window.location.search);
    if (fromUrl) return fromUrl.event;
    return readLS(DEL_EVENT_KEY) ?? "";
  });
  const [urlFilter, setUrlFilter] = useState<string>(() => {
    const fromUrl = readDeliveriesUrlParams(typeof window === "undefined" ? "" : window.location.search);
    if (fromUrl) return fromUrl.url;
    return readLS(DEL_URL_KEY) ?? "";
  });
  const [branchFilter, setBranchFilter] = useState<string>(() => {
    const fromUrl = readDeliveriesUrlParams(typeof window === "undefined" ? "" : window.location.search);
    if (fromUrl) return fromUrl.branch;
    const raw = readLS(DEL_BRANCH_KEY);
    if (!raw) return "any";
    if (raw === "any" || raw === "__all__") return raw;
    // Numeric branch id — accept any positive integer; if the branch no
    // longer exists the server simply returns no rows for it, which is
    // the same UX as picking a stale branch from the dropdown.
    return /^\d+$/.test(raw) ? raw : "any";
  });
  const [pageSize, setPageSize] = useState<number>(() => {
    const fromUrl = readDeliveriesUrlParams(typeof window === "undefined" ? "" : window.location.search);
    if (fromUrl) return fromUrl.pageSize;
    const raw = readLS(DEL_PAGE_SIZE_KEY);
    const n = raw == null ? NaN : Number(raw);
    // Page size grows in increments of 50 via "Load 50 more"; clamp to a
    // sane range so a tampered/legacy value can't ask for millions of rows.
    return Number.isFinite(n) && n >= 50 && n <= 10000 ? n : 50;
  });

  useEffect(() => { writeLS(DEL_STATUS_KEY, statusFilter === "all" ? null : statusFilter); }, [statusFilter]);
  useEffect(() => { writeLS(DEL_EVENT_KEY, eventFilter); }, [eventFilter]);
  useEffect(() => { writeLS(DEL_URL_KEY, urlFilter); }, [urlFilter]);
  useEffect(() => { writeLS(DEL_BRANCH_KEY, branchFilter === "any" ? null : branchFilter); }, [branchFilter]);
  useEffect(() => { writeLS(DEL_PAGE_SIZE_KEY, pageSize === 50 ? null : String(pageSize)); }, [pageSize]);

  // Task #176 — in-memory selection set powering the "Retry selected"
  // checkbox flow. Not persisted: ids reflect the live page slice and
  // are pruned by the effect below when refetches/filter changes drop
  // them out of the visible retryable set.
  const [selectedDeliveryIds, setSelectedDeliveryIds] = useState<Set<number>>(() => new Set());

  // Re-sync deliveries state from the URL on back/forward or sibling
  // navigation. Bare URL leaves in-memory state alone so we don't wipe
  // the localStorage-derived defaults that loaded on first paint.
  useEffect(() => {
    const fromUrl = readDeliveriesUrlParams(search);
    if (!fromUrl) return;
    setStatusFilter((prev) => (prev === fromUrl.status ? prev : fromUrl.status));
    setEventFilter((prev) => (prev === fromUrl.event ? prev : fromUrl.event));
    setUrlFilter((prev) => (prev === fromUrl.url ? prev : fromUrl.url));
    setBranchFilter((prev) => (prev === fromUrl.branch ? prev : fromUrl.branch));
    setPageSize((prev) => (prev === fromUrl.pageSize ? prev : fromUrl.pageSize));
  }, [search]);

  // Mirror deliveries state into the URL via replaceState so history
  // isn't flooded as the admin tweaks knobs. Unrelated query params
  // (the subscriptions table's page/pageSize/subSort/minMb/minRows)
  // are preserved.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (statusFilter !== "all") params.set("delStatus", statusFilter); else params.delete("delStatus");
    const ev = eventFilter.trim();
    if (ev) params.set("delEvent", ev); else params.delete("delEvent");
    const uf = urlFilter.trim();
    if (uf) params.set("delUrl", uf); else params.delete("delUrl");
    if (branchFilter !== "any") params.set("delBranch", branchFilter); else params.delete("delBranch");
    if (pageSize !== 50) params.set("delPageSize", String(pageSize)); else params.delete("delPageSize");
    const qs = params.toString();
    const next = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) {
      window.history.replaceState(window.history.state, "", next);
    }
  }, [statusFilter, eventFilter, urlFilter, branchFilter, pageSize]);

  const deliveriesQuery = useQuery<{ rows: Delivery[]; total: number; unfilteredTotal?: number; limit: number; offset: number }>({
    queryKey: ["public-api-webhook-deliveries", statusFilter, eventFilter, urlFilter, branchFilter, pageSize],
    queryFn: () => {
      const qs = new URLSearchParams();
      qs.set("limit", String(pageSize));
      qs.set("offset", "0");
      if (statusFilter !== "all") qs.set("status", statusFilter);
      if (eventFilter.trim()) qs.set("eventType", eventFilter.trim());
      if (urlFilter.trim()) qs.set("url", urlFilter.trim());
      if (branchFilter !== "any") qs.set("branchId", branchFilter);
      return jsonFetch<{ rows: Delivery[]; total: number; unfilteredTotal?: number; limit: number; offset: number }>(
        `/public-api/webhooks/deliveries?${qs.toString()}`,
      );
    },
  });

  // ── Slow `/v1/bills` audit log (Task #250) ─────────────────────────
  //
  // The new partner audit surface introduced alongside the Recent
  // deliveries log. Pulls the per-org slow-call log + its threshold +
  // sampling-rate config so an admin can both watch the regressions
  // happening live and re-tune the recording window in one place.
  // Branch-scoped admins get the same filtered view the server already
  // applies (their branch's rows + org-wide-key rows).
  const [slowQueriesPageSize, setSlowQueriesPageSize] = useState(25);
  const slowQueriesQuery = useQuery<{
    rows: Array<{
      id: number;
      branch_id: number | null;
      api_key_id: number | null;
      api_key_name: string | null;
      filters: Record<string, unknown>;
      db_time_ms: number;
      row_count: number;
      top_node_type: string | null;
      plan_summary: string;
      indexes_used: string[];
      seq_scan: boolean;
      created_at: string;
    }>;
    total: number;
    limit: number;
    offset: number;
  }>({
    queryKey: ["public-api-bills-slow-queries", slowQueriesPageSize],
    queryFn: () => jsonFetch(
      `/public-api/bills/slow-queries?limit=${slowQueriesPageSize}&offset=0`,
    ),
  });
  const slowQueryConfigQuery = useQuery<{ thresholdMs: number; sampleRate: number }>({
    queryKey: ["public-api-bills-slow-queries-config"],
    queryFn: () => jsonFetch("/public-api/bills/slow-queries/config"),
  });
  const [slowThresholdInput, setSlowThresholdInput] = useState<string>("");
  const [slowSampleRateInput, setSlowSampleRateInput] = useState<string>("");
  // Seed the editable inputs from the server config the first time it
  // arrives, but don't keep clobbering local edits on every refetch —
  // an admin in the middle of typing should not have their value
  // wiped out by a background revalidation. Field-level guards are
  // belt-and-braces: existing test harnesses use a catch-all `{}` mock
  // for any URL they haven't pinned, so the runtime shape may be
  // missing both fields even though TS thinks otherwise.
  useEffect(() => {
    const cfg = slowQueryConfigQuery.data;
    if (
      cfg && typeof cfg.thresholdMs === "number" && typeof cfg.sampleRate === "number"
      && slowThresholdInput === "" && slowSampleRateInput === ""
    ) {
      setSlowThresholdInput(String(cfg.thresholdMs));
      setSlowSampleRateInput(String(cfg.sampleRate));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slowQueryConfigQuery.data]);
  const updateSlowQueryConfig = useMutation({
    mutationFn: (body: { thresholdMs: number; sampleRate: number }) =>
      jsonFetch<{ thresholdMs: number; sampleRate: number }>(
        "/public-api/bills/slow-queries/config",
        { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      ),
    onSuccess: (out) => {
      qc.invalidateQueries({ queryKey: ["public-api-bills-slow-queries-config"] });
      qc.invalidateQueries({ queryKey: ["public-api-bills-slow-queries"] });
      setSlowThresholdInput(String(out.thresholdMs));
      setSlowSampleRateInput(String(out.sampleRate));
      toast({ title: "Slow-query config saved" });
    },
    onError: (e: unknown) => {
      toast({
        title: "Could not save",
        description: e instanceof Error ? e.message : String(e),
        variant: "destructive",
      });
    },
  });

  // Wipe every Recent-deliveries filter back to defaults in one click
  // (Task #414, mirroring Task #356 on the Active subscriptions table).
  // Extracted so the toolbar's "Reset filters" button and the empty-
  // state "Show all" rescue banner share a single implementation —
  // the banner exists specifically to rescue admins whose
  // localStorage-rehydrated filter is silently hiding rows after they
  // dropped the URL params, so it must call the exact same setters and
  // not drift from the toolbar reset.
  function resetDeliveryFilters() {
    setStatusFilter("all");
    setEventFilter("");
    setUrlFilter("");
    setBranchFilter("any");
    setPageSize(50);
  }

  // Org admins need the branch list to choose a target. Branch admins do not.
  const branchesQuery = useQuery<Branch[]>({
    queryKey: ["admin-branches"],
    queryFn: () => jsonFetch<Branch[]>("/admin/branches"),
    enabled: isOrgAdmin,
  });

  const branches: Branch[] = useMemo(() => {
    if (isOrgAdmin) return branchesQuery.data ?? [];
    // Branch admin: synthesise a single-entry list from their own user record
    // so the BranchCell can resolve names without an extra fetch.
    if (user?.branchId != null) return [{ id: user.branchId, name: user.branchName ?? `Branch #${user.branchId}` }];
    return [];
  }, [isOrgAdmin, branchesQuery.data, user?.branchId, user?.branchName]);

  // Create form state
  const [url, setUrl] = useState("");
  const [eventsRaw, setEventsRaw] = useState("");
  // "" = org-wide ; otherwise stringified branch id
  const [targetBranch, setTargetBranch] = useState<string>("");

  const create = useMutation({
    mutationFn: () => {
      const eventTypes = eventsRaw.split(",").map((s) => s.trim()).filter(Boolean);
      const body: Record<string, unknown> = { url: url.trim(), eventTypes };
      if (isOrgAdmin && targetBranch !== "") body.branchId = Number(targetBranch);
      return jsonFetch<Subscription>("/public-api/webhooks", {
        method: "POST",
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      setUrl(""); setEventsRaw(""); setTargetBranch("");
      qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
      toast({ title: "Subscription created" });
    },
    onError: (e: Error) => toast({ title: "Failed to create subscription", description: e.message, variant: "destructive" }),
  });

  // Delivery details drawer
  const [detailId, setDetailId] = useState<number | null>(null);
  const detailQuery = useQuery<DeliveryDetail>({
    queryKey: ["public-api-webhook-delivery", detailId],
    queryFn: () => jsonFetch<DeliveryDetail>(`/public-api/webhooks/deliveries/${detailId}`),
    enabled: detailId !== null,
  });
  // Audit trail for the open delivery — every manual_retry / manual_replay
  // recorded against it so admins can see who replayed what and how the
  // partner responded each time.
  const auditQuery = useQuery<{ rows: DeliveryAuditRow[] }>({
    queryKey: ["public-api-webhook-delivery-audit", detailId],
    queryFn: () => jsonFetch<{ rows: DeliveryAuditRow[] }>(
      `/public-api/webhooks/deliveries/${detailId}/audit`,
    ),
    enabled: detailId !== null,
  });

  // History dialog target + its audit-row query.
  const [historyTarget, setHistoryTarget] = useState<Subscription | null>(null);
  const historyQuery = useQuery<{ rows: SubscriptionAuditRow[] }>({
    queryKey: ["public-api-webhook-subscription-audit", historyTarget?.id ?? null],
    queryFn: () => jsonFetch<{ rows: SubscriptionAuditRow[] }>(
      `/public-api/webhooks/${historyTarget!.id}/audit`,
    ),
    enabled: historyTarget !== null,
  });

  // Edit dialog (Task #392). State is held outside the dialog markup so
  // the inputs can be pre-seeded from a row before the dialog renders
  // (otherwise the controlled inputs would briefly flash empty values
  // on first open). `editTarget !== null` drives the dialog's open
  // prop; the URL/events/active fields are local copies of the row's
  // current state that the admin can edit before saving. Event types
  // are kept as a comma-separated string to mirror the create form's
  // input UX (single text field) — the mutation splits on commas at
  // submit time. `editError` surfaces the server's validation error
  // (invalid URL, unknown event name, retired event alias, ...) inline
  // inside the dialog so the admin can correct without losing the
  // partially-edited values to a transient toast.
  const [editTarget, setEditTarget] = useState<Subscription | null>(null);
  const [editUrl, setEditUrl] = useState("");
  const [editEventsRaw, setEditEventsRaw] = useState("");
  const [editActive, setEditActive] = useState(true);
  const [editError, setEditError] = useState<string | null>(null);
  const [showDisableConfirm, setShowDisableConfirm] = useState(false);
  const skipDisableConfirmRef = useRef(false);

  function onClickEdit(sub: Subscription) {
    const events = sub.event_types ?? sub.eventTypes ?? [];
    const activeFlag = (sub.active ?? sub.is_active ?? sub.isActive ?? true) === true;
    setEditUrl(sub.url);
    setEditEventsRaw(events.join(", "));
    setEditActive(activeFlag);
    setEditError(null);
    setEditTarget(sub);
  }

  // Branch admins can only edit subscriptions in their own branch. The
  // server already enforces this in `updateSubscription` via branchScope,
  // and `listSubscriptions` already hides org-wide (NULL branch_id) rows
  // from branch admins, so visible rows are normally already in scope.
  // We still gate the button defensively so a future server change that
  // surfaces a peer-branch row to a branch admin (e.g. via a new
  // realtime push) can't accidentally expose an Edit affordance that
  // would 404 on save.
  function canEditSubscription(sub: Subscription): boolean {
    if (isOrgAdmin) return true;
    if (sub.branch_id == null) return false;
    return user?.branchId != null && sub.branch_id === user.branchId;
  }

  const updateSubscriptionMut = useMutation({
    mutationFn: (vars: {
      id: number;
      url: string;
      eventTypes: string[];
      active: boolean;
    }) => {
      const body: Record<string, unknown> = {
        url: vars.url,
        eventTypes: vars.eventTypes,
        active: vars.active,
      };
      return jsonFetch<Subscription>(`/public-api/webhooks/${vars.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
    },
    onSuccess: () => {
      setEditTarget(null);
      setEditError(null);
      qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
      // Refresh the History dialog inline if the same subscription is open
      // there so an admin who just edited a row sees their entry land in
      // the audit list without needing to close + reopen.
      if (editTarget) {
        qc.invalidateQueries({
          queryKey: ["public-api-webhook-subscription-audit", editTarget.id],
        });
      }
      toast({ title: "Subscription updated" });
    },
    onError: (e: Error) => {
      // Keep the dialog open so the admin can correct the bad URL /
      // event name without losing the rest of their typed-in changes.
      setEditError(e.message);
    },
  });

  function commitEdit() {
    if (!editTarget) return;
    const trimmedUrl = editUrl.trim();
    const eventTypes = editEventsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    setEditError(null);
    updateSubscriptionMut.mutate({
      id: editTarget.id,
      url: trimmedUrl,
      eventTypes,
      active: editActive,
    });
  }

  function onClickSaveEdit() {
    if (!editTarget) return;
    const trimmedUrl = editUrl.trim();
    if (!trimmedUrl) {
      setEditError("Destination URL can't be empty.");
      return;
    }
    const eventTypes = editEventsRaw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (eventTypes.length === 0) {
      setEditError("At least one event type is required.");
      return;
    }
    const wasActive = (editTarget.active ?? editTarget.is_active ?? editTarget.isActive ?? true) === true;
    if (wasActive && !editActive && !skipDisableConfirmRef.current) {
      setShowDisableConfirm(true);
      return;
    }
    commitEdit();
  }

  // Test-event dialog. testBranch: "" = org-wide, otherwise stringified
  // branch id (org-admin-only field).
  const [testTarget, setTestTarget] = useState<Subscription | null>(null);
  const [testBranch, setTestBranch] = useState<string>("");
  const [testEventType, setTestEventType] = useState<string>("");
  const [testPayloadText, setTestPayloadText] = useState<string>("");
  const [testPayloadError, setTestPayloadError] = useState<string | null>(null);

  const subscribedEventTypes = useMemo(
    () => testTarget?.event_types ?? testTarget?.eventTypes ?? [],
    [testTarget],
  );

  const sendTest = useMutation({
    mutationFn: (vars: {
      sub: Subscription;
      branchId: number | null;
      eventType: string;
      payload: Record<string, unknown>;
    }) => {
      const body: Record<string, unknown> = {
        eventType: vars.eventType,
        payload: vars.payload,
      };
      // Org admins explicitly choose the source branch (null = org-wide).
      // Branch admins are pinned server-side and must not send branchId.
      if (isOrgAdmin && vars.branchId != null) body.branchId = vars.branchId;
      return jsonFetch<{ eventId: number; queued: number }>(
        "/public-api/webhooks/test",
        { method: "POST", body: JSON.stringify(body) },
      );
    },
    onSuccess: (out) => {
      qc.invalidateQueries({ queryKey: ["public-api-webhook-deliveries"] });
      setTestTarget(null);
      toast({
        title: "Test event sent",
        description: out.queued > 0
          ? `Queued ${out.queued} delivery${out.queued === 1 ? "" : "s"} — see Recent deliveries.`
          : "Event recorded but no subscribers matched.",
      });
    },
    onError: (e: Error) => toast({ title: "Failed to send test", description: e.message, variant: "destructive" }),
  });

  function onClickSendTest(sub: Subscription) {
    const events = sub.event_types ?? sub.eventTypes ?? [];
    const firstEvent = events[0] ?? "ping.test";
    setTestBranch(sub.branch_id == null ? "" : String(sub.branch_id));
    setTestEventType(firstEvent);
    setTestPayloadText(defaultPayloadJsonFor(firstEvent));
    setTestPayloadError(null);
    setTestTarget(sub);
  }

  // Replace the textarea with the new event's default only when the
  // user hasn't customised the body, to avoid clobbering their edits.
  function onChangeTestEventType(next: string) {
    const stillDefault = testPayloadText === defaultPayloadJsonFor(testEventType);
    setTestEventType(next);
    if (stillDefault) {
      setTestPayloadText(defaultPayloadJsonFor(next));
      setTestPayloadError(null);
    }
  }

  function validatePayloadText(text: string): string | null {
    const trimmed = text.trim();
    if (trimmed === "") {
      return "Payload can't be empty — must be a JSON object.";
    }
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return "Payload must be a JSON object (e.g. { \"key\": \"value\" }).";
      }
      return null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Invalid JSON";
      return `Invalid JSON: ${msg}`;
    }
  }

  function onChangeTestPayload(next: string) {
    setTestPayloadText(next);
    setTestPayloadError(validatePayloadText(next));
  }

  function onClickSendCustomTest() {
    if (!testTarget) return;
    const err = validatePayloadText(testPayloadText);
    if (err !== null) {
      setTestPayloadError(err);
      return;
    }
    const parsed = JSON.parse(testPayloadText.trim()) as Record<string, unknown>;
    sendTest.mutate({
      sub: testTarget,
      branchId: testBranch === "" ? null : Number(testBranch),
      eventType: testEventType,
      payload: parsed,
    });
  }

  // Preserves the previous one-click "Send test" behaviour: fires
  // {hello:"world"} against the subscription's first subscribed event,
  // ignoring any in-dialog edits.
  function onClickSendDefaultTest() {
    if (!testTarget) return;
    const events = testTarget.event_types ?? testTarget.eventTypes ?? [];
    const firstEvent = events[0] ?? "ping.test";
    sendTest.mutate({
      sub: testTarget,
      branchId: testBranch === "" ? null : Number(testBranch),
      eventType: firstEvent,
      payload: PING_TEST_DEFAULT_PAYLOAD,
    });
  }

  const replay = useMutation({
    mutationFn: (id: number) =>
      jsonFetch<{ ok: true; status: number; responseBody: string | null }>(
        `/public-api/webhooks/deliveries/${id}/replay`, { method: "POST" },
      ),
    onSuccess: (data, id) => {
      qc.invalidateQueries({ queryKey: ["public-api-webhook-delivery-audit", id] });
      const ok2xx = data.status >= 200 && data.status < 300;
      toast({
        title: ok2xx ? `Replay sent (HTTP ${data.status})` : `Replay sent (HTTP ${data.status})`,
        description: ok2xx
          ? "Partner accepted the replayed bytes."
          : "Partner responded with a non-2xx status — see the response body in the drawer.",
        variant: ok2xx ? "default" : "destructive",
      });
    },
    onError: (e: Error, id) => {
      qc.invalidateQueries({ queryKey: ["public-api-webhook-delivery-audit", id] });
      toast({ title: "Replay failed", description: e.message, variant: "destructive" });
    },
  });

  const retry = useMutation({
    mutationFn: (id: number) =>
      jsonFetch<{ ok: true; row: Delivery }>(`/public-api/webhooks/deliveries/${id}/retry`, { method: "POST" }),
    onSuccess: (data, id) => {
      qc.invalidateQueries({ queryKey: ["public-api-webhook-deliveries"] });
      qc.invalidateQueries({ queryKey: ["public-api-webhook-delivery", id] });
      qc.invalidateQueries({ queryKey: ["public-api-webhook-delivery-audit", id] });
      const status = data?.row?.status;
      toast({
        title: "Delivery re-queued",
        description: status ? `New status: ${status}` : undefined,
      });
    },
    onError: (e: Error) => toast({ title: "Failed to retry delivery", description: e.message, variant: "destructive" }),
  });

  // Bulk retry: re-queues every delivery matching the current filters.
  // Server returns 409 with the match count if it exceeds the safety
  // threshold (~25); we then prompt the operator to confirm.
  function currentFilters() {
    return {
      status: statusFilter === "all" ? "" : statusFilter,
      eventType: eventFilter.trim(),
      url: urlFilter.trim(),
      branchId: branchFilter === "any" ? "" : branchFilter,
    };
  }

  // Task #176 — bulkConfirm now remembers WHICH source the retry came
  // from (live filter set vs explicit checkbox selection) plus the
  // exact id list when in selection mode. The confirmation dialog
  // re-fires the mutation with the same source so a user who
  // hand-picked 30 rows and then confirmed the >25-row prompt re-queues
  // exactly those 30 rows — even if they tweak filters or page size
  // while the dialog is open.
  const [bulkConfirm, setBulkConfirm] = useState<
    { matched: number; mode: "filters" | "ids"; ids: number[] | null } | null
  >(null);

  const bulkRetry = useMutation({
    mutationFn: async (vars: { confirm: boolean; mode: "filters" | "ids"; ids?: number[] }) => {
      const body: Record<string, unknown> = { confirm: vars.confirm };
      if (vars.mode === "ids") {
        body.ids = vars.ids ?? [];
      } else {
        body.filters = currentFilters();
      }
      const res = await authFetch(`${API}/public-api/webhooks/deliveries/retry`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json?.error === "confirmation_required") {
        return {
          needsConfirm: true as const,
          matched: Number(json.matched) || 0,
          mode: vars.mode,
          ids: vars.ids ?? null,
        };
      }
      if (!res.ok) throw new Error(json?.error || `Request failed (${res.status})`);
      return {
        needsConfirm: false as const,
        mode: vars.mode,
        ...(json as { ok: true; matched: number; requeued: number; ids: number[] }),
      };
    },
    onSuccess: (data) => {
      if (data.needsConfirm) {
        setBulkConfirm({ matched: data.matched, mode: data.mode, ids: data.ids });
        return;
      }
      setBulkConfirm(null);
      // After a successful "Retry selected" run, drop the picks so the
      // toolbar badge resets and the admin doesn't accidentally re-fire
      // the same set on the next click.
      if (data.mode === "ids") {
        setSelectedDeliveryIds(new Set());
      }
      qc.invalidateQueries({ queryKey: ["public-api-webhook-deliveries"] });
      const noun = data.mode === "ids" ? "selected" : "matching";
      toast({
        title: data.requeued === 0 ? "Nothing to retry" : `Re-queued ${data.requeued} deliver${data.requeued === 1 ? "y" : "ies"}`,
        description: data.requeued === 0
          ? `No retryable deliveries in the ${noun} set.`
          : "They will be re-attempted shortly.",
      });
    },
    onError: (e: Error) => {
      setBulkConfirm(null);
      toast({ title: "Bulk retry failed", description: e.message, variant: "destructive" });
    },
  });


  const remove = useMutation({
    mutationFn: (id: number) => jsonFetch<{ ok: true }>(`/public-api/webhooks/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
      toast({ title: "Subscription removed" });
    },
    onError: (e: Error) => toast({ title: "Failed to remove", description: e.message, variant: "destructive" }),
  });

  // Task #476 — flip a soft-deleted (disabled) subscription back on
  // without forcing the admin to recreate it (which would mint a new
  // id + secret and orphan the existing delivery history). The server
  // already accepts `active` as an editable flag on PATCH
  // /public-api/webhooks/:id (see updateSubscription in
  // public-api/webhooks.ts), so the wire side is ready — this just
  // surfaces it as a one-click affordance on disabled rows. Peers see
  // the row's "updated" tint via the existing SSE 'updated' frame
  // because updateSubscription emits the same notification path.
  const reactivate = useMutation({
    mutationFn: (id: number) =>
      jsonFetch<Subscription>(`/public-api/webhooks/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ active: true }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
      toast({ title: "Subscription re-enabled" });
    },
    onError: (e: Error) => toast({ title: "Failed to re-enable", description: e.message, variant: "destructive" }),
  });

  // Task #475 — hard-delete a soft-deleted (active=false) subscription.
  // Companion to `remove` above (which only flips active=false).
  // Server refuses to purge an active row, so the per-row affordance is
  // gated to disabled rows in the table render. The confirmation
  // dialog state below holds the row pending confirmation; clearing
  // it on success/error closes the dialog.
  const [purgeTarget, setPurgeTarget] = useState<Subscription | null>(null);
  const purge = useMutation({
    mutationFn: (id: number) =>
      jsonFetch<{ ok: true }>(`/public-api/webhooks/${id}?purge=true`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["public-api-webhooks"] });
      setPurgeTarget(null);
      toast({
        title: "Subscription permanently removed",
        description: "The subscription and its delivery history have been deleted.",
      });
    },
    onError: (e: Error) => {
      setPurgeTarget(null);
      toast({
        title: "Failed to remove permanently",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  // Server now applies the storage (bytes/rows) sort and threshold
  // filters (see listSubscriptions). `rawSubs` is the post-filter
  // page slice the partner returned; `subsTotal` is the pre-filter
  // org-wide count used in the "X of Y match the filter" description.
  // `subsFilteredTotal` is the post-threshold-filter count and drives
  // the pager. Sort + filter inputs are persisted in localStorage and
  // mirrored in the URL at the state declarations above so the admin's
  // chosen view survives reloads and is shareable via link. All four
  // column sorts (Storage, URL, Branch, Events) are now honoured by
  // the server (Task #354), so a "sort by Events" on a paginated org
  // surfaces the chattiest subscriber globally — not just the
  // chattiest visible on the current 25-row page.
  const rawSubs = subsQuery.data?.rows ?? [];
  const subsTotal = Number(subsQuery.data?.total ?? rawSubs.length);
  const subsFilteredTotal = Number(
    subsQuery.data?.filteredTotal ?? subsQuery.data?.total ?? rawSubs.length,
  );
  const subTotalPages = Math.max(1, Math.ceil(subsFilteredTotal / subPageSize));
  // Clamp the page index back into range when something off-screen
  // changes the total (e.g. a delete shrinks the filtered count). Done
  // in an effect so we avoid setState-during-render warnings.
  useEffect(() => {
    if (subPage > 0 && subPage >= subTotalPages) {
      setSubPage(subTotalPages - 1);
    }
  }, [subPage, subTotalPages]);
  const subPageStart = subsFilteredTotal === 0 ? 0 : subPage * subPageSize + 1;
  const subPageEnd = Math.min(subsFilteredTotal, (subPage + 1) * subPageSize);
  // All four column sorts (URL, Branch, Events, Storage) are now
  // applied server-side — see the `subsQuery` queryFn above and
  // listSubscriptions in the API service. The previous client-side
  // fallback only reshuffled the visible page, which on a big org
  // (hundreds of subs paginated 25 at a time) hid the actual
  // top-of-list row on whichever page it was sitting (Task #354).
  // The pre-computed branch-name lookup the client comparator used is
  // gone too — branches.name is joined into the SQL ORDER BY now.
  const subs = rawSubs;


  const deliveries = deliveriesQuery.data?.rows ?? [];

  // Task #176 — derived helpers for the checkbox column. Eligibility
  // mirrors the existing per-row Retry button (failed/cancelled only).
  // Memoising on `deliveriesQuery.data?.rows` (which is stable across
  // renders when the query data hasn't changed) keeps the resulting
  // arrays/sets reference-stable, which the prune effect below relies
  // on to avoid running on every render without an eslint suppression.
  const retryableDeliveriesOnPage = useMemo(
    () => (deliveriesQuery.data?.rows ?? []).filter(
      (d) => d.status === "failed" || d.status === "cancelled",
    ),
    [deliveriesQuery.data?.rows],
  );
  const visibleRetryableIds = useMemo(
    () => new Set(retryableDeliveriesOnPage.map((d) => d.id)),
    [retryableDeliveriesOnPage],
  );
  const selectedOnPageCount = useMemo(
    () => retryableDeliveriesOnPage.reduce((n, d) => (selectedDeliveryIds.has(d.id) ? n + 1 : n), 0),
    [retryableDeliveriesOnPage, selectedDeliveryIds],
  );
  const allOnPageSelected =
    retryableDeliveriesOnPage.length > 0 && selectedOnPageCount === retryableDeliveriesOnPage.length;
  const someOnPageSelected = selectedOnPageCount > 0 && !allOnPageSelected;

  // Drop selections that have left the visible/retryable set so
  // "Retry selected (N)" never counts ghosts. Covers: a successful
  // retry transitioning a row to delivered, a filter change excluding
  // the row, or a refetch re-colouring a row to a non-retryable status.
  useEffect(() => {
    setSelectedDeliveryIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (visibleRetryableIds.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [visibleRetryableIds]);

  function toggleDeliverySelected(id: number, checked: boolean) {
    setSelectedDeliveryIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function toggleAllOnPage(checked: boolean) {
    setSelectedDeliveryIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        for (const d of retryableDeliveriesOnPage) next.add(d.id);
      } else {
        for (const d of retryableDeliveriesOnPage) next.delete(d.id);
      }
      return next;
    });
  }

  // Task #484 — instrumentation for the Active subscriptions rescue
  // banner. The banner's render-time visibility check (in the IIFE
  // below) is mirrored here at the component level so we can fire a
  // single "shown" event per (banner-visible × filter-shape) pair via
  // useEffect. The shape strips the literal URL substring + numeric
  // thresholds down to categorical flags so we never log PII; the
  // server-side GROUP BY uses the signature to bucket combos for the
  // top-3 panel.
  const subsBannerActive = useMemo(() => {
    if (subsQuery.isLoading) return null;
    if (subs.length !== 0) return null;
    const trimmedUrl = subUrlQuery.trim();
    const trimmedMb = minMb.trim();
    const trimmedRows = minRows.trim();
    const hasFilter =
      trimmedUrl !== "" || trimmedMb !== "" || trimmedRows !== "";
    if (!hasFilter || subsTotal <= 0) return null;
    const shape: RescueFilterShape = {
      url: trimmedUrl !== "",
      minMb: trimmedMb !== "",
      minRows: trimmedRows !== "",
    };
    return {
      shape,
      signature: buildRescueFilterSignature("subscriptions", shape),
    };
  }, [
    subsQuery.isLoading,
    subs.length,
    subUrlQuery,
    minMb,
    minRows,
    subsTotal,
  ]);
  const subsBannerLastFiredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!subsBannerActive) {
      // When the banner unmounts (admin clicked Show all, or a refetch
      // surfaced rows again) reset the watermark so a future re-show
      // for the same filter shape fires a fresh "shown" event — that
      // gives support an honest count of how many times the foot-gun
      // tripped, not just how many distinct shapes did it.
      subsBannerLastFiredRef.current = null;
      return;
    }
    if (subsBannerLastFiredRef.current === subsBannerActive.signature) return;
    subsBannerLastFiredRef.current = subsBannerActive.signature;
    postRescueEvent({
      surface: "subscriptions",
      action: "shown",
      shape: subsBannerActive.shape,
      signature: subsBannerActive.signature,
    });
  }, [subsBannerActive]);

  // Task #484 — same instrumentation for the Recent deliveries rescue
  // banner. Shape captures categorical filter pieces only (no URL
  // substring, no event substring, no branch name); branch is bucketed
  // into "any" | "org-wide" | "specific" so we can spot e.g. an admin
  // pinning a stale branch dropdown without leaking which branch.
  const deliveriesBannerActive = useMemo(() => {
    if (deliveriesQuery.isLoading) return null;
    if (deliveries.length !== 0) return null;
    const trimmedEvent = eventFilter.trim();
    const trimmedUrl = urlFilter.trim();
    const hasFilter =
      statusFilter !== "all" ||
      trimmedEvent !== "" ||
      trimmedUrl !== "" ||
      branchFilter !== "any";
    const unfilteredTotal = Number(
      deliveriesQuery.data?.unfilteredTotal
        ?? deliveriesQuery.data?.total
        ?? 0,
    );
    if (!hasFilter || unfilteredTotal <= 0) return null;
    const branchBucket: "any" | "org-wide" | "specific" =
      branchFilter === "any"
        ? "any"
        : branchFilter === "__all__"
          ? "org-wide"
          : "specific";
    const shape: RescueFilterShape = {
      status: statusFilter,
      event: trimmedEvent !== "",
      url: trimmedUrl !== "",
      branch: branchBucket,
    };
    return {
      shape,
      signature: buildRescueFilterSignature("deliveries", shape),
    };
  }, [
    deliveriesQuery.isLoading,
    deliveriesQuery.data?.unfilteredTotal,
    deliveriesQuery.data?.total,
    deliveries.length,
    statusFilter,
    eventFilter,
    urlFilter,
    branchFilter,
  ]);
  const deliveriesBannerLastFiredRef = useRef<string | null>(null);
  useEffect(() => {
    if (!deliveriesBannerActive) {
      deliveriesBannerLastFiredRef.current = null;
      return;
    }
    if (deliveriesBannerLastFiredRef.current === deliveriesBannerActive.signature) return;
    deliveriesBannerLastFiredRef.current = deliveriesBannerActive.signature;
    postRescueEvent({
      surface: "deliveries",
      action: "shown",
      shape: deliveriesBannerActive.shape,
      signature: deliveriesBannerActive.signature,
    });
  }, [deliveriesBannerActive]);

  // Banner Show-all click handlers. Wrap the toolbar resets so the
  // rescue path (banner) fires a "reset" event with the same shape we
  // logged the "shown" with, while the toolbar's "Reset filters"
  // button keeps calling the bare reset (it isn't a rescue — the
  // admin is using the toolbar normally and we don't want to inflate
  // the rescue counts).
  function handleSubsBannerShowAll() {
    if (subsBannerActive) {
      postRescueEvent({
        surface: "subscriptions",
        action: "reset",
        shape: subsBannerActive.shape,
        signature: subsBannerActive.signature,
      });
    }
    resetSubsFilters();
  }
  function handleDeliveriesBannerShowAll() {
    if (deliveriesBannerActive) {
      postRescueEvent({
        surface: "deliveries",
        action: "reset",
        shape: deliveriesBannerActive.shape,
        signature: deliveriesBannerActive.signature,
      });
    }
    resetDeliveryFilters();
  }

  // Delivery body retention stats — surfaces the auto-purge policy so
  // admins can reason about it and tune the env var with confidence.
  const retentionQuery = useQuery<{
    retentionDays: number;
    lastPurgeAt: string | null;
    lastPurgeCleared: number;
    purgeIntervalMs: number;
    lastPurgeBytesCleared: number;
    cumulativeBytesReclaimed: number;
    purgedCount: number;
    totalDeliveries: number;
    stalls24h: number;
    recentTicks: Array<{
      ranAt: string;
      cleared: number;
      durationMs: number;
      // Task #501: shape now mirrors the shared-view-events purger
      // payload (`status: "ok" | "error"`) so failed ticks render as
      // red bars on the sparkline below.
      status: "ok" | "error";
    }>;
    bytesHeld: number;
    bytesHeldWarnThreshold: number;
    // Configured per-delivery outbound body cap (bytes). Surfaced on
    // the delivery drawer's "too large to replay" note so the
    // comparison ("87 KB, cap 64 KB") doesn't have to hard-code the
    // value — operators can tune WEBHOOK_DELIVERY_REQUEST_BODY_MAX_BYTES
    // and the UI will pick it up on the next refetch.
    requestBodyMaxBytes?: number;
    // Task #366: API process uptime in ms. Used by the no-tick stall
    // banner instead of `performance.now()` so the warning surfaces
    // consistently regardless of when the admin opened the page.
    processUptimeMs: number;
    // Task #501: outcome of the most recent purge tick. The
    // singleton `lastPurgeAt` only advances on success so a freshly
    // errored prune would otherwise look identical to a stalled one.
    // When the latest tick errored we escalate the existing amber
    // stale-purger banner to a red error banner and surface the
    // captured message so admins can act without diving into server
    // logs. Mirrors the shared-view-events retention payload (Task
    // #428).
    lastTickStatus: "ok" | "error" | null;
    lastTickAt: string | null;
    lastTickError: string | null;
  }>({
    queryKey: ["public-api-webhook-retention-stats"],
    queryFn: () => jsonFetch("/public-api/webhooks/retention-stats"),
    refetchInterval: 60_000,
  });

  // Task #271 — top noisiest subscriptions panel. Only fired when the
  // org-wide bytesHeld figure has tripped the configured warning
  // threshold so quiet orgs don't pay the aggregation cost on every
  // 60s refetch. Once the warning clears the panel disappears too,
  // matching the rest of the threshold-gated UI on this card.
  const bytesHeldOverThreshold = !!(
    retentionQuery.data &&
    retentionQuery.data.bytesHeldWarnThreshold > 0 &&
    retentionQuery.data.bytesHeld > retentionQuery.data.bytesHeldWarnThreshold
  );
  const topBytesHeldQuery = useQuery<{
    limit: number;
    rows: Array<{
      id: number;
      url: string;
      branchId: number | null;
      bytesHeld: number;
      deliveryRows: number;
      lastDeliveryAt: string | null;
    }>;
  }>({
    queryKey: ["public-api-webhook-top-bytes-held"],
    queryFn: () => jsonFetch("/public-api/webhooks/top-bytes-held?limit=5"),
    enabled: bytesHeldOverThreshold,
    refetchInterval: 60_000,
  });

  // Shared-view events retention stats (Task #320). The shared-view
  // events table is pruned by a separate background job from the
  // delivery-body purger, so it gets its own card with its own
  // last-tick / staleness signals. Org-scoped on the row count.
  const sharedViewEventsRetentionQuery = useQuery<{
    retentionDays: number;
    purgeIntervalMs: number;
    lastPurgeAt: string | null;
    lastPurgeCleared: number;
    totalEvents: number;
    oldestEventAt: string | null;
    // Task #366: API process uptime in ms. Used by the no-tick stall
    // banner instead of `performance.now()` so the warning surfaces
    // consistently regardless of when the admin opened the page.
    processUptimeMs: number;
    // Task #428: outcome of the most recent prune tick. The
    // singleton `lastPurgeAt` only advances on success so a freshly
    // errored prune would otherwise look identical to a stalled
    // one. When the latest tick errored we escalate the existing
    // amber stale-purger banner to a red error banner and surface
    // the captured message so admins can act without diving into
    // server logs.
    lastTickStatus: "ok" | "error" | null;
    lastTickAt: string | null;
    lastTickError: string | null;
  }>({
    queryKey: ["public-api-shared-view-events-retention-stats"],
    queryFn: () => jsonFetch("/public-api/webhooks/shared-view-events/retention-stats"),
    refetchInterval: 60_000,
  });

  // Task #538 — filter-rescue events retention stats. The
  // `webhook_filter_rescue_events` table is append-only and the top-
  // combos panel only ever queries the last 30 days, so a separate
  // background purger trims rows older than the configured window
  // (default 90d). Org-scoped on the row count so branch admins see
  // their own slice.
  const filterRescueRetentionQuery = useQuery<{
    retentionDays: number;
    purgeIntervalMs: number;
    lastPurgeAt: string | null;
    lastPurgeCleared: number;
    totalEvents: number;
    oldestEventAt: string | null;
    // Task #604 — last-tick + uptime fields powering the same
    // "purger may have stalled / errored" stale-warning banner that
    // the shared-view-events sub-card already shows.
    processUptimeMs: number;
    lastTickStatus: "ok" | "error" | null;
    lastTickAt: string | null;
    lastTickError: string | null;
    consecutiveFailures: number;
    // Task #632 — true when WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0
    // disarms the purger on this replica.
    purgerDisarmed: boolean;
  }>({
    queryKey: ["public-api-webhook-filter-rescue-retention-stats"],
    queryFn: () => jsonFetch("/public-api/webhooks/filter-rescue-events/retention-stats"),
    refetchInterval: 60_000,
  });

  // "X minutes ago" relative-time formatting for the filter-rescue
  // events purger's last tick. Re-derived on every render so the
  // indicator stays fresh; the underlying query also refetches every
  // 60s. Mirrors `sharedViewEventsLastPurgeRelative` so the two
  // sub-cards present the same affordance.
  const filterRescueLastPurgeRelative = useMemo(() => {
    const iso = filterRescueRetentionQuery.data?.lastPurgeAt;
    if (!iso) return null;
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return "just now";
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
    const d = Math.floor(hr / 24);
    return `${d} day${d === 1 ? "" : "s"} ago`;
  }, [
    filterRescueRetentionQuery.data?.lastPurgeAt,
    filterRescueRetentionQuery.dataUpdatedAt,
  ]);

  // Task #604 — staleness/error banner for the filter-rescue purger.
  // Mirrors `sharedViewEventsStaleness` above so the two retention
  // sub-cards present the same on-call surface. An errored most-
  // recent tick takes precedence (escalates the amber stall warning
  // to a red error with the captured message); otherwise we fall
  // back to the "no tick in >2× the configured interval" heuristic
  // gated on the API replica's uptime so a fresh restart doesn't
  // false-fire the banner before the first tick has had time to land.
  const filterRescueStaleness = useMemo<
    | { severity: "warning" | "error"; message: string }
    | null
  >(() => {
    const data = filterRescueRetentionQuery.data;
    if (!data) return null;
    // Task #632: disarm has its own dedicated indicator below;
    // suppress stall + error banners so the signals don't overlap.
    if (data.purgerDisarmed) return null;
    if (data.lastTickStatus === "error") {
      const errSuffix = data.lastTickError
        ? ` Error: ${data.lastTickError}`
        : "";
      return {
        severity: "error",
        message:
          `The filter-rescue events purger errored on its most recent tick. ` +
          `Subsequent ticks may continue to fail until the underlying issue is resolved.${errSuffix}`,
      };
    }
    const interval = data.purgeIntervalMs;
    if (!Number.isFinite(interval) || interval <= 0) return null;
    const threshold = interval * 2;
    if (!data.lastPurgeAt) {
      const uptimeMs = Number.isFinite(data.processUptimeMs)
        ? data.processUptimeMs
        : 0;
      const noTickThreshold = Math.max(threshold, NO_TICK_MIN_THRESHOLD_MS);
      if (uptimeMs > noTickThreshold) {
        return {
          severity: "warning",
          message:
            "The filter-rescue events purger hasn't run since startup. It may be misconfigured or not armed on this replica.",
        };
      }
      return null;
    }
    const age = Date.now() - new Date(data.lastPurgeAt).getTime();
    if (age > threshold) {
      const ONE_HOUR_MS = 60 * 60_000;
      const window = interval >= ONE_HOUR_MS
        ? (() => {
            const hrs = Math.round(interval / ONE_HOUR_MS);
            return `${hrs} hour${hrs === 1 ? "" : "s"}`;
          })()
        : (() => {
            const mins = Math.round(interval / 60_000);
            return `${mins} minute${mins === 1 ? "" : "s"}`;
          })();
      return {
        severity: "warning",
        message:
          `Last filter-rescue events prune was ${filterRescueLastPurgeRelative}, which is more than 2× the configured interval (${window}). The purger may have stalled.`,
      };
    }
    return null;
  }, [
    filterRescueRetentionQuery.data,
    filterRescueRetentionQuery.dataUpdatedAt,
    filterRescueLastPurgeRelative,
  ]);

  // Task #593 — undo-staging sweeper stats. The 1-minute background
  // sweep added in Task #539 trims `webhook_default_view_undo_staging`
  // rows whose undo window has expired. Without a state-row signal
  // there's no way to notice if it silently dies on a deployment, so
  // the stats endpoint exposes the most recent tick + the org's
  // currently-staged row count and we render a "last ran X ago" +
  // stall banner alongside the existing two purger sub-cards.
  // Org-scoped on the staging-row count; cadence + last-tick fields
  // are server-wide because the sweeper is a process-global job.
  const defaultViewUndoSweepStatsQuery = useQuery<{
    sweepIntervalMs: number;
    undoWindowMs: number;
    lastRanAt: string | null;
    lastSuccess: boolean | null;
    lastCleared: number;
    lastDurationMs: number;
    lastError: string | null;
    totalStagingRows: number;
    oldestExpiresAt: string | null;
    processUptimeMs: number;
  }>({
    queryKey: ["public-api-webhook-default-view-undo-sweep-stats"],
    queryFn: () => jsonFetch("/public-api/webhooks/default-view-undo/sweep-stats"),
    refetchInterval: 60_000,
  });

  // "X ago" relative-time formatting for the undo-staging sweeper's
  // most recent tick. Uses `lastRanAt` (which advances on success OR
  // failure) so the freshness indicator stays accurate even when the
  // most recent tick errored — the staleness heuristic below escalates
  // to a red banner in that case so the green "ran 30s ago" line and
  // the red error banner read consistently rather than hiding the
  // failure behind a stale-looking success timestamp. Re-derived per
  // render against `dataUpdatedAt` so the string stays current between
  // the 60s refetches.
  const defaultViewUndoLastRanRelative = useMemo(() => {
    const iso = defaultViewUndoSweepStatsQuery.data?.lastRanAt;
    if (!iso) return null;
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return "just now";
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
    const d = Math.floor(hr / 24);
    return `${d} day${d === 1 ? "" : "s"} ago`;
  }, [
    defaultViewUndoSweepStatsQuery.data?.lastRanAt,
    defaultViewUndoSweepStatsQuery.dataUpdatedAt,
  ]);

  // Stall + error heuristic for the undo-staging sweeper. Mirrors
  // `sharedViewEventsStaleness` so the three retention/sweep cards
  // present consistent affordances:
  //
  //   - If the most recent recorded tick ERRORED → red banner with
  //     the captured message. Takes precedence over staleness because
  //     a fresh failure is more actionable than an old timestamp,
  //     and `lastRanAt` advances on every tick (success or failure)
  //     so a freshly-errored sweep would otherwise look "fresh".
  //   - Else if `lastRanAt` is null AND the API has been up long
  //     enough to expect at least one tick (max of 2× cadence and
  //     the 5-minute floor that prevents false-firing on test
  //     intervals) → amber "hasn't run since startup" banner.
  //   - Else if `lastRanAt` is older than 2× the configured cadence
  //     → amber "may have stalled" banner.
  //   - Otherwise → no banner.
  //
  // The default cadence is 60s so 2× is 2 minutes, well above the
  // typical sweep duration (a single bounded DELETE) but still snappy
  // enough that admins notice a real stall within a couple of refresh
  // cycles. The 5-minute no-tick floor means a 60s test interval
  // doesn't false-fire on the first restart before a tick has had
  // time to land.
  const defaultViewUndoStaleness = useMemo<
    | { severity: "warning" | "error"; message: string }
    | null
  >(() => {
    const data = defaultViewUndoSweepStatsQuery.data;
    if (!data) return null;
    if (data.lastSuccess === false) {
      const errSuffix = data.lastError ? ` Error: ${data.lastError}` : "";
      return {
        severity: "error",
        message:
          `The default-view undo-staging sweeper errored on its most recent tick. ` +
          `Subsequent ticks may continue to fail until the underlying issue is resolved.${errSuffix}`,
      };
    }
    const interval = data.sweepIntervalMs;
    if (!Number.isFinite(interval) || interval <= 0) return null;
    const threshold = interval * 2;
    if (!data.lastRanAt) {
      const uptimeMs = Number.isFinite(data.processUptimeMs)
        ? data.processUptimeMs
        : 0;
      const noTickThreshold = Math.max(threshold, NO_TICK_MIN_THRESHOLD_MS);
      if (uptimeMs > noTickThreshold) {
        return {
          severity: "warning",
          message:
            "The default-view undo-staging sweeper hasn't run since startup. It may be misconfigured or not armed on this replica.",
        };
      }
      return null;
    }
    const age = Date.now() - new Date(data.lastRanAt).getTime();
    if (age > threshold) {
      const ONE_HOUR_MS = 60 * 60_000;
      const window = interval >= ONE_HOUR_MS
        ? (() => {
            const hrs = Math.round(interval / ONE_HOUR_MS);
            return `${hrs} hour${hrs === 1 ? "" : "s"}`;
          })()
        : (() => {
            const mins = Math.round(interval / 60_000);
            return `${mins} minute${mins === 1 ? "" : "s"}`;
          })();
      return {
        severity: "warning",
        message:
          `Last undo-staging sweep was ${defaultViewUndoLastRanRelative}, which is more than 2× the configured interval (${window}). The sweeper may have stalled.`,
      };
    }
    return null;
  }, [
    defaultViewUndoSweepStatsQuery.data,
    defaultViewUndoSweepStatsQuery.dataUpdatedAt,
    defaultViewUndoLastRanRelative,
  ]);

  // No-tick projection — when the sweeper has never run yet AND its
  // stall banner is suppressed (uptime hasn't crossed the effective
  // threshold), tell the admin the wall-clock time at which the
  // banner *will* start firing so the placeholder doesn't look
  // frozen. Mirrors `sharedViewEventsNoTickFireAtLocal`.
  const defaultViewUndoNoTickFireAtLocal = useMemo<string | null>(() => {
    const data = defaultViewUndoSweepStatsQuery.data;
    if (!data || data.lastRanAt) return null;
    if (defaultViewUndoStaleness) return null;
    const interval = data.sweepIntervalMs;
    if (!Number.isFinite(interval) || interval <= 0) return null;
    const uptimeMs = Number.isFinite(data.processUptimeMs)
      ? data.processUptimeMs
      : 0;
    const noTickThreshold = Math.max(interval * 2, NO_TICK_MIN_THRESHOLD_MS);
    return new Date(
      Date.now() - uptimeMs + noTickThreshold,
    ).toLocaleString();
  }, [
    defaultViewUndoSweepStatsQuery.data,
    defaultViewUndoSweepStatsQuery.dataUpdatedAt,
    defaultViewUndoStaleness,
  ]);

  // Task #484 — top-3 filter combos that triggered the "filter is
  // hiding rows" rescue banner over the last 30 days. Org-admin only
  // (matches the route role gate); branch admins see the banner but
  // not the summary panel. The same instrumentation table powers
  // both surfaces, so this list reflects exactly what admins are
  // actually running into. Refetched at the same cadence as the
  // retention card next door so a quick visit doesn't show a totally
  // stale picture.
  const filterRescueTopQuery = useQuery<{
    windowDays: number;
    totals: { deliveries: number; subscriptions: number };
    combos: Array<{
      surface: RescueSurface;
      filterShape: Record<string, unknown>;
      filterSignature: string;
      shownCount: number;
      resetCount: number;
      totalCount: number;
      lastSeenAt: string;
    }>;
  }>({
    queryKey: ["public-api-webhook-filter-rescue-top"],
    queryFn: () => jsonFetch("/public-api/webhooks/filter-rescue-events/top?days=30&limit=3"),
    refetchInterval: 60_000,
    enabled: isOrgAdmin,
  });

  // Task #600 — recent send rows from `webhook_filter_rescue_digest_log`,
  // populated every time the weekly filter dead-end digest scheduler
  // ticks (see `tickFilterRescueDigest`). One row per (org, weekly
  // period), recording successful sends AND intentional skips
  // ("no events", "no recipients", "already sent", …) so admins can
  // confirm "yes, the Tuesday digest went out" — or "yes, it was
  // intentionally suppressed because no events landed this week" —
  // without grepping server logs. Org-admin only: matches the route
  // role gate (`adminOnly`) and the digest itself, which is org-wide
  // notification configuration.
  const filterRescueDigestLogQuery = useQuery<{
    entries: Array<{
      orgId: number;
      // null when the org has been deleted/deactivated.
      orgName: string | null;
      periodId: string;
      comboCount: number;
      deliveriesTotal: number;
      subscriptionsTotal: number;
      recipientCount: number;
      status: string;
      sentAt: string;
    }>;
  }>({
    queryKey: ["admin-webhook-filter-rescue-digest-log"],
    queryFn: () => jsonFetch("/admin/webhook-filter-rescue-digest-log?limit=20"),
    enabled: isOrgAdmin,
    refetchInterval: 60_000,
  });

  const [resendConfirm, setResendConfirm] = useState<{
    orgId: number;
    orgName: string | null;
    periodId: string;
    status: string;
  } | null>(null);
  const resendFilterRescueDigestMutation = useMutation({
    mutationFn: (vars: { orgId: number; periodId: string }) =>
      jsonFetch<{
        result: {
          orgId: number;
          orgName: string;
          status: string;
          comboCount: number;
          deliveriesTotal: number;
          subscriptionsTotal: number;
          recipientCount: number;
        };
      }>("/admin/webhook-filter-rescue-digest-log/resend", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId: vars.orgId, periodId: vars.periodId }),
      }),
    onSuccess: (data) => {
      // Refetch so the admin sees the new manual-resend row land
      // immediately under the original row they clicked Resend on.
      void qc.invalidateQueries({
        queryKey: ["admin-webhook-filter-rescue-digest-log"],
      });
      setResendConfirm(null);
      const r = data.result;
      if (r.status === "sent") {
        toast({
          title: "Digest resent",
          description: `Delivered to ${r.recipientCount.toLocaleString()} recipient${r.recipientCount === 1 ? "" : "s"} for ${r.orgName}.`,
        });
      } else if (r.status === "skipped_no_recipients") {
        toast({
          title: "No recipients",
          description: `${r.orgName} still has no admins on the recipient list — add at least one and try again.`,
          variant: "destructive",
        });
      } else if (r.status === "skipped_no_events") {
        toast({
          title: "Nothing to send",
          description: `${r.orgName} had no filter dead-end events in the last 7 days.`,
        });
      } else if (r.status === "skipped_email_disabled") {
        toast({
          title: "Email not configured",
          description: "SMTP isn't configured on the server, so the digest couldn't be sent.",
          variant: "destructive",
        });
      } else if (r.status === "send_failed") {
        toast({
          title: "Send failed",
          description: `The mail server rejected the digest for ${r.orgName}. Try again once SMTP recovers.`,
          variant: "destructive",
        });
      } else {
        toast({
          title: "Resend complete",
          description: `${r.orgName}: ${r.status}`,
        });
      }
    },
    onError: (e: Error) => {
      toast({
        title: "Resend failed",
        description: e.message,
        variant: "destructive",
      });
    },
  });

  // Task #500 — current snooze/mute state for the two purger failure
  // alerts. Polled at the same cadence as the retention queries so
  // the snooze countdown stays roughly fresh without a separate ticker.
  // Org/super only: branch admins don't see the retention card the
  // snooze control sits next to (matches the route role gate).
  const purgerAlertsQuery = useQuery<{ states: PurgerAlertStateDTO[] }>({
    queryKey: ["public-api-webhook-purger-alerts"],
    queryFn: () => jsonFetch("/public-api/webhooks/purger-alerts"),
    refetchInterval: 60_000,
    enabled: isOrgAdmin,
  });
  const sharedViewEventsAlertState = useMemo(
    () => purgerAlertsQuery.data?.states.find(s => s.purgerKey === "shared_view_events") ?? null,
    [purgerAlertsQuery.data],
  );
  const deliveryBodyAlertState = useMemo(
    () => purgerAlertsQuery.data?.states.find(s => s.purgerKey === "delivery_body") ?? null,
    [purgerAlertsQuery.data],
  );
  // Task #604 — alert state for the filter-rescue events purger.
  // Mirrors the two memos above so the same snooze control + channel-
  // readiness chips render under the filter-rescue retention sub-card.
  const filterRescueAlertState = useMemo(
    () => purgerAlertsQuery.data?.states.find(s => s.purgerKey === "filter_rescue") ?? null,
    [purgerAlertsQuery.data],
  );

  const snoozePurgerAlertMutation = useMutation({
    mutationFn: async (vars: { purgerKey: "shared_view_events" | "delivery_body" | "filter_rescue"; hours: number }) =>
      jsonFetch<{ state: PurgerAlertStateDTO }>(
        `/public-api/webhooks/purger-alerts/${vars.purgerKey}/snooze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hours: vars.hours }),
        },
      ),
    onSuccess: () => {
      // Re-fetch so the snooze countdown chip mirrors the just-saved
      // server-side state (the server clamps the hours so the optimistic
      // value can drift slightly from what was persisted).
      void qc.invalidateQueries({ queryKey: ["public-api-webhook-purger-alerts"] });
      toast({ title: "On-call alerts muted", description: "We won't page on this purger until the snooze expires." });
    },
    onError: (e) => {
      toast({
        title: "Could not mute alerts",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    },
  });

  const unsnoozePurgerAlertMutation = useMutation({
    mutationFn: async (vars: { purgerKey: "shared_view_events" | "delivery_body" | "filter_rescue" }) =>
      jsonFetch<{ state: PurgerAlertStateDTO }>(
        `/public-api/webhooks/purger-alerts/${vars.purgerKey}/unsnooze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["public-api-webhook-purger-alerts"] });
      toast({ title: "On-call alerts re-enabled" });
    },
    onError: (e) => {
      toast({
        title: "Could not unmute alerts",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    },
  });

  // Task #507 — per-subscription delivery-failure alert state. Hydrated
  // for every visible row so the inline snooze chip can render without
  // an N+1 fetch. Branch admins can also see this (the route allows
  // them) so the chip works on rows in their scope. Polled at 60s like
  // the purger alerts so the snooze countdown stays roughly fresh.
  const deliveryAlertsQuery = useQuery<{ states: DeliveryAlertStateDTO[] }>({
    queryKey: ["public-api-webhook-delivery-alerts"],
    queryFn: () => jsonFetch("/public-api/webhooks/delivery-alerts"),
    refetchInterval: 60_000,
  });
  const deliveryAlertStateById = useMemo(() => {
    const m = new Map<number, DeliveryAlertStateDTO>();
    for (const s of deliveryAlertsQuery.data?.states ?? []) {
      m.set(Number(s.subscriptionId), s);
    }
    return m;
  }, [deliveryAlertsQuery.data]);

  const snoozeDeliveryAlertMutation = useMutation({
    mutationFn: async (vars: { subscriptionId: number; hours: number }) =>
      jsonFetch<{ state: DeliveryAlertStateDTO }>(
        `/public-api/webhooks/${vars.subscriptionId}/delivery-alert/snooze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ hours: vars.hours }),
        },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["public-api-webhook-delivery-alerts"] });
      toast({
        title: "On-call alerts muted",
        description: "We won't page on this subscription until the snooze expires.",
      });
    },
    onError: (e) => {
      toast({
        title: "Could not mute alerts",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    },
  });
  const unsnoozeDeliveryAlertMutation = useMutation({
    mutationFn: async (vars: { subscriptionId: number }) =>
      jsonFetch<{ state: DeliveryAlertStateDTO }>(
        `/public-api/webhooks/${vars.subscriptionId}/delivery-alert/unsnooze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["public-api-webhook-delivery-alerts"] });
      toast({ title: "On-call alerts re-enabled" });
    },
    onError: (e) => {
      toast({
        title: "Could not unmute alerts",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    },
  });

  // Per-org alert destinations. When a channel is set here it overrides
  // the platform default for that channel; channels left blank fall back
  // to the platform default.
  const purgerAlertDestinationsQuery = useQuery<{
    destinations: {
      orgId: number;
      emails: string[];
      slackWebhookUrl: string | null;
      genericWebhookUrl: string | null;
      updatedAt: string | null;
      updatedByUserId: number | null;
    };
    envFallbacks: {
      emailConfigured: boolean;
      slackConfigured: boolean;
      webhookConfigured: boolean;
    };
  }>({
    queryKey: ["public-api-webhook-purger-alert-destinations"],
    queryFn: () => jsonFetch("/public-api/webhooks/purger-alert-destinations"),
    enabled: isOrgAdmin,
  });

  // Local form state for the destinations card; we hydrate from the
  // server query on first load + after a successful save so the inputs
  // reflect what's actually persisted (including any server-side
  // normalisation like trimming + lowercasing emails).
  const [destEmailsText, setDestEmailsText] = useState("");
  const [destSlackUrl, setDestSlackUrl] = useState("");
  const [destWebhookUrl, setDestWebhookUrl] = useState("");
  const [destDirty, setDestDirty] = useState(false);
  useEffect(() => {
    const d = purgerAlertDestinationsQuery.data?.destinations;
    if (!d || destDirty) return;
    setDestEmailsText(d.emails.join(", "));
    setDestSlackUrl(d.slackWebhookUrl ?? "");
    setDestWebhookUrl(d.genericWebhookUrl ?? "");
  }, [purgerAlertDestinationsQuery.data, destDirty]);

  const savePurgerAlertDestinationsMutation = useMutation({
    mutationFn: async () => {
      const emails = destEmailsText
        .split(/[\s,;]+/)
        .map(s => s.trim())
        .filter(Boolean);
      return jsonFetch<{ destinations: unknown }>(
        "/public-api/webhooks/purger-alert-destinations",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            emails,
            slackWebhookUrl: destSlackUrl.trim() || null,
            genericWebhookUrl: destWebhookUrl.trim() || null,
          }),
        },
      );
    },
    onSuccess: () => {
      setDestDirty(false);
      void qc.invalidateQueries({ queryKey: ["public-api-webhook-purger-alert-destinations"] });
      void qc.invalidateQueries({ queryKey: ["public-api-webhook-purger-alerts"] });
      toast({ title: "Alert destinations saved" });
    },
    onError: (e) => {
      toast({
        title: "Could not save destinations",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    },
  });

  const testSendPurgerAlertMutation = useMutation({
    mutationFn: async (channel: "email" | "slack" | "webhook") =>
      jsonFetch<{
        result: {
          channel: string;
          configured: boolean;
          attempted: boolean;
          sent: boolean;
          recipientCount?: number;
          error?: string;
        };
      }>("/public-api/webhooks/purger-alert-destinations/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel }),
      }),
    onSuccess: ({ result }) => {
      if (!result.configured) {
        toast({
          title: "Nothing to test",
          description: `No ${result.channel} destination is configured for your org.`,
        });
        return;
      }
      if (result.sent) {
        toast({
          title: "Test alert sent",
          description:
            result.channel === "email"
              ? `Delivered to ${result.recipientCount ?? 0} recipient(s).`
              : "Destination accepted the test page.",
        });
      } else {
        toast({
          title: "Test alert failed",
          description: result.error || "Destination did not accept the request.",
          variant: "destructive",
        });
      }
    },
    onError: (e) => {
      toast({
        title: "Could not send test",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    },
  });

  // "X minutes ago" style relative-time formatting for the last purge
  // tick. We re-derive it on every render so the indicator stays fresh
  // (the underlying query also refetches every 60s as a backstop).
  const lastPurgeRelative = useMemo(() => {
    const iso = retentionQuery.data?.lastPurgeAt;
    if (!iso) return null;
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return "just now";
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
    const d = Math.floor(hr / 24);
    return `${d} day${d === 1 ? "" : "s"} ago`;
  }, [retentionQuery.data?.lastPurgeAt, retentionQuery.dataUpdatedAt]);

  // Warn when the last tick is older than ~2× the configured interval
  // (or the purger has never run since startup despite being armed).
  // That's a strong signal it has stalled or isn't running on this
  // replica, and it's exactly what an admin needs to know to act.
  //
  // Task #501 — also escalate when the most recent recorded tick
  // ERRORED (separate from staleness, since `lastPurgeAt` only
  // advances on a successful tick and so a freshly-errored prune
  // would otherwise look identical to a stalled one). Errored ticks
  // surface as a red banner that includes the captured error
  // message; staleness stays amber. Mirrors the shared-view-events
  // purger card's `sharedViewEventsStaleness` (Task #428).
  const purgeStaleness = useMemo<
    | { severity: "warning" | "error"; message: string }
    | null
  >(() => {
    const data = retentionQuery.data;
    if (!data) return null;
    // Errored most-recent tick takes precedence over the staleness
    // heuristic — a fresh error is more actionable than a stale
    // last-success timestamp, and we want admins to see the captured
    // message before they go hunting through server logs.
    if (data.lastTickStatus === "error") {
      const errSuffix = data.lastTickError
        ? ` Error: ${data.lastTickError}`
        : "";
      return {
        severity: "error",
        message:
          `The delivery-body purger errored on its most recent tick. ` +
          `Subsequent ticks may continue to fail until the underlying issue is resolved.${errSuffix}`,
      };
    }
    const interval = data.purgeIntervalMs;
    if (!Number.isFinite(interval) || interval <= 0) return null;
    const threshold = interval * 2;
    if (!data.lastPurgeAt) {
      // No tick on record. Only complain once we'd reasonably expect
      // one — i.e. the API process has been up longer than 2× the tick.
      // Task #366: gate this on the server's reported uptime rather
      // than `performance.now()`, which resets on every tab navigation
      // and so used to silently swallow the warning for any admin who
      // opened the page right after a server restart.
      // Task #426: floor the no-tick threshold at NO_TICK_MIN_THRESHOLD_MS
      // (5 minutes). Very short purge intervals (e.g. a 30s test setting)
      // would otherwise have a 60s threshold, which is shorter than a
      // typical replica restart + first-tick warmup, causing the banner
      // to flap on the first tick after a restart for no real reason.
      const uptimeMs = Number.isFinite(data.processUptimeMs)
        ? data.processUptimeMs
        : 0;
      const noTickThreshold = Math.max(threshold, NO_TICK_MIN_THRESHOLD_MS);
      if (uptimeMs > noTickThreshold) {
        return {
          severity: "warning",
          message:
            "The purger hasn't run since startup. It may be misconfigured or not armed on this replica.",
        };
      }
      return null;
    }
    const age = Date.now() - new Date(data.lastPurgeAt).getTime();
    if (age > threshold) {
      const mins = Math.round(interval / 60_000);
      return {
        severity: "warning",
        message:
          `Last purge was ${lastPurgeRelative}, which is more than 2× the configured interval (${mins} minute${mins === 1 ? "" : "s"}). The purger may have stalled.`,
      };
    }
    return null;
  }, [retentionQuery.data, retentionQuery.dataUpdatedAt, lastPurgeRelative]);

  // Task #490: when no tick has been recorded yet AND the no-tick
  // banner above is suppressed (because uptime hasn't crossed the
  // effective threshold), surface the absolute wall-clock time at
  // which the banner *will* start firing. With the Task #426 5-minute
  // floor on very short intervals it isn't obvious to an admin
  // staring at the placeholder how long they need to wait before
  // "Not yet run since startup" stops being benign — the hint makes
  // the heuristic transparent. For the default 24h interval the
  // threshold is 48h so this is a far-future timestamp; for a 30s
  // test interval it's ~5 minutes after process start.
  //
  // Computed as `(Date.now() - processUptimeMs) + noTickThreshold`,
  // which is the same arithmetic the banner itself uses (`uptimeMs >
  // noTickThreshold`) projected onto the admin's wall clock.
  const purgeNoTickFireAtLocal = useMemo<string | null>(() => {
    const data = retentionQuery.data;
    if (!data || data.lastPurgeAt) return null;
    // Hint disappears the moment the banner actually fires (any
    // severity — error or stall) so the two surfaces never compete.
    if (purgeStaleness) return null;
    const interval = data.purgeIntervalMs;
    if (!Number.isFinite(interval) || interval <= 0) return null;
    const uptimeMs = Number.isFinite(data.processUptimeMs)
      ? data.processUptimeMs
      : 0;
    const noTickThreshold = Math.max(interval * 2, NO_TICK_MIN_THRESHOLD_MS);
    return new Date(
      Date.now() - uptimeMs + noTickThreshold,
    ).toLocaleString();
  }, [retentionQuery.data, retentionQuery.dataUpdatedAt, purgeStaleness]);

  // Same "X ago" format as `lastPurgeRelative` above, but for the
  // shared-view events purger so its sub-card has its own freshness
  // indicator. Re-derived per render against `dataUpdatedAt` so the
  // string stays current between the 60s refetches.
  const sharedViewEventsLastPurgeRelative = useMemo(() => {
    const iso = sharedViewEventsRetentionQuery.data?.lastPurgeAt;
    if (!iso) return null;
    const ms = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(ms) || ms < 0) return "just now";
    const sec = Math.floor(ms / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
    const d = Math.floor(hr / 24);
    return `${d} day${d === 1 ? "" : "s"} ago`;
  }, [
    sharedViewEventsRetentionQuery.data?.lastPurgeAt,
    sharedViewEventsRetentionQuery.dataUpdatedAt,
  ]);

  // Stall heuristic for the shared-view events purger. Mirrors the
  // delivery-body card's `purgeStaleness`: if the last tick is older
  // than 2× the configured interval (or there's no tick on record
  // despite the process running long enough to expect one), flag it
  // so admins know the prune isn't keeping up. The default interval
  // is 24h so the threshold is 48h, which is well clear of the
  // configured retention window even at the default 30 days.
  //
  // Task #428 — also escalate when the most recent recorded tick
  // ERRORED (separate from staleness, since `lastPurgeAt` only
  // advances on a successful tick and so a freshly-errored prune
  // would otherwise look identical to a stalled one). Errored ticks
  // surface as a red banner that includes the captured error
  // message; staleness stays amber.
  const sharedViewEventsStaleness = useMemo<
    | { severity: "warning" | "error"; message: string }
    | null
  >(() => {
    const data = sharedViewEventsRetentionQuery.data;
    if (!data) return null;
    // Errored most-recent tick takes precedence over the staleness
    // heuristic — a fresh error is more actionable than a stale
    // last-success timestamp, and we want admins to see the captured
    // message before they go hunting through server logs.
    if (data.lastTickStatus === "error") {
      const errSuffix = data.lastTickError
        ? ` Error: ${data.lastTickError}`
        : "";
      return {
        severity: "error",
        message:
          `The shared-view events purger errored on its most recent tick. ` +
          `Subsequent ticks may continue to fail until the underlying issue is resolved.${errSuffix}`,
      };
    }
    const interval = data.purgeIntervalMs;
    if (!Number.isFinite(interval) || interval <= 0) return null;
    const threshold = interval * 2;
    if (!data.lastPurgeAt) {
      // Task #366: gate the no-tick warning on the API replica's
      // uptime (reported by the server) rather than `performance.now()`,
      // which resets on every tab navigation and so used to silently
      // swallow the warning for any admin who opened the page right
      // after a server restart.
      // Task #426: floor the no-tick threshold at NO_TICK_MIN_THRESHOLD_MS
      // (5 minutes) so very short intervals (e.g. a 60s test setting)
      // don't false-fire the banner on the first tick after a restart,
      // when the replica simply hasn't had time to land its first prune.
      const uptimeMs = Number.isFinite(data.processUptimeMs)
        ? data.processUptimeMs
        : 0;
      // Combine Task #426's floor with Task #428's severity-object
      // shape: keep the NO_TICK_MIN_THRESHOLD_MS floor so very short
      // intervals don't false-fire on first startup, and return the
      // structured object so the banner can render in the new
      // warning/error tone system.
      const noTickThreshold = Math.max(threshold, NO_TICK_MIN_THRESHOLD_MS);
      if (uptimeMs > noTickThreshold) {
        return {
          severity: "warning",
          message:
            "The shared-view events purger hasn't run since startup. It may be misconfigured or not armed on this replica.",
        };
      }
      return null;
    }
    const age = Date.now() - new Date(data.lastPurgeAt).getTime();
    if (age > threshold) {
      // Use hours only when the interval is at least one full hour;
      // otherwise round to minutes. Math.round(0.5) returns 1, so a
      // simple `>= 1` hours check would mislabel a 30-minute interval
      // as "1 hour" — the explicit ms guard avoids that.
      const ONE_HOUR_MS = 60 * 60_000;
      const window = interval >= ONE_HOUR_MS
        ? (() => {
            const hrs = Math.round(interval / ONE_HOUR_MS);
            return `${hrs} hour${hrs === 1 ? "" : "s"}`;
          })()
        : (() => {
            const mins = Math.round(interval / 60_000);
            return `${mins} minute${mins === 1 ? "" : "s"}`;
          })();
      return {
        severity: "warning",
        message:
          `Last shared-view events prune was ${sharedViewEventsLastPurgeRelative}, which is more than 2× the configured interval (${window}). The purger may have stalled.`,
      };
    }
    return null;
  }, [
    sharedViewEventsRetentionQuery.data,
    sharedViewEventsRetentionQuery.dataUpdatedAt,
    sharedViewEventsLastPurgeRelative,
  ]);

  // Task #490: shared-view-events analogue of `purgeNoTickFireAtLocal`
  // above. When the prune has never run yet on this replica AND its
  // stall banner is suppressed (uptime hasn't crossed the effective
  // threshold), tell the admin the wall-clock time at which the
  // banner *will* start firing so the placeholder doesn't look like
  // a frozen UI. With the default 24h interval the projected time is
  // ~48h after restart (a far-future timestamp, harmless), and with a
  // tight test interval it lands at the Task #426 5-minute floor.
  const sharedViewEventsNoTickFireAtLocal = useMemo<string | null>(() => {
    const data = sharedViewEventsRetentionQuery.data;
    if (!data || data.lastPurgeAt) return null;
    if (sharedViewEventsStaleness) return null;
    const interval = data.purgeIntervalMs;
    if (!Number.isFinite(interval) || interval <= 0) return null;
    const uptimeMs = Number.isFinite(data.processUptimeMs)
      ? data.processUptimeMs
      : 0;
    const noTickThreshold = Math.max(interval * 2, NO_TICK_MIN_THRESHOLD_MS);
    return new Date(
      Date.now() - uptimeMs + noTickThreshold,
    ).toLocaleString();
  }, [
    sharedViewEventsRetentionQuery.data,
    sharedViewEventsRetentionQuery.dataUpdatedAt,
    sharedViewEventsStaleness,
  ]);

  // Recent purger ticks for the trend chart. Org/super admins only —
  // matches the server-side role gate on /webhooks/purge-history.
  const purgeHistoryQuery = useQuery<{
    // Task #501: each run carries its outcome + captured error (mirrors
    // the shared-view-events purge-history payload added in Task #428)
    // so the trend chart can render failed ticks as red bars and surface
    // the error in the hover tooltip.
    runs: Array<{
      ranAt: string;
      cleared: number;
      durationMs: number;
      status: "ok" | "error";
      error: string | null;
    }>;
    cap: number;
    batchCap: number;
  }>({
    queryKey: ["public-api-webhook-purge-history"],
    queryFn: () => jsonFetch("/public-api/webhooks/purge-history?limit=60"),
    enabled: isOrgAdmin,
    refetchInterval: 60_000,
  });

  // Chart data: oldest-first so the time axis flows left→right. We
  // flag each tick that cleared at or near the configured batch cap
  // (>=90%) so admins can spot a backlog the purger can't keep up
  // with — a strong hint to raise WEBHOOK_DELIVERY_BODY_PURGE_BATCH.
  const purgeChartData = useMemo(() => {
    const runs = purgeHistoryQuery.data?.runs ?? [];
    const batchCap = purgeHistoryQuery.data?.batchCap ?? 0;
    const nearCapThreshold = batchCap > 0 ? Math.floor(batchCap * 0.9) : Infinity;
    return runs
      .slice()
      .reverse()
      .map((r) => ({
        ranAt: r.ranAt,
        label: new Date(r.ranAt).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }),
        cleared: r.cleared,
        durationMs: r.durationMs,
        nearCap: r.cleared >= nearCapThreshold,
        // Task #501: carry the per-tick outcome/error through to the
        // chart Cell colouring + custom tooltip.
        status: r.status,
        error: r.error,
      }));
  }, [purgeHistoryQuery.data]);

  const purgeAtCapCount = useMemo(
    () => purgeChartData.filter((d) => d.nearCap).length,
    [purgeChartData],
  );

  // Number of failed ticks in the visible window (Task #501). When
  // non-zero we surface a small banner above the chart in addition to
  // the red bars themselves, so admins notice the failures even if
  // they only glance at the card. Mirrors `sharedViewEventsPurgeErrorCount`
  // (Task #428) for the sister sub-card.
  const purgeErrorCount = useMemo(
    () => purgeChartData.filter((d) => d.status === "error").length,
    [purgeChartData],
  );

  // Task #255 — admin-editable per-tick batch cap. Lives on the
  // singleton `webhook_purge_settings` row; falls back to the env var
  // / compiled default when the override is null. We surface the
  // resolved value plus the precedence info so the editor can show
  // "fallback would be N" when the override is cleared.
  const purgeBatchSettingQuery = useQuery<{
    effective: number;
    override: number | null;
    envValue: number | null;
    defaultValue: number;
    min: number;
    max: number;
    updatedAt: string | null;
    updatedBy: number | null;
  }>({
    queryKey: ["public-api-webhook-purge-batch-setting"],
    queryFn: () => jsonFetch("/public-api/webhooks/purge-batch-setting"),
    enabled: isOrgAdmin,
    refetchInterval: 60_000,
  });

  // Local input state so the admin can type a new value without
  // immediately committing it. We seed from the server-side override
  // (if set) or leave the field empty (which then displays the
  // resolved fallback as a placeholder).
  const [purgeBatchInput, setPurgeBatchInput] = useState<string>("");
  const [purgeBatchInputDirty, setPurgeBatchInputDirty] = useState(false);
  // Mirror the server-side override into the input whenever the
  // query refreshes — but only when the admin hasn't started typing,
  // so a refetch never clobbers an in-progress edit.
  useEffect(() => {
    if (purgeBatchInputDirty) return;
    const override = purgeBatchSettingQuery.data?.override;
    setPurgeBatchInput(override == null ? "" : String(override));
  }, [purgeBatchSettingQuery.data?.override, purgeBatchInputDirty]);

  const purgeBatchSettingMut = useMutation<
    {
      effective: number;
      override: number | null;
      envValue: number | null;
      defaultValue: number;
      min: number;
      max: number;
      updatedAt: string | null;
      updatedBy: number | null;
    },
    Error,
    { override: number | null }
  >({
    mutationFn: (body) =>
      jsonFetch("/public-api/webhooks/purge-batch-setting", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    onSuccess: (data) => {
      // Prime the cache before invalidation so the editor stops
      // showing the old override for a frame.
      qc.setQueryData(
        ["public-api-webhook-purge-batch-setting"],
        data,
      );
      setPurgeBatchInputDirty(false);
      setPurgeBatchInput(data.override == null ? "" : String(data.override));
      // The trend chart's reference line + "near cap" highlight read
      // batchCap from /purge-history — refetch it so they react to
      // the new cap immediately.
      qc.invalidateQueries({
        queryKey: ["public-api-webhook-purge-history"],
      });
      qc.invalidateQueries({
        queryKey: ["public-api-webhook-purge-batch-setting"],
      });
      toast({
        title: "Purge batch cap updated",
        description:
          data.override == null
            ? `Override cleared — purger will use ${data.effective.toLocaleString()} (fallback).`
            : `Purger will use ${data.effective.toLocaleString()} per tick.`,
      });
    },
    onError: (e) => {
      toast({
        title: "Couldn't update batch cap",
        description: e.message ?? "Unknown error",
        variant: "destructive",
      });
    },
  });

  // Task #270 — admin-editable soft-warning threshold (in bytes) for
  // the un-purged response body + header storage. Mirrors the
  // purge-batch setting pattern: GET surfaces the resolved value plus
  // the override / env / 0 (disabled) precedence so the editor can
  // show "would fall back to N" when the override is cleared. PATCH
  // body is `{ override: number | null }`. The stats card invalidates
  // the retention-stats query on save so the warn badge / banner
  // re-evaluates immediately without waiting for the next refetch.
  const bytesWarnSettingQuery = useQuery<{
    effective: number;
    override: number | null;
    envValue: number;
    min: number;
    max: number;
    updatedAt: string | null;
    updatedBy: number | null;
  }>({
    queryKey: ["public-api-webhook-bytes-warn-threshold-setting"],
    queryFn: () => jsonFetch("/public-api/webhooks/bytes-warn-threshold-setting"),
    enabled: isOrgAdmin,
    refetchInterval: 60_000,
  });

  // Local input state for the bytes-warn editor. The value is a
  // number-of-units (e.g. 5) and the unit is selected separately
  // (B / KB / MB / GB) so admins can type in human-friendly amounts.
  // We bytes-multiply only when calling the mutation; everything else
  // (validation, placeholder fallback, clear-to-default) stays in the
  // displayed unit so the input doesn't jitter between unit changes.
  const [bytesWarnInput, setBytesWarnInput] = useState<string>("");
  const [bytesWarnUnit, setBytesWarnUnit] = useState<"B" | "KB" | "MB" | "GB">("MB");
  const [bytesWarnInputDirty, setBytesWarnInputDirty] = useState(false);

  // Mirror the server-side override into the input whenever the
  // query refreshes — but only when the admin hasn't started typing,
  // so a refetch never clobbers an in-progress edit. Picks the
  // largest unit that still represents the override as a whole
  // number so the displayed value is the most readable form.
  useEffect(() => {
    if (bytesWarnInputDirty) return;
    const override = bytesWarnSettingQuery.data?.override;
    if (override == null) {
      setBytesWarnInput("");
      return;
    }
    if (override % (1024 * 1024 * 1024) === 0) {
      setBytesWarnUnit("GB");
      setBytesWarnInput(String(override / (1024 * 1024 * 1024)));
    } else if (override % (1024 * 1024) === 0) {
      setBytesWarnUnit("MB");
      setBytesWarnInput(String(override / (1024 * 1024)));
    } else if (override % 1024 === 0) {
      setBytesWarnUnit("KB");
      setBytesWarnInput(String(override / 1024));
    } else {
      setBytesWarnUnit("B");
      setBytesWarnInput(String(override));
    }
  }, [bytesWarnSettingQuery.data?.override, bytesWarnInputDirty]);

  const bytesWarnSettingMut = useMutation<
    {
      effective: number;
      override: number | null;
      envValue: number;
      min: number;
      max: number;
      updatedAt: string | null;
      updatedBy: number | null;
    },
    Error,
    { override: number | null }
  >({
    mutationFn: (body) =>
      jsonFetch("/public-api/webhooks/bytes-warn-threshold-setting", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    onSuccess: (data) => {
      // Prime the cache before invalidation so the editor stops
      // showing the old override for a frame.
      qc.setQueryData(
        ["public-api-webhook-bytes-warn-threshold-setting"],
        data,
      );
      setBytesWarnInputDirty(false);
      // The retention card's bytes-held badge / banner reads the
      // resolved threshold from /retention-stats — refetch it so the
      // warning re-evaluates immediately on save instead of waiting
      // up to 30s for the next polling refetch.
      qc.invalidateQueries({
        queryKey: ["public-api-webhook-retention-stats"],
      });
      qc.invalidateQueries({
        queryKey: ["public-api-webhook-bytes-warn-threshold-setting"],
      });
      toast({
        title: "Bytes-held warning updated",
        description:
          data.override == null
            ? data.envValue > 0
              ? `Override cleared — warning fires at ~${formatBytes(data.envValue)} (env fallback).`
              : "Override cleared — warning is disabled (no env fallback set)."
            : `Warning fires at ~${formatBytes(data.effective)}.`,
      });
    },
    onError: (e) => {
      toast({
        title: "Couldn't update warning threshold",
        description: e.message ?? "Unknown error",
        variant: "destructive",
      });
    },
  });

  // Recent shared-view-events prune ticks (Task #365). Mirrors the
  // delivery-body purgeHistoryQuery above so the shared-view sub-card
  // can render the same multi-tick trend chart and admins can spot a
  // slowly-growing backlog or repeated stalls — not just the most
  // recent snapshot. Org/super admins only; matches the route's role
  // gate. The shared-view-events DELETE has no per-tick batch cap so
  // `batchCap` will always be 0 and the near-cap highlight collapses
  // to a no-op (kept for shape parity with the delivery-body chart).
  const sharedViewEventsPurgeHistoryQuery = useQuery<{
    runs: Array<{
      ranAt: string;
      cleared: number;
      durationMs: number;
      // Task #428: per-tick outcome. Failed ticks render as a red
      // bar in the chart so admins can spot a recurring failure
      // pattern at a glance instead of seeing a silent gap (the
      // prune used to swallow exceptions, which left the chart
      // showing nothing for the failed tick).
      status: "ok" | "error";
      error: string | null;
    }>;
    cap: number;
    batchCap: number;
  }>({
    queryKey: ["public-api-shared-view-events-purge-history"],
    queryFn: () =>
      jsonFetch("/public-api/webhooks/shared-view-events/purge-history?limit=60"),
    enabled: isOrgAdmin,
    refetchInterval: 60_000,
  });

  // Same shape as `purgeChartData` so the same Recharts ComposedChart
  // renders the shared-view-events trend without duplicating the JSX.
  // batchCap is always 0 here (the DELETE is unbounded), which sets
  // nearCapThreshold to Infinity so no bar ever lights up amber. If
  // we ever introduce a per-tick batch cap on the prune, the existing
  // mechanics will pick it up automatically.
  //
  // `status`/`error` carry the per-tick outcome through to the Cell
  // colouring + tooltip below so failed ticks render as red bars
  // (Task #428) — keeps the chart from quietly hiding errors as a gap.
  const sharedViewEventsPurgeChartData = useMemo(() => {
    const runs = sharedViewEventsPurgeHistoryQuery.data?.runs ?? [];
    const batchCap = sharedViewEventsPurgeHistoryQuery.data?.batchCap ?? 0;
    const nearCapThreshold = batchCap > 0 ? Math.floor(batchCap * 0.9) : Infinity;
    return runs
      .slice()
      .reverse()
      .map((r) => ({
        ranAt: r.ranAt,
        label: new Date(r.ranAt).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }),
        cleared: r.cleared,
        durationMs: r.durationMs,
        nearCap: r.cleared >= nearCapThreshold,
        status: r.status,
        error: r.error,
      }));
  }, [sharedViewEventsPurgeHistoryQuery.data]);

  const sharedViewEventsPurgeAtCapCount = useMemo(
    () => sharedViewEventsPurgeChartData.filter((d) => d.nearCap).length,
    [sharedViewEventsPurgeChartData],
  );

  // Number of failed ticks in the visible window (Task #428). When
  // non-zero we surface a small banner above the chart in addition to
  // the red bars themselves, so admins notice the failures even if
  // they only glance at the card. Sits next to the existing
  // `near cap` banner so the layout stays compact.
  const sharedViewEventsPurgeErrorCount = useMemo(
    () => sharedViewEventsPurgeChartData.filter((d) => d.status === "error").length,
    [sharedViewEventsPurgeChartData],
  );

  // Task #506: 24h purger activity summary card. Backed by the same
  // `collectPurgerActivity` helper the daily email digest uses so the
  // card and the email can never disagree. Org/super admins only — the
  // route is `adminOnly` server-side and the data summarises infra-
  // wide purger ticks (not branch-scoped). Refetches naturally on a
  // page reload (the digest links recipients here from their inbox);
  // we keep it on the page-wide 60s polling cadence so an admin who
  // leaves the tab open still sees fresh totals.
  // Task #517: the route now also returns a `previous` block holding the
  // same shape for the prior 24h window (now-48h … now-24h). The card
  // uses it to render a small "vs previous 24h" delta beside each
  // metric. `previous` is optional for forward-compat — if a deploy
  // serves the older shape the card simply renders without deltas.
  type PurgerActivityBlock = {
    ticks: number;
    cleared: number;
    avgDurationMs: number;
    failures: number;
    nearCap: number;
    lastRanAt: string | null;
    batchCap: number;
  };
  const purgerDigestActivityQuery = useQuery<{
    windowFrom: string;
    windowTo: string;
    deliveryBody: PurgerActivityBlock;
    sharedViewEvents: PurgerActivityBlock;
    previous?: {
      windowFrom: string;
      windowTo: string;
      deliveryBody: PurgerActivityBlock;
      sharedViewEvents: PurgerActivityBlock;
    };
  }>({
    queryKey: ["admin-webhook-purger-digest-activity"],
    queryFn: () => jsonFetch("/admin/webhook-purger-digest-activity"),
    enabled: isOrgAdmin,
    refetchInterval: 60_000,
  });

  // Compact "1.2 s" / "340 ms" formatter that matches what the digest
  // email's `fmtMs` helper produces (server-side renderPurgerDigest).
  // Keeping the rounding rules aligned guards against the card and the
  // email reading slightly different numbers when avgDurationMs lands
  // exactly on the 1000ms boundary.
  const formatPurgerMs = (ms: number): string => {
    if (!Number.isFinite(ms) || ms <= 0) return "0 ms";
    if (ms < 1000) return `${Math.round(ms)} ms`;
    return `${(ms / 1000).toFixed(2)} s`;
  };

  // Task #516 — recent send rows from `webhook_purger_digest_log` so the
  // 24h activity card can show "Last digest sent: <time> (<status>)" and
  // distinguish "the digest hasn't gone out yet today" from "the digest
  // went out and these are the same numbers". We pull the latest few
  // rows and pick the most recent non-`send_failed` entry — that's the
  // last actual send (sent / sent_partial / skipped_*); pure infra
  // failures shouldn't be advertised as "last digest sent".
  const purgerDigestLogQuery = useQuery<{
    entries: Array<{
      digestDate: string;
      periodId: string;
      status: string;
      recipients: number;
      sentAt: string;
    }>;
  }>({
    queryKey: ["admin-webhook-purger-digest-log-latest"],
    queryFn: () => jsonFetch("/admin/webhook-purger-digest-log?limit=5"),
    enabled: isOrgAdmin,
    refetchInterval: 60_000,
  });

  // Task #516 — digest schedule (hour/minute/timezone) for the hover
  // tooltip on the "Last digest sent" line. Reuses the existing settings
  // endpoint so the card and the admin schedule editor cannot disagree.
  const purgerDigestSettingsQuery = useQuery<{
    enabled: boolean;
    frequency: "daily";
    hourOfDay: number;
    minuteOfHour: number;
    timezone: string;
  }>({
    queryKey: ["admin-webhook-purger-digest-settings-schedule"],
    queryFn: () => jsonFetch("/admin/webhook-purger-digest-settings"),
    enabled: isOrgAdmin,
  });

  // Pick the most recent log row whose status reflects an actual send
  // attempt that completed end-to-end (sent, sent_partial, or any of the
  // intentional skipped_* outcomes). `send_failed` rows are skipped so
  // an SMTP outage doesn't get advertised as "last digest sent".
  const lastPurgerDigestEntry = useMemo(() => {
    const entries = purgerDigestLogQuery.data?.entries ?? [];
    return entries.find(e => e.status !== "send_failed") ?? null;
  }, [purgerDigestLogQuery.data]);

  // Compact "5 minutes ago" / "2 hours ago" / "Yesterday" formatter for
  // the inline label. The full ISO timestamp is preserved in the hover
  // tooltip so admins can grab it for incident notes.
  const formatDigestRelative = (iso: string): string => {
    const t = new Date(iso).getTime();
    if (!Number.isFinite(t)) return iso;
    const diffMs = Date.now() - t;
    if (diffMs < 0) return "just now";
    const sec = Math.floor(diffMs / 1000);
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} minute${min === 1 ? "" : "s"} ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr} hour${hr === 1 ? "" : "s"} ago`;
    const d = Math.floor(hr / 24);
    if (d === 1) return "yesterday";
    if (d < 30) return `${d} days ago`;
    const mo = Math.floor(d / 30);
    return `${mo} month${mo === 1 ? "" : "s"} ago`;
  };

  // Human label for each status — keeps the tooltip and the badge text
  // in sync with the server-side `PurgerDigestStatus` union.
  const purgerDigestStatusLabel = (status: string): string => {
    switch (status) {
      case "sent":
        return "sent";
      case "sent_partial":
        return "sent (partial)";
      case "skipped_email_disabled":
        return "skipped — email disabled";
      case "skipped_no_recipients":
        return "skipped — no recipients";
      case "skipped_already_sent":
        return "skipped — already sent";
      case "send_failed":
        return "send failed";
      default:
        return status;
    }
  };

  // Render-friendly schedule string for the tooltip, e.g.
  // "Daily at 07:00 UTC". Matches the wording in the task spec so an
  // admin reading the tooltip recognises the value from the settings
  // editor.
  const purgerDigestScheduleLabel = useMemo(() => {
    const s = purgerDigestSettingsQuery.data;
    if (!s) return null;
    const hh = String(s.hourOfDay).padStart(2, "0");
    const mm = String(s.minuteOfHour).padStart(2, "0");
    return `Daily at ${hh}:${mm} ${s.timezone}`;
  }, [purgerDigestSettingsQuery.data]);

  // Task #517 — render a small "vs previous 24h" delta beside each
  // metric on the activity card. `direction` decides which way reads
  // as a regression: for `worse-up` (failures, near-cap, avg duration)
  // an increase is red and a decrease is green; for `neutral` (rows
  // cleared — more cleared isn't strictly bad, it tracks workload) we
  // still show the arrow but stay muted so admins aren't visually
  // alarmed by a healthy spike. Returns null when we have no
  // previous-window value to compare against (older deploy, or
  // identical to current — nothing useful to show).
  const renderPurgerDelta = (
    current: number,
    previous: number | undefined,
    opts: { direction: "worse-up" | "neutral"; format?: (n: number) => string; testid: string },
  ) => {
    if (previous === undefined || !Number.isFinite(previous)) return null;
    const diff = current - previous;
    const fmt = opts.format ?? ((n: number) => n.toLocaleString());
    if (diff === 0) {
      return (
        <span
          className="ml-2 inline-flex items-center gap-0.5 text-xs font-normal text-muted-foreground"
          data-testid={opts.testid}
          aria-label="No change vs previous 24 hours"
          title="No change vs previous 24h"
        >
          <ArrowUpDown className="h-3 w-3 opacity-50" aria-hidden="true" />
          0
        </span>
      );
    }
    const isUp = diff > 0;
    const isRegression = opts.direction === "worse-up" ? isUp : false;
    const isImprovement = opts.direction === "worse-up" ? !isUp : false;
    const colourClass = isRegression
      ? "text-red-600 dark:text-red-400"
      : isImprovement
        ? "text-emerald-600 dark:text-emerald-400"
        : "text-muted-foreground";
    const Arrow = isUp ? ArrowUp : ArrowDown;
    const sign = isUp ? "+" : "−";
    const labelDir = isUp ? "up" : "down";
    const ariaLabel = `${labelDir} ${fmt(Math.abs(diff))} vs previous 24 hours`;
    return (
      <span
        className={`ml-2 inline-flex items-center gap-0.5 text-xs font-normal ${colourClass}`}
        data-testid={opts.testid}
        aria-label={ariaLabel}
        title={`${sign}${fmt(Math.abs(diff))} vs previous 24h`}
      >
        <Arrow className="h-3 w-3" aria-hidden="true" />
        {sign}
        {fmt(Math.abs(diff))}
      </span>
    );
  };

  return (
    <div className="p-8 max-w-6xl space-y-6">
      <AdminSubNav />
      {showActAsBanner ? (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/30 dark:text-amber-100"
          data-testid="banner-webhooks-act-as-org"
        >
          <span>
            Acting as super-admin on org{" "}
            <span
              className="font-semibold tabular-nums"
              data-testid="text-webhooks-act-as-org-id"
            >
              #{scopedOrgId}
            </span>
            . Webhook data shown is scoped to that org.
          </span>
          <Link
            href="/admin/webhooks"
            className="font-medium underline underline-offset-2 hover:no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
            data-testid="link-clear-webhooks-act-as-org"
            aria-label="Clear scoped org and view your own org's webhooks"
          >
            Clear
          </Link>
        </div>
      ) : null}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Webhook className="h-6 w-6" /> Webhook Subscriptions
          </h1>
          <p className="text-muted-foreground">
            Push outbound HTTP events to partner systems. Subscriptions can be org-wide or pinned to a single branch.
          </p>
        </div>
        {isOrgAdmin ? (
          <div className="flex items-center gap-2">
            <Link href="/admin/webhooks/cancellation-mappings">
              <Button variant="outline" size="sm" data-testid="link-cancellation-mappings">
                <Tags className="h-4 w-4 mr-1" /> Cancellation phrase mappings
              </Button>
            </Link>
            {/*
              Task #249 — discoverability for /api/public-api/bills/explain.
              The explain endpoint already powered curl-based incident triage,
              but operators don't always have a shell handy when a partner
              flags a slow /v1/bills query. Link sits next to the cancellation
              mappings link so both Public-API admin tools live in the same
              header row.
            */}
            <Link href="/admin/webhooks/bills-explain">
              <Button variant="outline" size="sm" data-testid="link-bills-explain">
                <Database className="h-4 w-4 mr-1" /> Bills query plan
              </Button>
            </Link>
          </div>
        ) : null}
      </div>

      {/*
        Task #506 — "Last 24h purger activity" card. The daily digest
        email links recipients here, so this card sits at the top of the
        page so the totals admins just read in their inbox are the first
        thing they see. The numbers are produced by the same
        `collectPurgerActivity` helper the digest uses (see
        /admin/webhook-purger-digest-activity), so the card and the
        email can never disagree.
      */}
      {isOrgAdmin ? (
        <Card data-testid="card-webhook-purger-digest-activity">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-5 w-5" /> Last 24h purger activity
            </CardTitle>
            <CardDescription>
              Same totals the daily purger digest email summarises, for
              the previous 24&nbsp;hours. Use this to confirm a digest's
              numbers without re-running the calculation.
            </CardDescription>
            {/*
              Task #516 — "Last digest sent" line under the card
              description so an admin can tell "the digest hasn't gone
              out yet today" from "the digest went out and these are
              the same numbers the email summarised". Hovering reveals
              the full ISO timestamp and the configured digest schedule
              (e.g. "Daily at 07:00 UTC"). Sourced from the existing
              /admin/webhook-purger-digest-log endpoint — no new
              backend.
            */}
            {purgerDigestLogQuery.isLoading ? (
              <p
                className="text-xs text-muted-foreground"
                data-testid="text-purger-digest-last-sent-loading"
              >
                Loading last digest send…
              </p>
            ) : lastPurgerDigestEntry ? (
              <p
                className="text-xs text-muted-foreground"
                data-testid="text-purger-digest-last-sent"
                title={
                  `Sent at ${lastPurgerDigestEntry.sentAt}` +
                  (purgerDigestScheduleLabel
                    ? ` • Schedule: ${purgerDigestScheduleLabel}`
                    : "")
                }
              >
                Last digest sent:{" "}
                <span
                  className="font-medium text-foreground"
                  data-testid="text-purger-digest-last-sent-when"
                >
                  {formatDigestRelative(lastPurgerDigestEntry.sentAt)}
                </span>{" "}
                <span
                  className="ml-1"
                  data-testid="text-purger-digest-last-sent-status"
                >
                  ({purgerDigestStatusLabel(lastPurgerDigestEntry.status)})
                </span>
              </p>
            ) : (
              <p
                className="text-xs text-muted-foreground"
                data-testid="text-purger-digest-last-sent-none"
                title={
                  purgerDigestScheduleLabel
                    ? `Schedule: ${purgerDigestScheduleLabel}`
                    : undefined
                }
              >
                Last digest sent: no digest has been sent yet.
              </p>
            )}
          </CardHeader>
          <CardContent>
            {purgerDigestActivityQuery.isLoading ? (
              <p
                className="text-sm text-muted-foreground"
                data-testid="text-purger-digest-activity-loading"
              >
                Loading 24h purger activity…
              </p>
            ) : purgerDigestActivityQuery.isError ? (
              <p
                className="text-sm text-destructive"
                data-testid="text-purger-digest-activity-error"
              >
                Failed to load 24h purger activity.
              </p>
            ) : purgerDigestActivityQuery.data ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {([
                  {
                    key: "delivery-body" as const,
                    label: "Delivery-body purger",
                    activity: purgerDigestActivityQuery.data.deliveryBody,
                    previous: purgerDigestActivityQuery.data.previous?.deliveryBody,
                  },
                  {
                    key: "shared-view-events" as const,
                    label: "Shared-view-events purger",
                    activity: purgerDigestActivityQuery.data.sharedViewEvents,
                    previous: purgerDigestActivityQuery.data.previous?.sharedViewEvents,
                  },
                ]).map(({ key, label, activity, previous }) => (
                  <div
                    key={key}
                    className="rounded-md border bg-muted/20 p-3 space-y-2"
                    data-testid={`block-purger-digest-activity-${key}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-medium">{label}</div>
                      <Badge variant="secondary" className="font-normal">
                        {activity.ticks} tick{activity.ticks === 1 ? "" : "s"}
                      </Badge>
                    </div>
                    {/*
                      Task #517 — each metric line below renders a small
                      "vs previous 24h" delta beside the headline number
                      so admins can spot a regression without digging
                      through the trend chart bars. Failures, near-cap
                      stalls and avg duration use `worse-up` semantics
                      (more = red, less = green); rows-cleared stays
                      neutral because volume tracks workload, not
                      health.
                    */}
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
                      <dt className="text-muted-foreground">Rows cleared</dt>
                      <dd
                        className="text-right font-semibold tabular-nums"
                        data-testid={`text-purger-digest-cleared-${key}`}
                      >
                        {activity.cleared.toLocaleString()}
                        {renderPurgerDelta(activity.cleared, previous?.cleared, {
                          direction: "neutral",
                          testid: `text-purger-digest-cleared-delta-${key}`,
                        })}
                      </dd>
                      <dt className="text-muted-foreground">Avg duration</dt>
                      <dd
                        className="text-right tabular-nums"
                        data-testid={`text-purger-digest-avg-duration-${key}`}
                      >
                        {formatPurgerMs(activity.avgDurationMs)}
                        {renderPurgerDelta(activity.avgDurationMs, previous?.avgDurationMs, {
                          direction: "worse-up",
                          format: formatPurgerMs,
                          testid: `text-purger-digest-avg-duration-delta-${key}`,
                        })}
                      </dd>
                      <dt className="text-muted-foreground">Failed ticks</dt>
                      <dd
                        className={`text-right font-semibold tabular-nums ${
                          activity.failures > 0
                            ? "text-red-600 dark:text-red-400"
                            : ""
                        }`}
                        data-testid={`text-purger-digest-failures-${key}`}
                      >
                        {activity.failures.toLocaleString()}
                        {renderPurgerDelta(activity.failures, previous?.failures, {
                          direction: "worse-up",
                          testid: `text-purger-digest-failures-delta-${key}`,
                        })}
                      </dd>
                      <dt className="text-muted-foreground">
                        Near-cap stalls
                        {activity.batchCap > 0 ? (
                          <span className="text-muted-foreground/70 ml-1">
                            (cap {activity.batchCap.toLocaleString()})
                          </span>
                        ) : null}
                      </dt>
                      <dd
                        className={`text-right font-semibold tabular-nums ${
                          activity.nearCap > 0
                            ? "text-amber-600 dark:text-amber-400"
                            : ""
                        }`}
                        data-testid={`text-purger-digest-near-cap-${key}`}
                      >
                        {activity.nearCap.toLocaleString()}
                        {renderPurgerDelta(activity.nearCap, previous?.nearCap, {
                          direction: "worse-up",
                          testid: `text-purger-digest-near-cap-delta-${key}`,
                        })}
                      </dd>
                    </dl>
                  </div>
                ))}
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {/*
        Task #508 — collapsible "Past purger alerts" panel. The state
        row only tracks the *current* failure streak; this panel
        surfaces the full audit history (alert dispatches + recoveries)
        for the last ~30 days so on-call can spot recurring patterns
        ("the purger failed every Tuesday morning for three weeks")
        without scraping inbox archives. Pruning is server-side
        (PURGER_ALERT_HISTORY_RETENTION_DAYS, default 30d).
      */}
      {isOrgAdmin ? <PurgerAlertHistoryPanel /> : null}

      <Card data-testid="card-webhook-retention">
        <CardHeader>
          {/*
            Task #606: the API-replica uptime badge is mounted globally
            by the admin chrome (see Layout.tsx, Task #493) so every
            admin screen — not just this one — surfaces "did the
            replica just restart?". Task #543 had also wired it into
            this card header, which meant admins saw the same pill
            twice in one viewport on the Webhooks page. Drop the
            card-level copy and rely on the chrome badge.
          */}
          <div className="space-y-1.5 min-w-0">
            <CardTitle className="flex items-center gap-2">
              <Database className="h-5 w-5" /> Delivery body retention
            </CardTitle>
            <CardDescription>
              Response bodies and headers on delivery rows older than the
              retention window are automatically nulled out to reclaim
              storage. Row metadata (status, timestamps, errors) is kept
              for audit. Tune via the <code>WEBHOOK_DELIVERY_BODY_RETENTION_DAYS</code> env var.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {retentionQuery.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading retention stats...</p>
          ) : retentionQuery.isError ? (
            <p className="text-sm text-destructive" data-testid="text-retention-error">
              Failed to load retention stats.
            </p>
          ) : retentionQuery.data ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">Retention window</div>
                  <div className="text-2xl font-semibold tabular-nums" data-testid="text-retention-days">
                    {retentionQuery.data.retentionDays}d
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">Bodies purged</div>
                  <div className="text-2xl font-semibold tabular-nums" data-testid="text-retention-purged">
                    {retentionQuery.data.purgedCount.toLocaleString()}
                    <span className="text-sm font-normal text-muted-foreground">
                      {" / "}{retentionQuery.data.totalDeliveries.toLocaleString()}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground">rows with bodies cleared</div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">Last purge</div>
                  {retentionQuery.data.lastPurgeAt ? (
                    <>
                      <div
                        className="text-sm font-medium"
                        data-testid="text-retention-last-purge-relative"
                        title={new Date(retentionQuery.data.lastPurgeAt).toLocaleString()}
                      >
                        {lastPurgeRelative ?? "just now"}
                      </div>
                      <div
                        className="text-xs text-muted-foreground"
                        data-testid="text-retention-last-purge"
                      >
                        {new Date(retentionQuery.data.lastPurgeAt).toLocaleString()}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="text-sm font-medium" data-testid="text-retention-last-purge">
                        Not yet run since startup
                      </div>
                      {/* Task #490: tell admins exactly when the
                          stall banner will start firing if no tick
                          has landed by then. Computed from the
                          server-reported uptime + the effective
                          no-tick threshold (Task #426 5-min floor),
                          so for short test intervals the hint reads
                          ~5 minutes after process start, and for
                          the default 24h interval it's a far-future
                          ~48h timestamp (still informative). The
                          hint is only rendered while the banner is
                          suppressed — once it fires the banner
                          itself takes over, and once a tick lands
                          the hint disappears with the placeholder. */}
                      {purgeNoTickFireAtLocal ? (
                        <div
                          className="text-xs text-muted-foreground"
                          data-testid="text-retention-no-tick-fire-hint"
                        >
                          We'll flag this as stalled if no tick lands by{" "}
                          {purgeNoTickFireAtLocal}.
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">Cleared on last tick</div>
                  <div className="text-2xl font-semibold tabular-nums" data-testid="text-retention-last-cleared">
                    {retentionQuery.data.lastPurgeCleared.toLocaleString()}
                  </div>
                  <div
                    className="text-xs text-muted-foreground tabular-nums"
                    data-testid="text-retention-last-bytes"
                  >
                    ~{formatBytes(retentionQuery.data.lastPurgeBytesCleared)} freed (server-wide)
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 border-t pt-4">
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">
                    Storage held by un-purged bodies
                  </div>
                  <div
                    className={
                      "text-2xl font-semibold tabular-nums " +
                      (retentionQuery.data.bytesHeldWarnThreshold > 0 &&
                       retentionQuery.data.bytesHeld > retentionQuery.data.bytesHeldWarnThreshold
                        ? "text-amber-700 dark:text-amber-300"
                        : "")
                    }
                    data-testid="text-retention-bytes-held"
                  >
                    ~{formatBytes(retentionQuery.data.bytesHeld)}
                    {retentionQuery.data.bytesHeldWarnThreshold > 0 &&
                     retentionQuery.data.bytesHeld > retentionQuery.data.bytesHeldWarnThreshold ? (
                      <span
                        className="ml-2 inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                        data-testid="badge-retention-bytes-over-threshold"
                      >
                        <AlertTriangle className="h-3 w-3" /> over threshold
                      </span>
                    ) : null}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    response_body + response_headers, this org
                    {retentionQuery.data.bytesHeldWarnThreshold > 0 ? (
                      <>
                        {" "}· warn at ~
                        {formatBytes(retentionQuery.data.bytesHeldWarnThreshold)}
                      </>
                    ) : null}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">
                    Storage reclaimed since restart (server-wide)
                  </div>
                  <div
                    className="text-2xl font-semibold tabular-nums"
                    data-testid="text-retention-bytes-reclaimed"
                  >
                    ~{formatBytes(retentionQuery.data.cumulativeBytesReclaimed)}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    cumulative across this server's purge ticks; not org-scoped
                  </div>
                </div>
              </div>
              {/*
                Task #270 — admin-editable bytes-held warning
                threshold. Sits inside the retention card so the
                input is visible right next to the stat it governs
                ("Storage held by un-purged bodies"). Save invalidates
                the retention-stats query so the badge / banner
                re-evaluates immediately without waiting for the next
                30s polling refetch. Org/super admins only — same gate
                as the per-tick batch cap editor lower in the card.
              */}
              {isOrgAdmin
                ? (() => {
                    const setting = bytesWarnSettingQuery.data;
                    const min = setting?.min ?? 1024;
                    const max = setting?.max ?? 1_000_000_000_000_000;
                    // Fallback chain shown in the placeholder + helper
                    // text. Env value of 0 means "feature disabled" —
                    // surface that explicitly so an admin clearing
                    // the override knows the warning will go silent.
                    const envValue = setting?.envValue ?? 0;
                    const unitMul = bytesWarnUnit === "B"
                      ? 1
                      : bytesWarnUnit === "KB"
                        ? 1024
                        : bytesWarnUnit === "MB"
                          ? 1024 * 1024
                          : 1024 * 1024 * 1024;
                    const trimmed = bytesWarnInput.trim();
                    // Empty input means "clear override"; otherwise
                    // we parse, multiply by the selected unit, and
                    // validate against the [min, max] bounds. Floats
                    // are rejected at the unit level (e.g. "0.5 KB"
                    // → 512, accepted) only after multiplication so
                    // the displayed unit doesn't constrain the
                    // achievable byte values. Decimal results that
                    // aren't integers fail the integer check below.
                    let parsedBytes: number | null = null;
                    let parsedValid = true;
                    if (trimmed === "") {
                      parsedBytes = null;
                    } else {
                      const n = Number(trimmed);
                      if (!Number.isFinite(n) || n <= 0) {
                        parsedValid = false;
                      } else {
                        const bytes = n * unitMul;
                        if (
                          !Number.isInteger(bytes)
                          || bytes < min
                          || bytes > max
                        ) {
                          parsedValid = false;
                        } else {
                          parsedBytes = bytes;
                        }
                      }
                    }
                    const currentOverride = setting?.override ?? null;
                    const hasChange = parsedBytes !== currentOverride;
                    const canReset = currentOverride !== null
                      && !bytesWarnSettingMut.isPending;
                    const canSave = parsedValid
                      && hasChange
                      && !bytesWarnSettingMut.isPending;
                    return (
                      <div
                        className="mt-4 rounded-md border bg-muted/20 p-3 space-y-2"
                        data-testid="block-bytes-warn-editor"
                      >
                        <div className="flex items-baseline justify-between gap-2 flex-wrap">
                          <div className="text-sm font-medium">
                            Bytes-held warning threshold
                          </div>
                          <div
                            className="text-xs text-muted-foreground"
                            data-testid="text-bytes-warn-effective"
                          >
                            {setting?.effective && setting.effective > 0 ? (
                              <>
                                Warning fires at{" "}
                                <strong className="text-foreground">
                                  ~{formatBytes(setting.effective)}
                                </strong>
                                {setting?.override == null
                                  ? " (env fallback)"
                                  : " (admin override)"}
                              </>
                            ) : (
                              <>
                                Warning is{" "}
                                <strong className="text-foreground">disabled</strong>
                                {" "}— set an override to enable it.
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <Label
                            htmlFor="input-bytes-warn-override"
                            className="text-xs text-muted-foreground"
                          >
                            Override
                          </Label>
                          <Input
                            id="input-bytes-warn-override"
                            type="number"
                            inputMode="decimal"
                            min={0}
                            step="any"
                            placeholder={
                              envValue > 0
                                ? `fallback ~${formatBytes(envValue)}`
                                : "disabled when cleared"
                            }
                            className="h-8 w-32"
                            value={bytesWarnInput}
                            disabled={
                              !setting || bytesWarnSettingMut.isPending
                            }
                            onChange={(e) => {
                              setBytesWarnInput(e.target.value);
                              setBytesWarnInputDirty(true);
                            }}
                            data-testid="input-bytes-warn-override"
                          />
                          <Select
                            value={bytesWarnUnit}
                            onValueChange={(v) => {
                              setBytesWarnUnit(v as "B" | "KB" | "MB" | "GB");
                              setBytesWarnInputDirty(true);
                            }}
                            disabled={
                              !setting || bytesWarnSettingMut.isPending
                            }
                          >
                            <SelectTrigger
                              className="h-8 w-20"
                              data-testid="select-bytes-warn-unit"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="B">B</SelectItem>
                              <SelectItem value="KB">KB</SelectItem>
                              <SelectItem value="MB">MB</SelectItem>
                              <SelectItem value="GB">GB</SelectItem>
                            </SelectContent>
                          </Select>
                          <Button
                            type="button"
                            size="sm"
                            onClick={() =>
                              bytesWarnSettingMut.mutate({ override: parsedBytes })
                            }
                            disabled={!canSave}
                            data-testid="button-bytes-warn-save"
                          >
                            Save
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setBytesWarnInput("");
                              setBytesWarnInputDirty(false);
                              bytesWarnSettingMut.mutate({ override: null });
                            }}
                            disabled={!canReset}
                            data-testid="button-bytes-warn-reset"
                          >
                            Reset to default
                          </Button>
                          <span className="text-xs text-muted-foreground">
                            {formatBytes(min)}–{formatBytes(max)}
                          </span>
                        </div>
                        {!parsedValid ? (
                          <p
                            className="text-xs text-destructive"
                            data-testid="text-bytes-warn-error"
                          >
                            Value must resolve to a whole number of bytes between{" "}
                            {formatBytes(min)} and {formatBytes(max)}.
                          </p>
                        ) : null}
                      </div>
                    );
                  })()
                : null}
            </div>
          ) : null}
          {retentionQuery.data &&
           retentionQuery.data.bytesHeldWarnThreshold > 0 &&
           retentionQuery.data.bytesHeld > retentionQuery.data.bytesHeldWarnThreshold ? (
            <div
              className="mt-4 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
              data-testid="text-retention-bytes-warning"
              role="status"
            >
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>
                Un-purged delivery bodies are holding{" "}
                <strong>~{formatBytes(retentionQuery.data.bytesHeld)}</strong>,
                which is over the configured warning threshold of{" "}
                <strong>~{formatBytes(retentionQuery.data.bytesHeldWarnThreshold)}</strong>.
                Consider lowering{" "}
                <code>WEBHOOK_DELIVERY_BODY_RETENTION_DAYS</code>{" "}
                (currently <strong>{retentionQuery.data.retentionDays}d</strong>)
                so the next purge tick reclaims more storage.
              </span>
            </div>
          ) : null}
          {/* Task #271 — top noisiest subscriptions panel. Only
              rendered when the bytesHeld warning is active so the
              card stays out of the way otherwise. Lets admins target
              the offending integration directly instead of forcing a
              global retention-window squeeze. */}
          {bytesHeldOverThreshold ? (
            <div
              className="mt-3 rounded-md border border-amber-200 bg-white p-3 dark:border-amber-800 dark:bg-amber-950/40"
              data-testid="block-retention-top-bytes-held"
            >
              <div className="flex items-center gap-2 text-sm font-medium">
                <Database className="h-4 w-4" /> Noisiest subscriptions
              </div>
              <p className="text-xs text-muted-foreground mt-1">
                Top subscriptions by un-purged response body + header
                bytes in this org. Investigate or disable the
                offending integration before lowering the global
                retention window.
              </p>
              {topBytesHeldQuery.isLoading ? (
                <p
                  className="mt-2 text-xs text-muted-foreground"
                  data-testid="text-retention-top-bytes-loading"
                >
                  Loading noisiest subscriptions...
                </p>
              ) : topBytesHeldQuery.isError ? (
                <p
                  className="mt-2 text-xs text-destructive"
                  data-testid="text-retention-top-bytes-error"
                >
                  Failed to load noisiest subscriptions.
                </p>
              ) : topBytesHeldQuery.data && topBytesHeldQuery.data.rows.length > 0 ? (
                <ol
                  className="mt-2 space-y-1.5 text-sm"
                  data-testid="list-retention-top-bytes-held"
                >
                  {topBytesHeldQuery.data.rows.map((r) => (
                    <li
                      key={r.id}
                      className="flex items-stretch gap-1 border-b border-amber-100 last:border-b-0 dark:border-amber-900"
                      data-testid={`row-retention-top-bytes-held-${r.id}`}
                    >
                      <Link
                        href={`/admin/webhooks/${r.id}`}
                        className="group -mx-1 flex flex-1 items-baseline justify-between gap-3 rounded px-1 pb-1.5 hover:bg-amber-100/60 focus-visible:bg-amber-100/60 focus-visible:outline-none dark:hover:bg-amber-900/40 dark:focus-visible:bg-amber-900/40"
                        data-testid={`link-retention-top-bytes-row-${r.id}`}
                        title={`Open subscription · ${r.url}`}
                      >
                        <div className="min-w-0 flex-1">
                          <div
                            className="block truncate font-mono text-xs text-primary underline-offset-2 group-hover:underline"
                            data-testid={`text-retention-top-bytes-url-${r.id}`}
                          >
                            {r.url}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                            <div data-testid={`badge-retention-top-bytes-branch-${r.id}`}>
                              <BranchCell branchId={r.branchId} branches={branches} />
                            </div>
                            <span>
                              {r.deliveryRows.toLocaleString()} delivery
                              {r.deliveryRows === 1 ? "" : "s"}
                              {r.lastDeliveryAt ? (
                                <>
                                  {" "}· last delivery{" "}
                                  <span
                                    data-testid={`text-retention-top-bytes-last-${r.id}`}
                                    title={new Date(r.lastDeliveryAt).toLocaleString()}
                                  >
                                    {new Date(r.lastDeliveryAt).toLocaleString()}
                                  </span>
                                </>
                              ) : null}
                            </span>
                          </div>
                        </div>
                        <div
                          className="shrink-0 text-sm font-semibold tabular-nums text-amber-900 dark:text-amber-200"
                          data-testid={`text-retention-top-bytes-amount-${r.id}`}
                        >
                          ~{formatBytes(r.bytesHeld)}
                        </div>
                      </Link>
                      <a
                        href={`/admin/webhooks/${r.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 self-center rounded p-0.5 text-muted-foreground hover:text-primary focus-visible:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                        data-testid={`link-retention-top-bytes-url-newtab-${r.id}`}
                        title="Open in new tab (keeps retention card visible)"
                        aria-label={`Open ${r.url} in a new tab`}
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    </li>
                  ))}
                </ol>
              ) : (
                <p
                  className="mt-2 text-xs text-muted-foreground"
                  data-testid="text-retention-top-bytes-empty"
                >
                  No subscriptions are currently holding any un-purged
                  response bytes.
                </p>
              )}
            </div>
          ) : null}
          {purgeStaleness ? (
            <div
              className={
                purgeStaleness.severity === "error"
                  ? "mt-4 flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-200"
                  : "mt-4 flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
              }
              data-testid="text-retention-stale-warning"
              data-severity={purgeStaleness.severity}
              role={purgeStaleness.severity === "error" ? "alert" : "status"}
            >
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{purgeStaleness.message}</span>
            </div>
          ) : null}
          {/* Task #500: snooze/mute control for the out-of-band purger
              failure alerts. Surfaces channel wiring + a one-click
              mute so the on-call admin can quiet pages while
              investigating without losing the in-app + digest
              signals. */}
          {isOrgAdmin && deliveryBodyAlertState ? (
            <div className="mt-3">
              <PurgerAlertSnoozeControl
                state={deliveryBodyAlertState}
                onSnooze={(hours) =>
                  snoozePurgerAlertMutation.mutate({ purgerKey: "delivery_body", hours })
                }
                onUnsnooze={() =>
                  unsnoozePurgerAlertMutation.mutate({ purgerKey: "delivery_body" })
                }
                isMutating={
                  snoozePurgerAlertMutation.isPending ||
                  unsnoozePurgerAlertMutation.isPending
                }
              />
            </div>
          ) : null}
          {/* Per-org alert destinations editor. */}
          {isOrgAdmin ? (
            <div
              className="mt-4 border rounded-md p-3 bg-muted/20"
              data-testid="purger-alert-destinations-card"
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <div>
                  <div className="font-medium text-sm">Alert destinations</div>
                  <div className="text-xs text-muted-foreground">
                    Where this org's purger failure alerts get sent.
                    Filling in a channel overrides the platform default
                    for that channel; leave blank to keep the default.
                    Webhook URLs must use https:// and resolve to a
                    public address.
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => savePurgerAlertDestinationsMutation.mutate()}
                  disabled={
                    !destDirty || savePurgerAlertDestinationsMutation.isPending
                  }
                  data-testid="button-save-purger-alert-destinations"
                >
                  Save
                </Button>
              </div>
              <div className="grid gap-3">
                <div>
                  <Label className="text-xs">
                    Email recipients (comma- or newline-separated)
                  </Label>
                  <Textarea
                    value={destEmailsText}
                    onChange={(e) => {
                      setDestEmailsText(e.target.value);
                      setDestDirty(true);
                    }}
                    placeholder="oncall@example.com, sre@example.com"
                    rows={2}
                    data-testid="input-purger-alert-emails"
                  />
                  <div className="flex justify-end mt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => testSendPurgerAlertMutation.mutate("email")}
                      disabled={testSendPurgerAlertMutation.isPending || destDirty}
                      data-testid="button-test-purger-alert-email"
                    >
                      Send test email
                    </Button>
                  </div>
                </div>
                <div>
                  <Label className="text-xs">Slack incoming-webhook URL</Label>
                  <Input
                    type="url"
                    value={destSlackUrl}
                    onChange={(e) => {
                      setDestSlackUrl(e.target.value);
                      setDestDirty(true);
                    }}
                    placeholder="https://hooks.slack.com/services/..."
                    data-testid="input-purger-alert-slack"
                  />
                  <div className="flex justify-end mt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => testSendPurgerAlertMutation.mutate("slack")}
                      disabled={testSendPurgerAlertMutation.isPending || destDirty}
                      data-testid="button-test-purger-alert-slack"
                    >
                      Send test to Slack
                    </Button>
                  </div>
                </div>
                <div>
                  <Label className="text-xs">Generic webhook URL (JSON POST)</Label>
                  <Input
                    type="url"
                    value={destWebhookUrl}
                    onChange={(e) => {
                      setDestWebhookUrl(e.target.value);
                      setDestDirty(true);
                    }}
                    placeholder="https://example.com/oncall/hook"
                    data-testid="input-purger-alert-webhook"
                  />
                  <div className="flex justify-end mt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => testSendPurgerAlertMutation.mutate("webhook")}
                      disabled={testSendPurgerAlertMutation.isPending || destDirty}
                      data-testid="button-test-purger-alert-webhook"
                    >
                      Send test to webhook
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}
          {retentionQuery.data && retentionQuery.data.recentTicks.length > 0 ? (
            <PurgeTickHistory
              ticks={retentionQuery.data.recentTicks}
              stalls24h={retentionQuery.data.stalls24h}
              // Task #264: gate the diagnostics-dialog trigger on
              // org/super-admin to match the server-side role gate on
              // /webhooks/purge-history. Branch admins still see the
              // sparkline (it reads from a wider-permission endpoint),
              // they just don't see the trigger that would otherwise
              // open an unloadable dialog.
              diagnosticsEnabled={isOrgAdmin}
            />
          ) : null}
          <div
            className="mt-4 pt-4 border-t border-border space-y-3"
            data-testid="text-shared-view-events-retention"
          >
            <div className="flex items-center gap-2 text-sm font-medium">
              <Bell className="h-4 w-4" /> Shared-view change notifications
            </div>
            <p className="text-xs text-muted-foreground">
              Shared-view change events (the toasts that appear when
              another admin edits or deletes a shared saved-view chip)
              are pruned on a separate cycle from delivery bodies, so
              older changes intentionally won't replay. Tune via the{" "}
              <code>WEBHOOK_SHARED_VIEW_EVENTS_RETENTION_DAYS</code>{" "}
              and{" "}
              <code>WEBHOOK_SHARED_VIEW_EVENTS_PURGE_INTERVAL_MS</code>{" "}
              env vars.
            </p>
            {sharedViewEventsRetentionQuery.isLoading ? (
              <p className="text-xs text-muted-foreground">
                Loading shared-view events retention stats...
              </p>
            ) : sharedViewEventsRetentionQuery.isError ? (
              <p
                className="text-xs text-destructive"
                data-testid="text-shared-view-events-retention-error"
              >
                Failed to load shared-view events retention stats.
              </p>
            ) : sharedViewEventsRetentionQuery.data ? (
              <>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wide">
                      Retention window
                    </div>
                    <div
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-shared-view-events-retention-days"
                    >
                      {sharedViewEventsRetentionQuery.data.retentionDays}d
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wide">
                      Events held
                    </div>
                    <div
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-shared-view-events-total"
                    >
                      {sharedViewEventsRetentionQuery.data.totalEvents.toLocaleString()}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      rows in this org
                      {sharedViewEventsRetentionQuery.data.oldestEventAt ? (
                        <>
                          {" "}· oldest{" "}
                          {new Date(
                            sharedViewEventsRetentionQuery.data.oldestEventAt,
                          ).toLocaleString()}
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wide">
                      Last prune
                    </div>
                    {sharedViewEventsRetentionQuery.data.lastPurgeAt ? (
                      <>
                        <div
                          className="text-sm font-medium"
                          data-testid="text-shared-view-events-last-purge-relative"
                          title={new Date(
                            sharedViewEventsRetentionQuery.data.lastPurgeAt,
                          ).toLocaleString()}
                        >
                          {sharedViewEventsLastPurgeRelative ?? "just now"}
                        </div>
                        <div
                          className="text-xs text-muted-foreground"
                          data-testid="text-shared-view-events-last-purge"
                        >
                          {new Date(
                            sharedViewEventsRetentionQuery.data.lastPurgeAt,
                          ).toLocaleString()}
                        </div>
                      </>
                    ) : (
                      <>
                        <div
                          className="text-sm font-medium"
                          data-testid="text-shared-view-events-last-purge"
                        >
                          Not yet run since startup
                        </div>
                        {/* Task #490: mirror the delivery-body
                            card's hint — when the prune has never
                            run yet on this replica AND its stall
                            banner is suppressed, surface the
                            wall-clock time at which the banner
                            will start firing. Same arithmetic as
                            the no-tick gate above so the two
                            surfaces stay in lock-step. */}
                        {sharedViewEventsNoTickFireAtLocal ? (
                          <div
                            className="text-xs text-muted-foreground"
                            data-testid="text-shared-view-events-no-tick-fire-hint"
                          >
                            We'll flag this as stalled if no tick lands by{" "}
                            {sharedViewEventsNoTickFireAtLocal}.
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wide">
                      Cleared on last tick
                    </div>
                    <div
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-shared-view-events-last-cleared"
                    >
                      {sharedViewEventsRetentionQuery.data.lastPurgeCleared.toLocaleString()}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      rows removed (server-wide)
                    </div>
                  </div>
                </div>
                {sharedViewEventsStaleness ? (
                  <div
                    className={
                      sharedViewEventsStaleness.severity === "error"
                        ? "flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-200"
                        : "flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                    }
                    data-testid="text-shared-view-events-stale-warning"
                    data-severity={sharedViewEventsStaleness.severity}
                    role={sharedViewEventsStaleness.severity === "error" ? "alert" : "status"}
                  >
                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                    <span>{sharedViewEventsStaleness.message}</span>
                  </div>
                ) : null}
                {/* Task #500: snooze/mute control for the shared-view
                    events purger out-of-band alert. Mirrors the
                    delivery-body sub-card above so the two retention
                    cards present the same on-call surface. */}
                {isOrgAdmin && sharedViewEventsAlertState ? (
                  <PurgerAlertSnoozeControl
                    state={sharedViewEventsAlertState}
                    onSnooze={(hours) =>
                      snoozePurgerAlertMutation.mutate({ purgerKey: "shared_view_events", hours })
                    }
                    onUnsnooze={() =>
                      unsnoozePurgerAlertMutation.mutate({ purgerKey: "shared_view_events" })
                    }
                    isMutating={
                      snoozePurgerAlertMutation.isPending ||
                      unsnoozePurgerAlertMutation.isPending
                    }
                  />
                ) : null}
                {/*
                  Task #365 — multi-tick trend chart for the shared-view
                  events purger. Mirrors the delivery-body "Purger trend"
                  card below so admins can spot a slowly-growing backlog
                  or repeated stalls instead of relying on the single
                  "last tick" snapshot above. Org/super admins only —
                  branch admins don't get the chart (matches the route
                  role gate). The shared-view DELETE has no per-tick
                  batch cap so the near-cap badge never fires; the gate
                  is kept for shape parity with the delivery-body chart.
                */}
                {isOrgAdmin ? (
                  <div
                    className="space-y-3 pt-2"
                    data-testid="block-shared-view-events-purge-history"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        <LineChartIcon className="h-3.5 w-3.5" /> Recent prune ticks
                      </div>
                      <div className="flex items-center gap-2">
                        {/* Task #874 — full-history diagnostics dialog
                            mirroring the one Task #264 added to the
                            delivery-body sub-card. The chart above is
                            intentionally lossy (no exact timestamps,
                            no error message); admins debugging a
                            recurring stall on the shared-view prune
                            need a fuller view they can scroll, filter
                            to failed-only, and page through the 200-
                            row rolling cap. */}
                        <SharedViewEventsPurgeDiagnostics />
                        {/* Task #504 — server-side export with an admin-
                            picked date range so quarterly capacity-planning
                            reviews aren't capped by the rolling 60-tick
                            chart window. The button is enabled even when
                            the chart hasn't loaded yet because the export
                            hits its own endpoint, not the React Query
                            state. */}
                        <PurgeHistoryCsvExportButton
                          endpoint="shared-view-events/purge-history.csv"
                          filenamePrefix="shared-view-events-purge-history"
                          testIdPrefix="shared-view-events-purge-history"
                        />
                      </div>
                    </div>
                    {sharedViewEventsPurgeHistoryQuery.isLoading ? (
                      <p
                        className="text-sm text-muted-foreground"
                        data-testid="text-shared-view-events-purge-history-loading"
                      >
                        Loading prune history...
                      </p>
                    ) : sharedViewEventsPurgeHistoryQuery.isError ? (
                      <p
                        className="text-sm text-destructive"
                        data-testid="text-shared-view-events-purge-history-error"
                      >
                        Failed to load shared-view events prune history.
                      </p>
                    ) : sharedViewEventsPurgeChartData.length === 0 ? (
                      <p
                        className="text-sm text-muted-foreground"
                        data-testid="text-shared-view-events-purge-history-empty"
                      >
                        No prune ticks have run yet — the chart will populate once the background prune runs at least once.
                      </p>
                    ) : (
                      <>
                        {sharedViewEventsPurgeAtCapCount > 0 ? (
                          <div
                            className="text-xs rounded-md border border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200 px-3 py-2 flex items-start gap-2"
                            data-testid="alert-shared-view-events-purge-near-cap"
                          >
                            <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                            <span>
                              <strong>{sharedViewEventsPurgeAtCapCount}</strong> of the last{" "}
                              {sharedViewEventsPurgeChartData.length} ticks cleared at or near the per-tick cap.
                            </span>
                          </div>
                        ) : null}
                        {/*
                          Task #428: failed-tick banner. Sits next to
                          the near-cap banner so a recurring stall is
                          visible even when an admin only glances at
                          the chart and doesn't notice the red bars.
                        */}
                        {sharedViewEventsPurgeErrorCount > 0 ? (
                          <div
                            className="text-xs rounded-md border border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-200 px-3 py-2 flex items-start gap-2"
                            data-testid="alert-shared-view-events-purge-errors"
                          >
                            <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                            <span>
                              <strong>{sharedViewEventsPurgeErrorCount}</strong> of the last{" "}
                              {sharedViewEventsPurgeChartData.length} ticks failed. Red bars below mark the failed runs; hover for the captured error.
                            </span>
                          </div>
                        ) : null}
                        <div
                          className="h-56 w-full"
                          data-testid="chart-shared-view-events-purge-history"
                        >
                          <ResponsiveContainer width="100%" height="100%">
                            <ComposedChart
                              data={sharedViewEventsPurgeChartData}
                              margin={{ top: 10, right: 16, left: 0, bottom: 0 }}
                            >
                              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                              <XAxis
                                dataKey="label"
                                tick={{ fontSize: 10 }}
                                interval="preserveStartEnd"
                                minTickGap={32}
                              />
                              <YAxis
                                yAxisId="left"
                                tick={{ fontSize: 10 }}
                                allowDecimals={false}
                                label={{
                                  value: "Cleared",
                                  angle: -90,
                                  position: "insideLeft",
                                  style: { fontSize: 10 },
                                }}
                              />
                              <YAxis
                                yAxisId="right"
                                orientation="right"
                                tick={{ fontSize: 10 }}
                                label={{
                                  value: "ms",
                                  angle: 90,
                                  position: "insideRight",
                                  style: { fontSize: 10 },
                                }}
                              />
                              <Tooltip
                                // Task #428: surface the captured error
                                // alongside the cleared/duration values
                                // when a tick failed. Recharts hands us
                                // the raw row through `payload[0].payload`
                                // — we render the error as a third line
                                // so admins can read it without diving
                                // into server logs.
                                formatter={(value: number, name: string) => {
                                  if (name === "Duration (ms)") return [`${value.toLocaleString()} ms`, name];
                                  return [value.toLocaleString(), name];
                                }}
                                content={({ active, payload, label }) => {
                                  if (!active || !payload || payload.length === 0) return null;
                                  const row = payload[0]?.payload as
                                    | (typeof sharedViewEventsPurgeChartData)[number]
                                    | undefined;
                                  if (!row) return null;
                                  return (
                                    <div className="rounded-md border bg-popover text-popover-foreground px-3 py-2 text-xs shadow-md">
                                      <div className="font-medium">{label}</div>
                                      <div>Rows cleared: {row.cleared.toLocaleString()}</div>
                                      <div>Duration: {row.durationMs.toLocaleString()} ms</div>
                                      {row.status === "error" ? (
                                        <div className="mt-1 text-red-600 dark:text-red-300">
                                          Failed{row.error ? `: ${row.error}` : ""}
                                        </div>
                                      ) : null}
                                    </div>
                                  );
                                }}
                              />
                              <Legend wrapperStyle={{ fontSize: 11 }} />
                              {sharedViewEventsPurgeHistoryQuery.data?.batchCap ? (
                                <ReferenceLine
                                  yAxisId="left"
                                  y={sharedViewEventsPurgeHistoryQuery.data.batchCap}
                                  stroke="#f59e0b"
                                  strokeDasharray="4 4"
                                  label={{
                                    value: `batch cap (${sharedViewEventsPurgeHistoryQuery.data.batchCap.toLocaleString()})`,
                                    fill: "#b45309",
                                    fontSize: 10,
                                    position: "insideTopRight",
                                  }}
                                />
                              ) : null}
                              <Bar
                                yAxisId="left"
                                dataKey="cleared"
                                name="Rows cleared"
                                fill="#3b82f6"
                              >
                                {sharedViewEventsPurgeChartData.map((entry, idx) => (
                                  <Cell
                                    key={idx}
                                    // Task #428: failed ticks render
                                    // as red so admins can spot them
                                    // at a glance instead of seeing a
                                    // silent gap. Failure precedes the
                                    // near-cap highlight: a tick that
                                    // both errored and would have hit
                                    // the cap is more useful surfaced
                                    // as a failure.
                                    fill={
                                      entry.status === "error"
                                        ? "#ef4444"
                                        : entry.nearCap
                                        ? "#f59e0b"
                                        : "#3b82f6"
                                    }
                                    data-testid={`bar-shared-view-events-purge-tick-${idx}`}
                                    data-status={entry.status}
                                  />
                                ))}
                              </Bar>
                              <Line
                                yAxisId="right"
                                type="monotone"
                                dataKey="durationMs"
                                name="Duration (ms)"
                                stroke="#10b981"
                                strokeWidth={2}
                                dot={false}
                              />
                            </ComposedChart>
                          </ResponsiveContainer>
                        </div>
                      </>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
          {/* Task #538 — filter-rescue events purger sub-card. The
              `webhook_filter_rescue_events` table is append-only and
              the top-combos panel only ever queries the last 30
              days, so a separate background purger trims rows older
              than the configured window (default 90d). Surfaces the
              last-tick timestamp + cleared count so admins can
              confirm the job is healthy. Mirrors the shared-view-
              events sub-card above; kept slim because the summary
              panel only needs the last-tick signal, not a full
              multi-tick chart. */}
          <div
            className="mt-4 pt-4 border-t border-border space-y-3"
            data-testid="text-filter-rescue-retention"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Filter className="h-4 w-4" /> Filter dead-end events
              </div>
              {/* Task #912 — full-history diagnostics dialog mirroring
                  the one Task #264 added to the delivery-body sub-card
                  and Task #874 mirrored onto the shared-view-events
                  sub-card. The filter-rescue purger has no per-tick
                  history table so the dialog only ever surfaces the
                  most recent tick, but the dialog's failed-only
                  filter, full timestamps, and error column are still
                  more useful than the last-tick stat boxes when an
                  admin is debugging a freshly-errored or stalled
                  prune. Org/super admins only — matches the route
                  role gate. */}
              {isOrgAdmin ? <FilterRescuePurgeDiagnostics /> : null}
            </div>
            <p className="text-xs text-muted-foreground">
              Filter dead-end rescue events (one row per banner show
              and per Show-all click) are pruned on a separate cycle
              from delivery bodies. The summary panel only ever
              queries the last 30 days, so older rows are removed to
              keep the table small. Tune via the{" "}
              <code>WEBHOOK_FILTER_RESCUE_RETENTION_DAYS</code>{" "}
              and{" "}
              <code>WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS</code>{" "}
              env vars. Set the interval env var to <code>0</code> to{" "}
              disarm the purger on a replica (useful when one replica
              owns the prune cadence and the others should stay
              quiet); the indicator below confirms the disarm is in
              effect.
            </p>
            {filterRescueRetentionQuery.isLoading ? (
              <p className="text-xs text-muted-foreground">
                Loading filter rescue retention stats...
              </p>
            ) : filterRescueRetentionQuery.isError ? (
              <p
                className="text-xs text-destructive"
                data-testid="text-filter-rescue-retention-error"
              >
                Failed to load filter rescue retention stats.
              </p>
            ) : filterRescueRetentionQuery.data ? (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">
                    Retention window
                  </div>
                  <div
                    className="text-2xl font-semibold tabular-nums"
                    data-testid="text-filter-rescue-retention-days"
                  >
                    {filterRescueRetentionQuery.data.retentionDays}d
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">
                    Events held
                  </div>
                  <div
                    className="text-2xl font-semibold tabular-nums"
                    data-testid="text-filter-rescue-total"
                  >
                    {filterRescueRetentionQuery.data.totalEvents.toLocaleString()}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    rows in this org
                    {filterRescueRetentionQuery.data.oldestEventAt ? (
                      <>
                        {" "}· oldest{" "}
                        {new Date(
                          filterRescueRetentionQuery.data.oldestEventAt,
                        ).toLocaleString()}
                      </>
                    ) : null}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">
                    Last prune
                  </div>
                  {filterRescueRetentionQuery.data.lastPurgeAt ? (
                    <>
                      <div
                        className="text-sm font-medium"
                        data-testid="text-filter-rescue-last-purge-relative"
                        title={new Date(
                          filterRescueRetentionQuery.data.lastPurgeAt,
                        ).toLocaleString()}
                      >
                        {filterRescueLastPurgeRelative ?? "just now"}
                      </div>
                      <div
                        className="text-xs text-muted-foreground"
                        data-testid="text-filter-rescue-last-purge"
                      >
                        {new Date(
                          filterRescueRetentionQuery.data.lastPurgeAt,
                        ).toLocaleString()}
                      </div>
                    </>
                  ) : (
                    <div
                      className="text-sm font-medium"
                      data-testid="text-filter-rescue-last-purge"
                    >
                      Not yet run since startup
                    </div>
                  )}
                </div>
                <div>
                  <div className="text-xs text-muted-foreground uppercase tracking-wide">
                    Cleared on last tick
                  </div>
                  <div
                    className="text-2xl font-semibold tabular-nums"
                    data-testid="text-filter-rescue-last-cleared"
                  >
                    {filterRescueRetentionQuery.data.lastPurgeCleared.toLocaleString()}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    rows removed (server-wide)
                  </div>
                </div>
              </div>
            ) : null}
            {/* Task #632: distinct "purger disarmed" indicator for
                WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0. */}
            {filterRescueRetentionQuery.data?.purgerDisarmed ? (
              <div
                className="flex items-start gap-2 rounded-md border border-slate-300 bg-slate-50 p-3 text-sm text-slate-800 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200"
                data-testid="text-filter-rescue-disarmed"
                role="status"
              >
                <Info className="h-4 w-4 mt-0.5 shrink-0" />
                <span>
                  Filter dead-end purge is disarmed on this replica
                  (<code>WEBHOOK_FILTER_RESCUE_PURGE_INTERVAL_MS=0</code>).
                  No prune ticks will run here; another replica must
                  own the cadence. Unset the env var or set it to a
                  positive number of milliseconds to re-arm.
                </span>
              </div>
            ) : null}
            {/* Task #604: stall/error banner for the filter-rescue
                purger. Surfaces both a "no recent successful tick"
                warning and a freshly-errored tick (with the captured
                error message) so admins notice silent failures
                without having to wait for the table to bloat.
                Mirrors the shared-view-events sub-card's banner. */}
            {filterRescueStaleness ? (
              <div
                className={
                  filterRescueStaleness.severity === "error"
                    ? "flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-200"
                    : "flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                }
                data-testid="text-filter-rescue-stale-warning"
                data-severity={filterRescueStaleness.severity}
                role={filterRescueStaleness.severity === "error" ? "alert" : "status"}
              >
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                <span>{filterRescueStaleness.message}</span>
              </div>
            ) : null}
            {/* Task #604: snooze/mute control for the filter-rescue
                purger out-of-band alert. Mirrors the two retention
                sub-cards above so all three present the same on-call
                surface. The in-app admin alert (bell + digest) still
                surfaces the active failure when snoozed — snoozing
                only mutes the page on email/Slack/webhook so on-call
                isn't paged while the operator investigates. */}
            {isOrgAdmin && filterRescueAlertState ? (
              <PurgerAlertSnoozeControl
                state={filterRescueAlertState}
                onSnooze={(hours) =>
                  snoozePurgerAlertMutation.mutate({ purgerKey: "filter_rescue", hours })
                }
                onUnsnooze={() =>
                  unsnoozePurgerAlertMutation.mutate({ purgerKey: "filter_rescue" })
                }
                isMutating={
                  snoozePurgerAlertMutation.isPending ||
                  unsnoozePurgerAlertMutation.isPending
                }
              />
            ) : null}
          </div>
          {/* Task #593 — default-view undo-staging sweeper sub-card.
              The 1-minute background sweep added in Task #539 trims
              expired rows from `webhook_default_view_undo_staging` so
              the table stays bounded. Without a "last ran" indicator
              there's no way for admins to notice if it silently dies
              on a deployment, so we surface the most recent tick +
              org-scoped staging-row count alongside the filter-rescue
              and shared-view-events cards. Kept slim (no multi-tick
              chart) because the state row alone is enough to satisfy
              "show admins when the sweeper last ran and warn on a
              stall". Mirrors the filter-rescue card's affordances so
              the three retention/sweep cards present consistently. */}
          <div
            className="mt-4 pt-4 border-t border-border space-y-3"
            data-testid="text-undo-sweep-retention"
          >
            <div className="flex items-center gap-2 text-sm font-medium">
              <RotateCcw className="h-4 w-4" /> Default-view undo staging
            </div>
            <p className="text-xs text-muted-foreground">
              When an admin clears a user's default-view history, the
              previous rows are parked in a staging table for a short
              undo window before they're removed for good. A
              background sweeper runs once a minute to delete rows
              whose undo window has expired so the staging table
              stays bounded. Tune via the{" "}
              <code>WEBHOOK_DEFAULT_VIEW_UNDO_SWEEP_INTERVAL_MS</code>{" "}
              env var.
            </p>
            {defaultViewUndoSweepStatsQuery.isLoading ? (
              <p className="text-xs text-muted-foreground">
                Loading undo-staging sweeper stats...
              </p>
            ) : defaultViewUndoSweepStatsQuery.isError ? (
              <p
                className="text-xs text-destructive"
                data-testid="text-undo-sweep-error"
              >
                Failed to load undo-staging sweeper stats.
              </p>
            ) : defaultViewUndoSweepStatsQuery.data ? (
              <>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wide">
                      Sweep cadence
                    </div>
                    <div
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-undo-sweep-interval"
                    >
                      {(() => {
                        const ms = defaultViewUndoSweepStatsQuery.data.sweepIntervalMs;
                        const ONE_HOUR_MS = 60 * 60_000;
                        if (ms >= ONE_HOUR_MS) {
                          const hrs = Math.round(ms / ONE_HOUR_MS);
                          return `${hrs}h`;
                        }
                        if (ms >= 60_000) {
                          const mins = Math.round(ms / 60_000);
                          return `${mins}m`;
                        }
                        const secs = Math.round(ms / 1000);
                        return `${secs}s`;
                      })()}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      between sweeps
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wide">
                      Staged rows
                    </div>
                    <div
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-undo-sweep-total"
                    >
                      {defaultViewUndoSweepStatsQuery.data.totalStagingRows.toLocaleString()}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      rows in this org
                      {defaultViewUndoSweepStatsQuery.data.oldestExpiresAt ? (
                        <>
                          {" "}· next expires{" "}
                          {new Date(
                            defaultViewUndoSweepStatsQuery.data.oldestExpiresAt,
                          ).toLocaleString()}
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wide">
                      Last sweep
                    </div>
                    {defaultViewUndoSweepStatsQuery.data.lastRanAt ? (
                      <>
                        <div
                          className="text-sm font-medium"
                          data-testid="text-undo-sweep-last-ran-relative"
                          title={new Date(
                            defaultViewUndoSweepStatsQuery.data.lastRanAt,
                          ).toLocaleString()}
                        >
                          {defaultViewUndoLastRanRelative ?? "just now"}
                          {defaultViewUndoSweepStatsQuery.data.lastSuccess === false ? (
                            <span
                              className="ml-2 text-xs font-normal text-red-700 dark:text-red-300"
                              data-testid="text-undo-sweep-last-status"
                            >
                              (failed)
                            </span>
                          ) : null}
                        </div>
                        <div
                          className="text-xs text-muted-foreground"
                          data-testid="text-undo-sweep-last-ran"
                        >
                          {new Date(
                            defaultViewUndoSweepStatsQuery.data.lastRanAt,
                          ).toLocaleString()}
                        </div>
                      </>
                    ) : (
                      <>
                        <div
                          className="text-sm font-medium"
                          data-testid="text-undo-sweep-last-ran"
                        >
                          Not yet run since startup
                        </div>
                        {defaultViewUndoNoTickFireAtLocal ? (
                          <div
                            className="text-xs text-muted-foreground"
                            data-testid="text-undo-sweep-no-tick-fire-hint"
                          >
                            We'll flag this as stalled if no tick lands by{" "}
                            {defaultViewUndoNoTickFireAtLocal}.
                          </div>
                        ) : null}
                      </>
                    )}
                  </div>
                  <div>
                    <div className="text-xs text-muted-foreground uppercase tracking-wide">
                      Cleared on last tick
                    </div>
                    <div
                      className="text-2xl font-semibold tabular-nums"
                      data-testid="text-undo-sweep-last-cleared"
                    >
                      {defaultViewUndoSweepStatsQuery.data.lastCleared.toLocaleString()}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      rows removed (server-wide)
                    </div>
                  </div>
                </div>
                {defaultViewUndoStaleness ? (
                  <div
                    className={
                      defaultViewUndoStaleness.severity === "error"
                        ? "flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-200"
                        : "flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                    }
                    data-testid="text-undo-sweep-stale-warning"
                    data-severity={defaultViewUndoStaleness.severity}
                    role={defaultViewUndoStaleness.severity === "error" ? "alert" : "status"}
                  >
                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                    <span>{defaultViewUndoStaleness.message}</span>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {isOrgAdmin ? (
        <Card data-testid="card-webhook-filter-rescue-top">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Filter className="h-5 w-5" /> Filter dead-ends (last 30 days)
            </CardTitle>
            <CardDescription>
              The "filter is hiding rows" rescue banner fires when a saved
              filter on Active subscriptions or Recent deliveries hides
              every row but matches would exist if the filter were
              cleared. The combos below are the most common ones admins
              in your org have hit. No URL substrings, event names, or
              branch names are stored — only categorical flags ({" "}
              <code>url</code> set / not, <code>status</code> bucket,
              etc.) so we can spot the foot-gun without leaking data.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {filterRescueTopQuery.isLoading ? (
              <p
                className="text-sm text-muted-foreground"
                data-testid="text-filter-rescue-top-loading"
              >
                Loading…
              </p>
            ) : filterRescueTopQuery.error ? (
              <p
                className="text-sm text-destructive"
                data-testid="text-filter-rescue-top-error"
              >
                Couldn't load the filter dead-end summary. Try refreshing.
              </p>
            ) : filterRescueTopQuery.data && filterRescueTopQuery.data.combos.length > 0 ? (
              <div className="space-y-3">
                <div
                  className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground"
                  data-testid="text-filter-rescue-top-totals"
                >
                  <span>
                    Window: last {filterRescueTopQuery.data.windowDays} days
                  </span>
                  <span>
                    Deliveries banner events:{" "}
                    {filterRescueTopQuery.data.totals.deliveries.toLocaleString()}
                  </span>
                  <span>
                    Subscriptions banner events:{" "}
                    {filterRescueTopQuery.data.totals.subscriptions.toLocaleString()}
                  </span>
                </div>
                <ol
                  className="space-y-2"
                  data-testid="list-filter-rescue-top"
                >
                  {filterRescueTopQuery.data.combos.map((combo, idx) => {
                    // Task #537 — render the categorical filter pieces
                    // as labelled chips ("Status: failed", "Branch:
                    // org-wide", …) instead of the raw JSON shape so
                    // an admin can pattern-match the foot-gun at a
                    // glance. PII guarantee from Task #484 still holds:
                    // the helper only ever inspects the categorical
                    // flags the server stored, never URL substrings,
                    // event names, or branch names. Combos whose
                    // active levers are all defaults (very rare —
                    // would mean the banner fired with no filter)
                    // fall back to a neutral label so the row never
                    // collapses to an empty space.
                    const chips = buildRescueShapeChips(
                      combo.surface,
                      combo.filterShape,
                    );
                    return (
                    <li
                      key={`${combo.surface}:${combo.filterSignature}`}
                      className="flex items-start justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2"
                      data-testid={`row-filter-rescue-top-${idx}`}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          <Badge variant="outline" data-testid={`badge-filter-rescue-surface-${idx}`}>
                            {combo.surface === "deliveries" ? "Deliveries" : "Subscriptions"}
                          </Badge>
                          {chips.length > 0 ? (
                            <div
                              className="flex flex-wrap items-center gap-1"
                              data-testid={`chips-filter-rescue-shape-${idx}`}
                            >
                              {chips.map((chip, ci) => (
                                <Badge
                                  key={chip.key}
                                  variant="secondary"
                                  className="font-normal"
                                  data-testid={`chip-filter-rescue-shape-${idx}-${ci}`}
                                >
                                  {chip.label}
                                </Badge>
                              ))}
                            </div>
                          ) : (
                            <span
                              className="text-xs text-muted-foreground"
                              data-testid={`text-filter-rescue-shape-empty-${idx}`}
                            >
                              No filter pieces recorded
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Last hit {new Date(combo.lastSeenAt).toLocaleString()}
                        </p>
                      </div>
                      <div className="text-right text-xs text-muted-foreground whitespace-nowrap">
                        <div
                          className="text-sm font-semibold text-foreground"
                          data-testid={`text-filter-rescue-total-${idx}`}
                        >
                          {combo.totalCount.toLocaleString()}
                        </div>
                        <div>
                          {combo.shownCount.toLocaleString()} shown ·{" "}
                          {combo.resetCount.toLocaleString()} reset
                        </div>
                      </div>
                    </li>
                    );
                  })}
                </ol>
              </div>
            ) : (
              <p
                className="text-sm text-muted-foreground"
                data-testid="text-filter-rescue-top-empty"
              >
                No filter dead-ends recorded in the last 30 days.
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/*
        Task #600 — recent send rows from the weekly filter dead-end
        digest scheduler (`webhook_filter_rescue_digest_log`). Sits
        directly under the live "Filter dead-ends (last 30 days)"
        card so an admin reading the panel can flick their eyes down
        to confirm the matching weekly email actually went out (or
        was intentionally suppressed). Org-admin only — matches the
        route role gate and the digest config surface above.
      */}
      {isOrgAdmin ? (
        <Card data-testid="card-webhook-filter-rescue-digest-log">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-5 w-5" /> Filter dead-end digest history
            </CardTitle>
            <CardDescription>
              Each weekly tick of the filter dead-end digest writes one
              row per org — successful sends and intentional skips
              ("no events", "no recipients", …) alike. Use this to
              confirm the most recent digest landed without grepping
              server logs.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {filterRescueDigestLogQuery.isLoading ? (
              <p
                className="text-sm text-muted-foreground"
                data-testid="text-filter-rescue-digest-log-loading"
              >
                Loading digest history…
              </p>
            ) : filterRescueDigestLogQuery.isError ? (
              <p
                className="text-sm text-destructive"
                data-testid="text-filter-rescue-digest-log-error"
              >
                Failed to load digest history.
              </p>
            ) : filterRescueDigestLogQuery.data &&
              filterRescueDigestLogQuery.data.entries.length > 0 ? (
              <div className="overflow-x-auto">
                <table
                  className="w-full text-sm"
                  data-testid="table-filter-rescue-digest-log"
                >
                  <thead>
                    <tr className="text-xs text-muted-foreground border-b">
                      <th className="text-left font-medium px-2 py-2">Org</th>
                      <th className="text-left font-medium px-2 py-2">Period</th>
                      <th className="text-left font-medium px-2 py-2">Status</th>
                      <th className="text-right font-medium px-2 py-2">Recipients</th>
                      <th className="text-right font-medium px-2 py-2">Sent at</th>
                      <th className="text-right font-medium px-2 py-2">Resend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filterRescueDigestLogQuery.data.entries.map((row, idx) => {
                      const sentVariant: "default" | "destructive" | "outline" =
                        row.status === "sent"
                          ? "default"
                          : row.status === "send_failed"
                            ? "destructive"
                            : "outline";
                      const canResend =
                        row.status === "send_failed" ||
                        row.status === "skipped_no_recipients";
                      const isResendingThisRow =
                        resendFilterRescueDigestMutation.isPending &&
                        resendConfirm?.orgId === row.orgId &&
                        resendConfirm?.periodId === row.periodId;
                      return (
                        <tr
                          key={`${row.orgId}:${row.periodId}`}
                          className="border-b last:border-b-0"
                          data-testid={`row-filter-rescue-digest-log-${idx}`}
                        >
                          <td
                            className="px-2 py-2"
                            data-testid={`text-filter-rescue-digest-log-org-${idx}`}
                          >
                            {row.orgName ? (
                              <>
                                <Link
                                  href={`/admin/webhooks?orgId=${row.orgId}`}
                                  className="font-medium text-primary hover:underline focus:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                                  aria-label={`Open Webhooks admin page for ${row.orgName}`}
                                  data-testid={`link-filter-rescue-digest-log-org-${idx}`}
                                >
                                  <span
                                    data-testid={`text-filter-rescue-digest-log-org-name-${idx}`}
                                  >
                                    {row.orgName}
                                  </span>
                                </Link>
                                <div
                                  className="text-xs text-muted-foreground tabular-nums"
                                  data-testid={`text-filter-rescue-digest-log-org-id-${idx}`}
                                >
                                  #{row.orgId}
                                </div>
                              </>
                            ) : (
                              <div
                                className="tabular-nums text-muted-foreground"
                                data-testid={`text-filter-rescue-digest-log-org-deleted-${idx}`}
                              >
                                #{row.orgId} (deleted)
                              </div>
                            )}
                          </td>
                          <td
                            className="px-2 py-2 font-mono text-xs"
                            data-testid={`text-filter-rescue-digest-log-period-${idx}`}
                          >
                            {row.periodId}
                          </td>
                          <td className="px-2 py-2">
                            <Badge
                              variant={sentVariant}
                              className="font-normal"
                              data-testid={`badge-filter-rescue-digest-log-status-${idx}`}
                            >
                              {row.status}
                            </Badge>
                          </td>
                          <td
                            className="px-2 py-2 text-right tabular-nums"
                            data-testid={`text-filter-rescue-digest-log-recipients-${idx}`}
                          >
                            {row.recipientCount.toLocaleString()}
                          </td>
                          <td
                            className="px-2 py-2 text-right text-xs text-muted-foreground whitespace-nowrap"
                            data-testid={`text-filter-rescue-digest-log-sent-at-${idx}`}
                          >
                            {new Date(row.sentAt).toLocaleString()}
                          </td>
                          <td
                            className="px-2 py-2 text-right whitespace-nowrap"
                            data-testid={`cell-filter-rescue-digest-log-resend-${idx}`}
                          >
                            {canResend ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={
                                  resendFilterRescueDigestMutation.isPending
                                }
                                onClick={() =>
                                  setResendConfirm({
                                    orgId: row.orgId,
                                    orgName: row.orgName,
                                    periodId: row.periodId,
                                    status: row.status,
                                  })
                                }
                                title={
                                  row.status === "send_failed"
                                    ? "Re-run the digest for this org now (the original send failed)."
                                    : "Re-run the digest for this org now (the original send was skipped because the recipient list was empty)."
                                }
                                data-testid={`button-filter-rescue-digest-log-resend-${idx}`}
                              >
                                <Send className="h-3 w-3 mr-1" />
                                {isResendingThisRow ? "Resending…" : "Resend"}
                              </Button>
                            ) : (
                              <span
                                className="text-xs text-muted-foreground"
                                data-testid={`text-filter-rescue-digest-log-resend-na-${idx}`}
                              >
                                —
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p
                className="text-sm text-muted-foreground"
                data-testid="text-filter-rescue-digest-log-empty"
              >
                No filter dead-end digests have been sent yet. The
                next scheduled tick will write a row here.
              </p>
            )}
          </CardContent>
          <AlertDialog
            open={resendConfirm !== null}
            onOpenChange={(open) => {
              if (resendFilterRescueDigestMutation.isPending) return;
              if (!open) setResendConfirm(null);
            }}
          >
            <AlertDialogContent
              data-testid="dialog-confirm-filter-rescue-digest-resend"
            >
              <AlertDialogHeader>
                <AlertDialogTitle>
                  Resend filter dead-end digest?
                </AlertDialogTitle>
                <AlertDialogDescription
                  data-testid="text-confirm-filter-rescue-digest-resend-description"
                >
                  {resendConfirm
                    ? `Re-runs the digest pipeline for ${resendConfirm.orgName ? `${resendConfirm.orgName} (org #${resendConfirm.orgId})` : `org #${resendConfirm.orgId} (deleted)`} (period ${resendConfirm.periodId}, original status "${resendConfirm.status}"). One email per current admin recipient will be sent if there are events in the last 7 days. A new row will be added to this history table.`
                    : ""}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel
                  disabled={resendFilterRescueDigestMutation.isPending}
                  data-testid="button-cancel-filter-rescue-digest-resend"
                >
                  Cancel
                </AlertDialogCancel>
                <AlertDialogAction
                  onClick={(e) => {
                    e.preventDefault();
                    if (!resendConfirm) return;
                    resendFilterRescueDigestMutation.mutate({
                      orgId: resendConfirm.orgId,
                      periodId: resendConfirm.periodId,
                    });
                  }}
                  disabled={resendFilterRescueDigestMutation.isPending}
                  data-testid="button-confirm-filter-rescue-digest-resend"
                >
                  {resendFilterRescueDigestMutation.isPending
                    ? "Resending…"
                    : "Yes, resend"}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </Card>
      ) : null}

      {isOrgAdmin ? (
        <Card data-testid="card-webhook-purge-history">
          <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
            <div className="space-y-1.5">
              <CardTitle className="flex items-center gap-2">
                <LineChartIcon className="h-5 w-5" /> Purger trend
              </CardTitle>
              <CardDescription>
                Recent purger ticks — bars show how many delivery rows
                each tick cleared, the line overlays how long the tick
                took. Bars highlighted in amber cleared at or near the
                configured per-tick batch cap
                {purgeHistoryQuery.data?.batchCap
                  ? <> (<code>{purgeHistoryQuery.data.batchCap.toLocaleString()}</code> rows)</>
                  : null}
                {" "}— a sustained run of those means the purger can't
                keep up; raise the cap with the editor below (it
                takes effect on the next tick, no redeploy required).
                The <code>WEBHOOK_DELIVERY_BODY_PURGE_BATCH</code> env
                var is still honoured as the fallback when no override
                is set.
              </CardDescription>
            </div>
            {/* Task #504 — server-side export with an admin-picked
                date range. Same UX as the shared-view-events sub-card
                above so admins see one consistent picker regardless
                of which trend chart they're looking at. */}
            <PurgeHistoryCsvExportButton
              endpoint="purge-history.csv"
              filenamePrefix="delivery-body-purge-history"
              testIdPrefix="purge-history"
            />
          </CardHeader>
          <CardContent>
            {/*
              Task #255 — inline editor for the per-tick batch cap.
              Sits above the chart so the resolved value, fallback
              chain, and "save / reset to default" controls are
              visible alongside the trend they affect. We render the
              editor whether or not the chart has data — admins should
              be able to tune the cap pre-emptively even before the
              first tick has run.
            */}
            {(() => {
              const setting = purgeBatchSettingQuery.data;
              const min = setting?.min ?? 100;
              const max = setting?.max ?? 50_000;
              const fallback = setting?.envValue ?? setting?.defaultValue ?? 5000;
              const parsed = purgeBatchInput.trim() === ""
                ? null
                : Number(purgeBatchInput.trim());
              const parsedValid = parsed === null
                || (Number.isFinite(parsed)
                    && Number.isInteger(parsed)
                    && parsed >= min
                    && parsed <= max);
              const currentOverride = setting?.override ?? null;
              const nextOverride = parsed === null ? null : parsed;
              const hasChange = nextOverride !== currentOverride;
              const canReset = currentOverride !== null
                && !purgeBatchSettingMut.isPending;
              const canSave = parsedValid
                && hasChange
                && !purgeBatchSettingMut.isPending;
              return (
                <div
                  className="mb-4 rounded-md border bg-muted/20 p-3 space-y-2"
                  data-testid="block-purge-batch-editor"
                >
                  <div className="flex items-baseline justify-between gap-2 flex-wrap">
                    <div className="text-sm font-medium">
                      Per-tick batch cap
                    </div>
                    <div
                      className="text-xs text-muted-foreground"
                      data-testid="text-purge-batch-effective"
                    >
                      Purger uses{" "}
                      <strong className="text-foreground">
                        {(setting?.effective ?? fallback).toLocaleString()}
                      </strong>{" "}
                      rows per tick
                      {setting?.override == null
                        ? " (fallback)"
                        : " (admin override)"}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Label
                      htmlFor="input-purge-batch-override"
                      className="text-xs text-muted-foreground"
                    >
                      Override
                    </Label>
                    <Input
                      id="input-purge-batch-override"
                      type="number"
                      inputMode="numeric"
                      min={min}
                      max={max}
                      step={100}
                      placeholder={`fallback ${fallback.toLocaleString()}`}
                      className="h-8 w-32"
                      value={purgeBatchInput}
                      disabled={
                        !setting || purgeBatchSettingMut.isPending
                      }
                      onChange={(e) => {
                        setPurgeBatchInput(e.target.value);
                        setPurgeBatchInputDirty(true);
                      }}
                      data-testid="input-purge-batch-override"
                    />
                    <Button
                      type="button"
                      size="sm"
                      onClick={() =>
                        purgeBatchSettingMut.mutate({ override: nextOverride })
                      }
                      disabled={!canSave}
                      data-testid="button-purge-batch-save"
                    >
                      Save
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setPurgeBatchInput("");
                        setPurgeBatchInputDirty(false);
                        purgeBatchSettingMut.mutate({ override: null });
                      }}
                      disabled={!canReset}
                      data-testid="button-purge-batch-reset"
                    >
                      Reset to default
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      {min.toLocaleString()}–{max.toLocaleString()}
                    </span>
                  </div>
                  {!parsedValid ? (
                    <p
                      className="text-xs text-destructive"
                      data-testid="text-purge-batch-error"
                    >
                      Value must be a whole number between{" "}
                      {min.toLocaleString()} and {max.toLocaleString()}.
                    </p>
                  ) : null}
                </div>
              );
            })()}
            {purgeHistoryQuery.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading purge history...</p>
            ) : purgeHistoryQuery.isError ? (
              <p className="text-sm text-destructive" data-testid="text-purge-history-error">
                Failed to load purge history.
              </p>
            ) : purgeChartData.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="text-purge-history-empty">
                No purger ticks have run yet — the chart will populate once the background purger runs at least once.
              </p>
            ) : (
              <div className="space-y-3">
                {purgeAtCapCount > 0 ? (
                  <div
                    className="text-xs rounded-md border border-amber-300 bg-amber-50 text-amber-900 px-3 py-2 flex items-start gap-2"
                    data-testid="alert-purge-near-cap"
                  >
                    <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    <span>
                      <strong>{purgeAtCapCount}</strong> of the last{" "}
                      {purgeChartData.length} ticks cleared at or near
                      the batch cap. If this is sustained, raise the
                      cap using the editor at the top of this card so
                      the purger can drain the backlog faster — or
                      bump the{" "}
                      <code>WEBHOOK_DELIVERY_BODY_PURGE_BATCH</code>{" "}
                      env fallback if you'd rather change the default.
                    </span>
                  </div>
                ) : null}
                {/*
                  Task #501: failed-tick banner. Mirrors the
                  shared-view-events purger card so a recurring stall
                  is visible even when an admin only glances at the
                  chart and doesn't notice the red bars.
                */}
                {purgeErrorCount > 0 ? (
                  <div
                    className="text-xs rounded-md border border-red-300 bg-red-50 text-red-900 dark:border-red-700 dark:bg-red-950 dark:text-red-200 px-3 py-2 flex items-start gap-2"
                    data-testid="alert-purge-errors"
                  >
                    <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                    <span>
                      <strong>{purgeErrorCount}</strong> of the last{" "}
                      {purgeChartData.length} ticks failed. Red bars below mark the failed runs; hover for the captured error.
                    </span>
                  </div>
                ) : null}
                <div className="h-64 w-full" data-testid="chart-purge-history">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                      data={purgeChartData}
                      margin={{ top: 10, right: 16, left: 0, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 10 }}
                        interval="preserveStartEnd"
                        minTickGap={32}
                      />
                      <YAxis
                        yAxisId="left"
                        tick={{ fontSize: 10 }}
                        allowDecimals={false}
                        label={{ value: "Cleared", angle: -90, position: "insideLeft", style: { fontSize: 10 } }}
                      />
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        tick={{ fontSize: 10 }}
                        label={{ value: "ms", angle: 90, position: "insideRight", style: { fontSize: 10 } }}
                      />
                      <Tooltip
                        // Task #501: surface the captured error
                        // alongside the cleared/duration values when
                        // a tick failed. Recharts hands us the raw
                        // row through `payload[0].payload` — render
                        // the error as a third line so admins can
                        // read it without diving into server logs.
                        // Mirrors the shared-view-events chart
                        // tooltip added in Task #428.
                        formatter={(value: number, name: string) => {
                          if (name === "Duration (ms)") return [`${value.toLocaleString()} ms`, name];
                          return [value.toLocaleString(), name];
                        }}
                        content={({ active, payload, label }) => {
                          if (!active || !payload || payload.length === 0) return null;
                          const row = payload[0]?.payload as
                            | (typeof purgeChartData)[number]
                            | undefined;
                          if (!row) return null;
                          return (
                            <div className="rounded-md border bg-popover text-popover-foreground px-3 py-2 text-xs shadow-md">
                              <div className="font-medium">{label}</div>
                              <div>Rows cleared: {row.cleared.toLocaleString()}</div>
                              <div>Duration: {row.durationMs.toLocaleString()} ms</div>
                              {row.status === "error" ? (
                                <div className="mt-1 text-red-600 dark:text-red-300">
                                  Failed{row.error ? `: ${row.error}` : ""}
                                </div>
                              ) : null}
                            </div>
                          );
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      {purgeHistoryQuery.data?.batchCap ? (
                        <ReferenceLine
                          yAxisId="left"
                          y={purgeHistoryQuery.data.batchCap}
                          stroke="#f59e0b"
                          strokeDasharray="4 4"
                          label={{
                            value: `batch cap (${purgeHistoryQuery.data.batchCap.toLocaleString()})`,
                            fill: "#b45309",
                            fontSize: 10,
                            position: "insideTopRight",
                          }}
                        />
                      ) : null}
                      <Bar yAxisId="left" dataKey="cleared" name="Rows cleared" fill="#3b82f6">
                        {purgeChartData.map((entry, idx) => (
                          <Cell
                            key={idx}
                            // Task #501: failed ticks render as red
                            // so admins can spot them at a glance
                            // instead of seeing a silent gap. Failure
                            // precedes the near-cap highlight: a tick
                            // that both errored and would have hit
                            // the cap is more useful surfaced as a
                            // failure.
                            fill={
                              entry.status === "error"
                                ? "#ef4444"
                                : entry.nearCap
                                ? "#f59e0b"
                                : "#3b82f6"
                            }
                            data-testid={`bar-purge-tick-${idx}`}
                            data-status={entry.status}
                          />
                        ))}
                      </Bar>
                      <Line
                        yAxisId="right"
                        type="monotone"
                        dataKey="durationMs"
                        name="Duration (ms)"
                        stroke="#10b981"
                        strokeWidth={2}
                        dot={false}
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Create subscription</CardTitle>
          <CardDescription>
            Enter the destination URL and a comma-separated list of event types
            (e.g. <code>patient.created, visit.updated</code>).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Destination URL</Label>
              <Input
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://example.com/hooks/hims"
                data-testid="input-webhook-url"
              />
            </div>
            <div className="space-y-2">
              <Label>Event types (comma separated)</Label>
              <Input
                value={eventsRaw}
                onChange={(e) => setEventsRaw(e.target.value)}
                placeholder="patient.created, visit.updated"
                data-testid="input-webhook-events"
              />
            </div>
          </div>

          <div className="space-y-2 max-w-sm">
            <Label>Scope</Label>
            {isOrgAdmin ? (
              <Select value={targetBranch === "" ? "__all__" : targetBranch} onValueChange={(v) => setTargetBranch(v === "__all__" ? "" : v)}>
                <SelectTrigger data-testid="select-webhook-branch">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__">All branches (org-wide)</SelectItem>
                  {(branchesQuery.data ?? []).map((b) => (
                    <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <div className="text-sm rounded-md border bg-muted/40 px-3 py-2 flex items-center gap-2" data-testid="text-webhook-branch-fixed">
                <GitBranch className="h-3.5 w-3.5" />
                {user?.branchName ?? (user?.branchId != null ? `Branch #${user.branchId}` : "Your branch")}
                <span className="text-xs text-muted-foreground ml-1">(branch admins can only manage their own branch)</span>
              </div>
            )}
          </div>

          <Button
            onClick={() => create.mutate()}
            disabled={create.isPending || !url.trim() || !eventsRaw.trim()}
            data-testid="button-create-webhook"
          >
            <Plus className="h-4 w-4 mr-1" />
            {create.isPending ? "Creating..." : "Create subscription"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Active subscriptions</CardTitle>
          <CardDescription>
            {subsQuery.isLoading
              ? "Loading..."
              : (minMb.trim() !== "" || minRows.trim() !== "" || subUrlQuery.trim() !== "")
              ? `${subsFilteredTotal} of ${subsTotal} subscription${subsTotal === 1 ? "" : "s"} match the filter.`
              : `${subsTotal} subscription${subsTotal === 1 ? "" : "s"}.`}
          </CardDescription>
          {adoptBannerVisible && (
            // Task #309: surfaced when an admin opens a teammate's
            // shared Default-view link (`?adoptDefault=1`). The
            // toolbar above is already hydrated from the link's
            // params via the URL-sync effect, so "adopt" just snaps
            // the current state into this admin's personal Default
            // view via the same mutation as the "Set as default"
            // button. Dismissing strips the param and hides the
            // banner without touching anything else.
            <div
              className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-md border border-primary/40 bg-primary/5 px-3 py-2 text-sm"
              role="region"
              aria-label="Shared default view banner"
              data-testid="banner-adopt-default-view"
            >
              <div className="flex items-start gap-2">
                <Share2 className="mt-0.5 h-4 w-4 text-primary" aria-hidden="true" />
                <div>
                  <div className="font-medium">A teammate shared their Default view with you.</div>
                  <div className="text-xs text-muted-foreground">
                    The toolbar below already shows their sort, thresholds, URL filter, and page size.
                    {defaultView ? " Adopting will replace your existing personal Default." : " Adopt it to make this your personal Default view."}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={adoptSharedDefaultView}
                  disabled={setDefaultViewMut.isPending}
                  data-testid="button-adopt-default-view"
                >
                  <Bookmark className="h-3.5 w-3.5 mr-1" />
                  {defaultView ? "Replace my Default" : "Set as my Default"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={dismissAdoptBanner}
                  data-testid="button-dismiss-adopt-default-view"
                >
                  <X className="h-3.5 w-3.5 mr-1" />
                  Just view it
                </Button>
              </div>
            </div>
          )}
          {(() => {
            // Task #318: count of shared chips the caller has soft-
            // hidden from their row. Computed once per render and
            // shared by both the wrapping condition (so the row still
            // shows an entry point even if every other chip is hidden)
            // and the "N hidden" indicator below.
            const hiddenSharedCount = savedViews.filter(
              (v) => (v.scope ?? "user") === "org" && v.hidden === true,
            ).length;
            const hasVisibleChips = savedViews.some(
              (v) => !((v.scope ?? "user") === "org" && v.hidden === true),
            );
            if (!hasVisibleChips && !defaultView && hiddenSharedCount === 0) {
              return null;
            }
            return (
            <div
              className="flex flex-wrap items-center gap-2 pt-2"
              data-testid="block-saved-views"
            >
              {/*
                Task #343 / #491 — polite live regions that screen
                readers narrate as the chip-row keyboard drag state
                changes. Mirrors the Manage views dialog's
                `srAnnouncement` so pickup / move / drop / cancel
                events are announced outside the dialog too. Polite
                (rather than the dialog's assertive) per the task
                spec — the chip row lives in the page flow alongside
                other status updates, so we don't want to interrupt
                them on every arrow press.

                Task #491 split this into two physically separate
                regions — one per bucket — so a pinned-shared grab's
                announcements never collide with a personal grab's in
                a single aria-live container. Matches the dialog's
                `sr-manage-views-announcement` / `sr-pinned-shared-
                announcement` split so the in-row UX narrates the
                same way as the dialog's. Only one of the two ever
                has non-empty text at a time (the keyboard handler is
                gated on `chipDragKind`), but keeping them
                physically separate avoids the SR-buffer-flushing
                issue where back-to-back updates to a single live
                region get coalesced or dropped by some readers.
              */}
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="sr-only"
                data-testid="sr-chip-row-personal-announcement"
              >
                {chipRowSrAnnouncementPersonal}
              </div>
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="sr-only"
                data-testid="sr-chip-row-pinned-shared-announcement"
              >
                {chipRowSrAnnouncementPinnedShared}
              </div>
              {/*
                Task #391 — third polite live region for the
                unpinned-shared chip affordance. Org admins can pin
                a focused unpinned shared chip with Space (so the
                existing pinned-shared keyboard drag from Task #343
                picks up reordering on the next render) or open the
                Manage views dialog with "m"; the resulting SR
                narration lands here so it can't collide with a
                concurrent personal- or pinned-shared-bucket
                announcement in either of the regions above.
              */}
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="sr-only"
                data-testid="sr-chip-row-unpinned-shared-announcement"
              >
                {chipRowSrAnnouncementUnpinnedShared}
              </div>
              <span className="text-xs uppercase tracking-wide text-muted-foreground mr-1">
                Saved views
              </span>
              {pendingSyncOps.length > 0 && (
                // Task #301 + #326: quiet inline indicator that fires
                // when one or more saved-views syncs (save / rename /
                // reorder / delete / shared-pref) are still queued for
                // retry. Stays visible until EVERY queued op has
                // succeeded — a later mutation succeeding no longer
                // hides the indicator while an earlier op is still
                // pending. Count is shown when more than one op is
                // pending so admins can tell at a glance whether the
                // queue is draining.
                //
                // Task #372: the indicator now also exposes a
                // popover with a per-op listing — each row names
                // the affected view, the op type (Save / Bulk
                // rename + reorder / Delete / Pin / Hide /
                // Unpin / Unhide), and how many failed attempts
                // have piled up — so an admin who notices the
                // amber indicator during an outage can tell at a
                // glance whether the stuck op is a quick rename
                // they can shrug off, a wholesale reorder they
                // care about, or a delete that may already have
                // landed server-side. The popover lives inside
                // `pendingSyncOps.length > 0`, so it disappears
                // automatically the moment the queue drains
                // (matches the "empty/drained state hides the
                // popover automatically" acceptance criterion).
                //
                // Task #373: the same per-op rows also expose a
                // Cancel control (with a confirmation prompt)
                // that drops the op from `pendingSyncOps` and
                // rolls back the matching optimistic local
                // change. Use case: a poison-pill op stuck
                // against an endpoint that will never accept it
                // (e.g. a permanent 4xx the OCC fallback didn't
                // catch, or a shared-pref the admin no longer
                // cares about) can now be surgically dropped
                // instead of clearing localStorage.
                <span
                  className="inline-flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300"
                  role="status"
                  data-testid="status-saved-views-sync-failed"
                  data-pending-count={pendingSyncOps.length}
                  title="Some saved-views changes haven't reached the server yet. We'll keep retrying automatically; other devices will catch up once they succeed."
                >
                  <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                  {pendingSyncOps.length === 1
                    ? "1 change pending sync, retrying…"
                    : `${pendingSyncOps.length} changes pending sync, retrying…`}
                  {/* Task #325: explicit "Retry now" affordance for
                      admins who notice the indicator during an outage
                      and don't want to wait out the (up to 60s)
                      backoff. Cancels the in-flight setTimeout(s),
                      resets attempts to 0 so a fresh post-click
                      failure starts the backoff ladder over, and
                      fires every queued op on the very next
                      macrotask. Disabled while a mutation is already
                      mid-flight so a rapid double-click can't queue
                      duplicate requests. */}
                  <button
                    type="button"
                    onClick={retrySavedViewsSyncNow}
                    disabled={isSavedViewSyncRetrying}
                    className="ml-1 inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-100 disabled:opacity-60 disabled:cursor-not-allowed disabled:no-underline"
                    title={
                      isSavedViewSyncRetrying
                        ? "A retry is already in flight — wait for it to settle."
                        : "Cancel the backoff timer and retry the pending saved-views sync immediately."
                    }
                    aria-label="Retry saved-views sync now"
                    data-testid="button-retry-saved-views-sync-now"
                    data-disabled={isSavedViewSyncRetrying ? "1" : "0"}
                  >
                    <RotateCw
                      className={`h-3 w-3 ${
                        isSavedViewSyncRetrying ? "animate-spin" : ""
                      }`}
                      aria-hidden="true"
                    />
                    Retry now
                  </button>
                  {/*
                    Task #373: per-op listing trigger. Lives next to
                    "Retry now" so the indicator stays a single
                    glanceable status badge, but admins triaging a
                    stuck queue can drill in and surgically discard
                    one poison-pill op without nuking the rest.
                  */}
                  <Popover open={syncOpsListOpen} onOpenChange={setSyncOpsListOpen}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="ml-1 inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-amber-900 dark:hover:text-amber-100"
                        title="Show each pending change. From here you can cancel an individual change that's stuck retrying."
                        aria-label={`Show ${pendingSyncOps.length} pending saved-views change${pendingSyncOps.length === 1 ? "" : "s"}`}
                        data-testid="button-show-pending-saved-views-sync-ops"
                        aria-expanded={syncOpsListOpen}
                        aria-haspopup="dialog"
                      >
                        <ChevronRight
                          className={`h-3 w-3 transition-transform ${
                            syncOpsListOpen ? "rotate-90" : ""
                          }`}
                          aria-hidden="true"
                        />
                        Details
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      className="w-80 p-3 text-foreground"
                      data-testid="popover-pending-saved-views-sync-ops"
                    >
                      <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-2">
                        Pending saved-views changes
                      </div>
                      <ul
                        className="space-y-2"
                        data-testid="list-pending-saved-views-sync-ops"
                      >
                        {pendingSyncOps.map((queued) => {
                          const desc = describePendingOp(queued.op);
                          // Task #401: surface which row corresponds
                          // to the currently-firing mutation. The
                          // existing per-op listing made admins guess
                          // when more than one op was stuck retrying;
                          // the badge + data-in-flight attribute let
                          // them see it at a glance and (per the
                          // task spec) hint that this row's Cancel
                          // can't actually abort the in-flight HTTP
                          // request, only suppress the failure
                          // handler from re-queueing.
                          const isInFlight = inFlightSyncOpIds.has(queued.id);
                          return (
                            <li
                              key={queued.id}
                              className="flex items-start justify-between gap-2 rounded-md border border-input bg-background px-2 py-1.5"
                              data-testid={`row-pending-sync-op-${queued.id}`}
                              data-op-type={queued.op.type}
                              data-op-attempts={queued.attempts}
                              data-in-flight={isInFlight ? "1" : "0"}
                            >
                              <div className="min-w-0 text-xs">
                                <div className="font-medium truncate" title={`${desc.action} — ${desc.target}`}>
                                  {desc.action}
                                </div>
                                <div
                                  className="text-muted-foreground truncate"
                                  title={desc.target}
                                >
                                  {desc.target}
                                </div>
                                {isInFlight && (
                                  <div
                                    className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-300"
                                    role="status"
                                    data-testid={`badge-pending-sync-op-in-flight-${queued.id}`}
                                  >
                                    <RotateCw
                                      className="h-2.5 w-2.5 animate-spin"
                                      aria-hidden="true"
                                    />
                                    Retrying now…
                                  </div>
                                )}
                                {queued.attempts > 0 && (
                                  <div
                                    className="text-[10px] text-muted-foreground mt-0.5"
                                    data-testid={`text-pending-sync-op-attempts-${queued.id}`}
                                  >
                                    {queued.attempts} failed{" "}
                                    {queued.attempts === 1 ? "attempt" : "attempts"}
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => handleCancelSyncOp(queued)}
                                className="shrink-0 inline-flex items-center gap-0.5 rounded-md border border-input px-2 py-1 text-xs text-muted-foreground hover:border-destructive hover:text-destructive"
                                title={
                                  isInFlight
                                    ? `Cancel "${desc.action} — ${desc.target}". The retry is mid-flight — the in-flight network request can't be aborted, but its failure handler will be suppressed so the queue stays drained and your local edit is rolled back.`
                                    : `Cancel "${desc.action} — ${desc.target}" and roll back your local edit.`
                                }
                                aria-label={`Cancel pending change: ${desc.action} ${desc.target}`}
                                data-testid={`button-cancel-pending-sync-op-${queued.id}`}
                              >
                                <X className="h-3 w-3" aria-hidden="true" />
                                {isInFlight ? "Cancel after current attempt" : "Cancel"}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                      {/*
                        Task #342: bulk "Cancel all" affordance for
                        admins facing a stuck queue who'd rather drop
                        every pending change than click Cancel on each
                        row in turn (and re-confirm each prompt). Only
                        rendered when 2+ ops are queued — with one op
                        the per-row Cancel is already a single click.
                        Same destructive styling as the per-row
                        Cancel, plus an explicit count so the
                        confirmation prompt's wording is consistent
                        with what the admin sees on screen.
                      */}
                      {pendingSyncOps.length > 1 && (
                        <div className="mt-3 flex justify-end">
                          <button
                            type="button"
                            onClick={handleCancelAllSyncOps}
                            className="inline-flex items-center gap-1 rounded-md border border-input px-2 py-1 text-xs text-muted-foreground hover:border-destructive hover:text-destructive"
                            title={`Discard all ${pendingSyncOps.length} pending changes and roll back every local edit. Each rollback uses the same per-type strategy as the per-row Cancel.`}
                            aria-label={`Cancel all ${pendingSyncOps.length} pending saved-views changes`}
                            data-testid="button-cancel-all-pending-saved-views-sync-ops"
                            data-pending-count={pendingSyncOps.length}
                          >
                            <Trash2 className="h-3 w-3" aria-hidden="true" />
                            Cancel all ({pendingSyncOps.length})
                          </button>
                        </div>
                      )}
                      <p className="mt-3 text-[11px] text-muted-foreground leading-snug">
                        Cancelling a pending change discards your local
                        edit and rolls back to whatever the server
                        currently has. Other queued changes keep
                        retrying{pendingSyncOps.length > 1
                          ? ", or use Cancel all to abandon every queued change at once"
                          : ""}.
                      </p>
                    </PopoverContent>
                  </Popover>
                </span>
              )}
              {defaultView && (
                <span
                  className={`inline-flex items-center rounded-full border text-xs ${
                    isDefaultActive
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-input bg-background text-foreground"
                  }`}
                  data-testid="chip-default-view"
                  data-active={isDefaultActive ? "1" : "0"}
                  data-set-suffix={defaultViewSetSuffix ?? ""}
                >
                  <button
                    type="button"
                    onClick={() => applyDefaultView(defaultView)}
                    className="px-2.5 py-1 hover:underline"
                    title={
                      // Task #310: when the server has told us when /
                      // from where the default was last set, surface
                      // that on the chip's hover tooltip so an admin
                      // who finds the toolbar in an unexpected
                      // baseline can immediately see "oh, I set this
                      // from my iPad two hours ago".
                      defaultViewSetSuffix
                        ? `Snap the toolbar to your personal default (sort, filters, page size). ${defaultViewSetSuffix}.`
                        : "Snap the toolbar to your personal default (sort, filters, page size)."
                    }
                    data-testid="button-apply-default-view"
                  >
                    Default view
                  </button>
                  <button
                    type="button"
                    onClick={copyDefaultViewShareLink}
                    className="px-1.5 py-1 text-muted-foreground hover:text-foreground border-l border-inherit"
                    title="Copy a shareable link to this Default view. Teammates who open the link land on the same baseline and can adopt it as their own Default in one click."
                    data-testid="button-share-default-view"
                    aria-label="Copy shareable link to default view"
                  >
                    <Share2 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={clearDefaultView}
                    className="px-1.5 py-1 text-muted-foreground hover:text-destructive border-l border-inherit"
                    title="Clear your saved Default view."
                    data-testid="button-clear-default-view"
                    aria-label="Clear default view"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              {(() => {
                // Task #312: each admin can soft-hide shared chips they
                // don't care about. The hidden flag is per-user (not
                // org-wide), so the chip is just suppressed from the
                // row here; the Manage-views dialog still lists it
                // under "Hidden shared views" so they can unhide it.
                const visibleChips = savedViews.filter(
                  (v) => !((v.scope ?? "user") === "org" && v.hidden === true),
                );
                // Task #344: the dragged chip's index in the visible
                // row, used to pick which side of the hovered chip
                // gets the insertion-line indicator. Computed once
                // outside the map so each chip render is cheap and so
                // we don't accidentally pick up a different bucket's
                // chip with the same name.
                const draggedChipScope: "user" | "org" | null =
                  chipRowDragKind === "personal"
                    ? "user"
                    : chipRowDragKind === "pinned-shared"
                      ? "org"
                      : null;
                const draggedChipIdx =
                  chipRowDragName !== null && draggedChipScope !== null
                    ? visibleChips.findIndex(
                        (v) =>
                          v.name === chipRowDragName
                          && (v.scope ?? "user") === draggedChipScope,
                      )
                    : -1;
                return visibleChips.map((v, idx) => {
                const isActive = activeView?.name === v.name
                  && (activeView?.scope ?? "user") === (v.scope ?? "user");
                const isShared = (v.scope ?? "user") === "org";
                // Per Task #298: only the original author or any org
                // admin can remove a shared chip. Personal chips are
                // always deletable by the owning admin.
                const isAuthor = !!user?.id && v.authorUserId === user.id;
                const canDelete = !isShared || isAuthor || isOrgAdmin;
                const isPinned = isShared && v.pinned === true;
                // Task #332/#303: chips reorderable in-row are split
                // into two buckets that match what the Manage views
                // dialog edits — personal chips (per-user; any admin
                // can reorder their own) and pinned shared chips
                // (per-user pin order; org-admin only since the
                // underlying PUT is gated). Unpinned shared chips
                // have no per-user order, so they're not draggable.
                const chipDragKind: ChipRowDragKind | null = isShared
                  ? (isPinned && isOrgAdmin ? "pinned-shared" : null)
                  : "personal";
                const isChipDraggable = chipDragKind !== null;
                // Also key the dragging-visual on the bucket so a
                // personal chip and a same-named shared chip can't
                // both light up as "the dragged one" — drop handling
                // already guards on kind, this just keeps the visual
                // honest for the corner case.
                const isChipDragging =
                  isChipDraggable
                  && chipRowDragName === v.name
                  && chipRowDragKind === chipDragKind;
                // Drop targets must be in the SAME bucket as the
                // chip currently being dragged — dragging a personal
                // chip over a pinned shared chip (or vice versa) is
                // a no-op since they live in different ordering
                // stores. We also suppress the drop ring on the
                // dragged chip itself.
                const isChipDropTarget =
                  isChipDraggable
                  && chipRowDragName !== null
                  && chipRowDragName !== v.name
                  && chipRowDragKind === chipDragKind
                  && chipRowDragOverName === v.name;
                // Task #344: mirror the Manage views dialog's
                // top/bottom border insertion line, but rotated 90°
                // for the horizontal chip row. If the dragged chip
                // currently sits AFTER this hovered chip in the
                // visible order, dropping will land it BEFORE this
                // chip — so the line goes on the LEFT. If it
                // currently sits BEFORE this chip, dropping lands it
                // AFTER, so the line goes on the RIGHT. The
                // direction is computed off the row's visible index
                // (not the bucket-only index) but both chips are in
                // the same bucket so the relative order is the same.
                const dropLeft = isChipDropTarget && draggedChipIdx > idx;
                const dropRight = isChipDropTarget && draggedChipIdx < idx;
                const dropSide: "left" | "right" | "" = dropLeft
                  ? "left"
                  : dropRight
                    ? "right"
                    : "";
                // Task #436: keyboard-driven equivalent of the
                // mouse-drag insertion-line indicator. The cue
                // attaches to the neighbour the grabbed chip just
                // slid past (tracked via
                // chipRowKeyboardDropNeighborName/-Side) and only
                // fires inside the same bucket as the active
                // keyboard drag — same belt-and-braces guard the
                // mouse path uses, so a personal chip's grab
                // never lights up a same-named pinned-shared chip
                // (or vice versa).
                const isKeyboardDropNeighbor =
                  chipRowKeyboardDragName !== null
                  && chipRowKeyboardDragName !== v.name
                  && chipRowKeyboardDragKind === chipDragKind
                  && chipRowKeyboardDropNeighborName === v.name
                  && chipRowKeyboardDropNeighborSide !== null;
                const kbDropLeft =
                  isKeyboardDropNeighbor && chipRowKeyboardDropNeighborSide === "left";
                const kbDropRight =
                  isKeyboardDropNeighbor && chipRowKeyboardDropNeighborSide === "right";
                const keyboardDropSide: "left" | "right" | "" = kbDropLeft
                  ? "left"
                  : kbDropRight
                    ? "right"
                    : "";
                // Combined for the line render — either source can
                // light it up, never both at once (mouse drag and
                // keyboard drag are mutually exclusive interaction
                // modes since both gate on the chip having focus
                // / being the drag source).
                const showDropLine =
                  dropLeft || dropRight || kbDropLeft || kbDropRight;
                const lineSide: "left" | "right" =
                  dropLeft || kbDropLeft ? "left" : "right";
                const lineSideLabel: "left" | "right" | "" =
                  dropSide !== "" ? dropSide : keyboardDropSide;
                // Task #343 / #377: keyboard-driven reorder is now
                // available for both pinned-shared chips (Task #343)
                // and personal chips (Task #377). Unpinned shared
                // chips remain out of scope since they have no
                // per-user order to reorder. Pinned-shared still
                // implicitly requires `isOrgAdmin` because
                // `chipDragKind === "pinned-shared"` is only set
                // when the caller is an org admin; personal chips
                // are per-user and need no role gate.
                const isChipKeyboardDraggable =
                  chipDragKind === "pinned-shared" || chipDragKind === "personal";
                // Disambiguate by kind so a personal chip and a
                // shared chip that happen to share a name don't
                // both light up as "the grabbed one".
                const isChipKeyboardGrabbed =
                  isChipKeyboardDraggable
                  && chipRowKeyboardDragName === v.name
                  && chipRowKeyboardDragKind === chipDragKind;
                // Task #391 — unpinned shared chips have no per-user
                // pin order, so they're not part of the keyboard-drag
                // state machine the personal / pinned-shared buckets
                // share. To keep the chip row's a11y story consistent
                // with the other two buckets, expose a focusable
                // affordance for org admins so a focused unpinned
                // shared chip isn't a dead end on the keyboard:
                //   - Space / Enter pin-and-place the chip inline
                //     (flips the per-user pinned pref via the same
                //     `sharedPrefMut` the Pin button uses, after which
                //     the optimistic update lifts the chip into the
                //     pinned-shared bucket and the existing Task #343
                //     handler picks up Space/Arrow/Escape from there).
                //   - "m" / "M" hops straight into the Manage views
                //     dialog (the same `openManageViewsDialog` the
                //     toolbar's Manage button calls) so admins who'd
                //     rather reorder from the dialog can bypass the
                //     in-row flow entirely.
                // Gated on `isOrgAdmin` because the downstream pin-
                // then-reorder flow is org-admin-only (the underlying
                // pinned-reorder PUT is gated server-side too) — a
                // branch admin focusing an unpinned shared chip would
                // pin it but immediately hit the same "no in-row
                // reorder" wall they have today, so the affordance
                // would be misleading. The Pin button on the chip
                // remains available to non-admins via mouse / Tab as
                // before, so this gate doesn't strip any existing
                // keyboard path.
                const isChipUnpinnedSharedKeyboardActionable =
                  isShared && !isPinned && isOrgAdmin;
                // Combined focusability — used only for shared a11y
                // affordances (tabIndex, role, focus-visible ring).
                // The keyboard-drag-specific aria props (aria-pressed,
                // aria-keyshortcuts, the Space/Arrow/Escape handler)
                // still gate on the narrower `isChipKeyboardDraggable`
                // so the personal / pinned-shared keyboard behaviour
                // stays byte-equivalent.
                const isChipKeyboardFocusable =
                  isChipKeyboardDraggable || isChipUnpinnedSharedKeyboardActionable;
                const sharedTitle = isShared
                  ? v.authorName
                    ? `Shared with org by ${v.authorName}`
                    : "Shared with org"
                  : "";
                // Task #352: an author or org admin hovering a shared
                // chip sees how many OTHER admins have soft-hidden it,
                // so they can tell whether the published view is
                // actually useful or worth retiring/renaming. The
                // count is fetched alongside the saved-views payload
                // (no extra round-trip) and the hint quietly
                // disappears when nobody has hidden the chip. We
                // gate visibility on (author || org admin) so a
                // peer admin's chip row stays uncluttered.
                const hiddenByCount = isShared
                  ? Number(v.hiddenByCount ?? 0)
                  : 0;
                const showHiddenByHint =
                  hiddenByCount > 0 && (isAuthor || isOrgAdmin);
                // Task #452: server returns up to 3 most-recent hider
                // names + timestamps inline with the saved-views
                // payload (gated by the same author/org-admin
                // predicate the SQL applies). For chips with 1–3
                // hiders we lift the names directly into the chip
                // tooltip so the author can answer "who hid this"
                // without clicking the popover at all. For chips
                // with more than 3 hiders the tooltip still shows
                // the sampled names AND a "+N more" hint, with the
                // popover acting as the drill-down for the full
                // list. Empty/undefined sample gracefully degrades
                // to the count-only hint (matches behaviour for
                // legacy LS-cached rows on cold load before the
                // first server poll backfills the sample).
                const hiddenBySample = showHiddenByHint
                  ? (v.hiddenBySample ?? [])
                  : [];
                const hiddenByExtra = Math.max(
                  0,
                  hiddenByCount - hiddenBySample.length,
                );
                const hiddenBySampleSummary = hiddenBySample
                  .map((h) => {
                    const who = (h.name ?? "").trim() || "Unknown admin";
                    // Lowercase the formatHiddenAgo output and strip
                    // its leading "Hidden " so it reads naturally as
                    // a parenthetical: "Alice (2 days ago)" instead
                    // of "Alice (Hidden 2 days ago)". The standalone
                    // popover keeps the original capitalised form.
                    const ago = formatHiddenAgo(h.hiddenAt)
                      .replace(/^Hidden /, "")
                      .toLowerCase();
                    return `${who} (${ago})`;
                  })
                  .join(", ");
                const hiddenByHint = showHiddenByHint
                  ? hiddenBySample.length > 0
                    ? hiddenByExtra > 0
                      ? `Hidden by ${hiddenBySampleSummary}, +${hiddenByExtra} more`
                      : `Hidden by ${hiddenBySampleSummary}`
                    : `${hiddenByCount} ${
                        hiddenByCount === 1 ? "admin has" : "admins have"
                      } hidden this`
                  : "";
                // Task #324: subtle "someone else is editing this shared
                // view right now" hint on the chip itself, so an admin
                // can wait a beat before clicking Apply / Save instead
                // of silently overwriting the in-flight change.
                const liveEditors = isShared ? otherEditorsFor(v.name) : [];
                const liveEditorNames = liveEditors
                  .map((e) => e.actorName?.trim() || "Another admin")
                  .join(", ");
                // Task #400: same name list, but with each editor's
                // "has been editing for ~3m" suffix so admins can tell
                // an editor who started 5 seconds ago apart from one
                // who has had the dialog open for 10 minutes
                // (probably stepped away). Falls back to the bare name
                // when `firstSeenAt` is missing — happens for cached
                // snapshots from before the wire shape carried it.
                // `presenceClockTick` is referenced so the formatted
                // copy refreshes on every 30s tick without us having
                // to wire a per-chip useEffect.
                void presenceClockTick;
                const liveEditorNamesWithDuration = liveEditors
                  .map((e) => {
                    const who = e.actorName?.trim() || "Another admin";
                    const elapsed = formatEditingFor(e.firstSeenAt);
                    return elapsed ? `${who} (${elapsed})` : who;
                  })
                  .join(", ");
                // Only nudge "save again in a moment" when an editor
                // is actually active; idle teammates have walked away.
                const liveEditorsHasActive = liveEditors.some(
                  (e) => !isEditorIdle(e),
                );
                const dragHint = chipDragKind === "personal"
                  ? isChipKeyboardGrabbed
                    ? `Picked up — use Arrow Left/Right to move, Space to drop, Escape to cancel.`
                    : `Drag to reorder your saved views, or focus and press Space to pick up with the keyboard.`
                  : chipDragKind === "pinned-shared"
                    ? isChipKeyboardGrabbed
                      ? `${sharedTitle}. Picked up — use Arrow Left/Right to move, Space to drop, Escape to cancel.`
                      : `${sharedTitle}. Drag to reorder pinned shared chips, or focus and press Space to pick up with the keyboard.`
                    : isChipUnpinnedSharedKeyboardActionable
                      // Task #391: discoverable hint for org admins on
                      // a focused unpinned shared chip — Space pins it
                      // (after which the existing pinned-shared
                      // keyboard drag takes over) and "m" hops to the
                      // Manage views dialog.
                      ? `${sharedTitle}. Focus and press Space to pin this view to the front of your row and start reordering, or press M to open Manage views.`
                      : undefined;
                return (
                  <span
                    key={`${v.scope ?? "user"}::${v.name}`}
                    draggable={isChipDraggable}
                    onDragStart={isChipDraggable ? (e) => {
                      setChipRowDragName(v.name);
                      setChipRowDragOverName(v.name);
                      setChipRowDragKind(chipDragKind);
                      e.dataTransfer.effectAllowed = "move";
                      try { e.dataTransfer.setData("text/plain", v.name); } catch {}
                    } : undefined}
                    onDragEnd={isChipDraggable ? () => {
                      setChipRowDragName(null);
                      setChipRowDragOverName(null);
                      setChipRowDragKind(null);
                    } : undefined}
                    onDragOver={isChipDraggable ? (e) => {
                      // Only react when a chip-row drag is in flight
                      // AND the in-flight drag is in our bucket —
                      // otherwise we'd swallow text-drag from
                      // elsewhere on the page or render a misleading
                      // drop ring across buckets.
                      if (chipRowDragName === null) return;
                      if (chipRowDragKind !== chipDragKind) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (chipRowDragOverName !== v.name) {
                        setChipRowDragOverName(v.name);
                      }
                    } : undefined}
                    onDrop={isChipDraggable ? (e) => {
                      if (chipRowDragName === null) return;
                      if (chipRowDragKind !== chipDragKind) return;
                      e.preventDefault();
                      const from = chipRowDragName;
                      const kind = chipRowDragKind;
                      setChipRowDragName(null);
                      setChipRowDragOverName(null);
                      setChipRowDragKind(null);
                      if (kind === "personal") {
                        commitPersonalChipRowReorder(from, v.name);
                      } else {
                        commitChipRowReorder(from, v.name);
                      }
                    } : undefined}
                    // Task #343: make the chip itself a focus target
                    // for pinned-shared chips so keyboard users can
                    // tab to it and pick it up. Task #377 extended
                    // this to personal chips. Task #391 also makes
                    // unpinned shared chips focusable for org admins
                    // so the row's a11y story stays consistent — the
                    // attributes below branch on the wider
                    // `isChipKeyboardFocusable` for tabIndex/role and
                    // the narrower `isChipKeyboardDraggable` for the
                    // grab-specific aria props (aria-pressed,
                    // aria-keyshortcuts) so personal / pinned-shared
                    // semantics stay byte-equivalent. Other chips
                    // stay non-focusable to avoid adding extra tab
                    // stops that aren't keyboard-actionable.
                    tabIndex={isChipKeyboardFocusable ? 0 : undefined}
                    role={isChipKeyboardFocusable ? "button" : undefined}
                    aria-roledescription={isChipKeyboardFocusable
                      ? (chipDragKind === "personal"
                          ? "draggable personal saved view"
                          : chipDragKind === "pinned-shared"
                            ? "draggable pinned shared view"
                            // Task #391: unpinned shared chips aren't
                            // draggable — the affordance is "pin and
                            // place" — so the role description
                            // mirrors the action rather than claiming
                            // draggability.
                            : "shared saved view, press Space to pin")
                      : undefined}
                    aria-pressed={isChipKeyboardDraggable ? isChipKeyboardGrabbed : undefined}
                    aria-keyshortcuts={isChipKeyboardDraggable
                      ? "Space Enter ArrowLeft ArrowRight Escape"
                      : isChipUnpinnedSharedKeyboardActionable
                        // Task #391: unpinned shared chips publish a
                        // narrower shortcut list (Space/Enter to pin,
                        // M to open Manage views) — no Arrow/Escape
                        // since there's nothing to move locally.
                        ? "Space Enter M"
                        : undefined}
                    aria-label={isChipKeyboardDraggable
                      ? (chipDragKind === "personal"
                          ? (isChipKeyboardGrabbed
                              ? `Personal saved view ${v.name}, grabbed. Use Arrow Left and Arrow Right to move, Space to drop, Escape to cancel.`
                              : `Personal saved view ${v.name}. Press Space to pick up and reorder with the arrow keys.`)
                          : (isChipKeyboardGrabbed
                              ? `Pinned shared view ${v.name}, grabbed. Use Arrow Left and Arrow Right to move, Space to drop, Escape to cancel.`
                              : `Pinned shared view ${v.name}. Press Space to pick up and reorder with the arrow keys.`))
                      : isChipUnpinnedSharedKeyboardActionable
                        // Task #391: unpinned shared chip label spells
                        // out both affordances so screen-reader users
                        // discover them on focus without having to
                        // hover the title attribute.
                        ? `Shared saved view ${v.name}. Press Space to pin to the front of your row and start reordering, or press M to open Manage views.`
                        : undefined}
                    onKeyDown={isChipKeyboardFocusable ? (e) => {
                      // Task #391: route unpinned-shared focus events
                      // through their own Space/Enter/"m" branch
                      // before falling into the personal /
                      // pinned-shared keyboard-drag handler. Same
                      // bubbling guard the draggable branch uses —
                      // Space/Enter on the inner Apply / Pin / Hide
                      // / Delete buttons must not be hijacked.
                      if (
                        isChipUnpinnedSharedKeyboardActionable
                        && !isChipKeyboardDraggable
                      ) {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === " " || e.key === "Enter") {
                          // PIN-AND-PLACE: flip the per-user pinned
                          // pref via the same `sharedPrefMut` the
                          // mouse-driven Pin button on the chip
                          // uses, so we share its optimistic merge,
                          // its retry-on-failure backoff (Task #301)
                          // and its "supersede an earlier cancelled
                          // op" handling (Task #373). Once the
                          // optimistic update lifts the chip into
                          // the pinned-shared bucket on the next
                          // render, the existing Task #343 handler
                          // picks up Space/Arrow/Escape from there
                          // — we deliberately don't try to chain
                          // into pickup mode in this same keydown
                          // because the chip's `chipDragKind` is
                          // still "null" at this point and the
                          // pickup branch keys off it. The follow-
                          // up Space press the admin can issue once
                          // the chip has flipped to pinned does the
                          // pickup naturally.
                          e.preventDefault();
                          e.stopPropagation();
                          sharedPrefMut.mutate({ name: v.name, pinned: true });
                          setChipRowSrAnnouncementUnpinnedShared(
                            `Pinned shared view ${v.name} to the front of your chip row. Press Space again to pick up and reorder, or press M to open Manage views.`,
                          );
                          return;
                        }
                        if (e.key === "m" || e.key === "M") {
                          // SEND TO DIALOG: dedicated key opens the
                          // Manage views dialog (the same path the
                          // toolbar's Manage button takes) so admins
                          // who'd rather reorder from the dialog can
                          // bypass the in-row pin-and-place flow.
                          e.preventDefault();
                          e.stopPropagation();
                          openManageViewsDialog();
                          setChipRowSrAnnouncementUnpinnedShared(
                            `Opened Manage views to reorder shared view ${v.name}.`,
                          );
                          return;
                        }
                        return;
                      }
                      // Task #343 / #377 — keyboard drag for pinned
                      // shared chips and personal chips. The handler
                      // is on the chip span (not the inner Apply
                      // button) so Space/Enter doesn't collide with
                      // applying the view. Because keydown bubbles
                      // up from inner controls (Apply / Pin / Hide /
                      // Delete), we MUST guard on
                      // `e.target === e.currentTarget` — otherwise
                      // pressing Space/Enter on the Apply button
                      // would bubble here and our preventDefault
                      // would suppress the button's normal click
                      // activation, breaking keyboard operability of
                      // the existing chip controls.
                      if (e.target !== e.currentTarget) return;
                      // The two buckets share one state machine
                      // (only one chip can be grabbed at a time),
                      // but the snapshot/move/commit helpers, the
                      // bucket-scoped order list and the SR copy
                      // all differ. Resolve them up front so the
                      // Space/Enter/Arrow/Escape branches below
                      // stay symmetric and don't have to re-fork
                      // on `chipDragKind` at every step.
                      const isPersonalKind = chipDragKind === "personal";
                      const currentOrder = isPersonalKind
                        ? savedViews
                            .filter((sv) => (sv.scope ?? "user") === "user")
                            .map((sv) => sv.name)
                        : savedViews
                            .filter((sv) => (sv.scope ?? "user") === "org" && sv.pinned === true)
                            .map((sv) => sv.name);
                      const currentIdx = currentOrder.indexOf(v.name);
                      const total = currentOrder.length;
                      const kindLabel = isPersonalKind
                        ? "personal view"
                        : "pinned shared view";
                      // Task #491: route every announcement through
                      // the bucket-scoped live region so a
                      // pinned-shared grab's pickup / move / drop /
                      // cancel narration never lands in the
                      // personal-bucket aria-live container (and
                      // vice versa). Mirrors the dialog's split
                      // between `sr-manage-views-announcement` and
                      // `sr-pinned-shared-announcement`.
                      const setSr = isPersonalKind
                        ? setChipRowSrAnnouncementPersonal
                        : setChipRowSrAnnouncementPinnedShared;
                      if (e.key === " " || e.key === "Enter") {
                        // Pick up / drop. preventDefault stops the
                        // page from scrolling on Space and stops the
                        // synthetic click that <button>-roled spans
                        // would otherwise dispatch.
                        e.preventDefault();
                        e.stopPropagation();
                        if (isChipKeyboardGrabbed) {
                          // DROP: single commit point. Fire one PUT
                          // with the final order so rapid arrow
                          // presses can't stack multiple in-flight
                          // reorders that arrive out of order on the
                          // server. Personal chips go through
                          // `commitChipRowPersonalKeyboardDrop`
                          // (which calls the wholesale-replace
                          // mutation) and pinned-shared chips go
                          // through `commitChipRowKeyboardDrop`
                          // (which calls the pinned-only PUT).
                          if (isPersonalKind) {
                            const snapshot = chipRowKeyboardDragPersonalSnapshot;
                            if (snapshot) {
                              commitChipRowPersonalKeyboardDrop(snapshot);
                            }
                          } else {
                            const snapshot = chipRowKeyboardDragSharedSnapshot;
                            if (snapshot) {
                              commitChipRowKeyboardDrop(snapshot);
                            }
                          }
                          setChipRowKeyboardDragName(null);
                          setChipRowKeyboardDragOriginIndex(null);
                          setChipRowKeyboardDragSharedSnapshot(null);
                          setChipRowKeyboardDragPersonalSnapshot(null);
                          setChipRowKeyboardDragKind(null);
                          // Task #436: drop clears the keyboard
                          // insertion-line cue alongside the rest
                          // of the grab state so the indicator
                          // doesn't outlive the drop.
                          setChipRowKeyboardDropNeighborName(null);
                          setChipRowKeyboardDropNeighborSide(null);
                          setSr(
                            `Dropped ${kindLabel} ${v.name} at position ${currentIdx + 1} of ${total}.`,
                          );
                        } else if (chipRowKeyboardDragName === null && currentIdx >= 0) {
                          // PICKUP: snapshot the full bucket order
                          // so Escape can restore it without a
                          // server round-trip and the eventual drop
                          // PUT has a correct rollback baseline.
                          // For shared we snapshot every shared
                          // chip (not just pinned) because the
                          // shared restore reorders shared chips
                          // wholesale; for personal we snapshot
                          // every personal chip for the same
                          // reason.
                          if (isPersonalKind) {
                            const personalSnapshot = savedViews
                              .filter((sv) => (sv.scope ?? "user") === "user")
                              .map((sv) => sv.name);
                            setChipRowKeyboardDragPersonalSnapshot(personalSnapshot);
                          } else {
                            const sharedSnapshot = savedViews
                              .filter((sv) => (sv.scope ?? "user") === "org")
                              .map((sv) => sv.name);
                            setChipRowKeyboardDragSharedSnapshot(sharedSnapshot);
                          }
                          setChipRowKeyboardDragName(v.name);
                          setChipRowKeyboardDragOriginIndex(currentIdx);
                          setChipRowKeyboardDragKind(chipDragKind);
                          // Task #436: pickup itself doesn't move
                          // the chip, so there's no neighbour to
                          // hint at yet. The cue lights up only
                          // once the user actually presses an
                          // Arrow key — same shape as the
                          // mouse-drag indicator, which only
                          // appears once the cursor enters a chip.
                          setChipRowKeyboardDropNeighborName(null);
                          setChipRowKeyboardDropNeighborSide(null);
                          setSr(
                            `Picked up ${kindLabel} ${v.name}. Position ${currentIdx + 1} of ${total}. Use Arrow Left and Arrow Right to move, Space to drop, Escape to cancel.`,
                          );
                        }
                      } else if (e.key === "ArrowLeft" && isChipKeyboardGrabbed) {
                        e.preventDefault();
                        e.stopPropagation();
                        // Local-only swap — no server PUT until drop.
                        const moved = isPersonalKind
                          ? moveChipRowPersonalLocal(v.name, -1)
                          : moveChipRowPinnedSharedLocal(v.name, -1);
                        if (moved) {
                          // Task #436: light up the insertion-line
                          // cue on the neighbour the grabbed chip
                          // just slid past. After ArrowLeft the
                          // chip that previously sat at
                          // currentIdx-1 is now to the RIGHT of
                          // the grabbed chip, so the gap (where
                          // the grabbed chip would land on Space)
                          // is on that neighbour's LEFT edge —
                          // mirroring the mouse-drag rule
                          // `draggedChipIdx > idx → dropLeft`.
                          const neighbourName = currentOrder[currentIdx - 1] ?? null;
                          setChipRowKeyboardDropNeighborName(neighbourName);
                          setChipRowKeyboardDropNeighborSide(neighbourName ? "left" : null);
                          setSr(
                            `${v.name}, position ${moved.newIndex + 1} of ${moved.total}.`,
                          );
                        }
                      } else if (e.key === "ArrowRight" && isChipKeyboardGrabbed) {
                        e.preventDefault();
                        e.stopPropagation();
                        // Local-only swap — no server PUT until drop.
                        const moved = isPersonalKind
                          ? moveChipRowPersonalLocal(v.name, 1)
                          : moveChipRowPinnedSharedLocal(v.name, 1);
                        if (moved) {
                          // Task #436: mirror of the ArrowLeft
                          // branch — after ArrowRight the chip
                          // previously at currentIdx+1 is now to
                          // the LEFT of the grabbed chip, so the
                          // gap is on its RIGHT edge.
                          const neighbourName = currentOrder[currentIdx + 1] ?? null;
                          setChipRowKeyboardDropNeighborName(neighbourName);
                          setChipRowKeyboardDropNeighborSide(neighbourName ? "right" : null);
                          setSr(
                            `${v.name}, position ${moved.newIndex + 1} of ${moved.total}.`,
                          );
                        }
                      } else if (e.key === "Escape" && isChipKeyboardGrabbed) {
                        e.preventDefault();
                        e.stopPropagation();
                        // CANCEL: pure local restore from snapshot,
                        // no server PUT. Any moves the admin made
                        // during the grab were also local-only, so
                        // there's nothing on the server to undo.
                        const origin = chipRowKeyboardDragOriginIndex ?? currentIdx;
                        if (isPersonalKind) {
                          const snapshot = chipRowKeyboardDragPersonalSnapshot;
                          if (snapshot) {
                            restoreChipRowPersonalKeyboardCancel(snapshot);
                          }
                        } else {
                          const snapshot = chipRowKeyboardDragSharedSnapshot;
                          if (snapshot) {
                            restoreChipRowKeyboardCancel(snapshot);
                          }
                        }
                        setChipRowKeyboardDragName(null);
                        setChipRowKeyboardDragOriginIndex(null);
                        setChipRowKeyboardDragSharedSnapshot(null);
                        setChipRowKeyboardDragPersonalSnapshot(null);
                        setChipRowKeyboardDragKind(null);
                        // Task #436: Escape clears the keyboard
                        // insertion-line cue along with the rest
                        // of the grab state.
                        setChipRowKeyboardDropNeighborName(null);
                        setChipRowKeyboardDropNeighborSide(null);
                        setSr(
                          `Cancelled. ${v.name} returned to position ${origin + 1} of ${total}.`,
                        );
                      }
                    } : undefined}
                    onBlur={isChipKeyboardDraggable && isChipKeyboardGrabbed ? (e) => {
                      // If focus moves to a child button (Apply, Pin,
                      // Hide, Delete) inside this chip, keep the grab
                      // alive so screen-reader users can still
                      // explore the chip's buttons. Anything outside
                      // the chip (tab to next chip, click elsewhere)
                      // cancels and restores the original index — a
                      // mid-drag chip parked between two siblings is
                      // confusing if the admin wandered off. Restore
                      // is local-only (same as Escape) — no server
                      // PUT.
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                      const isPersonalKind = chipDragKind === "personal";
                      if (isPersonalKind) {
                        const snapshot = chipRowKeyboardDragPersonalSnapshot;
                        if (snapshot) {
                          restoreChipRowPersonalKeyboardCancel(snapshot);
                        }
                      } else {
                        const snapshot = chipRowKeyboardDragSharedSnapshot;
                        if (snapshot) {
                          restoreChipRowKeyboardCancel(snapshot);
                        }
                      }
                      setChipRowKeyboardDragName(null);
                      setChipRowKeyboardDragOriginIndex(null);
                      setChipRowKeyboardDragSharedSnapshot(null);
                      setChipRowKeyboardDragPersonalSnapshot(null);
                      setChipRowKeyboardDragKind(null);
                      // Task #436: blur-cancel mirrors Escape — the
                      // insertion-line cue must clear so the next
                      // pickup starts from a clean slate.
                      setChipRowKeyboardDropNeighborName(null);
                      setChipRowKeyboardDropNeighborSide(null);
                      // Task #491: route blur-cancel narration to
                      // the bucket-scoped live region the same way
                      // the keydown handler does.
                      const setSr = isPersonalKind
                        ? setChipRowSrAnnouncementPersonal
                        : setChipRowSrAnnouncementPinnedShared;
                      setSr(
                        `Cancelled. ${v.name} returned to its original position.`,
                      );
                    } : undefined}
                    className={`relative inline-flex items-center rounded-full border text-xs transition-colors ${
                      isActive
                        ? "border-primary bg-primary/10 text-primary"
                        : isShared
                          ? "border-emerald-400 bg-emerald-50 text-emerald-900 dark:border-emerald-700 dark:bg-emerald-950 dark:text-emerald-200"
                          : "border-input bg-background text-foreground"
                    } ${isChipDraggable ? "cursor-grab active:cursor-grabbing" : ""} ${
                      // Task #424: a keyboard-grabbed chip now uses the
                      // same opacity dim as the mouse-drag source instead
                      // of the older `ring-2 ring-primary ring-offset-1
                      // opacity-80` perimeter, so the prospective drop
                      // position is communicated by the LEFT/RIGHT
                      // insertion line on the neighbour (rendered below)
                      // — matching the mouse-drag treatment from Task
                      // #344 and the dialog's Task #368 pattern. The
                      // focus-visible ring further down still fires when
                      // the chip is focused but not grabbed, so keyboard
                      // users never lose the "where am I?" cue.
                      isChipDragging || isChipKeyboardGrabbed ? "opacity-50" : ""
                    } ${
                      // Task #391: extend the focus-visible ring to
                      // every keyboard-focusable chip — including the
                      // unpinned shared chip's pin-and-place / Manage
                      // affordance — so a focused chip always shows
                      // the same "where am I?" outline regardless of
                      // bucket. Personal / pinned-shared chips kept
                      // their existing treatment because
                      // `isChipKeyboardFocusable` is a strict
                      // superset of `isChipKeyboardDraggable`.
                      isChipKeyboardFocusable ? "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1" : ""
                    }`}
                    title={dragHint}
                    data-testid={`chip-saved-view-${v.name}`}
                    data-active={isActive ? "1" : "0"}
                    data-scope={v.scope ?? "user"}
                    data-pinned={isPinned ? "1" : "0"}
                    data-hidden-by-count={
                      // Task #352: surface the aggregate on the chip's
                      // root for tests and so external tooling can read
                      // it without scraping the title attribute. Always
                      // emitted (even when 0) so the absence of the hint
                      // is observable too.
                      String(hiddenByCount)
                    }
                    data-hidden-by-visible={showHiddenByHint ? "1" : "0"}
                    data-draggable={isChipDraggable ? "1" : "0"}
                    data-chip-drag-kind={chipDragKind ?? ""}
                    data-chip-dragging={isChipDragging ? "1" : "0"}
                    data-chip-drop-target={isChipDropTarget ? "1" : "0"}
                    data-chip-drop-side={dropSide}
                    data-chip-keyboard-grabbed={isChipKeyboardGrabbed ? "1" : "0"}
                    data-chip-keyboard-drop-side={keyboardDropSide}
                    aria-grabbed={isChipDraggable ? (isChipDragging || isChipKeyboardGrabbed ? "true" : "false") : undefined}
                    data-editing={liveEditors.length > 0 ? "1" : "0"}
                  >
                    {showDropLine && (
                      // Task #344: insertion-line indicator. Sits in
                      // the middle of the gap-2 (8px) gap between
                      // chips so it visually reads as "the chip will
                      // land here," not "this chip is the target."
                      // aria-hidden because the chip already exposes
                      // aria-grabbed and a SR-only announcement
                      // would duplicate the visual cue without
                      // adding semantic value.
                      // Task #436: the same `chip-drop-line-<name>`
                      // marker now also fires for the keyboard
                      // reorder path so sighted keyboard users get
                      // the same visual cue as mouse draggers; the
                      // side / position math is the only thing that
                      // differs (see `kbDropLeft`/`kbDropRight`
                      // above).
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute top-0 bottom-0 w-0.5 rounded-full bg-primary ${
                          lineSide === "left" ? "-left-1" : "-right-1"
                        }`}
                        data-testid={`chip-drop-line-${v.name}`}
                        data-side={lineSideLabel}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => applySavedView(v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 hover:underline"
                      title={
                        liveEditors.length > 0
                          ? liveEditorsHasActive
                            ? `${liveEditorNamesWithDuration} ${liveEditors.length === 1 ? "is" : "are"} currently editing this shared view. Save again in a moment to avoid overwriting their change.`
                            : `${liveEditorNamesWithDuration} ${liveEditors.length === 1 ? "has" : "have"} this shared view's dialog open but ${liveEditors.length === 1 ? "is" : "are"} idle.`
                          : isShared
                            ? showHiddenByHint
                              // Task #352: append the "N admins have
                              // hidden this" hint to the existing
                              // shared-chip tooltip so authors / org
                              // admins can spot disengagement at a
                              // glance. Quietly omitted when nobody
                              // has hidden the chip, or when the
                              // caller is neither the author nor an
                              // org admin (peers don't need this).
                              ? `${sharedTitle}. ${hiddenByHint}. Apply view "${v.name}".`
                              : `${sharedTitle}. Apply view "${v.name}".`
                            : `Apply view "${v.name}"`
                      }
                      data-testid={`button-apply-saved-view-${v.name}`}
                    >
                      {isShared && (
                        <Users
                          className="h-3 w-3"
                          aria-label="Shared with org"
                          data-testid={`icon-shared-saved-view-${v.name}`}
                        />
                      )}
                      {isPinned && (
                        <Pin
                          className="h-3 w-3"
                          aria-label="Pinned to front of your chip row"
                          data-testid={`icon-pinned-saved-view-${v.name}`}
                        />
                      )}
                      {v.name}
                      {liveEditors.length > 0 && (
                        // Task #349: replaced the single pulsing dot
                        // with a small avatar stack (initials bubbles)
                        // so admins can identify *who* is editing
                        // straight from the chip row instead of having
                        // to hover for the tooltip. Up to 2 bubbles +
                        // a "+N" overflow keep the chip from growing
                        // unbounded when many teammates pile on. The
                        // tooltip + Save dialog banner still carry the
                        // full names, so this is purely a scannability
                        // upgrade on top of the same presence data.
                        // Task #400: each bubble fades to a softer
                        // amber once the editor has been idle for
                        // more than ~2 minutes (no heartbeat) so
                        // admins can tell who is actively typing
                        // apart from teammates who left the dialog
                        // open. The faded treatment is also exposed
                        // on `data-editor-idle` for tests / styling.
                        <span
                          className="ml-1 inline-flex items-center -space-x-1"
                          aria-label={`${liveEditorNamesWithDuration} ${liveEditors.length === 1 ? "is" : "are"} currently editing this shared view`}
                          data-testid={`indicator-editing-saved-view-${v.name}`}
                          data-editor-count={liveEditors.length}
                        >
                          {liveEditors.slice(0, 2).map((editor) => {
                            const idle = isEditorIdle(editor);
                            // Task #399: prefer a real face when one
                            // is available — admins recognise a photo
                            // faster than initials, especially when
                            // multiple teammates share the same
                            // initials. We treat any non-empty string
                            // as a renderable URL; null/empty falls
                            // back to the original initials bubble.
                            // The same wrapper carries the testid +
                            // tooltip + idle styling either way so
                            // chip-row tests and the amber accent
                            // palette work identically for image and
                            // initials editors mixed in one stack.
                            const avatarUrl = editor.avatarUrl?.trim()
                              ? editor.avatarUrl.trim()
                              : null;
                            const titleText = (() => {
                              const who = editor.actorName?.trim() || "Another admin";
                              const elapsed = formatEditingFor(editor.firstSeenAt);
                              if (idle && elapsed) return `${who} has had this open for ${elapsed} (idle)`;
                              if (idle) return `${who} is idle`;
                              if (elapsed) return `${who} has been editing for ${elapsed}`;
                              return who;
                            })();
                            const baseClass =
                              "inline-flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-background";
                            const imageWrapperClass = idle
                              ? `${baseClass} overflow-hidden bg-amber-200 opacity-70 dark:bg-amber-900/50`
                              : `${baseClass} overflow-hidden bg-amber-500 dark:bg-amber-400`;
                            const initialsWrapperClass = idle
                              ? `${baseClass} bg-amber-200 text-[9px] font-semibold leading-none text-amber-900 opacity-70 dark:bg-amber-900/50 dark:text-amber-200`
                              : `${baseClass} bg-amber-500 text-[9px] font-semibold leading-none text-white dark:bg-amber-400 dark:text-amber-950`;
                            return (
                              <span
                                key={editor.userId}
                                aria-hidden="true"
                                className={avatarUrl ? imageWrapperClass : initialsWrapperClass}
                                data-testid={`avatar-editing-saved-view-${v.name}-${editor.userId}`}
                                data-editor-idle={idle ? "1" : "0"}
                                data-editor-has-photo={avatarUrl ? "1" : "0"}
                                title={titleText}
                              >
                                {avatarUrl ? (
                                  <CachedEditorAvatarImg url={avatarUrl} />
                                ) : (
                                  editorInitials(editor.actorName)
                                )}
                              </span>
                            );
                          })}
                          {liveEditors.length > 2 && (
                            // Task #450: the "+N" overflow bubble
                            // has to mirror the active/idle mix of
                            // the editors hidden behind it. The
                            // first two bubbles already fade to
                            // amber when their editor goes idle
                            // (Task #400), so a chip with three
                            // editors where the only *active* one is
                            // the third would misleadingly read as
                            // "everyone is idle" unless the overflow
                            // bubble carries the same signal. The
                            // sub-component handles the active vs
                            // faded styling and the per-editor
                            // "(~Xm, idle?)" tooltip so it can be
                            // covered by a focused component test.
                            <SharedViewOverflowEditorBubble
                              viewName={v.name}
                              hidden={liveEditors.slice(2)}
                            />
                          )}
                        </span>
                      )}
                    </button>
                    {showHiddenByHint && hiddenByExtra > 0 && (
                      // Task #403: clickable drill-down for the
                      // "N admins have hidden this" tooltip. Lazily
                      // fetches the names + per-user "hidden N days
                      // ago" timestamps when opened so chip rows the
                      // admin never opens don't pay the round-trip.
                      // Gated on `showHiddenByHint`, which is itself
                      // (count > 0) AND (author || org admin), so a
                      // peer branch admin's chip row stays uncluttered
                      // and the trigger only renders for people who
                      // are actually allowed to see the names.
                      // Task #452: additionally gated on
                      // `hiddenByExtra > 0` (count exceeds the inline
                      // sample) — the chip tooltip already lists every
                      // hider's name + timestamp inline for the common
                      // 1–3 case, so the click-through popover is only
                      // worth surfacing as a "+N more" affordance when
                      // the full list outgrows the sample.
                      <HiddenBySharedChipPopover
                        viewName={v.name}
                        count={hiddenByCount}
                        enabled={showHiddenByHint}
                        // Task #971: per-row Edit / Delete chip links
                        // are author-only; peer org admins still drill
                        // into the names + reasons but don't get the
                        // mutate affordance.
                        canManage={isAuthor}
                        onEditChip={
                          isAuthor
                            ? () => editSharedChipFromReason(v)
                            : undefined
                        }
                        onDeleteChip={
                          isAuthor ? () => deleteSavedView(v) : undefined
                        }
                      />
                    )}
                    {isShared && (
                      <button
                        type="button"
                        onClick={() =>
                          sharedPrefMut.mutate({ name: v.name, pinned: !isPinned })
                        }
                        disabled={sharedPrefMut.isPending}
                        className="px-1.5 py-1 text-muted-foreground hover:text-foreground border-l border-inherit"
                        title={
                          isPinned
                            ? `Unpin "${v.name}" — it will fall back to its shared position.`
                            : `Pin "${v.name}" to the front of your chip row.`
                        }
                        data-testid={`button-${isPinned ? "unpin" : "pin"}-saved-view-${v.name}`}
                        aria-label={
                          isPinned
                            ? `Unpin shared view ${v.name}`
                            : `Pin shared view ${v.name}`
                        }
                      >
                        {isPinned
                          ? <PinOff className="h-3 w-3" />
                          : <Pin className="h-3 w-3" />}
                      </button>
                    )}
                    {isShared && (
                      // Task #451: the chip's Hide button now opens a
                      // small popover so the hider can optionally tag
                      // the soft-hide with a one-line "why" the
                      // author can see in the existing drill-down.
                      // The textarea is OPTIONAL — Skip (or Hide
                      // with an empty field) preserves the original
                      // one-click hide behaviour.
                      <HideSharedChipPopover
                        viewName={v.name}
                        disabled={sharedPrefMut.isPending}
                        onConfirm={(hideReason) =>
                          sharedPrefMut.mutate({
                            name: v.name,
                            hidden: true,
                            hideReason,
                          })
                        }
                      />
                    )}
                    {isShared && isAuthor && (() => {
                      // Per-chip "notify me when admins hide this"
                      // toggle (Task #404). Author-only — the chip
                      // controls only render the button when the
                      // caller is the chip's original author so a
                      // peer admin can't see (or click) a control
                      // that does nothing for them. Defaults to "on"
                      // when the server hasn't returned the flag
                      // yet (legacy LS payload mid-hydrate) so the
                      // first click correctly opts the author out.
                      const notifyOn = v.notifyOnHide !== false;
                      return (
                        <button
                          type="button"
                          onClick={() =>
                            notifyOnHideMut.mutate({
                              name: v.name,
                              notifyOnHide: !notifyOn,
                            })
                          }
                          disabled={notifyOnHideMut.isPending}
                          className="px-1.5 py-1 text-muted-foreground hover:text-foreground border-l border-inherit"
                          title={
                            notifyOn
                              ? `Stop being notified when other admins hide "${v.name}".`
                              : `Get a heads-up when other admins hide "${v.name}".`
                          }
                          data-testid={`button-${notifyOn ? "mute" : "unmute"}-hide-notify-${v.name}`}
                          aria-label={
                            notifyOn
                              ? `Mute hide notifications for shared view ${v.name}`
                              : `Enable hide notifications for shared view ${v.name}`
                          }
                          aria-pressed={!notifyOn}
                        >
                          {notifyOn
                            ? <Bell className="h-3 w-3" />
                            : <BellOff className="h-3 w-3" />}
                        </button>
                      );
                    })()}
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => deleteSavedView(v)}
                        className="px-1.5 py-1 text-muted-foreground hover:text-destructive border-l border-inherit"
                        title={
                          isShared
                            ? `Remove shared view "${v.name}" from your org.`
                            : `Delete view "${v.name}"`
                        }
                        data-testid={`button-delete-saved-view-${v.name}`}
                        aria-label={
                          isShared
                            ? `Remove shared view ${v.name}`
                            : `Delete view ${v.name}`
                        }
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                );
              });
              })()}
              {hiddenSharedCount > 0 && (
                // Task #318: subtle entry point next to the chip row
                // so admins remember they have shared chips parked
                // out of sight. Clicking it opens the Manage views
                // dialog and scrolls to the Hidden shared views
                // section so they can unhide one without hunting.
                <button
                  type="button"
                  onClick={() => openManageViewsDialog({ focusHiddenShared: true })}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                  title={`You've hidden ${hiddenSharedCount} shared view${hiddenSharedCount === 1 ? "" : "s"}. Click to restore from Manage views.`}
                  data-testid="button-show-hidden-shared-views"
                  data-count={hiddenSharedCount}
                  aria-label={`Show ${hiddenSharedCount} hidden shared view${hiddenSharedCount === 1 ? "" : "s"} in Manage views`}
                >
                  <EyeOff className="h-3 w-3" aria-hidden="true" />
                  {hiddenSharedCount} hidden
                </button>
              )}
            </div>
            );
          })()}
          <div className="flex flex-wrap items-end gap-3 pt-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="filter-sub-url" className="text-xs text-muted-foreground">
                URL contains
              </Label>
              <Input
                id="filter-sub-url"
                type="search"
                placeholder="e.g. acme.com/hooks"
                value={subUrlQuery}
                onChange={(e) => setSubUrlQuery(e.target.value)}
                className="h-8 w-64"
                data-testid="input-filter-sub-url"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="filter-min-mb" className="text-xs text-muted-foreground">
                Storage &gt; (MB)
              </Label>
              <Input
                id="filter-min-mb"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.1"
                placeholder="e.g. 10"
                value={minMb}
                onChange={(e) => setMinMb(e.target.value)}
                className="h-8 w-32"
                data-testid="input-filter-min-mb"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="filter-min-rows" className="text-xs text-muted-foreground">
                Rows &gt;
              </Label>
              <Input
                id="filter-min-rows"
                type="number"
                inputMode="numeric"
                min="0"
                step="1"
                placeholder="e.g. 100"
                value={minRows}
                onChange={(e) => setMinRows(e.target.value)}
                className="h-8 w-32"
                data-testid="input-filter-min-rows"
              />
            </div>
            {(
              subSort !== null ||
              minMb.trim() !== "" ||
              minRows.trim() !== "" ||
              subUrlQuery.trim() !== "" ||
              subPage !== 0 ||
              subPageSize !== DEFAULT_SUB_PAGE_SIZE
            ) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={resetSubsFilters}
                data-testid="button-reset-subs-filters"
              >
                <X className="h-4 w-4 mr-1" />
                Reset filters
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={async () => {
                const url = typeof window !== "undefined" ? window.location.href : "";
                try {
                  if (navigator?.clipboard?.writeText) {
                    await navigator.clipboard.writeText(url);
                  } else {
                    const ta = document.createElement("textarea");
                    ta.value = url;
                    ta.setAttribute("readonly", "");
                    ta.style.position = "absolute";
                    ta.style.left = "-9999px";
                    document.body.appendChild(ta);
                    ta.select();
                    document.execCommand("copy");
                    document.body.removeChild(ta);
                  }
                  toast({
                    title: "Link copied",
                    description: `Link to this filtered view copied: ${url}`,
                  });
                } catch {
                  toast({
                    title: "Could not copy link",
                    description: "Copy the URL from your browser address bar instead.",
                    variant: "destructive",
                  });
                }
              }}
              data-testid="button-copy-subs-link"
            >
              <Copy className="h-3.5 w-3.5 mr-1" />
              Copy link
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={openSaveViewDialog}
              disabled={
                subSort === null && minMb.trim() === "" && minRows.trim() === ""
              }
              title={
                subSort === null && minMb.trim() === "" && minRows.trim() === ""
                  ? "Set a sort or threshold first, then save the view."
                  : activeView
                    ? `Already saved as "${activeView.name}". Save again to rename.`
                    : "Save the current sort + threshold under a name."
              }
              data-testid="button-save-subs-view"
            >
              <Bookmark className="h-3.5 w-3.5 mr-1" />
              {activeView ? "Save as…" : "Save view"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={setCurrentAsDefault}
              disabled={isDefaultActive}
              title={
                isDefaultActive
                  ? "The toolbar already matches your saved Default view."
                  : defaultView
                    ? "Replace your saved Default view with the current sort, filters, and page size."
                    : "Save the current sort, filters, and page size as your personal Default view."
              }
              data-testid="button-set-default-view"
            >
              <Bookmark className="h-3.5 w-3.5 mr-1" />
              {defaultView ? "Update default" : "Set as default"}
            </Button>
            {savedViews.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => openManageViewsDialog()}
                title="Rename or reorder your saved views, or restore hidden shared views."
                data-testid="button-manage-saved-views"
              >
                Manage views
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {subs.length === 0 && !subsQuery.isLoading ? (
            (() => {
              // Task #356: Active subscriptions persists filter state in
              // both the URL and localStorage, with the URL winning when
              // params are present. The foot-gun: an admin who bookmarks
              // a bare /admin/webhooks after previously saving a heavy
              // filter on the same device gets that filter silently
              // re-applied from LS, sees an empty table, and has no clue
              // why. When the empty state is filter-driven (subsTotal >
              // 0), surface a one-line banner naming the active filter
              // pieces and offer a one-click "Show all" that reuses the
              // same resetSubsFilters() the toolbar's Reset button calls,
              // so we don't drift between the two reset paths. When
              // subsTotal === 0 the table is genuinely empty (no
              // subscriptions exist yet) and we suppress the banner.
              const trimmedUrl = subUrlQuery.trim();
              const trimmedMb = minMb.trim();
              const trimmedRows = minRows.trim();
              const hasFilter =
                trimmedUrl !== "" || trimmedMb !== "" || trimmedRows !== "";
              const filterDriven = subsTotal > 0 && hasFilter;
              if (!filterDriven) {
                return (
                  <p
                    className="text-sm text-muted-foreground text-center py-8"
                    data-testid="text-subs-empty-state"
                  >
                    No subscriptions yet.
                  </p>
                );
              }
              const parts: string[] = [];
              if (trimmedUrl !== "") parts.push(`URL contains "${trimmedUrl}"`);
              if (trimmedMb !== "") parts.push(`min storage ${trimmedMb} MB`);
              if (trimmedRows !== "") parts.push(`min ${trimmedRows} rows`);
              const filterSummary = parts.join(", ");
              return (
                <div
                  className="flex flex-col items-center gap-3 py-8 px-4"
                  data-testid="block-subs-filter-hidden-banner"
                >
                  <div
                    className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                    role="status"
                  >
                    <AlertTriangle
                      className="h-4 w-4 flex-shrink-0"
                      aria-hidden="true"
                    />
                    <span data-testid="text-subs-filter-hidden-summary">
                      {`${subsTotal} subscription${subsTotal === 1 ? "" : "s"} hidden by your saved filter: ${filterSummary}.`}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7"
                      onClick={handleSubsBannerShowAll}
                      data-testid="button-subs-filter-show-all"
                    >
                      Show all
                    </Button>
                  </div>
                  <p
                    className="text-sm text-muted-foreground text-center"
                    data-testid="text-subs-empty-state"
                  >
                    No subscriptions match the current filters.
                  </p>
                </div>
              );
            })()
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th
                      className="text-left font-medium px-4 py-2"
                      aria-sort={
                        subSort === "url_asc"
                          ? "ascending"
                          : subSort === "url_desc"
                          ? "descending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        onClick={toggleUrlSort}
                        className="inline-flex items-center gap-1 uppercase text-xs font-medium text-muted-foreground hover:text-foreground"
                        title={
                          subSort === "url_asc"
                            ? "Sorted by URL (A → Z). Click to sort Z → A."
                            : subSort === "url_desc"
                            ? "Sorted by URL (Z → A). Click to clear sort."
                            : "Click to sort by URL alphabetically."
                        }
                        data-testid="button-sort-webhook-url"
                        data-sort={subSort === "url_asc" || subSort === "url_desc" ? subSort : "none"}
                      >
                        URL
                        {subSort === "url_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : subSort === "url_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th
                      className="text-left font-medium px-4 py-2"
                      aria-sort={
                        subSort === "branch_asc"
                          ? "ascending"
                          : subSort === "branch_desc"
                          ? "descending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        onClick={toggleBranchSort}
                        className="inline-flex items-center gap-1 uppercase text-xs font-medium text-muted-foreground hover:text-foreground"
                        title={
                          subSort === "branch_asc"
                            ? "Grouped org-wide first, then branches A → Z. Click to flip to Z → A (org-wide last)."
                            : subSort === "branch_desc"
                            ? "Grouped org-wide last, branches Z → A. Click to clear sort."
                            : "Click to group org-wide rows and sort branch rows by name."
                        }
                        data-testid="button-sort-webhook-branch"
                        data-sort={subSort === "branch_asc" || subSort === "branch_desc" ? subSort : "none"}
                      >
                        Branch
                        {subSort === "branch_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : subSort === "branch_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th
                      className="text-left font-medium px-4 py-2"
                      aria-sort={
                        subSort === "events_asc"
                          ? "ascending"
                          : subSort === "events_desc"
                          ? "descending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        onClick={toggleEventsSort}
                        className="inline-flex items-center gap-1 uppercase text-xs font-medium text-muted-foreground hover:text-foreground"
                        title={
                          subSort === "events_asc"
                            ? "Sorted by event count (fewest first). Click to sort most first."
                            : subSort === "events_desc"
                            ? "Sorted by event count (most first). Click to clear sort."
                            : "Click to sort by number of subscribed events."
                        }
                        data-testid="button-sort-webhook-events"
                        data-sort={subSort === "events_asc" || subSort === "events_desc" ? subSort : "none"}
                      >
                        Events
                        {subSort === "events_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : subSort === "events_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th
                      className="text-right font-medium px-4 py-2"
                      title="Approximate bytes currently held by this subscription's un-purged delivery rows (response body + headers), and how many delivery rows make up that total. A large size with few rows usually means one giant payload from a misbehaving partner; a smaller size with many rows is a chatty partner that may need shorter retention."
                      aria-sort={
                        subSort === "bytes_desc" || subSort === "rows_desc"
                          ? "descending"
                          : subSort === "bytes_asc" || subSort === "rows_asc"
                          ? "ascending"
                          : "none"
                      }
                    >
                      <button
                        type="button"
                        onClick={toggleStorageSort}
                        className="inline-flex items-center gap-1 ml-auto uppercase text-xs font-medium text-muted-foreground hover:text-foreground"
                        title={
                          subSort === "bytes_desc"
                            ? "Sorted by storage (largest first). Click to sort smallest first."
                            : subSort === "bytes_asc"
                            ? "Sorted by storage (smallest first). Click to sort by row count (largest first)."
                            : subSort === "rows_desc"
                            ? "Sorted by row count (largest first). Click to sort smallest first."
                            : subSort === "rows_asc"
                            ? "Sorted by row count (smallest first). Click to clear sort."
                            : "Click to sort by storage (largest first)."
                        }
                        data-testid="button-sort-webhook-storage"
                        data-sort={
                          subSort === "bytes_desc" || subSort === "bytes_asc" ||
                          subSort === "rows_desc" || subSort === "rows_asc"
                            ? subSort
                            : "none"
                        }
                      >
                        Storage
                        {subSort === "rows_desc" || subSort === "rows_asc" ? (
                          <span className="text-[10px] normal-case text-muted-foreground">(rows)</span>
                        ) : null}
                        {subSort === "bytes_desc" || subSort === "rows_desc" ? (
                          <ArrowDown className="h-3 w-3" />
                        ) : subSort === "bytes_asc" || subSort === "rows_asc" ? (
                          <ArrowUp className="h-3 w-3" />
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                    <th className="text-right font-medium px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {subs.map((s) => {
                    const events = s.event_types ?? s.eventTypes ?? [];
                    // Transient highlight when a peer admin just touched
                    // this row (Task #323). Cleared automatically by the
                    // setTimeout in the SSE handler so the tint doesn't
                    // linger on a long-lived tab. s.id is a JS number
                    // thanks to the global BIGINT parser in lib/db, so
                    // it lines up with the number-keyed Map directly.
                    const recentChange = recentlyChangedSubs.get(s.id);
                    const rowHighlight = recentChange === "deleted"
                      ? "bg-red-50 dark:bg-red-950/40 transition-colors"
                      : recentChange === "purged"
                      // Purges (Task #475) reuse the red tint used for
                      // disable — the row is about to vanish on the
                      // next refetch so the colour only flashes briefly.
                      ? "bg-red-50 dark:bg-red-950/40 transition-colors"
                      : recentChange === "created"
                      ? "bg-emerald-50 dark:bg-emerald-950/40 transition-colors"
                      : recentChange === "updated"
                      // Amber tints the row when a peer admin just edited
                      // an existing subscription (Task #374) — distinct
                      // from the green "new" and red "removed" tints so
                      // admins can see at a glance which kind of change
                      // just happened in a busy table.
                      ? "bg-amber-50 dark:bg-amber-950/40 transition-colors"
                      : "";
                    // Soft-deleted subscriptions stay in the table (so
                    // admins can see what was recently disabled and so
                    // the realtime "deleted" tint has somewhere to land
                    // — see the e2e in webhook-subs-realtime-two-admins
                    // .spec.ts) but they aren't actually delivering any
                    // events. Without a clear visual signal admins can
                    // mistake a disabled row for an active one and
                    // wonder why their "test" never fires. We tag the
                    // row with a "Disabled" badge, mute the row text,
                    // and disable the per-row "Send test" / "Delete"
                    // buttons so a click can't no-op against a row
                    // that's already gone (Task #412). The DB column
                    // is `active`; older shapes used is_active/isActive,
                    // both are accepted. Default true so any row that
                    // omits the field (defensive) is treated as live.
                    const isDisabled =
                      (s.active ?? s.is_active ?? s.isActive ?? true) === false;
                    const disabledRowClass = isDisabled
                      ? "opacity-60 text-muted-foreground"
                      : "";
                    return (
                      <tr
                        key={s.id}
                        className={`border-t ${rowHighlight} ${disabledRowClass}`}
                        data-testid={`row-webhook-${s.id}`}
                        data-recent-change={recentChange ?? undefined}
                        data-active={isDisabled ? "false" : "true"}
                      >
                        <td className="px-4 py-2 font-mono text-xs break-all">
                          <div className="flex flex-wrap items-center gap-2">
                            <span>{s.url}</span>
                            {isDisabled ? (
                              <Badge
                                variant="secondary"
                                className="text-[10px] uppercase tracking-wide font-semibold border border-muted-foreground/30 bg-muted text-muted-foreground"
                                data-testid={`badge-webhook-disabled-${s.id}`}
                                title="This subscription is disabled and is not delivering events."
                              >
                                Disabled
                              </Badge>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-2" data-testid={`cell-webhook-branch-${s.id}`}>
                          <BranchCell branchId={s.branch_id} branches={branches} />
                        </td>
                        <td className="px-4 py-2">
                          <div className="flex flex-wrap gap-1">
                            {events.map((e) => (
                              <Badge key={e} variant="outline" className="text-xs">{e}</Badge>
                            ))}
                          </div>
                        </td>
                        <td
                          className="px-4 py-2 text-right whitespace-nowrap font-mono text-xs"
                          data-testid={`cell-webhook-bytes-${s.id}`}
                          title="Approximate bytes held by this subscription's un-purged delivery rows, and the number of delivery rows that make up that total."
                        >
                          {formatBytes(Number(s.bytes_held ?? s.bytesHeld ?? 0))}
                          {" · "}
                          <span data-testid={`cell-webhook-rows-${s.id}`}>
                            {Number(s.delivery_rows ?? s.deliveryRows ?? 0).toLocaleString()} row
                            {Number(s.delivery_rows ?? s.deliveryRows ?? 0) === 1 ? "" : "s"}
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          <div className="flex items-center justify-end gap-1">
                            {/* Task #507: per-subscription on-call snooze.
                                Hidden on disabled rows because a disabled
                                sub doesn't deliver and so can't generate
                                pages. */}
                            {!isDisabled ? (
                              <DeliveryAlertSnoozeControl
                                subscriptionId={Number(s.id)}
                                state={deliveryAlertStateById.get(Number(s.id)) ?? null}
                                onSnooze={(hours) =>
                                  snoozeDeliveryAlertMutation.mutate({
                                    subscriptionId: Number(s.id),
                                    hours,
                                  })
                                }
                                onUnsnooze={() =>
                                  unsnoozeDeliveryAlertMutation.mutate({
                                    subscriptionId: Number(s.id),
                                  })
                                }
                                isMutating={
                                  (snoozeDeliveryAlertMutation.isPending
                                    && snoozeDeliveryAlertMutation.variables?.subscriptionId === Number(s.id))
                                  || (unsnoozeDeliveryAlertMutation.isPending
                                    && unsnoozeDeliveryAlertMutation.variables?.subscriptionId === Number(s.id))
                                }
                              />
                            ) : null}
                            <Link href={`/admin/webhooks/${s.id}`}>
                              <Button
                                size="sm"
                                variant="ghost"
                                data-testid={`button-view-webhook-${s.id}`}
                              >
                                View deliveries <ChevronRight className="h-4 w-4 ml-1" />
                              </Button>
                            </Link>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => onClickSendTest(s)}
                              disabled={
                                isDisabled
                                || (sendTest.isPending && sendTest.variables?.sub.id === s.id)
                              }
                              title={isDisabled
                                ? "This subscription is disabled and won't deliver test events."
                                : undefined}
                              data-testid={`button-test-webhook-${s.id}`}
                            >
                              <Send className="h-4 w-4 mr-1" />
                              {sendTest.isPending && sendTest.variables?.sub.id === s.id ? "Sending..." : "Send test"}
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setHistoryTarget(s)}
                              title="Show recent edits to this subscription's URL, event types, or active flag."
                              data-testid={`button-history-webhook-${s.id}`}
                            >
                              <Clock className="h-4 w-4" />
                            </Button>
                            {canEditSubscription(s) ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => onClickEdit(s)}
                                title="Edit this subscription's URL, event types, or active flag."
                                data-testid={`button-edit-webhook-${s.id}`}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                            ) : null}
                            {isDisabled ? (
                              // Task #476 — flip the destructive trash
                              // affordance into a one-click "Re-enable"
                              // for rows the admin (or a teammate)
                              // already disabled. Recreating the row
                              // would mint a new id + secret and
                              // orphan its delivery history; PATCHing
                              // active=true reuses the existing row.
                              //
                              // Task #475 also adds a "Remove
                              // permanently" affordance next to it
                              // for admins who want to purge the row
                              // (and its delivery history) instead of
                              // re-enabling — the soft-delete Trash
                              // button is intentionally not rendered
                              // for disabled rows (it would no-op).
                              <>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => reactivate.mutate(s.id)}
                                  disabled={
                                    reactivate.isPending
                                    && reactivate.variables === s.id
                                  }
                                  title="Re-enable this subscription so it starts delivering events again."
                                  data-testid={`button-reactivate-webhook-${s.id}`}
                                >
                                  <RotateCcw className="h-4 w-4" />
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setPurgeTarget(s)}
                                  disabled={
                                    purge.isPending && purge.variables === s.id
                                  }
                                  title="Permanently delete this disabled subscription and its delivery history."
                                  data-testid={`button-purge-webhook-${s.id}`}
                                  className="text-destructive hover:text-destructive"
                                >
                                  Remove permanently
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => remove.mutate(s.id)}
                                disabled={remove.isPending}
                                data-testid={`button-delete-webhook-${s.id}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {subsFilteredTotal > 0 && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t text-sm"
              data-testid="block-subs-pagination"
            >
              <div className="flex items-center gap-2 text-muted-foreground">
                <span data-testid="text-subs-page-range">
                  {subPageStart}–{subPageEnd} of {subsFilteredTotal}
                </span>
                <span className="text-xs">·</span>
                <Label htmlFor="select-subs-page-size" className="text-xs">
                  Rows per page
                </Label>
                <select
                  id="select-subs-page-size"
                  value={subPageSize}
                  onChange={(e) => setSubPageSize(Number(e.target.value))}
                  className="h-8 rounded-md border bg-background px-2 text-xs"
                  data-testid="select-subs-page-size"
                >
                  {SUB_PAGE_SIZE_OPTIONS.map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSubPage(0)}
                  disabled={subPage === 0 || subsQuery.isFetching}
                  data-testid="button-subs-page-first"
                >
                  « First
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSubPage((p) => Math.max(0, p - 1))}
                  disabled={subPage === 0 || subsQuery.isFetching}
                  data-testid="button-subs-page-prev"
                >
                  ‹ Prev
                </Button>
                <span
                  className="text-xs text-muted-foreground tabular-nums"
                  data-testid="text-subs-page-indicator"
                >
                  Page {subPage + 1} of {subTotalPages}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSubPage((p) => Math.min(subTotalPages - 1, p + 1))}
                  disabled={subPage >= subTotalPages - 1 || subsQuery.isFetching}
                  data-testid="button-subs-page-next"
                >
                  Next ›
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSubPage(subTotalPages - 1)}
                  disabled={subPage >= subTotalPages - 1 || subsQuery.isFetching}
                  data-testid="button-subs-page-last"
                >
                  Last »
                </Button>
              </div>
            </div>
          )}
        </CardContent>
        {/* Task #475 — confirmation gate for the per-row
            "Remove permanently" affordance on disabled rows.
            Hard-deletes the subscription and its delivery
            history; the soft-delete Trash button uses an
            inline mutation, but a purge is irreversible so it
            requires explicit confirmation. */}
        <AlertDialog
          open={purgeTarget !== null}
          onOpenChange={(open) => {
            if (purge.isPending) return;
            if (!open) setPurgeTarget(null);
          }}
        >
          <AlertDialogContent
            data-testid="dialog-confirm-purge-webhook"
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                Permanently remove this subscription?
              </AlertDialogTitle>
              <AlertDialogDescription
                data-testid="text-confirm-purge-webhook-description"
              >
                {purgeTarget
                  ? `The subscription for ${purgeTarget.url} and all of its delivery history will be deleted forever. This cannot be undone.`
                  : ""}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel
                disabled={purge.isPending}
                data-testid="button-cancel-purge-webhook"
              >
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  if (!purgeTarget) return;
                  purge.mutate(purgeTarget.id);
                }}
                disabled={purge.isPending}
                data-testid="button-confirm-purge-webhook"
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {purge.isPending ? "Removing…" : "Yes, remove forever"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </Card>

      {/* Task #461 — bulk "notify on hide" pane. Lists every shared
          chip the caller authored so they can select-all / clear-all
          / multi-select and flip the heads-up preference on all of
          them in a single round-trip. Hidden when the caller hasn't
          authored any shared chips because the pane would otherwise
          render an empty body and add visual noise. Branch admins
          who DO author shared chips still see this — author identity
          is the gate, not role. The user-level default switch sits
          at the top of the same card so an author can flip the
          default to OFF (so future chips they publish start muted)
          and then bulk-mute the existing chips in one place. */}
      {(() => {
        const authoredShared = savedViews.filter(
          (v) => (v.scope ?? "user") === "org"
            && !!user?.id && v.authorUserId === user.id,
        );
        if (authoredShared.length === 0) return null;
        return (
          <NotifyOnHidePane
            chips={authoredShared}
            defaultOn={
              notifyOnHideDefaultQuery.data?.notifyOnHide ?? true
            }
            defaultLoading={notifyOnHideDefaultQuery.isLoading}
            onChangeDefault={(v) => notifyOnHideDefaultMut.mutate(v)}
            onApplyBulk={(names, notifyOnHide) =>
              notifyOnHideBulkMut.mutate({ names, notifyOnHide })
            }
            applyPending={notifyOnHideBulkMut.isPending}
            defaultPending={notifyOnHideDefaultMut.isPending}
          />
        );
      })()}

      {/* Task #315 — recoverable audit trail of recent shared-view
          edits/deletes. Toasts (Task #311) cover the "happening right
          now" case but vanish on dismiss/offline; this panel lets any
          admin look back at the last N changes without having to ask
          the editor directly. Includes the caller's own events on
          purpose — it's an audit log, not a notification feed. */}
      <Card data-testid="card-shared-view-history">
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <CardTitle>Recent shared-view changes</CardTitle>
              {/* Task #497 — when the realtime push channel drops, the
                  panel falls back to the 60s REST poll. The data still
                  catches up but for up to a minute the card LOOKS live
                  while it isn't, so an admin can reasonably assume "no
                  new row = no peer activity" and double-edit a shared
                  view someone else just touched. Surface a small
                  "Reconnecting…" badge whenever `sharedSseConnected`
                  is false; it clears the moment the SSE re-attaches
                  (the `ready` listener flips the state back to true). */}
              {!sharedSseConnected && (
                <Badge
                  variant="outline"
                  className="gap-1 text-xs"
                  title="Live updates are temporarily offline. The panel is still refreshing every 60 seconds in the background."
                  data-testid="badge-shared-view-history-realtime-offline"
                >
                  <RotateCw className="h-3 w-3 animate-spin" aria-hidden="true" />
                  Reconnecting…
                </Badge>
              )}
            </div>
            <CardDescription>
              {auditHistoryQuery.isLoading
                ? "Loading recent changes…"
                : combinedAuditEvents.length === 0
                ? (hasAnyHistoryFilter
                  ? "No shared-view changes match your filters."
                  : "No shared-view changes yet.")
                : `Showing the ${combinedAuditEvents.length} most recent change${combinedAuditEvents.length === 1 ? "" : "s"}${hasAnyHistoryFilter ? " matching your filters" : " across your org"}.`}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {/* Task #416 — download every event matching the active
                filter set (not just the visible page) as a CSV. The
                server route mirrors the same filter-parsing code as
                the JSON list endpoint so the file admins receive
                lines up exactly with what the panel is showing.
                Disabled while the panel itself is still loading so
                we don't fire a streaming export against a request
                state the user hasn't seen yet. */}
            <Button
              size="sm"
              variant="outline"
              disabled={auditHistoryQuery.isLoading || historyDownloading}
              onClick={async () => {
                setHistoryDownloading(true);
                try {
                  const params = new URLSearchParams();
                  params.set("includeSelf", "1");
                  if (activeHistoryFilters.actorUserId !== null) {
                    params.set("actorUserId", String(activeHistoryFilters.actorUserId));
                  }
                  if (activeHistoryFilters.viewName.length > 0) {
                    params.set("viewName", activeHistoryFilters.viewName);
                  }
                  if (activeHistoryFilters.action !== "all") {
                    params.set("action", activeHistoryFilters.action);
                  }
                  // Task #481 — date-range bounds. Same conversion as
                  // the JSON list path so the CSV honours the exact
                  // window the panel is showing; an empty range
                  // (matched zero rows) still downloads as a header-
                  // only file thanks to the route's pre-write of the
                  // header row.
                  const fromStamp = dateInputToBoundary(activeHistoryFilters.from, "start");
                  if (fromStamp !== null) params.set("afterCreatedAt", fromStamp);
                  const toStamp = dateInputToBoundary(activeHistoryFilters.to, "end");
                  if (toStamp !== null) params.set("beforeCreatedAt", toStamp);
                  const res = await authFetch(
                    `${API}/public-api/webhooks/saved-views/events.csv?${params.toString()}`,
                  );
                  if (!res.ok) {
                    // Try to surface the JSON error shape the route
                    // returns on auth failures; fall back to the
                    // status code if the body isn't JSON (the
                    // happy-path response is text/csv, not JSON).
                    let msg = `Download failed (${res.status})`;
                    try {
                      const body = await res.json();
                      if (body && typeof body.error === "string") {
                        msg = body.error;
                      }
                    } catch { /* not JSON */ }
                    throw new Error(msg);
                  }
                  const blob = await res.blob();
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  // Same date-stamped filename the server sets via
                  // Content-Disposition; we re-derive it here so
                  // browsers that fall back to the link's download
                  // attribute still get the dated name.
                  const stamp = new Date().toISOString().slice(0, 10);
                  a.download = `shared-view-events-${stamp}.csv`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                } catch (e) {
                  toast({
                    title: "Couldn't export CSV",
                    description: (e as Error).message,
                    variant: "destructive",
                  });
                } finally {
                  setHistoryDownloading(false);
                }
              }}
              data-testid="button-shared-view-history-download-csv"
            >
              <Download className="h-4 w-4 mr-1" />
              {historyDownloading ? "Preparing…" : "Download CSV"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setHistoryError(null);
                setHistoryOlderPages([]);
                setHistoryHasMoreOlder(true);
                void qc.invalidateQueries({
                  queryKey: [
                    "public-api-webhooks-shared-view-events-history",
                    userIdForMigration,
                  ],
                });
                void qc.invalidateQueries({
                  queryKey: [
                    "public-api-webhooks-shared-view-events-actors",
                    userIdForMigration,
                  ],
                });
              }}
              disabled={auditHistoryQuery.isFetching}
              data-testid="button-shared-view-history-refresh"
            >
              <RotateCw className={`h-4 w-4 mr-1 ${auditHistoryQuery.isFetching ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-2">
          {/* Task #358 — filter controls. Editor dropdown sources its
              options from the org's distinct event actors so admins
              who haven't logged any shared-view events don't appear.
              View-name input is a debounced substring match. The
              action toggle lets admins narrow to "only deletes" when
              auditing accidental removals or "only updates" when
              chasing churn on a specific shared chip. */}
          <div
            className="flex flex-wrap items-end gap-2 pb-1"
            data-testid="row-shared-view-history-filters"
          >
            <div className="flex flex-col gap-1 min-w-[10rem]">
              <Label htmlFor="shared-view-history-actor-filter" className="text-xs text-muted-foreground">
                Editor
              </Label>
              <Select
                value={historyFilters.actorUserId === null
                  ? "__all__"
                  : String(historyFilters.actorUserId)}
                onValueChange={(value) => {
                  setHistoryFilters((prev) => ({
                    ...prev,
                    actorUserId: value === "__all__" ? null : Number(value),
                  }));
                }}
                disabled={historyActorsQuery.isLoading}
              >
                <SelectTrigger
                  id="shared-view-history-actor-filter"
                  className="h-8 w-[12rem]"
                  data-testid="select-shared-view-history-actor"
                >
                  <SelectValue placeholder="All editors" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all__" data-testid="option-shared-view-history-actor-all">
                    All editors
                  </SelectItem>
                  {(historyActorsQuery.data?.actors ?? []).map((a) => {
                    const label = a.actorName?.trim()
                      || (a.actorUserId === userIdForMigration ? "You" : "Unknown");
                    return (
                      <SelectItem
                        key={a.actorUserId}
                        value={String(a.actorUserId)}
                        data-testid={`option-shared-view-history-actor-${a.actorUserId}`}
                      >
                        {label}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
              {auditFilterIgnored.actor && (
                <div
                  className="text-[11px] text-amber-600 dark:text-amber-500"
                  role="status"
                  data-testid="text-shared-view-history-actor-ignored"
                >
                  Filter ignored: invalid value
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1 min-w-[10rem] flex-1">
              <Label htmlFor="shared-view-history-name-filter" className="text-xs text-muted-foreground">
                View name contains
              </Label>
              <Input
                id="shared-view-history-name-filter"
                ref={historyViewNameInputRef}
                value={historyFilters.viewName}
                onChange={(e) => {
                  const v = e.target.value;
                  setHistoryFilters((prev) => ({ ...prev, viewName: v }));
                }}
                placeholder="e.g. Storage rollup"
                className="h-8"
                data-testid="input-shared-view-history-name"
              />
              {auditFilterIgnored.viewName && (
                <div
                  className="text-[11px] text-amber-600 dark:text-amber-500"
                  role="status"
                  data-testid="text-shared-view-history-name-ignored"
                >
                  Filter ignored: invalid value
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="shared-view-history-action-filter" className="text-xs text-muted-foreground">
                Action
              </Label>
              <Select
                value={historyFilters.action}
                onValueChange={(value) => {
                  const v: HistoryActionFilter =
                    value === "updated" || value === "deleted" ? value : "all";
                  setHistoryFilters((prev) => ({ ...prev, action: v }));
                }}
              >
                <SelectTrigger
                  id="shared-view-history-action-filter"
                  className="h-8 w-[8rem]"
                  data-testid="select-shared-view-history-action"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all" data-testid="option-shared-view-history-action-all">
                    All actions
                  </SelectItem>
                  <SelectItem value="updated" data-testid="option-shared-view-history-action-updated">
                    Updated
                  </SelectItem>
                  <SelectItem value="deleted" data-testid="option-shared-view-history-action-deleted">
                    Deleted
                  </SelectItem>
                </SelectContent>
              </Select>
              {auditFilterIgnored.action && (
                <div
                  className="text-[11px] text-amber-600 dark:text-amber-500"
                  role="status"
                  data-testid="text-shared-view-history-action-ignored"
                >
                  Filter ignored: invalid value
                </div>
              )}
            </div>
            {/* Task #481 — From / To date-range pickers. Inclusive on
                both ends (UTC start-of-day for "From", UTC end-of-day
                for "To"). The same active values feed both the panel
                and the Download CSV button so admins can scope a
                quarterly / weekly review window without post-
                processing the export in Excel. Either side can be
                left blank — "From" alone means "everything since X",
                "To" alone means "everything up to X". The browser's
                native date picker enforces YYYY-MM-DD; the query
                builder simply omits the param when the value is
                blank. We don't enforce From <= To here so an admin
                who picks a backwards range gets an empty result they
                can immediately understand and correct, rather than a
                disabled control they have to puzzle over. */}
            <div className="flex flex-col gap-1">
              <Label htmlFor="shared-view-history-from-filter" className="text-xs text-muted-foreground">
                From
              </Label>
              <Input
                id="shared-view-history-from-filter"
                type="date"
                value={historyFilters.fromDate}
                max={historyFilters.toDate || undefined}
                onChange={(e) => {
                  const v = e.target.value;
                  setHistoryFilters((prev) => ({ ...prev, fromDate: v }));
                }}
                className="h-8 w-[10rem]"
                data-testid="input-shared-view-history-from"
              />
              {auditFilterIgnored.from && (
                <div
                  className="text-[11px] text-amber-600 dark:text-amber-500"
                  role="status"
                  data-testid="text-shared-view-history-from-ignored"
                >
                  Filter ignored: invalid value
                </div>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="shared-view-history-to-filter" className="text-xs text-muted-foreground">
                To
              </Label>
              <Input
                id="shared-view-history-to-filter"
                type="date"
                value={historyFilters.toDate}
                min={historyFilters.fromDate || undefined}
                onChange={(e) => {
                  const v = e.target.value;
                  setHistoryFilters((prev) => ({ ...prev, toDate: v }));
                }}
                className="h-8 w-[10rem]"
                data-testid="input-shared-view-history-to"
              />
              {auditFilterIgnored.to && (
                <div
                  className="text-[11px] text-amber-600 dark:text-amber-500"
                  role="status"
                  data-testid="text-shared-view-history-to-ignored"
                >
                  Filter ignored: invalid value
                </div>
              )}
            </div>
            {hasAnyHistoryFilter && (
              <Button
                size="sm"
                variant="ghost"
                onClick={clearHistoryFilters}
                data-testid="button-shared-view-history-clear-filters"
              >
                Clear filters
              </Button>
            )}
          </div>
          {auditHistoryQuery.isError && (
            <div
              className="text-sm text-destructive"
              role="alert"
              data-testid="text-shared-view-history-error"
            >
              Couldn't load recent changes. Try Refresh.
            </div>
          )}
          {!auditHistoryQuery.isLoading && combinedAuditEvents.length === 0 && !auditHistoryQuery.isError && (
            <div
              className="text-sm text-muted-foreground"
              data-testid="text-shared-view-history-empty"
            >
              {hasAnyHistoryFilter
                ? "No matching changes. Try clearing a filter to broaden the list."
                : "When teammates edit or delete a shared view, the change will appear here."}
            </div>
          )}
          {combinedAuditEvents.length > 0 && (
            <ul
              className="divide-y divide-border rounded border"
              data-testid="list-shared-view-history"
            >
              {combinedAuditEvents.map((ev) => {
                const who = ev.actorName?.trim()
                  || (ev.actorUserId === userIdForMigration ? "You" : "Another admin");
                // Live chip lookup is only consulted on the legacy
                // (snapshot-less) "updated" path below — the snapshot
                // path doesn't need it. Computed once per row so we
                // don't search `savedViews` twice on legacy rows.
                const matchingChip = ev.action === "updated"
                  ? savedViews.find(
                      (v) => v.name === ev.viewName && (v.scope ?? "user") === "org",
                    )
                  : undefined;
                // Task #359: prefer the per-event snapshot for both the
                // "what changed" summary AND the Apply action — that way
                // clicking Apply on an OLDER row restores that exact
                // historical state instead of always landing on the
                // live chip's current values (the previous behaviour
                // made earlier rows feel redundant when the same view
                // was edited multiple times in a row). Legacy rows
                // without a snapshot fall back to the pre-#359 path:
                // omit the summary line and (for "updated") apply by
                // refetching the live chip; "deleted" stays
                // un-Applyable in that case because we have no filters
                // to restore.
                const snapshot = ev.snapshot ?? null;
                const priorInfo = auditPriorSnapshots.get(ev.id) ?? null;
                const priorSnapshot = priorInfo?.prior ?? null;
                // Task #445 / #950 — two reasons the diff for a
                // snapshot-bearing row might be missing, surfaced as
                // mutually-exclusive hints so the admin knows what
                // (if anything) to do next:
                //
                //   * `priorMaybeOnDeeperPage` ("From earlier") fires
                //     while there could still be older history to
                //     fetch. Whether or not an older event for this
                //     view already sits in the loaded window doesn't
                //     matter — if the only in-window prior is a
                //     legacy snapshot-less row, the next page might
                //     still bring a snapshotted ancestor that lets
                //     us draw the diff. Concrete action: click
                //     "Load older". Once the prior arrives,
                //     `priorSnapshot` becomes non-null and the pill
                //     retires on its own.
                //   * `priorIsLegacySnapshotless` ("Pre-snapshot
                //     prior") only fires AFTER we've exhausted the
                //     server's older history. If `prior` is still
                //     null at that point but at least one older
                //     same-view event is in window, the immediately
                //     preceding edit predated per-event snapshots
                //     (typically a pre-#359 row that backfill
                //     couldn't recover). Load older won't help —
                //     the hint is honest about that limitation.
                //
                // The two gates are disjoint by construction: the
                // boundary hint requires `historyHasMoreOlder`, the
                // legacy hint requires the inverse. As pages stream
                // in, a row can degrade from boundary → legacy if
                // deeper history surfaces no snapshotted prior, or
                // disappear entirely once a snapshotted prior is
                // found.
                const priorMaybeOnDeeperPage =
                  snapshot !== null
                  && priorSnapshot === null
                  && historyHasMoreOlder;
                const priorIsLegacySnapshotless =
                  snapshot !== null
                  && priorSnapshot === null
                  && !historyHasMoreOlder
                  && (priorInfo?.hasOlderInWindow ?? false);
                const snapshotFieldEntries = snapshot
                  ? buildSnapshotFieldEntries(snapshot, priorSnapshot)
                  : [];
                // Build a synthetic SavedView from the snapshot so
                // applySavedView (which knows nothing about audit
                // events) can consume the same shape it would receive
                // from a live chip click. Scope/name borrowed from
                // the event so the chip-active highlight in the chip
                // row tracks correctly after restore.
                const restoreFromSnapshot = () => {
                  if (!snapshot) return;
                  const synthetic: SavedView = {
                    name: ev.viewName,
                    subSort: snapshot.subSort,
                    minMb: snapshot.minMb,
                    minRows: snapshot.minRows,
                    subUrlQuery: snapshot.subUrlQuery,
                    scope: "org",
                  };
                  applySavedView(synthetic);
                  toast({
                    title: `Restored ${ev.viewName} from ${formatHistoryRelative(ev.createdAt)}`,
                  });
                };
                return (
                  <li
                    key={ev.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
                    data-testid={`row-shared-view-history-${ev.id}`}
                  >
                    <Badge
                      variant={ev.action === "deleted" ? "destructive" : "secondary"}
                      data-testid={`badge-shared-view-history-action-${ev.id}`}
                    >
                      {ev.action === "deleted" ? "Deleted" : "Updated"}
                    </Badge>
                    <span
                      className="font-medium truncate max-w-[24rem]"
                      title={ev.viewName}
                      data-testid={`text-shared-view-history-name-${ev.id}`}
                    >
                      {ev.viewName}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      by {who}
                    </span>
                    <span
                      className="text-sm text-muted-foreground"
                      title={new Date(ev.createdAt).toLocaleString()}
                      data-testid={`text-shared-view-history-when-${ev.id}`}
                    >
                      {formatHistoryRelative(ev.createdAt)}
                    </span>
                    <div className="ml-auto">
                      {snapshot ? (
                        // Snapshot present — Apply restores THIS row's
                        // exact filters in one click, regardless of
                        // whether the live shared chip still exists
                        // (so deleted rows are restorable too).
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={restoreFromSnapshot}
                          data-testid={`button-shared-view-history-apply-${ev.id}`}
                        >
                          Apply
                        </Button>
                      ) : ev.action === "updated" ? (
                        matchingChip ? (
                          // Legacy snapshot-less "updated" row: fall
                          // back to the pre-#359 behaviour and apply
                          // the live chip after a refetch.
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              qc
                                .invalidateQueries({ queryKey: ["public-api-webhooks-saved-views"] })
                                .finally(() => {
                                  const fresh = (
                                    qc.getQueryData<{ rows: SavedView[] }>([
                                      "public-api-webhooks-saved-views",
                                      userIdForMigration,
                                    ])?.rows ?? savedViews
                                  ).find(
                                    (v) =>
                                      v.name === ev.viewName
                                      && (v.scope ?? "user") === "org",
                                  );
                                  if (fresh) applySavedView(fresh);
                                });
                            }}
                            data-testid={`button-shared-view-history-apply-${ev.id}`}
                          >
                            Apply
                          </Button>
                        ) : (
                          // Legacy row AND the chip is gone — keep the
                          // row visible for the audit trail but
                          // disable Apply rather than silently omit
                          // it; admins should know why nothing
                          // happens when they expected to click.
                          <Button
                            size="sm"
                            variant="outline"
                            disabled
                            title="This shared view is no longer available."
                            data-testid={`button-shared-view-history-apply-${ev.id}-disabled`}
                          >
                            Apply
                          </Button>
                        )
                      ) : null}
                    </div>
                    {snapshot && ev.snapshotInferredFromHistory === true && (
                      // Task #941: the live-chip approximation that
                      // Task #435 originally stamped on this row has
                      // been replaced by the server with the most
                      // recent REAL (event-time) snapshot from before
                      // this row, so the filter values shown are the
                      // ones that were actually live around this edit
                      // — not "what's configured right now". A calmer
                      // slate badge (vs. the amber "Approximated"
                      // below) signals to admins that the values are
                      // attested historical state, not a guess. The
                      // server guarantees `snapshotIsBackfilled` is
                      // false on the same row so this branch and the
                      // amber branch below are mutually exclusive.
                      <Badge
                        variant="outline"
                        className="border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-600 dark:bg-slate-900/40 dark:text-slate-200"
                        title="Filters inferred from the audit log — this row pre-dates per-event snapshots, but a real edit recorded around the same time was used to recover the filter values that were live at that moment."
                        data-testid={`badge-shared-view-history-inferred-${ev.id}`}
                      >
                        Inferred from history
                      </Badge>
                    )}
                    {snapshot && ev.snapshotIsBackfilled === true && (
                      // Task #439: the snapshot for this row was NOT
                      // captured at the moment of the edit — it was
                      // back-filled from the live shared view's
                      // CURRENT filters by the Task #435 one-shot
                      // migration, so the per-row diff summary AND
                      // the Apply behaviour are best-effort
                      // approximations that may have drifted from
                      // the actual edit-time filters. The badge sits
                      // next to the action/name/who metadata (not
                      // tucked inside the summary line below) so an
                      // admin sees the caveat BEFORE reading the
                      // summary it qualifies. The `title` carries
                      // the longer-form explanation for hover; the
                      // visible label stays terse so it doesn't
                      // steal width on narrow viewports.
                      //
                      // Task #941 — this branch only fires for rows
                      // whose view has NO real (event-time) ancestor
                      // anywhere in the audit log; rows that COULD
                      // be recovered by the server's history walk
                      // surface the calmer "Inferred from history"
                      // pill above instead. The tooltip now also
                      // explicitly distinguishes the two cases so
                      // admins know why a row got one badge vs. the
                      // other.
                      <Badge
                        variant="outline"
                        className="border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
                        title="Filters approximated from the shared view's current values — this row pre-dates the per-event snapshot AND no earlier real edit exists in the audit log to recover the filters from, so the summary and Apply may not match the exact state at the moment of that edit."
                        data-testid={`badge-shared-view-history-backfilled-${ev.id}`}
                      >
                        Approximated
                      </Badge>
                    )}
                    {snapshot && (
                      // Compact filter summary lives on its own row
                      // beneath the metadata so it doesn't steal width
                      // from the badge / view name on narrower
                      // viewports. flex-basis-full forces a wrap
                      // inside the parent flex container.
                      //
                      // Changed fields render "old → new" inline so
                      // admins see the delta without comparing two
                      // summary strings. When the change is a blank ↔
                      // non-blank flip we swap the arrow for an
                      // "Added" / "Cleared" pill and dim the sentinel
                      // side, so filter add/remove pops more than a
                      // value-to-value retune.
                      <div
                        className="basis-full flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pl-1 text-xs text-muted-foreground"
                        data-testid={`text-shared-view-history-summary-${ev.id}`}
                      >
                        {priorMaybeOnDeeperPage && (
                          // Task #445 — boundary hint. Tooltip spells
                          // out the action so admins know the diff
                          // isn't really missing, the prior is just
                          // one page deeper.
                          <span
                            className="rounded-sm bg-sky-100 px-1 text-[10px] font-semibold uppercase tracking-wide text-sky-800 dark:bg-sky-900/40 dark:text-sky-200"
                            title="First edit shown for this view — click 'Load older' to see what changed."
                            data-testid={`badge-shared-view-history-prior-from-earlier-${ev.id}`}
                          >
                            From earlier
                          </span>
                        )}
                        {priorIsLegacySnapshotless && (
                          // Task #950 — legacy-prior hint. Distinct
                          // colour (slate) from the sky boundary pill
                          // so admins can see at a glance that "Load
                          // older" won't recover this diff: the prior
                          // is in window already, it just predates
                          // per-event snapshots. Phrasing is honest
                          // about the limitation rather than implying
                          // a fix is one click away.
                          <span
                            className="rounded-sm bg-slate-200 px-1 text-[10px] font-semibold uppercase tracking-wide text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            title="The previous edit for this view was recorded before per-event snapshots, so we can't show what changed."
                            data-testid={`badge-shared-view-history-prior-pre-snapshot-${ev.id}`}
                          >
                            Pre-snapshot prior
                          </span>
                        )}
                        {snapshotFieldEntries.map((entry, idx) => (
                          <Fragment key={entry.key}>
                            {idx > 0 && (
                              <span aria-hidden="true">·</span>
                            )}
                            {entry.changed && entry.priorLabel !== null ? (
                              <span
                                className="inline-flex flex-wrap items-baseline gap-x-1"
                                data-testid={`text-shared-view-history-field-${entry.key}-${ev.id}`}
                                data-changed="true"
                                data-transition={entry.transition ?? undefined}
                              >
                                {entry.transition === "added" ? (
                                  <span
                                    className="italic text-muted-foreground/60"
                                    data-testid={`text-shared-view-history-field-${entry.key}-${ev.id}-prior`}
                                  >
                                    {entry.priorLabel}
                                  </span>
                                ) : (
                                  <s
                                    className={
                                      entry.transition === "cleared"
                                        ? "text-muted-foreground"
                                        : "text-muted-foreground/70"
                                    }
                                    data-testid={`text-shared-view-history-field-${entry.key}-${ev.id}-prior`}
                                  >
                                    {entry.priorLabel}
                                  </s>
                                )}
                                {entry.transition === "added" || entry.transition === "cleared" ? (
                                  <span
                                    className="rounded-sm bg-amber-100 px-1 text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
                                    data-testid={`text-shared-view-history-field-${entry.key}-${ev.id}-transition`}
                                  >
                                    {entry.transition === "added" ? "Added" : "Cleared"}
                                  </span>
                                ) : (
                                  <span aria-hidden="true">→</span>
                                )}
                                {entry.transition === "cleared" ? (
                                  <span
                                    className="italic text-muted-foreground/60"
                                    data-testid={`text-shared-view-history-field-${entry.key}-${ev.id}-current`}
                                  >
                                    {entry.currentLabel}
                                  </span>
                                ) : (
                                  <span
                                    className="font-medium text-amber-700 dark:text-amber-300"
                                    data-testid={`text-shared-view-history-field-${entry.key}-${ev.id}-current`}
                                  >
                                    {entry.currentLabel}
                                  </span>
                                )}
                              </span>
                            ) : (
                              <span
                                data-testid={`text-shared-view-history-field-${entry.key}-${ev.id}`}
                              >
                                {entry.currentLabel}
                              </span>
                            )}
                          </Fragment>
                        ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {historyError && (
            <div
              className="text-sm text-destructive"
              role="alert"
              data-testid="text-shared-view-history-load-older-error"
            >
              {historyError}
            </div>
          )}
          {combinedAuditEvents.length > 0 && (
            <div className="flex items-center justify-between pt-1">
              <div className="text-xs text-muted-foreground">
                Older changes are pruned automatically.
              </div>
              {historyHasMoreOlder && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => { void loadOlderHistory(); }}
                  disabled={historyLoadingOlder}
                  data-testid="button-shared-view-history-load-older"
                >
                  {historyLoadingOlder ? "Loading…" : "Load older"}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Recent deliveries</CardTitle>
            <CardDescription>
              {deliveriesQuery.isLoading
                ? "Loading deliveries..."
                : `Showing ${deliveries.length} of ${deliveriesQuery.data?.total ?? deliveries.length} matching deliver${(deliveriesQuery.data?.total ?? deliveries.length) === 1 ? "y" : "ies"}.`}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {(statusFilter !== "all" || eventFilter || urlFilter || branchFilter !== "any" || pageSize !== 50) && (
              <Button
                size="sm"
                variant="outline"
                onClick={resetDeliveryFilters}
                data-testid="button-reset-delivery-filters"
              >
                <X className="h-4 w-4 mr-1" />
                Reset filters
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                bulkRetry.mutate({
                  confirm: false,
                  mode: "ids",
                  ids: Array.from(selectedDeliveryIds),
                })
              }
              disabled={bulkRetry.isPending || selectedDeliveryIds.size === 0}
              data-testid="button-retry-selected"
            >
              <RotateCw className={`h-4 w-4 mr-1 ${bulkRetry.isPending ? "animate-spin" : ""}`} />
              {bulkRetry.isPending && bulkRetry.variables?.mode === "ids"
                ? "Retrying..."
                : `Retry selected (${selectedDeliveryIds.size})`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => bulkRetry.mutate({ confirm: false, mode: "filters" })}
              disabled={bulkRetry.isPending || deliveries.length === 0}
              data-testid="button-bulk-retry"
            >
              <RotateCw className={`h-4 w-4 mr-1 ${bulkRetry.isPending ? "animate-spin" : ""}`} />
              {bulkRetry.isPending && bulkRetry.variables?.mode === "filters"
                ? "Retrying..."
                : "Retry all matching"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 px-4 pt-2">
            <div className="space-y-1">
              <Label className="text-xs">Status</Label>
              <Select
                value={statusFilter}
                onValueChange={(v) => { setStatusFilter(v); setPageSize(50); }}
              >
                <SelectTrigger data-testid="select-delivery-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  <SelectItem value="delivered">Delivered</SelectItem>
                  <SelectItem value="failed">Failed</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Event type contains</Label>
              <Input
                value={eventFilter}
                onChange={(e) => { setEventFilter(e.target.value); setPageSize(50); }}
                placeholder="patient.created"
                data-testid="input-delivery-event"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">URL contains</Label>
              <Input
                value={urlFilter}
                onChange={(e) => { setUrlFilter(e.target.value); setPageSize(50); }}
                placeholder="example.com/hooks"
                data-testid="input-delivery-url"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Branch</Label>
              {isOrgAdmin ? (
                <Select
                  value={branchFilter}
                  onValueChange={(v) => { setBranchFilter(v); setPageSize(50); }}
                >
                  <SelectTrigger data-testid="select-delivery-branch">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">Any branch</SelectItem>
                    <SelectItem value="__all__">Org-wide subs only</SelectItem>
                    {(branchesQuery.data ?? []).map((b) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <div className="text-xs rounded-md border bg-muted/40 px-3 py-2 flex items-center gap-2">
                  <GitBranch className="h-3.5 w-3.5" />
                  {user?.branchName ?? "Your branch"}
                </div>
              )}
            </div>
          </div>

          {deliveries.length === 0 && !deliveriesQuery.isLoading ? (
            (() => {
              // Task #414: mirror the Active subscriptions table's
              // "filter is hiding rows" rescue banner (Task #356) on
              // the Recent deliveries log. The Status / Event / URL /
              // Branch / Page-size filters are persisted in
              // localStorage too (DEL_*_KEY), so an admin who
              // bookmarks the bare URL after a heavy device-local
              // filter sees an empty table with no clue why. When the
              // empty state is filter-driven (unfilteredTotal > 0,
              // i.e. the org actually has deliveries on record within
              // this admin's RBAC scope), surface a one-line banner
              // naming the active filter pieces and offer a one-click
              // "Show all" that reuses the same resetDeliveryFilters()
              // the toolbar's Reset button calls so the two reset
              // paths can't drift. When unfilteredTotal === 0 the
              // table is genuinely empty (no deliveries yet) and we
              // fall back to the plain copy so we don't lie about
              // hidden rows that don't exist.
              const trimmedEvent = eventFilter.trim();
              const trimmedUrl = urlFilter.trim();
              const hasFilter =
                statusFilter !== "all" ||
                trimmedEvent !== "" ||
                trimmedUrl !== "" ||
                branchFilter !== "any";
              // Default to the post-filter total when the older
              // server response shape (no `unfilteredTotal`) is in
              // play — that's the same number we'd compare against
              // to suppress the banner, so the banner stays hidden
              // until a server with the new field replies.
              const unfilteredTotal = Number(
                deliveriesQuery.data?.unfilteredTotal
                  ?? deliveriesQuery.data?.total
                  ?? 0,
              );
              const filterDriven = hasFilter && unfilteredTotal > 0;
              if (!filterDriven) {
                return (
                  <p
                    className="text-sm text-muted-foreground text-center py-8"
                    data-testid="text-no-deliveries"
                  >
                    {hasFilter
                      ? "No deliveries match the current filters."
                      : "No deliveries recorded yet."}
                  </p>
                );
              }
              const parts: string[] = [];
              if (statusFilter !== "all") parts.push(`Status ${statusFilter}`);
              if (trimmedEvent !== "") parts.push(`event contains "${trimmedEvent}"`);
              if (trimmedUrl !== "") parts.push(`URL contains "${trimmedUrl}"`);
              if (branchFilter !== "any") {
                if (branchFilter === "__all__") {
                  parts.push("Branch: org-wide subs only");
                } else {
                  const n = Number(branchFilter);
                  const name =
                    branches.find((b) => b.id === n)?.name ?? `Branch #${branchFilter}`;
                  parts.push(`Branch ${name}`);
                }
              }
              const filterSummary = parts.join(", ");
              return (
                <div
                  className="flex flex-col items-center gap-3 py-8 px-4"
                  data-testid="block-deliveries-filter-hidden-banner"
                >
                  <div
                    className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                    role="status"
                  >
                    <AlertTriangle
                      className="h-4 w-4 flex-shrink-0"
                      aria-hidden="true"
                    />
                    <span data-testid="text-deliveries-filter-hidden-summary">
                      {`${unfilteredTotal} deliver${unfilteredTotal === 1 ? "y" : "ies"} hidden by your saved filter: ${filterSummary}.`}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7"
                      onClick={handleDeliveriesBannerShowAll}
                      data-testid="button-deliveries-filter-show-all"
                    >
                      Show all
                    </Button>
                  </div>
                  <p
                    className="text-sm text-muted-foreground text-center"
                    data-testid="text-no-deliveries"
                  >
                    No deliveries match the current filters.
                  </p>
                </div>
              );
            })()
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-4 py-2 w-8">
                      <Checkbox
                        aria-label="Select all retryable deliveries on this page"
                        checked={
                          retryableDeliveriesOnPage.length === 0
                            ? false
                            : someOnPageSelected
                              ? "indeterminate"
                              : allOnPageSelected
                        }
                        disabled={retryableDeliveriesOnPage.length === 0}
                        onCheckedChange={(v) => toggleAllOnPage(v === true)}
                        data-testid="checkbox-select-all-deliveries"
                      />
                    </th>
                    <th className="text-left font-medium px-4 py-2">When</th>
                    <th className="text-left font-medium px-4 py-2">Event</th>
                    <th className="text-left font-medium px-4 py-2">URL</th>
                    <th className="text-left font-medium px-4 py-2">Branch</th>
                    <th className="text-left font-medium px-4 py-2">Status</th>
                    <th className="text-right font-medium px-4 py-2">Attempts</th>
                    <th className="text-right font-medium px-4 py-2">HTTP</th>
                    <th className="text-right font-medium px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => {
                    const canRetry = d.status === "failed" || d.status === "cancelled";
                    return (
                    <tr
                      key={d.id}
                      className="border-t align-top cursor-pointer hover:bg-muted/40"
                      onClick={() => setDetailId(d.id)}
                      data-testid={`row-delivery-${d.id}`}
                    >
                      <td
                        className="px-4 py-2 w-8"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {canRetry ? (
                          <Checkbox
                            aria-label={`Select delivery ${d.id} for bulk retry`}
                            checked={selectedDeliveryIds.has(d.id)}
                            onCheckedChange={(v) =>
                              toggleDeliverySelected(d.id, v === true)
                            }
                            data-testid={`checkbox-select-delivery-${d.id}`}
                          />
                        ) : null}
                      </td>
                      <td className="px-4 py-2 text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(d.created_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs">{d.event_type}</td>
                      <td className="px-4 py-2 font-mono text-xs break-all">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>{d.url}</span>
                          {(() => {
                            // Surface "N dropped headers" inline so admins can
                            // spot rows where HIMS discarded response headers
                            // (Task #214 stored the names; opening the drawer
                            // was the only way to see they existed). Hidden
                            // when count is 0/undefined so the column stays
                            // visually quiet for normal traffic.
                            const n = d.dropped_response_headers_count ?? 0;
                            if (n <= 0) return null;
                            return (
                              <Badge
                                variant="outline"
                                className="text-[10px] font-normal border-amber-300 text-amber-800 bg-amber-50 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
                                title={`HIMS saw and discarded ${n} response header name${n === 1 ? "" : "s"} from the partner's reply (open the row to see which).`}
                                data-testid={`badge-delivery-dropped-headers-${d.id}`}
                              >
                                {`${n} dropped header${n === 1 ? "" : "s"}`}
                              </Badge>
                            );
                          })()}
                        </div>
                      </td>
                      <td className="px-4 py-2" data-testid={`cell-delivery-branch-${d.id}`}>
                        <BranchCell branchId={d.branch_id} branches={branches} />
                      </td>
                      <td className="px-4 py-2">
                        <Badge
                          variant={d.status === "delivered" ? "default" : d.status === "failed" ? "destructive" : "secondary"}
                          className="text-xs"
                        >
                          {d.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-2 text-right">{d.attempts}</td>
                      <td className="px-4 py-2 text-right text-xs">{d.response_code ?? "—"}</td>
                      <td className="px-4 py-2 text-right">
                        {canRetry ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={(e) => { e.stopPropagation(); retry.mutate(d.id); }}
                            disabled={retry.isPending && retry.variables === d.id}
                            data-testid={`button-retry-delivery-${d.id}`}
                          >
                            <RotateCw className={`h-3 w-3 mr-1 ${retry.isPending && retry.variables === d.id ? "animate-spin" : ""}`} />
                            Retry
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {deliveriesQuery.data && deliveries.length < (deliveriesQuery.data.total ?? 0) && (
            <div className="flex justify-center pb-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPageSize((n) => n + 50)}
                disabled={deliveriesQuery.isFetching}
                data-testid="button-load-more-deliveries"
              >
                {deliveriesQuery.isFetching ? "Loading..." : `Load 50 more (${(deliveriesQuery.data.total ?? 0) - deliveries.length} remaining)`}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Task #250 — Slow `/v1/bills` audit log. Sits next to Recent
          deliveries so a partner-API admin has a single place to see
          both webhook fan-out health and read-side regressions. The
          server already branch-scopes the listing for branch admins,
          and only org/super admins can write to the config endpoint —
          we render the inputs as disabled for branch admins so they
          still see the active threshold without being misled into
          thinking they can edit it. */}
      <Card data-testid="card-slow-bills-queries">
        <CardHeader>
          <CardTitle>Slow <code>/v1/bills</code> calls</CardTitle>
          <CardDescription>
            Sampled audit log of partner bill-list reads above the
            configured DB-time threshold. Use it to spot filter combos
            that fall off the indexes.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <Label htmlFor="slow-threshold-ms">Threshold (ms)</Label>
              <Input
                id="slow-threshold-ms"
                data-testid="input-slow-threshold-ms"
                type="number"
                min={0}
                max={60000}
                value={slowThresholdInput}
                onChange={(e) => setSlowThresholdInput(e.target.value)}
                disabled={!isOrgAdmin || updateSlowQueryConfig.isPending}
                className="w-32"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="slow-sample-rate">Sample rate (0–1)</Label>
              <Input
                id="slow-sample-rate"
                data-testid="input-slow-sample-rate"
                type="number"
                step="0.01"
                min={0}
                max={1}
                value={slowSampleRateInput}
                onChange={(e) => setSlowSampleRateInput(e.target.value)}
                disabled={!isOrgAdmin || updateSlowQueryConfig.isPending}
                className="w-32"
              />
            </div>
            {isOrgAdmin && (
              <Button
                size="sm"
                data-testid="button-save-slow-config"
                disabled={
                  updateSlowQueryConfig.isPending ||
                  !slowQueryConfigQuery.data ||
                  typeof slowQueryConfigQuery.data.thresholdMs !== "number" ||
                  typeof slowQueryConfigQuery.data.sampleRate !== "number" ||
                  (Number(slowThresholdInput) === slowQueryConfigQuery.data.thresholdMs &&
                    Number(slowSampleRateInput) === slowQueryConfigQuery.data.sampleRate)
                }
                onClick={() => {
                  const t = Number(slowThresholdInput);
                  const r = Number(slowSampleRateInput);
                  if (!Number.isFinite(t) || t < 0 || t > 60000) {
                    toast({
                      title: "Invalid threshold",
                      description: "Must be between 0 and 60000 ms.",
                      variant: "destructive",
                    });
                    return;
                  }
                  if (!Number.isFinite(r) || r < 0 || r > 1) {
                    toast({
                      title: "Invalid sample rate",
                      description: "Must be between 0 and 1.",
                      variant: "destructive",
                    });
                    return;
                  }
                  updateSlowQueryConfig.mutate({ thresholdMs: t, sampleRate: r });
                }}
              >
                {updateSlowQueryConfig.isPending ? "Saving..." : "Save"}
              </Button>
            )}
            {!isOrgAdmin && (
              <span className="text-xs text-muted-foreground">
                Only org admins can change these.
              </span>
            )}
          </div>

          {slowQueriesQuery.isLoading && (
            <div className="text-sm text-muted-foreground" data-testid="text-slow-loading">
              Loading slow-query log…
            </div>
          )}
          {slowQueriesQuery.isError && (
            <div className="text-sm text-destructive" data-testid="text-slow-error">
              {slowQueriesQuery.error instanceof Error
                ? slowQueriesQuery.error.message
                : "Failed to load slow-query log."}
            </div>
          )}
          {slowQueriesQuery.data && Array.isArray(slowQueriesQuery.data.rows) && slowQueriesQuery.data.rows.length === 0 && (
            <div className="text-sm text-muted-foreground" data-testid="text-slow-empty">
              No slow <code>/v1/bills</code> calls recorded yet at the current threshold.
            </div>
          )}
          {slowQueriesQuery.data && Array.isArray(slowQueriesQuery.data.rows) && slowQueriesQuery.data.rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="table-slow-queries">
                <thead>
                  <tr className="border-b text-left text-xs uppercase text-muted-foreground">
                    <th className="px-2 py-2">When</th>
                    <th className="px-2 py-2">Branch</th>
                    <th className="px-2 py-2">API key</th>
                    <th className="px-2 py-2 text-right">DB time</th>
                    <th className="px-2 py-2 text-right">Rows</th>
                    <th className="px-2 py-2">Plan</th>
                    <th className="px-2 py-2">Filters</th>
                  </tr>
                </thead>
                <tbody>
                  {slowQueriesQuery.data.rows.map((r) => (
                    <tr
                      key={r.id}
                      className="border-b last:border-b-0 align-top"
                      data-testid={`row-slow-query-${r.id}`}
                    >
                      <td className="px-2 py-2 whitespace-nowrap">
                        {new Date(r.created_at).toLocaleString()}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {r.branch_id == null ? <span className="text-muted-foreground">org-wide</span> : `#${r.branch_id}`}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">
                        {r.api_key_name ?? (r.api_key_id != null ? `#${r.api_key_id}` : "—")}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">{r.db_time_ms} ms</td>
                      <td className="px-2 py-2 text-right tabular-nums">{r.row_count}</td>
                      <td className="px-2 py-2">
                        <div className="flex flex-wrap items-center gap-1">
                          <code className="text-xs">{r.plan_summary}</code>
                          {r.seq_scan && (
                            <Badge variant="destructive" className="text-[10px]">Seq Scan</Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-2 py-2">
                        <code className="text-xs whitespace-pre-wrap break-all">
                          {Object.keys(r.filters).length === 0
                            ? "—"
                            : JSON.stringify(r.filters)}
                        </code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {slowQueriesQuery.data &&
            Array.isArray(slowQueriesQuery.data.rows) &&
            slowQueriesQuery.data.rows.length > 0 &&
            typeof slowQueriesQuery.data.total === "number" &&
            slowQueriesQuery.data.total > slowQueriesQuery.data.rows.length && (
              <div className="flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  data-testid="button-load-more-slow-queries"
                  onClick={() => setSlowQueriesPageSize((n) => n + 25)}
                  disabled={slowQueriesQuery.isFetching}
                >
                  {slowQueriesQuery.isFetching
                    ? "Loading..."
                    : `Load 25 more (${slowQueriesQuery.data.total - slowQueriesQuery.data.rows.length} remaining)`}
                </Button>
              </div>
            )}
        </CardContent>
      </Card>

      <Dialog open={detailId !== null} onOpenChange={(open) => { if (!open) setDetailId(null); }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto" data-testid="dialog-delivery-detail">
          <DialogHeader>
            <DialogTitle>Delivery #{detailId}</DialogTitle>
            <DialogDescription>
              Full delivery record including event payload and last error response.
            </DialogDescription>
          </DialogHeader>
          {detailQuery.isLoading ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Loading...</p>
          ) : detailQuery.error ? (
            <p className="text-sm text-destructive py-6 text-center" data-testid="text-delivery-detail-error">
              {(detailQuery.error as Error).message}
            </p>
          ) : detailQuery.data ? (
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                <div>
                  <Label className="text-xs text-muted-foreground">Status</Label>
                  <div data-testid="text-detail-status">
                    <Badge
                      variant={detailQuery.data.row.status === "delivered" ? "default" : detailQuery.data.row.status === "failed" ? "destructive" : "secondary"}
                      className="text-xs"
                    >
                      {detailQuery.data.row.status}
                    </Badge>
                  </div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">HTTP response</Label>
                  <div className="font-mono" data-testid="text-detail-response-code">
                    {detailQuery.data.row.response_code ?? "—"}
                  </div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Event type</Label>
                  <div className="font-mono text-xs">{detailQuery.data.row.event_type}</div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Event ID</Label>
                  <div className="font-mono text-xs break-all" data-testid="text-detail-event-id">{detailQuery.data.row.event_id}</div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Attempts</Label>
                  <div>{detailQuery.data.row.attempts}</div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Branch</Label>
                  <div><BranchCell branchId={detailQuery.data.row.branch_id} branches={branches} /></div>
                </div>
                <div className="col-span-2">
                  <Label className="text-xs text-muted-foreground">Destination URL</Label>
                  <div className="font-mono text-xs break-all" data-testid="text-detail-url">{detailQuery.data.row.url}</div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Created at</Label>
                  <div className="text-xs">{new Date(detailQuery.data.row.created_at).toLocaleString()}</div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground">Delivered at</Label>
                  <div className="text-xs">
                    {detailQuery.data.row.delivered_at ? new Date(detailQuery.data.row.delivered_at).toLocaleString() : "—"}
                  </div>
                </div>
                <div className="col-span-2">
                  <Label className="text-xs text-muted-foreground">Next attempt at</Label>
                  <div className="text-xs" data-testid="text-detail-next-attempt">
                    {detailQuery.data.row.next_attempt_at ? new Date(detailQuery.data.row.next_attempt_at).toLocaleString() : "—"}
                  </div>
                </div>
              </div>

              <div>
                <Label className="text-xs text-muted-foreground">
                  Request headers {detailQuery.data.latestAttempt
                    ? `(as sent on attempt ${detailQuery.data.latestAttempt.attempt_number})`
                    : detailQuery.data.replayable ? "(original)" : "(sample)"}
                </Label>
                <div className="relative mt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="absolute top-2 right-2 h-7 px-2 text-xs"
                    data-testid="button-copy-request-headers"
                    onClick={async () => {
                      const headers = detailQuery.data?.requestHeaders ?? {};
                      const text = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\n");
                      try {
                        await navigator.clipboard.writeText(text);
                        toast({ title: "Copied", description: "Request headers copied to clipboard." });
                      } catch (e) {
                        toast({ title: "Copy failed", description: e instanceof Error ? e.message : "Unable to copy.", variant: "destructive" });
                      }
                    }}
                  >
                    <Copy className="h-3 w-3 mr-1" /> Copy
                  </Button>
                  <pre
                    className="rounded-md border bg-muted/40 p-3 pr-20 text-xs whitespace-pre-wrap break-all max-h-48 overflow-y-auto font-mono"
                    data-testid="text-detail-headers"
                  >
{Object.entries(detailQuery.data.requestHeaders).map(([k, v]) => `${k}: ${v}`).join("\n")}
                  </pre>
                </div>
                <p className="text-[10px] text-muted-foreground mt-1" data-testid="text-detail-headers-note">
                  {detailQuery.data.latestAttempt
                    ? `Captured ${new Date(detailQuery.data.latestAttempt.attempted_at).toLocaleString()} — the exact headers HIMS sent on attempt ${detailQuery.data.latestAttempt.attempt_number}.${detailQuery.data.replayable ? ` "Send a copy" replays these bytes.` : tooLargeReplayNote(detailQuery.data, retentionQuery.data?.requestBodyMaxBytes)}`
                    : detailQuery.data.replayable && detailQuery.data.signedAtTs != null
                      ? detailQuery.data.signedAtTsBackfilled
                        ? `Reconstructed signature — this delivery pre-dates the signing-timestamp column, so the t= value (t=${detailQuery.data.signedAtTs}, ${new Date(detailQuery.data.signedAtTs * 1000).toLocaleString()}) was recovered from the row's delivery / created timestamp. The body bytes are the original ones; "Send a copy" replays them with this best-effort signature.`
                        : `Original signature, recomputed from the timestamp used at send time (t=${detailQuery.data.signedAtTs}, ${new Date(detailQuery.data.signedAtTs * 1000).toLocaleString()}). "Send a copy" replays these exact bytes.`
                      : detailQuery.data.requestBodyTooLarge
                        ? `${tooLargeReplayLabel(detailQuery.data, retentionQuery.data?.requestBodyMaxBytes)} The value above is a fresh sample using NOW() and will not match what was sent originally.`
                        : "No original signed bytes on file for this delivery — the value above is a fresh sample using NOW() and will not match what was sent originally."}
                </p>
              </div>

              <div>
                <Label className="text-xs text-muted-foreground">
                  Request body {detailQuery.data.latestAttempt
                    ? `(as sent on attempt ${detailQuery.data.latestAttempt.attempt_number})`
                    : detailQuery.data.replayable ? "(original)" : "(sample)"}
                </Label>
                <div className="relative mt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="absolute top-2 right-2 h-7 px-2 text-xs"
                    data-testid="button-copy-request-body"
                    onClick={async () => {
                      const text = detailQuery.data?.requestBody ?? "";
                      try {
                        await navigator.clipboard.writeText(text);
                        toast({ title: "Copied", description: "Request body copied to clipboard." });
                      } catch (e) {
                        toast({ title: "Copy failed", description: e instanceof Error ? e.message : "Unable to copy.", variant: "destructive" });
                      }
                    }}
                  >
                    <Copy className="h-3 w-3 mr-1" /> Copy
                  </Button>
                  <pre
                    className="rounded-md border bg-muted/40 p-3 pr-20 text-xs whitespace-pre-wrap break-all max-h-48 overflow-y-auto font-mono"
                    data-testid="text-detail-request-body"
                  >
                    {detailQuery.data.requestBody}
                  </pre>
                </div>
              </div>

              <div>
                <Label className="text-xs text-muted-foreground">Last error</Label>
                {detailQuery.data.row.last_error ? (
                  <div className="relative mt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="absolute top-2 right-2 h-7 px-2 text-xs"
                      data-testid="button-copy-last-error"
                      onClick={async () => {
                        const text = detailQuery.data?.row.last_error ?? "";
                        try {
                          await navigator.clipboard.writeText(text);
                          toast({ title: "Copied", description: "Last error copied to clipboard." });
                        } catch (e) {
                          toast({ title: "Copy failed", description: e instanceof Error ? e.message : "Unable to copy.", variant: "destructive" });
                        }
                      }}
                    >
                      <Copy className="h-3 w-3 mr-1" /> Copy
                    </Button>
                    <pre
                      className="rounded-md border bg-destructive/10 text-destructive p-3 pr-20 text-xs whitespace-pre-wrap break-all max-h-48 overflow-y-auto"
                      data-testid="text-detail-last-error"
                    >
                      {detailQuery.data.row.last_error}
                    </pre>
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground mt-1" data-testid="text-detail-last-error">No error recorded.</p>
                )}
              </div>

              <div>
                <Label className="text-xs text-muted-foreground">
                  Response body {detailQuery.data.latestAttempt
                    ? `(received on attempt ${detailQuery.data.latestAttempt.attempt_number})`
                    : ""}
                </Label>
                {(() => {
                  const respBody = detailQuery.data.latestAttempt?.response_body
                    ?? detailQuery.data.row.response_body;
                  if (respBody === null || respBody === undefined) {
                    return (
                      <p className="text-xs text-muted-foreground mt-1" data-testid="text-detail-response-body-empty">
                        No response body recorded.
                      </p>
                    );
                  }
                  return (
                    <details className="mt-1" data-testid="details-response-body">
                      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                        Show response body ({respBody.length.toLocaleString()} chars)
                      </summary>
                      <div className="relative mt-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="absolute top-2 right-2 h-7 px-2 text-xs"
                          data-testid="button-copy-response-body"
                          onClick={async () => {
                            const text = detailQuery.data?.latestAttempt?.response_body
                              ?? detailQuery.data?.row.response_body ?? "";
                            try {
                              await navigator.clipboard.writeText(text);
                              toast({ title: "Copied", description: "Response body copied to clipboard." });
                            } catch (e) {
                              toast({ title: "Copy failed", description: e instanceof Error ? e.message : "Unable to copy.", variant: "destructive" });
                            }
                          }}
                        >
                          <Copy className="h-3 w-3 mr-1" /> Copy
                        </Button>
                        <pre
                          className="rounded-md border bg-muted/40 p-3 pr-20 text-xs whitespace-pre-wrap break-all max-h-72 overflow-y-auto font-mono"
                          data-testid="text-detail-response-body"
                        >
                          {respBody}
                        </pre>
                      </div>
                    </details>
                  );
                })()}
              </div>

              <div>
                <Label className="text-xs text-muted-foreground">
                  Response headers {detailQuery.data.latestAttempt
                    ? `(received on attempt ${detailQuery.data.latestAttempt.attempt_number})`
                    : ""}
                </Label>
                {(() => {
                  const respHeaders = detailQuery.data.latestAttempt?.response_headers
                    ?? detailQuery.data.row.response_headers;
                  if (!respHeaders || Object.keys(respHeaders).length === 0) {
                    return (
                      <p className="text-xs text-muted-foreground mt-1" data-testid="text-detail-response-headers-empty">
                        No response headers recorded.
                      </p>
                    );
                  }
                  const count = Object.keys(respHeaders).length;
                  return (
                    <details className="mt-1" data-testid="details-response-headers">
                      <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                        Show {count} header{count === 1 ? "" : "s"}
                      </summary>
                      <div className="relative mt-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="absolute top-2 right-2 h-7 px-2 text-xs"
                          data-testid="button-copy-response-headers"
                          onClick={async () => {
                            const headers = detailQuery.data?.latestAttempt?.response_headers
                              ?? detailQuery.data?.row.response_headers ?? {};
                            const text = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\n");
                            try {
                              await navigator.clipboard.writeText(text);
                              toast({ title: "Copied", description: "Response headers copied to clipboard." });
                            } catch (e) {
                              toast({ title: "Copy failed", description: e instanceof Error ? e.message : "Unable to copy.", variant: "destructive" });
                            }
                          }}
                        >
                          <Copy className="h-3 w-3 mr-1" /> Copy
                        </Button>
                        <pre
                          className="rounded-md border bg-muted/40 p-3 pr-20 text-xs whitespace-pre-wrap break-all max-h-48 overflow-y-auto font-mono"
                          data-testid="text-detail-response-headers"
                        >
                          {Object.entries(respHeaders)
                            .map(([k, v]) => `${k}: ${v}`)
                            .join("\n")}
                        </pre>
                      </div>
                    </details>
                  );
                })()}
              </div>

              <div>
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs text-muted-foreground">Replay & retry history</Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-[11px]"
                    disabled={!detailId || (auditQuery.data?.rows.length ?? 0) === 0}
                    data-testid="button-export-audit-csv"
                    onClick={async () => {
                      if (!detailId) return;
                      try {
                        const res = await authFetch(
                          `${API}/public-api/webhooks/deliveries/${detailId}/audit.csv`,
                        );
                        if (!res.ok) {
                          const body = await res.json().catch(() => ({}));
                          throw new Error(body.error || `Export failed (${res.status})`);
                        }
                        const blob = await res.blob();
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `delivery-${detailId}-audit.csv`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        URL.revokeObjectURL(url);
                      } catch (e) {
                        toast({
                          title: "Export failed",
                          description: (e as Error).message,
                          variant: "destructive",
                        });
                      }
                    }}
                  >
                    Export history
                  </Button>
                </div>
                {auditQuery.isLoading ? (
                  <p className="text-xs text-muted-foreground mt-1" data-testid="text-audit-loading">
                    Loading history...
                  </p>
                ) : auditQuery.error ? (
                  <p className="text-xs text-destructive mt-1" data-testid="text-audit-error">
                    {(auditQuery.error as Error).message}
                  </p>
                ) : (auditQuery.data?.rows.length ?? 0) === 0 ? (
                  <p className="text-xs text-muted-foreground mt-1" data-testid="text-audit-empty">
                    No manual replays or retries recorded for this delivery.
                  </p>
                ) : (
                  <ul className="mt-1 space-y-2" data-testid="list-delivery-audit">
                    {auditQuery.data!.rows.map((a) => {
                      const isReplay = a.action === "manual_replay";
                      const ok2xx = a.response_code != null && a.response_code >= 200 && a.response_code < 300;
                      const actor = a.actor_name ?? (a.actor_user_id != null ? `User #${a.actor_user_id}` : "system");
                      return (
                        <li
                          key={a.id}
                          className="rounded-md border bg-muted/30 p-2 text-xs"
                          data-testid={`row-audit-${a.id}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge variant={isReplay ? "secondary" : "outline"} className="text-[10px]">
                                {isReplay ? "Send a copy" : "Retry"}
                              </Badge>
                              {isReplay ? (
                                a.response_code != null ? (
                                  <Badge
                                    variant={ok2xx ? "default" : "destructive"}
                                    className="text-[10px] font-mono"
                                    data-testid={`badge-audit-status-${a.id}`}
                                  >
                                    HTTP {a.response_code}
                                  </Badge>
                                ) : a.error ? (
                                  <Badge
                                    variant="destructive"
                                    className="text-[10px]"
                                    data-testid={`badge-audit-status-${a.id}`}
                                  >
                                    Send failed
                                  </Badge>
                                ) : (
                                  // Legacy rows recorded before the
                                  // outcome columns existed have neither
                                  // a response code nor an error string.
                                  <Badge
                                    variant="outline"
                                    className="text-[10px]"
                                    data-testid={`badge-audit-status-${a.id}`}
                                  >
                                    Outcome unavailable
                                  </Badge>
                                )
                              ) : null}
                            </div>
                            <span className="text-[10px] text-muted-foreground tabular-nums">
                              {new Date(a.created_at).toLocaleString()}
                            </span>
                          </div>
                          <div className="mt-1 text-muted-foreground">
                            by <span className="font-medium text-foreground" data-testid={`text-audit-actor-${a.id}`}>{actor}</span>
                            {a.previous_status ? (
                              <> · was <span className="font-mono">{a.previous_status}</span></>
                            ) : null}
                            {!isReplay && a.previous_attempts != null ? (
                              <> after <span className="font-mono">{a.previous_attempts}</span> attempt{a.previous_attempts === 1 ? "" : "s"}</>
                            ) : null}
                          </div>
                          {a.error ? (
                            <div
                              className="mt-1 text-destructive break-all"
                              data-testid={`text-audit-error-${a.id}`}
                            >
                              {a.error}
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div>
                <Label className="text-xs text-muted-foreground">Event payload</Label>
                <pre
                  className="mt-1 rounded-md border bg-muted/40 p-3 text-xs whitespace-pre-wrap break-all max-h-72 overflow-y-auto font-mono"
                  data-testid="text-detail-payload"
                >
                  {JSON.stringify(detailQuery.data.row.payload, null, 2)}
                </pre>
              </div>
            </div>
          ) : null}
          <DialogFooter>
            {detailQuery.data ? (
              <Button
                type="button"
                variant="outline"
                data-testid="button-copy-delivery-json"
                onClick={async () => {
                  const d = detailQuery.data!;
                  const blob = {
                    id: d.row.id,
                    event_id: d.row.event_id,
                    event_type: d.row.event_type,
                    subscription_id: d.row.subscription_id,
                    url: d.row.url,
                    branch_id: d.row.branch_id,
                    status: d.row.status,
                    http_status: d.row.response_code,
                    attempts: d.row.attempts,
                    created_at: d.row.created_at,
                    delivered_at: d.row.delivered_at,
                    next_attempt_at: d.row.next_attempt_at,
                    request_headers: d.requestHeaders,
                    request_payload: d.row.payload,
                    response_headers: d.row.response_headers,
                    response_body: d.row.response_body,
                    last_error: d.row.last_error,
                  };
                  try {
                    await navigator.clipboard.writeText(JSON.stringify(blob, null, 2));
                    toast({ title: "Copied", description: "Full delivery record copied as JSON." });
                  } catch (e) {
                    toast({ title: "Copy failed", description: e instanceof Error ? e.message : "Unable to copy.", variant: "destructive" });
                  }
                }}
              >
                <Copy className="h-4 w-4 mr-2" /> Copy delivery as JSON
              </Button>
            ) : null}
            {detailQuery.data ? (
              <Button
                type="button"
                variant="outline"
                data-testid="button-download-delivery-json"
                onClick={() => {
                  const d = detailQuery.data!;
                  const blob = {
                    id: d.row.id,
                    event_id: d.row.event_id,
                    event_type: d.row.event_type,
                    subscription_id: d.row.subscription_id,
                    url: d.row.url,
                    branch_id: d.row.branch_id,
                    status: d.row.status,
                    http_status: d.row.response_code,
                    attempts: d.row.attempts,
                    created_at: d.row.created_at,
                    delivered_at: d.row.delivered_at,
                    next_attempt_at: d.row.next_attempt_at,
                    request_headers: d.requestHeaders,
                    request_payload: d.row.payload,
                    response_headers: d.row.response_headers,
                    response_body: d.row.response_body,
                    last_error: d.row.last_error,
                  };
                  try {
                    const fileBlob = new Blob([JSON.stringify(blob, null, 2)], { type: "application/json" });
                    const url = URL.createObjectURL(fileBlob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `webhook-delivery-${d.row.id}.json`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(url), 0);
                    toast({ title: "Download started", description: `webhook-delivery-${d.row.id}.json` });
                  } catch (e) {
                    toast({ title: "Download failed", description: e instanceof Error ? e.message : "Unable to download.", variant: "destructive" });
                  }
                }}
              >
                <Download className="h-4 w-4 mr-2" /> Download JSON
              </Button>
            ) : null}
            {detailQuery.data?.replayable ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => { if (detailId !== null) replay.mutate(detailId); }}
                disabled={replay.isPending && replay.variables === detailId}
                data-testid="button-replay-delivery"
                title="Re-send the exact bytes (same body, same signature) that hit the partner on the last attempt."
              >
                <Send className={`h-4 w-4 mr-2 ${replay.isPending && replay.variables === detailId ? "animate-spin" : ""}`} />
                {replay.isPending && replay.variables === detailId ? "Sending..." : "Send a copy"}
              </Button>
            ) : null}
            {detailQuery.data && (detailQuery.data.row.status === "failed" || detailQuery.data.row.status === "cancelled") ? (
              <Button
                variant="default"
                onClick={() => { if (detailId !== null) retry.mutate(detailId); }}
                disabled={retry.isPending && retry.variables === detailId}
                data-testid="button-retry-delivery-detail"
              >
                <RotateCw className={`h-4 w-4 mr-2 ${retry.isPending && retry.variables === detailId ? "animate-spin" : ""}`} />
                Retry now
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => setDetailId(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SaveViewDialog
        open={saveViewOpen}
        onClose={onCloseSaveViewDialog}
        saveViewName={saveViewName}
        setSaveViewName={setSaveViewName}
        saveViewError={saveViewError}
        setSaveViewError={setSaveViewError}
        saveViewShared={saveViewShared}
        setSaveViewShared={setSaveViewShared}
        savedViews={savedViews}
        subSort={subSort}
        minMb={minMb}
        minRows={minRows}
        isOrgAdmin={isOrgAdmin}
        staleSavePeer={staleSavePeer}
        presenceClockTick={presenceClockTick}
        sharedViewPresence={sharedViewPresence}
        dialogOpenedAtRef={dialogOpenedAtRef}
        lastActivityRef={lastActivityRef}
        otherEditorsFor={stableOtherEditorsFor}
        formatEditingFor={formatEditingFor}
        isEditorIdle={isEditorIdle}
        commitSavedView={stableCommitSavedView}
        reloadLatestForSaveDialog={stableReloadLatestForSaveDialog}
      />

      {/*
        Task #334 — saved-view collision resolver. Renders when the
        OCC upsert returns 409 stale_view (see upsertViewMut.onError
        above). Shows a side-by-side diff of the admin's pending edit
        vs. the server's current row so the admin can pick which
        version to keep without losing either edit silently. The
        dialog intentionally suppresses Escape / outside-click
        dismiss: the only way to close it is to choose "Use theirs"
        or "Keep mine" so neither edit is lost by accident.

        Task #383 — both this dialog and the Default-view collision
        dialog below are thin wrappers around the shared
        ConflictDiffDialog component (3-column diff grid, per-row
        mine/theirs toggles, merge-hint footer, Use theirs / Save
        merged / Keep mine buttons). They differ only in the field
        list (saved-view excludes pageSize) and the resolver
        callbacks. The bulk-reset row is gated on showBulkReset so
        the saved-view dialog keeps its Task #379 affordance and the
        Default-view dialog keeps its slimmer footer.
      */}
      {(() => {
        const sortLabel = (s: SavedView["subSort"]): string => {
          switch (s) {
            case "bytes_desc": return "Storage size, largest first";
            case "bytes_asc": return "Storage size, smallest first";
            case "rows_desc": return "Row count, largest first";
            case "rows_asc": return "Row count, smallest first";
            case "url_asc": return "URL, A→Z";
            case "url_desc": return "URL, Z→A";
            case "branch_asc": return "Branch, A→Z";
            case "branch_desc": return "Branch, Z→A";
            case "events_asc": return "Event count, fewest first";
            case "events_desc": return "Event count, most first";
            default: return "Default";
          }
        };
        const dash = (v: string): string => (v.trim() === "" ? "—" : v);
        const pending = staleViewConflict?.pending;
        const current = staleViewConflict?.current;
        const fields: ConflictDiffField[] = pending && current ? [
          {
            key: "sort",
            label: "Sort",
            mine: sortLabel(pending.subSort),
            theirs: sortLabel(current.subSort),
          },
          {
            key: "minMb",
            label: "Min storage (MB)",
            mine: dash(pending.minMb),
            theirs: dash(current.minMb),
          },
          {
            key: "minRows",
            label: "Min rows",
            mine: dash(pending.minRows),
            theirs: dash(current.minRows),
          },
          {
            key: "subUrlQuery",
            label: "URL contains",
            mine: dash(pending.subUrlQuery),
            theirs: dash(current.subUrlQuery),
          },
        ] : [];
        return (
          <ConflictDiffDialog
            open={staleViewConflict !== null}
            testIdPrefix="saved-view-conflict"
            title="View was updated elsewhere"
            description={
              pending ? (
                <>
                  "{pending.name}" changed in another tab while you were
                  editing. Pick which version to keep — your edit is still
                  here until you decide.
                </>
              ) : null
            }
            fields={fields}
            mergeChoices={mergeChoices}
            onMergeChoicesChange={setMergeChoices}
            noDiffMessage="Both versions have the same filter values, but the other tab saved them after you started editing."
            showBulkReset
            onKeepMine={resolveStaleViewKeepMine}
            onUseTheirs={resolveStaleViewUseTheirs}
            onSaveMerged={resolveStaleViewMerge}
          />
        );
      })()}

      {/*
        Task #346 — Default-view collision resolver. Renders when the
        OCC PUT to /default-view returns 409 stale_default_view (see
        setDefaultViewMut.onError above). Reuses the same compare-and-
        pick affordance the saved-view chip uses for visual + behavioural
        consistency: side-by-side diff per filter field (sort,
        thresholds, URL filter, page size), per-row "mine / theirs"
        toggles, three explicit resolve buttons. Esc + outside-click are
        suppressed so neither edit is silently lost.
      */}
      {(() => {
        const sortLabel = (s: DefaultView["subSort"]): string => {
          switch (s) {
            case "bytes_desc": return "Storage size, largest first";
            case "bytes_asc": return "Storage size, smallest first";
            case "rows_desc": return "Row count, largest first";
            case "rows_asc": return "Row count, smallest first";
            case "url_asc": return "URL, A→Z";
            case "url_desc": return "URL, Z→A";
            case "branch_asc": return "Branch, A→Z";
            case "branch_desc": return "Branch, Z→A";
            case "events_asc": return "Event count, fewest first";
            case "events_desc": return "Event count, most first";
            default: return "Default";
          }
        };
        const dash = (v: string): string => (v.trim() === "" ? "—" : v);
        const pending = staleDefaultViewConflict?.pending;
        const current = staleDefaultViewConflict?.current;
        // Treat a deleted server row as the diff-baseline empty
        // bundle so the dialog still renders something coherent
        // (otherwise every "theirs" cell would be blank with no
        // hint that the row is gone).
        const cur = pending
          ? current?.view ?? {
              subSort: null as DefaultView["subSort"],
              minMb: "",
              minRows: "",
              subUrlQuery: "",
              pageSize: pending.pageSize,
            }
          : null;
        const fields: ConflictDiffField[] = pending && cur ? [
          {
            key: "sort",
            label: "Sort",
            mine: sortLabel(pending.subSort),
            theirs: sortLabel(cur.subSort),
          },
          {
            key: "minMb",
            label: "Min storage (MB)",
            mine: dash(pending.minMb),
            theirs: dash(cur.minMb),
          },
          {
            key: "minRows",
            label: "Min rows",
            mine: dash(pending.minRows),
            theirs: dash(cur.minRows),
          },
          {
            key: "subUrlQuery",
            label: "URL contains",
            mine: dash(pending.subUrlQuery),
            theirs: dash(cur.subUrlQuery),
          },
          {
            key: "pageSize",
            label: "Page size",
            mine: String(pending.pageSize),
            theirs: String(cur.pageSize),
          },
        ] : [];
        return (
          <ConflictDiffDialog
            open={staleDefaultViewConflict !== null}
            testIdPrefix="default-view-conflict"
            title="Default view was updated elsewhere"
            description={
              <>
                Your personal default changed in another tab while you were
                editing. Pick which version to keep — your edit is still here
                until you decide.
              </>
            }
            fields={fields}
            mergeChoices={defaultMergeChoices}
            onMergeChoicesChange={setDefaultMergeChoices}
            noDiffMessage="Both versions have the same values, but the other tab saved them after you started editing."
            onKeepMine={resolveStaleDefaultViewKeepMine}
            onUseTheirs={resolveStaleDefaultViewUseTheirs}
            onSaveMerged={resolveStaleDefaultViewMerge}
          />
        );
      })()}

      <Dialog open={manageViewsOpen} onOpenChange={(open) => { if (!open) { setManageViewsOpen(false); setManageViewsError(null); setKeyboardDragOriginal(null); setKeyboardDragOrigIndex(null); setSrAnnouncement(""); setPinnedKeyboardDragOriginal(null); setPinnedKeyboardDragOrigIndex(null); setPinnedSrAnnouncement(""); setManageKbDropNeighborOriginal(null); setManageKbDropNeighborSide(null); setPinnedKbDropNeighborOriginal(null); setPinnedKbDropNeighborSide(null); setScrollToHiddenSharedOnOpen(false); setConfirmUnhideAllShared(false); setHistoryExpanded(false); } }}>
        <DialogContent
          data-testid="dialog-manage-saved-views"
          onEscapeKeyDown={(e) => {
            // Task #304 — when a keyboard drag is in progress, Escape
            // should cancel the drag (restoring the original index)
            // instead of closing the dialog. Radix wires the Escape
            // handler to a native document listener, so the React
            // synthetic stopPropagation on the button below can't
            // prevent the dialog from closing — this is the supported
            // hook for that.
            if (keyboardDragOriginal !== null) {
              e.preventDefault();
              const original = keyboardDragOriginal;
              const currentIdx = manageDraftOrder.indexOf(original);
              const restoreTo = keyboardDragOrigIndex ?? currentIdx;
              const total = manageDraftOrder.length;
              if (restoreTo !== currentIdx && currentIdx >= 0) {
                reorderManageDraft(currentIdx, restoreTo);
              }
              setSrAnnouncement(
                `Cancelled. ${original} returned to position ${restoreTo + 1} of ${total}.`,
              );
              setKeyboardDragOriginal(null);
              setKeyboardDragOrigIndex(null);
              // Task #448 — Escape clears the neighbour insertion-line
              // cue along with the rest of the grab state so the next
              // pickup starts from a clean slate.
              setManageKbDropNeighborOriginal(null);
              setManageKbDropNeighborSide(null);
            }
            // Task #423 — same Escape-to-cancel behaviour for the
            // pinned-shared block. Independent of the personal drag
            // above so a stuck state in one block can't suppress
            // cancel for the other; in practice only one drag can be
            // active at a time because picking up a row sets a single
            // grabbed name.
            if (pinnedKeyboardDragOriginal !== null) {
              e.preventDefault();
              const original = pinnedKeyboardDragOriginal;
              const currentIdx = pinnedSharedDraftOrder.indexOf(original);
              const restoreTo = pinnedKeyboardDragOrigIndex ?? currentIdx;
              const total = pinnedSharedDraftOrder.length;
              if (restoreTo !== currentIdx && currentIdx >= 0) {
                reorderPinnedSharedDraft(currentIdx, restoreTo);
              }
              setPinnedSrAnnouncement(
                `Cancelled. ${original} returned to position ${restoreTo + 1} of ${total}.`,
              );
              setPinnedKeyboardDragOriginal(null);
              setPinnedKeyboardDragOrigIndex(null);
              // Task #448 — same Escape clearing as the personal block
              // above so the pinned-shared neighbour cue resets too.
              setPinnedKbDropNeighborOriginal(null);
              setPinnedKbDropNeighborSide(null);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Manage saved views</DialogTitle>
            <DialogDescription>
              Rename a view in place, drag the handle to reorder, or use the
              arrows for keyboard control. With the handle focused, press
              Space to pick up a view, arrow keys to move it, Space to drop,
              or Escape to cancel. Names must be unique. Reorder your pinned
              shared chips below — that order is per-user and doesn't affect
              what other admins see.
            </DialogDescription>
          </DialogHeader>
          {/*
            Task #304 — polite live region that screen readers narrate as
            keyboard drag state changes. Kept inside the dialog so it
            shares the dialog's a11y tree, and assertive so position
            updates interrupt earlier announcements (otherwise rapid
            arrow presses would queue up stale text).
          */}
          <div
            role="status"
            aria-live="assertive"
            aria-atomic="true"
            className="sr-only"
            data-testid="sr-manage-views-announcement"
          >
            {srAnnouncement}
          </div>
          <div className="space-y-2 max-h-[60vh] overflow-y-auto">
            {manageDraftOrder.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="text-manage-views-empty">
                No personal saved views yet.
              </p>
            ) : (
              manageDraftOrder.map((original, idx) => {
                const isDragging = dragIndex === idx;
                const isDropTarget =
                  dragIndex !== null && dragOverIndex === idx && dragIndex !== idx;
                const dropAbove = isDropTarget && (dragIndex ?? 0) > idx;
                const dropBelow = isDropTarget && (dragIndex ?? 0) < idx;
                const isKeyboardGrabbed = keyboardDragOriginal === original;
                // Task #368 — keyboard-grabbed row shows the same
                // insertion line as mouse drop. Above when the row is at
                // or above its pickup index, below once it moves past it.
                const kbDropAbove =
                  isKeyboardGrabbed
                  && keyboardDragOrigIndex !== null
                  && idx <= keyboardDragOrigIndex;
                const kbDropBelow =
                  isKeyboardGrabbed
                  && keyboardDragOrigIndex !== null
                  && idx > keyboardDragOrigIndex;
                // Task #448 — neighbour insertion-line cue. Mirrors
                // the chip-row's `chip-drop-line-<name>` indicator
                // (Task #436): the line attaches to the neighbour
                // the grabbed row just slid past so the landing-spot
                // is visible from outside the moved row itself.
                // Side "above" → line on the neighbour's TOP edge,
                // "below" → bottom edge. Only fires when there's an
                // active personal-block keyboard drag and this row
                // is the recorded neighbour, so a same-named pinned-
                // shared row can't accidentally light up here.
                const isKbDropNeighbor =
                  keyboardDragOriginal !== null
                  && keyboardDragOriginal !== original
                  && manageKbDropNeighborOriginal === original
                  && manageKbDropNeighborSide !== null;
                const kbNeighborAbove =
                  isKbDropNeighbor && manageKbDropNeighborSide === "above";
                const kbNeighborBelow =
                  isKbDropNeighbor && manageKbDropNeighborSide === "below";
                const neighborSideLabel: "above" | "below" | "" = kbNeighborAbove
                  ? "above"
                  : kbNeighborBelow
                    ? "below"
                    : "";
                // Task #368 / #448 — for an active keyboard drag, the
                // GRABBED row keeps its top/bottom border based on
                // its current position relative to its pickup index.
                // Task #954 swaps mouse-drag's hovered-row border for
                // a line span (below), but the keyboard grabbed-row
                // border contract is unchanged.
                const showBorderTop = kbDropAbove;
                const showBorderBottom = kbDropBelow;
                // Task #954 — mouse-drag insertion-line cue. Re-uses
                // the keyboard-cue's absolute-positioned line span
                // (originally introduced by Task #448) so sighted
                // mouse draggers see the same "the row will land
                // HERE in this gap" affordance as keyboard users
                // instead of a top/bottom border on the hovered
                // row itself. `dropAbove`/`dropBelow` already encode
                // the correct gap side relative to the hovered row:
                // dropAbove fires when the source is below and we're
                // hovering an earlier row (line sits in the gap above
                // the hovered row), dropBelow when the source is
                // above and we're hovering a later row (line sits in
                // the gap below the hovered row). The keyboard
                // neighbour cue (Task #448) continues to render
                // through this same span on the recorded neighbour.
                const showLineAbove = dropAbove || kbNeighborAbove;
                const showLineBelow = dropBelow || kbNeighborBelow;
                const showDropLine = showLineAbove || showLineBelow;
                const dropLineSide: "above" | "below" | "" = showLineAbove
                  ? "above"
                  : showLineBelow
                    ? "below"
                    : "";
                return (
                  <div
                    key={original}
                    className={`relative flex items-center gap-2 rounded-sm transition-colors ${
                      isDragging || isKeyboardGrabbed ? "opacity-50" : ""
                    } ${showBorderTop ? "border-t-2 border-primary" : ""} ${
                      showBorderBottom ? "border-b-2 border-primary" : ""
                    }`}
                    data-testid={`row-manage-view-${original}`}
                    data-drag-over={isDropTarget ? "1" : "0"}
                    data-keyboard-grabbed={isKeyboardGrabbed ? "1" : "0"}
                    data-keyboard-drop-side={
                      kbDropAbove ? "above" : kbDropBelow ? "below" : ""
                    }
                    data-keyboard-drop-neighbor-side={neighborSideLabel}
                    data-mouse-drop-side={
                      dropAbove ? "above" : dropBelow ? "below" : ""
                    }
                    onDragOver={(e) => {
                      if (dragIndex === null) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dragOverIndex !== idx) setDragOverIndex(idx);
                    }}
                    onDrop={(e) => {
                      if (dragIndex === null) return;
                      e.preventDefault();
                      reorderManageDraft(dragIndex, idx);
                      setDragIndex(null);
                      setDragOverIndex(null);
                    }}
                  >
                    {showDropLine && (
                      // Task #448 / Task #954 — insertion-line
                      // indicator. Sits at the very top or bottom
                      // edge of this row so it visually reads as
                      // "the grabbed row will land HERE in this
                      // gap," not "this row is the target." Used by
                      // both keyboard-drag (line on the recorded
                      // neighbour) and mouse-drag (line on the
                      // hovered row's gap-side) so both interaction
                      // modes share the same affordance and mirror
                      // the chip-row's `chip-drop-line-<name>`
                      // pattern (Task #436). aria-hidden because the
                      // grabbed row already exposes aria-grabbed and
                      // the SR live region narrates each position
                      // change.
                      <span
                        aria-hidden="true"
                        className={`pointer-events-none absolute left-0 right-0 h-0.5 rounded-full bg-primary ${
                          showLineAbove ? "-top-1" : "-bottom-1"
                        }`}
                        data-testid={`row-drop-line-${original}`}
                        data-side={dropLineSide}
                      />
                    )}
                    <button
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        setDragIndex(idx);
                        setDragOverIndex(idx);
                        e.dataTransfer.effectAllowed = "move";
                        // Some browsers need data set to start the drag.
                        try { e.dataTransfer.setData("text/plain", original); } catch {}
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      onKeyDown={(e) => {
                        // Task #304 — aria-keyboard drag pattern. We
                        // re-resolve `idx` from the latest order
                        // because between renders the row's index may
                        // have moved (e.g. previous arrow press), and
                        // the closure captured the index at render
                        // time. Using indexOf keeps each key event
                        // aligned with what the user actually sees.
                        const currentIdx = manageDraftOrder.indexOf(original);
                        const total = manageDraftOrder.length;
                        if (e.key === " " || e.key === "Enter") {
                          // Stop the dialog from closing or the page
                          // from scrolling; <button> would also fire a
                          // synthetic click on Space/Enter, but this
                          // handle has no onClick so suppression is
                          // purely about focus/scroll behaviour.
                          e.preventDefault();
                          if (isKeyboardGrabbed) {
                            setKeyboardDragOriginal(null);
                            setKeyboardDragOrigIndex(null);
                            // Task #448 — drop clears the neighbour
                            // insertion-line cue so the indicator
                            // doesn't linger after the row settles.
                            setManageKbDropNeighborOriginal(null);
                            setManageKbDropNeighborSide(null);
                            setSrAnnouncement(
                              `Dropped ${original} at position ${currentIdx + 1} of ${total}.`,
                            );
                          } else if (
                            keyboardDragOriginal === null
                            && pinnedKeyboardDragOriginal === null
                          ) {
                            // Task #423 — enforce a single active
                            // keyboard drag across both lists in the
                            // dialog. Without the cross-list guard a
                            // sighted keyboard user could grab a
                            // personal row, Tab into the pinned-shared
                            // block and grab a pinned row too, leaving
                            // both insertion lines lit and only one
                            // Escape able to cancel either drag.
                            setKeyboardDragOriginal(original);
                            setKeyboardDragOrigIndex(currentIdx);
                            // Task #448 — pickup itself doesn't move
                            // the row, so there's no neighbour to
                            // hint at yet. The cue lights up only
                            // once the user actually presses an
                            // Arrow key — same shape as the
                            // chip-row indicator (Task #436).
                            setManageKbDropNeighborOriginal(null);
                            setManageKbDropNeighborSide(null);
                            setSrAnnouncement(
                              `Picked up ${original}. Current position ${currentIdx + 1} of ${total}. Use arrow keys to move, Space to drop, Escape to cancel.`,
                            );
                          }
                        } else if (e.key === "ArrowUp" && isKeyboardGrabbed) {
                          e.preventDefault();
                          if (currentIdx > 0) {
                            // Task #448 — capture the neighbour BEFORE
                            // the reorder so its identity matches the
                            // pre-swap order: the row currently at
                            // currentIdx-1 is what the grabbed row
                            // slides past, and after the swap that
                            // neighbour will sit BELOW the grabbed
                            // row. Side "above" means the line
                            // renders on the neighbour's TOP edge,
                            // i.e. in the gap between the grabbed
                            // row (now at currentIdx-1) and the
                            // neighbour (now at currentIdx).
                            const neighborName = manageDraftOrder[currentIdx - 1] ?? null;
                            reorderManageDraft(currentIdx, currentIdx - 1);
                            setManageKbDropNeighborOriginal(neighborName);
                            setManageKbDropNeighborSide(neighborName ? "above" : null);
                            setSrAnnouncement(
                              `${original}, position ${currentIdx} of ${total}.`,
                            );
                          }
                        } else if (e.key === "ArrowDown" && isKeyboardGrabbed) {
                          e.preventDefault();
                          if (currentIdx < total - 1) {
                            // Task #448 — mirror of the ArrowUp
                            // branch: the row currently at
                            // currentIdx+1 will sit ABOVE the grabbed
                            // row after the swap, so the gap (and
                            // Space-to-drop slot) is on that
                            // neighbour's BOTTOM edge ("below").
                            const neighborName = manageDraftOrder[currentIdx + 1] ?? null;
                            reorderManageDraft(currentIdx, currentIdx + 1);
                            setManageKbDropNeighborOriginal(neighborName);
                            setManageKbDropNeighborSide(neighborName ? "below" : null);
                            setSrAnnouncement(
                              `${original}, position ${currentIdx + 2} of ${total}.`,
                            );
                          }
                        }
                        // Escape is intentionally NOT handled here —
                        // Radix Dialog catches Escape via a native
                        // document listener, so we cancel the drag
                        // from the DialogContent's onEscapeKeyDown
                        // prop above (where preventDefault actually
                        // stops the dialog from closing).
                      }}
                      className="flex h-8 w-6 cursor-grab items-center justify-center text-muted-foreground hover:text-foreground active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded-sm"
                      title={
                        isKeyboardGrabbed
                          ? "Use arrow keys to move, Space to drop, Escape to cancel"
                          : "Drag to reorder, or press Space to pick up with the keyboard"
                      }
                      aria-label={
                        isKeyboardGrabbed
                          ? `${original}, grabbed. Position ${idx + 1} of ${manageDraftOrder.length}. Use arrow keys to move, Space to drop, Escape to cancel.`
                          : `Reorder view ${original}. Press Space to pick up.`
                      }
                      aria-roledescription="draggable"
                      aria-pressed={isKeyboardGrabbed}
                      aria-keyshortcuts="Space ArrowUp ArrowDown Escape"
                      data-testid={`drag-handle-view-${original}`}
                    >
                      <GripVertical className="h-4 w-4" />
                    </button>
                    <div className="flex flex-col">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={() => moveManageDraft(idx, -1)}
                        disabled={idx === 0}
                        title="Move up"
                        aria-label={`Move "${original}" up`}
                        data-testid={`button-move-up-${original}`}
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={() => moveManageDraft(idx, 1)}
                        disabled={idx === manageDraftOrder.length - 1}
                        title="Move down"
                        aria-label={`Move "${original}" down`}
                        data-testid={`button-move-down-${original}`}
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    <Input
                      value={viewDrafts[original] ?? original}
                      onChange={(e) => {
                        const val = e.target.value;
                        setViewDrafts((prev) => ({ ...prev, [original]: val }));
                        setManageViewsError(null);
                      }}
                      maxLength={60}
                      className="h-8 flex-1"
                      aria-label={`Rename view ${original}`}
                      data-testid={`input-rename-view-${original}`}
                    />
                  </div>
                );
              })
            )}
            {manageViewsError && (
              <p className="text-sm text-destructive" data-testid="text-manage-views-error">
                {manageViewsError}
              </p>
            )}
            {pinnedSharedDraftOrder.length > 0 && (
              <div
                className="pt-3 mt-3 border-t space-y-2"
                data-testid="block-pinned-shared-views"
              >
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  Pinned shared views
                </p>
                {/*
                  Task #423 — dedicated polite live region for the
                  pinned-shared keyboard drag. Kept distinct from
                  `sr-manage-views-announcement` (which serves the
                  personal block above) so the two lists' SR
                  narrations never collide in a single aria-live
                  container. Polite (not assertive) per the task
                  brief — pinned-shared lists are typically short
                  (the caller's own pin set), so the
                  rapid-arrow-press queue-up risk that drove the
                  personal block to assertive is much smaller here.
                  aria-atomic so each update reads as one phrase
                  rather than diff'd word-by-word.
                */}
                <div
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  className="sr-only"
                  data-testid="sr-pinned-shared-announcement"
                >
                  {pinnedSrAnnouncement}
                </div>
                {pinnedSharedDraftOrder.map((name, idx) => {
                  const meta = savedViews.find(
                    (v) => v.name === name && (v.scope ?? "user") === "org",
                  );
                  const isDragging = pinnedDragIndex === idx;
                  const isDropTarget =
                    pinnedDragIndex !== null
                    && pinnedDragOverIndex === idx
                    && pinnedDragIndex !== idx;
                  const dropAbove =
                    isDropTarget && (pinnedDragIndex ?? 0) > idx;
                  const dropBelow =
                    isDropTarget && (pinnedDragIndex ?? 0) < idx;
                  const isPinnedKeyboardGrabbed =
                    pinnedKeyboardDragOriginal === name;
                  // Task #423 — same insertion-line treatment as the
                  // personal block (Task #368): for the grabbed row,
                  // show a top border while it's still at or above
                  // its pickup index, and a bottom border once it has
                  // moved past it. Mirrors the mouse-drag drop
                  // indicator so sighted keyboard users see the same
                  // landing-spot cue as drag-and-drop users.
                  const kbDropAbove =
                    isPinnedKeyboardGrabbed
                    && pinnedKeyboardDragOrigIndex !== null
                    && idx <= pinnedKeyboardDragOrigIndex;
                  const kbDropBelow =
                    isPinnedKeyboardGrabbed
                    && pinnedKeyboardDragOrigIndex !== null
                    && idx > pinnedKeyboardDragOrigIndex;
                  // Task #448 — same neighbour insertion-line cue as
                  // the personal block above. Gated on
                  // `pinnedKeyboardDragOriginal !== null` so a
                  // personal-block drag can't accidentally light up
                  // a same-named pinned-shared row (and vice versa).
                  const isKbDropNeighbor =
                    pinnedKeyboardDragOriginal !== null
                    && pinnedKeyboardDragOriginal !== name
                    && pinnedKbDropNeighborOriginal === name
                    && pinnedKbDropNeighborSide !== null;
                  const kbNeighborAbove =
                    isKbDropNeighbor && pinnedKbDropNeighborSide === "above";
                  const kbNeighborBelow =
                    isKbDropNeighbor && pinnedKbDropNeighborSide === "below";
                  const neighborSideLabel: "above" | "below" | "" = kbNeighborAbove
                    ? "above"
                    : kbNeighborBelow
                      ? "below"
                      : "";
                  // Task #368 / #423 — keyboard grabbed-row keeps its
                  // own top/bottom border based on its current
                  // position relative to the pickup index. Mouse
                  // border on the hovered row is gone (Task #954);
                  // see line-span below.
                  const showBorderTop = kbDropAbove;
                  const showBorderBottom = kbDropBelow;
                  // Task #954 — mouse-drag insertion-line cue,
                  // mirroring the personal block above so sighted
                  // mouse draggers on the pinned-shared list see the
                  // same in-the-gap landing-spot affordance as
                  // keyboard users instead of a border on the hovered
                  // row. The keyboard neighbour cue (Task #448) keeps
                  // rendering through the same span.
                  const showLineAbove = dropAbove || kbNeighborAbove;
                  const showLineBelow = dropBelow || kbNeighborBelow;
                  const showDropLine = showLineAbove || showLineBelow;
                  const dropLineSide: "above" | "below" | "" = showLineAbove
                    ? "above"
                    : showLineBelow
                      ? "below"
                      : "";
                  return (
                    <div
                      key={`pinned-shared::${name}`}
                      className={`relative flex items-center gap-2 rounded-sm transition-colors ${
                        isDragging || isPinnedKeyboardGrabbed ? "opacity-50" : ""
                      } ${showBorderTop ? "border-t-2 border-primary" : ""} ${
                        showBorderBottom ? "border-b-2 border-primary" : ""
                      }`}
                      data-testid={`row-pinned-shared-view-${name}`}
                      data-drag-over={isDropTarget ? "1" : "0"}
                      data-keyboard-grabbed={isPinnedKeyboardGrabbed ? "1" : "0"}
                      data-keyboard-drop-side={
                        kbDropAbove ? "above" : kbDropBelow ? "below" : ""
                      }
                      data-keyboard-drop-neighbor-side={neighborSideLabel}
                      data-mouse-drop-side={
                        dropAbove ? "above" : dropBelow ? "below" : ""
                      }
                      onDragOver={(e) => {
                        if (pinnedDragIndex === null) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (pinnedDragOverIndex !== idx) setPinnedDragOverIndex(idx);
                      }}
                      onDrop={(e) => {
                        if (pinnedDragIndex === null) return;
                        e.preventDefault();
                        reorderPinnedSharedDraft(pinnedDragIndex, idx);
                        setPinnedDragIndex(null);
                        setPinnedDragOverIndex(null);
                      }}
                    >
                      {showDropLine && (
                        // Task #448 / Task #954 — same in-the-gap
                        // insertion-line marker as the personal
                        // block above, used by both keyboard-drag
                        // (line on the recorded neighbour) and
                        // mouse-drag (line on the hovered row's
                        // gap-side). Mirrors the chip-row's
                        // `chip-drop-line-<name>` pattern (Task
                        // #436). aria-hidden because the SR live
                        // region already narrates each position
                        // change.
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none absolute left-0 right-0 h-0.5 rounded-full bg-primary ${
                            showLineAbove ? "-top-1" : "-bottom-1"
                          }`}
                          data-testid={`row-drop-line-pinned-shared-${name}`}
                          data-side={dropLineSide}
                        />
                      )}
                      <button
                        type="button"
                        draggable
                        onDragStart={(e) => {
                          setPinnedDragIndex(idx);
                          setPinnedDragOverIndex(idx);
                          e.dataTransfer.effectAllowed = "move";
                          try { e.dataTransfer.setData("text/plain", name); } catch {}
                        }}
                        onDragEnd={() => {
                          setPinnedDragIndex(null);
                          setPinnedDragOverIndex(null);
                        }}
                        onKeyDown={(e) => {
                          // Task #423 — Space/Arrow/Escape keyboard
                          // drag, mirroring the personal block above
                          // (Task #304). Re-resolve the row's index
                          // from the latest order on every event
                          // because between renders the row's index
                          // may have moved (e.g. previous arrow
                          // press), and the closure captured the
                          // index at render time.
                          const currentIdx = pinnedSharedDraftOrder.indexOf(name);
                          const total = pinnedSharedDraftOrder.length;
                          if (e.key === " " || e.key === "Enter") {
                            e.preventDefault();
                            if (isPinnedKeyboardGrabbed) {
                              setPinnedKeyboardDragOriginal(null);
                              setPinnedKeyboardDragOrigIndex(null);
                              // Task #448 — drop clears the pinned
                              // neighbour cue so the line doesn't
                              // linger after the row settles.
                              setPinnedKbDropNeighborOriginal(null);
                              setPinnedKbDropNeighborSide(null);
                              setPinnedSrAnnouncement(
                                `Dropped ${name} at position ${currentIdx + 1} of ${total}.`,
                              );
                            } else if (
                              pinnedKeyboardDragOriginal === null
                              && keyboardDragOriginal === null
                            ) {
                              // Task #423 — same single-active-drag
                              // invariant as the personal block above:
                              // refuse pickup if the personal-views
                              // list already has a row grabbed, so the
                              // dialog never holds two simultaneous
                              // keyboard drags.
                              setPinnedKeyboardDragOriginal(name);
                              setPinnedKeyboardDragOrigIndex(currentIdx);
                              // Task #448 — pickup itself doesn't
                              // move the row, so no neighbour cue
                              // until the user actually presses an
                              // Arrow key.
                              setPinnedKbDropNeighborOriginal(null);
                              setPinnedKbDropNeighborSide(null);
                              setPinnedSrAnnouncement(
                                `Picked up ${name}. Current position ${currentIdx + 1} of ${total}. Use arrow keys to move, Space to drop, Escape to cancel.`,
                              );
                            }
                          } else if (e.key === "ArrowUp" && isPinnedKeyboardGrabbed) {
                            e.preventDefault();
                            if (currentIdx > 0) {
                              // Task #448 — same neighbour-line math
                              // as the personal block above.
                              const neighborName = pinnedSharedDraftOrder[currentIdx - 1] ?? null;
                              reorderPinnedSharedDraft(currentIdx, currentIdx - 1);
                              setPinnedKbDropNeighborOriginal(neighborName);
                              setPinnedKbDropNeighborSide(neighborName ? "above" : null);
                              setPinnedSrAnnouncement(
                                `${name}, position ${currentIdx} of ${total}.`,
                              );
                            }
                          } else if (e.key === "ArrowDown" && isPinnedKeyboardGrabbed) {
                            e.preventDefault();
                            if (currentIdx < total - 1) {
                              const neighborName = pinnedSharedDraftOrder[currentIdx + 1] ?? null;
                              reorderPinnedSharedDraft(currentIdx, currentIdx + 1);
                              setPinnedKbDropNeighborOriginal(neighborName);
                              setPinnedKbDropNeighborSide(neighborName ? "below" : null);
                              setPinnedSrAnnouncement(
                                `${name}, position ${currentIdx + 2} of ${total}.`,
                              );
                            }
                          }
                          // Escape is handled at the DialogContent
                          // level so Radix's native Escape listener
                          // can be pre-empted (same reason as the
                          // personal block above).
                        }}
                        className="flex h-8 w-6 cursor-grab items-center justify-center text-muted-foreground hover:text-foreground active:cursor-grabbing focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded-sm"
                        title={
                          isPinnedKeyboardGrabbed
                            ? "Use arrow keys to move, Space to drop, Escape to cancel"
                            : "Drag to reorder, or press Space to pick up with the keyboard"
                        }
                        aria-label={
                          isPinnedKeyboardGrabbed
                            ? `${name}, grabbed. Position ${idx + 1} of ${pinnedSharedDraftOrder.length}. Use arrow keys to move, Space to drop, Escape to cancel.`
                            : `Reorder pinned shared view ${name}. Press Space to pick up.`
                        }
                        aria-roledescription="draggable"
                        aria-pressed={isPinnedKeyboardGrabbed}
                        aria-keyshortcuts="Space ArrowUp ArrowDown Escape"
                        data-testid={`drag-handle-pinned-shared-view-${name}`}
                      >
                        <GripVertical className="h-4 w-4" />
                      </button>
                      <div className="flex flex-col">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => movePinnedSharedDraft(idx, -1)}
                          disabled={idx === 0}
                          title="Move up"
                          aria-label={`Move pinned shared view "${name}" up`}
                          data-testid={`button-move-up-pinned-shared-${name}`}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={() => movePinnedSharedDraft(idx, 1)}
                          disabled={idx === pinnedSharedDraftOrder.length - 1}
                          title="Move down"
                          aria-label={`Move pinned shared view "${name}" down`}
                          data-testid={`button-move-down-pinned-shared-${name}`}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <Pin
                        className="h-3.5 w-3.5 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span
                        className="text-sm truncate min-w-0 max-w-[40%]"
                        title={
                          meta?.authorName
                            ? `Shared with org by ${meta.authorName}`
                            : "Shared with org"
                        }
                      >
                        {name}
                      </span>
                      {/*
                        Task #973 — surface the same inline hider names +
                        "Hidden N days ago" timestamps the chip-row
                        tooltip got in Task #452. Same author/org-admin
                        gate as the chip row (server-side enforced; the
                        dialog just consumes `hiddenBySample`). The "+N
                        more" affordance reuses the existing
                        HiddenBySharedChipPopover so behaviour matches
                        the chip-row drill-in 1:1.
                      */}
                      <ManageDialogHiddenBySummary
                        viewName={name}
                        hiddenByCount={Number(meta?.hiddenByCount ?? 0)}
                        hiddenBySample={meta?.hiddenBySample}
                        enabled={
                          (Number(meta?.hiddenByCount ?? 0) > 0)
                          && (
                            (!!user?.id && meta?.authorUserId === user.id)
                            || isOrgAdmin
                          )
                        }
                      />
                      <span className="flex-1" aria-hidden="true" />
                    </div>
                  );
                })}
              </div>
            )}
            {(() => {
              // Task #328 — surface the recent overwrites + clears of
              // the calling admin's Default view so they can see (and
              // one-click restore) the last few baselines they had.
              // Lives at the bottom of the dialog because it's
              // informational/recovery, not authoring — the rename and
              // reorder lists above are what the admin came here to do.
              if (!manageViewsOpen) return null;
              const rows = defaultViewHistoryQuery.data?.rows ?? [];
              const isLoading = defaultViewHistoryQuery.isLoading;
              const isError = defaultViewHistoryQuery.isError;
              if (!isLoading && !isError && rows.length === 0) return null;
              // Task #369 — only show the wipe affordance once we have
              // a non-empty list to wipe. Hiding it during loading and
              // on a hard error keeps the AlertDialog from sitting
              // next to "Couldn't load recent changes." (the admin
              // can't reason about clearing what they can't see).
              const canClearHistory =
                !isLoading && !isError && rows.length > 0;
              // Task #421 — `total` is the unfiltered archive count;
              // `rows` is capped at limit=5 in the GET. Fall back to
              // `rows.length` when the server hasn't been upgraded
              // yet so the "+N more" hint and confirm text stay
              // sensible against a pre-#421 API. The hidden-count
              // hint only renders when there are genuinely more
              // archives than the page shows.
              const totalHistory =
                defaultViewHistoryQuery.data?.total ?? rows.length;
              const hiddenHistory = Math.max(0, totalHistory - rows.length);
              // Task #948 — the persistent "Undo last patch" control
              // is only valid as long as the tracked patch is still
              // the live default's diff against the top archived row.
              // We compare the five DefaultView fields directly (all
              // primitives) instead of a deep-equal helper because
              // the shape is fixed and a stray reference difference
              // shouldn't disable the control.
              const dvEqual = (
                a: DefaultView | null | undefined,
                b: DefaultView | null | undefined,
              ): boolean => {
                if (!a || !b) return false;
                return (
                  a.subSort === b.subSort &&
                  a.minMb === b.minMb &&
                  a.minRows === b.minRows &&
                  a.subUrlQuery === b.subUrlQuery &&
                  a.pageSize === b.pageSize
                );
              };
              const canUndoLastPatch =
                lastPriorPatch !== null
                && !isLoading
                && !isError
                && dvEqual(defaultView, lastPriorPatch.patched)
                && rows.length > 0
                && dvEqual(rows[0].view, lastPriorPatch.rollbackView);
              return (
                <div
                  className="pt-3 mt-3 border-t space-y-2"
                  data-testid="block-default-view-history"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">
                      Recent Default view changes
                    </p>
                    {/* Task #948 — persistent recovery affordance for
                        the most recent per-segment "Use prior" patch.
                        Mirrors the toast Undo (same rollback view,
                        same OCC watermark from `defaultViewMetaRef`,
                        same `previousView` for the optimistic
                        rollback) so the dialog path and the toast
                        path are byte-for-byte equivalent — admins who
                        recover from here vs the toast end up in the
                        same state. Hidden when there is nothing to
                        undo (the gating condition above). */}
                    {canUndoLastPatch && lastPriorPatch && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={setDefaultViewMut.isPending}
                        onClick={() => {
                          const { rollbackView, patched } = lastPriorPatch;
                          setDefaultView(rollbackView);
                          applyDefaultView(rollbackView);
                          setDefaultViewMut.mutate({
                            view: rollbackView,
                            expectedUpdatedAt:
                              defaultViewMetaRef.current.updatedAt ?? undefined,
                            previousView: patched,
                          });
                          setLastPriorPatch(null);
                          setManageViewsOpen(false);
                        }}
                        title={`Undo the last "Use prior" patch (${lastPriorPatch.fieldLabel}) and restore your previous Default view.`}
                        aria-label={`Undo last patch (${lastPriorPatch.fieldLabel})`}
                        data-testid="button-undo-last-default-view-patch"
                        data-undo-field={lastPriorPatch.field}
                      >
                        <RotateCcw className="h-3.5 w-3.5 mr-1" />
                        Undo last patch
                      </Button>
                    )}
                  </div>
                  {isLoading ? (
                    <p
                      className="text-sm text-muted-foreground"
                      data-testid="text-default-view-history-loading"
                    >
                      Loading…
                    </p>
                  ) : isError ? (
                    <p
                      className="text-sm text-destructive"
                      data-testid="text-default-view-history-error"
                    >
                      Couldn't load recent changes.
                    </p>
                  ) : (
                    rows.map((entry, idx) => {
                      // Reuse the same relative-time bucketing the
                      // chip tooltip uses (just now / N minutes / N
                      // hours / N days / N months) so the two hints on
                      // this page read consistently. Inline rather
                      // than memoised because the list is at most ~5
                      // rows and re-renders only when the dialog is
                      // open.
                      let when = "earlier";
                      if (entry.setAt) {
                        const ms = Date.now() - new Date(entry.setAt).getTime();
                        if (Number.isFinite(ms) && ms >= 0) {
                          if (ms < 45_000) when = "just now";
                          else {
                            const min = Math.floor(ms / 60_000);
                            if (min < 60) when = `${min} minute${min === 1 ? "" : "s"} ago`;
                            else {
                              const hr = Math.floor(min / 60);
                              if (hr < 24) when = `${hr} hour${hr === 1 ? "" : "s"} ago`;
                              else {
                                const d = Math.floor(hr / 24);
                                if (d < 30) when = `${d} day${d === 1 ? "" : "s"} ago`;
                                else {
                                  const mo = Math.floor(d / 30);
                                  when = `${mo} month${mo === 1 ? "" : "s"} ago`;
                                }
                              }
                            }
                          }
                        }
                      }
                      const device = entry.deviceLabel;
                      const label = device ? `Set ${when} from ${device}` : `Set ${when}`;
                      // Compact summary of the archived bundle so the
                      // admin can tell two history rows apart at a
                      // glance — restoring a default they don't
                      // recognise is more confusing than helpful.
                      const v = entry.view;
                      const parts: string[] = [];
                      if (v.subSort) parts.push(v.subSort.replace(/_/g, " "));
                      if (v.minMb) parts.push(`≥${v.minMb}MB`);
                      if (v.minRows) parts.push(`≥${v.minRows} rows`);
                      if (v.subUrlQuery) parts.push(`url:${v.subUrlQuery}`);
                      parts.push(`${v.pageSize}/page`);
                      const summary = parts.join(" · ");
                      // Task #370 — render a small diff fragment under
                      // the summary so admins can see at a glance which
                      // field actually changed between this archived
                      // baseline and what came after it. The comparison
                      // target is the NEXT-newer entry in the history
                      // list (rows are sorted newest-first, so for
                      // index i>0 that's rows[i-1]); for the topmost
                      // archive row it's the LIVE default. Without
                      // this, the admin has to mentally diff two
                      // summaries side-by-side to figure out "wait,
                      // what did I actually change?" — the breadcrumb
                      // doesn't really answer that question on its own.
                      //
                      // When the live default has been cleared (the
                      // topmost row's "next" is null) we surface a
                      // single "Default later cleared" hint instead of
                      // emitting a per-field "→ cleared" line for
                      // everything. When two consecutive archive
                      // snapshots are byte-identical (e.g. a no-op
                      // PUT that re-saved the same default), we render
                      // a "No changes" hint so the row doesn't look
                      // mysteriously empty.
                      const FIELD_LABELS: Record<keyof DefaultView, string> = {
                        subSort: "sort",
                        minMb: "min_mb",
                        minRows: "min_rows",
                        subUrlQuery: "url",
                        pageSize: "page_size",
                      };
                      const fmt = (
                        field: keyof DefaultView,
                        value: DefaultView[keyof DefaultView],
                      ): string => {
                        if (field === "subSort") {
                          return value
                            ? String(value).replace(/_/g, " ")
                            : "default";
                        }
                        if (
                          field === "minMb" ||
                          field === "minRows" ||
                          field === "subUrlQuery"
                        ) {
                          return value && value !== "" ? String(value) : "—";
                        }
                        return String(value);
                      };
                      const next: DefaultView | null =
                        idx === 0 ? defaultView : rows[idx - 1].view;
                      // Task #437 — diff segments are now clickable so
                      // an admin who only wants to revert ONE field can
                      // jump straight to the matching toolbar control
                      // (instead of clicking Restore, which is all-or-
                      // nothing). Each segment carries the test id of
                      // the control it focuses; for sort that's
                      // resolved by category from the prior value (the
                      // value the admin is reading off the segment).
                      // If neither side resolves to a known control —
                      // e.g. a future-archived field that's been
                      // removed from the toolbar — `targetTestId` is
                      // null and the segment renders as plain text so
                      // it gracefully degrades to a label.
                      const diffSegmentTargetTestId = (
                        field: keyof DefaultView,
                        priorValue: DefaultView[keyof DefaultView],
                        nextValue: DefaultView[keyof DefaultView],
                      ): string | null => {
                        switch (field) {
                          case "minMb":
                            return "input-filter-min-mb";
                          case "minRows":
                            return "input-filter-min-rows";
                          case "subUrlQuery":
                            return "input-filter-sub-url";
                          case "pageSize":
                            return "select-subs-page-size";
                          case "subSort": {
                            // Pick the sort header that hosts the
                            // PRIOR value first (the admin is reading
                            // "default" or "bytes desc" off the
                            // segment, so they expect to land on that
                            // control). When prior is null/default we
                            // fall back to the NEXT value's header so
                            // the admin still lands on the control
                            // they need to interact with to undo.
                            const sortToTestId = (
                              s: DefaultView["subSort"],
                            ): string | null => {
                              if (!s) return null;
                              const v = String(s);
                              if (v.startsWith("url_"))
                                return "button-sort-webhook-url";
                              if (v.startsWith("branch_"))
                                return "button-sort-webhook-branch";
                              if (v.startsWith("events_"))
                                return "button-sort-webhook-events";
                              if (
                                v.startsWith("bytes_") ||
                                v.startsWith("rows_")
                              )
                                return "button-sort-webhook-storage";
                              return null;
                            };
                            return (
                              sortToTestId(
                                priorValue as DefaultView["subSort"],
                              ) ??
                              sortToTestId(
                                nextValue as DefaultView["subSort"],
                              )
                            );
                          }
                        }
                      };
                      type DiffSegment = {
                        field: keyof DefaultView;
                        label: string;
                        targetTestId: string | null;
                        // Task #911 — keep the prior (archived) value
                        // alongside the rendered label so the per-
                        // segment "Use prior" button can patch the
                        // live default with it without re-deriving
                        // the value from the formatter (which is
                        // lossy: "default" / "—" can't be parsed
                        // back into the typed shape).
                        priorValue: DefaultView[keyof DefaultView];
                      };
                      const diffParts: DiffSegment[] = [];
                      if (next !== null) {
                        for (const field of Object.keys(
                          FIELD_LABELS,
                        ) as Array<keyof DefaultView>) {
                          const a = v[field];
                          const b = next[field];
                          if (a !== b) {
                            diffParts.push({
                              field,
                              label: `${FIELD_LABELS[field]} ${fmt(field, a)} → ${fmt(field, b)}`,
                              targetTestId: diffSegmentTargetTestId(
                                field,
                                a,
                                b,
                              ),
                              priorValue: a,
                            });
                          }
                        }
                      }
                      return (
                        <div
                          key={entry.id}
                          className="flex items-center gap-2 rounded-sm"
                          data-testid={`row-default-view-history-${entry.id}`}
                        >
                          <div className="flex-1 min-w-0">
                            <p
                              className="text-sm truncate"
                              title={label}
                              data-testid={`text-default-view-history-when-${entry.id}`}
                            >
                              {label}
                            </p>
                            <p
                              className="text-xs text-muted-foreground truncate"
                              title={summary}
                              data-testid={`text-default-view-history-summary-${entry.id}`}
                            >
                              {summary}
                            </p>
                            {next === null ? (
                              <p
                                className="text-xs italic text-muted-foreground truncate"
                                title="Your Default view was cleared after this baseline, so every field is gone now."
                                data-testid={`text-default-view-history-diff-${entry.id}`}
                                data-diff-kind="cleared"
                              >
                                Default later cleared
                              </p>
                            ) : diffParts.length === 0 ? (
                              <p
                                className="text-xs italic text-muted-foreground truncate"
                                title="This snapshot is identical to the next one — likely a no-op save that didn't change any field."
                                data-testid={`text-default-view-history-diff-${entry.id}`}
                                data-diff-kind="none"
                              >
                                No changes
                              </p>
                            ) : (
                              // Task #437 — each diff segment is a
                              // clickable affordance that focuses the
                              // matching toolbar control. Segments
                              // whose target control isn't in the
                              // live toolbar (future-proofing)
                              // gracefully degrade to a non-clickable
                              // label.
                              //
                              // Task #911 — wrap with flex/flex-wrap
                              // instead of the previous
                              // `<p class="truncate">` (which clipped
                              // anything past the first line behind
                              // overflow:hidden). The new "Use prior"
                              // button doubles each segment's width,
                              // so a single-line clipped row would
                              // hide the very affordance the admin
                              // came here to use. Keeping `title`
                              // preserves the at-a-glance hover
                              // summary.
                              <div
                                className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-1 gap-y-0.5"
                                title={diffParts.map((p) => p.label).join(" · ")}
                                data-testid={`text-default-view-history-diff-${entry.id}`}
                                data-diff-kind="changes"
                              >
                                {diffParts.map((part, partIdx) => (
                                  <Fragment key={part.field}>
                                    {partIdx > 0 && (
                                      <span aria-hidden="true">{" · "}</span>
                                    )}
                                    {part.targetTestId ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          focusToolbarField(
                                            part.targetTestId!,
                                            FIELD_LABELS[part.field],
                                          )
                                        }
                                        className="rounded-sm px-0.5 -mx-0.5 underline decoration-dotted underline-offset-2 hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                                        title="Click to focus this field — does NOT change the value yet."
                                        aria-label={`Focus ${FIELD_LABELS[part.field]} in the toolbar — does not change the value`}
                                        data-testid={`button-default-view-history-diff-segment-${part.field}-${entry.id}`}
                                        data-target-testid={part.targetTestId}
                                      >
                                        {part.label}
                                      </button>
                                    ) : (
                                      <span
                                        title="This field isn't editable from the current toolbar."
                                        data-testid={`text-default-view-history-diff-segment-${part.field}-${entry.id}`}
                                        data-clickable="false"
                                      >
                                        {part.label}
                                      </span>
                                    )}
                                    {/* Task #911 — opt-in per-segment
                                        "Use prior" affordance. The
                                        segment itself stays focus-
                                        only (Task #437) so a misclick
                                        never silently mutates a saved
                                        Default; this small adjacent
                                        button writes the prior value
                                        AND saves a new Default-view
                                        bundle that differs from the
                                        live one only in this single
                                        field. Hidden when the live
                                        Default is cleared (no bundle
                                        to patch) so admins aren't
                                        offered an action that can
                                        only fail. */}
                                    {defaultView !== null && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          applyPriorDefaultViewField(
                                            part.field,
                                            part.priorValue,
                                            FIELD_LABELS[part.field],
                                          )
                                        }
                                        disabled={setDefaultViewMut.isPending}
                                        className="ml-1 rounded-sm px-1 py-0 text-[10px] uppercase tracking-wide border border-dashed border-muted-foreground/40 hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed"
                                        title={`Revert just ${FIELD_LABELS[part.field]} to its prior value (${fmt(part.field, part.priorValue)}) and save the new Default view.`}
                                        aria-label={`Revert ${FIELD_LABELS[part.field]} to its prior value and save`}
                                        data-testid={`button-default-view-history-diff-segment-apply-${part.field}-${entry.id}`}
                                      >
                                        Use prior
                                      </button>
                                    )}
                                  </Fragment>
                                ))}
                              </div>
                            )}
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => restoreDefaultViewHistoryEntry(entry)}
                            disabled={setDefaultViewMut.isPending}
                            title="Restore this default — applies it to your toolbar and saves it as your new Default view."
                            data-testid={`button-restore-default-view-${entry.id}`}
                          >
                            <RotateCcw className="h-3.5 w-3.5 mr-1" />
                            Restore
                          </Button>
                        </div>
                      );
                    })
                  )}
                  {hiddenHistory > 0 && !isLoading && !isError && (
                    // Task #421 — the GET caps `rows` at 5, but the
                    // table can hold up to 10 rows or anything newer
                    // than 30 days. Surface the hidden count so the
                    // admin knows there's more breadcrumb than the
                    // dialog is showing — and so the "Remove all N
                    // changes" confirm below isn't a surprise.
                    //
                    // Task #492 — make the hint actionable: a
                    // "Show all N changes" link bumps the GET's
                    // `limit` (capped at 50 by the service) and
                    // re-fetches so the admin can actually browse
                    // and one-click restore the older archives that
                    // previously sat hidden behind the cap. Rendered
                    // as a link rather than a primary button because
                    // it's a disclosure affordance, not authoring,
                    // and sits inline with the hint so the eye reads
                    // "+N older not shown — show all" as one phrase.
                    <p
                      className="text-xs italic text-muted-foreground"
                      data-testid="text-default-view-history-more"
                    >
                      +{hiddenHistory} older change
                      {hiddenHistory === 1 ? "" : "s"} not shown
                      {!historyExpanded && (
                        <>
                          {" — "}
                          <Button
                            type="button"
                            variant="link"
                            size="sm"
                            className="h-auto p-0 text-xs italic align-baseline"
                            onClick={() => setHistoryExpanded(true)}
                            title={`Load all ${totalHistory} archived defaults so you can browse and restore the older ones too.`}
                            data-testid="button-show-all-default-view-history"
                          >
                            Show all {totalHistory} change
                            {totalHistory === 1 ? "" : "s"}
                          </Button>
                        </>
                      )}
                    </p>
                  )}
                  {historyExpanded &&
                    !isLoading &&
                    !isError &&
                    rows.length > HISTORY_DEFAULT_LIMIT && (
                      // Task #492 — let admins collapse the expanded
                      // list back to the default short window. Only
                      // shown after expansion AND when the rendered
                      // list is actually longer than the collapsed
                      // cap, so the link doesn't dangle in cases
                      // where the expanded fetch returned ≤5 rows
                      // (nothing meaningful to collapse).
                      <p className="text-xs italic text-muted-foreground">
                        <Button
                          type="button"
                          variant="link"
                          size="sm"
                          className="h-auto p-0 text-xs italic align-baseline"
                          onClick={() => setHistoryExpanded(false)}
                          title="Collapse the list back to the most recent few changes."
                          data-testid="button-show-fewer-default-view-history"
                        >
                          Show fewer
                        </Button>
                      </p>
                    )}
                  {canClearHistory && (
                    // Task #369 — small "Clear history" link gated by
                    // an AlertDialog so a misclick doesn't nuke the
                    // breadcrumb trail an admin might still want to
                    // browse. Sits BELOW the rows so the eye reads
                    // the entries first; styled as a link, not a
                    // primary button, because the whole section is
                    // recovery, not authoring.
                    <div className="pt-1">
                      <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="h-auto p-0 text-xs text-muted-foreground hover:text-destructive"
                        onClick={() => setClearHistoryConfirmOpen(true)}
                        disabled={clearDefaultViewHistoryMut.isPending}
                        title="Permanently remove every entry in the Recent Default view changes list above. Your current default and chip aren't affected."
                        data-testid="button-clear-default-view-history"
                      >
                        <Trash2 className="h-3 w-3 mr-1" />
                        Clear history
                      </Button>
                    </div>
                  )}
                  <AlertDialog
                    open={clearHistoryConfirmOpen}
                    onOpenChange={(open) => {
                      // Block dismiss-while-pending so the in-flight
                      // wipe completes before the dialog tears down
                      // its toast-target context. The mutation's
                      // onSuccess closes the dialog itself.
                      if (clearDefaultViewHistoryMut.isPending) return;
                      setClearHistoryConfirmOpen(open);
                    }}
                  >
                    <AlertDialogContent
                      data-testid="dialog-confirm-clear-default-view-history"
                    >
                      <AlertDialogHeader>
                        <AlertDialogTitle>
                          Clear Default view history?
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          {/* Task #421 — spell out the real blast
                              radius (the table may hold more rows
                              than the capped list above shows) so
                              the admin can't get surprised by older
                              archives disappearing along with the
                              ones they can see. */}
                          This permanently removes
                          {totalHistory > rows.length
                            ? ` all ${totalHistory} archived default${totalHistory === 1 ? "" : "s"} for your account (including ${hiddenHistory} older one${hiddenHistory === 1 ? "" : "s"} not shown above)`
                            : " every entry in the Recent Default view changes list above"}
                          , so you won't be able to one-click restore
                          an old baseline. Your current Default view
                          and chip aren't affected.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel
                          disabled={clearDefaultViewHistoryMut.isPending}
                          data-testid="button-cancel-clear-default-view-history"
                        >
                          Cancel
                        </AlertDialogCancel>
                        <AlertDialogAction
                          onClick={(e) => {
                            // Prevent the default Radix behaviour of
                            // closing on click — onSuccess closes the
                            // dialog so we don't briefly show "no
                            // recent changes" before the toast.
                            e.preventDefault();
                            clearDefaultViewHistoryMut.mutate();
                          }}
                          disabled={clearDefaultViewHistoryMut.isPending}
                          data-testid="button-confirm-clear-default-view-history"
                        >
                          {/* Task #421 — name the real count so admins
                              know whether they're nuking 2 entries or
                              12. */}
                          {clearDefaultViewHistoryMut.isPending
                            ? "Clearing…"
                            : `Remove all ${totalHistory} change${totalHistory === 1 ? "" : "s"}`}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              );
            })()}
            {(() => {
              // Task #312 — surface shared chips the caller hid from
              // their row so they have a single place to restore them.
              // We deliberately don't fold this into the rename/reorder
              // list above: hidden chips have no per-user ordering and
              // their content is org-owned, so the only relevant
              // affordance is "unhide".
              const hiddenShared = savedViews.filter(
                (v) => (v.scope ?? "user") === "org" && v.hidden === true,
              ).slice().sort((a, b) => {
                // Task #464 — sort newest-published first so the chips
                // most likely to still be actively maintained surface
                // at the top of the list. Rows missing `updatedAt`
                // (legacy LS payloads written before Task #307) sort
                // last so they don't masquerade as freshly published.
                const ta = typeof a.updatedAt === "string"
                  ? Date.parse(a.updatedAt) : NaN;
                const tb = typeof b.updatedAt === "string"
                  ? Date.parse(b.updatedAt) : NaN;
                const va = Number.isFinite(ta) ? ta : -Infinity;
                const vb = Number.isFinite(tb) ? tb : -Infinity;
                if (va !== vb) return vb - va;
                return a.name.localeCompare(b.name);
              });
              if (hiddenShared.length === 0) return null;
              return (
                <div
                  ref={hiddenSharedSectionRef}
                  className="pt-3 mt-3 border-t space-y-2"
                  data-testid="block-hidden-shared-views"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">
                      Hidden shared views
                    </p>
                    {hiddenShared.length > 1 && (() => {
                      // Task #353 — bulk "Unhide all" so an admin who
                      // over-pruned (or who's onboarding a teammate)
                      // can repopulate the chip row in one click
                      // instead of N. Task #408 swapped the original
                      // Promise.all of per-chip PUTs for a single
                      // bulk endpoint that clears every hidden flag
                      // in one transaction and returns the refreshed
                      // saved-views list once — collapsing N writes,
                      // N invalidations, and N list refetches into
                      // one. The button's disabled state now tracks a
                      // single in-flight mutation rather than racing
                      // the latest mutation's isPending across N
                      // dispatches. Only shown when there are >1
                      // hidden chips; with a single chip the per-row
                      // Unhide is already a one-click action.
                      //
                      // Task #407 — above the threshold a stray click
                      // would silently undo a lot of curation, so we
                      // arm a small inline "Unhide N? Confirm /
                      // Cancel" prompt instead of firing the bulk
                      // mutation immediately. At-or-below the
                      // threshold the one-click flow is preserved.
                      const runUnhideAll = () => {
                        const targets = hiddenShared.map((h) => h.name);
                        if (targets.length === 0) return;
                        sharedPrefBulkMut.mutate({
                          names: targets, hidden: false,
                        });
                      };
                      const needsConfirm =
                        hiddenShared.length > UNHIDE_ALL_CONFIRM_THRESHOLD;
                      if (needsConfirm && confirmUnhideAllShared) {
                        return (
                          <div
                            className="flex items-center gap-2"
                            data-testid="confirm-unhide-all-shared-views"
                          >
                            <span className="text-xs text-muted-foreground">
                              Unhide {hiddenShared.length}?
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setConfirmUnhideAllShared(false)}
                              disabled={sharedPrefBulkMut.isPending}
                              data-testid="button-cancel-unhide-all-shared-views"
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => {
                                setConfirmUnhideAllShared(false);
                                runUnhideAll();
                              }}
                              disabled={sharedPrefBulkMut.isPending}
                              data-testid="button-confirm-unhide-all-shared-views"
                            >
                              <Eye className="h-3.5 w-3.5 mr-1" />
                              Confirm
                            </Button>
                          </div>
                        );
                      }
                      return (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            if (needsConfirm) {
                              setConfirmUnhideAllShared(true);
                              return;
                            }
                            runUnhideAll();
                          }}
                          disabled={sharedPrefBulkMut.isPending}
                          title={`Restore all ${hiddenShared.length} hidden shared views to your chip row.`}
                          data-testid="button-unhide-all-shared-views"
                        >
                          <Eye className="h-3.5 w-3.5 mr-1" />
                          Unhide all
                        </Button>
                      );
                    })()}
                  </div>
                  {hiddenShared.map((v) => (
                    <div
                      key={`hidden::${v.name}`}
                      className="flex items-center gap-2 rounded-sm"
                      data-testid={`row-hidden-shared-view-${v.name}`}
                    >
                      <Users className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="text-sm truncate min-w-0 max-w-[40%]" title={
                        v.authorName
                          ? `Shared with org by ${v.authorName}`
                          : "Shared with org"
                      }>
                        {v.name}
                      </span>
                      {/*
                        Task #464 — surface how recently the publishing
                        admin last touched this shared chip so a caller
                        deciding whether to bulk-unhide a long list (or
                        pick a single row to restore) can tell freshly
                        maintained chips from stale leftovers at a
                        glance. Reuses the same compact bucketing as
                        the audit-history rows. Degrades gracefully:
                        rows missing `updatedAt` (legacy LS payloads
                        from before Task #307) render nothing rather
                        than a misleading "just now".
                      */}
                      {typeof v.updatedAt === "string"
                       && Number.isFinite(Date.parse(v.updatedAt)) ? (
                        <span
                          className="text-xs text-muted-foreground whitespace-nowrap"
                          title={`Last published ${new Date(v.updatedAt).toLocaleString()}`}
                          data-testid={`text-hidden-shared-updated-${v.name}`}
                        >
                          Updated {formatHistoryRelative(v.updatedAt)}
                        </span>
                      ) : null}
                      {/*
                        Task #973 — same inline hider summary as the
                        pinned-shared block above. Particularly useful
                        in the "Hidden shared views" list because the
                        caller is already reviewing chips they hid; if
                        teammates ALSO hid the chip, the names + "Hidden
                        N days ago" is a strong signal that retiring the
                        view is the right call (versus a one-off
                        personal preference). Re-uses the same
                        author/org-admin gate via `enabled`.
                      */}
                      <ManageDialogHiddenBySummary
                        viewName={v.name}
                        hiddenByCount={Number(v.hiddenByCount ?? 0)}
                        hiddenBySample={v.hiddenBySample}
                        enabled={
                          (Number(v.hiddenByCount ?? 0) > 0)
                          && (
                            (!!user?.id && v.authorUserId === user.id)
                            || isOrgAdmin
                          )
                        }
                      />
                      <span className="flex-1" aria-hidden="true" />
                      {/*
                        Task #972 — let the caller tweak just the
                        rationale on a chip they already hid, without
                        unhiding-then-rehiding (which would reset
                        hidden_at and break the drill-down's "Hidden N
                        days ago" clock). Pre-filled with the existing
                        reason; clearing the textarea + Save retracts
                        the rationale to NULL while leaving the hide
                        in place.
                      */}
                      <EditHideReasonPopover
                        viewName={v.name}
                        initialReason={
                          typeof v.hideReason === "string" && v.hideReason.length > 0
                            ? v.hideReason
                            : null
                        }
                        disabled={sharedPrefMut.isPending}
                        onConfirm={(nextReason) =>
                          sharedPrefMut.mutate({
                            name: v.name,
                            hideReason: nextReason,
                          })
                        }
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          sharedPrefMut.mutate({ name: v.name, hidden: false })
                        }
                        disabled={sharedPrefMut.isPending}
                        data-testid={`button-unhide-shared-view-${v.name}`}
                      >
                        <Eye className="h-3.5 w-3.5 mr-1" />
                        Unhide
                      </Button>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => { setManageViewsOpen(false); setManageViewsError(null); }}
              data-testid="button-manage-views-cancel"
            >
              Cancel
            </Button>
            <Button
              onClick={commitManageViews}
              disabled={
                manageDraftOrder.length === 0
                && pinnedSharedDraftOrder.length === 0
              }
              data-testid="button-manage-views-save"
            >
              Save changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkConfirm !== null} onOpenChange={(open) => { if (!open) setBulkConfirm(null); }}>
        <DialogContent data-testid="dialog-bulk-retry-confirm">
          <DialogHeader>
            <DialogTitle>Retry {bulkConfirm?.matched ?? 0} deliveries?</DialogTitle>
            <DialogDescription>
              You're about to re-queue <strong>{bulkConfirm?.matched ?? 0}</strong> deliver
              {bulkConfirm?.matched === 1 ? "y" : "ies"}
              {bulkConfirm?.mode === "ids"
                ? " from your selection"
                : " matching the current filters"}.
              Each will fire an HTTP request to the partner endpoint. This is more
              than the safe-guard threshold of 25 — confirm to proceed.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setBulkConfirm(null)} data-testid="button-bulk-retry-cancel">
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (!bulkConfirm) return;
                if (bulkConfirm.mode === "ids") {
                  bulkRetry.mutate({
                    confirm: true,
                    mode: "ids",
                    ids: bulkConfirm.ids ?? [],
                  });
                } else {
                  bulkRetry.mutate({ confirm: true, mode: "filters" });
                }
              }}
              disabled={bulkRetry.isPending}
              data-testid="button-bulk-retry-confirm"
            >
              {bulkRetry.isPending ? "Re-queueing..." : `Yes, retry ${bulkConfirm?.matched ?? 0}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Per-subscription edit dialog (Task #392). PATCH-backed; the
          server emits a realtime "updated" frame on save so peer admins
          on the same page see the row update + a toast within seconds.
          We deliberately keep the inputs un-disabled while
          updateSubscriptionMut is pending so the admin can read what
          they typed if the server rejects it; the Save button itself is
          disabled to prevent double-submit. */}
      <Dialog
        open={editTarget !== null}
        onOpenChange={(open) => {
          if (!open && !updateSubscriptionMut.isPending) {
            setEditTarget(null);
            setEditError(null);
          }
        }}
      >
        <DialogContent data-testid="dialog-edit-subscription">
          <DialogHeader>
            <DialogTitle>Edit subscription</DialogTitle>
            <DialogDescription>
              Update this subscription's destination URL, the events it
              receives, or whether it's actively delivering. Saving
              records an audit row and notifies peer admins viewing this
              page in real time.
            </DialogDescription>
          </DialogHeader>
          {editTarget ? (
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="input-edit-webhook-url">Destination URL</Label>
                <Input
                  id="input-edit-webhook-url"
                  value={editUrl}
                  onChange={(e) => setEditUrl(e.target.value)}
                  placeholder="https://example.com/hooks/hims"
                  data-testid="input-edit-webhook-url"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="input-edit-webhook-events">
                  Event types (comma separated)
                </Label>
                <Input
                  id="input-edit-webhook-events"
                  value={editEventsRaw}
                  onChange={(e) => setEditEventsRaw(e.target.value)}
                  placeholder="patient.created, visit.updated"
                  data-testid="input-edit-webhook-events"
                />
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="checkbox-edit-webhook-active"
                  checked={editActive}
                  onCheckedChange={(v) => setEditActive(v === true)}
                  data-testid="checkbox-edit-webhook-active"
                />
                <Label
                  htmlFor="checkbox-edit-webhook-active"
                  className="text-sm font-normal cursor-pointer"
                >
                  Active — uncheck to stop delivering events without
                  removing the subscription.
                </Label>
              </div>
              {editError ? (
                <p
                  className="text-xs text-destructive"
                  data-testid="text-edit-webhook-error"
                >
                  {editError}
                </p>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => {
                if (!updateSubscriptionMut.isPending) {
                  setEditTarget(null);
                  setEditError(null);
                }
              }}
              disabled={updateSubscriptionMut.isPending}
              data-testid="button-cancel-edit-webhook"
            >
              Cancel
            </Button>
            <Button
              onClick={onClickSaveEdit}
              disabled={updateSubscriptionMut.isPending}
              data-testid="button-save-edit-webhook"
            >
              {updateSubscriptionMut.isPending ? "Saving..." : "Save changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={showDisableConfirm}
        onOpenChange={(open) => {
          if (!open) setShowDisableConfirm(false);
        }}
      >
        <AlertDialogContent data-testid="dialog-confirm-disable-subscription">
          <AlertDialogHeader>
            <AlertDialogTitle>Disable this subscription?</AlertDialogTitle>
            <AlertDialogDescription>
              The partner will stop receiving events immediately and won't
              get any new deliveries until you re-enable it.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex items-center gap-2 px-1">
            <Checkbox
              id="checkbox-skip-disable-confirm"
              data-testid="checkbox-skip-disable-confirm"
              onCheckedChange={(v) => {
                skipDisableConfirmRef.current = v === true;
              }}
            />
            <Label
              htmlFor="checkbox-skip-disable-confirm"
              className="text-sm font-normal cursor-pointer"
            >
              Don't ask again this session
            </Label>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-disable-subscription">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                setShowDisableConfirm(false);
                commitEdit();
              }}
              data-testid="button-confirm-disable-subscription"
            >
              Yes, disable
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Per-subscription edit history (actor + before/after diff). */}
      <Dialog
        open={historyTarget !== null}
        onOpenChange={(open) => {
          if (!open) setHistoryTarget(null);
        }}
      >
        <DialogContent className="max-w-2xl" data-testid="dialog-subscription-history">
          <DialogHeader>
            <DialogTitle>Edit history</DialogTitle>
            <DialogDescription>
              Every saved change to this subscription's URL, event types, or active flag.
              Newest first. Up to the last 200 edits.
            </DialogDescription>
          </DialogHeader>
          {historyTarget ? (
            <div
              className="text-xs text-muted-foreground font-mono break-all"
              data-testid="text-history-subscription-url"
            >
              {historyTarget.url}
            </div>
          ) : null}
          <div className="mt-2 max-h-[60vh] overflow-y-auto pr-1">
            {historyQuery.isLoading ? (
              <p
                className="text-xs text-muted-foreground"
                data-testid="text-subscription-history-loading"
              >
                Loading history...
              </p>
            ) : historyQuery.error ? (
              <p
                className="text-xs text-destructive"
                data-testid="text-subscription-history-error"
              >
                {(historyQuery.error as Error).message}
              </p>
            ) : (historyQuery.data?.rows.length ?? 0) === 0 ? (
              <p
                className="text-xs text-muted-foreground"
                data-testid="text-subscription-history-empty"
              >
                No edits recorded for this subscription yet.
              </p>
            ) : (
              <ul
                className="space-y-2"
                data-testid="list-subscription-history"
              >
                {historyQuery.data!.rows.map((a) => {
                  const actor = a.actor_name
                    ?? (a.actor_user_id != null
                      ? `User #${a.actor_user_id}`
                      : "system");
                  const urlChanged =
                    a.previous_url !== null &&
                    a.new_url !== null &&
                    a.previous_url !== a.new_url;
                  const prevEvents = a.previous_event_types ?? [];
                  const newEvents = a.new_event_types ?? [];
                  const eventsChanged =
                    prevEvents.length !== newEvents.length ||
                    prevEvents.some((e, i) => e !== newEvents[i]);
                  const activeChanged =
                    a.previous_active !== null &&
                    a.new_active !== null &&
                    a.previous_active !== a.new_active;
                  return (
                    <li
                      key={a.id}
                      className="rounded-md border bg-muted/30 p-2 text-xs"
                      data-testid={`row-subscription-history-${a.id}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant="secondary" className="text-[10px]">
                          Edited
                        </Badge>
                        <span className="text-[10px] text-muted-foreground tabular-nums">
                          {new Date(a.created_at).toLocaleString()}
                        </span>
                      </div>
                      <div className="mt-1 text-muted-foreground">
                        by{" "}
                        <span
                          className="font-medium text-foreground"
                          data-testid={`text-subscription-history-actor-${a.id}`}
                        >
                          {actor}
                        </span>
                      </div>
                      {urlChanged ? (
                        <div
                          className="mt-1.5"
                          data-testid={`row-subscription-history-url-${a.id}`}
                        >
                          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            URL
                          </div>
                          <div className="font-mono break-all line-through text-muted-foreground">
                            {a.previous_url}
                          </div>
                          <div className="font-mono break-all text-foreground">
                            {a.new_url}
                          </div>
                        </div>
                      ) : null}
                      {eventsChanged ? (
                        <div
                          className="mt-1.5"
                          data-testid={`row-subscription-history-events-${a.id}`}
                        >
                          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            Event types
                          </div>
                          <div className="flex flex-wrap gap-1 mt-0.5">
                            {prevEvents.map((e) => (
                              <Badge
                                key={`p-${e}`}
                                variant="outline"
                                className="text-[10px] line-through text-muted-foreground"
                              >
                                {e}
                              </Badge>
                            ))}
                          </div>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {newEvents.map((e) => (
                              <Badge
                                key={`n-${e}`}
                                variant="outline"
                                className="text-[10px]"
                              >
                                {e}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {activeChanged ? (
                        <div
                          className="mt-1.5"
                          data-testid={`row-subscription-history-active-${a.id}`}
                        >
                          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            Active
                          </div>
                          <div className="font-mono">
                            <span className="line-through text-muted-foreground">
                              {a.previous_active ? "true" : "false"}
                            </span>
                            {" → "}
                            <span className="text-foreground">
                              {a.new_active ? "true" : "false"}
                            </span>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setHistoryTarget(null)}
              data-testid="button-close-subscription-history"
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={testTarget !== null} onOpenChange={(open) => { if (!open) setTestTarget(null); }}>
        <DialogContent data-testid="dialog-send-test" className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Send test event</DialogTitle>
            <DialogDescription>
              Pick which subscribed event type to fire and edit the JSON
              payload before sending. Only subscriptions whose scope matches
              the source branch will receive the delivery.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="select-test-event-type">Event type</Label>
              <Select
                value={testEventType}
                onValueChange={onChangeTestEventType}
                disabled={subscribedEventTypes.length === 0}
              >
                <SelectTrigger id="select-test-event-type" data-testid="select-test-event-type">
                  <SelectValue placeholder="Pick an event" />
                </SelectTrigger>
                <SelectContent>
                  {subscribedEventTypes.length === 0 ? (
                    <SelectItem value="ping.test">ping.test</SelectItem>
                  ) : (
                    subscribedEventTypes.map((evt) => (
                      <SelectItem key={evt} value={evt} data-testid={`select-test-event-option-${evt}`}>
                        {evt}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                Constrained to this subscription's subscribed events.
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="textarea-test-payload">Payload (JSON)</Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setTestPayloadText(defaultPayloadJsonFor(testEventType));
                    setTestPayloadError(null);
                  }}
                  disabled={sendTest.isPending}
                  data-testid="button-reset-test-payload"
                  title="Replace the textarea with the default sample for the selected event."
                >
                  Reset to default
                </Button>
              </div>
              <Textarea
                id="textarea-test-payload"
                value={testPayloadText}
                onChange={(e) => onChangeTestPayload(e.target.value)}
                rows={14}
                spellCheck={false}
                className="font-mono text-xs"
                disabled={sendTest.isPending}
                data-testid="textarea-test-payload"
                aria-invalid={testPayloadError !== null}
                aria-describedby={testPayloadError !== null ? "text-test-payload-error" : undefined}
              />
              {testPayloadError !== null ? (
                <p
                  id="text-test-payload-error"
                  className="text-xs text-destructive"
                  data-testid="text-test-payload-error"
                  role="alert"
                >
                  {testPayloadError}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Edit any field. The shape mirrors the production payload for the selected event.
                </p>
              )}
            </div>

            {isOrgAdmin ? (
              <div className="space-y-2">
                <Label>Source branch</Label>
                <Select value={testBranch === "" ? "__all__" : testBranch} onValueChange={(v) => setTestBranch(v === "__all__" ? "" : v)}>
                  <SelectTrigger data-testid="select-test-branch">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">All branches (org-wide)</SelectItem>
                    {(branchesQuery.data ?? []).map((b) => (
                      <SelectItem key={b.id} value={String(b.id)}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  Defaulted to this subscription's scope. Pick a different branch to verify cross-scope filtering.
                </p>
              </div>
            ) : null}
          </div>
          <DialogFooter className="flex-wrap gap-2 sm:justify-between">
            <Button
              variant="ghost"
              onClick={() => setTestTarget(null)}
              disabled={sendTest.isPending}
              data-testid="button-cancel-send-test"
            >
              Cancel
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                onClick={onClickSendDefaultTest}
                disabled={sendTest.isPending}
                data-testid="button-send-default-test"
                title='Fires the legacy {"hello":"world"} payload against the first subscribed event — same as the previous one-click "Send test" button.'
              >
                <Send className="h-4 w-4 mr-1" />
                {sendTest.isPending ? "Sending..." : "Send default"}
              </Button>
              <Button
                onClick={onClickSendCustomTest}
                disabled={sendTest.isPending || testPayloadError !== null}
                data-testid="button-confirm-send-test"
              >
                <Send className="h-4 w-4 mr-1" />
                {sendTest.isPending ? "Sending..." : "Send test event"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}
