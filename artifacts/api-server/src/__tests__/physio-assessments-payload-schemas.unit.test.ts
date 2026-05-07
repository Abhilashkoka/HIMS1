/**
 * Unit tests for the remaining heavy-payload schemas on the physio
 * initial-assessment create / update routes (Task #1214).
 *
 * Task #1203 covered `bodyChartData` (PainMarker[]). This file
 * pins down the rest of the JSONB payload fields that were still
 * typed as `z.unknown()` on the wire even though each one already
 * had a concrete client-side TypeScript shape:
 *
 *   - romMeasurements        → RomMeasurementTable.RomEntry[]
 *   - strengthTesting        → StrengthTestGrid.StrengthEntry[]
 *   - specialTests           → SpecialTestsPanel.SpecialTestEntry[]
 *   - functionalScores       → OutcomeScoreForm.OutcomeScoreEntry[]
 *   - redFlags / yellowFlags → string[] (RED_FLAGS / YELLOW_FLAGS)
 *   - neurologicalFindings   → object (no concrete UI shape yet)
 *
 * For each schema we assert two things:
 *   1. Happy path — the canonical client payload validates and the
 *      identifying / value fields round-trip.
 *   2. Legacy / forward-compat — older saved assessments missing
 *      newer keys still parse, and unknown extra keys aren't
 *      stripped (same `.passthrough()` contract as painMarkerSchema
 *      from Task #1203).
 */
import { describe, it, expect } from "vitest";
import {
  flagsSchema,
  romMeasurementsSchema,
  romEntrySchema,
  strengthTestingSchema,
  strengthEntrySchema,
  specialTestsSchema,
  specialTestEntrySchema,
  functionalScoresSchema,
  functionalScoreEntrySchema,
  neurologicalFindingsSchema,
} from "../routes/physio/assessments";

describe("Task #1214: redFlags / yellowFlags schema", () => {
  it("accepts the canonical string[] payload from RED_FLAGS / YELLOW_FLAGS", () => {
    const flags = ["Cauda equina syndrome signs", "Saddle anaesthesia"];
    const parsed = flagsSchema.parse(flags);
    expect(parsed).toEqual(flags);
  });

  it("accepts an empty array (no flags currently selected)", () => {
    expect(flagsSchema.parse([])).toEqual([]);
  });

  it("rejects a non-array payload (typo guard)", () => {
    expect(flagsSchema.safeParse({ flags: ["a"] }).success).toBe(false);
    expect(flagsSchema.safeParse("not-an-array").success).toBe(false);
  });
});

describe("Task #1214: romMeasurements schema", () => {
  it("accepts a fully-populated RomEntry array and round-trips it", () => {
    const entries = [
      {
        joint: "Cervical",
        plane: "Flexion",
        activeRom: 40,
        passiveRom: 45,
        endFeel: "firm",
        painOnMovement: true,
      },
      {
        joint: "Shoulder",
        plane: "Abduction",
        activeRom: null,
        passiveRom: null,
        endFeel: "none",
        painOnMovement: false,
      },
    ];
    const parsed = romMeasurementsSchema.parse(entries);
    expect(parsed).toEqual(entries);
  });

  it("accepts a legacy entry that only has joint + plane (missing newer keys)", () => {
    // A pre-#1214 row may have been saved before endFeel /
    // painOnMovement became part of the canonical shape; re-saving
    // such an assessment must not 400.
    const legacy = { joint: "Knee", plane: "Flexion" };
    const parsed = romEntrySchema.parse(legacy);
    expect(parsed).toMatchObject(legacy);
  });

  it("preserves forward-compatible extra keys instead of stripping them", () => {
    const future = {
      joint: "Hip",
      plane: "Flexion",
      activeRom: 100,
      goniometerSerial: "GO-9001", // unknown to today's schema
    };
    const parsed = romEntrySchema.parse(future) as Record<string, unknown>;
    expect(parsed["goniometerSerial"]).toBe("GO-9001");
  });

  it("rejects a row missing the identifying joint field", () => {
    expect(
      romMeasurementsSchema.safeParse([{ plane: "Flexion", activeRom: 50 }]).success,
    ).toBe(false);
  });
});

describe("Task #1214: strengthTesting schema", () => {
  it("accepts a fully-populated StrengthEntry array and round-trips it", () => {
    const entries = [
      { muscleGroup: "Deltoid", side: "left" as const, grade: 4, painOnTesting: false },
      { muscleGroup: "Deltoid", side: "right" as const, grade: null, painOnTesting: true },
      { muscleGroup: "Core / Trunk", side: "bilateral" as const, grade: 3, painOnTesting: false },
    ];
    const parsed = strengthTestingSchema.parse(entries);
    expect(parsed).toEqual(entries);
  });

  it("accepts a legacy entry with just muscleGroup (older payload)", () => {
    const legacy = { muscleGroup: "Quadriceps" };
    const parsed = strengthEntrySchema.parse(legacy);
    expect(parsed).toMatchObject(legacy);
  });

  it("rejects an out-of-range side value (typo guard)", () => {
    expect(
      strengthTestingSchema.safeParse([
        { muscleGroup: "Biceps", side: "centre", grade: 3 },
      ]).success,
    ).toBe(false);
  });

  it("preserves forward-compatible extra keys", () => {
    const future = { muscleGroup: "Grip", grade: 4, dynamometerKg: 32 };
    const parsed = strengthEntrySchema.parse(future) as Record<string, unknown>;
    expect(parsed["dynamometerKg"]).toBe(32);
  });
});

