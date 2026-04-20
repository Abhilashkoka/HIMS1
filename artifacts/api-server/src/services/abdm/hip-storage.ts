/**
 * ABDM HIP persistence layer (Phase 3 batch 3b).
 *
 * Stores consent artefacts, link requests, and health-information requests
 * via raw SQL `CREATE TABLE IF NOT EXISTS` — same pattern as the other
 * bootstrap services in this codebase, so a fresh DB or a Drizzle-only
 * environment both work without migrations.
 *
 * Tables:
 *   abdm_link_requests     — care-context link tokens (init → confirm)
 *   abdm_consent_artefacts — consent objects pushed by ABDM CM
 *   abdm_data_requests     — incoming health-information requests + status
 */

import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

let bootstrapped = false;

export async function bootstrapAbdmHipTables(): Promise<void> {
  if (bootstrapped) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS abdm_link_requests (
      id              SERIAL PRIMARY KEY,
      reference_id    VARCHAR(64) UNIQUE NOT NULL,
      transaction_id  VARCHAR(64),
      patient_id      INTEGER REFERENCES patients(id),
      abha_id         VARCHAR(64),
      requester_type  VARCHAR(32),
      requester_id    VARCHAR(128),
      auth_mode       VARCHAR(32),
      otp_link_token  VARCHAR(128),
      status          VARCHAR(32) NOT NULL DEFAULT 'init',
      payload         JSONB,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      confirmed_at    TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_abdm_link_patient ON abdm_link_requests(patient_id);
    CREATE INDEX IF NOT EXISTS idx_abdm_link_status ON abdm_link_requests(status);
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS abdm_consent_artefacts (
      id              SERIAL PRIMARY KEY,
      consent_id      VARCHAR(64) UNIQUE NOT NULL,
      patient_id      INTEGER REFERENCES patients(id),
      abha_id         VARCHAR(64),
      hi_types        TEXT[],
      hiu_id          VARCHAR(128),
      hiu_name        VARCHAR(255),
      purpose_code    VARCHAR(64),
      purpose_text    VARCHAR(255),
      from_date       TIMESTAMPTZ,
      to_date         TIMESTAMPTZ,
      data_erase_at   TIMESTAMPTZ,
      status          VARCHAR(32) NOT NULL DEFAULT 'GRANTED',
      raw_artefact    JSONB NOT NULL,
      received_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      revoked_at      TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_abdm_consent_patient ON abdm_consent_artefacts(patient_id);
    CREATE INDEX IF NOT EXISTS idx_abdm_consent_status ON abdm_consent_artefacts(status);
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS abdm_data_requests (
      id                 SERIAL PRIMARY KEY,
      transaction_id     VARCHAR(64) UNIQUE NOT NULL,
      consent_id         VARCHAR(64),
      hi_request_id      VARCHAR(64),
      data_push_url      TEXT,
      key_material       JSONB,
      status             VARCHAR(32) NOT NULL DEFAULT 'received',
      bundle_count       INTEGER DEFAULT 0,
      error_text         TEXT,
      received_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      delivered_at       TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_abdm_data_status ON abdm_data_requests(status);
    CREATE INDEX IF NOT EXISTS idx_abdm_data_consent ON abdm_data_requests(consent_id);
  `);
  // Forward-additive columns introduced after table was first created in
  // earlier dev runs. Safe to re-run.
  await db.execute(sql`
    ALTER TABLE abdm_data_requests
      ADD COLUMN IF NOT EXISTS requested_from TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS requested_to   TIMESTAMPTZ
  `);
  bootstrapped = true;
  console.log("[ABDM-HIP] Tables bootstrapped");
}
