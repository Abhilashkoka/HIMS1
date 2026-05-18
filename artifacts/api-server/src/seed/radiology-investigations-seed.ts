import { pool } from "@workspace/db";

/**
 * Radiology investigation catalog seed.
 *
 * Populates `investigation_master` with a uniform tariff applicable to
 * every branch. The table is org-scoped only (no `branch_id`), so a
 * single row per investigation per org is automatically applied across
 * all branches of that org.
 *
 * Idempotent — dedupe key is (org_id, investigation_code). Re-running
 * is safe; rows that already exist are left alone, new rows are added.
 *
 * Also ensures the `base_price` column exists on `investigation_master`
 * (older deployments shipped without it even though the routes already
 * reference `im.base_price`).
 *
 * Coverage: ~85 investigations across X-Ray (plain), Ultrasound, CT,
 * MRI, Mammography, DEXA, Fluoroscopy, PET-CT, and Interventional.
 * Rates reflect typical Indian private-hospital list prices in INR.
 */

interface InvestigationSeed {
  /** Stable natural-key suffix; combined with org+modality into the
   *  investigation_code (e.g. "RAD/XR/0001"). */
  code: string;
  name: string;
  modality: string;            // matches `investigation_master.modality`
  bodyRegion: string | null;
  category: string;            // 'plain' | 'contrast' | 'doppler' | 'special'
  durationMins: number;
  radiationType: "ionising" | "non_ionising";
  contrastRequired: boolean;
  fastingRequired: boolean;
  fastingHours: number | null;
  fullBladderRequired: boolean;
  sedationPossible: boolean;
  portablePossible: boolean;
  walkinAllowed: boolean;
  preparation: string | null;
  cptCode: string | null;
  basePrice: number;           // INR
}

