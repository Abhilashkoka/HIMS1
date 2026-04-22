import { Router, type Request, type Response } from "express";
import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import {
  AI_ZONES,
  AI_ZONE_LABELS,
  getAiSettings,
  upsertAiSettings,
  isAiEnabled,
  explainDemandForecast,
  detectAnomalies,
  validateIndent,
  scoreVendor,
  processNlQuery,
  generateDailyNarrative,
  checkDrugInteractions,
  analyzeExpiryRisk,
  getAiDashboardStats,
} from "../services/inventory-ai";
import { pool } from "@workspace/db";

const router = Router();

router.get("/inventory/ai/zones", requireAuth, requireRbac("inventory",null,null,"view"), (_req: Request, res: Response) => {
  res.json(
    AI_ZONES.map((z) => ({ id: z, label: AI_ZONE_LABELS[z] }))
  );
});

router.get("/inventory/ai/settings", requireAuth, requireRbac("inventory",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    let scope = (req.query.scope as string) || "org";
    const queryScopeId = parseInt(req.query.scopeId as string);
    let scopeId: number;
    if (Number.isFinite(queryScopeId) && queryScopeId > 0) {
      scopeId = queryScopeId;
    } else if (scope === "org") {
      if (typeof u?.orgId !== "number") {
        res.status(403).json({ error: "User has no organization assignment" });
        return;
      }
      scopeId = u.orgId;
    } else {
      if (typeof u?.branchId !== "number") {
        res.status(400).json({ error: "branch scope requires a branchId" });
        return;
      }
      scopeId = u.branchId;
    }
    if (u.role === "branch_admin" || u.role === "branch") {
      scope = "branch";
      scopeId = typeof u.branchId === "number" ? u.branchId : scopeId;
    }

    let settings = await getAiSettings(scope as "org" | "branch", scopeId);
    if (!settings) {
      settings = {
        scope,
        scope_id: scopeId,
        master_enabled: false,
        ...Object.fromEntries(AI_ZONES.map((z) => [z, true])),
      };
    }
    res.json(settings);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.put("/inventory/ai/settings", requireAuth, requireRbac("inventory",null,null,"edit"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    if (!["admin", "super_admin", "org_admin", "branch_admin"].includes(u.role)) {
      res.status(403).json({ error: "Only admins can change AI settings" });
      return;
    }

    const { scope, scopeId, ...settings } = req.body;
    let finalScope = scope || "org";
    let finalScopeId: number;
    if (scopeId != null && Number.isFinite(Number(scopeId)) && Number(scopeId) > 0) {
      finalScopeId = Number(scopeId);
    } else if (finalScope === "org") {
      if (typeof u?.orgId !== "number") {
        res.status(403).json({ error: "User has no organization assignment" });
        return;
      }
      finalScopeId = u.orgId;
    } else {
      if (typeof u?.branchId !== "number") {
        res.status(400).json({ error: "branch scope requires a branchId" });
        return;
      }
      finalScopeId = u.branchId;
    }

    if (u.role === "branch_admin" && finalScope === "org") {
      res.status(403).json({ error: "Branch admins can only modify branch-level settings" });
      return;
    }
    if (u.role === "branch_admin" && finalScope === "branch" && Number(finalScopeId) !== Number(u.branchId)) {
      res.status(403).json({ error: "Branch admins can only modify their own branch settings" });
      return;
    }

    const result = await upsertAiSettings(finalScope, finalScopeId, settings, u.userId);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/inventory/ai/settings/all-branches", requireAuth, requireRbac("inventory",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const { rows: branches } = await pool.query(
      `SELECT b.id, b.name, b.code, b.is_active,
              s.master_enabled, s.demand_forecast, s.anomaly_detection,
              s.indent_validation, s.vendor_scoring, s.nl_query,
              s.daily_narrative, s.drug_interaction, s.expiry_risk
       FROM auth_branches b
       LEFT JOIN inv_ai_settings s ON s.scope = 'branch' AND s.scope_id = b.id
       WHERE b.is_active = true
       ORDER BY b.name`
    );
    res.json(branches);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/inventory/ai/status", requireAuth, requireRbac("inventory",null,null,"view"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    if (typeof u?.orgId !== "number") {
      res.status(403).json({ error: "User has no organization assignment" });
      return;
    }
    const branchId = u.branchId || null;
    const statuses: Record<string, boolean> = {};
    for (const zone of AI_ZONES) {
      statuses[zone] = await isAiEnabled(zone, branchId);
    }
    const orgSettings = await getAiSettings("org", u.orgId);
    res.json({
      org_master_enabled: orgSettings?.master_enabled || false,
      zones: statuses,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/inventory/ai/demand-forecast", requireAuth, requireRbac("inventory",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    const enabled = await isAiEnabled("demand_forecast", u.branchId);
    if (!enabled) { res.status(403).json({ error: "AI demand forecast is disabled" }); return; }
    const result = await explainDemandForecast(req.body);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/inventory/ai/anomaly-detect", requireAuth, requireRbac("inventory",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    const enabled = await isAiEnabled("anomaly_detection", u.branchId);
    if (!enabled) { res.status(403).json({ error: "AI anomaly detection is disabled" }); return; }
    const result = await detectAnomalies(req.body.transactions || []);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/inventory/ai/validate-indent", requireAuth, requireRbac("inventory",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    const enabled = await isAiEnabled("indent_validation", u.branchId);
    if (!enabled) { res.status(403).json({ error: "AI indent validation is disabled" }); return; }
    const result = await validateIndent(req.body.indent_lines || [], req.body.current_stock || []);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/inventory/ai/vendor-score", requireAuth, requireRbac("inventory",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    const enabled = await isAiEnabled("vendor_scoring", u.branchId);
    if (!enabled) { res.status(403).json({ error: "AI vendor scoring is disabled" }); return; }
    const result = await scoreVendor(req.body);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/inventory/ai/nl-query", requireAuth, requireRbac("inventory",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    const enabled = await isAiEnabled("nl_query", u.branchId);
    if (!enabled) { res.status(403).json({ error: "AI natural language query is disabled" }); return; }
    const { question } = req.body;
    if (!question) { res.status(400).json({ error: "question is required" }); return; }
    const result = await processNlQuery(question);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/inventory/ai/daily-narrative", requireAuth, requireRbac("inventory",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    const enabled = await isAiEnabled("daily_narrative", u.branchId);
    if (!enabled) { res.status(403).json({ error: "AI daily narrative is disabled" }); return; }
    const result = await generateDailyNarrative(req.body);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/inventory/ai/drug-interactions", requireAuth, requireRbac("inventory",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    const enabled = await isAiEnabled("drug_interaction", u.branchId);
    if (!enabled) { res.status(403).json({ error: "AI drug interaction check is disabled" }); return; }
    const result = await checkDrugInteractions(req.body.medicines || []);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/inventory/ai/expiry-risk", requireAuth, requireRbac("inventory",null,null,"create"), async (req: Request, res: Response) => {
  try {
    const u = req.user as any;
    const enabled = await isAiEnabled("expiry_risk", u.branchId);
    if (!enabled) { res.status(403).json({ error: "AI expiry risk analysis is disabled" }); return; }
    const result = await analyzeExpiryRisk(req.body.batches || []);
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/inventory/ai/dashboard-stats", requireAuth, requireRbac("inventory",null,null,"view"), async (_req: Request, res: Response) => {
  try {
    const stats = await getAiDashboardStats();
    res.json(stats);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;
