import { pgTable, serial, varchar, text, boolean, timestamp, integer, numeric, date, jsonb, index, uuid } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { departmentsTable } from "./departments";
import { authBranchesTable } from "./auth";
import { patientsTable } from "./patients";

export const invCategoriesTable = pgTable("inv_categories", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 150 }).notNull(),
  parentId: integer("parent_id"),
  orgType: varchar("org_type", { length: 20 }).notNull().default("hospital"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invHsnCodesTable = pgTable("inv_hsn_codes", {
  id: serial("id").primaryKey(),
  code: varchar("code", { length: 20 }).notNull().unique(),
  description: varchar("description", { length: 500 }).notNull(),
  gstRate: numeric("gst_rate", { precision: 5, scale: 2 }).notNull().default("18"),
  codeType: varchar("code_type", { length: 10 }).notNull().default("hsn"),
  isActive: boolean("is_active").notNull().default(true),
});

export const invItemsTable = pgTable("inv_items", {
  id: serial("id").primaryKey(),
  itemCode: varchar("item_code", { length: 30 }).notNull().unique(),
  barcode: varchar("barcode", { length: 100 }),
  name: varchar("name", { length: 250 }).notNull(),
  genericName: varchar("generic_name", { length: 250 }),
  categoryId: integer("category_id").references(() => invCategoriesTable.id),
  subCategoryId: integer("sub_category_id").references(() => invCategoriesTable.id),
  unitOfMeasure: varchar("unit_of_measure", { length: 30 }).notNull().default("Nos"),
  hsnCode: varchar("hsn_code", { length: 20 }),
  gstRate: numeric("gst_rate", { precision: 5, scale: 2 }).default("18"),
  reorderLevel: integer("reorder_level").notNull().default(10),
  maxLevel: integer("max_level").notNull().default(500),
  minLevel: integer("min_level").notNull().default(5),
  isExpiryTracked: boolean("is_expiry_tracked").notNull().default(false),
  isBatchTracked: boolean("is_batch_tracked").notNull().default(false),
  storageCondition: varchar("storage_condition", { length: 100 }),
  itemType: varchar("item_type", { length: 30 }).notNull().default("general"),
  manufacturer: varchar("manufacturer", { length: 200 }),
  unitCost: numeric("unit_cost", { precision: 12, scale: 2 }).default("0"),
  mrp: numeric("mrp", { precision: 12, scale: 2 }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invVendorsTable = pgTable("inv_vendors", {
  id: serial("id").primaryKey(),
  name: varchar("name", { length: 250 }).notNull(),
  contactPerson: varchar("contact_person", { length: 150 }),
  phone: varchar("phone", { length: 20 }),
  email: varchar("email", { length: 200 }),
  gstin: varchar("gstin", { length: 20 }),
  pan: varchar("pan", { length: 15 }),
  address: text("address"),
  city: varchar("city", { length: 100 }),
  state: varchar("state", { length: 100 }),
  paymentTerms: varchar("payment_terms", { length: 50 }).default("Net 30"),
  leadTimeDays: integer("lead_time_days").default(7),
  vendorType: varchar("vendor_type", { length: 30 }).default("supplier"),
  rating: numeric("rating", { precision: 3, scale: 1 }).default("0"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invVendorItemsTable = pgTable("inv_vendor_items", {
  id: serial("id").primaryKey(),
  vendorId: integer("vendor_id").notNull().references(() => invVendorsTable.id),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  vendorItemCode: varchar("vendor_item_code", { length: 50 }),
  isPreferred: boolean("is_preferred").notNull().default(false),
  lastSupplyDate: date("last_supply_date"),
  remarks: text("remarks"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invRateContractsTable = pgTable("inv_rate_contracts", {
  id: serial("id").primaryKey(),
  contractNumber: varchar("contract_number", { length: 30 }).notNull(),
  vendorId: integer("vendor_id").notNull().references(() => invVendorsTable.id),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  contractRate: numeric("contract_rate", { precision: 12, scale: 2 }).notNull(),
  gstRate: numeric("gst_rate", { precision: 5, scale: 2 }).default("18"),
  minOrderQty: integer("min_order_qty").default(1),
  maxOrderQty: integer("max_order_qty"),
  validFrom: date("valid_from").notNull(),
  validTo: date("valid_to").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  title: varchar("title", { length: 300 }),
  termsConditions: text("terms_conditions"),
  createdBy: varchar("created_by", { length: 150 }),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invVendorPerformanceTable = pgTable("inv_vendor_performance", {
  id: serial("id").primaryKey(),
  vendorId: integer("vendor_id").notNull().references(() => invVendorsTable.id),
  periodMonth: integer("period_month").notNull(),
  periodYear: integer("period_year").notNull(),
  totalOrders: integer("total_orders").notNull().default(0),
  onTimeDeliveries: integer("on_time_deliveries").notNull().default(0),
  lateDeliveries: integer("late_deliveries").notNull().default(0),
  totalItemsReceived: integer("total_items_received").notNull().default(0),
  itemsRejected: integer("items_rejected").notNull().default(0),
  totalOrderValue: numeric("total_order_value", { precision: 14, scale: 2 }).default("0"),
  qualityScore: numeric("quality_score", { precision: 5, scale: 2 }),
  deliveryScore: numeric("delivery_score", { precision: 5, scale: 2 }),
  overallScore: numeric("overall_score", { precision: 5, scale: 2 }),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invIndentsTable = pgTable("inv_indents", {
  id: serial("id").primaryKey(),
  indentNumber: varchar("indent_number", { length: 30 }).notNull().unique(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  requestedBy: varchar("requested_by", { length: 150 }).notNull(),
  requestDate: date("request_date").notNull(),
  priority: varchar("priority", { length: 20 }).notNull().default("normal"),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  remarks: text("remarks"),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  approvalComments: text("approval_comments"),
  rejectedReason: text("rejected_reason"),
  autoGenerated: boolean("auto_generated").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invIndentItemsTable = pgTable("inv_indent_items", {
  id: serial("id").primaryKey(),
  indentId: integer("indent_id").notNull().references(() => invIndentsTable.id),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  requestedQty: integer("requested_qty").notNull(),
  approvedQty: integer("approved_qty"),
  currentStock: integer("current_stock").default(0),
  reorderLevel: integer("reorder_level").default(0),
  remarks: text("remarks"),
});

export const invPurchaseOrdersTable = pgTable("inv_purchase_orders", {
  id: serial("id").primaryKey(),
  poNumber: varchar("po_number", { length: 30 }).notNull().unique(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  vendorId: integer("vendor_id").notNull().references(() => invVendorsTable.id),
  indentId: integer("indent_id").references(() => invIndentsTable.id),
  orderDate: date("order_date").notNull(),
  expectedDeliveryDate: date("expected_delivery_date"),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).default("0"),
  gstAmount: numeric("gst_amount", { precision: 14, scale: 2 }).default("0"),
  grandTotal: numeric("grand_total", { precision: 14, scale: 2 }).default("0"),
  remarks: text("remarks"),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  approvalComments: text("approval_comments"),
  rejectedReason: text("rejected_reason"),
  deliveryStatus: varchar("delivery_status", { length: 20 }).default("pending"),
  createdBy: varchar("created_by", { length: 150 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invPoItemsTable = pgTable("inv_po_items", {
  id: serial("id").primaryKey(),
  poId: integer("po_id").notNull().references(() => invPurchaseOrdersTable.id),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  quantity: integer("quantity").notNull(),
  unitRate: numeric("unit_rate", { precision: 12, scale: 2 }).notNull(),
  gstRate: numeric("gst_rate", { precision: 5, scale: 2 }).default("18"),
  gstAmount: numeric("gst_amount", { precision: 12, scale: 2 }).default("0"),
  totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull(),
  receivedQty: integer("received_qty").default(0),
  pendingQty: integer("pending_qty").default(0),
  itemRemarks: text("item_remarks"),
});

export const invPoApprovalAuditTable = pgTable("inv_po_approval_audit", {
  id: serial("id").primaryKey(),
  poId: integer("po_id").notNull().references(() => invPurchaseOrdersTable.id),
  poNumber: varchar("po_number", { length: 30 }),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  priorStatus: varchar("prior_status", { length: 20 }),
  targetStatus: varchar("target_status", { length: 20 }).notNull(),
  isNoop: boolean("is_noop").notNull().default(false),
  approverUserId: integer("approver_user_id"),
  approverName: varchar("approver_name", { length: 150 }),
  approvalComments: text("approval_comments"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byPo: index("idx_po_approval_audit_po").on(t.poId, t.createdAt),
}));

export const invGrnTable = pgTable("inv_grn", {
  id: serial("id").primaryKey(),
  grnNumber: varchar("grn_number", { length: 30 }).notNull().unique(),
  poId: integer("po_id").references(() => invPurchaseOrdersTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  vendorId: integer("vendor_id").notNull().references(() => invVendorsTable.id),
  receivedBy: varchar("received_by", { length: 150 }).notNull(),
  receiveDate: date("receive_date").notNull(),
  invoiceNumber: varchar("invoice_number", { length: 50 }),
  invoiceDate: date("invoice_date"),
  invoiceAmount: numeric("invoice_amount", { precision: 14, scale: 2 }),
  taxableAmount: numeric("taxable_amount", { precision: 14, scale: 2 }).default("0"),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).default("0"),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).default("0"),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).default("0"),
  totalGstAmount: numeric("total_gst_amount", { precision: 14, scale: 2 }).default("0"),
  tcsAmount: numeric("tcs_amount", { precision: 14, scale: 2 }).default("0"),
  roundOff: numeric("round_off", { precision: 8, scale: 2 }).default("0"),
  vendorGstin: varchar("vendor_gstin", { length: 20 }),
  placeOfSupply: varchar("place_of_supply", { length: 50 }),
  supplyType: varchar("supply_type", { length: 15 }).default("intra_state"),
  eInvoiceNumber: varchar("e_invoice_number", { length: 100 }),
  eInvoiceDate: date("e_invoice_date"),
  irnNumber: varchar("irn_number", { length: 100 }),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  qcStatus: varchar("qc_status", { length: 20 }).default("pending"),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  returnNoteNumber: varchar("return_note_number", { length: 30 }),
  grnType: varchar("grn_type", { length: 20 }).default("manual"),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invGrnItemsTable = pgTable("inv_grn_items", {
  id: serial("id").primaryKey(),
  grnId: integer("grn_id").notNull().references(() => invGrnTable.id),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  batchNo: varchar("batch_no", { length: 50 }),
  expiryDate: date("expiry_date"),
  quantityReceived: integer("quantity_received").notNull(),
  quantityRejected: integer("quantity_rejected").default(0),
  quantityAccepted: integer("quantity_accepted").notNull(),
  unitRate: numeric("unit_rate", { precision: 12, scale: 2 }).notNull(),
  mrp: numeric("mrp", { precision: 12, scale: 2 }),
  hsnCode: varchar("hsn_code", { length: 20 }),
  gstRate: numeric("gst_rate", { precision: 5, scale: 2 }).default("0"),
  taxableAmount: numeric("taxable_amount", { precision: 12, scale: 2 }).default("0"),
  cgstAmount: numeric("cgst_amount", { precision: 12, scale: 2 }).default("0"),
  sgstAmount: numeric("sgst_amount", { precision: 12, scale: 2 }).default("0"),
  igstAmount: numeric("igst_amount", { precision: 12, scale: 2 }).default("0"),
  conditionOk: boolean("condition_ok").notNull().default(true),
  qcConditionOk: boolean("qc_condition_ok").default(true),
  qcQtyMatches: boolean("qc_qty_matches").default(true),
  qcExpiryValid: boolean("qc_expiry_valid").default(true),
  rejectionReason: text("rejection_reason"),
  isExpiryTracked: boolean("is_expiry_tracked").default(false),
});

export const invStockLedgerTable = pgTable("inv_stock_ledger", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  batchNo: varchar("batch_no", { length: 50 }),
  expiryDate: date("expiry_date"),
  transactionType: varchar("transaction_type", { length: 20 }).notNull(),
  transactionRefId: integer("transaction_ref_id"),
  transactionDate: date("transaction_date").notNull(),
  openingQty: integer("opening_qty").default(0),
  quantityIn: integer("quantity_in").default(0),
  quantityOut: integer("quantity_out").default(0),
  closingQty: integer("closing_qty").default(0),
  balanceQty: integer("balance_qty").notNull(),
  unitCost: numeric("unit_cost", { precision: 12, scale: 2 }).default("0"),
  totalValue: numeric("total_value", { precision: 14, scale: 2 }).default("0"),
  remarks: text("remarks"),
  createdBy: varchar("created_by", { length: 150 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invStockBalanceTable = pgTable("inv_stock_balance", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  batchNo: varchar("batch_no", { length: 50 }),
  expiryDate: date("expiry_date"),
  currentQty: integer("current_qty").notNull().default(0),
  unitCost: numeric("unit_cost", { precision: 12, scale: 2 }).default("0"),
  wacValue: numeric("wac_value", { precision: 14, scale: 2 }).default("0"),
  lastUpdated: timestamp("last_updated", { withTimezone: true }).notNull().defaultNow(),
});

export const invStockAdjustmentsTable = pgTable("inv_stock_adjustments", {
  id: serial("id").primaryKey(),
  adjustmentNumber: varchar("adjustment_number", { length: 30 }).notNull().unique(),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  batchNo: varchar("batch_no", { length: 100 }),
  adjustmentType: varchar("adjustment_type", { length: 20 }).notNull().default("positive"),
  adjustmentQty: integer("adjustment_qty").notNull(),
  openingQty: integer("opening_qty").notNull().default(0),
  closingQty: integer("closing_qty").notNull().default(0),
  reasonCode: varchar("reason_code", { length: 50 }).notNull(),
  reasonDetail: text("reason_detail"),
  adjustedBy: varchar("adjusted_by", { length: 150 }).notNull(),
  authorizedBy: varchar("authorized_by", { length: 150 }).notNull(),
  adjustmentDate: date("adjustment_date").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  rejectionReason: text("rejection_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invStockTransfersTable = pgTable("inv_stock_transfers", {
  id: serial("id").primaryKey(),
  transferNumber: varchar("transfer_number", { length: 30 }).notNull().unique(),
  fromBranchId: integer("from_branch_id").references(() => authBranchesTable.id),
  toBranchId: integer("to_branch_id").references(() => authBranchesTable.id),
  fromDepartment: varchar("from_department", { length: 150 }).notNull(),
  toDepartment: varchar("to_department", { length: 150 }).notNull(),
  transferDate: date("transfer_date").notNull(),
  transferType: varchar("transfer_type", { length: 20 }).default("push"),
  status: varchar("status", { length: 20 }).notNull().default("requested"),
  items: jsonb("items").$type<{ itemId: number; itemName: string; qty: number; batchNo?: string; expiryDate?: string }[]>().default([]),
  requestedBy: varchar("requested_by", { length: 150 }),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  dispatchedBy: varchar("dispatched_by", { length: 150 }),
  dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  receivedBy: varchar("received_by", { length: 150 }),
  receivedAt: timestamp("received_at", { withTimezone: true }),
  rejectionReason: text("rejection_reason"),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invIssueNotesTable = pgTable("inv_issue_notes", {
  id: serial("id").primaryKey(),
  issueNumber: varchar("issue_number", { length: 30 }).notNull().unique(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  patientId: integer("patient_id").references(() => patientsTable.id),
  saleId: integer("sale_id"),
  issueType: varchar("issue_type", { length: 20 }).notNull().default("department"),
  issuedBy: varchar("issued_by", { length: 150 }).notNull(),
  issueDate: date("issue_date").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("issued"),
  items: jsonb("items").$type<{ itemId: number; itemName: string; qty: number; batchNo?: string; expiryDate?: string; unitCost?: string }[]>().default([]),
  manualOverride: boolean("manual_override").default(false),
  overrideReason: text("override_reason"),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invDisposalNotesTable = pgTable("inv_disposal_notes", {
  id: serial("id").primaryKey(),
  disposalNumber: varchar("disposal_number", { length: 30 }).notNull().unique(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  disposalDate: date("disposal_date").notNull(),
  disposalType: varchar("disposal_type", { length: 20 }).notNull().default("expired"),
  bmwCategory: varchar("bmw_category", { length: 50 }),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  items: jsonb("items").$type<{ itemId: number; itemName: string; qty: number; batchNo?: string; expiryDate?: string; unitCost?: string; reason: string; bmwCategory?: string }[]>().default([]),
  disposedBy: varchar("disposed_by", { length: 150 }).notNull().default(""),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  rejectedBy: varchar("rejected_by", { length: 150 }),
  rejectionReason: text("rejection_reason"),
  writeOffValue: numeric("write_off_value", { precision: 14, scale: 2 }),
  certificateNumber: varchar("certificate_number", { length: 50 }),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invDepartmentReturnsTable = pgTable("inv_department_returns", {
  id: serial("id").primaryKey(),
  returnNumber: varchar("return_number", { length: 30 }).notNull().unique(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  issueNoteId: integer("issue_note_id").references(() => invIssueNotesTable.id),
  returnDate: date("return_date").notNull(),
  returnedBy: varchar("returned_by", { length: 150 }).notNull(),
  receivedBy: varchar("received_by", { length: 150 }),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  items: jsonb("items").$type<{ itemId: number; itemName: string; issuedQty: number; returnQty: number; batchNo?: string; expiryDate?: string; unitCost?: string; condition: string }[]>().default([]),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invNotificationsTable = pgTable("inv_notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id"),
  role: varchar("role", { length: 30 }),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  title: varchar("title", { length: 200 }).notNull(),
  message: text("message").notNull(),
  type: varchar("type", { length: 30 }).notNull().default("expiry_alert"),
  severity: varchar("severity", { length: 20 }).notNull().default("warning"),
  referenceType: varchar("reference_type", { length: 30 }),
  referenceId: integer("reference_id"),
  isRead: boolean("is_read").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertInvCategorySchema = createInsertSchema(invCategoriesTable).omit({ id: true, createdAt: true });
export const insertInvItemSchema = createInsertSchema(invItemsTable).omit({ id: true, createdAt: true });
export const insertInvVendorSchema = createInsertSchema(invVendorsTable).omit({ id: true, createdAt: true });
export const insertInvVendorItemSchema = createInsertSchema(invVendorItemsTable).omit({ id: true, createdAt: true });
export const insertInvRateContractSchema = createInsertSchema(invRateContractsTable).omit({ id: true, createdAt: true });
export const insertInvVendorPerformanceSchema = createInsertSchema(invVendorPerformanceTable).omit({ id: true, createdAt: true });
export const insertInvIndentSchema = createInsertSchema(invIndentsTable).omit({ id: true, createdAt: true });
export const insertInvPOSchema = createInsertSchema(invPurchaseOrdersTable).omit({ id: true, createdAt: true });
export const insertInvGrnSchema = createInsertSchema(invGrnTable).omit({ id: true, createdAt: true });
export const invItcTrackingTable = pgTable("inv_itc_tracking", {
  id: serial("id").primaryKey(),
  grnId: integer("grn_id").notNull().references(() => invGrnTable.id),
  vendorId: integer("vendor_id").notNull().references(() => invVendorsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  invoiceNumber: varchar("invoice_number", { length: 50 }),
  invoiceDate: date("invoice_date"),
  vendorGstin: varchar("vendor_gstin", { length: 20 }),
  taxableAmount: numeric("taxable_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  cgstAmount: numeric("cgst_amount", { precision: 14, scale: 2 }).default("0"),
  sgstAmount: numeric("sgst_amount", { precision: 14, scale: 2 }).default("0"),
  igstAmount: numeric("igst_amount", { precision: 14, scale: 2 }).default("0"),
  totalGst: numeric("total_gst", { precision: 14, scale: 2 }).default("0"),
  itcEligible: boolean("itc_eligible").notNull().default(true),
  itcClaimedAmount: numeric("itc_claimed_amount", { precision: 14, scale: 2 }).default("0"),
  itcReversalAmount: numeric("itc_reversal_amount", { precision: 14, scale: 2 }).default("0"),
  itcStatus: varchar("itc_status", { length: 20 }).notNull().default("pending"),
  gstr2aMatched: boolean("gstr2a_matched").default(false),
  gstr2aMatchDate: date("gstr2a_match_date"),
  gstr2aDiscrepancy: text("gstr2a_discrepancy"),
  financialYear: varchar("financial_year", { length: 10 }),
  returnPeriod: varchar("return_period", { length: 10 }),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invPoItemsHsnTable = pgTable("inv_po_items_hsn", {
  id: serial("id").primaryKey(),
  poItemId: integer("po_item_id").notNull().references(() => invPoItemsTable.id),
  hsnCode: varchar("hsn_code", { length: 20 }),
  cgstRate: numeric("cgst_rate", { precision: 5, scale: 2 }).default("0"),
  sgstRate: numeric("sgst_rate", { precision: 5, scale: 2 }).default("0"),
  igstRate: numeric("igst_rate", { precision: 5, scale: 2 }).default("0"),
  cgstAmount: numeric("cgst_amount", { precision: 12, scale: 2 }).default("0"),
  sgstAmount: numeric("sgst_amount", { precision: 12, scale: 2 }).default("0"),
  igstAmount: numeric("igst_amount", { precision: 12, scale: 2 }).default("0"),
  cessRate: numeric("cess_rate", { precision: 5, scale: 2 }).default("0"),
  cessAmount: numeric("cess_amount", { precision: 12, scale: 2 }).default("0"),
});

export const insertInvStockTransferSchema = createInsertSchema(invStockTransfersTable).omit({ id: true, createdAt: true });
export const insertInvIssueNoteSchema = createInsertSchema(invIssueNotesTable).omit({ id: true, createdAt: true });
export const insertInvDisposalNoteSchema = createInsertSchema(invDisposalNotesTable).omit({ id: true, createdAt: true });
export const insertInvDepartmentReturnSchema = createInsertSchema(invDepartmentReturnsTable).omit({ id: true, createdAt: true });

export const budgetAllocationsTable = pgTable("budget_allocations", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  departmentId: integer("department_id").notNull().references(() => departmentsTable.id),
  financialYear: varchar("financial_year", { length: 10 }).notNull(),
  budgetHead: varchar("budget_head", { length: 50 }).notNull(),
  allocatedAmount: numeric("allocated_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  revisedAmount: numeric("revised_amount", { precision: 14, scale: 2 }),
  approvedBy: varchar("approved_by", { length: 150 }),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const budgetUtilizationTable = pgTable("budget_utilization", {
  id: serial("id").primaryKey(),
  allocationId: integer("allocation_id").notNull().references(() => budgetAllocationsTable.id),
  referenceType: varchar("reference_type", { length: 30 }).notNull(),
  referenceId: integer("reference_id").notNull(),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  description: text("description"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const budgetRevisionRequestsTable = pgTable("budget_revision_requests", {
  id: serial("id").primaryKey(),
  allocationId: integer("allocation_id").notNull().references(() => budgetAllocationsTable.id),
  requestedBy: varchar("requested_by", { length: 150 }).notNull(),
  currentAmount: numeric("current_amount", { precision: 14, scale: 2 }).notNull(),
  requestedAmount: numeric("requested_amount", { precision: 14, scale: 2 }).notNull(),
  justification: text("justification").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertBudgetAllocationSchema = createInsertSchema(budgetAllocationsTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertBudgetUtilizationSchema = createInsertSchema(budgetUtilizationTable).omit({ id: true, createdAt: true });
export const insertBudgetRevisionRequestSchema = createInsertSchema(budgetRevisionRequestsTable).omit({ id: true, createdAt: true });

export const BUDGET_HEADS = [
  "Pharmaceuticals",
  "Surgical Consumables",
  "Capital Assets",
  "Maintenance",
  "General Stores",
] as const;
export type BudgetHead = (typeof BUDGET_HEADS)[number];

export const invQuotationsTable = pgTable("inv_quotations", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").default(1),
  rfqNumber: varchar("rfq_number", { length: 30 }).notNull().unique(),
  title: varchar("title", { length: 500 }).notNull(),
  items: jsonb("items").notNull().default([]),
  invitedVendors: jsonb("invited_vendors").notNull().default([]),
  submissionDeadline: date("submission_deadline"),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  remarks: text("remarks"),
  createdBy: varchar("created_by", { length: 150 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invQuotationResponsesTable = pgTable("inv_quotation_responses", {
  id: serial("id").primaryKey(),
  quotationId: integer("quotation_id").notNull().references(() => invQuotationsTable.id),
  vendorId: integer("vendor_id").notNull().references(() => invVendorsTable.id),
  items: jsonb("items").notNull().default([]),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).default("0"),
  submittedAt: timestamp("submitted_at", { withTimezone: true }),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  remarks: text("remarks"),
});

export const invComparativeStatementsTable = pgTable("inv_comparative_statements", {
  id: serial("id").primaryKey(),
  quotationId: integer("quotation_id").notNull().references(() => invQuotationsTable.id),
  generatedBy: varchar("generated_by", { length: 150 }),
  l1VendorId: integer("l1_vendor_id").references(() => invVendorsTable.id),
  csData: jsonb("cs_data").notNull().default({}),
  remarks: text("remarks"),
  approvedBy: varchar("approved_by", { length: 150 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const narcoticRegisterTable = pgTable("narcotic_register", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  batchNo: varchar("batch_no", { length: 50 }),
  transactionType: varchar("transaction_type", { length: 20 }).notNull(),
  transactionDate: date("transaction_date").notNull(),
  quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
  balanceAfter: numeric("balance_after", { precision: 12, scale: 2 }).notNull(),
  patientName: varchar("patient_name", { length: 200 }),
  patientAge: integer("patient_age"),
  patientId: varchar("patient_id", { length: 50 }),
  patientRefId: integer("patient_ref_id").references(() => patientsTable.id),
  prescriptionNumber: varchar("prescription_number", { length: 100 }),
  doctorName: varchar("doctor_name", { length: 200 }),
  doctorRegNumber: varchar("doctor_reg_number", { length: 100 }),
  witnessName: varchar("witness_name", { length: 200 }),
  witnessDesignation: varchar("witness_designation", { length: 100 }),
  enteredBy: varchar("entered_by", { length: 150 }),
  isLocked: boolean("is_locked").notNull().default(true),
  isCorrection: boolean("is_correction").notNull().default(false),
  correctionRefId: integer("correction_ref_id"),
  correctionReason: text("correction_reason"),
  countersignedBy: varchar("countersigned_by", { length: 150 }),
  destructionWitness1: varchar("destruction_witness1", { length: 200 }),
  destructionWitness2: varchar("destruction_witness2", { length: 200 }),
  destructionMethod: varchar("destruction_method", { length: 100 }),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_narcotic_register_item_id").on(table.itemId),
  index("idx_narcotic_register_branch_id").on(table.branchId),
  index("idx_narcotic_register_batch_no").on(table.batchNo),
  index("idx_narcotic_register_transaction_date").on(table.transactionDate),
  index("idx_narcotic_register_transaction_type").on(table.transactionType),
  index("idx_narcotic_register_item_branch_batch").on(table.itemId, table.branchId, table.batchNo, table.transactionDate, table.id),
  index("idx_narcotic_register_date").on(table.transactionDate, table.id),
]);

export const narcoticStockReconciliationTable = pgTable("narcotic_stock_reconciliation", {
  id: serial("id").primaryKey(),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  batchNo: varchar("batch_no", { length: 50 }),
  reconciliationDate: date("reconciliation_date").notNull(),
  reconciliationType: varchar("reconciliation_type", { length: 20 }).notNull().default("daily"),
  systemBalance: numeric("system_balance", { precision: 12, scale: 2 }).notNull(),
  physicalCount: numeric("physical_count", { precision: 12, scale: 2 }).notNull(),
  variance: numeric("variance", { precision: 12, scale: 2 }).notNull(),
  witnessName: varchar("witness_name", { length: 200 }).notNull(),
  witnessDesignation: varchar("witness_designation", { length: 100 }),
  performedBy: varchar("performed_by", { length: 150 }).notNull(),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_narcotic_recon_item_id").on(table.itemId),
  index("idx_narcotic_recon_branch_id").on(table.branchId),
  index("idx_narcotic_recon_date").on(table.reconciliationDate),
]);

export const narcoticVarianceAlertsTable = pgTable("narcotic_variance_alerts", {
  id: serial("id").primaryKey(),
  reconciliationId: integer("reconciliation_id").notNull().references(() => narcoticStockReconciliationTable.id),
  itemId: integer("item_id").notNull().references(() => invItemsTable.id),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  variance: numeric("variance", { precision: 12, scale: 2 }).notNull(),
  systemBalance: numeric("system_balance", { precision: 12, scale: 2 }).notNull(),
  physicalCount: numeric("physical_count", { precision: 12, scale: 2 }).notNull(),
  severity: varchar("severity", { length: 20 }).notNull().default("warning"),
  status: varchar("status", { length: 20 }).notNull().default("open"),
  acknowledgedBy: varchar("acknowledged_by", { length: 150 }),
  acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
  resolution: text("resolution"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_narcotic_alerts_status").on(table.status),
  index("idx_narcotic_alerts_severity").on(table.severity),
  index("idx_narcotic_alerts_recon_id").on(table.reconciliationId),
]);

export const invQrTemplatesTable = pgTable("inv_qr_templates", {
  id: serial("id").primaryKey(),
  orgId: integer("org_id").default(1),
  templateName: varchar("template_name", { length: 100 }).notNull(),
  productCategory: varchar("product_category", { length: 30 }).notNull().default("medicine"),
  qrDataFields: jsonb("qr_data_fields").$type<{ field_key: string; label: string; required: boolean; source: string; data_type: string }[]>().default([]),
  labelWidthMm: numeric("label_width_mm", { precision: 6, scale: 2 }).default("70"),
  labelHeightMm: numeric("label_height_mm", { precision: 6, scale: 2 }).default("40"),
  labelLayout: jsonb("label_layout").$type<Record<string, any>>().default({}),
  stickerCountRule: varchar("sticker_count_rule", { length: 20 }).notNull().default("per_batch"),
  customStickerFormula: varchar("custom_sticker_formula", { length: 200 }),
  printFormat: varchar("print_format", { length: 20 }).notNull().default("A4_sheet"),
  labelsPerRow: integer("labels_per_row").default(3),
  labelsPerPage: integer("labels_per_page").default(12),
  gs1Compliant: boolean("gs1_compliant").notNull().default(false),
  gs1CompanyPrefix: varchar("gs1_company_prefix", { length: 20 }),
  isDefaultForCategory: boolean("is_default_for_category").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdBy: integer("created_by"),
  updatedBy: integer("updated_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_qr_templates_org_category").on(table.orgId, table.productCategory),
]);

export const invVendorPortalUsersTable = pgTable("inv_vendor_portal_users", {
  id: serial("id").primaryKey(),
  vendorId: integer("vendor_id").notNull().references(() => invVendorsTable.id),
  orgId: integer("org_id").notNull().default(1),
  name: varchar("name", { length: 100 }),
  email: varchar("email", { length: 150 }).notNull().unique(),
  phone: varchar("phone", { length: 20 }),
  passwordHash: text("password_hash"),
  inviteToken: varchar("invite_token", { length: 100 }),
  inviteExpiresAt: timestamp("invite_expires_at", { withTimezone: true }),
  isActive: boolean("is_active").notNull().default(false),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  failedLoginAttempts: integer("failed_login_attempts").notNull().default(0),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }),
  role: varchar("role", { length: 20 }).notNull().default("dispatcher"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_vendor_portal_users_vendor").on(table.vendorId),
  index("idx_vendor_portal_users_email").on(table.email),
]);

export const invVendorQrBatchesTable = pgTable("inv_vendor_qr_batches", {
  id: serial("id").primaryKey(),
  batchUid: uuid("batch_uid").notNull().defaultRandom().unique(),
  purchaseOrderId: integer("purchase_order_id").notNull().references(() => invPurchaseOrdersTable.id),
  poLineItemId: integer("po_line_item_id").notNull().references(() => invPoItemsTable.id),
  vendorId: integer("vendor_id").references(() => invVendorsTable.id),
  vendorPortalUserId: integer("vendor_portal_user_id").references(() => invVendorPortalUsersTable.id),
  orgId: integer("org_id").default(1),
  qrTemplateId: integer("qr_template_id").notNull().references(() => invQrTemplatesTable.id),
  dispatchQty: numeric("dispatch_qty", { precision: 12, scale: 3 }),
  batchNumber: varchar("batch_number", { length: 100 }),
  lotNumber: varchar("lot_number", { length: 100 }),
  manufacturedDate: date("manufactured_date"),
  expiryDate: date("expiry_date"),
  serialNumbers: jsonb("serial_numbers").$type<string[]>().default([]),
  cartonCount: integer("carton_count"),
  cartonQty: numeric("carton_qty", { precision: 10, scale: 3 }),
  dispatchNoteNumber: varchar("dispatch_note_number", { length: 50 }),
  invoiceNumber: varchar("invoice_number", { length: 50 }),
  invoiceDate: date("invoice_date"),
  invoiceFileUrl: text("invoice_file_url"),
  qrCodes: jsonb("qr_codes").$type<{
    qr_uid: string;
    qr_data: Record<string, any>;
    qr_data_string: string;
    sticker_index: number;
    scanned_in_grn: boolean;
    grn_id: number | null;
    grn_scanned_at: string | null;
  }[]>().default([]),
  labelPdfUrl: text("label_pdf_url"),
  printedAt: timestamp("printed_at", { withTimezone: true }),
  printCount: integer("print_count").notNull().default(0),
  status: varchar("status", { length: 25 }).notNull().default("draft"),
  dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_vendor_qr_batches_po").on(table.purchaseOrderId),
  index("idx_vendor_qr_batches_vendor").on(table.vendorId),
  index("idx_vendor_qr_batches_uid").on(table.batchUid),
]);

export const invQrScanLogsTable = pgTable("inv_qr_scan_logs", {
  id: serial("id").primaryKey(),
  qrUid: varchar("qr_uid", { length: 60 }).notNull(),
  vendorQrBatchId: integer("vendor_qr_batch_id").references(() => invVendorQrBatchesTable.id),
  purchaseOrderId: integer("purchase_order_id").references(() => invPurchaseOrdersTable.id),
  poLineItemId: integer("po_line_item_id").references(() => invPoItemsTable.id),
  scannedByUserId: integer("scanned_by_user_id"),
  scanContext: varchar("scan_context", { length: 20 }).notNull().default("grn_receiving"),
  grnId: integer("grn_id").references(() => invGrnTable.id),
  orgId: integer("org_id").default(1),
  scannedData: jsonb("scanned_data").$type<Record<string, any>>().default({}),
  scanResult: varchar("scan_result", { length: 20 }).notNull(),
  scanNotes: text("scan_notes"),
  scannedAt: timestamp("scanned_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_qr_scan_logs_qr_uid").on(table.qrUid),
  index("idx_qr_scan_logs_batch").on(table.vendorQrBatchId),
  index("idx_qr_scan_logs_grn").on(table.grnId),
]);

export const invVendorDispatchNotesTable = pgTable("inv_vendor_dispatch_notes", {
  id: serial("id").primaryKey(),
  dispatchUid: varchar("dispatch_uid", { length: 30 }).notNull().unique(),
  vendorId: integer("vendor_id").references(() => invVendorsTable.id),
  orgId: integer("org_id").default(1),
  purchaseOrderId: integer("purchase_order_id").references(() => invPurchaseOrdersTable.id),
  qrBatchIds: jsonb("qr_batch_ids").$type<number[]>().default([]),
  dispatchDate: date("dispatch_date"),
  vehicleNumber: varchar("vehicle_number", { length: 20 }),
  driverName: varchar("driver_name", { length: 100 }),
  estimatedArrival: date("estimated_arrival"),
  invoiceNumber: varchar("invoice_number", { length: 50 }),
  invoiceDate: date("invoice_date"),
  invoiceAmount: numeric("invoice_amount", { precision: 14, scale: 2 }),
  invoiceFileUrl: text("invoice_file_url"),
  eWaybillNumber: varchar("e_waybill_number", { length: 30 }),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  hospitalAcknowledgedAt: timestamp("hospital_acknowledged_at", { withTimezone: true }),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("idx_vendor_dispatch_notes_vendor").on(table.vendorId),
  index("idx_vendor_dispatch_notes_po").on(table.purchaseOrderId),
]);

export const insertInvQrTemplateSchema = createInsertSchema(invQrTemplatesTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertInvVendorPortalUserSchema = createInsertSchema(invVendorPortalUsersTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertInvVendorQrBatchSchema = createInsertSchema(invVendorQrBatchesTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertInvQrScanLogSchema = createInsertSchema(invQrScanLogsTable).omit({ id: true, createdAt: true });
export const insertInvVendorDispatchNoteSchema = createInsertSchema(invVendorDispatchNotesTable).omit({ id: true, createdAt: true, updatedAt: true });
