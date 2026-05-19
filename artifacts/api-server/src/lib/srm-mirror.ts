import { db } from "@workspace/db";
import { sql } from "drizzle-orm";
import { logger } from "./logger";

const padId = (id: number) => String(id).padStart(5, "0");

export const labMirrorCode = (id: number) => `SVC/LAB/MIRROR/${padId(id)}`;
export const radMirrorCode = (id: number) => `SVC/RAD/MIRROR/${padId(id)}`;

export async function mirrorLabTestToSrm(testId: number): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO service_rate_master (
        org_id, service_code, service_name, department, service_type,
        base_rate, is_active, effective_from
      )
      SELECT 1, ${labMirrorCode(testId)}, name, department, 'investigation',
             price, is_active, CURRENT_DATE
      FROM path_test_master WHERE id = ${testId}
      ON CONFLICT (service_code) DO UPDATE SET
        service_name = EXCLUDED.service_name,
        department   = EXCLUDED.department,
        base_rate    = EXCLUDED.base_rate,
        is_active    = EXCLUDED.is_active,
        updated_at   = NOW()
    `);
  } catch (err) {
    logger.error({ err, testId }, "[srm-mirror] failed to mirror lab test to SRM");
  }
}

export async function mirrorRadInvestigationToSrm(investigationId: number): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO service_rate_master (
        org_id, service_code, service_name, department, service_type,
        base_rate, is_active, effective_from
      )
      SELECT COALESCE(org_id, 1), ${radMirrorCode(investigationId)},
             investigation_name, COALESCE(modality, 'radiology'), 'investigation',
             base_price, COALESCE(is_active, true), CURRENT_DATE
      FROM investigation_master WHERE id = ${investigationId}
      ON CONFLICT (service_code) DO UPDATE SET
        service_name = EXCLUDED.service_name,
        department   = EXCLUDED.department,
        base_rate    = EXCLUDED.base_rate,
        is_active    = EXCLUDED.is_active,
        updated_at   = NOW()
    `);
  } catch (err) {
    logger.error({ err, investigationId }, "[srm-mirror] failed to mirror radiology investigation to SRM");
  }
}
