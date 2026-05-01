import { describe, it, expect, vi, beforeEach } from "vitest";

// In-memory store that the mocked `db.execute` reads from / writes to.
type MappingRow = {
  id: number;
  org_id: number;
  phrase: string;
  category: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
};
const store: { rows: MappingRow[]; nextId: number } = { rows: [], nextId: 1 };

// Tiny SQL-template recogniser. We don't need to actually parse SQL — the
// service performs a small fixed set of statements (CREATE TABLE, SELECT,
// INSERT, UPDATE, DELETE) and we route by the first keyword in the joined
// query text plus the raw param values (which we extract from the drizzle
// SQL fragment).
function joinSql(q: any): { text: string; params: any[] } {
  const params: any[] = [];
  function walk(node: any): string {
    if (node == null) {
      params.push(null);
      return "?";
    }
    if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") {
      params.push(node);
      return "?";
    }
    if (Array.isArray(node)) return node.map(walk).join("");
    if (node.value !== undefined && !Array.isArray(node.queryChunks)) {
      return Array.isArray(node.value) ? node.value.join("") : String(node.value);
    }
    if (Array.isArray(node.queryChunks)) {
      return node.queryChunks.map(walk).join("");
    }
    // Param node.
    if ("value" in node) {
      params.push(node.value);
      return "?";
    }
    return "";
  }
  return { text: walk(q), params };
}

vi.mock("@workspace/db", () => ({
  db: {
    execute: vi.fn(async (q: any) => {
      const { text, params } = joinSql(q);
      const upper = text.trim().toUpperCase();
      if (upper.startsWith("CREATE TABLE")) {
        return { rows: [] };
      }
      if (upper.startsWith("INSERT INTO CANCELLATION_CATEGORY_MAPPINGS")) {
        const [orgId, phrase, category, createdBy] = params;
        const isUpsert = upper.includes("ON CONFLICT");
        // Honour the unique (org_id, lower(phrase)) constraint.
        const dup = store.rows.find(
          (r) => r.org_id === orgId && r.phrase.toLowerCase() === String(phrase).toLowerCase(),
        );
        if (dup && !isUpsert) {
          throw new Error('duplicate key value violates unique constraint "cancel_cat_map_org_phrase_uq"');
        }
        if (dup && isUpsert) {
          // ON CONFLICT DO UPDATE branch: refresh phrase + category +
          // updated_at on the existing row, then signal "was_insert=false"
          // back to the caller via the (xmax = 0) RETURNING column.
          dup.phrase = String(phrase);
          dup.category = String(category);
          dup.updated_at = new Date().toISOString();
          return { rows: [{ was_insert: false }] };
        }
        const now = new Date().toISOString();
        const row: MappingRow = {
          id: store.nextId++,
          org_id: Number(orgId),
          phrase: String(phrase),
          category: String(category),
          created_by: createdBy == null ? null : Number(createdBy),
          created_at: now,
          updated_at: now,
        };
        store.rows.push(row);
        // Bulk-upsert path returns only the (xmax = 0) flag; the
        // single-row create path returns the full row. Detect via the
        // SQL shape so both callers see the columns they expect.
        if (isUpsert) return { rows: [{ was_insert: true }] };
        return { rows: [row] };
      }
      if (upper.startsWith("SELECT PHRASE, CATEGORY")) {
        const [orgId] = params;
        return {
          rows: store.rows
            .filter((r) => r.org_id === orgId)
            .map((r) => ({ phrase: r.phrase, category: r.category })),
        };
      }
      if (upper.startsWith("SELECT ID, ORG_ID, PHRASE, CATEGORY")) {
        const [orgId] = params;
        return {
          rows: store.rows
            .filter((r) => r.org_id === orgId)
            .sort(
              (a, b) =>
                a.category.localeCompare(b.category) ||
                a.phrase.localeCompare(b.phrase),
            ),
        };
      }
      if (upper.startsWith("UPDATE CANCELLATION_CATEGORY_MAPPINGS")) {
        // The dynamic SET clause lands in the params. The trailing two
        // params are always `id` and `org_id` (in that order).
        const id = Number(params[params.length - 2]);
        const orgId = Number(params[params.length - 1]);
        const row = store.rows.find((r) => r.id === id && r.org_id === orgId);
        if (!row) return { rows: [] };
        // Dumb scan: any string param matching the pattern of a category
        // updates the category; otherwise it's a phrase.
        for (let i = 0; i < params.length - 2; i++) {
          const v = params[i];
          if (typeof v !== "string") continue;
          if (/^[a-z0-9_][a-z0-9_-]{0,63}$/.test(v) && v.length <= 64 && !v.includes(" ")) {
            row.category = v;
          } else {
            row.phrase = v;
          }
        }
        row.updated_at = new Date().toISOString();
        return { rows: [row] };
      }
      if (upper.startsWith("DELETE FROM CANCELLATION_CATEGORY_MAPPINGS")) {
        const [id, orgId] = params;
        const idx = store.rows.findIndex(
          (r) => r.id === Number(id) && r.org_id === Number(orgId),
        );
        if (idx < 0) return { rows: [] };
        const [row] = store.rows.splice(idx, 1);
        return { rows: [{ id: row!.id }] };
      }
      throw new Error(`unmocked SQL: ${text.slice(0, 120)}`);
    }),
  },
}));

