export type SeedTab = { tab_key: string; tab_name: string; display_order: number };
export type SeedScreen = { screen_key: string; screen_name: string; route_path: string; display_order: number; tabs?: SeedTab[] };
export type SeedModule = { module_key: string; module_name: string; icon: string; display_order: number; screens?: SeedScreen[] };

export type SeedAction = { action_key: string; action_name: string; action_category: "read" | "write" | "delete" | "approve" | "export" | "admin" | "financial"; display_order: number };

export const ACTIONS_SEED: SeedAction[] = [
  { action_key: "view", action_name: "View / Read", action_category: "read", display_order: 1 },
  { action_key: "create", action_name: "Create New", action_category: "write", display_order: 2 },
  { action_key: "edit", action_name: "Edit / Update", action_category: "write", display_order: 3 },
  { action_key: "delete", action_name: "Delete / Remove", action_category: "delete", display_order: 4 },
  { action_key: "approve", action_name: "Approve", action_category: "approve", display_order: 5 },
  { action_key: "reject", action_name: "Reject", action_category: "approve", display_order: 6 },
  { action_key: "export", action_name: "Export / Print", action_category: "export", display_order: 7 },
  { action_key: "configure", action_name: "Configure", action_category: "admin", display_order: 8 },
  { action_key: "void", action_name: "Void / Cancel", action_category: "delete", display_order: 9 },
  { action_key: "assign", action_name: "Assign", action_category: "write", display_order: 10 },
  { action_key: "disburse", action_name: "Disburse / Pay", action_category: "financial", display_order: 11 },
  { action_key: "import", action_name: "Import / Upload", action_category: "write", display_order: 12 },
  { action_key: "override_match", action_name: "Override Three-Way Match", action_category: "approve", display_order: 13 },
  { action_key: "override", action_name: "Billing Override / Waive", action_category: "financial", display_order: 14 },
];

const t = (k: string, n: string, o: number): SeedTab => ({ tab_key: k, tab_name: n, display_order: o });
const s = (k: string, n: string, p: string, o: number, tabs: SeedTab[]): SeedScreen => ({ screen_key: k, screen_name: n, route_path: p, display_order: o, tabs });

