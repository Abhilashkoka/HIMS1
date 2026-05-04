/**
 * Mother & Child Care (MCH) — frontend API client.
 *
 * Thin wrappers around the `/api/mch/*` endpoints using `authFetch`,
 * mirroring the physio-api.ts pattern. Types reflect API row shapes;
 * loose `unknown` is used for JSON columns until each phase ships
 * dedicated forms/views.
 */
import { authFetch } from "./authFetch";

export interface MchDashboard {
  active_couples: number;
  active_cycles: number;
  active_pregnancies: number;
  high_risk_pregnancies: number;
  active_labor: number;
  newborns_30d: number;
  nicu_active: number;
  vaccines_due_14d: number;
}

export interface MchCouple {
  id: number;
  org_id: number;
  branch_id: number | null;
  couple_number: string | null;
  female_name: string;
  female_age: number | null;
  female_amh: string | number | null;
  male_name: string | null;
  male_age: number | null;
  married_years: number | null;
  infertility_years: number | null;
  infertility_type: string | null;
  primary_diagnosis: string | null;
  treatment_plan: string | null;
  status: string;
  created_at: string;
}

export interface MchFertilityCycle {
  id: number;
  couple_id: number;
  cycle_number: string | null;
  cycle_type: string;
  protocol: string | null;
  cycle_attempt: number;
  start_date: string | null;
  trigger_date: string | null;
  retrieval_date: string | null;
  transfer_date: string | null;
  status: string;
  outcome: string | null;
  beta_hcg_value: string | number | null;
  beta_hcg_date: string | null;
  notes: string | null;
}

export interface MchStimMonitoring {
  id: number;
  cycle_id: number;
  day_of_cycle: number | null;
  scan_date: string;
  left_follicles: unknown;
  right_follicles: unknown;
  endometrial_thickness: string | number | null;
  e2_pg_ml: string | number | null;
  lh_miu_ml: string | number | null;
  progesterone: string | number | null;
  medication_changes: string | null;
  notes: string | null;
}

export interface MchEmbryology {
  id: number;
  cycle_id: number;
  retrieval_date: string | null;
  total_oocytes_retrieved: number | null;
  mii_oocytes: number | null;
  mi_oocytes: number | null;
  gv_oocytes: number | null;
  fertilization_method: string | null;
  oocytes_inseminated: number | null;
  day1_2pn: number | null;
  day3_embryos: number | null;
  day5_blastocysts: number | null;
  transferred_embryos: number | null;
  transferred_grade: unknown;
  frozen_embryos: number | null;
  lab_notes: string | null;
}

export interface MchCryopreservation {
  id: number;
  org_id: number;
  couple_id: number | null;
  cycle_id: number | null;
  sample_type: string;
  sample_count: number;
  grade: string | null;
  tank_id: string | null;
  cane_position: string | null;
  storage_date: string;
  consent_until: string | null;
  status: string;
  notes: string | null;
}

export interface MchPregnancy {
  id: number;
  pregnancy_number: string | null;
  mother_name: string;
  patient_id: number | null;
  couple_id: number | null;
  cycle_id: number | null;
  conception_method: string;
  lmp: string | null;
  edd: string | null;
  gestational_age_weeks: number | null;
  gravida: number | null;
  para: number | null;
  blood_group: string | null;
  rh_factor: string | null;
  multiple_gestation: boolean;
  fetus_count: number;
  risk_category: "low" | "medium" | "high";
  status: string;
  delivery_date: string | null;
}

export interface MchAncVisit {
  id: number;
  pregnancy_id: number;
  visit_number: number;
  visit_date: string;
  gestational_age_weeks: number | null;
  weight_kg: string | number | null;
  bp_systolic: number | null;
  bp_diastolic: number | null;
  fundal_height_cm: string | number | null;
  fetal_heart_rate: number | null;
  presentation: string | null;
  complaints: string | null;
  examination_findings: string | null;
  next_visit_date: string | null;
}

export interface MchInvestigation {
  id: number;
  pregnancy_id: number;
  anc_visit_id: number | null;
  test_name: string;
  test_category: string | null;
  ordered_date: string | null;
  result_date: string | null;
  result_value: string | null;
  result_unit: string | null;
  reference_range: string | null;
  abnormal_flag: string | null;
  status: string;
  notes: string | null;
}

