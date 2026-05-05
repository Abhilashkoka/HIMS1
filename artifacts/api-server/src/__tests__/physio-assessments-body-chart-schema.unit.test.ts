/**
 * Unit tests for the bodyChartData (PainMarker[]) schema used by
 * the physio initial-assessment create / update routes (Task #1203).
 *
 * Task #1189 added an explicit `side` label to each pain marker on
 * the body chart, but the assessment save/load path was treating
 * `bodyChartData` as opaque (`z.unknown()` on the wire). The field
 * round-tripped only because nothing actively stripped unknown keys.
 *
 * This file pins down the explicit shape contract so:
 *   - the new `side` field is accepted, validated, and round-trips,
 *   - legacy payloads written before #1189 (no `side`) still parse
 *     and reach the client, where `BodyChartCanvas.ensureSide`
 *     backfills the value from the marker coordinate,
 *   - forward-compatible extra keys aren't stripped by the schema.
 */
import { describe, it, expect } from "vitest";
import { painMarkerSchema, bodyChartDataSchema } from "../routes/physio/assessments";

describe("Task #1203: PainMarker bodyChartData schema", () => {
  it("accepts a marker carrying an explicit side and round-trips it", () => {
    const input = {
      id: "front-1700000000000-abcd",
      x: 180,
      y: 90,
      view: "front" as const,
      painType: "sharp" as const,
      side: "left" as const,
    };

    const parsed = painMarkerSchema.parse(input);
    expect(parsed.side).toBe("left");
    // Round-trip: every documented field comes back unchanged.
    expect(parsed).toMatchObject(input);
  });

  it("accepts every documented body side (left / right / midline)", () => {
    for (const side of ["left", "right", "midline"] as const) {
      const r = painMarkerSchema.safeParse({
        id: "m", x: 1, y: 2, view: "back", painType: "dull", side,
      });
      expect(r.success).toBe(true);
      if (r.success) expect(r.data.side).toBe(side);
    }
  });

  it("rejects an explicitly out-of-range side value (typo guard)", () => {
    const r = painMarkerSchema.safeParse({
      id: "m", x: 1, y: 2, view: "front", painType: "sharp",
      side: "center", // not in the documented enum
    });
    expect(r.success).toBe(false);
  });

  it("accepts a legacy marker that omits the side field entirely", () => {
    // Pre-#1189 saved markers didn't have a side at all. The server
    // must still accept them so re-saving an old assessment doesn't
    // 400; the client (`BodyChartCanvas.ensureSide`) backfills the
    // missing label from the stored coordinate.
    const legacy = {
      id: "legacy-front-1",
      x: 180,
      y: 90,
      view: "front" as const,
      painType: "aching" as const,
    };

    const parsed = painMarkerSchema.parse(legacy);
    expect(parsed.side).toBeUndefined();
    expect(parsed).toMatchObject(legacy);
  });

  it("preserves forward-compatible extra keys instead of stripping them", () => {
    // A future client may attach extra annotation metadata. The
    // current server shouldn't silently drop it on a write through.
    const futureMarker = {
      id: "m", x: 1, y: 2, view: "back" as const, painType: "burning" as const,
      side: "right" as const,
      noteId: 42,           // unknown to today's schema
      severity: "moderate", // unknown to today's schema
    };

    const parsed = painMarkerSchema.parse(futureMarker) as Record<string, unknown>;
    expect(parsed["noteId"]).toBe(42);
    expect(parsed["severity"]).toBe("moderate");
  });

  describe("bodyChartDataSchema (the array shape used on the wire)", () => {
    it("accepts an empty array (a cleared body chart)", () => {
      expect(bodyChartDataSchema.parse([])).toEqual([]);
    });

    it("accepts a mixed array of new (with side) and legacy (no side) markers", () => {
      // Mirrors a realistic payload mid-migration — the new chip
      // row writes side on every new placement while older rows in
      // the same JSONB blob may still be missing it.
      const mixed = [
        { id: "new", x: 60, y: 60, view: "front", painType: "sharp", side: "right" },
        { id: "legacy", x: 180, y: 90, view: "front", painType: "aching" },
      ];

      const r = bodyChartDataSchema.safeParse(mixed);
      expect(r.success).toBe(true);
      if (r.success) {
        expect(r.data).toHaveLength(2);
        expect(r.data[0].side).toBe("right");
        expect(r.data[1].side).toBeUndefined();
      }
    });

    it("rejects a marker with a missing required field (id / view / painType)", () => {
      const r = bodyChartDataSchema.safeParse([
        { x: 1, y: 2, view: "front", painType: "sharp" }, // no id
      ]);
      expect(r.success).toBe(false);
    });
  });
});
