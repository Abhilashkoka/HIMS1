import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { authFetch } from "../authFetch";

// Task #708: when the current page URL carries `?orgId=N`, authFetch
// must forward the value as `X-Act-As-Org`. The middleware enforces
// that only super_admin tokens are allowed to act on it, so attaching
// unconditionally is safe; this test pins the contract on the client
// side.

describe("authFetch — Task #708 X-Act-As-Org header", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState({}, "", "/admin/webhooks");
    fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function getInit(): RequestInit {
    return fetchSpy.mock.calls.at(-1)![1] as RequestInit;
  }

  function getHeaders(): Headers {
    return getInit().headers as Headers;
  }

  it("attaches X-Act-As-Org when the URL has ?orgId=42", async () => {
    window.history.replaceState({}, "", "/admin/webhooks?orgId=42");
    await authFetch("/api/anything");
    expect(getHeaders().get("X-Act-As-Org")).toBe("42");
  });

  it("does not attach the header when ?orgId is missing", async () => {
    await authFetch("/api/anything");
    expect(getHeaders().get("X-Act-As-Org")).toBeNull();
  });

  it("does not attach the header when ?orgId is non-numeric", async () => {
    window.history.replaceState({}, "", "/admin/webhooks?orgId=abc");
    await authFetch("/api/anything");
    expect(getHeaders().get("X-Act-As-Org")).toBeNull();
  });

  it("does not overwrite an X-Act-As-Org header explicitly set by the caller", async () => {
    window.history.replaceState({}, "", "/admin/webhooks?orgId=42");
    await authFetch("/api/anything", {
      headers: { "X-Act-As-Org": "999" },
    });
    expect(getHeaders().get("X-Act-As-Org")).toBe("999");
  });
});
