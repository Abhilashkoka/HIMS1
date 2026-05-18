/**
 * Human-readable labels for `patient_bills.bill_type` (and the parallel
 * `bill_type` columns used by pharmacy / cashless / financial-report
 * tables). Used by:
 *   - the cashier billing queue's "Type / Purpose" column,
 *   - the PaymentCollectionDialog title + summary header (so the
 *     cashier always knows what they're collecting money FOR),
 *   - the printable receipt + receipt-detail dialog,
 *   - financial / pharmacy reports.
 *
 * Adding a new bill type:
 *   1. Insert it into `BILL_PURPOSE_LABELS` below.
 *   2. Nothing else — every consumer routes through `formatBillPurpose`.
 *
 * Matching rules in `formatBillPurpose`:
 *   - exact match wins,
 *   - then case-insensitive match,
 *   - then a small alias map for legacy / variant casings,
 *   - finally a tidy fallback ("snake_case" → "Snake Case").
 */
export const BILL_PURPOSE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  // Diagnostics
  lab: "Pathology Test",
  pathology: "Pathology Test",
  radiology: "Radiology Investigation",

  // OPD / consultations
  opd: "OPD Consultation",
  opd_consultation: "OPD Consultation",
  consultation: "OPD Consultation",
  emergency: "Emergency Charges",

  // IPD
  ipd: "IPD Charges",
  ipd_advance: "IPD Advance Deposit",
  ipd_final: "IPD Final Bill",
  interim: "IPD Interim Bill",
  final: "IPD Final Bill",

  // Pharmacy (covers both top-level bill_type='pharmacy' and the
  // pharmacy-specific sub-types stored on pharmacy_bills.bill_type)
  pharmacy: "Pharmacy",
  pharmacy_opd: "Pharmacy (OPD)",
  retail: "Pharmacy (Retail)",
  insurance: "Pharmacy (Insurance)",

  // Specialty / addon modules
  physio_session: "Physiotherapy Session",
  physio_package: "Physiotherapy Package",
  vc_consultation: "Virtual Consultation",
  vc_subscription: "Virtual Consultation Subscription",
  vc_subscription_renewal: "Virtual Consultation Renewal",

  // Operational
  ot: "Operation Theater",
  blood_bank: "Blood Bank",
  ambulance: "Ambulance Service",
  dialysis_session: "Dialysis Session",
  vaccination: "Vaccination",

  other: "Other Charges",
});

/**
 * Legacy / variant casings that should map onto a canonical key above.
 * Keep this list short — prefer adding the canonical entry to
 * BILL_PURPOSE_LABELS directly when possible.
 */
const ALIASES: Readonly<Record<string, string>> = Object.freeze({
  // Pharmacy sub-types written in upper / mixed case by older code paths.
  "pharmacy_OPD": "pharmacy_opd",
  "OPD": "opd",
  "IPD": "ipd",
  "OPD_consultation": "opd",
  "IPD_advance": "ipd_advance",
  "IPD_final": "ipd_final",
});

/**
 * Returns a user-facing label describing what a bill is for.
 *
 * - `null` / `undefined` / empty → "Bill" (safe generic fallback so the
 *   UI never renders an empty cell).
 * - Unknown values → snake_case turned into Title Case.
 */
export function formatBillPurpose(billType: string | null | undefined): string {
  if (!billType) return "Bill";
  const raw = String(billType).trim();
  if (!raw) return "Bill";

  // 1. Exact match.
  if (raw in BILL_PURPOSE_LABELS) return BILL_PURPOSE_LABELS[raw]!;

  // 2. Alias → canonical, then label.
  if (raw in ALIASES) {
    const canon = ALIASES[raw]!;
    if (canon in BILL_PURPOSE_LABELS) return BILL_PURPOSE_LABELS[canon]!;
  }

  // 3. Case-insensitive match against the canonical keys.
  const lower = raw.toLowerCase();
  if (lower in BILL_PURPOSE_LABELS) return BILL_PURPOSE_LABELS[lower]!;

  // 4. Tidy fallback: "some_value" → "Some Value".
  return raw
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map(w => (w ? w[0]!.toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(" ");
}
