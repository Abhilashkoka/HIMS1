import { pool } from "@workspace/db";
import { bootstrapAiSettings } from "./inventory-ai";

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

      CREATE INDEX IF NOT EXISTS idx_ai_log_module ON ai_interaction_log(module, task);
      CREATE INDEX IF NOT EXISTS idx_ai_log_patient ON ai_interaction_log(patient_id);
      CREATE INDEX IF NOT EXISTS idx_ai_log_org ON ai_interaction_log(org_id, branch_id);
      CREATE INDEX IF NOT EXISTS idx_ai_log_created ON ai_interaction_log(created_at);
      CREATE INDEX IF NOT EXISTS idx_ai_log_status ON ai_interaction_log(status);
    `);
    console.log("[AI Hub] ai_interaction_log table bootstrapped");
  } catch (e: any) {
    console.error("[AI Hub] Bootstrap error:", e.message);
  }

  await bootstrapAiSettings();
}
