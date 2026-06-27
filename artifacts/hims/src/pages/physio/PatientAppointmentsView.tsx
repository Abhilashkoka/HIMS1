/**
 * PatientAppointmentsView — Task #1081 + Task #1130.
 *
 * Public, token-gated page rendered at
 *   /physio/portal/appointments/:token
 *
 * Lets a physio patient see their upcoming and recent past sessions
 * without having to log in. The token here is the same one used by
 * `PatientHepPortal` / `PatientProgressView`; the API resolves it to
 * a HEP, then shows every appointment for the HEP's patient.
 *
 * Patient actions:
 *  - "I'll be there" — confirms attendance. The server stamps
 *    `patient_confirmed_at` and immediately recomputes the no-show
 *    risk score, so coordinators see the lower number without
 *    waiting for the J2 cron sweep.
 *  - "Ask to reschedule" — opens a slot picker (Task #1102). The
 *    patient sees the next ~10 open slots for their physio and can
 *    pick one directly: the old appointment is marked rescheduled
 *    (cancelled with a reason) and a fresh `scheduled` row is created
 *    already patient-confirmed. The coordinator still gets an in-app
 *    notification (`physio_self_rebooked`) but it's informational —
 *    no call-back needed. When no slots are available (or the physio
 *    is unknown) the patient falls back to the original call-me-back
 *    request (`physio_reschedule_requested`), which leaves the
 *    calendar untouched for staff to action.
 *
 * Task #1130 — offline support. Patients land on this page from the
 * HEP portal's "See and confirm your appointments" link. The HEP
 * portal already survives a flaky cellular outage (Task #1079); this
 * page now does too:
 *  - The most recent successful GET is cached in localStorage so a
 *    later mount with no signal can still render the list.
 *  - Confirm and reschedule taps that fail with a network error are
 *    queued locally — the row is updated optimistically and the
 *    patient sees "Saved locally, will sync when online" instead of
 *    a hard error. The queue is replayed when the browser fires
 *    `online` (or when the patient hits "Try now" on the banner).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "wouter";
import {
  CalendarCheck,
  CalendarClock,
  Check,
  Clock,
  CloudOff,
  History,
  RefreshCw,
} from "lucide-react";
import {
  physioPortalGet,
  physioPortalPost,
  fetchPhysioPortalSlots,
  rebookPhysioPortalAppointment,
  type PhysioPortalAppointmentActionResponse,
  type PhysioPortalMyAppointment,
  type PhysioPortalMyAppointmentsResponse,
  type PhysioPortalOpenSlot,
  type PortalApiError,
} from "@/lib/physio-portal-api";
import {
  cacheAppointments,
  enqueueAppointmentAction,
  flushAppointmentQueue,
  formatRejectedAppointmentNotice,
  getOldestAppointmentQueuedAt,
  isLikelyOffline,
  isNetworkFailure,
  loadAppointmentQueue,
  loadCachedAppointments,
  type QueuedAppointmentAction,
  type QueuedAppointmentEntry,
  type RejectedAppointmentAction,
} from "@/lib/physio-portal-offline";
import { formatAge } from "./PatientHepPortal";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { InstallPrompt } from "@/components/InstallPrompt";

type ActionState =
  | { kind: "idle" }
  | { kind: "confirming"; apptId: number }
  | { kind: "rescheduling"; apptId: number }
  | { kind: "submitting"; apptId: number; mode: "confirm" | "reschedule" };

type DataSource = "network" | "cache" | "none";

export default function PatientAppointmentsView() {
  const params = useParams<{ token: string }>();
  const token = params.token ?? "";
  const [data, setData] = useState<PhysioPortalMyAppointmentsResponse | null>(null);
  const [source, setSource] = useState<DataSource>("none");
  const [err, setErr] = useState<PortalApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<ActionState>({ kind: "idle" });
  const [reason, setReason] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null);
  // Holds the raw rejected actions from the latest flush so we can
  // format the notice at render time against the most up-to-date
  // appointment list — that lets `formatRejectedAppointmentNotice`
  // name the date/time of each lost action (Task #1183) even when
  // the list is later refreshed in place.
  const [rejected, setRejected] = useState<RejectedAppointmentAction[] | null>(null);
  // Task #1283 — flips true the first time `cacheAppointments` reports
  // its localStorage write was refused (typically QuotaExceededError
  // on a shared/older Android phone). The page renders fine *now* from
  // the in-memory response, but the next offline open will have no
  // cache to fall back to. We surface a one-time, dismissible warning
  // so the patient can act before they're stranded without signal. The
  // ref guards against re-firing on every refetch.
  const [cacheWriteFailedNotice, setCacheWriteFailedNotice] = useState<boolean>(false);
  const cacheWriteFailedShownRef = useRef(false);
  const [queuedCount, setQueuedCount] = useState<number>(() =>
    token ? loadAppointmentQueue(token).length : 0,
  );
  const [oldestQueuedAt, setOldestQueuedAt] = useState<number | null>(() =>
    token ? getOldestAppointmentQueuedAt(token) : null,
  );
  const [manualFlushing, setManualFlushing] = useState(false);
  // Ticks once a minute so the "oldest update Xm ago" hint stays
  // accurate without re-rendering on every state change.
  const [now, setNow] = useState<number>(() => Date.now());
  const flushingRef = useRef(false);

  const refreshQueueCount = useCallback(() => {
    if (!token) return 0;
    const n = loadAppointmentQueue(token).length;
    setQueuedCount(n);
    setOldestQueuedAt(getOldestAppointmentQueuedAt(token));
    return n;
  }, [token]);

  /**
   * Task #1283 — surface a one-time warning when `cacheAppointments`
   * reports its storage write was refused. We gate on a ref so the
   * banner doesn't keep popping back into existence after the patient
   * dismisses it (every successful refetch re-attempts the cache
   * write, and on a full-disk phone every attempt will keep failing).
   */
  const noteCacheWriteFailure = useCallback((cacheWriteFailed: boolean) => {
    if (!cacheWriteFailed) return;
    if (cacheWriteFailedShownRef.current) return;
    cacheWriteFailedShownRef.current = true;
    setCacheWriteFailedNotice(true);
  }, []);

  const apply = useCallback((updated: PhysioPortalMyAppointment) => {
    setData((prev) => {
      if (!prev) return prev;
      const swap = (list: PhysioPortalMyAppointment[]) =>
        list.map((a) => (a.id === updated.id ? { ...a, ...updated } : a));
      return { ...prev, upcoming: swap(prev.upcoming), past: swap(prev.past) };
    });
  }, []);

  const sendQueuedAction = useCallback(
    (action: QueuedAppointmentAction) => {
      if (action.kind === "confirm") {
        return physioPortalPost<PhysioPortalAppointmentActionResponse>(
          `api/physio/public/my-appointments/${token}/${action.apptId}/confirm`,
          {},
        );
      }
      return physioPortalPost<PhysioPortalAppointmentActionResponse>(
        `api/physio/public/my-appointments/${token}/${action.apptId}/reschedule`,
        action.reason ? { reason: action.reason } : {},
      );
    },
    [token],
  );

  /**
   * Replay any queued actions for this token. Called on mount (in
   * case the patient closed the tab while offline), whenever the
   * browser tells us we're back online, and after the page-load
   * fetch succeeds.
   */
  const flushPending = useCallback(async () => {
    if (!token) return null;
    if (flushingRef.current) return null;
    flushingRef.current = true;
    try {
      const result = await flushAppointmentQueue(token, sendQueuedAction);
      // Apply each server-returned appointment so the UI swaps the
      // optimistic local row for the canonical server row.
      for (const a of result.applied) apply(a);
      const remaining = refreshQueueCount();
      if (result.sent > 0 && remaining === 0) {
        setQueuedNotice("Your saved updates have synced.");
      }
      if (result.rejected.length > 0) {
        setRejected(result.rejected);
      }
      return result;
    } finally {
      flushingRef.current = false;
    }
  }, [token, sendQueuedAction, refreshQueueCount, apply]);

  /**
   * "Try now" handler — same flush path as the online listener but
   * with a visible affordance so a captive-portal patient (where
   * `navigator.onLine` lies) can force a retry.
   */
  const handleManualFlush = useCallback(async () => {
    if (!token) return;
    if (manualFlushing) return;
    setManualFlushing(true);
    setQueuedNotice(null);
    setRejected(null);
    try {
      const result = await flushPending();
      if (result && result.sent === 0 && result.rejected.length === 0 && result.remaining > 0) {
        setQueuedNotice("Still can't reach the server. We'll keep trying.");
      }
    } finally {
      setManualFlushing(false);
    }
  }, [token, manualFlushing, flushPending]);

  // Fetch the appointments list from the network, caching on success
  // and falling back to cache on network failure. Returns the new
  // source so callers (e.g. the reconnect handler) can react.
  const fetchAppointments = useCallback(
    async (opts: { showLoading: boolean }): Promise<DataSource> => {
      if (!token) return "none";
      if (opts.showLoading) {
        setLoading(true);
        setErr(null);
      }
      try {
        const d = await physioPortalGet<PhysioPortalMyAppointmentsResponse>(
          `api/physio/public/my-appointments/${token}`,
        );
        const { cacheWriteFailed } = cacheAppointments(token, d);
        noteCacheWriteFailure(cacheWriteFailed);
        setData(d);
        setSource("network");
        if (!opts.showLoading) setErr(null);
        return "network";
      } catch (e: unknown) {
        if (isNetworkFailure(e)) {
          const cached = loadCachedAppointments(token);
          if (cached) {
            // Rehydrate the optimistic confirm/reschedule badges from
            // the offline queue. The cached GET predates any offline
            // tap, so on its own it would show the row as un-actioned
            // — the patient would reopen the page after closing the
            // tab (or after a hard reload) and see no sign their
            // reschedule request landed, even though the reason is
            // safely queued on disk and will replay on reconnect.
            // Overlaying the queued actions here makes the badge
            // survive a fresh React mount, matching the live
            // optimistic update they saw before the reload.
            setData(overlayQueuedActions(cached.response, loadAppointmentQueue(token)));
            setSource("cache");
            return "cache";
          }
        }
        setErr((e ?? { status: 0, code: "OFFLINE" }) as PortalApiError);
        return "none";
      } finally {
        if (opts.showLoading) setLoading(false);
      }
    },
    [token, noteCacheWriteFailure],
  );

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    void fetchAppointments({ showLoading: true }).then((src) => {
      if (cancelled) return;
      // We have signal — drain anything queued from earlier.
      if (src === "network") void flushPending();
    });
    refreshQueueCount();
    return () => {
      cancelled = true;
    };
  }, [token, fetchAppointments, flushPending, refreshQueueCount]);

  // Drain on reconnect. If we're currently displaying cached data,
  // also refetch so the banner clears and the patient sees the
  // canonical list.
  useEffect(() => {
    if (!token) return;
    const onOnline = () => {
      void flushPending();
      if (source === "cache") {
        void fetchAppointments({ showLoading: false });
      }
    };
    const onOffline = () => {
      refreshQueueCount();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [token, source, fetchAppointments, flushPending, refreshQueueCount]);

  // Keep "oldest queued Xm ago" honest while the tab sits open on a
  // stuck queue. Skip the timer entirely when the queue is empty so
  // we don't wake the device for nothing.
  useEffect(() => {
    if (oldestQueuedAt == null) return;
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [oldestQueuedAt]);

  const submitConfirm = async (apptId: number) => {
    setAction({ kind: "submitting", apptId, mode: "confirm" });
    setActionError(null);
    setQueuedNotice(null);
    try {
      const r = await physioPortalPost<PhysioPortalAppointmentActionResponse>(
        `api/physio/public/my-appointments/${params.token}/${apptId}/confirm`,
        {},
      );
      apply(r.appointment);
      setAction({ kind: "idle" });
      // We just succeeded — drain anything else queued from earlier.
      void flushPending();
    } catch (e) {
      if (isNetworkFailure(e)) {
        const { rejected: storageRejection } = enqueueAppointmentAction(token, {
          kind: "confirm",
          apptId,
        });
        refreshQueueCount();
        if (storageRejection) {
          // The localStorage write was refused — almost always
          // QuotaExceededError on a shared/older Android phone
          // (Task #1216). The action is *not* on disk, so we must
          // NOT reassure the patient that it was queued and we must
          // NOT optimistically flip the row to "You confirmed" —
          // that lie would have them turn up thinking they'd
          // confirmed when they hadn't. Surface the per-action
          // notice with the STORAGE_FULL reason line via the same
          // rejected-notice path Task #1183 set up.
          setRejected((prev) => [...(prev ?? []), storageRejection]);
          setAction({ kind: "idle" });
          return;
        }
        // Optimistic update so the row immediately shows "You confirmed"
        // — same UX promise as the HEP portal's offline submit.
        apply(makeOptimisticConfirm(apptId, data));
        setQueuedNotice("Saved locally, will sync when online.");
        setAction({ kind: "idle" });
        return;
      }
      const er = e as PortalApiError;
      setActionError(er?.message ?? `Could not confirm (${er?.code ?? "ERROR"})`);
      setAction({ kind: "idle" });
    }
  };

  const submitReschedule = async (apptId: number) => {
    setAction({ kind: "submitting", apptId, mode: "reschedule" });
    setActionError(null);
    setQueuedNotice(null);
    const reasonText = reason.trim() || undefined;
    try {
      const r = await physioPortalPost<PhysioPortalAppointmentActionResponse>(
        `api/physio/public/my-appointments/${params.token}/${apptId}/reschedule`,
        { reason: reasonText },
      );
      apply(r.appointment);
      setReason("");
      setAction({ kind: "idle" });
      void flushPending();
    } catch (e) {
      if (isNetworkFailure(e)) {
        const { rejected: storageRejection } = enqueueAppointmentAction(token, {
          kind: "reschedule",
          apptId,
          reason: reasonText,
        });
        refreshQueueCount();
        if (storageRejection) {
          // Same quota story as the confirm branch (Task #1216) —
          // the reschedule request never made it to disk so we
          // must not pretend it did. Don't clear the typed reason
          // either: keep the reschedule card open with the text
          // still in the textbox so the patient can copy it
          // elsewhere or re-tap on a different device (Task
          // #1284).
          setRejected((prev) => [...(prev ?? []), storageRejection]);
          setAction({ kind: "rescheduling", apptId });
          return;
        }
        apply(makeOptimisticReschedule(apptId, reasonText, data));
        setReason("");
        setQueuedNotice("Saved locally, will sync when online.");
        setAction({ kind: "idle" });
        return;
      }
      const er = e as PortalApiError;
      setActionError(er?.message ?? `Could not send request (${er?.code ?? "ERROR"})`);
      setAction({ kind: "idle" });
    }
  };

  // Task #1102 — patient picks an open slot and we rebook on the spot.
  // Unlike confirm/reschedule this is online-only: a queued offline
  // pick could land on a slot that's since been taken, so we surface a
  // clear "try again" instead of optimistically queueing.
  const submitRebook = async (apptId: number, slot: PhysioPortalOpenSlot) => {
    setAction({ kind: "submitting", apptId, mode: "reschedule" });
    setActionError(null);
    setQueuedNotice(null);
    const reasonText = reason.trim() || undefined;
    try {
      await rebookPhysioPortalAppointment(token, apptId, {
        date: slot.date,
        startTime: slot.startTime,
        endTime: slot.endTime,
        reason: reasonText,
      });
      setReason("");
      setAction({ kind: "idle" });
      setQueuedNotice("All set — your new time is booked and confirmed.");
      // Refetch so the cancelled old row and the new confirmed row both
      // appear with their canonical server state.
      void fetchAppointments({ showLoading: false });
    } catch (e) {
      const er = e as PortalApiError;
      if (isNetworkFailure(e)) {
        setActionError(
          "We couldn't reach the clinic to book that slot. Please check your connection and try again.",
        );
      } else if (er?.code === "SLOT_TAKEN") {
        setActionError("That time was just taken — please pick another slot.");
      } else if (er?.code === "SLOT_NOT_OFFERED") {
        setActionError("That time isn't available anymore — please pick from the listed slots.");
      } else if (er?.code === "APPT_NOT_RESCHEDULABLE") {
        setActionError("This session can't be rescheduled here anymore — please call the clinic.");
      } else {
        setActionError(er?.message ?? `Could not book that slot (${er?.code ?? "ERROR"})`);
      }
      // Reopen the picker so the patient can choose again (and we
      // re-fetch a fresh slot list on remount).
      setAction({ kind: "rescheduling", apptId });
    }
  };

  if (loading) {
    return (
      <Shell>
        <div
          className="flex justify-center py-10"
          aria-busy="true"
          data-testid="appts-loading"
        >
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent" />
        </div>
      </Shell>
    );
  }

  if (err || !data) {
    return (
      <Shell>
        <div
          className="rounded-md border bg-rose-50 border-rose-200 p-4 text-sm text-rose-900"
          data-testid="appts-error"
        >
          <h2 className="font-medium mb-1">This link doesn't seem to work.</h2>
          <p>The link may have expired. Please ask your physio for a new one.</p>
        </div>
      </Shell>
    );
  }

  const offline = source === "cache" || isLikelyOffline();

  return (
    <Shell>
      <header className="mb-4">
        <div className="flex items-center gap-2 mb-1">
          <CalendarClock className="h-5 w-5 text-emerald-600" />
          <h1 className="text-xl font-semibold flex-1" data-testid="appts-title">
            Your physio appointments
          </h1>
          <InstallPrompt label="Install" />
        </div>
        <p className="text-sm text-muted-foreground">
          Confirm you'll be there, or ask the clinic to find a new slot.
        </p>
      </header>

      {(offline || queuedCount > 0) && (
        <div
          className="mb-3 rounded-md border bg-slate-50 border-slate-200 p-2 text-xs text-slate-700 flex flex-wrap items-center gap-2"
          data-testid="appts-offline-banner"
        >
          <CloudOff className="h-3.5 w-3.5 text-slate-500" />
          <span className="flex-1 min-w-0">
            {queuedCount > 0 ? (
              <>
                <span data-testid="appts-queue-count">
                  {queuedCount} update{queuedCount === 1 ? "" : "s"} waiting to sync
                </span>
                {oldestQueuedAt != null && (
                  <>
                    {" · "}
                    <span data-testid="appts-queue-oldest">
                      oldest {formatAge(now - oldestQueuedAt)} ago
                    </span>
                  </>
                )}
                {offline && " · you appear to be offline"}
              </>
            ) : (
              "You're offline. We're showing your saved appointments — anything you tap will sync once you're back online."
            )}
          </span>
          {queuedCount > 0 && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-xs"
              onClick={() => void handleManualFlush()}
              disabled={manualFlushing}
              data-testid="button-appts-retry-sync"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 mr-1 ${manualFlushing ? "animate-spin" : ""}`}
              />
              {manualFlushing ? "Trying…" : "Try now"}
            </Button>
          )}
        </div>
      )}

      {cacheWriteFailedNotice && (
        <div
          className="mb-3 rounded-md border bg-amber-50 border-amber-200 p-2 text-xs text-amber-900 flex items-start gap-2"
          data-testid="appts-cache-write-failed-notice"
          role="status"
        >
          <CloudOff className="h-3.5 w-3.5 text-amber-700 mt-0.5" />
          <span className="flex-1">
            We couldn't save your appointments for offline use — try freeing some space on your phone or open this link on a different device. Otherwise they may not load next time you're without signal.
          </span>
          <button
            type="button"
            className="text-amber-900 underline"
            onClick={() => setCacheWriteFailedNotice(false)}
            data-testid="button-appts-dismiss-cache-write-failed"
          >
            Dismiss
          </button>
        </div>
      )}

      {rejected && rejected.length > 0 && (
        <div
          className="mb-3 rounded-md border bg-amber-50 border-amber-200 p-2 text-xs text-amber-900 flex items-start gap-2"
          data-testid="appts-rejected-notice"
          role="status"
        >
          <ul className="flex-1 space-y-1 list-disc list-inside">
            {formatRejectedAppointmentNotice(rejected, [
              ...(data?.upcoming ?? []),
              ...(data?.past ?? []),
            ]).map((line, i) => (
              <li key={i} data-testid={`appts-rejected-line-${i}`}>
                {line}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="text-amber-900 underline"
            onClick={() => setRejected(null)}
            data-testid="button-appts-dismiss-rejected"
          >
            Dismiss
          </button>
        </div>
      )}

      <section
        className="rounded-md border bg-card p-4 mb-4"
        data-testid="appts-upcoming-section"
      >
        <div className="flex items-center gap-2 mb-3">
          <CalendarCheck className="h-4 w-4 text-emerald-600" />
          <h2 className="text-sm font-medium">Coming up</h2>
        </div>
        {data.upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="appts-upcoming-empty">
            You don't have any upcoming sessions on the calendar. Your physio will book
            the next one when you're due.
          </p>
        ) : (
          <ul className="space-y-3" data-testid="appts-upcoming-list">
            {data.upcoming.map((a) => (
              <AppointmentRow
                key={a.id}
                appt={a}
                upcoming
                onStartConfirm={() => {
                  setActionError(null);
                  setAction({ kind: "confirming", apptId: a.id });
                }}
                onStartReschedule={() => {
                  setActionError(null);
                  setReason("");
                  setAction({ kind: "rescheduling", apptId: a.id });
                }}
              />
            ))}
          </ul>
        )}
      </section>

      {action.kind === "confirming" && (
        <ConfirmCard
          appt={data.upcoming.find((x) => x.id === action.apptId)}
          onCancel={() => setAction({ kind: "idle" })}
          onSubmit={() => void submitConfirm(action.apptId)}
        />
      )}
      {action.kind === "rescheduling" && (
        <RescheduleCard
          appt={data.upcoming.find((x) => x.id === action.apptId)}
          token={token}
          reason={reason}
          onReason={setReason}
          onCancel={() => setAction({ kind: "idle" })}
          onPickSlot={(slot) => void submitRebook(action.apptId, slot)}
          onSubmitRequest={() => void submitReschedule(action.apptId)}
        />
      )}
      {action.kind === "submitting" && (
        <div
          className="rounded-md border bg-card p-3 mb-4 text-sm flex items-center gap-2"
          data-testid="appts-action-submitting"
        >
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent" />
          {action.mode === "confirm" ? "Confirming…" : "Sending request…"}
        </div>
      )}
      {actionError && (
        <div
          className="rounded-md border bg-rose-50 border-rose-200 p-3 mb-4 text-sm text-rose-900"
          data-testid="appts-action-error"
        >
          {actionError}
        </div>
      )}
      {queuedNotice && (
        <div
          className="rounded-md border bg-amber-50 border-amber-200 p-3 mb-4 text-sm text-amber-900"
          data-testid="appts-queued-notice"
        >
          {queuedNotice}
        </div>
      )}

      <section className="rounded-md border bg-card p-4" data-testid="appts-past-section">
        <div className="flex items-center gap-2 mb-3">
          <History className="h-4 w-4 text-emerald-600" />
          <h2 className="text-sm font-medium">Recent visits</h2>
        </div>
        {data.past.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="appts-past-empty">
            Your past sessions will show up here once you've started care.
          </p>
        ) : (
          <ul className="space-y-2 text-sm" data-testid="appts-past-list">
            {data.past.map((a) => (
              <AppointmentRow key={a.id} appt={a} upcoming={false} />
            ))}
          </ul>
        )}
      </section>

      <p className="text-xs text-muted-foreground text-center mt-4">
        This page is private to you. Don't share the link with others.
      </p>
    </Shell>
  );
}

/**
 * Replay the queued offline actions on top of a cached
 * appointments response so the optimistic confirm / reschedule
 * badges survive a fresh React mount (closing the tab or a hard
 * reload while still offline). The cached GET is from *before* the
 * patient's offline tap, so without this overlay the row would show
 * as un-actioned on the next mount even though the action is safely
 * queued on disk. Each entry is replayed in queued-at order through
 * the same `makeOptimistic*` helpers the live submit path uses, so
 * the rehydrated state matches exactly what the patient saw before
 * the reload. Entries whose appointment is no longer in the list are
 * silently no-ops (the swap finds no matching row), same as `apply`.
 */
function overlayQueuedActions(
  response: PhysioPortalMyAppointmentsResponse,
  queue: QueuedAppointmentEntry[],
): PhysioPortalMyAppointmentsResponse {
  if (queue.length === 0) return response;
  let result = response;
  const ordered = queue.slice().sort((a, b) => a.queuedAt - b.queuedAt);
  for (const entry of ordered) {
    const optimistic =
      entry.action.kind === "confirm"
        ? makeOptimisticConfirm(entry.action.apptId, result)
        : makeOptimisticReschedule(entry.action.apptId, entry.action.reason, result);
    const swap = (list: PhysioPortalMyAppointment[]) =>
      list.map((a) => (a.id === optimistic.id ? { ...a, ...optimistic } : a));
    result = { ...result, upcoming: swap(result.upcoming), past: swap(result.past) };
  }
  return result;
}

function makeOptimisticConfirm(
  apptId: number,
  data: PhysioPortalMyAppointmentsResponse | null,
): PhysioPortalMyAppointment {
  const now = new Date().toISOString();
  const existing = data?.upcoming.find((a) => a.id === apptId);
  if (!existing) {
    // Fallback skeleton — `apply` will only swap rows that exist, so
    // this never gets rendered, but the type wants the full shape.
    return {
      id: apptId,
      appointmentDate: null,
      startTime: null,
      endTime: null,
      appointmentType: null,
      appointmentStatus: "scheduled",
      patientConfirmedAt: now,
      rescheduleRequestedAt: null,
      rescheduleRequestReason: null,
    };
  }
  return {
    ...existing,
    patientConfirmedAt: now,
    // Mirror the server: a fresh confirmation supersedes a prior
    // reschedule request so the row's UI state is internally
    // consistent.
    rescheduleRequestedAt: null,
    rescheduleRequestReason: null,
  };
}

function makeOptimisticReschedule(
  apptId: number,
  reason: string | undefined,
  data: PhysioPortalMyAppointmentsResponse | null,
): PhysioPortalMyAppointment {
  const now = new Date().toISOString();
  const existing = data?.upcoming.find((a) => a.id === apptId);
  if (!existing) {
    return {
      id: apptId,
      appointmentDate: null,
      startTime: null,
      endTime: null,
      appointmentType: null,
      appointmentStatus: "scheduled",
      patientConfirmedAt: null,
      rescheduleRequestedAt: now,
      rescheduleRequestReason: reason ?? null,
    };
  }
  return {
    ...existing,
    rescheduleRequestedAt: now,
    rescheduleRequestReason: reason ?? null,
    // Mirror the server: a reschedule clears any prior confirmation.
    patientConfirmedAt: null,
  };
}

function AppointmentRow({
  appt,
  upcoming,
  onStartConfirm,
  onStartReschedule,
}: {
  appt: PhysioPortalMyAppointment;
  upcoming: boolean;
  onStartConfirm?: () => void;
  onStartReschedule?: () => void;
}) {
  const tone = statusTone(appt);
  return (
    <li
      className="rounded-md border p-3"
      data-testid={`appt-${appt.id}`}
      data-status={appt.appointmentStatus ?? ""}
    >
      <div className="flex flex-wrap items-center gap-2 justify-between">
        <div className="min-w-0">
          <div className="font-medium text-sm flex items-center gap-2 flex-wrap">
            <span data-testid={`appt-${appt.id}-date`}>{formatDate(appt.appointmentDate)}</span>
            {appt.startTime && (
              <span className="text-muted-foreground inline-flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {formatTime(appt.startTime)}
              </span>
            )}
          </div>
          <div className="text-xs text-muted-foreground mt-0.5 capitalize">
            {(appt.appointmentType ?? "session").replace(/_/g, " ")}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {tone && (
            <Badge variant={tone.variant} className={tone.className} data-testid={`appt-${appt.id}-status`}>
              {tone.label}
            </Badge>
          )}
        </div>
      </div>
      {upcoming && appt.appointmentStatus === "scheduled" && (
        <div className="flex items-center gap-2 flex-wrap mt-3">
          {appt.patientConfirmedAt ? (
            <span
              className="text-xs text-emerald-700 inline-flex items-center gap-1"
              data-testid={`appt-${appt.id}-confirmed`}
            >
              <Check className="h-3 w-3" /> You confirmed
            </span>
          ) : (
            <Button
              size="sm"
              onClick={onStartConfirm}
              data-testid={`button-confirm-${appt.id}`}
            >
              I'll be there
            </Button>
          )}
          {appt.rescheduleRequestedAt ? (
            <span
              className="text-xs text-amber-800 inline-flex items-center gap-1"
              data-testid={`appt-${appt.id}-reschedule-pending`}
            >
              Reschedule requested — clinic will call you
            </span>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={onStartReschedule}
              data-testid={`button-reschedule-${appt.id}`}
            >
              Ask to reschedule
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

function ConfirmCard({
  appt,
  onCancel,
  onSubmit,
}: {
  appt: PhysioPortalMyAppointment | undefined;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  if (!appt) return null;
  return (
    <div
      className="rounded-md border bg-emerald-50 border-emerald-200 p-4 mb-4"
      data-testid="appts-confirm-card"
    >
      <h3 className="text-sm font-medium mb-1">Confirm your session</h3>
      <p className="text-sm text-emerald-900 mb-3">
        Confirming {formatDate(appt.appointmentDate)} at {formatTime(appt.startTime)} —
        thanks, your physio will know you're coming.
      </p>
      <div className="flex items-center justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel} data-testid="button-confirm-cancel">
          Not now
        </Button>
        <Button size="sm" onClick={onSubmit} data-testid="button-confirm-submit">
          Yes, I'll be there
        </Button>
      </div>
    </div>
  );
}

/**
 * RescheduleCard — Task #1102.
 *
 * Opens when the patient taps "Ask to reschedule". It loads the next
 * open slots for the appointment's physio and lets the patient pick
 * one directly (`onPickSlot`). When there are no slots to show — the
 * physio is unknown, fully booked for the window, or the slot fetch
 * failed — it falls back to the original call-me-back request
 * (`onSubmitRequest`), preserving the offline-friendly behaviour the
 * portal already had.
 */
function RescheduleCard({
  appt,
  token,
  reason,
  onReason,
  onCancel,
  onPickSlot,
  onSubmitRequest,
}: {
  appt: PhysioPortalMyAppointment | undefined;
  token: string;
  reason: string;
  onReason: (s: string) => void;
  onCancel: () => void;
  onPickSlot: (slot: PhysioPortalOpenSlot) => void;
  onSubmitRequest: () => void;
}) {
  const [slots, setSlots] = useState<PhysioPortalOpenSlot[] | null>(null);
  const [slotsError, setSlotsError] = useState(false);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const apptId = appt?.id;

  useEffect(() => {
    if (apptId == null) return;
    let cancelled = false;
    setLoadingSlots(true);
    setSlotsError(false);
    fetchPhysioPortalSlots(token, apptId)
      .then((r) => {
        if (cancelled) return;
        setSlots(r.slots);
      })
      .catch(() => {
        if (cancelled) return;
        setSlotsError(true);
        setSlots([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingSlots(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, apptId]);

  if (!appt) return null;
  const hasSlots = (slots?.length ?? 0) > 0;
  return (
    <div
      className="rounded-md border bg-amber-50 border-amber-200 p-4 mb-4"
      data-testid="appts-reschedule-card"
    >
      <h3 className="text-sm font-medium mb-1">Pick a new time</h3>
      <p className="text-sm text-amber-900 mb-3">
        {formatDate(appt.appointmentDate)} at {formatTime(appt.startTime)} doesn't
        work? {hasSlots
          ? "Choose one of your physio's open slots below — it's booked the moment you tap."
          : "Leave a note and a coordinator will reach out with a new slot."}
      </p>

      {loadingSlots ? (
        <div
          className="flex items-center gap-2 text-sm text-amber-900 py-2"
          data-testid="appts-slots-loading"
          aria-busy="true"
        >
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-amber-600 border-t-transparent" />
          Finding open times…
        </div>
      ) : hasSlots ? (
        <div
          className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3"
          data-testid="appts-slots-list"
        >
          {slots!.map((s) => (
            <Button
              key={`${s.date}-${s.startTime}`}
              size="sm"
              variant="outline"
              className="justify-start bg-white"
              onClick={() => onPickSlot(s)}
              data-testid={`button-slot-${s.date}-${s.startTime.slice(0, 5)}`}
            >
              <Clock className="h-3 w-3 mr-1.5 shrink-0" />
              <span className="truncate">
                {formatDate(s.date)} · {formatTime(s.startTime)}
              </span>
            </Button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-amber-900 mb-3" data-testid="appts-slots-empty">
          {slotsError
            ? "We couldn't load open times just now — send a request and the clinic will call you with a new slot."
            : "No open times to show right now — send a request and the clinic will call you with a new slot."}
        </p>
      )}

      <Label className="text-xs">Anything we should know? (optional)</Label>
      <Textarea
        rows={2}
        value={reason}
        onChange={(e) => onReason(e.target.value)}
        placeholder="Travelling that morning, can't make it"
        data-testid="appts-reschedule-reason"
      />
      <div className="flex items-center justify-end gap-2 mt-3">
        <Button
          size="sm"
          variant="ghost"
          onClick={onCancel}
          data-testid="button-reschedule-cancel"
        >
          Never mind
        </Button>
        <Button
          size="sm"
          variant={hasSlots ? "outline" : "default"}
          onClick={onSubmitRequest}
          data-testid="button-reschedule-submit"
        >
          {hasSlots ? "Ask the clinic to call me instead" : "Send request"}
        </Button>
      </div>
    </div>
  );
}

function statusTone(a: PhysioPortalMyAppointment):
  | { variant: "default" | "outline" | "secondary" | "destructive"; className?: string; label: string }
  | null {
  const s = a.appointmentStatus ?? "";
  if (s === "completed") return { variant: "outline", className: "text-emerald-700 border-emerald-300", label: "Done" };
  if (s === "cancelled") return { variant: "outline", className: "text-rose-700 border-rose-300", label: "Cancelled" };
  if (s === "no_show") return { variant: "outline", className: "text-rose-700 border-rose-300", label: "No-show" };
  if (s === "scheduled") {
    if (a.patientConfirmedAt) {
      return { variant: "outline", className: "text-emerald-700 border-emerald-300", label: "Confirmed" };
    }
    if (a.rescheduleRequestedAt) {
      return { variant: "outline", className: "text-amber-800 border-amber-300", label: "Reschedule asked" };
    }
    return { variant: "outline", label: "Scheduled" };
  }
  return null;
}

function formatDate(d: string | null): string {
  if (!d) return "TBD";
  // Render as "Mon, 12 May 2026" without pulling in a date library.
  const dt = new Date(`${d}T00:00:00`);
  if (Number.isNaN(dt.getTime())) return d;
  return dt.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatTime(t: string | null): string {
  if (!t) return "";
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) return t;
  const h = Number(m[1]);
  const mm = m[2];
  const am = h < 12;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${mm} ${am ? "AM" : "PM"}`;
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-slate-50 p-4">
      <div className="max-w-2xl mx-auto" data-testid="page-physio-patient-appointments">
        {children}
      </div>
    </div>
  );
}
