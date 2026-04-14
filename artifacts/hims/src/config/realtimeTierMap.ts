export const SOCKET_WIDGETS = new Set([
  "opd_waiting_queue",
  "ipd_mews_alerts",
  "ipd_occupancy_gauge",
  "ipd_census_by_ward",
  "ipd_pending_discharges",
  "lab_critical_values_today",
  "pharmacy_low_stock_alerts",
  "anomaly_feed",
  "hospital_score_card",
]);

export const SOCKET_PUSH_INTERVAL: Record<string, number> = {
  opd_waiting_queue: 10000,
  ipd_mews_alerts: 10000,
  ipd_occupancy_gauge: 15000,
  ipd_census_by_ward: 15000,
  ipd_pending_discharges: 30000,
  lab_critical_values_today: 10000,
  pharmacy_low_stock_alerts: 60000,
  anomaly_feed: 30000,
  hospital_score_card: 15000,
};

export const SSE_WIDGETS = new Set([
  "finance_revenue_today",
  "finance_collection_today",
  "opd_revenue_today",
  "opd_patients_today",
  "lab_turnaround_today",
  "ipd_admissions_today",
  "ipd_discharges_today",
  "pharmacy_dispensing_today",
  "pharmacy_pending_prescriptions",
  "hr_attendance_today",
  "referral_today_count",
  "revenue_target_gauge",
]);

export const SSE_CHANNEL_MAP: Record<string, string> = {
  finance_revenue_today: "billing_updated",
  finance_collection_today: "payment_received",
  opd_revenue_today: "billing_updated",
  opd_patients_today: "opd_visit_created",
  lab_turnaround_today: "lab_result_created",
  ipd_admissions_today: "ipd_admission_created",
  ipd_discharges_today: "ipd_discharge_created",
  pharmacy_dispensing_today: "pharmacy_dispensed",
  pharmacy_pending_prescriptions: "pharmacy_dispensed",
  hr_attendance_today: "attendance_marked",
  referral_today_count: "referral_created",
  revenue_target_gauge: "billing_updated",
};

export const POLLING_INTERVALS: Record<string, number> = {
  finance_ar_ageing_summary: 300,
  finance_revenue_trend_12m: 300,
  finance_collection_vs_billing_7d: 300,
  finance_budget_variance: 300,
  finance_cash_position: 300,
  finance_tds_liability: 300,
  finance_monthly_pl_summary: 300,
  finance_tpa_outstanding: 300,
  opd_revenue_trend_7d: 60,
  opd_doctor_revenue_today: 60,
  opd_department_split_today: 60,
  opd_appointment_vs_walkin: 60,
  opd_avg_consultation_time: 60,
  ipd_avg_los: 120,
  ipd_admissions_trend_30d: 120,
  ipd_revenue_by_ward: 120,
  pharmacy_revenue_trend_7d: 120,
  pharmacy_expiring_medicines: 120,
  pharmacy_top_medicines_dispensed: 120,
  lab_test_volume_by_category: 60,
  lab_tat_by_test_category: 60,
  lab_revenue_today: 60,
  hr_attendance_by_department: 300,
  hr_leave_summary_today: 300,
  hr_upcoming_payroll: 300,
  hr_contract_expiry_alerts: 300,
  referral_top_partners_month: 120,
  referral_conversion_trend: 120,
  referral_incentive_pending: 120,
  hospital_revenue_mix_today: 120,
  hospital_patient_journey_funnel: 120,
  hospital_quality_indicators: 120,
  nabh_compliance_snapshot: 300,
  ai_narrative: 300,
  ai_forecast_card: 300,
  scorecard_grid: 120,
  _default: 300,
};

export const getWidgetTier = (widgetKey: string): "socket" | "sse" | "polling" => {
  if (SOCKET_WIDGETS.has(widgetKey)) return "socket";
  if (SSE_WIDGETS.has(widgetKey)) return "sse";
  return "polling";
};
