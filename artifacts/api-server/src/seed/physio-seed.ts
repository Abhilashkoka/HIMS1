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

  { exerciseName: "Terminal Knee Extension", bodyRegion: "knee", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "Resistance band", startingPosition: "Standing, band behind knee",
    instructions: "Start at 30° flexion, extend to full. 12 reps × 3 sets.",
    precautions: "Avoid hyperextension", tags: ["tkr", "quadriceps", "terminal_range"] },
  { exerciseName: "Prone Knee Flexion Stretch", bodyRegion: "knee", exerciseType: "stretching", difficultyLevel: "beginner",
    equipment: "Mat, towel", startingPosition: "Prone",
    instructions: "Bend knee bringing heel toward buttock. Hold 15s. 5 reps × 3 sets.",
    precautions: "Within pain-free range", tags: ["tkr", "rom", "quadriceps_stretch"] },
  { exerciseName: "Seated Leg Press", bodyRegion: "knee", exerciseType: "strengthening", difficultyLevel: "advanced",
    equipment: "Leg press machine or band", startingPosition: "Seated, feet on plate",
    instructions: "Press through heels to extend knees. 10 reps × 3 sets.",
    precautions: "No locking at end range", tags: ["strengthening", "closed_chain", "late_phase"] },
  { exerciseName: "Standing Hip Flexion", bodyRegion: "hip", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "None or ankle weight", startingPosition: "Standing, holding support",
    instructions: "Lift knee to hip height, hold 2s. 10 reps × 3 sets each side.",
    precautions: "No trunk lean", tags: ["hip_flexor", "balance", "thr"] },
  { exerciseName: "Prone Hip Extension", bodyRegion: "hip", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "Mat", startingPosition: "Prone",
    instructions: "Lift leg straight back 15cm, hold 3s. 10 reps × 3 sets.",
    precautions: "Avoid lumbar extension", tags: ["gluteal", "thr", "core"] },
  { exerciseName: "Side-Lying Hip Abduction", bodyRegion: "hip", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "Mat", startingPosition: "Side-lying, legs straight",
    instructions: "Lift top leg 30cm, hold 3s. 12 reps × 3 sets.",
    precautions: "Keep hips stacked", tags: ["gluteus_medius", "thr", "trendelenburg"] },
  { exerciseName: "Dead Bug", bodyRegion: "core", exerciseType: "functional", difficultyLevel: "intermediate",
    equipment: "Mat", startingPosition: "Supine, arms up, hips and knees at 90°",
    instructions: "Lower opposite arm and leg toward floor while maintaining neutral spine. 8 reps each side × 3 sets.",
    precautions: "No lumbar arch off mat", tags: ["core", "motor_control", "lbp"] },
  { exerciseName: "Side Plank", bodyRegion: "core", exerciseType: "strengthening", difficultyLevel: "advanced",
    equipment: "Mat", startingPosition: "Side-lying on forearm",
    instructions: "Lift hips, hold straight line 15-30s. 3 sets each side.",
    precautions: "Modify on knees if needed", tags: ["core", "lateral_stability", "obliques"] },
  { exerciseName: "Thoracic Extension over Foam Roll", bodyRegion: "thoracic", exerciseType: "mobility", difficultyLevel: "beginner",
    equipment: "Foam roller", startingPosition: "Supine, roller at upper back",
    instructions: "Extend over roller segment by segment. 10 reps at each level.",
    precautions: "Support head, avoid lumbar extension", tags: ["thoracic", "mobility", "posture"] },
  { exerciseName: "Thoracic Rotation Stretch", bodyRegion: "thoracic", exerciseType: "stretching", difficultyLevel: "beginner",
    equipment: "Mat", startingPosition: "Side-lying, knees bent 90°",
    instructions: "Open top arm rotating thorax. Hold 15s. 5 reps each side.",
    precautions: "Keep knees together", tags: ["thoracic", "rotation", "lbp"] },
  { exerciseName: "Push-Up Plus", bodyRegion: "shoulder", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "Mat or wall", startingPosition: "Push-up position (or wall)",
    instructions: "Perform push-up then protract scapulae at top. 10 reps × 3 sets.",
    precautions: "Master wall version first", tags: ["serratus_anterior", "scapular_stability"] },
  { exerciseName: "Shoulder Pulley Flexion", bodyRegion: "shoulder", exerciseType: "mobility", difficultyLevel: "beginner",
    equipment: "Overhead pulley", startingPosition: "Seated under pulley",
    instructions: "Use good arm to assist operated arm overhead via pulley. 10 reps × 3 sets.",
    precautions: "Pain-free range only", tags: ["frozen_shoulder", "post_op", "passive_rom"] },
  { exerciseName: "Prone Y-T-W Raises", bodyRegion: "shoulder", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "Mat, light weights optional", startingPosition: "Prone on bench or floor",
    instructions: "Lift arms in Y, T, then W patterns. 8 reps each × 2 sets.",
    precautions: "Light load, focus on scapular control", tags: ["rotator_cuff", "scapular", "posture"] },
  { exerciseName: "Wrist Flexor Stretch", bodyRegion: "wrist", exerciseType: "stretching", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Arm extended, palm up",
    instructions: "Gently pull fingers back with other hand. Hold 30s × 3.",
    precautions: "Gentle stretch, no pain", tags: ["wrist", "forearm", "tennis_elbow"] },
  { exerciseName: "Wrist Extensor Strengthening", bodyRegion: "wrist", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "Light dumbbell or can", startingPosition: "Forearm on table, wrist over edge, palm down",
    instructions: "Lift weight by extending wrist. 12 reps × 3 sets.",
    precautions: "Start with very light weight", tags: ["wrist", "extensor", "tennis_elbow"] },
  { exerciseName: "Grip Strengthening", bodyRegion: "hand", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "Therapy putty or stress ball", startingPosition: "Seated, arm supported",
    instructions: "Squeeze and hold 5s. 10 reps × 3 sets.",
    precautions: "No pain in wrist or fingers", tags: ["hand", "grip", "fracture_rehab"] },
  { exerciseName: "Towel Scrunches", bodyRegion: "ankle", exerciseType: "strengthening", difficultyLevel: "beginner",
    equipment: "Towel", startingPosition: "Seated, foot on towel",
    instructions: "Scrunch towel with toes. 15 reps × 3 sets.",
    precautions: "No cramping", tags: ["foot", "intrinsic_muscles", "plantar_fasciitis"] },
  { exerciseName: "Wobble Board Balance", bodyRegion: "ankle", exerciseType: "balance", difficultyLevel: "intermediate",
    equipment: "Wobble board or BOSU", startingPosition: "Standing on board",
    instructions: "Maintain balance 30s bilateral, then progress to single-leg. 3 sets.",
    precautions: "Near wall for safety", tags: ["proprioception", "ankle_sprain", "balance"] },
  { exerciseName: "Resisted Ankle Eversion", bodyRegion: "ankle", exerciseType: "strengthening", difficultyLevel: "intermediate",
    equipment: "Resistance band", startingPosition: "Seated, band around forefoot",
    instructions: "Turn foot outward against resistance. 12 reps × 3 sets.",
    precautions: "Stable proximal leg", tags: ["ankle_sprain", "peroneal", "inversion_injury"] },
  { exerciseName: "Sciatic Nerve Glide", bodyRegion: "lower_extremity", exerciseType: "neural", difficultyLevel: "intermediate",
    equipment: "Chair", startingPosition: "Seated upright",
    instructions: "Extend knee while dorsiflexing ankle, return. 10 gentle reps × 3 sets.",
    precautions: "No sustained stretch on nerve; stop if peripheralisation", tags: ["sciatica", "neural", "disc"] },
  { exerciseName: "Median Nerve Glide", bodyRegion: "upper_extremity", exerciseType: "neural", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Standing or seated",
    instructions: "Progress through positions: fist, extend fingers, extend wrist, extend elbow, lateral head tilt. 10 reps × 2 sets.",
    precautions: "Gentle oscillations, no sustained hold", tags: ["carpal_tunnel", "neural", "upper_limb"] },
  { exerciseName: "Ulnar Nerve Glide", bodyRegion: "upper_extremity", exerciseType: "neural", difficultyLevel: "beginner",
    equipment: "None", startingPosition: "Standing or seated",
    instructions: "Extend wrist, bend elbow, abduct shoulder. Alternate flexion and extension. 10 reps × 2 sets.",
    precautions: "Stop if tingling increases", tags: ["cubital_tunnel", "neural", "upper_limb"] },
  { exerciseName: "Stationary Cycling", bodyRegion: "lower_extremity", exerciseType: "cardiovascular", difficultyLevel: "intermediate",
    equipment: "Stationary bike", startingPosition: "Seated on bike, seat height adjusted",
    instructions: "Cycle at moderate resistance 10-20 minutes. RPE 3-5/10.",
    precautions: "Adequate seat height for knee clearance", tags: ["cardio", "endurance", "tkr", "thr"] },
  { exerciseName: "Treadmill Walking Programme", bodyRegion: "lower_extremity", exerciseType: "cardiovascular", difficultyLevel: "beginner",
    equipment: "Treadmill with handrails", startingPosition: "Standing on treadmill",
    instructions: "Walk at comfortable pace 10-15 minutes. Progress speed and duration.",
    precautions: "Use handrails initially; appropriate footwear", tags: ["cardio", "gait", "endurance", "stroke"] },
  { exerciseName: "Incentive Spirometry", bodyRegion: "trunk", exerciseType: "breathing", difficultyLevel: "beginner",
    equipment: "Incentive spirometer", startingPosition: "Upright sitting",
    instructions: "Slow deep inhalation to lift indicator. Hold 3-5s. 10 reps every hour when awake.",
    precautions: "No breath-holding at peak; rest between reps if dizzy", tags: ["post_op", "icu", "respiratory", "atelectasis"] },
  { exerciseName: "Active Cycle Breathing Technique", bodyRegion: "trunk", exerciseType: "breathing", difficultyLevel: "intermediate",
    equipment: "None", startingPosition: "Upright sitting",
    instructions: "Cycle: breathing control then deep breathing exercises then forced expiratory technique (huff). 3 cycles.",
    precautions: "Avoid forceful coughing post-sternotomy", tags: ["respiratory", "secretion_clearance", "icu", "copd"] },
  { exerciseName: "Tandem Walking", bodyRegion: "lower_extremity", exerciseType: "balance", difficultyLevel: "intermediate",
    equipment: "None", startingPosition: "Standing at end of corridor",
    instructions: "Walk heel-to-toe for 10 steps. 3 trials.",
    precautions: "Along wall for safety", tags: ["balance", "gait", "stroke", "geriatric"] },
  { exerciseName: "Squat to Chair", bodyRegion: "lower_extremity", exerciseType: "functional", difficultyLevel: "intermediate",
    equipment: "Sturdy chair", startingPosition: "Standing in front of chair",
    instructions: "Slowly lower to touch chair seat, stand back up without using hands. 10 reps × 2 sets.",
    precautions: "Chair behind for safety", tags: ["functional", "quadriceps", "tkr", "thr"] },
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
    defaultExercises?: string[];
    allowedInterventions?: string[];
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
        precautions: "WBAT, no resisted ROM, monitor swelling",
        defaultExercises: ["Quadriceps Setting", "Heel Slides", "Ankle Pumps", "Straight Leg Raise"],
        allowedInterventions: ["Cryotherapy", "TENS", "Manual therapy (patella mobilisation)", "Gait training with walker"] },
      { phaseNumber: 2, phaseName: "Subacute (Wk 3-6)", phaseStartDay: 15, phaseEndDay: 42,
        goals: ["Flexion ≥ 110°", "Full extension", "Stair ascent"],
        progressionCriteria: ["No effusion increase", "Quad strength 3+/5"],
        precautions: "Avoid impact; progress as tolerated",
        defaultExercises: ["Wall Squat", "Step-Up", "Terminal Knee Extension", "Stationary Cycling", "Heel Slides"],
        allowedInterventions: ["Stationary cycling", "Balance board", "Soft tissue mobilisation", "Neuromuscular electrical stimulation"] },
      { phaseNumber: 3, phaseName: "Strengthening (Wk 7-12)", phaseStartDay: 43, phaseEndDay: 84,
        goals: ["Return to ADLs", "Quad strength 4/5", "Single-leg balance 30s"],
        progressionCriteria: ["Pain ≤ 2/10 with activity"],
        precautions: "No deep squats < 90° loaded",
        defaultExercises: ["Seated Leg Press", "Step-Up", "Single-Leg Balance", "Squat to Chair", "Tandem Walking"],
        allowedInterventions: ["Progressive resistance training", "Proprioceptive training", "Functional task practice", "Community ambulation"] },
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
        precautions: "No hip flexion > 90°, no adduction past midline, no internal rotation",
        defaultExercises: ["Ankle Pumps", "Quadriceps Setting", "Glute Bridge", "Standing Hip Abduction"],
        allowedInterventions: ["Gait training with frame/crutches", "Bed mobility education", "Cryotherapy", "TENS"] },
      { phaseNumber: 2, phaseName: "Strengthening (Wk 4-7)", phaseStartDay: 22, phaseEndDay: 49,
        goals: ["Walk without aid 50m", "Hip abductor 4/5"],
        progressionCriteria: ["Trendelenburg negative"],
        precautions: "Maintain hip precautions through wk 6",
        defaultExercises: ["Side-Lying Hip Abduction", "Prone Hip Extension", "Clam Shell", "Standing Hip Flexion", "Stationary Cycling"],
        allowedInterventions: ["Progressive resistance training", "Hydrotherapy", "Soft tissue mobilisation", "Gait retraining"] },
      { phaseNumber: 3, phaseName: "Functional return (Wk 8-10)", phaseStartDay: 50, phaseEndDay: 70,
        goals: ["Stair reciprocal", "Driving cleared", "Return to community ambulation"],
        progressionCriteria: ["Painless ADLs"],
        precautions: "Avoid running and high-impact for 3 months",
        defaultExercises: ["Step-Up", "Squat to Chair", "Tandem Walking", "Treadmill Walking Programme"],
        allowedInterventions: ["Functional task practice", "Community ambulation programme", "Stair training", "Balance training"] },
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
        precautions: "Brace 0-90°, PWB",
        defaultExercises: ["Quadriceps Setting", "Straight Leg Raise", "Ankle Pumps", "Heel Slides"],
        allowedInterventions: ["Cryotherapy", "Compression", "Elevation", "NMES for quad activation", "Patellar mobilisation"] },
      { phaseNumber: 2, phaseName: "ROM & Strength (Wk 3-12)", phaseStartDay: 15, phaseEndDay: 84,
        goals: ["Full ROM", "Single-leg squat", "Quad index ≥ 70%"],
        progressionCriteria: ["No instability"],
        precautions: "Avoid open-chain knee extension 0-45°",
        defaultExercises: ["Wall Squat", "Step-Up", "Prone Knee Flexion Stretch", "Single-Leg Balance", "Stationary Cycling"],
        allowedInterventions: ["Closed-chain strengthening", "Proprioceptive training", "Hydrotherapy", "Soft tissue mobilisation"] },
      { phaseNumber: 3, phaseName: "Return-to-Sport (Wk 13-24)", phaseStartDay: 85, phaseEndDay: 168,
        goals: ["Hop tests > 90% LSI", "Sport-specific drills"],
        progressionCriteria: ["Quad strength > 90% LSI", "No apprehension"],
        precautions: "Gradual cutting/pivoting reintroduction",
        defaultExercises: ["Seated Leg Press", "Single-Leg Balance", "Wobble Board Balance", "Squat to Chair"],
        allowedInterventions: ["Plyometrics", "Agility drills", "Sport-specific training", "Running programme"] },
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
        precautions: "Avoid prolonged static postures",
        defaultExercises: ["Pelvic Tilts", "Cat-Cow", "McKenzie Press-Up"],
        allowedInterventions: ["Manual therapy", "TENS", "Heat therapy", "Education on posture and ergonomics"] },
      { phaseNumber: 2, phaseName: "Stabilisation (Wk 3-5)", phaseStartDay: 15, phaseEndDay: 35,
        goals: ["Plank 30s", "Bird-dog without compensation"],
        progressionCriteria: ["NPRS ≤ 3/10"],
        precautions: "Progress load gradually",
        defaultExercises: ["Plank", "Bird Dog", "Dead Bug", "Glute Bridge"],
        allowedInterventions: ["Motor control retraining", "Core stability programme", "Graded activity exposure"] },
      { phaseNumber: 3, phaseName: "Functional (Wk 6-8)", phaseStartDay: 36, phaseEndDay: 56,
        goals: ["Return to work/sport", "ODI ≤ 20%"],
        progressionCriteria: ["No recurrence with activity"],
        precautions: "Education on lifting mechanics",
        defaultExercises: ["Side Plank", "Squat to Chair", "Treadmill Walking Programme"],
        allowedInterventions: ["Functional task practice", "Ergonomic assessment", "Workplace modification advice", "Graded return to activity"] },
    ],
  },
  {
    protocolName: "Lumbar Spinal Fusion — Standard 24 wk",
    surgeryType: "Lumbar Spinal Fusion",
    bodyRegion: "lumbar",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Protected Mobility (Wk 0-6)", phaseStartDay: 0, phaseEndDay: 42,
        goals: ["Pain control ≤ 4/10", "Log-roll transfers independently", "Walk 10 min with brace"],
        progressionCriteria: ["Wound dry", "Tolerates 15 min upright"],
        precautions: "No BLT (Bending, Lifting, Twisting); brace per surgeon order",
        defaultExercises: ["Ankle Pumps", "Quadriceps Setting", "Diaphragmatic Breathing", "Pelvic Tilts"],
        allowedInterventions: ["Log-roll transfer training", "Gait training with brace", "Cryotherapy", "TENS"] },
      { phaseNumber: 2, phaseName: "Progressive Loading (Wk 7-12)", phaseStartDay: 43, phaseEndDay: 84,
        goals: ["Walk 20 min pain-free", "Core activation without discomfort", "ADL independence"],
        progressionCriteria: ["Single-leg balance 15s", "Pain ≤ 3 with exercise"],
        precautions: "No loaded flexion; progress weight bearing gradually",
        defaultExercises: ["Dead Bug", "Bird Dog", "Glute Bridge", "Thoracic Extension over Foam Roll"],
        allowedInterventions: ["Core stability programme", "Aquatic therapy", "Manual therapy", "Graded walking programme"] },
      { phaseNumber: 3, phaseName: "Strengthening & Return (Wk 13-24)", phaseStartDay: 85, phaseEndDay: 168,
        goals: ["Return to work (modified duties)", "Core endurance plank 30s", "Pain-free ADLs"],
        progressionCriteria: ["Sit 30 min without pain", "Squat to parallel"],
        precautions: "Avoid impact activities; lifting limit per surgeon clearance",
        defaultExercises: ["Plank", "Side Plank", "Squat to Chair", "Treadmill Walking Programme"],
        allowedInterventions: ["Progressive resistance training", "Functional capacity evaluation", "Ergonomic assessment", "Work hardening"] },
    ],
  },
  {
    protocolName: "Rotator Cuff Repair — Standard 24 wk",
    surgeryType: "Rotator Cuff Repair",
    bodyRegion: "shoulder",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Immobilisation (Wk 0-6)", phaseStartDay: 0, phaseEndDay: 42,
        goals: ["Protect repair", "Pain control", "PROM flexion ≥ 120°"],
        progressionCriteria: ["Wound healed", "Pain ≤ 3/10 at rest"],
        precautions: "Sling at all times except prescribed PROM; no active shoulder use; sleep in recliner",
        defaultExercises: ["Pendulum Exercises", "Scapular Retraction"],
        allowedInterventions: ["Passive ROM by therapist", "Cryotherapy", "Sling education", "Elbow/wrist/hand AROM"] },
      { phaseNumber: 2, phaseName: "Early Active ROM (Wk 7-12)", phaseStartDay: 43, phaseEndDay: 84,
        goals: ["AAROM → AROM", "Scapular control", "Light isometrics"],
        progressionCriteria: ["AROM flexion ≥ 140°", "Scapular retraction 3/5"],
        precautions: "No lifting > 1 kg; no behind-back reaching",
        defaultExercises: ["Shoulder Pulley Flexion", "Wall Crawls", "Scapular Retraction", "Push-Up Plus"],
        allowedInterventions: ["Active-assisted ROM", "Isometric rotator cuff", "Scapular stabilisation", "Manual therapy (glenohumeral)"] },
      { phaseNumber: 3, phaseName: "Strengthening (Wk 13-18)", phaseStartDay: 85, phaseEndDay: 126,
        goals: ["Theraband rotator cuff strengthening", "Functional overhead reach"],
        progressionCriteria: ["ER/IR strength 4/5", "Pain-free overhead"],
        precautions: "Progressive loading only; no plyometrics",
        defaultExercises: ["External Rotation with Band", "Prone Y-T-W Raises", "Push-Up Plus"],
        allowedInterventions: ["Theraband progressive resistance", "Closed-chain upper limb exercises", "Functional reaching tasks"] },
      { phaseNumber: 4, phaseName: "Return to Function (Wk 19-24)", phaseStartDay: 127, phaseEndDay: 168,
        goals: ["Full ROM", "Sport/work-specific tasks", "Strength ≥ 80% contralateral"],
        progressionCriteria: ["DASH ≤ 15", "Functional outcome scores within normal"],
        precautions: "Gradual return to overhead sports",
        defaultExercises: ["Prone Y-T-W Raises", "External Rotation with Band", "Push-Up Plus"],
        allowedInterventions: ["Sport-specific drills", "Plyometric progression", "Isokinetic testing", "Return-to-sport assessment"] },
    ],
  },
  {
    protocolName: "Shoulder Arthroplasty (TSR) — Standard 16 wk",
    surgeryType: "Shoulder Arthroplasty",
    bodyRegion: "shoulder",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Protected Mobility (Wk 0-6)", phaseStartDay: 0, phaseEndDay: 42,
        goals: ["Pain control", "Passive ROM flexion ≥ 90°", "Pendulum exercises"],
        progressionCriteria: ["Wound healed", "Tolerates sling weaning"],
        precautions: "Sling use; no active motion; no internal rotation past neutral",
        defaultExercises: ["Pendulum Exercises", "Scapular Retraction"],
        allowedInterventions: ["Passive ROM by therapist", "Cryotherapy", "Sling management", "Elbow/wrist AROM"] },
      { phaseNumber: 2, phaseName: "Active ROM (Wk 7-12)", phaseStartDay: 43, phaseEndDay: 84,
        goals: ["AAROM → AROM flexion ≥ 120°", "Light ADLs (feeding, dressing)"],
        progressionCriteria: ["AROM flexion ≥ 120°", "Able to feed and dress"],
        precautions: "No lifting > 2 kg; avoid forced ER",
        defaultExercises: ["Shoulder Pulley Flexion", "Wall Crawls", "Scapular Retraction"],
        allowedInterventions: ["Active-assisted ROM", "Scapular stabilisation", "Light ADL retraining"] },
      { phaseNumber: 3, phaseName: "Strengthening (Wk 13-16)", phaseStartDay: 85, phaseEndDay: 112,
        goals: ["Progressive strengthening", "Return to light duties", "Strength 4/5"],
        progressionCriteria: ["Painless ADLs", "Strength 4/5 all planes"],
        precautions: "No contact sports; limit overhead heavy lifting permanently",
        defaultExercises: ["External Rotation with Band", "Push-Up Plus", "Prone Y-T-W Raises"],
        allowedInterventions: ["Progressive resistance training", "Functional task practice", "Return-to-work assessment"] },
    ],
  },
  {
    protocolName: "Ankle Fracture ORIF — Standard 16 wk",
    surgeryType: "Ankle Fracture ORIF",
    bodyRegion: "ankle",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Non-Weight-Bearing (Wk 0-6)", phaseStartDay: 0, phaseEndDay: 42,
        goals: ["Pain and swelling control", "NWB compliance", "Toe and knee ROM maintenance"],
        progressionCriteria: ["Wound healed", "Swelling controlled"],
        precautions: "NWB strict; elevate at rest; boot per surgeon protocol",
        defaultExercises: ["Ankle Pumps", "Quadriceps Setting", "Straight Leg Raise", "Towel Scrunches"],
        allowedInterventions: ["Cryotherapy", "Elevation", "NWB gait training with crutches", "Knee and hip ROM maintenance"] },
      { phaseNumber: 2, phaseName: "Progressive Weight Bearing (Wk 7-12)", phaseStartDay: 43, phaseEndDay: 84,
        goals: ["WBAT", "Ankle ROM dorsiflexion ≥ 10°", "Gait retraining"],
        progressionCriteria: ["Full weight bearing pain-free", "Dorsiflexion ≥ 10°"],
        precautions: "Boot weaning per surgeon; avoid uneven surfaces",
        defaultExercises: ["Calf Raises", "Resisted Ankle Eversion", "Single-Leg Balance", "Stationary Cycling"],
        allowedInterventions: ["Manual therapy (talocrural mobilisation)", "Gait retraining", "Hydrotherapy", "Progressive weight bearing"] },
      { phaseNumber: 3, phaseName: "Return to Function (Wk 13-16)", phaseStartDay: 85, phaseEndDay: 112,
        goals: ["Normal gait pattern", "Single-leg balance 30s", "Return to work/sport"],
        progressionCriteria: ["Hop test symmetry ≥ 85%", "Pain-free stairs"],
        precautions: "Supportive footwear; gradual return to running",
        defaultExercises: ["Wobble Board Balance", "Calf Raises", "Tandem Walking", "Treadmill Walking Programme"],
        allowedInterventions: ["Proprioceptive training", "Running programme", "Sport-specific drills", "Footwear assessment"] },
    ],
  },
  {
    protocolName: "Stroke Rehabilitation — Comprehensive 24 wk",
    surgeryType: "Stroke / CVA",
    bodyRegion: "neurological",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "Acute (Day 0-14)", phaseStartDay: 0, phaseEndDay: 14,
        goals: ["Early mobilisation", "Sitting balance ≥ 30 min", "Swallow screen passed"],
        progressionCriteria: ["Tolerates upright sitting ≥ 30 min", "NIHSS improving"],
        precautions: "Hemodynamic monitoring; fall risk assessment; avoid overexertion",
        defaultExercises: ["Ankle Pumps", "Diaphragmatic Breathing"],
        allowedInterventions: ["Bed mobility training", "Sitting balance practice", "Passive ROM affected limbs", "Positioning and pressure care"] },
      { phaseNumber: 2, phaseName: "Subacute Inpatient (Wk 3-12)", phaseStartDay: 15, phaseEndDay: 84,
        goals: ["Independent transfers", "Gait initiation with aid", "Upper limb task practice"],
        progressionCriteria: ["Standing balance ≥ 30s", "10m walk achievable"],
        precautions: "Shoulder subluxation prevention; mood screening",
        defaultExercises: ["Glute Bridge", "Quadriceps Setting", "Sciatic Nerve Glide", "Median Nerve Glide"],
        allowedInterventions: ["Transfer training", "Gait training with aid", "Upper limb task-specific practice", "Functional electrical stimulation", "Constraint-induced movement therapy"] },
      { phaseNumber: 3, phaseName: "Community Rehabilitation (Wk 13-24)", phaseStartDay: 85, phaseEndDay: 168,
        goals: ["Community ambulation", "Stair climbing", "Return to ADLs"],
        progressionCriteria: ["6MWT ≥ 200m", "FIM score ≥ 90"],
        precautions: "Falls prevention education; fatigue management",
        defaultExercises: ["Tandem Walking", "Step-Up", "Treadmill Walking Programme", "Squat to Chair"],
        allowedInterventions: ["Community ambulation programme", "Stair training", "Balance training", "Falls prevention programme", "Vocational rehabilitation"] },
    ],
  },
  {
    protocolName: "ICU Step-Down Respiratory Rehabilitation — 8 wk",
    surgeryType: "ICU Step-Down",
    bodyRegion: "respiratory",
    isDefault: true,
    phases: [
      { phaseNumber: 1, phaseName: "ICU Mobilisation (Day 0-7)", phaseStartDay: 0, phaseEndDay: 7,
        goals: ["Bed mobility", "Sitting edge of bed", "Incentive spirometry ≥ 1000 ml"],
        progressionCriteria: ["SpO2 stable with activity", "Tolerates dangling 5 min"],
        precautions: "Monitor vitals continuously; supplemental O2 as needed; chest drain awareness",
        defaultExercises: ["Ankle Pumps", "Diaphragmatic Breathing", "Incentive Spirometry"],
        allowedInterventions: ["Bed mobility training", "Sitting balance at edge of bed", "Active-assisted limb exercises", "Airway clearance techniques"] },
      { phaseNumber: 2, phaseName: "Step-Down Ward (Wk 2-4)", phaseStartDay: 8, phaseEndDay: 28,
        goals: ["Walk 50m with aid", "Independent chair transfers", "Effective airway clearance"],
        progressionCriteria: ["SpO2 ≥ 94% on room air with walking", "Cough effective"],
        precautions: "Gradual weaning from supplemental O2; fall risk assessment",
        defaultExercises: ["Active Cycle Breathing Technique", "Incentive Spirometry", "Marching in Place"],
        allowedInterventions: ["Gait training with aid", "Chair-based exercises", "Active cycle breathing", "Stair practice (supervised)"] },
      { phaseNumber: 3, phaseName: "Discharge Preparation (Wk 5-8)", phaseStartDay: 29, phaseEndDay: 56,
        goals: ["Stair climb one flight", "6MWT baseline established", "Independent ADLs", "HEP established"],
        progressionCriteria: ["Walk 200m independently", "Spirometry ≥ 80% predicted"],
        precautions: "Energy conservation education; know when to seek medical attention",
        defaultExercises: ["Treadmill Walking Programme", "Step-Up", "Active Cycle Breathing Technique", "Squat to Chair"],
        allowedInterventions: ["6MWT assessment", "Stair training", "Energy conservation education", "HEP prescription", "Community exercise referral"] },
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
      [null, ex.exerciseName, ex.bodyRegion, ex.exerciseType, ex.difficultyLevel,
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
        [null, p.protocolName, p.surgeryType, p.bodyRegion, p.isDefault]
      );
      protoId = ins.rows[0].id;
      protoInserted++;
    }
    for (const phase of p.phases) {
      const phaseExists = await pool.query(
        `SELECT id FROM physio_protocol_phases WHERE protocol_id = $1 AND phase_number = $2 LIMIT 1`,
        [protoId, phase.phaseNumber]
      );
      if (phaseExists.rows.length > 0) {
        await pool.query(
          `UPDATE physio_protocol_phases
             SET default_exercises = $1::jsonb, allowed_interventions = $2::jsonb
           WHERE id = $3 AND (default_exercises IS NULL OR allowed_interventions IS NULL)`,
          [JSON.stringify(phase.defaultExercises ?? []),
           JSON.stringify(phase.allowedInterventions ?? []),
           phaseExists.rows[0].id]
        );
        continue;
      }
      await pool.query(
        `INSERT INTO physio_protocol_phases
           (protocol_id, phase_number, phase_name, phase_start_day, phase_end_day,
            goals, progression_criteria, precautions, default_exercises, allowed_interventions, display_order)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9::jsonb,$10::jsonb,$11)`,
        [protoId, phase.phaseNumber, phase.phaseName, phase.phaseStartDay, phase.phaseEndDay,
         JSON.stringify(phase.goals), JSON.stringify(phase.progressionCriteria),
         phase.precautions,
         JSON.stringify(phase.defaultExercises ?? []),
         JSON.stringify(phase.allowedInterventions ?? []),
         phase.phaseNumber]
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
      `SELECT id FROM physio_treatment_plans WHERE episode_id = $1 AND plan_version = 1 LIMIT 1`,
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
