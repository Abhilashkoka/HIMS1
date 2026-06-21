import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { VendorAuthProvider, vendorFetch } from "../VendorAuthContext";

// Task: vendor API 401 responses must also capture the current page so the
// vendor returns to it after re-authenticating. `vendorFetch` is the
// centralized wrapper: on a 401 it triggers logout({ keepIntent: true }),
// which replaces the URL with /vendor-portal/login?redirect=<current-path>.

function mountProvider() {
  // Rendering the provider registers its `logout` as the module-level
  // unauthorized handler that `vendorFetch` calls on a 401.
  return render(<VendorAuthProvider>{null}</VendorAuthProvider>);
}

describe("vendorFetch — 401 captures the current page for post-login redirect", () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    localStorage.setItem("vendor_portal_token", "tok-123");
    localStorage.setItem(
      "vendor_portal_user",
      JSON.stringify({ id: 1, name: "V", email: "v@x.com", role: "vendor", vendor_name: "Acme", vendor_id: 9 }),
    );
    window.history.replaceState({}, "", "/vendor-portal/purchase-orders");
  });

  afterEach(() => {
    cleanup();
    global.fetch = realFetch;
    localStorage.clear();
    window.history.replaceState({}, "", "/");
    vi.restoreAllMocks();
  });

  it("redirects to the vendor login with a redirect back to the current page on 401", async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
    mountProvider();

    await act(async () => {
      await vendorFetch("/api/vendor-portal/purchase-orders");
    });

    expect(window.location.pathname).toBe("/vendor-portal/login");
    const redirect = new URLSearchParams(window.location.search).get("redirect");
    expect(redirect).toBe("/vendor-portal/purchase-orders");
  });

  it("attaches the bearer token and returns the response for callers to handle", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    global.fetch = fetchMock;
    mountProvider();

    let res: Response;
    await act(async () => {
      res = await vendorFetch("/api/vendor-portal/dashboard");
    });

    expect(res!.ok).toBe(true);
    const [, init] = fetchMock.mock.calls[0];
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe("Bearer tok-123");
    // No redirect happened on a 200.
    expect(window.location.pathname).toBe("/vendor-portal/purchase-orders");
  });

  it("sets a JSON Content-Type for a string body but not for FormData", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("{}", { status: 200 }));
    global.fetch = fetchMock;
    mountProvider();

    await act(async () => {
      await vendorFetch("/api/vendor-portal/profile", {
        method: "PUT",
        body: JSON.stringify({ name: "X" }),
      });
      const fd = new FormData();
      fd.append("invoice", new Blob(["x"]), "x.pdf");
      await vendorFetch("/api/vendor-portal/dispatch-notes/1/upload-invoice", {
        method: "POST",
        body: fd,
      });
    });

    const jsonInit = fetchMock.mock.calls[0][1];
    const jsonHeaders = new Headers(jsonInit.headers);
    expect(jsonHeaders.get("Content-Type")).toBe("application/json");

    const formInit = fetchMock.mock.calls[1][1];
    const formHeaders = new Headers(formInit.headers);
    expect(formHeaders.get("Content-Type")).toBeNull();
  });
});
