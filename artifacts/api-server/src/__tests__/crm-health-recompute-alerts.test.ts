/**
 * Task #618 — alert admins when the nightly CRM health-score recompute
 * job is failing.
 *
 * Two layers under test:
 *   1. The pure `evaluateHealthRecomputeAlert` decision function — both
 *      branches called out by the spec (stale + high failure rate) plus
 *      the healthy / "no history yet" fall-throughs.
 *   2. The `sweepHealthRecomputeAlerts` orchestrator — exercised
 *      against an in-memory mock of `db.execute` and stubbed
 *      `upsertAdminAlert` / `resolveAdminAlert` so we can assert that
 *      each org's per-code admin alert is upserted on alerting and
 *      resolved on recovery, and that the alert payload carries the
 *      reason + thresholds the admin inbox needs to render the row.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const upsertAdminAlertMock = vi.fn(async (_input: unknown) => {});
const resolveAdminAlertMock = vi.fn(async (_code: string) => true);
const dbExecuteMock = vi.fn(async (_q: unknown) => ({ rows: [] as unknown[] }));
const isEmailConfiguredMock = vi.fn(() => false);
const sendMailMock = vi.fn(async (_msg: unknown) => true);
const getAdminEmailsForOrgMock = vi.fn(async (_orgId: number | null) => [] as string[]);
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
  getAdminEmailsForOrg: (orgId: number | null) => getAdminEmailsForOrgMock(orgId),
  getDigestExtraRecipients: () => getDigestExtraRecipientsMock(),
  getDigestExcludedRecipients: () => getDigestExcludedRecipientsMock(),
}));

beforeEach(() => {
  upsertAdminAlertMock.mockReset();
  upsertAdminAlertMock.mockResolvedValue(undefined as unknown as void);
  resolveAdminAlertMock.mockReset();
  // Default to "true" — pretend an active alert was actually flipped.
  // Tests that assert the no-op path override this with mockResolvedValue(false).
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
  // Clear env overrides between tests so the defaults apply unless a
  // test deliberately sets one.
  delete process.env.CRM_HEALTH_ALERT_STALE_HOURS;
  delete process.env.CRM_HEALTH_ALERT_FAILURE_RATIO;
});

describe("evaluateHealthRecomputeAlert", () => {
  const NOW = new Date("2026-04-28T05:00:00.000Z");

  it("returns healthy with no reason when there is no run on record", async () => {
    const { evaluateHealthRecomputeAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = evaluateHealthRecomputeAlert({
      orgId: 7,
      lastRun: null,
      now: NOW,
      staleHours: 26,
      failureRatio: 0.25,
    });
    expect(r.status).toBe("healthy");
    expect(r.reason).toBe(null);
    expect(r.hoursSinceLastRun).toBe(null);
    expect(r.failureRatio).toBe(null);
  });

  it("returns healthy when the last run is fresh and below the failure threshold", async () => {
    const { evaluateHealthRecomputeAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    // 4 hours ago, 1 failure out of 50 = 2% — well below 25%.
    const lastRun = {
      orgId: 7,
      completedAt: new Date(NOW.getTime() - 4 * 60 * 60 * 1000).toISOString(),
      okCount: 49,
      failedCount: 1,
      totalCount: 50,
    };
    const r = evaluateHealthRecomputeAlert({
      orgId: 7,
      lastRun,
      now: NOW,
      staleHours: 26,
      failureRatio: 0.25,
    });
    expect(r.status).toBe("healthy");
    expect(r.reason).toBe(null);
    expect(r.failureRatio).toBeCloseTo(0.02, 5);
    expect(r.hoursSinceLastRun).toBeCloseTo(4, 5);
  });

  it("flags 'stale' when the last run is older than the threshold", async () => {
    const { evaluateHealthRecomputeAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    // 30h old — over the 26h threshold but the (small) ratio is fine.
    const lastRun = {
      orgId: 7,
      completedAt: new Date(NOW.getTime() - 30 * 60 * 60 * 1000).toISOString(),
      okCount: 50,
      failedCount: 0,
      totalCount: 50,
    };
    const r = evaluateHealthRecomputeAlert({
      orgId: 7,
      lastRun,
      now: NOW,
      staleHours: 26,
      failureRatio: 0.25,
    });
    expect(r.status).toBe("alerting");
    expect(r.reason).toBe("stale");
    expect(r.message).toMatch(/has not completed in/);
    expect(r.message).toMatch(/30\.0h.*threshold 26h/);
    expect(r.hoursSinceLastRun).toBeCloseTo(30, 5);
  });

  it("flags 'high_failure_rate' when the latest tally exceeds the failure ratio", async () => {
    const { evaluateHealthRecomputeAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    // 2h old (fresh) but 30% failures (over 25%).
    const lastRun = {
      orgId: 7,
      completedAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString(),
      okCount: 7,
      failedCount: 3,
      totalCount: 10,
    };
    const r = evaluateHealthRecomputeAlert({
      orgId: 7,
      lastRun,
      now: NOW,
      staleHours: 26,
      failureRatio: 0.25,
    });
    expect(r.status).toBe("alerting");
    expect(r.reason).toBe("high_failure_rate");
    expect(r.message).toMatch(/3\/10 failures/);
    expect(r.message).toMatch(/30\.0%.*25\.0% threshold/);
    expect(r.failureRatio).toBeCloseTo(0.3, 5);
  });

  it("prefers 'stale' when both conditions are true", async () => {
    const { evaluateHealthRecomputeAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const lastRun = {
      orgId: 7,
      completedAt: new Date(NOW.getTime() - 48 * 60 * 60 * 1000).toISOString(),
      okCount: 1,
      failedCount: 9,
      totalCount: 10,
    };
    const r = evaluateHealthRecomputeAlert({
      orgId: 7,
      lastRun,
      now: NOW,
      staleHours: 26,
      failureRatio: 0.25,
    });
    expect(r.status).toBe("alerting");
    expect(r.reason).toBe("stale");
  });

  it("treats an empty tenant (totalCount=0) as healthy regardless of staleness window", async () => {
    const { evaluateHealthRecomputeAlert } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const lastRun = {
      orgId: 7,
      completedAt: new Date(NOW.getTime() - 1 * 60 * 60 * 1000).toISOString(),
      okCount: 0,
      failedCount: 0,
      totalCount: 0,
    };
    const r = evaluateHealthRecomputeAlert({
      orgId: 7,
      lastRun,
      now: NOW,
      staleHours: 26,
      failureRatio: 0.25,
    });
    expect(r.status).toBe("healthy");
    expect(r.failureRatio).toBe(0);
  });
});

describe("sweepHealthRecomputeAlerts", () => {
  const NOW = new Date("2026-04-28T05:00:00.000Z");

  function setLatestRunsRows(rows: Array<{
    org_id: number;
    completed_at: string;
    ok_count: number;
    failed_count: number;
    total_count: number;
  }>) {
    dbExecuteMock.mockImplementation(async () => ({ rows }));
  }

  it("upserts a 'stale' admin alert tagged to the org and never touches the resolve path", async () => {
    setLatestRunsRows([
      {
        org_id: 7,
        completed_at: new Date(
          NOW.getTime() - 30 * 60 * 60 * 1000,
        ).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
    ]);
    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await sweepHealthRecomputeAlerts(NOW);

    expect(r.alertsRaised).toBe(1);
    expect(r.alertsResolved).toBe(0);
    expect(upsertAdminAlertMock).toHaveBeenCalledTimes(1);
    expect(resolveAdminAlertMock).not.toHaveBeenCalled();

    const upsert = upsertAdminAlertMock.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(upsert).toMatchObject({
      code: alertCodeForOrg(7),
      orgId: 7,
      severity: "critical",
      title: expect.stringMatching(/stalled/i) as unknown as string,
    });
    const payload = upsert.payload as Record<string, unknown>;
    expect(payload.reason).toBe("stale");
    expect(payload.actionUrl).toBe("/crm/reports");
    expect((payload.thresholds as { staleHours: number }).staleHours).toBe(26);
  });

  it("upserts a 'high_failure_rate' alert when the latest tally is over the ratio", async () => {
    setLatestRunsRows([
      {
        org_id: 9,
        completed_at: new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString(),
        ok_count: 4,
        failed_count: 6,
        total_count: 10,
      },
    ]);
    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await sweepHealthRecomputeAlerts(NOW);

    expect(r.alertsRaised).toBe(1);
    expect(r.alertsResolved).toBe(0);
    expect(upsertAdminAlertMock).toHaveBeenCalledTimes(1);

    const upsert = upsertAdminAlertMock.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(upsert).toMatchObject({
      code: alertCodeForOrg(9),
      orgId: 9,
      severity: "critical",
      title: expect.stringMatching(/elevated failures/i) as unknown as string,
    });
    const payload = upsert.payload as Record<string, unknown>;
    expect(payload.reason).toBe("high_failure_rate");
    expect(payload.failureRatio).toBeCloseTo(0.6, 5);
  });

  it("resolves the per-org alert when the org swings back to healthy", async () => {
    setLatestRunsRows([
      {
        org_id: 7,
        completed_at: new Date(NOW.getTime() - 1 * 60 * 60 * 1000).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
    ]);
    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await sweepHealthRecomputeAlerts(NOW);

    expect(r.alertsRaised).toBe(0);
    expect(r.alertsResolved).toBe(1);
    expect(upsertAdminAlertMock).not.toHaveBeenCalled();
    expect(resolveAdminAlertMock).toHaveBeenCalledWith(alertCodeForOrg(7));
  });

  it("evaluates each org independently — alert one, resolve another in a single sweep", async () => {
    setLatestRunsRows([
      // Org 7 — stale.
      {
        org_id: 7,
        completed_at: new Date(NOW.getTime() - 30 * 60 * 60 * 1000).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
      // Org 8 — perfectly healthy. Resolves any prior alert.
      {
        org_id: 8,
        completed_at: new Date(NOW.getTime() - 1 * 60 * 60 * 1000).toISOString(),
        ok_count: 100,
        failed_count: 0,
        total_count: 100,
      },
      // Org 9 — high failure rate.
      {
        org_id: 9,
        completed_at: new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString(),
        ok_count: 5,
        failed_count: 5,
        total_count: 10,
      },
    ]);
    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await sweepHealthRecomputeAlerts(NOW);

    expect(r.evaluations).toHaveLength(3);
    expect(r.alertsRaised).toBe(2);
    expect(r.alertsResolved).toBe(1);
    expect(upsertAdminAlertMock).toHaveBeenCalledTimes(2);
    expect(resolveAdminAlertMock).toHaveBeenCalledTimes(1);

    const upsertedCodes = upsertAdminAlertMock.mock.calls.map(
      (c) => (c[0] as { code: string }).code,
    );
    expect(upsertedCodes).toEqual(
      expect.arrayContaining([alertCodeForOrg(7), alertCodeForOrg(9)]),
    );
    expect(resolveAdminAlertMock).toHaveBeenCalledWith(alertCodeForOrg(8));
  });

  it("honours the env-configurable thresholds", async () => {
    process.env.CRM_HEALTH_ALERT_STALE_HOURS = "12";
    process.env.CRM_HEALTH_ALERT_FAILURE_RATIO = "0.5";

    setLatestRunsRows([
      // 14h old — would be healthy under default 26h, but stale under 12h.
      {
        org_id: 11,
        completed_at: new Date(NOW.getTime() - 14 * 60 * 60 * 1000).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
      // 30% failure — would fire under default 25%, but healthy under 50%.
      {
        org_id: 12,
        completed_at: new Date(NOW.getTime() - 1 * 60 * 60 * 1000).toISOString(),
        ok_count: 7,
        failed_count: 3,
        total_count: 10,
      },
    ]);

    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await sweepHealthRecomputeAlerts(NOW);

    expect(r.alertsRaised).toBe(1);
    expect(r.alertsResolved).toBe(1);
    const fired = upsertAdminAlertMock.mock.calls[0][0] as { code: string };
    expect(fired.code).toBe(alertCodeForOrg(11));
    expect(resolveAdminAlertMock).toHaveBeenCalledWith(alertCodeForOrg(12));
  });

  it("does not count a resolve as 'resolved' when there was no active alert to clear", async () => {
    // resolveAdminAlert is idempotent — calling it on a healthy org with
    // no prior alert is a no-op that returns false. The sweep must not
    // inflate alertsResolved in that case, otherwise log lines would
    // claim "X alerts resolved" on every nightly tick even when nothing
    // ever changed.
    resolveAdminAlertMock.mockResolvedValue(false);
    setLatestRunsRows([
      {
        org_id: 7,
        completed_at: new Date(NOW.getTime() - 1 * 60 * 60 * 1000).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
    ]);
    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await sweepHealthRecomputeAlerts(NOW);
    expect(r.alertsRaised).toBe(0);
    expect(r.alertsResolved).toBe(0);
    // The call still happens — it's the *count* that is gated.
    expect(resolveAdminAlertMock).toHaveBeenCalledWith(alertCodeForOrg(7));
  });

  it("does not raise an alert when the table has no rows for any org", async () => {
    setLatestRunsRows([]);
    const { sweepHealthRecomputeAlerts } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await sweepHealthRecomputeAlerts(NOW);
    expect(r.alertsRaised).toBe(0);
    expect(r.alertsResolved).toBe(0);
    expect(upsertAdminAlertMock).not.toHaveBeenCalled();
    expect(resolveAdminAlertMock).not.toHaveBeenCalled();
  });
});

/**
 * Task #641 — immediate email-paging on top of the in-app admin alert.
 *
 * The pure transition decision (`decideEmailAction`) is exercised
 * exhaustively first, then the higher-level `dispatchHealthAlertTransitionEmail`
 * is exercised against mocked load/persist state + sendMail to assert the
 * cooldown / no-recipient / failure paths produce the right side effects.
 */
