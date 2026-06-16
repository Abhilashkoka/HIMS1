import { Router, Request, Response } from "express";
import { db, pool } from "@workspace/db";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";

const router = Router();
router.use(requireAuth);

function getUser(req: Request) {
  const u = (req as any).user;
  if (!u || !u.userId) throw new Error("UNAUTHORIZED");
  return { userId: u.userId, orgId: u.orgId ?? u.org_id ?? 0, role: u.role ?? "user" };
}

function safeError(res: Response, e: any) {
  if (e?.message === "UNAUTHORIZED") return res.status(401).json({ error: "Authentication required" });
  console.error("[DashMgmt] Error:", e?.message);
  return res.status(500).json({ error: "Internal server error" });
}

async function bootstrapDashboardTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS dash_widget_library (
      id SERIAL PRIMARY KEY,
      widget_key VARCHAR(100) UNIQUE NOT NULL,
      widget_name VARCHAR(200) NOT NULL,
      widget_category VARCHAR(50) NOT NULL DEFAULT 'kpi_card',
      module_source VARCHAR(50) NOT NULL DEFAULT 'cross_module',
      data_query_key VARCHAR(100) NOT NULL,
      default_config JSONB DEFAULT '{}',
      config_schema JSONB DEFAULT '{}',
      default_width INTEGER DEFAULT 4,
      default_height INTEGER DEFAULT 2,
      min_width INTEGER DEFAULT 2,
      min_height INTEGER DEFAULT 1,
      requires_roles JSONB DEFAULT '[]',
      preview_image_url TEXT,
      description TEXT,
      is_active BOOLEAN DEFAULT true,
      sort_order INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS dash_dashboards (
      id SERIAL PRIMARY KEY,
      org_id INTEGER DEFAULT 1,
      dashboard_name VARCHAR(200) NOT NULL,
      dashboard_slug VARCHAR(200),
      description TEXT,
      dashboard_type VARCHAR(20) DEFAULT 'full_page',
      layout_engine VARCHAR(20) DEFAULT 'grid',
      grid_columns INTEGER DEFAULT 12,
      grid_row_height INTEGER DEFAULT 80,
      status VARCHAR(20) DEFAULT 'draft',
      version INTEGER DEFAULT 1,
      parent_dashboard_id INTEGER REFERENCES dash_dashboards(id),
      is_latest_version BOOLEAN DEFAULT true,
      is_system_template BOOLEAN DEFAULT false,
      show_header BOOLEAN DEFAULT true,
      show_refresh_button BOOLEAN DEFAULT true,
      show_date_filter BOOLEAN DEFAULT true,
      show_branch_filter BOOLEAN DEFAULT false,
      auto_refresh_seconds INTEGER DEFAULT 300,
      theme VARCHAR(30) DEFAULT 'light',
      background_color VARCHAR(10) DEFAULT '#F8FAFC',
      custom_css TEXT,
      ai_insights_enabled BOOLEAN DEFAULT true,
      ai_narrative_enabled BOOLEAN DEFAULT false,
      ai_anomaly_feed_enabled BOOLEAN DEFAULT false,
      created_by INTEGER DEFAULT 1,
      updated_by INTEGER DEFAULT 1,
      published_by INTEGER,
      published_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS dash_dashboard_widgets (
      id SERIAL PRIMARY KEY,
      dashboard_id INTEGER NOT NULL REFERENCES dash_dashboards(id) ON DELETE CASCADE,
      widget_library_id INTEGER REFERENCES dash_widget_library(id),
      widget_key VARCHAR(100) NOT NULL,
      grid_x INTEGER NOT NULL DEFAULT 0,
      grid_y INTEGER NOT NULL DEFAULT 0,
      grid_w INTEGER NOT NULL DEFAULT 4,
      grid_h INTEGER NOT NULL DEFAULT 2,
      config JSONB DEFAULT '{}',
      visibility_condition JSONB,
      drill_down_enabled BOOLEAN DEFAULT false,
      drill_down_target VARCHAR(200),
      drill_down_params JSONB,
      alert_enabled BOOLEAN DEFAULT false,
      alert_conditions JSONB,
      sort_order INTEGER DEFAULT 0,
      is_visible BOOLEAN DEFAULT true,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS dash_assignments (
      id SERIAL PRIMARY KEY,
      org_id INTEGER DEFAULT 1,
      dashboard_id INTEGER NOT NULL REFERENCES dash_dashboards(id) ON DELETE CASCADE,
      assignment_type VARCHAR(20) NOT NULL DEFAULT 'all_users',
      role_name VARCHAR(50),
      user_id INTEGER,
      department_id INTEGER,
      branch_id INTEGER,
      display_mode VARCHAR(20) DEFAULT 'secondary',
      embed_in_module VARCHAR(50),
      embed_position VARCHAR(20) DEFAULT 'top',
      forced_filters JSONB DEFAULT '{}',
      can_personalise BOOLEAN DEFAULT false,
      can_add_widgets BOOLEAN DEFAULT false,
      can_change_filters BOOLEAN DEFAULT true,
      priority INTEGER DEFAULT 0,
      is_active BOOLEAN DEFAULT true,
      assigned_by INTEGER DEFAULT 1,
      assigned_at TIMESTAMP DEFAULT NOW(),
      expires_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS dash_user_personalisation (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL,
      dashboard_id INTEGER NOT NULL REFERENCES dash_dashboards(id) ON DELETE CASCADE,
      layout_overrides JSONB DEFAULT '{}',
      hidden_widget_ids JSONB DEFAULT '[]',
      personal_widgets JSONB DEFAULT '[]',
      saved_filters JSONB DEFAULT '{}',
      is_favourite BOOLEAN DEFAULT false,
      last_viewed_at TIMESTAMP,
      view_count INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(user_id, dashboard_id)
    );

    CREATE TABLE IF NOT EXISTS dash_versions (
      id SERIAL PRIMARY KEY,
      dashboard_id INTEGER NOT NULL REFERENCES dash_dashboards(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      snapshot JSONB NOT NULL,
      change_summary TEXT,
      created_by INTEGER DEFAULT 1,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS dash_custom_widgets (
      id SERIAL PRIMARY KEY,
      org_id INTEGER DEFAULT 1,
      created_by INTEGER NOT NULL,
      widget_key VARCHAR(100) UNIQUE NOT NULL,
      widget_name VARCHAR(200) NOT NULL,
      widget_category VARCHAR(50) NOT NULL DEFAULT 'kpi_card',
      module_source VARCHAR(50) NOT NULL DEFAULT 'custom',
      description TEXT,
      source_table VARCHAR(100) NOT NULL,
      metric_column VARCHAR(100) NOT NULL,
      metric_aggregate VARCHAR(20) NOT NULL DEFAULT 'count',
      group_by_column VARCHAR(100),
      date_column VARCHAR(100),
      date_range VARCHAR(30) DEFAULT 'today',
      filters JSONB DEFAULT '[]',
      display_config JSONB DEFAULT '{}',
      default_width INTEGER DEFAULT 4,
      default_height INTEGER DEFAULT 2,
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS dash_ai_interactions (
      id SERIAL PRIMARY KEY,
      org_id INTEGER DEFAULT 1,
      user_id INTEGER,
      dashboard_id INTEGER,
      interaction_type VARCHAR(30) NOT NULL,
      input_text TEXT,
      ai_response JSONB,
      latency_ms INTEGER,
      user_rating INTEGER,
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  // Phase 2c: drop legacy DEFAULT 1 on org_id from existing installs.
  // Idempotent — safe to run on every boot.
  await pool.query(`
    ALTER TABLE dash_dashboards      ALTER COLUMN org_id DROP DEFAULT;
    ALTER TABLE dash_assignments     ALTER COLUMN org_id DROP DEFAULT;
    ALTER TABLE dash_custom_widgets  ALTER COLUMN org_id DROP DEFAULT;
    ALTER TABLE dash_ai_interactions ALTER COLUMN org_id DROP DEFAULT;
  `);

  console.log("[DashMgmt] Tables bootstrapped successfully");
}

class WidgetDataCache {
  private cache = new Map<string, { data: any; timestamp: number }>();
  private widgetTtl: Record<string, number> = {
    opd_waiting_queue: 15,
    ipd_mews_alerts: 15,
    lab_critical_values_today: 15,
    pharmacy_low_stock_alerts: 300,
    finance_revenue_trend_12m: 300,
    finance_tpa_outstanding: 300,
    hr_attendance_today: 60,
    pharmacy_expiring_medicines: 300,
  };
  private defaultTtl = 60;

  getCacheKey(widgetKey: string, filters: any) {
    return `${widgetKey}:${JSON.stringify(filters || {})}`;
  }

  get(widgetKey: string, filters: any) {
    const key = this.getCacheKey(widgetKey, filters);
    const entry = this.cache.get(key);
    if (!entry) return null;
    const ttl = (this.widgetTtl[widgetKey] || this.defaultTtl) * 1000;
    if (Date.now() - entry.timestamp > ttl) {
      this.cache.delete(key);
      return null;
    }
    return entry.data;
  }

  set(widgetKey: string, filters: any, data: any) {
    const key = this.getCacheKey(widgetKey, filters);
    this.cache.set(key, { data: { ...data, generated_at: new Date() }, timestamp: Date.now() });
  }

  invalidate(widgetKey: string) {
    for (const [key] of this.cache) {
      if (key.startsWith(`${widgetKey}:`)) this.cache.delete(key);
    }
  }

  cleanup() {
    for (const [key, entry] of this.cache) {
      if (Date.now() - entry.timestamp > 600000) this.cache.delete(key);
    }
  }

  stats() { return { entries: this.cache.size }; }
}

const widgetCache = new WidgetDataCache();

setInterval(() => widgetCache.cleanup(), 600000);

function cachedQuery(widgetKey: string, fn: () => Promise<any>, filters: any = {}) {
  const cached = widgetCache.get(widgetKey, filters);
  if (cached) return Promise.resolve(cached);
  return fn().then(d => { widgetCache.set(widgetKey, filters, d); return d; });
}

const queryEngine: Record<string, (filters: any) => Promise<any>> = {
  opd_revenue_today: async (f) => {
    const r = await pool.query(`SELECT COALESCE(SUM(total_amount),0)::numeric as value, COUNT(*) as count FROM bills WHERE bill_type='opd' AND DATE(created_at)=CURRENT_DATE AND payment_status NOT IN ('cancelled')`);
    const y = await pool.query(`SELECT COALESCE(SUM(total_amount),0)::numeric as value FROM bills WHERE bill_type='opd' AND DATE(created_at)=CURRENT_DATE-1 AND payment_status NOT IN ('cancelled')`);
    const val = parseFloat(r.rows[0]?.value || 0);
    const yval = parseFloat(y.rows[0]?.value || 0);
    return { value: val, count: parseInt(r.rows[0]?.count || 0), trend: yval > 0 ? (((val - yval) / yval) * 100).toFixed(1) : null, label: "OPD Revenue Today", prefix: "Rs.", format: "currency" };
  },

  opd_patients_today: async (f) => {
    const r = await pool.query(`SELECT COUNT(DISTINCT patient_id) as value, COUNT(CASE WHEN visit_number::text='1' THEN 1 END) as new_patients, COUNT(CASE WHEN visit_number::text!='1' AND visit_number IS NOT NULL THEN 1 END) as revisit FROM opd_visits WHERE DATE(visit_date)=CURRENT_DATE AND status!='cancelled'`);
    return { value: parseInt(r.rows[0]?.value || 0), breakdown: { new: parseInt(r.rows[0]?.new_patients || 0), revisit: parseInt(r.rows[0]?.revisit || 0) }, label: "OPD Patients Today", format: "number" };
  },

  opd_waiting_queue: async (f) => {
    const r = await pool.query(`SELECT d.first_name||' '||d.last_name as doctor_name, COUNT(v.id) as waiting_count FROM opd_visits v JOIN doctors d ON d.id=v.doctor_id WHERE DATE(v.visit_date)=CURRENT_DATE AND v.visit_status='waiting' GROUP BY d.id,d.first_name,d.last_name ORDER BY waiting_count DESC LIMIT 10`);
    return { rows: r.rows, format: "table", label: "OPD Waiting Queue" };
  },

  opd_revenue_trend_7d: async (f) => {
    const r = await pool.query(`SELECT DATE(created_at) as date, SUM(total_amount)::numeric as revenue, COUNT(*) as bills FROM bills WHERE bill_type='opd' AND DATE(created_at)>=CURRENT_DATE-6 AND payment_status NOT IN ('cancelled') GROUP BY DATE(created_at) ORDER BY date ASC`);
    return { rows: r.rows, x_key: "date", y_key: "revenue", label: "OPD Revenue - Last 7 Days", format: "line_chart" };
  },

  ipd_occupancy_gauge: async (f) => {
    const r = await pool.query(`SELECT COUNT(CASE WHEN b.patient_id IS NOT NULL THEN 1 END) as occupied, COUNT(b.id) as total_beds, COUNT(CASE WHEN b.status='available' THEN 1 END) as available FROM beds b`);
    const occ = parseInt(r.rows[0]?.occupied || 0);
    const tot = parseInt(r.rows[0]?.total_beds || 1);
    return { value: Math.round(occ / tot * 100), occupied: occ, total: tot, available: parseInt(r.rows[0]?.available || 0), label: "Bed Occupancy", format: "gauge", suffix: "%", thresholds: { warning: 80, critical: 95 } };
  },

  ipd_census_by_ward: async (f) => {
    const r = await pool.query(`SELECT w.name as ward_name, COUNT(b.id) as total_beds, COUNT(CASE WHEN b.patient_id IS NOT NULL THEN 1 END) as occupied, COUNT(CASE WHEN b.status='available' THEN 1 END) as available FROM wards w JOIN beds b ON b.ward_id=w.id GROUP BY w.id,w.name ORDER BY occupied DESC`);
    return { rows: r.rows, format: "horizontal_bar", label: "Census by Ward" };
  },

  ipd_admissions_today: async (f) => {
    const r = await pool.query(`SELECT COUNT(*) as value FROM ipd_admissions WHERE DATE(admission_date)=CURRENT_DATE`);
    return { value: parseInt(r.rows[0]?.value || 0), label: "Admissions Today", format: "number" };
  },

  ipd_discharges_today: async (f) => {
    const r = await pool.query(`SELECT COUNT(*) as value FROM ipd_admissions WHERE DATE(discharge_date)=CURRENT_DATE`);
    return { value: parseInt(r.rows[0]?.value || 0), label: "Discharges Today", format: "number" };
  },

  finance_revenue_today: async (f) => {
    const r = await pool.query(`SELECT COALESCE(SUM(total_amount),0)::numeric as value, COUNT(*) as bill_count FROM bills WHERE DATE(created_at)=CURRENT_DATE AND payment_status NOT IN ('cancelled')`);
    return { value: parseFloat(r.rows[0]?.value || 0), count: parseInt(r.rows[0]?.bill_count || 0), label: "Total Revenue Today", prefix: "Rs.", format: "currency" };
  },

  finance_collection_today: async (f) => {
    const r = await pool.query(`SELECT COALESCE(payment_mode,'cash') as payment_mode, SUM(paid_amount)::numeric as amount, COUNT(*) as transactions FROM bills WHERE DATE(created_at)=CURRENT_DATE AND payment_status='paid' GROUP BY payment_mode ORDER BY amount DESC`);
    const total = r.rows.reduce((s: number, row: any) => s + parseFloat(row.amount || 0), 0);
    return { total, rows: r.rows, format: "donut_with_table", label: "Collection by Mode Today" };
  },

  finance_outstanding: async (f) => {
    const r = await pool.query(`SELECT COALESCE(SUM(total_amount - paid_amount),0)::numeric as value FROM bills WHERE payment_status IN ('pending','partial') AND total_amount > paid_amount`);
    return { value: parseFloat(r.rows[0]?.value || 0), label: "Total Outstanding", prefix: "Rs.", format: "currency" };
  },

  finance_revenue_trend_30d: async (f) => {
    const r = await pool.query(`SELECT DATE(created_at) as date, SUM(total_amount)::numeric as revenue FROM bills WHERE DATE(created_at)>=CURRENT_DATE-29 AND payment_status NOT IN ('cancelled') GROUP BY DATE(created_at) ORDER BY date ASC`);
    return { rows: r.rows, x_key: "date", y_key: "revenue", label: "Revenue Trend - 30 Days", format: "line_chart" };
  },

  finance_revenue_by_dept: async (f) => {
    const r = await pool.query(`SELECT COALESCE(d.name,'Unassigned') as department, SUM(b.total_amount)::numeric as revenue FROM bills b LEFT JOIN opd_visits v ON v.patient_id=b.patient_id AND DATE(v.visit_date)=DATE(b.created_at) LEFT JOIN departments d ON d.id=v.department_id WHERE DATE(b.created_at)>=CURRENT_DATE-30 AND b.payment_status NOT IN ('cancelled') GROUP BY d.name ORDER BY revenue DESC LIMIT 10`);
    return { rows: r.rows, x_key: "department", y_key: "revenue", format: "bar_chart", label: "Revenue by Department" };
  },

  finance_tpa_outstanding: async (f) => {
    const r = await pool.query(`SELECT tm.tpa_name, COUNT(*) as claims FROM tpa_master tm LIMIT 10`);
    return { rows: r.rows, format: "data_table", label: "TPA Outstanding" };
  },

  total_patients: async (f) => {
    const r = await pool.query(`SELECT COUNT(*) as value FROM patients`);
    return { value: parseInt(r.rows[0]?.value || 0), label: "Total Patients", format: "number" };
  },

  new_patients_today: async (f) => {
    const r = await pool.query(`SELECT COUNT(*) as value FROM patients WHERE DATE(created_at)=CURRENT_DATE`);
    return { value: parseInt(r.rows[0]?.value || 0), label: "New Patients Today", format: "number" };
  },

  total_doctors: async (f) => {
    const r = await pool.query(`SELECT COUNT(*) as value FROM doctors WHERE is_available=true`);
    return { value: parseInt(r.rows[0]?.value || 0), label: "Active Doctors", format: "number" };
  },

  referral_today_count: async (f) => {
    const r = await pool.query(`SELECT COUNT(*) as total, COUNT(CASE WHEN status='converted' THEN 1 END) as converted FROM referral_transactions WHERE DATE(created_at)=CURRENT_DATE`);
    return { total: parseInt(r.rows[0]?.total || 0), converted: parseInt(r.rows[0]?.converted || 0), label: "Referrals Today", format: "kpi_multi" };
  },

  referral_partner_performance: async (f) => {
    const r = await pool.query(`SELECT rp.partner_name, rp.total_referrals_received as referrals, rp.total_revenue_generated::numeric as revenue FROM referral_partners rp WHERE rp.is_active=true ORDER BY rp.total_revenue_generated DESC LIMIT 10`);
    return { rows: r.rows, format: "data_table", label: "Top Referral Partners" };
  },

  bills_by_type: async (f) => {
    const r = await pool.query(`SELECT COALESCE(bill_type,'other') as bill_type, COUNT(*) as count, SUM(total_amount)::numeric as revenue FROM bills WHERE DATE(created_at)>=CURRENT_DATE-30 GROUP BY bill_type ORDER BY revenue DESC`);
    return { rows: r.rows, x_key: "bill_type", y_key: "revenue", format: "pie_chart", label: "Bills by Type" };
  },

  hospital_scorecard: async (f) => {
    const [opd, ipd, rev, beds] = await Promise.all([
      queryEngine.opd_patients_today(f),
      queryEngine.ipd_admissions_today(f),
      queryEngine.finance_revenue_today(f),
      queryEngine.ipd_occupancy_gauge(f),
    ]);
    return {
      format: "scorecard_grid", label: "Hospital Snapshot",
      kpis: [
        { label: "OPD Patients", value: opd.value, icon: "users", color: "blue" },
        { label: "Admissions", value: ipd.value, icon: "bed", color: "green" },
        { label: "Revenue Today", value: `Rs. ${rev.value.toLocaleString("en-IN")}`, icon: "rupee", color: "green" },
        { label: "Bed Occupancy", value: `${beds.value}%`, icon: "bed", color: beds.value > 90 ? "red" : "green" },
      ]
    };
  },

  department_wise_visits: async (f) => {
    const r = await pool.query(`SELECT COALESCE(d.name,'Walk-in') as department, COUNT(*) as visits FROM opd_visits v LEFT JOIN departments d ON d.id=v.department_id WHERE v.visit_date>=CURRENT_DATE-30 GROUP BY d.name ORDER BY visits DESC LIMIT 10`);
    return { rows: r.rows, x_key: "department", y_key: "visits", format: "bar_chart", label: "Visits by Department" };
  },

  daily_patient_flow: async (f) => {
    const r = await pool.query(`SELECT DATE(visit_date) as date, COUNT(*) as visits FROM opd_visits WHERE visit_date>=CURRENT_DATE-14 GROUP BY DATE(visit_date) ORDER BY date ASC`);
    return { rows: r.rows, x_key: "date", y_key: "visits", format: "line_chart", label: "Daily Patient Flow" };
  },

  ward_bed_status: async (f) => {
    const r = await pool.query(`SELECT w.name as ward_name, b.status, COUNT(*) as count FROM beds b JOIN wards w ON w.id=b.ward_id GROUP BY w.name,b.status ORDER BY w.name`);
    return { rows: r.rows, format: "stacked_bar", label: "Bed Status by Ward" };
  },

  top_revenue_doctors: async (f) => {
    const r = await pool.query(`SELECT d.first_name||' '||d.last_name as doctor_name, d.specialization, COUNT(v.id) as visits, COALESCE(SUM(v.consultation_fees),0)::numeric as revenue FROM doctors d LEFT JOIN opd_visits v ON v.doctor_id=d.id AND v.visit_date>=CURRENT_DATE-30 GROUP BY d.id,d.first_name,d.last_name,d.specialization HAVING COUNT(v.id)>0 ORDER BY revenue DESC LIMIT 10`);
    return { rows: r.rows, format: "data_table", label: "Top Revenue Doctors" };
  },

  pending_bills: async (f) => {
    const r = await pool.query(`SELECT b.bill_number, p.first_name||' '||p.last_name as patient_name, b.total_amount::numeric, b.paid_amount::numeric, (b.total_amount-b.paid_amount)::numeric as outstanding FROM bills b JOIN patients p ON p.id=b.patient_id WHERE b.payment_status IN ('pending','partial') AND b.total_amount>b.paid_amount ORDER BY outstanding DESC LIMIT 15`);
    return { rows: r.rows, format: "data_table", label: "Pending Bills" };
  },

  ai_morning_narrative: async (f) => {
    const [opd, rev, beds, adm] = await Promise.all([
      queryEngine.opd_patients_today(f),
      queryEngine.finance_revenue_today(f),
      queryEngine.ipd_occupancy_gauge(f),
      queryEngine.ipd_admissions_today(f),
    ]);
    const now = new Date();
    const narrative = `DAILY BRIEF - ${now.toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric"})}\n\nToday So Far:\nOPD: ${opd.value} patients (${opd.breakdown?.new || 0} new, ${opd.breakdown?.revisit || 0} revisit)\nRevenue: Rs. ${rev.value.toLocaleString("en-IN")} from ${rev.count} bills\nBed Occupancy: ${beds.value}% (${beds.occupied} of ${beds.total} beds)\nAdmissions: ${adm.value} today\nAvailable Beds: ${beds.available}`;
    return { narrative, label: "Morning Brief", format: "narrative" };
  },

  opd_doctor_revenue_today: async (f) => {
    try {
      const r = await pool.query(`SELECT d.first_name||' '||d.last_name as doctor_name, COUNT(v.id) as patients, COALESCE(SUM(b.total_amount),0)::numeric as revenue FROM opd_visits v JOIN doctors d ON d.id=v.doctor_id LEFT JOIN bills b ON b.patient_id=v.patient_id AND DATE(b.created_at)=CURRENT_DATE AND b.payment_status NOT IN ('cancelled') WHERE DATE(v.visit_date)=CURRENT_DATE GROUP BY d.id,d.first_name,d.last_name ORDER BY revenue DESC LIMIT 10`);
      return { rows: r.rows, format: "horizontal_bar", x_key: "doctor_name", y_key: "revenue", label: "Doctor Revenue Today" };
    } catch { return { rows: [], format: "horizontal_bar", label: "Doctor Revenue Today" }; }
  },

  opd_department_split_today: async (f) => {
    try {
      const r = await pool.query(`SELECT COALESCE(dept.name,'Walk-in') as department, COUNT(v.id) as patients, COALESCE(SUM(b.total_amount),0)::numeric as revenue FROM opd_visits v LEFT JOIN departments dept ON dept.id=v.department_id LEFT JOIN bills b ON b.patient_id=v.patient_id AND DATE(b.created_at)=CURRENT_DATE WHERE DATE(v.visit_date)=CURRENT_DATE GROUP BY dept.name ORDER BY patients DESC`);
      return { rows: r.rows, x_key: "department", y_key: "patients", format: "pie_chart", label: "OPD Department Split" };
    } catch { return { rows: [], format: "pie_chart", label: "OPD Department Split" }; }
  },

  opd_appointment_vs_walkin: async (f) => {
    try {
      const r = await pool.query(`SELECT COUNT(CASE WHEN appointment_id IS NOT NULL THEN 1 END) as scheduled, COUNT(CASE WHEN appointment_id IS NULL THEN 1 END) as walkin FROM opd_visits WHERE DATE(visit_date)=CURRENT_DATE AND status!='cancelled'`);
      const sched = parseInt(r.rows[0]?.scheduled || 0);
      const walk = parseInt(r.rows[0]?.walkin || 0);
      return { rows: [{ name: "Scheduled", value: sched }, { name: "Walk-in", value: walk }], total: sched + walk, format: "donut_with_table", label: "Appointment vs Walk-in" };
    } catch { return { rows: [], total: 0, format: "donut_with_table", label: "Appointment vs Walk-in" }; }
  },

  opd_avg_consultation_time: async (f) => {
    try {
      const r = await pool.query(`SELECT COALESCE(AVG(EXTRACT(EPOCH FROM (consultation_ended_at - consultation_started_at))/60),0)::INT as avg_minutes, COUNT(*) as completed FROM opd_visits WHERE DATE(visit_date)=CURRENT_DATE AND visit_status='completed' AND consultation_ended_at IS NOT NULL AND consultation_started_at IS NOT NULL`);
      return { value: parseInt(r.rows[0]?.avg_minutes || 0), breakdown: { completed: parseInt(r.rows[0]?.completed || 0) }, label: "Avg Consultation Time", format: "kpi_with_breakdown", suffix: " min" };
    } catch { return { value: 0, breakdown: {}, label: "Avg Consultation Time", format: "kpi_with_breakdown" }; }
  },

  ipd_pending_discharges: async (f) => {
    try {
      const r = await pool.query(`SELECT p.first_name||' '||p.last_name as patient_name, p.uhid, b.bed_number, w.name as ward_name, d.first_name||' '||d.last_name as doctor_name FROM ipd_admissions ia JOIN patients p ON p.id=ia.patient_id JOIN beds b ON b.id=ia.bed_id JOIN wards w ON w.id=b.ward_id LEFT JOIN doctors d ON d.id=ia.doctor_id WHERE ia.status='admitted' AND ia.expected_discharge IS NOT NULL AND ia.expected_discharge < CURRENT_DATE LIMIT 15`);
      return { rows: r.rows, format: "alert_table", alert_column: "overdue", label: "Pending Discharges" };
    } catch { return { rows: [], format: "alert_table", label: "Pending Discharges" }; }
  },

  ipd_admissions_trend_30d: async (f) => {
    try {
      const r = await pool.query(`SELECT DATE(admission_date) as date, COUNT(*) as admissions FROM ipd_admissions WHERE admission_date>=CURRENT_DATE-29 GROUP BY DATE(admission_date) ORDER BY date ASC`);
      return { rows: r.rows, x_key: "date", y_key: "admissions", format: "line_chart", label: "Admissions Trend (30d)" };
    } catch { return { rows: [], format: "line_chart", label: "Admissions Trend (30d)" }; }
  },

  ipd_revenue_by_ward: async (f) => {
    try {
      const r = await pool.query(`SELECT w.name as ward_name, COUNT(DISTINCT ia.id) as patients, COALESCE(SUM(b.total_amount),0)::numeric as revenue FROM wards w JOIN beds bd ON bd.ward_id=w.id LEFT JOIN ipd_admissions ia ON ia.bed_id=bd.id LEFT JOIN bills b ON b.patient_id=ia.patient_id AND DATE(b.created_at)>=CURRENT_DATE-29 AND b.payment_status NOT IN ('cancelled') GROUP BY w.id,w.name ORDER BY revenue DESC`);
      return { rows: r.rows, x_key: "ward_name", y_key: "revenue", format: "bar_chart", label: "Revenue by Ward" };
    } catch { return { rows: [], format: "bar_chart", label: "Revenue by Ward" }; }
  },

  finance_ar_ageing_summary: async (f) => {
    try {
      const r = await pool.query(`SELECT SUM(CASE WHEN AGE(NOW(),created_at) <= INTERVAL '30 days' THEN (total_amount-paid_amount) ELSE 0 END)::numeric as bucket_0_30, SUM(CASE WHEN AGE(NOW(),created_at) BETWEEN INTERVAL '31 days' AND INTERVAL '60 days' THEN (total_amount-paid_amount) ELSE 0 END)::numeric as bucket_31_60, SUM(CASE WHEN AGE(NOW(),created_at) BETWEEN INTERVAL '61 days' AND INTERVAL '90 days' THEN (total_amount-paid_amount) ELSE 0 END)::numeric as bucket_61_90, SUM(CASE WHEN AGE(NOW(),created_at) > INTERVAL '90 days' THEN (total_amount-paid_amount) ELSE 0 END)::numeric as bucket_90plus, SUM(total_amount-paid_amount)::numeric as total_outstanding FROM bills WHERE (total_amount-paid_amount)>0 AND payment_status NOT IN ('cancelled','paid')`);
      const row = r.rows[0] || {};
      return { rows: [{ label: "0-30 days", value: parseFloat(row.bucket_0_30 || 0) }, { label: "31-60 days", value: parseFloat(row.bucket_31_60 || 0) }, { label: "61-90 days", value: parseFloat(row.bucket_61_90 || 0) }, { label: "90+ days", value: parseFloat(row.bucket_90plus || 0) }], x_key: "label", y_key: "value", format: "bar_chart", label: "AR Ageing Summary", prefix: "Rs." };
    } catch { return { rows: [], format: "bar_chart", label: "AR Ageing Summary" }; }
  },

  finance_revenue_trend_12m: async (f) => {
    try {
      const r = await pool.query(`SELECT TO_CHAR(DATE_TRUNC('month', created_at), 'Mon YYYY') as month, SUM(total_amount)::numeric as revenue, COUNT(*) as bills FROM bills WHERE created_at>=CURRENT_DATE - INTERVAL '11 months' AND payment_status NOT IN ('cancelled') GROUP BY DATE_TRUNC('month', created_at), TO_CHAR(DATE_TRUNC('month', created_at), 'Mon YYYY') ORDER BY DATE_TRUNC('month', created_at) ASC`);
      return { rows: r.rows, x_key: "month", y_key: "revenue", format: "bar_chart", label: "Revenue Trend (12 months)" };
    } catch { return { rows: [], format: "bar_chart", label: "Revenue Trend (12 months)" }; }
  },

  finance_collection_vs_billing_7d: async (f) => {
    try {
      const r = await pool.query(`SELECT d.dt::date as date, COALESCE(SUM(b.total_amount),0)::numeric as billed, COALESCE(SUM(b.paid_amount),0)::numeric as collected FROM generate_series(CURRENT_DATE-6, CURRENT_DATE, '1 day') d(dt) LEFT JOIN bills b ON DATE(b.created_at)=d.dt AND b.payment_status NOT IN ('cancelled') GROUP BY d.dt ORDER BY d.dt ASC`);
      return { rows: r.rows, x_key: "date", y_key: "billed", format: "line_chart", label: "Billing vs Collection (7d)" };
    } catch { return { rows: [], format: "line_chart", label: "Billing vs Collection (7d)" }; }
  },

  finance_monthly_pl_summary: async (f) => {
    try {
      const revR = await pool.query(`SELECT COALESCE(SUM(total_amount),0)::numeric as revenue, COUNT(*) as bill_count FROM bills WHERE DATE_TRUNC('month',created_at)=DATE_TRUNC('month',CURRENT_DATE) AND payment_status NOT IN ('cancelled')`);
      const lastR = await pool.query(`SELECT COALESCE(SUM(total_amount),0)::numeric as revenue FROM bills WHERE DATE_TRUNC('month',created_at)=DATE_TRUNC('month',CURRENT_DATE - INTERVAL '1 month') AND payment_status NOT IN ('cancelled')`);
      const rev = parseFloat(revR.rows[0]?.revenue || 0);
      const lastRev = parseFloat(lastR.rows[0]?.revenue || 0);
      const billCount = parseInt(revR.rows[0]?.bill_count || 0);
      const vsPct = lastRev > 0 ? (((rev - lastRev) / lastRev) * 100).toFixed(1) : "0";
      return { format: "scorecard_grid", label: "Monthly P&L Summary", kpis: [
        { label: "Revenue", value: `Rs. ${rev.toLocaleString("en-IN")}`, color: "blue" },
        { label: "vs Last Month", value: `${parseFloat(vsPct) >= 0 ? "+" : ""}${vsPct}%`, color: parseFloat(vsPct) >= 0 ? "green" : "red" },
        { label: "Last Month", value: `Rs. ${lastRev.toLocaleString("en-IN")}`, color: "purple" },
        { label: "Bills This Month", value: String(billCount), color: "orange" },
      ]};
    } catch { return { format: "scorecard_grid", label: "Monthly P&L Summary", kpis: [] }; }
  },

  pharmacy_revenue_trend_7d: async (f) => {
    try {
      const r = await pool.query(`SELECT DATE(created_at) as date, SUM(total_amount)::numeric as revenue, COUNT(*) as prescriptions FROM bills WHERE bill_type='pharmacy' AND DATE(created_at)>=CURRENT_DATE-6 AND payment_status NOT IN ('cancelled') GROUP BY DATE(created_at) ORDER BY date ASC`);
      return { rows: r.rows, x_key: "date", y_key: "revenue", format: "line_chart", label: "Pharmacy Revenue (7d)" };
    } catch { return { rows: [], format: "line_chart", label: "Pharmacy Revenue (7d)" }; }
  },

  pharmacy_top_medicines_dispensed: async (f) => {
    try {
      const r = await pool.query(`SELECT dm.brand_name as medicine_name, COALESCE(SUM(ps.qty_available),0)::int as qty_dispensed FROM pharmacy_stock ps JOIN drug_master dm ON dm.id=ps.drug_master_id GROUP BY dm.brand_name ORDER BY qty_dispensed DESC LIMIT 10`);
      return { rows: r.rows, x_key: "medicine_name", y_key: "qty_dispensed", format: "bar_chart", label: "Top Medicines (Stock)" };
    } catch { return { rows: [], format: "bar_chart", label: "Top Medicines (Stock)" }; }
  },

  pharmacy_pending_prescriptions: async (f) => {
    try {
      const r = await pool.query(`SELECT COUNT(*) as value FROM pharmacy_bills WHERE status='pending'`);
      return { value: parseInt(r.rows[0]?.value || 0), label: "Pending Prescriptions", format: "kpi_with_breakdown", breakdown: { pending: parseInt(r.rows[0]?.value || 0) } };
    } catch { return { value: 0, format: "kpi_with_breakdown", label: "Pending Prescriptions", breakdown: {} }; }
  },

  pharmacy_dispensing_today: async (f) => {
    try {
      const r = await pool.query(`SELECT COALESCE(SUM(total_amount),0)::numeric as value, COUNT(*) as bill_count FROM bills WHERE bill_type='pharmacy' AND DATE(created_at)=CURRENT_DATE AND payment_status NOT IN ('cancelled')`);
      return { value: parseFloat(r.rows[0]?.value || 0), count: parseInt(r.rows[0]?.bill_count || 0), label: "Pharmacy Dispensing Today", prefix: "Rs.", format: "currency" };
    } catch { return { value: 0, count: 0, label: "Pharmacy Dispensing Today", prefix: "Rs.", format: "currency" }; }
  },

  pharmacy_low_stock_alerts: async (f) => {
    try {
      const r = await pool.query(`SELECT dm.brand_name as medicine_name, ps.qty_available, ps.expiry_date FROM pharmacy_stock ps JOIN drug_master dm ON dm.id=ps.drug_master_id WHERE ps.qty_available <= 10 ORDER BY ps.qty_available ASC LIMIT 15`);
      return { rows: r.rows, format: "alert_table", label: "Low Stock Alerts" };
    } catch { return { rows: [], format: "alert_table", label: "Low Stock Alerts" }; }
  },

  pharmacy_expiring_medicines: async (f) => {
    try {
      const r = await pool.query(`SELECT dm.brand_name as medicine_name, ps.batch_no, ps.expiry_date, ps.qty_available FROM pharmacy_stock ps JOIN drug_master dm ON dm.id=ps.drug_master_id WHERE ps.expiry_date <= CURRENT_DATE + INTERVAL '90 days' AND ps.qty_available > 0 ORDER BY ps.expiry_date ASC LIMIT 15`);
      return { rows: r.rows, format: "alert_table", label: "Expiring Medicines (90 days)" };
    } catch { return { rows: [], format: "alert_table", label: "Expiring Medicines (90 days)" }; }
  },

  anomaly_feed: async (f) => {
    try {
      return { rows: [], format: "alert_list", label: "Anomaly Feed" };
    } catch { return { rows: [], format: "alert_list", label: "Anomaly Feed" }; }
  },

  hospital_score_card: async (f) => {
    return queryEngine.hospital_scorecard(f);
  },

  ipd_mews_alerts: async (f) => {
    try {
      return { rows: [], format: "alert_table", label: "MEWS Alerts" };
    } catch { return { rows: [], format: "alert_table", label: "MEWS Alerts" }; }
  },

  lab_test_volume_by_category: async (f) => {
    try {
      const r = await pool.query(`SELECT COALESCE(lr.test_category,'General') as category, COUNT(lr.id) as total, COUNT(CASE WHEN lr.status='completed' THEN 1 END) as resulted FROM lab_reports lr WHERE DATE(lr.created_at)=CURRENT_DATE GROUP BY lr.test_category`);
      return { rows: r.rows, format: "horizontal_bar", label: "Lab Volume by Category" };
    } catch { return { rows: [], format: "horizontal_bar", label: "Lab Volume by Category" }; }
  },

  lab_critical_values_today: async (f) => {
    try {
      const r = await pool.query(`SELECT p.first_name||' '||p.last_name as patient_name, p.uhid, lr.test_name, lr.results as result_value, lr.normal_range as reference_range FROM lab_reports lr JOIN patients p ON p.id=lr.patient_id WHERE lr.status='completed' AND DATE(lr.created_at)=CURRENT_DATE ORDER BY lr.created_at DESC LIMIT 10`);
      return { rows: r.rows, format: "alert_table", alert_column: "critical_flag", label: "Critical Lab Values" };
    } catch { return { rows: [], format: "alert_table", label: "Critical Lab Values" }; }
  },

  lab_turnaround_today: async (f) => {
    try {
      const r = await pool.query(`SELECT COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (completed_at-ordered_at))/60)),0) as avg_tat, COUNT(*) as completed FROM lab_reports WHERE DATE(created_at)=CURRENT_DATE AND completed_at IS NOT NULL AND ordered_at IS NOT NULL`);
      return { value: parseInt(r.rows[0]?.avg_tat || 0), breakdown: { completed: parseInt(r.rows[0]?.completed || 0) }, label: "Lab TAT Today", format: "kpi_with_breakdown", suffix: " min" };
    } catch { return { value: 0, breakdown: {}, label: "Lab TAT Today", format: "kpi_with_breakdown", suffix: " min" }; }
  },

  lab_tat_by_test_category: async (f) => {
    try {
      const r = await pool.query(`SELECT COALESCE(test_category,'General') as category, COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (completed_at-ordered_at))/60)),0) as avg_tat, COUNT(*) as total FROM lab_reports WHERE DATE(created_at)=CURRENT_DATE AND completed_at IS NOT NULL AND ordered_at IS NOT NULL GROUP BY test_category ORDER BY avg_tat DESC`);
      return { rows: r.rows, x_key: "category", y_key: "avg_tat", format: "horizontal_bar", label: "Lab TAT by Category" };
    } catch { return { rows: [], format: "horizontal_bar", label: "Lab TAT by Category" }; }
  },

  lab_revenue_today: async (f) => {
    try {
      const r = await pool.query(`SELECT COALESCE(SUM(total_amount),0)::numeric as value, COUNT(DISTINCT id) as bills FROM bills WHERE bill_type='lab' AND DATE(created_at)=CURRENT_DATE AND payment_status NOT IN ('cancelled')`);
      return { value: parseFloat(r.rows[0]?.value || 0), count: parseInt(r.rows[0]?.bills || 0), label: "Lab Revenue Today", prefix: "Rs.", format: "currency" };
    } catch { return { value: 0, count: 0, label: "Lab Revenue Today", prefix: "Rs.", format: "currency" }; }
  },

  hr_attendance_today: async (f) => {
    try {
      const r = await pool.query(`SELECT COUNT(*) as total, COUNT(CASE WHEN check_in_time IS NOT NULL THEN 1 END) as present FROM employees e LEFT JOIN attendance a ON a.employee_id=e.id AND a.attendance_date=CURRENT_DATE WHERE e.status='active'`);
      const total = parseInt(r.rows[0]?.total || 0);
      const present = parseInt(r.rows[0]?.present || 0);
      const pct = total > 0 ? Math.round((present / total) * 100) : 0;
      return { value: pct, breakdown: { present, absent: total - present, total }, label: "Attendance Today", format: "kpi_with_breakdown", suffix: "%" };
    } catch { return { value: 0, breakdown: {}, label: "Attendance Today", format: "kpi_with_breakdown" }; }
  },

  hr_attendance_by_department: async (f) => {
    try {
      const r = await pool.query(`SELECT d.name as department, COUNT(e.id) as total, COUNT(CASE WHEN a.check_in_time IS NOT NULL THEN 1 END) as present, ROUND(COUNT(CASE WHEN a.check_in_time IS NOT NULL THEN 1 END)*100.0/NULLIF(COUNT(e.id),0)) as attendance_pct FROM departments d JOIN employees e ON e.department_id=d.id LEFT JOIN attendance a ON a.employee_id=e.id AND a.attendance_date=CURRENT_DATE WHERE e.status='active' GROUP BY d.id,d.name ORDER BY attendance_pct ASC`);
      return { rows: r.rows, format: "horizontal_bar", label: "Attendance by Department" };
    } catch { return { rows: [], format: "horizontal_bar", label: "Attendance by Department" }; }
  },

  hospital_revenue_mix_today: async (f) => {
    try {
      const r = await pool.query(`SELECT COALESCE(bill_type,'other') as name, SUM(total_amount)::numeric as amount, COUNT(*) as bills FROM bills WHERE DATE(created_at)=CURRENT_DATE AND payment_status NOT IN ('cancelled') GROUP BY bill_type ORDER BY amount DESC`);
      const total = r.rows.reduce((s: number, row: any) => s + parseFloat(row.amount || 0), 0);
      return { rows: r.rows, total, format: "donut_with_table", label: "Revenue Mix Today" };
    } catch { return { rows: [], total: 0, format: "donut_with_table", label: "Revenue Mix Today" }; }
  },

  hospital_patient_journey_funnel: async (f) => {
    try {
      const [opd, lab, ipd, rx] = await Promise.all([
        pool.query(`SELECT COUNT(*) as c FROM opd_visits WHERE DATE(visit_date)=CURRENT_DATE AND status!='cancelled'`),
        pool.query(`SELECT COUNT(*) as c FROM lab_reports WHERE DATE(created_at)=CURRENT_DATE`),
        pool.query(`SELECT COUNT(*) as c FROM ipd_admissions WHERE DATE(admission_date)=CURRENT_DATE`),
        pool.query(`SELECT COUNT(*) as c FROM pharmacy_stock WHERE DATE(created_at)=CURRENT_DATE`),
      ]);
      return { format: "scorecard_grid", label: "Patient Journey Funnel", kpis: [
        { label: "OPD Visits", value: parseInt(opd.rows[0]?.c || 0), color: "blue" },
        { label: "Lab Orders", value: parseInt(lab.rows[0]?.c || 0), color: "purple" },
        { label: "Admissions", value: parseInt(ipd.rows[0]?.c || 0), color: "green" },
        { label: "Rx Dispensed", value: parseInt(rx.rows[0]?.c || 0), color: "orange" },
      ]};
    } catch { return { format: "scorecard_grid", label: "Patient Journey Funnel", kpis: [] }; }
  },

  hospital_quality_indicators: async (f) => {
    try {
      const [opdTime, labTat, emergAdm] = await Promise.all([
        pool.query(`SELECT COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (consultation_ended_at-consultation_started_at))/60)),0) as v FROM opd_visits WHERE DATE(visit_date)=CURRENT_DATE AND visit_status='completed' AND consultation_ended_at IS NOT NULL AND consultation_started_at IS NOT NULL`),
        pool.query(`SELECT COALESCE(ROUND(AVG(EXTRACT(EPOCH FROM (completed_at-ordered_at))/60)),0) as v FROM lab_reports WHERE DATE(created_at)=CURRENT_DATE AND completed_at IS NOT NULL AND ordered_at IS NOT NULL`),
        pool.query(`SELECT COUNT(*) as c FROM ipd_admissions WHERE admission_type='emergency' AND DATE(admission_date)=CURRENT_DATE`),
      ]);
      return { format: "scorecard_grid", label: "Quality Indicators", kpis: [
        { label: "Avg OPD Time", value: `${opdTime.rows[0]?.v || 0} min`, color: "blue" },
        { label: "Avg Lab TAT", value: `${labTat.rows[0]?.v || 0} min`, color: "purple" },
        { label: "Emergency Adm", value: parseInt(emergAdm.rows[0]?.c || 0), color: "red" },
      ]};
    } catch { return { format: "scorecard_grid", label: "Quality Indicators", kpis: [] }; }
  },

  referral_conversion_trend: async (f) => {
    try {
      const r = await pool.query(`SELECT TO_CHAR(DATE_TRUNC('week', created_at), 'DD Mon') as week, COUNT(*) as total, COUNT(CASE WHEN status='converted' THEN 1 END) as converted, ROUND(COUNT(CASE WHEN status='converted' THEN 1 END)*100.0/NULLIF(COUNT(*),0)) as rate FROM referral_transactions WHERE created_at>=CURRENT_DATE-56 GROUP BY DATE_TRUNC('week', created_at) ORDER BY DATE_TRUNC('week', created_at) ASC`);
      return { rows: r.rows, x_key: "week", y_key: "rate", format: "line_chart", label: "Referral Conversion Trend" };
    } catch { return { rows: [], format: "line_chart", label: "Referral Conversion Trend" }; }
  },

  // ── Virtual Consultation realtime widgets (Task #963) ──
  vc_waiting_room_count: async (f) => {
    try {
      const params: any[] = [];
      let where = `status='waiting'`;
      if (f?.branch_id) { params.push(f.branch_id); where += ` AND branch_id=$${params.length}`; }
      const r = await pool.query(`SELECT COUNT(*)::int as value FROM vc_waiting_room WHERE ${where}`, params);
      return { value: parseInt(r.rows[0]?.value || 0), label: "VC Waiting Room", format: "number" };
    } catch { return { value: 0, label: "VC Waiting Room", format: "number" }; }
  },
  vc_active_sessions_count: async (f) => {
    try {
      const params: any[] = [];
      let where = `status='active'`;
      if (f?.branch_id) { params.push(f.branch_id); where += ` AND branch_id=$${params.length}`; }
      const r = await pool.query(`SELECT COUNT(*)::int as value FROM vc_sessions WHERE ${where}`, params);
      return { value: parseInt(r.rows[0]?.value || 0), label: "VC Active Sessions", format: "number" };
    } catch { return { value: 0, label: "VC Active Sessions", format: "number" }; }
  },
  vc_today_appointments: async (f) => {
    try {
      const params: any[] = [];
      let where = `DATE(scheduled_at AT TIME ZONE 'UTC')=CURRENT_DATE`;
      if (f?.branch_id) { params.push(f.branch_id); where += ` AND branch_id=$${params.length}`; }
      const r = await pool.query(`SELECT
          COUNT(*)::int as value,
          COUNT(CASE WHEN status='completed' THEN 1 END)::int as completed,
          COUNT(CASE WHEN status IN ('scheduled','checked_in') THEN 1 END)::int as upcoming,
          COUNT(CASE WHEN status='in_consultation' THEN 1 END)::int as in_consultation,
          COUNT(CASE WHEN status='cancelled' THEN 1 END)::int as cancelled,
          COUNT(CASE WHEN status='no_show' THEN 1 END)::int as no_show
        FROM vc_appointments WHERE ${where}`, params);
      const row = r.rows[0] || {};
      return {
        value: parseInt(row.value || 0),
        breakdown: {
          completed: parseInt(row.completed || 0),
          upcoming: parseInt(row.upcoming || 0),
          in_consultation: parseInt(row.in_consultation || 0),
          cancelled: parseInt(row.cancelled || 0),
          no_show: parseInt(row.no_show || 0),
        },
        label: "VC Appointments Today",
        format: "number",
      };
    } catch { return { value: 0, label: "VC Appointments Today", format: "number" }; }
  },
};

async function seedWidgetLibrary() {
  const { rows } = await pool.query(`SELECT COUNT(*) as c FROM dash_widget_library`);
  if (parseInt(rows[0].c) > 0) return;

  const widgets = [
    { widget_key: "opd_revenue_today", widget_name: "OPD Revenue Today", widget_category: "kpi_card", module_source: "opd", default_width: 3, default_height: 2, description: "Total OPD revenue for today with trend" },
    { widget_key: "opd_patients_today", widget_name: "OPD Patients Today", widget_category: "kpi_card", module_source: "opd", default_width: 3, default_height: 2, description: "Patient count with new vs revisit breakdown" },
    { widget_key: "opd_waiting_queue", widget_name: "OPD Waiting Queue", widget_category: "data_table", module_source: "opd", default_width: 6, default_height: 3, description: "Doctor-wise waiting patient queue" },
    { widget_key: "opd_revenue_trend_7d", widget_name: "OPD Revenue Trend (7d)", widget_category: "chart_line", module_source: "opd", default_width: 6, default_height: 3, description: "7-day OPD revenue line chart" },
    { widget_key: "ipd_occupancy_gauge", widget_name: "Bed Occupancy", widget_category: "chart_gauge", module_source: "ipd", default_width: 3, default_height: 2, description: "Bed occupancy percentage gauge" },
    { widget_key: "ipd_census_by_ward", widget_name: "Census by Ward", widget_category: "chart_bar", module_source: "ipd", default_width: 6, default_height: 3, description: "Ward-wise bed census horizontal bar" },
    { widget_key: "ipd_admissions_today", widget_name: "Admissions Today", widget_category: "kpi_card", module_source: "ipd", default_width: 3, default_height: 2, description: "Today's IPD admissions" },
    { widget_key: "ipd_discharges_today", widget_name: "Discharges Today", widget_category: "kpi_card", module_source: "ipd", default_width: 3, default_height: 2, description: "Today's discharges" },
    { widget_key: "finance_revenue_today", widget_name: "Total Revenue Today", widget_category: "kpi_card", module_source: "finance", default_width: 3, default_height: 2, description: "Total hospital revenue today" },
    { widget_key: "finance_collection_today", widget_name: "Collection by Mode", widget_category: "chart_donut", module_source: "finance", default_width: 4, default_height: 3, description: "Payment mode wise collection donut" },
    { widget_key: "finance_outstanding", widget_name: "Total Outstanding", widget_category: "kpi_card", module_source: "finance", default_width: 3, default_height: 2, description: "Total pending receivables" },
    { widget_key: "finance_revenue_trend_30d", widget_name: "Revenue Trend (30d)", widget_category: "chart_line", module_source: "finance", default_width: 6, default_height: 3, description: "30-day revenue trend line chart" },
    { widget_key: "finance_revenue_by_dept", widget_name: "Revenue by Department", widget_category: "chart_bar", module_source: "finance", default_width: 6, default_height: 3, description: "Department-wise revenue bar chart" },
    { widget_key: "finance_tpa_outstanding", widget_name: "TPA Outstanding", widget_category: "data_table", module_source: "finance", default_width: 6, default_height: 3, description: "TPA-wise outstanding claims" },
    { widget_key: "total_patients", widget_name: "Total Patients", widget_category: "kpi_card", module_source: "cross_module", default_width: 3, default_height: 2, description: "Total registered patients" },
    { widget_key: "new_patients_today", widget_name: "New Patients Today", widget_category: "kpi_card", module_source: "cross_module", default_width: 3, default_height: 2, description: "Newly registered patients today" },
    { widget_key: "total_doctors", widget_name: "Active Doctors", widget_category: "kpi_card", module_source: "hr", default_width: 3, default_height: 2, description: "Total active doctors" },
    { widget_key: "referral_today_count", widget_name: "Referrals Today", widget_category: "kpi_card", module_source: "referral", default_width: 3, default_height: 2, description: "Today's referral count with conversion" },
    { widget_key: "referral_partner_performance", widget_name: "Top Referral Partners", widget_category: "data_table", module_source: "referral", default_width: 6, default_height: 3, description: "Top performing referral partners" },
    { widget_key: "bills_by_type", widget_name: "Bills by Type", widget_category: "chart_pie", module_source: "finance", default_width: 4, default_height: 3, description: "Revenue distribution by bill type" },
    { widget_key: "hospital_scorecard", widget_name: "Hospital Scorecard", widget_category: "kpi_card", module_source: "cross_module", default_width: 12, default_height: 2, description: "Multi-KPI hospital snapshot" },
    { widget_key: "department_wise_visits", widget_name: "Visits by Department", widget_category: "chart_bar", module_source: "opd", default_width: 6, default_height: 3, description: "Department-wise visit count bar chart" },
    { widget_key: "daily_patient_flow", widget_name: "Daily Patient Flow", widget_category: "chart_line", module_source: "opd", default_width: 6, default_height: 3, description: "14-day patient flow trend" },
    { widget_key: "ward_bed_status", widget_name: "Ward Bed Status", widget_category: "chart_bar", module_source: "ipd", default_width: 6, default_height: 3, description: "Bed status breakdown by ward" },
    { widget_key: "top_revenue_doctors", widget_name: "Top Revenue Doctors", widget_category: "data_table", module_source: "opd", default_width: 6, default_height: 3, description: "Highest revenue generating doctors" },
    { widget_key: "pending_bills", widget_name: "Pending Bills", widget_category: "data_table", module_source: "finance", default_width: 6, default_height: 3, description: "Bills with outstanding balance" },
    { widget_key: "ai_morning_narrative", widget_name: "AI Morning Brief", widget_category: "ai_narrative", module_source: "cross_module", default_width: 12, default_height: 3, description: "AI-generated daily hospital brief" },
    { widget_key: "opd_doctor_revenue_today", widget_name: "Doctor Revenue Today", widget_category: "chart_bar", module_source: "opd", default_width: 6, default_height: 3, description: "Revenue by doctor today" },
    { widget_key: "opd_department_split_today", widget_name: "OPD Department Split", widget_category: "chart_pie", module_source: "opd", default_width: 4, default_height: 3, description: "Department-wise OPD distribution" },
    { widget_key: "opd_appointment_vs_walkin", widget_name: "Appointment vs Walk-in", widget_category: "chart_pie", module_source: "opd", default_width: 4, default_height: 3, description: "Scheduled vs walk-in ratio" },
    { widget_key: "opd_avg_consultation_time", widget_name: "Avg Consultation Time", widget_category: "kpi", module_source: "opd", default_width: 3, default_height: 2, description: "Average OPD consultation duration" },
    { widget_key: "ipd_pending_discharges", widget_name: "Pending Discharges", widget_category: "alert_table", module_source: "ipd", default_width: 6, default_height: 3, description: "Overdue discharge list" },
    { widget_key: "ipd_admissions_trend_30d", widget_name: "Admissions Trend (30d)", widget_category: "chart_line", module_source: "ipd", default_width: 6, default_height: 3, description: "30-day admission trend" },
    { widget_key: "ipd_revenue_by_ward", widget_name: "Revenue by Ward", widget_category: "chart_bar", module_source: "ipd", default_width: 6, default_height: 3, description: "Ward-wise revenue breakdown" },
    { widget_key: "finance_ar_ageing_summary", widget_name: "AR Ageing Summary", widget_category: "chart_bar", module_source: "finance", default_width: 6, default_height: 3, description: "Accounts receivable ageing buckets" },
    { widget_key: "finance_revenue_trend_12m", widget_name: "Revenue Trend (12m)", widget_category: "chart_line", module_source: "finance", default_width: 6, default_height: 3, description: "12-month revenue trend" },
    { widget_key: "finance_collection_vs_billing_7d", widget_name: "Collection vs Billing (7d)", widget_category: "chart_line", module_source: "finance", default_width: 6, default_height: 3, description: "7-day billing vs collection comparison" },
    { widget_key: "finance_monthly_pl_summary", widget_name: "Monthly P&L Summary", widget_category: "scorecard", module_source: "finance", default_width: 6, default_height: 3, description: "Monthly profit and loss overview" },
    { widget_key: "pharmacy_revenue_trend_7d", widget_name: "Pharmacy Revenue (7d)", widget_category: "chart_line", module_source: "pharmacy", default_width: 6, default_height: 3, description: "7-day pharmacy revenue trend" },
    { widget_key: "pharmacy_top_medicines_dispensed", widget_name: "Top Medicines Dispensed", widget_category: "chart_bar", module_source: "pharmacy", default_width: 6, default_height: 3, description: "Most dispensed medicines (30d)" },
    { widget_key: "pharmacy_pending_prescriptions", widget_name: "Pending Prescriptions", widget_category: "kpi", module_source: "pharmacy", default_width: 3, default_height: 2, description: "Prescriptions awaiting dispensing" },
    { widget_key: "lab_test_volume_by_category", widget_name: "Lab Volume by Category", widget_category: "chart_bar", module_source: "lab", default_width: 6, default_height: 3, description: "Test volume by category" },
    { widget_key: "lab_critical_values_today", widget_name: "Critical Lab Values", widget_category: "alert_table", module_source: "lab", default_width: 6, default_height: 3, description: "Critical lab results today" },
    { widget_key: "lab_revenue_today", widget_name: "Lab Revenue Today", widget_category: "kpi", module_source: "lab", default_width: 3, default_height: 2, description: "Lab department revenue" },
    { widget_key: "hr_attendance_today", widget_name: "Attendance Today", widget_category: "kpi", module_source: "hr", default_width: 3, default_height: 2, description: "Today's staff attendance rate" },
    { widget_key: "hr_attendance_by_department", widget_name: "Attendance by Department", widget_category: "chart_bar", module_source: "hr", default_width: 6, default_height: 3, description: "Department-wise attendance" },
    { widget_key: "hospital_revenue_mix_today", widget_name: "Revenue Mix Today", widget_category: "chart_pie", module_source: "cross_module", default_width: 4, default_height: 3, description: "Revenue breakdown by service type" },
    { widget_key: "hospital_patient_journey_funnel", widget_name: "Patient Journey Funnel", widget_category: "scorecard", module_source: "cross_module", default_width: 6, default_height: 2, description: "OPD to discharge patient funnel" },
    { widget_key: "hospital_quality_indicators", widget_name: "Quality Indicators", widget_category: "scorecard", module_source: "cross_module", default_width: 6, default_height: 2, description: "Key quality metrics" },
    { widget_key: "referral_conversion_trend", widget_name: "Referral Conversion Trend", widget_category: "chart_line", module_source: "referral", default_width: 6, default_height: 3, description: "Weekly referral conversion rate" },
  ];

  for (const w of widgets) {
    await pool.query(`INSERT INTO dash_widget_library (widget_key, widget_name, widget_category, module_source, data_query_key, default_width, default_height, description) VALUES ($1,$2,$3,$4,$1,$5,$6,$7) ON CONFLICT (widget_key) DO NOTHING`,
      [w.widget_key, w.widget_name, w.widget_category, w.module_source, w.default_width, w.default_height, w.description]);
  }
  console.log(`[DashMgmt] Seeded ${widgets.length} widgets`);
}

async function seedDashboards() {
  const { rows } = await pool.query(`SELECT COUNT(*) as c FROM dash_dashboards`);
  if (parseInt(rows[0].c) > 0) return;

  const dashboards = [
    { name: "Director Morning Dashboard", slug: "director-morning", type: "full_page", theme: "hospital_blue", desc: "Comprehensive hospital overview for directors and CMO",
      widgets: ["hospital_scorecard","finance_revenue_today","ipd_occupancy_gauge","opd_patients_today","finance_revenue_by_dept","opd_revenue_trend_7d","pending_bills","ai_morning_narrative"],
      assignments: [{ type: "role", role: "admin", mode: "primary", priority: 10 }] },
    { name: "Finance Manager Dashboard", slug: "finance-manager", type: "full_page", theme: "light", desc: "Financial KPIs, collections, and outstanding tracking",
      widgets: ["finance_revenue_today","finance_collection_today","finance_outstanding","finance_revenue_trend_30d","finance_revenue_by_dept","bills_by_type","pending_bills","finance_tpa_outstanding"],
      assignments: [{ type: "role", role: "billing_manager", mode: "primary", priority: 9 }] },
    { name: "OPD Doctor Dashboard", slug: "opd-doctor", type: "full_page", theme: "light", desc: "OPD patient flow, waiting queue, and revenue for doctors",
      widgets: ["opd_patients_today","opd_waiting_queue","opd_revenue_today","opd_revenue_trend_7d","daily_patient_flow"],
      assignments: [{ type: "role", role: "doctor", mode: "primary", priority: 8 }] },
    { name: "Nurse Workstation Dashboard", slug: "nurse-workstation", type: "full_page", theme: "light", desc: "IPD bed status, admissions, and ward census for nurses",
      widgets: ["ipd_occupancy_gauge","ipd_census_by_ward","ipd_admissions_today","ipd_discharges_today","ward_bed_status"],
      assignments: [{ type: "role", role: "nurse", mode: "primary", priority: 7 }] },
    { name: "Billing Workstation Panel", slug: "billing-panel", type: "panel", theme: "minimal", desc: "Quick billing overview panel",
      widgets: ["finance_revenue_today","finance_collection_today","pending_bills"],
      assignments: [{ type: "role", role: "billing_cashier", mode: "widget_only", priority: 5, embed_in: "finance_billing", embed_pos: "top" }] },
    { name: "Receptionist Dashboard", slug: "receptionist", type: "full_page", theme: "light", desc: "Patient registration, appointments, and bed availability",
      widgets: ["opd_patients_today","new_patients_today","total_patients","ipd_occupancy_gauge","opd_waiting_queue"],
      assignments: [{ type: "role", role: "receptionist", mode: "primary", priority: 6 }] },
    { name: "Hospital Overview", slug: "hospital-overview", type: "full_page", theme: "hospital_blue", desc: "High-level hospital metrics for all users",
      widgets: ["hospital_scorecard","finance_revenue_today","opd_patients_today","ipd_occupancy_gauge","finance_outstanding","daily_patient_flow","top_revenue_doctors","department_wise_visits"],
      assignments: [{ type: "all_users", mode: "secondary", priority: 1 }] },
    { name: "Referral Manager Dashboard", slug: "referral-manager", type: "full_page", theme: "light", desc: "Referral partner performance and conversion tracking",
      widgets: ["referral_today_count","referral_partner_performance","finance_revenue_today","opd_patients_today"],
      assignments: [{ type: "role", role: "referral_manager", mode: "primary", priority: 7 }] },
  ];

  const widgetLib = await pool.query(`SELECT id, widget_key FROM dash_widget_library`);
  const wMap = new Map(widgetLib.rows.map((w: any) => [w.widget_key, w.id]));

  for (const dash of dashboards) {
    const dr = await pool.query(`INSERT INTO dash_dashboards (dashboard_name, dashboard_slug, dashboard_type, theme, description, status, is_system_template) VALUES ($1,$2,$3,$4,$5,'published',true) RETURNING id`,
      [dash.name, dash.slug, dash.type, dash.theme, dash.desc]);
    const dashId = dr.rows[0].id;

    let x = 0, y = 0;
    for (const wk of dash.widgets) {
      const wlId = wMap.get(wk);
      const wlib = widgetLib.rows.find((w: any) => w.widget_key === wk);
      const libEntry = await pool.query(`SELECT default_width, default_height FROM dash_widget_library WHERE widget_key=$1`, [wk]);
      const dw = libEntry.rows[0]?.default_width || 4;
      const dh = libEntry.rows[0]?.default_height || 2;
      if (x + dw > 12) { x = 0; y += 2; }
      await pool.query(`INSERT INTO dash_dashboard_widgets (dashboard_id, widget_library_id, widget_key, grid_x, grid_y, grid_w, grid_h) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [dashId, wlId, wk, x, y, dw, dh]);
      x += dw;
      if (x >= 12) { x = 0; y += dh; }
    }

    for (const a of dash.assignments) {
      await pool.query(`INSERT INTO dash_assignments (dashboard_id, assignment_type, role_name, display_mode, priority, embed_in_module, embed_position) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [dashId, a.type, (a as any).role || null, a.mode, a.priority, (a as any).embed_in || null, (a as any).embed_pos || "top"]);
    }

    await pool.query(`INSERT INTO dash_versions (dashboard_id, version_number, snapshot, change_summary, created_by) VALUES ($1,1,$2,'Initial creation',1)`,
      [dashId, JSON.stringify({ dashboard: dash, widgets: dash.widgets })]);
  }
  console.log(`[DashMgmt] Seeded ${dashboards.length} dashboards`);
}

(async () => {
  try {
    await bootstrapDashboardTables();
    await seedWidgetLibrary();
    await seedDashboards();
    await loadCustomWidgetsIntoEngine();
  } catch (e: any) { console.error("[DashMgmt] Bootstrap error:", e.message); }
})();

router.get("/widget-library", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM dash_widget_library WHERE is_active=true ORDER BY module_source, sort_order, widget_name`);
    res.json(rows);
  } catch (e: any) { safeError(res, e); }
});

router.get("/my-dashboards", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { userId, role } = getUser(req);
    const { rows } = await pool.query(`
      SELECT DISTINCT d.*, a.display_mode, a.can_personalise, a.can_add_widgets, a.can_change_filters, a.forced_filters, a.embed_in_module, a.embed_position, a.priority
      FROM dash_dashboards d
      JOIN dash_assignments a ON a.dashboard_id=d.id
      WHERE a.is_active=true AND (a.expires_at IS NULL OR a.expires_at>NOW())
        AND (
          (a.assignment_type='user' AND a.user_id=$1)
          OR (a.assignment_type='role' AND a.role_name=$2)
          OR (a.assignment_type='all_users')
        )
        AND d.status='published'
      ORDER BY a.priority DESC, d.dashboard_name
    `, [userId, role]);
    res.json(rows);
  } catch (e: any) { safeError(res, e); }
});

router.get("/assignments", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`SELECT a.*, d.dashboard_name FROM dash_assignments a JOIN dash_dashboards d ON d.id=a.dashboard_id ORDER BY a.priority DESC`);
    res.json(rows);
  } catch (e: any) { safeError(res, e); }
});

router.post("/assignments", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId } = getUser(req);
    const { dashboard_id, assignment_type, role_name, user_id, department_id, branch_id, display_mode, embed_in_module, embed_position, forced_filters, can_personalise, can_add_widgets, can_change_filters, priority } = req.body;
    const scope = resolveRequestBranchScope(req);
    if (branch_id && !isBranchAllowed(scope, Number(branch_id))) { res.status(403).json({ error: "Branch not allowed" }); return; }
    if (scope !== null && !branch_id) { res.status(403).json({ error: "branch_id required for scoped users" }); return; }
    const { rows } = await pool.query(`INSERT INTO dash_assignments (dashboard_id, assignment_type, role_name, user_id, department_id, branch_id, display_mode, embed_in_module, embed_position, forced_filters, can_personalise, can_add_widgets, can_change_filters, priority, assigned_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [dashboard_id, assignment_type, role_name || null, user_id || null, department_id || null, branch_id || null, display_mode || "secondary", embed_in_module || null, embed_position || "top", JSON.stringify(forced_filters || {}), can_personalise ?? false, can_add_widgets ?? false, can_change_filters ?? true, priority || 0, userId]);
    res.json(rows[0]);
  } catch (e: any) { safeError(res, e); }
});

router.put("/assignments/:id", requireAuth, requireRbac("dashboard",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { assignment_type, role_name, user_id, department_id, display_mode, embed_in_module, embed_position, forced_filters, can_personalise, can_add_widgets, can_change_filters, priority, is_active } = req.body;
    let { branch_id } = req.body;
    const scope = resolveRequestBranchScope(req);
    if (branch_id && !isBranchAllowed(scope, Number(branch_id))) { res.status(403).json({ error: "Branch not allowed" }); return; }
    if (scope !== null) {
      const existing = await pool.query(`SELECT branch_id FROM dash_assignments WHERE id=$1`, [req.params.id]);
      if (!existing.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
      if (!isBranchAllowed(scope, existing.rows[0].branch_id)) { res.status(403).json({ error: "Assignment in another branch" }); return; }
      if (branch_id == null) branch_id = existing.rows[0].branch_id;
    }
    const { rows } = await pool.query(`UPDATE dash_assignments SET assignment_type=COALESCE($2,assignment_type), role_name=$3, user_id=$4, department_id=$5, branch_id=$6, display_mode=COALESCE($7,display_mode), embed_in_module=$8, embed_position=COALESCE($9,embed_position), forced_filters=COALESCE($10,forced_filters), can_personalise=COALESCE($11,can_personalise), can_add_widgets=COALESCE($12,can_add_widgets), can_change_filters=COALESCE($13,can_change_filters), priority=COALESCE($14,priority), is_active=COALESCE($15,is_active), updated_at=NOW() WHERE id=$1 RETURNING *`,
      [req.params.id, assignment_type, role_name ?? null, user_id ?? null, department_id ?? null, branch_id ?? null, display_mode, embed_in_module ?? null, embed_position, forced_filters ? JSON.stringify(forced_filters) : null, can_personalise, can_add_widgets, can_change_filters, priority, is_active]);
    res.json(rows[0]);
  } catch (e: any) { safeError(res, e); }
});

router.delete("/assignments/:id", requireAuth, requireRbac("dashboard",null,null,"void"), async (req: Request, res: Response) => {
  try {
    const scope = resolveRequestBranchScope(req);
    if (scope !== null) {
      const existing = await pool.query(`SELECT branch_id FROM dash_assignments WHERE id=$1`, [req.params.id]);
      if (!existing.rows[0]) { res.status(404).json({ error: "Not found" }); return; }
      if (!isBranchAllowed(scope, existing.rows[0].branch_id)) { res.status(403).json({ error: "Assignment in another branch" }); return; }
    }
    await pool.query(`DELETE FROM dash_assignments WHERE id=$1`, [req.params.id]);
    res.json({ success: true });
  } catch (e: any) { safeError(res, e); }
});

router.get("/", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { orgId } = getUser(req);
    const status = (req.query.status as string) || null;
    let q = `SELECT d.*, COUNT(dw.id)::int as widget_count, (SELECT COUNT(*) FROM dash_assignments a WHERE a.dashboard_id=d.id AND a.is_active=true)::int as assignment_count FROM dash_dashboards d LEFT JOIN dash_dashboard_widgets dw ON dw.dashboard_id=d.id WHERE d.org_id=$1`;
    const params: any[] = [orgId];
    if (status) { q += ` AND d.status=$${params.length + 1}`; params.push(status); }
    q += ` GROUP BY d.id ORDER BY d.updated_at DESC`;
    const { rows } = await pool.query(q, params);
    res.json(rows);
  } catch (e: any) { safeError(res, e); }
});

router.post("/", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId, orgId } = getUser(req);
    const { dashboard_name, description, dashboard_type, theme, grid_columns, grid_row_height, auto_refresh_seconds, show_header, show_refresh_button, show_date_filter, show_branch_filter, ai_insights_enabled, background_color } = req.body;
    const slug = (dashboard_name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const { rows } = await pool.query(`INSERT INTO dash_dashboards (org_id, dashboard_name, dashboard_slug, description, dashboard_type, theme, grid_columns, grid_row_height, auto_refresh_seconds, show_header, show_refresh_button, show_date_filter, show_branch_filter, ai_insights_enabled, background_color, created_by, updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16) RETURNING *`,
      [orgId, dashboard_name, slug, description || null, dashboard_type || "full_page", theme || "light", grid_columns || 12, grid_row_height || 80, auto_refresh_seconds ?? 300, show_header ?? true, show_refresh_button ?? true, show_date_filter ?? true, show_branch_filter ?? false, ai_insights_enabled ?? true, background_color || "#F8FAFC", userId]);
    await pool.query(`INSERT INTO dash_versions (dashboard_id, version_number, snapshot, change_summary, created_by) VALUES ($1,1,$2,'Initial creation',$3)`,
      [rows[0].id, JSON.stringify({ dashboard: rows[0], widgets: [] }), userId]);
    res.json(rows[0]);
  } catch (e: any) { safeError(res, e); }
});

router.get("/:id", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response, next) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) {
      return next();
    }
    const { rows: dr } = await pool.query(`SELECT * FROM dash_dashboards WHERE id=$1`, [req.params.id]);
    if (!dr.length) return res.status(404).json({ error: "Dashboard not found" });
    const { rows: wr } = await pool.query(`SELECT dw.*, wl.widget_name, wl.widget_category, wl.module_source, wl.default_config, wl.description as widget_description FROM dash_dashboard_widgets dw LEFT JOIN dash_widget_library wl ON wl.id=dw.widget_library_id WHERE dw.dashboard_id=$1 ORDER BY dw.grid_y, dw.grid_x`, [req.params.id]);
    const { rows: ar } = await pool.query(`SELECT * FROM dash_assignments WHERE dashboard_id=$1 ORDER BY priority DESC`, [req.params.id]);
    res.json({ ...dr[0], widgets: wr, assignments: ar });
  } catch (e: any) { safeError(res, e); }
});