const INV: InvestigationSeed[] = [
  // ────────────── X-RAY (Plain Radiography) ──────────────
  { code: "XR/0001", name: "X-Ray Chest PA View", modality: "X-Ray", bodyRegion: "chest", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: "Remove metallic objects from chest area", cptCode: "71045", basePrice: 350 },
  { code: "XR/0002", name: "X-Ray Chest PA + Lateral", modality: "X-Ray", bodyRegion: "chest", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: "Remove metallic objects", cptCode: "71046", basePrice: 550 },
  { code: "XR/0003", name: "X-Ray Chest AP (Portable)", modality: "X-Ray", bodyRegion: "chest", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: false, preparation: "Bedside; supine", cptCode: "71045", basePrice: 600 },
  { code: "XR/0004", name: "X-Ray Skull AP + Lateral", modality: "X-Ray", bodyRegion: "skull", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Remove earrings, glasses, hairpins", cptCode: "70250", basePrice: 600 },
  { code: "XR/0005", name: "X-Ray Cervical Spine AP + Lateral", modality: "X-Ray", bodyRegion: "spine", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Remove necklaces", cptCode: "72040", basePrice: 600 },
  { code: "XR/0006", name: "X-Ray Cervical Spine Flexion-Extension", modality: "X-Ray", bodyRegion: "spine", category: "plain", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "72052", basePrice: 800 },
  { code: "XR/0007", name: "X-Ray Dorsal Spine AP + Lateral", modality: "X-Ray", bodyRegion: "spine", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "72070", basePrice: 600 },
  { code: "XR/0008", name: "X-Ray Lumbosacral Spine AP + Lateral", modality: "X-Ray", bodyRegion: "spine", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "72100", basePrice: 650 },
  { code: "XR/0009", name: "X-Ray Lumbosacral Spine Flexion-Extension", modality: "X-Ray", bodyRegion: "spine", category: "plain", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "72114", basePrice: 850 },
  { code: "XR/0010", name: "X-Ray Whole Spine (Scoliosis)", modality: "X-Ray", bodyRegion: "spine", category: "plain", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "72082", basePrice: 1200 },
  { code: "XR/0011", name: "X-Ray Pelvis AP", modality: "X-Ray", bodyRegion: "pelvis", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "72170", basePrice: 450 },
  { code: "XR/0012", name: "X-Ray Abdomen Erect", modality: "X-Ray", bodyRegion: "abdomen", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "74018", basePrice: 450 },
  { code: "XR/0013", name: "X-Ray Abdomen Supine + Erect", modality: "X-Ray", bodyRegion: "abdomen", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "74019", basePrice: 650 },
  { code: "XR/0014", name: "X-Ray Shoulder AP", modality: "X-Ray", bodyRegion: "shoulder", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73020", basePrice: 400 },
  { code: "XR/0015", name: "X-Ray Elbow AP + Lateral", modality: "X-Ray", bodyRegion: "elbow", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73080", basePrice: 400 },
  { code: "XR/0016", name: "X-Ray Wrist AP + Lateral", modality: "X-Ray", bodyRegion: "wrist", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73100", basePrice: 400 },
  { code: "XR/0017", name: "X-Ray Hand AP + Oblique", modality: "X-Ray", bodyRegion: "hand", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73130", basePrice: 400 },
  { code: "XR/0018", name: "X-Ray Hip AP + Lateral", modality: "X-Ray", bodyRegion: "hip", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73510", basePrice: 500 },
  { code: "XR/0019", name: "X-Ray Knee AP + Lateral", modality: "X-Ray", bodyRegion: "knee", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73560", basePrice: 450 },
  { code: "XR/0020", name: "X-Ray Knee Both AP + Lateral (Standing)", modality: "X-Ray", bodyRegion: "knee", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73565", basePrice: 800 },
  { code: "XR/0021", name: "X-Ray Ankle AP + Lateral", modality: "X-Ray", bodyRegion: "ankle", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73600", basePrice: 400 },
  { code: "XR/0022", name: "X-Ray Foot AP + Oblique", modality: "X-Ray", bodyRegion: "foot", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "73620", basePrice: 400 },
  { code: "XR/0023", name: "X-Ray PNS (Paranasal Sinuses) Water's View", modality: "X-Ray", bodyRegion: "face", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "70220", basePrice: 450 },
  { code: "XR/0024", name: "X-Ray Mandible AP + Lateral", modality: "X-Ray", bodyRegion: "face", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "70110", basePrice: 450 },
  { code: "XR/0025", name: "X-Ray KUB (Kidney-Ureter-Bladder)", modality: "X-Ray", bodyRegion: "abdomen", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "74000", basePrice: 500 },
  { code: "XR/0026", name: "OPG (Orthopantomogram)", modality: "X-Ray", bodyRegion: "dental", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Remove jewelry from head/neck", cptCode: "70355", basePrice: 600 },
  { code: "XR/0027", name: "Cephalogram (Lateral)", modality: "X-Ray", bodyRegion: "dental", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "70350", basePrice: 600 },
  { code: "XR/0028", name: "Bone Age Estimation (Wrist)", modality: "X-Ray", bodyRegion: "wrist", category: "plain", durationMins: 10, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "77072", basePrice: 600 },

  // ────────────── ULTRASOUND ──────────────
  { code: "US/0001", name: "USG Abdomen (Whole)", modality: "Ultrasound", bodyRegion: "abdomen", category: "plain", durationMins: 20, radiationType: "non_ionising", contrastRequired: false, fastingRequired: true, fastingHours: 6, fullBladderRequired: true, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: "Fasting 6 hours. Drink 1L water 1 hour before scan; do not void.", cptCode: "76700", basePrice: 1200 },
  { code: "US/0002", name: "USG Upper Abdomen", modality: "Ultrasound", bodyRegion: "abdomen", category: "plain", durationMins: 15, radiationType: "non_ionising", contrastRequired: false, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: "Fasting 6 hours", cptCode: "76705", basePrice: 900 },
  { code: "US/0003", name: "USG Pelvis (TAS)", modality: "Ultrasound", bodyRegion: "pelvis", category: "plain", durationMins: 15, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: true, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: "Drink 1L water 1 hour before; full bladder required", cptCode: "76856", basePrice: 1000 },
  { code: "US/0004", name: "USG TVS (Transvaginal)", modality: "Ultrasound", bodyRegion: "pelvis", category: "special", durationMins: 20, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Empty bladder before scan", cptCode: "76830", basePrice: 1500 },
  { code: "US/0005", name: "USG Obstetric (First Trimester)", modality: "Ultrasound", bodyRegion: "pelvis", category: "plain", durationMins: 20, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: true, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Full bladder", cptCode: "76801", basePrice: 1200 },
  { code: "US/0006", name: "NT Scan (11-13 weeks)", modality: "Ultrasound", bodyRegion: "pelvis", category: "special", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: true, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Full bladder", cptCode: "76813", basePrice: 2500 },
  { code: "US/0007", name: "Anomaly Scan / Level II (18-22 weeks)", modality: "Ultrasound", bodyRegion: "pelvis", category: "special", durationMins: 45, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: null, cptCode: "76811", basePrice: 3500 },
  { code: "US/0008", name: "USG Obstetric Growth Scan (3rd Trimester)", modality: "Ultrasound", bodyRegion: "pelvis", category: "plain", durationMins: 25, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "76816", basePrice: 1800 },
  { code: "US/0009", name: "Color Doppler – Fetal", modality: "Ultrasound", bodyRegion: "pelvis", category: "doppler", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: null, cptCode: "76821", basePrice: 2500 },
  { code: "US/0010", name: "USG KUB", modality: "Ultrasound", bodyRegion: "abdomen", category: "plain", durationMins: 15, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: true, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: "Full bladder", cptCode: "76770", basePrice: 900 },
  { code: "US/0011", name: "USG Neck (Thyroid)", modality: "Ultrasound", bodyRegion: "neck", category: "plain", durationMins: 15, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "76536", basePrice: 1000 },
  { code: "US/0012", name: "USG Scrotum / Testis", modality: "Ultrasound", bodyRegion: "pelvis", category: "plain", durationMins: 15, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "76870", basePrice: 1100 },
  { code: "US/0013", name: "USG Breast Bilateral", modality: "Ultrasound", bodyRegion: "chest", category: "plain", durationMins: 20, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "76641", basePrice: 1500 },
  { code: "US/0014", name: "USG Soft Tissue (Local)", modality: "Ultrasound", bodyRegion: "general", category: "plain", durationMins: 15, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "76882", basePrice: 800 },
  { code: "US/0015", name: "Color Doppler – Carotid Bilateral", modality: "Ultrasound", bodyRegion: "neck", category: "doppler", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "93880", basePrice: 2200 },
  { code: "US/0016", name: "Color Doppler – Renal Arteries", modality: "Ultrasound", bodyRegion: "abdomen", category: "doppler", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: "Fasting 6 hours", cptCode: "93975", basePrice: 2500 },
  { code: "US/0017", name: "Color Doppler – Lower Limb Venous (Single)", modality: "Ultrasound", bodyRegion: "leg", category: "doppler", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "93970", basePrice: 2000 },
  { code: "US/0018", name: "Color Doppler – Lower Limb Arterial (Single)", modality: "Ultrasound", bodyRegion: "leg", category: "doppler", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "93925", basePrice: 2200 },
  { code: "US/0019", name: "Echocardiography 2D + Color Doppler", modality: "Ultrasound", bodyRegion: "chest", category: "doppler", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: true, walkinAllowed: true, preparation: null, cptCode: "93306", basePrice: 2200 },

  // ────────────── CT SCAN ──────────────
  { code: "CT/0001", name: "CT Brain (Plain)", modality: "CT", bodyRegion: "brain", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Remove metallic objects from head", cptCode: "70450", basePrice: 2500 },
  { code: "CT/0002", name: "CT Brain (Contrast)", modality: "CT", bodyRegion: "brain", category: "contrast", durationMins: 25, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; recent creatinine report required", cptCode: "70460", basePrice: 4500 },
  { code: "CT/0003", name: "CT Brain Plain + Contrast", modality: "CT", bodyRegion: "brain", category: "contrast", durationMins: 35, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; creatinine report required", cptCode: "70470", basePrice: 5500 },
  { code: "CT/0004", name: "CT PNS / Paranasal Sinuses", modality: "CT", bodyRegion: "face", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "70486", basePrice: 3000 },
  { code: "CT/0005", name: "CT Neck (Plain)", modality: "CT", bodyRegion: "neck", category: "plain", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "70490", basePrice: 3500 },
  { code: "CT/0006", name: "CT Neck (Contrast)", modality: "CT", bodyRegion: "neck", category: "contrast", durationMins: 30, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; creatinine report required", cptCode: "70491", basePrice: 5500 },
  { code: "CT/0007", name: "CT Chest / Thorax (Plain)", modality: "CT", bodyRegion: "chest", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "71250", basePrice: 3000 },
  { code: "CT/0008", name: "HRCT Chest", modality: "CT", bodyRegion: "chest", category: "special", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "71270", basePrice: 4000 },
  { code: "CT/0009", name: "CT Chest (Contrast)", modality: "CT", bodyRegion: "chest", category: "contrast", durationMins: 30, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; creatinine report required", cptCode: "71260", basePrice: 5500 },
  { code: "CT/0010", name: "CT Pulmonary Angiogram (CTPA)", modality: "CT", bodyRegion: "chest", category: "contrast", durationMins: 30, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; creatinine report required", cptCode: "71275", basePrice: 7500 },
  { code: "CT/0011", name: "CT Abdomen (Plain)", modality: "CT", bodyRegion: "abdomen", category: "plain", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Fasting 4 hours", cptCode: "74150", basePrice: 3500 },
  { code: "CT/0012", name: "CT Abdomen + Pelvis (Plain)", modality: "CT", bodyRegion: "abdomen", category: "plain", durationMins: 25, radiationType: "ionising", contrastRequired: false, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Fasting 4 hours", cptCode: "74176", basePrice: 4500 },
  { code: "CT/0013", name: "CT Abdomen + Pelvis (Contrast)", modality: "CT", bodyRegion: "abdomen", category: "contrast", durationMins: 35, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; creatinine report required", cptCode: "74177", basePrice: 7500 },
  { code: "CT/0014", name: "CT Triple Phase Liver", modality: "CT", bodyRegion: "abdomen", category: "contrast", durationMins: 40, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 6 hours; creatinine report required", cptCode: "74178", basePrice: 9000 },
  { code: "CT/0015", name: "CT KUB (Stone Protocol)", modality: "CT", bodyRegion: "abdomen", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "74176", basePrice: 3500 },
  { code: "CT/0016", name: "CT Spine (Single Region)", modality: "CT", bodyRegion: "spine", category: "plain", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "72125", basePrice: 4000 },
  { code: "CT/0017", name: "CT Coronary Angiogram", modality: "CT", bodyRegion: "chest", category: "contrast", durationMins: 45, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; heart rate <70 bpm preferred; creatinine report required", cptCode: "75574", basePrice: 12000 },
  { code: "CT/0018", name: "CT Calcium Scoring", modality: "CT", bodyRegion: "chest", category: "special", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: null, cptCode: "75571", basePrice: 4500 },

  // ────────────── MRI ──────────────
  { code: "MR/0001", name: "MRI Brain (Plain)", modality: "MRI", bodyRegion: "brain", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Remove all metallic objects; declare any implants/pacemaker", cptCode: "70551", basePrice: 5500 },
  { code: "MR/0002", name: "MRI Brain (Contrast)", modality: "MRI", bodyRegion: "brain", category: "contrast", durationMins: 45, radiationType: "non_ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; creatinine report; declare implants", cptCode: "70553", basePrice: 8500 },
  { code: "MR/0003", name: "MRI Brain + MRA + MRV", modality: "MRI", bodyRegion: "brain", category: "special", durationMins: 50, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Remove metallic objects; declare implants", cptCode: "70544", basePrice: 9500 },
  { code: "MR/0004", name: "MRI Cervical Spine", modality: "MRI", bodyRegion: "spine", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Remove metallic objects; declare implants", cptCode: "72141", basePrice: 5500 },
  { code: "MR/0005", name: "MRI Dorsal Spine", modality: "MRI", bodyRegion: "spine", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Declare implants", cptCode: "72146", basePrice: 5500 },
  { code: "MR/0006", name: "MRI Lumbosacral Spine", modality: "MRI", bodyRegion: "spine", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Declare implants", cptCode: "72148", basePrice: 5500 },
  { code: "MR/0007", name: "MRI Whole Spine Screening", modality: "MRI", bodyRegion: "spine", category: "special", durationMins: 45, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Declare implants", cptCode: "72158", basePrice: 9500 },
  { code: "MR/0008", name: "MRI Knee", modality: "MRI", bodyRegion: "knee", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Declare implants", cptCode: "73721", basePrice: 5500 },
  { code: "MR/0009", name: "MRI Shoulder", modality: "MRI", bodyRegion: "shoulder", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Declare implants", cptCode: "73221", basePrice: 5500 },
  { code: "MR/0010", name: "MRI Hip", modality: "MRI", bodyRegion: "hip", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Declare implants", cptCode: "73721", basePrice: 5500 },
  { code: "MR/0011", name: "MRI Ankle / Foot", modality: "MRI", bodyRegion: "ankle", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Declare implants", cptCode: "73721", basePrice: 5500 },
  { code: "MR/0012", name: "MRI Wrist / Hand", modality: "MRI", bodyRegion: "wrist", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Declare implants", cptCode: "73221", basePrice: 5500 },
  { code: "MR/0013", name: "MRI Abdomen (Plain)", modality: "MRI", bodyRegion: "abdomen", category: "plain", durationMins: 40, radiationType: "non_ionising", contrastRequired: false, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; declare implants", cptCode: "74181", basePrice: 7000 },
  { code: "MR/0014", name: "MRCP (Magnetic Resonance Cholangiopancreatography)", modality: "MRI", bodyRegion: "abdomen", category: "special", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Fasting 6 hours; declare implants", cptCode: "74181", basePrice: 7500 },
  { code: "MR/0015", name: "MRI Pelvis", modality: "MRI", bodyRegion: "pelvis", category: "plain", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: true, preparation: "Declare implants", cptCode: "72195", basePrice: 6500 },
  { code: "MR/0016", name: "MRI Breast Bilateral (Contrast)", modality: "MRI", bodyRegion: "chest", category: "contrast", durationMins: 50, radiationType: "non_ionising", contrastRequired: true, fastingRequired: true, fastingHours: 4, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 4 hours; creatinine report; declare implants", cptCode: "77049", basePrice: 12000 },
  { code: "MR/0017", name: "MRA Brain (Magnetic Resonance Angiography)", modality: "MRI", bodyRegion: "brain", category: "special", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Declare implants", cptCode: "70544", basePrice: 7000 },
  { code: "MR/0018", name: "MRV Brain (Magnetic Resonance Venography)", modality: "MRI", bodyRegion: "brain", category: "special", durationMins: 30, radiationType: "non_ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: true, portablePossible: false, walkinAllowed: false, preparation: "Declare implants", cptCode: "70547", basePrice: 7000 },

  // ────────────── MAMMOGRAPHY ──────────────
  { code: "MG/0001", name: "Digital Mammography Bilateral", modality: "Mammography", bodyRegion: "chest", category: "plain", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Avoid deodorant/talc on chest day of scan", cptCode: "77067", basePrice: 2500 },
  { code: "MG/0002", name: "Digital Mammography Unilateral", modality: "Mammography", bodyRegion: "chest", category: "plain", durationMins: 15, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Avoid deodorant/talc", cptCode: "77066", basePrice: 1800 },
  { code: "MG/0003", name: "Mammography + USG Breast", modality: "Mammography", bodyRegion: "chest", category: "special", durationMins: 35, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "Avoid deodorant/talc", cptCode: "77067", basePrice: 3500 },

  // ────────────── DEXA ──────────────
  { code: "DX/0001", name: "DEXA Scan – Spine + Hip", modality: "DEXA", bodyRegion: "spine", category: "plain", durationMins: 20, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "No calcium supplements 24 hours prior", cptCode: "77080", basePrice: 2000 },
  { code: "DX/0002", name: "DEXA Scan – Whole Body", modality: "DEXA", bodyRegion: "general", category: "plain", durationMins: 25, radiationType: "ionising", contrastRequired: false, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: true, preparation: "No calcium supplements 24 hours prior", cptCode: "77078", basePrice: 3000 },

  // ────────────── FLUOROSCOPY / CONTRAST STUDIES ──────────────
  { code: "FL/0001", name: "Barium Swallow", modality: "Fluoroscopy", bodyRegion: "chest", category: "contrast", durationMins: 30, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 6 hours", cptCode: "74220", basePrice: 2500 },
  { code: "FL/0002", name: "Barium Meal", modality: "Fluoroscopy", bodyRegion: "abdomen", category: "contrast", durationMins: 45, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 8, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 8 hours", cptCode: "74240", basePrice: 3000 },
  { code: "FL/0003", name: "Barium Meal Follow-Through", modality: "Fluoroscopy", bodyRegion: "abdomen", category: "contrast", durationMins: 120, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 8, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 8 hours; expect 2-hour stay", cptCode: "74250", basePrice: 4500 },
  { code: "FL/0004", name: "Barium Enema", modality: "Fluoroscopy", bodyRegion: "abdomen", category: "contrast", durationMins: 60, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 8, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Bowel prep; fasting 8 hours; laxative previous night", cptCode: "74270", basePrice: 4500 },
  { code: "FL/0005", name: "MCU (Micturating Cystourethrogram)", modality: "Fluoroscopy", bodyRegion: "pelvis", category: "contrast", durationMins: 45, radiationType: "ionising", contrastRequired: true, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Empty bladder before scan", cptCode: "74455", basePrice: 3000 },
  { code: "FL/0006", name: "IVP (Intravenous Pyelogram)", modality: "Fluoroscopy", bodyRegion: "abdomen", category: "contrast", durationMins: 60, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 6 hours; creatinine report required", cptCode: "74400", basePrice: 3500 },
  { code: "FL/0007", name: "HSG (Hysterosalpingography)", modality: "Fluoroscopy", bodyRegion: "pelvis", category: "contrast", durationMins: 30, radiationType: "ionising", contrastRequired: true, fastingRequired: false, fastingHours: null, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Schedule day 7-10 of cycle; signed consent required", cptCode: "74740", basePrice: 4000 },

  // ────────────── PET-CT ──────────────
  { code: "PT/0001", name: "PET-CT Whole Body (FDG)", modality: "PET-CT", bodyRegion: "general", category: "special", durationMins: 90, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 6 hours; sugar levels <200 mg/dL; avoid exercise 24h prior", cptCode: "78815", basePrice: 22000 },
  { code: "PT/0002", name: "PET-CT Brain (FDG)", modality: "PET-CT", bodyRegion: "brain", category: "special", durationMins: 60, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 6 hours", cptCode: "78608", basePrice: 18000 },
  { code: "PT/0003", name: "PET-CT Cardiac Viability", modality: "PET-CT", bodyRegion: "chest", category: "special", durationMins: 90, radiationType: "ionising", contrastRequired: true, fastingRequired: true, fastingHours: 6, fullBladderRequired: false, sedationPossible: false, portablePossible: false, walkinAllowed: false, preparation: "Fasting 6 hours", cptCode: "78429", basePrice: 25000 },
];

// Map human-readable modality names to the canonical enum stored in
// `investigation_master.modality` (CHECK constraint).
function canonicalModality(m: string): string {
  switch (m) {
    case "X-Ray": return "X-ray";
    case "Ultrasound": return "USG";
    case "Fluoroscopy": return "fluoroscopy";
    case "PET-CT": return "PET_CT";
    // CT, MRI, Mammography, DEXA are already canonical.
    default: return m;
  }
}

// Map the human-readable category to the enum allowed by the CHECK
// constraint: plain | contrast | special_procedure | interventional | screening.
function canonicalCategory(c: string, modality: string): string {
  if (c === "plain") return "plain";
  if (c === "contrast") return "contrast";
  if (c === "doppler") return "special_procedure";
  if (c === "special") {
    if (modality === "Mammography" || modality === "DEXA") return "screening";
    return "special_procedure";
  }
  return "plain";
}

// AERB dose category must be one of low | medium | high | non_ionising.
// Heuristic: non-ionising for USG/MRI, low for plain XR/Mammo/DEXA/OPG,
// high for CT/PET-CT/Fluoroscopy contrast, medium for the rest.
function aerbDoseCategory(modality: string, inv: InvestigationSeed): string {
  if (inv.radiationType === "non_ionising") return "non_ionising";
  if (modality === "PET-CT") return "high";
  if (modality === "CT") return inv.contrastRequired ? "high" : "medium";
  if (modality === "Fluoroscopy") return "high";
  if (modality === "Mammography") return "low";
  if (modality === "DEXA") return "low";
  // X-Ray plain films
  return "low";
}

export async function seedRadiologyInvestigations(): Promise<void> {
  const client = await pool.connect();
  try {
    // 1. Ensure base_price column exists (the radiology routes already
    //    reference im.base_price; older DBs were missing it).
    await client.query(`
      ALTER TABLE investigation_master
        ADD COLUMN IF NOT EXISTS base_price NUMERIC(10,2) NOT NULL DEFAULT 0
    `);

    // 1b. Replace the legacy global UNIQUE(investigation_code) with the
    //     correct org-scoped UNIQUE(org_id, investigation_code). The
    //     table is intentionally org-scoped (uniform across branches),
    //     so different orgs must be able to share the same code. Done
    //     defensively + idempotently so re-runs are safe.
    await client.query(`
      ALTER TABLE investigation_master
        DROP CONSTRAINT IF EXISTS investigation_master_investigation_code_key
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS
        investigation_master_org_code_uidx
        ON investigation_master (org_id, investigation_code)
    `);

    // 2. Apply the catalog to every org that exists. Investigations are
    //    org-scoped only (no branch_id) so a single row per org is
    //    automatically uniform across all branches of that org.
    const orgsRes = await client.query<{ id: number }>(
      `SELECT id FROM auth_organizations ORDER BY id`
    );
    const orgIds = orgsRes.rows.map((r) => Number(r.id));
    if (orgIds.length === 0) orgIds.push(1); // single-org fallback

    let inserted = 0;
    let updatedPrice = 0;
    let skipped = 0;

    for (const orgId of orgIds) {
      for (const inv of INV) {
        const code = `RAD/${inv.code}`;
        const modalityCanon = canonicalModality(inv.modality);
        const categoryCanon = canonicalCategory(inv.category, inv.modality);
        const aerbCanon = aerbDoseCategory(inv.modality, inv);
        // Contrast type: gadolinium for MRI contrast, microbubble for
        // contrast USG, iodinated for everything else iodine-based,
        // otherwise none.
        const contrastTypeCanon = !inv.contrastRequired
          ? "none"
          : inv.modality === "MRI"
            ? "gadolinium"
            : inv.modality === "Ultrasound"
              ? "microbubble"
              : "iodinated";

        const existing = await client.query<{ id: number; base_price: string }>(
          `SELECT id, base_price FROM investigation_master
            WHERE org_id = $1 AND investigation_code = $2 LIMIT 1`,
          [orgId, code]
        );

        if (existing.rows.length === 0) {
          await client.query(
            `INSERT INTO investigation_master (
               org_id, investigation_code, investigation_name, modality, body_region,
               laterality_applicable, category, standard_duration_mins, radiation_type,
               contrast_required, contrast_type, preparation_instructions,
               fasting_required, fasting_hours, full_bladder_required,
               sedation_possible, portable_possible, walkin_allowed,
               self_referral_allowed, self_referral_requires_radiologist_approval,
               cpt_code, aerb_dose_category, is_active, base_price
             ) VALUES (
               $1,$2,$3,$4,$5,
               false, $6, $7, $8,
               $9, $10, $11,
               $12, $13, $14,
               $15, $16, $17,
               true, false,
               $18, $19, true, $20
             )`,
            [
              orgId, code, inv.name, modalityCanon, inv.bodyRegion,
              categoryCanon, inv.durationMins, inv.radiationType,
              inv.contrastRequired, contrastTypeCanon, inv.preparation,
              inv.fastingRequired, inv.fastingHours, inv.fullBladderRequired,
              inv.sedationPossible, inv.portablePossible, inv.walkinAllowed,
              inv.cptCode, aerbCanon, inv.basePrice,
            ]
          );
          inserted++;
        } else {
          // Only bring the price forward when the existing row is at the
          // default 0 — never overwrite a price that an admin has tuned.
          const currentPrice = Number(existing.rows[0].base_price ?? 0);
          if (currentPrice === 0 && inv.basePrice > 0) {
            await client.query(
              `UPDATE investigation_master SET base_price = $1, updated_at = NOW()
                WHERE id = $2`,
              [inv.basePrice, existing.rows[0].id]
            );
            updatedPrice++;
          } else {
            skipped++;
          }
        }
      }
    }

    console.log(
      `[Radiology Investigations Seed] orgs:${orgIds.length} inserted:${inserted} priced:${updatedPrice} kept:${skipped}`
    );
  } catch (err) {
    console.error("[Radiology Investigations Seed] failed:", err);
    throw err;
  } finally {
    client.release();
  }
}
