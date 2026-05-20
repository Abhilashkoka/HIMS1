/**
 * Task #640 — per-org overrides for the nightly health-score alert
 * thresholds.
 *
 * The sweep should resolve thresholds in this order:
 *   per-org override → env var → built-in default
 *
 * These tests pin the override path specifically: same scheduled-run
 * snapshots as the existing alert tests but with custom thresholds
 * injected via the `loadOverrides` dep so we don't need to mock a
 * second `db.execute` call.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const upsertAdminAlertMock = vi.fn(async (_input: unknown) => {});
const resolveAdminAlertMock = vi.fn(async (_code: string) => true);
const dbExecuteMock = vi.fn(async (_q: unknown) => ({ rows: [] as unknown[] }));

vi.mock("@workspace/db", () => ({
  db: {
    execute: (q: unknown) => dbExecuteMock(q),
  },
}));

vi.mock("../services/admin-alerts", () => ({
  upsertAdminAlert: (input: unknown) => upsertAdminAlertMock(input),
  resolveAdminAlert: (code: string) => resolveAdminAlertMock(code),
}));

beforeEach(() => {
  upsertAdminAlertMock.mockReset();
  upsertAdminAlertMock.mockResolvedValue(undefined as unknown as void);
  resolveAdminAlertMock.mockReset();
  resolveAdminAlertMock.mockResolvedValue(true);
  dbExecuteMock.mockReset();
  dbExecuteMock.mockResolvedValue({ rows: [] });
  delete process.env.CRM_HEALTH_ALERT_STALE_HOURS;
  delete process.env.CRM_HEALTH_ALERT_FAILURE_RATIO;
});

describe("sweepHealthRecomputeAlerts with per-org overrides (Task #640)", () => {
  const NOW = new Date("2026-04-28T05:00:00.000Z");

  function setLatestRunsRows(
    rows: Array<{
      org_id: number;
      completed_at: string;
      ok_count: number;
      failed_count: number;
      total_count: number;
    }>,
  ) {
    dbExecuteMock.mockImplementation(async () => ({ rows }));
  }

  it("per-org override wins over the env var and the default", async () => {
    // Env says "alert at 12h" — under normal precedence, a 14h-old run
    // would alert. The per-org override lifts that to 24h, so the same
    // run is healthy. This is the precise behaviour the spec asks for:
    // a tenant should be able to dial sensitivity for itself without
    // depending on a redeploy of CRM_HEALTH_ALERT_STALE_HOURS.
    process.env.CRM_HEALTH_ALERT_STALE_HOURS = "12";

    setLatestRunsRows([
      {
        org_id: 42,
        completed_at: new Date(NOW.getTime() - 14 * 60 * 60 * 1000).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
    ]);

    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await sweepHealthRecomputeAlerts(NOW, {
      loadOverrides: async () =>
        new Map([
          [42, { staleHours: 24, failureRatioPct: null }],
        ]),
    });

    expect(r.alertsRaised).toBe(0);
    expect(r.alertsResolved).toBe(1);
    expect(upsertAdminAlertMock).not.toHaveBeenCalled();
    expect(resolveAdminAlertMock).toHaveBeenCalledWith(alertCodeForOrg(42));
  });

  it("per-org failure-ratio override flips a run that would alert at the default 25% into healthy", async () => {
    setLatestRunsRows([
      {
        org_id: 7,
        // 2h old (fresh) but 30% failures — alerts under the default
        // 25% but the override lifts the ceiling to 50%.
        completed_at: new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString(),
        ok_count: 7,
        failed_count: 3,
        total_count: 10,
      },
    ]);

    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await sweepHealthRecomputeAlerts(NOW, {
      loadOverrides: async () =>
        new Map([[7, { staleHours: null, failureRatioPct: 50 }]]),
    });

    expect(r.alertsRaised).toBe(0);
    expect(r.alertsResolved).toBe(1);
    expect(resolveAdminAlertMock).toHaveBeenCalledWith(alertCodeForOrg(7));
  });

  it("per-org override can also tighten thresholds (alert sooner than the default)", async () => {
    // 10h old run would be healthy under the 26h default — but a
    // tenant that lives or dies on the score can tighten their own
    // window without affecting every other org.
    setLatestRunsRows([
      {
        org_id: 99,
        completed_at: new Date(NOW.getTime() - 10 * 60 * 60 * 1000).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
    ]);

    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await sweepHealthRecomputeAlerts(NOW, {
      loadOverrides: async () =>
        new Map([[99, { staleHours: 8, failureRatioPct: null }]]),
    });

    expect(r.alertsRaised).toBe(1);
    expect(r.alertsResolved).toBe(0);
    const upsert = upsertAdminAlertMock.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(upsert).toMatchObject({
      code: alertCodeForOrg(99),
      orgId: 99,
    });
    const payload = upsert.payload as { thresholds: { staleHours: number } };
    // The alert payload carries the *effective* threshold used so the
    // admin inbox row reflects this org's override, not the default.
    expect(payload.thresholds.staleHours).toBe(8);
  });

  it("falls through to env/default when there is no override row for the org", async () => {
    process.env.CRM_HEALTH_ALERT_STALE_HOURS = "12";

    setLatestRunsRows([
      {
        org_id: 11,
        completed_at: new Date(NOW.getTime() - 14 * 60 * 60 * 1000).toISOString(),
        ok_count: 50,
        failed_count: 0,
        total_count: 50,
      },
    ]);

    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    // Empty overrides map — no per-org row for org 11.
    const r = await sweepHealthRecomputeAlerts(NOW, {
      loadOverrides: async () => new Map(),
    });

    expect(r.alertsRaised).toBe(1);
    const upsert = upsertAdminAlertMock.mock.calls[0][0] as { code: string };
    expect(upsert.code).toBe(alertCodeForOrg(11));
  });

  it("per-org NULL fields fall through one threshold at a time", async () => {
    // The override row only sets `failureRatioPct`. The `staleHours`
    // column is NULL → the env value should still apply for that field.
    process.env.CRM_HEALTH_ALERT_STALE_HOURS = "12";

    setLatestRunsRows([
      {
        org_id: 5,
        completed_at: new Date(NOW.getTime() - 14 * 60 * 60 * 1000).toISOString(),
        ok_count: 7,
        failed_count: 3,
        total_count: 10,
      },
    ]);

    const { sweepHealthRecomputeAlerts, alertCodeForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );

    const r = await sweepHealthRecomputeAlerts(NOW, {
      loadOverrides: async () =>
        new Map([[5, { staleHours: null, failureRatioPct: 50 }]]),
    });

    // 14h > env staleHours of 12h → still alerts as stale. The
    // failure-ratio override (50%) accommodates the 30% failure rate
    // but the stale check fires first.
    expect(r.alertsRaised).toBe(1);
    const upsert = upsertAdminAlertMock.mock.calls[0][0] as {
      code: string;
      payload: { reason: string; thresholds: { staleHours: number; failureRatioPct: number } };
    };
    expect(upsert.code).toBe(alertCodeForOrg(5));
    expect(upsert.payload.reason).toBe("stale");
    expect(upsert.payload.thresholds.staleHours).toBe(12);
    expect(upsert.payload.thresholds.failureRatioPct).toBe(50);
  });
});

describe("resolveStaleHoursForOrg / resolveFailureRatioForOrg (Task #640)", () => {
  it("returns the override when it is a positive number", async () => {
    const { resolveStaleHoursForOrg, resolveFailureRatioForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    expect(resolveStaleHoursForOrg(48)).toBe(48);
    expect(resolveFailureRatioForOrg(40)).toBeCloseTo(0.4, 5);
  });

  it("falls through to defaults when the override is null", async () => {
    const {
      resolveStaleHoursForOrg,
      resolveFailureRatioForOrg,
      DEFAULT_STALE_HOURS,
      DEFAULT_FAILURE_RATIO,
    } = await import("../services/crm/healthRecomputeAlerts");
    expect(resolveStaleHoursForOrg(null)).toBe(DEFAULT_STALE_HOURS);
    expect(resolveFailureRatioForOrg(null)).toBeCloseTo(DEFAULT_FAILURE_RATIO, 5);
  });

  it("clamps an out-of-range failure-ratio override to <=100% rather than disabling the alert", async () => {
    const { resolveFailureRatioForOrg } = await import(
      "../services/crm/healthRecomputeAlerts"
    );
    // A row with `failure_ratio_pct = 250` (manual SQL write) must
    // not silently disable the alert by demanding a >250% failure rate.
    expect(resolveFailureRatioForOrg(250)).toBe(1);
  });
});