describe("Task #1214: specialTests schema", () => {
  it("accepts a fully-populated SpecialTestEntry array and round-trips it", () => {
    const entries = [
      { region: "Shoulder", testName: "Neer's impingement", result: "positive" as const, notes: "reproduced pain" },
      { region: "Knee", testName: "Lachman's test", result: "negative" as const, notes: "" },
      { region: "Hip", testName: "FABER (Patrick's)", result: "not_performed" as const, notes: "" },
    ];
    const parsed = specialTestsSchema.parse(entries);
    expect(parsed).toEqual(entries);
  });

  it("accepts a legacy entry with just region + testName (no result/notes)", () => {
    // A pre-#1214 saved row may have lacked notes or even result
    // (the not_performed default was added later).
    const legacy = { region: "Wrist", testName: "Phalen's test" };
    const parsed = specialTestEntrySchema.parse(legacy);
    expect(parsed).toMatchObject(legacy);
  });

  it("rejects an unknown result value (typo guard)", () => {
    expect(
      specialTestsSchema.safeParse([
        { region: "Knee", testName: "McMurray's test", result: "maybe" },
      ]).success,
    ).toBe(false);
  });

  it("preserves forward-compatible extra keys", () => {
    const future = {
      region: "Ankle",
      testName: "Talar tilt",
      result: "negative" as const,
      reviewerId: 42, // unknown to today's schema
    };
    const parsed = specialTestEntrySchema.parse(future) as Record<string, unknown>;
    expect(parsed["reviewerId"]).toBe(42);
  });
});

describe("Task #1214: functionalScores schema", () => {
  it("accepts a fully-populated OutcomeScoreEntry array and round-trips it", () => {
    const entries = [
      {
        scoreName: "NPRS" as const,
        rawScore: 6,
        maxScore: 10,
        percentageScore: 60,
        severity: "Moderate",
      },
      {
        scoreName: "NDI" as const,
        rawScore: 18,
        maxScore: 50,
        percentageScore: 36,
        severity: "Mild",
        itemResponses: [2, 1, 2, 2, 1, 2, 3, 2, 1, 2],
      },
    ];
    const parsed = functionalScoresSchema.parse(entries);
    expect(parsed).toEqual(entries);
  });

  it("accepts a legacy entry with just scoreName (no measurements yet)", () => {
    const legacy = { scoreName: "PSFS" as const };
    const parsed = functionalScoreEntrySchema.parse(legacy);
    expect(parsed).toMatchObject(legacy);
  });

  it("rejects an unknown scoreName (typo / drift guard)", () => {
    expect(
      functionalScoresSchema.safeParse([
        { scoreName: "FAKE_TOOL", rawScore: 1, maxScore: 10 },
      ]).success,
    ).toBe(false);
  });

  it("preserves forward-compatible extra keys", () => {
    const future = {
      scoreName: "KOOS" as const,
      rawScore: 70,
      maxScore: 100,
      severity: "Mild",
      subscaleBreakdown: { pain: 75, adl: 65 }, // unknown to today's schema
    };
    const parsed = functionalScoreEntrySchema.parse(future) as Record<string, unknown>;
    expect(parsed["subscaleBreakdown"]).toEqual({ pain: 75, adl: 65 });
  });
});

describe("Task #1214: neurologicalFindings schema", () => {
  it("accepts an empty object (no findings recorded yet)", () => {
    expect(neurologicalFindingsSchema.parse({})).toEqual({});
  });

  it("preserves forward-compatible structured fields (panel not yet finalised)", () => {
    // The Observation & Neurological section currently only writes
    // posturalFindings / gaitFindings. A future structured panel
    // may push reflex / dermatome / myotome data through this
    // field — those keys must round-trip even though the schema
    // doesn't enumerate them yet.
    const future = {
      reflexes: { biceps: { left: "2+", right: "2+" } },
      dermatomes: ["L4 reduced light touch on right"],
      myotomes: { L5: 4 },
    };
    const parsed = neurologicalFindingsSchema.parse(future) as Record<string, unknown>;
    expect(parsed).toEqual(future);
  });

  it("rejects a non-object payload (must be a JSONB object)", () => {
    expect(neurologicalFindingsSchema.safeParse([]).success).toBe(false);
    expect(neurologicalFindingsSchema.safeParse("free text").success).toBe(false);
  });
});
