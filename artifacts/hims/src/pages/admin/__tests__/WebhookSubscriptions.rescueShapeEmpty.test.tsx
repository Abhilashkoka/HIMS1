import { describe, expect, it } from "vitest"
import { render, screen, cleanup } from "@testing-library/react"
import { afterEach } from "vitest"

import {
  buildRescueShapeChips,
  RescueShapeChipsOrEmpty,
  RESCUE_SHAPE_EMPTY_COPY,
} from "../WebhookSubscriptions"

// Task #597 — buildRescueShapeChips falls back to an empty array
// when every flag in the captured shape is at its default. In
// practice the rescue banner never fires for an all-default shape,
// but the panel has a defensive empty-state branch for the case
// where the server recorded a filter key the chip helper has not
// been taught yet (e.g. a newly-added or legacy filter). This test
// pins both halves of that contract:
//   1. the helper returns no chips for all-default / unknown-key
//      shapes on each surface, and
//   2. RescueShapeChipsOrEmpty (the component the page actually
//      renders inside each combo row) shows the new actionable
//      support hint via the existing
//      `text-filter-rescue-shape-empty-${idx}` testid — not the old
//      bare "No filter pieces recorded" line.
//
// Extracting RescueShapeChipsOrEmpty out of the 21k-line page lets us
// exercise the exact production branch without mounting the full
// WebhookSubscriptions tree.

afterEach(() => {
  cleanup()
})

describe("buildRescueShapeChips — all-default empty shapes", () => {
  it("returns no chips for a deliveries shape whose levers are all defaults", () => {
    expect(
      buildRescueShapeChips("deliveries", {
        status: "all",
        event: false,
        url: false,
        branch: "any",
      }),
    ).toEqual([])
  })

  it("returns no chips for a subscriptions shape whose levers are all defaults", () => {
    expect(
      buildRescueShapeChips("subscriptions", {
        url: false,
        minMb: false,
        minRows: false,
      }),
    ).toEqual([])
  })

  it("returns no chips when the server recorded an unrecognised filter key", () => {
    // Simulates the regression this task guards against: a future or
    // legacy filter key that recordFilterRescueEvent persisted but
    // buildRescueShapeChips has not been taught to label yet. The
    // helper must not invent a chip from an unknown key. The shape
    // type is `Record<string, unknown>`, so passing an unknown key
    // is structurally valid — exactly what would arrive from the
    // server in the regression scenario.
    expect(
      buildRescueShapeChips("deliveries", {
        someFutureFilter: "weird-value",
      }),
    ).toEqual([])
  })
})

describe("<RescueShapeChipsOrEmpty> empty-state branch", () => {
  it("renders chips when the shape has at least one recognised lever", () => {
    render(
      <RescueShapeChipsOrEmpty
        idx={0}
        surface="deliveries"
        shape={{ status: "failed", event: false, url: false, branch: "any" }}
      />,
    )
    expect(screen.getByTestId("chips-filter-rescue-shape-0")).toBeTruthy()
    expect(
      screen.queryByTestId("text-filter-rescue-shape-empty-0"),
    ).toBeNull()
  })

  it("renders the actionable support hint when an all-default deliveries shape produces no chips", () => {
    render(
      <RescueShapeChipsOrEmpty
        idx={2}
        surface="deliveries"
        shape={{ status: "all", event: false, url: false, branch: "any" }}
      />,
    )
    const empty = screen.getByTestId("text-filter-rescue-shape-empty-2")
    expect(empty).toHaveTextContent(RESCUE_SHAPE_EMPTY_COPY)
    expect(empty.textContent ?? "").toContain("please report to support")
    // Regression guard: the old fallback string must not come back.
    expect(empty.textContent ?? "").not.toBe("No filter pieces recorded")
    expect(
      screen.queryByTestId("chips-filter-rescue-shape-2"),
    ).toBeNull()
  })

  it("renders the actionable support hint when an unrecognised filter key produces no chips", () => {
    render(
      <RescueShapeChipsOrEmpty
        idx={1}
        surface="subscriptions"
        shape={{ someFutureFilter: "weird-value" }}
      />,
    )
    const empty = screen.getByTestId("text-filter-rescue-shape-empty-1")
    expect(empty).toHaveTextContent(RESCUE_SHAPE_EMPTY_COPY)
  })
})
