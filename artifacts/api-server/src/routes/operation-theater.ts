import { requireAuth } from "../middleware/auth";
import { requireRbac, assertBranchAllowed } from "../middleware/require-permission";
import { Router } from "express";
import { eq, and, desc, sql, gte, lte, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { resolveRequestBranchScope, branchScopeWhereNullable } from "../lib/branch-scope";
import {
  otRoomsTable,
  otBookingsTable,
  patientsTable,
  doctorsTable,
  casesTable,
  activityLogTable,
  authBranchesTable,
} from "@workspace/db/schema";
import {
  ListOtRoomsQueryParams,
  ListOtRoomsResponseItem,
  CreateOtRoomBody,
  UpdateOtRoomBody,
  ListOtBookingsQueryParams,
  ListOtBookingsResponseItem,
  CreateOtBookingBody,
  UpdateOtBookingBody,
} from "@workspace/api-zod";

const router = Router();

router.get("/ot/rooms", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListOtRoomsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  // Branch scope: rooms tagged with a branch_id are visible only to users in
  // that branch (org_admin/super_admin see all). Legacy rooms with NULL
  // branch_id are treated as org-wide and remain visible to everyone.
  const branchScope = resolveRequestBranchScope(req);
  const conditions: any[] = [];
  if (params.data.status) conditions.push(eq(otRoomsTable.status, params.data.status));
  const branchClause = branchScopeWhereNullable(otRoomsTable.branchId, branchScope);
  if (branchClause) conditions.push(branchClause);

  const rooms = await db
    .select({
      id: otRoomsTable.id,
      name: otRoomsTable.name,
      roomNumber: otRoomsTable.roomNumber,
      status: otRoomsTable.status,
      equipment: otRoomsTable.equipment,
      notes: otRoomsTable.notes,
      branchId: otRoomsTable.branchId,
      branchName: authBranchesTable.name,
      createdAt: otRoomsTable.createdAt,
    })
    .from(otRoomsTable)
    .leftJoin(authBranchesTable, eq(otRoomsTable.branchId, authBranchesTable.id))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(otRoomsTable.roomNumber);

  res.json(rooms.map((r) => ListOtRoomsResponseItem.parse(r)));
});

router.get("/ot/rooms/:id", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid ID" });
    return;
  }

  const [room] = await db
    .select({
      id: otRoomsTable.id,
      name: otRoomsTable.name,
      roomNumber: otRoomsTable.roomNumber,
      status: otRoomsTable.status,
      equipment: otRoomsTable.equipment,
      notes: otRoomsTable.notes,
      branchId: otRoomsTable.branchId,
      branchName: authBranchesTable.name,
      createdAt: otRoomsTable.createdAt,
    })
    .from(otRoomsTable)
    .leftJoin(authBranchesTable, eq(otRoomsTable.branchId, authBranchesTable.id))
    .where(eq(otRoomsTable.id, id));

  if (!room) {
    res.status(404).json({ error: "OT room not found" });
    return;
  }

  // Branch scope: room with a branch_id is restricted to that branch.
  // Legacy rooms (NULL branch_id) remain accessible to everyone.
  if (room.branchId != null && !assertBranchAllowed(req, res, room.branchId)) return;

  res.json(ListOtRoomsResponseItem.parse(room));
});

router.post("/ot/rooms", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreateOtRoomBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  // Branch enforcement on create. Branch-scoped users (anyone other than
  // org_admin / super_admin) MUST tag the room with their own branch — null
  // or foreign branch IDs are rejected so this endpoint cannot be used to
  // re-introduce org-wide rooms after the schema has gained branch_id.
  // org_admin / super_admin may explicitly leave branch_id null (legacy
  // org-wide rooms) or set any branch.
  const scope = resolveRequestBranchScope(req);
  let branchId = body.data.branchId ?? null;
  if (scope !== null) {
    if (branchId == null) {
      if (scope.length === 1) {
        branchId = scope[0]!;
      } else {
        res.status(400).json({ error: "branchId is required" });
        return;
      }
    }
    if (!assertBranchAllowed(req, res, branchId)) return;
  }

  const [inserted] = await db
    .insert(otRoomsTable)
    .values({ ...body.data, branchId })
    .returning();

  const [branch] = inserted.branchId != null
    ? await db.select({ name: authBranchesTable.name }).from(authBranchesTable).where(eq(authBranchesTable.id, inserted.branchId))
    : [undefined];

  await db.insert(activityLogTable).values({
    type: "ot_room_created",
    description: `OT room ${inserted.name} (${inserted.roomNumber}) created`,
  });

  res.status(201).json(ListOtRoomsResponseItem.parse({ ...inserted, branchName: branch?.name ?? null }));
});

