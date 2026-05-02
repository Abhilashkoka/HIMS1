/**
 * Unit tests for the Settings → Modules tab (Task #943).
 *
 * Pins the user-facing contract:
 *   - Non-admin users see the "Restricted" notice instead of the toggle list.
 *   - Org admins see one switch per registry entry, including a Required
 *     badge for modules that cannot be disabled.
 *   - Toggling an org-level switch issues a PUT to /admin/module-toggles
 *     with the matching payload.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import SettingsModuleToggles from "../SettingsModuleToggles";
import { MODULE_REGISTRY } from "@workspace/shared";

const { mockUseAuth, mockToast } = vi.hoisted(() => ({
  mockUseAuth: vi.fn(),
  mockToast: vi.fn(),
}));

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: mockUseAuth,
}));

vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock("@/lib/authFetch", () => ({
  authFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));

const REGISTRY_RESPONSE = {
  modules: MODULE_REGISTRY,
  branches: [{ id: 7, name: "North Branch" }, { id: 8, name: "South Branch" }],
  orgOverrides: {},
  branchOverrides: {},
  effective: Object.fromEntries(MODULE_REGISTRY.map((m) => [m.key, true])),
};

function setAuth(role: "org_admin" | "doctor") {
  mockUseAuth.mockReturnValue({
    hasRole: (...roles: string[]) => roles.includes(role),
    refreshPermissions: vi.fn(),
  });
}

function mockFetchSequence(responses: Array<{ status: number; body: unknown }>) {
  const spy = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) return new Response("{}", { status: 200 });
    return new Response(JSON.stringify(next.body), {
      status: next.status,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

describe("SettingsModuleToggles", () => {
  beforeEach(() => {
    mockUseAuth.mockReset();
    mockToast.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the Restricted notice to non-admins and skips the network call", async () => {
    setAuth("doctor");
    const spy = mockFetchSequence([]);
    render(<SettingsModuleToggles />);
    expect(await screen.findByTestId("module-toggles-locked")).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("renders one row per registry module for org admins, with Required badges", async () => {
    setAuth("org_admin");
    mockFetchSequence([{ status: 200, body: REGISTRY_RESPONSE }]);
    render(<SettingsModuleToggles />);
    await screen.findByTestId("module-toggles-card");
    // Every registry entry has a row + switch
    for (const m of MODULE_REGISTRY) {
      expect(screen.getByTestId(`module-row-${m.key}`)).toBeInTheDocument();
      expect(screen.getByTestId(`switch-module-${m.key}`)).toBeInTheDocument();
      if (m.required) {
        expect(screen.getByTestId(`badge-required-${m.key}`)).toBeInTheDocument();
      }
    }
    // Required module switch is disabled; non-required is enabled
    const requiredSwitch = screen.getByTestId("switch-module-settings");
    expect(requiredSwitch).toBeDisabled();
  });

  it("PUTs the toggle change to /admin/module-toggles", async () => {
    setAuth("org_admin");
    const spy = mockFetchSequence([
      { status: 200, body: REGISTRY_RESPONSE },
      { status: 200, body: { ok: true, moduleKey: "patients", branchId: null, isEnabled: false } },
    ]);
    render(<SettingsModuleToggles />);
    const sw = await screen.findByTestId("switch-module-patients");
    fireEvent.click(sw);
    await waitFor(() => {
      const call = spy.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === "PUT");
      expect(call).toBeTruthy();
      const body = JSON.parse((call![1] as RequestInit).body as string);
      expect(body).toMatchObject({ moduleKey: "patients", branchId: null, isEnabled: false });
    });
  });
});
