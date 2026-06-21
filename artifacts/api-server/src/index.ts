// Telemetry must be initialised BEFORE any instrumented module is imported
// (HTTP, Express, pg) so the auto-instrumentations can patch their targets.
import { initTelemetry, shutdownTelemetry } from "./lib/telemetry";
initTelemetry();

import { createServer } from "http";
import app from "./app";
import { logger } from "./lib/logger";
import { assertSessionSecret } from "./lib/security";
import { getCacheAdapter } from "./lib/cache";
import { shutdownQueue } from "./lib/queue";
import { initJobHandlers } from "./services/jobs";
import { startBackupScheduler, stopBackupScheduler } from "./services/backup-scheduler";
import { startPhysioScheduler, stopPhysioScheduler } from "./services/physio/scheduler";
import { startPaymentReconciler, stopPaymentReconciler } from "./services/payment-reconciler";
import {
  startWebhookFlusher,
  startWebhookDeliveryBodyPurger,
  startFilterRescueEventsPurger,
} from "./services/public-api/webhooks";
import { startWebhookExportPurger } from "./services/public-api/webhook-export-jobs";
import {
  startSharedViewEventsPurger,
  startSharedViewPresenceSweeper,
} from "./services/public-api/saved-views";
import { startSharedViewHideDigestScheduler } from "./services/public-api/saved-views-hide-digest";
import { startAuthorHideDigestScheduler } from "./services/public-api/saved-views-author-digest";
import { startUndoStagingJanitor } from "./services/public-api/undo-staging-janitor";
import { startSlowBillsQueryPurger } from "./services/public-api/bills-slow-queries";
import { startSlowVisitsQueryPurger } from "./services/public-api/visits-slow-queries";
import { startSlowPatientsQueryPurger } from "./services/public-api/patients-slow-queries";
import { shutdownPresenceBus } from "./realtime/presenceBus";
import { shutdownSharedViewEventsBus } from "./realtime/sharedViewEventsBus";

