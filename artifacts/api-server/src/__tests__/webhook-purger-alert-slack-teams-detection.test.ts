import { describe, it, expect } from "vitest";
import {
  detectSlackPathMalformed,
  detectTeamsHostUnexpected,
} from "../services/webhook-purger-alert";

// Task #1419 — lock in the Slack and Teams URL-shape detectors that
// drive the inline amber warnings introduced in Task #1360.
//
// Task #1360 added two warning rows to the Administration → Purger
// Alerts → "Per-URL delivery status" grid:
//   - Slack URLs on hooks.slack.com whose path isn't the full
//     /services/<team>/<channel>/<token> shape (Slack 4xxs the POST).
//   - Teams-shaped URLs (path starts with /webhookb2/) on the wrong
//     host (anything not *.webhook.office.com).
//
// The PagerDuty equivalent (`extractPagerDutyRoutingKey`) also has no
// unit coverage, but as more providers join the warning surface a
// regression that hides one of them would be very easy to miss. This
// test exercises the helpers directly so a future tweak to the
// detection rules can't silently regress the happy path or the
// common malformed-paste shapes the task called out.

describe("detectSlackPathMalformed", () => {
  it("returns false for a well-formed hooks.slack.com URL", () => {
    expect(
      detectSlackPathMalformed(
        "https://hooks.slack.com/services/T0000ABCD/B0000EFGH/abcdefghijklmnopqrstuvwx",
      ),
    ).toBe(false);
  });

  it("returns false for non-Slack hosts (does not second-guess generic URLs)", () => {
    expect(
      detectSlackPathMalformed(
        "https://example.com/services/T0000/B0000/abcdefghijkl",
      ),
    ).toBe(false);
    expect(
      detectSlackPathMalformed(
        "https://hooks.example.com/services/T0000/B0000/abcdefghijkl",
      ),
    ).toBe(false);
  });

  it("flags Slack URLs that stop at /services/", () => {
    expect(detectSlackPathMalformed("https://hooks.slack.com/services/")).toBe(
      true,
    );
  });

  it("flags Slack URLs that only carry the team id", () => {
    expect(
      detectSlackPathMalformed("https://hooks.slack.com/services/T0000ABCD"),
    ).toBe(true);
  });

  it("flags Slack URLs that drop the token suffix", () => {
    expect(
      detectSlackPathMalformed(
        "https://hooks.slack.com/services/T0000ABCD/B0000EFGH",
      ),
    ).toBe(true);
  });

  it("flags Slack URLs whose token suffix is obviously truncated (< 8 chars)", () => {
    expect(
      detectSlackPathMalformed(
        "https://hooks.slack.com/services/T0000ABCD/B0000EFGH/short",
      ),
    ).toBe(true);
  });

  it("flags Slack URLs whose first segment isn't 'services'", () => {
    expect(
      detectSlackPathMalformed(
        "https://hooks.slack.com/foo/T0000ABCD/B0000EFGH/abcdefghijklmnop",
      ),
    ).toBe(true);
  });

  it("returns false for invalid URLs (we never throw)", () => {
    expect(detectSlackPathMalformed("not a url")).toBe(false);
    expect(detectSlackPathMalformed("")).toBe(false);
  });
});

describe("detectTeamsHostUnexpected", () => {
  it("returns false for the canonical *.webhook.office.com host", () => {
    expect(
      detectTeamsHostUnexpected(
        "https://contoso.webhook.office.com/webhookb2/abc-def/IncomingWebhook/xxxxxxxx/yyyyyyyy",
      ),
    ).toBe(false);
  });

  it("returns false for the bare webhook.office.com host", () => {
    expect(
      detectTeamsHostUnexpected(
        "https://webhook.office.com/webhookb2/abc-def/IncomingWebhook/xxx/yyy",
      ),
    ).toBe(false);
  });

  it("returns false when the host already matches but is upper-case", () => {
    // detectTeamsHostUnexpected lower-cases the host before comparing.
    expect(
      detectTeamsHostUnexpected(
        "https://CONTOSO.WEBHOOK.OFFICE.COM/webhookb2/abc/IncomingWebhook/xxx/yyy",
      ),
    ).toBe(false);
  });

  it("flags Teams-shaped paths copied from outlook.office.com docs", () => {
    expect(
      detectTeamsHostUnexpected(
        "https://outlook.office.com/webhookb2/abc-def/IncomingWebhook/xxx/yyy",
      ),
    ).toBe(true);
  });

  it("flags Teams-shaped paths on entirely unrelated hosts", () => {
    expect(
      detectTeamsHostUnexpected(
        "https://example.com/webhookb2/abc-def/IncomingWebhook/xxx/yyy",
      ),
    ).toBe(true);
  });

  it("does not second-guess unrelated office.com URLs without a /webhookb2/ path", () => {
    expect(
      detectTeamsHostUnexpected("https://outlook.office.com/owa/"),
    ).toBe(false);
    expect(
      detectTeamsHostUnexpected("https://example.com/some/other/path"),
    ).toBe(false);
  });

  it("returns false for invalid URLs (we never throw)", () => {
    expect(detectTeamsHostUnexpected("not a url")).toBe(false);
    expect(detectTeamsHostUnexpected("")).toBe(false);
  });
});
