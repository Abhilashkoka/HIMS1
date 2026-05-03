import { pool } from "@workspace/db";
import { ensurePhysioTables } from "../services/physio/bootstrap";

/**
 * Physiotherapy module seed.
 *
 * Idempotent — safe to run on every boot. Mirrors the pattern used by
 * `doctors-seed.ts` and `canteen-seed.ts`: row-level dedupe using a
 * stable natural key (e.g. `referral_number`, `exercise_name`,
 * `protocol_name`) so we never produce duplicates across restarts.
 *
 * Populates:
 *   1. `physio_exercise_library` — ~30 catalog exercises across body regions
 *   2. `physio_rehab_protocols` (+ phases) — 4 default templates
 *   3. `physio_referrals` — 8 referrals across statuses/urgencies
 *   4. `physio_care_episodes` — 6 episodes (a few with completed sessions)
 *   5. `physio_initial_assessments` — 1 per active episode
 *   6. `physio_treatment_plans` — 1 active plan per active episode
 *   7. `physio_session_notes` — 2-4 sessions per active episode
 *   8. `physio_outcome_scores` — baseline + interim NPRS/ODI rows
 *   9. `physio_appointments` — upcoming appointments for each active episode
 *
 * All FKs (patient_id, referring_doctor_id, assigned_physio_id) are
 * resolved at run-time against `patients` and `doctors` so the seed
 * never inserts dangling references.
 */

const ORG_ID = 1;
const BRANCH_ID = 1;

interface ExerciseSeed {
  exerciseName: string;
  bodyRegion: string;
  exerciseType: string;
  difficultyLevel: string;
  equipment: string;
  startingPosition: string;
  instructions: string;
  precautions: string;
  tags: string[];
}

