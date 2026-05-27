// Shared helper for the opportunistic-reconnect pattern that every
// SSE stream on the Webhook Subscriptions page needs (saved-views
// events, subscriptions, audit-history filters).
//
// Background — Task #547 added the original `window.online` +
// `document.visibilitychange` listeners to the saved-views stream so
// admins returning to a backgrounded tab after a network blip
// reconnect within ~5s instead of waiting up to the 60s exponential
// backoff ceiling. Task #616 then duplicated the same block into the
// other two streams once they grew their own backoff loops. Each
// copy carries the same three moving parts:
//
//   1. A local `connected` flag that flips to true only after the
//      server emits `ready`, and back to false on `onerror` / unmount.
//      The flag has to live in the effect closure (rather than React
//      state) so the focus / online handlers read the freshest value
//      synchronously.
//   2. An `opportunisticReconnect` body that, if we're not already
//      connected, cancels any pending backoff timer, clears any
//      half-open EventSource, and runs `connect()` immediately.
//   3. The `window.online` + `document.visibilitychange` listener
//      pair (plus its cleanup) that calls the reconnect body when
//      the tab regains focus or the network comes back.
//
// Folding the pattern into this single helper means a future tweak
// to the recovery rule (extra gating, telemetry, ignoring duplicate
// visibility ticks) lands in one place — exactly the duplication
// risk that brought Task #616 into existence after Task #547.
//
// This is a plain factory rather than a React hook because the three
// callers already own their own `useEffect` lifecycle (with cancelled
// flags, retry timers, backoff state) and only need a stateful
// controller they can wire into the existing connect / onerror /
// cleanup hooks. Returning an object with `markConnected`,
// `markDisconnected`, and `detach` keeps the integration explicit at
// each call site.

/**
 * Caller-provided hooks the controller uses to recycle the SSE
 * lifecycle when the tab regains focus / the network comes back.
 * Each one is invoked synchronously (in order) from the
 * opportunistic-reconnect trigger.
 */
export interface OpportunisticReconnectLifecycle {
  /**
   * Cancel any pending exponential-backoff timer and reset the retry
   * counter so the next attempt fires immediately and (if it fails)
   * starts the backoff over from the base delay. This is an
   * externally-signalled "the network is probably back now" prompt,
   * not another failed retry.
   */
  resetBackoff: () => void;
  /**
   * Close any in-flight (possibly half-open) EventSource so the
   * follow-up `connect()` can construct a fresh one rather than
   * racing two sockets. Safe to call when no EventSource is open.
   */
  closeEs: () => void;
  /** Open a fresh EventSource (caller's existing `connect()`). */
  connect: () => void;
}

export interface OpportunisticSseReconnectController {
  /** Call from the SSE `ready` handler to enable the gate. */
  markConnected: () => void;
  /** Call from `onerror` (or any disconnect path) to re-arm the gate. */
  markDisconnected: () => void;
  /**
   * Remove the focus + online listeners. Call from the effect
   * cleanup function — paired with the `attach` call.
   */
  detach: () => void;
}

/**
 * Attach the `window.online` + `document.visibilitychange` listeners
 * that fire the opportunistic-reconnect trigger. Returns a
 * controller the caller wires into its connect / onerror / cleanup
 * paths.
 *
 * The `connected` gate starts false — that's intentional: a stuck
 * pre-`ready` handshake is exactly the case where an online / focus
 * signal is the most useful "try again now" prompt, so we treat it
 * the same as a fully-dropped connection.
 */
export function attachOpportunisticSseReconnect(opts: {
  /**
   * Returns true once the surrounding effect has been cancelled
   * (cleanup ran). The trigger short-circuits so a late focus tick
   * after teardown can't spawn a reconnect against a dead effect.
   */
  isCancelled: () => boolean;
  lifecycle: OpportunisticReconnectLifecycle;
}): OpportunisticSseReconnectController {
  let connected = false;

  const opportunisticReconnect = () => {
    if (opts.isCancelled()) return;
    if (connected) return;
    opts.lifecycle.resetBackoff();
    opts.lifecycle.closeEs();
    opts.lifecycle.connect();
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

  return {
    markConnected: () => {
      connected = true;
    },
    markDisconnected: () => {
      connected = false;
    },
    detach: () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("online", onOnline);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    },
  };
}
