import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";

// Task #385: when an admin signs in on `/login?redirect=<in-app path>` we
// have to send them back to that URL (after MFA too), and we must validate
// the target so a `?redirect=https://evil.example` doesn't bounce them
// off-site. The protected-route case (URL stays on `/admin/webhooks` because
// no `?redirect=` is present) is also pinned here so the existing flow keeps
// working.

const loginMock = vi.fn<(u: string, p: string) => Promise<any>>();
const loginWithMfaMock = vi.fn<(t: string, c: string) => Promise<any>>();

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    login: loginMock,
    loginWithMfa: loginWithMfaMock,
  }),
}));

vi.mock("@/lib/branding-api", () => ({
  fetchPublicBranding: async () => null,
}));

vi.mock("@/components/LanguageSwitcher", () => ({
  LanguageSwitcher: () => null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import Login from "../Login";

function renderAt(path: string) {
  window.history.replaceState({}, "", path);
  return render(<Login />);
}

async function fillAndSubmit() {
  fireEvent.change(screen.getByLabelText("auth.username"), { target: { value: "admin" } });
  fireEvent.change(screen.getByLabelText("auth.password"), { target: { value: "admin123" } });
  fireEvent.click(screen.getByRole("button", { name: /auth\.signInButton/i }));
}

describe("Login — Task #385 post-sign-in redirect", () => {
  beforeEach(() => {
    loginMock.mockReset();
    loginWithMfaMock.mockReset();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("sends the admin to a safe ?redirect= target after sign-in", async () => {
    loginMock.mockResolvedValue({ success: true });
    renderAt("/login?redirect=%2Fadmin%2Fwebhooks");

    await fillAndSubmit();

    await waitFor(() => {
      expect(window.location.pathname).toBe("/admin/webhooks");
    });
  });

  it("ignores an unsafe ?redirect= target and falls back to /", async () => {
    loginMock.mockResolvedValue({ success: true });
    renderAt("/login?redirect=https%3A%2F%2Fevil.example%2Fadmin");

    await fillAndSubmit();

    await waitFor(() => {
      expect(window.location.pathname).toBe("/");
    });
    expect(window.location.hostname).not.toBe("evil.example");
  });

  it("ignores a protocol-relative ?redirect= target", async () => {
    loginMock.mockResolvedValue({ success: true });
    renderAt("/login?redirect=%2F%2Fevil.example%2Fadmin");

    await fillAndSubmit();

    await waitFor(() => {
      expect(window.location.pathname).toBe("/");
    });
  });

  it("leaves the URL alone when the user landed on Login at a protected route (no ?redirect=)", async () => {
    loginMock.mockResolvedValue({ success: true });
    renderAt("/admin/webhooks");

    await fillAndSubmit();

    // No redirect param and we're already on the right URL — Login should
    // not push us anywhere else, so the ProtectedRoutes tree can render
    // /admin/webhooks for real.
    await waitFor(() => {
      expect(loginMock).toHaveBeenCalled();
    });
    expect(window.location.pathname).toBe("/admin/webhooks");
  });

  it("falls back to / when the URL is plain /login with no hint", async () => {
    loginMock.mockResolvedValue({ success: true });
    renderAt("/login");

    await fillAndSubmit();

    await waitFor(() => {
      expect(window.location.pathname).toBe("/");
    });
  });

  it("shows a session-expired notice when both reason=expired and a redirect param are present", async () => {
    loginMock.mockResolvedValue({ success: true });
    renderAt("/login?redirect=%2Fadmin%2Fwebhooks&reason=expired");

    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByText("auth.sessionExpired")).toBeInTheDocument();
  });

  it("does NOT show a session-expired notice on bare /login", async () => {
    loginMock.mockResolvedValue({ success: true });
    renderAt("/login");

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("does NOT show a session-expired notice with reason=expired but no redirect", async () => {
    loginMock.mockResolvedValue({ success: true });
    renderAt("/login?reason=expired");

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("honours the redirect target after MFA verification too", async () => {
    loginMock.mockResolvedValue({ success: false, mfaRequired: true, mfaToken: "mfa-token-1" });
    loginWithMfaMock.mockResolvedValue({ success: true });
    renderAt("/login?redirect=%2Fadmin%2Fwebhooks%2F42");

    await fillAndSubmit();

    // MFA challenge appears; enter the code and verify.
    const mfaInput = await screen.findByLabelText("Verification code");
    fireEvent.change(mfaInput, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /verify/i }));

    await waitFor(() => {
      expect(loginWithMfaMock).toHaveBeenCalledWith("mfa-token-1", "123456");
    });
    await waitFor(() => {
      expect(window.location.pathname).toBe("/admin/webhooks/42");
    });
  });
});
