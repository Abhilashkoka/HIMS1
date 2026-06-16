import type { Request, Response, NextFunction } from "express";
import { verifyApiKey, type VerifiedKey } from "../services/public-api/api-keys";

declare global {
  namespace Express {
    interface Request {
      apiKey?: VerifiedKey;
    }
  }
}

export async function requireApiKey(req: Request, res: Response, next: NextFunction): Promise<void> {
  const presented =
    (req.header("x-api-key") || "").trim() ||
    ((): string => {
      const auth = req.header("authorization") || "";
      if (/^bearer\s+hims_/i.test(auth)) return auth.replace(/^bearer\s+/i, "").trim();
      return "";
    })();
  if (!presented) {
    res.status(401).json({ error: "missing_api_key", message: "X-Api-Key header required" });
    return;
  }
  try {
    const verified = await verifyApiKey(presented);
    if (!verified) {
      res.status(401).json({ error: "invalid_api_key" });
      return;
    }
    req.apiKey = verified;
    next();
  } catch (e) {
    console.error("[PublicAPI] verifyApiKey threw:", e);
    res.status(500).json({ error: "auth_internal" });
  }
}

export function requireScope(...scopes: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const k = req.apiKey;
    if (!k) {
      res.status(401).json({ error: "missing_api_key" });
      return;
    }
    const has = scopes.some((s) => k.scopes.includes(s) || k.scopes.includes("*"));
    if (!has) {
      res.status(403).json({ error: "insufficient_scope", required: scopes, granted: k.scopes });
      return;
    }
    next();
  };
}
