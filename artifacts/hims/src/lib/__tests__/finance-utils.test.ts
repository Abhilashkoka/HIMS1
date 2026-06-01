import { describe, it, expect } from "vitest";
import { supplierHint, extractCity, buildSupplierOptions } from "@/lib/finance-utils";

describe("supplierHint", () => {
  it("prefers the supplier code", () => {
    expect(
      supplierHint({ id: 1, supplier_name: "Apollo", supplier_code: "SUP001", gstin: "27ABC", address: "MG Road, Mumbai" }),
    ).toBe("SUP001");
  });

  it("falls back to GSTIN when there is no code", () => {
    expect(
      supplierHint({ id: 1, supplier_name: "Apollo", supplier_code: "", gstin: "27ABCDE1234F1Z5", address: "MG Road, Mumbai - 400001" }),
    ).toBe("27ABCDE1234F1Z5");
  });

  it("falls back to a city from the address when no code or GSTIN", () => {
    expect(
      supplierHint({ id: 1, supplier_name: "Apollo", supplier_code: null, gstin: null, address: "12 MG Road, Pune, 411001" }),
    ).toBe("Pune");
  });

  it("returns empty string when nothing useful is available", () => {
    expect(supplierHint({ id: 1, supplier_name: "Apollo" })).toBe("");
  });
});

describe("extractCity", () => {
  it("returns the last alphabetic segment, dropping the PIN", () => {
    expect(extractCity("12 MG Road, Pune, 411001")).toBe("Pune");
  });

  it("strips a trailing PIN attached to the city segment", () => {
    expect(extractCity("MG Road, Mumbai - 400001")).toBe("Mumbai");
  });

  it("returns empty string for missing or numeric-only addresses", () => {
    expect(extractCity(null)).toBe("");
    expect(extractCity("400001")).toBe("");
    expect(extractCity("")).toBe("");
  });
});

describe("buildSupplierOptions", () => {
  it("maps suppliers to options with name + hint", () => {
    const opts = buildSupplierOptions([
      { id: 7, supplier_name: "Apollo Pharma — North", supplier_code: "SUP-N" },
      { id: 8, supplier_name: "Apollo Pharma — South", supplier_code: "SUP-S" },
    ]);
    expect(opts).toEqual([
      { value: "7", label: "Apollo Pharma — North", hint: "SUP-N" },
      { value: "8", label: "Apollo Pharma — South", hint: "SUP-S" },
    ]);
  });

  it("omits the hint key when no hint is available", () => {
    const opts = buildSupplierOptions([{ id: 1, supplier_name: "Apollo" }]);
    expect(opts).toEqual([{ value: "1", label: "Apollo" }]);
    expect("hint" in opts[0]).toBe(false);
  });

  it("handles null/undefined input", () => {
    expect(buildSupplierOptions(null)).toEqual([]);
    expect(buildSupplierOptions(undefined)).toEqual([]);
  });
});
