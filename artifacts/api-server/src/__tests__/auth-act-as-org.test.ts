import { describe, it, expect } from "vitest";
import { resolveActAsOrgId } from "../middleware/auth";

// Task #708: cross-org act-as helper. Pure unit tests — no Express,
// no DB — to lock the override rules surfaced by the X-Act-As-Org
// request header.

describe("resolveActAsOrgId — Task #708", () => {
  it("returns the parsed orgId for a super_admin with a positive integer header", () => {
    expect(resolveActAsOrgId("42", "super_admin")).toBe(42);
  });

  it("returns null for any role other than super_admin (silently ignored)", () => {
    expect(resolveActAsOrgId("42", "org_admin")).toBeNull();
    expect(resolveActAsOrgId("42", "branch_admin")).toBeNull();
    expect(resolveActAsOrgId("42", "doctor")).toBeNull();
    expect(resolveActAsOrgId("42", "auditor")).toBeNull();
    expect(resolveActAsOrgId("42", undefined)).toBeNull();
  });

  it("returns null when the header is missing or empty", () => {
    expect(resolveActAsOrgId(undefined, "super_admin")).toBeNull();
    expect(resolveActAsOrgId("", "super_admin")).toBeNull();
    expect(resolveActAsOrgId("   ", "super_admin")).toBeNull();
  });

  it("rejects non-numeric, zero, negative, and decimal header values", () => {
    expect(resolveActAsOrgId("abc", "super_admin")).toBeNull();
    expect(resolveActAsOrgId("0", "super_admin")).toBeNull();
    expect(resolveActAsOrgId("-5", "super_admin")).toBeNull();
    expect(resolveActAsOrgId("3.14", "super_admin")).toBeNull();
    expect(resolveActAsOrgId("42abc", "super_admin")).toBeNull();
  });

  it("uses the first entry when Express delivers the header as an array", () => {
    expect(resolveActAsOrgId(["7", "8"], "super_admin")).toBe(7);
  });

  it("trims surrounding whitespace before parsing", () => {
    expect(resolveActAsOrgId("  9  ", "super_admin")).toBe(9);
  });
});
