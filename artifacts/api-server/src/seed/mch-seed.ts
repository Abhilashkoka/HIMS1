import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensureMchTables } from "../services/mch/bootstrap";

interface RowsResult<T> { rows: T[]; }
function asRows<T>(r: unknown): T[] { return (r as RowsResult<T>).rows ?? []; }
function id(r: unknown): number | undefined { return asRows<{ id: number }>(r)[0]?.id; }
function daysAgo(n: number) { return sql.raw(`CURRENT_DATE - ${Math.round(n)}::int`); }
function hoursAgo(n: number) { return sql.raw(`NOW() - INTERVAL '${Math.round(n)} hours'`); }

const ANC_TEMPLATES = [
  { name: "First Trimester Booking Bloods", trimester: 1, category: "blood", tests: [
    "CBC", "Blood Group & Rh", "HIV", "HBsAg", "VDRL", "Rubella IgG", "TSH",
    "Fasting Blood Sugar", "Urine R/M", "Urine C/S",
  ]},
  { name: "Dating + NT Scan", trimester: 1, category: "imaging", tests: [
    "Dating Ultrasound (6-9 wk)", "NT Scan (11-13+6 wk)", "Double Marker (PAPP-A, Free Beta-hCG)",
  ]},
  { name: "Second Trimester Anomaly", trimester: 2, category: "imaging", tests: [
    "Anomaly Scan (18-22 wk)", "Quadruple Marker", "OGTT (75g, 24-28 wk)",
  ]},
  { name: "Third Trimester Bloods", trimester: 3, category: "blood", tests: [
    "CBC", "Indirect Coombs (if Rh-negative)", "Group B Strep Swab (35-37 wk)",
    "Growth Scan + Doppler (32, 36 wk)",
  ]},
];

const VACCINE_SCHEDULE = [
  { code: "BCG",      name: "BCG",                              dose: 1, ageDays: 0,    route: "ID",  site: "Left arm" },
  { code: "OPV0",     name: "OPV (Birth Dose)",                 dose: 0, ageDays: 0,    route: "Oral", site: "Mouth" },
  { code: "HEPB1",    name: "Hepatitis B (Birth)",              dose: 1, ageDays: 0,    route: "IM",  site: "Anterolateral thigh" },
  { code: "DTP1",     name: "DTwP / DTaP",                       dose: 1, ageDays: 42,   route: "IM",  site: "Anterolateral thigh" },
  { code: "OPV1",     name: "OPV",                               dose: 1, ageDays: 42,   route: "Oral", site: "Mouth" },
  { code: "HIB1",     name: "Hib",                               dose: 1, ageDays: 42,   route: "IM",  site: "Anterolateral thigh" },
  { code: "HEPB2",    name: "Hepatitis B",                       dose: 2, ageDays: 42,   route: "IM",  site: "Anterolateral thigh" },
  { code: "ROTA1",    name: "Rotavirus",                         dose: 1, ageDays: 42,   route: "Oral", site: "Mouth" },
  { code: "PCV1",     name: "Pneumococcal Conjugate (PCV)",      dose: 1, ageDays: 42,   route: "IM",  site: "Anterolateral thigh" },
  { code: "DTP2",     name: "DTwP / DTaP",                       dose: 2, ageDays: 70,   route: "IM",  site: "Anterolateral thigh" },
  { code: "HIB2",     name: "Hib",                               dose: 2, ageDays: 70,   route: "IM",  site: "Anterolateral thigh" },
  { code: "ROTA2",    name: "Rotavirus",                         dose: 2, ageDays: 70,   route: "Oral", site: "Mouth" },
  { code: "PCV2",     name: "Pneumococcal Conjugate (PCV)",      dose: 2, ageDays: 70,   route: "IM",  site: "Anterolateral thigh" },
  { code: "DTP3",     name: "DTwP / DTaP",                       dose: 3, ageDays: 98,   route: "IM",  site: "Anterolateral thigh" },
  { code: "HIB3",     name: "Hib",                               dose: 3, ageDays: 98,   route: "IM",  site: "Anterolateral thigh" },
  { code: "HEPB3",    name: "Hepatitis B",                       dose: 3, ageDays: 98,   route: "IM",  site: "Anterolateral thigh" },
  { code: "IPV1",     name: "IPV",                               dose: 1, ageDays: 98,   route: "IM",  site: "Anterolateral thigh" },
  { code: "MMR1",     name: "MMR",                               dose: 1, ageDays: 273,  route: "SC",  site: "Right upper arm" },
  { code: "PCV_BOOSTER", name: "PCV Booster",                    dose: 1, ageDays: 365,  route: "IM",  site: "Anterolateral thigh" },
  { code: "DTP_B1",   name: "DTwP / DTaP Booster 1",             dose: 1, ageDays: 540,  route: "IM",  site: "Anterolateral thigh" },
  { code: "MMR2",     name: "MMR",                               dose: 2, ageDays: 540,  route: "SC",  site: "Right upper arm" },
];