describe("decideEmailAction", () => {
  const baseEval = (status: "healthy" | "alerting") =>
    ({
      orgId: 7,
      status,
      reason: status === "alerting" ? "stale" : null,
      message: "",
      hoursSinceLastRun: 0,
      failureRatio: 0,
    }) as const;

  it("pages immediately on the first observed alerting state (prior=null)", async () => {
    const { decideEmailAction } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(
      decideEmailAction({ prior: null, evaluation: baseEval("alerting") }),
    ).toBe("send_alert");
  });

  it("does NOT send a recovery email when there was never a prior alert", async () => {
    const { decideEmailAction } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(
      decideEmailAction({ prior: null, evaluation: baseEval("healthy") }),
    ).toBe("noop");
  });

  it("pages on the healthy → alerting transition", async () => {
    const { decideEmailAction } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(
      decideEmailAction({
        prior: {
          orgId: 7,
          state: "healthy",
          lastReason: null,
          lastAlertSentAt: null,
          lastRecoverySentAt: null,
        },
        evaluation: baseEval("alerting"),
      }),
    ).toBe("send_alert");
  });

  it("suppresses repeat emails while alerting is sustained (cooldown)", async () => {
    const { decideEmailAction } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(
      decideEmailAction({
        prior: {
          orgId: 7,
          state: "alerting",
          lastReason: "stale",
          lastAlertSentAt: "2026-04-27T05:00:00.000Z",
          lastRecoverySentAt: null,
        },
        evaluation: baseEval("alerting"),
      }),
    ).toBe("noop");
  });

  it("sends a recovery email on the alerting → healthy transition", async () => {
    const { decideEmailAction } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(
      decideEmailAction({
        prior: {
          orgId: 7,
          state: "alerting",
          lastReason: "stale",
          lastAlertSentAt: "2026-04-27T05:00:00.000Z",
          lastRecoverySentAt: null,
        },
        evaluation: baseEval("healthy"),
      }),
    ).toBe("send_recovery");
  });

  it("does nothing on healthy → healthy", async () => {
    const { decideEmailAction } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(
      decideEmailAction({
        prior: {
          orgId: 7,
          state: "healthy",
          lastReason: null,
          lastAlertSentAt: null,
          lastRecoverySentAt: "2026-04-27T05:00:00.000Z",
        },
        evaluation: baseEval("healthy"),
      }),
    ).toBe("noop");
  });
});

