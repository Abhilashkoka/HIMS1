/**
 * FHIR R4 mappers (Phase 3 batch 3a — read-only).
 *
 * Pure functions that turn internal HIMS rows into FHIR R4 resources.
 * No DB calls in here; the routes do the queries and pass rows in. This
 * keeps the mappers trivially unit-testable and means a future ABDM
 * Health Information Provider (HIP) can reuse them to build payloads.
 *
 * Encounter IDs use a "kind-id" composite (`opd-123`, `ipd-45`) because
 * OPD visits and IPD admissions share the FHIR Encounter resource type
 * but live in two separate tables.
 */

export interface FhirIdentifier {
  use?: "usual" | "official" | "temp" | "secondary" | "old";
  system?: string;
  value: string;
  type?: { text?: string; coding?: Array<{ system?: string; code?: string; display?: string }> };
}

export interface FhirCodeableConcept {
  coding?: Array<{ system?: string; code?: string; display?: string }>;
  text?: string;
}

// ─── Identifier systems ─────────────────────────────────────────────────────
// Internal namespaces — when this org gets a real HL7 OID we swap these out.
export const SYS_HIMS_PATIENT = "urn:hims:patient:id";
export const SYS_HIMS_MRN = "urn:hims:patient:mrn";
export const SYS_ABHA = "https://healthid.ndhm.gov.in";
export const SYS_AADHAAR = "urn:uidai:aadhaar"; // Aadhaar should NEVER be returned in plaintext outside ABDM-secured contexts.
export const SYS_HIMS_ENCOUNTER = "urn:hims:encounter:id";
export const SYS_HIMS_OBSERVATION = "urn:hims:pathology:result:id";
export const SYS_HIMS_REPORT = "urn:hims:pathology:order:id";
export const SYS_LOINC = "http://loinc.org";

// ─── Patient ────────────────────────────────────────────────────────────────

export interface PatientRow {
  id: number;
  mrn: string;
  firstName: string;
  lastName: string;
  dateOfBirth: Date | string;
  gender: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  abhaId: string | null;
  aadhaarNumber: string | null;
  status: string;
}

function isoDate(d: Date | string): string {
  return new Date(d).toISOString().slice(0, 10);
}

function fhirGender(g: string): "male" | "female" | "other" | "unknown" {
  const v = (g || "").toLowerCase();
  if (v === "m" || v === "male") return "male";
  if (v === "f" || v === "female") return "female";
  if (v === "o" || v === "other") return "other";
  return "unknown";
}

export function patientToFhir(p: PatientRow): Record<string, unknown> {
  const identifiers: FhirIdentifier[] = [
    { use: "usual", system: SYS_HIMS_MRN, value: p.mrn, type: { text: "Medical Record Number" } },
    { use: "official", system: SYS_HIMS_PATIENT, value: String(p.id) },
  ];
  if (p.abhaId) identifiers.push({ use: "official", system: SYS_ABHA, value: p.abhaId, type: { text: "ABHA" } });
  // Aadhaar deliberately omitted from default identifiers — exposing it via a
  // generic FHIR read endpoint would be a DPDP/IT-Act issue. ABDM-specific
  // flows that need it can re-build the identifier inside their own scope.

  const telecom: Array<Record<string, unknown>> = [];
  if (p.phone) telecom.push({ system: "phone", value: p.phone, use: "mobile" });
  if (p.email) telecom.push({ system: "email", value: p.email });

  return {
    resourceType: "Patient",
    id: String(p.id),
    meta: { profile: ["http://hl7.org/fhir/StructureDefinition/Patient"] },
    identifier: identifiers,
    active: p.status === "active",
    name: [{ use: "official", family: p.lastName, given: [p.firstName] }],
    telecom: telecom.length ? telecom : undefined,
    gender: fhirGender(p.gender),
    birthDate: isoDate(p.dateOfBirth),
    address: p.address ? [{ use: "home", text: p.address }] : undefined,
  };
}

// ─── Encounter ──────────────────────────────────────────────────────────────

export interface EncounterRow {
  id: number;
  kind: "opd" | "ipd";
  patientId: number;
  doctorId: number;
  startDate: Date | string;
  endDate: Date | string | null;
  status: string;
  diagnosis: string | null;
}

/**
 * FHIR encounter status:
 *   planned | arrived | triaged | in-progress | onleave | finished | cancelled
 * Map common HIMS statuses; unknown → "unknown".
 */
function fhirEncounterStatus(s: string, kind: "opd" | "ipd"): string {
  const v = (s || "").toLowerCase();
  if (v === "in_progress" || v === "in-progress" || v === "admitted") return "in-progress";
  if (v === "completed" || v === "discharged" || v === "finished") return "finished";
  if (v === "cancelled" || v === "canceled") return "cancelled";
  if (v === "scheduled" || v === "planned") return "planned";
  return kind === "ipd" ? "in-progress" : "unknown";
}

export function encounterToFhir(e: EncounterRow): Record<string, unknown> {
  const compositeId = `${e.kind}-${e.id}`;
  const period: Record<string, unknown> = { start: new Date(e.startDate).toISOString() };
  if (e.endDate) period.end = new Date(e.endDate).toISOString();

  // ActCode v3: AMB = ambulatory (OPD), IMP = inpatient (IPD).
  const cls = e.kind === "ipd"
    ? { system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "IMP", display: "inpatient encounter" }
    : { system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "AMB", display: "ambulatory" };

  return {
    resourceType: "Encounter",
    id: compositeId,
    identifier: [{ system: SYS_HIMS_ENCOUNTER, value: compositeId }],
    status: fhirEncounterStatus(e.status, e.kind),
    class: cls,
    subject: { reference: `Patient/${e.patientId}` },
    participant: e.doctorId
      ? [{ individual: { reference: `Practitioner/${e.doctorId}` } }]
      : undefined,
    period,
    reasonCode: e.diagnosis
      ? [{ text: e.diagnosis }]
      : undefined,
  };
}

