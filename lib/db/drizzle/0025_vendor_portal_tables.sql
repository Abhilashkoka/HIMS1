-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the DDL portion of the boot-time `bootstrapVendorPortalTables`
-- from `artifacts/api-server/src/services/ai-bootstrap.ts`, which ran on
-- every API boot and logged "[VendorPortal] Tables bootstrapped". The demo
-- seed rows (a bcrypt-hashed demo vendor user + default QR template) stay in
-- application code as a seed step since they require a runtime bcrypt hash.
-- Idempotent.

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

-- Phase 2c: drop legacy DEFAULT 1 on org_id from existing installs.
ALTER TABLE inv_vendor_portal_users    ALTER COLUMN org_id DROP DEFAULT;
ALTER TABLE inv_qr_templates           ALTER COLUMN org_id DROP DEFAULT;
ALTER TABLE inv_vendor_qr_batches      ALTER COLUMN org_id DROP DEFAULT;
ALTER TABLE inv_vendor_dispatch_notes  ALTER COLUMN org_id DROP DEFAULT;
