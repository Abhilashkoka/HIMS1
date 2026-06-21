import { pool } from "@workspace/db";
import bcrypt from "bcryptjs";

// Task #1166: the vendor-portal table DDL (5 tables + indexes + DROP DEFAULT)
// this function used to run at boot now lives in a versioned Drizzle migration
// (lib/db/drizzle/0025_vendor_portal_tables.sql). Only the demo seed rows stay
// here, because the demo vendor user needs a runtime bcrypt hash. The seed is
// idempotent (guarded by existence checks) and writes no DDL.
export async function bootstrapVendorPortalTables(): Promise<void> {
  try {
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
  } catch (e: any) {
    console.error("[VendorPortal] Seed error:", e.message);
  }
}

// Task #1166: the ai_interaction_log table / columns / indexes / DROP DEFAULT
// this function used to create at boot now live in a versioned Drizzle
// migration (lib/db/drizzle/0022_ai_hub_invai_tables.sql), which also covers
// the inv_ai_settings table previously seeded via bootstrapAiSettings(). Kept
// as a no-op so the boot orchestration in index.ts stays stable.
export function bootstrapAiTables(): Promise<void> {
  return Promise.resolve();
}
