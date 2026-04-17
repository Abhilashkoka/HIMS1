import { requireAuth } from "../middleware/auth";
import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, doctorsTable, departmentsTable } from "@workspace/db";
import {
  ListDoctorsQueryParams,
  ListDoctorsResponse,
  CreateDoctorBody,
  GetDoctorParams,
  GetDoctorResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/doctors", requireAuth, async (req, res): Promise<void> => {
  const params = ListDoctorsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  let query = db
    .select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
      specialization: doctorsTable.specialization,
      departmentId: doctorsTable.departmentId,
      departmentName: departmentsTable.name,
      phone: doctorsTable.phone,
      email: doctorsTable.email,
      licenseNumber: doctorsTable.licenseNumber,
      isAvailable: doctorsTable.isAvailable,
      createdAt: doctorsTable.createdAt,
    })
    .from(doctorsTable)
    .leftJoin(departmentsTable, eq(doctorsTable.departmentId, departmentsTable.id))
    .$dynamic();

  if (params.data.departmentId) {
    query = query.where(eq(doctorsTable.departmentId, params.data.departmentId));
  }

  const doctors = await query;
  res.json(ListDoctorsResponse.parse(doctors));
});

router.post("/doctors", requireAuth, async (req, res): Promise<void> => {
  const parsed = CreateDoctorBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const [doctor] = await db.insert(doctorsTable).values(parsed.data).returning();
  res.status(201).json(doctor);
});

router.get("/doctors/:id", requireAuth, async (req, res): Promise<void> => {
  const params = GetDoctorParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const [doctor] = await db
    .select({
      id: doctorsTable.id,
      firstName: doctorsTable.firstName,
      lastName: doctorsTable.lastName,
      specialization: doctorsTable.specialization,
      departmentId: doctorsTable.departmentId,
      departmentName: departmentsTable.name,
      phone: doctorsTable.phone,
      email: doctorsTable.email,
      licenseNumber: doctorsTable.licenseNumber,
      isAvailable: doctorsTable.isAvailable,
      createdAt: doctorsTable.createdAt,
    })
    .from(doctorsTable)
    .leftJoin(departmentsTable, eq(doctorsTable.departmentId, departmentsTable.id))
    .where(eq(doctorsTable.id, params.data.id));

  if (!doctor) {
    res.status(404).json({ error: "Doctor not found" });
    return;
  }

  res.json(GetDoctorResponse.parse(doctor));
});

export default router;