const EXERCISES: ExerciseSeed[] = [
  // Knee
  { exerciseName: "Quadriceps Setting", bodyRegion: "knee", exerciseType: "isometric", difficultyLevel: "beginner",
    equipment: "Towel roll", startingPosition: "Long sitting with towel under knee",
    instructions: "Press knee down into towel, tighten thigh, hold 5 seconds. 10 reps × 3 sets.",
    precautions: "Stop if sharp pain", tags: ["post_op", "tkr", "early"] },
  { exerciseName: "Straight Leg Raise", bodyRegion: "knee", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Supine, opposite knee bent",
    instructions: "Lock knee, lift leg 20cm, hold 3s, lower slowly. 10 reps × 3 sets.",
    precautions: "Avoid lumbar arching", tags: ["post_op", "tkr", "quadriceps"] },
  { exerciseName: "Heel Slides", bodyRegion: "knee", exerciseType: "rom", difficultyLevel: "beginner",
    equipment: "None or sliding board", startingPosition: "Supine, legs extended",
    instructions: "Slide heel toward buttock, bending knee. Hold 5s, return. 10 reps × 3 sets.",
    precautions: "Within pain-free range", tags: ["tkr", "rom", "early"] },
  { exerciseName: "Wall Squat (Mini)", bodyRegion: "knee", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "Wall", startingPosition: "Stand with back against wall, feet 30cm out",
    instructions: "Slide down to 30° knee bend, hold 10s, slide up. 8 reps × 3 sets.",
    precautions: "Knees behind toes", tags: ["tkr", "quadriceps", "weight_bearing"] },
  { exerciseName: "Step-Up", bodyRegion: "knee", exerciseType: "functional", difficultyLevel: "intermediate",
    equipment: "10cm step", startingPosition: "Stand facing step",
    instructions: "Step up with operated leg, step down with non-operated. 10 reps × 2 sets.",
    precautions: "Hold rail for balance", tags: ["tkr", "balance", "stairs"] },

  // Hip
  { exerciseName: "Glute Bridge", bodyRegion: "hip", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Supine, knees bent, feet flat",
    instructions: "Squeeze glutes, lift hips. Hold 5s. 10 reps × 3 sets.",
    precautions: "No back arching", tags: ["thr", "glutes", "core"] },
  { exerciseName: "Clam Shell", bodyRegion: "hip", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "None or band", startingPosition: "Side-lying, knees bent 45°",
    instructions: "Keep heels together, lift top knee. Hold 3s. 12 reps × 3 sets.",
    precautions: "Don't roll pelvis back", tags: ["hip_abductor", "thr"] },
  { exerciseName: "Standing Hip Abduction", bodyRegion: "hip", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "Wall for balance", startingPosition: "Stand tall",
    instructions: "Lift leg sideways 30°, hold 2s. 10 reps × 3 sets.",
    precautions: "Avoid trunk lean", tags: ["thr", "balance"] },

  // Lumbar / spine
  { exerciseName: "Pelvic Tilts", bodyRegion: "lumbar", exerciseType: "mobility", difficultyLevel: "beginner",
    equipment: "Mat", startingPosition: "Supine, knees bent",
    instructions: "Flatten lower back into mat, hold 5s. 10 reps × 3 sets.",
    precautions: "Gentle range", tags: ["lbp", "core"] },
  { exerciseName: "Cat-Cow Stretch", bodyRegion: "lumbar", exerciseType: "mobility", difficultyLevel: "beginner",
    equipment: "Mat", startingPosition: "Quadruped",
    instructions: "Arch and round spine alternately. 10 reps × 2 sets.",
    precautions: "Move slowly", tags: ["lbp", "mobility"] },
  { exerciseName: "Bird Dog", bodyRegion: "lumbar", exerciseType: "stabilization", difficultyLevel: "intermediate",
    equipment: "Mat", startingPosition: "Quadruped",
    instructions: "Extend opposite arm and leg, hold 5s. 8 reps each side × 2 sets.",
    precautions: "Keep hips level", tags: ["core", "lbp", "stability"] },
  { exerciseName: "McKenzie Press-Up", bodyRegion: "lumbar", exerciseType: "mobility", difficultyLevel: "beginner",
    equipment: "Mat", startingPosition: "Prone, hands under shoulders",
    instructions: "Press chest up keeping hips on mat. Hold 2s. 10 reps × 3 sets.",
    precautions: "Stop if leg pain worsens", tags: ["disc", "centralization"] },
  { exerciseName: "Plank", bodyRegion: "core", exerciseType: "stabilization", difficultyLevel: "intermediate",
    equipment: "Mat", startingPosition: "Forearm plank",
    instructions: "Hold neutral spine 20-45s. 3 sets.",
    precautions: "No hip sag", tags: ["core", "endurance"] },

  // Shoulder
  { exerciseName: "Pendulum Exercise", bodyRegion: "shoulder", exerciseType: "rom", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Bend forward, support with other arm",
    instructions: "Let arm dangle and swing in small circles. 1 minute each direction.",
    precautions: "Passive only", tags: ["post_op_rotator_cuff", "frozen_shoulder"] },
  { exerciseName: "Wall Crawls", bodyRegion: "shoulder", exerciseType: "rom", difficultyLevel: "beginner",
    equipment: "Wall", startingPosition: "Face wall, fingers on wall",
    instructions: "Walk fingers up wall as high as comfortable. 10 reps × 3 sets.",
    precautions: "Stop at pain limit", tags: ["frozen_shoulder", "flexion"] },
  { exerciseName: "External Rotation with Band", bodyRegion: "shoulder", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "Resistance band", startingPosition: "Elbow at side, bent 90°",
    instructions: "Rotate forearm outward. Hold 2s. 12 reps × 3 sets.",
    precautions: "Keep elbow tucked", tags: ["rotator_cuff", "infraspinatus"] },
  { exerciseName: "Scapular Retraction", bodyRegion: "shoulder", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Sit or stand tall",
    instructions: "Squeeze shoulder blades together. Hold 5s. 10 reps × 3 sets.",
    precautions: "No shrugging", tags: ["posture", "scapular"] },

  // Cervical
  { exerciseName: "Chin Tucks", bodyRegion: "cervical", exerciseType: "mobility", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Sit tall",
    instructions: "Draw chin straight back, hold 5s. 10 reps × 3 sets.",
    precautions: "No neck extension", tags: ["neck_pain", "posture"] },
  { exerciseName: "Upper Trapezius Stretch", bodyRegion: "cervical", exerciseType: "stretching", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Sit tall",
    instructions: "Tilt head sideways, gently assist with hand. Hold 30s × 3 each side.",
    precautions: "Gentle stretch only", tags: ["neck_pain", "stretching"] },

  // Ankle
  { exerciseName: "Ankle Pumps", bodyRegion: "ankle", exerciseType: "rom", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Long sitting",
    instructions: "Move foot up and down. 20 reps × 3 sets.",
    precautions: "DVT prophylaxis", tags: ["post_op", "circulation"] },
  { exerciseName: "Calf Raises", bodyRegion: "ankle", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "Wall for support", startingPosition: "Standing",
    instructions: "Rise onto toes, hold 2s, lower slowly. 12 reps × 3 sets.",
    precautions: "Hold rail", tags: ["calf", "balance"] },
  { exerciseName: "Single-Leg Balance", bodyRegion: "ankle", exerciseType: "balance", difficultyLevel: "intermediate",
    equipment: "Wall for safety", startingPosition: "Standing",
    instructions: "Balance on one leg 30s. 3 reps each side.",
    precautions: "Near support", tags: ["balance", "proprioception"] },

  // Stroke / neuro
  { exerciseName: "Sit-to-Stand", bodyRegion: "lower_extremity", exerciseType: "functional", difficultyLevel: "intermediate",
    equipment: "Stable chair", startingPosition: "Seated, feet shoulder-width",
    instructions: "Stand up using legs (no hands if able), sit slowly. 10 reps × 3 sets.",
    precautions: "Caregiver standby", tags: ["functional", "stroke", "geriatric"] },
  { exerciseName: "Marching in Place", bodyRegion: "lower_extremity", exerciseType: "endurance", difficultyLevel: "beginner",
    equipment: "Chair for support", startingPosition: "Standing",
    instructions: "Lift knees alternately. 30 seconds × 3 sets.",
    precautions: "Hold support", tags: ["cardio", "stroke"] },

  // General
  { exerciseName: "Diaphragmatic Breathing", bodyRegion: "trunk", exerciseType: "breathing", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Supine, knees bent",
    instructions: "Breathe deeply into belly, hand rising. 10 breaths × 3 sets.",
    precautions: "Stop if dizzy", tags: ["respiratory", "icu_post_op"] },
  { exerciseName: "Hamstring Stretch", bodyRegion: "lower_extremity", exerciseType: "stretching", difficultyLevel: "beginner",
    equipment: "Towel or strap", startingPosition: "Supine",
    instructions: "Loop towel under foot, raise leg until stretch. Hold 30s × 3.",
    precautions: "Mild stretch only", tags: ["flexibility", "lbp"] },
  { exerciseName: "Piriformis Stretch", bodyRegion: "hip", exerciseType: "stretching", difficultyLevel: "beginner",
    equipment: "Mat", startingPosition: "Supine, knees bent",
    instructions: "Cross ankle over opposite knee, pull thigh toward chest. Hold 30s × 3.",
    precautions: "Mild stretch", tags: ["sciatica", "hip"] },
  { exerciseName: "Cervical Isometrics", bodyRegion: "cervical", exerciseType: "isometric", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Sit tall",
    instructions: "Press head into hand (4 directions) without movement. 5s hold × 5 reps each.",
    precautions: "Submaximal effort", tags: ["neck_pain", "stabilization"] },
];

