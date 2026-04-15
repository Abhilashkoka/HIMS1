import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

interface DbRow {
  id: number;
  cnt?: string;
  [key: string]: unknown;
}

function getRowId(row: DbRow): number {
  return Number(row.id);
}

function getRowCount(row: DbRow): number {
  return Number(row.cnt);
}

async function upsertGetId(checkSql: ReturnType<typeof sql>, insertSql: ReturnType<typeof sql>): Promise<number> {
  const existing = await db.execute(checkSql);
  if (existing.rows.length > 0) return getRowId(existing.rows[0] as DbRow);
  const r = await db.execute(insertSql);
  return getRowId(r.rows[0] as DbRow);
}

export async function seedCanteenInventory() {
  const marker = await db.execute(sql`
    SELECT count(*) as cnt FROM inv_items WHERE item_code LIKE 'CAN-%'
  `);
  if (getRowCount(marker.rows[0] as DbRow) >= 60) {
    console.log("[Canteen Seed] Data already exists, skipping seed.");
    return;
  }

  console.log("[Canteen Seed] Starting canteen inventory seed...");

  const now = new Date();
  const currentYear = now.getFullYear();
  const validFrom = `${currentYear}-01-01`;
  const validTo = `${currentYear}-12-31`;

  const branchRes = await db.execute(sql`SELECT id FROM auth_branches WHERE is_active = true ORDER BY id LIMIT 1`);
  const branchId = branchRes.rows.length > 0 ? getRowId(branchRes.rows[0] as DbRow) : 1;

  const canteenDeptId = await upsertGetId(
    sql`SELECT id FROM departments WHERE name = 'Canteen / Dietary' LIMIT 1`,
    sql`INSERT INTO departments (name, description, is_active)
        VALUES ('Canteen / Dietary', 'Hospital canteen and dietary services department', true)
        RETURNING id`
  );
  console.log(`[Canteen Seed] Department ID: ${canteenDeptId}`);

  const categories = [
    "Fresh Vegetables", "Fresh Fruits", "Dairy & Eggs", "Bakery & Bread",
    "Beverages", "Cooking Essentials", "Frozen Foods", "Ready-to-Eat",
    "Dry Goods & Staples", "Spices & Condiments",
  ];

  const parentCatId = await upsertGetId(
    sql`SELECT id FROM inv_categories WHERE name = 'Canteen Supplies' AND parent_id IS NULL LIMIT 1`,
    sql`INSERT INTO inv_categories (name, parent_id, org_type, is_active)
        VALUES ('Canteen Supplies', NULL, 'canteen', true) RETURNING id`
  );

  const catMap: Record<string, number> = {};
  for (const cat of categories) {
    catMap[cat] = await upsertGetId(
      sql`SELECT id FROM inv_categories WHERE name = ${cat} AND parent_id = ${parentCatId} LIMIT 1`,
      sql`INSERT INTO inv_categories (name, parent_id, org_type, is_active)
          VALUES (${cat}, ${parentCatId}, 'canteen', true) RETURNING id`
    );
  }
  console.log(`[Canteen Seed] Created ${Object.keys(catMap).length} sub-categories under Canteen Supplies`);

  interface CanteenItem {
    code: string;
    name: string;
    generic: string;
    category: string;
    uom: string;
    hsn: string;
    gst: string;
    storage: string;
    unitCost: string;
    mrp: string;
    reorder: number;
    min: number;
    max: number;
  }

  const items: CanteenItem[] = [
    { code: "CAN-VEG-001", name: "Tomato (Fresh)", generic: "Tomato", category: "Fresh Vegetables", uom: "Kg", hsn: "0702", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "30", mrp: "40", reorder: 50, min: 20, max: 200 },
    { code: "CAN-VEG-002", name: "Onion (Fresh)", generic: "Onion", category: "Fresh Vegetables", uom: "Kg", hsn: "0703", gst: "0", storage: "Room Temperature", unitCost: "25", mrp: "35", reorder: 80, min: 30, max: 300 },
    { code: "CAN-VEG-003", name: "Potato (Fresh)", generic: "Potato", category: "Fresh Vegetables", uom: "Kg", hsn: "0701", gst: "0", storage: "Room Temperature", unitCost: "22", mrp: "30", reorder: 100, min: 40, max: 400 },
    { code: "CAN-VEG-004", name: "Green Capsicum", generic: "Capsicum", category: "Fresh Vegetables", uom: "Kg", hsn: "0709", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "60", mrp: "80", reorder: 20, min: 10, max: 100 },
    { code: "CAN-VEG-005", name: "Carrot (Fresh)", generic: "Carrot", category: "Fresh Vegetables", uom: "Kg", hsn: "0706", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "35", mrp: "45", reorder: 30, min: 15, max: 150 },
    { code: "CAN-VEG-006", name: "Cabbage (Fresh)", generic: "Cabbage", category: "Fresh Vegetables", uom: "Kg", hsn: "0704", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "20", mrp: "30", reorder: 25, min: 10, max: 120 },
    { code: "CAN-VEG-007", name: "Cauliflower (Fresh)", generic: "Cauliflower", category: "Fresh Vegetables", uom: "Kg", hsn: "0704", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "30", mrp: "40", reorder: 25, min: 10, max: 120 },
    { code: "CAN-VEG-008", name: "Spinach (Palak)", generic: "Spinach", category: "Fresh Vegetables", uom: "Bunch", hsn: "0709", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "15", mrp: "25", reorder: 30, min: 15, max: 100 },
    { code: "CAN-VEG-009", name: "Brinjal (Eggplant)", generic: "Brinjal", category: "Fresh Vegetables", uom: "Kg", hsn: "0709", gst: "0", storage: "Room Temperature", unitCost: "25", mrp: "35", reorder: 20, min: 10, max: 100 },
    { code: "CAN-VEG-010", name: "Lady Finger (Okra)", generic: "Okra", category: "Fresh Vegetables", uom: "Kg", hsn: "0709", gst: "0", storage: "Room Temperature", unitCost: "40", mrp: "55", reorder: 15, min: 8, max: 80 },

    { code: "CAN-FRT-001", name: "Banana (Cavendish)", generic: "Banana", category: "Fresh Fruits", uom: "Dozen", hsn: "0803", gst: "0", storage: "Room Temperature", unitCost: "40", mrp: "60", reorder: 50, min: 20, max: 200 },
    { code: "CAN-FRT-002", name: "Apple (Shimla)", generic: "Apple", category: "Fresh Fruits", uom: "Kg", hsn: "0808", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "120", mrp: "160", reorder: 20, min: 10, max: 100 },
    { code: "CAN-FRT-003", name: "Orange (Nagpur)", generic: "Orange", category: "Fresh Fruits", uom: "Kg", hsn: "0805", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "60", mrp: "80", reorder: 25, min: 10, max: 100 },
    { code: "CAN-FRT-004", name: "Papaya (Fresh)", generic: "Papaya", category: "Fresh Fruits", uom: "Kg", hsn: "0807", gst: "0", storage: "Room Temperature", unitCost: "30", mrp: "45", reorder: 15, min: 8, max: 80 },
    { code: "CAN-FRT-005", name: "Watermelon", generic: "Watermelon", category: "Fresh Fruits", uom: "Kg", hsn: "0807", gst: "0", storage: "Room Temperature", unitCost: "20", mrp: "30", reorder: 30, min: 15, max: 150 },
    { code: "CAN-FRT-006", name: "Pomegranate", generic: "Pomegranate", category: "Fresh Fruits", uom: "Kg", hsn: "0810", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "150", mrp: "200", reorder: 10, min: 5, max: 60 },

    { code: "CAN-DRY-001", name: "Full Cream Milk (Pasteurized)", generic: "Milk", category: "Dairy & Eggs", uom: "Litre", hsn: "0401", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "54", mrp: "60", reorder: 100, min: 50, max: 500 },
    { code: "CAN-DRY-002", name: "Curd (Dahi) - 1 Kg Pack", generic: "Curd", category: "Dairy & Eggs", uom: "Kg", hsn: "0403", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "50", mrp: "65", reorder: 40, min: 20, max: 200 },
    { code: "CAN-DRY-003", name: "Paneer (Fresh Cottage Cheese)", generic: "Paneer", category: "Dairy & Eggs", uom: "Kg", hsn: "0406", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "280", mrp: "340", reorder: 15, min: 5, max: 60 },
    { code: "CAN-DRY-004", name: "Butter (Amul - 500g)", generic: "Butter", category: "Dairy & Eggs", uom: "Pcs", hsn: "0405", gst: "12", storage: "Cold Chain (2-8°C)", unitCost: "250", mrp: "280", reorder: 20, min: 10, max: 100 },
    { code: "CAN-DRY-005", name: "Eggs (Farm Fresh)", generic: "Eggs", category: "Dairy & Eggs", uom: "Tray (30)", hsn: "0407", gst: "0", storage: "Room Temperature", unitCost: "180", mrp: "210", reorder: 20, min: 10, max: 80 },
    { code: "CAN-DRY-006", name: "Cheese Slices (Processed)", generic: "Cheese", category: "Dairy & Eggs", uom: "Pcs", hsn: "0406", gst: "12", storage: "Cold Chain (2-8°C)", unitCost: "120", mrp: "150", reorder: 10, min: 5, max: 50 },
    { code: "CAN-DRY-007", name: "Ghee (Pure Cow - 1L)", generic: "Ghee", category: "Dairy & Eggs", uom: "Litre", hsn: "0405", gst: "12", storage: "Room Temperature", unitCost: "500", mrp: "580", reorder: 10, min: 5, max: 50 },
    { code: "CAN-DRY-008", name: "Buttermilk (Chaas - 200ml)", generic: "Buttermilk", category: "Dairy & Eggs", uom: "Pcs", hsn: "0403", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "10", mrp: "15", reorder: 100, min: 50, max: 500 },

    { code: "CAN-BKR-001", name: "White Bread (Sliced - 400g)", generic: "Bread", category: "Bakery & Bread", uom: "Pcs", hsn: "1905", gst: "0", storage: "Room Temperature", unitCost: "30", mrp: "40", reorder: 50, min: 20, max: 200 },
    { code: "CAN-BKR-002", name: "Whole Wheat Bread (400g)", generic: "Wheat Bread", category: "Bakery & Bread", uom: "Pcs", hsn: "1905", gst: "0", storage: "Room Temperature", unitCost: "40", mrp: "50", reorder: 30, min: 15, max: 150 },
    { code: "CAN-BKR-003", name: "Pav / Dinner Rolls (Pack of 6)", generic: "Pav", category: "Bakery & Bread", uom: "Pcs", hsn: "1905", gst: "0", storage: "Room Temperature", unitCost: "25", mrp: "35", reorder: 40, min: 20, max: 200 },
    { code: "CAN-BKR-004", name: "Cake Rusk (200g)", generic: "Rusk", category: "Bakery & Bread", uom: "Pcs", hsn: "1905", gst: "5", storage: "Room Temperature", unitCost: "30", mrp: "40", reorder: 30, min: 10, max: 120 },
    { code: "CAN-BKR-005", name: "Biscuits (Marie Gold - 250g)", generic: "Biscuits", category: "Bakery & Bread", uom: "Pcs", hsn: "1905", gst: "18", storage: "Room Temperature", unitCost: "25", mrp: "32", reorder: 50, min: 25, max: 200 },

    { code: "CAN-BEV-001", name: "Tea Powder (Brooke Bond - 1Kg)", generic: "Tea", category: "Beverages", uom: "Kg", hsn: "0902", gst: "5", storage: "Room Temperature", unitCost: "380", mrp: "440", reorder: 15, min: 5, max: 60 },
    { code: "CAN-BEV-002", name: "Coffee Powder (Bru - 500g)", generic: "Coffee", category: "Beverages", uom: "Pcs", hsn: "0901", gst: "5", storage: "Room Temperature", unitCost: "280", mrp: "330", reorder: 10, min: 5, max: 40 },
    { code: "CAN-BEV-003", name: "Sugar (White Refined - 5Kg)", generic: "Sugar", category: "Beverages", uom: "Bag", hsn: "1701", gst: "5", storage: "Room Temperature", unitCost: "200", mrp: "230", reorder: 20, min: 10, max: 80 },
    { code: "CAN-BEV-004", name: "Mineral Water (1L Bottle)", generic: "Mineral Water", category: "Beverages", uom: "Pcs", hsn: "2201", gst: "18", storage: "Room Temperature", unitCost: "15", mrp: "20", reorder: 200, min: 100, max: 1000 },
    { code: "CAN-BEV-005", name: "Mango Juice (Frooti - 200ml)", generic: "Mango Juice", category: "Beverages", uom: "Pcs", hsn: "2009", gst: "12", storage: "Room Temperature", unitCost: "8", mrp: "10", reorder: 150, min: 50, max: 500 },
    { code: "CAN-BEV-006", name: "Lassi (Sweet - 200ml)", generic: "Lassi", category: "Beverages", uom: "Pcs", hsn: "0403", gst: "0", storage: "Cold Chain (2-8°C)", unitCost: "18", mrp: "25", reorder: 60, min: 30, max: 200 },
    { code: "CAN-BEV-007", name: "Horlicks (500g)", generic: "Health Drink", category: "Beverages", uom: "Pcs", hsn: "1901", gst: "18", storage: "Room Temperature", unitCost: "230", mrp: "270", reorder: 10, min: 5, max: 40 },

    { code: "CAN-COK-001", name: "Sunflower Oil (5L)", generic: "Sunflower Oil", category: "Cooking Essentials", uom: "Can", hsn: "1512", gst: "5", storage: "Room Temperature", unitCost: "580", mrp: "660", reorder: 10, min: 5, max: 50 },
    { code: "CAN-COK-002", name: "Mustard Oil (1L)", generic: "Mustard Oil", category: "Cooking Essentials", uom: "Litre", hsn: "1514", gst: "5", storage: "Room Temperature", unitCost: "160", mrp: "190", reorder: 10, min: 5, max: 50 },
    { code: "CAN-COK-003", name: "Salt (Tata Iodized - 1Kg)", generic: "Salt", category: "Cooking Essentials", uom: "Kg", hsn: "2501", gst: "0", storage: "Room Temperature", unitCost: "20", mrp: "25", reorder: 30, min: 10, max: 100 },
    { code: "CAN-COK-004", name: "Vinegar (Synthetic - 700ml)", generic: "Vinegar", category: "Cooking Essentials", uom: "Pcs", hsn: "2209", gst: "12", storage: "Room Temperature", unitCost: "35", mrp: "45", reorder: 10, min: 5, max: 40 },
    { code: "CAN-COK-005", name: "Tomato Ketchup (Kissan - 1Kg)", generic: "Tomato Ketchup", category: "Cooking Essentials", uom: "Pcs", hsn: "2103", gst: "12", storage: "Room Temperature", unitCost: "110", mrp: "135", reorder: 10, min: 5, max: 40 },
    { code: "CAN-COK-006", name: "Soya Sauce (200ml)", generic: "Soya Sauce", category: "Cooking Essentials", uom: "Pcs", hsn: "2103", gst: "12", storage: "Room Temperature", unitCost: "45", mrp: "60", reorder: 8, min: 4, max: 30 },

    { code: "CAN-FRZ-001", name: "Frozen Green Peas (1Kg)", generic: "Frozen Peas", category: "Frozen Foods", uom: "Kg", hsn: "0710", gst: "0", storage: "Frozen (-18°C)", unitCost: "100", mrp: "130", reorder: 20, min: 10, max: 80 },
    { code: "CAN-FRZ-002", name: "Frozen Mixed Vegetables (1Kg)", generic: "Mixed Veg Frozen", category: "Frozen Foods", uom: "Kg", hsn: "0710", gst: "0", storage: "Frozen (-18°C)", unitCost: "120", mrp: "155", reorder: 15, min: 8, max: 60 },
    { code: "CAN-FRZ-003", name: "Frozen Chicken Breast (1Kg)", generic: "Chicken Breast", category: "Frozen Foods", uom: "Kg", hsn: "0207", gst: "0", storage: "Frozen (-18°C)", unitCost: "280", mrp: "340", reorder: 10, min: 5, max: 50 },
    { code: "CAN-FRZ-004", name: "Ice Cream (Vanilla - 1L Tub)", generic: "Ice Cream", category: "Frozen Foods", uom: "Pcs", hsn: "2105", gst: "18", storage: "Frozen (-18°C)", unitCost: "180", mrp: "220", reorder: 10, min: 5, max: 40 },

    { code: "CAN-RTE-001", name: "Instant Noodles (Maggi - 70g)", generic: "Instant Noodles", category: "Ready-to-Eat", uom: "Pcs", hsn: "1902", gst: "18", storage: "Room Temperature", unitCost: "12", mrp: "14", reorder: 100, min: 50, max: 500 },
    { code: "CAN-RTE-002", name: "Ready Mix Upma (200g)", generic: "Upma Mix", category: "Ready-to-Eat", uom: "Pcs", hsn: "1904", gst: "18", storage: "Room Temperature", unitCost: "40", mrp: "55", reorder: 30, min: 15, max: 100 },
    { code: "CAN-RTE-003", name: "Poha Mix (200g)", generic: "Poha Mix", category: "Ready-to-Eat", uom: "Pcs", hsn: "1904", gst: "18", storage: "Room Temperature", unitCost: "35", mrp: "50", reorder: 30, min: 15, max: 100 },
    { code: "CAN-RTE-004", name: "Cup Soup (Knorr - Tomato)", generic: "Soup Mix", category: "Ready-to-Eat", uom: "Pcs", hsn: "2104", gst: "18", storage: "Room Temperature", unitCost: "15", mrp: "20", reorder: 50, min: 25, max: 200 },

    { code: "CAN-DRG-001", name: "Basmati Rice (5Kg)", generic: "Rice", category: "Dry Goods & Staples", uom: "Bag", hsn: "1006", gst: "5", storage: "Room Temperature", unitCost: "350", mrp: "420", reorder: 20, min: 10, max: 80 },
    { code: "CAN-DRG-002", name: "Wheat Flour (Atta - 5Kg)", generic: "Wheat Flour", category: "Dry Goods & Staples", uom: "Bag", hsn: "1101", gst: "0", storage: "Room Temperature", unitCost: "220", mrp: "260", reorder: 20, min: 10, max: 80 },
    { code: "CAN-DRG-003", name: "Toor Dal (1Kg)", generic: "Toor Dal", category: "Dry Goods & Staples", uom: "Kg", hsn: "0713", gst: "0", storage: "Room Temperature", unitCost: "140", mrp: "170", reorder: 20, min: 10, max: 80 },
    { code: "CAN-DRG-004", name: "Moong Dal (1Kg)", generic: "Moong Dal", category: "Dry Goods & Staples", uom: "Kg", hsn: "0713", gst: "0", storage: "Room Temperature", unitCost: "120", mrp: "150", reorder: 15, min: 8, max: 60 },
    { code: "CAN-DRG-005", name: "Chana Dal (1Kg)", generic: "Chana Dal", category: "Dry Goods & Staples", uom: "Kg", hsn: "0713", gst: "0", storage: "Room Temperature", unitCost: "90", mrp: "110", reorder: 15, min: 8, max: 60 },
    { code: "CAN-DRG-006", name: "Maida (Refined Flour - 1Kg)", generic: "Maida", category: "Dry Goods & Staples", uom: "Kg", hsn: "1101", gst: "0", storage: "Room Temperature", unitCost: "35", mrp: "45", reorder: 15, min: 8, max: 60 },

    { code: "CAN-SPC-001", name: "Red Chilli Powder (500g)", generic: "Chilli Powder", category: "Spices & Condiments", uom: "Pcs", hsn: "0904", gst: "5", storage: "Room Temperature", unitCost: "80", mrp: "100", reorder: 10, min: 5, max: 40 },
    { code: "CAN-SPC-002", name: "Turmeric Powder (Haldi - 500g)", generic: "Turmeric", category: "Spices & Condiments", uom: "Pcs", hsn: "0910", gst: "5", storage: "Room Temperature", unitCost: "70", mrp: "90", reorder: 10, min: 5, max: 40 },
    { code: "CAN-SPC-003", name: "Coriander Powder (Dhaniya - 500g)", generic: "Coriander Powder", category: "Spices & Condiments", uom: "Pcs", hsn: "0909", gst: "5", storage: "Room Temperature", unitCost: "65", mrp: "85", reorder: 10, min: 5, max: 40 },
    { code: "CAN-SPC-004", name: "Garam Masala (100g)", generic: "Garam Masala", category: "Spices & Condiments", uom: "Pcs", hsn: "0910", gst: "5", storage: "Room Temperature", unitCost: "45", mrp: "60", reorder: 15, min: 5, max: 50 },
  ];

  const itemIds: number[] = [];
  for (const item of items) {
    const catId = catMap[item.category];
    const itemId = await upsertGetId(
      sql`SELECT id FROM inv_items WHERE item_code = ${item.code} LIMIT 1`,
      sql`INSERT INTO inv_items (item_code, name, generic_name, category_id, sub_category_id, unit_of_measure,
            hsn_code, gst_rate, reorder_level, max_level, min_level, is_expiry_tracked, is_batch_tracked,
            storage_condition, item_type, unit_cost, mrp, is_active)
          VALUES (${item.code}, ${item.name}, ${item.generic}, ${parentCatId}, ${catId}, ${item.uom},
            ${item.hsn}, ${item.gst}, ${item.reorder}, ${item.max}, ${item.min}, true, true,
            ${item.storage}, 'canteen', ${item.unitCost}, ${item.mrp}, true)
          RETURNING id`
    );
    itemIds.push(itemId);
  }
  console.log(`[Canteen Seed] Seeded ${itemIds.length} canteen items`);

  interface FoodVendor {
    name: string;
    contact: string;
    phone: string;
    email: string;
    gstin: string;
    pan: string;
    address: string;
    city: string;
    state: string;
    payment: string;
    leadDays: number;
    type: string;
  }

  const vendors: FoodVendor[] = [
    { name: "Raju Fresh Farms Pvt. Ltd.", contact: "Raju Naidu", phone: "9876500101", email: "sales@rajufreshfarms.in", gstin: "37AABCR1234F1Z5", pan: "AABCR1234F", address: "Plot 12, Agricultural Market Yard, Bowenpally", city: "Hyderabad", state: "Telangana", payment: "Net 7", leadDays: 1, type: "produce" },
    { name: "Heritage Dairy Products Ltd.", contact: "Srinivas Rao", phone: "9876500102", email: "orders@heritagedairy.in", gstin: "37AABCH5678G1Z2", pan: "AABCH5678G", address: "Road No 2, Banjara Hills, Near Panjagutta", city: "Hyderabad", state: "Telangana", payment: "Net 15", leadDays: 1, type: "dairy" },
    { name: "Sri Lakshmi Bakery & Confectionery", contact: "Mohan Kumar", phone: "9876500103", email: "supply@srilakshmibakery.in", gstin: "37AABCS2345H1Z8", pan: "AABCS2345H", address: "Shop 45, Secunderabad Main Bazaar", city: "Secunderabad", state: "Telangana", payment: "Net 7", leadDays: 1, type: "bakery" },
    { name: "Deccan Beverages Distributors", contact: "Prakash Reddy", phone: "9876500104", email: "orders@deccanbev.in", gstin: "37AABCD3456J1Z1", pan: "AABCD3456J", address: "Industrial Estate, Phase II, Jeedimetla", city: "Hyderabad", state: "Telangana", payment: "Net 30", leadDays: 3, type: "beverages" },
    { name: "Annapurna Dry Goods Wholesale", contact: "Venkatesh Gupta", phone: "9876500105", email: "info@annapurnadrygoods.in", gstin: "37AABCA4567K1Z4", pan: "AABCA4567K", address: "Begum Bazaar, Koti Main Road", city: "Hyderabad", state: "Telangana", payment: "Net 30", leadDays: 3, type: "drygoods" },
    { name: "Shree Balaji Spices & Condiments", contact: "Ramesh Agarwal", phone: "9876500106", email: "orders@balajispices.in", gstin: "37AABCS5678L1Z7", pan: "AABCS5678L", address: "Mirchi Galli, General Bazaar, Secunderabad", city: "Secunderabad", state: "Telangana", payment: "Net 15", leadDays: 2, type: "spices" },
    { name: "Polar Frozen Foods India Pvt. Ltd.", contact: "Ashwin Mehta", phone: "9876500107", email: "supply@polarfrozen.in", gstin: "37AABCP6789M1Z0", pan: "AABCP6789M", address: "Cold Storage Complex, Uppal Industrial Area", city: "Hyderabad", state: "Telangana", payment: "Net 15", leadDays: 2, type: "frozen" },
  ];

  const vendorIds: number[] = [];
  for (const v of vendors) {
    const vendorId = await upsertGetId(
      sql`SELECT id FROM inv_vendors WHERE gstin = ${v.gstin} LIMIT 1`,
      sql`INSERT INTO inv_vendors (name, contact_person, phone, email, gstin, pan, address, city, state,
            payment_terms, lead_time_days, vendor_type, rating, is_active)
          VALUES (${v.name}, ${v.contact}, ${v.phone}, ${v.email}, ${v.gstin}, ${v.pan}, ${v.address},
            ${v.city}, ${v.state}, ${v.payment}, ${v.leadDays}, ${v.type}, '4.0', true)
          RETURNING id`
    );
    vendorIds.push(vendorId);
  }
  console.log(`[Canteen Seed] Seeded ${vendorIds.length} food vendors`);

  const vendorCategoryMap: Record<string, number[]> = {
    "Fresh Vegetables": [0],
    "Fresh Fruits": [0],
    "Dairy & Eggs": [1],
    "Bakery & Bread": [2],
    "Beverages": [3],
    "Cooking Essentials": [4, 5],
    "Frozen Foods": [6],
    "Ready-to-Eat": [3, 4],
    "Dry Goods & Staples": [4],
    "Spices & Condiments": [5],
  };

  let vendorItemCount = 0;
  for (let i = 0; i < items.length; i++) {
    const vendorIdxs = vendorCategoryMap[items[i].category] || [0];
    for (let vi = 0; vi < vendorIdxs.length; vi++) {
      const vendorId = vendorIds[vendorIdxs[vi]];
      const isPreferred = vi === 0;
      const exists = await db.execute(sql`SELECT id FROM inv_vendor_items WHERE vendor_id = ${vendorId} AND item_id = ${itemIds[i]} LIMIT 1`);
      if (exists.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO inv_vendor_items (vendor_id, item_id, vendor_item_code, is_preferred, is_active)
          VALUES (${vendorId}, ${itemIds[i]}, ${items[i].code}, ${isPreferred}, true)
        `);
      }
      vendorItemCount++;
    }
  }
  console.log(`[Canteen Seed] Created ${vendorItemCount} vendor-item mappings`);

  let contractCount = 0;
  for (let i = 0; i < Math.min(30, items.length); i++) {
    const vendorIdxs = vendorCategoryMap[items[i].category] || [0];
    const vendorId = vendorIds[vendorIdxs[0]];
    const contractRate = items[i].unitCost;
    const contractNum = `RC-CAN-${String(contractCount + 1).padStart(3, '0')}`;
    const title = `Canteen Rate Contract - ${items[i].name}`;

    const exists = await db.execute(sql`SELECT id FROM inv_rate_contracts WHERE contract_number = ${contractNum} LIMIT 1`);
    if (exists.rows.length === 0) {
      await db.execute(sql`
        INSERT INTO inv_rate_contracts (contract_number, vendor_id, item_id, contract_rate, gst_rate,
          min_order_qty, valid_from, valid_to, status, title, created_by, approved_by)
        VALUES (${contractNum}, ${vendorId}, ${itemIds[i]}, ${contractRate}, ${items[i].gst},
          5, ${validFrom}, ${validTo}, 'active', ${title}, 'Canteen Manager', 'Admin')
      `);
    }
    contractCount++;
  }
  console.log(`[Canteen Seed] Created ${contractCount} rate contracts`);

  let stockBalCount = 0;
  let ledgerCount = 0;
  const monthStr = String(now.getMonth() + 1).padStart(2, '0');
  const yearStr = String(currentYear).slice(-2);
  const receiveDateStr = `${currentYear}-${monthStr}-${String(Math.max(1, now.getDate() - 5)).padStart(2, '0')}`;

  for (let i = 0; i < items.length; i++) {
    const batchNo = `B${String(i + 1).padStart(3, '0')}-${monthStr}${yearStr}`;
    const daysToExpiry = items[i].storage.includes("Frozen") ? 180
      : items[i].storage.includes("Cold") ? 7
      : 90;
    const expiryDate = new Date(now.getTime() + daysToExpiry * 86400000);
    const expiryStr = expiryDate.toISOString().split('T')[0];

    const currentQty = items[i].min + Math.floor((items[i].max - items[i].min) * 0.4);

    const sbExists = await db.execute(sql`SELECT id FROM inv_stock_balance WHERE item_id = ${itemIds[i]} AND branch_id = ${branchId} AND batch_no = ${batchNo} LIMIT 1`);
    if (sbExists.rows.length === 0) {
      await db.execute(sql`
        INSERT INTO inv_stock_balance (item_id, branch_id, batch_no, expiry_date, current_qty, unit_cost)
        VALUES (${itemIds[i]}, ${branchId}, ${batchNo}, ${expiryStr}, ${currentQty}, ${items[i].unitCost})
      `);
    }
    stockBalCount++;

    if (i < 20) {
      const slExists = await db.execute(sql`SELECT id FROM inv_stock_ledger WHERE item_id = ${itemIds[i]} AND branch_id = ${branchId} AND batch_no = ${batchNo} AND transaction_type = 'grn_receipt' LIMIT 1`);
      if (slExists.rows.length === 0) {
        await db.execute(sql`
          INSERT INTO inv_stock_ledger (item_id, branch_id, batch_no, expiry_date, transaction_type,
            transaction_date, opening_qty, quantity_in, quantity_out, closing_qty, balance_qty,
            unit_cost, total_value, remarks, created_by)
          VALUES (${itemIds[i]}, ${branchId}, ${batchNo}, ${expiryStr}, 'grn_receipt',
            ${receiveDateStr}, 0, ${currentQty}, 0, ${currentQty}, ${currentQty},
            ${items[i].unitCost}, ${String(currentQty * parseFloat(items[i].unitCost))},
            'Initial canteen stock - GRN receipt', 'Canteen Store Keeper')
        `);
      }
      ledgerCount++;
    }
  }
  console.log(`[Canteen Seed] Created ${stockBalCount} stock balances, ${ledgerCount} ledger entries`);

  console.log(`[Canteen Seed] Complete: 1 department, ${Object.keys(catMap).length} categories, ${itemIds.length} items, ${vendorIds.length} vendors, ${vendorItemCount} vendor-item mappings, ${contractCount} rate contracts, ${stockBalCount} stock balances, ${ledgerCount} ledger entries`);
}