router.patch("/ot/rooms/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid ID" });
    return;
  }

  const body = UpdateOtRoomBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  // Load current room first so we can branch-check before mutating.
  const [existing] = await db
    .select()
    .from(otRoomsTable)
    .where(eq(otRoomsTable.id, id));
  if (!existing) {
    res.status(404).json({ error: "OT room not found" });
    return;
  }

  // Branch authorization: branch-scoped users may only mutate rooms in
  // their own branch. Legacy NULL-branch rooms are NOT mutable by scoped
  // users (would otherwise let them re-tag a shared room into their branch
  // or claim it). They also cannot reassign the room to a different branch.
  const scope = resolveRequestBranchScope(req);
  if (scope !== null) {
    if (existing.branchId == null || !assertBranchAllowed(req, res, existing.branchId)) {
      if (existing.branchId == null) {
        res.status(403).json({ error: "Cannot mutate a non-branch-scoped OT room" });
      }
      return;
    }
    if (body.data.branchId !== undefined && !assertBranchAllowed(req, res, body.data.branchId ?? null)) {
      return;
    }
  }

  const [updated] = await db
    .update(otRoomsTable)
    .set(body.data)
    .where(eq(otRoomsTable.id, id))
    .returning();

  if (!updated) {
    res.status(404).json({ error: "OT room not found" });
    return;
  }

  const [branch] = updated.branchId != null
    ? await db.select({ name: authBranchesTable.name }).from(authBranchesTable).where(eq(authBranchesTable.id, updated.branchId))
    : [undefined];

  res.json(ListOtRoomsResponseItem.parse({ ...updated, branchName: branch?.name ?? null }));
});

router.get("/ot/bookings", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const params = ListOtBookingsQueryParams.safeParse(req.query);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }

  const conditions: any[] = [];
  if (params.data.status) {
    conditions.push(eq(otBookingsTable.status, params.data.status));
  }
  if (params.data.otRoomId) {
    conditions.push(eq(otBookingsTable.otRoomId, params.data.otRoomId));
  }
  // Branch scope: filter bookings by their patient's registration branch.
  const branchScope = resolveRequestBranchScope(req);
  if (branchScope !== null) {
    if (branchScope.length === 0) { res.json([]); return; }
    conditions.push(inArray(patientsTable.registrationBranchId, branchScope));
  }
  if (params.data.date) {
    const dayStart = new Date(params.data.date);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(params.data.date);
    dayEnd.setHours(23, 59, 59, 999);
    conditions.push(gte(otBookingsTable.operationDate, dayStart));
    conditions.push(lte(otBookingsTable.operationDate, dayEnd));
  }

  const bookings = await db
    .select({
      id: otBookingsTable.id,
      otRoomId: otBookingsTable.otRoomId,
      otRoomName: otRoomsTable.name,
      otRoomNumber: otRoomsTable.roomNumber,
      patientId: otBookingsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientMrn: patientsTable.mrn,
      doctorId: otBookingsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      caseId: otBookingsTable.caseId,
      caseNumber: casesTable.caseNumber,
      operationCategory: otBookingsTable.operationCategory,
      operationName: otBookingsTable.operationName,
      operationType: otBookingsTable.operationType,
      description: otBookingsTable.description,
      operationDate: otBookingsTable.operationDate,
      startTime: otBookingsTable.startTime,
      endTime: otBookingsTable.endTime,
      status: otBookingsTable.status,
      assistantConsultant1: otBookingsTable.assistantConsultant1,
      assistantConsultant2: otBookingsTable.assistantConsultant2,
      anesthetist: otBookingsTable.anesthetist,
      anesthesiaType: otBookingsTable.anesthesiaType,
      otTechnician: otBookingsTable.otTechnician,
      otAssistant: otBookingsTable.otAssistant,
      remark: otBookingsTable.remark,
      result: otBookingsTable.result,
      serialNo: otBookingsTable.serialNo,
      manufacturer: otBookingsTable.manufacturer,
      iolName: otBookingsTable.iolName,
      iolModel: otBookingsTable.iolModel,
      batchNo: otBookingsTable.batchNo,
      iolType: otBookingsTable.iolType,
      axialLength: otBookingsTable.axialLength,
      aConstant: otBookingsTable.aConstant,
      iolPower: otBookingsTable.iolPower,
      optinDioptor: otBookingsTable.optinDioptor,
      acPc: otBookingsTable.acPc,
      mfgDate: otBookingsTable.mfgDate,
      expiryDate: otBookingsTable.expiryDate,
      supplier: otBookingsTable.supplier,
      purchasePrice: otBookingsTable.purchasePrice,
      mrp: otBookingsTable.mrp,
      invoiceNo: otBookingsTable.invoiceNo,
      createdAt: otBookingsTable.createdAt,
      updatedAt: otBookingsTable.updatedAt,
    })
    .from(otBookingsTable)
    .leftJoin(otRoomsTable, eq(otBookingsTable.otRoomId, otRoomsTable.id))
    .leftJoin(patientsTable, eq(otBookingsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(otBookingsTable.doctorId, doctorsTable.id))
    .leftJoin(casesTable, eq(otBookingsTable.caseId, casesTable.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(otBookingsTable.operationDate));

  res.json(bookings.map((b) => ListOtBookingsResponseItem.parse(b)));
});