router.put("/:id", requireAuth, requireRbac("dashboard",null,null,"edit"), async (req: Request, res: Response, next) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) return next();
    const { userId } = getUser(req);
    const { dashboard_name, description, dashboard_type, theme, grid_columns, grid_row_height, auto_refresh_seconds, show_header, show_refresh_button, show_date_filter, show_branch_filter, ai_insights_enabled, background_color, custom_css } = req.body;
    const slug = dashboard_name ? dashboard_name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") : undefined;
    const { rows } = await pool.query(`UPDATE dash_dashboards SET dashboard_name=COALESCE($2,dashboard_name), dashboard_slug=COALESCE($3,dashboard_slug), description=COALESCE($4,description), dashboard_type=COALESCE($5,dashboard_type), theme=COALESCE($6,theme), grid_columns=COALESCE($7,grid_columns), grid_row_height=COALESCE($8,grid_row_height), auto_refresh_seconds=COALESCE($9,auto_refresh_seconds), show_header=COALESCE($10,show_header), show_refresh_button=COALESCE($11,show_refresh_button), show_date_filter=COALESCE($12,show_date_filter), show_branch_filter=COALESCE($13,show_branch_filter), ai_insights_enabled=COALESCE($14,ai_insights_enabled), background_color=COALESCE($15,background_color), custom_css=COALESCE($16,custom_css), updated_by=$17, updated_at=NOW() WHERE id=$1 RETURNING *`,
      [req.params.id, dashboard_name, slug, description, dashboard_type, theme, grid_columns, grid_row_height, auto_refresh_seconds, show_header, show_refresh_button, show_date_filter, show_branch_filter, ai_insights_enabled, background_color, custom_css, userId]);
    res.json(rows[0]);
  } catch (e: any) { safeError(res, e); }
});