interface ProtocolSeed {
  protocolName: string;
  surgeryType: string;
  bodyRegion: string;
  isDefault: boolean;
  phases: Array<{
    phaseNumber: number;
    phaseName: string;
    phaseStartDay: number;
    phaseEndDay: number;
    goals: string[];
    progressionCriteria: string[];
    precautions: string;
  }>;
}

const PROTOCOLS: ProtocolSeed[] = [
  {
    protocolName: "Total Knee Replacement (TKR) — Standard 12 wk",
    surgeryType: "TKR",
    bodyRegion: "knee",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Acute / Early Mobility (Day 0-14)", phaseStartDay: 0, phaseEndDay: 14,
        goals: ["Pain ≤ 4/10", "Knee flexion ≥ 90°", "Independent transfers"],
        progressionCriteria: ["Wound dry", "Quad activation present"],
        precautions: "WBAT, no resisted ROM, monitor swelling" },
      { phaseNumber: 2, phaseName: "Subacute (Wk 3-6)", phaseStartDay: 15, phaseEndDay: 42,
        goals: ["Flexion ≥ 110°", "Full extension", "Stair ascent"],
        progressionCriteria: ["No effusion increase", "Quad strength 3+/5"],
        precautions: "Avoid impact; progress as tolerated" },
      { phaseNumber: 3, phaseName: "Strengthening (Wk 7-12)", phaseStartDay: 43, phaseEndDay: 84,
        goals: ["Return to ADLs", "Quad strength 4/5", "Single-leg balance 30s"],
        progressionCriteria: ["Pain ≤ 2/10 with activity"],
        precautions: "No deep squats < 90° loaded" },
    ],
  },
  {
    protocolName: "Total Hip Replacement (THR) — Posterior approach 10 wk",
    surgeryType: "THR",
    bodyRegion: "hip",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Hip Precautions Phase (Day 0-21)", phaseStartDay: 0, phaseEndDay: 21,
        goals: ["Independent bed mobility", "Walking 10m with frame"],
        progressionCriteria: ["Wound healed"],
        precautions: "No hip flexion > 90°, no adduction past midline, no internal rotation" },
      { phaseNumber: 2, phaseName: "Strengthening (Wk 4-7)", phaseStartDay: 22, phaseEndDay: 49,
        goals: ["Walk without aid 50m", "Hip abductor 4/5"],
        progressionCriteria: ["Trendelenburg negative"],
        precautions: "Maintain hip precautions through wk 6" },
      { phaseNumber: 3, phaseName: "Functional return (Wk 8-10)", phaseStartDay: 50, phaseEndDay: 70,
        goals: ["Stair reciprocal", "Driving cleared", "Return to community ambulation"],
        progressionCriteria: ["Painless ADLs"],
        precautions: "Avoid running and high-impact for 3 months" },
    ],
  },
  {
    protocolName: "ACL Reconstruction — Hamstring graft 24 wk",
    surgeryType: "ACL Reconstruction",
    bodyRegion: "knee",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Protection (Wk 0-2)", phaseStartDay: 0, phaseEndDay: 14,
        goals: ["Full extension", "Quad activation", "Swelling control"],
        progressionCriteria: ["Effusion 1+ or less"],
        precautions: "Brace 0-90°, PWB" },
      { phaseNumber: 2, phaseName: "ROM & Strength (Wk 3-12)", phaseStartDay: 15, phaseEndDay: 84,
        goals: ["Full ROM", "Single-leg squat", "Quad index ≥ 70%"],
        progressionCriteria: ["No instability"],
        precautions: "Avoid open-chain knee extension 0-45°" },
      { phaseNumber: 3, phaseName: "Return-to-Sport (Wk 13-24)", phaseStartDay: 85, phaseEndDay: 168,
        goals: ["Hop tests > 90% LSI", "Sport-specific drills"],
        progressionCriteria: ["Quad strength > 90% LSI", "No apprehension"],
        precautions: "Gradual cutting/pivoting reintroduction" },
    ],
  },
  {
    protocolName: "Mechanical Low Back Pain — Conservative 8 wk",
    surgeryType: "—",
    bodyRegion: "lumbar",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Pain control (Wk 1-2)", phaseStartDay: 0, phaseEndDay: 14,
        goals: ["NPRS ≤ 5/10", "Centralisation of symptoms"],
        progressionCriteria: ["Tolerates 20 min sitting"],
        precautions: "Avoid prolonged static postures" },
      { phaseNumber: 2, phaseName: "Stabilisation (Wk 3-5)", phaseStartDay: 15, phaseEndDay: 35,
        goals: ["Plank 30s", "Bird-dog without compensation"],
        progressionCriteria: ["NPRS ≤ 3/10"],
        precautions: "Progress load gradually" },
      { phaseNumber: 3, phaseName: "Functional (Wk 6-8)", phaseStartDay: 36, phaseEndDay: 56,
        goals: ["Return to work/sport", "ODI ≤ 20%"],
        progressionCriteria: ["No recurrence with activity"],
        precautions: "Education on lifting mechanics" },
    ],
  },
];