export interface MchInvestigationTemplate {
  id: number;
  template_name: string;
  trimester: number | null;
  category: string | null;
  tests: unknown;
}

export interface MchLaborRecord {
  id: number;
  pregnancy_id: number;
  mother_name?: string;
  pregnancy_number?: string;
  admission_date: string;
  stage: string;
  cervix_dilation_cm: string | number | null;
  delivery_mode: string | null;
  delivery_time: string | null;
  blood_loss_ml: number | null;
  complications: string | null;
}

export interface MchPartographEntry {
  id: number;
  labor_id: number;
  recorded_at: string;
  cervix_dilation_cm: string | number | null;
  descent_station: string | null;
  contractions_per_10min: number | null;
  contraction_duration_seconds: number | null;
  fetal_heart_rate: number | null;
  maternal_pulse: number | null;
  maternal_bp_systolic: number | null;
  maternal_bp_diastolic: number | null;
  temperature: string | number | null;
  urine_protein: string | null;
  drugs_given: string | null;
  notes: string | null;
}

export interface MchNewborn {
  id: number;
  newborn_number: string | null;
  mother_name: string | null;
  birth_datetime: string;
  sex: string | null;
  birth_weight_g: number | null;
  length_cm: string | number | null;
  head_circumference_cm: string | number | null;
  apgar_1min: number | null;
  apgar_5min: number | null;
  apgar_10min: number | null;
  gestational_age_weeks: number | null;
  delivery_mode: string | null;
  resuscitation_required: boolean;
  breastfeeding_initiated: boolean;
  vitamin_k_given: boolean;
  bcg_given: boolean;
  hep_b_given: boolean;
  opv_given: boolean;
  nicu_admitted: boolean;
  status: string;
}

export interface MchNicuAdmission {
  id: number;
  newborn_id: number;
  newborn_number?: string;
  mother_name?: string;
  sex?: string;
  admission_number: string | null;
  admission_date: string;
  level: string | null;
  admission_diagnosis: string | null;
  admission_weight_g: number | null;
  ventilator_required: boolean;
  bed_number: string | null;
  status: string;
}

export interface MchNicuVital {
  id: number;
  recorded_at: string;
  heart_rate: number | null;
  respiratory_rate: number | null;
  temperature: string | number | null;
  spo2: number | null;
  blood_glucose: string | number | null;
  bilirubin: string | number | null;
  feed_type: string | null;
  feed_volume_ml: string | number | null;
}

export interface MchVaccination {
  id: number;
  newborn_id: number;
  mother_name?: string;
  newborn_number?: string;
  vaccine_code: string;
  vaccine_name: string;
  dose_number: number;
  due_date: string;
  given_date: string | null;
  batch_number: string | null;
  manufacturer: string | null;
  site: string | null;
  route: string | null;
  status: string;
}

export interface MchPediatricVisit {
  id: number;
  org_id: number;
  newborn_id: number;
  newborn_number?: string;
  mother_name?: string;
  visit_date: string;
  visit_type: string;
  age_months: number | null;
  weight_kg: string | number | null;
  length_cm: string | number | null;
  head_circumference_cm: string | number | null;
  bmi: string | number | null;
  weight_percentile: number | null;
  length_percentile: number | null;
  head_circumference_percentile: number | null;
  milestones_assessment: unknown;
  complaints: string | null;
  examination_findings: string | null;
  diagnosis: string | null;
  treatment: string | null;
  next_visit_date: string | null;
}

export interface MchKickCount {
  id: number;
  pregnancy_id: number;
  log_date: string;
  log_time: string | null;
  kicks_count: number;
  duration_minutes: number | null;
  notes: string | null;
}

export interface MchContraction {
  id: number;
  pregnancy_id: number;
  logged_at: string;
  duration_seconds: number | null;
  intensity: string | null;
  notes: string | null;
}

export interface MchBirthPlan {
  id: number;
  pregnancy_id: number;
  delivery_mode_preference: string | null;
  pain_management_preference: string | null;
  birth_companion: string | null;
  music_lighting_prefs: string | null;
  cord_clamping_preference: string | null;
  placenta_disposal: string | null;
  breastfeeding_preference: string | null;
  special_requests: string | null;
  religious_cultural_notes: string | null;
  consent_signed: boolean;
}

