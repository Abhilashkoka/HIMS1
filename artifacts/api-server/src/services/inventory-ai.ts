import { pool } from "@workspace/db";

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";
const DEFAULT_TIMEOUT_MS = 30000;

export const AI_ZONES = [
  "demand_forecast",
  "anomaly_detection",
  "indent_validation",
  "vendor_scoring",
  "nl_query",
  "daily_narrative",
  "drug_interaction",
  "expiry_risk",
] as const;
export type AiZone = (typeof AI_ZONES)[number];

export const AI_ZONE_LABELS: Record<AiZone, string> = {
  demand_forecast: "Demand Forecast Explainer",
  anomaly_detection: "Anomaly Detection",
  indent_validation: "Smart Indent Validation",
  vendor_scoring: "Vendor AI Scoring",
  nl_query: "Natural Language Query",
  daily_narrative: "Daily Narrative Briefing",
  drug_interaction: "Drug Interaction Check",
  expiry_risk: "Expiry Risk Analysis",
};

export async function bootstrapAiSettings(): Promise<void> {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS inv_ai_settings (
        id SERIAL PRIMARY KEY,
        scope VARCHAR(10) NOT NULL DEFAULT 'org',
        scope_id INT NOT NULL DEFAULT 1,
        master_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        demand_forecast BOOLEAN NOT NULL DEFAULT TRUE,
        anomaly_detection BOOLEAN NOT NULL DEFAULT TRUE,
        indent_validation BOOLEAN NOT NULL DEFAULT TRUE,
        vendor_scoring BOOLEAN NOT NULL DEFAULT TRUE,
        nl_query BOOLEAN NOT NULL DEFAULT TRUE,
        daily_narrative BOOLEAN NOT NULL DEFAULT TRUE,
        drug_interaction BOOLEAN NOT NULL DEFAULT TRUE,
        expiry_risk BOOLEAN NOT NULL DEFAULT TRUE,
        updated_by INT,
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(scope, scope_id)
      );

      CREATE INDEX IF NOT EXISTS idx_inv_ai_settings_scope
        ON inv_ai_settings(scope, scope_id);

      INSERT INTO inv_ai_settings (scope, scope_id, master_enabled)
      VALUES ('org', 1, FALSE)
      ON CONFLICT (scope, scope_id) DO NOTHING;
    `);
    console.log("[InvAI] Settings table bootstrapped");
  } catch (e: any) {
    console.error("[InvAI] Bootstrap error:", e.message);
  }
}

export async function getAiSettings(scope: "org" | "branch", scopeId: number): Promise<any> {
  const { rows } = await pool.query(
    `SELECT * FROM inv_ai_settings WHERE scope = $1 AND scope_id = $2`,
    [scope, scopeId]
  );
  return rows[0] || null;
}

export async function upsertAiSettings(
  scope: "org" | "branch",
  scopeId: number,
  settings: Record<string, any>,
  userId?: number
): Promise<any> {
  const zones = AI_ZONES.filter((z) => settings[z] !== undefined);
  const masterEnabled = settings.master_enabled;

  const setClauses: string[] = [];
  const params: any[] = [scope, scopeId];
  let paramIdx = 3;

  if (masterEnabled !== undefined) {
    setClauses.push(`master_enabled = $${paramIdx}`);
    params.push(masterEnabled);
    paramIdx++;
  }
  for (const z of zones) {
    setClauses.push(`${z} = $${paramIdx}`);
    params.push(settings[z]);
    paramIdx++;
  }
  if (userId) {
    setClauses.push(`updated_by = $${paramIdx}`);
    params.push(userId);
    paramIdx++;
  }
  setClauses.push("updated_at = NOW()");

  const insertMasterParam = `$${paramIdx}`;
  params.push(masterEnabled !== undefined ? !!masterEnabled : false);
  paramIdx++;

  const { rows } = await pool.query(
    `INSERT INTO inv_ai_settings (scope, scope_id, master_enabled)
     VALUES ($1, $2, ${insertMasterParam})
     ON CONFLICT (scope, scope_id)
     DO UPDATE SET ${setClauses.join(", ")}
     RETURNING *`,
    params
  );
  return rows[0];
}

export async function isAiEnabled(zone: AiZone, branchId?: number | null): Promise<boolean> {
  const { rows: orgRows } = await pool.query(
    `SELECT master_enabled, ${zone} FROM inv_ai_settings WHERE scope = 'org' AND scope_id = 1`
  );
  const orgSettings = orgRows[0];
  if (!orgSettings || !orgSettings.master_enabled) return false;
  if (!orgSettings[zone]) return false;

  if (branchId && branchId > 0) {
    const { rows: branchRows } = await pool.query(
      `SELECT master_enabled, ${zone} FROM inv_ai_settings WHERE scope = 'branch' AND scope_id = $1`,
      [branchId]
    );
    const branchSettings = branchRows[0];
    if (branchSettings) {
      if (!branchSettings.master_enabled) return false;
      if (!branchSettings[zone]) return false;
    }
  }
  return true;
}

async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function extractJson(text: string): any | null {
  const str = String(text).trim();

  const fenceMatch = str.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (fenceMatch && fenceMatch[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      console.log("[callAiService] Failed to parse JSON from code fence:", fenceMatch[1].substring(0, 200));
    }
  }

  try {
    return JSON.parse(str);
  } catch {}

  const braceStart = str.indexOf("{");
  const braceEnd = str.lastIndexOf("}");
  if (braceStart !== -1 && braceEnd > braceStart) {
    try {
      return JSON.parse(str.substring(braceStart, braceEnd + 1));
    } catch {
      console.log("[callAiService] Failed to parse extracted JSON object:", str.substring(braceStart, Math.min(braceStart + 200, braceEnd + 1)));
    }
  }

  console.log("[callAiService] Could not extract JSON from AI response:", str.substring(0, 300));
  return null;
}

async function callAiService(
  systemPrompt: string,
  userPrompt: string,
  jsonMode: boolean = true,
  temperature: number = 0.2
): Promise<{ content: string; parsed: any; latency_ms: number }> {
  const startTime = Date.now();
  try {
    const resp = await fetchWithTimeout(
      `${AI_SERVICE_URL}/ai/query`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "inventory",
          task: "custom",
          custom_prompt: `${systemPrompt}\n\n${userPrompt}`,
          temperature,
        }),
      },
      DEFAULT_TIMEOUT_MS
    );
    const latency = Date.now() - startTime;
    if (resp.ok) {
      const data = (await resp.json()) as any;
      const rawResult = data.result;
      let content: string;
      let parsed: any = null;
      if (rawResult && typeof rawResult === "object") {
        if (typeof rawResult.content === "string") {
          content = rawResult.content;
          if (jsonMode) parsed = extractJson(content);
        } else {
          parsed = jsonMode ? rawResult : null;
          content = JSON.stringify(rawResult);
        }
      } else {
        content = rawResult == null ? "" : String(rawResult);
        if (jsonMode && content) parsed = extractJson(content);
      }
      return { content, parsed, latency_ms: latency };
    }
    console.log("[callAiService] Non-OK response:", resp.status);
    return { content: "", parsed: null, latency_ms: Date.now() - startTime };
  } catch (e: any) {
    console.log("[callAiService] Error:", e.message);
    return { content: "", parsed: null, latency_ms: Date.now() - startTime };
  }
}

export async function explainDemandForecast(forecastData: {
  item_name: string;
  current_stock: number;
  predicted_qty_30d: number;
  historical_avg_30d: number;
  reorder_level: number;
}): Promise<any> {
  const prompt = `Analyze this hospital inventory forecast data.
Explain in 3-4 plain sentences WHY this item's predicted consumption differs from historical average.

Item: ${forecastData.item_name}
Current Stock: ${forecastData.current_stock} units
Historical 30-day avg consumption: ${forecastData.historical_avg_30d}
Predicted 30-day consumption: ${forecastData.predicted_qty_30d}
Reorder Level: ${forecastData.reorder_level}

Respond in JSON:
{
  "explanation": "plain language explanation",
  "key_drivers": ["driver1", "driver2"],
  "recommended_action": "specific action for manager",
  "days_of_stock_remaining": <number>,
  "urgency": "critical|high|medium|low"
}`;

  return callAiService(
    "You are an AI assistant for hospital inventory management. Always respond in valid JSON. Be concise and clinically responsible.",
    prompt
  );
}

export async function detectAnomalies(transactions: any[]): Promise<any> {
  const prompt = `Analyze these hospital procurement transactions for anomalies.
Look for: price spikes, split POs, new vendor favoritism, duplicate orders, quantity mismatches.

Transactions (${transactions.length}):
${JSON.stringify(transactions.slice(0, 50), null, 2)}

Respond in JSON:
{
  "anomalies": [
    {
      "type": "price_spike|split_po|new_vendor|preferred_vendor|duplicate_po|quantity_mismatch",
      "severity": "critical|high|medium|low",
      "description": "brief description",
      "evidence": "specific numbers",
      "recommended_action": "what to do"
    }
  ],
  "risk_score": 0,
  "flagged_count": 0,
  "clean_count": 0,
  "summary": "one line summary"
}`;

  return callAiService(
    "You are a hospital procurement fraud detection specialist. Analyze for anomalies. Respond in valid JSON only.",
    prompt
  );
}

export async function validateIndent(indentLines: any[], currentStock: any[]): Promise<any> {
  const prompt = `Validate these hospital department indent (requisition) items.
Check for over-requisition, stock availability, and clinical appropriateness.

Indent lines:
${JSON.stringify(indentLines.slice(0, 30), null, 2)}

Current stock levels:
${JSON.stringify(currentStock.slice(0, 30), null, 2)}

Flag if: requested > 3x historical average
         OR requested > 80% of available stock

Respond in JSON:
{
  "line_flags": [
    {
      "item_name": "string",
      "status": "ok|flagged|warning",
      "reason": "if flagged, why",
      "suggested_qty": 0,
      "stock_status": "ok|low|critical"
    }
  ],
  "overall_risk": "low|medium|high",
  "has_blocking_issue": false,
  "summary": "one line summary"
}`;

  return callAiService(
    "You are a hospital inventory validation AI. Check indent quantities against stock and historical usage. Respond in valid JSON.",
    prompt
  );
}

export async function scoreVendor(vendorData: any): Promise<any> {
  const prompt = `Score this hospital vendor based on their performance metrics.

Vendor: ${vendorData.name}
Total deliveries: ${vendorData.total_deliveries || 0}
On-time deliveries: ${vendorData.on_time || 0}
Quality rejections: ${vendorData.rejections || 0}
Average lead time: ${vendorData.avg_lead_time || 0} days
Invoice accuracy: ${vendorData.invoice_accuracy || "N/A"}
Active contracts: ${vendorData.active_contracts || 0}

Respond in JSON:
{
  "composite_score": 0,
  "grade": "A|B|C|D|F",
  "summary": "2-sentence assessment",
  "risk_flags": ["flag1"],
  "strengths": ["strength1"],
  "recommendation": "continue|monitor|review|avoid",
  "recommendation_reason": "one sentence"
}`;

  return callAiService(
    "You are a hospital procurement vendor evaluation AI. Score vendors objectively. Respond in valid JSON.",
    prompt
  );
}

export async function processNlQuery(question: string): Promise<any> {
  const schemaContext = `Database tables for hospital inventory (PostgreSQL):
inv_items(id, item_code, name, generic_name, category_id, unit_of_measure, reorder_level, max_level, min_level, unit_cost, mrp, is_active, item_type)
inv_categories(id, name, parent_id)
inv_stock_balance(id, item_id, branch_id, batch_no, expiry_date, current_qty, unit_cost, wac_value, last_updated)
inv_stock_ledger(id, item_id, branch_id, txn_type, qty, balance_after, ref_type, ref_id, txn_date)
inv_purchase_orders(id, po_number, vendor_id, po_date, total_amount, status, branch_id)
inv_po_items(id, purchase_order_id, item_id, quantity, unit_price, total_price)
inv_vendors(id, name, contact_person, phone, email, is_active)
inv_indents(id, indent_number, branch_id, requested_by, request_date, status, priority)
inv_indent_items(id, indent_id, item_id, requested_qty, approved_qty)
inv_grn(id, grn_number, purchase_order_id, grn_date, status)
inv_grn_items(id, grn_id, item_id, batch_no, expiry_date, received_qty, accepted_qty, unit_cost)

IMPORTANT NOTES:
- There is NO "reserved_qty" column. Use current_qty in inv_stock_balance.
- Expiry dates live on inv_stock_balance.expiry_date (per batch). For "expiring in N days" filter: expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + INTERVAL 'N days' AND current_qty > 0.
- For low stock: JOIN inv_items i with aggregated SUM(current_qty) from inv_stock_balance grouped by item_id, then compare to i.reorder_level.
- Use only the columns and tables listed above. Do NOT invent columns.

RULES:
1. Only SELECT statements allowed
2. Never DROP, DELETE, UPDATE, INSERT, TRUNCATE, ALTER
3. Limit results to 100 rows unless specific count asked
4. Use proper JOIN syntax
5. Always alias tables for clarity`;

  const prompt = `${schemaContext}

Hospital staff question: "${question}"

Convert this to a PostgreSQL SELECT query.
Respond in JSON:
{
  "sql": "SELECT ...",
  "description": "what this query does",
  "chart_type": "table|bar|line|pie|none",
  "is_valid": true,
  "error": null
}`;

  const result = await callAiService(
    "You are a hospital inventory NL-to-SQL AI. Convert natural language to safe SELECT queries. Respond in valid JSON.",
    prompt
  );

  if (result.parsed?.is_valid && result.parsed?.sql) {
    const sql = result.parsed.sql.trim().toUpperCase();
    if (!sql.startsWith("SELECT") || /DROP|DELETE|UPDATE|INSERT|TRUNCATE|ALTER/.test(sql)) {
      return { ...result, parsed: { ...result.parsed, is_valid: false, error: "Unsafe query blocked" } };
    }

    try {
      const { rows } = await pool.query(result.parsed.sql);
      return {
        ...result,
        parsed: {
          ...result.parsed,
          results: rows.slice(0, 100),
          row_count: rows.length,
        },
      };
    } catch (dbErr: any) {
      return {
        ...result,
        parsed: { ...result.parsed, results: [], error: `Query error: ${dbErr.message}` },
      };
    }
  }

  if (!result.parsed) {
    return {
      ...result,
      parsed: {
        is_valid: false,
        error: "Could not parse AI response",
        raw_content: result.content || null,
      },
    };
  }

  if (!result.parsed.is_valid || !result.parsed.sql) {
    return {
      ...result,
      parsed: {
        ...result.parsed,
        is_valid: false,
        error: result.parsed.error || "AI could not generate a valid query",
        raw_content: result.parsed.raw_content || result.content || null,
      },
    };
  }

  return result;
}

export async function generateDailyNarrative(stockSummary: any): Promise<any> {
  const prompt = `Generate a professional morning briefing narrative for the hospital Stores Head.

Inventory Data:
${JSON.stringify(stockSummary, null, 2)}

Format as 3-4 short paragraphs:
  Para 1: Overall stock health summary
  Para 2: Critical items needing immediate action
  Para 3: Risk alerts and vendor issues
  Para 4 (if any): Positive trends

Use specific amounts and item names where available.
Tone: professional, direct, actionable.
Length: 150-200 words maximum.`;

  return callAiService(
    "You are the HIMS Inventory AI generating a daily morning briefing for hospital management. Write clearly and professionally.",
    prompt,
    false,
    0.3
  );
}

export async function checkDrugInteractions(medicines: any[]): Promise<any> {
  if (medicines.length < 2) {
    return { content: "", parsed: { interactions: [], safe: true }, latency_ms: 0 };
  }

  const prompt = `Analyze these medicines being indented together from hospital pharmacy inventory.
Check for clinically significant interactions.

Medicines:
${medicines.map((d: any, i: number) => `${i + 1}. ${d.name || d.item_name} (${d.generic_name || "N/A"}) - ${d.dose_form || d.unit_of_measure || "N/A"}`).join("\n")}

Respond in JSON:
{
  "interactions": [
    {
      "drug_a": "name",
      "drug_b": "name",
      "severity": "major|moderate|minor",
      "description": "clinical description",
      "recommendation": "action for pharmacist"
    }
  ],
  "safe_to_dispense": true,
  "clinical_notes": "overall assessment",
  "requires_physician_review": false
}

Only flag clinically significant interactions. Do not flag theoretical or rare interactions.`;

  return callAiService(
    "You are a medical AI specialist. Analyze medicines for drug interactions. Be clinically responsible. Respond in valid JSON.",
    prompt
  );
}

export async function analyzeExpiryRisk(batches: any[]): Promise<any> {
  const prompt = `Analyze these hospital inventory batches for expiry risk.

Batches near expiry:
${JSON.stringify(batches.slice(0, 30), null, 2)}

For each batch, recommend an action and estimate waste risk.

Respond in JSON:
{
  "risk_items": [
    {
      "item_name": "string",
      "batch_number": "string",
      "days_to_expiry": 0,
      "risk_score": 0,
      "recommended_action": "use_first|transfer|return_vendor|dispose",
      "waste_value_estimate": 0,
      "clinical_note": "if medicine, any clinical context"
    }
  ],
  "total_at_risk_value": 0,
  "critical_count": 0,
  "summary": "one line summary"
}`;

  return callAiService(
    "You are a hospital inventory expiry risk AI. Analyze batch expiry dates and recommend actions. Respond in valid JSON.",
    prompt
  );
}

export async function getAiDashboardStats(): Promise<any> {
  try {
    const { rows: settings } = await pool.query(
      `SELECT * FROM inv_ai_settings ORDER BY scope, scope_id`
    );
    const { rows: recentLogs } = await pool.query(
      `SELECT module, task, status, COUNT(*) as cnt, AVG(latency_ms)::int as avg_latency
       FROM ai_interaction_log
       WHERE module = 'inventory' AND created_at > NOW() - INTERVAL '24 hours'
       GROUP BY module, task, status
       ORDER BY cnt DESC
       LIMIT 20`
    );
    return { settings, recent_activity: recentLogs };
  } catch {
    return { settings: [], recent_activity: [] };
  }
}
