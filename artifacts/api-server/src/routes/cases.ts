import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, desc, sql, and } from "drizzle-orm";
import { db, casesTable, patientsTable } from "@workspace/db";
import {
  ListCasesQueryParams,
  ListCasesResponse,
  CreateCaseBody,
  GetCaseParams,
  GetCaseResponse,
  UpdateCaseParams,
  UpdateCaseBody,
  UpdateCaseResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

async function generateCaseNumber(): Promise<string> {
  const result = await db.execute(sql`SELECT nextval('case_number_seq') as seq`);
  const next = Number(result.rows[0].seq);
  return `CASE-${String(next).padStart(5, "0")}`;
}

router.get("/cases", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListCasesQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const conditions = [];
  if (params.data.patientId) {
    conditions.push(eq(casesTable.patientId, params.data.patientId));
  }
  if (params.data.status) {
    conditions.push(eq(casesTable.status, params.data.status));
  }

  const cases = await db
    .select({
      id: casesTable.id,
      caseNumber: casesTable.caseNumber,
      patientId: casesTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientMrn: patientsTable.mrn,
      status: casesTable.status,
      type: casesTable.type,
      diagnosis: casesTable.diagnosis,
      createdAt: casesTable.createdAt,
      updatedAt: casesTable.updatedAt,
    })
    .from(casesTable)
    .leftJoin(patientsTable, eq(casesTable.patientId, patientsTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(casesTable.createdAt));

  res.json(ListCasesResponse.parse(cases));
});

router.post("/cases", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = CreateCaseBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [created] = await db
    .insert(casesTable)
    .values({
      ...parsed.data,
      caseNumber: await generateCaseNumber(),
    })
    .returning();

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, created.patientId));

  res.status(201).json(
    GetCaseResponse.parse({
      ...created,
      patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
      patientMrn: patient?.mrn || null,
    })
  );
});

router.get("/cases/:id", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const params = GetCaseParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [c] = await db
    .select({
      id: casesTable.id,
      caseNumber: casesTable.caseNumber,
      patientId: casesTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientMrn: patientsTable.mrn,
      status: casesTable.status,
      type: casesTable.type,
      diagnosis: casesTable.diagnosis,
      createdAt: casesTable.createdAt,
      updatedAt: casesTable.updatedAt,
    })
    .from(casesTable)
    .leftJoin(patientsTable, eq(casesTable.patientId, patientsTable.id))
    .where(eq(casesTable.id, params.data.id));

  if (!c) {
    res.status(404).json({ error: "Case not found" });
    return;
  }

  res.json(GetCaseResponse.parse(c));
});

router.patch("/cases/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdateCaseParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateCaseBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [updated] = await db
    .update(casesTable)
    .set(parsed.data)
    .where(eq(casesTable.id, params.data.id))
    .returning();

  if (!updated) {
    res.status(404).json({ error: "Case not found" });
    return;
  }

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, updated.patientId));

  res.json(
    UpdateCaseResponse.parse({
      ...updated,
      patientName: patient ? `${patient.firstName} ${patient.lastName}` : null,
      patientMrn: patient?.mrn || null,
    })
  );
});

export default router;
