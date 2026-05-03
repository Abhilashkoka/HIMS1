import { Activity } from "lucide-react";

/**
 * Physiotherapy & Rehabilitation addon — dashboard placeholder.
 *
 * Foundation scope only. The clinical workflow surfaces (referrals,
 * episodes, assessments, treatment plans, sessions, HEP builder, IPD
 * post-surgical rehab, AI panels, reports) will replace this stub as
 * each follow-up task lands.
 */
export default function PhysioDashboard() {
  return (
    <div className="p-6 max-w-3xl mx-auto">
      <div className="flex items-center gap-3 mb-4">
        <Activity className="h-7 w-7 text-emerald-600" />
        <h1
          className="text-2xl font-semibold"
          data-testid="text-physio-dashboard-title"
        >
          Physiotherapy &amp; Rehabilitation
        </h1>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Module foundation installed. Clinical workflow screens
        (referrals, assessments, treatment plans, session notes,
        HEP builder, IPD rehab) will appear here as the addon's
        feature tasks are merged.
      </p>
      <div
        className="rounded-lg border border-dashed p-6 bg-muted/20"
        data-testid="card-physio-foundation-status"
      >
        <h2 className="text-sm font-medium mb-2">Foundation status</h2>
        <ul className="text-sm space-y-1 text-muted-foreground list-disc pl-5">
          <li>Database schema (17 <code>physio_*</code> tables) bootstrapped</li>
          <li>
            Settings flags wired into <code>org_settings</code> for
            one-click enable/disable
          </li>
          <li>
            <code>/api/physio/*</code> routes mounted behind a strict
            org+branch feature guard
          </li>
        </ul>
      </div>
    </div>
  );
}
