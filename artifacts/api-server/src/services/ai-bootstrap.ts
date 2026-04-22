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
        org_id INTEGER DEFAULT 1,
        template_name VARCHAR(100) NOT NULL,
        product_category VARCHAR(30) NOT NULL DEFAULT 'medicine',
        qr_data_fields JSONB DEFAULT '[]',
        label_width_mm NUMERIC(6,2) DEFAULT 70,
        label_height_mm NUMERIC(6,2) DEFAULT 40,
        label_layout JSONB DEFAULT '{}',
        sticker_count_rule VARCHAR(20) NOT NULL DEFAULT 'per_batch',
        custom_sticker_formula VARCHAR(200),
        print_format VARCHAR(20) NOT NULL DEFAULT 'A4_sheet',
        labels_per_row INTEGER DEFAULT 3,
        labels_per_page INTEGER DEFAULT 12,
        gs1_compliant BOOLEAN NOT NULL DEFAULT FALSE,
        gs1_company_prefix VARCHAR(20),
        is_default_for_category BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by INTEGER,
        updated_by INTEGER,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_qr_templates_org_category ON inv_qr_templates(org_id, product_category);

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
        batch_number VARCHAR(100),
        lot_number VARCHAR(100),
        manufactured_date DATE,
        expiry_date DATE,
        serial_numbers JSONB DEFAULT '[]',
        carton_count INTEGER,
        carton_qty NUMERIC(10,3),
        dispatch_note_number VARCHAR(50),
        invoice_number VARCHAR(50),
        invoice_date DATE,
        invoice_file_url TEXT,
        qr_codes JSONB DEFAULT '[]',
        label_pdf_url TEXT,
        printed_at TIMESTAMPTZ,
        print_count INTEGER NOT NULL DEFAULT 0,
        status VARCHAR(25) NOT NULL DEFAULT 'draft',
        dispatched_at TIMESTAMPTZ,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_vendor_qr_batches_po ON inv_vendor_qr_batches(purchase_order_id);
      CREATE INDEX IF NOT EXISTS idx_vendor_qr_batches_vendor ON inv_vendor_qr_batches(vendor_id);
      CREATE INDEX IF NOT EXISTS idx_vendor_qr_batches_uid ON inv_vendor_qr_batches(batch_uid);

      CREATE TABLE IF NOT EXISTS inv_vendor_dispatch_notes (
        id SERIAL PRIMARY KEY,
        dispatch_uid VARCHAR(30) NOT NULL UNIQUE,
        vendor_id INTEGER REFERENCES inv_vendors(id),
        org_id INTEGER DEFAULT 1,
        purchase_order_id INTEGER REFERENCES inv_purchase_orders(id),
        qr_batch_ids JSONB DEFAULT '[]',
        dispatch_date DATE,
        vehicle_number VARCHAR(20),
        driver_name VARCHAR(100),
        estimated_arrival DATE,
        invoice_number VARCHAR(50),
        invoice_date DATE,
        invoice_amount NUMERIC(14,2),
        invoice_file_url TEXT,
        e_waybill_number VARCHAR(30),
        status VARCHAR(20) NOT NULL DEFAULT 'draft',
        hospital_acknowledged_at TIMESTAMPTZ,
        notes TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_vendor_dispatch_notes_vendor ON inv_vendor_dispatch_notes(vendor_id);
      CREATE INDEX IF NOT EXISTS idx_vendor_dispatch_notes_po ON inv_vendor_dispatch_notes(purchase_order_id);

      CREATE TABLE IF NOT EXISTS inv_qr_scan_logs (
        id SERIAL PRIMARY KEY,
        qr_batch_id INTEGER REFERENCES inv_vendor_qr_batches(id),
        qr_uid VARCHAR(50),
        scanned_by INTEGER,
        scan_type VARCHAR(20) NOT NULL DEFAULT 'grn',
        scan_data JSONB,
        grn_id INTEGER,
        validation_result JSONB,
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

    const { rows: tplRows } = await pool.query(
      `SELECT id FROM inv_qr_templates WHERE is_default_for_category = true AND is_active = true LIMIT 1`
    );
    if (tplRows.length === 0) {
      await pool.query(`
        INSERT INTO inv_qr_templates (org_id, template_name, product_category, qr_data_fields, label_width_mm, label_height_mm, sticker_count_rule, print_format, labels_per_row, labels_per_page, is_default_for_category, is_active, created_by)
        VALUES (1, 'Standard Medicine Label', 'medicine', $1::jsonb, 70, 40, 'per_batch', 'A4_sheet', 3, 12, true, true, 1)
      `, [JSON.stringify([
        { field_key: "po_number", label: "PO Number", required: true, source: "system", data_type: "text" },
        { field_key: "item_name", label: "Item Name", required: true, source: "system", data_type: "text" },
        { field_key: "batch_number", label: "Batch Number", required: true, source: "vendor_input", data_type: "text" },
        { field_key: "expiry_date", label: "Expiry Date", required: true, source: "vendor_input", data_type: "date" },
        { field_key: "manufactured_date", label: "Mfg Date", required: false, source: "vendor_input", data_type: "date" },
        { field_key: "dispatch_qty", label: "Quantity", required: true, source: "vendor_input", data_type: "number" },
        { field_key: "invoice_number", label: "Invoice No.", required: false, source: "vendor_input", data_type: "text" },
      ])]);
      console.log("[VendorPortal] Default QR template seeded");
    }

    // Phase 2c: drop legacy DEFAULT 1 on org_id from existing installs.
    await pool.query(`
      ALTER TABLE inv_vendor_portal_users    ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE inv_qr_templates           ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE inv_vendor_qr_batches      ALTER COLUMN org_id DROP DEFAULT;
      ALTER TABLE inv_vendor_dispatch_notes  ALTER COLUMN org_id DROP DEFAULT;
    `);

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
    `);

    // Older deployments may have a slimmer ai_interaction_log table; ensure
    // newer columns exist before creating dependent indexes.
    await pool.query(`ALTER TABLE ai_interaction_log ADD COLUMN IF NOT EXISTS service VARCHAR(50) NOT NULL DEFAULT 'medgemma'`);
    await pool.query(`ALTER TABLE ai_interaction_log ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'success'`);
    await pool.query(`ALTER TABLE ai_interaction_log ADD COLUMN IF NOT EXISTS error_message TEXT`);

    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_log_module ON ai_interaction_log(module, task);
      CREATE INDEX IF NOT EXISTS idx_ai_log_patient ON ai_interaction_log(patient_id);
      CREATE INDEX IF NOT EXISTS idx_ai_log_org ON ai_interaction_log(org_id, branch_id);
      CREATE INDEX IF NOT EXISTS idx_ai_log_created ON ai_interaction_log(created_at);
      CREATE INDEX IF NOT EXISTS idx_ai_log_status ON ai_interaction_log(status);
    `);
    // Phase 2c: drop legacy DEFAULT 1 on tenant columns.
    await pool.query(`
      ALTER TABLE ai_interaction_log ALTER COLUMN org_id    DROP DEFAULT;
      ALTER TABLE ai_interaction_log ALTER COLUMN branch_id DROP DEFAULT;
    `);

    console.log("[AI Hub] ai_interaction_log table bootstrapped");
  } catch (e: any) {
    console.error("[AI Hub] Bootstrap error:", e.message);
  }

  await bootstrapAiSettings();
}
