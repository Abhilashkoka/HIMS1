import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@testing-library/react";

// Task #1069 — lock down the new Phase 7 Discharge page so the
// payload bug we just fixed (sending the AI-only `aiDischargeSummary`
// field, which the strict zod schema rejects) cannot regress, and
// the 409 paths + locked-after-letter-sent state stay correct.

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

let mockParams: Record<string, string | undefined> = { episodeId: "11" };
const setLocationSpy = vi.fn();
vi.mock("wouter", async () => {
  const actual = await vi.importActual<typeof import("wouter")>("wouter");
  return {
    ...actual,
    useParams: () => mockParams,
    useLocation: () => ["/physio/episodes/11/discharge", setLocationSpy],
    Link: ({ href, children }: { href?: string; children: React.ReactNode }) =>
      <a href={href}>{children}</a>,
  };
});

vi.mock("../components/PhysioSubNav", () => ({
  PhysioSubNav: () => <div data-testid="stub-physio-sub-nav" />,
}));

vi.mock("../components/AiInsightCard", () => ({
  AiInsightCard: ({ content }: { content: React.ReactNode }) => (
    <div data-testid="ai-insight-card">{content}</div>
  ),
}));

const { api } = vi.hoisted(() => ({
  api: {
    getEpisode: vi.fn(),
    getDischarge: vi.fn(),
    getDischargeById: vi.fn(),
    listSessions: vi.fn(),
    listOutcomes: vi.fn(),
    createDischarge: vi.fn(),
    updateDischarge: vi.fn(),
    sendDischargeLetter: vi.fn(),
    getDischargeLetter: vi.fn(),
    emailDischargeLetter: vi.fn(),
    listDischargeLetterSends: vi.fn(),
    ai: vi.fn(),
  },
}));
vi.mock("@/lib/physio-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/physio-api")>(
    "@/lib/physio-api",
  );
  return {
    ...actual,
    physioApi: api,
  };
});

import PhysioDischarge from "../PhysioDischarge";

const EPISODE_ID = 11;

const EPISODE = {
  id: EPISODE_ID,
  diagnosis: "Post-op ACL reconstruction",
  sessionsCompleted: 12,
  totalSessionsPlanned: 14,
};

const BASE_DISCHARGE = {
  id: 55,
  orgId: 1,
  episodeId: EPISODE_ID,
  patientId: 5,
  physioId: null,
  dischargeDate: "2026-04-25",
  dischargeReason: "goals_met" as const,
  totalSessionsAttended: 12,
  finalPainScore: 2,
  finalRomMeasurements: null,
  finalFunctionalScores: null,
  outcomeSummary: "Returned to running.",
  percentageImprovement: null,
  goalsAchieved: ["Walk pain-free"],
  goalsPartial: [],
  goalsNotAchieved: [],
  residualLimitations: null,
  dischargeHepPrescribed: true,
  recommendations: "Continue HEP for 4 weeks.",
  returnIfNeeded: true,
  referralOnDischarge: null,
  aiDischargeSummary: null,
  dischargeLetterSent: false,
  dischargeLetterSentAt: null,
  createdAt: "2026-04-25T10:00:00.000Z",
};

beforeEach(() => {
  toastSpy.mockReset();
  setLocationSpy.mockReset();
  for (const fn of Object.values(api)) fn.mockReset();
  mockParams = { episodeId: String(EPISODE_ID) };

  api.getEpisode.mockResolvedValue(EPISODE);
  api.getDischarge.mockResolvedValue({ discharge: null });
  api.listSessions.mockResolvedValue({ sessions: [] });
  api.listOutcomes.mockResolvedValue({ outcomes: [] });
  api.listDischargeLetterSends.mockResolvedValue({ sends: [] });
});

afterEach(() => {
  cleanup();
});

