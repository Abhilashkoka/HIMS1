/**
 * FHIR R4 read-only endpoints (Phase 3 batch 3a).
 *
 * Mounted under /api/fhir/R4/* so it inherits the existing JWT auth and
 * rate-limiter middleware. Authorization is via the existing RBAC engine —
 * a new permission `fhir.read` (action="view") would be ideal, but we
 * reuse the per-module view permissions for now:
 *   - Patient                → opd.view
 *   - Encounter              → opd.view
 *   - Observation            → pathology.view
 *   - DiagnosticReport       → pathology.view
 *
 * Supported (subset of FHIR search):
 *   GET /fhir/R4/metadata
 *   GET /fhir/R4/Patient/:id
 *   GET /fhir/R4/Patient?identifier=<system|value>&name=&birthdate=YYYY-MM-DD&_count=&_offset=
 *   GET /fhir/R4/Encounter/:compositeId         (e.g. opd-123, ipd-45)
 *   GET /fhir/R4/Encounter?patient=Patient/<id>&_count=&_offset=
 *   GET /fhir/R4/Observation/:id
 *   GET /fhir/R4/Observation?patient=Patient/<id>&category=laboratory&_count=&_offset=
 *   GET /fhir/R4/DiagnosticReport/:orderId
 *   GET /fhir/R4/DiagnosticReport?patient=Patient/<id>&_count=&_offset=
 *
 * All responses use Content-Type: application/fhir+json. Errors are returned
 * as OperationOutcome resources with appropriate HTTP statuses.
 */

import { Router, type Request } from "express";
import { db } from "@workspace/db";
import { and, eq, or, ilike, sql } from "drizzle-orm";
import {
  patientsTable,
  opdVisitsTable,
  ipdAdmissionsTable,
  pathOrdersTable,
  pathOrderTestsTable,
  pathSamplesTable,
  pathResultsTable,
  pathReportsTable,
  pathTestMasterTable,
} from "@workspace/db";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import {
  patientToFhir,
  encounterToFhir,
  observationToFhir,
  diagnosticReportToFhir,
} from "../fhir/mappers";
import { bundleSearchset, sendFhir, sendOperationOutcome } from "../fhir/bundle";

const router = Router();

// ─── Helpers ────────────────────────────────────────────────────────────────

function baseUrl(req: Request): string {
  const proto = (req.get("x-forwarded-proto") ?? req.protocol) || "http";
  const host = req.get("x-forwarded-host") ?? req.get("host") ?? "localhost";
  return `${proto}://${host}/api/fhir/R4`;
}

function selfUrl(req: Request): string {
  const proto = (req.get("x-forwarded-proto") ?? req.protocol) || "http";
  const host = req.get("x-forwarded-host") ?? req.get("host") ?? "localhost";
  return `${proto}://${host}${req.originalUrl}`;
}

function parsePaging(req: Request): { limit: number; offset: number } {
  const limit = Math.min(200, Math.max(1, Number(req.query._count ?? 20)));
  const offset = Math.max(0, Number(req.query._offset ?? 0));
  return { limit, offset };
}

function parsePatientRef(ref: unknown): number | null {
  if (typeof ref !== "string") return null;
  // Accept "Patient/123" or just "123".
  const m = ref.match(/^(?:Patient\/)?(\d+)$/);
  return m ? Number(m[1]) : null;
}

function parseCompositeEncounterId(s: string): { kind: "opd" | "ipd"; id: number } | null {
  const m = s.match(/^(opd|ipd)-(\d+)$/);
  if (!m) return null;
  return { kind: m[1] as "opd" | "ipd", id: Number(m[2]) };
}

const fhirAuth = [requireAuth];

// ─── CapabilityStatement ────────────────────────────────────────────────────

router.get("/fhir/R4/metadata", ...fhirAuth, (req, res) => {
  sendFhir(res, {
    resourceType: "CapabilityStatement",
    status: "active",
    date: new Date().toISOString(),
    kind: "instance",
    software: { name: "HIMS API", version: "phase-3a" },
    implementation: { description: "HIMS FHIR R4 (read-only)", url: baseUrl(req) },
    fhirVersion: "4.0.1",
    format: ["application/fhir+json"],
    rest: [{
      mode: "server",
      security: { description: "Bearer JWT (HIMS auth) + RBAC (opd/pathology view)" },
      resource: [
        {
          type: "Patient",
          interaction: [{ code: "read" }, { code: "search-type" }],
          searchParam: [
            { name: "identifier", type: "token" },
            { name: "name", type: "string" },
            { name: "birthdate", type: "date" },
          ],
        },
        {
          type: "Encounter",
          interaction: [{ code: "read" }, { code: "search-type" }],
          searchParam: [{ name: "patient", type: "reference" }],
        },
        {
          type: "Observation",
          interaction: [{ code: "read" }, { code: "search-type" }],
          searchParam: [
            { name: "patient", type: "reference" },
            { name: "category", type: "token" },
          ],
        },
        {
          type: "DiagnosticReport",
          interaction: [{ code: "read" }, { code: "search-type" }],
          searchParam: [{ name: "patient", type: "reference" }],
        },
      ],
    }],
  });
});