interface ReferralSeed {
  patientIndex: number; // index into resolved patient list
  referringDoctorIndex: number; // index into resolved physio-relevant doctors
  assignedPhysioIndex: number;
  diagnosis: string;
  icd10: string;
  reason: string;
  urgency: "routine" | "urgent" | "immediate";
  status: "pending" | "accepted" | "active" | "discharged" | "cancelled";
  source: "opd" | "ipd" | "external";
  daysAgo: number; // when created
  createEpisode: boolean;
  episodeType?: "outpatient" | "inpatient";
  bodyRegion?: string;
  totalSessions?: number;
  sessionsCompleted?: number;
  episodeStatus?: "active" | "discharged" | "on_hold";
}

const REFERRALS: ReferralSeed[] = [
  { patientIndex: 0, referringDoctorIndex: 1, assignedPhysioIndex: 0,
    diagnosis: "Post-op Right TKR — Day 3", icd10: "Z47.1", reason: "Post-operative rehabilitation",
    urgency: "urgent", status: "active", source: "ipd", daysAgo: 21,
    createEpisode: true, episodeType: "inpatient", bodyRegion: "knee",
    totalSessions: 24, sessionsCompleted: 8, episodeStatus: "active" },
  { patientIndex: 1, referringDoctorIndex: 1, assignedPhysioIndex: 0,
    diagnosis: "Bilateral Knee Osteoarthritis — Conservative care", icd10: "M17.0", reason: "Pain and stiffness; deferring surgery",
    urgency: "routine", status: "active", source: "opd", daysAgo: 35,
    createEpisode: true, episodeType: "outpatient", bodyRegion: "knee",
    totalSessions: 12, sessionsCompleted: 6, episodeStatus: "active" },
  { patientIndex: 2, referringDoctorIndex: 2, assignedPhysioIndex: 1,
    diagnosis: "L4-L5 Disc Bulge with radiculopathy", icd10: "M51.16", reason: "Radicular leg pain; physio prior to surgical opinion",
    urgency: "urgent", status: "active", source: "opd", daysAgo: 14,
    createEpisode: true, episodeType: "outpatient", bodyRegion: "lumbar",
    totalSessions: 16, sessionsCompleted: 4, episodeStatus: "active" },
  { patientIndex: 3, referringDoctorIndex: 0, assignedPhysioIndex: 0,
    diagnosis: "Post-op Right THR — Day 5", icd10: "Z47.1", reason: "Post-operative rehabilitation, posterior approach",
    urgency: "urgent", status: "active", source: "ipd", daysAgo: 10,
    createEpisode: true, episodeType: "inpatient", bodyRegion: "hip",
    totalSessions: 20, sessionsCompleted: 3, episodeStatus: "active" },
  { patientIndex: 4, referringDoctorIndex: 3, assignedPhysioIndex: 1,
    diagnosis: "Adhesive Capsulitis (Frozen Shoulder) Right", icd10: "M75.0", reason: "Limited ROM, night pain",
    urgency: "routine", status: "active", source: "opd", daysAgo: 28,
    createEpisode: true, episodeType: "outpatient", bodyRegion: "shoulder",
    totalSessions: 18, sessionsCompleted: 10, episodeStatus: "active" },
  { patientIndex: 0, referringDoctorIndex: 4, assignedPhysioIndex: 1,
    diagnosis: "Cervical spondylosis with myofascial pain", icd10: "M47.892", reason: "Chronic neck pain, postural",
    urgency: "routine", status: "discharged", source: "opd", daysAgo: 90,
    createEpisode: true, episodeType: "outpatient", bodyRegion: "cervical",
    totalSessions: 10, sessionsCompleted: 10, episodeStatus: "discharged" },
  { patientIndex: 2, referringDoctorIndex: 1, assignedPhysioIndex: 0,
    diagnosis: "Right ankle sprain Grade II — sub-acute", icd10: "S93.401", reason: "Recurrent ankle instability",
    urgency: "routine", status: "pending", source: "opd", daysAgo: 1,
    createEpisode: false },
  { patientIndex: 3, referringDoctorIndex: 2, assignedPhysioIndex: 1,
    diagnosis: "Suspected ACL tear — pre-surgical conditioning", icd10: "S83.511", reason: "Prehab prior to ACL reconstruction",
    urgency: "routine", status: "accepted", source: "opd", daysAgo: 3,
    createEpisode: false },
];