assertSessionSecret();
// Initialise the cache adapter early so the [Cache] line shows in boot logs.
getCacheAdapter();
initJobHandlers();
startBackupScheduler();
// Phase 11 — physio HEP/review/no-show/weekly-analytics ticks.
// Idempotent; intervals are unref'd so they don't block shutdown.
startPhysioScheduler();
// Task #873: catch payment intents whose webhook never arrived AND whose
// patient never finished the client-side polling cycle. Reconciler scans
// for non-terminal intents stuck >10min and re-queries the gateway.
startPaymentReconciler();
startWebhookFlusher();
startWebhookDeliveryBodyPurger();
// Task #796: enforce the ~7-day TTL on background CSV export objects by
// deleting expired files from App Storage and flipping their rows to
// `expired`. Hourly tick; unref'd. Override/disarm via
// WEBHOOK_EXPORT_PURGE_INTERVAL_MS.
startWebhookExportPurger();
startSharedViewEventsPurger();
startSharedViewPresenceSweeper();
startSharedViewHideDigestScheduler();
// Task #462 — daily/weekly opt-in rollup digest for chip authors who
// went offline for the per-event burst (the immediate digest above
// only catches "live" authors). Hourly tick; per-author preference
// + watermark gate decides who actually gets emailed.
startAuthorHideDigestScheduler();
// Task #675: single shared janitor that periodically deletes expired
// rows from BOTH undo-staging tables on the WebhookSubscriptions page
// (`webhook_default_view_undo_staging` + `webhook_shared_view_unhide_undo_staging`).
// The opportunistic in-line sweeps inside each write path keep the
// tables bounded under active usage; this janitor closes the gap for
// dormant orgs that stop issuing those writes. One timer + one
// structured log line per tick instead of two independent sweepers.
startUndoStagingJanitor();
// Task #538: prune `webhook_filter_rescue_events` rows older than the
// configured window (default 90d) on a daily cadence so the table
// can't grow unboundedly. The summary panel only ever queries the
// last 30 days, so anything older is dead weight.
startFilterRescueEventsPurger();
// Task #842 — prune `public_api_bills_slow_queries` rows past each org's
// configured retention window (default 30d) on an hourly cadence so the
// slow-query audit log can't grow unboundedly. Mirrors the webhook
// delivery-body purger. Disarm with BILLS_SLOW_QUERY_PURGE_INTERVAL_MS=0.
startSlowBillsQueryPurger();
// Prune `public_api_visits_slow_queries` rows past each org's configured
// retention window (default 30d) on an hourly cadence so the visits
// slow-query audit log can't grow unboundedly. Mirrors the bills
// slow-query purger. Disarm with VISITS_SLOW_QUERY_PURGE_INTERVAL_MS=0.
startSlowVisitsQueryPurger();
// Prune `public_api_patients_slow_queries` rows past each org's configured
// retention window (default 30d) on an hourly cadence so the patients
// slow-query audit log can't grow unboundedly. Mirrors the bills
// slow-query purger. Disarm with PATIENTS_SLOW_QUERY_PURGE_INTERVAL_MS=0.
startSlowPatientsQueryPurger();
// Task #1291 — re-page on-call when a purger incident has been open
// for too long without recovering (default 12h). The first-cross
// alert dispatch + cooldown gates an admin sees on the WebhookSubscriptions
// page intentionally suppress repeats while the streak continues, so a
// silent long-running outage would otherwise stay un-paged after the
// initial alert. This scheduled tick (default hourly) closes that gap
// by inspecting `purger_failure_alert_state.open_incident_at` and
// re-paging once per incident.
import { startPurgerIncidentEscalator } from "./services/public-api/purger-failure-alerts";
startPurgerIncidentEscalator();
import { bootstrapAiTables, bootstrapVendorPortalTables } from "./services/ai-bootstrap";
import { bootstrapVcTables } from "./services/vc/bootstrap";
import { bootstrapMfaColumns } from "./services/mfa-bootstrap";
import { bootstrapRbac } from "./services/rbac/seed-runner";
import { backfillUserRoleBranches } from "./services/rbac/branch-backfill";
import { autoRegisterRbac, watchManifests } from "./rbac/auto-register";
import { seedDoctors } from "./seed/doctors-seed";
import { seedCanteenInventory } from "./seed/canteen-seed";
import { seedPhysio } from "./seed/physio-seed";
import { seedRadiologyInvestigations } from "./seed/radiology-investigations-seed";
import { seedPathologyTests } from "./seed/pathology-tests-seed";
import { seedTestAliases } from "./seed/test-aliases-seed";
import { backfillWardBranches } from "./services/ipd-branch-backfill";
import { backfillOpdQueueBranches } from "./services/opd-queue-branch-backfill";
import { backfillBillCancellationCategories } from "./services/cancellation-category-backfill";
import { backfillBillCancelledAt } from "./services/bill-cancelled-at-backfill";
import { backfillOrderBills } from "./services/order-bill-backfill";
import { bootstrapPatientsRegisteredAt } from "./services/patients-registered-at-bootstrap";
import { backfillWebhookSignedAtTs } from "./services/webhook-signed-at-backfill";
import { bootstrapTpaBranchColumns } from "./services/tpa-branch-bootstrap";
import { backfillHrBranches } from "./services/hr-branch-backfill";
import { bootstrapOtRoomBranchColumn } from "./services/ot-branch-bootstrap";
import { bootstrapGovFraudBranchColumns } from "./services/gov-fraud-branch-bootstrap";
import { bootstrapFinancialEntityIdColumns } from "./services/entity-id-bootstrap";
import { bootstrapNarcoticTables } from "./services/narcotic-bootstrap";
import { bootstrapPoApprovalAuditTable } from "./services/po-approval-audit-bootstrap";
import { bootstrapCrmSeed } from "./services/crm-seed";
import { startCrmSchedulers } from "./services/crm";
import { startVcReminderScheduler } from "./services/vc/reminders";
import { startAdminAlertDigestScheduler } from "./services/admin-alert-digest";
import { startFinanceOverrideDigestScheduler } from "./services/finance-override-digest";
import { startPurgerDigestScheduler } from "./services/webhook-purger-digest";
import { startFilterRescueDigestScheduler } from "./services/webhook-filter-rescue-digest";
import { startBillsSlowQueryDigestScheduler } from "./services/bills-slow-queries-digest";
import { initSocketServer } from "./realtime/socketServer";
import sseRouter from "./realtime/sseRouter";

bootstrapMfaColumns().catch(e => console.error("[MFA] Bootstrap failed:", e));
bootstrapAiTables().catch(e => console.error("[AI Hub] Bootstrap failed:", e));
bootstrapVendorPortalTables().catch(e => console.error("[VendorPortal] Bootstrap failed:", e));
bootstrapVcTables().catch(e => console.error("[VC] Bootstrap failed:", e));
import("./services/physio/bootstrap").then(({ bootstrapPhysioTables }) => {
  bootstrapPhysioTables().catch(e => console.error("[Physio] Bootstrap failed:", e));
}).catch(e => console.error("[Physio] Bootstrap import failed:", e));
import("./services/mch/bootstrap").then(({ bootstrapMchTables }) => {
  bootstrapMchTables()
    .then(() => import("./seed/mch-seed"))
    .then(({ seedMch }) => seedMch())
    .catch(e => console.error("[MCH] Bootstrap/seed failed:", e));
}).catch(e => console.error("[MCH] Bootstrap import failed:", e));
import("./services/vc/postSessionPipeline").then(({ registerPostSessionPipeline }) => {
  registerPostSessionPipeline();
}).catch(e => console.error("[VC PostSession] register failed:", e));
// Bootstrap order matters: seed-runner creates tables + base modules/roles/permissions,
// then auto-register picks up any drop-in manifests (new modules) and syncs them.
bootstrapRbac()
  .then(() => autoRegisterRbac())
  .then(() => watchManifests())
  .then(() => backfillUserRoleBranches())
  .then(r => { if (r.updated > 0) console.log("[RBAC] Branch backfill:", r); })
  .catch(e => console.error("[RBAC] Bootstrap failed:", e));
