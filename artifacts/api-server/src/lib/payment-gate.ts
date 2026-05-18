import type { Request, Response } from "express";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

export type GateModule = "pathology" | "radiology" | "pharmacy";
export type GateMode = "hard" | "soft";

export interface GateCheckArgs {
  module: GateModule;
  referenceType: "path_order" | "radiology_order" | "pharm_prescription";
  referenceId: number;
  mode: GateMode;
  /** Caller's org_id — REQUIRED for multi-tenant safety. Pass req.user.orgId. */
  orgId: number | null | undefined;
}

export interface GateWarning {
  code: "PAYMENT_PENDING";
  message: string;
  module: GateModule;
  reference_type: GateCheckArgs["referenceType"];
  reference_id: number;
}

export interface GateResult {
  ok: boolean;
  via?: "override" | "payment" | "disabled";
  warning?: GateWarning;
}

function gateEnabled(): boolean {
  const v = (process.env.PAYMENT_GATE_ENABLED ?? "true").toString().toLowerCase().trim();
  return !(v === "false" || v === "0" || v === "no" || v === "off");
}

/**
 * Returns `{ via }` if the order is cleared (either by an active billing override
 * or by a succeeded payment intent tagged with this order) WITHIN the caller's
 * org, else `null`. Both checks are scoped by `orgId` to prevent a row from one
 * tenant clearing an order in another.
 *
 * Payment intent linkage convention: the intent's `metadata` must carry
 *   { source_module: <module>, source_order_id: <referenceId> }
 * Existing pre-Phase-2 intents won't match — billing staff use the override
 * route to let those orders through with a documented reason.
 */
export async function checkPaymentGate(args: GateCheckArgs): Promise<{ via: "override" | "payment" } | null> {
  const orgId = args.orgId ?? null;

  const ov = await db.execute(sql`
    SELECT id FROM billing_overrides
    WHERE module = ${args.module}
      AND reference_type = ${args.referenceType}
      AND reference_id = ${args.referenceId}
      AND active = true
      AND COALESCE(org_id, 0) = COALESCE(${orgId}::int, 0)
    LIMIT 1
  `);
  if (ov.rows.length) return { via: "override" };

  const pi = await db.execute(sql`
    SELECT id FROM payment_intents
    WHERE status = 'succeeded'
      AND metadata->>'source_module' = ${args.module}
      AND (metadata->>'source_order_id')::int = ${args.referenceId}
      AND COALESCE(org_id, 0) = COALESCE(${orgId}::int, 0)
    LIMIT 1
  `);
  if (pi.rows.length) return { via: "payment" };

  // Fallback: cashier-collected payments go through /billing/engine/payments
  // which records into patient_bills (not payment_intents). A bill is considered
  // a clearance for this order when its reference_type+reference_id match and
  // the bill is fully paid (status = 'paid', not cancelled). Scoped by org.
  // Map gate module -> patient_bills.reference_type values used at bill creation.
  const billRefType =
    args.referenceType === "path_order" ? "lab_order" :
    args.referenceType === "radiology_order" ? "radiology_order" :
    args.referenceType === "pharm_prescription" ? "pharm_prescription" :
    args.referenceType;
  const pb = await db.execute(sql`
    SELECT id FROM patient_bills
    WHERE reference_type = ${billRefType}
      AND reference_id = ${String(args.referenceId)}
      AND payment_status = 'paid'
      AND is_cancelled = false
      AND COALESCE(org_id, 0) = COALESCE(${orgId}::int, 0)
    LIMIT 1
  `);
  if (pb.rows.length) return { via: "payment" };

  return null;
}

/**
 * Enforce the payment gate. Writes a 402 response and returns `{ ok: false }`
 * in hard mode if the order is not cleared. In soft mode, returns
 * `{ ok: true, warning }` for the caller to attach to its own success body.
 *
 * When PAYMENT_GATE_ENABLED=false this is a no-op (always `{ ok: true }`).
 */
export async function assertPaidOrOverridden(
  _req: Request,
  res: Response,
  args: GateCheckArgs,
): Promise<GateResult> {
  if (!gateEnabled()) return { ok: true, via: "disabled" };

  const cleared = await checkPaymentGate(args);
  if (cleared) return { ok: true, via: cleared.via };

  if (args.mode === "hard") {
    res.status(402).json({
      error: "Payment required before this action. Collect payment, or have a billing-staff user apply an override (with reason).",
      payment_required: true,
      module: args.module,
      reference_type: args.referenceType,
      reference_id: args.referenceId,
    });
    return { ok: false };
  }

  return {
    ok: true,
    warning: {
      code: "PAYMENT_PENDING",
      message: `Action allowed but payment is not yet confirmed for ${args.module} #${args.referenceId}. Please collect payment or apply a billing override.`,
      module: args.module,
      reference_type: args.referenceType,
      reference_id: args.referenceId,
    },
  };
}