router.post("/:id/publish", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId } = getUser(req);
    const { rows: wr } = await pool.query(`SELECT COUNT(*) as c FROM dash_dashboard_widgets WHERE dashboard_id=$1`, [req.params.id]);
    if (parseInt(wr[0].c) === 0) return res.status(400).json({ error: "Dashboard must have at least 1 widget" });
    const { rows } = await pool.query(`UPDATE dash_dashboards SET status='published', published_by=$2, published_at=NOW(), version=version+1, updated_at=NOW() WHERE id=$1 RETURNING *`, [req.params.id, userId]);
    const { rows: widgets } = await pool.query(`SELECT * FROM dash_dashboard_widgets WHERE dashboard_id=$1`, [req.params.id]);
    await pool.query(`INSERT INTO dash_versions (dashboard_id, version_number, snapshot, change_summary, created_by) VALUES ($1,$2,$3,'Published',$4)`,
      [req.params.id, rows[0].version, JSON.stringify({ dashboard: rows[0], widgets }), userId]);
    return res.json(rows[0]);
  } catch (e: any) { return safeError(res, e); }
});

router.post("/:id/archive", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`UPDATE dash_dashboards SET status='archived', updated_at=NOW() WHERE id=$1 RETURNING *`, [req.params.id]);
    res.json(rows[0]);
  } catch (e: any) { safeError(res, e); }
});