export const RBAC_STRUCTURE: SeedModule[] = [
  { module_key: "opd", module_name: "OPD", icon: "🏥", display_order: 1, screens: [
    s("opd_appointments", "Appointments", "/opd/appointments", 1, [
      t("todays_appointments", "Today's Appointments", 1), t("book_appointment", "Book Appointment", 2),
      t("walkin_registration", "Walk-in Registration", 3), t("appointment_history", "Appointment History", 4),
      t("cancelled_appointments", "Cancelled", 5),
    ]),
    s("opd_consultation", "Consultation", "/opd/consultation", 2, [
      t("patient_queue", "Patient Queue", 1), t("vitals_tab", "Vitals", 2), t("chief_complaints", "Chief Complaints", 3),
      t("diagnosis_tab", "Diagnosis (ICD-10)", 4), t("prescription_tab", "Prescription", 5), t("lab_orders_tab", "Lab Orders", 6),
      t("radiology_orders_tab", "Radiology Orders", 7), t("procedure_orders_tab", "Procedures", 8), t("referral_tab", "Refer Patient", 9),
      t("consultation_notes", "Clinical Notes", 10), t("follow_up_tab", "Follow-up", 11),
    ]),
    s("opd_billing", "OPD Billing", "/opd/billing", 3, [
      t("pending_payments", "Pending Payments", 1), t("create_bill", "Create Bill", 2), t("payment_collection", "Collect Payment", 3),
      t("bill_history", "Bill History", 4), t("refunds_tab", "Refunds", 5),
    ]),
    s("opd_patients", "Patient Registration", "/opd/patients", 4, [
      t("patient_search", "Search Patient", 1), t("new_patient", "New Registration", 2), t("patient_history", "Visit History", 3),
      t("patient_documents", "Documents", 4), t("uhid_management", "UHID Management", 5),
    ]),
    s("opd_reports", "OPD Reports", "/opd/reports", 5, [
      t("daily_opd_report", "Daily OPD Report", 1), t("doctor_wise_report", "Doctor-wise Report", 2),
      t("revenue_report", "Revenue Report", 3), t("disease_summary", "Disease Summary", 4),
    ]),
  ]},
  { module_key: "ipd", module_name: "IPD", icon: "🛏", display_order: 2, screens: [
    s("ipd_admission", "Admissions", "/ipd/admissions", 1, [
      t("admission_queue", "Admission Queue", 1), t("new_admission", "New Admission", 2), t("bed_allocation", "Bed Allocation", 3),
      t("advance_deposit", "Advance Deposit", 4), t("transfer_tab", "Ward Transfer", 5), t("admission_history", "Admission History", 6),
    ]),
    s("ipd_patient_chart", "Patient Chart", "/ipd/patient-chart", 2, [
      t("chart_vitals", "Vitals Chart", 1), t("chart_mews", "MEWS Score", 2), t("chart_notes", "Doctor Notes", 3),
      t("chart_nursing", "Nursing Notes", 4), t("chart_medications", "Medications (MAR)", 5), t("chart_lab", "Lab Results", 6),
      t("chart_radiology", "Radiology Results", 7), t("chart_procedures", "Procedures", 8), t("chart_diet", "Diet Orders", 9),
      t("chart_consent", "Consent Forms", 10),
    ]),
    s("ipd_discharge", "Discharge", "/ipd/discharge", 3, [
      t("discharge_planning", "Discharge Planning", 1), t("discharge_summary", "Discharge Summary", 2),
      t("final_billing", "Final Billing", 3), t("tpa_discharge", "TPA/Insurance", 4), t("discharge_approve", "Approve Discharge", 5),
    ]),
    s("ipd_bed_management", "Bed Management", "/ipd/beds", 4, [
      t("bed_matrix", "Bed Matrix", 1), t("bed_master", "Bed Master", 2), t("ward_management", "Ward Management", 3),
      t("bed_maintenance", "Under Maintenance", 4),
    ]),
    s("ipd_ot", "Operation Theatre", "/ipd/ot", 5, [
      t("ot_schedule", "OT Schedule", 1), t("ot_booking", "Book OT", 2), t("ot_checklist", "OT Checklist", 3),
      t("anaesthesia_notes", "Anaesthesia Notes", 4), t("surgical_notes", "Surgical Notes", 5), t("ot_consumables", "OT Consumables", 6),
    ]),
  ]},
  { module_key: "pharmacy", module_name: "Pharmacy", icon: "💊", display_order: 3, screens: [
    s("pharmacy_dispensing", "Dispensing", "/pharmacy/dispensing", 1, [
      t("pending_prescriptions", "Pending Rx", 1), t("dispense_counter", "Dispense Counter", 2),
      t("dispensed_today", "Dispensed Today", 3), t("partial_dispense", "Partial Dispense", 4), t("return_medicines", "Return Medicines", 5),
    ]),
    s("pharmacy_stock", "Stock Management", "/pharmacy/stock", 2, [
      t("current_stock", "Current Stock", 1), t("stock_adjustment", "Stock Adjustment", 2),
      t("expiry_management", "Expiry Management", 3), t("low_stock_alerts", "Low Stock Alerts", 4), t("batch_tracking", "Batch Tracking", 5),
    ]),
    s("pharmacy_billing", "Pharmacy Billing", "/pharmacy/billing", 3, [
      t("otc_billing", "OTC Sales", 1), t("credit_billing", "Credit Bills", 2), t("pharmacy_returns", "Bill Returns", 3),
      t("daily_collection", "Daily Collection", 4),
    ]),
    s("pharmacy_drug_master", "Drug Master", "/pharmacy/drug-master", 4, [
      t("drug_list", "Drug List", 1), t("add_drug", "Add Drug", 2), t("formulary", "Formulary", 3),
      t("drug_interactions_db", "Drug Interactions DB", 4), t("generic_mapping", "Generic Mapping", 5),
    ]),
  ]},
  { module_key: "inventory", module_name: "Inventory", icon: "📦", display_order: 4, screens: [
    s("inv_item_master", "Item Master", "/inventory/items", 1, [
      t("item_list", "Item List", 1), t("add_item", "Add Item", 2), t("item_categories", "Categories", 3),
      t("uom_master", "UOM Master", 4), t("item_import", "Import Items", 5),
    ]),
    s("inv_purchase_indent", "Purchase Indent (PR)", "/inventory/purchase-indent", 2, [
      t("indent_list", "Indent List", 1), t("create_indent", "Create Indent", 2),
      t("indent_approval", "Approve Indent", 3), t("indent_history", "History", 4),
    ]),
    s("inv_purchase_orders", "Purchase Orders", "/inventory/purchase-orders", 3, [
      t("po_list", "PO List", 1), t("create_po", "Create PO", 2), t("po_approval", "Approve PO", 3),
      t("po_amendment", "Amend PO", 4), t("po_history", "History", 5),
    ]),
    s("inv_grn", "GRN", "/inventory/grn", 4, [
      t("grn_pending", "Pending GRN", 1), t("grn_qr_scan", "QR Scan", 2), t("grn_quality_check", "Quality Check", 3),
      t("grn_approve", "Approve GRN", 4), t("grn_history", "GRN History", 5),
    ]),
    s("inv_stock_issue", "Stock Issue", "/inventory/stock-issue", 5, [
      t("dept_indents", "Dept Indents", 1), t("issue_stock", "Issue Stock", 2),
      t("issue_history", "Issue History", 3), t("return_stock", "Return from Dept", 4),
    ]),
    s("inv_vendor_portal", "Vendor Management", "/inventory/vendors", 6, [
      t("vendor_list", "Vendor List", 1), t("add_vendor", "Add Vendor", 2), t("vendor_portal_mgmt", "Portal Users", 3),
      t("vendor_ai_scores", "AI Scores", 4), t("qr_template_design", "QR Templates", 5),
    ]),
    s("inv_stock_audit", "Stock Audit", "/inventory/audit", 7, [
      t("physical_stock", "Physical Count", 1), t("audit_variance", "Variance Report", 2), t("audit_approve", "Approve Audit", 3),
    ]),
    s("inv_ai_insights", "AI Inventory Insights", "/inventory/ai", 8, [
      t("demand_forecast", "Demand Forecast", 1), t("expiry_risk", "Expiry Risk", 2),
      t("procurement_anomaly", "Anomaly Alerts", 3), t("nl_query", "AI Query", 4), t("ai_narrative", "AI Briefing", 5),
    ]),
  ]},
  { module_key: "lab", module_name: "Laboratory", icon: "🧪", display_order: 5, screens: [
    s("lab_orders", "Lab Orders", "/lab/orders", 1, [
      t("pending_orders", "Pending Orders", 1), t("sample_collection", "Sample Collection", 2),
      t("sample_receiving", "Sample Receiving", 3), t("processing_queue", "Processing Queue", 4), t("completed_today", "Completed Today", 5),
    ]),
    s("lab_results", "Results Entry", "/lab/results", 2, [
      t("result_entry", "Enter Results", 1), t("result_validation", "Validate Results", 2),
      t("critical_values", "Critical Values", 3), t("result_dispatch", "Dispatch Results", 4), t("result_history", "Result History", 5),
    ]),
    s("lab_master", "Lab Master", "/lab/master", 3, [
      t("test_master", "Test Master", 1), t("panel_master", "Test Panels", 2), t("analyzer_config", "Analyzer Config", 3),
      t("reference_ranges", "Reference Ranges", 4), t("lab_billing_config", "Billing Config", 5),
    ]),
    s("lab_reports", "Lab Reports", "/lab/reports", 4, [
      t("tat_report", "TAT Report", 1), t("test_volume_report", "Test Volume", 2),
      t("critical_alert_log", "Critical Alert Log", 3), t("revenue_report", "Revenue Report", 4),
    ]),
  ]},
  { module_key: "radiology", module_name: "Radiology", icon: "🔬", display_order: 6, screens: [
    s("rad_orders", "Radiology Orders", "/radiology/orders", 1, [
      t("pending_orders", "Pending Orders", 1), t("scheduled_today", "Scheduled Today", 2),
      t("urgent_orders", "Urgent / STAT", 3), t("completed_orders", "Completed", 4),
    ]),
    s("rad_reporting", "Reporting", "/radiology/reporting", 2, [
      t("draft_reports", "Draft Reports", 1), t("dictate_report", "Dictate Report", 2),
      t("validate_report", "Validate Report", 3), t("signed_reports", "Signed Reports", 4), t("pacs_viewer", "PACS Viewer", 5),
    ]),
    s("rad_master", "Radiology Master", "/radiology/master", 3, [
      t("modality_master", "Modality Master", 1), t("procedure_master", "Procedure Master", 2),
      t("equipment_config", "Equipment Config", 3), t("reporting_templates", "Report Templates", 4),
    ]),
  ]},
  { module_key: "finance", module_name: "Finance", icon: "💰", display_order: 7, screens: [
    s("fin_accounts", "Accounts", "/finance/accounts", 1, [
      t("chart_of_accounts", "Chart of Accounts", 1), t("journal_entries", "Journal Entries", 2),
      t("ledger_view", "Ledger", 3), t("trial_balance", "Trial Balance", 4),
    ]),
    s("fin_billing", "Billing & Collection", "/finance/billing", 2, [
      t("daily_collection", "Daily Collection", 1), t("outstanding_bills", "Outstanding Bills", 2),
      t("tpa_receivables", "TPA Receivables", 3), t("credit_patients", "Credit Patients", 4),
      t("advance_deposits", "Advance Deposits", 5), t("refunds_mgmt", "Refunds", 6),
    ]),
    s("fin_payables", "Payables", "/finance/payables", 3, [
      t("vendor_bills", "Vendor Bills", 1), t("payment_vouchers", "Payment Vouchers", 2),
      t("payment_approval", "Approve Payments", 3), t("tds_management", "TDS Management", 4), t("advance_payments", "Advance Payments", 5),
    ]),
    s("fin_reports", "Financial Reports", "/finance/reports", 4, [
      t("pl_statement", "P&L Statement", 1), t("balance_sheet", "Balance Sheet", 2), t("cash_flow", "Cash Flow", 3),
      t("ar_ageing", "AR Ageing", 4), t("revenue_by_dept", "Revenue by Dept", 5),
      t("budget_vs_actual", "Budget vs Actual", 6), t("gst_reports", "GST Reports", 7),
    ]),
    s("fin_payroll", "Payroll", "/finance/payroll", 5, [
      t("payroll_process", "Process Payroll", 1), t("payroll_approve", "Approve Payroll", 2),
      t("salary_disburse", "Disburse Salary", 3), t("payslips", "Payslips", 4),
      t("pf_esi", "PF / ESI", 5), t("tds_salary", "TDS on Salary", 6),
    ]),
  ]},
  { module_key: "hr", module_name: "HR & Staff", icon: "👥", display_order: 8, screens: [
    s("hr_employees", "Employees", "/hr/employees", 1, [
      t("employee_list", "Employee List", 1), t("add_employee", "Add Employee", 2),
      t("employee_profile", "Employee Profile", 3), t("documents_tab", "Documents", 4),
      t("contract_management", "Contracts", 5), t("separation_tab", "Separation", 6),
    ]),
    s("hr_attendance", "Attendance", "/hr/attendance", 2, [
      t("daily_attendance", "Daily Attendance", 1), t("attendance_approval", "Approve Attendance", 2),
      t("leave_management", "Leave Management", 3), t("overtime_tab", "Overtime", 4), t("attendance_reports", "Reports", 5),
    ]),
    s("hr_duty_roster", "Duty Roster", "/hr/duty-roster", 3, [
      t("roster_view", "Roster View", 1), t("create_roster", "Create Roster", 2),
      t("shift_management", "Shift Management", 3), t("swap_requests", "Swap Requests", 4), t("roster_publish", "Publish Roster", 5),
    ]),
    s("hr_recruitment", "Recruitment", "/hr/recruitment", 4, [
      t("job_openings", "Job Openings", 1), t("applications", "Applications", 2),
      t("interview_schedule", "Interview Schedule", 3), t("offer_letters", "Offer Letters", 4), t("onboarding", "Onboarding", 5),
    ]),
  ]},
  { module_key: "billing", module_name: "Billing", icon: "🧾", display_order: 9, screens: [
    s("billing_counter", "Billing Counter", "/billing/counter", 1, [
      t("create_bill", "Create Bill", 1), t("pending_bills", "Pending Bills", 2),
      t("collect_payment", "Collect Payment", 3), t("bill_amendment", "Amend Bill", 4), t("bill_cancellation", "Cancel Bill", 5),
    ]),
    s("billing_packages", "Rate & Packages", "/billing/packages", 2, [
      t("service_rates", "Service Rates", 1), t("package_master", "Package Master", 2),
      t("discount_master", "Discount Master", 3), t("rate_revision", "Rate Revision", 4),
    ]),
    s("billing_tpa", "TPA / Insurance", "/billing/tpa", 3, [
      t("insurance_list", "Insurance Companies", 1), t("tpa_claims", "TPA Claims", 2),
      t("pre_auth", "Pre-Authorization", 3), t("claim_submission", "Claim Submission", 4), t("settlement_tab", "Settlements", 5),
    ]),
  ]},
  { module_key: "referral", module_name: "Referral", icon: "🔄", display_order: 10, screens: [
    s("referral_incoming", "Incoming Referrals", "/referral/incoming", 1, [
      t("referral_queue", "Referral Queue", 1), t("accept_referral", "Accept Referral", 2), t("referral_history", "History", 3),
    ]),
    s("referral_outgoing", "Outgoing Referrals", "/referral/outgoing", 2, [
      t("create_referral", "Create Referral", 1), t("referred_patients", "Referred Patients", 2), t("referral_followup", "Follow-up", 3),
    ]),
    s("referral_incentives", "Referral Incentives", "/referral/incentives", 3, [
      t("incentive_config", "Incentive Config", 1), t("incentive_earned", "Earned Incentives", 2),
      t("incentive_payout", "Payout", 3), t("referral_reports", "Reports", 4),
    ]),
  ]},
  { module_key: "procedures", module_name: "Procedures", icon: "⚕️", display_order: 11, screens: [
    s("proc_scheduling", "Procedure Scheduling", "/procedures/scheduling", 1, [
      t("schedule_procedure", "Schedule Procedure", 1), t("procedure_queue", "Procedure Queue", 2), t("completed_procedures", "Completed", 3),
    ]),
    s("proc_master", "Procedure Master", "/procedures/master", 2, [
      t("procedure_list", "Procedure List", 1), t("add_procedure", "Add Procedure", 2),
      t("procedure_packages", "Packages", 3), t("consent_templates", "Consent Templates", 4),
    ]),
  ]},
  { module_key: "ambulance", module_name: "Ambulance", icon: "🚑", display_order: 12, screens: [
    s("ambulance_dispatch", "Dispatch", "/ambulance/dispatch", 1, [
      t("active_calls", "Active Calls", 1), t("new_dispatch", "New Dispatch", 2), t("dispatch_history", "History", 3),
    ]),
    s("ambulance_fleet", "Fleet Management", "/ambulance/fleet", 2, [
      t("vehicle_list", "Vehicle List", 1), t("vehicle_status", "Vehicle Status", 2),
      t("maintenance_log", "Maintenance Log", 3), t("driver_management", "Driver Management", 4), t("fuel_log", "Fuel Log", 5),
    ]),
  ]},
  { module_key: "dashboard", module_name: "Dashboard", icon: "📊", display_order: 13, screens: [
    s("dashboard_view", "Dashboard View", "/dashboard", 1, [
      t("my_dashboard", "My Dashboard", 1), t("hospital_overview", "Hospital Overview", 2), t("department_dashboards", "Dept Dashboards", 3),
    ]),
    s("dashboard_designer", "Dashboard Designer", "/dashboard/designer", 2, [
      t("widget_palette", "Widget Palette", 1), t("layout_designer", "Layout Designer", 2),
      t("theme_config", "Theme Config", 3), t("publish_dashboard", "Publish Dashboard", 4), t("assign_dashboard", "Assign to Roles", 5),
    ]),
  ]},
  // Virtual Consultation (VC) addon — opt-in, sold separately. Roles
  // that should see VC are wired up below in SYSTEM_ROLES_SEED via
  // grant_modules / grant_screens. The 16 vc.* permissions per spec
  // §9 are materialised as (screen × action) rows by the seed runner.
  // Physiotherapy & Rehabilitation addon — opt-in, sold separately.
  // Routes are gated by `requireRbac("physio", "<screen>", null, <action>)`.
  // The dedicated `physiotherapist` role grants full module access; existing
  // clinical roles (doctor, receptionist) are extended in-place via
  // grant_screens further below.
  { module_key: "physio", module_name: "Physiotherapy & Rehabilitation", icon: "🏋️", display_order: 14, screens: [
    s("physio_dashboard", "Physio Dashboard", "/physio", 1, [
      t("physio_queue", "Referral Queue", 1), t("physio_kpis", "KPIs", 2),
    ]),
    s("physio_referrals", "Referrals", "/physio/referrals", 2, [
      t("physio_inbox", "Inbox", 1), t("physio_new_referral", "New Referral", 2),
      t("physio_accept", "Accept & Assign", 3),
    ]),
    s("physio_episodes", "Care Episodes", "/physio/episodes", 3, [
      t("physio_active", "Active", 1), t("physio_discharged", "Discharged", 2),
    ]),
    s("physio_assessments", "Assessments", "/physio/assessments", 4, [
      t("physio_initial", "Initial", 1), t("physio_progress", "Progress", 2),
    ]),
    s("physio_plans", "Treatment Plans", "/physio/plans", 5, [
      t("physio_plan_active", "Active", 1), t("physio_plan_consent", "Consent", 2),
    ]),
    s("physio_sessions", "Session Notes", "/physio/sessions", 6, [
      t("physio_today_sessions", "Today", 1), t("physio_session_history", "History", 2),
    ]),
    s("physio_hep", "Home Exercise Programs", "/physio/hep", 7, [
      t("physio_hep_active", "Active HEPs", 1), t("physio_hep_compliance", "Compliance", 2),
    ]),
    s("physio_ipd", "IPD Rehab Orders", "/physio/ipd-orders", 8, [
      t("physio_ipd_active", "Active Orders", 1), t("physio_ipd_protocols", "Protocols", 2),
    ]),
    s("physio_exercises", "Exercise Library", "/physio/exercises", 9, [
      t("physio_lib_browse", "Browse", 1), t("physio_lib_manage", "Manage", 2),
    ]),
    s("physio_reports", "Physio Reports", "/physio/reports", 10, [
      t("physio_outcomes", "Outcomes", 1), t("physio_attendance", "Attendance", 2),
    ]),
    s("physio_discharge", "Discharge Assessments", "/physio/discharge", 11, [
      t("physio_discharge_list", "Discharge List", 1), t("physio_discharge_letter", "Discharge Letter", 2),
    ]),
    s("physio_outcome_scores", "Outcome Tracking", "/physio/outcome-scores", 12, [
      t("physio_score_entry", "Score Entry", 1), t("physio_score_trends", "Trends", 2),
    ]),
    s("physio_protocols", "Rehab Protocols", "/physio/protocols", 13, [
      t("physio_protocol_browse", "Browse", 1), t("physio_protocol_manage", "Manage", 2),
    ]),
    s("physio_settings", "Physio Settings", "/physio/settings", 14, [
      t("physio_module", "Module Toggles", 1), t("physio_ai_config", "AI Configuration", 2),
    ]),
  ]},
  // Mother & Child Care (MCH) — fertility → pregnancy → delivery → NICU → pediatrics.
  // Screen-level RBAC enforces sub-scope: fertility roles see fertility/anc/delivery
  // screens; pediatrician/neonatologist roles see neonatal+pediatrics screens only.
  { module_key: "mch", module_name: "Mother & Child Care", icon: "👶", display_order: 15, screens: [
    s("mch_dashboard", "MCH Dashboard", "/mch", 1, [
      t("mch_overview", "Overview", 1), t("mch_high_risk", "High Risk", 2),
    ]),
    s("mch_couples", "Couples (Fertility)", "/mch/couples", 2, [
      t("mch_couples_active", "Active", 1), t("mch_couples_intake", "Intake", 2),
    ]),
    s("mch_cycles", "Fertility Cycles", "/mch/fertility-cycles", 3, [
      t("mch_cycles_active", "Active", 1), t("mch_cycles_history", "History", 2),
    ]),
    s("mch_embryology", "Embryology Lab", "/mch/embryology", 4, [
      t("mch_emb_lab", "Lab Records", 1), t("mch_emb_cryo", "Cryopreservation", 2),
    ]),
    s("mch_pregnancies", "Pregnancies", "/mch/pregnancies", 5, [
      t("mch_preg_active", "Active", 1), t("mch_preg_high_risk", "High Risk", 2),
    ]),
    s("mch_anc", "ANC Visits", "/mch/anc", 6, [
      t("mch_anc_due", "Due", 1), t("mch_anc_history", "History", 2),
    ]),
    s("mch_labor", "Labor & Delivery", "/mch/labor", 7, [
      t("mch_labor_active", "Active Labor", 1), t("mch_labor_partograph", "Partograph", 2),
    ]),
    s("mch_newborns", "Newborns", "/mch/newborns", 8, [
      t("mch_nb_recent", "Recent", 1), t("mch_nb_handover", "Handover", 2),
    ]),
    s("mch_nicu", "NICU", "/mch/nicu", 9, [
      t("mch_nicu_active", "Admitted", 1), t("mch_nicu_vitals", "Vitals Charts", 2),
    ]),
    s("mch_pediatrics", "Pediatric Visits", "/mch/pediatrics", 10, [
      t("mch_ped_well_child", "Well-Child", 1), t("mch_ped_growth", "Growth Charts", 2),
    ]),
    s("mch_vaccinations", "Vaccinations", "/mch/vaccinations", 11, [
      t("mch_vac_due", "Due", 1), t("mch_vac_given", "Given", 2),
    ]),
    s("mch_settings", "MCH Settings", "/mch/settings", 12, [
      t("mch_module_toggles", "Module Toggles", 1), t("mch_templates", "Templates", 2),
    ]),
  ]},
  { module_key: "vc", module_name: "Virtual Consultation", icon: "📹", display_order: 13, screens: [
    s("vc_dashboard", "VC Dashboard", "/vc", 1, [
      t("vc_today", "Today's Consults", 1), t("vc_kpis", "KPIs", 2), t("vc_alerts", "Alerts", 3),
    ]),
    s("vc_slots", "Slots & Scheduling", "/vc/slots", 2, [
      t("vc_publish_slots", "Publish Slots", 1), t("vc_recurring_slots", "Recurring Rules", 2),
      t("vc_block_slots", "Block / Cancel", 3), t("vc_calendar", "Calendar View", 4),
    ]),
    s("vc_appointments", "VC Appointments", "/vc/appointments", 3, [
      t("vc_upcoming", "Upcoming", 1), t("vc_history", "History", 2),
      t("vc_no_shows", "No-shows", 3), t("vc_cancellations", "Cancellations", 4),
    ]),
    s("vc_sessions", "Live Sessions", "/vc/sessions", 4, [
      t("vc_waiting_room", "Waiting Room", 1), t("vc_active_sessions", "Active Sessions", 2),
      t("vc_session_history", "Session History", 3), t("vc_recordings", "Recordings", 4),
    ]),
    s("vc_prescriptions", "VC Prescriptions", "/vc/prescriptions", 5, [
      t("vc_rx_drafts", "Drafts", 1), t("vc_rx_issued", "Issued", 2),
      t("vc_rx_interactions", "Interaction Alerts", 3),
    ]),
    s("vc_subscriptions", "Patient Subscriptions", "/vc/subscriptions", 6, [
      t("vc_sub_plans", "Plans", 1), t("vc_sub_active", "Active Subscriptions", 2),
      t("vc_sub_usage", "Usage", 3),
    ]),
    s("vc_corporate", "Corporate Plans", "/vc/corporate", 7, [
      t("vc_corp_contracts", "Contracts", 1), t("vc_corp_employees", "Employees", 2),
      t("vc_corp_invoices", "Invoices", 3), t("vc_corp_hr_portal", "HR Portal Admin", 4),
    ]),
    s("vc_settings", "VC Settings", "/vc/settings", 8, [
      t("vc_ai_toggles", "AI Toggles", 1), t("vc_consent_templates", "Consent Templates", 2),
      t("vc_pricing", "Pricing", 3),
    ]),
    s("vc_reports", "VC Reports", "/vc/reports", 9, [
      t("vc_utilisation", "Utilisation", 1), t("vc_revenue", "Revenue", 2),
      t("vc_compliance", "Compliance", 3), t("vc_ai_usage", "AI Usage", 4),
    ]),
    // Dedicated permission for the raw vc_ai_logs feed (admin AI-Logs
    // page + GET /api/vc/admin/ai-logs). Kept distinct from the AI
    // Usage rollup above so broad reports-viewer roles don't get the
    // raw log feed by accident — only roles explicitly granted
    // `vc.vc_ai.view:view` can read individual call rows.
    s("vc_ai", "VC AI Logs", "/vc/admin/ai-logs", 10, [
      t("vc_ai_view", "View", 1),
    ]),
  ]},
  { module_key: "admin", module_name: "Administration", icon: "⚙️", display_order: 14, screens: [
    s("admin_rbac", "RBAC & Permissions", "/admin/rbac", 1, [
      t("role_manager", "Role Manager", 1), t("permission_matrix", "Permission Matrix", 2),
      t("user_role_assignment", "User-Role Assignment", 3), t("rbac_audit_log", "Audit Log", 4),
    ]),
    s("admin_users", "User Management", "/admin/users", 2, [
      t("user_list", "User List", 1), t("add_user", "Add User", 2), t("user_profile", "User Profile", 3),
      t("reset_password", "Reset Password", 4), t("user_sessions", "Active Sessions", 5),
    ]),
    s("admin_org", "Organisation Settings", "/admin/organisation", 3, [
      t("org_profile", "Org Profile", 1), t("branch_management", "Branch Management", 2),
      t("department_master", "Dept Master", 3), t("designation_master", "Designation Master", 4), t("hospital_settings", "Hospital Settings", 5),
    ]),
    s("admin_ai_config", "AI Configuration", "/admin/ai-config", 4, [
      t("model_status", "Model Status", 1), t("routing_config", "Routing Config", 2),
      t("ai_usage_logs", "Usage Logs", 3), t("model_health", "Health Monitor", 4),
    ]),
  ]},
];

