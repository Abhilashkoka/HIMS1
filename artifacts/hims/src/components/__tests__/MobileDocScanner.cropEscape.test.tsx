import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { MobileDocScanner } from "../MobileDocScanner";

function mockCanvasAndMedia() {
  const fakeStream = {
    getTracks: () => [{ stop: vi.fn() }],
  } as unknown as MediaStream;

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn().mockResolvedValue(fakeStream) },
  });

  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
  } as unknown as CanvasRenderingContext2D);

  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(
    "data:image/jpeg;base64,abc",
  );

  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 300,
    bottom: 300,
    width: 300,
    height: 300,
    toJSON: () => ({}),
  } as DOMRect);
}

async function openAndCapture() {
  fireEvent.click(screen.getByRole("button", { name: /scan document/i }));

  const captureBtn = await screen.findByRole("button", { name: /capture/i });
  fireEvent.click(captureBtn);

  await screen.findByAltText("Captured document");
}

describe("<MobileDocScanner /> Escape handling", () => {
  beforeEach(() => {
    mockCanvasAndMedia();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("cancels the crop without closing the dialog when Escape is pressed in crop mode", async () => {
    render(<MobileDocScanner onCapture={vi.fn()} buttonLabel="Scan Document" />);

    await openAndCapture();

    fireEvent.click(screen.getByRole("button", { name: /^crop$/i }));

    await waitFor(() => {
      expect(screen.getByTestId("crop-handle-move")).toBeInTheDocument();
    });
    expect(
      screen.getByRole("button", { name: /apply crop/i }),
    ).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });

    await waitFor(() => {
      expect(screen.queryByTestId("crop-handle-move")).toBeNull();
    });
    expect(screen.queryByRole("button", { name: /apply crop/i })).toBeNull();

    expect(screen.getByAltText("Captured document")).toBeInTheDocument();
    expect(screen.getByText("Document Scanner")).toBeInTheDocument();
    expect(
      screen.getByTestId("sr-doc-scanner-crop-announcement"),
    ).toHaveTextContent("Crop cancelled.");
  });

  it("closes the dialog when Escape is pressed and not in crop mode", async () => {
    render(<MobileDocScanner onCapture={vi.fn()} buttonLabel="Scan Document" />);

    fireEvent.click(screen.getByRole("button", { name: /scan document/i }));

    await screen.findByText("Document Scanner");

    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });

    await waitFor(() => {
      expect(screen.queryByText("Document Scanner")).toBeNull();
    });
  });
});
