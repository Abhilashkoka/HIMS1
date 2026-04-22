import { Router, type Request, type Response, type NextFunction } from "express";
import aiHub, { queryMedGemma, predictML, analyzeVision, updateInteractionAcceptance } from "../services/aiHub";
import { resolveRequestBranchScope, isBranchAllowed } from "../lib/branch-scope";

const router = Router();

router.use((req: Request, res: Response, next: NextFunction) => {
  if (!(req as any).user) { next(); return; }
  const scope = resolveRequestBranchScope(req);
  if (scope === null) { next(); return; }
  if (scope.length === 0) { next(); return; }
  if (req.body && typeof req.body === "object") {
    const provided = req.body.branch_id;
    if (provided != null && provided !== "" && !isBranchAllowed(scope, Number(provided))) {
      res.status(403).json({ error: "Branch not allowed" });
      return;
    }
    req.body.branch_id = provided ?? scope[0];
  }
  next();
});

const ML_SERVICE_URL = process.env.ML_SERVICE_URL || "http://localhost:8001";
const VISION_SERVICE_URL = process.env.VISION_SERVICE_URL || "http://localhost:8002";

router.get("/ai/services/health", async (_req: Request, res: Response) => {
  const health = await aiHub.checkAllServicesHealth();
  res.json(health);
});