// ─── Observation (lab parameter result) ─────────────────────────────────────

export interface ObservationRow {
  id: number;
  patientId: number;
  encounterRef?: string | null; // optional `Encounter/<composite>` reference
  parameter: string;
  value: string | null;
  unit: string | null;
  flag: string | null;
  status: string;
  enteredAt: Date | string | null;
  approvedAt: Date | string | null;
  testName: string | null;
}

function fhirObservationStatus(s: string): string {
  const v = (s || "").toLowerCase();
  if (v === "approved" || v === "final" || v === "completed") return "final";
  if (v === "rejected" || v === "cancelled") return "cancelled";
  if (v === "submitted" || v === "preliminary") return "preliminary";
  if (v === "pending" || v === "registered") return "registered";
  return "registered";
}

function fhirAbnormalFlag(flag: string | null) {
  if (!flag) return undefined;
  const map: Record<string, { code: string; display: string }> = {
    H: { code: "H", display: "High" },
    L: { code: "L", display: "Low" },
    HH: { code: "HH", display: "Critical high" },
    LL: { code: "LL", display: "Critical low" },
    A: { code: "A", display: "Abnormal" },
    N: { code: "N", display: "Normal" },
  };
  const k = flag.toUpperCase();
  const m = map[k];
  if (!m) return [{ text: flag }];
  return [{
    coding: [{
      system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
      code: m.code,
      display: m.display,
    }],
  }];
}

function valueQuantityOrString(value: string | null, unit: string | null) {
  if (value == null || value === "") return {};
  // Numeric → valueQuantity, else valueString.
  const n = Number(value);
  if (Number.isFinite(n) && /^[+-]?\d/.test(value)) {
    return {
      valueQuantity: {
        value: n,
        unit: unit ?? undefined,
        system: unit ? "http://unitsofmeasure.org" : undefined,
        code: unit ?? undefined,
      },
    };
  }
  return { valueString: value };
}

export function observationToFhir(o: ObservationRow): Record<string, unknown> {
  return {
    resourceType: "Observation",
    id: String(o.id),
    identifier: [{ system: SYS_HIMS_OBSERVATION, value: String(o.id) }],
    status: fhirObservationStatus(o.status),
    category: [{
      coding: [{
        system: "http://terminology.hl7.org/CodeSystem/observation-category",
        code: "laboratory",
        display: "Laboratory",
      }],
    }],
    code: {
      // We don't yet store LOINC codes — the parameter name is the only display.
      // Once `path_test_master` carries LOINC codes, swap in the coding here.
      text: o.parameter,
      coding: o.testName ? [{ display: o.testName }] : undefined,
    },
    subject: { reference: `Patient/${o.patientId}` },
    encounter: o.encounterRef ? { reference: o.encounterRef } : undefined,
    effectiveDateTime: o.enteredAt ? new Date(o.enteredAt).toISOString() : undefined,
    issued: o.approvedAt ? new Date(o.approvedAt).toISOString() : undefined,
    interpretation: fhirAbnormalFlag(o.flag),
    ...valueQuantityOrString(o.value, o.unit),
  };
}

// ─── DiagnosticReport (lab order rolled up) ────────────────────────────────

export interface DiagnosticReportRow {
  orderId: number;
  patientId: number;
  orderDate: Date | string;
  status: string;
  pdfUrl: string | null;
  reportDate: Date | string | null;
  resultIds: number[];
  conclusion?: string | null;
}

function fhirReportStatus(s: string): string {
  const v = (s || "").toLowerCase();
  if (v === "completed" || v === "final" || v === "approved" || v === "reported") return "final";
  if (v === "cancelled") return "cancelled";
  if (v === "in_progress" || v === "in-progress" || v === "processing") return "partial";
  return "registered";
}

export function diagnosticReportToFhir(r: DiagnosticReportRow): Record<string, unknown> {
  const presented: Array<Record<string, unknown>> = [];
  if (r.pdfUrl) {
    presented.push({
      contentType: "application/pdf",
      url: r.pdfUrl,
      title: "Pathology report",
    });
  }
  return {
    resourceType: "DiagnosticReport",
    id: String(r.orderId),
    identifier: [{ system: SYS_HIMS_REPORT, value: String(r.orderId) }],
    status: fhirReportStatus(r.status),
    category: [{
      coding: [{
        system: "http://terminology.hl7.org/CodeSystem/v2-0074",
        code: "LAB",
        display: "Laboratory",
      }],
    }],
    code: { text: "Pathology panel" },
    subject: { reference: `Patient/${r.patientId}` },
    effectiveDateTime: new Date(r.orderDate).toISOString(),
    issued: r.reportDate ? new Date(r.reportDate).toISOString() : undefined,
    result: r.resultIds.map((id) => ({ reference: `Observation/${id}` })),
    presentedForm: presented.length ? presented : undefined,
    conclusion: r.conclusion ?? undefined,
  };
}