import {
  bootstrapCancellationCategoryMappings,
  createMapping,
  listMappings,
  updateMapping,
  deleteMapping,
  lookupCancellationCategoryFromMappings,
  previewCancellationMatch,
  validateCategory,
  validatePhrase,
  bulkUpsertMappings,
  _resetCacheForTests,
} from "../services/public-api/cancellation-categories";

beforeEach(() => {
  store.rows = [];
  store.nextId = 1;
  _resetCacheForTests();
});

describe("cancellation-categories", () => {
  it("validates phrase and category input", () => {
    expect(validatePhrase("")).toMatch(/required/);
    expect(validatePhrase("x".repeat(201))).toMatch(/too long/);
    expect(validatePhrase("re-billed")).toBeNull();

    expect(validateCategory("")).toMatch(/required/);
    expect(validateCategory("Has Spaces")).toMatch(/lowercase/);
    expect(validateCategory("UPPERCASE")).toMatch(/lowercase/);
    expect(validateCategory("re_billed")).toBeNull();
    expect(validateCategory("wrong-dept")).toBeNull();
  });

  it("creates and lists mappings", async () => {
    await bootstrapCancellationCategoryMappings();
    await createMapping({ orgId: 7, phrase: "re-billed", category: "re_billed" });
    await createMapping({ orgId: 7, phrase: "PT walked out", category: "walked_out" });
    const rows = await listMappings(7);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.category).sort()).toEqual(["re_billed", "walked_out"]);
  });

  it("rejects duplicate phrases for the same org (case-insensitive)", async () => {
    await createMapping({ orgId: 7, phrase: "Re-Billed", category: "re_billed" });
    await expect(
      createMapping({ orgId: 7, phrase: "re-billed", category: "duplicate" }),
    ).rejects.toThrow();
  });

  it("scopes mappings per org", async () => {
    await createMapping({ orgId: 7, phrase: "re-billed", category: "re_billed" });
    await createMapping({ orgId: 9, phrase: "re-billed", category: "duplicate" });
    expect(await listMappings(7)).toHaveLength(1);
    expect(await listMappings(9)).toHaveLength(1);

    expect(
      await lookupCancellationCategoryFromMappings(7, "Bill was re-billed today"),
    ).toBe("re_billed");
    expect(
      await lookupCancellationCategoryFromMappings(9, "Bill was re-billed today"),
    ).toBe("duplicate");
  });

  it("looks up mappings as case-insensitive substrings; longer phrase wins", async () => {
    await createMapping({ orgId: 7, phrase: "wrong dept", category: "wrong_dept" });
    await createMapping({
      orgId: 7,
      phrase: "wrong dept billing",
      category: "wrong_dept_billing",
    });
    expect(
      await lookupCancellationCategoryFromMappings(7, "Booked under WRONG dept billing"),
    ).toBe("wrong_dept_billing");
    expect(
      await lookupCancellationCategoryFromMappings(7, "wrong dept only"),
    ).toBe("wrong_dept");
  });

  it("returns null when no phrase matches", async () => {
    await createMapping({ orgId: 7, phrase: "re-billed", category: "re_billed" });
    expect(
      await lookupCancellationCategoryFromMappings(7, "completely unrelated reason"),
    ).toBeNull();
    expect(await lookupCancellationCategoryFromMappings(7, "")).toBeNull();
    expect(await lookupCancellationCategoryFromMappings(7, null)).toBeNull();
  });

  it("invalidates the cache on update so changes take effect immediately", async () => {
    const m = await createMapping({
      orgId: 7,
      phrase: "walked out",
      category: "walked_out",
    });
    // Prime the cache.
    expect(await lookupCancellationCategoryFromMappings(7, "patient walked out")).toBe(
      "walked_out",
    );
    await updateMapping({ orgId: 7, id: m.id, category: "no_show" });
    expect(await lookupCancellationCategoryFromMappings(7, "patient walked out")).toBe(
      "no_show",
    );
  });

  it("invalidates the cache on delete", async () => {
    const m = await createMapping({
      orgId: 7,
      phrase: "walked out",
      category: "walked_out",
    });
    expect(await lookupCancellationCategoryFromMappings(7, "patient walked out")).toBe(
      "walked_out",
    );
    expect(await deleteMapping(7, m.id)).toBe(true);
    expect(await lookupCancellationCategoryFromMappings(7, "patient walked out")).toBeNull();
  });

  it("rejects bad input on create and update", async () => {
    await expect(
      createMapping({ orgId: 7, phrase: "", category: "ok" }),
    ).rejects.toThrow(/required/);
    await expect(
      createMapping({ orgId: 7, phrase: "ok", category: "Has Spaces" }),
    ).rejects.toThrow(/lowercase/);

    const m = await createMapping({
      orgId: 7,
      phrase: "re-billed",
      category: "re_billed",
    });
    await expect(
      updateMapping({ orgId: 7, id: m.id, category: "Bad Cat" }),
    ).rejects.toThrow(/lowercase/);
  });

  it("update returns null for unknown ids", async () => {
    expect(await updateMapping({ orgId: 7, id: 999, category: "x" })).toBeNull();
    expect(await deleteMapping(7, 999)).toBe(false);
  });

  describe("previewCancellationMatch", () => {
    it("reports the winning mapping when one matches", async () => {
      await createMapping({ orgId: 7, phrase: "re-billed", category: "re_billed" });
      const r = await previewCancellationMatch(7, "Bill was Re-Billed today");
      expect(r).toEqual({
        source: "mapping",
        matchedPhrase: "re-billed",
        category: "re_billed",
      });
    });

    it("returns the original phrase casing as stored, not lowercased", async () => {
      await createMapping({
        orgId: 7,
        phrase: "PT Walked Out",
        category: "walked_out",
      });
      const r = await previewCancellationMatch(7, "patient pt walked out today");
      expect(r).toEqual({
        source: "mapping",
        matchedPhrase: "PT Walked Out",
        category: "walked_out",
      });
    });

    it("falls back to the built-in categoriser when no mapping matches", async () => {
      await createMapping({ orgId: 7, phrase: "re-billed", category: "re_billed" });
      const r = await previewCancellationMatch(7, "Duplicate bill raised in error");
      expect(r).toEqual({ source: "builtin", category: "duplicate" });
    });

    it("falls back to built-in 'other' when nothing recognises the reason", async () => {
      const r = await previewCancellationMatch(7, "totally unrecognised text");
      expect(r).toEqual({ source: "builtin", category: "other" });
    });

    it("prefers the longer matching phrase, mirroring lookup behaviour", async () => {
      await createMapping({ orgId: 7, phrase: "wrong dept", category: "wrong_dept" });
      await createMapping({
        orgId: 7,
        phrase: "wrong dept billing",
        category: "wrong_dept_billing",
      });
      const r = await previewCancellationMatch(7, "Booked under WRONG dept billing");
      expect(r).toEqual({
        source: "mapping",
        matchedPhrase: "wrong dept billing",
        category: "wrong_dept_billing",
      });
    });
  });

  describe("bulkUpsertMappings (Task #210)", () => {
    it("inserts new rows and reports them as inserted", async () => {
      const out = await bulkUpsertMappings({
        orgId: 7,
        rows: [
          { phrase: "re-billed", category: "re_billed" },
          { phrase: "PT walked out", category: "walked_out" },
        ],
      });
      expect(out.inserted).toBe(2);
      expect(out.updated).toBe(0);
      expect(out.errors).toBe(0);
      expect(out.results.map((r) => r.status)).toEqual(["inserted", "inserted"]);
      const rows = await listMappings(7);
      expect(rows.map((r) => r.category).sort()).toEqual([
        "re_billed",
        "walked_out",
      ]);
    });

    it("updates existing phrases (case-insensitive) and reports them as updated", async () => {
      await createMapping({
        orgId: 7,
        phrase: "Re-Billed",
        category: "re_billed",
      });
      const out = await bulkUpsertMappings({
        orgId: 7,
        rows: [
          { phrase: "re-billed", category: "duplicate" },
          { phrase: "new one", category: "other" },
        ],
      });
      expect(out.inserted).toBe(1);
      expect(out.updated).toBe(1);
      expect(out.errors).toBe(0);
      const rows = await listMappings(7);
      const reBilled = rows.find((r) => r.phrase.toLowerCase() === "re-billed");
      expect(reBilled?.category).toBe("duplicate");
    });

    it("reports per-row validation errors without aborting the whole import", async () => {
      const out = await bulkUpsertMappings({
        orgId: 7,
        rows: [
          { phrase: "good one", category: "ok" },
          { phrase: "", category: "ok" },
          { phrase: "bad cat", category: "Has Spaces" },
          { phrase: "x".repeat(201), category: "ok" },
          { phrase: "another good", category: "another_ok" },
        ],
      });
      expect(out.inserted).toBe(2);
      expect(out.errors).toBe(3);
      expect(out.results[0]).toMatchObject({ row: 1, status: "inserted" });
      expect(out.results[1]).toMatchObject({ row: 2, status: "error" });
      expect(out.results[1].error).toMatch(/required/);
      expect(out.results[2]).toMatchObject({ row: 3, status: "error" });
      expect(out.results[2].error).toMatch(/lowercase/);
      expect(out.results[3]).toMatchObject({ row: 4, status: "error" });
      expect(out.results[3].error).toMatch(/too long/);
      expect(out.results[4]).toMatchObject({ row: 5, status: "inserted" });
    });

    it("flags duplicate phrases within the same upload on the second row", async () => {
      const out = await bulkUpsertMappings({
        orgId: 7,
        rows: [
          { phrase: "re-billed", category: "re_billed" },
          { phrase: "Re-Billed", category: "duplicate" },
        ],
      });
      expect(out.inserted).toBe(1);
      expect(out.errors).toBe(1);
      expect(out.results[1]).toMatchObject({ row: 2, status: "error" });
      expect(out.results[1].error).toMatch(/duplicate phrase/i);
      // Only the first occurrence should have been persisted.
      const rows = await listMappings(7);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.category).toBe("re_billed");
    });

    it("invalidates the cache so freshly-imported mappings take effect immediately", async () => {
      // Prime cache with the empty-org state.
      expect(
        await lookupCancellationCategoryFromMappings(7, "patient walked out"),
      ).toBeNull();
      await bulkUpsertMappings({
        orgId: 7,
        rows: [{ phrase: "walked out", category: "walked_out" }],
      });
      expect(
        await lookupCancellationCategoryFromMappings(7, "patient walked out"),
      ).toBe("walked_out");
    });
  });
});
