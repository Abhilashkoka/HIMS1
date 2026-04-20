/**
 * ABDM-flavoured FHIR Bundle builder (Phase 3 batch 3c).
 *
 * Given a granted consent artefact, assemble a FHIR R4 Bundle of
 * type=collection containing the resources the HIU is authorised to read.
 * Reuses the pure mappers from Phase 3a — no row formatting lives here.
 *
 * hi_types we currently honour (ABDM v3 vocabulary):
 *   - DiagnosticReport   → DiagnosticReport + child Observations
 *   - OPConsultation     → OPD Encounters + their Observations
 *   - DischargeSummary   → IPD Encounters + their Observations
 *   - WellnessRecord     → Observations only
 * Anything else is silently skipped (logged once).
 *
 * Date-range filter: applied to encounter start dates and observation
 * approvedAt timestamps. If the consent has no dateRange we include
 * everything — ABDM spec allows that.
 */

import { db } from "@workspace/db";
import { and, eq, gte, lte, inArray } from "drizzle-orm";
import {
  patientsTable,
  opdVisitsTable,
  ipdAdmissionsTable,
  pathOrdersTable,
  pathSamplesTable,
  pathResultsTable,
  pathTestMasterTable,
  pathReportsTable,
} from "@workspace/db";
import {
  patientToFhir,
  encounterToFhir,
  observationToFhir,
  diagnosticReportToFhir,
} from "../../fhir/mappers";

const KNOWN_HI_TYPES = new Set([
  "DiagnosticReport",
  "OPConsultation",
  "DischargeSummary",
  "WellnessRecord",
]);

export interface BuildBundleArgs {
  patientId: number;
  hiTypes: string[];
  fromDate: Date | string | null;
  toDate: Date | string | null;
  consentId: string;
}

export interface BuildBundleResult {
  bundle: Record<string, unknown>;
  resourceCount: number;
  skippedHiTypes: string[];
}

function dateRangeBounds(from: Date | string | null, to: Date | string | null) {
  return {
    from: from ? new Date(from) : null,
    to: to ? new Date(to) : null,
  };
}

