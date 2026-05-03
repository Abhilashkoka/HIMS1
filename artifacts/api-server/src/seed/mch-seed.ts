import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { ensureMchTables } from "../services/mch/bootstrap";

/**
 * Seed default MCH reference data:
 *  - Investigation templates (per-trimester ANC labs)
 *  - Vaccination schedule (IAP / WHO India)
 *  - A handful of demo couples / pregnancies / newborns for the
 *    foundation phase so the dashboards aren't empty on first run.
 *
 * Idempotent — uses NOT EXISTS / ON CONFLICT-style guards.
 */

interface RowsResult<T> { rows: T[]; }
function asRows<T>(r: unknown): T[] { return (r as RowsResult<T>).rows ?? []; }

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

// Compact India IAP schedule (Phase 1 — extend in Phase 2 for boosters)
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

    // ── ANC templates ──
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

    // ── Vaccination templates (org-wide defaults: org_id IS NULL) ──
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

    // ── Demo couple + pregnancy + newborn (only if none exist) ──
    // Gated to non-production to avoid leaking demo clinical data into live tenants.
    const allowDemo = process.env.NODE_ENV !== "production" || process.env.MCH_SEED_DEMO === "true";
    const couplesExist = await db.execute(sql`SELECT 1 FROM mch_couples WHERE org_id=1 LIMIT 1`);
    if (allowDemo && asRows(couplesExist).length === 0) {
      const c = await db.execute(sql`
        INSERT INTO mch_couples (
          org_id, branch_id, couple_number, female_name, female_age, female_amh,
          male_name, male_age, married_years, infertility_years, infertility_type,
          primary_diagnosis, treatment_plan, status
        ) VALUES (
          1, 1, 'CPL-DEMO-001', 'Anita Kumar', 32, 2.4, 'Rohan Kumar', 35, 6, 3,
          'primary', 'Tubal factor infertility', 'IVF', 'evaluation'
        ) RETURNING id
      `);
      const coupleId = asRows<{ id: number }>(c)[0]?.id;
      if (coupleId) {
        const cyc = await db.execute(sql`
          INSERT INTO mch_fertility_cycles (
            org_id, branch_id, couple_id, cycle_number, cycle_type, protocol,
            cycle_attempt, start_date, status
          ) VALUES (
            1, 1, ${coupleId}, 'CYC-DEMO-001', 'IVF', 'Antagonist',
            1, CURRENT_DATE - 21, 'active'
          ) RETURNING id
        `);
        const cycleId = asRows<{ id: number }>(cyc)[0]?.id;

        const preg = await db.execute(sql`
          INSERT INTO mch_pregnancies (
            org_id, branch_id, pregnancy_number, mother_name, couple_id, cycle_id,
            conception_method, lmp, edd, gravida, para, blood_group, rh_factor,
            risk_category, status
          ) VALUES (
            1, 1, 'PRG-DEMO-001', 'Priya Sharma', NULL, NULL, 'spontaneous',
            CURRENT_DATE - 168, CURRENT_DATE + 112, 2, 1, 'B', '+',
            'low', 'active'
          ) RETURNING id
        `);
        const pregId = asRows<{ id: number }>(preg)[0]?.id;
        if (pregId) {
          await db.execute(sql`
            INSERT INTO mch_anc_visits (
              pregnancy_id, visit_number, visit_date, gestational_age_weeks,
              weight_kg, bp_systolic, bp_diastolic, fundal_height_cm, fetal_heart_rate,
              presentation, complaints, examination_findings
            ) VALUES (
              ${pregId}, 1, CURRENT_DATE - 70, 14, 62.5, 118, 76, 14, 152,
              'cephalic', 'Mild nausea, otherwise well', 'Normal abdominal exam, FHR audible'
            )
          `);
          await db.execute(sql`
            INSERT INTO mch_anc_visits (
              pregnancy_id, visit_number, visit_date, gestational_age_weeks,
              weight_kg, bp_systolic, bp_diastolic, fundal_height_cm, fetal_heart_rate,
              presentation, complaints, examination_findings
            ) VALUES (
              ${pregId}, 2, CURRENT_DATE - 28, 20, 65.1, 120, 78, 20, 148,
              'cephalic', 'Feeling movements', 'Anomaly scan booked'
            )
          `);
        }

        // Demo delivered newborn (last week)
        const nb = await db.execute(sql`
          INSERT INTO mch_newborns (
            org_id, branch_id, newborn_number, mother_name, birth_datetime,
            sex, birth_weight_g, length_cm, head_circumference_cm,
            apgar_1min, apgar_5min, gestational_age_weeks, delivery_mode,
            vitamin_k_given, bcg_given, hep_b_given, opv_given, status
          ) VALUES (
            1, 1, 'NB-DEMO-001', 'Meera Patel', NOW() - INTERVAL '5 days',
            'female', 3120, 49.5, 34.0, 8, 9, 39, 'normal_vaginal',
            TRUE, TRUE, TRUE, TRUE, 'well'
          ) RETURNING id
        `);
        const newbornId = asRows<{ id: number }>(nb)[0]?.id;
        if (newbornId) {
          // Seed vaccination schedule for this newborn
          for (const v of VACCINE_SCHEDULE) {
            await db.execute(sql`
              INSERT INTO mch_vaccinations (
                org_id, newborn_id, vaccine_code, vaccine_name, dose_number,
                due_date, route, site, status
              ) VALUES (
                1, ${newbornId}, ${v.code}, ${v.name}, ${v.dose},
                (NOW() - INTERVAL '5 days')::date + INTERVAL '1 day' * ${v.ageDays},
                ${v.route}, ${v.site},
                CASE WHEN ${v.ageDays} = 0 THEN 'given' ELSE 'scheduled' END
              )
            `);
          }
        }

        // Demo NICU admission for a preterm
        const pretermNb = await db.execute(sql`
          INSERT INTO mch_newborns (
            org_id, branch_id, newborn_number, mother_name, birth_datetime,
            sex, birth_weight_g, length_cm, apgar_1min, apgar_5min,
            gestational_age_weeks, delivery_mode, nicu_admitted, status
          ) VALUES (
            1, 1, 'NB-DEMO-002', 'Sunita Devi', NOW() - INTERVAL '2 days',
            'male', 1850, 43.0, 5, 7, 33, 'lscs', TRUE, 'nicu'
          ) RETURNING id
        `);
        const pretermId = asRows<{ id: number }>(pretermNb)[0]?.id;
        if (pretermId) {
          await db.execute(sql`
            INSERT INTO mch_nicu_admissions (
              org_id, branch_id, newborn_id, admission_number, admission_date,
              level, admission_diagnosis, admission_weight_g, gestational_age_weeks,
              ventilator_required, ventilator_mode, surfactant_given, bed_number, status
            ) VALUES (
              1, 1, ${pretermId}, 'NICU-DEMO-001', NOW() - INTERVAL '2 days',
              'III', 'Preterm 33wk, RDS, requires CPAP', 1850, 33,
              TRUE, 'CPAP', TRUE, 'NICU-04', 'admitted'
            )
          `);
        }
        // unused intermediates referenced to silence noUnusedLocals (cycleId for future tracebacks)
        void cycleId;
      }
    }

    console.log("[mch-seed] complete");
  } catch (e) {
    console.error("[mch-seed] failed:", e);
  }
}
