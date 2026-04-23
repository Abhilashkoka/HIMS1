import { pgTable, serial, varchar, text, boolean, timestamp, integer, numeric, date, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { departmentsTable } from "./departments";
import { doctorsTable } from "./doctors";
import { authBranchesTable } from "./auth";

export const hrDesignationsTable = pgTable("hr_designations", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  title: varchar("title", { length: 150 }).notNull().unique(),
  category: varchar("category", { length: 50 }).notNull().default("general"),
  level: integer("level").notNull().default(1),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrEmployeesTable = pgTable("hr_employees", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeCode: varchar("employee_code", { length: 20 }).notNull().unique(),
  firstName: varchar("first_name", { length: 100 }).notNull(),
  lastName: varchar("last_name", { length: 100 }).notNull(),
  email: varchar("email", { length: 200 }),
  phone: varchar("phone", { length: 20 }),
  gender: varchar("gender", { length: 10 }),
  dateOfBirth: date("date_of_birth"),
  dateOfJoining: date("date_of_joining").notNull(),
  dateOfLeaving: date("date_of_leaving"),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  designationId: integer("designation_id").references(() => hrDesignationsTable.id),
  specialization: varchar("specialization", { length: 200 }),
  employmentType: varchar("employment_type", { length: 30 }).notNull().default("full-time"),
  reportingTo: integer("reporting_to"),
  doctorId: integer("doctor_id").references(() => doctorsTable.id),
  aadhaarNumber: varchar("aadhaar_number", { length: 12 }),
  panNumber: varchar("pan_number", { length: 10 }),
  bankAccountNumber: varchar("bank_account_number", { length: 30 }),
  bankName: varchar("bank_name", { length: 100 }),
  ifscCode: varchar("ifsc_code", { length: 11 }),
  pfNumber: varchar("pf_number", { length: 30 }),
  esiNumber: varchar("esi_number", { length: 30 }),
  uanNumber: varchar("uan_number", { length: 20 }),
  baseSalary: numeric("base_salary", { precision: 12, scale: 2 }).notNull().default("0"),
  address: text("address"),
  emergencyContact: varchar("emergency_contact", { length: 100 }),
  emergencyPhone: varchar("emergency_phone", { length: 20 }),
  bloodGroup: varchar("blood_group", { length: 5 }),
  photo: text("photo"),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const hrRolesTable = pgTable("hr_roles", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  role: varchar("role", { length: 50 }).notNull(),
  permissions: jsonb("permissions").$type<string[]>().default([]),
  isActive: boolean("is_active").notNull().default(true),
  assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrShiftsTable = pgTable("hr_shifts", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  name: varchar("name", { length: 100 }).notNull(),
  startTime: varchar("start_time", { length: 5 }).notNull(),
  endTime: varchar("end_time", { length: 5 }).notNull(),
  breakMinutes: integer("break_minutes").notNull().default(30),
  isNightShift: boolean("is_night_shift").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrAttendanceTable = pgTable("hr_attendance", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  date: date("date").notNull(),
  shiftId: integer("shift_id").references(() => hrShiftsTable.id),
  checkIn: timestamp("check_in", { withTimezone: true }),
  checkOut: timestamp("check_out", { withTimezone: true }),
  status: varchar("status", { length: 20 }).notNull().default("present"),
  overtime: numeric("overtime_hours", { precision: 4, scale: 2 }).default("0"),
  source: varchar("source", { length: 20 }).notNull().default("manual"),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrBiometricDevicesTable = pgTable("hr_biometric_devices", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  deviceCode: varchar("device_code", { length: 50 }).notNull().unique(),
  name: varchar("name", { length: 150 }).notNull(),
  type: varchar("type", { length: 30 }).notNull().default("fingerprint"),
  location: varchar("location", { length: 200 }),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  ipAddress: varchar("ip_address", { length: 45 }),
  serialNumber: varchar("serial_number", { length: 100 }),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  lastSync: timestamp("last_sync", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrBiometricLogsTable = pgTable("hr_biometric_logs", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  deviceId: integer("device_id").notNull().references(() => hrBiometricDevicesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  punchType: varchar("punch_type", { length: 10 }).notNull(),
  punchTime: timestamp("punch_time", { withTimezone: true }).notNull(),
  verificationMode: varchar("verification_mode", { length: 20 }).notNull().default("fingerprint"),
  temperature: numeric("temperature", { precision: 4, scale: 1 }),
  photoUrl: varchar("photo_url", { length: 500 }),
  isProcessed: boolean("is_processed").notNull().default(false),
  attendanceId: integer("attendance_id").references(() => hrAttendanceTable.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrLeaveTypesTable = pgTable("hr_leave_types", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  name: varchar("name", { length: 100 }).notNull().unique(),
  code: varchar("code", { length: 10 }).notNull().unique(),
  annualQuota: integer("annual_quota").notNull().default(12),
  carryForward: boolean("carry_forward").notNull().default(false),
  isPaid: boolean("is_paid").notNull().default(true),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrLeavesTable = pgTable("hr_leaves", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  leaveTypeId: integer("leave_type_id").notNull().references(() => hrLeaveTypesTable.id),
  fromDate: date("from_date").notNull(),
  toDate: date("to_date").notNull(),
  days: numeric("days", { precision: 4, scale: 1 }).notNull(),
  reason: text("reason"),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
  approvedBy: integer("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  rejectionReason: text("rejection_reason"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrDutyRosterTable = pgTable("hr_duty_roster", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  shiftId: integer("shift_id").notNull().references(() => hrShiftsTable.id),
  date: date("date").notNull(),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  status: varchar("status", { length: 20 }).notNull().default("scheduled"),
  createdBy: varchar("created_by", { length: 100 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrPayrollTable = pgTable("hr_payroll", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  month: integer("month").notNull(),
  year: integer("year").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  totalEmployees: integer("total_employees").notNull().default(0),
  totalGross: numeric("total_gross", { precision: 14, scale: 2 }).default("0"),
  totalDeductions: numeric("total_deductions", { precision: 14, scale: 2 }).default("0"),
  totalNet: numeric("total_net", { precision: 14, scale: 2 }).default("0"),
  processedBy: varchar("processed_by", { length: 100 }),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrPayslipsTable = pgTable("hr_payslips", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  payrollId: integer("payroll_id").notNull().references(() => hrPayrollTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  month: integer("month").notNull(),
  year: integer("year").notNull(),
  basicPay: numeric("basic_pay", { precision: 12, scale: 2 }).notNull().default("0"),
  hra: numeric("hra", { precision: 12, scale: 2 }).default("0"),
  conveyance: numeric("conveyance", { precision: 12, scale: 2 }).default("0"),
  medicalAllowance: numeric("medical_allowance", { precision: 12, scale: 2 }).default("0"),
  otherAllowances: numeric("other_allowances", { precision: 12, scale: 2 }).default("0"),
  grossPay: numeric("gross_pay", { precision: 12, scale: 2 }).notNull().default("0"),
  pfDeduction: numeric("pf_deduction", { precision: 12, scale: 2 }).default("0"),
  esiDeduction: numeric("esi_deduction", { precision: 12, scale: 2 }).default("0"),
  tds: numeric("tds", { precision: 12, scale: 2 }).default("0"),
  professionalTax: numeric("professional_tax", { precision: 12, scale: 2 }).default("0"),
  otherDeductions: numeric("other_deductions", { precision: 12, scale: 2 }).default("0"),
  totalDeductions: numeric("total_deductions", { precision: 12, scale: 2 }).notNull().default("0"),
  netPay: numeric("net_pay", { precision: 12, scale: 2 }).notNull().default("0"),
  paidAt: timestamp("paid_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrRecruitmentTable = pgTable("hr_recruitment", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  title: varchar("title", { length: 200 }).notNull(),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  designationId: integer("designation_id").references(() => hrDesignationsTable.id),
  positions: integer("positions").notNull().default(1),
  employmentType: varchar("employment_type", { length: 30 }).notNull().default("full-time"),
  description: text("description"),
  requirements: text("requirements"),
  salaryRange: varchar("salary_range", { length: 100 }),
  status: varchar("status", { length: 20 }).notNull().default("open"),
  postedBy: varchar("posted_by", { length: 100 }),
  closingDate: date("closing_date"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrApplicantsTable = pgTable("hr_applicants", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  recruitmentId: integer("recruitment_id").notNull().references(() => hrRecruitmentTable.id),
  name: varchar("name", { length: 200 }).notNull(),
  email: varchar("email", { length: 200 }),
  phone: varchar("phone", { length: 20 }),
  resumeUrl: text("resume_url"),
  experience: varchar("experience", { length: 50 }),
  qualification: varchar("qualification", { length: 200 }),
  stage: varchar("stage", { length: 30 }).notNull().default("applied"),
  notes: text("notes"),
  interviewDate: timestamp("interview_date", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrTrainingProgramsTable = pgTable("hr_training_programs", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  title: varchar("title", { length: 200 }).notNull(),
  description: text("description"),
  trainer: varchar("trainer", { length: 200 }),
  departmentId: integer("department_id").references(() => departmentsTable.id),
  startDate: date("start_date"),
  endDate: date("end_date"),
  maxParticipants: integer("max_participants"),
  status: varchar("status", { length: 20 }).notNull().default("upcoming"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrCertificationsTable = pgTable("hr_certifications", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  name: varchar("name", { length: 200 }).notNull(),
  issuingAuthority: varchar("issuing_authority", { length: 200 }),
  certificateNumber: varchar("certificate_number", { length: 100 }),
  issueDate: date("issue_date"),
  expiryDate: date("expiry_date"),
  status: varchar("status", { length: 20 }).notNull().default("active"),
  documentUrl: text("document_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrTrainingAssignmentsTable = pgTable("hr_training_assignments", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  programId: integer("program_id").notNull().references(() => hrTrainingProgramsTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  status: varchar("status", { length: 20 }).notNull().default("assigned"),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  score: integer("score"),
  feedback: text("feedback"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrComplianceRecordsTable = pgTable("hr_compliance_records", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  type: varchar("type", { length: 50 }).notNull(),
  title: varchar("title", { length: 200 }).notNull(),
  description: text("description"),
  dueDate: date("due_date"),
  completedDate: date("completed_date"),
  status: varchar("status", { length: 20 }).notNull().default("pending"),
  assignedTo: varchar("assigned_to", { length: 100 }),
  documentUrl: text("document_url"),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertHrDesignationSchema = createInsertSchema(hrDesignationsTable).omit({ id: true, createdAt: true });
export const insertHrEmployeeSchema = createInsertSchema(hrEmployeesTable).omit({ id: true, createdAt: true, updatedAt: true });
export const insertHrRoleSchema = createInsertSchema(hrRolesTable).omit({ id: true, assignedAt: true });
export const insertHrShiftSchema = createInsertSchema(hrShiftsTable).omit({ id: true, createdAt: true });
export const insertHrAttendanceSchema = createInsertSchema(hrAttendanceTable).omit({ id: true, createdAt: true });
export const insertHrBiometricDeviceSchema = createInsertSchema(hrBiometricDevicesTable).omit({ id: true, createdAt: true });
export const insertHrBiometricLogSchema = createInsertSchema(hrBiometricLogsTable).omit({ id: true, createdAt: true });
export const insertHrLeaveTypeSchema = createInsertSchema(hrLeaveTypesTable).omit({ id: true, createdAt: true });
export const insertHrLeaveSchema = createInsertSchema(hrLeavesTable).omit({ id: true, createdAt: true, appliedAt: true });
export const insertHrDutyRosterSchema = createInsertSchema(hrDutyRosterTable).omit({ id: true, createdAt: true });
export const insertHrPayrollSchema = createInsertSchema(hrPayrollTable).omit({ id: true, createdAt: true });
export const insertHrPayslipSchema = createInsertSchema(hrPayslipsTable).omit({ id: true, createdAt: true });
export const insertHrRecruitmentSchema = createInsertSchema(hrRecruitmentTable).omit({ id: true, createdAt: true });
export const insertHrApplicantSchema = createInsertSchema(hrApplicantsTable).omit({ id: true, createdAt: true });
export const insertHrTrainingProgramSchema = createInsertSchema(hrTrainingProgramsTable).omit({ id: true, createdAt: true });
export const insertHrCertificationSchema = createInsertSchema(hrCertificationsTable).omit({ id: true, createdAt: true });
export const insertHrTrainingAssignmentSchema = createInsertSchema(hrTrainingAssignmentsTable).omit({ id: true, createdAt: true });
export const insertHrComplianceRecordSchema = createInsertSchema(hrComplianceRecordsTable).omit({ id: true, createdAt: true });

// ─── Separation / Exit Management ───
export const hrSeparationsTable = pgTable("hr_separations", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  type: varchar("type", { length: 30 }).notNull().default("resignation"),
  reason: text("reason"),
  resignationDate: date("resignation_date"),
  lastWorkingDate: date("last_working_date"),
  noticePeriodDays: integer("notice_period_days").notNull().default(30),
  noticePeriodWaived: boolean("notice_period_waived").notNull().default(false),
  exitInterviewDone: boolean("exit_interview_done").notNull().default(false),
  exitInterviewNotes: text("exit_interview_notes"),
  status: varchar("status", { length: 30 }).notNull().default("initiated"),
  initiatedBy: varchar("initiated_by", { length: 100 }),
  approvedBy: varchar("approved_by", { length: 100 }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrClearanceItemsTable = pgTable("hr_clearance_items", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  separationId: integer("separation_id").notNull().references(() => hrSeparationsTable.id),
  department: varchar("department", { length: 100 }).notNull(),
  item: varchar("item", { length: 255 }).notNull(),
  status: varchar("status", { length: 30 }).notNull().default("pending"),
  clearedBy: varchar("cleared_by", { length: 100 }),
  clearedAt: timestamp("cleared_at", { withTimezone: true }),
  remarks: text("remarks"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrFnfSettlementsTable = pgTable("hr_fnf_settlements", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  separationId: integer("separation_id").notNull().references(() => hrSeparationsTable.id).unique(),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  lastSalary: numeric("last_salary", { precision: 12, scale: 2 }).notNull().default("0"),
  leaveEncashment: numeric("leave_encashment", { precision: 12, scale: 2 }).notNull().default("0"),
  bonus: numeric("bonus", { precision: 12, scale: 2 }).notNull().default("0"),
  gratuity: numeric("gratuity", { precision: 12, scale: 2 }).notNull().default("0"),
  otherEarnings: numeric("other_earnings", { precision: 12, scale: 2 }).notNull().default("0"),
  pfDeduction: numeric("pf_deduction", { precision: 12, scale: 2 }).notNull().default("0"),
  taxDeduction: numeric("tax_deduction", { precision: 12, scale: 2 }).notNull().default("0"),
  noticePeriodRecovery: numeric("notice_period_recovery", { precision: 12, scale: 2 }).notNull().default("0"),
  otherDeductions: numeric("other_deductions", { precision: 12, scale: 2 }).notNull().default("0"),
  totalEarnings: numeric("total_earnings", { precision: 12, scale: 2 }).notNull().default("0"),
  totalDeductions: numeric("total_deductions", { precision: 12, scale: 2 }).notNull().default("0"),
  netPayable: numeric("net_payable", { precision: 12, scale: 2 }).notNull().default("0"),
  status: varchar("status", { length: 30 }).notNull().default("draft"),
  remarks: text("remarks"),
  processedBy: varchar("processed_by", { length: 100 }),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Performance Appraisal ───
export const hrAppraisalCyclesTable = pgTable("hr_appraisal_cycles", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  title: varchar("title", { length: 200 }).notNull(),
  type: varchar("type", { length: 30 }).notNull().default("annual"),
  startDate: date("start_date").notNull(),
  endDate: date("end_date").notNull(),
  status: varchar("status", { length: 20 }).notNull().default("draft"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrKrasTable = pgTable("hr_kras", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  cycleId: integer("cycle_id").notNull().references(() => hrAppraisalCyclesTable.id),
  title: varchar("title", { length: 300 }).notNull(),
  description: text("description"),
  weightage: numeric("weightage", { precision: 5, scale: 2 }).notNull().default("0"),
  target: text("target"),
  achievement: text("achievement"),
  selfScore: numeric("self_score", { precision: 4, scale: 2 }),
  reviewerScore: numeric("reviewer_score", { precision: 4, scale: 2 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const hrAppraisalsTable = pgTable("hr_appraisals", {
  id: serial("id").primaryKey(),
  branchId: integer("branch_id").references(() => authBranchesTable.id),
  employeeId: integer("employee_id").notNull().references(() => hrEmployeesTable.id),
  cycleId: integer("cycle_id").notNull().references(() => hrAppraisalCyclesTable.id),
  status: varchar("status", { length: 30 }).notNull().default("pending"),
  selfRating: numeric("self_rating", { precision: 4, scale: 2 }),
  selfComments: text("self_comments"),
  selfSubmittedAt: timestamp("self_submitted_at", { withTimezone: true }),
  peerReviewerId: integer("peer_reviewer_id").references(() => hrEmployeesTable.id),
  peerRating: numeric("peer_rating", { precision: 4, scale: 2 }),
  peerComments: text("peer_comments"),
  peerSubmittedAt: timestamp("peer_submitted_at", { withTimezone: true }),
  hodRating: numeric("hod_rating", { precision: 4, scale: 2 }),
  hodComments: text("hod_comments"),
  hodSignedOffAt: timestamp("hod_signed_off_at", { withTimezone: true }),
  finalRating: numeric("final_rating", { precision: 4, scale: 2 }),
  recommendation: varchar("recommendation", { length: 50 }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type HrAppraisalCycle = typeof hrAppraisalCyclesTable.$inferSelect;
export type HrKra = typeof hrKrasTable.$inferSelect;
export type HrAppraisal = typeof hrAppraisalsTable.$inferSelect;
export type HrSeparation = typeof hrSeparationsTable.$inferSelect;
export type HrClearanceItem = typeof hrClearanceItemsTable.$inferSelect;
export type HrFnfSettlement = typeof hrFnfSettlementsTable.$inferSelect;

export type HrBiometricDevice = typeof hrBiometricDevicesTable.$inferSelect;
export type HrBiometricLog = typeof hrBiometricLogsTable.$inferSelect;
export type HrEmployee = typeof hrEmployeesTable.$inferSelect;
export type HrDesignation = typeof hrDesignationsTable.$inferSelect;
export type HrShift = typeof hrShiftsTable.$inferSelect;
export type HrAttendance = typeof hrAttendanceTable.$inferSelect;
export type HrLeaveType = typeof hrLeaveTypesTable.$inferSelect;
export type HrLeave = typeof hrLeavesTable.$inferSelect;
export type HrDutyRoster = typeof hrDutyRosterTable.$inferSelect;
export type HrPayroll = typeof hrPayrollTable.$inferSelect;
export type HrPayslip = typeof hrPayslipsTable.$inferSelect;
export type HrRecruitment = typeof hrRecruitmentTable.$inferSelect;
export type HrApplicant = typeof hrApplicantsTable.$inferSelect;
export type HrTrainingProgram = typeof hrTrainingProgramsTable.$inferSelect;
export type HrCertification = typeof hrCertificationsTable.$inferSelect;
export type HrComplianceRecord = typeof hrComplianceRecordsTable.$inferSelect;
