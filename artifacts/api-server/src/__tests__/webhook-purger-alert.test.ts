import { describe, it, expect } from "vitest";
import {
  evaluatePurgerAlerts,
  formatPurgerAlertWebhookBody,
  renderPurgerAlertEmail,
  renderPurgerRecoveryEmail,
} from "../services/webhook-purger-alert";
import type { PurgerAlertWebhookPayload } from "../services/webhook-purger-alert";

const NOW = new Date("2026-04-25T12:00:00Z");

function tickAt(min: number, success: boolean) {
  return {
    ranAt: new Date(NOW.getTime() - min * 60_000).toISOString(),
    success,
  };
}

describe("evaluatePurgerAlerts", () => {
  it("returns healthy when there is no history", () => {
    const r = evaluatePurgerAlerts({
      purgerType: "delivery_body",
      runs: [],
      stallMinutes: 60,
      consecutiveFailures: 3,
      now: NOW,
    });
    expect(r.status).toBe("healthy");
    expect(r.kind).toBeNull();
    expect(r.lastTickAt).toBeNull();
  });

  it("is healthy when the most recent successful tick is within the threshold", () => {
    const r = evaluatePurgerAlerts({
      purgerType: "delivery_body",
      runs: [tickAt(10, true), tickAt(70, true)],
      stallMinutes: 60,
      consecutiveFailures: 3,
      now: NOW,
    });
    expect(r.status).toBe("healthy");
    expect(r.consecutiveFailureCount).toBe(0);
  });

  it("alerts on stall when no successful tick is within the threshold", () => {
    const r = evaluatePurgerAlerts({
      purgerType: "delivery_body",
      runs: [tickAt(5, false), tickAt(15, false), tickAt(120, true)],
      stallMinutes: 60,
      consecutiveFailures: 10, // much higher so it's not the trigger
      now: NOW,
    });
    expect(r.status).toBe("alerting");
    expect(r.kind).toBe("stall");
    expect(r.message).toMatch(/stall|succeeded/i);
  });

  it("alerts on stall when the newest tick is older than the threshold (process not ticking)", () => {
    const r = evaluatePurgerAlerts({
      purgerType: "shared_view_events",
      runs: [tickAt(180, true)],
      stallMinutes: 60,
      consecutiveFailures: 3,
      now: NOW,
    });
    expect(r.status).toBe("alerting");
    expect(r.kind).toBe("stall");
  });

  it("alerts on consecutive failures even when within the stall window", () => {
    const r = evaluatePurgerAlerts({
      purgerType: "delivery_body",
      runs: [tickAt(1, false), tickAt(5, false), tickAt(10, false), tickAt(15, true)],
      stallMinutes: 60, // last success at 15 min ago is within window → no stall
      consecutiveFailures: 3,
      now: NOW,
    });
    expect(r.status).toBe("alerting");
    expect(r.kind).toBe("consecutive_failures");
    expect(r.consecutiveFailureCount).toBe(3);
  });

  it("does not alert when failure count is below the threshold", () => {
    const r = evaluatePurgerAlerts({
      purgerType: "delivery_body",
      runs: [tickAt(1, false), tickAt(5, true)],
      stallMinutes: 60,
      consecutiveFailures: 3,
      now: NOW,
    });
    expect(r.status).toBe("healthy");
    expect(r.consecutiveFailureCount).toBe(1);
  });

  it("prefers the stall reason over consecutive failures when both apply", () => {
    const r = evaluatePurgerAlerts({
      purgerType: "delivery_body",
      // Three failures in a row, and last success is 200 min ago.
      runs: [tickAt(1, false), tickAt(5, false), tickAt(10, false), tickAt(200, true)],
      stallMinutes: 60,
      consecutiveFailures: 3,
      now: NOW,
    });
    expect(r.status).toBe("alerting");
    expect(r.kind).toBe("stall");
  });

  it("rejects malformed timestamps without throwing", () => {
    const r = evaluatePurgerAlerts({
      purgerType: "delivery_body",
      runs: [
        { ranAt: "not-a-date", success: false },
        tickAt(10, true),
      ],
      stallMinutes: 60,
      consecutiveFailures: 3,
      now: NOW,
    });
    expect(r.status).toBe("healthy");
  });
});

describe("alert email rendering", () => {
  it("renders an alert email with the purger label and reason", () => {
    const r = renderPurgerAlertEmail(
      {
        purgerType: "delivery_body",
        status: "alerting",
        kind: "stall",
        message: "Delivery-body purger is stalled.",
        lastSuccessAt: NOW.toISOString(),
        lastTickAt: NOW.toISOString(),
        consecutiveFailureCount: 0,
      },
      "https://example.com/admin/webhooks",
    );
    expect(r.subject).toMatch(/Purger alert/);
    expect(r.subject).toMatch(/Delivery-body/);
    expect(r.html).toContain("Delivery-body purger");
    expect(r.text).toContain("Delivery-body purger");
    expect(r.html).toContain("https://example.com/admin/webhooks");
  });

  it("renders a recovery email", () => {
    const r = renderPurgerRecoveryEmail(
      "shared_view_events",
      "https://example.com/admin/webhooks",
      NOW,
    );
    expect(r.subject).toMatch(/recovered/i);
    expect(r.html).toContain("Shared-view-events purger");
    expect(r.text).toContain("Shared-view-events purger");
  });

  it("renders alert + recovery emails for the filter-rescue purger", () => {
    // Task #625 — the new third purger type joins the same email
    // pipeline as the two existing watchers; both renderers should
    // surface its label so on-call sees which purger stalled at a
    // glance.
    const alert = renderPurgerAlertEmail(
      {
        purgerType: "filter_rescue",
        status: "alerting",
        kind: "stall",
        message: "Filter-rescue events purger has stalled.",
        lastSuccessAt: NOW.toISOString(),
        lastTickAt: NOW.toISOString(),
        consecutiveFailureCount: 0,
      },
      "https://example.com/admin/webhooks",
    );
    expect(alert.subject).toMatch(/Filter-rescue/);
    expect(alert.html).toContain("Filter-rescue events purger");
    expect(alert.text).toContain("Filter-rescue events purger");

    const recovered = renderPurgerRecoveryEmail(
      "filter_rescue",
      "https://example.com/admin/webhooks",
      NOW,
    );
    expect(recovered.subject).toMatch(/recovered/i);
    expect(recovered.html).toContain("Filter-rescue events purger");
  });
});

