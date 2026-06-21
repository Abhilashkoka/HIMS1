// Shared body-region model for the physio Initial Assessment page.
//
// The ROM table and strength grid otherwise show every joint/muscle group
// (28 ROM entries, 24 strength entries) regardless of what's being assessed.
// This module derives the *relevant* body regions from the assessment context
// — the body-chart pain markers and the chief-complaint text — plus any
// regions the AI recommends. The two widgets use that to default to showing
// only the relevant subset, with a "Show all" escape hatch.

export type BodyRegion =
  | "cervical"
  | "shoulder"
  | "elbow"
  | "wrist"
  | "lumbar"
  | "hip"
  | "knee"
  | "ankle";

// Anatomical top-to-bottom order for stable display of derived regions.
export const REGION_ORDER: BodyRegion[] = [
  "cervical",
  "shoulder",
  "elbow",
  "wrist",
  "lumbar",
  "hip",
  "knee",
  "ankle",
];

export const BODY_REGION_LABELS: Record<BodyRegion, string> = {
  cervical: "Neck / Cervical",
  shoulder: "Shoulder",
  elbow: "Elbow",
  wrist: "Wrist / Hand",
  lumbar: "Lower back / Lumbar",
  hip: "Hip / Pelvis",
  knee: "Knee",
  ankle: "Ankle / Foot",
};

// ROM joint name (as used in RomMeasurementTable) → canonical region.
const ROM_JOINT_REGION: Record<string, BodyRegion> = {
  Cervical: "cervical",
  Shoulder: "shoulder",
  Elbow: "elbow",
  Wrist: "wrist",
  Lumbar: "lumbar",
  Hip: "hip",
  Knee: "knee",
  Ankle: "ankle",
};

export function regionForJoint(joint: string): BodyRegion | null {
  return ROM_JOINT_REGION[joint] ?? null;
}

// Strength muscle group (as used in StrengthTestGrid) → one or more regions.
// A muscle can be clinically relevant to more than one region (e.g. the
// hamstrings cross both the hip and the knee).
const STRENGTH_GROUP_REGIONS: Record<string, BodyRegion[]> = {
  Deltoid: ["shoulder"],
  Biceps: ["shoulder", "elbow"],
  Triceps: ["shoulder", "elbow"],
  "Wrist extensors": ["wrist"],
  Grip: ["wrist"],
  "Hip flexors": ["hip"],
  Quadriceps: ["hip", "knee"],
  Hamstrings: ["hip", "knee"],
  "Gluteus medius": ["hip"],
  "Tibialis anterior": ["ankle"],
  Gastrocnemius: ["knee", "ankle"],
  "Core / Trunk": ["lumbar"],
};

export function regionsForMuscleGroup(group: string): BodyRegion[] {
  return STRENGTH_GROUP_REGIONS[group] ?? [];
}

// Special-test region label (SpecialTestsPanel) → canonical region(s). Used to
// translate AI-recommended special tests into body regions to assess.
export const SPECIAL_TEST_REGION_TO_BODY: Record<string, BodyRegion[]> = {
  Shoulder: ["shoulder"],
  Elbow: ["elbow"],
  Wrist: ["wrist"],
  "Cervical spine": ["cervical"],
  "Thoracic / Lumbar spine": ["lumbar"],
  "Sacroiliac joint": ["lumbar", "hip"],
  Hip: ["hip"],
  Knee: ["knee"],
  Ankle: ["ankle"],
};

// Chief-complaint keyword matching. Lower-cased substring match — chief
// complaints are short clinical phrases so this is good enough for a default
// filter that always has a "Show all" override.
const KEYWORD_REGIONS: { region: BodyRegion; keywords: string[] }[] = [
  { region: "cervical", keywords: ["neck", "cervical", "whiplash"] },
  {
    region: "shoulder",
    keywords: [
      "shoulder",
      "rotator cuff",
      "deltoid",
      "acromio",
      "supraspinatus",
      "frozen shoulder",
    ],
  },
  {
    region: "elbow",
    keywords: ["elbow", "epicondyl", "tennis elbow", "golfer", "olecran"],
  },
  {
    region: "wrist",
    keywords: [
      "wrist",
      "hand",
      "carpal",
      "thumb",
      "finger",
      "de quervain",
      "scaphoid",
    ],
  },
  {
    region: "lumbar",
    keywords: [
      "back",
      "lumbar",
      "lbp",
      "spine",
      "spinal",
      "disc",
      "sciatic",
      "sacroiliac",
      "si joint",
      "lumbosacral",
    ],
  },
  {
    region: "hip",
    keywords: [
      "hip",
      "groin",
      "buttock",
      "glute",
      "pelvis",
      "pelvic",
      "trochanter",
    ],
  },
  {
    region: "knee",
    keywords: [
      "knee",
      "patell",
      "acl",
      "pcl",
      "mcl",
      "meniscus",
      "quadriceps",
      "hamstring",
    ],
  },
  {
    region: "ankle",
    keywords: [
      "ankle",
      "foot",
      "calf",
      "achilles",
      "heel",
      "plantar",
      "gastrocnemius",
      "shin",
    ],
  },
];

export function regionsFromText(text: string | null | undefined): BodyRegion[] {
  if (!text) return [];
  const t = text.toLowerCase();
  const found = new Set<BodyRegion>();
  for (const { region, keywords } of KEYWORD_REGIONS) {
    if (keywords.some((k) => t.includes(k))) found.add(region);
  }
  return REGION_ORDER.filter((r) => found.has(r));
}

// Pain-marker coordinate → region(s). The body SVG uses a 250×220 viewBox; the
// torso occupies roughly x 96–154 with arms outside that band and the legs
// running from y≈108 down. These bands are deliberately coarse — a heuristic
// default, not a precise anatomical map.
export function regionsFromMarker(m: { x: number; y: number }): BodyRegion[] {
  const { x, y } = m;
  const isArm = x < 96 || x > 154;
  const out = new Set<BodyRegion>();
  if (y >= 36 && y < 50) out.add("cervical");
  if (y >= 50 && y < 72) out.add("shoulder");
  if (isArm) {
    if (y >= 72 && y < 96) out.add("elbow");
    if (y >= 96 && y < 112) out.add("wrist");
  } else if (y >= 88 && y < 108) {
    out.add("lumbar");
  }
  if (y >= 108 && y < 145) out.add("hip");
  if (y >= 145 && y < 175) out.add("knee");
  if (y >= 175 && y <= 210) out.add("ankle");
  return REGION_ORDER.filter((r) => out.has(r));
}

export function deriveRelevantRegions(args: {
  chiefComplaint?: string | null;
  markers?: { x: number; y: number }[];
  extra?: BodyRegion[];
}): BodyRegion[] {
  const set = new Set<BodyRegion>();
  for (const r of regionsFromText(args.chiefComplaint)) set.add(r);
  for (const m of args.markers ?? []) {
    for (const r of regionsFromMarker(m)) set.add(r);
  }
  for (const r of args.extra ?? []) set.add(r);
  return REGION_ORDER.filter((r) => set.has(r));
}
