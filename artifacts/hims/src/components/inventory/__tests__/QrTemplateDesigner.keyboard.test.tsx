import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/authFetch", () => ({
  authFetch: vi.fn(async () => ({ ok: true, json: async () => ({}) })),
}));

vi.mock("react-colorful", () => ({
  HexColorPicker: () => <div data-testid="color-picker" />,
}));

import { TemplateDesigner } from "../QrTemplateDesigner";

const baseTemplate = () => ({
  template_name: "Test",
  product_category: "medicine",
  label_width_mm: 70,
  label_height_mm: 40,
  sticker_count_rule: "per_batch",
  print_format: "A4_sheet",
  labels_per_row: 3,
  labels_per_page: 12,
  gs1_compliant: false,
  qr_data_fields: [],
  label_layout: {
    background_color: "#FFFFFF",
    border: true,
    border_color: "#CCCCCC",
    border_width: 0.5,
    elements: [
      {
        id: "el_qr",
        type: "qr_code",
        x_mm: 10,
        y_mm: 8,
        size_mm: 20,
        error_correction: "M",
        color: "#000000",
        background: "#FFFFFF",
      },
      {
        id: "el_text",
        type: "static_text",
        x_mm: 5,
        y_mm: 5,
        text: "Hello",
        font_size: 7,
        color: "#000000",
        width_mm: 30,
      },
      {
        id: "el_logo",
        type: "logo",
        x_mm: 40,
        y_mm: 15,
        width_mm: 20,
        height_mm: 10,
      },
      {
        id: "el_div",
        type: "divider",
        x_mm: 5,
        y_mm: 30,
        width_mm: 40,
        color: "#CCCCCC",
        line_width: 0.5,
      },
    ],
  },
});

function renderDesigner(overrides: any = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TemplateDesigner
        existingTemplate={{ ...baseTemplate(), ...overrides }}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

const liveRegion = () =>
  screen.getByTestId("sr-qr-template-designer-announcement");

afterEach(cleanup);

describe("QrTemplateDesigner keyboard nudge accessibility", () => {
  it("renders each canvas element as a focusable button with aria-keyshortcuts", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    expect(qrEl).toHaveAttribute("tabindex", "0");
    expect(qrEl).toHaveAttribute("role", "button");
    expect(qrEl.getAttribute("aria-keyshortcuts") || "").toContain("ArrowUp");
    expect(qrEl.getAttribute("aria-keyshortcuts") || "").toContain("Shift+ArrowLeft");
    expect(qrEl.getAttribute("aria-keyshortcuts") || "").toContain("Escape");
    expect(qrEl.getAttribute("aria-label") || "").toMatch(/QR Code at X 10\.0mm, Y 8\.0mm/);
    expect(liveRegion().textContent).toBe("");
  });

  it("focusing an element selects it (aria-pressed=true)", () => {
    renderDesigner();
    fireEvent.focus(screen.getByTestId("qr-canvas-element-el_qr"));
    expect(screen.getByTestId("qr-canvas-element-el_qr")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("qr-canvas-element-el_text")).toHaveAttribute("aria-pressed", "false");
  });

  it("ArrowRight nudges the focused element by 1mm and announces the new X,Y", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/QR Code at X 11\.0mm, Y 8\.0mm/);
  });

  it("ArrowDown nudges the focused element by 1mm in the Y direction", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowDown" });
    expect(liveRegion().textContent).toMatch(/QR Code at X 10\.0mm, Y 9\.0mm/);
  });

  it("Shift+ArrowLeft nudges by 5mm", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowLeft", shiftKey: true });
    expect(liveRegion().textContent).toMatch(/QR Code at X 5\.0mm, Y 8\.0mm/);
  });

  it("Shift+ArrowUp nudges by 5mm in the Y direction", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowUp", shiftKey: true });
    expect(liveRegion().textContent).toMatch(/QR Code at X 10\.0mm, Y 3\.0mm/);
  });

  it("clamps X at the left edge (does not go negative) and skips the announcement when no movement happens", () => {
    renderDesigner({
      label_layout: { ...baseTemplate().label_layout, elements: [{
        id: "el_qr", type: "qr_code", x_mm: 0, y_mm: 0, size_mm: 20,
      }] },
    });
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowLeft" });
    expect(liveRegion().textContent).toBe("");
  });

  it("Escape clears selection (aria-pressed=false) and resets the announcement", () => {
    renderDesigner();
    screen.getByTestId("qr-canvas-element-el_qr").focus();
    fireEvent.keyDown(screen.getByTestId("qr-canvas-element-el_qr"), { key: "ArrowRight" });
    expect(screen.getByTestId("qr-canvas-element-el_qr")).toHaveAttribute("aria-pressed", "true");
    expect(liveRegion().textContent).not.toBe("");
    fireEvent.keyDown(screen.getByTestId("qr-canvas-element-el_qr"), { key: "Escape" });
    expect(screen.getByTestId("qr-canvas-element-el_qr")).toHaveAttribute("aria-pressed", "false");
    expect(liveRegion().textContent).toBe("");
  });

  it("static_text elements are also focusable and nudgeable, announcing their text label", () => {
    renderDesigner();
    const textEl = screen.getByTestId("qr-canvas-element-el_text");
    textEl.focus();
    fireEvent.keyDown(textEl, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/Hello at X 6\.0mm, Y 5\.0mm/);
  });

  it("arrow keys do nothing when nothing is focused (no announcement)", () => {
    renderDesigner();
    expect(liveRegion().textContent).toBe("");
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(liveRegion().textContent).toBe("");
  });
});