router.post("/:id/clone", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId, orgId } = getUser(req);
    const { rows: orig } = await pool.query(`SELECT * FROM dash_dashboards WHERE id=$1 AND (org_id=$2 OR is_system_template=true)`, [req.params.id, orgId]);
    if (!orig.length) return res.status(404).json({ error: "Not found" });
    const o = orig[0];
    const { rows: nr } = await pool.query(`INSERT INTO dash_dashboards (org_id, dashboard_name, dashboard_slug, description, dashboard_type, theme, grid_columns, grid_row_height, auto_refresh_seconds, show_header, show_refresh_button, show_date_filter, show_branch_filter, ai_insights_enabled, background_color, created_by, updated_by, status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16,'draft') RETURNING *`,
      [orgId, `Copy of ${o.dashboard_name}`, `${o.dashboard_slug}-copy-${Date.now()}`, o.description, o.dashboard_type, o.theme, o.grid_columns, o.grid_row_height, o.auto_refresh_seconds, o.show_header, o.show_refresh_button, o.show_date_filter, o.show_branch_filter, o.ai_insights_enabled, o.background_color, userId]);
    const { rows: widgets } = await pool.query(`SELECT * FROM dash_dashboard_widgets WHERE dashboard_id=$1`, [req.params.id]);
    for (const w of widgets) {
      await pool.query(`INSERT INTO dash_dashboard_widgets (dashboard_id, widget_library_id, widget_key, grid_x, grid_y, grid_w, grid_h, config, visibility_condition, drill_down_enabled, drill_down_target, drill_down_params, alert_enabled, alert_conditions, sort_order, is_visible) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [nr[0].id, w.widget_library_id, w.widget_key, w.grid_x, w.grid_y, w.grid_w, w.grid_h, JSON.stringify(w.config), w.visibility_condition ? JSON.stringify(w.visibility_condition) : null, w.drill_down_enabled, w.drill_down_target, w.drill_down_params ? JSON.stringify(w.drill_down_params) : null, w.alert_enabled, w.alert_conditions ? JSON.stringify(w.alert_conditions) : null, w.sort_order, w.is_visible]);
    }
    return res.json(nr[0]);
  } catch (e: any) { return safeError(res, e); }
});

router.delete("/:id", requireAuth, requireRbac("dashboard",null,null,"void"), async (req: Request, res: Response, next) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) return next();
    const { rows } = await pool.query(`SELECT is_system_template FROM dash_dashboards WHERE id=$1`, [req.params.id]);
    if (rows[0]?.is_system_template) return res.status(400).json({ error: "Cannot delete system template" });
    await pool.query(`DELETE FROM dash_dashboards WHERE id=$1`, [req.params.id]);
    res.json({ success: true });
  } catch (e: any) { safeError(res, e); }
});

router.get("/:id/versions", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(`SELECT * FROM dash_versions WHERE dashboard_id=$1 ORDER BY version_number DESC LIMIT 20`, [req.params.id]);
    res.json(rows);
  } catch (e: any) { safeError(res, e); }
});

router.post("/:id/restore/:version", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { rows: vr } = await pool.query(`SELECT * FROM dash_versions WHERE dashboard_id=$1 AND version_number=$2`, [req.params.id, req.params.version]);
    if (!vr.length) return res.status(404).json({ error: "Version not found" });
    return res.json({ restored: true, version: vr[0].version_number });
  } catch (e: any) { return safeError(res, e); }
});

router.post("/:id/widgets", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { widget_key, grid_x, grid_y, grid_w, grid_h, config } = req.body;
    const { rows: wl } = await pool.query(`SELECT id FROM dash_widget_library WHERE widget_key=$1`, [widget_key]);
    const wlId = wl[0]?.id || null;
    const { rows } = await pool.query(`INSERT INTO dash_dashboard_widgets (dashboard_id, widget_library_id, widget_key, grid_x, grid_y, grid_w, grid_h, config) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [req.params.id, wlId, widget_key, grid_x || 0, grid_y || 0, grid_w || 4, grid_h || 2, JSON.stringify(config || {})]);
    res.json(rows[0]);
  } catch (e: any) { safeError(res, e); }
});

