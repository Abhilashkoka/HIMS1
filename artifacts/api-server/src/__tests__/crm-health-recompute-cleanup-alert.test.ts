/**
 * Task #699 — alert admins when the nightly recompute cleanup keeps
 * reconciling lots of stuck "in-progress" placeholder rows.
 *
 * Two layers under test:
 *   1. The pure `evaluateCleanupReconcileAlert` decision function — the
 *      threshold boundary (>=, not >), plus the env-tunable threshold
 *      reader and its fall-back rules.
 *   2. The `notifyHealthRecomputeCleanupResult` orchestrator — exercised
 *      against stubbed `db.execute` (which returns the prior alert state
 *      it reads from `admin_alerts`), `upsertAdminAlert` /
 *      `resolveAdminAlert`, and the email recipient + sendMail layer.
 *      Asserts the transition gates:
 *        prior=healthy + now=alerting → upsert + send_alert
 *        prior=alerting + now=alerting → upsert + noop email (cooldown)
 *        prior=alerting + now=healthy → resolve + send_recovery
 *        prior=healthy + now=healthy → resolve(no-op) + noop email
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const upsertAdminAlertMock = vi.fn(async (_input: unknown) => {});
const resolveAdminAlertMock = vi.fn(async (_code: string) => true);
const dbExecuteMock = vi.fn(async (_q: unknown) => ({ rows: [] as unknown[] }));
const isEmailConfiguredMock = vi.fn(() => false);
const sendMailMock = vi.fn(async (_msg: unknown) => true);
const getAdminEmailsForOrgMock = vi.fn(
  async (_orgId: number | null) => [] as string[],
);
const getDigestExtraRecipientsMock = vi.fn(async () => [] as string[]);
const getDigestExcludedRecipientsMock = vi.fn(async () => [] as string[]);

vi.mock("@workspace/db", () => ({
  db: {
    execute: (q: unknown) => dbExecuteMock(q),
  },
}));

vi.mock("../services/admin-alerts", () => ({
  upsertAdminAlert: (input: unknown) => upsertAdminAlertMock(input),
  resolveAdminAlert: (code: string) => resolveAdminAlertMock(code),
}));

vi.mock("../services/email", () => ({
  isEmailConfigured: () => isEmailConfiguredMock(),
  sendMail: (msg: unknown) => sendMailMock(msg),
}));

vi.mock("../services/admin-alert-digest", () => ({
  getAdminEmailsForOrg: (orgId: number | null) =>
    getAdminEmailsForOrgMock(orgId),
  getDigestExtraRecipients: () => getDigestExtraRecipientsMock(),
  getDigestExcludedRecipients: () => getDigestExcludedRecipientsMock(),
}));

beforeEach(() => {
  upsertAdminAlertMock.mockReset();
  upsertAdminAlertMock.mockResolvedValue(undefined as unknown as void);
  resolveAdminAlertMock.mockReset();
  resolveAdminAlertMock.mockResolvedValue(true);
  dbExecuteMock.mockReset();
  dbExecuteMock.mockResolvedValue({ rows: [] });
  isEmailConfiguredMock.mockReset();
  isEmailConfiguredMock.mockReturnValue(false);
  sendMailMock.mockReset();
  sendMailMock.mockResolvedValue(true);
  getAdminEmailsForOrgMock.mockReset();
  getAdminEmailsForOrgMock.mockResolvedValue([]);
  getDigestExtraRecipientsMock.mockReset();
  getDigestExtraRecipientsMock.mockResolvedValue([]);
  getDigestExcludedRecipientsMock.mockReset();
  getDigestExcludedRecipientsMock.mockResolvedValue([]);
  delete process.env.CRM_HEALTH_CLEANUP_RECONCILE_THRESHOLD;
});

const FIXED_INPUT = {
  prunedOld: 3,
  retentionDays: 90,
  stalePlaceholderHours: 1,
};

describe("evaluateCleanupReconcileAlert", () => {
  it("is healthy strictly under the threshold", async () => {
    const { evaluateCleanupReconcileAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = evaluateCleanupReconcileAlert({
      ...FIXED_INPUT,
      reconciledStale: 4,
      threshold: 5,
    });
    expect(r.status).toBe("healthy");
    expect(r.reconciledStale).toBe(4);
    expect(r.threshold).toBe(5);
  });

  it("alerts AT the threshold (>=, not >) — matches the spec's '5 rows' phrasing", async () => {
    const { evaluateCleanupReconcileAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = evaluateCleanupReconcileAlert({
      ...FIXED_INPUT,
      reconciledStale: 5,
      threshold: 5,
    });
    expect(r.status).toBe("alerting");
    // Message names the actual count and the threshold so the inbox
    // surface can render the row without re-parsing.
    expect(r.message).toContain("5");
    expect(r.message).toContain("threshold 5");
  });

  it("alerts above the threshold", async () => {
    const { evaluateCleanupReconcileAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = evaluateCleanupReconcileAlert({
      ...FIXED_INPUT,
      reconciledStale: 42,
      threshold: 5,
    });
    expect(r.status).toBe("alerting");
  });

  it("never alerts on zero reconciles — the healthy night case", async () => {
    const { evaluateCleanupReconcileAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = evaluateCleanupReconcileAlert({
      ...FIXED_INPUT,
      reconciledStale: 0,
      threshold: 5,
    });
    expect(r.status).toBe("healthy");
  });
});

describe("getCleanupReconcileThreshold", () => {
  it("defaults to 5 when the env var is unset", async () => {
    const { getCleanupReconcileThreshold, DEFAULT_CLEANUP_RECONCILE_THRESHOLD } =
      await import("../services/crm/healthRecomputeAlerts");
    expect(DEFAULT_CLEANUP_RECONCILE_THRESHOLD).toBe(5);
    expect(getCleanupReconcileThreshold()).toBe(5);
  });

  it("honours a positive env override", async () => {
    process.env.CRM_HEALTH_CLEANUP_RECONCILE_THRESHOLD = "20";
    const { getCleanupReconcileThreshold } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(getCleanupReconcileThreshold()).toBe(20);
  });

  it("falls back to default on malformed or non-positive env values", async () => {
    for (const bad of ["", "not a number", "0", "-3", "NaN"]) {
      process.env.CRM_HEALTH_CLEANUP_RECONCILE_THRESHOLD = bad;
      vi.resetModules();
      const { getCleanupReconcileThreshold } = await import(
        "../services/crm/healthRecomputeAlerts"
      );
      expect(getCleanupReconcileThreshold()).toBe(5);
    }
  });

  it("floors fractional values so '5.9' stays 5, not 6", async () => {
    process.env.CRM_HEALTH_CLEANUP_RECONCILE_THRESHOLD = "5.9";
    const { getCleanupReconcileThreshold } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(getCleanupReconcileThreshold()).toBe(5);
  });
});

describe("notifyHealthRecomputeCleanupResult", () => {
  const NOW = new Date("2026-04-30T04:00:00.000Z");

  it("upserts a global admin alert + sends one transition email on healthy→alerting", async () => {
    // Prior state read returns no active row → healthy.
    dbExecuteMock.mockResolvedValueOnce({ rows: [] });
    isEmailConfiguredMock.mockReturnValue(true);
    getAdminEmailsForOrgMock.mockResolvedValue(["ops@example.com"]);

    const {
      notifyHealthRecomputeCleanupResult,
      CLEANUP_RECONCILE_ALERT_CODE,
    } = await import("../services/crm/healthRecomputeAlerts");

    const r = await notifyHealthRecomputeCleanupResult(
      { ...FIXED_INPUT, reconciledStale: 12, threshold: 5 },
      NOW,
    );

    expect(r.evaluation.status).toBe("alerting");
    expect(r.alertRaised).toBe(true);
    expect(r.alertResolved).toBe(false);
    expect(r.emailSent).toBe(true);
    expect(r.recoveryEmailSent).toBe(false);

    expect(upsertAdminAlertMock).toHaveBeenCalledTimes(1);
    const upsertArg = upsertAdminAlertMock.mock.calls[0]![0] as {
      code: string;
      severity: string;
      orgId: number | null;
      payload: Record<string, unknown>;
    };
    expect(upsertArg.code).toBe(CLEANUP_RECONCILE_ALERT_CODE);
    // Global alert: this is a single cross-tenant cleanup pass, so the
    // row must be untagged (org_id IS NULL) and surface to every admin.
    expect(upsertArg.orgId).toBeNull();
    expect(upsertArg.payload.reconciledStale).toBe(12);
    expect(upsertArg.payload.threshold).toBe(5);
    expect(upsertArg.payload.actionUrl).toBe("/crm/reports");

    expect(resolveAdminAlertMock).not.toHaveBeenCalled();
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const mail = sendMailMock.mock.calls[0]![0] as { to: string[]; subject: string };
    expect(mail.to).toEqual(["ops@example.com"]);
    expect(mail.subject).toContain("12 stuck runs");
  });

  it("suppresses repeat emails while the alert is already active (cooldown)", async () => {
    // Prior state read returns one active row → alerting.
    dbExecuteMock.mockResolvedValueOnce({ rows: [{ "?column?": 1 }] });
    isEmailConfiguredMock.mockReturnValue(true);
    getAdminEmailsForOrgMock.mockResolvedValue(["ops@example.com"]);

    const { notifyHealthRecomputeCleanupResult } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await notifyHealthRecomputeCleanupResult(
      { ...FIXED_INPUT, reconciledStale: 9, threshold: 5 },
      NOW,
    );

    expect(r.evaluation.status).toBe("alerting");
    // Already alerting → not a fresh raise.
    expect(r.alertRaised).toBe(false);
    // Upsert still happens (last_seen_at refresh + payload bump), but
    // the email path is a noop.
    expect(upsertAdminAlertMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(r.emailSent).toBe(false);
  });

  it("resolves the alert + sends a recovery email on alerting→healthy", async () => {
    dbExecuteMock.mockResolvedValueOnce({ rows: [{ "?column?": 1 }] });
    isEmailConfiguredMock.mockReturnValue(true);
    resolveAdminAlertMock.mockResolvedValue(true);
    getAdminEmailsForOrgMock.mockResolvedValue(["ops@example.com"]);

    const {
      notifyHealthRecomputeCleanupResult,
      CLEANUP_RECONCILE_ALERT_CODE,
    } = await import("../services/crm/healthRecomputeAlerts");

    const r = await notifyHealthRecomputeCleanupResult(
      { ...FIXED_INPUT, reconciledStale: 1, threshold: 5 },
      NOW,
    );

    expect(r.evaluation.status).toBe("healthy");
    expect(r.alertResolved).toBe(true);
    expect(r.recoveryEmailSent).toBe(true);
    expect(r.emailSent).toBe(false);

    expect(resolveAdminAlertMock).toHaveBeenCalledWith(
      CLEANUP_RECONCILE_ALERT_CODE,
    );
    expect(upsertAdminAlertMock).not.toHaveBeenCalled();
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const mail = sendMailMock.mock.calls[0]![0] as { subject: string };
    expect(mail.subject).toContain("recovered");
  });

  it("stays quiet when both prior + current state are healthy", async () => {
    dbExecuteMock.mockResolvedValueOnce({ rows: [] });
    isEmailConfiguredMock.mockReturnValue(true);
    // No active alert to flip → idempotent no-op.
    resolveAdminAlertMock.mockResolvedValue(false);

    const { notifyHealthRecomputeCleanupResult } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await notifyHealthRecomputeCleanupResult(
      { ...FIXED_INPUT, reconciledStale: 0, threshold: 5 },
      NOW,
    );

    expect(r.alertRaised).toBe(false);
    expect(r.alertResolved).toBe(false);
    expect(r.emailSent).toBe(false);
    expect(r.recoveryEmailSent).toBe(false);
    expect(upsertAdminAlertMock).not.toHaveBeenCalled();
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("upserts the alert but skips email when SMTP is not configured", async () => {
    dbExecuteMock.mockResolvedValueOnce({ rows: [] });
    isEmailConfiguredMock.mockReturnValue(false);

    const { notifyHealthRecomputeCleanupResult } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await notifyHealthRecomputeCleanupResult(
      { ...FIXED_INPUT, reconciledStale: 7, threshold: 5 },
      NOW,
    );

    expect(r.alertRaised).toBe(true);
    expect(r.emailSent).toBe(false);
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("filters out digest-excluded recipients and dedupes admin/extra overlap", async () => {
    dbExecuteMock.mockResolvedValueOnce({ rows: [] });
    isEmailConfiguredMock.mockReturnValue(true);
    getAdminEmailsForOrgMock.mockResolvedValue([
      "Alice@example.com",
      "bob@example.com",
    ]);
    getDigestExtraRecipientsMock.mockResolvedValue([
      "bob@example.com",
      "carol@example.com",
    ]);
    getDigestExcludedRecipientsMock.mockResolvedValue(["CAROL@example.com"]);

    const { notifyHealthRecomputeCleanupResult } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await notifyHealthRecomputeCleanupResult(
      { ...FIXED_INPUT, reconciledStale: 8, threshold: 5 },
      NOW,
    );

    expect(r.emailSent).toBe(true);
    const mail = sendMailMock.mock.calls[0]![0] as { to: string[] };
    // bob deduped, carol excluded (case-insensitive), alphabetical order.
    expect(mail.to).toEqual(["Alice@example.com", "bob@example.com"]);
  });

  it("does not send when the recipient list ends up empty", async () => {
    dbExecuteMock.mockResolvedValueOnce({ rows: [] });
    isEmailConfiguredMock.mockReturnValue(true);
    // Nothing — no admins, no extras.
    const { notifyHealthRecomputeCleanupResult } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await notifyHealthRecomputeCleanupResult(
      { ...FIXED_INPUT, reconciledStale: 6, threshold: 5 },
      NOW,
    );

    expect(r.alertRaised).toBe(true);
    expect(r.emailSent).toBe(false);
    expect(sendMailMock).not.toHaveBeenCalled();
  });
});