describe("Task #1069: <PhysioDischarge /> — create flow", () => {
  it("POSTs only allow-listed fields (never the AI-only aiDischargeSummary)", async () => {
    api.createDischarge.mockResolvedValue({ ...BASE_DISCHARGE });

    render(<PhysioDischarge />);

    // Wait for the loading-state fall-through.
    const reasonSel = await screen.findByTestId("select-physio-discharge-reason");
    expect(reasonSel).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("input-physio-discharge-pain"), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByTestId("textarea-physio-discharge-outcome"), {
      target: { value: "Returned to running." },
    });
    fireEvent.change(screen.getByTestId("textarea-physio-discharge-goals-achieved"), {
      target: { value: "Walk pain-free" },
    });
    fireEvent.change(screen.getByTestId("textarea-physio-discharge-recommendations"), {
      target: { value: "Continue HEP for 4 weeks." },
    });
    fireEvent.click(screen.getByTestId("checkbox-physio-discharge-hep"));

    fireEvent.click(screen.getByTestId("button-physio-discharge-save"));

    await waitFor(() => expect(api.createDischarge).toHaveBeenCalledTimes(1));
    const body = api.createDischarge.mock.calls[0][0] as Record<string, unknown>;

    // The bug: the page used to forward the AI-drafted summary in
    // `aiDischargeSummary`, but the strict zod schema rejects it.
    expect(body).not.toHaveProperty("aiDischargeSummary");

    // It also must not forward server-computed status fields.
    expect(body).not.toHaveProperty("dischargeLetterSent");
    expect(body).not.toHaveProperty("dischargeLetterSentAt");
    expect(body).not.toHaveProperty("totalSessionsAttended");
    expect(body).not.toHaveProperty("dischargeDate");

    expect(body.episodeId).toBe(EPISODE_ID);
    expect(body.dischargeReason).toBe("goals_met");
    expect(body.finalPainScore).toBe(2);
    expect(body.outcomeSummary).toBe("Returned to running.");
    expect(body.goalsAchieved).toEqual(["Walk pain-free"]);
    expect(body.recommendations).toBe("Continue HEP for 4 weeks.");
    expect(body.dischargeHepPrescribed).toBe(true);
    expect(body.returnIfNeeded).toBe(true);
  });
});

describe("Task #1069: <PhysioDischarge /> — update flow", () => {
  beforeEach(() => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });
  });

  it("PUTs only allow-listed fields (never aiDischargeSummary or letter-status)", async () => {
    api.updateDischarge.mockResolvedValue({
      ...BASE_DISCHARGE,
      finalPainScore: 1,
    });

    render(<PhysioDischarge />);
    // Hydrated form: outcome summary should be populated.
    await waitFor(() =>
      expect(screen.getByTestId("textarea-physio-discharge-outcome"))
        .toHaveValue("Returned to running."),
    );

    fireEvent.change(screen.getByTestId("input-physio-discharge-pain"), {
      target: { value: "1" },
    });

    fireEvent.click(screen.getByTestId("button-physio-discharge-save"));

    await waitFor(() => expect(api.updateDischarge).toHaveBeenCalledTimes(1));
    const [id, body] = api.updateDischarge.mock.calls[0] as [number, Record<string, unknown>];
    expect(id).toBe(BASE_DISCHARGE.id);
    expect(body).not.toHaveProperty("aiDischargeSummary");
    expect(body).not.toHaveProperty("dischargeLetterSent");
    expect(body).not.toHaveProperty("episodeId");
    expect(body.finalPainScore).toBe(1);
    expect(body.dischargeReason).toBe("goals_met");
    expect(api.createDischarge).not.toHaveBeenCalled();
  });
});

describe("Task #1069: <PhysioDischarge /> — 409 conflict handling", () => {
  it("DISCHARGE_EXISTS reloads the existing discharge and surfaces a toast", async () => {
    // First load: no discharge yet.
    api.getDischarge.mockResolvedValueOnce({ discharge: null });
    // POST fails with the 409 the server raises on the unique index.
    api.createDischarge.mockRejectedValue(
      Object.assign(new Error("DISCHARGE_EXISTS: already discharged"), {
        status: 409,
        body: { code: "DISCHARGE_EXISTS" },
      }),
    );
    // Reload-after-conflict: the row that already exists.
    api.getDischarge.mockResolvedValueOnce({ discharge: BASE_DISCHARGE });

    render(<PhysioDischarge />);
    await screen.findByTestId("select-physio-discharge-reason");

    fireEvent.click(screen.getByTestId("button-physio-discharge-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Already discharged",
          variant: "destructive",
        }),
      );
    });
    // Got reloaded — the second getDischarge call after the POST failure.
    expect(api.getDischarge).toHaveBeenCalledTimes(2);
    // Existing row hydrated into the form.
    await waitFor(() =>
      expect(screen.getByTestId("textarea-physio-discharge-outcome"))
        .toHaveValue("Returned to running."),
    );
  });

  it("DISCHARGE_LOCKED warns the user without a second reload attempt", async () => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });
    api.updateDischarge.mockRejectedValue(
      Object.assign(new Error("DISCHARGE_LOCKED: letter sent"), {
        status: 409,
        body: { code: "DISCHARGE_LOCKED" },
      }),
    );

    render(<PhysioDischarge />);
    await waitFor(() =>
      expect(screen.getByTestId("textarea-physio-discharge-outcome"))
        .toHaveValue("Returned to running."),
    );

    fireEvent.click(screen.getByTestId("button-physio-discharge-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Locked",
          variant: "destructive",
        }),
      );
    });
    // Initial load only; we do not refetch on a LOCKED conflict.
    expect(api.getDischarge).toHaveBeenCalledTimes(1);
  });
});

