import { type Request, type Response, type NextFunction } from "express";
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env.SESSION_SECRET || "fallback-dev-secret";
if (JWT_SECRET === "fallback-dev-secret") {
  console.warn("[SECURITY] vendor-auth using fallback JWT secret. Set SESSION_SECRET.");
}

export interface VendorAuthPayload {
  vendorUserId: number;
  vendorId: number;
  orgId: number;
  role: "admin" | "dispatcher" | "viewer";
  type: "vendor_portal";
}

declare global {
  namespace Express {
    interface Request {
      vendor?: VendorAuthPayload;
    }
  }
}

export function generateVendorToken(payload: VendorAuthPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "8h" });
}

export function verifyVendorToken(token: string): VendorAuthPayload {
  return jwt.verify(token, JWT_SECRET) as VendorAuthPayload;
}

export async function requireVendorAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Vendor authentication required" });
    return;
  }

  const token = authHeader.slice(7);
  try {
    const payload = verifyVendorToken(token);
    if (payload.type !== "vendor_portal") {
      res.status(401).json({ error: "Invalid token type" });
      return;
    }
    req.vendor = payload;
    next();
  } catch (err: any) {
    if (err.name === "TokenExpiredError") {
      res.status(401).json({ error: "Token expired", code: "TOKEN_EXPIRED" });
      return;
    }
    res.status(401).json({ error: "Invalid vendor token" });
  }
}

export function requireVendorRole(...allowedRoles: Array<"admin" | "dispatcher" | "viewer">) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.vendor) {
      res.status(401).json({ error: "Vendor authentication required" });
      return;
    }
    if (!allowedRoles.includes(req.vendor.role)) {
      res.status(403).json({ error: "Insufficient vendor portal permissions" });
      return;
    }
    next();
  };
}
