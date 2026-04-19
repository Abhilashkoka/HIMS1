import { db } from "./index";
import { wardsTable, bedsTable } from "./schema/ipd";
import { authBranchesTable } from "./schema/auth";
import { sql } from "drizzle-orm";
import { eq } from "drizzle-orm";

const wardSeedData = [
  { name: "General Ward A", block: "Block A", floor: 1, departmentId: 1, totalBeds: 10 },
  { name: "Cardiac ICU", block: "Block A", floor: 2, departmentId: 2, totalBeds: 6 },
  { name: "Pediatric Ward", block: "Block A", floor: 2, departmentId: 1, totalBeds: 8 },
  { name: "Orthopedic Ward", block: "Block A", floor: 3, departmentId: 3, totalBeds: 8 },
  { name: "Surgical Ward", block: "Block A", floor: 3, departmentId: 3, totalBeds: 8 },
  { name: "Medical ICU", block: "Block B", floor: 1, departmentId: 2, totalBeds: 6 },
  { name: "General Ward B", block: "Block B", floor: 1, departmentId: 1, totalBeds: 10 },
  { name: "Maternity Ward", block: "Block B", floor: 2, departmentId: 1, totalBeds: 8 },
  { name: "Neurology Ward", block: "Block B", floor: 2, departmentId: 4, totalBeds: 6 },
  { name: "Oncology Ward", block: "Block B", floor: 3, departmentId: 5, totalBeds: 8 },
  { name: "Post-Op Recovery", block: "Block B", floor: 3, departmentId: 3, totalBeds: 6 },
];

async function seedIpdHierarchy() {
  console.log("Ensuring wards table has block and floor columns...");
  await db.execute(sql`ALTER TABLE wards ADD COLUMN IF NOT EXISTS block VARCHAR(50)`);
  await db.execute(sql`ALTER TABLE wards ADD COLUMN IF NOT EXISTS floor INTEGER`);

  const existingWards = await db.select().from(wardsTable);
  if (existingWards.length > 0) {
    console.log(`Updating ${existingWards.length} existing wards with block/floor...`);
    for (const ward of existingWards) {
      const match = wardSeedData.find(w => w.name === ward.name);
      if (match) {
        await db.update(wardsTable)
          .set({ block: match.block, floor: match.floor })
          .where(eq(wardsTable.id, ward.id));
      }
    }
  }

  const existingNames = new Set(existingWards.map(w => w.name));
  const newWards = wardSeedData.filter(w => !existingNames.has(w.name));

  if (newWards.length > 0) {
    const [defaultBranch] = await db.select().from(authBranchesTable).where(eq(authBranchesTable.isActive, true)).limit(1);
    if (!defaultBranch) {
      throw new Error("Cannot seed wards: no active branches found in auth_branches. Seed branches first.");
    }
    console.log(`Inserting ${newWards.length} new wards into branch ${defaultBranch.code}...`);
    const inserted = await db.insert(wardsTable).values(newWards.map(w => ({ ...w, branchId: defaultBranch.id }))).returning();

    for (const ward of inserted) {
      const seedInfo = wardSeedData.find(w => w.name === ward.name);
      if (!seedInfo) continue;

      const bedValues = [];
      for (let i = 1; i <= seedInfo.totalBeds; i++) {
        bedValues.push({
          bedNumber: `${ward.id}${String(i).padStart(2, "0")}`,
          wardId: ward.id,
          status: Math.random() < 0.15 ? "maintenance" : "available",
        });
      }
      await db.insert(bedsTable).values(bedValues);
      console.log(`  Created ${bedValues.length} beds for ${ward.name}`);
    }
  }

  const totalWards = await db.select().from(wardsTable);
  const totalBeds = await db.select().from(bedsTable);
  console.log(`Done! ${totalWards.length} wards, ${totalBeds.length} beds across the facility.`);
  process.exit(0);
}

seedIpdHierarchy().catch((err) => {
  console.error("IPD hierarchy seed failed:", err);
  process.exit(1);
});
