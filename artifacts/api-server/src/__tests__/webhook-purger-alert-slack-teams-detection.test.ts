import { describe, it, expect } from "vitest";
import {
  detectSlackPathMalformed,
  detectTeamsHostUnexpected,
  detectDiscordPathMalformed,
  detectTeamsPathMalformed,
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

// Task #1423 — lock in the Discord URL-shape detector that drives the
// inline amber warning on discord.com / discordapp.com URLs whose path
// isn't the full /api/webhooks/<id>/<token> shape Discord requires.
describe("detectDiscordPathMalformed", () => {
  it("returns false for a well-formed discord.com webhook URL", () => {
    expect(
      detectDiscordPathMalformed(
        "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwx",
      ),
    ).toBe(false);
  });

  it("returns false for the versioned /api/v10/webhooks/... shape", () => {
    expect(
      detectDiscordPathMalformed(
        "https://discord.com/api/v10/webhooks/123456789012345678/abcdefghijklmnopqrstuvwx",
      ),
    ).toBe(false);
  });

  it("returns false for the legacy discordapp.com host", () => {
    expect(
      detectDiscordPathMalformed(
        "https://discordapp.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwx",
      ),
    ).toBe(false);
  });

  it("returns false for ptb/canary subdomains with a valid shape", () => {
    expect(
      detectDiscordPathMalformed(
        "https://ptb.discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwx",
      ),
    ).toBe(false);
  });

  it("returns false for non-Discord hosts (does not second-guess generic URLs)", () => {
    expect(
      detectDiscordPathMalformed(
        "https://example.com/api/webhooks/123456789012345678/abcdefghijkl",
      ),
    ).toBe(false);
  });

  it("flags Discord URLs that stop at /api/webhooks/", () => {
    expect(
      detectDiscordPathMalformed("https://discord.com/api/webhooks/"),
    ).toBe(true);
  });

  it("flags Discord URLs that only carry the webhook id", () => {
    expect(
      detectDiscordPathMalformed(
        "https://discord.com/api/webhooks/123456789012345678",
      ),
    ).toBe(true);
  });

  it("flags Discord URLs whose token suffix is obviously truncated (< 8 chars)", () => {
    expect(
      detectDiscordPathMalformed(
        "https://discord.com/api/webhooks/123456789012345678/short",
      ),
    ).toBe(true);
  });

  it("flags Discord URLs whose id segment isn't numeric", () => {
    expect(
      detectDiscordPathMalformed(
        "https://discord.com/api/webhooks/not-an-id/abcdefghijklmnop",
      ),
    ).toBe(true);
  });

  it("flags a Discord channel/browser URL pasted by mistake", () => {
    expect(
      detectDiscordPathMalformed(
        "https://discord.com/channels/123456789012345678/987654321098765432",
      ),
    ).toBe(true);
  });

  it("flags Discord URLs with extra trailing path segments", () => {
    expect(
      detectDiscordPathMalformed(
        "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnop/extra",
      ),
    ).toBe(true);
  });

  it("returns false for invalid URLs (we never throw)", () => {
    expect(detectDiscordPathMalformed("not a url")).toBe(false);
    expect(detectDiscordPathMalformed("")).toBe(false);
  });
});

// Task #1417 — Teams URLs on the *correct* host (*.webhook.office.com)
// whose path isn't the full
// /webhookb2/<guid>@<tenant>/IncomingWebhook/<id>/<conn> shape Teams
// requires. This is the complement of detectTeamsHostUnexpected (which
// catches the wrong-host case) and drives a dedicated inline amber
// warning in the Administration → Purger Alerts grid.
describe("detectTeamsPathMalformed", () => {
  it("returns false for a well-formed *.webhook.office.com URL", () => {
    expect(
      detectTeamsPathMalformed(
        "https://contoso.webhook.office.com/webhookb2/abc-def@tenant-guid/IncomingWebhook/connector12345/conntoken12345",
      ),
    ).toBe(false);
  });

  it("returns false for the bare webhook.office.com host when well-formed", () => {
    expect(
      detectTeamsPathMalformed(
        "https://webhook.office.com/webhookb2/abc-def@tenant-guid/IncomingWebhook/connector12345/conntoken12345",
      ),
    ).toBe(false);
  });

  it("returns false for the correct host even when upper-cased", () => {
    expect(
      detectTeamsPathMalformed(
        "https://CONTOSO.WEBHOOK.OFFICE.COM/webhookb2/abc-def@tenant-guid/IncomingWebhook/connector12345/conntoken12345",
      ),
    ).toBe(false);
  });

  it("does not second-guess non-Teams hosts (handled by detectTeamsHostUnexpected)", () => {
    expect(
      detectTeamsPathMalformed(
        "https://outlook.office.com/webhookb2/abc-def@tenant/IncomingWebhook/xxx/yyy",
      ),
    ).toBe(false);
    expect(
      detectTeamsPathMalformed(
        "https://example.com/some/other/path",
      ),
    ).toBe(false);
  });

  it("flags Teams URLs that stop at /webhookb2/<guid>", () => {
    expect(
      detectTeamsPathMalformed(
        "https://contoso.webhook.office.com/webhookb2/abc-def@tenant-guid",
      ),
    ).toBe(true);
  });

  it("flags Teams URLs missing the IncomingWebhook segment", () => {
    expect(
      detectTeamsPathMalformed(
        "https://contoso.webhook.office.com/webhookb2/abc-def@tenant-guid/connector12345/conntoken12345",
      ),
    ).toBe(true);
  });

  it("flags Teams URLs whose first GUID is missing the @tenant half", () => {
    expect(
      detectTeamsPathMalformed(
        "https://contoso.webhook.office.com/webhookb2/abc-def/IncomingWebhook/connector12345/conntoken12345",
      ),
    ).toBe(true);
  });

  it("flags Teams URLs that drop the trailing connector token", () => {
    expect(
      detectTeamsPathMalformed(
        "https://contoso.webhook.office.com/webhookb2/abc-def@tenant-guid/IncomingWebhook/connector12345",
      ),
    ).toBe(true);
  });

  it("flags Teams URLs whose connector segments are obviously truncated (< 8 chars)", () => {
    expect(
      detectTeamsPathMalformed(
        "https://contoso.webhook.office.com/webhookb2/abc-def@tenant-guid/IncomingWebhook/short/x",
      ),
    ).toBe(true);
  });

  it("returns false for invalid URLs (we never throw)", () => {
    expect(detectTeamsPathMalformed("not a url")).toBe(false);
    expect(detectTeamsPathMalformed("")).toBe(false);
  });
});
