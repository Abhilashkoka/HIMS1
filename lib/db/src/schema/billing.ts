import { pgTable, serial, integer, varchar, text, real, timestamp, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { patientsTable } from "./patients";

export const billsTable = pgTable("bills", {
  id: serial("id").primaryKey(),
  patientId: integer("patient_id").notNull().references(() => patientsTable.id),
  billNumber: varchar("bill_number", { length: 30 }).notNull(),
  billType: varchar("bill_type", { length: 30 }).notNull().default("opd"),
  items: jsonb("items").notNull().$type<Array<{
    description: string;
    category: string;
    quantity: number;
    unitPrice: number;
    amount: number;
  }>>(),
  subtotal: real("subtotal").notNull(),
  discount: real("discount").default(0),
  tax: real("tax").default(0),
  totalAmount: real("total_amount").notNull(),
  paidAmount: real("paid_amount").default(0),
  paymentMode: varchar("payment_mode", { length: 20 }),
  paymentStatus: varchar("payment_status", { length: 20 }).notNull().default("pending"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertBillSchema = createInsertSchema(billsTable).omit({ id: true, createdAt: true });
export type InsertBill = z.infer<typeof insertBillSchema>;
export type Bill = typeof billsTable.$inferSelect;