router.post("/ml/predict", async (req: Request, res: Response) => {
  try {
    const { model, features, org_id, branch_id, patient_id } = req.body;
    if (!model || !features) {
      res.status(400).json({ error: "model and features are required" });
      return;
    }
    const result = await predictML({ model, features, org_id, branch_id, patient_id });
    if (result.status !== "success") {
      res.status(503).json({ error: result.error, status: result.status });
      return;
    }
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/ml/health", async (_req: Request, res: Response) => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(`${ML_SERVICE_URL}/health`, { signal: controller.signal });
    clearTimeout(timer);
    const data = await resp.json();
    res.json({ status: "connected", ml_service: data });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

router.post("/vision/wound/analyze", async (req: Request, res: Response) => {
  try {
    const result = await analyzeVision({
      endpoint: "/wound/analyze",
      image_data: req.body.image_data,
      image_url: req.body.image_url,
      metadata: req.body.metadata,
      org_id: req.body.org_id,
      branch_id: req.body.branch_id,
      patient_id: req.body.patient_id,
    });
    if (result.status !== "success") {
      res.status(503).json({ error: result.error, status: result.status });
      return;
    }
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/vision/ocr/extract", async (req: Request, res: Response) => {
  try {
    const result = await analyzeVision({
      endpoint: "/ocr/extract",
      image_data: req.body.image_data,
      image_url: req.body.image_url,
      metadata: req.body.metadata,
      org_id: req.body.org_id,
      branch_id: req.body.branch_id,
      patient_id: req.body.patient_id,
    });
    if (result.status !== "success") {
      res.status(503).json({ error: result.error, status: result.status });
      return;
    }
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/vision/vitals/extract", async (req: Request, res: Response) => {
  try {
    const result = await analyzeVision({
      endpoint: "/vitals/extract",
      image_data: req.body.image_data,
      image_url: req.body.image_url,
      metadata: req.body.metadata,
      org_id: req.body.org_id,
      branch_id: req.body.branch_id,
      patient_id: req.body.patient_id,
    });
    if (result.status !== "success") {
      res.status(503).json({ error: result.error, status: result.status });
      return;
    }
    res.json(result);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/vision/health", async (_req: Request, res: Response) => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(`${VISION_SERVICE_URL}/health`, { signal: controller.signal });
    clearTimeout(timer);
    const data = await resp.json();
    res.json({ status: "connected", vision_service: data });
  } catch {
    res.status(503).json({ status: "unavailable" });
  }
});

router.post("/ai/interaction/:logId/feedback", async (req: Request, res: Response) => {
  try {
    const logId = parseInt(req.params.logId as string);
    if (isNaN(logId)) {
      res.status(400).json({ error: "Invalid log ID" });
      return;
    }
    const { accepted, edit_made } = req.body;
    if (typeof accepted !== "boolean") {
      res.status(400).json({ error: "accepted (boolean) is required" });
      return;
    }
    const user = (req as any).user;
    const orgId = user?.orgId ?? user?.org_id;
    if (typeof orgId !== "number") {
      res.status(403).json({ error: "User has no organization assignment" });
      return;
    }
    const branchId = user?.branchId || user?.branch_id;
    const userId = user?.id;
    await updateInteractionAcceptance(logId, accepted, edit_made, orgId, branchId, userId);
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/ai/opd/noshow-predict", async (req: Request, res: Response) => {
  try {
    const { patient_id, appointment_data, org_id, branch_id } = req.body;
    const result = await predictML({
      model: "noshow_prediction",
      features: { patient_id, ...appointment_data },
      org_id, branch_id, patient_id,
    });
    res.json({
      prediction: result.result,
      risk_score: result.result?.probability ?? null,
      risk_level: result.result?.risk_level ?? "unknown",
      factors: result.result?.factors ?? [],
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI prediction — does not replace clinical judgment",
    });
  } catch (e: any) {
    res.json({ prediction: null, risk_score: null, risk_level: "unknown", status: "unavailable" });
  }
});

router.post("/ai/opd/diagnosis-assist", async (req: Request, res: Response) => {
  try {
    const { patient_context, clinical_context, patient_id, visit_id, user_id, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "opd", task: "diagnosis_assist",
      patient_context, clinical_context,
      patient_id, entity_type: "visit", entity_id: visit_id,
      user_id, org_id, branch_id,
    });
    res.json({
      suggestions: result.result?.differential_diagnoses ?? result.result?.suggestions ?? [],
      ai_result: result.result,
      interaction_log_id: result.interaction_log_id,
      latency_ms: result.latency_ms,
      status: result.status,
      disclaimer: "AI draft — review and confirm before saving",
    });
  } catch {
    res.json({ suggestions: [], status: "unavailable" });
  }
});

router.post("/ai/opd/soap-generate", async (req: Request, res: Response) => {
  try {
    const { patient_context, clinical_context, patient_id, visit_id, user_id, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "opd", task: "soap_note",
      patient_context, clinical_context,
      patient_id, entity_type: "visit", entity_id: visit_id,
      user_id, org_id, branch_id,
    });
    res.json({
      soap_draft: result.result,
      interaction_log_id: result.interaction_log_id,
      latency_ms: result.latency_ms,
      status: result.status,
      disclaimer: "AI draft — review and confirm before saving",
    });
  } catch {
    res.json({ soap_draft: null, status: "unavailable" });
  }
});

router.post("/ai/opd/drug-check", async (req: Request, res: Response) => {
  try {
    const { patient_context, medications, diagnosis, patient_id, visit_id, user_id, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "pharmacy", task: "drug_analysis",
      patient_context,
      clinical_context: { new_prescription: medications, diagnosis },
      patient_id, entity_type: "prescription", entity_id: visit_id,
      user_id, org_id, branch_id,
    });
    res.json({
      analysis: result.result,
      interactions: result.result?.interactions ?? [],
      contraindications: result.result?.contraindications ?? [],
      dose_issues: result.result?.dose_issues ?? [],
      overall_safety: result.result?.overall_safety ?? "unknown",
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI supplement — does not replace clinical pharmacist review",
    });
  } catch {
    res.json({ analysis: null, interactions: [], status: "unavailable" });
  }
});

router.post("/ai/ipd/admission-predict", async (req: Request, res: Response) => {
  try {
    const { patient_id, admission_data, org_id, branch_id } = req.body;
    const losResult = await predictML({
      model: "length_of_stay",
      features: { patient_id, ...admission_data },
      org_id, branch_id, patient_id,
    });
    const readmissionResult = await predictML({
      model: "readmission_risk",
      features: { patient_id, ...admission_data },
      org_id, branch_id, patient_id,
    });
    res.json({
      length_of_stay: losResult.result,
      readmission_risk: readmissionResult.result,
      los_status: losResult.status,
      readmission_status: readmissionResult.status,
      disclaimer: "AI prediction — does not replace clinical judgment",
    });
  } catch {
    res.json({ length_of_stay: null, readmission_risk: null, status: "unavailable" });
  }
});

router.post("/ai/ipd/mews-score", async (req: Request, res: Response) => {
  try {
    const { vitals, patient_id, admission_id, org_id, branch_id, user_id } = req.body;
    const mews = aiHub.calculateMEWS(vitals);
    await aiHub.logInteraction({
      org_id, branch_id, module: "ipd", task: "mews_scoring",
      entity_type: "admission", entity_id: admission_id,
      patient_id, user_id, latency_ms: 0,
      service: "local", status: "success",
      context_summary: `MEWS=${mews.score} level=${mews.level}`,
    });
    res.json({
      mews_score: mews.score,
      level: mews.level,
      alert: mews.alert,
      alert_message: mews.alert ? `CRITICAL: MEWS score is ${mews.score} — immediate clinical review required` : null,
      disclaimer: "Automated scoring — verify clinically",
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/ai/ipd/discharge-summary", async (req: Request, res: Response) => {
  try {
    const { patient_context, clinical_context, patient_id, admission_id, user_id, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "ipd", task: "discharge_summary",
      patient_context, clinical_context,
      patient_id, entity_type: "admission", entity_id: admission_id,
      user_id, org_id, branch_id,
    });
    res.json({
      discharge_summary: result.result,
      interaction_log_id: result.interaction_log_id,
      latency_ms: result.latency_ms,
      status: result.status,
      disclaimer: "AI draft — review and confirm before finalizing",
    });
  } catch {
    res.json({ discharge_summary: null, status: "unavailable" });
  }
});

router.post("/ai/billing/fraud-detect", async (req: Request, res: Response) => {
  try {
    const { bill_data, patient_id, bill_id, org_id, branch_id } = req.body;
    const result = await predictML({
      model: "billing_fraud",
      features: { ...bill_data, patient_id },
      org_id, branch_id, patient_id,
    });
    res.json({
      anomaly_detected: result.result?.anomaly_detected ?? false,
      anomaly_score: result.result?.anomaly_score ?? 0,
      flags: result.result?.flags ?? [],
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI anomaly detection — requires human review before action",
    });
  } catch {
    res.json({ anomaly_detected: false, anomaly_score: 0, flags: [], status: "unavailable" });
  }
});

router.post("/ai/procedure/safety-check", async (req: Request, res: Response) => {
  try {
    const { patient_context, procedure_data, patient_id, visit_id, user_id, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "procedures", task: "safety_check",
      patient_context,
      clinical_context: procedure_data,
      patient_id, entity_type: "visit", entity_id: visit_id,
      user_id, org_id, branch_id,
    });
    res.json({
      safety_assessment: result.result,
      risks: result.result?.risks ?? [],
      precautions: result.result?.precautions ?? [],
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI safety check — does not replace surgeon's clinical assessment",
    });
  } catch {
    res.json({ safety_assessment: null, risks: [], status: "unavailable" });
  }
});

router.post("/ai/procedure/wound-analyze", async (req: Request, res: Response) => {
  try {
    const { image_data, image_url, patient_id, visit_id, org_id, branch_id, metadata } = req.body;
    const result = await analyzeVision({
      endpoint: "/wound/analyze",
      image_data, image_url, metadata,
      org_id, branch_id, patient_id,
    });
    res.json({
      wound_analysis: result.result,
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI wound analysis — confirm findings clinically",
    });
  } catch {
    res.json({ wound_analysis: null, status: "unavailable" });
  }
});

router.post("/ai/procedure/healing-trajectory", async (req: Request, res: Response) => {
  try {
    const { wound_history, patient_id, org_id, branch_id } = req.body;
    const result = await predictML({
      model: "wound_healing_trajectory",
      features: { wound_history, patient_id },
      org_id, branch_id, patient_id,
    });
    res.json({
      trajectory: result.result,
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI trajectory estimate — does not replace clinical assessment",
    });
  } catch {
    res.json({ trajectory: null, status: "unavailable" });
  }
});

router.post("/ai/procedure/note-generate", async (req: Request, res: Response) => {
  try {
    const { patient_context, procedure_data, patient_id, visit_id, user_id, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "procedures", task: "procedure_note",
      patient_context,
      clinical_context: procedure_data,
      patient_id, entity_type: "visit", entity_id: visit_id,
      user_id, org_id, branch_id,
    });
    res.json({
      procedure_note: result.result,
      interaction_log_id: result.interaction_log_id,
      latency_ms: result.latency_ms,
      status: result.status,
      disclaimer: "AI draft — review and confirm before saving",
    });
  } catch {
    res.json({ procedure_note: null, status: "unavailable" });
  }
});

router.post("/ai/referral/ocr-extract", async (req: Request, res: Response) => {
  try {
    const { image_data, image_url, org_id, branch_id, patient_id } = req.body;
    const result = await analyzeVision({
      endpoint: "/ocr/extract",
      image_data, image_url,
      metadata: { document_type: "referral_letter" },
      org_id, branch_id, patient_id,
    });
    const extracted = result.result?.extracted_data || result.result || {};
    res.json({
      extracted_data: {
        patient_name: extracted.patient_name || null,
        referring_doctor: extracted.referring_doctor || null,
        referring_hospital: extracted.referring_hospital || null,
        diagnosis: extracted.diagnosis || null,
        clinical_summary: extracted.clinical_summary || null,
        urgency: extracted.urgency || "routine",
        specialty_needed: extracted.specialty_needed || null,
        medications: extracted.medications || [],
        raw_text: extracted.raw_text || null,
      },
      confidence: result.result?.confidence ?? null,
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI OCR extraction — verify all fields before saving",
    });
  } catch {
    res.json({ extracted_data: null, status: "unavailable" });
  }
});

router.post("/ai/referral/churn-predict", async (req: Request, res: Response) => {
  try {
    const { partner_ids, org_id, branch_id } = req.body;
    const result = await predictML({
      model: "partner_churn",
      features: { partner_ids },
      org_id, branch_id,
    });
    res.json({
      predictions: result.result?.predictions ?? [],
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI churn prediction — use for relationship management planning",
    });
  } catch {
    res.json({ predictions: [], status: "unavailable" });
  }
});

router.post("/ai/lab/report-summary", async (req: Request, res: Response) => {
  try {
    const { patient_context, lab_results, patient_id, order_id, user_id, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "lab", task: "report_summary",
      patient_context,
      clinical_context: { lab_results },
      patient_id, entity_type: "lab_order", entity_id: order_id,
      user_id, org_id, branch_id,
    });
    res.json({
      summary: result.result,
      abnormal_flags: result.result?.abnormal_flags ?? [],
      clinical_significance: result.result?.clinical_significance ?? null,
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI summary — confirm with pathologist review",
    });
  } catch {
    res.json({ summary: null, status: "unavailable" });
  }
});

router.post("/ai/lab/ocr-extract", async (req: Request, res: Response) => {
  try {
    const { image_data, image_url, org_id, branch_id, patient_id } = req.body;
    const result = await analyzeVision({
      endpoint: "/ocr/extract",
      image_data, image_url,
      metadata: { document_type: "lab_report" },
      org_id, branch_id, patient_id,
    });
    res.json({
      extracted_results: result.result?.extracted_data || result.result || null,
      abnormal_flags: result.result?.abnormal_flags ?? [],
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI OCR extraction — verify all values before recording",
    });
  } catch {
    res.json({ extracted_results: null, status: "unavailable" });
  }
});

router.post("/ai/pharmacy/drug-interaction", async (req: Request, res: Response) => {
  try {
    const { patient_context, medications, patient_id, user_id, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "pharmacy", task: "drug_interaction_check",
      patient_context,
      clinical_context: { medications },
      patient_id, entity_type: "dispensing",
      user_id, org_id, branch_id,
    });
    res.json({
      interactions: result.result?.interactions ?? [],
      alerts: result.result?.alerts ?? [],
      overall_safety: result.result?.overall_safety ?? "unknown",
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI drug interaction check — confirm with clinical pharmacist",
    });
  } catch {
    res.json({ interactions: [], alerts: [], status: "unavailable" });
  }
});

router.post("/ai/pharmacy/prescription-ocr", async (req: Request, res: Response) => {
  try {
    const { image_data, image_url, org_id, branch_id, patient_id } = req.body;
    const result = await analyzeVision({
      endpoint: "/ocr/extract",
      image_data, image_url,
      metadata: { document_type: "prescription" },
      org_id, branch_id, patient_id,
    });
    res.json({
      extracted_prescription: result.result?.extracted_data || result.result || null,
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI OCR extraction — verify all medications before dispensing",
    });
  } catch {
    res.json({ extracted_prescription: null, status: "unavailable" });
  }
});

router.post("/ai/pharmacy/demand-forecast", async (req: Request, res: Response) => {
  try {
    const { drug_ids, forecast_days, org_id, branch_id } = req.body;
    const result = await predictML({
      model: "drug_demand_forecast",
      features: { drug_ids, forecast_days: forecast_days || 30 },
      org_id, branch_id,
    });
    res.json({
      forecasts: result.result?.forecasts ?? [],
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI demand forecast — use as planning input only",
    });
  } catch {
    res.json({ forecasts: [], status: "unavailable" });
  }
});

router.post("/ai/billing/revenue-forecast", async (req: Request, res: Response) => {
  try {
    const { period, org_id, branch_id } = req.body;
    const result = await predictML({
      model: "revenue_forecast",
      features: { period: period || "monthly" },
      org_id, branch_id,
    });
    res.json({
      forecast: result.result,
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI revenue forecast — use for planning only",
    });
  } catch {
    res.json({ forecast: null, status: "unavailable" });
  }
});

router.post("/ai/analytics/outbreak-detect", async (req: Request, res: Response) => {
  try {
    const { date_range, org_id, branch_id } = req.body;
    const result = await predictML({
      model: "outbreak_detection",
      features: { date_range },
      org_id, branch_id,
    });
    res.json({
      alerts: result.result?.alerts ?? [],
      clusters: result.result?.clusters ?? [],
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI outbreak detection — requires epidemiological review",
    });
  } catch {
    res.json({ alerts: [], clusters: [], status: "unavailable" });
  }
});

router.post("/ai/analytics/demand-forecast", async (req: Request, res: Response) => {
  try {
    const { forecast_type, period, org_id, branch_id } = req.body;
    const result = await predictML({
      model: "staffing_demand_forecast",
      features: { forecast_type: forecast_type || "staffing", period: period || "daily" },
      org_id, branch_id,
    });
    res.json({
      forecast: result.result,
      interaction_log_id: result.interaction_log_id,
      status: result.status,
      disclaimer: "AI demand forecast — use for planning only",
    });
  } catch {
    res.json({ forecast: null, status: "unavailable" });
  }
});

router.post("/ai/analytics/quality-report", async (req: Request, res: Response) => {
  try {
    const { period, metrics, org_id, branch_id } = req.body;
    const result = await queryMedGemma({
      module: "analytics", task: "quality_report",
      clinical_context: { period: period || "monthly", metrics },
      org_id, branch_id,
    });
    res.json({
      report: result.result,
      interaction_log_id: result.interaction_log_id,
      latency_ms: result.latency_ms,
      status: result.status,
      disclaimer: "AI-generated report — review before distribution",
    });
  } catch {
    res.json({ report: null, status: "unavailable" });
  }
});

export default router;