export async function seedMch(): Promise<void> {
  try {
    await ensureMchTables();

    for (const t of ANC_TEMPLATES) {
      const existing = await db.execute(sql`
        SELECT 1 FROM mch_investigation_templates
        WHERE template_name=${t.name} AND org_id IS NULL LIMIT 1
      `);
      if (asRows(existing).length === 0) {
        await db.execute(sql`
          INSERT INTO mch_investigation_templates (org_id, template_name, trimester, category, tests, is_default, is_active)
          VALUES (NULL, ${t.name}, ${t.trimester}, ${t.category}, ${JSON.stringify(t.tests)}::jsonb, TRUE, TRUE)
        `);
      }
    }

    for (const v of VACCINE_SCHEDULE) {
      const existing = await db.execute(sql`
        SELECT 1 FROM mch_vaccination_templates
        WHERE schedule_name='IAP' AND vaccine_code=${v.code} AND dose_number=${v.dose}
          AND org_id IS NULL LIMIT 1
      `);
      if (asRows(existing).length === 0) {
        await db.execute(sql`
          INSERT INTO mch_vaccination_templates (
            org_id, schedule_name, vaccine_code, vaccine_name, dose_number,
            due_age_days, route, site, is_default, is_active, display_order
          ) VALUES (
            NULL, 'IAP', ${v.code}, ${v.name}, ${v.dose}, ${v.ageDays},
            ${v.route}, ${v.site}, TRUE, TRUE, ${v.ageDays}
          )
        `);
      }
    }

    const allowDemo = process.env.NODE_ENV !== "production" || process.env.MCH_SEED_DEMO === "true";
    const couplesExist = await db.execute(sql`SELECT 1 FROM mch_couples WHERE org_id=1 LIMIT 1`);
    if (allowDemo && asRows(couplesExist).length === 0) {
      await db.transaction(async (tx) => { await seedDemoData(tx); });
    }

    console.log("[mch-seed] complete");
  } catch (e) {
    console.error("[mch-seed] failed:", e);
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function seedDemoData(db: Tx): Promise<void> {
  const couple1Id = id(await db.execute(sql`
    INSERT INTO mch_couples (
      org_id, branch_id, couple_number, female_name, female_age, female_amh,
      female_afc, female_bmi, male_name, male_age, male_semen_count, male_semen_motility,
      male_semen_morphology, married_years, infertility_years, infertility_type,
      primary_diagnosis, treatment_plan, status
    ) VALUES (
      1, 1, 'CPL-DEMO-001', 'Anita Kumar', 32, 2.4, 8, 23.1,
      'Rohan Kumar', 35, 48.00, 42.00, 8.00,
      6, 3, 'primary', 'Tubal factor infertility', 'IVF', 'active_treatment'
    ) RETURNING id
  `));

  const couple2Id = id(await db.execute(sql`
    INSERT INTO mch_couples (
      org_id, branch_id, couple_number, female_name, female_age, female_amh,
      female_afc, female_bmi, male_name, male_age, male_semen_count, male_semen_motility,
      male_semen_morphology, married_years, infertility_years, infertility_type,
      primary_diagnosis, treatment_plan, status
    ) VALUES (
      1, 1, 'CPL-DEMO-002', 'Divya Reddy', 29, 4.1, 14, 21.8,
      'Sanjay Reddy', 31, 62.00, 55.00, 12.00,
      4, 2, 'primary', 'Unexplained infertility', 'IUI', 'active_treatment'
    ) RETURNING id
  `));

  const couple3Id = id(await db.execute(sql`
    INSERT INTO mch_couples (
      org_id, branch_id, couple_number, female_name, female_age, female_amh,
      female_afc, female_bmi, male_name, male_age, male_semen_count, male_semen_motility,
      married_years, infertility_years, infertility_type,
      primary_diagnosis, treatment_plan, status
    ) VALUES (
      1, 1, 'CPL-DEMO-003', 'Rekha Malhotra', 37, 1.1, 5, 26.4,
      'Vikas Malhotra', 40, 35.00, 38.00,
      10, 5, 'secondary', 'Diminished ovarian reserve + mild OAT', 'ICSI', 'active_treatment'
    ) RETURNING id
  `));

  const couple4Id = id(await db.execute(sql`
    INSERT INTO mch_couples (
      org_id, branch_id, couple_number, female_name, female_age, female_amh,
      female_afc, female_bmi, male_name, male_age, male_semen_count, male_semen_motility,
      married_years, infertility_years, infertility_type,
      primary_diagnosis, treatment_plan, status
    ) VALUES (
      1, 1, 'CPL-DEMO-004', 'Fatima Sheikh', 34, 3.2, 12, 24.0,
      'Ahmed Sheikh', 36, 52.00, 48.00,
      7, 4, 'primary', 'PCOS with anovulation', 'IVF', 'pregnant'
    ) RETURNING id
  `));

  id(await db.execute(sql`
    INSERT INTO mch_couples (
      org_id, branch_id, couple_number, female_name, female_age, female_amh,
      male_name, male_age, married_years, infertility_years, infertility_type,
      primary_diagnosis, treatment_plan, status
    ) VALUES (
      1, 1, 'CPL-DEMO-005', 'Neha Joshi', 28, 5.6,
      'Amit Joshi', 30, 3, 1, 'primary',
      'Male factor — moderate oligospermia', 'IUI', 'evaluation'
    ) RETURNING id
  `));

  let cycle1Id: number | undefined;
  if (couple1Id) {
    cycle1Id = id(await db.execute(sql`
      INSERT INTO mch_fertility_cycles (
        org_id, branch_id, couple_id, cycle_number, cycle_type, protocol,
        cycle_attempt, start_date, trigger_date, retrieval_date, transfer_date, status
      ) VALUES (
        1, 1, ${couple1Id}, 'CYC-DEMO-001', 'IVF', 'Antagonist',
        1, CURRENT_DATE - 28, CURRENT_DATE - 16, CURRENT_DATE - 14,
        CURRENT_DATE - 9, 'active'
      ) RETURNING id
    `));

    if (cycle1Id) {
      const stimDays = [
        { day: 2, endo: 5.2, e2: 45, lh: 3.1, p4: 0.4, notes: "Gonal-F 225 IU started" },
        { day: 5, endo: 6.8, e2: 185, lh: 2.8, p4: 0.5, notes: "Lead follicle 12mm, Cetrotide added" },
        { day: 7, endo: 8.1, e2: 520, lh: 2.5, p4: 0.6, notes: "3 follicles >14mm" },
        { day: 9, endo: 9.4, e2: 1280, lh: 3.2, p4: 0.7, notes: "5 follicles 16-18mm, trigger planned" },
        { day: 10, endo: 10.2, e2: 1850, lh: 2.9, p4: 0.8, notes: "Trigger: Ovidrel 250mcg at 22:00" },
        { day: 12, endo: 10.5, e2: 2100, lh: 42.0, p4: 1.2, notes: "Retrieval day — 8 oocytes collected" },
      ];
      for (const s of stimDays) {
        await db.execute(sql`
          INSERT INTO mch_stimulation_monitoring (
            cycle_id, day_of_cycle, scan_date, endometrial_thickness,
            e2_pg_ml, lh_miu_ml, progesterone, notes
          ) VALUES (
            ${cycle1Id}, ${s.day}, ${daysAgo(28 - s.day)},
            ${s.endo}, ${s.e2}, ${s.lh}, ${s.p4}, ${s.notes}
          )
        `);
      }

      await db.execute(sql`
        INSERT INTO mch_embryology (
          cycle_id, retrieval_date, total_oocytes_retrieved, mii_oocytes, mi_oocytes,
          gv_oocytes, fertilization_method, oocytes_inseminated, day1_2pn,
          day3_embryos, day5_blastocysts, transferred_embryos, frozen_embryos,
          transferred_grade, lab_notes
        ) VALUES (
          ${cycle1Id}, CURRENT_DATE - 14, 8, 6, 1, 1, 'ICSI', 6, 5, 4, 3, 1, 2,
          ${JSON.stringify([{ grade: "4AA", stage: "expanded blast" }])}::jsonb,
          'Single ET day 5 — 4AA blastocyst. 2 embryos vitrified (3BB, 3AB). Good cohort quality.'
        )
      `);

      await db.execute(sql`
        INSERT INTO mch_cryopreservation (
          org_id, couple_id, cycle_id, sample_type, sample_count, grade,
          tank_id, cane_position, storage_date, consent_until, notes
        ) VALUES
          (1, ${couple1Id}, ${cycle1Id}, 'embryo', 1, '3BB', 'TANK-A2', 'C3-P5',
           CURRENT_DATE - 9, CURRENT_DATE + 1826, 'Vitrified day-5 blastocyst, good survival expected'),
          (1, ${couple1Id}, ${cycle1Id}, 'embryo', 1, '3AB', 'TANK-A2', 'C3-P6',
           CURRENT_DATE - 9, CURRENT_DATE + 1826, 'Vitrified day-5 blastocyst')
      `);
    }
  }

  let cycle2Id: number | undefined;
  if (couple2Id) {
    cycle2Id = id(await db.execute(sql`
      INSERT INTO mch_fertility_cycles (
        org_id, branch_id, couple_id, cycle_number, cycle_type, protocol,
        cycle_attempt, start_date, status
      ) VALUES (
        1, 1, ${couple2Id}, 'CYC-DEMO-002', 'IUI', 'Letrozole + trigger',
        2, CURRENT_DATE - 10, 'active'
      ) RETURNING id
    `));

    if (cycle2Id) {
      await db.execute(sql`
        INSERT INTO mch_stimulation_monitoring (
          cycle_id, day_of_cycle, scan_date, endometrial_thickness, notes
        ) VALUES
          (${cycle2Id}, 3, CURRENT_DATE - 7, 4.5, 'Letrozole 5mg D3-7 started'),
          (${cycle2Id}, 10, CURRENT_DATE - 0, 8.2, 'Dominant follicle 18mm right ovary, trigger tonight')
      `);
    }
  }

  let cycle3Id: number | undefined;
  if (couple3Id) {
    cycle3Id = id(await db.execute(sql`
      INSERT INTO mch_fertility_cycles (
        org_id, branch_id, couple_id, cycle_number, cycle_type, protocol,
        cycle_attempt, start_date, trigger_date, retrieval_date, status, outcome,
        beta_hcg_value, beta_hcg_date
      ) VALUES (
        1, 1, ${couple3Id}, 'CYC-DEMO-003', 'ICSI', 'Long agonist',
        1, CURRENT_DATE - 60, CURRENT_DATE - 48, CURRENT_DATE - 46,
        'completed', 'negative', 2.1, CURRENT_DATE - 32
      ) RETURNING id
    `));

    if (cycle3Id) {
      await db.execute(sql`
        INSERT INTO mch_embryology (
          cycle_id, retrieval_date, total_oocytes_retrieved, mii_oocytes, mi_oocytes,
          gv_oocytes, fertilization_method, oocytes_inseminated, day1_2pn,
          day3_embryos, day5_blastocysts, transferred_embryos, frozen_embryos, lab_notes
        ) VALUES (
          ${cycle3Id}, CURRENT_DATE - 46, 4, 3, 0, 1, 'ICSI', 3, 2, 2, 1, 1, 0,
          'Poor responder. Single blast transfer day 5. Beta hCG negative. Counsel for donor oocyte.'
        )
      `);
    }

    id(await db.execute(sql`
      INSERT INTO mch_fertility_cycles (
        org_id, branch_id, couple_id, cycle_number, cycle_type, protocol,
        cycle_attempt, start_date, status
      ) VALUES (
        1, 1, ${couple3Id}, 'CYC-DEMO-004', 'FET', 'HRT prep',
        2, CURRENT_DATE - 5, 'active'
      ) RETURNING id
    `));
  }

  let cycle4Id: number | undefined;
  if (couple4Id) {
    cycle4Id = id(await db.execute(sql`
      INSERT INTO mch_fertility_cycles (
        org_id, branch_id, couple_id, cycle_number, cycle_type, protocol,
        cycle_attempt, start_date, trigger_date, retrieval_date, transfer_date,
        status, outcome, beta_hcg_value, beta_hcg_date
      ) VALUES (
        1, 1, ${couple4Id}, 'CYC-DEMO-005', 'IVF', 'Antagonist',
        1, CURRENT_DATE - 90, CURRENT_DATE - 78, CURRENT_DATE - 76, CURRENT_DATE - 71,
        'completed', 'positive', 385.0, CURRENT_DATE - 58
      ) RETURNING id
    `));

    if (cycle4Id) {
      await db.execute(sql`
        INSERT INTO mch_embryology (
          cycle_id, retrieval_date, total_oocytes_retrieved, mii_oocytes, mi_oocytes,
          gv_oocytes, fertilization_method, oocytes_inseminated, day1_2pn,
          day3_embryos, day5_blastocysts, transferred_embryos, frozen_embryos, lab_notes
        ) VALUES (
          ${cycle4Id}, CURRENT_DATE - 76, 12, 10, 1, 1, 'IVF', 10, 8, 7, 5, 2, 3,
          'Excellent response. Dual blast transfer (4AA + 4AB). 3 vitrified. Beta positive day 14.'
        )
      `);

      await db.execute(sql`
        INSERT INTO mch_cryopreservation (
          org_id, couple_id, cycle_id, sample_type, sample_count, grade,
          tank_id, cane_position, storage_date, consent_until, notes
        ) VALUES
          (1, ${couple4Id}, ${cycle4Id}, 'embryo', 1, '4BA', 'TANK-B1', 'C1-P2',
           CURRENT_DATE - 71, CURRENT_DATE + 1826, 'Vitrified day-5'),
          (1, ${couple4Id}, ${cycle4Id}, 'embryo', 1, '3BB', 'TANK-B1', 'C1-P3',
           CURRENT_DATE - 71, CURRENT_DATE + 1826, 'Vitrified day-5'),
          (1, ${couple4Id}, ${cycle4Id}, 'embryo', 1, '3BC', 'TANK-B1', 'C1-P4',
           CURRENT_DATE - 71, CURRENT_DATE + 1826, 'Vitrified day-5, fair quality')
      `);
    }
  }

  await db.execute(sql`
    INSERT INTO mch_cryopreservation (
      org_id, sample_type, sample_count, grade, tank_id, cane_position,
      storage_date, consent_until, status, notes
    ) VALUES
      (1, 'sperm', 3, NULL, 'TANK-S1', 'C2-P1',
       CURRENT_DATE - 120, CURRENT_DATE + 730, 'stored', 'Donor sperm — fertility preservation pre-chemo'),
      (1, 'oocyte', 6, 'MII', 'TANK-O1', 'C5-P1',
       CURRENT_DATE - 200, CURRENT_DATE + 3650, 'stored', 'Social egg freezing, patient age 28')
  `);

  const preg1Id = id(await db.execute(sql`
    INSERT INTO mch_pregnancies (
      org_id, branch_id, pregnancy_number, mother_name, couple_id, cycle_id,
      conception_method, lmp, edd, gravida, para, blood_group, rh_factor,
      risk_category, status
    ) VALUES (
      1, 1, 'PRG-DEMO-001', 'Priya Sharma', NULL, NULL, 'spontaneous',
      CURRENT_DATE - 196, CURRENT_DATE + 84, 3, 1, 'B', '+',
      'low', 'active'
    ) RETURNING id
  `));

  let preg2Id: number | undefined;
  if (couple4Id && cycle4Id) {
    preg2Id = id(await db.execute(sql`
      INSERT INTO mch_pregnancies (
        org_id, branch_id, pregnancy_number, mother_name, couple_id, cycle_id,
        conception_method, lmp, edd, gravida, para, blood_group, rh_factor,
        multiple_gestation, fetus_count, risk_category, risk_factors, status
      ) VALUES (
        1, 1, 'PRG-DEMO-002', 'Fatima Sheikh', ${couple4Id}, ${cycle4Id}, 'IVF',
        CURRENT_DATE - 84, CURRENT_DATE + 196, 1, 0, 'A', '+',
        TRUE, 2, 'high',
        ${JSON.stringify(["IVF conception", "Dichorionic twin pregnancy", "PCOS", "Primigravida"])}::jsonb,
        'active'
      ) RETURNING id
    `));
  }

  const preg3Id = id(await db.execute(sql`
    INSERT INTO mch_pregnancies (
      org_id, branch_id, pregnancy_number, mother_name,
      conception_method, lmp, edd, gravida, para, living_children, abortions,
      blood_group, rh_factor, risk_category, risk_factors, status
    ) VALUES (
      1, 1, 'PRG-DEMO-003', 'Kavitha Nair',
      'spontaneous', CURRENT_DATE - 259, CURRENT_DATE + 21, 4, 2, 2, 1,
      'O', '-', 'high',
      ${JSON.stringify(["Rh-negative", "Previous miscarriage", "Grand multigravida", "Gestational diabetes previous pregnancy"])}::jsonb,
      'active'
    ) RETURNING id
  `));

  const preg4Id = id(await db.execute(sql`
    INSERT INTO mch_pregnancies (
      org_id, branch_id, pregnancy_number, mother_name,
      conception_method, lmp, edd, gravida, para, living_children,
      blood_group, rh_factor, risk_category, status, outcome, delivery_date
    ) VALUES (
      1, 1, 'PRG-DEMO-004', 'Meera Patel',
      'spontaneous', CURRENT_DATE - 280, CURRENT_DATE - 5, 2, 1, 1,
      'A', '+', 'low', 'delivered', 'live_birth', CURRENT_DATE - 5
    ) RETURNING id
  `));

  const preg5Id = id(await db.execute(sql`
    INSERT INTO mch_pregnancies (
      org_id, branch_id, pregnancy_number, mother_name,
      conception_method, lmp, edd, gravida, para,
      blood_group, rh_factor, risk_category, risk_factors, status, outcome, delivery_date
    ) VALUES (
      1, 1, 'PRG-DEMO-005', 'Sunita Devi',
      'spontaneous', CURRENT_DATE - 235, CURRENT_DATE + 2, 3, 2,
      'AB', '+', 'high',
      ${JSON.stringify(["Preterm labour history", "Previous LSCS", "Preeclampsia risk"])}::jsonb,
      'delivered', 'live_birth', CURRENT_DATE - 2
    ) RETURNING id
  `));

  id(await db.execute(sql`
    INSERT INTO mch_pregnancies (
      org_id, branch_id, pregnancy_number, mother_name,
      conception_method, lmp, edd, gravida, para, living_children,
      blood_group, rh_factor, risk_category, status
    ) VALUES (
      1, 1, 'PRG-DEMO-006', 'Lakshmi Iyer',
      'spontaneous', CURRENT_DATE - 56, CURRENT_DATE + 224, 1, 0, 0,
      'B', '+', 'low', 'active'
    ) RETURNING id
  `));

  if (preg1Id) {
    const ancVisits = [
      { num: 1, daysAgo: 112, ga: 12, wt: 58.5, sys: 110, dia: 72, fh: null, fhr: null, pres: null,
        complaint: "Mild morning sickness, fatigue", finding: "Uterus 12-week size. Booking bloods ordered." },
      { num: 2, daysAgo: 84, ga: 16, wt: 60.2, sys: 112, dia: 74, fh: 14, fhr: 150, pres: null,
        complaint: "Nausea improving, first movements felt", finding: "FHR doppler 150 bpm. NT scan normal." },
      { num: 3, daysAgo: 56, ga: 20, wt: 62.0, sys: 116, dia: 76, fh: 20, fhr: 148, pres: "cephalic",
        complaint: "Regular fetal movements, back pain", finding: "Anomaly scan normal. All parameters within range." },
      { num: 4, daysAgo: 28, ga: 24, wt: 64.5, sys: 118, dia: 78, fh: 24, fhr: 144, pres: "cephalic",
        complaint: "Good fetal movements, occasional heartburn", finding: "OGTT normal. Fundal height appropriate for dates." },
      { num: 5, daysAgo: 0, ga: 28, wt: 66.8, sys: 120, dia: 80, fh: 28, fhr: 142, pres: "cephalic",
        complaint: "Active fetal movements, mild pedal edema", finding: "Growth scan normal. Iron supplementation continued." },
    ];
    for (const v of ancVisits) {
      await db.execute(sql`
        INSERT INTO mch_anc_visits (
          pregnancy_id, visit_number, visit_date, gestational_age_weeks,
          weight_kg, bp_systolic, bp_diastolic, fundal_height_cm, fetal_heart_rate,
          presentation, complaints, examination_findings
        ) VALUES (
          ${preg1Id}, ${v.num}, ${daysAgo(v.daysAgo)}, ${v.ga},
          ${v.wt}, ${v.sys}, ${v.dia}, ${v.fh}, ${v.fhr},
          ${v.pres}, ${v.complaint}, ${v.finding}
        )
      `);
    }

    const invs = [
      { test: "CBC", cat: "Hematology", ordDays: 112, resDays: 110, val: "Hb 11.8", unit: "g/dL", ref: "11.0-14.0", abnormal: null, status: "completed" },
      { test: "Blood Group & Rh", cat: "Hematology", ordDays: 112, resDays: 110, val: "B Positive", unit: null, ref: null, abnormal: null, status: "completed" },
      { test: "TSH", cat: "Endocrine", ordDays: 112, resDays: 110, val: "2.1", unit: "mIU/L", ref: "0.5-4.5", abnormal: null, status: "completed" },
      { test: "HIV", cat: "Serology", ordDays: 112, resDays: 109, val: "Non-reactive", unit: null, ref: null, abnormal: null, status: "completed" },
      { test: "HBsAg", cat: "Serology", ordDays: 112, resDays: 109, val: "Negative", unit: null, ref: null, abnormal: null, status: "completed" },
      { test: "VDRL", cat: "Serology", ordDays: 112, resDays: 109, val: "Non-reactive", unit: null, ref: null, abnormal: null, status: "completed" },
      { test: "Rubella IgG", cat: "Serology", ordDays: 112, resDays: 109, val: "Immune", unit: null, ref: null, abnormal: null, status: "completed" },
      { test: "Urine R/M", cat: "Urine", ordDays: 112, resDays: 111, val: "Normal", unit: null, ref: null, abnormal: null, status: "completed" },
      { test: "Fasting Blood Sugar", cat: "Biochemistry", ordDays: 112, resDays: 110, val: "86", unit: "mg/dL", ref: "70-100", abnormal: null, status: "completed" },
      { test: "NT Scan", cat: "Imaging", ordDays: 84, resDays: 82, val: "1.2mm — Low risk", unit: "mm", ref: "<3.5", abnormal: null, status: "completed" },
      { test: "OGTT (75g)", cat: "Biochemistry", ordDays: 28, resDays: 26, val: "Fasting 82, 1h 138, 2h 112", unit: "mg/dL", ref: "F<92, 1h<180, 2h<153", abnormal: null, status: "completed" },
      { test: "Growth Scan (28wk)", cat: "Imaging", ordDays: 0, resDays: null, val: null, unit: null, ref: null, abnormal: null, status: "ordered" },
    ];
    for (const inv of invs) {
      await db.execute(sql`
        INSERT INTO mch_investigations (
          pregnancy_id, test_name, test_category, ordered_date, result_date,
          result_value, result_unit, reference_range, abnormal_flag, status
        ) VALUES (
          ${preg1Id}, ${inv.test}, ${inv.cat},
          ${daysAgo(inv.ordDays)},
          ${inv.resDays != null ? daysAgo(inv.resDays) : sql`NULL`},
          ${inv.val}, ${inv.unit}, ${inv.ref}, ${inv.abnormal}, ${inv.status}
        )
      `);
    }

    const kickData = [
      { daysAgo: 5, time: "08:30", kicks: 10, dur: 45, notes: "Active after breakfast" },
      { daysAgo: 4, time: "09:15", kicks: 12, dur: 38, notes: "Good morning movements" },
      { daysAgo: 3, time: "20:00", kicks: 8, dur: 55, notes: "Evening session, slower" },
      { daysAgo: 2, time: "08:00", kicks: 10, dur: 42, notes: null },
      { daysAgo: 1, time: "09:00", kicks: 11, dur: 35, notes: "Very active today" },
      { daysAgo: 0, time: "08:45", kicks: 9, dur: 48, notes: null },
    ];
    for (const k of kickData) {
      await db.execute(sql`
        INSERT INTO mch_kick_counts (
          pregnancy_id, log_date, log_time, kicks_count, duration_minutes, notes
        ) VALUES (
          ${preg1Id}, ${daysAgo(k.daysAgo)}, ${k.time}::time,
          ${k.kicks}, ${k.dur}, ${k.notes}
        )
      `);
    }

    await db.execute(sql`
      INSERT INTO mch_birth_plans (
        pregnancy_id, delivery_mode_preference, pain_management_preference,
        birth_companion, music_lighting_prefs, cord_clamping_preference,
        breastfeeding_preference, special_requests, consent_signed, consent_signed_at
      ) VALUES (
        ${preg1Id}, 'normal_vaginal', 'Epidural if needed, start without',
        'Husband — Raj', 'Soft devotional music, dim lighting',
        'Delayed (1-3 min)', 'Skin-to-skin + early BF',
        'No episiotomy unless medically necessary. Prefer delayed cord clamping.', TRUE, ${daysAgo(7)}
      )
    `);

    const bagItems = [
      { item: "Hospital file & ID documents", cat: "Documents", order: 1, packed: true },
      { item: "Insurance / TPA card", cat: "Documents", order: 2, packed: true },
      { item: "Birth plan printout", cat: "Documents", order: 3, packed: true },
      { item: "Comfortable nightgowns (3)", cat: "Mother", order: 4, packed: true },
      { item: "Nursing bras (2)", cat: "Mother", order: 5, packed: true },
      { item: "Maternity pads", cat: "Mother", order: 6, packed: true },
      { item: "Toiletries bag", cat: "Mother", order: 7, packed: false },
      { item: "Slippers / flip-flops", cat: "Mother", order: 8, packed: true },
      { item: "Snacks & water bottle", cat: "Mother", order: 9, packed: false },
      { item: "Phone charger", cat: "Mother", order: 10, packed: false },
      { item: "Newborn onesies (4)", cat: "Baby", order: 11, packed: true },
      { item: "Receiving blankets (2)", cat: "Baby", order: 12, packed: true },
      { item: "Baby cap & socks", cat: "Baby", order: 13, packed: true },
      { item: "Diapers (newborn size)", cat: "Baby", order: 14, packed: true },
      { item: "Car seat for discharge", cat: "Baby", order: 15, packed: false },
    ];
    for (const b of bagItems) {
      await db.execute(sql`
        INSERT INTO mch_bag_checklist (
          pregnancy_id, item_name, category, display_order, packed,
          packed_at
        ) VALUES (
          ${preg1Id}, ${b.item}, ${b.cat}, ${b.order}, ${b.packed},
          ${b.packed ? sql`NOW() - INTERVAL '3 days'` : sql`NULL`}
        )
      `);
    }
  }

  if (preg2Id) {
    const ancVisits2 = [
      { num: 1, daysAgo: 28, ga: 8, wt: 68.0, sys: 122, dia: 80, fh: null, fhr: null, pres: null,
        complaint: "Nausea, breast tenderness", finding: "Dating scan confirms DCDA twins. FHR 1: 165, FHR 2: 158 bpm." },
      { num: 2, daysAgo: 0, ga: 12, wt: 69.5, sys: 124, dia: 82, fh: null, fhr: null, pres: null,
        complaint: "Severe morning sickness, on ondansetron", finding: "NT scan: Twin A 1.3mm, Twin B 1.1mm — both low risk. Booking bloods sent." },
    ];
    for (const v of ancVisits2) {
      await db.execute(sql`
        INSERT INTO mch_anc_visits (
          pregnancy_id, visit_number, visit_date, gestational_age_weeks,
          weight_kg, bp_systolic, bp_diastolic, fundal_height_cm, fetal_heart_rate,
          presentation, complaints, examination_findings
        ) VALUES (
          ${preg2Id}, ${v.num}, ${daysAgo(v.daysAgo)}, ${v.ga},
          ${v.wt}, ${v.sys}, ${v.dia}, ${v.fh}, ${v.fhr},
          ${v.pres}, ${v.complaint}, ${v.finding}
        )
      `);
    }
  }

  if (preg3Id) {
    const ancVisits3 = [
      { num: 1, daysAgo: 175, ga: 12, wt: 72.0, sys: 118, dia: 78, fh: null, fhr: 155, pres: null,
        complaint: "Previous GDM, requesting early screening", finding: "High-risk booking. Anti-D at 28 & 34wk planned. Indirect Coombs negative." },
      { num: 2, daysAgo: 147, ga: 16, wt: 73.5, sys: 120, dia: 78, fh: 16, fhr: 148, pres: null,
        complaint: "Mild heartburn, fetal movements noted", finding: "Growth appropriate. HbA1c 5.4%." },
      { num: 3, daysAgo: 119, ga: 20, wt: 75.8, sys: 124, dia: 80, fh: 21, fhr: 146, pres: "cephalic",
        complaint: "Occasional Braxton Hicks", finding: "Anomaly scan normal. Cervical length 35mm." },
      { num: 4, daysAgo: 91, ga: 24, wt: 78.0, sys: 128, dia: 82, fh: 25, fhr: 142, pres: "cephalic",
        complaint: "Swollen feet, back pain worsening", finding: "OGTT: Fasting 95, 1h 182 — GDM diagnosed. Diet + metformin started." },
      { num: 5, daysAgo: 63, ga: 28, wt: 80.2, sys: 132, dia: 84, fh: 29, fhr: 140, pres: "cephalic",
        complaint: "Sugars better with diet, mild ankle edema", finding: "Anti-D 300mcg given. Growth scan normal. Insulin not yet needed." },
      { num: 6, daysAgo: 35, ga: 32, wt: 82.5, sys: 134, dia: 86, fh: 32, fhr: 138, pres: "cephalic",
        complaint: "Increasing edema, headaches starting", finding: "BP trending up — 134/86. Urine protein trace. Close monitoring. Growth scan: EFW 1.8kg." },
      { num: 7, daysAgo: 14, ga: 35, wt: 84.0, sys: 138, dia: 88, fh: 34, fhr: 136, pres: "cephalic",
        complaint: "Persistent headache, visual spots reported", finding: "BP 138/88, protein 1+. Mild preeclampsia. GBS swab taken. Plan: admit if BP > 140/90." },
      { num: 8, daysAgo: 0, ga: 37, wt: 85.2, sys: 136, dia: 86, fh: 36, fhr: 140, pres: "cephalic",
        complaint: "Headaches resolved with labetalol, good movements", finding: "BP controlled on labetalol 100mg BD. Growth scan EFW 2.8kg. Plan: induce at 38wk if stable." },
    ];
    for (const v of ancVisits3) {
      await db.execute(sql`
        INSERT INTO mch_anc_visits (
          pregnancy_id, visit_number, visit_date, gestational_age_weeks,
          weight_kg, bp_systolic, bp_diastolic, fundal_height_cm, fetal_heart_rate,
          presentation, complaints, examination_findings
        ) VALUES (
          ${preg3Id}, ${v.num}, ${daysAgo(v.daysAgo)}, ${v.ga},
          ${v.wt}, ${v.sys}, ${v.dia}, ${v.fh}, ${v.fhr},
          ${v.pres}, ${v.complaint}, ${v.finding}
        )
      `);
    }

    const invs3 = [
      { test: "CBC", cat: "Hematology", ordDays: 175, resDays: 173, val: "Hb 10.2", unit: "g/dL", ref: "11.0-14.0", abnormal: "low", status: "completed" },
      { test: "Indirect Coombs", cat: "Hematology", ordDays: 175, resDays: 173, val: "Negative", unit: null, ref: null, abnormal: null, status: "completed" },
      { test: "HbA1c", cat: "Biochemistry", ordDays: 147, resDays: 145, val: "5.4", unit: "%", ref: "<5.7", abnormal: null, status: "completed" },
      { test: "OGTT (75g)", cat: "Biochemistry", ordDays: 91, resDays: 89, val: "Fasting 95, 1h 182, 2h 158", unit: "mg/dL", ref: "F<92, 1h<180, 2h<153", abnormal: "high", status: "completed" },
      { test: "Anti-D Administration", cat: "Immunology", ordDays: 63, resDays: 63, val: "300mcg IM given", unit: null, ref: null, abnormal: null, status: "completed" },
      { test: "GBS Swab", cat: "Microbiology", ordDays: 14, resDays: 12, val: "Positive", unit: null, ref: null, abnormal: "positive", status: "completed" },
      { test: "CBC (repeat)", cat: "Hematology", ordDays: 0, resDays: null, val: null, unit: null, ref: null, abnormal: null, status: "ordered" },
    ];
    for (const inv of invs3) {
      await db.execute(sql`
        INSERT INTO mch_investigations (
          pregnancy_id, test_name, test_category, ordered_date, result_date,
          result_value, result_unit, reference_range, abnormal_flag, status
        ) VALUES (
          ${preg3Id}, ${inv.test}, ${inv.cat},
          ${daysAgo(inv.ordDays)},
          ${inv.resDays != null ? daysAgo(inv.resDays) : sql`NULL`},
          ${inv.val}, ${inv.unit}, ${inv.ref}, ${inv.abnormal}, ${inv.status}
        )
      `);
    }

    const kicks3 = [
      { daysAgo: 7, time: "07:00", kicks: 10, dur: 60, notes: "Took longer today" },
      { daysAgo: 6, time: "08:00", kicks: 12, dur: 40, notes: null },
      { daysAgo: 5, time: "19:30", kicks: 10, dur: 52, notes: "Evening count" },
      { daysAgo: 4, time: "07:30", kicks: 8, dur: 70, notes: "Sluggish — called nurse, reassured" },
      { daysAgo: 3, time: "08:00", kicks: 11, dur: 35, notes: "Good movement" },
      { daysAgo: 2, time: "09:00", kicks: 10, dur: 45, notes: null },
      { daysAgo: 1, time: "07:45", kicks: 14, dur: 30, notes: "Very active" },
      { daysAgo: 0, time: "08:15", kicks: 10, dur: 43, notes: null },
    ];
    for (const k of kicks3) {
      await db.execute(sql`
        INSERT INTO mch_kick_counts (
          pregnancy_id, log_date, log_time, kicks_count, duration_minutes, notes
        ) VALUES (
          ${preg3Id}, ${daysAgo(k.daysAgo)}, ${k.time}::time,
          ${k.kicks}, ${k.dur}, ${k.notes}
        )
      `);
    }

    const contractions3 = [
      { daysAgo: 3, hoursAgo: 72, dur: 25, intensity: "mild", notes: "Braxton Hicks — irregular" },
      { daysAgo: 3, hoursAgo: 71, dur: 20, intensity: "mild", notes: null },
      { daysAgo: 1, hoursAgo: 30, dur: 30, intensity: "mild", notes: "Getting more regular" },
      { daysAgo: 1, hoursAgo: 29, dur: 35, intensity: "moderate", notes: null },
      { daysAgo: 1, hoursAgo: 28, dur: 30, intensity: "moderate", notes: "Every 15 minutes now" },
    ];
    for (const c of contractions3) {
      await db.execute(sql`
        INSERT INTO mch_contractions (
          pregnancy_id, logged_at, duration_seconds, intensity, notes
        ) VALUES (
          ${preg3Id}, ${hoursAgo(c.hoursAgo)},
          ${c.dur}, ${c.intensity}, ${c.notes}
        )
      `);
    }
  }

  let labor1Id: number | undefined;
  if (preg4Id) {
    labor1Id = id(await db.execute(sql`
      INSERT INTO mch_labor_records (
        pregnancy_id, admission_date, labor_onset, stage,
        cervix_dilation_cm, effacement_pct, station, membrane_status,
        delivery_mode, delivery_time, perineal_status, blood_loss_ml, notes
      ) VALUES (
        ${preg4Id}, NOW() - INTERVAL '5 days 14 hours', 'spontaneous', 'fourth',
        10, 100, '+2', 'ruptured',
        'normal_vaginal', NOW() - INTERVAL '5 days 2 hours',
        'Intact', 250, 'Smooth delivery. Active management of third stage. Placenta complete.'
      ) RETURNING id
    `));

    if (labor1Id) {
      const partoEntries = [
        { hoursAgo: 134, cervix: 3, station: "-3", contr: 2, contrDur: 25, fhr: 145, pulse: 82, sys: 118, dia: 76, temp: 36.8, notes: "Admission. Membranes intact." },
        { hoursAgo: 132, cervix: 4, station: "-2", contr: 3, contrDur: 30, fhr: 148, pulse: 85, sys: 120, dia: 78, temp: 36.7, notes: "ARM done. Clear liquor." },
        { hoursAgo: 130, cervix: 5, station: "-2", contr: 3, contrDur: 35, fhr: 142, pulse: 88, sys: 122, dia: 80, temp: 36.8, notes: "Good progress." },
        { hoursAgo: 128, cervix: 6, station: "-1", contr: 4, contrDur: 40, fhr: 140, pulse: 90, sys: 120, dia: 78, temp: 36.9, notes: "Epidural placed." },
        { hoursAgo: 126, cervix: 7, station: "-1", contr: 4, contrDur: 40, fhr: 138, pulse: 86, sys: 116, dia: 74, temp: 36.8, notes: "Pain controlled." },
        { hoursAgo: 124, cervix: 8, station: "0", contr: 4, contrDur: 45, fhr: 144, pulse: 88, sys: 118, dia: 76, temp: 36.9, notes: "Vertex at spines." },
        { hoursAgo: 123, cervix: 9, station: "+1", contr: 5, contrDur: 45, fhr: 148, pulse: 92, sys: 122, dia: 80, temp: 37.0, notes: "Transition phase." },
        { hoursAgo: 122, cervix: 10, station: "+2", contr: 5, contrDur: 50, fhr: 152, pulse: 95, sys: 124, dia: 82, temp: 37.0, notes: "Fully dilated. Pushing commenced." },
      ];
      for (const p of partoEntries) {
        await db.execute(sql`
          INSERT INTO mch_partograph_entries (
            labor_id, recorded_at, cervix_dilation_cm, descent_station,
            contractions_per_10min, contraction_duration_seconds,
            fetal_heart_rate, maternal_pulse, maternal_bp_systolic,
            maternal_bp_diastolic, temperature, notes
          ) VALUES (
            ${labor1Id}, ${hoursAgo(p.hoursAgo)},
            ${p.cervix}, ${p.station}, ${p.contr}, ${p.contrDur},
            ${p.fhr}, ${p.pulse}, ${p.sys}, ${p.dia}, ${p.temp}, ${p.notes}
          )
        `);
      }
    }
  }

  let labor2Id: number | undefined;
  if (preg5Id) {
    labor2Id = id(await db.execute(sql`
      INSERT INTO mch_labor_records (
        pregnancy_id, admission_date, labor_onset, stage,
        cervix_dilation_cm, membrane_status, delivery_mode,
        delivery_time, blood_loss_ml, complications, notes
      ) VALUES (
        ${preg5Id}, NOW() - INTERVAL '2 days 8 hours', 'induced', 'fourth',
        10, 'ruptured', 'emergency_lscs',
        NOW() - INTERVAL '2 days 1 hour',
        800, 'Failed induction → fetal distress at 7cm → emergency LSCS',
        'Category 2 LSCS under GA. Baby delivered in good condition. PPH managed with uterotonics.'
      ) RETURNING id
    `));

    if (labor2Id) {
      const partoEntries2 = [
        { hoursAgo: 56, cervix: 1, station: "-3", contr: 0, contrDur: null, fhr: 142, pulse: 80, sys: 136, dia: 88, temp: 36.8, notes: "Induction: Foley catheter placed + misoprostol 25mcg" },
        { hoursAgo: 52, cervix: 2, station: "-3", contr: 1, contrDur: 20, fhr: 145, pulse: 84, sys: 138, dia: 86, temp: 36.9, notes: "Foley fell out. Mild contractions." },
        { hoursAgo: 48, cervix: 3, station: "-2", contr: 2, contrDur: 25, fhr: 148, pulse: 88, sys: 140, dia: 90, temp: 36.8, notes: "ARM done — clear. Syntocinon started." },
        { hoursAgo: 44, cervix: 5, station: "-2", contr: 3, contrDur: 35, fhr: 155, pulse: 92, sys: 142, dia: 88, temp: 37.0, notes: "Good progress, BP high — labetalol IV." },
        { hoursAgo: 40, cervix: 7, station: "-1", contr: 4, contrDur: 40, fhr: 170, pulse: 98, sys: 148, dia: 92, temp: 37.1, notes: "Tachycardia 170. Left lateral. O2. Category 2 LSCS called." },
      ];
      for (const p of partoEntries2) {
        await db.execute(sql`
          INSERT INTO mch_partograph_entries (
            labor_id, recorded_at, cervix_dilation_cm, descent_station,
            contractions_per_10min, contraction_duration_seconds,
            fetal_heart_rate, maternal_pulse, maternal_bp_systolic,
            maternal_bp_diastolic, temperature, notes
          ) VALUES (
            ${labor2Id}, ${hoursAgo(p.hoursAgo)},
            ${p.cervix}, ${p.station}, ${p.contr}, ${p.contrDur},
            ${p.fhr}, ${p.pulse}, ${p.sys}, ${p.dia}, ${p.temp}, ${p.notes}
          )
        `);
      }
    }
  }

  const nb1Id = id(await db.execute(sql`
    INSERT INTO mch_newborns (
      org_id, branch_id, pregnancy_id, labor_id, newborn_number, mother_name,
      birth_datetime, sex, birth_weight_g, length_cm, head_circumference_cm,
      apgar_1min, apgar_5min, gestational_age_weeks, delivery_mode,
      breastfeeding_initiated, vitamin_k_given, bcg_given, hep_b_given, opv_given, status
    ) VALUES (
      1, 1, ${preg4Id}, ${labor1Id}, 'NB-DEMO-001', 'Meera Patel',
      NOW() - INTERVAL '5 days', 'female', 3120, 49.5, 34.0,
      8, 9, 39, 'normal_vaginal',
      TRUE, TRUE, TRUE, TRUE, TRUE, 'well'
    ) RETURNING id
  `));

  const nb2Id = id(await db.execute(sql`
    INSERT INTO mch_newborns (
      org_id, branch_id, pregnancy_id, labor_id, newborn_number, mother_name,
      birth_datetime, sex, birth_weight_g, length_cm, head_circumference_cm,
      apgar_1min, apgar_5min, gestational_age_weeks, delivery_mode,
      resuscitation_required, resuscitation_details,
      nicu_admitted, vitamin_k_given, bcg_given, hep_b_given, opv_given, status
    ) VALUES (
      1, 1, ${preg5Id}, ${labor2Id}, 'NB-DEMO-002', 'Sunita Devi',
      NOW() - INTERVAL '2 days', 'male', 1850, 43.0, 30.5,
      5, 7, 33, 'emergency_lscs',
      TRUE, 'Bag-mask ventilation for 2 min. SPO2 improved to 92%. Transferred to NICU.',
      TRUE, TRUE, FALSE, TRUE, FALSE, 'nicu'
    ) RETURNING id
  `));

  const nb3Id = id(await db.execute(sql`
    INSERT INTO mch_newborns (
      org_id, branch_id, newborn_number, mother_name,
      birth_datetime, sex, birth_weight_g, length_cm, head_circumference_cm,
      apgar_1min, apgar_5min, gestational_age_weeks, delivery_mode,
      breastfeeding_initiated, vitamin_k_given, bcg_given, hep_b_given, opv_given,
      status
    ) VALUES (
      1, 1, 'NB-DEMO-003', 'Shalini Gupta',
      NOW() - INTERVAL '45 days', 'male', 3450, 51.0, 35.2,
      9, 9, 40, 'normal_vaginal',
      TRUE, TRUE, TRUE, TRUE, TRUE, 'discharged'
    ) RETURNING id
  `));

  id(await db.execute(sql`
    INSERT INTO mch_newborns (
      org_id, branch_id, newborn_number, mother_name,
      birth_datetime, sex, birth_weight_g, length_cm, head_circumference_cm,
      apgar_1min, apgar_5min, gestational_age_weeks, delivery_mode,
      breastfeeding_initiated, vitamin_k_given, bcg_given, hep_b_given, opv_given,
      status
    ) VALUES (
      1, 1, 'NB-DEMO-004', 'Anjali Verma',
      NOW() - INTERVAL '120 days', 'female', 2980, 48.0, 33.5,
      8, 9, 38, 'assisted_vaginal',
      TRUE, TRUE, TRUE, TRUE, TRUE, 'discharged'
    ) RETURNING id
  `));

  if (nb1Id) {
    for (const v of VACCINE_SCHEDULE) {
      await db.execute(sql`
        INSERT INTO mch_vaccinations (
          org_id, newborn_id, vaccine_code, vaccine_name, dose_number,
          due_date, given_date, route, site, status
        ) VALUES (
          1, ${nb1Id}, ${v.code}, ${v.name}, ${v.dose},
          (NOW() - INTERVAL '5 days')::date + INTERVAL '1 day' * ${v.ageDays},
          ${v.ageDays === 0 ? sql`(NOW() - INTERVAL '5 days')::date` : sql`NULL`},
          ${v.route}, ${v.site},
          CASE WHEN ${v.ageDays} = 0 THEN 'given' ELSE 'scheduled' END
        )
      `);
    }
  }

  if (nb2Id) {
    const nicuId = id(await db.execute(sql`
      INSERT INTO mch_nicu_admissions (
        org_id, branch_id, newborn_id, admission_number, admission_date,
        level, admission_diagnosis, admission_weight_g, gestational_age_weeks,
        ventilator_required, ventilator_mode, surfactant_given,
        iv_fluids_started, antibiotics_started, bed_number, status
      ) VALUES (
        1, 1, ${nb2Id}, 'NICU-DEMO-001', NOW() - INTERVAL '2 days',
        'III', 'Preterm 33wk, RDS, requires CPAP, rule out sepsis', 1850, 33,
        TRUE, 'CPAP 6cmH2O, FiO2 30%', TRUE,
        TRUE, TRUE, 'NICU-04', 'admitted'
      ) RETURNING id
    `));

    if (nicuId) {
      const vitals = [
        { hoursAgo: 46, hr: 162, rr: 65, temp: 36.2, spo2: 88, sys: 48, dia: 28, gluc: 42, bili: 3.2, feed: "NPO", vol: 0, urine: 2, stool: "meconium", notes: "Admission. CPAP started. Surfactant dose 1 given." },
        { hoursAgo: 42, hr: 155, rr: 58, temp: 36.5, spo2: 92, sys: 50, dia: 30, gluc: 55, bili: 4.1, feed: "IV", vol: 0, urine: 3, stool: "none", notes: "Post-surfactant improvement. FiO2 weaned to 25%." },
        { hoursAgo: 36, hr: 148, rr: 52, temp: 36.6, spo2: 94, sys: 52, dia: 32, gluc: 62, bili: 5.8, feed: "EBM", vol: 5, urine: 5, stool: "none", notes: "Started EBM via OGT 2ml/hr. Tolerating." },
        { hoursAgo: 30, hr: 150, rr: 48, temp: 36.7, spo2: 95, sys: 54, dia: 32, gluc: 58, bili: 7.2, feed: "EBM", vol: 8, urine: 8, stool: "meconium", notes: "Increasing feeds. Bilirubin rising — phototherapy started." },
        { hoursAgo: 24, hr: 145, rr: 45, temp: 36.8, spo2: 96, sys: 55, dia: 33, gluc: 65, bili: 8.5, feed: "EBM", vol: 12, urine: 10, stool: "transitional", notes: "Under phototherapy. CPAP weaned to 5cmH2O." },
        { hoursAgo: 18, hr: 148, rr: 42, temp: 36.8, spo2: 97, sys: 54, dia: 32, gluc: 68, bili: 7.8, feed: "EBM", vol: 15, urine: 12, stool: "transitional", notes: "Bilirubin plateau. Blood culture: no growth at 24h." },
        { hoursAgo: 12, hr: 142, rr: 40, temp: 36.9, spo2: 97, sys: 56, dia: 34, gluc: 72, bili: 6.9, feed: "EBM", vol: 20, urine: 15, stool: "yellow", notes: "Improving. Trial off CPAP → nasal prongs O2 0.5L." },
        { hoursAgo: 6, hr: 140, rr: 38, temp: 37.0, spo2: 98, sys: 58, dia: 35, gluc: 75, bili: 5.5, feed: "EBM", vol: 25, urine: 18, stool: "yellow", notes: "Stable on nasal prongs. Feeds advancing well. Plan: wean O2 if maintains SpO2>95%." },
      ];
      for (const v of vitals) {
        await db.execute(sql`
          INSERT INTO mch_nicu_vitals (
            nicu_admission_id, recorded_at, heart_rate, respiratory_rate, temperature,
            spo2, blood_pressure_systolic, blood_pressure_diastolic, blood_glucose,
            bilirubin, feed_type, feed_volume_ml, output_urine_ml, output_stool, notes
          ) VALUES (
            ${nicuId}, ${hoursAgo(v.hoursAgo)},
            ${v.hr}, ${v.rr}, ${v.temp}, ${v.spo2}, ${v.sys}, ${v.dia},
            ${v.gluc}, ${v.bili}, ${v.feed}, ${v.vol}, ${v.urine}, ${v.stool}, ${v.notes}
          )
        `);
      }
    }

    for (const v of VACCINE_SCHEDULE) {
      if (v.ageDays === 0 && v.code === "HEPB1") {
        await db.execute(sql`
          INSERT INTO mch_vaccinations (
            org_id, newborn_id, vaccine_code, vaccine_name, dose_number,
            due_date, given_date, route, site, status
          ) VALUES (
            1, ${nb2Id}, ${v.code}, ${v.name}, ${v.dose},
            (NOW() - INTERVAL '2 days')::date,
            (NOW() - INTERVAL '2 days')::date,
            ${v.route}, ${v.site}, 'given'
          )
        `);
      } else if (v.ageDays === 0) {
        await db.execute(sql`
          INSERT INTO mch_vaccinations (
            org_id, newborn_id, vaccine_code, vaccine_name, dose_number,
            due_date, route, site, status, notes
          ) VALUES (
            1, ${nb2Id}, ${v.code}, ${v.name}, ${v.dose},
            (NOW() - INTERVAL '2 days')::date,
            ${v.route}, ${v.site}, 'deferred',
            'Deferred — NICU admission, clinically unstable'
          )
        `);
      } else {
        await db.execute(sql`
          INSERT INTO mch_vaccinations (
            org_id, newborn_id, vaccine_code, vaccine_name, dose_number,
            due_date, route, site, status
          ) VALUES (
            1, ${nb2Id}, ${v.code}, ${v.name}, ${v.dose},
            (NOW() - INTERVAL '2 days')::date + INTERVAL '1 day' * ${v.ageDays},
            ${v.route}, ${v.site}, 'scheduled'
          )
        `);
      }
    }
  }

  if (nb3Id) {
    for (const v of VACCINE_SCHEDULE) {
      const dueAgeDays = v.ageDays;
      const given = dueAgeDays <= 42;
      await db.execute(sql`
        INSERT INTO mch_vaccinations (
          org_id, newborn_id, vaccine_code, vaccine_name, dose_number,
          due_date, given_date, route, site, status
        ) VALUES (
          1, ${nb3Id}, ${v.code}, ${v.name}, ${v.dose},
          (NOW() - INTERVAL '45 days')::date + INTERVAL '1 day' * ${dueAgeDays},
          ${given ? sql`(NOW() - INTERVAL '45 days')::date + INTERVAL '1 day' * ${dueAgeDays}` : sql`NULL`},
          ${v.route}, ${v.site},
          ${given ? "given" : "scheduled"}
        )
      `);
    }

    const pedVisits = [
      { daysAgo: 38, type: "well_child", ageM: 1, wt: 4.2, len: 54.0, hc: 37.5, wtP: 50, lenP: 55,
        complaint: null, finding: "Normal newborn exam. Weight gain on track. EBF established.", dx: "Healthy newborn", tx: "Continue EBF. Vitamin D 400IU daily." },
      { daysAgo: 14, type: "sick", ageM: 1, wt: 4.5, len: 55.0, hc: 38.0, wtP: 52, lenP: 58,
        complaint: "Stuffy nose for 2 days, mild cough", finding: "Clear rhinorrhea. Chest clear. No fever. Feeding well.", dx: "Viral URTI", tx: "Saline nasal drops. Continue breastfeeding. Follow up if fever or poor feeding." },
    ];
    for (const pv of pedVisits) {
      await db.execute(sql`
        INSERT INTO mch_pediatric_visits (
          org_id, newborn_id, visit_date, visit_type, age_months,
          weight_kg, length_cm, head_circumference_cm,
          weight_percentile, length_percentile,
          complaints, examination_findings, diagnosis, treatment
        ) VALUES (
          1, ${nb3Id}, ${daysAgo(pv.daysAgo)}, ${pv.type}, ${pv.ageM},
          ${pv.wt}, ${pv.len}, ${pv.hc}, ${pv.wtP}, ${pv.lenP},
          ${pv.complaint}, ${pv.finding}, ${pv.dx}, ${pv.tx}
        )
      `);
    }
  }

  const nb4Exists = await db.execute(sql`SELECT id FROM mch_newborns WHERE newborn_number='NB-DEMO-004' AND org_id=1 LIMIT 1`);
  const nb4Id = asRows<{ id: number }>(nb4Exists)[0]?.id;
  if (nb4Id) {
    for (const v of VACCINE_SCHEDULE) {
      const dueAgeDays = v.ageDays;
      const given = dueAgeDays <= 98;
      await db.execute(sql`
        INSERT INTO mch_vaccinations (
          org_id, newborn_id, vaccine_code, vaccine_name, dose_number,
          due_date, given_date, route, site, status
        ) VALUES (
          1, ${nb4Id}, ${v.code}, ${v.name}, ${v.dose},
          (NOW() - INTERVAL '120 days')::date + INTERVAL '1 day' * ${dueAgeDays},
          ${given ? sql`(NOW() - INTERVAL '120 days')::date + INTERVAL '1 day' * ${dueAgeDays}` : sql`NULL`},
          ${v.route}, ${v.site},
          ${given ? "given" : "scheduled"}
        )
      `);
    }

    const pedVisits4 = [
      { daysAgo: 105, type: "well_child", ageM: 0, wt: 3.0, len: 48.5, hc: 33.8, wtP: 35, lenP: 40,
        complaint: null, finding: "Birth exam normal. Breastfeeding initiated.", dx: "Healthy newborn", tx: "Vitamin D drops. Follow up at 2 weeks." },
      { daysAgo: 90, type: "well_child", ageM: 1, wt: 3.8, len: 52.0, hc: 36.0, wtP: 40, lenP: 45,
        complaint: null, finding: "Gaining well. Umbilical stump separated.", dx: "Healthy infant", tx: "Continue EBF. Vaccinations at 6 weeks." },
      { daysAgo: 75, type: "well_child", ageM: 2, wt: 4.8, len: 55.5, hc: 38.0, wtP: 45, lenP: 50,
        complaint: null, finding: "Fixing and following. Social smile present. Vaccinations given — DTP1, OPV1, Hib1, HepB2, Rota1, PCV1.",
        dx: "Healthy — 6-week check", tx: "Continue breastfeeding. Next vaccines at 10 weeks." },
      { daysAgo: 45, type: "well_child", ageM: 3, wt: 5.8, len: 59.0, hc: 39.5, wtP: 50, lenP: 52,
        complaint: null, finding: "Good head control. Cooing. Vaccinations given — DTP2, Hib2, Rota2, PCV2.",
        dx: "Healthy — 10-week check", tx: "Continue EBF. Introduce tummy time." },
      { daysAgo: 15, type: "well_child", ageM: 4, wt: 6.5, len: 62.0, hc: 41.0, wtP: 52, lenP: 55,
        complaint: "Drooling a lot", finding: "Teething signs. Rolling over. Vaccinations given — DTP3, Hib3, HepB3, IPV1.",
        dx: "Healthy — 14-week check", tx: "Teething ring. Exclusive BF until 6 months. Next: MMR at 9 months." },
    ];
    for (const pv of pedVisits4) {
      await db.execute(sql`
        INSERT INTO mch_pediatric_visits (
          org_id, newborn_id, visit_date, visit_type, age_months,
          weight_kg, length_cm, head_circumference_cm,
          weight_percentile, length_percentile,
          complaints, examination_findings, diagnosis, treatment
        ) VALUES (
          1, ${nb4Id}, ${daysAgo(pv.daysAgo)}, ${pv.type}, ${pv.ageM},
          ${pv.wt}, ${pv.len}, ${pv.hc}, ${pv.wtP}, ${pv.lenP},
          ${pv.complaint}, ${pv.finding}, ${pv.dx}, ${pv.tx}
        )
      `);
    }
  }
}
