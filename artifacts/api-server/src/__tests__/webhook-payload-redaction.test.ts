import { describe, it, expect } from "vitest";
import {
  redactSensitivePayloadFields,
  redactSensitiveJsonBody,
  stripDeliveryListBodyFields,
} from "../services/public-api/webhooks";

describe("redactSensitivePayloadFields", () => {
  it("returns primitives unchanged", () => {
    expect(redactSensitivePayloadFields(null)).toBeNull();
    expect(redactSensitivePayloadFields(undefined)).toBeUndefined();
    expect(redactSensitivePayloadFields(42)).toBe(42);
    expect(redactSensitivePayloadFields("hello")).toBe("hello");
    expect(redactSensitivePayloadFields(true)).toBe(true);
  });

  it("scrubs sensitive top-level fields and leaves benign ones alone", () => {
    const input = {
      patientId: 7,
      uhid: "UH-001",
      password: "hunter2",
      apiKey: "sk-secret",
      secret: "wow",
      email: "a@b.com",
    };
    const out = redactSensitivePayloadFields(input) as Record<string, unknown>;
    expect(out.patientId).toBe(7);
    expect(out.uhid).toBe("UH-001");
    expect(out.email).toBe("a@b.com");
    expect(out.password).toBe("[redacted]");
    expect(out.apiKey).toBe("[redacted]");
    expect(out.secret).toBe("[redacted]");
  });

  it("matches case-insensitively on the full key name only", () => {
    const out = redactSensitivePayloadFields({
      Token: "leak1",
      TOKEN: "leak2",
      patientToken: "should_stay", // substring match must NOT trigger
    }) as Record<string, unknown>;
    expect(out.Token).toBe("[redacted]");
    expect(out.TOKEN).toBe("[redacted]");
    expect(out.patientToken).toBe("should_stay");
  });

  it("recurses into nested objects and arrays", () => {
    interface Shape {
      data: {
        user: {
          id: number;
          password: unknown;
          profile: { ssn: unknown; age: number };
        };
        sessions: Array<{ id: string; token: unknown }>;
      };
    }
    const out = redactSensitivePayloadFields({
      data: {
        user: { id: 1, password: "x", profile: { ssn: "123-45-6789", age: 30 } },
        sessions: [
          { id: "a", token: "tok-a" },
          { id: "b", token: "tok-b" },
        ],
      },
    }) as Shape;
    expect(out.data.user.id).toBe(1);
    expect(out.data.user.password).toBe("[redacted]");
    expect(out.data.user.profile.ssn).toBe("[redacted]");
    expect(out.data.user.profile.age).toBe(30);
    expect(out.data.sessions[0]!.id).toBe("a");
    expect(out.data.sessions[0]!.token).toBe("[redacted]");
    expect(out.data.sessions[1]!.token).toBe("[redacted]");
  });

  it("does not mutate the input value", () => {
    const input = { password: "hunter2", nested: { token: "t" } };
    const snapshot = JSON.stringify(input);
    redactSensitivePayloadFields(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});

describe("redactSensitiveJsonBody", () => {
  it("redacts inside a JSON-stringified envelope", () => {
    const body = JSON.stringify({
      id: "patient.created:7",
      type: "patient.created",
      created: "2026-04-30T00:00:00.000Z",
      data: { id: 7, password: "hunter2", name: "Asha" },
    });
    const out = redactSensitiveJsonBody(body);
    const parsed = JSON.parse(out) as { data: { password: unknown; name: unknown } };
    expect(parsed.data.password).toBe("[redacted]");
    expect(parsed.data.name).toBe("Asha");
  });

  it("returns the original bytes when the body isn't valid JSON", () => {
    const body = "not-json-at-all";
    expect(redactSensitiveJsonBody(body)).toBe(body);
  });

  it("returns empty / non-string inputs unchanged", () => {
    expect(redactSensitiveJsonBody("")).toBe("");
    // @ts-expect-error — defensive: non-string slips through unchanged.
    expect(redactSensitiveJsonBody(null)).toBeNull();
  });
});

describe("stripDeliveryListBodyFields", () => {
  it("drops payload, request_body, and response_body from every row", () => {
    const rows = [
      {
        id: 1,
        status: "delivered",
        attempts: 1,
        response_code: 200,
        last_error: null,
        payload: { password: "should-not-leak" },
        request_body: '{"data":{"token":"should-not-leak"}}',
        response_body: '{"ok":true,"secret":"should-not-leak"}',
      },
      {
        id: 2,
        status: "failed",
        attempts: 3,
        response_code: 500,
        last_error: "boom",
        payload: { apiKey: "leak2" },
        request_body: "leak2-body",
        response_body: null,
      },
    ];
    const out = stripDeliveryListBodyFields(rows);
    expect(out).toHaveLength(2);
    for (const r of out) {
      expect(r).not.toHaveProperty("payload");
      expect(r).not.toHaveProperty("request_body");
      expect(r).not.toHaveProperty("response_body");
    }
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain("should-not-leak");
    expect(serialized).not.toContain("leak2");
    expect(out[0]!.id).toBe(1);
    expect(out[0]!.status).toBe("delivered");
    expect(out[0]!.response_code).toBe(200);
    expect(out[1]!.last_error).toBe("boom");
  });

  it("preserves all other fields verbatim", () => {
    const out = stripDeliveryListBodyFields([
      {
        id: 7, subscription_id: 3, event_id: "e_1", event_type: "patient.created",
        status: "retry", attempts: 2, response_code: null, last_error: null,
        next_attempt_at: "2026-04-30T00:00:00Z",
        delivered_at: null,
        created_at: "2026-04-30T00:00:00Z",
        payload: { x: 1 }, request_body: "rb", response_body: "rsp",
      },
    ]);
    expect(out[0]).toEqual({
      id: 7, subscription_id: 3, event_id: "e_1", event_type: "patient.created",
      status: "retry", attempts: 2, response_code: null, last_error: null,
      next_attempt_at: "2026-04-30T00:00:00Z",
      delivered_at: null,
      created_at: "2026-04-30T00:00:00Z",
    });
  });

  it("returns an empty array when given an empty list", () => {
    expect(stripDeliveryListBodyFields([])).toEqual([]);
  });
});
