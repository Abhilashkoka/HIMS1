/**
 * Print-content sanitization helpers.
 * All values interpolated into print-window HTML must pass through escapeHtml()
 * to prevent XSS via clinical free-text fields (drug names, patient notes, etc.)
 */

export function escapeHtml(str: string | number | null | undefined): string {
  if (str == null) return "";
  const s = String(str);
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
