import { eq, and, inArray } from "drizzle-orm";
import { db, wardsTable, bedsTable } from "@workspace/db";

export interface ProvisionDefaultLayoutOptions {
  blockName?: string;
  floor?: number;
  wardName?: string;
  bedCount?: number;
  bedPrefix?: string;
}

export interface ProvisionResult {
  created: boolean;
  wardId?: number;
  bedIds: number[];
  reason?: string;
}

/**
 * Seed a minimal default bed layout for a newly-created branch:
 *   1 block ("Block A") -> floor 1 -> 1 ward ("General Ward A") -> N beds.
 * Idempotent: if the branch already has any wards, this is a no-op.
 * Safe to call from inside a request handler — never throws; returns reason instead.
 */
export async function provisionDefaultBedLayout(
  branchId: number,
  opts: ProvisionDefaultLayoutOptions = {},
): Promise<ProvisionResult> {
  const blockName = opts.blockName ?? "Block A";
  const floor = opts.floor ?? 1;
  const wardName = opts.wardName ?? "General Ward A";
  const bedCount = Math.max(0, Math.min(opts.bedCount ?? 6, 50));
  const bedPrefix = opts.bedPrefix ?? "GW-A";

  try {
    return await db.transaction(async (tx) => {
      // Idempotency: skip if the branch already has any wards. Done inside the
      // transaction so concurrent branch-create calls (rare but possible during
      // seed scripts) don't race into double-provisioning.
      const existing = await tx
        .select({ id: wardsTable.id })
        .from(wardsTable)
        .where(eq(wardsTable.branchId, branchId))
        .limit(1);
      if (existing.length > 0) {
        return { created: false, bedIds: [], reason: "branch_already_has_wards" };
      }

      const [ward] = await tx
        .insert(wardsTable)
        .values({
          name: wardName,
          block: blockName,
          floor,
          branchId,
          totalBeds: bedCount,
        })
        .returning();
      if (!ward) {
        // Force a rollback by throwing — the catch below will return a reason.
        throw new Error("ward_insert_failed");
      }

      const bedRows = Array.from({ length: bedCount }, (_, i) => ({
        bedNumber: `${bedPrefix}${String(i + 1).padStart(2, "0")}`,
        wardId: ward.id,
        status: "available",
      }));
      const inserted = bedCount > 0
        ? await tx.insert(bedsTable).values(bedRows).returning({ id: bedsTable.id })
        : [];

      return { created: true, wardId: ward.id, bedIds: inserted.map((b) => b.id) };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[provisionDefaultBedLayout] failed for branch", branchId, msg);
    return { created: false, bedIds: [], reason: `error: ${msg}` };
  }
}
