import { describe, it, expect } from "vitest";
import {
  evaluateDigestOverdue,
  renderDigestOverdueAlertEmail,
  renderDigestOverdueRecoveryEmail,
} from "../services/webhook-purger-digest-overdue-alert";

const NOW = new Date("2026-05-19T12:00:00Z");

function hoursAgo(h: number): string {
  return new Date(NOW.getTime() - h * 60 * 60 * 1000).toISOString();
}

describe("evaluateDigestOverdue", () => {
  it("returns unknown when no digest has ever been sent", () => {
    const r = evaluateDigestOverdue({
      lastSentAt: null,
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    expect(r.status).toBe("unknown");
    expect(r.overdueHours).toBe(0);
    expect(r.lastSentAt).toBeNull();
  });

  it("returns unknown when lastSentAt is unparseable", () => {
    const r = evaluateDigestOverdue({
      lastSentAt: "not-a-date",
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    expect(r.status).toBe("unknown");
  });

  it("returns healthy when the last digest is younger than cadence+grace", () => {
    const r = evaluateDigestOverdue({
      lastSentAt: hoursAgo(20),
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    expect(r.status).toBe("healthy");
    expect(r.ageHours).toBe(20);
    expect(r.overdueHours).toBe(0);
  });

  it("stays healthy right at the cadence + grace boundary", () => {
    const r = evaluateDigestOverdue({
      lastSentAt: hoursAgo(26),
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    expect(r.status).toBe("healthy");
    expect(r.ageHours).toBe(26);
  });

  it("flips to overdue once past cadence + grace", () => {
    const r = evaluateDigestOverdue({
      lastSentAt: hoursAgo(30),
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    expect(r.status).toBe("overdue");
    expect(r.ageHours).toBe(30);
    expect(r.overdueHours).toBeGreaterThanOrEqual(1);
  });

  it("reports growing overdueHours as time advances", () => {
    const a = evaluateDigestOverdue({
      lastSentAt: hoursAgo(30),
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    const b = evaluateDigestOverdue({
      lastSentAt: hoursAgo(50),
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    expect(b.overdueHours).toBeGreaterThan(a.overdueHours);
  });

  it("clamps cadence and grace to safe minimums", () => {
    const r = evaluateDigestOverdue({
      lastSentAt: hoursAgo(5),
      cadenceHours: 0,
      graceHours: -10,
      now: NOW,
    });
    expect(r.cadenceHours).toBe(1);
    expect(r.graceHours).toBe(0);
    expect(r.status).toBe("overdue");
  });
});

describe("renderDigestOverdueAlertEmail", () => {
  it("includes the age, cadence, grace and link in subject/body", () => {
    const ev = evaluateDigestOverdue({
      lastSentAt: hoursAgo(30),
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    const m = renderDigestOverdueAlertEmail(
      ev,
      "https://hims.example.com/admin?tab=purger-digest",
    );
    expect(m.subject).toContain("overdue");
    expect(m.subject).toContain("30h");
    expect(m.text).toContain("24h");
    expect(m.text).toContain("2h grace");
    expect(m.text).toContain(
      "https://hims.example.com/admin?tab=purger-digest",
    );
    expect(m.html).toContain("Webhook purger daily digest is overdue");
    expect(m.html).toContain(
      "https://hims.example.com/admin?tab=purger-digest",
    );
  });

  it("escapes HTML in the link to prevent injection", () => {
    const ev = evaluateDigestOverdue({
      lastSentAt: hoursAgo(30),
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    const m = renderDigestOverdueAlertEmail(
      ev,
      'https://x/"><script>alert(1)</script>',
    );
    expect(m.html).not.toContain("<script>alert(1)</script>");
    expect(m.html).toContain("&lt;script&gt;");
  });
});

describe("renderDigestOverdueRecoveryEmail", () => {
  it("mentions recovery and the recovered-at timestamp", () => {
    const ev = evaluateDigestOverdue({
      lastSentAt: hoursAgo(1),
      cadenceHours: 24,
      graceHours: 2,
      now: NOW,
    });
    const m = renderDigestOverdueRecoveryEmail(
      ev,
      "https://hims.example.com/admin?tab=purger-digest",
      NOW,
    );
    expect(m.subject).toContain("recovered");
    expect(m.text).toContain(NOW.toISOString());
    expect(m.html).toContain("recovered");
  });
});
