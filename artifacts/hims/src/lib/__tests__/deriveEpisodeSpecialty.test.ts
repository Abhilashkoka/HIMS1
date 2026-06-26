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

// Task #1898 — clinician-reviewed expansion of the condition→specialty
// mapping. This mirrors the api-server `DEFAULT_PHYSIO_OUTCOME_SCORE_CONFIG`
// keys plus the sub-specialties orgs commonly configure separately
// (vestibular, oncology, womens_health). Used by the expanded-coverage
// suites below so the new derivations have a configured key to resolve to.
const KEYS_EXT = [
  "musculoskeletal",
  "neurological",
  "vestibular",
  "cardiopulmonary",
  "oncology",
  "womens_health",
  "paediatric",
  "geriatric",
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

// Task #1898 — expanded, clinician-reviewed coverage. The base KEYS list
// (no vestibular/oncology/womens_health/geriatric keys) still proves the
// fail-open contract for derivations an org hasn't configured; KEYS_EXT
// proves the new mappings resolve when those keys ARE configured.

describe("deriveEpisodeSpecialty — vestibular", () => {
  it("derives vestibular from isolated BPPV", () => {
    expect(
      deriveEpisodeSpecialty({ diagnosis: "BPPV, right posterior canal" }, KEYS_EXT),
    ).toBe("vestibular");
  });

  it("derives vestibular from a vertigo / labyrinthitis diagnosis", () => {
    expect(
      deriveEpisodeSpecialty({ diagnosis: "Acute labyrinthitis with vertigo" }, KEYS_EXT),
    ).toBe("vestibular");
  });

  it("maps the H81–H83 ICD range to vestibular", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "H81.1" }, KEYS_EXT)).toBe(
      "vestibular",
    );
  });

  it("keeps a central cause neurological even when it mentions vertigo", () => {
    // Post-stroke vertigo is a stroke patient first — the central neuro
    // signal must outrank the peripheral vestibular word.
    expect(
      deriveEpisodeSpecialty(
        { diagnosis: "Post-stroke vertigo and imbalance" },
        KEYS_EXT,
      ),
    ).toBe("neurological");
  });

  it("fails open when vestibular isn't a configured key", () => {
    expect(
      deriveEpisodeSpecialty({ icd10Primary: "H81.1" }, KEYS),
    ).toBe("");
  });
});

describe("deriveEpisodeSpecialty — oncology rehab", () => {
  it("maps the C chapter (malignant neoplasm) to oncology", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "C50.9" }, KEYS_EXT)).toBe(
      "oncology",
    );
  });

  it("derives oncology from a post-mastectomy lymphoedema diagnosis", () => {
    // Mixed signal: breast-cancer sequel (oncology) with a shoulder/MSK
    // word — oncology-rehab must win over the broad MSK catch-all.
    expect(
      deriveEpisodeSpecialty(
        {
          bodyRegion: "shoulder",
          diagnosis: "Post-mastectomy lymphoedema, shoulder stiffness",
        },
        KEYS_EXT,
      ),
    ).toBe("oncology");
  });

  it("derives oncology from a chemotherapy-deconditioning diagnosis", () => {
    expect(
      deriveEpisodeSpecialty(
        { diagnosis: "Deconditioning following chemotherapy" },
        KEYS_EXT,
      ),
    ).toBe("oncology");
  });

  it("fails open when oncology isn't a configured key", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "C50.9" }, KEYS)).toBe("");
  });
});

describe("deriveEpisodeSpecialty — women's health", () => {
  it("maps the O chapter (pregnancy/puerperium) to womens_health", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "O26.9" }, KEYS_EXT)).toBe(
      "womens_health",
    );
  });

  it("derives womens_health from a pelvic-floor diagnosis", () => {
    expect(
      deriveEpisodeSpecialty(
        { diagnosis: "Postpartum pelvic floor dysfunction" },
        KEYS_EXT,
      ),
    ).toBe("womens_health");
  });

  it("maps genital prolapse (N81) to womens_health", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "N81.2" }, KEYS_EXT)).toBe(
      "womens_health",
    );
  });

  it("keeps a pelvic FRACTURE musculoskeletal, not womens_health", () => {
    // Specific "pelvic floor"/"pelvic girdle" phrasing means a bare
    // pelvic fracture is not mis-routed to women's health.
    expect(
      deriveEpisodeSpecialty({ diagnosis: "Pelvic ring fracture" }, KEYS_EXT),
    ).toBe("musculoskeletal");
  });

  it("fails open when womens_health isn't a configured key", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "O26.9" }, KEYS)).toBe("");
  });
});

describe("deriveEpisodeSpecialty — geriatric", () => {
  it("derives geriatric from a falls/frailty diagnosis", () => {
    expect(
      deriveEpisodeSpecialty(
        { diagnosis: "Recurrent falls with frailty" },
        KEYS_EXT,
      ),
    ).toBe("geriatric");
  });

  it("maps R54 (age-related debility) to geriatric", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "R54" }, KEYS_EXT)).toBe(
      "geriatric",
    );
  });

  it("does NOT pull an older patient's knee OA out of musculoskeletal", () => {
    // No falls/frailty signal, so the MSK osteoarthritis wins — geriatric
    // deliberately avoids bare "elderly".
    expect(
      deriveEpisodeSpecialty(
        { diagnosis: "Elderly patient with knee osteoarthritis" },
        KEYS_EXT,
      ),
    ).toBe("musculoskeletal");
  });

  it("keeps a falls-due-to-vertigo case vestibular over geriatric", () => {
    // Vestibular is tested before geriatric, so an identifiable vestibular
    // cause of falls routes to vestibular rehab.
    expect(
      deriveEpisodeSpecialty(
        { diagnosis: "Recurrent falls due to BPPV vertigo" },
        KEYS_EXT,
      ),
    ).toBe("vestibular");
  });

  it("fails open when geriatric isn't a configured key", () => {
    expect(deriveEpisodeSpecialty({ icd10Primary: "R54" }, KEYS)).toBe("");
  });
});

describe("deriveEpisodeSpecialty — expanded neuro / cardiopulmonary / sports", () => {
  it("derives neurological from a radiculopathy diagnosis", () => {
    expect(
      deriveEpisodeSpecialty({ diagnosis: "Cervical radiculopathy" }, KEYS_EXT),
    ).toBe("neurological");
  });

  it("derives cardiopulmonary from a post-MI cardiac rehab diagnosis", () => {
    expect(
      deriveEpisodeSpecialty(
        { diagnosis: "Cardiac rehab post-MI" },
        KEYS_EXT,
      ),
    ).toBe("cardiopulmonary");
  });

  it("derives paediatric from a spina bifida diagnosis", () => {
    expect(
      deriveEpisodeSpecialty({ diagnosis: "Spina bifida, lower limb weakness" }, KEYS_EXT),
    ).toBe("paediatric");
  });

  it("derives sports from a return-to-play ACL reconstruction", () => {
    expect(
      deriveEpisodeSpecialty(
        { diagnosis: "ACL reconstruction, return to play" },
        KEYS_EXT,
      ),
    ).toBe("sports");
  });
});
