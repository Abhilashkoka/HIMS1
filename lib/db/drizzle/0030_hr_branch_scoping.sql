-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the boot-time `backfillHrBranches` from
-- `artifacts/api-server/src/services/hr-branch-backfill.ts`, which ran on
-- every API boot and logged "[HR Branch Backfill] …". Adds a nullable
-- branch_id (+ FK + index) to all HR tables and best-effort backfills it.
-- branch_id stays nullable (org-wide config rows legitimately have no branch).

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'hr_designations','hr_employees','hr_roles','hr_shifts',
    'hr_attendance','hr_biometric_devices','hr_biometric_logs',
    'hr_leave_types','hr_leaves','hr_duty_roster',
    'hr_payroll','hr_payslips',
    'hr_recruitment','hr_applicants',
    'hr_training_programs','hr_certifications','hr_training_assignments',
    'hr_compliance_records',
    'hr_separations','hr_clearance_items','hr_fnf_settlements',
    'hr_appraisal_cycles','hr_kras','hr_appraisals'
  ] LOOP
    IF to_regclass(t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS branch_id integer', t);
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t || '_branch_id_auth_branches_id_fk') THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (branch_id) REFERENCES auth_branches(id)',
        t, t || '_branch_id_auth_branches_id_fk');
    END IF;
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I(branch_id)', t || '_branch_id_idx', t);
  END LOOP;
END $$;

-- hr_employees <- departments.branch_id (guard: departments.branch_id may not exist).
DO $$ BEGIN
  UPDATE hr_employees e SET branch_id = d.branch_id
    FROM departments d
   WHERE e.branch_id IS NULL
     AND e.department_id IS NOT NULL
     AND d.id = e.department_id
     AND d.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- Employee-keyed tables <- hr_employees.branch_id.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'hr_attendance','hr_biometric_logs','hr_leaves','hr_duty_roster',
    'hr_payslips','hr_certifications','hr_training_assignments',
    'hr_separations','hr_kras','hr_appraisals','hr_roles'
  ] LOOP
    IF to_regclass(t) IS NULL THEN CONTINUE; END IF;
    BEGIN
      EXECUTE format(
        'UPDATE %I t SET branch_id = e.branch_id FROM hr_employees e
           WHERE t.branch_id IS NULL AND e.id = t.employee_id AND e.branch_id IS NOT NULL', t);
    EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
    END;
  END LOOP;
END $$;

-- hr_clearance_items + hr_fnf_settlements <- parent hr_separations.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['hr_clearance_items','hr_fnf_settlements'] LOOP
    IF to_regclass(t) IS NULL THEN CONTINUE; END IF;
    BEGIN
      EXECUTE format(
        'UPDATE %I c SET branch_id = s.branch_id FROM hr_separations s
           WHERE c.branch_id IS NULL AND s.id = c.separation_id AND s.branch_id IS NOT NULL', t);
    EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
    END;
  END LOOP;
END $$;

-- hr_applicants <- hr_recruitment.
DO $$ BEGIN
  UPDATE hr_applicants a SET branch_id = r.branch_id
    FROM hr_recruitment r
   WHERE a.branch_id IS NULL AND r.id = a.recruitment_id AND r.branch_id IS NOT NULL;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- Single-branch fallback: stamp every remaining NULL with the only active branch.
DO $$
DECLARE only_branch INTEGER; t TEXT;
BEGIN
  IF (SELECT COUNT(*) FROM auth_branches WHERE is_active = true) = 1 THEN
    SELECT id INTO only_branch FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 1;
    FOREACH t IN ARRAY ARRAY[
      'hr_designations','hr_employees','hr_roles','hr_shifts',
      'hr_attendance','hr_biometric_devices','hr_biometric_logs',
      'hr_leave_types','hr_leaves','hr_duty_roster',
      'hr_payroll','hr_payslips',
      'hr_recruitment','hr_applicants',
      'hr_training_programs','hr_certifications','hr_training_assignments',
      'hr_compliance_records',
      'hr_separations','hr_clearance_items','hr_fnf_settlements',
      'hr_appraisal_cycles','hr_kras','hr_appraisals'
    ] LOOP
      IF to_regclass(t) IS NULL THEN CONTINUE; END IF;
      EXECUTE format('UPDATE %I SET branch_id = %L WHERE branch_id IS NULL', t, only_branch);
    END LOOP;
  END IF;
END $$;
