import { Router, type IRouter, type Request, type Response } from "express";

/**
 * Task #594 — standalone API spec preview page.
 *
 * The api-server artifact's preview path resolves to `/api`, so admins
 * triaging an incident occasionally land on the bare API surface
 * directly (rather than going through the HIMS web app). Previously
 * this returned a 404 because every route lives under a more
 * specific prefix. Now we render a tiny static "API Server" landing
 * page that mirrors the HIMS desktop + mobile chrome's "API replica
 * started X ago" badge (see `artifacts/hims/src/components/ApiReplicaUptime.tsx`)
 * so admins get the same "did this just restart?" tell on this
 * surface too.
 *
 * The page is intentionally framework-free (no React, no bundle):
 * - The badge is a small inline `<script>` that fetches
 *   `/api/public-api/system/uptime` and renders a `<span>`.
 * - The uptime endpoint is admin-gated server-side, so non-admins
 *   simply see the badge hidden (any non-2xx response, including
 *   401/403, hides the badge — same "fail-closed" behaviour the
 *   React component has).
 * - The relative-time formatter, tooltip wording, and replica-id
 *   suffix match the React component byte-for-byte so the two
 *   surfaces read identically when an admin flips between them.
 */
const router: IRouter = Router();

// Keep this in one place so the inline script and the HTML it serves
// agree on the testid/aria conventions used by the React badge. Test
// IDs are duplicated from `ApiReplicaUptime.tsx` so the same e2e
// selectors work against this surface.
const BADGE_TESTID = "badge-api-replica-uptime";
const VALUE_TESTID = "text-api-replica-uptime";
const REPLICA_TESTID = "text-api-replica-id";

const previewHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>HIMS API Server</title>
  <meta name="robots" content="noindex" />
  <style>
    :root {
      color-scheme: light dark;
      --fg: #0f172a;
      --fg-muted: #64748b;
      --bg: #f8fafc;
      --card: #ffffff;
      --border: #e2e8f0;
      --muted: #f1f5f9;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --fg: #e2e8f0;
        --fg-muted: #94a3b8;
        --bg: #020617;
        --card: #0f172a;
        --border: #1e293b;
        --muted: #1e293b;
      }
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      background: var(--bg);
      color: var(--fg);
      min-height: 100vh;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 16px 24px;
      border-bottom: 1px solid var(--border);
      background: var(--card);
    }
    header h1 {
      font-size: 16px;
      font-weight: 600;
      margin: 0;
    }
    header .sub {
      font-size: 12px;
      color: var(--fg-muted);
      margin-left: 8px;
    }
    main {
      max-width: 880px;
      margin: 0 auto;
      padding: 32px 24px;
    }
    main h2 {
      font-size: 14px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--fg-muted);
      margin: 24px 0 12px;
    }
    ul.endpoints {
      list-style: none;
      padding: 0;
      margin: 0;
      display: grid;
      gap: 8px;
    }
    ul.endpoints li {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px 16px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 13px;
    }
    .badge {
      display: none;
      align-items: center;
      gap: 6px;
      border: 1px solid var(--border);
      background: var(--muted);
      border-radius: 6px;
      padding: 4px 8px;
      font-size: 12px;
      font-weight: 500;
      color: var(--fg-muted);
      white-space: nowrap;
    }
    .badge[data-visible="true"] { display: inline-flex; }
    .badge .value {
      font-weight: 600;
      color: var(--fg);
      font-variant-numeric: tabular-nums;
    }
    .badge .replica {
      color: var(--fg-muted);
    }
    .badge svg {
      width: 12px;
      height: 12px;
      flex: none;
    }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>HIMS API Server<span class="sub">spec preview</span></h1>
    </div>
    <span
      class="badge"
      id="api-replica-uptime"
      data-testid="${BADGE_TESTID}"
      role="status"
      aria-live="polite"
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </svg>
      <span class="label">API replica started</span>
      <span class="value" data-testid="${VALUE_TESTID}"></span>
      <span class="replica" data-testid="${REPLICA_TESTID}" hidden></span>
    </span>
  </header>
  <main>
    <p>
      This is the standalone HIMS API server. The full clinical UI is served
      separately by the HIMS web app — admins generally only land here when
      hitting the API directly during incident triage. See
      <code>artifacts/api-server/docs/README.md</code> for the partner-API
      reference, the webhook event catalogue, and authentication details.
    </p>
    <h2>Health probes</h2>
    <ul class="endpoints">
      <li>GET /api/healthz</li>
      <li>GET /api/readyz</li>
    </ul>
  </main>
  <script>
    (function () {
      var el = document.getElementById("api-replica-uptime");
      if (!el) return;
      var labelEl = el.querySelector(".label");
      var valueEl = el.querySelector(".value");
      var replicaEl = el.querySelector(".replica");

      function formatRelative(ms) {
        var sec = Math.floor(ms / 1000);
        if (sec < 60) return sec + "s ago";
        var min = Math.floor(sec / 60);
        if (min < 60) return min + " minute" + (min === 1 ? "" : "s") + " ago";
        var hr = Math.floor(min / 60);
        if (hr < 24) return hr + " hour" + (hr === 1 ? "" : "s") + " ago";
        var d = Math.floor(hr / 24);
        return d + " day" + (d === 1 ? "" : "s") + " ago";
      }

      function hide() {
        el.setAttribute("data-visible", "false");
        el.setAttribute("aria-hidden", "true");
      }

      function show(payload) {
        var ms = payload && payload.processUptimeMs;
        if (typeof ms !== "number" || !isFinite(ms) || ms < 0) {
          hide();
          return;
        }
        var relative = formatRelative(ms);
        valueEl.textContent = relative;
        var replicaSuffix = "";
        if (payload.replicaId) {
          replicaSuffix = " (replica " + payload.replicaId + ")";
          replicaEl.textContent = "\u00b7 " + payload.replicaId;
          replicaEl.hidden = false;
        } else {
          replicaEl.textContent = "";
          replicaEl.hidden = true;
        }
        var startedAtLocal = "(unknown)";
        if (payload.startedAt) {
          var parsed = new Date(payload.startedAt);
          if (!isNaN(parsed.getTime())) {
            startedAtLocal = parsed.toLocaleString();
          }
        }
        var tooltip =
          "API replica started " + startedAtLocal + replicaSuffix +
          ". This is the uptime of the single API replica that handled" +
          " your latest request, not the cluster as a whole \u2014 other" +
          " replicas may have been up for longer or shorter.";
        el.setAttribute("title", tooltip);
        el.setAttribute(
          "aria-label",
          "API replica started " + relative + replicaSuffix
        );
        el.setAttribute("data-visible", "true");
        el.setAttribute("aria-hidden", "false");
      }

      function refresh() {
        fetch("/api/public-api/system/uptime", {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        })
          .then(function (res) {
            if (!res.ok) throw new Error("request failed " + res.status);
            return res.json();
          })
          .then(show)
          .catch(hide);
      }

      refresh();
      // Mirror the React component's 60s refetch cadence so the two
      // surfaces stay in sync when an admin flips between them.
      setInterval(refresh, 60000);
    })();
  </script>
</body>
</html>`;

function handlePreview(_req: Request, res: Response): void {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  // Don't cache so a deploy that changes this page (or the badge JS)
  // is picked up immediately by anyone on the page.
  res.setHeader("Cache-Control", "no-store");
  res.status(200).send(previewHtml);
}

// Mounted at the root of the API router (which itself lives at /api),
// so this responds to both `/api` and `/api/`.
router.get("/", handlePreview);

export default router;
