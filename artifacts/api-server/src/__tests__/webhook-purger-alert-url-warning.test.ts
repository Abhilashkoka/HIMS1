import { describe, it, expect } from "vitest";
import { detectWebhookUrlWarning } from "../services/webhook-purger-alert";

// Task #1412 — lock in the "looks like a provider but malformed" URL
// detector that drives the amber warning chip in the Administration →
// Purger Alerts → Webhook URLs live preview. A regression here would
// silently let a wrong-path/wrong-host URL fall through to the generic
// badge with no nudge, so the first real incident would be the first
// time anyone learns the URL was bad.

describe("detectWebhookUrlWarning", () => {
  it("returns null for clean provider URLs", () => {
    expect(
      detectWebhookUrlWarning(
        "https://hooks.slack.com/services/T0000ABCD/B0000EFGH/abcdefghijklmnopqrstuvwx",
      ),
    ).toBeNull();
    expect(
      detectWebhookUrlWarning(
        "https://contoso.webhook.office.com/webhookb2/abc-def/IncomingWebhook/xxxxxxxx/yyyyyyyy",
      ),
    ).toBeNull();
    expect(
      detectWebhookUrlWarning(
        "https://events.pagerduty.com/v2/enqueue?routing_key=abcdef",
      ),
    ).toBeNull();
    expect(
      detectWebhookUrlWarning(
        "https://events.pagerduty.com/v2/enqueue/abcdef",
      ),
    ).toBeNull();
    expect(
      detectWebhookUrlWarning("https://api.opsgenie.com/v2/alerts"),
    ).toBeNull();
    expect(
      detectWebhookUrlWarning("https://api.eu.opsgenie.com/v2/alerts"),
    ).toBeNull();
  });

  it("returns null for a deliberately-generic sink and unparseable input", () => {
    expect(
      detectWebhookUrlWarning("https://example.com/webhook/incoming"),
    ).toBeNull();
    expect(detectWebhookUrlWarning("not a url")).toBeNull();
    expect(detectWebhookUrlWarning("")).toBeNull();
  });

  it("flags a Slack browser/page URL pasted instead of an incoming-webhook URL", () => {
    const w = detectWebhookUrlWarning(
      "https://acme.slack.com/archives/C12345678",
    );
    expect(w?.code).toBe("slack_browser_url");
    expect(w?.label).toBe("Check Slack URL");
    expect(w?.hint).toContain("hooks.slack.com");
  });

  it("flags slack.com / app.slack.com / api.slack.com page hosts", () => {
    expect(detectWebhookUrlWarning("https://slack.com/services")?.code).toBe(
      "slack_browser_url",
    );
    expect(
      detectWebhookUrlWarning("https://app.slack.com/client/T0/C0")?.code,
    ).toBe("slack_browser_url");
    expect(
      detectWebhookUrlWarning("https://api.slack.com/messaging/webhooks")?.code,
    ).toBe("slack_browser_url");
  });

  it("flags a hooks.slack.com URL with a malformed path", () => {
    expect(
      detectWebhookUrlWarning("https://hooks.slack.com/services/T0000ABCD")
        ?.code,
    ).toBe("slack_path_malformed");
  });

  it("flags a Teams-shaped path on an unexpected host", () => {
    expect(
      detectWebhookUrlWarning(
        "https://outlook.office.com/webhookb2/abc-def/IncomingWebhook/xxx/yyy",
      )?.code,
    ).toBe("teams_host_unexpected");
  });

  it("flags a PagerDuty host with a non-enqueue path", () => {
    expect(
      detectWebhookUrlWarning("https://events.pagerduty.com/integration/key")
        ?.code,
    ).toBe("pagerduty_path_unexpected");
  });

  it("flags a PagerDuty enqueue URL missing its routing key", () => {
    expect(
      detectWebhookUrlWarning("https://events.pagerduty.com/v2/enqueue")?.code,
    ).toBe("pagerduty_routing_key_missing");
  });

  it("flags an Opsgenie host with a non-alerts path", () => {
    expect(
      detectWebhookUrlWarning("https://api.opsgenie.com/v1/incidents")?.code,
    ).toBe("opsgenie_path_unexpected");
  });
});
