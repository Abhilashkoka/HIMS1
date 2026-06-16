import { Router, type Request, type Response } from "express";
import { requireAuth, requirePermission } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { pool } from "@workspace/db";

const router = Router();
const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";

function branchFilter(req: Request, alias = "", paramOffset = 1) {
  const u = (req as any).user;
  if (!u || u.role === "org_admin" || u.role === "super_admin") return { clause: "1=1", params: [], nextParam: paramOffset };
  const col = alias ? `${alias}.branch_id` : "branch_id";
  return { clause: `${col} = $${paramOffset}`, params: [u.branchId], nextParam: paramOffset + 1 };
}

router.post("/opd/prescriptions/ai-check", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { patient_id, medications, diagnosis, visit_id } = req.body;
    const patient = await pool.query(
      "SELECT id, first_name, last_name, date_of_birth, gender, known_allergies, chronic_conditions FROM patients WHERE id = $1",
      [patient_id]
    );
    if (!patient.rows[0]) return res.status(404).json({ error: "Patient not found" });
    const p = patient.rows[0];
    const age = p.date_of_birth ? Math.floor((Date.now() - new Date(p.date_of_birth).getTime()) / 31557600000) : null;

    let aiResult: any = null;
    try {
      const aiResp = await fetch(`${AI_SERVICE_URL}/ai/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          module: "pharmacy",
          task: "drug_analysis",
          patient_context: {
            age: age || "Unknown",
            gender: p.gender || "",
            chronic_conditions: p.chronic_conditions || [],
            known_allergies: p.known_allergies || []
          },
          clinical_context: {
            new_prescription: medications,
            diagnosis: diagnosis
          },
          patient_id,
          entity_type: "prescription",
          entity_id: visit_id,
          user_id: (req as any).user?.id
        })
      });
      if (aiResp.ok) {
        const data: any = await aiResp.json();
        aiResult = data.result;
      }
    } catch {}

    const antibiotics = (medications || []).filter((m: any) => {
      const name = (m.drug_name || m.name || "").toLowerCase();
      const abxKeywords = ["amoxicillin", "azithromycin", "ciprofloxacin", "doxycycline",
        "cephalexin", "metronidazole", "levofloxacin", "amikacin", "ceftriaxone",
        "meropenem", "vancomycin", "clindamycin", "augmentin", "co-amoxiclav",
        "cefixime", "ofloxacin", "norfloxacin", "gentamicin", "penicillin"];
      return abxKeywords.some(k => name.includes(k));
    });

    const stewardshipAlerts: any[] = [];
    for (const abx of antibiotics) {
      stewardshipAlerts.push({
        antibiotic: abx.drug_name || abx.name,
        message: `Antibiotic prescribed: ${abx.drug_name || abx.name}. Ensure culture/sensitivity ordered if empirical therapy.`,
        severity: "info"
      });
    }

    return res.json({
      ai_analysis: aiResult,
      overall_safety: aiResult?.overall_safety || "unknown",
      interactions: aiResult?.interactions || [],
      contraindications: aiResult?.contraindications || [],
      dose_issues: aiResult?.dose_issues || [],
      allergy_conflicts: aiResult?.allergy_conflicts || [],
      stewardship_alerts: stewardshipAlerts,
      disclaimer: "AI supplement - does not replace clinical pharmacist review"
    });
  } catch (e: any) {
    return res.status(500).json({ error: e.message });
  }
});

router.get("/opd/prescription-templates", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { doctor_id, condition } = req.query;
    let where = "is_active = true";
    const params: any[] = [];
    let idx = 1;
    if (doctor_id) {
      where += ` AND (doctor_id = $${idx} OR doctor_id IS NULL)`;
      params.push(doctor_id);
      idx++;
    }
    const { rows } = await pool.query(
      `SELECT * FROM prescription_templates WHERE ${where} ORDER BY usage_count DESC`,
      params
    );

    let filtered = rows;
    if (condition) {
      const condLower = (condition as string).toLowerCase();
      filtered = rows.filter((t: any) => {
        const tags = t.condition_tags || [];
        return tags.some((tag: string) => tag.toLowerCase().includes(condLower)) ||
               t.template_name.toLowerCase().includes(condLower);
      });
    }
    res.json(filtered);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/prescription-templates", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { template_name, condition_tags, medications, doctor_id, shared_to_department, is_ai_learned } = req.body;
    const { rows } = await pool.query(`
      INSERT INTO prescription_templates (doctor_id, template_name, condition_tags, medications, shared_to_department, is_ai_learned)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING *
    `, [
      doctor_id || (req as any).user?.id, template_name,
      JSON.stringify(condition_tags || []), JSON.stringify(medications || []),
      shared_to_department || false, is_ai_learned || false
    ]);
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/opd/prescription-templates/:id/use", requireAuth, requireRbac("opd",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const { rows } = await pool.query(
      "UPDATE prescription_templates SET usage_count = usage_count + 1 WHERE id = $1 RETURNING *",
      [req.params.id]
    );
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.delete("/opd/prescription-templates/:id", requireAuth, requireRbac("opd",null,null,"void"), async (req: Request, res: Response) => {
  try {
    await pool.query("UPDATE prescription_templates SET is_active = false WHERE id = $1", [req.params.id]);
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/opd/antibiotic-stewardship/log", requireAuth, requireRbac("opd",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const { prescription_item_id, visit_id, patient_id, antibiotic_name, diagnosis,
            ai_appropriate, ai_reasoning, ai_alternative_suggested,
            prescribing_justified, justification_reason } = req.body;
    const doctorId = (req as any).user?.id;
    const { rows } = await pool.query(`
      INSERT INTO antibiotic_stewardship_log (
        prescription_item_id, visit_id, patient_id, doctor_id,
        antibiotic_name, diagnosis, ai_appropriate, ai_reasoning,
        ai_alternative_suggested, prescribing_justified, justification_reason
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *
    `, [
      prescription_item_id, visit_id, patient_id, doctorId,
      antibiotic_name, diagnosis, ai_appropriate, ai_reasoning,
      ai_alternative_suggested, prescribing_justified, justification_reason
    ]);
    res.json(rows[0]);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/opd/antibiotic-stewardship/report", requireAuth, requireRbac("opd",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { rows: summary } = await pool.query(`
      SELECT COUNT(*) as total,
        COUNT(*) FILTER (WHERE ai_appropriate = true) as appropriate,
        COUNT(*) FILTER (WHERE ai_appropriate = false) as inappropriate,
        COUNT(*) FILTER (WHERE prescribing_justified = true) as justified_overrides
      FROM antibiotic_stewardship_log
      WHERE created_at > NOW() - INTERVAL '30 days'
    `);
    const { rows: byAntibiotic } = await pool.query(`
      SELECT antibiotic_name, COUNT(*) as count,
        COUNT(*) FILTER (WHERE ai_appropriate = true) as appropriate_count
      FROM antibiotic_stewardship_log
      WHERE created_at > NOW() - INTERVAL '30 days'
      GROUP BY antibiotic_name ORDER BY count DESC LIMIT 20
    `);
    res.json({ summary: summary[0], by_antibiotic: byAntibiotic });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