seedDoctors()
  .then(() => seedPhysio())
  .catch(e => console.error("[DoctorSeed/PhysioSeed] Failed:", e));
seedCanteenInventory().catch(e => console.error("[Canteen Seed] Failed:", e));
seedRadiologyInvestigations().catch(e => console.error("[Radiology Investigations Seed] Failed:", e));
seedPathologyTests()
  .then(() => seedTestAliases())
  .catch(e => console.error("[Pathology/Aliases Seed] Failed:", e));
backfillWardBranches().catch(e => console.error("[IPD Branch Backfill] Failed:", e));
backfillOpdQueueBranches().catch(e => console.error("[OPD Queue Branch Backfill] Failed:", e));
backfillBillCancellationCategories().catch(e => console.error("[Bill Cancellation Category Backfill] Failed:", e));
backfillBillCancelledAt().catch(e => console.error("[Bill cancelled_at Backfill] Failed:", e));
backfillOrderBills().catch(e => console.error("[Order Bill Backfill] Failed:", e));
bootstrapPatientsRegisteredAt().catch(e => console.error("[Patients registered_at Bootstrap] Failed:", e));
backfillWebhookSignedAtTs().catch(e => console.error("[Webhook signed_at_ts Backfill] Failed:", e));
bootstrapTpaBranchColumns()
  .then(() => bootstrapGovFraudBranchColumns())
  .catch(e => console.error("[GovFraud Branch Bootstrap] Failed:", e));
backfillHrBranches().catch(e => console.error("[HR Branch Backfill] Failed:", e));
bootstrapOtRoomBranchColumn().catch(e => console.error("[OT Room Branch Bootstrap] Failed:", e));
bootstrapFinancialEntityIdColumns().catch(e => console.error("[Financial Entity-Id Bootstrap] Failed:", e));
bootstrapNarcoticTables().catch(e => console.error("[Narcotic Bootstrap] Failed:", e));
bootstrapPoApprovalAuditTable().catch(e => console.error("[PO Approval Audit Bootstrap] Failed:", e));
bootstrapCrmSeed();
startCrmSchedulers();
startVcReminderScheduler();
import("./services/vc/subscription-cron").then(({ startVcSubscriptionScheduler }) => {
  startVcSubscriptionScheduler();
}).catch(e => console.error("[VC Sub Cron] bootstrap failed:", e));
import("./services/physio/notifications-cron").then(({ startPhysioNotificationScheduler }) => {
  startPhysioNotificationScheduler();
}).catch(e => console.error("[Physio Notif Cron] bootstrap failed:", e));
import("./services/vc/operational-cron").then(({ startVcOperationalScheduler }) => {
  startVcOperationalScheduler();
}).catch((e) => console.error("[VC Ops Cron] failed to start:", e));
import("./services/vc/corporate-cron").then(({ startVcCorporateScheduler }) => {
  startVcCorporateScheduler();
}).catch(e => console.error("[VC Corp Cron] bootstrap failed:", e));
import("./services/vc/subscriptions").then(({ registerVcSubscriptionToggleHandler }) => {
  registerVcSubscriptionToggleHandler();
}).catch(e => console.error("[VC Subs] toggle-handler register failed:", e));
// Task #982: subscribe MedASR transcription + clinical-summary worker
// to the in-process `vc.session.completed` event emitted by endSession().
import("./services/vc/transcribe-worker").then(({ registerVcTranscribeWorker }) => {
  registerVcTranscribeWorker();
}).catch(e => console.error("[VC Transcribe] worker register failed:", e));
startAdminAlertDigestScheduler();
startFinanceOverrideDigestScheduler();
startPurgerDigestScheduler();
startFilterRescueDigestScheduler();
startBillsSlowQueryDigestScheduler();

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.use("/api/dashboards/sse", sseRouter);

const httpServer = createServer(app);

initSocketServer(httpServer);

httpServer.listen(port, () => {
  logger.info({ port }, "Server listening");
});

// Graceful shutdown: flush telemetry spans + close cache connections so
// orchestrators (k8s, Replit Deploy) can roll us cleanly.
async function shutdown(signal: string) {
  logger.info({ signal }, "Shutting down");
  try {
    httpServer.close();
    stopBackupScheduler();
    stopPhysioScheduler();
    stopPaymentReconciler();
    await shutdownQueue();
    await shutdownPresenceBus();
    await shutdownSharedViewEventsBus();
    await getCacheAdapter().close();
    await shutdownTelemetry();
  } finally {
    process.exit(0);
  }
}
process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
process.on("SIGINT", () => { void shutdown("SIGINT"); });