// ─── Patient ────────────────────────────────────────────────────────────────

router.get(
  "/fhir/R4/Patient/:id",
  ...fhirAuth,
  requireRbac("opd", null, null, "view"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        return sendOperationOutcome(res, 400, "error", "invalid", "Patient id must be numeric");
      }
      const rows = await db.select().from(patientsTable).where(eq(patientsTable.id, id)).limit(1);
      if (!rows.length) {
        return sendOperationOutcome(res, 404, "error", "not-found", `Patient/${id} not found`);
      }
      sendFhir(res, patientToFhir(rows[0] as never));
    } catch (err) {
      sendOperationOutcome(res, 500, "error", "exception", (err as Error).message);
    }
  }
);

router.get(
  "/fhir/R4/Patient",
  ...fhirAuth,
  requireRbac("opd", null, null, "view"),
  async (req, res) => {
    try {
      const { limit, offset } = parsePaging(req);
      const wheres: ReturnType<typeof eq>[] = [];

      const identifier = req.query.identifier;
      if (typeof identifier === "string") {
        // Accept "<system>|<value>" or just "<value>" — match against MRN or
        // ABHA ID (the two business identifiers we currently expose).
        const value = identifier.includes("|") ? identifier.split("|")[1] : identifier;
        if (value) {
          wheres.push(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            or(eq(patientsTable.mrn, value), eq(patientsTable.abhaId, value)) as any
          );
        }
      }
      const name = req.query.name;
      if (typeof name === "string" && name.length) {
        const pat = `%${name}%`;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        wheres.push(or(ilike(patientsTable.firstName, pat), ilike(patientsTable.lastName, pat)) as any);
      }
      const birthdate = req.query.birthdate;
      if (typeof birthdate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(birthdate)) {
        wheres.push(sql`date(${patientsTable.dateOfBirth}) = ${birthdate}` as never);
      }

      const baseQ = wheres.length
        ? db.select().from(patientsTable).where(and(...wheres))
        : db.select().from(patientsTable);
      const rows = await baseQ.limit(limit).offset(offset);

      const totalRows = await (wheres.length
        ? db.select({ c: sql<number>`count(*)::int` }).from(patientsTable).where(and(...wheres))
        : db.select({ c: sql<number>`count(*)::int` }).from(patientsTable));

      sendFhir(res, bundleSearchset({
        baseUrl: baseUrl(req),
        resources: rows.map((r) => patientToFhir(r as never)),
        total: totalRows[0]?.c ?? rows.length,
        selfUrl: selfUrl(req),
      }));
    } catch (err) {
      sendOperationOutcome(res, 500, "error", "exception", (err as Error).message);
    }
  }
);

// ─── Encounter ──────────────────────────────────────────────────────────────

async function fetchEncounterRow(kind: "opd" | "ipd", id: number) {
  if (kind === "opd") {
    const rows = await db.select().from(opdVisitsTable).where(eq(opdVisitsTable.id, id)).limit(1);
    if (!rows.length) return null;
    const r = rows[0];
    return {
      id: r.id,
      kind: "opd" as const,
      patientId: r.patientId,
      doctorId: r.doctorId,
      startDate: r.visitDate,
      endDate: null,
      status: r.status,
      diagnosis: r.diagnosis,
    };
  }
  const rows = await db.select().from(ipdAdmissionsTable).where(eq(ipdAdmissionsTable.id, id)).limit(1);
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: r.id,
    kind: "ipd" as const,
    patientId: r.patientId,
    doctorId: r.doctorId,
    startDate: r.admissionDate,
    endDate: r.dischargeDate,
    status: r.status,
    diagnosis: r.diagnosis,
  };
}

router.get(
  "/fhir/R4/Encounter/:id",
  ...fhirAuth,
  requireRbac("opd", null, null, "view"),
  async (req, res) => {
    try {
      const parsed = parseCompositeEncounterId(String(req.params.id));
      if (!parsed) {
        return sendOperationOutcome(res, 400, "error", "invalid", "Encounter id must be 'opd-<n>' or 'ipd-<n>'");
      }
      const row = await fetchEncounterRow(parsed.kind, parsed.id);
      if (!row) {
        return sendOperationOutcome(res, 404, "error", "not-found", `Encounter/${req.params.id} not found`);
      }
      sendFhir(res, encounterToFhir(row));
    } catch (err) {
      sendOperationOutcome(res, 500, "error", "exception", (err as Error).message);
    }
  }
);

