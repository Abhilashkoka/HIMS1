import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  resolveThresholds,
  THRESHOLD_LIMITS,
  type OverrideSlots,
} from "../services/public-api/delivery-failure-alerts";

// Task #1307 — unit coverage for the threshold resolution chain
// (sub override > org override > env default) plus the env-fallback
// edge cases. Keeping this test free of any DB/HTTP wiring so a
// regression here surfaces fast and without needing Postgres.

const ENV_KEYS = [
  "WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES",
  "WEBHOOK_DELIVERY_ALERT_FAILURE_HOURS",
  "WEBHOOK_DELIVERY_ALERT_COOLDOWN_HOURS",
] as const;

const NONE: OverrideSlots = {
  consecFailures: null,
  failureHours: null,
  cooldownHours: null,
};

let envSnapshot: Record<string, string | undefined>;

beforeEach(() => {
  envSnapshot = {};
  for (const k of ENV_KEYS) {
    envSnapshot[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (envSnapshot[k] === undefined) delete process.env[k];
    else process.env[k] = envSnapshot[k];
  }
});

describe("resolveThresholds — fall-through chain", () => {
  it("falls through to the hard-coded env defaults when nothing is set", () => {
    expect(resolveThresholds(NONE, NONE)).toEqual({
      consecFailures: 5,
      failureHours: 1,
      cooldownHours: 1,
    });
  });

  it("picks up env overrides when no org/sub overrides exist", () => {
    process.env.WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES = "9";
    process.env.WEBHOOK_DELIVERY_ALERT_FAILURE_HOURS = "3";
    process.env.WEBHOOK_DELIVERY_ALERT_COOLDOWN_HOURS = "4";
    expect(resolveThresholds(NONE, NONE)).toEqual({
      consecFailures: 9,
      failureHours: 3,
      cooldownHours: 4,
    });
  });

  it("ignores invalid env values (non-numeric / non-positive) and falls back to defaults", () => {
    process.env.WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES = "not-a-number";
    process.env.WEBHOOK_DELIVERY_ALERT_FAILURE_HOURS = "0";
    process.env.WEBHOOK_DELIVERY_ALERT_COOLDOWN_HOURS = "-5";
    expect(resolveThresholds(NONE, NONE)).toEqual({
      consecFailures: 5,
      failureHours: 1,
      cooldownHours: 1,
    });
  });

  it("re-reads env vars on every call (no process restart needed)", () => {
    process.env.WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES = "6";
    expect(resolveThresholds(NONE, NONE).consecFailures).toBe(6);
    process.env.WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES = "11";
    expect(resolveThresholds(NONE, NONE).consecFailures).toBe(11);
  });

  it("uses the org override when no sub override is present", () => {
    const org: OverrideSlots = {
      consecFailures: 8,
      failureHours: 2,
      cooldownHours: 3,
    };
    expect(resolveThresholds(org, NONE)).toEqual({
      consecFailures: 8,
      failureHours: 2,
      cooldownHours: 3,
    });
  });

  it("sub override wins over both org override and env default (per slot)", () => {
    process.env.WEBHOOK_DELIVERY_ALERT_FAILURE_HOURS = "7";
    const org: OverrideSlots = {
      consecFailures: 8,
      failureHours: 2,
      cooldownHours: 3,
    };
    const sub: OverrideSlots = {
      consecFailures: 20,
      failureHours: null,
      cooldownHours: 12,
    };
    // consec → sub wins; failure → sub null so org wins; cooldown → sub wins.
    expect(resolveThresholds(org, sub)).toEqual({
      consecFailures: 20,
      failureHours: 2,
      cooldownHours: 12,
    });
  });

  it("falls through past a NULL org slot to the env default", () => {
    process.env.WEBHOOK_DELIVERY_ALERT_CONSEC_FAILURES = "13";
    const org: OverrideSlots = {
      consecFailures: null,
      failureHours: 4,
      cooldownHours: null,
    };
    expect(resolveThresholds(org, NONE)).toEqual({
      consecFailures: 13,
      failureHours: 4,
      cooldownHours: 1,
    });
  });

  it("treats 0 in an override as a real value (not falsy fall-through)", () => {
    // The clamp layer rejects 0 at the API boundary, but the resolver
    // itself uses ?? so a literal 0 must NOT short-circuit. This guards
    // against someone refactoring `??` into `||`.
    const sub: OverrideSlots = {
      consecFailures: 0,
      failureHours: 0,
      cooldownHours: 0,
    };
    expect(resolveThresholds(NONE, sub)).toEqual({
      consecFailures: 0,
      failureHours: 0,
      cooldownHours: 0,
    });
  });
});

describe("THRESHOLD_LIMITS — clamp bounds advertised to the API layer", () => {
  it("exposes a sane min/max for every slot", () => {
    expect(THRESHOLD_LIMITS.consecFailures.min).toBe(1);
    expect(THRESHOLD_LIMITS.consecFailures.max).toBe(1000);
    expect(THRESHOLD_LIMITS.failureHours.min).toBe(1);
    expect(THRESHOLD_LIMITS.failureHours.max).toBe(24 * 30);
    expect(THRESHOLD_LIMITS.cooldownHours.min).toBe(1);
    expect(THRESHOLD_LIMITS.cooldownHours.max).toBe(24 * 30);
  });
});