describe("Task #1084: <PhysioDischarge /> — INVALID_BODY surfacing", () => {
  it("toast description names the offending field when the server returns INVALID_BODY", async () => {
    api.getDischarge.mockResolvedValue({ discharge: null });
    api.createDischarge.mockRejectedValue(
      Object.assign(new Error("INVALID_BODY: 400 Bad Request"), {
        status: 400,
        body: {
          code: "INVALID_BODY",
          details: {
            _errors: [],
            aiDischargeSummary: { _errors: ["Unrecognized key"] },
          },
        },
      }),
    );

    render(<PhysioDischarge />);
    await screen.findByTestId("select-physio-discharge-reason");

    fireEvent.click(screen.getByTestId("button-physio-discharge-save"));

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Save failed",
          variant: "destructive",
          description: expect.stringContaining("aiDischargeSummary"),
        }),
      );
    });
  });
});

describe("Task #1069: <PhysioDischarge /> — locked-after-letter-sent state", () => {
  it("hides save / send / AI buttons, shows the lock badge, and disables editing", async () => {
    api.getDischarge.mockResolvedValue({
      discharge: {
        ...BASE_DISCHARGE,
        dischargeLetterSent: true,
        dischargeLetterSentAt: "2026-04-25T11:00:00.000Z",
      },
    });

    render(<PhysioDischarge />);

    expect(await screen.findByTestId("badge-physio-discharge-locked"))
      .toBeInTheDocument();

    expect(screen.queryByTestId("button-physio-discharge-save")).toBeNull();
    expect(screen.queryByTestId("button-physio-discharge-send-letter")).toBeNull();
    expect(screen.queryByTestId("button-physio-discharge-ai")).toBeNull();

    // Inputs are read-only / disabled in the locked state.
    expect(screen.getByTestId("input-physio-discharge-pain")).toHaveAttribute("readonly");
    expect(screen.getByTestId("textarea-physio-discharge-outcome")).toHaveAttribute("readonly");
    expect(screen.getByTestId("checkbox-physio-discharge-hep")).toBeDisabled();
  });
});