// Realistic SOAP-style session note bodies, cycled across sessions.
const SESSION_TEMPLATES = [
  {
    soapS: "Patient reports overall improvement; pain at worst 5/10, at rest 2/10. Tolerated home exercises well.",
    soapO: "Knee flexion AROM 95°, extension lag 5°. Quad activation 4/5. Swelling reduced (mid-patella +1cm vs unaffected).",
    soapA: "Progressing as expected. Quad weakness remains primary impairment.",
    soapP: "Progress to mini-squats and step-ups next session. Continue HEP. Re-measure ROM in 3 sessions.",
    pain: 3, attendance: "present", duration: 45, progressStatus: "improved",
  },
  {
    soapS: "Patient reports mild soreness after last session that resolved within 24h. No new complaints.",
    soapO: "Pain 4/10 with stairs. Single-leg balance 12s. Strength: hip abd 3+/5, quad 4/5.",
    soapA: "Strength gains noted; balance still deficient.",
    soapP: "Add single-leg balance progressions and resistance band hip series. HEP updated.",
    pain: 4, attendance: "present", duration: 45, progressStatus: "improved",
  },
  {
    soapS: "Patient reports stiff morning; better with movement. Compliance with HEP 5/7 days.",
    soapO: "Centralisation noted with extension exercises. SLR 60° pain-free vs 40° baseline.",
    soapA: "Mechanical pain pattern responding to directional preference.",
    soapP: "Continue McKenzie protocol. Begin core stabilisation. Educate on sitting posture.",
    pain: 3, attendance: "present", duration: 45, progressStatus: "improved",
  },
  {
    soapS: "Patient missed last session due to transport. Reports plateau in pain over past week.",
    soapO: "ROM unchanged. Strength testing as previous. Identifies fear-avoidance behaviours.",
    soapA: "Possible psychosocial component; consider yellow-flag screening.",
    soapP: "Reinforce graded exposure. Schedule MDT discussion if no progress in 3 sessions.",
    pain: 5, attendance: "present", duration: 45, progressStatus: "static",
  },
];

interface PatientRow { id: number; }
interface DoctorRow { id: number; }

