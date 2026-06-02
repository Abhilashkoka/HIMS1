import { db, brandingSettingsTable } from "@workspace/db";
import { and, eq, isNull } from "drizzle-orm";

export interface OrgBrandPdf {
  brandName: string;
  brandTagline: string;
  logoBuffer: Buffer | null;
}

/**
 * Load the organization-scope branding (name, tagline/address, and a logo
 * buffer suitable for embedding into a pdfkit document) for use in PDF
 * headers/footers. Mirrors the resolution used by the lab report PDF but is
 * shared so any audit/report PDF can stamp the customer's brand. Falls back to
 * a neutral default and never throws so PDF generation cannot be broken by a
 * missing/invalid branding row.
 */
export async function loadOrgBrandForPdf(): Promise<OrgBrandPdf> {
  const fallback: OrgBrandPdf = {
    brandName: "Hospital Information Management System",
    brandTagline: "",
    logoBuffer: null,
  };
  try {
    const rows = await db
      .select()
      .from(brandingSettingsTable)
      .where(and(eq(brandingSettingsTable.scope, "organization"), isNull(brandingSettingsTable.scopeId)))
      .limit(1);
    const spec = (rows[0]?.spec || {}) as Record<string, unknown>;
    let logoBuffer: Buffer | null = null;
    const logoUrl = typeof spec.logoDataUrl === "string" ? spec.logoDataUrl : null;
    // Only PNG/JPEG can be embedded by pdfkit reliably.
    if (logoUrl) {
      const m = logoUrl.match(/^data:image\/(png|jpe?g);base64,(.+)$/i);
      if (m) {
        try {
          logoBuffer = Buffer.from(m[2], "base64");
        } catch {
          logoBuffer = null;
        }
      }
    }
    return {
      brandName: (typeof spec.brandName === "string" && spec.brandName.trim()) || fallback.brandName,
      brandTagline: (typeof spec.brandTagline === "string" && spec.brandTagline.trim()) || fallback.brandTagline,
      logoBuffer,
    };
  } catch {
    return fallback;
  }
}
