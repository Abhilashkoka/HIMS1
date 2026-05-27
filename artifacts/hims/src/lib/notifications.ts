// Thin wrapper around the browser Notification API. Keeps callers out
// of the permission-state weeds and degrades silently in environments
// (SSR, tests, older browsers, locked-down embedded WebViews) where
// `Notification` isn't defined or has been blocked.
//
// Used by the CRM Reports admin card to ping customer-success leads
// when the bulk health-score recompute cooldown elapses while they
// have the tab in the background (Task #704).

export type NotificationPermissionResult =
  | "granted"
  | "denied"
  | "default"
  | "unsupported";

/** True when the browser exposes a usable Notification constructor. */
export function notificationsSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

/** Current permission state, or "unsupported" when the API is missing. */
export function notificationPermission(): NotificationPermissionResult {
  if (!notificationsSupported()) return "unsupported";
  return window.Notification.permission as NotificationPermissionResult;
}

/**
 * Ask the user for permission. Safe to call even when already granted
 * or denied — the browser short-circuits and resolves with the
 * existing state. Resolves to "unsupported" instead of throwing in
 * environments without the API.
 */
export async function requestNotificationPermission(): Promise<NotificationPermissionResult> {
  if (!notificationsSupported()) return "unsupported";
  try {
    const result = await window.Notification.requestPermission();
    return result as NotificationPermissionResult;
  } catch {
    // Some browsers reject when called outside a user gesture; treat
    // that the same as a soft "default" so the caller can re-prompt.
    return "default";
  }
}

export interface ShowNotificationOptions {
  body?: string;
  /** Stable tag so re-firing replaces an existing notification in-place. */
  tag?: string;
  icon?: string;
  /** Click handler — focuses the originating window by default. */
  onClick?: () => void;
}

/**
 * Show a notification if (and only if) permission has already been
 * granted. Returns true when the notification was actually shown so
 * callers can fall back to an in-app toast otherwise.
 */
export function showNotification(
  title: string,
  options: ShowNotificationOptions = {},
): boolean {
  if (!notificationsSupported()) return false;
  if (window.Notification.permission !== "granted") return false;
  try {
    const n = new window.Notification(title, {
      body: options.body,
      tag: options.tag,
      icon: options.icon,
    });
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore — focus can throw in cross-origin embeds
      }
      options.onClick?.();
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}