export async function buildConsentedBundle(args: BuildBundleArgs): Promise<BuildBundleResult> {
  const { patientId, hiTypes } = args;
  const wantedTypes = hiTypes.filter((t) => KNOWN_HI_TYPES.has(t));
  const skippedHiTypes = hiTypes.filter((t) => !KNOWN_HI_TYPES.has(t));
  const { from, to } = dateRangeBounds(args.fromDate, args.toDate);

  // Always include the Patient header.
  const patientRows = await db
    .select()
    .from(patientsTable)
    .where(eq(patientsTable.id, patientId))
    .limit(1);
  if (!patientRows.length) {
    throw new Error(`Patient ${patientId} not found`);
  }
  const entries: Array<{ fullUrl: string; resource: Record<string, unknown> }> = [];
  const patientResource = patientToFhir(patientRows[0] as never);
  entries.push({
    fullUrl: `urn:uuid:patient-${patientId}`,
    resource: patientResource,
  });

  const wantsOpd = wantedTypes.includes("OPConsultation");
  const wantsIpd = wantedTypes.includes("DischargeSummary");
  const wantsDr = wantedTypes.includes("DiagnosticReport");
  const wantsWellness = wantedTypes.includes("WellnessRecord");
  // Pathology Observations are only included when the consent explicitly
  // covers DiagnosticReport or WellnessRecord. OPConsultation/DischargeSummary
  // alone do NOT authorise pulling lab Observations — that would over-disclose
  // beyond the granted hi_types.
  const wantsObs = wantsDr || wantsWellness;

  // Encounters
  if (wantsOpd) {
    const conds = [eq(opdVisitsTable.patientId, patientId)];
    if (from) conds.push(gte(opdVisitsTable.visitDate, from));
    if (to) conds.push(lte(opdVisitsTable.visitDate, to));
    const rows = await db.select().from(opdVisitsTable).where(and(...conds));
    for (const r of rows) {
      entries.push({
        fullUrl: `urn:uuid:encounter-opd-${r.id}`,
        resource: encounterToFhir({
          id: r.id,
          kind: "opd",
          patientId: r.patientId,
          doctorId: r.doctorId,
          startDate: r.visitDate,
          endDate: null,
          status: r.status,
          diagnosis: r.diagnosis,
        }),
      });
    }
  }
  if (wantsIpd) {
    const conds = [eq(ipdAdmissionsTable.patientId, patientId)];
    if (from) conds.push(gte(ipdAdmissionsTable.admissionDate, from));
    if (to) conds.push(lte(ipdAdmissionsTable.admissionDate, to));
    const rows = await db.select().from(ipdAdmissionsTable).where(and(...conds));
    for (const r of rows) {
      entries.push({
        fullUrl: `urn:uuid:encounter-ipd-${r.id}`,
        resource: encounterToFhir({
          id: r.id,
          kind: "ipd",
          patientId: r.patientId,
          doctorId: r.doctorId,
          startDate: r.admissionDate,
          endDate: r.dischargeDate,
          status: r.status,
          diagnosis: r.diagnosis,
        }),
      });
    }
  }

  // Observations + DiagnosticReports
  if (wantsObs) {
    const obsConds = [eq(pathOrdersTable.patientId, patientId)];
    if (from) obsConds.push(gte(pathResultsTable.approvedAt, from));
    if (to) obsConds.push(lte(pathResultsTable.approvedAt, to));
    const obsRows = await db
      .select({
        r: pathResultsTable,
        patientId: pathOrdersTable.patientId,
        orderId: pathOrdersTable.id,
        testName: pathTestMasterTable.name,
      })
      .from(pathResultsTable)
      .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
      .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
      .leftJoin(pathTestMasterTable, eq(pathResultsTable.testId, pathTestMasterTable.id))
      .where(and(...obsConds));

    const obsByOrder = new Map<number, number[]>();
    for (const { r, patientId: pid, orderId, testName } of obsRows) {
      entries.push({
        fullUrl: `urn:uuid:observation-${r.id}`,
        resource: observationToFhir({
          id: r.id,
          patientId: pid,
          parameter: r.parameter,
          value: r.value,
          unit: r.unit,
          flag: r.flag,
          status: r.status,
          enteredAt: r.enteredAt,
          approvedAt: r.approvedAt,
          testName,
        }),
      });
      const arr = obsByOrder.get(orderId) ?? [];
      arr.push(r.id);
      obsByOrder.set(orderId, arr);
    }

    if (wantsDr && obsByOrder.size > 0) {
      const orderIds = Array.from(obsByOrder.keys());
      const orders = await db
        .select()
        .from(pathOrdersTable)
        .where(inArray(pathOrdersTable.id, orderIds));
      const reportRows = await db
        .select()
        .from(pathReportsTable)
        .where(inArray(pathReportsTable.orderId, orderIds));
      const reportByOrder = new Map<number, typeof reportRows[0]>();
      for (const r of reportRows) {
        const existing = reportByOrder.get(r.orderId);
        if (!existing || (r.createdAt && existing.createdAt && r.createdAt > existing.createdAt)) {
          reportByOrder.set(r.orderId, r);
        }
      }
      for (const o of orders) {
        const rep = reportByOrder.get(o.id);
        entries.push({
          fullUrl: `urn:uuid:diagnosticreport-${o.id}`,
          resource: diagnosticReportToFhir({
            orderId: o.id,
            patientId: o.patientId,
            orderDate: o.createdAt as Date,
            status: o.status,
            pdfUrl: rep?.pdfUrl ?? null,
            reportDate: rep?.createdAt ?? null,
            resultIds: obsByOrder.get(o.id) ?? [],
          }),
        });
      }
    }
  }

  const bundle = {
    resourceType: "Bundle",
    id: `consent-${args.consentId}`,
    type: "collection",
    timestamp: new Date().toISOString(),
    entry: entries,
    meta: {
      tag: [
        { system: "urn:hims:consent", code: args.consentId, display: "ABDM consent artefact" },
      ],
    },
  };

  return { bundle, resourceCount: entries.length, skippedHiTypes };
}