export type SeedRole = {
  role_key: string;
  role_name: string;
  description: string;
  is_system_role?: boolean;
  color: string;
  parent_role_key?: string;
  grant_all?: boolean;
  grant_all_except?: string[];
  grant_all_modules?: boolean;
  grant_modules?: string[];
  grant_screens?: Record<string, string[]>;
  actions?: string[];
};

export const SYSTEM_ROLES_SEED: SeedRole[] = [
  // Permission matrix is cross-verified against the action_keys actually
  // required by route handlers (view, create, edit, void, approve).
  // All seeded roles are flagged is_system_role so they are kept in sync
  // with this spec on every server start (seed-runner resyncs system-role
  // perms; admin-edited custom roles are never touched).
  { role_key: "super_admin", role_name: "Super Admin", description: "Unrestricted access to everything", is_system_role: true, color: "#DC2626", grant_all: true },
  { role_key: "hospital_admin", role_name: "Hospital Admin", description: "Full access except delete + RBAC config", is_system_role: true, color: "#7C3AED", grant_all_except: ["delete", "configure"] },
  { role_key: "medical_superintendent", role_name: "Medical Superintendent", description: "All clinical modules full access incl. cancellations", is_system_role: true, color: "#0369A1",
    grant_modules: ["opd", "ipd", "lab", "radiology", "procedures", "pharmacy", "physio"], actions: ["view", "create", "edit", "approve", "export", "void"] },
  { role_key: "doctor", role_name: "Doctor", description: "OPD + IPD clinical access incl. cancel orders/appointments + VC rooms / notes / prescriptions + physio referrals", is_system_role: true, color: "#0891B2",
    grant_screens: {
      opd: ["opd_appointments", "opd_consultation"], ipd: ["ipd_patient_chart", "ipd_discharge"],
      lab: ["lab_orders", "lab_results"], radiology: ["rad_orders", "rad_reporting"],
      procedures: ["proc_scheduling"], referral: ["referral_outgoing"],
      vc: ["vc_dashboard", "vc_slots", "vc_appointments", "vc_sessions", "vc_prescriptions"],
      physio: ["physio_referrals", "physio_assessments", "physio_ipd"],
    }, actions: ["view", "create", "edit", "void"] },
  { role_key: "nurse", role_name: "Nurse", description: "IPD nursing + vitals access incl. void mistaken entries", is_system_role: true, color: "#059669",
    grant_screens: { ipd: ["ipd_patient_chart", "ipd_admission"], pharmacy: ["pharmacy_dispensing"] },
    actions: ["view", "create", "edit", "void"] },
  { role_key: "receptionist", role_name: "Receptionist", description: "Patient registration + appointments incl. cancel + VC booking + physio referral creation", is_system_role: true, color: "#D97706",
    grant_screens: {
      opd: ["opd_patients", "opd_appointments", "opd_billing"], ipd: ["ipd_admission"],
      billing: ["billing_counter"], ambulance: ["ambulance_dispatch"],
      vc: ["vc_dashboard", "vc_slots", "vc_appointments", "vc_sessions"],
      physio: ["physio_dashboard", "physio_referrals"],
    }, actions: ["view", "create", "edit", "void"] },
  { role_key: "pharmacist", role_name: "Pharmacist", description: "Full pharmacy access incl. returns/voids", is_system_role: true, color: "#7C3AED",
    grant_modules: ["pharmacy"], actions: ["view", "create", "edit", "export", "void"] },
  { role_key: "stores_manager", role_name: "Stores Manager", description: "Full inventory management", is_system_role: true, color: "#B45309",
    grant_modules: ["inventory"], actions: ["view", "create", "edit", "approve", "export", "void", "import"] },
  { role_key: "purchase_officer", role_name: "Purchase Officer", description: "Create POs and indents incl. cancel", is_system_role: true, color: "#C2410C",
    parent_role_key: "stores_manager",
    grant_screens: { inventory: ["inv_purchase_indent", "inv_purchase_orders", "inv_item_master"] },
    actions: ["view", "create", "edit", "void"] },
  { role_key: "grn_clerk", role_name: "GRN Clerk", description: "Receive goods and scan QR only", is_system_role: true, color: "#92400E",
    grant_screens: { inventory: ["inv_grn", "inv_stock_issue"] }, actions: ["view", "create"] },
  { role_key: "lab_technician", role_name: "Lab Technician", description: "Sample + result entry access incl. void", is_system_role: true, color: "#6D28D9",
    grant_modules: ["lab"], actions: ["view", "create", "edit", "void"] },
  { role_key: "lab_senior", role_name: "Senior Lab Technician", description: "Full lab access including validation", is_system_role: true, color: "#4C1D95",
    parent_role_key: "lab_technician",
    grant_screens: { lab: ["lab_results"] }, actions: ["view", "create", "edit", "approve", "void"] },
  { role_key: "radiologist", role_name: "Radiologist", description: "Full radiology access", is_system_role: true, color: "#1D4ED8",
    grant_modules: ["radiology"], actions: ["view", "create", "edit", "approve", "export", "void"] },
  { role_key: "finance_manager", role_name: "Finance Manager", description: "Full finance access incl. void/disburse/approve", is_system_role: true, color: "#065F46",
    grant_modules: ["finance", "billing"], actions: ["view", "create", "edit", "approve", "reject", "export", "disburse", "void"] },
  { role_key: "cfo", role_name: "CFO", description: "Finance approve + disburse + export + oversight void", is_system_role: true, color: "#064E3B",
    parent_role_key: "finance_manager", grant_modules: ["finance", "billing"],
    actions: ["view", "approve", "reject", "export", "disburse", "void"] },
  { role_key: "accounts_executive", role_name: "Accounts Executive", description: "Billing and collection incl. cancel bills", is_system_role: true, color: "#047857",
    grant_screens: { finance: ["fin_billing"], billing: ["billing_counter"] },
    actions: ["view", "create", "edit", "export", "void"] },
  { role_key: "hr_manager", role_name: "HR Manager", description: "Full HR module access incl. void", is_system_role: true, color: "#B45309",
    grant_modules: ["hr"], actions: ["view", "create", "edit", "approve", "export", "void", "assign"] },
  { role_key: "hr_executive", role_name: "HR Executive", description: "HR limited access incl. void corrections", is_system_role: true, color: "#D97706",
    grant_screens: { hr: ["hr_employees", "hr_attendance"] }, actions: ["view", "create", "edit", "void"] },
  { role_key: "dashboard_admin", role_name: "Dashboard Admin", description: "Design + publish + void dashboards", is_system_role: true, color: "#7C3AED",
    grant_modules: ["dashboard"], actions: ["view", "create", "edit", "configure", "assign", "void"] },
  { role_key: "reports_viewer", role_name: "Reports Viewer", description: "View and export reports only", is_system_role: true, color: "#6B7280",
    grant_all_modules: true, actions: ["view", "export"] },

  // ── Virtual Consultation (VC) addon role ──
  // The dedicated coordinator role for the VC addon. Has full module
  // access; existing clinical roles get tactical VC screens layered in
  // below. super_admin / hospital_admin already inherit VC because their
  // grants are module-agnostic (`grant_all` / `grant_all_except`).
  { role_key: "vc_coordinator", role_name: "VC Coordinator", description: "End-to-end Virtual Consultation operations: slots, sessions, subscriptions, corporate plans.", is_system_role: true, color: "#0EA5E9",
    grant_modules: ["vc"], actions: ["view", "create", "edit", "approve", "export", "void", "configure"] },

  // ── Physiotherapy & Rehabilitation addon roles ──
  // Per spec §8: dedicated `physiotherapist` and `physio_assistant`
  // roles. Existing clinical roles (doctor, receptionist) get tactical
  // physio screens via grant_screens.physio above when the addon
  // expands; super_admin / hospital_admin already inherit physio
  // because their grants are module-agnostic.
  { role_key: "physiotherapist", role_name: "Physiotherapist", description: "End-to-end physiotherapy clinician: referrals, episodes, assessments, plans, sessions, HEP, discharge.", is_system_role: true, color: "#10B981",
    grant_modules: ["physio"], actions: ["view", "create", "edit", "approve", "export", "void", "configure"] },
  { role_key: "physio_assistant", role_name: "Physio Assistant", description: "Read-only access to physio sessions, assessments and HEP for assistive support.", is_system_role: true, color: "#6EE7B7",
    grant_screens: { physio: ["physio_sessions", "physio_assessments", "physio_hep"] }, actions: ["view"] },
  { role_key: "branch_admin", role_name: "Branch Admin", description: "Branch-scoped operational oversight: OPD scheduling, IPD admissions, physio referrals and reporting.", is_system_role: true, color: "#8B5CF6",
    grant_screens: {
      opd: ["opd_appointments", "opd_patients", "opd_reports"],
      ipd: ["ipd_admission", "ipd_bed_management"],
      physio: ["physio_dashboard", "physio_referrals", "physio_episodes", "physio_sessions", "physio_reports"],
    }, actions: ["view", "create", "edit"] },

  // ── Mother & Child Care (MCH) addon roles ──
  // Auto-activation by specialty is handled in /auth/permissions: when a
  // doctor's department contains "Fertility", "Obstetrics & Gynecology",
  // or "Pediatrics/Neonatology", the user is auto-tagged with the
  // appropriate scope (fertility / anc_delivery / neonatal_pediatrics).
  { role_key: "fertility_specialist", role_name: "Fertility Specialist (IVF)", description: "End-to-end fertility care: couples intake, IUI/IVF cycles, embryology, cryopreservation, and onward pregnancy/ANC handover.", is_system_role: true, color: "#EC4899",
    grant_screens: { mch: ["mch_dashboard", "mch_couples", "mch_cycles", "mch_embryology", "mch_pregnancies", "mch_anc"] }, actions: ["view", "create", "edit", "approve", "export"] },
  { role_key: "embryologist", role_name: "Embryologist", description: "Embryology lab records, oocyte/embryo grading, cryopreservation inventory.", is_system_role: true, color: "#F472B6",
    grant_screens: { mch: ["mch_embryology", "mch_cycles"] }, actions: ["view", "create", "edit"] },
  { role_key: "gynecologist_obstetrician", role_name: "Gynecologist / Obstetrician", description: "ANC visits, investigations, labor & delivery, partograph, newborn handover.", is_system_role: true, color: "#A855F7",
    grant_screens: { mch: ["mch_dashboard", "mch_pregnancies", "mch_anc", "mch_labor", "mch_newborns", "mch_couples", "mch_cycles"] }, actions: ["view", "create", "edit", "approve", "export"] },
  // Pediatrician / Neonatologist scope: explicitly excludes fertility & ANC.
  { role_key: "pediatrician", role_name: "Pediatrician", description: "Newborn care, NICU, well-child visits, growth, vaccinations. No fertility/ANC scope.", is_system_role: true, color: "#3B82F6",
    grant_screens: { mch: ["mch_newborns", "mch_nicu", "mch_pediatrics", "mch_vaccinations"] }, actions: ["view", "create", "edit", "approve", "export"] },
  { role_key: "neonatologist", role_name: "Neonatologist", description: "NICU-focused neonatal intensive care.", is_system_role: true, color: "#2563EB",
    grant_screens: { mch: ["mch_newborns", "mch_nicu"] }, actions: ["view", "create", "edit", "approve"] },
  { role_key: "nicu_nurse", role_name: "NICU Nurse", description: "NICU vitals charting and feed/output records.", is_system_role: true, color: "#60A5FA",
    grant_screens: { mch: ["mch_nicu"] }, actions: ["view", "create", "edit"] },
  { role_key: "mch_coordinator", role_name: "MCH Coordinator", description: "Cross-phase MCH coordinator: schedules ANC visits, vaccinations, follow-ups.", is_system_role: true, color: "#F59E0B",
    grant_modules: ["mch"], actions: ["view", "create", "edit", "export"] },

  // VC overlays for existing clinical roles are NOT modeled as separate
  // roles — per spec §9, the existing `doctor` and `receptionist` roles
  // are extended in-place with the appropriate vc_* screens (see their
  // `grant_screens.vc` entries above). super_admin and hospital_admin
  // already inherit VC because their grants are module-agnostic
  // (`grant_all` / `grant_all_except`).
];