export async function seedPhysio(): Promise<void> {
  console.log("[PhysioSeed] Starting physiotherapy seed…");

  // Make sure the physio tables exist (the bootstrap is fire-and-forget
  // from index.ts; this guards against running ahead of it).
  await ensurePhysioTables();

  // ── 1. Resolve patient + doctor anchors ────────────────────────────
  const patientsRes = await pool.query<PatientRow>(
    `SELECT id FROM patients ORDER BY id ASC LIMIT 5`
  );
  if (patientsRes.rows.length < 5) {
    console.log(`[PhysioSeed] Skipped — only ${patientsRes.rows.length} patient(s) in DB; need at least 5.`);
    return;
  }
  const patientIds = patientsRes.rows.map((r) => r.id);

  const physioDocsRes = await pool.query<DoctorRow>(
    `SELECT d.id FROM doctors d
       JOIN departments dep ON dep.id = d.department_id
      WHERE dep.name IN ('Physical Medicine & Rehabilitation','Orthopedics','Pain Management','Neurology','Neurosurgery')
      ORDER BY d.id ASC`
  );
  if (physioDocsRes.rows.length < 3) {
    console.log(`[PhysioSeed] Skipped — fewer than 3 referring/treating doctors available.`);
    return;
  }
  const docIds = physioDocsRes.rows.map((r) => r.id);
  // First 3 = referring sources, last 2 (or last 1 fallback) = assigned physios.
  const referrers = docIds.slice(0, Math.max(3, docIds.length - 2));
  const physios = docIds.slice(-2);
  if (physios.length < 2) physios.push(physios[0]!);

  // ── 2. Exercise Library ────────────────────────────────────────────
  let exInserted = 0, exSkipped = 0;
  for (const ex of EXERCISES) {
    const existing = await pool.query(
      `SELECT id FROM physio_exercise_library
         WHERE (org_id IS NULL OR org_id = $1)
           AND LOWER(exercise_name) = LOWER($2) LIMIT 1`,
      [ORG_ID, ex.exerciseName]
    );
    if (existing.rows.length > 0) { exSkipped++; continue; }
    await pool.query(
      `INSERT INTO physio_exercise_library
         (org_id, exercise_name, body_region, exercise_type, difficulty_level,
          equipment, starting_position, instructions, precautions, tags, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,true)`,
      [ORG_ID, ex.exerciseName, ex.bodyRegion, ex.exerciseType, ex.difficultyLevel,
       ex.equipment, ex.startingPosition, ex.instructions, ex.precautions, JSON.stringify(ex.tags)]
    );
    exInserted++;
  }
  console.log(`[PhysioSeed] Exercise library: +${exInserted} inserted, ${exSkipped} skipped`);

  // ── 3. Rehab Protocols + Phases ────────────────────────────────────
  let protoInserted = 0, protoSkipped = 0, phaseInserted = 0;
  for (const p of PROTOCOLS) {
    const existing = await pool.query(
      `SELECT id FROM physio_rehab_protocols
         WHERE (org_id IS NULL OR org_id = $1)
           AND LOWER(protocol_name) = LOWER($2) LIMIT 1`,
      [ORG_ID, p.protocolName]
    );
    let protoId: number;
    if (existing.rows.length > 0) {
      protoId = existing.rows[0].id;
      protoSkipped++;
    } else {
      const ins = await pool.query(
        `INSERT INTO physio_rehab_protocols
           (org_id, protocol_name, surgery_type, body_region, protocol_version, is_default, is_active)
         VALUES ($1,$2,$3,$4,1,$5,true) RETURNING id`,
        [ORG_ID, p.protocolName, p.surgeryType, p.bodyRegion, p.isDefault]
      );
      protoId = ins.rows[0].id;
      protoInserted++;
    }
    for (const phase of p.phases) {
      const phaseExists = await pool.query(
        `SELECT id FROM physio_protocol_phases WHERE protocol_id = $1 AND phase_number = $2 LIMIT 1`,
        [protoId, phase.phaseNumber]
      );
      if (phaseExists.rows.length > 0) continue;
      await pool.query(
        `INSERT INTO physio_protocol_phases
           (protocol_id, phase_number, phase_name, phase_start_day, phase_end_day,
            goals, progression_criteria, precautions, display_order)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9)`,
        [protoId, phase.phaseNumber, phase.phaseName, phase.phaseStartDay, phase.phaseEndDay,
         JSON.stringify(phase.goals), JSON.stringify(phase.progressionCriteria),
         phase.precautions, phase.phaseNumber]
      );
      phaseInserted++;
    }
  }
  console.log(`[PhysioSeed] Protocols: +${protoInserted} inserted (${protoSkipped} skipped), +${phaseInserted} phases`);

  // ── 4. Referrals + downstream Episodes/Sessions/Outcomes ───────────
  const year = new Date().getUTCFullYear();
  // Find current max suffix to ensure new numbers don't collide.
  const phrCountRes = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM physio_referrals WHERE org_id = $1 AND referral_number LIKE $2`,
    [ORG_ID, `PHR-${year}-%`]
  );
  let phrSeq = Number(phrCountRes.rows[0]?.n ?? 0);
  const pheCountRes = await pool.query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM physio_care_episodes WHERE org_id = $1 AND episode_number LIKE $2`,
    [ORG_ID, `PHE-${year}-%`]
  );
  let pheSeq = Number(pheCountRes.rows[0]?.n ?? 0);

  let refInserted = 0, refSkipped = 0, epInserted = 0, sessInserted = 0,
      assessInserted = 0, planInserted = 0, outcomeInserted = 0, apptInserted = 0;

  for (const r of REFERRALS) {
    const patientId = patientIds[r.patientIndex] ?? patientIds[0]!;
    const referringDocId = referrers[r.referringDoctorIndex % referrers.length] ?? null;
    const assignedPhysioId = physios[r.assignedPhysioIndex % physios.length] ?? null;
    const createdAt = new Date();
    createdAt.setUTCDate(createdAt.getUTCDate() - r.daysAgo);

    // Dedupe: same patient + same diagnosis + same created day.
    const dupe = await pool.query(
      `SELECT id, referral_number FROM physio_referrals
         WHERE org_id = $1 AND patient_id = $2 AND diagnosis = $3
           AND DATE(created_at) = DATE($4) LIMIT 1`,
      [ORG_ID, patientId, r.diagnosis, createdAt.toISOString()]
    );
    let referralId: number;
    if (dupe.rows.length > 0) {
      referralId = dupe.rows[0].id;
      refSkipped++;
    } else {
      phrSeq++;
      const refNum = `PHR-${year}-${String(phrSeq).padStart(5, "0")}`;
      const acceptedAt = r.status === "pending" ? null
        : new Date(createdAt.getTime() + 4 * 60 * 60 * 1000); // +4h
      const ins = await pool.query(
        `INSERT INTO physio_referrals
           (org_id, branch_id, patient_id, referral_number, referral_source,
            referring_doctor_id, diagnosis, icd10_code, referral_reason, urgency,
            referral_status, assigned_physio_id, accepted_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14)
         RETURNING id`,
        [ORG_ID, BRANCH_ID, patientId, refNum, r.source, referringDocId,
         r.diagnosis, r.icd10, r.reason, r.urgency, r.status, assignedPhysioId,
         acceptedAt, createdAt.toISOString()]
      );
      referralId = ins.rows[0].id;
      refInserted++;
    }

    if (!r.createEpisode) continue;

    // ── Care Episode (one per referral) ───────────────────────────
    const epDupe = await pool.query(
      `SELECT id, episode_number FROM physio_care_episodes
         WHERE org_id = $1 AND referral_id = $2 LIMIT 1`,
      [ORG_ID, referralId]
    );
    let episodeId: number;
    if (epDupe.rows.length > 0) {
      episodeId = epDupe.rows[0].id;
    } else {
      pheSeq++;
      const epNum = `PHE-${year}-${String(pheSeq).padStart(5, "0")}`;
      const startDate = new Date(createdAt.getTime() + 24 * 60 * 60 * 1000)
        .toISOString().slice(0, 10);
      const dischargeDate = r.episodeStatus === "discharged"
        ? new Date().toISOString().slice(0, 10) : null;
      const epIns = await pool.query(
        `INSERT INTO physio_care_episodes
           (org_id, branch_id, patient_id, referral_id, episode_number, episode_type,
            primary_physio_id, episode_status, start_date, discharge_date,
            diagnosis, icd10_primary, body_region, total_sessions_planned,
            sessions_completed, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
         RETURNING id`,
        [ORG_ID, BRANCH_ID, patientId, referralId, epNum, r.episodeType ?? "outpatient",
         assignedPhysioId, r.episodeStatus ?? "active", startDate, dischargeDate,
         r.diagnosis, r.icd10, r.bodyRegion ?? null,
         r.totalSessions ?? 12, r.sessionsCompleted ?? 0, createdAt.toISOString()]
      );
      episodeId = epIns.rows[0].id;
      epInserted++;
    }

    // ── Initial Assessment (if not already present) ───────────────
    const iaDupe = await pool.query(
      `SELECT id FROM physio_initial_assessments WHERE episode_id = $1 LIMIT 1`,
      [episodeId]
    );
    if (iaDupe.rows.length === 0) {
      const assessDate = new Date(createdAt.getTime() + 24 * 60 * 60 * 1000);
      await pool.query(
        `INSERT INTO physio_initial_assessments
           (org_id, episode_id, patient_id, physio_id, assessment_date, assessment_type,
            chief_complaint, pain_score_nrs, clinical_impression, physio_diagnosis,
            icd10_suggestion, signed_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,'initial',$6,$7,$8,$9,$10,$5,$5,$5)`,
        [ORG_ID, episodeId, patientId, assignedPhysioId, assessDate.toISOString(),
         r.reason, 7, `Findings consistent with ${r.diagnosis.toLowerCase()}.`,
         r.diagnosis, r.icd10]
      );
      assessInserted++;
    }

    // ── Treatment Plan (single active plan per episode) ───────────
    const planDupe = await pool.query(
      `SELECT id FROM physio_treatment_plans WHERE episode_id = $1 AND plan_status = 'active' LIMIT 1`,
      [episodeId]
    );
    if (planDupe.rows.length === 0) {
      await pool.query(
        `INSERT INTO physio_treatment_plans
           (org_id, episode_id, patient_id, physio_id, plan_version, plan_status,
            problems_list, short_term_goals, long_term_goals, planned_interventions,
            session_frequency, programme_duration_weeks, total_sessions_planned,
            review_interval_sessions, hep_included, patient_consent, patient_consent_at,
            created_at, updated_at)
         VALUES ($1,$2,$3,$4,1,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,
                 3,$10,$11,6,true,true,$12,$12,$12)`,
        [ORG_ID, episodeId, patientId, assignedPhysioId,
         r.episodeStatus === "discharged" ? "completed" : "active",
         JSON.stringify(["Pain", "Reduced ROM", "Strength deficit", "Functional limitation"]),
         JSON.stringify(["Reduce pain to ≤ 3/10 in 2 weeks", "Improve ROM by 20° in 3 weeks"]),
         JSON.stringify(["Return to ADLs without aid", "Resume occupational tasks"]),
         JSON.stringify(["Manual therapy", "Therapeutic exercise", "Patient education", "Modalities (TENS/IFT)"]),
         Math.ceil((r.totalSessions ?? 12) / 3),
         r.totalSessions ?? 12,
         createdAt.toISOString()]
      );
      planInserted++;
    }

    // ── Session notes for completed sessions ──────────────────────
    const completed = r.sessionsCompleted ?? 0;
    if (completed > 0) {
      const existingSessions = await pool.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM physio_session_notes WHERE episode_id = $1`,
        [episodeId]
      );
      const already = Number(existingSessions.rows[0]?.n ?? 0);
      const startDateMs = new Date(createdAt.getTime() + 2 * 24 * 60 * 60 * 1000).getTime();
      const sessionInterval = 3 * 24 * 60 * 60 * 1000; // every 3 days
      for (let i = already; i < completed; i++) {
        const tpl = SESSION_TEMPLATES[i % SESSION_TEMPLATES.length]!;
        const sessDate = new Date(startDateMs + i * sessionInterval);
        await pool.query(
          `INSERT INTO physio_session_notes
             (org_id, branch_id, episode_id, patient_id, physio_id, session_number,
              session_date, session_time, duration_minutes, attendance_status, pain_score,
              soap_subjective, soap_objective, soap_assessment, soap_plan,
              progress_status, signed_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17,$17)`,
          [ORG_ID, BRANCH_ID, episodeId, patientId, assignedPhysioId, i + 1,
           sessDate.toISOString().slice(0, 10), "10:00", tpl.duration, tpl.attendance,
           tpl.pain, tpl.soapS, tpl.soapO, tpl.soapA, tpl.soapP,
           tpl.progressStatus, sessDate.toISOString()]
        );
        sessInserted++;
      }
    }

    // ── Outcome scores (NPRS baseline + interim) ──────────────────
    const outcomeDupe = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM physio_outcome_scores WHERE episode_id = $1`,
      [episodeId]
    );
    if (Number(outcomeDupe.rows[0]?.n ?? 0) === 0) {
      const baselineDate = new Date(createdAt.getTime() + 24 * 60 * 60 * 1000);
      await pool.query(
        `INSERT INTO physio_outcome_scores
           (org_id, episode_id, patient_id, physio_id, score_date, measurement_point,
            score_name, raw_score, max_score, percentage_score, interpretation, created_at)
         VALUES ($1,$2,$3,$4,$5,'baseline','NPRS',7,10,70,'Severe pain',$5)`,
        [ORG_ID, episodeId, patientId, assignedPhysioId, baselineDate.toISOString()]
      );
      outcomeInserted++;
      if (completed >= 4) {
        const interimDate = new Date(createdAt.getTime() + 14 * 24 * 60 * 60 * 1000);
        await pool.query(
          `INSERT INTO physio_outcome_scores
             (org_id, episode_id, patient_id, physio_id, score_date, measurement_point,
              score_name, raw_score, max_score, percentage_score, interpretation,
              change_from_baseline, mcid_achieved, created_at)
           VALUES ($1,$2,$3,$4,$5,'interim','NPRS',4,10,40,'Moderate pain',-3,true,$5)`,
          [ORG_ID, episodeId, patientId, assignedPhysioId, interimDate.toISOString()]
        );
        outcomeInserted++;
      }
    }

    // ── Upcoming appointments (active episodes only) ──────────────
    if ((r.episodeStatus ?? "active") === "active") {
      const apptDupe = await pool.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM physio_appointments
           WHERE episode_id = $1 AND appointment_status = 'scheduled'`,
        [episodeId]
      );
      if (Number(apptDupe.rows[0]?.n ?? 0) === 0) {
        for (let i = 1; i <= 3; i++) {
          const apptDate = new Date(Date.now() + i * 3 * 24 * 60 * 60 * 1000);
          await pool.query(
            `INSERT INTO physio_appointments
               (org_id, branch_id, episode_id, patient_id, physio_id,
                appointment_type, appointment_date, start_time, end_time,
                duration_minutes, appointment_status, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,'session',$6,$7,$8,45,'scheduled',NOW(),NOW())`,
            [ORG_ID, BRANCH_ID, episodeId, patientId, assignedPhysioId,
             apptDate.toISOString().slice(0, 10), "10:00:00", "10:45:00"]
          );
          apptInserted++;
        }
      }
    }
  }

  console.log(
    `[PhysioSeed] Done. Referrals +${refInserted} (${refSkipped} skipped), ` +
    `episodes +${epInserted}, assessments +${assessInserted}, plans +${planInserted}, ` +
    `sessions +${sessInserted}, outcomes +${outcomeInserted}, appointments +${apptInserted}`
  );
}
