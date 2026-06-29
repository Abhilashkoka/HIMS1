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

  it("emits a PagerDuty Events v2 trigger payload for events.pagerduty.com URLs", () => {
    // Routing key supplied as a query string.
    const out = formatPurgerAlertWebhookBody(
      "https://events.pagerduty.com/v2/enqueue?routing_key=R0123456789ABCDEF",
      alertPayload,
    );
    expect(out.provider).toBe("pagerduty");
    const body = out.body as {
      routing_key: string;
      event_action: string;
      dedup_key: string;
      payload: {
        summary: string;
        severity: string;
        source: string;
        component: string;
        group: string;
        class: string;
        custom_details: Record<string, unknown>;
      };
      client: string;
      client_url: string;
    };
    expect(body.routing_key).toBe("R0123456789ABCDEF");
    expect(body.event_action).toBe("trigger");
    expect(body.dedup_key).toBe("hims-purger-delivery_body");
    expect(body.payload.summary).toContain("Delivery-body purger");
    expect(body.payload.summary).toContain(alertPayload.message);
    // stall maps to the highest severity so on-call gets paged hard.
    expect(body.payload.severity).toBe("critical");
    expect(body.payload.source).toBe("example.com");
    expect(body.payload.component).toBe("delivery_body");
    expect(body.payload.class).toBe("stall");
    expect(body.payload.custom_details.purgerLabel).toBe(
      "Delivery-body purger",
    );
    expect(body.payload.custom_details.since).toBe(alertPayload.since);
    expect(body.client).toBe("HIMS Purger Alerts");
    expect(body.client_url).toBe(alertPayload.dashboardUrl);
  });

  it("uses 'error' severity for PagerDuty consecutive_failures alerts", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://events.pagerduty.com/v2/enqueue?routing_key=key",
      { ...alertPayload, kind: "consecutive_failures" },
    );
    const body = out.body as { payload: { severity: string }; class?: string };
    expect(body.payload.severity).toBe("error");
  });

  it("emits an event_action: 'resolve' with the matching dedup_key for PagerDuty recoveries", () => {
    // Same purger as a hypothetical earlier trigger — the dedup_key
    // must match so PagerDuty closes the existing incident.
    const triggered = formatPurgerAlertWebhookBody(
      "https://events.pagerduty.com/v2/enqueue?routing_key=key",
      { ...alertPayload, purger: "shared_view_events" },
    );
    const resolved = formatPurgerAlertWebhookBody(
      "https://events.pagerduty.com/v2/enqueue?routing_key=key",
      recoveryPayload,
    );
    expect(resolved.provider).toBe("pagerduty");
    const tBody = triggered.body as { dedup_key: string; event_action: string };
    const rBody = resolved.body as {
      event_action: string;
      dedup_key: string;
      payload: { severity: string };
    };
    expect(tBody.event_action).toBe("trigger");
    expect(rBody.event_action).toBe("resolve");
    expect(rBody.dedup_key).toBe(tBody.dedup_key);
    expect(rBody.dedup_key).toBe("hims-purger-shared_view_events");
    expect(rBody.payload.severity).toBe("info");
  });

  it("extracts the PagerDuty routing_key from a path suffix when no query string is present", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://events.pagerduty.com/v2/enqueue/PATHKEY123",
      alertPayload,
    );
    expect(out.provider).toBe("pagerduty");
    const body = out.body as { routing_key: string };
    expect(body.routing_key).toBe("PATHKEY123");
  });

  it("detects the EU PagerDuty endpoint", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://events.eu.pagerduty.com/v2/enqueue?routing_key=EUKEY",
      alertPayload,
    );
    expect(out.provider).toBe("pagerduty");
    const body = out.body as { routing_key: string };
    expect(body.routing_key).toBe("EUKEY");
  });

  it("marks PagerDuty test posts with a [TEST] summary and a separate dedup_key", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://events.pagerduty.com/v2/enqueue?routing_key=key",
      { ...alertPayload, test: true },
    );
    const body = out.body as {
      dedup_key: string;
      payload: { summary: string; custom_details: { test: boolean } };
    };
    expect(body.dedup_key).toBe("hims-purger-delivery_body-test");
    expect(body.payload.summary.startsWith("[TEST]")).toBe(true);
    expect(body.payload.custom_details.test).toBe(true);
  });

  it("treats other pagerduty.com paths as generic (only /v2/enqueue is the events API)", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://events.pagerduty.com/some/other/path",
      alertPayload,
    );
    expect(out.provider).toBe("generic");
    expect(out.body).toBe(alertPayload);
  });

  it("does not match prefix-shaped paths like /v2/enqueue-foo", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://events.pagerduty.com/v2/enqueue-foo?routing_key=key",
      alertPayload,
    );
    expect(out.provider).toBe("generic");
    expect(out.body).toBe(alertPayload);
  });

  it("emits an Opsgenie create-alert payload for api.opsgenie.com URLs", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://api.opsgenie.com/v2/alerts",
      alertPayload,
    );
    expect(out.provider).toBe("opsgenie");
    const body = out.body as {
      message: string;
      alias: string;
      description: string;
      priority: string;
      source: string;
      tags: string[];
      details: Record<string, unknown>;
      entity: string;
    };
    expect(body.message).toContain("Delivery-body purger");
    expect(body.message).toContain(alertPayload.message);
    expect(body.alias).toBe("hims-purger-delivery_body");
    expect(body.description).toBe(alertPayload.message);
    // stall → P1 so on-call gets paged immediately.
    expect(body.priority).toBe("P1");
    expect(body.source).toBe("example.com");
    expect(body.tags).toEqual(
      expect.arrayContaining(["hims", "webhook-purger", "delivery_body", "stall"]),
    );
    expect(body.tags).not.toContain("test");
    expect(body.details.purgerLabel).toBe("Delivery-body purger");
    expect(body.details.since).toBe(alertPayload.since);
    expect(body.details.dashboardUrl).toBe(alertPayload.dashboardUrl);
    expect(body.details.test).toBe(false);
    expect(body.entity).toBe("delivery_body");
  });

  it("uses P2 priority for Opsgenie consecutive_failures alerts", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://api.opsgenie.com/v2/alerts",
      { ...alertPayload, kind: "consecutive_failures" },
    );
    const body = out.body as { priority: string };
    expect(body.priority).toBe("P2");
  });

  it("emits a close action with the matching alias for Opsgenie recoveries", () => {
    const triggered = formatPurgerAlertWebhookBody(
      "https://api.opsgenie.com/v2/alerts",
      { ...alertPayload, purger: "shared_view_events" },
    );
    const resolved = formatPurgerAlertWebhookBody(
      "https://api.opsgenie.com/v2/alerts",
      recoveryPayload,
    );
    expect(resolved.provider).toBe("opsgenie");
    const tBody = triggered.body as { alias: string };
    const rBody = resolved.body as {
      action: string;
      alias: string;
      source: string;
      note: string;
      user: string;
      message?: unknown;
    };
    expect(rBody.action).toBe("close");
    expect(rBody.alias).toBe(tBody.alias);
    expect(rBody.alias).toBe("hims-purger-shared_view_events");
    expect(rBody.note).toBe(recoveryPayload.message);
    expect(rBody.source).toBe("example.com");
    expect(rBody.user).toBe("HIMS Purger Alerts");
    // Close payloads must NOT carry a `message` field — that would
    // trigger a new alert instead of closing the existing one.
    expect(rBody.message).toBeUndefined();
  });

  it("detects the EU Opsgenie endpoint", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://api.eu.opsgenie.com/v2/alerts",
      alertPayload,
    );
    expect(out.provider).toBe("opsgenie");
  });

  it("marks Opsgenie test posts with a [TEST] prefix and separate alias", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://api.opsgenie.com/v2/alerts",
      { ...alertPayload, test: true },
    );
    const body = out.body as {
      message: string;
      alias: string;
      tags: string[];
      details: { test: boolean };
    };
    expect(body.alias).toBe("hims-purger-delivery_body-test");
    expect(body.message.startsWith("[TEST]")).toBe(true);
    expect(body.tags).toContain("test");
    expect(body.details.test).toBe(true);
  });

  it("truncates the Opsgenie message to fit the 130 char limit", () => {
    const longMessage = "x".repeat(500);
    const out = formatPurgerAlertWebhookBody(
      "https://api.opsgenie.com/v2/alerts",
      { ...alertPayload, message: longMessage },
    );
    const body = out.body as { message: string; description: string };
    expect(body.message.length).toBeLessThanOrEqual(130);
    expect(body.message.endsWith("...")).toBe(true);
    // Full text is preserved in description for the on-call reader.
    expect(body.description).toBe(longMessage);
  });

  it("treats other opsgenie.com paths as generic (only /v2/alerts is supported)", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://api.opsgenie.com/v1/json/integration",
      alertPayload,
    );
    expect(out.provider).toBe("generic");
    expect(out.body).toBe(alertPayload);
  });

  it("does not match prefix-shaped Opsgenie paths like /v2/alerts-foo", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://api.opsgenie.com/v2/alerts-foo",
      alertPayload,
    );
    expect(out.provider).toBe("generic");
    expect(out.body).toBe(alertPayload);
  });

  it("emits a Google Chat cardsV2 payload for chat.googleapis.com URLs", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://chat.googleapis.com/v1/spaces/AAAA/messages?key=k&token=t",
      alertPayload,
    );
    expect(out.provider).toBe("google_chat");
    const body = out.body as {
      cardsV2: Array<{
        cardId: string;
        card: {
          header: { title: string; subtitle: string; imageType: string };
          sections: Array<{
            widgets: Array<Record<string, unknown>>;
          }>;
        };
      }>;
    };
    expect(body.cardsV2).toHaveLength(1);
    const entry = body.cardsV2[0];
    expect(entry.cardId).toBe("hims-purger-delivery_body");
    expect(entry.card.header.title).toContain("Delivery-body purger");
    expect(entry.card.header.title).toContain("alert");
    // Severity icon — red siren for alert transitions.
    expect(entry.card.header.title).toContain("🚨");
    expect(entry.card.header.subtitle).toBe(alertPayload.message);
    const widgets = entry.card.sections[0].widgets;
    const status = widgets.find(
      (w) =>
        (w as { decoratedText?: { topLabel?: string } }).decoratedText
          ?.topLabel === "Status",
    ) as
      | {
          decoratedText: {
            text: string;
            startIcon: { materialIcon: { name: string } };
          };
        }
      | undefined;
    expect(status).toBeDefined();
    expect(status!.decoratedText.text).toBe("alerting");
    // Alert branch uses the warning material icon.
    expect(status!.decoratedText.startIcon.materialIcon.name).toBe("warning");
    const kind = widgets.find(
      (w) =>
        (w as { decoratedText?: { topLabel?: string } }).decoratedText
          ?.topLabel === "Kind",
    ) as { decoratedText: { text: string } } | undefined;
    expect(kind?.decoratedText.text).toBe("stall");
    const since = widgets.find(
      (w) =>
        (w as { decoratedText?: { topLabel?: string } }).decoratedText
          ?.topLabel === "Since",
    ) as { decoratedText: { text: string } } | undefined;
    expect(since?.decoratedText.text).toBe(alertPayload.since);
    const buttonList = widgets.find(
      (w) => (w as { buttonList?: unknown }).buttonList,
    ) as
      | {
          buttonList: {
            buttons: Array<{
              text: string;
              onClick: { openLink: { url: string } };
            }>;
          };
        }
      | undefined;
    expect(buttonList).toBeDefined();
    expect(buttonList!.buttonList.buttons[0].text).toBe("View dashboard");
    expect(buttonList!.buttonList.buttons[0].onClick.openLink.url).toBe(
      alertPayload.dashboardUrl,
    );
  });

  it("uses the success icon and 'recovered' wording for Google Chat recovery payloads", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://chat.googleapis.com/v1/spaces/AAAA/messages?key=k&token=t",
      recoveryPayload,
    );
    expect(out.provider).toBe("google_chat");
    const body = out.body as {
      cardsV2: Array<{
        cardId: string;
        card: {
          header: { title: string };
          sections: Array<{ widgets: Array<Record<string, unknown>> }>;
        };
      }>;
    };
    const entry = body.cardsV2[0];
    expect(entry.cardId).toBe("hims-purger-shared_view_events");
    expect(entry.card.header.title).toContain("recovered");
    // Green check for the recovery branch.
    expect(entry.card.header.title).toContain("✅");
    const status = entry.card.sections[0].widgets.find(
      (w) =>
        (w as { decoratedText?: { topLabel?: string } }).decoratedText
          ?.topLabel === "Status",
    ) as
      | {
          decoratedText: {
            text: string;
            startIcon: { materialIcon: { name: string } };
          };
        }
      | undefined;
    expect(status?.decoratedText.text).toBe("healthy");
    expect(status?.decoratedText.startIcon.materialIcon.name).toBe(
      "check_circle",
    );
  });

  it("marks Google Chat test posts with a [TEST] title and a separate cardId", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://chat.googleapis.com/v1/spaces/AAAA/messages?key=k&token=t",
      { ...alertPayload, test: true },
    );
    const body = out.body as {
      cardsV2: Array<{ cardId: string; card: { header: { title: string } } }>;
    };
    expect(body.cardsV2[0].cardId).toBe("hims-purger-delivery_body-test");
    expect(body.cardsV2[0].card.header.title.startsWith("[TEST]")).toBe(true);
  });

  it("treats other chat.googleapis.com paths as generic", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://chat.googleapis.com/v1/spaces/AAAA/threads",
      alertPayload,
    );
    expect(out.provider).toBe("generic");
    expect(out.body).toBe(alertPayload);
  });

  it("emits a Discord embed payload for discord.com/api/webhooks URLs", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://discord.com/api/webhooks/123456789012345678/abcDEF-token_xyz",
      alertPayload,
    );
    expect(out.provider).toBe("discord");
    const body = out.body as {
      content: string;
      embeds: Array<{
        title: string;
        url: string;
        description: string;
        color: number;
        fields: Array<{ name: string; value: string; inline: boolean }>;
      }>;
    };
    expect(body.content).toContain("Delivery-body purger");
    expect(body.content).toContain("alert");
    expect(body.embeds).toHaveLength(1);
    const embed = body.embeds[0];
    expect(embed.title).toContain("Delivery-body purger");
    expect(embed.title).toContain("alert");
    expect(embed.description).toBe(alertPayload.message);
    expect(embed.url).toBe(alertPayload.dashboardUrl);
    // Severity side bar: alerting → red (#D7263D) as a decimal int.
    expect(embed.color).toBe(0xd7263d);
    const status = embed.fields.find((f) => f.name === "Status");
    const kind = embed.fields.find((f) => f.name === "Kind");
    const since = embed.fields.find((f) => f.name === "Since");
    expect(status?.value).toBe("alerting");
    expect(kind?.value).toBe("stall");
    expect(since?.value).toBe(alertPayload.since);
  });

  it("uses the healthy severity colour and 'recovered' wording for Discord recovery payloads", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://discord.com/api/webhooks/123456789012345678/abcDEF-token_xyz",
      recoveryPayload,
    );
    expect(out.provider).toBe("discord");
    const body = out.body as {
      content: string;
      embeds: Array<{ title: string; color: number }>;
    };
    expect(body.content).toContain("recovered");
    const embed = body.embeds[0];
    expect(embed.title).toContain("Shared-view-events purger");
    expect(embed.title).toContain("recovered");
    // Severity side bar: healthy → green (#2FA84F) as a decimal int.
    expect(embed.color).toBe(0x2fa84f);
  });

  it("detects the legacy discordapp.com host", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://discordapp.com/api/webhooks/123456789012345678/abcDEF-token_xyz",
      alertPayload,
    );
    expect(out.provider).toBe("discord");
  });

  it("detects version-prefixed Discord webhook URLs", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://discord.com/api/v10/webhooks/123456789012345678/abcDEF-token_xyz",
      alertPayload,
    );
    expect(out.provider).toBe("discord");
  });

  it("marks Discord test posts with a [TEST] title and content", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://discord.com/api/webhooks/123456789012345678/abcDEF-token_xyz",
      { ...alertPayload, test: true },
    );
    const body = out.body as {
      content: string;
      embeds: Array<{ title: string }>;
    };
    expect(body.content.startsWith("[TEST]")).toBe(true);
    expect(body.embeds[0].title.startsWith("[TEST]")).toBe(true);
  });

  it("treats other discord.com paths as generic", () => {
    const out = formatPurgerAlertWebhookBody(
      "https://discord.com/api/webhooks/123456789012345678",
      alertPayload,
    );
    expect(out.provider).toBe("generic");
    expect(out.body).toBe(alertPayload);
  });
});
