import { pool } from "@workspace/db";
import bcrypt from "bcryptjs";
import { bootstrapAiSettings } from "./inventory-ai";

export async function bootstrapVendorPortalTables(): Promise<void> {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS inv_vendor_portal_users (
        id SERIAL PRIMARY KEY,
        vendor_id INTEGER NOT NULL REFERENCES inv_vendors(id),
        org_id INTEGER NOT NULL DEFAULT 1,
        name VARCHAR(100),
        email VARCHAR(150) NOT NULL UNIQUE,
        phone VARCHAR(20),
        password_hash TEXT,
        invite_token VARCHAR(100),
        invite_expires_at TIMESTAMPTZ,
        is_active BOOLEAN NOT NULL DEFAULT FALSE,
        last_login_at TIMESTAMPTZ,
        role VARCHAR(20) NOT NULL DEFAULT 'dispatcher',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_vendor_portal_users_vendor ON inv_vendor_portal_users(vendor_id);
      CREATE INDEX IF NOT EXISTS idx_vendor_portal_users_email ON inv_vendor_portal_users(email);

      CREATE TABLE IF NOT EXISTS inv_qr_templates (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1,
        name VARCHAR(100) NOT NULL,
        description TEXT,
        label_width_mm NUMERIC(6,2) NOT NULL DEFAULT 50,
        label_height_mm NUMERIC(6,2) NOT NULL DEFAULT 30,
        fields_config JSONB NOT NULL DEFAULT '[]',
        barcode_type VARCHAR(20) NOT NULL DEFAULT 'qr',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS inv_vendor_qr_batches (
        id SERIAL PRIMARY KEY,
        batch_uid UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
        purchase_order_id INTEGER NOT NULL REFERENCES inv_purchase_orders(id),
        po_line_item_id INTEGER NOT NULL REFERENCES inv_po_items(id),
        vendor_id INTEGER REFERENCES inv_vendors(id),
        vendor_portal_user_id INTEGER REFERENCES inv_vendor_portal_users(id),
        org_id INTEGER DEFAULT 1,
        qr_template_id INTEGER NOT NULL REFERENCES inv_qr_templates(id),
        dispatch_qty NUMERIC(12,3),
        batch_number VARCHAR(50),
        expiry_date DATE,
        manufacturing_date DATE,
        qr_count INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'generated',
        printed_at TIMESTAMPTZ,
        dispatched_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS inv_vendor_dispatch_notes (
        id SERIAL PRIMARY KEY,
        dispatch_uid UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
        vendor_id INTEGER NOT NULL REFERENCES inv_vendors(id),
        vendor_portal_user_id INTEGER REFERENCES inv_vendor_portal_users(id),
        org_id INTEGER DEFAULT 1,
        vehicle_number VARCHAR(20),
        driver_name VARCHAR(100),
        driver_phone VARCHAR(20),
        invoice_number VARCHAR(50),
        invoice_date DATE,
        expected_delivery DATE,
        notes TEXT,
        status VARCHAR(20) NOT NULL DEFAULT 'created',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS inv_qr_scan_logs (
        id SERIAL PRIMARY KEY,
        qr_batch_id INTEGER REFERENCES inv_vendor_qr_batches(id),
        scanned_by INTEGER,
        scan_type VARCHAR(20) NOT NULL DEFAULT 'grn',
        scan_data JSONB,
        grn_id INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const { rows } = await pool.query(
      `SELECT id FROM inv_vendor_portal_users WHERE email = 'rajesh@medsupply.in'`
    );
    if (rows.length === 0) {
      const hash = await bcrypt.hash("vendor123", 10);
      await pool.query(
        `INSERT INTO inv_vendor_portal_users (vendor_id, org_id, name, email, phone, password_hash, is_active, role)
         VALUES (1, 1, 'Rajesh Kumar', 'rajesh@medsupply.in', '9876543210', $1, true, 'admin')`,
        [hash]
      );
      console.log("[VendorPortal] Demo vendor user seeded");
    }

    console.log("[VendorPortal] Tables bootstrapped");
  } catch (e: any) {
    console.error("[VendorPortal] Bootstrap error:", e.message);
  }
}

export async function bootstrapAiTables(): Promise<void> {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ai_interaction_log (
        id SERIAL PRIMARY KEY,
        org_id INT NOT NULL DEFAULT 1,
        branch_id INT NOT NULL DEFAULT 1,
        module VARCHAR(50) NOT NULL,
        task VARCHAR(100) NOT NULL,
        entity_type VARCHAR(50),
        entity_id INT,
        patient_id INT,
        user_id INT,
        context_summary TEXT,
        latency_ms INT DEFAULT 0,
        model_version VARCHAR(100),
        suggestion_shown BOOLEAN DEFAULT TRUE,
        accepted_by_user BOOLEAN,
        edit_made BOOLEAN DEFAULT FALSE,
        safety_filter_triggered BOOLEAN DEFAULT FALSE,
        service VARCHAR(50) NOT NULL DEFAULT 'medgemma',
        status VARCHAR(20) NOT NULL DEFAULT 'success',
        error_message TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_ai_log_module ON ai_interaction_log(module, task);
      CREATE INDEX IF NOT EXISTS idx_ai_log_patient ON ai_interaction_log(patient_id);
      CREATE INDEX IF NOT EXISTS idx_ai_log_org ON ai_interaction_log(org_id, branch_id);
      CREATE INDEX IF NOT EXISTS idx_ai_log_created ON ai_interaction_log(created_at);
      CREATE INDEX IF NOT EXISTS idx_ai_log_status ON ai_interaction_log(status);
    `);
    console.log("[AI Hub] ai_interaction_log table bootstrapped");
  } catch (e: any) {
    console.error("[AI Hub] Bootstrap error:", e.message);
  }

  await bootstrapAiSettings();
}