router.get("/ot/bookings/:id", requireAuth, requireRbac("ipd",null,null,"view"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid ID" });
    return;
  }

  const [booking] = await db
    .select({
      id: otBookingsTable.id,
      otRoomId: otBookingsTable.otRoomId,
      otRoomName: otRoomsTable.name,
      otRoomNumber: otRoomsTable.roomNumber,
      patientId: otBookingsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientMrn: patientsTable.mrn,
      doctorId: otBookingsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      caseId: otBookingsTable.caseId,
      caseNumber: casesTable.caseNumber,
      operationCategory: otBookingsTable.operationCategory,
      operationName: otBookingsTable.operationName,
      operationType: otBookingsTable.operationType,
      description: otBookingsTable.description,
      operationDate: otBookingsTable.operationDate,
      startTime: otBookingsTable.startTime,
      endTime: otBookingsTable.endTime,
      status: otBookingsTable.status,
      assistantConsultant1: otBookingsTable.assistantConsultant1,
      assistantConsultant2: otBookingsTable.assistantConsultant2,
      anesthetist: otBookingsTable.anesthetist,
      anesthesiaType: otBookingsTable.anesthesiaType,
      otTechnician: otBookingsTable.otTechnician,
      otAssistant: otBookingsTable.otAssistant,
      remark: otBookingsTable.remark,
      result: otBookingsTable.result,
      serialNo: otBookingsTable.serialNo,
      manufacturer: otBookingsTable.manufacturer,
      iolName: otBookingsTable.iolName,
      iolModel: otBookingsTable.iolModel,
      batchNo: otBookingsTable.batchNo,
      iolType: otBookingsTable.iolType,
      axialLength: otBookingsTable.axialLength,
      aConstant: otBookingsTable.aConstant,
      iolPower: otBookingsTable.iolPower,
      optinDioptor: otBookingsTable.optinDioptor,
      acPc: otBookingsTable.acPc,
      mfgDate: otBookingsTable.mfgDate,
      expiryDate: otBookingsTable.expiryDate,
      supplier: otBookingsTable.supplier,
      purchasePrice: otBookingsTable.purchasePrice,
      mrp: otBookingsTable.mrp,
      invoiceNo: otBookingsTable.invoiceNo,
      createdAt: otBookingsTable.createdAt,
      updatedAt: otBookingsTable.updatedAt,
    })
    .from(otBookingsTable)
    .leftJoin(otRoomsTable, eq(otBookingsTable.otRoomId, otRoomsTable.id))
    .leftJoin(patientsTable, eq(otBookingsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(otBookingsTable.doctorId, doctorsTable.id))
    .leftJoin(casesTable, eq(otBookingsTable.caseId, casesTable.id))
    .where(eq(otBookingsTable.id, id));

  if (!booking) {
    res.status(404).json({ error: "OT booking not found" });
    return;
  }

  // Branch scope: gate visibility by the booked patient's registration branch.
  const [pat] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(patientsTable)
    .where(eq(patientsTable.id, booking.patientId));
  if (pat?.branchId != null && !assertBranchAllowed(req, res, pat.branchId)) return;

  res.json(ListOtBookingsResponseItem.parse(booking));
});