describe("Task #1090: <PhysioDischarge /> — Print/Email letter button gating", () => {
  it("does not render Print/Email buttons before a discharge row exists", async () => {
    api.getDischarge.mockResolvedValue({ discharge: null });

    render(<PhysioDischarge />);
    // Wait for the page to settle past its loading state.
    await screen.findByTestId("select-physio-discharge-reason");

    // No discharge yet → the buttons are not even rendered (the JSX
    // wraps each in `{discharge && …}`), so the "saved + signed" gate
    // can't be bypassed by clicking them.
    expect(screen.queryByTestId("button-physio-discharge-print")).toBeNull();
    expect(screen.queryByTestId("button-physio-discharge-email")).toBeNull();
  });

  it("renders Print/Email disabled and tooltipped until the assessment is signed", async () => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });

    render(<PhysioDischarge />);

    const printBtn = await screen.findByTestId("button-physio-discharge-print");
    const emailBtn = await screen.findByTestId("button-physio-discharge-email");
    const signBox = await screen.findByTestId("checkbox-physio-discharge-sign");

    // Discharge is saved and complete (BASE_DISCHARGE has reason +
    // outcome summary) but the physio has not ticked the sign-off
    // checkbox yet, so both action buttons must be disabled and the
    // tooltip must explain why.
    expect(signBox).not.toBeChecked();
    expect(printBtn).toBeDisabled();
    expect(emailBtn).toBeDisabled();
    expect(printBtn).toHaveAttribute(
      "title",
      "Sign the assessment to enable printing/emailing",
    );
    expect(emailBtn).toHaveAttribute(
      "title",
      "Sign the assessment to enable printing/emailing",
    );
  });

  it("enables Print/Email once the sign-off checkbox is ticked", async () => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });

    render(<PhysioDischarge />);

    const signBox = await screen.findByTestId("checkbox-physio-discharge-sign");
    fireEvent.click(signBox);

    await waitFor(() => expect(signBox).toBeChecked());

    const printBtn = screen.getByTestId("button-physio-discharge-print");
    const emailBtn = screen.getByTestId("button-physio-discharge-email");

    expect(printBtn).not.toBeDisabled();
    expect(emailBtn).not.toBeDisabled();
    // Tooltip explanation goes away once the gate is open.
    expect(printBtn).not.toHaveAttribute(
      "title",
      "Sign the assessment to enable printing/emailing",
    );
    expect(emailBtn).not.toHaveAttribute(
      "title",
      "Sign the assessment to enable printing/emailing",
    );
  });

  it("enables Print/Email in the locked-after-letter-sent state without re-signing", async () => {
    api.getDischarge.mockResolvedValue({
      discharge: {
        ...BASE_DISCHARGE,
        dischargeLetterSent: true,
        dischargeLetterSentAt: "2026-04-25T11:00:00.000Z",
      },
    });

    render(<PhysioDischarge />);

    // The sign-off checkbox is hidden once the letter is sent (the
    // row is immutable), so the buttons must rely on the `isLocked`
    // branch of the gate. Both should still be clickable so physios
    // can re-print or re-email an issued letter.
    expect(await screen.findByTestId("badge-physio-discharge-locked"))
      .toBeInTheDocument();
    expect(screen.queryByTestId("checkbox-physio-discharge-sign")).toBeNull();

    const printBtn = screen.getByTestId("button-physio-discharge-print");
    const emailBtn = screen.getByTestId("button-physio-discharge-email");
    expect(printBtn).not.toBeDisabled();
    expect(emailBtn).not.toBeDisabled();
  });
});

describe("Task #1111: <PhysioDischarge /> — Sign & send letter button gating", () => {
  it("disables Sign & send with its own tooltip until the sign-off checkbox is ticked", async () => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });

    render(<PhysioDischarge />);

    const sendBtn = await screen.findByTestId("button-physio-discharge-send-letter");
    const signBox = await screen.findByTestId("checkbox-physio-discharge-sign");

    // Discharge is saved but the physio has not ticked the sign-off
    // checkbox yet → the send button must be disabled and explain why
    // via its own tooltip (distinct from Print/Email's wording).
    expect(signBox).not.toBeChecked();
    expect(sendBtn).toBeDisabled();
    expect(sendBtn).toHaveAttribute(
      "title",
      "Sign the assessment to enable sending",
    );
  });

  it("enables Sign & send and drops the tooltip once the sign-off checkbox is ticked", async () => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });

    render(<PhysioDischarge />);

    const signBox = await screen.findByTestId("checkbox-physio-discharge-sign");
    fireEvent.click(signBox);

    await waitFor(() => expect(signBox).toBeChecked());

    const sendBtn = screen.getByTestId("button-physio-discharge-send-letter");
    expect(sendBtn).not.toBeDisabled();
    // Tooltip explanation goes away once the gate is open.
    expect(sendBtn).not.toHaveAttribute(
      "title",
      "Sign the assessment to enable sending",
    );
  });

  it("hides Sign & send entirely in the locked-after-letter-sent state", async () => {
    api.getDischarge.mockResolvedValue({
      discharge: {
        ...BASE_DISCHARGE,
        dischargeLetterSent: true,
        dischargeLetterSentAt: "2026-04-25T11:00:00.000Z",
      },
    });

    render(<PhysioDischarge />);

    // The row is immutable once the letter is sent: the button uses a
    // `discharge && !isLocked` guard, so it must not render at all.
    expect(await screen.findByTestId("badge-physio-discharge-locked"))
      .toBeInTheDocument();
    expect(screen.queryByTestId("button-physio-discharge-send-letter")).toBeNull();
  });
});

