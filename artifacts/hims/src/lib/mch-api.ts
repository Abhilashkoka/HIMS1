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
}

export interface MchNewborn {
  id: number;
  newborn_number: string | null;
  mother_name: string | null;
  birth_datetime: string;
  sex: string | null;
  birth_weight_g: number | null;
  apgar_1min: number | null;
  apgar_5min: number | null;
  gestational_age_weeks: number | null;
  delivery_mode: string | null;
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
  // Couples
  listCouples: () => jget<MchCouple[]>("/api/mch/couples"),
  createCouple: (b: Partial<MchCouple>) => jsend<MchCouple>("/api/mch/couples", "POST", b),
  // Cycles
  listCycles: (coupleId?: number) =>
    jget<MchFertilityCycle[]>(`/api/mch/fertility-cycles${coupleId ? `?coupleId=${coupleId}` : ""}`),
  createCycle: (b: Partial<MchFertilityCycle>) =>
    jsend<MchFertilityCycle>("/api/mch/fertility-cycles", "POST", b),
  // Pregnancies
  listPregnancies: (status?: string) =>
    jget<MchPregnancy[]>(`/api/mch/pregnancies${status ? `?status=${status}` : ""}`),
  createPregnancy: (b: Partial<MchPregnancy>) =>
    jsend<MchPregnancy>("/api/mch/pregnancies", "POST", b),
  getPregnancy: (id: number) =>
    jget<MchPregnancy & { ancVisits: MchAncVisit[] }>(`/api/mch/pregnancies/${id}`),
  // ANC
  listAnc: (pregId: number) => jget<MchAncVisit[]>(`/api/mch/pregnancies/${pregId}/anc-visits`),
  createAnc: (pregId: number, b: Partial<MchAncVisit>) =>
    jsend<MchAncVisit>(`/api/mch/pregnancies/${pregId}/anc-visits`, "POST", b),
  // Labor
  listLabor: () => jget<MchLaborRecord[]>("/api/mch/labor-records"),
  createLabor: (b: Partial<MchLaborRecord>) =>
    jsend<MchLaborRecord>("/api/mch/labor-records", "POST", b),
  // Newborns
  listNewborns: () => jget<MchNewborn[]>("/api/mch/newborns"),
  createNewborn: (b: Partial<MchNewborn>) => jsend<MchNewborn>("/api/mch/newborns", "POST", b),
  // NICU
  listNicu: (status?: string) =>
    jget<MchNicuAdmission[]>(`/api/mch/nicu-admissions${status ? `?status=${status}` : ""}`),
  admitNicu: (b: Partial<MchNicuAdmission>) =>
    jsend<MchNicuAdmission>("/api/mch/nicu-admissions", "POST", b),
  listNicuVitals: (admissionId: number) =>
    jget<MchNicuVital[]>(`/api/mch/nicu-admissions/${admissionId}/vitals`),
  recordNicuVital: (admissionId: number, b: Partial<MchNicuVital>) =>
    jsend<MchNicuVital>(`/api/mch/nicu-admissions/${admissionId}/vitals`, "POST", b),
  // Vaccinations
  listVaccinations: (newbornId: number) =>
    jget<MchVaccination[]>(`/api/mch/newborns/${newbornId}/vaccinations`),
  upcomingVaccinations: (days = 14) =>
    jget<MchVaccination[]>(`/api/mch/vaccinations/upcoming?days=${days}`),
  giveVaccination: (id: number, b: { givenDate?: string; batchNumber?: string; manufacturer?: string; notes?: string }) =>
    jsend<MchVaccination>(`/api/mch/vaccinations/${id}/give`, "PUT", b),
  // Settings
  getSettings: () => jget<MchSettings>("/api/mch/settings"),
  updateSettings: (b: Partial<MchSettings>) => jsend<MchSettings>("/api/mch/settings", "PUT", b),
};
