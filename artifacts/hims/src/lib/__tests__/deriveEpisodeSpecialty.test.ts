import { describe, it, expect } from "vitest";
import { deriveEpisodeSpecialty } from "@/lib/physio-api";

// Task #1096 — auto-pick the right outcome-instrument specialty from an
// episode's condition. These lock down the derivation precedence and the
// fail-open behaviour (no match → "" so the dropdown stays on its union
// default and never hides admin-enabled instruments).

const KEYS = [
  "musculoskeletal",
  "neurological",
  "cardiopulmonary",
  "paediatric",
  "sports",
  "general",
];

describe("deriveEpisodeSpecialty — explicit specialty precedence", () => {
  it("prefers an explicit episode.specialty (case-insensitive match)", () => {
    expect(
      deriveEpisodeSpecialty(
        { specialty: "Neurological", diagnosis: "knee osteoarthritis" },
        KEYS,
      ),
    ).toBe("neurological");
  });

  it("matches an explicit specialty by substring when not exact", () => {
    expect(
      deriveEpisodeSpecialty({ specialty: "neuro" }, KEYS),
    ).toBe("neurological");
  });

  it("matches an explicit spaced specialty against an equal spaced key", () => {
    // Both the episode specialty and the configured key are the same
    // free-text value with a space — normalisation must match them.
    expect(
      deriveEpisodeSpecialty({ specialty: "Neurological Rehab" }, [
        "Musculoskeletal",
        "Neurological Rehab",
      ]),
    ).toBe("Neurological Rehab");
  });

  it("matches an explicit spaced specialty against an underscored key", () => {
    expect(
      deriveEpisodeSpecialty({ specialty: "Neurological Rehab" }, [
        "neurological_rehab",
      ]),
    ).toBe("neurological_rehab");
  });

  it("falls back to derivation when explicit specialty matches no key", () => {
    // "oncology" isn't configured → ignore it and derive from diagnosis.
    expect(
      deriveEpisodeSpecialty(
        { specialty: "oncology", diagnosis: "lumbar back pain" },
        KEYS,
      ),
    ).toBe("musculoskeletal");
  });
});

describe("deriveEpisodeSpecialty — ICD-10 derivation", () => {
  it("maps the G chapter to neurological", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "G20" }, KEYS)).toBe(
      "neurological",
    );
  });

  it("maps cerebrovascular I60–I69 to neurological", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "I63.9" }, KEYS)).toBe(
      "neurological",
    );
  });

  it("maps cardiac I00–I52 to cardiopulmonary", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "I50" }, KEYS)).toBe(
      "cardiopulmonary",
    );
  });

  it("maps the J chapter to cardiopulmonary", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "J44" }, KEYS)).toBe(
      "cardiopulmonary",
    );
  });

  it("maps the M chapter to musculoskeletal", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "M75.1" }, KEYS)).toBe(
      "musculoskeletal",
    );
  });
});

describe("deriveEpisodeSpecialty — keyword derivation", () => {
  it("derives neurological from a stroke diagnosis", () => {
    expect(
      deriveEpisodeSpecialty({ diagnosis: "Post-CVA hemiplegia" }, KEYS),
    ).toBe("neurological");
  });

  it("derives cardiopulmonary from a COPD diagnosis", () => {
    expect(deriveEpisodeSpecialty({ diagnosis: "COPD exacerbation" }, KEYS)).toBe(
      "cardiopulmonary",
    );
  });

  it("derives paediatric from a cerebral palsy diagnosis", () => {
    expect(
      deriveEpisodeSpecialty({ diagnosis: "Cerebral palsy, spastic" }, KEYS),
    ).toBe("paediatric");
  });

  it("derives musculoskeletal from a body region", () => {
    expect(deriveEpisodeSpecialty({ bodyRegion: "Lumbar spine" }, KEYS)).toBe(
      "musculoskeletal",
    );
  });

  it("prioritises a neuro signal over an MSK body region", () => {
    // A post-stroke shoulder should read neurological, not MSK.
    expect(
      deriveEpisodeSpecialty(
        { bodyRegion: "shoulder", diagnosis: "post-stroke shoulder subluxation" },
        KEYS,
      ),
    ).toBe("neurological");
  });
});

describe("deriveEpisodeSpecialty — fail-open", () => {
  it("returns '' when no signal matches", () => {
    expect(deriveEpisodeSpecialty({ diagnosis: "general deconditioning" }, KEYS)).toBe(
      "",
    );
  });

  it("returns '' for a null episode", () => {
    expect(deriveEpisodeSpecialty(null, KEYS)).toBe("");
  });

  it("returns '' when no specialties are configured", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "G20" }, [])).toBe("");
  });

  it("returns '' when a derived category isn't among the configured keys", () => {
    // Only musculoskeletal is enabled; a neuro case finds no home and
    // must not force an unrelated specialty.
    expect(
      deriveEpisodeSpecialty({ icd10Primary: "G20" }, ["musculoskeletal"]),
    ).toBe("");
  });

  it("matches a configured key that uses spaces/casing variants", () => {
    expect(
      deriveEpisodeSpecialty({ icd10Primary: "G20" }, ["Neurological Rehab"]),
    ).toBe("Neurological Rehab");
  });
});