router.post("/ot/bookings", requireAuth, requireRbac("ipd",null,null,"create"), async (req, res): Promise<void> => {
  const body = CreateOtBookingBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  // Branch scope: caller must be allowed to book for this patient's branch.
  const [targetPatient] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(patientsTable)
    .where(eq(patientsTable.id, body.data.patientId));
  if (!targetPatient) { res.status(404).json({ error: "Patient not found" }); return; }
  if (targetPatient.branchId != null && !assertBranchAllowed(req, res, targetPatient.branchId)) return;

  const [room] = await db
    .select()
    .from(otRoomsTable)
    .where(eq(otRoomsTable.id, body.data.otRoomId));

  if (!room) {
    res.status(404).json({ error: "OT room not found" });
    return;
  }

  // Cross-branch booking guard: a room tagged with a branch can only be
  // booked for patients registered to the same branch. Legacy rooms with
  // NULL branch_id remain org-wide and skip this check.
  if (
    room.branchId != null &&
    targetPatient.branchId != null &&
    Number(room.branchId) !== Number(targetPatient.branchId)
  ) {
    res.status(403).json({ error: "OT room belongs to a different branch than the patient" });
    return;
  }

  if (room.status !== "available") {
    res.status(409).json({ error: "OT room is not available" });
    return;
  }

  const [booking] = await db
    .insert(otBookingsTable)
    .values(body.data)
    .returning();

  await db
    .update(otRoomsTable)
    .set({ status: "blocked" })
    .where(eq(otRoomsTable.id, body.data.otRoomId));

  await db.insert(activityLogTable).values({
    type: "ot_booking_created",
    description: `OT booking created for room ${room.roomNumber} - ${body.data.operationCategory}`,
  });

  const [full] = await db
    .select({
      id: otBookingsTable.id,
      otRoomId: otBookingsTable.otRoomId,
      otRoomName: otRoomsTable.name,
      otRoomNumber: otRoomsTable.roomNumber,
      patientId: otBookingsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientMrn: patientsTable.mrn,
      doctorId: otBookingsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      caseId: otBookingsTable.caseId,
      caseNumber: casesTable.caseNumber,
      operationCategory: otBookingsTable.operationCategory,
      operationName: otBookingsTable.operationName,
      operationType: otBookingsTable.operationType,
      description: otBookingsTable.description,
      operationDate: otBookingsTable.operationDate,
      startTime: otBookingsTable.startTime,
      endTime: otBookingsTable.endTime,
      status: otBookingsTable.status,
      assistantConsultant1: otBookingsTable.assistantConsultant1,
      assistantConsultant2: otBookingsTable.assistantConsultant2,
      anesthetist: otBookingsTable.anesthetist,
      anesthesiaType: otBookingsTable.anesthesiaType,
      otTechnician: otBookingsTable.otTechnician,
      otAssistant: otBookingsTable.otAssistant,
      remark: otBookingsTable.remark,
      result: otBookingsTable.result,
      serialNo: otBookingsTable.serialNo,
      manufacturer: otBookingsTable.manufacturer,
      iolName: otBookingsTable.iolName,
      iolModel: otBookingsTable.iolModel,
      batchNo: otBookingsTable.batchNo,
      iolType: otBookingsTable.iolType,
      axialLength: otBookingsTable.axialLength,
      aConstant: otBookingsTable.aConstant,
      iolPower: otBookingsTable.iolPower,
      optinDioptor: otBookingsTable.optinDioptor,
      acPc: otBookingsTable.acPc,
      mfgDate: otBookingsTable.mfgDate,
      expiryDate: otBookingsTable.expiryDate,
      supplier: otBookingsTable.supplier,
      purchasePrice: otBookingsTable.purchasePrice,
      mrp: otBookingsTable.mrp,
      invoiceNo: otBookingsTable.invoiceNo,
      createdAt: otBookingsTable.createdAt,
      updatedAt: otBookingsTable.updatedAt,
    })
    .from(otBookingsTable)
    .leftJoin(otRoomsTable, eq(otBookingsTable.otRoomId, otRoomsTable.id))
    .leftJoin(patientsTable, eq(otBookingsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(otBookingsTable.doctorId, doctorsTable.id))
    .leftJoin(casesTable, eq(otBookingsTable.caseId, casesTable.id))
    .where(eq(otBookingsTable.id, booking.id));

  res.status(201).json(ListOtBookingsResponseItem.parse(full));
});

router.patch("/ot/bookings/:id", requireAuth, requireRbac("ipd",null,null,"edit"), async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid ID" });
    return;
  }

  const body = UpdateOtBookingBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: body.error.message });
    return;
  }

  const [existing] = await db
    .select()
    .from(otBookingsTable)
    .where(eq(otBookingsTable.id, id));

  if (!existing) {
    res.status(404).json({ error: "OT booking not found" });
    return;
  }

  // Branch scope: caller must be allowed to mutate a booking belonging to
  // this patient's registration branch.
  const [existingPatient] = await db
    .select({ branchId: patientsTable.registrationBranchId })
    .from(patientsTable)
    .where(eq(patientsTable.id, existing.patientId));
  if (existingPatient?.branchId != null && !assertBranchAllowed(req, res, existingPatient.branchId)) return;

  await db
    .update(otBookingsTable)
    .set(body.data)
    .where(eq(otBookingsTable.id, id));

  if (body.data.status === "completed" || body.data.status === "cancelled") {
    const otherActive = await db
      .select({ id: otBookingsTable.id })
      .from(otBookingsTable)
      .where(
        and(
          eq(otBookingsTable.otRoomId, existing.otRoomId),
          eq(otBookingsTable.status, "scheduled"),
        )
      )
      .limit(1);

    if (otherActive.length === 0) {
      await db
        .update(otRoomsTable)
        .set({ status: "available" })
        .where(eq(otRoomsTable.id, existing.otRoomId));
    }
  }

  const [full] = await db
    .select({
      id: otBookingsTable.id,
      otRoomId: otBookingsTable.otRoomId,
      otRoomName: otRoomsTable.name,
      otRoomNumber: otRoomsTable.roomNumber,
      patientId: otBookingsTable.patientId,
      patientName: sql<string>`concat(${patientsTable.firstName}, ' ', ${patientsTable.lastName})`,
      patientMrn: patientsTable.mrn,
      doctorId: otBookingsTable.doctorId,
      doctorName: sql<string>`concat(${doctorsTable.firstName}, ' ', ${doctorsTable.lastName})`,
      caseId: otBookingsTable.caseId,
      caseNumber: casesTable.caseNumber,
      operationCategory: otBookingsTable.operationCategory,
      operationName: otBookingsTable.operationName,
      operationType: otBookingsTable.operationType,
      description: otBookingsTable.description,
      operationDate: otBookingsTable.operationDate,
      startTime: otBookingsTable.startTime,
      endTime: otBookingsTable.endTime,
      status: otBookingsTable.status,
      assistantConsultant1: otBookingsTable.assistantConsultant1,
      assistantConsultant2: otBookingsTable.assistantConsultant2,
      anesthetist: otBookingsTable.anesthetist,
      anesthesiaType: otBookingsTable.anesthesiaType,
      otTechnician: otBookingsTable.otTechnician,
      otAssistant: otBookingsTable.otAssistant,
      remark: otBookingsTable.remark,
      result: otBookingsTable.result,
      serialNo: otBookingsTable.serialNo,
      manufacturer: otBookingsTable.manufacturer,
      iolName: otBookingsTable.iolName,
      iolModel: otBookingsTable.iolModel,
      batchNo: otBookingsTable.batchNo,
      iolType: otBookingsTable.iolType,
      axialLength: otBookingsTable.axialLength,
      aConstant: otBookingsTable.aConstant,
      iolPower: otBookingsTable.iolPower,
      optinDioptor: otBookingsTable.optinDioptor,
      acPc: otBookingsTable.acPc,
      mfgDate: otBookingsTable.mfgDate,
      expiryDate: otBookingsTable.expiryDate,
      supplier: otBookingsTable.supplier,
      purchasePrice: otBookingsTable.purchasePrice,
      mrp: otBookingsTable.mrp,
      invoiceNo: otBookingsTable.invoiceNo,
      createdAt: otBookingsTable.createdAt,
      updatedAt: otBookingsTable.updatedAt,
    })
    .from(otBookingsTable)
    .leftJoin(otRoomsTable, eq(otBookingsTable.otRoomId, otRoomsTable.id))
    .leftJoin(patientsTable, eq(otBookingsTable.patientId, patientsTable.id))
    .leftJoin(doctorsTable, eq(otBookingsTable.doctorId, doctorsTable.id))
    .leftJoin(casesTable, eq(otBookingsTable.caseId, casesTable.id))
    .where(eq(otBookingsTable.id, id));

  res.json(ListOtBookingsResponseItem.parse(full));
});

export default router;