describe("QrTemplateDesigner keyboard resize accessibility", () => {
  it("aria-keyshortcuts includes Alt+Arrow shortcuts for resize", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    const shortcuts = qrEl.getAttribute("aria-keyshortcuts") || "";
    expect(shortcuts).toContain("Alt+ArrowRight");
    expect(shortcuts).toContain("Alt+ArrowLeft");
    expect(shortcuts).toContain("Alt+ArrowUp");
    expect(shortcuts).toContain("Alt+ArrowDown");
    expect(shortcuts).toContain("Shift+Alt+ArrowRight");
  });

  it("aria-label mentions resize shortcuts", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    const label = qrEl.getAttribute("aria-label") || "";
    expect(label).toContain("Alt+arrow resize 1mm");
    expect(label).toContain("Shift+Alt+arrow 5mm");
  });

  it("Alt+ArrowRight increases QR code size by 1mm and announces", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowRight", altKey: true });
    expect(liveRegion().textContent).toMatch(/QR Code size 21mm/);
  });

  it("Alt+ArrowLeft decreases QR code size by 1mm", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowLeft", altKey: true });
    expect(liveRegion().textContent).toMatch(/QR Code size 19mm/);
  });

  it("Shift+Alt+ArrowRight increases QR code size by 5mm", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(liveRegion().textContent).toMatch(/QR Code size 25mm/);
  });

  it("QR code size clamps at min (10mm)", () => {
    renderDesigner({
      label_layout: { ...baseTemplate().label_layout, elements: [{
        id: "el_qr", type: "qr_code", x_mm: 10, y_mm: 8, size_mm: 10,
      }] },
    });
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowLeft", altKey: true });
    expect(liveRegion().textContent).toBe("");
  });

  it("Alt+ArrowRight increases static_text width by 1mm and announces", () => {
    renderDesigner();
    const textEl = screen.getByTestId("qr-canvas-element-el_text");
    textEl.focus();
    fireEvent.keyDown(textEl, { key: "ArrowRight", altKey: true });
    expect(liveRegion().textContent).toMatch(/Hello, width 31\.0mm/);
  });

  it("Alt+ArrowRight increases logo width, Alt+ArrowDown increases logo height", () => {
    renderDesigner();
    const logoEl = screen.getByTestId("qr-canvas-element-el_logo");
    logoEl.focus();
    fireEvent.keyDown(logoEl, { key: "ArrowRight", altKey: true });
    expect(liveRegion().textContent).toMatch(/width 21\.0mm/);
    fireEvent.keyDown(logoEl, { key: "ArrowDown", altKey: true });
    expect(liveRegion().textContent).toMatch(/height 11\.0mm/);
  });

  it("Alt+ArrowRight increases divider width, Alt+ArrowDown increases divider thickness", () => {
    renderDesigner();
    const divEl = screen.getByTestId("qr-canvas-element-el_div");
    divEl.focus();
    fireEvent.keyDown(divEl, { key: "ArrowRight", altKey: true });
    expect(liveRegion().textContent).toMatch(/width 41\.0mm/);
    fireEvent.keyDown(divEl, { key: "ArrowDown", altKey: true });
    expect(liveRegion().textContent).toMatch(/thickness 0\.75mm/);
  });

  it("Alt+Arrow does not interfere with plain Arrow nudge", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/QR Code at X 11\.0mm, Y 8\.0mm/);
    fireEvent.keyDown(qrEl, { key: "ArrowRight", altKey: true });
    expect(liveRegion().textContent).toMatch(/QR Code size 21mm/);
  });
});