describe("Task #1069: <PhysioDischarge /> — AI summary button", () => {
  it("calls generateDischargeSummary and applies the draft into outcome summary", async () => {
    api.ai.mockResolvedValue({
      data: { summary_text: "AI-drafted discharge narrative." },
      modelUsed: "test-model",
      source: "live",
      latencyMs: 21,
    });

    render(<PhysioDischarge />);
    await screen.findByTestId("select-physio-discharge-reason");

    fireEvent.click(screen.getByTestId("button-physio-discharge-ai"));

    await waitFor(() => {
      expect(api.ai).toHaveBeenCalledWith(
        "generateDischargeSummary",
        expect.objectContaining({
          episode_id: EPISODE_ID,
          diagnosis: "Post-op ACL reconstruction",
        }),
      );
    });

    const apply = await screen.findByTestId("button-physio-discharge-apply-ai");
    fireEvent.click(apply);

    await waitFor(() => {
      expect(screen.getByTestId("textarea-physio-discharge-outcome"))
        .toHaveValue("AI-drafted discharge narrative.");
    });
  });
});

describe("Task #1895: <PhysioDischarge /> — email history strip", () => {
  it("renders an 'Emailed to …' line per send from listDischargeLetterSends", async () => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });
    api.listDischargeLetterSends.mockResolvedValue({
      sends: [
        {
          id: 901,
          orgId: 1,
          branchId: null,
          dischargeId: BASE_DISCHARGE.id,
          episodeId: EPISODE_ID,
          sentBy: 7,
          sentByName: "Dr. Sender",
          recipients: [
            { role: "patient", name: "Pat Test", email: "pat@test.local" },
            { role: "referring_doctor", name: "Dr. Refer Ringer", email: "ref@test.local" },
          ],
          recipientEmails: ["pat@test.local", "ref@test.local"],
          success: true,
          errorMessage: null,
          attachmentFilename: "discharge-letter-pat.pdf",
          sentAt: "2026-05-05T09:00:00.000Z",
          createdAt: "2026-05-05T09:00:00.000Z",
        },
      ],
    });

    render(<PhysioDischarge />);

    const strip = await screen.findByTestId("physio-discharge-send-history");
    expect(strip).toBeInTheDocument();

    const line = await screen.findByTestId("physio-discharge-send-901");
    // The strip composes "Emailed to <recipient> on <date>" per
    // recipient role, plus who sent it.
    expect(line).toHaveTextContent(/Emailed/);
    expect(line).toHaveTextContent(/patient \(Pat Test\)/);
    expect(line).toHaveTextContent(/Dr\. Refer Ringer/);
    expect(line).toHaveTextContent(/5 May 2026/);
    expect(line).toHaveTextContent(/by Dr\. Sender/);
  });

  it("renders a failed send as a 'Failed to email …' line with the error", async () => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });
    api.listDischargeLetterSends.mockResolvedValue({
      sends: [
        {
          id: 902,
          orgId: 1,
          branchId: null,
          dischargeId: BASE_DISCHARGE.id,
          episodeId: EPISODE_ID,
          sentBy: 7,
          sentByName: "Dr. Sender",
          recipients: [
            { role: "patient", name: "Pat Test", email: "pat@test.local" },
          ],
          recipientEmails: ["pat@test.local"],
          success: false,
          errorMessage: "SMTP connection refused",
          attachmentFilename: null,
          sentAt: "2026-05-06T09:00:00.000Z",
          createdAt: "2026-05-06T09:00:00.000Z",
        },
      ],
    });

    render(<PhysioDischarge />);

    const line = await screen.findByTestId("physio-discharge-send-902");
    expect(line).toHaveTextContent(/Failed to email/);
    expect(line).toHaveTextContent(/SMTP connection refused/);
  });

  it("renders nothing when there is no send history", async () => {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });
    api.listDischargeLetterSends.mockResolvedValue({ sends: [] });

    render(<PhysioDischarge />);

    // Wait for the page to settle, then assert the strip is absent.
    await screen.findByTestId("textarea-physio-discharge-outcome");
    expect(screen.queryByTestId("physio-discharge-send-history")).toBeNull();
  });
});