describe("formatPurgerAlertWebhookBody", () => {
  const alertPayload: PurgerAlertWebhookPayload = {
    purger: "delivery_body",
    purgerLabel: "Delivery-body purger",
    kind: "stall",
    status: "alerting",
    message: "Delivery-body purger has not ticked successfully in 3h.",
    since: "2026-04-25T11:00:00.000Z",
    dashboardUrl: "https://example.com/admin/webhooks",
  };
  const recoveryPayload: PurgerAlertWebhookPayload = {
    purger: "shared_view_events",
    purgerLabel: "Shared-view-events purger",
    kind: "recovery",
    status: "healthy",
    message: "Shared-view-events purger has recovered.",
    since: "2026-04-25T12:00:00.000Z",
    dashboardUrl: "https://example.com/admin/webhooks",
  };

  it("emits a Slack-shaped payload for hooks.slack.com URLs", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://hooks.slack.com/services/T000/B000/XYZ",
      alertPayload,
    );
    expect(out.provider).toBe("slack");
    const body = out.body as {
      text: string;
      attachments: Array<{
        color: string;
        blocks: Array<Record<string, unknown>>;
      }>;
    };
    expect(body.text).toContain("Delivery-body purger");
    expect(body.attachments).toHaveLength(1);
    const attach = body.attachments[0];
    // Severity colour: alerting → red.
    expect(attach.color).toBe("#D7263D");
    // Includes a "View dashboard" button pointing at the dashboard URL.
    const actions = attach.blocks.find((b) => b.type === "actions") as
      | { elements: Array<{ type: string; url: string; text: { text: string } }> }
      | undefined;
    expect(actions).toBeDefined();
    const button = actions!.elements[0];
    expect(button.type).toBe("button");
    expect(button.url).toBe("https://example.com/admin/webhooks");
    expect(button.text.text).toBe("View dashboard");
  });

  it("uses the healthy severity colour for Slack recovery payloads", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://hooks.slack.com/services/T000/B000/XYZ",
      recoveryPayload,
    );
    const body = out.body as { attachments: Array<{ color: string }> };
    expect(body.attachments[0].color).toBe("#2FA84F");
  });

  it("emits a Teams MessageCard for *.webhook.office.com URLs", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://contoso.webhook.office.com/webhookb2/abc/IncomingWebhook/xyz",
      alertPayload,
    );
    expect(out.provider).toBe("teams");
    const body = out.body as {
      "@type": string;
      "@context": string;
      themeColor: string;
      title: string;
      text: string;
      sections: Array<{ facts: Array<{ name: string; value: string }> }>;
      potentialAction: Array<{
        "@type": string;
        name: string;
        targets: Array<{ os: string; uri: string }>;
      }>;
    };
    expect(body["@type"]).toBe("MessageCard");
    expect(body["@context"]).toBe("https://schema.org/extensions");
    // themeColor is hex without the leading "#" for Teams.
    expect(body.themeColor).toBe("D7263D");
    expect(body.title).toContain("Delivery-body purger");
    expect(body.text).toBe(alertPayload.message);
    const facts = body.sections[0].facts;
    expect(facts.find((f) => f.name === "Status")?.value).toBe("alerting");
    expect(facts.find((f) => f.name === "Kind")?.value).toBe("stall");
    const action = body.potentialAction[0];
    expect(action["@type"]).toBe("OpenUri");
    expect(action.name).toBe("View dashboard");
    expect(action.targets[0].uri).toBe("https://example.com/admin/webhooks");
  });

  it("uses the healthy themeColor for Teams recovery payloads", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://contoso.webhook.office.com/webhookb2/abc/IncomingWebhook/xyz",
      recoveryPayload,
    );
    const body = out.body as { themeColor: string };
    expect(body.themeColor).toBe("2FA84F");
  });

  it("leaves generic webhook URLs with the original JSON shape unchanged", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://example.com/hook",
      alertPayload,
    );
    expect(out.provider).toBe("generic");
    // Same object reference / identical shape — the existing contract
    // for non-Slack/Teams sinks must not change.
    expect(out.body).toBe(alertPayload);
  });

  it("treats slack.com hostnames without the /services/ path as generic", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://hooks.slack.com/api/something-else",
      alertPayload,
    );
    expect(out.provider).toBe("generic");
    expect(out.body).toBe(alertPayload);
  });
});