describe("QrTemplateDesigner keyboard undo (Ctrl+Z)", () => {
  it("aria-keyshortcuts and aria-label advertise Control+Z undo", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    expect(qrEl.getAttribute("aria-keyshortcuts") || "").toContain("Control+Z");
    expect(qrEl.getAttribute("aria-label") || "").toContain("Control+Z to undo");
  });

  it("Ctrl+Z reverts the last nudge and announces the undo", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/QR Code at X 11\.0mm, Y 8\.0mm/);
    fireEvent.keyDown(qrEl, { key: "z", ctrlKey: true });
    expect(liveRegion().textContent).toMatch(/Undo\. QR Code, X 10\.0mm, Y 8\.0mm/);
  });

  it("Meta+Z (mac) also reverts the last nudge", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowDown" });
    expect(liveRegion().textContent).toMatch(/QR Code at X 10\.0mm, Y 9\.0mm/);
    fireEvent.keyDown(qrEl, { key: "z", metaKey: true });
    expect(liveRegion().textContent).toMatch(/Undo\. QR Code, X 10\.0mm, Y 8\.0mm/);
  });

  it("Ctrl+Z reverts the last resize, restoring the prior size", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowRight", altKey: true });
    expect(liveRegion().textContent).toMatch(/QR Code size 21mm/);
    fireEvent.keyDown(qrEl, { key: "z", ctrlKey: true });
    expect(liveRegion().textContent).toMatch(/Undo\. QR Code, X 10\.0mm, Y 8\.0mm, size 20mm/);
  });

  it("multiple Ctrl+Z presses unwind operations in reverse order (at least 10 stored)", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    for (let i = 0; i < 12; i++) {
      fireEvent.keyDown(qrEl, { key: "ArrowRight" });
    }
    expect(liveRegion().textContent).toMatch(/QR Code at X 22\.0mm, Y 8\.0mm/);
    for (let i = 0; i < 11; i++) {
      fireEvent.keyDown(qrEl, { key: "z", ctrlKey: true });
    }
    expect(liveRegion().textContent).toMatch(/Undo\. QR Code, X 11\.0mm, Y 8\.0mm/);
    fireEvent.keyDown(qrEl, { key: "z", ctrlKey: true });
    expect(liveRegion().textContent).toMatch(/Undo\. QR Code, X 10\.0mm, Y 8\.0mm/);
  });

  it("Ctrl+Z with an empty undo stack announces nothing to undo", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "z", ctrlKey: true });
    expect(liveRegion().textContent).toMatch(/Nothing to undo/);
  });

  it("Ctrl+Shift+Z is not treated as undo (reserved for redo)", () => {
    renderDesigner();
    const qrEl = screen.getByTestId("qr-canvas-element-el_qr");
    qrEl.focus();
    fireEvent.keyDown(qrEl, { key: "ArrowRight" });
    expect(liveRegion().textContent).toMatch(/QR Code at X 11\.0mm, Y 8\.0mm/);
    fireEvent.keyDown(qrEl, { key: "z", ctrlKey: true, shiftKey: true });
    expect(liveRegion().textContent).toMatch(/QR Code at X 11\.0mm, Y 8\.0mm/);
  });

  it("divider undo restores width and thickness", () => {
    renderDesigner();
    const divEl = screen.getByTestId("qr-canvas-element-el_div");
    divEl.focus();
    fireEvent.keyDown(divEl, { key: "ArrowDown", altKey: true });
    expect(liveRegion().textContent).toMatch(/thickness 0\.75mm/);
    fireEvent.keyDown(divEl, { key: "z", ctrlKey: true });
    expect(liveRegion().textContent).toMatch(/Undo\..*thickness 0\.5mm/);
  });
});