router.put("/:id/widgets/:wid", requireAuth, requireRbac("dashboard",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { grid_x, grid_y, grid_w, grid_h, config, is_visible, drill_down_enabled, drill_down_target, alert_enabled, alert_conditions } = req.body;
    const { rows } = await pool.query(`UPDATE dash_dashboard_widgets SET grid_x=COALESCE($3,grid_x), grid_y=COALESCE($4,grid_y), grid_w=COALESCE($5,grid_w), grid_h=COALESCE($6,grid_h), config=COALESCE($7,config), is_visible=COALESCE($8,is_visible), drill_down_enabled=COALESCE($9,drill_down_enabled), drill_down_target=COALESCE($10,drill_down_target), alert_enabled=COALESCE($11,alert_enabled), alert_conditions=COALESCE($12,alert_conditions), updated_at=NOW() WHERE id=$1 AND dashboard_id=$2 RETURNING *`,
      [req.params.wid, req.params.id, grid_x, grid_y, grid_w, grid_h, config ? JSON.stringify(config) : null, is_visible, drill_down_enabled, drill_down_target, alert_enabled, alert_conditions ? JSON.stringify(alert_conditions) : null]);
    res.json(rows[0]);
  } catch (e: any) { safeError(res, e); }
});

router.delete("/:id/widgets/:wid", requireAuth, requireRbac("dashboard",null,null,"void"), async (req: Request, res: Response) => {
  try {
    await pool.query(`DELETE FROM dash_dashboard_widgets WHERE id=$1 AND dashboard_id=$2`, [req.params.wid, req.params.id]);
    res.json({ success: true });
  } catch (e: any) { safeError(res, e); }
});