router.get(
  "/fhir/R4/Encounter",
  ...fhirAuth,
  requireRbac("opd", null, null, "view"),
  async (req, res) => {
    try {
      const { limit, offset } = parsePaging(req);
      const patientId = parsePatientRef(req.query.patient);
      if (patientId == null) {
        return sendOperationOutcome(res, 400, "error", "invalid", "Encounter search requires patient=Patient/<id>");
      }

      // Pull both OPD + IPD encounters for the patient. Compute exact totals
      // from COUNT queries so paging metadata is correct even on large data
      // sets; cap row fetches at limit+offset to bound memory.
      const [opdCountRows, ipdCountRows, opdRows, ipdRows] = await Promise.all([
        db.select({ c: sql<number>`count(*)::int` }).from(opdVisitsTable).where(eq(opdVisitsTable.patientId, patientId)),
        db.select({ c: sql<number>`count(*)::int` }).from(ipdAdmissionsTable).where(eq(ipdAdmissionsTable.patientId, patientId)),
        db.select().from(opdVisitsTable).where(eq(opdVisitsTable.patientId, patientId)).limit(limit + offset),
        db.select().from(ipdAdmissionsTable).where(eq(ipdAdmissionsTable.patientId, patientId)).limit(limit + offset),
      ]);
      const exactTotal = (opdCountRows[0]?.c ?? 0) + (ipdCountRows[0]?.c ?? 0);

      const merged = [
        ...opdRows.map((r) => ({
          id: r.id,
          kind: "opd" as const,
          patientId: r.patientId,
          doctorId: r.doctorId,
          startDate: r.visitDate,
          endDate: null as Date | null,
          status: r.status,
          diagnosis: r.diagnosis,
        })),
        ...ipdRows.map((r) => ({
          id: r.id,
          kind: "ipd" as const,
          patientId: r.patientId,
          doctorId: r.doctorId,
          startDate: r.admissionDate,
          endDate: r.dischargeDate,
          status: r.status,
          diagnosis: r.diagnosis,
        })),
      ].sort((a, b) => +new Date(b.startDate) - +new Date(a.startDate));

      const page = merged.slice(offset, offset + limit);

      sendFhir(res, bundleSearchset({
        baseUrl: baseUrl(req),
        resources: page.map(encounterToFhir),
        total: exactTotal,
        selfUrl: selfUrl(req),
      }));
    } catch (err) {
      sendOperationOutcome(res, 500, "error", "exception", (err as Error).message);
    }
  }
);

// ─── Observation (lab parameter result) ─────────────────────────────────────

async function fetchObservationRow(id: number) {
  // path_results does not directly carry patientId — we have to join
  // path_results -> path_samples -> path_orders -> patient.
  const rows = await db
    .select({
      r: pathResultsTable,
      patientId: pathOrdersTable.patientId,
      testName: pathTestMasterTable.name,
    })
    .from(pathResultsTable)
    .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
    .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
    .leftJoin(pathTestMasterTable, eq(pathResultsTable.testId, pathTestMasterTable.id))
    .where(eq(pathResultsTable.id, id))
    .limit(1);
  if (!rows.length) return null;
  const { r, patientId, testName } = rows[0];
  return {
    id: r.id,
    patientId,
    parameter: r.parameter,
    value: r.value,
    unit: r.unit,
    flag: r.flag,
    status: r.status,
    enteredAt: r.enteredAt,
    approvedAt: r.approvedAt,
    testName,
  };
}

router.get(
  "/fhir/R4/Observation/:id",
  ...fhirAuth,
  requireRbac("pathology", null, null, "view"),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id)) {
        return sendOperationOutcome(res, 400, "error", "invalid", "Observation id must be numeric");
      }
      const row = await fetchObservationRow(id);
      if (!row) {
        return sendOperationOutcome(res, 404, "error", "not-found", `Observation/${id} not found`);
      }
      sendFhir(res, observationToFhir(row));
    } catch (err) {
      sendOperationOutcome(res, 500, "error", "exception", (err as Error).message);
    }
  }
);

