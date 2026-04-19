import { pgTable, serial, integer, varchar, text, timestamp, date } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";
import { doctorsTable } from "./doctors";
import { casesTable } from "./cases";
import { authBranchesTable } from "./auth";

export const otRoomsTable = pgTable("ot_rooms", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 100 }).notNull(),
  roomNumber: varchar("room_number", { length: 20 }).notNull(),
  status: varchar("status", { length: 20 }).notNull().default("available"),
  equipment: text("equipment"),
  notes: text("notes"),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const otBookingsTable = pgTable("ot_bookings", {
  id: serial("id").primaryKey(),
  otRoomId: integer("ot_room_id").notNull().references(() => otRoomsTable.id),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  doctorId: integer("doctor_id").notNull().references(() => doctorsTable.id),
  caseId: integer("case_id").references(() => casesTable.id),
  operationCategory: varchar("operation_category", { length: 100 }).notNull(),
  operationName: varchar("operation_name", { length: 200 }),
  operationType: varchar("operation_type", { length: 100 }),
  description: text("description").notNull(),
  operationDate: timestamp("operation_date", { withTimezone: true }).notNull(),
  startTime: varchar("start_time", { length: 10 }),
  endTime: varchar("end_time", { length: 10 }),
  status: varchar("status", { length: 20 }).notNull().default("scheduled"),
  assistantConsultant1: varchar("assistant_consultant_1", { length: 200 }),
  assistantConsultant2: varchar("assistant_consultant_2", { length: 200 }),
  anesthetist: varchar("anesthetist", { length: 200 }),
  anesthesiaType: varchar("anesthesia_type", { length: 100 }),
  otTechnician: varchar("ot_technician", { length: 200 }),
  otAssistant: varchar("ot_assistant", { length: 200 }),
  remark: text("remark"),
  result: text("result"),
  serialNo: varchar("serial_no", { length: 100 }),
  manufacturer: varchar("manufacturer", { length: 200 }),
  iolName: varchar("iol_name", { length: 200 }),
  iolModel: varchar("iol_model", { length: 200 }),
  batchNo: varchar("batch_no", { length: 100 }),
  iolType: varchar("iol_type", { length: 100 }),
  axialLength: varchar("axial_length", { length: 50 }),
  aConstant: varchar("a_constant", { length: 50 }),
  iolPower: varchar("iol_power", { length: 50 }),
  optinDioptor: varchar("optin_dioptor", { length: 50 }),
  acPc: varchar("ac_pc", { length: 50 }),
  mfgDate: varchar("mfg_date", { length: 50 }),
  expiryDate: varchar("expiry_date", { length: 50 }),
  supplier: varchar("supplier", { length: 200 }),
  purchasePrice: varchar("purchase_price", { length: 50 }),
  mrp: varchar("mrp", { length: 50 }),
  invoiceNo: varchar("invoice_no", { length: 100 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertOtRoomSchema = createInsertSchema(otRoomsTable).omit({ id: true, createdAt: true });
export const insertOtBookingSchema = createInsertSchema(otBookingsTable).omit({ id: true, createdAt: true, updatedAt: true });

export type InsertOtRoom = z.infer<typeof insertOtRoomSchema>;
export type OtRoom = typeof otRoomsTable.$inferSelect;
export type InsertOtBooking = z.infer<typeof insertOtBookingSchema>;
export type OtBooking = typeof otBookingsTable.$inferSelect;
