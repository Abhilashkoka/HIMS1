import { requireAuth } from "../middleware/auth";
import { requireRbac } from "../middleware/require-permission";
import { Router, type IRouter } from "express";
import { getAbdmService } from "../services/abdm";
import { validateAadhaar } from "@workspace/shared";

const router: IRouter = Router();

function isBusinessError(err: any): boolean {
  const msg = err?.message || "";
  return msg.includes("Invalid") || msg.includes("expired") || msg.includes("not verified");
}

router.post("/abha/aadhaar/otp", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const { aadhaar } = req.body;
  if (!aadhaar || typeof aadhaar !== "string") {
    res.status(400).json({ error: "aadhaar is required" });
    return;
  }

  const validation = validateAadhaar(aadhaar);
  if (!validation.valid) {
    res.status(400).json({ error: validation.error });
    return;
  }

  try {
    const abdmService = getAbdmService();
    const result = await abdmService.generateAadhaarOtp({ aadhaar });
    res.json(result);
  } catch (err: any) {
    const status = isBusinessError(err) ? 400 : 500;
    res.status(status).json({ error: err.message || "Failed to generate OTP" });
  }
});

router.post("/abha/aadhaar/verify", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const { txnId, otp } = req.body;
  if (!txnId || typeof txnId !== "string") {
    res.status(400).json({ error: "txnId is required" });
    return;
  }
  if (!otp || typeof otp !== "string") {
    res.status(400).json({ error: "otp is required" });
    return;
  }

  try {
    const abdmService = getAbdmService();
    const result = await abdmService.verifyAadhaarOtp({ txnId, otp });
    res.json(result);
  } catch (err: any) {
    const status = isBusinessError(err) ? 400 : 500;
    res.status(status).json({ error: err.message || "OTP verification failed" });
  }
});

router.post("/abha/create", requireAuth, requireRbac("opd",null,null,"create"), async (req, res): Promise<void> => {
  const { txnId } = req.body;
  if (!txnId || typeof txnId !== "string") {
    res.status(400).json({ error: "txnId is required" });
    return;
  }

  try {
    const abdmService = getAbdmService();
    const result = await abdmService.createHealthId({ txnId });
    res.json(result);
  } catch (err: any) {
    const status = isBusinessError(err) ? 400 : 500;
    res.status(status).json({ error: err.message || "Failed to create Health ID" });
  }
});

export default router;