router.get(
  "/fhir/R4/Observation",
  ...fhirAuth,
  requireRbac("pathology", null, null, "view"),
  async (req, res) => {
    try {
      const { limit, offset } = parsePaging(req);
      const patientId = parsePatientRef(req.query.patient);
      if (patientId == null) {
        return sendOperationOutcome(res, 400, "error", "invalid", "Observation search requires patient=Patient/<id>");
      }
      // category=laboratory is the only category we emit; reject others.
      const cat = req.query.category;
      if (typeof cat === "string" && cat && cat !== "laboratory") {
        return sendFhir(res, bundleSearchset({ baseUrl: baseUrl(req), resources: [], total: 0, selfUrl: selfUrl(req) }));
      }

      const rows = await db
        .select({
          r: pathResultsTable,
          patientId: pathOrdersTable.patientId,
          testName: pathTestMasterTable.name,
        })
        .from(pathResultsTable)
        .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
        .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
        .leftJoin(pathTestMasterTable, eq(pathResultsTable.testId, pathTestMasterTable.id))
        .where(eq(pathOrdersTable.patientId, patientId))
        .limit(limit)
        .offset(offset);

      const totalRows = await db
        .select({ c: sql<number>`count(*)::int` })
        .from(pathResultsTable)
        .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
        .innerJoin(pathOrdersTable, eq(pathSamplesTable.orderId, pathOrdersTable.id))
        .where(eq(pathOrdersTable.patientId, patientId));

      sendFhir(res, bundleSearchset({
        baseUrl: baseUrl(req),
        resources: rows.map(({ r, patientId: pid, testName }) =>
          observationToFhir({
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
          })
        ),
        total: totalRows[0]?.c ?? rows.length,
        selfUrl: selfUrl(req),
      }));
    } catch (err) {
      sendOperationOutcome(res, 500, "error", "exception", (err as Error).message);
    }
  }
);

// ─── DiagnosticReport (lab order rolled up) ────────────────────────────────

async function fetchReportRow(orderId: number) {
  const rows = await db.select().from(pathOrdersTable).where(eq(pathOrdersTable.id, orderId)).limit(1);
  if (!rows.length) return null;
  const order = rows[0];
  const [resultRows, reportRows] = await Promise.all([
    db
      .select({ id: pathResultsTable.id })
      .from(pathResultsTable)
      .innerJoin(pathSamplesTable, eq(pathResultsTable.sampleId, pathSamplesTable.id))
      .where(eq(pathSamplesTable.orderId, orderId)),
    db
      .select()
      .from(pathReportsTable)
      .where(eq(pathReportsTable.orderId, orderId))
      .orderBy(sql`${pathReportsTable.createdAt} desc`)
      .limit(1),
  ]);
  const report = reportRows[0];
  return {
    orderId: order.id,
    patientId: order.patientId,
    orderDate: order.createdAt as Date,
    status: order.status,
    pdfUrl: report?.pdfUrl ?? null,
    reportDate: report?.createdAt ?? null,
    resultIds: resultRows.map((r) => r.id),
  };
}

router.get(
  "/fhir/R4/DiagnosticReport/:id",
  ...fhirAuth,
  requireRbac("pathology", null, null, "view"),
  async (req, res) => {
    try {
      const orderId = Number(req.params.id);
      if (!Number.isFinite(orderId)) {
        return sendOperationOutcome(res, 400, "error", "invalid", "DiagnosticReport id must be numeric (path order id)");
      }
      const row = await fetchReportRow(orderId);
      if (!row) {
        return sendOperationOutcome(res, 404, "error", "not-found", `DiagnosticReport/${orderId} not found`);
      }
      sendFhir(res, diagnosticReportToFhir(row));
    } catch (err) {
      sendOperationOutcome(res, 500, "error", "exception", (err as Error).message);
    }
  }
);

router.get(
  "/fhir/R4/DiagnosticReport",
  ...fhirAuth,
  requireRbac("pathology", null, null, "view"),
  async (req, res) => {
    try {
      const { limit, offset } = parsePaging(req);
      const patientId = parsePatientRef(req.query.patient);
      if (patientId == null) {
        return sendOperationOutcome(res, 400, "error", "invalid", "DiagnosticReport search requires patient=Patient/<id>");
      }
      const orderRows = await db
        .select()
        .from(pathOrdersTable)
        .where(eq(pathOrdersTable.patientId, patientId))
        .limit(limit)
        .offset(offset);

      const totalRows = await db
        .select({ c: sql<number>`count(*)::int` })
        .from(pathOrdersTable)
        .where(eq(pathOrdersTable.patientId, patientId));

      const reports = await Promise.all(orderRows.map((o) => fetchReportRow(o.id)));

      sendFhir(res, bundleSearchset({
        baseUrl: baseUrl(req),
        resources: reports.filter(Boolean).map((r) => diagnosticReportToFhir(r!)),
        total: totalRows[0]?.c ?? orderRows.length,
        selfUrl: selfUrl(req),
      }));
    } catch (err) {
      sendOperationOutcome(res, 500, "error", "exception", (err as Error).message);
    }
  }
);

export default router;
// touch: silence unused-export warnings
void pathOrderTestsTable;