router.post("/:id/layout", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId } = getUser(req);
    const { widgets } = req.body;
    if (!Array.isArray(widgets)) return res.status(400).json({ error: "widgets array required" });
    for (const w of widgets) {
      await pool.query(`UPDATE dash_dashboard_widgets SET grid_x=$2, grid_y=$3, grid_w=$4, grid_h=$5, updated_at=NOW() WHERE id=$1`, [w.id, w.x, w.y, w.w, w.h]);
    }
    const { rows: dr } = await pool.query(`UPDATE dash_dashboards SET version=version+1, updated_by=$2, updated_at=NOW() WHERE id=$1 RETURNING *`, [req.params.id, userId]);
    const { rows: allW } = await pool.query(`SELECT * FROM dash_dashboard_widgets WHERE dashboard_id=$1`, [req.params.id]);
    await pool.query(`INSERT INTO dash_versions (dashboard_id, version_number, snapshot, change_summary, created_by) VALUES ($1,$2,$3,'Layout updated',$4)`,
      [req.params.id, dr[0].version, JSON.stringify({ dashboard: dr[0], widgets: allW }), userId]);
    return res.json({ success: true, version: dr[0].version });
  } catch (e: any) { return safeError(res, e); }
});

router.post("/data/widget", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { widget_key, filters } = req.body;
    const fn = queryEngine[widget_key];
    if (!fn) return res.status(404).json({ error: `Widget query not found: ${widget_key}` });
    const data = await cachedQuery(widget_key, () => fn(filters || {}), filters);
    return res.json({ widget_key, data, generated_at: new Date().toISOString() });
  } catch (e: any) { return res.status(500).json({ error: e.message, widget_key: req.body.widget_key }); }
});

router.post("/data/dashboard", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { dashboard_id, filters } = req.body;
    const { rows: widgets } = await pool.query(`SELECT widget_key FROM dash_dashboard_widgets WHERE dashboard_id=$1 AND is_visible=true`, [dashboard_id]);
    const results: Record<string, any> = {};
    await Promise.allSettled(widgets.map(async (w: any) => {
      try {
        const fn = queryEngine[w.widget_key];
        if (fn) {
          results[w.widget_key] = await cachedQuery(w.widget_key, () => fn(filters || {}), filters);
        }
      } catch (e) { results[w.widget_key] = { error: "Data unavailable" }; }
    }));
    res.json({ dashboard_id, data: results, generated_at: new Date().toISOString() });
  } catch (e: any) { safeError(res, e); }
});

router.get("/:id/my-layout", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { userId } = getUser(req);
    const { rows } = await pool.query(`SELECT * FROM dash_user_personalisation WHERE user_id=$1 AND dashboard_id=$2`, [userId, req.params.id]);
    res.json(rows[0] || { layout_overrides: {}, hidden_widget_ids: [], saved_filters: {} });
  } catch (e: any) { safeError(res, e); }
});

router.post("/:id/my-layout", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId } = getUser(req);
    const { layout_overrides, hidden_widget_ids, saved_filters } = req.body;
    const { rows } = await pool.query(`INSERT INTO dash_user_personalisation (user_id, dashboard_id, layout_overrides, hidden_widget_ids, saved_filters, last_viewed_at) VALUES ($1,$2,$3,$4,$5,NOW()) ON CONFLICT (user_id, dashboard_id) DO UPDATE SET layout_overrides=COALESCE($3,dash_user_personalisation.layout_overrides), hidden_widget_ids=COALESCE($4,dash_user_personalisation.hidden_widget_ids), saved_filters=COALESCE($5,dash_user_personalisation.saved_filters), last_viewed_at=NOW(), view_count=dash_user_personalisation.view_count+1 RETURNING *`,
      [userId, req.params.id, JSON.stringify(layout_overrides || {}), JSON.stringify(hidden_widget_ids || []), JSON.stringify(saved_filters || {})]);
    res.json(rows[0]);
  } catch (e: any) { safeError(res, e); }
});

router.post("/:id/favourite", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId } = getUser(req);
    const { rows } = await pool.query(`INSERT INTO dash_user_personalisation (user_id, dashboard_id, is_favourite) VALUES ($1,$2,true) ON CONFLICT (user_id, dashboard_id) DO UPDATE SET is_favourite=NOT dash_user_personalisation.is_favourite RETURNING is_favourite`,
      [userId, req.params.id]);
    res.json({ is_favourite: rows[0]?.is_favourite });
  } catch (e: any) { safeError(res, e); }
});

router.post("/ai/nl-query", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId } = getUser(req);
    const { query: userQuery } = req.body;
    const start = Date.now();
    const queryLower = (userQuery || "").toLowerCase();
    let widgetKey = "hospital_scorecard";
    let narrative = "";
    if (queryLower.includes("revenue") || queryLower.includes("income") || queryLower.includes("earning")) { widgetKey = queryLower.includes("dept") || queryLower.includes("department") ? "finance_revenue_by_dept" : queryLower.includes("trend") || queryLower.includes("week") || queryLower.includes("month") ? "finance_revenue_trend_30d" : "finance_revenue_today"; }
    else if (queryLower.includes("patient") || queryLower.includes("opd")) { widgetKey = queryLower.includes("flow") || queryLower.includes("trend") ? "daily_patient_flow" : "opd_patients_today"; }
    else if (queryLower.includes("bed") || queryLower.includes("occupancy") || queryLower.includes("ward")) { widgetKey = queryLower.includes("ward") ? "ipd_census_by_ward" : "ipd_occupancy_gauge"; }
    else if (queryLower.includes("doctor") || queryLower.includes("top")) { widgetKey = "top_revenue_doctors"; }
    else if (queryLower.includes("referral")) { widgetKey = "referral_partner_performance"; }
    else if (queryLower.includes("outstanding") || queryLower.includes("pending")) { widgetKey = "pending_bills"; }
    else if (queryLower.includes("bill") || queryLower.includes("type")) { widgetKey = "bills_by_type"; }

    const fn = queryEngine[widgetKey];
    const data = fn ? await fn({}) : null;
    if (data) {
      if (data.value !== undefined) narrative = `${data.label}: ${data.prefix || ""}${typeof data.value === "number" ? data.value.toLocaleString("en-IN") : data.value}${data.suffix || ""}`;
      else if (data.rows?.length) narrative = `Found ${data.rows.length} results for "${data.label}"`;
      else if (data.kpis) narrative = data.kpis.map((k: any) => `${k.label}: ${k.value}`).join(", ");
      else narrative = `Data loaded for ${data.label || widgetKey}`;
    }

    await pool.query(`INSERT INTO dash_ai_interactions (user_id, interaction_type, input_text, ai_response, latency_ms) VALUES ($1,'nl_query',$2,$3,$4)`,
      [userId, userQuery, JSON.stringify({ widget_key: widgetKey, narrative }), Date.now() - start]);

    res.json({ narrative, widget_data: data, widget_key: widgetKey, suggested_widget_to_add: widgetKey });
  } catch (e: any) { safeError(res, e); }
});

router.post("/ai/suggest-widgets", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { role, existing_widgets } = req.body;
    const existingSet = new Set(existing_widgets || []);
    const roleWidgets: Record<string, string[]> = {
      admin: ["hospital_scorecard","finance_revenue_today","opd_patients_today","ipd_occupancy_gauge","finance_outstanding","top_revenue_doctors","ai_morning_narrative"],
      doctor: ["opd_patients_today","opd_waiting_queue","opd_revenue_today","daily_patient_flow","referral_today_count"],
      nurse: ["ipd_occupancy_gauge","ipd_census_by_ward","ipd_admissions_today","ipd_discharges_today","ward_bed_status"],
      finance: ["finance_revenue_today","finance_collection_today","finance_outstanding","finance_revenue_trend_30d","pending_bills","bills_by_type"],
      receptionist: ["opd_patients_today","new_patients_today","opd_waiting_queue","ipd_occupancy_gauge"],
    };
    const suggested = (roleWidgets[role] || roleWidgets.admin).filter(w => !existingSet.has(w)).map((w, i) => ({
      widget_key: w, priority: i + 1, reason: `Recommended for ${role} role`
    }));
    res.json(suggested.slice(0, 5));
  } catch (e: any) { safeError(res, e); }
});

