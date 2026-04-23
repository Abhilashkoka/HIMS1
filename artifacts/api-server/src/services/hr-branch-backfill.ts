import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

/**
 * Idempotent migration + backfill for branch_id on every HR table (task #105).
 *
 * The HR module historically carried no branch_id at all, so any branch-scoped
 * user could list every employee, payslip, leave, etc across the org. This
 * adds a nullable branch_id (+ FK + index) to all 24 hr_* tables and
 * backfills it where the source row can be linked back to a branch:
 *   - hr_employees.branch_id      ← departments.branch_id (via department_id)
 *   - employee-keyed tables       ← hr_employees.branch_id
 *   - hr_clearance_items / hr_fnf_settlements ← parent hr_separations
 *   - hr_payslips                 ← hr_payroll OR hr_employees
 *   - hr_applicants               ← hr_recruitment
 *   - hr_kras / hr_appraisals     ← hr_employees
 * Single-branch hospitals get every remaining NULL stamped with the only
 * active branch. Multi-branch hospitals keep NULLs for genuinely org-wide
 * config rows (designations, leave types, shifts, …) — those will simply not
 * match a branch-scoped query, which is the safe default.
 */

const HR_TABLES = [
  "hr_designations", "hr_employees", "hr_roles", "hr_shifts",
  "hr_attendance", "hr_biometric_devices", "hr_biometric_logs",
  "hr_leave_types", "hr_leaves", "hr_duty_roster",
  "hr_payroll", "hr_payslips",
  "hr_recruitment", "hr_applicants",
  "hr_training_programs", "hr_certifications", "hr_training_assignments",
  "hr_compliance_records",
  "hr_separations", "hr_clearance_items", "hr_fnf_settlements",
  "hr_appraisal_cycles", "hr_kras", "hr_appraisals",
] as const;

export async function backfillHrBranches(): Promise<void> {
  // 1. Ensure column + FK + index on every HR table.
  for (const table of HR_TABLES) {
    await db.execute(sql.raw(
      `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS branch_id integer`,
    ));
    const fkName = `${table}_branch_id_auth_branches_id_fk`;
    await db.execute(sql.raw(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${fkName}') THEN
          ALTER TABLE ${table}
            ADD CONSTRAINT ${fkName}
            FOREIGN KEY (branch_id) REFERENCES auth_branches(id);
        END IF;
      END $$
    `));
    await db.execute(sql.raw(
      `CREATE INDEX IF NOT EXISTS ${table}_branch_id_idx ON ${table}(branch_id)`,
    ));
  }

  let updated = 0;

  // 2a. hr_employees ← departments.branch_id (only for orgs that have multi-branch
  //     departments populated). departments.branch_id is NOT NULL on tagged rows.
  const deptHasBranch = await db.execute(sql`
    SELECT 1 FROM information_schema.columns
    WHERE table_name='departments' AND column_name='branch_id' LIMIT 1
  `);
  if (deptHasBranch.rowCount && deptHasBranch.rowCount > 0) {
    const r = await db.execute(sql`
      UPDATE hr_employees e SET branch_id = d.branch_id
      FROM departments d
      WHERE e.branch_id IS NULL
        AND e.department_id IS NOT NULL
        AND d.id = e.department_id
        AND d.branch_id IS NOT NULL
    `);
    updated += (r as any).rowCount ?? 0;
  }

  // 2b. Employee-keyed tables ← hr_employees.branch_id
  const employeeKeyed = [
    "hr_attendance", "hr_biometric_logs", "hr_leaves", "hr_duty_roster",
    "hr_payslips", "hr_certifications", "hr_training_assignments",
    "hr_separations", "hr_kras", "hr_appraisals", "hr_roles",
  ];
  for (const t of employeeKeyed) {
    const r = await db.execute(sql.raw(`
      UPDATE ${t} t SET branch_id = e.branch_id
      FROM hr_employees e
      WHERE t.branch_id IS NULL
        AND e.id = t.employee_id
        AND e.branch_id IS NOT NULL
    `));
    updated += (r as any).rowCount ?? 0;
  }

  // 2c. hr_clearance_items + hr_fnf_settlements ← parent hr_separations
  for (const t of ["hr_clearance_items", "hr_fnf_settlements"]) {
    const r = await db.execute(sql.raw(`
      UPDATE ${t} c SET branch_id = s.branch_id
      FROM hr_separations s
      WHERE c.branch_id IS NULL
        AND s.id = c.separation_id
        AND s.branch_id IS NOT NULL
    `));
    updated += (r as any).rowCount ?? 0;
  }

  // 2d. hr_applicants ← hr_recruitment
  const rApp = await db.execute(sql`
    UPDATE hr_applicants a SET branch_id = r.branch_id
    FROM hr_recruitment r
    WHERE a.branch_id IS NULL
      AND r.id = a.recruitment_id
      AND r.branch_id IS NOT NULL
  `);
  updated += (rApp as any).rowCount ?? 0;

  // 2e. Final fallback for single-branch hospitals: stamp every remaining NULL
  //     with the only active branch.
  const branches = await db.execute(sql`
    SELECT id FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 2
  `);
  if (branches.rows.length === 1) {
    const onlyBranchId = Number((branches.rows[0] as { id: number }).id);
    for (const table of HR_TABLES) {
      const r = await db.execute(sql.raw(
        `UPDATE ${table} SET branch_id = ${onlyBranchId} WHERE branch_id IS NULL`,
      ));
      updated += (r as any).rowCount ?? 0;
    }
  }

  console.log(`[HR Branch Backfill] Columns ensured; backfilled ${updated} row(s) across ${HR_TABLES.length} HR tables.`);
}
