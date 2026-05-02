import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Router, Route } from "wouter";
import { memoryLocation } from "wouter/memory-location";

/**
 * Vitest coverage for the patient-portal Consent step (Task #958).
 *
 * Pins the behaviour the post-launch code review called out:
 *   - Patient name input is rendered and pre-filled from the join meta.
 *   - Telemedicine consent posts the snapshot template + a typed signature.
 *   - The optional recording-consent checkbox sends a *separate* row,
 *     and is omitted entirely when not ticked (so the audit trail makes
 *     "did NOT consent to recording" unambiguous).
 *   - Submit blocks until name + checkbox + signature are present.
 */

const portalGetMock = vi.fn();
const portalPostMock = vi.fn();

vi.mock("../portalApi", () => ({
  portalGet: (...args: unknown[]) => portalGetMock(...args),
  portalPost: (...args: unknown[]) => portalPostMock(...args),
}));

// `useLocation` is used for the post-submit redirect — we stub it so we
// don't depend on a real router history.
const navigateMock = vi.fn();
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useLocation: () => ["/", navigateMock] as const,
  };
});

import ConsentForm from "../ConsentForm";

function renderAt(path: string) {
  const { hook } = memoryLocation({ path, static: true });
  return render(
    <Router hook={hook}>
      <Route path="/vc/consent/:token" component={ConsentForm} />
    </Router>,
  );
}

describe("vc-portal ConsentForm", () => {
  beforeEach(() => {
    portalGetMock.mockResolvedValue({
      appointment: {
        id: 42,
        scheduledAt: new Date(Date.now() + 60_000).toISOString(),
        status: "scheduled",
      },
      doctor: { displayName: "Dr. Test Doctor", specialization: "General" },
      patient: { firstName: "Alex", lastInitial: "P" },
    });
    portalPostMock.mockResolvedValue({ ok: true, consentId: 1 });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    navigateMock.mockReset();
  });

  it("pre-fills the patient name from the join metadata", async () => {
    renderAt("/vc/consent/vc_test_token_consent_1");
    const nameInput = await screen.findByTestId("input-patient-name");
    await waitFor(() => {
      expect((nameInput as HTMLInputElement).value).toBe("Alex P.");
    });
  });

  it("posts only the telemedicine consent when recording is left unticked", async () => {
    const user = userEvent.setup();
    renderAt("/vc/consent/vc_test_token_consent_2");
    await screen.findByTestId("input-patient-name");

    await user.click(screen.getByTestId("checkbox-consent-agree"));
    await user.click(screen.getByTestId("button-submit-consent"));

    await waitFor(() => {
      expect(portalPostMock).toHaveBeenCalledTimes(1);
    });
    const [path, body] = portalPostMock.mock.calls[0]!;
    expect(path).toBe("api/public/vc/consent/vc_test_token_consent_2");
    expect(body).toMatchObject({
      consentType: "telemedicine",
      agreed: true,
      signatureType: "typed",
    });
    expect(body.templateBody).toContain("Signed by: Alex P.");
    expect(navigateMock).toHaveBeenCalledWith("/vc/otp/vc_test_token_consent_2");
  });

  it("posts a SECOND consent row when the recording checkbox is ticked", async () => {
    const user = userEvent.setup();
    renderAt("/vc/consent/vc_test_token_consent_3");
    await screen.findByTestId("input-patient-name");

    await user.click(screen.getByTestId("checkbox-consent-agree"));
    await user.click(screen.getByTestId("checkbox-consent-recording"));
    await user.click(screen.getByTestId("button-submit-consent"));

    await waitFor(() => {
      expect(portalPostMock).toHaveBeenCalledTimes(2);
    });
    const types = portalPostMock.mock.calls.map((c) => (c[1] as { consentType: string }).consentType);
    expect(types).toEqual(["telemedicine", "recording"]);
  });

  it("blocks submission until the patient name is provided", async () => {
    const user = userEvent.setup();
    renderAt("/vc/consent/vc_test_token_consent_4");
    const nameInput = await screen.findByTestId("input-patient-name");

    // Wipe the pre-filled name; consent checkbox alone shouldn't be enough.
    fireEvent.change(nameInput, { target: { value: "" } });
    await user.click(screen.getByTestId("checkbox-consent-agree"));
    await user.click(screen.getByTestId("button-submit-consent"));

    expect(portalPostMock).not.toHaveBeenCalled();
    expect(await screen.findByText(/please enter your full name/i)).toBeInTheDocument();
  });
});
