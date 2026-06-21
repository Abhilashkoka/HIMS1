import { describe, it, expect } from "vitest";
import {
  regionForJoint,
  regionsForMuscleGroup,
  regionsFromText,
  regionsFromMarker,
  deriveRelevantRegions,
  type BodyRegion,
} from "../bodyRegions";

describe("Task #1057: bodyRegions — joint/muscle mapping", () => {
  it("maps every default ROM joint to a canonical region", () => {
    expect(regionForJoint("Cervical")).toBe("cervical");
    expect(regionForJoint("Shoulder")).toBe("shoulder");
    expect(regionForJoint("Lumbar")).toBe("lumbar");
    expect(regionForJoint("Ankle")).toBe("ankle");
    expect(regionForJoint("Unknown")).toBeNull();
  });

  it("maps multi-joint muscles to more than one region", () => {
    expect(regionsForMuscleGroup("Deltoid")).toEqual(["shoulder"]);
    expect(regionsForMuscleGroup("Hamstrings")).toEqual(["hip", "knee"]);
    expect(regionsForMuscleGroup("Core / Trunk")).toEqual(["lumbar"]);
    expect(regionsForMuscleGroup("Nonexistent")).toEqual([]);
  });
});

describe("Task #1057: bodyRegions — chief-complaint keyword matching", () => {
  it("extracts regions from common complaints", () => {
    expect(regionsFromText("Right shoulder pain after fall")).toEqual([
      "shoulder",
    ]);
    expect(regionsFromText("chronic low back pain")).toEqual(["lumbar"]);
    expect(regionsFromText("knee and ankle swelling")).toEqual([
      "knee",
      "ankle",
    ]);
  });

  it("returns regions in anatomical order regardless of phrasing order", () => {
    expect(regionsFromText("ankle pain radiating to the neck")).toEqual([
      "cervical",
      "ankle",
    ]);
  });

  it("returns empty for empty / unmatched text", () => {
    expect(regionsFromText("")).toEqual([]);
    expect(regionsFromText(null)).toEqual([]);
    expect(regionsFromText("general malaise")).toEqual([]);
  });
});

describe("Task #1057: bodyRegions — pain-marker coordinate bands", () => {
  it("maps a torso low-back marker to lumbar", () => {
    expect(regionsFromMarker({ x: 125, y: 100 })).toContain("lumbar");
  });

  it("maps a knee-height leg marker to knee", () => {
    expect(regionsFromMarker({ x: 110, y: 160 })).toContain("knee");
  });

  it("treats an out-of-torso x at arm height as wrist, not lumbar", () => {
    const regions = regionsFromMarker({ x: 60, y: 100 });
    expect(regions).toContain("wrist");
    expect(regions).not.toContain("lumbar");
  });
});

describe("Task #1057: bodyRegions — deriveRelevantRegions", () => {
  it("unions complaint, markers, and AI-suggested extras without duplicates", () => {
    const regions = deriveRelevantRegions({
      chiefComplaint: "low back pain",
      markers: [{ x: 110, y: 160 }],
      extra: ["shoulder", "lumbar"] as BodyRegion[],
    });
    expect(regions).toEqual(["shoulder", "lumbar", "knee"]);
  });

  it("returns empty when there is no context at all", () => {
    expect(deriveRelevantRegions({})).toEqual([]);
  });
});
