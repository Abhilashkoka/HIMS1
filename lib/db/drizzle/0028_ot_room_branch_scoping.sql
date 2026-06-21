-- Task #1166 — Move remaining boot-time DDL bootstraps into migrations.
--
-- Replaces the DDL + backfill portion of the boot-time
-- `bootstrapOtRoomBranchColumn` from
-- `artifacts/api-server/src/services/ot-branch-bootstrap.ts`, which ran on
-- every API boot and logged "[OT Branch Bootstrap] …". The runtime admin-alert
-- publish + recurring scheduler (publishUnassignedOtRoomsAlert /
-- startUnassignedOtRoomsAlertScheduler) are NOT DDL and remain in application
-- code, invoked from boot.
--
-- NOTE (Task #1166 drift): one-shot hardening (see 0026 note).

ALTER TABLE ot_rooms ADD COLUMN IF NOT EXISTS branch_id INTEGER REFERENCES auth_branches(id);
CREATE INDEX IF NOT EXISTS ot_rooms_branch_id_idx ON ot_rooms(branch_id);

-- Step 1: infer branch from OT bookings' patient registration branch when
-- every booking for the room agrees (n = 1). Guarded: ot_bookings or
-- patients.registration_branch_id may not exist.
DO $$ BEGIN
  UPDATE ot_rooms r SET branch_id = sub.branch_id
  FROM (
    SELECT ob.ot_room_id AS room_id,
           MIN(p.registration_branch_id) AS branch_id,
           COUNT(DISTINCT p.registration_branch_id) AS n
    FROM ot_bookings ob
    JOIN patients p ON p.id = ob.patient_id
    WHERE p.registration_branch_id IS NOT NULL
    GROUP BY ob.ot_room_id
  ) sub
  WHERE r.id = sub.room_id AND r.branch_id IS NULL AND sub.n = 1;
EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
END $$;

-- Step 2: single-branch fallback.
DO $$
DECLARE only_branch INTEGER;
BEGIN
  IF (SELECT COUNT(*) FROM auth_branches WHERE is_active = true) = 1 THEN
    SELECT id INTO only_branch FROM auth_branches WHERE is_active = true ORDER BY id ASC LIMIT 1;
    UPDATE ot_rooms SET branch_id = only_branch WHERE branch_id IS NULL;
  END IF;
END $$;

-- Step 3: promote to NOT NULL once every row carries a branch.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM ot_rooms WHERE branch_id IS NULL) THEN
    ALTER TABLE ot_rooms ALTER COLUMN branch_id SET NOT NULL;
  END IF;
END $$;
