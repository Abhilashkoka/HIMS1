import { type Request, type Response, type NextFunction } from "express";
import type { UserRole } from "@workspace/db";

export type PharmacyModule =
  | "dispensing"
  | "pos_billing"
  | "returns"
  | "stock"
  | "counselling"
  | "reports"
  | "high_alert"
  | "lasa"
  | "ade"
  | "crash_cart"
  | "compounding"
  | "udd"
  | "pvgi"
  | "buffer"
  | "formulary"
  | "med_recon"
  | "vial_tracking"
  | "abdm"
  | "narcotic"
  | "branches";

const PHARMACY_WRITE_ACCESS: Record<PharmacyModule, UserRole[]> = {
  dispensing: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist"],
  pos_billing: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "billing_cashier"],
  returns: ["org_admin", "pharmacy_manager", "senior_pharmacist", "billing_cashier"],
  stock: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "store_keeper"],
  counselling: ["org_admin", "pharmacy_manager", "senior_pharmacist"],
  reports: ["org_admin", "pharmacy_manager", "branch_manager"],
  high_alert: ["org_admin", "pharmacy_manager", "senior_pharmacist"],
  lasa: ["org_admin", "pharmacy_manager", "senior_pharmacist"],
  ade: ["org_admin", "pharmacy_manager", "senior_pharmacist"],
  crash_cart: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacy_technician"],
  compounding: ["org_admin", "pharmacy_manager", "senior_pharmacist"],
  udd: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist"],
  pvgi: ["org_admin", "pharmacy_manager", "senior_pharmacist"],
  buffer: ["org_admin", "pharmacy_manager", "senior_pharmacist"],
  formulary: ["org_admin", "pharmacy_manager"],
  med_recon: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor"],
  vial_tracking: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist"],
  abdm: ["org_admin", "pharmacy_manager", "senior_pharmacist"],
  narcotic: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist"],
  branches: ["org_admin", "pharmacy_manager"],
};

const PHARMACY_READ_ACCESS: Record<PharmacyModule, UserRole[]> = {
  dispensing: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "billing_cashier", "doctor", "nurse", "branch_manager", "auditor", "compliance_officer", "store_keeper"],
  pos_billing: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "billing_cashier", "branch_manager", "auditor", "compliance_officer", "accountant"],
  returns: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "billing_cashier", "branch_manager", "auditor", "compliance_officer"],
  stock: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "store_keeper", "branch_manager", "auditor", "compliance_officer"],
  counselling: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "nurse", "branch_manager", "auditor", "compliance_officer"],
  reports: ["org_admin", "pharmacy_manager", "senior_pharmacist", "branch_manager", "auditor", "compliance_officer"],
  high_alert: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "branch_manager", "auditor", "compliance_officer"],
  lasa: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "branch_manager", "auditor", "compliance_officer"],
  ade: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "nurse", "branch_manager", "auditor", "compliance_officer"],
  crash_cart: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "nurse", "branch_manager", "auditor", "compliance_officer"],
  compounding: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "branch_manager", "auditor", "compliance_officer"],
  udd: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "nurse", "branch_manager", "auditor", "compliance_officer"],
  pvgi: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "branch_manager", "auditor", "compliance_officer"],
  buffer: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "store_keeper", "branch_manager", "auditor", "compliance_officer"],
  formulary: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "branch_manager", "auditor", "compliance_officer"],
  med_recon: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "doctor", "nurse", "branch_manager", "auditor", "compliance_officer"],
  vial_tracking: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "pharmacy_technician", "nurse", "branch_manager", "auditor", "compliance_officer"],
  abdm: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "branch_manager", "auditor", "compliance_officer"],
  narcotic: ["org_admin", "pharmacy_manager", "senior_pharmacist", "pharmacist", "branch_manager", "auditor", "compliance_officer"],
  branches: ["org_admin", "pharmacy_manager", "branch_manager", "auditor", "compliance_officer"],
};

export function requirePharmacyAccess(module: PharmacyModule) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const role = req.user.role as UserRole;

    if (role === "org_admin") {
      next();
      return;
    }

    const isWrite = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
    const allowedRoles = isWrite ? PHARMACY_WRITE_ACCESS[module] : PHARMACY_READ_ACCESS[module];

    if (!allowedRoles || !allowedRoles.includes(role)) {
      res.status(403).json({
        error: isWrite
          ? `Your role (${role}) does not have write access to the ${module} module`
          : `Your role (${role}) does not have access to the ${module} module`,
      });
      return;
    }

    next();
  };
}

export function isReadOnlyRole(role: UserRole): boolean {
  return role === "auditor";
}
