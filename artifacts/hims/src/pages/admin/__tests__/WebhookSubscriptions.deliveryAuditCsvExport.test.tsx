import { describe, expect, it } from "vitest"

import {
  canExportDeliveryAudit,
  deliveryAuditCsvFilename,
  deliveryAuditCsvPath,
} from "../WebhookSubscriptions"

// Task #828 — the delivery drawer's "Export history" button downloads a
// delivery's replay/retry audit trail as CSV. The button's contract is
// extracted into three pure helpers (path, filename, enabled rule) so it
// can be pinned without mounting the 25k-line WebhookSubscriptions page,
// mirroring the buildRescueShapeChips extraction the page already uses.

describe("deliveryAuditCsvPath", () => {
  it("targets the server's per-delivery audit.csv endpoint", () => {
    expect(deliveryAuditCsvPath(42)).toBe(
      "/public-api/webhooks/deliveries/42/audit.csv",
    )
  })
})

describe("deliveryAuditCsvFilename", () => {
  it("matches the partner-friendly name the server's Content-Disposition sets", () => {
    // Server sets `attachment; filename="delivery-<id>-audit.csv"`, so the
    // explicit download attribute must produce the same name to avoid
    // support staff getting a mismatched file when the browser honours the
    // `download` attribute over the header.
    expect(deliveryAuditCsvFilename(42)).toBe("delivery-42-audit.csv")
  })
})

describe("canExportDeliveryAudit", () => {
  it("is enabled when a delivery is open and has at least one audit row", () => {
    expect(canExportDeliveryAudit(42, 1)).toBe(true)
    expect(canExportDeliveryAudit(42, 3)).toBe(true)
  })

  it("is disabled when the audit timeline is empty", () => {
    // Exporting a header-only CSV would be useless for a support ticket.
    expect(canExportDeliveryAudit(42, 0)).toBe(false)
  })

  it("is disabled when no delivery drawer is open", () => {
    expect(canExportDeliveryAudit(null, 5)).toBe(false)
    expect(canExportDeliveryAudit(null, 0)).toBe(false)
  })
})