export interface MchBagItem {
  id: number;
  pregnancy_id: number;
  item_name: string;
  category: string | null;
  packed: boolean;
  packed_at: string | null;
  display_order: number;
}

export interface MchSettings {
  mchModuleEnabled: boolean;
  mchEnabledBranches: number[];
  mchFertilityEnabled: boolean;
  mchAncEnabled: boolean;
  mchDeliveryEnabled: boolean;
  mchNicuEnabled: boolean;
  mchPediatricsEnabled: boolean;
  mchPatientPwaEnabled: boolean;
  mch3dVisualizationsEnabled: boolean;
  mchAutoActivateBySpecialty: boolean;
}

async function jget<T>(url: string): Promise<T> {
  const r = await authFetch(url);
  if (!r.ok) throw new Error(await r.text().catch(() => `HTTP ${r.status}`));
  return r.json() as Promise<T>;
}
async function jsend<T>(url: string, method: "POST" | "PUT", body: unknown): Promise<T> {
  const r = await authFetch(url, { method, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(await r.text().catch(() => `HTTP ${r.status}`));
  return r.json() as Promise<T>;
}

export const mchApi = {
  dashboard: () => jget<MchDashboard>("/api/mch/dashboard"),
  listCouples: () => jget<MchCouple[]>("/api/mch/couples"),
  createCouple: (b: Partial<MchCouple>) => jsend<MchCouple>("/api/mch/couples", "POST", b),
  listCycles: (coupleId?: number) =>
    jget<MchFertilityCycle[]>(`/api/mch/fertility-cycles${coupleId ? `?coupleId=${coupleId}` : ""}`),
  createCycle: (b: Partial<MchFertilityCycle>) =>
    jsend<MchFertilityCycle>("/api/mch/fertility-cycles", "POST", b),
  listStimulation: (cycleId: number) =>
    jget<MchStimMonitoring[]>(`/api/mch/fertility-cycles/${cycleId}/stimulation`),
  createStimulation: (cycleId: number, b: Record<string, unknown>) =>
    jsend<MchStimMonitoring>(`/api/mch/fertility-cycles/${cycleId}/stimulation`, "POST", b),
  getEmbryology: (cycleId: number) =>
    jget<MchEmbryology | null>(`/api/mch/fertility-cycles/${cycleId}/embryology`),
  saveEmbryology: (cycleId: number, b: Record<string, unknown>) =>
    jsend<MchEmbryology>(`/api/mch/fertility-cycles/${cycleId}/embryology`, "POST", b),
  listCryo: (status?: string) =>
    jget<MchCryopreservation[]>(`/api/mch/cryopreservation${status ? `?status=${status}` : ""}`),
  createCryo: (b: Record<string, unknown>) =>
    jsend<MchCryopreservation>("/api/mch/cryopreservation", "POST", b),
  listPregnancies: (status?: string) =>
    jget<MchPregnancy[]>(`/api/mch/pregnancies${status ? `?status=${status}` : ""}`),
  createPregnancy: (b: Partial<MchPregnancy>) =>
    jsend<MchPregnancy>("/api/mch/pregnancies", "POST", b),
  getPregnancy: (id: number) =>
    jget<MchPregnancy & { ancVisits: MchAncVisit[] }>(`/api/mch/pregnancies/${id}`),
  listAnc: (pregId: number) => jget<MchAncVisit[]>(`/api/mch/pregnancies/${pregId}/anc-visits`),
  createAnc: (pregId: number, b: Partial<MchAncVisit>) =>
    jsend<MchAncVisit>(`/api/mch/pregnancies/${pregId}/anc-visits`, "POST", b),
  listInvestigationTemplates: () =>
    jget<MchInvestigationTemplate[]>("/api/mch/investigation-templates"),
  listInvestigations: (pregId: number) =>
    jget<MchInvestigation[]>(`/api/mch/pregnancies/${pregId}/investigations`),
  createInvestigation: (pregId: number, b: Record<string, unknown>) =>
    jsend<MchInvestigation>(`/api/mch/pregnancies/${pregId}/investigations`, "POST", b),
  listLabor: () => jget<MchLaborRecord[]>("/api/mch/labor-records"),
  createLabor: (b: Partial<MchLaborRecord>) =>
    jsend<MchLaborRecord>("/api/mch/labor-records", "POST", b),
  listPartograph: (laborId: number) =>
    jget<MchPartographEntry[]>(`/api/mch/labor-records/${laborId}/partograph`),
  createPartograph: (laborId: number, b: Record<string, unknown>) =>
    jsend<MchPartographEntry>(`/api/mch/labor-records/${laborId}/partograph`, "POST", b),
  listNewborns: () => jget<MchNewborn[]>("/api/mch/newborns"),
  createNewborn: (b: Partial<MchNewborn>) => jsend<MchNewborn>("/api/mch/newborns", "POST", b),
  listNicu: (status?: string) =>
    jget<MchNicuAdmission[]>(`/api/mch/nicu-admissions${status ? `?status=${status}` : ""}`),
  admitNicu: (b: Partial<MchNicuAdmission>) =>
    jsend<MchNicuAdmission>("/api/mch/nicu-admissions", "POST", b),
  listNicuVitals: (admissionId: number) =>
    jget<MchNicuVital[]>(`/api/mch/nicu-admissions/${admissionId}/vitals`),
  recordNicuVital: (admissionId: number, b: Partial<MchNicuVital>) =>
    jsend<MchNicuVital>(`/api/mch/nicu-admissions/${admissionId}/vitals`, "POST", b),
  listVaccinations: (newbornId: number) =>
    jget<MchVaccination[]>(`/api/mch/newborns/${newbornId}/vaccinations`),
  upcomingVaccinations: (days = 14) =>
    jget<MchVaccination[]>(`/api/mch/vaccinations/upcoming?days=${days}`),
  giveVaccination: (id: number, b: { givenDate?: string; batchNumber?: string; manufacturer?: string; notes?: string }) =>
    jsend<MchVaccination>(`/api/mch/vaccinations/${id}/give`, "PUT", b),
  listPediatricVisits: (newbornId?: number) =>
    jget<MchPediatricVisit[]>(`/api/mch/pediatric-visits${newbornId ? `?newbornId=${newbornId}` : ""}`),
  createPediatricVisit: (b: Record<string, unknown>) =>
    jsend<MchPediatricVisit>("/api/mch/pediatric-visits", "POST", b),
  listKickCounts: (pregId: number) =>
    jget<MchKickCount[]>(`/api/mch/pregnancies/${pregId}/kick-counts`),
  createKickCount: (pregId: number, b: Record<string, unknown>) =>
    jsend<MchKickCount>(`/api/mch/pregnancies/${pregId}/kick-counts`, "POST", b),
  listContractions: (pregId: number) =>
    jget<MchContraction[]>(`/api/mch/pregnancies/${pregId}/contractions`),
  createContraction: (pregId: number, b: Record<string, unknown>) =>
    jsend<MchContraction>(`/api/mch/pregnancies/${pregId}/contractions`, "POST", b),
  getBirthPlan: (pregId: number) =>
    jget<MchBirthPlan | null>(`/api/mch/pregnancies/${pregId}/birth-plan`),
  saveBirthPlan: (pregId: number, b: Record<string, unknown>) =>
    jsend<MchBirthPlan>(`/api/mch/pregnancies/${pregId}/birth-plan`, "POST", b),
  listBagChecklist: (pregId: number) =>
    jget<MchBagItem[]>(`/api/mch/pregnancies/${pregId}/bag-checklist`),
  addBagItem: (pregId: number, b: Record<string, unknown>) =>
    jsend<MchBagItem>(`/api/mch/pregnancies/${pregId}/bag-checklist`, "POST", b),
  toggleBagItem: (id: number) =>
    jsend<MchBagItem>(`/api/mch/bag-checklist/${id}/toggle`, "PUT", {}),
  getSettings: () => jget<MchSettings>("/api/mch/settings"),
  updateSettings: (b: Partial<MchSettings>) => jsend<MchSettings>("/api/mch/settings", "PUT", b),
};