describe("dispatchHealthAlertTransitionEmail", () => {
  const NOW = new Date("2026-04-28T05:00:00.000Z");
  const thresholds = { staleHours: 26, failureRatio: 0.25 };
  const alertingEval = {
    orgId: 7,
    status: "alerting" as const,
    reason: "stale" as const,
    message: "stale msg",
    hoursSinceLastRun: 30,
    failureRatio: 0,
  };
  const healthyEval = {
    orgId: 7,
    status: "healthy" as const,
    reason: null,
    message: "ok",
    hoursSinceLastRun: 1,
    failureRatio: 0,
  };

  /**
   * Drive the in-module `loadEmailState` SELECT by faking the rows it
   * sees on disk for org 7. All other db.execute calls (CREATE TABLE,
   * INSERT ... ON CONFLICT) resolve as empty no-ops by default.
   */
  function setPersistedState(
    state: { state: "healthy" | "alerting"; last_reason: string | null } | null,
  ) {
    dbExecuteMock.mockImplementation(async (q: unknown) => {
      const text = String(
        (q as { queryChunks?: Array<{ value?: string[] }> }).queryChunks
          ?.map((c) => (c && Array.isArray(c.value) ? c.value.join("") : ""))
          .join("") ?? "",
      );
      if (text.includes("FROM crm_health_recompute_alert_email_state")) {
        if (!state) return { rows: [] };
        return {
          rows: [
            {
              org_id: 7,
              state: state.state,
              last_reason: state.last_reason,
              last_alert_sent_at: null,
              last_recovery_sent_at: null,
            },
          ],
        };
      }
      return { rows: [] };
    });
  }

  it("fails closed (noop) when SMTP is not configured", async () => {
    isEmailConfiguredMock.mockReturnValue(false);
    const { dispatchHealthAlertTransitionEmail } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await dispatchHealthAlertTransitionEmail(
      alertingEval,
      thresholds,
      NOW,
    );
    expect(r.action).toBe("noop");
    expect(r.reason).toBe("email_not_configured");
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(getAdminEmailsForOrgMock).not.toHaveBeenCalled();
  });

  it("sends an alert email to org admins + extra recipients on first incident", async () => {
    isEmailConfiguredMock.mockReturnValue(true);
    setPersistedState(null);
    getAdminEmailsForOrgMock.mockResolvedValue(["admin@example.com"]);
    getDigestExtraRecipientsMock.mockResolvedValue(["ops@example.com"]);

    const { dispatchHealthAlertTransitionEmail } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await dispatchHealthAlertTransitionEmail(
      alertingEval,
      thresholds,
      NOW,
    );

    expect(r.action).toBe("send_alert");
    expect(r.reason).toBeUndefined();
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const msg = sendMailMock.mock.calls[0][0] as {
      to: string[];
      subject: string;
      text: string;
    };
    expect(msg.to).toEqual(["admin@example.com", "ops@example.com"]);
    expect(msg.subject).toMatch(/stalled/);
    expect(msg.text).toContain("stale msg");
  });

  it("suppresses repeat emails while the alert is sustained (cooldown)", async () => {
    isEmailConfiguredMock.mockReturnValue(true);
    setPersistedState({ state: "alerting", last_reason: "stale" });
    getAdminEmailsForOrgMock.mockResolvedValue(["admin@example.com"]);

    const { dispatchHealthAlertTransitionEmail } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await dispatchHealthAlertTransitionEmail(
      alertingEval,
      thresholds,
      NOW,
    );

    expect(r.action).toBe("noop");
    expect(r.reason).toBe("cooldown_active_alert");
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("sends a recovery email when an alerting org swings back to healthy", async () => {
    isEmailConfiguredMock.mockReturnValue(true);
    setPersistedState({ state: "alerting", last_reason: "stale" });
    getAdminEmailsForOrgMock.mockResolvedValue(["admin@example.com"]);

    const { dispatchHealthAlertTransitionEmail } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await dispatchHealthAlertTransitionEmail(
      healthyEval,
      thresholds,
      NOW,
    );

    expect(r.action).toBe("send_recovery");
    expect(r.reason).toBeUndefined();
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const msg = sendMailMock.mock.calls[0][0] as { subject: string };
    expect(msg.subject).toMatch(/recovered/i);
  });

  it("does not send a recovery when the org has no prior alert state on record", async () => {
    isEmailConfiguredMock.mockReturnValue(true);
    setPersistedState(null);

    const { dispatchHealthAlertTransitionEmail } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await dispatchHealthAlertTransitionEmail(
      healthyEval,
      thresholds,
      NOW,
    );

    expect(r.action).toBe("noop");
    expect(r.reason).toBe("no_prior_to_recover");
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it("reports send_failed and does NOT persist state when sendMail returns false (so next sweep retries)", async () => {
    isEmailConfiguredMock.mockReturnValue(true);
    setPersistedState(null);
    getAdminEmailsForOrgMock.mockResolvedValue(["admin@example.com"]);
    sendMailMock.mockResolvedValue(false);

    const { dispatchHealthAlertTransitionEmail } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await dispatchHealthAlertTransitionEmail(
      alertingEval,
      thresholds,
      NOW,
    );

    expect(r.action).toBe("send_alert");
    expect(r.reason).toBe("send_failed");
    // No INSERT into the state table should have been issued — the call
    // count after sendMail returns false should be: ensureTable + load.
    const insertCalls = dbExecuteMock.mock.calls.filter((c) => {
      const text = String(
        (c[0] as { queryChunks?: Array<{ value?: string[] }> }).queryChunks
          ?.map((ch) => (ch && Array.isArray(ch.value) ? ch.value.join("") : ""))
          .join("") ?? "",
      );
      return text.includes(
        "INSERT INTO crm_health_recompute_alert_email_state",
      );
    });
    expect(insertCalls).toHaveLength(0);
  });

  it("strips addresses on the digest exclusion list (opt-out) from the final recipients", async () => {
    isEmailConfiguredMock.mockReturnValue(true);
    setPersistedState(null);
    getAdminEmailsForOrgMock.mockResolvedValue([
      "admin@example.com",
      "Optout@Example.com",
    ]);
    getDigestExtraRecipientsMock.mockResolvedValue(["ops@example.com"]);
    // Case-insensitive match — admin "Optout@Example.com" is on the
    // opt-out list as "optout@example.com" and must be dropped.
    getDigestExcludedRecipientsMock.mockResolvedValue(["optout@example.com"]);

    const { dispatchHealthAlertTransitionEmail } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await dispatchHealthAlertTransitionEmail(
      alertingEval,
      thresholds,
      NOW,
    );

    expect(r.action).toBe("send_alert");
    expect(r.reason).toBeUndefined();
    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const msg = sendMailMock.mock.calls[0][0] as { to: string[] };
    expect(msg.to).toEqual(["admin@example.com", "ops@example.com"]);
    expect(msg.to).not.toContain("Optout@Example.com");
  });

  it("reports no_recipients when both admins and extras are empty", async () => {
    isEmailConfiguredMock.mockReturnValue(true);
    setPersistedState(null);
    getAdminEmailsForOrgMock.mockResolvedValue([]);
    getDigestExtraRecipientsMock.mockResolvedValue([]);

    const { dispatchHealthAlertTransitionEmail } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await dispatchHealthAlertTransitionEmail(
      alertingEval,
      thresholds,
      NOW,
    );

    expect(r.action).toBe("send_alert");
    expect(r.reason).toBe("no_recipients");
    expect(sendMailMock).not.toHaveBeenCalled();
  });
});

describe("sweepHealthRecomputeAlerts email integration", () => {
  const NOW = new Date("2026-04-28T05:00:00.000Z");

  it("counts emailsSent and recoveryEmailsSent alongside in-app alert counts", async () => {
    isEmailConfiguredMock.mockReturnValue(true);
    getAdminEmailsForOrgMock.mockResolvedValue(["admin@example.com"]);

    // Two orgs: org 7 alerting (no prior state -> send_alert),
    // org 8 healthy (no prior state -> noop).
    const runs = [
      {
        org_id: 7,
        completed_at: new Date(
          NOW.getTime() - 30 * 60 * 60 * 1000,
        ).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
      {
        org_id: 8,
        completed_at: new Date(NOW.getTime() - 1 * 60 * 60 * 1000).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
    ];

    dbExecuteMock.mockImplementation(async (q: unknown) => {
      const text = String(
        (q as { queryChunks?: Array<{ value?: string[] }> }).queryChunks
          ?.map((c) => (c && Array.isArray(c.value) ? c.value.join("") : ""))
          .join("") ?? "",
      );
      if (text.includes("FROM crm_health_recompute_runs")) {
        return { rows: runs };
      }
      // No persisted email state for either org.
      return { rows: [] };
    });

    const { sweepHealthRecomputeAlerts } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    const r = await sweepHealthRecomputeAlerts(NOW);

    expect(r.alertsRaised).toBe(1);
    expect(r.emailsSent).toBe(1);
    expect(r.recoveryEmailsSent).toBe(0);
    expect(sendMailMock).toHaveBeenCalledTimes(1);
  });
});
