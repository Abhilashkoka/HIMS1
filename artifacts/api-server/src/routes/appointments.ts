import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { eq, and, desc, sql } from "drizzle-orm";
import { db, appointmentsTable, patientsTable, doctorsTable, activityLogTable, opdQueueTable } from "@workspace/db";
import { updateCheckupServiceByOrder } from "./health-checkup-billing";
import {
  ListAppointmentsQueryParams,
  ListAppointmentsResponse,
  CreateAppointmentBody,
  UpdateAppointmentParams,
  UpdateAppointmentBody,
  UpdateAppointmentResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/appointments", requireAuth, requireRbac("opd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListAppointmentsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  let conditions = [];
  if (params.data.doctorId) conditions.push(eq(appointmentsTable.doctorId, params.data.doctorId));
  if (params.data.patientId) conditions.push(eq(appointmentsTable.patientId, params.data.patientId));
  if (params.data.status) conditions.push(eq(appointmentsTable.status, params.data.status));

  const baseQuery = db
    .select({
      id: appointmentsTable.id,
      patientId: appointmentsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      doctorId: appointmentsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      appointmentDate: appointmentsTable.appointmentDate,
      duration: appointmentsTable.duration,
      type: appointmentsTable.type,
      status: appointmentsTable.status,
      priority: appointmentsTable.priority,
      notes: appointmentsTable.notes,
      createdAt: appointmentsTable.createdAt,
    })
    .from(appointmentsTable)
    .leftJoin(patientsTable, eq(appointmentsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(appointmentsTable.doctorId, doctorsTable.id))
    .orderBy(desc(appointmentsTable.appointmentDate));

  const appointments = conditions.length > 0
    ? await baseQuery.where(conditions[0])
    : await baseQuery;

  res.json(ListAppointmentsResponse.parse(appointments));
});

router.post("/appointments", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const parsed = CreateAppointmentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const appointmentPriority = parsed.data.priority || "normal";

  const [appointment] = await db.insert(appointmentsTable).values({
    patientId: parsed.data.patientId,
    doctorId: parsed.data.doctorId,
    appointmentDate: new Date(parsed.data.appointmentDate),
    duration: parsed.data.duration,
    type: parsed.data.type,
    priority: appointmentPriority,
    notes: parsed.data.notes,
  }).returning();

  const [patient] = await db.select().from(patientsTable).where(eq(patientsTable.id, parsed.data.patientId));
  const patientFullName = patient ? `${patient.firstName} ${patient.lastName}` : "Unknown";

  await db.insert(activityLogTable).values({
    type: "appointment",
    description: `Appointment scheduled for ${patientFullName}`,
    patientName: patient ? patientFullName : null,
  });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const [maxToken] = await db
    .select({ max: sql<number>`COALESCE(MAX(${opdQueueTable.tokenNumber}), 0)` })
    .from(opdQueueTable)
    .where(and(
      sql`${opdQueueTable.checkInTime} >= ${today}`,
      sql`${opdQueueTable.checkInTime} <= ${todayEnd}`
    ));

  const tokenNumber = (maxToken?.max ?? 0) + 1;

  const queuePriorityMap: Record<string, string> = {
    very_urgent: "emergency",
    urgent: "urgent",
    normal: "normal",
    low: "normal",
  };

  await db.insert(opdQueueTable).values({
    patientId: parsed.data.patientId,
    doctorId: parsed.data.doctorId,
    tokenNumber,
    priority: queuePriorityMap[appointmentPriority] || "normal",
    chiefComplaint: parsed.data.notes,
  });

  await db.insert(activityLogTable).values({
    type: "queue_add",
    description: `${patientFullName} added to OPD queue (Token #${tokenNumber}) via appointment`,
    patientName: patient ? patientFullName : null,
  });

  res.status(201).json(appointment);
});

router.patch("/appointments/:id", requireAuth, requireRbac("opd",null,null,"edit"), async (req, res): Promise<void> => {
  const params = UpdateAppointmentParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const parsed = UpdateAppointmentBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const updates: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.appointmentDate) {
    updates.appointmentDate = new Date(parsed.data.appointmentDate);
  }

  const [appointment] = await db.update(appointmentsTable).set(updates).where(eq(appointmentsTable.id, params.data.id)).returning();
  if (!appointment) {
    res.status(404).json({ error: "Appointment not found" });
    return;
  }

  if (parsed.data.status === "completed") {
    updateCheckupServiceByOrder(params.data.id, "OPD").catch(() => {});
  }

  res.json(UpdateAppointmentResponse.parse(appointment));
});

export default router;
