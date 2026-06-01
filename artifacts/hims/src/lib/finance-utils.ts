// Helpers for building Finance supplier pickers.
//
// Hospitals frequently have several suppliers with near-identical names
// (e.g. "Apollo Pharma — North" / "Apollo Pharma — South"). When finance
// staff pick a supplier in a combobox the name alone is not enough to tell
// duplicates apart, so we surface a secondary identifier (the "hint")
// alongside it. The hint also feeds the combobox search so a code or city
// match is enough to find the right row.

import type { ComboboxOption } from "@/components/ui/searchable-combobox";

export interface SupplierLike {
  id: number | string;
  supplier_name?: string | null;
  supplier_code?: string | null;
  gstin?: string | null;
  address?: string | null;
}

// Best-effort city/locality extraction from a free-text address. Addresses in
// this system are unstructured (no dedicated city column), so this is only used
// as a last-resort hint when no code/GSTIN is available. It deliberately stays
// conservative: drop trailing PIN codes and pick the last alphabetic segment
// rather than guess across the whole string.
export function extractCity(address?: string | null): string {
  if (!address) return "";
  const segments = address
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    // drop pure PIN codes / segments that are only digits/whitespace
    .filter((s) => !/^\d[\d\s-]*$/.test(s));
  for (let i = segments.length - 1; i >= 0; i--) {
    // strip a trailing PIN (6 digits) that often trails the city/state
    const cleaned = segments[i].replace(/\b\d{6}\b/g, "").replace(/[-\s]+$/, "").trim();
    if (/[A-Za-z]/.test(cleaned)) return cleaned;
  }
  return "";
}

// The secondary identifier shown on the right of a supplier option and folded
// into search. Prefers the supplier code, then GSTIN, then a city derived from
// the address. Returns "" when nothing useful is available.
export function supplierHint(s: SupplierLike): string {
  const code = (s.supplier_code ?? "").trim();
  if (code) return code;
  const gstin = (s.gstin ?? "").trim();
  if (gstin) return gstin;
  return extractCity(s.address);
}

// Build combobox options for a supplier picker. Centralised so every Finance
// supplier picker shows the same name + hint and searches the same way.
export function buildSupplierOptions(
  suppliers: SupplierLike[] | null | undefined,
): ComboboxOption[] {
  return (suppliers ?? []).map((s) => {
    const hint = supplierHint(s);
    return {
      value: String(s.id),
      label: s.supplier_name ?? "",
      ...(hint ? { hint } : {}),
    };
  });
}