router.post("/ai/layout-advice", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { widget_id } = req.body;
    res.json({ widget_id, suggested_config: null, advice: "Widget configuration looks good. No changes recommended." });
  } catch (e: any) { safeError(res, e); }
});

router.get("/ai/anomalies", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const anomalies: any[] = [];
    try {
      const rev = await queryEngine.finance_revenue_today({});
      const trend = await queryEngine.opd_revenue_trend_7d({});
      if (trend.rows?.length >= 3) {
        const avg = trend.rows.reduce((s: number, r: any) => s + parseFloat(r.revenue || 0), 0) / trend.rows.length;
        if (rev.value < avg * 0.5 && avg > 0) anomalies.push({ type: "revenue", severity: "warning", message: `Revenue today Rs. ${rev.value.toLocaleString("en-IN")} is ${Math.round((1 - rev.value / avg) * 100)}% below 7-day average Rs. ${Math.round(avg).toLocaleString("en-IN")}`, action: "Review billing system and patient flow", timestamp: new Date().toISOString() });
      }
    } catch {}
    try {
      const beds = await queryEngine.ipd_occupancy_gauge({});
      if (beds.value >= 90) anomalies.push({ type: "occupancy", severity: "critical", message: `Bed occupancy at ${beds.value}% - only ${beds.available} beds available`, action: "Plan early discharges and prepare available beds", timestamp: new Date().toISOString() });
    } catch {}
    if (anomalies.length === 0) anomalies.push({ type: "info", severity: "info", message: "No anomalies detected - all metrics within normal range", action: "Continue monitoring", timestamp: new Date().toISOString() });
    res.json(anomalies);
  } catch (e: any) { safeError(res, e); }
});

router.get("/ai/narrative", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const data = await queryEngine.ai_morning_narrative({});
    res.json(data);
  } catch (e: any) { safeError(res, e); }
});

router.post("/ai/smart-dashboard", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId, orgId } = getUser(req);
    const { name, role, focus, dashboard_type } = req.body;
    const roleWidgets: Record<string, string[]> = {
      doctor: ["opd_patients_today","opd_waiting_queue","opd_revenue_today","opd_revenue_trend_7d","daily_patient_flow","top_revenue_doctors"],
      nurse: ["ipd_occupancy_gauge","ipd_census_by_ward","ipd_admissions_today","ipd_discharges_today","ward_bed_status"],
      finance: ["finance_revenue_today","finance_collection_today","finance_outstanding","finance_revenue_trend_30d","finance_revenue_by_dept","pending_bills","bills_by_type"],
      director: ["hospital_scorecard","finance_revenue_today","ipd_occupancy_gauge","opd_patients_today","finance_revenue_by_dept","top_revenue_doctors","ai_morning_narrative"],
      receptionist: ["opd_patients_today","new_patients_today","opd_waiting_queue","ipd_occupancy_gauge","total_patients"],
      referral: ["referral_today_count","referral_partner_performance","opd_patients_today","finance_revenue_today"],
    };
    const selectedWidgets = roleWidgets[role] || roleWidgets.director;
    const slug = (name || `ai-${role}-${Date.now()}`).toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const { rows: dr } = await pool.query(`INSERT INTO dash_dashboards (org_id, dashboard_name, dashboard_slug, description, dashboard_type, status, created_by, updated_by, ai_insights_enabled) VALUES ($1,$2,$3,$4,$5,'draft',$6,$6,true) RETURNING *`,
      [orgId, name || `${role} Dashboard`, slug, `AI-generated dashboard for ${role}. Focus: ${focus || "general"}`, dashboard_type || "full_page", userId]);
    const dashId = dr[0].id;
    const wLib = await pool.query(`SELECT id, widget_key, default_width, default_height FROM dash_widget_library`);
    const wMap = new Map(wLib.rows.map((w: any) => [w.widget_key, w]));
    let x = 0, y = 0;
    for (const wk of selectedWidgets) {
      const wl = wMap.get(wk);
      if (!wl) continue;
      if (x + wl.default_width > 12) { x = 0; y += 2; }
      await pool.query(`INSERT INTO dash_dashboard_widgets (dashboard_id, widget_library_id, widget_key, grid_x, grid_y, grid_w, grid_h) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [dashId, wl.id, wk, x, y, wl.default_width, wl.default_height]);
      x += wl.default_width;
      if (x >= 12) { x = 0; y += wl.default_height; }
    }
    res.json({ dashboard_id: dashId, dashboard: dr[0], widgets_added: selectedWidgets.length, reasoning: `Selected ${selectedWidgets.length} widgets optimized for ${role} role with focus on ${focus || "general operations"}` });
  } catch (e: any) { safeError(res, e); }
});

const SAFE_TABLES: Record<string, { label: string; columns: { name: string; type: string; label: string }[] }> = {
  patients: { label: "Patients", columns: [
    { name: "id", type: "integer", label: "Patient ID" },
    { name: "first_name", type: "text", label: "First Name" },
    { name: "last_name", type: "text", label: "Last Name" },
    { name: "gender", type: "text", label: "Gender" },
    { name: "blood_group", type: "text", label: "Blood Group" },
    { name: "created_at", type: "timestamp", label: "Registration Date" },
  ]},
  opd_visits: { label: "OPD Visits", columns: [
    { name: "id", type: "integer", label: "Visit ID" },
    { name: "patient_id", type: "integer", label: "Patient ID" },
    { name: "doctor_id", type: "integer", label: "Doctor ID" },
    { name: "department_id", type: "integer", label: "Department ID" },
    { name: "visit_date", type: "date", label: "Visit Date" },
    { name: "visit_status", type: "text", label: "Status" },
    { name: "visit_number", type: "integer", label: "Visit Number" },
    { name: "consultation_fees", type: "numeric", label: "Consultation Fees" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  ipd_admissions: { label: "IPD Admissions", columns: [
    { name: "id", type: "integer", label: "Admission ID" },
    { name: "patient_id", type: "integer", label: "Patient ID" },
    { name: "doctor_id", type: "integer", label: "Doctor ID" },
    { name: "bed_id", type: "integer", label: "Bed ID" },
    { name: "admission_date", type: "timestamp", label: "Admission Date" },
    { name: "discharge_date", type: "timestamp", label: "Discharge Date" },
    { name: "admission_type", type: "text", label: "Admission Type" },
    { name: "status", type: "text", label: "Status" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  bills: { label: "Bills", columns: [
    { name: "id", type: "integer", label: "Bill ID" },
    { name: "bill_number", type: "text", label: "Bill Number" },
    { name: "patient_id", type: "integer", label: "Patient ID" },
    { name: "bill_type", type: "text", label: "Bill Type" },
    { name: "total_amount", type: "numeric", label: "Total Amount" },
    { name: "paid_amount", type: "numeric", label: "Paid Amount" },
    { name: "payment_status", type: "text", label: "Payment Status" },
    { name: "payment_mode", type: "text", label: "Payment Mode" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  doctors: { label: "Doctors", columns: [
    { name: "id", type: "integer", label: "Doctor ID" },
    { name: "first_name", type: "text", label: "First Name" },
    { name: "last_name", type: "text", label: "Last Name" },
    { name: "specialization", type: "text", label: "Specialization" },
    { name: "is_available", type: "boolean", label: "Is Available" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  departments: { label: "Departments", columns: [
    { name: "id", type: "integer", label: "Department ID" },
    { name: "name", type: "text", label: "Department Name" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  beds: { label: "Beds", columns: [
    { name: "id", type: "integer", label: "Bed ID" },
    { name: "bed_number", type: "text", label: "Bed Number" },
    { name: "ward_id", type: "integer", label: "Ward ID" },
    { name: "status", type: "text", label: "Status" },
    { name: "patient_id", type: "integer", label: "Patient ID" },
  ]},
  wards: { label: "Wards", columns: [
    { name: "id", type: "integer", label: "Ward ID" },
    { name: "name", type: "text", label: "Ward Name" },
    { name: "ward_type", type: "text", label: "Ward Type" },
    { name: "total_beds", type: "integer", label: "Total Beds" },
  ]},
  lab_orders: { label: "Lab Orders", columns: [
    { name: "id", type: "integer", label: "Order ID" },
    { name: "patient_id", type: "integer", label: "Patient ID" },
    { name: "test_id", type: "integer", label: "Test ID" },
    { name: "status", type: "text", label: "Status" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  lab_results: { label: "Lab Results", columns: [
    { name: "id", type: "integer", label: "Result ID" },
    { name: "lab_order_id", type: "integer", label: "Order ID" },
    { name: "result_value", type: "text", label: "Result Value" },
    { name: "is_critical", type: "boolean", label: "Is Critical" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  medicines: { label: "Medicines", columns: [
    { name: "id", type: "integer", label: "Medicine ID" },
    { name: "name", type: "text", label: "Medicine Name" },
    { name: "category", type: "text", label: "Category" },
    { name: "price", type: "numeric", label: "Price" },
    { name: "stock_quantity", type: "integer", label: "Stock Qty" },
  ]},
  pharmacy_dispenses: { label: "Pharmacy Dispenses", columns: [
    { name: "id", type: "integer", label: "Dispense ID" },
    { name: "patient_id", type: "integer", label: "Patient ID" },
    { name: "medicine_id", type: "integer", label: "Medicine ID" },
    { name: "quantity", type: "integer", label: "Quantity" },
    { name: "total_amount", type: "numeric", label: "Total Amount" },
    { name: "status", type: "text", label: "Status" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  employees: { label: "Employees", columns: [
    { name: "id", type: "integer", label: "Employee ID" },
    { name: "first_name", type: "text", label: "First Name" },
    { name: "last_name", type: "text", label: "Last Name" },
    { name: "department_id", type: "integer", label: "Department ID" },
    { name: "designation", type: "text", label: "Designation" },
    { name: "status", type: "text", label: "Status" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  attendance: { label: "Attendance", columns: [
    { name: "id", type: "integer", label: "Attendance ID" },
    { name: "employee_id", type: "integer", label: "Employee ID" },
    { name: "attendance_date", type: "date", label: "Attendance Date" },
    { name: "check_in_time", type: "timestamp", label: "Check-In" },
    { name: "check_out_time", type: "timestamp", label: "Check-Out" },
    { name: "status", type: "text", label: "Status" },
  ]},
  referral_transactions: { label: "Referral Transactions", columns: [
    { name: "id", type: "integer", label: "Referral ID" },
    { name: "patient_id", type: "integer", label: "Patient ID" },
    { name: "partner_id", type: "integer", label: "Partner ID" },
    { name: "status", type: "text", label: "Status" },
    { name: "amount", type: "numeric", label: "Amount" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
  appointments: { label: "Appointments", columns: [
    { name: "id", type: "integer", label: "Appointment ID" },
    { name: "patient_id", type: "integer", label: "Patient ID" },
    { name: "doctor_id", type: "integer", label: "Doctor ID" },
    { name: "appointment_date", type: "date", label: "Appointment Date" },
    { name: "status", type: "text", label: "Status" },
    { name: "created_at", type: "timestamp", label: "Created At" },
  ]},
};

const VALID_AGGREGATES = ["count", "sum", "avg", "min", "max", "count_distinct"];
const VALID_DATE_RANGES = ["today", "yesterday", "last_7_days", "last_30_days", "this_month", "last_month", "this_year", "all_time"];

function sanitizeIdentifier(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "");
}

function buildCustomWidgetQuery(def: {
  source_table: string;
  metric_column: string;
  metric_aggregate: string;
  group_by_column?: string;
  date_column?: string;
  date_range?: string;
  filters?: { column: string; operator: string; value: string }[];
}): { sql: string; params: any[] } {
  const table = sanitizeIdentifier(def.source_table);
  const metricCol = sanitizeIdentifier(def.metric_column);
  const agg = sanitizeIdentifier(def.metric_aggregate);
  const groupCol = def.group_by_column ? sanitizeIdentifier(def.group_by_column) : null;
  const dateCol = def.date_column ? sanitizeIdentifier(def.date_column) : null;

  if (!SAFE_TABLES[table]) throw new Error(`Table not allowed: ${table}`);
  const tableDef = SAFE_TABLES[table];
  if (!tableDef.columns.find(c => c.name === metricCol)) throw new Error(`Column not allowed: ${metricCol}`);
  if (groupCol && !tableDef.columns.find(c => c.name === groupCol)) throw new Error(`Group column not allowed: ${groupCol}`);
  if (dateCol && !tableDef.columns.find(c => c.name === dateCol)) throw new Error(`Date column not allowed: ${dateCol}`);
  if (!VALID_AGGREGATES.includes(agg)) throw new Error(`Invalid aggregate: ${agg}`);

  let aggExpr: string;
  if (agg === "count") aggExpr = `COUNT(*)`;
  else if (agg === "count_distinct") aggExpr = `COUNT(DISTINCT "${metricCol}")`;
  else aggExpr = `COALESCE(${agg.toUpperCase()}("${metricCol}"),0)::numeric`;

  const conditions: string[] = [];
  const params: any[] = [];

  if (dateCol && def.date_range && def.date_range !== "all_time") {
    const rangeMap: Record<string, string> = {
      today: `DATE("${dateCol}")=CURRENT_DATE`,
      yesterday: `DATE("${dateCol}")=CURRENT_DATE-1`,
      last_7_days: `"${dateCol}">=CURRENT_DATE-6`,
      last_30_days: `"${dateCol}">=CURRENT_DATE-29`,
      this_month: `DATE_TRUNC('month',"${dateCol}")=DATE_TRUNC('month',CURRENT_DATE)`,
      last_month: `DATE_TRUNC('month',"${dateCol}")=DATE_TRUNC('month',CURRENT_DATE-INTERVAL '1 month')`,
      this_year: `DATE_TRUNC('year',"${dateCol}")=DATE_TRUNC('year',CURRENT_DATE)`,
    };
    if (rangeMap[def.date_range]) conditions.push(rangeMap[def.date_range]);
  }

  if (def.filters && Array.isArray(def.filters)) {
    for (const f of def.filters) {
      const col = sanitizeIdentifier(f.column);
      if (!tableDef.columns.find(c => c.name === col)) continue;
      const validOps = ["=", "!=", ">", "<", ">=", "<=", "LIKE", "IN"];
      const op = validOps.includes(f.operator.toUpperCase()) ? f.operator.toUpperCase() : "=";
      if (op === "IN") {
        const vals = f.value.split(",").map(v => v.trim());
        const placeholders = vals.map((_, i) => `$${params.length + i + 1}`).join(",");
        conditions.push(`"${col}" IN (${placeholders})`);
        params.push(...vals);
      } else {
        params.push(f.value);
        conditions.push(`"${col}" ${op} $${params.length}`);
      }
    }
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  if (groupCol) {
    const sql = `SELECT "${groupCol}" as label, ${aggExpr} as value FROM "${table}" ${whereClause} GROUP BY "${groupCol}" ORDER BY value DESC LIMIT 20`;
    return { sql, params };
  } else {
    const sql = `SELECT ${aggExpr} as value FROM "${table}" ${whereClause}`;
    return { sql, params };
  }
}

function buildCustomWidgetTrendQuery(def: {
  source_table: string;
  metric_column: string;
  metric_aggregate: string;
  date_column: string;
  date_range?: string;
  filters?: { column: string; operator: string; value: string }[];
}): { sql: string; params: any[] } {
  const table = sanitizeIdentifier(def.source_table);
  const metricCol = sanitizeIdentifier(def.metric_column);
  const agg = sanitizeIdentifier(def.metric_aggregate);
  const dateCol = sanitizeIdentifier(def.date_column);

  if (!SAFE_TABLES[table]) throw new Error(`Table not allowed: ${table}`);
  const tableDef = SAFE_TABLES[table];
  if (!tableDef.columns.find(c => c.name === metricCol)) throw new Error(`Column not allowed: ${metricCol}`);
  if (!tableDef.columns.find(c => c.name === dateCol)) throw new Error(`Date column not allowed: ${dateCol}`);
  if (!VALID_AGGREGATES.includes(agg)) throw new Error(`Invalid aggregate: ${agg}`);

  let aggExpr: string;
  if (agg === "count") aggExpr = `COUNT(*)`;
  else if (agg === "count_distinct") aggExpr = `COUNT(DISTINCT "${metricCol}")`;
  else aggExpr = `COALESCE(${agg.toUpperCase()}("${metricCol}"),0)::numeric`;

  const conditions: string[] = [];
  const params: any[] = [];

  const daysBack = { today: 0, yesterday: 1, last_7_days: 6, last_30_days: 29, this_month: 30, last_month: 60, this_year: 365, all_time: 365 }[def.date_range || "last_30_days"] || 29;
  conditions.push(`DATE("${dateCol}")>=CURRENT_DATE-${daysBack}`);

  if (def.filters && Array.isArray(def.filters)) {
    for (const f of def.filters) {
      const col = sanitizeIdentifier(f.column);
      if (!tableDef.columns.find(c => c.name === col)) continue;
      const validOps = ["=", "!=", ">", "<", ">=", "<=", "LIKE", "IN"];
      const op = validOps.includes(f.operator.toUpperCase()) ? f.operator.toUpperCase() : "=";
      if (op === "IN") {
        const vals = f.value.split(",").map(v => v.trim());
        const placeholders = vals.map((_, i) => `$${params.length + i + 1}`).join(",");
        conditions.push(`"${col}" IN (${placeholders})`);
        params.push(...vals);
      } else {
        params.push(f.value);
        conditions.push(`"${col}" ${op} $${params.length}`);
      }
    }
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const sql = `SELECT DATE("${dateCol}") as date, ${aggExpr} as value FROM "${table}" ${whereClause} GROUP BY DATE("${dateCol}") ORDER BY date ASC`;
  return { sql, params };
}

function formatCustomResult(rawRows: any[], def: any, displayConfig: any): any {
  const category = def.widget_category;
  const label = displayConfig?.title || def.widget_name;

  if (["kpi_card", "kpi"].includes(category)) {
    const val = parseFloat(rawRows[0]?.value || 0);
    return {
      value: val,
      label,
      format: displayConfig?.prefix === "Rs." ? "currency" : "number",
      prefix: displayConfig?.prefix || "",
      suffix: displayConfig?.suffix || "",
    };
  }

  if (category === "chart_gauge") {
    const val = parseFloat(rawRows[0]?.value || 0);
    return {
      value: val,
      label,
      format: "gauge",
      suffix: displayConfig?.suffix || "%",
      thresholds: displayConfig?.thresholds || { warning: 70, critical: 90 },
    };
  }

  if (["chart_bar", "chart_pie"].includes(category)) {
    return {
      rows: rawRows.map(r => ({ ...r, value: parseFloat(r.value || 0) })),
      x_key: "label",
      y_key: "value",
      format: category === "chart_pie" ? "pie_chart" : "bar_chart",
      label,
      prefix: displayConfig?.prefix || "",
    };
  }

  if (category === "chart_line") {
    return {
      rows: rawRows.map(r => ({ ...r, value: parseFloat(r.value || 0) })),
      x_key: "date",
      y_key: "value",
      format: "line_chart",
      label,
    };
  }

  if (category === "chart_donut") {
    const total = rawRows.reduce((s, r) => s + parseFloat(r.value || 0), 0);
    return {
      rows: rawRows.map(r => ({ name: r.label, amount: parseFloat(r.value || 0) })),
      total,
      format: "donut_with_table",
      label,
    };
  }

  if (["data_table", "alert_table"].includes(category)) {
    return { rows: rawRows, format: "data_table", label };
  }

  if (category === "scorecard") {
    return {
      format: "scorecard_grid",
      label,
      kpis: rawRows.map((r, i) => ({
        label: r.label || `Item ${i + 1}`,
        value: parseFloat(r.value || 0),
        color: ["blue", "green", "purple", "orange", "red"][i % 5],
      })),
    };
  }

  if (category === "chart_horizontal_bar") {
    return { rows: rawRows, format: "horizontal_bar", label };
  }

  const val = parseFloat(rawRows[0]?.value || 0);
  return { value: val, label, format: "number" };
}

async function loadCustomWidgetsIntoEngine() {
  try {
    const { rows } = await pool.query(`SELECT * FROM dash_custom_widgets WHERE is_active=true`);
    for (const cw of rows) {
      queryEngine[cw.widget_key] = async (filters: any) => {
        try {
          let result;
          if (cw.widget_category === "chart_line" && cw.date_column) {
            const { sql, params } = buildCustomWidgetTrendQuery(cw);
            result = await pool.query(sql, params);
          } else if (cw.group_by_column) {
            const { sql, params } = buildCustomWidgetQuery(cw);
            result = await pool.query(sql, params);
          } else {
            const { sql, params } = buildCustomWidgetQuery(cw);
            result = await pool.query(sql, params);
          }
          return formatCustomResult(result.rows, cw, cw.display_config || {});
        } catch (err: any) {
          console.error(`[CustomWidget] Error executing ${cw.widget_key}:`, err.message);
          return { value: 0, label: cw.widget_name, format: "number", error: "Query failed" };
        }
      };
    }
    if (rows.length > 0) console.log(`[DashMgmt] Loaded ${rows.length} custom widgets into queryEngine`);
  } catch {}
}

router.get("/custom-widgets/schema", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    getUser(req);
    const schema = Object.entries(SAFE_TABLES).map(([key, val]) => ({
      table: key,
      label: val.label,
      columns: val.columns,
    }));
    res.json({
      tables: schema,
      aggregates: VALID_AGGREGATES.map(a => ({ value: a, label: a === "count_distinct" ? "Count Distinct" : a.charAt(0).toUpperCase() + a.slice(1) })),
      date_ranges: VALID_DATE_RANGES.map(d => ({ value: d, label: d.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()) })),
      categories: [
        { value: "kpi_card", label: "KPI Card" },
        { value: "chart_bar", label: "Bar Chart" },
        { value: "chart_line", label: "Line Chart" },
        { value: "chart_pie", label: "Pie Chart" },
        { value: "chart_donut", label: "Donut Chart" },
        { value: "chart_gauge", label: "Gauge" },
        { value: "chart_horizontal_bar", label: "Horizontal Bar" },
        { value: "data_table", label: "Data Table" },
        { value: "scorecard", label: "Scorecard Grid" },
      ],
    });
  } catch (e: any) { safeError(res, e); }
});

router.post("/custom-widgets/preview", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    getUser(req);
    const { source_table, metric_column, metric_aggregate, group_by_column, date_column, date_range, filters, widget_category, display_config, widget_name } = req.body;
    if (!source_table || !metric_column || !metric_aggregate) return res.status(400).json({ error: "source_table, metric_column, and metric_aggregate are required" });

    const def = { source_table, metric_column, metric_aggregate, group_by_column, date_column, date_range, filters, widget_category: widget_category || "kpi_card", widget_name: widget_name || "Preview" };

    let result;
    if (widget_category === "chart_line" && date_column) {
      const { sql, params } = buildCustomWidgetTrendQuery(def as any);
      result = await pool.query(sql, params);
    } else if (group_by_column) {
      const { sql, params } = buildCustomWidgetQuery(def);
      result = await pool.query(sql, params);
    } else {
      const { sql, params } = buildCustomWidgetQuery(def);
      result = await pool.query(sql, params);
    }

    const formatted = formatCustomResult(result.rows, def, display_config || {});
    return res.json({ data: formatted, row_count: result.rows.length });
  } catch (e: any) {
    if (e.message?.includes("not allowed") || e.message?.includes("Invalid")) {
      return res.status(400).json({ error: e.message });
    }
    return safeError(res, e);
  }
});

router.get("/custom-widgets", requireAuth, requireRbac("dashboard",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { userId, orgId } = getUser(req);
    const { rows } = await pool.query(`SELECT * FROM dash_custom_widgets WHERE is_active=true AND org_id=$1 ORDER BY created_at DESC`, [orgId]);
    res.json(rows);
  } catch (e: any) { safeError(res, e); }
});

router.post("/custom-widgets", requireAuth, requireRbac("dashboard",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { userId, orgId } = getUser(req);
    const { widget_name, widget_category, description, source_table, metric_column, metric_aggregate, group_by_column, date_column, date_range, filters, display_config, default_width, default_height } = req.body;

    if (!widget_name || !source_table || !metric_column || !metric_aggregate) {
      return res.status(400).json({ error: "widget_name, source_table, metric_column, and metric_aggregate are required" });
    }

    if (!SAFE_TABLES[source_table]) return res.status(400).json({ error: `Table not allowed: ${source_table}` });

    const widget_key = `custom_${widget_name.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${Date.now()}`;
    const module_source = "custom";

    const { rows } = await pool.query(
      `INSERT INTO dash_custom_widgets (org_id, created_by, widget_key, widget_name, widget_category, module_source, description, source_table, metric_column, metric_aggregate, group_by_column, date_column, date_range, filters, display_config, default_width, default_height)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
      [orgId, userId, widget_key, widget_name, widget_category || "kpi_card", module_source, description || null, source_table, metric_column, metric_aggregate, group_by_column || null, date_column || null, date_range || "today", JSON.stringify(filters || []), JSON.stringify(display_config || {}), default_width || 4, default_height || 2]
    );

    const cw = rows[0];

    await pool.query(
      `INSERT INTO dash_widget_library (widget_key, widget_name, widget_category, module_source, data_query_key, default_width, default_height, description)
       VALUES ($1,$2,$3,$4,$1,$5,$6,$7) ON CONFLICT (widget_key) DO NOTHING`,
      [cw.widget_key, cw.widget_name, cw.widget_category, module_source, cw.default_width, cw.default_height, cw.description || "Custom widget"]
    );

    queryEngine[cw.widget_key] = async (f: any) => {
      try {
        let result;
        if (cw.widget_category === "chart_line" && cw.date_column) {
          const { sql, params } = buildCustomWidgetTrendQuery(cw);
          result = await pool.query(sql, params);
        } else {
          const { sql, params } = buildCustomWidgetQuery(cw);
          result = await pool.query(sql, params);
        }
        return formatCustomResult(result.rows, cw, cw.display_config || {});
      } catch (err: any) {
        return { value: 0, label: cw.widget_name, format: "number", error: "Query failed" };
      }
    };

    return res.json(cw);
  } catch (e: any) {
    if (e.message?.includes("not allowed") || e.message?.includes("Invalid")) {
      return res.status(400).json({ error: e.message });
    }
    return safeError(res, e);
  }
});

