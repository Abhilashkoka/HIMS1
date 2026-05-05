import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { InstallPrompt } from "../InstallPrompt";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function fireBeforeInstall(
  prompt: () => Promise<void>,
  outcome: "accepted" | "dismissed" = "accepted",
) {
  const event = new Event("beforeinstallprompt") as BeforeInstallPromptEvent;
  event.prompt = prompt;
  Object.defineProperty(event, "userChoice", {
    value: Promise.resolve({ outcome }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
}

describe("<InstallPrompt />", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders nothing until the browser fires beforeinstallprompt", () => {
    render(<InstallPrompt />);
    expect(screen.queryByTestId("button-portal-install")).toBeNull();
  });

  it("shows the install button once the browser offers the prompt", async () => {
    render(<InstallPrompt />);
    fireBeforeInstall(vi.fn().mockResolvedValue(undefined));
    await waitFor(() => {
      expect(screen.getByTestId("button-portal-install")).toBeInTheDocument();
    });
  });

  it("calls the deferred prompt and hides the button after acceptance", async () => {
    const prompt = vi.fn().mockResolvedValue(undefined);
    render(<InstallPrompt />);
    fireBeforeInstall(prompt, "accepted");
    const btn = await screen.findByTestId("button-portal-install");
    fireEvent.click(btn);
    await waitFor(() => {
      expect(prompt).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("button-portal-install")).toBeNull();
    });
  });

  it("hides the button if the page reports it was installed elsewhere", async () => {
    render(<InstallPrompt />);
    fireBeforeInstall(vi.fn().mockResolvedValue(undefined));
    await screen.findByTestId("button-portal-install");
    act(() => {
      window.dispatchEvent(new Event("appinstalled"));
    });
    await waitFor(() => {
      expect(screen.queryByTestId("button-portal-install")).toBeNull();
    });
  });
});