describe("Task #1894: <PhysioDischarge /> — warn before re-emailing", () => {
  const LETTER = {
    html: "<p>letter</p>",
    text: "letter",
    subject: "Discharge letter",
    recipients: {
      patient: { name: "Jane Smith", email: "jane@example.com" },
      referringDoctor: { name: "Dr Patel", email: "patel@example.com" },
    },
  };

  function priorSend(over: Record<string, unknown>) {
    return {
      id: 1,
      orgId: 1,
      branchId: null,
      dischargeId: BASE_DISCHARGE.id,
      episodeId: EPISODE_ID,
      sentBy: 9,
      sentByName: "Phys Io",
      recipients: [],
      recipientEmails: [],
      success: true,
      errorMessage: null,
      attachmentFilename: null,
      sentAt: "2026-05-05T09:00:00.000Z",
      createdAt: "2026-05-05T09:00:00.000Z",
      ...over,
    };
  }

  async function openDialogSigned() {
    api.getDischarge.mockResolvedValue({ discharge: BASE_DISCHARGE });
    api.getDischargeLetter.mockResolvedValue(LETTER);
    render(<PhysioDischarge />);
    const signBox = await screen.findByTestId("checkbox-physio-discharge-sign");
    fireEvent.click(signBox);
    await waitFor(() => expect(signBox).toBeChecked());
    fireEvent.click(screen.getByTestId("button-physio-discharge-email"));
    await screen.findByTestId("dialog-physio-discharge-email");
  }

  it("shows an inline 'already emailed' warning for a previously emailed recipient", async () => {
    api.listDischargeLetterSends.mockResolvedValue({
      sends: [
        priorSend({
          recipients: [{ role: "patient", name: "Jane Smith", email: "jane@example.com" }],
        }),
      ],
    });

    await openDialogSigned();

    expect(
      screen.getByTestId("warning-physio-discharge-email-patient-resend"),
    ).toHaveTextContent("Already emailed on 5 May 2026");
    // The referring clinician was never emailed → no warning for them.
    expect(
      screen.queryByTestId("warning-physio-discharge-email-doctor-resend"),
    ).toBeNull();
  });

  it("requires a second click to confirm before re-sending to an emailed recipient", async () => {
    api.listDischargeLetterSends.mockResolvedValue({
      sends: [
        priorSend({
          recipients: [{ role: "patient", name: "Jane Smith", email: "jane@example.com" }],
        }),
      ],
    });
    api.emailDischargeLetter.mockResolvedValue({
      sent: true,
      recipients: ["jane@example.com"],
      missing: [],
    });

    await openDialogSigned();

    const sendBtn = screen.getByTestId("button-physio-discharge-email-send");
    // First click: armed, not sent.
    fireEvent.click(sendBtn);
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Already emailed", variant: "destructive" }),
      ),
    );
    expect(api.emailDischargeLetter).not.toHaveBeenCalled();
    expect(sendBtn).toHaveTextContent("Confirm re-send");

    // Second click: actually sends.
    fireEvent.click(sendBtn);
    await waitFor(() => expect(api.emailDischargeLetter).toHaveBeenCalledTimes(1));
  });

  it("sends immediately (no confirm) when no ticked recipient was emailed before", async () => {
    // History exists but only for the referring clinician; the patient
    // checkbox stays the only thing that could trigger a confirm.
    api.listDischargeLetterSends.mockResolvedValue({
      sends: [
        priorSend({
          recipients: [{ role: "referring_doctor", name: "Dr Patel", email: "patel@example.com" }],
        }),
      ],
    });
    api.emailDischargeLetter.mockResolvedValue({
      sent: true,
      recipients: ["jane@example.com"],
      missing: [],
    });

    await openDialogSigned();

    // Untick the referring clinician so only the never-emailed patient remains.
    fireEvent.click(screen.getByTestId("checkbox-physio-discharge-email-doctor"));

    fireEvent.click(screen.getByTestId("button-physio-discharge-email-send"));
    await waitFor(() => expect(api.emailDischargeLetter).toHaveBeenCalledTimes(1));
    expect(toastSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Already emailed" }),
    );
  });

  it("ignores failed prior sends — a failed attempt does not require confirmation", async () => {
    api.listDischargeLetterSends.mockResolvedValue({
      sends: [
        priorSend({
          success: false,
          errorMessage: "SMTP down",
          recipients: [{ role: "patient", name: "Jane Smith", email: "jane@example.com" }],
        }),
      ],
    });
    api.emailDischargeLetter.mockResolvedValue({
      sent: true,
      recipients: ["jane@example.com"],
      missing: [],
    });

    await openDialogSigned();

    expect(
      screen.queryByTestId("warning-physio-discharge-email-patient-resend"),
    ).toBeNull();
    fireEvent.click(screen.getByTestId("button-physio-discharge-email-send"));
    await waitFor(() => expect(api.emailDischargeLetter).toHaveBeenCalledTimes(1));
  });
});