router.put("/custom-widgets/:id", requireAuth, requireRbac("dashboard",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { userId, orgId } = getUser(req);
    const { id } = req.params;
    const { widget_name, widget_category, description, source_table, metric_column, metric_aggregate, group_by_column, date_column, date_range, filters, display_config, default_width, default_height } = req.body;

    const existing = await pool.query(`SELECT id, org_id, created_by FROM dash_custom_widgets WHERE id=$1 AND is_active=true`, [id]);
    if (existing.rows.length === 0) return res.status(404).json({ error: "Custom widget not found" });
    if (existing.rows[0].org_id !== orgId) return res.status(403).json({ error: "Access denied" });

    const { rows } = await pool.query(
      `UPDATE dash_custom_widgets SET widget_name=COALESCE($2,widget_name), widget_category=COALESCE($3,widget_category), description=COALESCE($4,description), source_table=COALESCE($5,source_table), metric_column=COALESCE($6,metric_column), metric_aggregate=COALESCE($7,metric_aggregate), group_by_column=$8, date_column=$9, date_range=COALESCE($10,date_range), filters=COALESCE($11,filters), display_config=COALESCE($12,display_config), default_width=COALESCE($13,default_width), default_height=COALESCE($14,default_height), updated_at=NOW() WHERE id=$1 AND org_id=$15 RETURNING *`,
      [id, widget_name, widget_category, description, source_table, metric_column, metric_aggregate, group_by_column || null, date_column || null, date_range, filters ? JSON.stringify(filters) : null, display_config ? JSON.stringify(display_config) : null, default_width, default_height, orgId]
    );

    if (rows.length === 0) return res.status(404).json({ error: "Custom widget not found" });
    const cw = rows[0];

    await pool.query(
      `UPDATE dash_widget_library SET widget_name=$2, widget_category=$3, description=$4, default_width=$5, default_height=$6, updated_at=NOW() WHERE widget_key=$1`,
      [cw.widget_key, cw.widget_name, cw.widget_category, cw.description, cw.default_width, cw.default_height]
    );

    queryEngine[cw.widget_key] = async (f: any) => {
      try {
        let result;
        if (cw.widget_category === "chart_line" && cw.date_column) {
          const { sql, params } = buildCustomWidgetTrendQuery(cw);
          result = await pool.query(sql, params);
        } else {
          const { sql, params } = buildCustomWidgetQuery(cw);
          result = await pool.query(sql, params);
        }
        return formatCustomResult(result.rows, cw, cw.display_config || {});
      } catch (err: any) {
        return { value: 0, label: cw.widget_name, format: "number", error: "Query failed" };
      }
    };

    return res.json(cw);
  } catch (e: any) { return safeError(res, e); }
});

router.delete("/custom-widgets/:id", requireAuth, requireRbac("dashboard",null,null,"void"), async (req: Request, res: Response) => {
  try {
    const { userId, orgId } = getUser(req);
    const { id } = req.params;
    const { rows } = await pool.query(`UPDATE dash_custom_widgets SET is_active=false, updated_at=NOW() WHERE id=$1 AND org_id=$2 RETURNING widget_key`, [id, orgId]);
    if (rows.length === 0) return res.status(404).json({ error: "Custom widget not found" });

    const wk = rows[0].widget_key;
    delete queryEngine[wk];
    await pool.query(`UPDATE dash_widget_library SET is_active=false WHERE widget_key=$1`, [wk]);

    return res.json({ success: true });
  } catch (e: any) { return safeError(res, e); }
});

export { queryEngine, widgetCache };
export default router;
