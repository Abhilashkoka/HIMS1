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

// Separate in-memory bills store used by the unmapped-reasons aggregation
// tests. Each entry mimics the columns the SQL aggregation reads.
type BillRow = {
  // Synthetic ids for the matched-bills drill-down (Task #878). The
  // older aggregation queries (unmapped reasons, usage stats) don't
  // care about these and only ever group by reason.
  id: number;
  org_id: number;
  is_cancelled: boolean;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
  bill_number: string | null;
  branch_id: number | null;
  branch_name: string | null;
  net_amount: string | null;
};
const billsStore: BillRow[] = [];
let nextBillId = 1;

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
      if (upper.startsWith("ALTER TABLE PATIENT_BILLS")) {
        // The unmapped-reasons aggregation defensively adds the columns
        // it relies on; the mock has no schema so it's a no-op here.
        return { rows: [] };
      }
      if (
        upper.startsWith("SELECT") &&
        upper.includes("FROM PATIENT_BILLS") &&
        upper.includes("LOWER(TRIM(CANCELLATION_REASON))")
      ) {
        // Two callers share this aggregation shape:
        //  - listUnmappedRecentReasons → params: orgId, days
        //  - previewPhraseMatches      → params: orgId, days, phraseLower
        // Both bind the candidate-pool LIMIT inline, so it's never in
        // `params`. Detect the preview variant by the presence of a
        // POSITION(...) substring filter, which the unmapped query
        // never emits.
        const hasPositionFilter = upper.includes("POSITION(?");
        const orgId = Number(params[0]);
        const days = Number(params[1]);
        const phraseLower = hasPositionFilter
          ? String(params[2] ?? "").toLowerCase()
          : null;
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        const groups = new Map<
          string,
          { display: string; displayAt: number; count: number; lastAt: number }
        >();
        for (const b of billsStore) {
          if (b.org_id !== orgId) continue;
          if (!b.is_cancelled) continue;
          if (!b.cancelled_at) continue;
          if (b.cancelled_at.getTime() < cutoff) continue;
          const reason = (b.cancellation_reason ?? "").trim();
          if (!reason) continue;
          if (
            phraseLower !== null &&
            !(b.cancellation_reason ?? "").toLowerCase().includes(phraseLower)
          ) {
            continue;
          }
          const key = reason.toLowerCase();
          const at = b.cancelled_at.getTime();
          const existing = groups.get(key);
          if (!existing) {
            groups.set(key, { display: reason, displayAt: at, count: 1, lastAt: at });
          } else {
            existing.count++;
            if (at > existing.lastAt) existing.lastAt = at;
            // Display reason mirrors `(ARRAY_AGG(... ORDER BY cancelled_at DESC))[1]`
            // — i.e. the most recent casing wins.
            if (at > existing.displayAt) {
              existing.display = reason;
              existing.displayAt = at;
            }
          }
        }
        const sortedRows = Array.from(groups.entries())
          .map(([, v]) => ({
            key: v.display.toLowerCase(),
            display_reason: v.display,
            count: v.count,
            last_seen_at: new Date(v.lastAt).toISOString(),
          }))
          .sort((a, b) => b.count - a.count || b.last_seen_at.localeCompare(a.last_seen_at));
        // Only the unmapped query inlines a LIMIT 200 candidate-pool cap;
        // the preview query returns every matching reason so the
        // matchCount sum is exact.
        const rows = upper.includes("LIMIT 200")
          ? sortedRows.slice(0, 200)
          : sortedRows;
        return { rows };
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
      if (upper.startsWith("SELECT ID, PHRASE\n")
          || upper.startsWith("SELECT ID, PHRASE ")) {
        // getMappingUsageStats loads (id, phrase) for the org so it can
        // attribute counts back to specific rows.
        const [orgId] = params;
        return {
          rows: store.rows
            .filter((r) => r.org_id === orgId)
            .map((r) => ({ id: r.id, phrase: r.phrase })),
        };
      }
      if (upper.startsWith("SELECT ID, PHRASE, CATEGORY")
          && upper.includes("FROM CANCELLATION_CATEGORY_MAPPINGS")
          && upper.includes("WHERE ORG_ID")
          && !upper.includes("WHERE ID")) {
        // Task #814 — listUnmappedRecentReasons loads the org's
        // candidate mappings (id, phrase, category) so it can compute a
        // near-miss hint per unmapped reason. Org-scoped only (no id
        // filter), which distinguishes it from the id-keyed header load
        // below.
        const [orgId] = params;
        return {
          rows: store.rows
            .filter((r) => r.org_id === Number(orgId))
            .map((r) => ({ id: r.id, phrase: r.phrase, category: r.category })),
        };
      }
      if (upper.startsWith("SELECT ID, PHRASE, CATEGORY")
          && upper.includes("FROM CANCELLATION_CATEGORY_MAPPINGS")) {
        // listMatchedBillsForMapping (Task #878) loads the mapping
        // header by (id, org_id) so it can return null on miss.
        const [id, orgId] = params;
        const row = store.rows.find(
          (r) => r.id === Number(id) && r.org_id === Number(orgId),
        );
        if (!row) return { rows: [] };
        return {
          rows: [{ id: row.id, phrase: row.phrase, category: row.category }],
        };
      }
      if (
        upper.startsWith("SELECT")
        && upper.includes("FROM PATIENT_BILLS B")
        && upper.includes("LEFT JOIN AUTH_BRANCHES")
        && upper.includes("NOT EXISTS")
      ) {
        // listMatchedBillsForMapping (Task #878 / #928). Params order:
        //   without cursor: [orgId, days, phraseLower,
        //                    orgId(NOT EXISTS), phraseLen, fetchLimit]
        //   with cursor:    [orgId, days, phraseLower,
        //                    cursorAt, cursorId,
        //                    orgId(NOT EXISTS), phraseLen, fetchLimit]
        // We detect the cursor variant by the presence of the
        // `(B.CANCELLED_AT, B.ID) <` tuple comparison in the SQL text.
        // The cursor variant also replaces `COUNT(*) OVER ()` with
        // `NULL::bigint`, but the routing logic doesn't need that
        // distinction — the service ignores `total_count` on cursor
        // pages anyway.
        const hasCursor = upper.includes("(B.CANCELLED_AT, B.ID) <");
        const orgId = Number(params[0]);
        const days = Number(params[1]);
        const phraseLower = String(params[2] ?? "").toLowerCase();
        let cursorAt: number | null = null;
        let cursorId: number | null = null;
        let phraseLen: number;
        let limit: number;
        if (hasCursor) {
          cursorAt = Date.parse(String(params[3]));
          cursorId = Number(params[4]);
          phraseLen = Number(params[6]);
          limit = Number(params[7]);
        } else {
          phraseLen = Number(params[4]);
          limit = Number(params[5]);
        }
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        const longerMappings = store.rows.filter(
          (m) => m.org_id === orgId && m.phrase.length > phraseLen,
        );
        const matched = billsStore
          .filter((b) => b.org_id === orgId)
          .filter((b) => b.is_cancelled)
          .filter((b) => b.cancelled_at && b.cancelled_at.getTime() >= cutoff)
          .filter((b) => (b.cancellation_reason ?? "") !== "")
          .filter((b) =>
            (b.cancellation_reason ?? "").toLowerCase().includes(phraseLower),
          )
          .filter((b) => {
            const lower = (b.cancellation_reason ?? "").toLowerCase();
            return !longerMappings.some((m) =>
              lower.includes(m.phrase.toLowerCase()),
            );
          })
          .filter((b) => {
            if (!hasCursor) return true;
            const at = b.cancelled_at?.getTime() ?? 0;
            // Tuple-style strict-less-than: older timestamp, or same
            // timestamp with a smaller id.
            if (at < cursorAt!) return true;
            if (at === cursorAt!) return b.id < cursorId!;
            return false;
          });
        matched.sort((a, b) => {
          const at = a.cancelled_at?.getTime() ?? 0;
          const bt = b.cancelled_at?.getTime() ?? 0;
          if (bt !== at) return bt - at;
          return b.id - a.id;
        });
        const total = matched.length;
        const sliced = matched.slice(0, limit);
        return {
          rows: sliced.map((b) => ({
            id: b.id,
            bill_number: b.bill_number,
            branch_id: b.branch_id,
            branch_name: b.branch_name,
            net_amount: b.net_amount,
            cancelled_at: b.cancelled_at?.toISOString() ?? null,
            cancellation_reason: b.cancellation_reason,
            total_count: hasCursor ? null : total,
          })),
        };
      }
      if (upper.startsWith("SELECT PHRASE, CATEGORY")) {
        const [orgId] = params;
        return {
          rows: store.rows
            .filter((r) => r.org_id === orgId)
            .map((r) => ({ phrase: r.phrase, category: r.category })),
        };
      }
      if (
        upper.startsWith("SELECT LOWER(PHRASE)") &&
        upper.includes("FROM CANCELLATION_CATEGORY_MAPPINGS")
      ) {
        // Task #880 — dry-run snapshot of existing phrases used by
        // bulkUpsertMappings({ dryRun: true }) to classify each row as
        // "would insert" vs "would update" without writing.
        // Task #939 — also surfaces `category` so dry-run "updated"
        // rows can carry `previousCategory` for the on-screen diff.
        const [orgId] = params;
        return {
          rows: store.rows
            .filter((r) => r.org_id === orgId)
            .map((r) => ({
              phrase_lower: r.phrase.toLowerCase(),
              category: r.category,
            })),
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
  bulkPreviewCancellationMatches,
  listUnmappedRecentReasons,
  getMappingUsageStats,
  listMatchedBillsForMapping,
  previewPhraseMatches,
  validateCategory,
  validatePhrase,
  bulkUpsertMappings,
  _resetCacheForTests,
} from "../services/public-api/cancellation-categories";

beforeEach(() => {
  store.rows = [];
  store.nextId = 1;
  billsStore.length = 0;
  nextBillId = 1;
  _resetCacheForTests();
});

function seedBill(opts: {
  orgId: number;
  reason: string | null;
  cancelledDaysAgo: number;
  isCancelled?: boolean;
  billNumber?: string | null;
  branchId?: number | null;
  branchName?: string | null;
  netAmount?: string | null;
}): BillRow {
  const cancelled = opts.isCancelled ?? true;
  const at = cancelled
    ? new Date(Date.now() - opts.cancelledDaysAgo * 24 * 60 * 60 * 1000)
    : null;
  const id = nextBillId++;
  const row: BillRow = {
    id,
    org_id: opts.orgId,
    is_cancelled: cancelled,
    cancelled_at: at,
    cancellation_reason: opts.reason,
    bill_number: opts.billNumber ?? `BILL-${id}`,
    branch_id: opts.branchId ?? null,
    branch_name: opts.branchName ?? null,
    net_amount: opts.netAmount ?? null,
  };
  billsStore.push(row);
  return row;
}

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

  describe("bulkPreviewCancellationMatches (Task #257)", () => {
    it("classifies each row using the same matcher as the live webhook", async () => {
      await createMapping({
        orgId: 7,
        phrase: "re-billed",
        category: "re_billed",
      });
      await createMapping({
        orgId: 7,
        phrase: "wrong dept billing",
        category: "wrong_dept_billing",
      });
      const r = await bulkPreviewCancellationMatches({
        orgId: 7,
        reasons: [
          "Bill was Re-Billed today",            // mapping
          "duplicate bill",                       // built-in
          "Booked under WRONG dept billing",      // mapping (longer wins)
          "totally unrecognised text",            // built-in -> other
        ],
      });
      expect(r.total).toBe(4);
      expect(r.mappingCount).toBe(2);
      expect(r.builtinCount).toBe(2);
      expect(r.otherCount).toBe(1);
      expect(r.emptyCount).toBe(0);
      expect(r.rows[0]).toMatchObject({
        row: 1,
        source: "mapping",
        matchedPhrase: "re-billed",
        category: "re_billed",
      });
      expect(r.rows[1]).toMatchObject({
        row: 2,
        source: "builtin",
        category: "duplicate",
      });
      expect(r.rows[2]).toMatchObject({
        row: 3,
        source: "mapping",
        matchedPhrase: "wrong dept billing",
        category: "wrong_dept_billing",
      });
      expect(r.rows[3]).toMatchObject({
        row: 4,
        source: "builtin",
        category: "other",
      });
    });

    it("flags blank / whitespace-only rows as skipped", async () => {
      const r = await bulkPreviewCancellationMatches({
        orgId: 7,
        reasons: ["real reason", "", "   ", "\t"],
      });
      expect(r.total).toBe(4);
      expect(r.emptyCount).toBe(3);
      expect(r.builtinCount).toBe(1);
      expect(r.mappingCount).toBe(0);
      // The non-empty row counts toward `other` because the dummy text
      // doesn't hit any built-in keyword.
      expect(r.otherCount).toBe(1);
      expect(r.rows[1]).toMatchObject({ row: 2, source: "empty" });
      expect(r.rows[2]).toMatchObject({ row: 3, source: "empty" });
      expect(r.rows[3]).toMatchObject({ row: 4, source: "empty" });
    });

    it("only counts built-in 'other' rows toward the gap, not other built-ins", async () => {
      const r = await bulkPreviewCancellationMatches({
        orgId: 7,
        reasons: [
          "duplicate bill",                          // built-in -> duplicate
          "appointment cancelled by patient",        // built-in -> appointment_cancelled
          "at patient's request",                    // built-in -> patient_request
          "noisy phrase nobody understands",         // built-in -> other
          "another mystery",                         // built-in -> other
        ],
      });
      expect(r.builtinCount).toBe(5);
      expect(r.otherCount).toBe(2);
    });

    it("reflects newly-added mappings on the next call (cache invalidation)", async () => {
      // First run: nothing matches.
      let r = await bulkPreviewCancellationMatches({
        orgId: 7,
        reasons: ["patient pt walked out today"],
      });
      expect(r.rows[0]).toMatchObject({ source: "builtin", category: "other" });

      // After adding a mapping, the same input must now match it
      // — proves we don't serve a stale cache.
      await createMapping({
        orgId: 7,
        phrase: "PT walked out",
        category: "walked_out",
      });
      r = await bulkPreviewCancellationMatches({
        orgId: 7,
        reasons: ["patient pt walked out today"],
      });
      expect(r.rows[0]).toMatchObject({
        source: "mapping",
        matchedPhrase: "PT walked out",
        category: "walked_out",
      });
    });

    it("handles an empty input array as a zero-row result", async () => {
      const r = await bulkPreviewCancellationMatches({ orgId: 7, reasons: [] });
      expect(r).toEqual({
        rows: [],
        total: 0,
        otherCount: 0,
        mappingCount: 0,
        builtinCount: 0,
        emptyCount: 0,
      });
    });

    it("scopes mappings per org so one org's vocabulary doesn't leak", async () => {
      await createMapping({ orgId: 7, phrase: "re-billed", category: "re_billed" });
      // Same phrase mapped to a different category for org 9.
      await createMapping({ orgId: 9, phrase: "re-billed", category: "duplicate" });

      const seven = await bulkPreviewCancellationMatches({
        orgId: 7,
        reasons: ["bill was re-billed"],
      });
      const nine = await bulkPreviewCancellationMatches({
        orgId: 9,
        reasons: ["bill was re-billed"],
      });
      expect(seven.rows[0]).toMatchObject({
        source: "mapping",
        category: "re_billed",
      });
      expect(nine.rows[0]).toMatchObject({
        source: "mapping",
        category: "duplicate",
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

    describe("dryRun (Task #880)", () => {
      it("classifies brand-new and existing phrases without writing or invalidating the cache", async () => {
        // Seed an existing mapping the dry-run can match against.
        await createMapping({
          orgId: 7,
          phrase: "Re-Billed",
          category: "re_billed",
        });
        // Prime the matcher cache so we can confirm dry-run does NOT
        // invalidate it (its sole purpose is "tell me what would
        // happen" — anything else is a side effect).
        expect(
          await lookupCancellationCategoryFromMappings(7, "patient was re-billed"),
        ).toBe("re_billed");

        const out = await bulkUpsertMappings({
          orgId: 7,
          rows: [
            { phrase: "re-billed", category: "duplicate" },
            { phrase: "PT walked out", category: "walked_out" },
          ],
          dryRun: true,
        });
        expect(out.inserted).toBe(1);
        expect(out.updated).toBe(1);
        expect(out.errors).toBe(0);
        expect(out.results[0]).toMatchObject({ row: 1, status: "updated" });
        expect(out.results[1]).toMatchObject({ row: 2, status: "inserted" });

        // Nothing should have been persisted: only the seeded mapping
        // remains, with its original category intact.
        const rows = await listMappings(7);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.category).toBe("re_billed");
      });

      it("reports per-row validation errors and in-upload duplicates the same as a live import", async () => {
        const out = await bulkUpsertMappings({
          orgId: 7,
          rows: [
            { phrase: "good one", category: "ok" },
            { phrase: "", category: "ok" },
            { phrase: "bad cat", category: "Has Spaces" },
            { phrase: "good one", category: "duplicate" },
          ],
          dryRun: true,
        });
        expect(out.inserted).toBe(1);
        expect(out.updated).toBe(0);
        expect(out.errors).toBe(3);
        expect(out.results[0]).toMatchObject({ row: 1, status: "inserted" });
        expect(out.results[1]).toMatchObject({ row: 2, status: "error" });
        expect(out.results[1].error).toMatch(/required/);
        expect(out.results[2]).toMatchObject({ row: 3, status: "error" });
        expect(out.results[2].error).toMatch(/lowercase/);
        expect(out.results[3]).toMatchObject({ row: 4, status: "error" });
        expect(out.results[3].error).toMatch(/duplicate phrase/i);
        // Nothing persisted.
        expect((await listMappings(7)).length).toBe(0);
      });

      it("attaches previousCategory on would-update rows so the preview can render a diff (Task #939)", async () => {
        // Seed an existing mapping with a *different* category than what
        // the dry-run will overwrite — that's the diff admins want to
        // spot ("oh wait, this row would silently reclassify
        // walked_out → patient_request, that's wrong").
        await createMapping({
          orgId: 7,
          phrase: "PT walked out",
          category: "patient_request",
        });

        const out = await bulkUpsertMappings({
          orgId: 7,
          rows: [
            { phrase: "PT walked out", category: "walked_out" },
            { phrase: "re-billed", category: "re_billed" },
          ],
          dryRun: true,
        });
        expect(out.results[0]).toMatchObject({
          row: 1,
          status: "updated",
          previousCategory: "patient_request",
        });
        // Insert rows must NOT carry a previousCategory — there's no
        // existing row to diff against.
        expect(out.results[1]).toMatchObject({
          row: 2,
          status: "inserted",
        });
        expect(out.results[1].previousCategory).toBeUndefined();
      });

      it("flags no-op updates (same category) by reporting previousCategory equal to category (Task #939)", async () => {
        await createMapping({
          orgId: 7,
          phrase: "PT walked out",
          category: "walked_out",
        });
        const out = await bulkUpsertMappings({
          orgId: 7,
          rows: [{ phrase: "PT walked out", category: "walked_out" }],
          dryRun: true,
        });
        // Still reported as "updated" — the live import would still
        // bump updated_at — but the diff data lets the UI flag it as
        // "(no change)" so admins can ignore it.
        expect(out.results[0]).toMatchObject({
          row: 1,
          status: "updated",
          previousCategory: "walked_out",
          category: "walked_out",
        });
      });

      it("leaves previousCategory undefined on the live (non-dryRun) import path so the response stays cheap", async () => {
        await createMapping({
          orgId: 7,
          phrase: "PT walked out",
          category: "patient_request",
        });
        const out = await bulkUpsertMappings({
          orgId: 7,
          rows: [{ phrase: "PT walked out", category: "walked_out" }],
        });
        expect(out.results[0]).toMatchObject({ row: 1, status: "updated" });
        // Live path deliberately does not snapshot existing rows; the
        // diff is a preview-time aid only.
        expect(out.results[0].previousCategory).toBeUndefined();
      });

      it("does not invalidate the matcher cache (preview is read-only)", async () => {
        await createMapping({
          orgId: 7,
          phrase: "walked out",
          category: "walked_out",
        });
        // Warm the cache.
        await lookupCancellationCategoryFromMappings(7, "PT walked out");
        // A dry-run for a brand-new phrase shouldn't shape the cache.
        await bulkUpsertMappings({
          orgId: 7,
          rows: [{ phrase: "re-billed", category: "re_billed" }],
          dryRun: true,
        });
        // The new phrase was never written, so the matcher still
        // returns null for it (would be "re_billed" if dry-run had
        // leaked into the DB).
        expect(
          await lookupCancellationCategoryFromMappings(7, "patient was re-billed"),
        ).toBeNull();
      });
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

  describe("listUnmappedRecentReasons", () => {
    it("returns empty when no cancelled bills exist", async () => {
      const r = await listUnmappedRecentReasons({ orgId: 7 });
      expect(r.rows).toEqual([]);
      expect(r.days).toBe(30);
      expect(r.limit).toBe(20);
    });

    it("excludes reasons that match a built-in keyword", async () => {
      // "duplicate" and "appointment cancelled" hit the built-in
      // categoriser; they should never appear as unmapped suggestions.
      seedBill({ orgId: 7, reason: "duplicate bill", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "Appointment cancelled by patient", cancelledDaysAgo: 2 });
      seedBill({ orgId: 7, reason: "PT walked out", cancelledDaysAgo: 3 });
      const r = await listUnmappedRecentReasons({ orgId: 7 });
      expect(r.rows.map((x) => x.reason)).toEqual(["PT walked out"]);
      expect(r.rows[0]!.count).toBe(1);
    });

    it("excludes reasons that already match a per-org mapping", async () => {
      await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "PT walked out yesterday", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "wrong dept billing", cancelledDaysAgo: 2 });
      const r = await listUnmappedRecentReasons({ orgId: 7 });
      expect(r.rows.map((x) => x.reason)).toEqual(["wrong dept billing"]);
    });

    it("aggregates by lower-cased trimmed reason and counts duplicates", async () => {
      seedBill({ orgId: 7, reason: "Wrong Dept Billing", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "wrong dept billing", cancelledDaysAgo: 2 });
      seedBill({ orgId: 7, reason: "  WRONG DEPT BILLING  ", cancelledDaysAgo: 3 });
      seedBill({ orgId: 7, reason: "rebill error", cancelledDaysAgo: 1 });
      const r = await listUnmappedRecentReasons({ orgId: 7 });
      const wd = r.rows.find((x) => x.reason.toLowerCase().includes("wrong"));
      expect(wd).toBeDefined();
      expect(wd!.count).toBe(3);
      // Most-recent casing wins for display.
      expect(wd!.reason).toBe("Wrong Dept Billing");
    });

    it("orders by count descending and respects the limit", async () => {
      for (let i = 0; i < 5; i++) {
        seedBill({ orgId: 7, reason: "rare reason", cancelledDaysAgo: 1 });
      }
      for (let i = 0; i < 10; i++) {
        seedBill({ orgId: 7, reason: "common reason", cancelledDaysAgo: 1 });
      }
      const r = await listUnmappedRecentReasons({ orgId: 7, limit: 1 });
      expect(r.rows).toHaveLength(1);
      expect(r.rows[0]!.reason).toBe("common reason");
      expect(r.rows[0]!.count).toBe(10);
    });

    it("excludes bills outside the time window", async () => {
      seedBill({ orgId: 7, reason: "old reason", cancelledDaysAgo: 60 });
      seedBill({ orgId: 7, reason: "fresh reason", cancelledDaysAgo: 5 });
      const r = await listUnmappedRecentReasons({ orgId: 7, days: 30 });
      expect(r.rows.map((x) => x.reason)).toEqual(["fresh reason"]);
    });

    it("respects a wider days window when requested", async () => {
      seedBill({ orgId: 7, reason: "old reason", cancelledDaysAgo: 60 });
      const r = await listUnmappedRecentReasons({ orgId: 7, days: 90 });
      expect(r.rows.map((x) => x.reason)).toEqual(["old reason"]);
    });

    it("ignores non-cancelled bills and bills from other orgs", async () => {
      seedBill({ orgId: 7, reason: "open bill noise", cancelledDaysAgo: 1, isCancelled: false });
      seedBill({ orgId: 9, reason: "different org reason", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "real one", cancelledDaysAgo: 1 });
      const r = await listUnmappedRecentReasons({ orgId: 7 });
      expect(r.rows.map((x) => x.reason)).toEqual(["real one"]);
    });

    it("ignores empty / whitespace-only reasons", async () => {
      seedBill({ orgId: 7, reason: null, cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "   ", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "real reason", cancelledDaysAgo: 1 });
      const r = await listUnmappedRecentReasons({ orgId: 7 });
      expect(r.rows.map((x) => x.reason)).toEqual(["real reason"]);
    });

    it("clamps absurd days/limit inputs to safe bounds", async () => {
      seedBill({ orgId: 7, reason: "noisy", cancelledDaysAgo: 1 });
      const tooSmall = await listUnmappedRecentReasons({
        orgId: 7,
        days: -5,
        limit: 0,
      });
      // Both clamp to their minima (1).
      expect(tooSmall.days).toBe(1);
      expect(tooSmall.limit).toBe(1);

      const tooBig = await listUnmappedRecentReasons({
        orgId: 7,
        days: 9999,
        limit: 9999,
      });
      expect(tooBig.days).toBe(365);
      expect(tooBig.limit).toBe(100);
    });

    it("reflects newly-added mappings on the next call (cache invalidation)", async () => {
      seedBill({ orgId: 7, reason: "PT walked out", cancelledDaysAgo: 1 });
      let r = await listUnmappedRecentReasons({ orgId: 7 });
      expect(r.rows.map((x) => x.reason)).toEqual(["PT walked out"]);
      await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      r = await listUnmappedRecentReasons({ orgId: 7 });
      expect(r.rows).toEqual([]);
    });

    describe("near-miss hints (Task #814)", () => {
      it("flags a typo of an existing mapping as a 'mapping' hint", async () => {
        const m = await createMapping({
          orgId: 7,
          phrase: "re-billed",
          category: "rebill",
        });
        seedBill({ orgId: 7, reason: "re-billd", cancelledDaysAgo: 1 });
        const r = await listUnmappedRecentReasons({ orgId: 7 });
        const row = r.rows.find((x) => x.reason === "re-billd");
        expect(row).toBeDefined();
        expect(row!.hint).toBeDefined();
        expect(row!.hint!.kind).toBe("mapping");
        expect(row!.hint!.phrase).toBe("re-billed");
        expect(row!.hint!.category).toBe("rebill");
        expect(row!.hint!.mappingId).toBe(m.id);
        expect(row!.hint!.distance).toBe(1);
      });

      it("flags an almost-matched built-in keyword as a 'builtin' hint", async () => {
        // "patient ask" misses the built-in "patient asked" check by an
        // inflection, so it buckets as `other` but should hint at the
        // keyword it nearly matched.
        seedBill({ orgId: 7, reason: "patient ask", cancelledDaysAgo: 1 });
        const r = await listUnmappedRecentReasons({ orgId: 7 });
        const row = r.rows.find((x) => x.reason === "patient ask");
        expect(row).toBeDefined();
        expect(row!.hint).toBeDefined();
        expect(row!.hint!.kind).toBe("builtin");
        expect(row!.hint!.phrase).toBe("patient asked");
        expect(row!.hint!.category).toBe("patient_request");
        expect(row!.hint!.mappingId).toBeUndefined();
      });

      it("omits the hint entirely when nothing is within edit distance", async () => {
        seedBill({
          orgId: 7,
          reason: "totally unrelated gibberish xyz",
          cancelledDaysAgo: 1,
        });
        const r = await listUnmappedRecentReasons({ orgId: 7 });
        const row = r.rows.find((x) =>
          x.reason.startsWith("totally unrelated"),
        );
        expect(row).toBeDefined();
        expect(row!.hint).toBeUndefined();
      });

      it("prefers an existing mapping over a built-in keyword on a distance tie", async () => {
        // "duplicat" is distance 1 from the built-in "duplicate" AND from
        // a custom mapping "duplicate-bill"? No — set up an explicit tie:
        // mapping "duplicat3" (dist 1) vs built-in "duplicate" (dist 1).
        const m = await createMapping({
          orgId: 7,
          phrase: "duplicatx",
          category: "dupe_custom",
        });
        seedBill({ orgId: 7, reason: "duplicaty", cancelledDaysAgo: 1 });
        const r = await listUnmappedRecentReasons({ orgId: 7 });
        const row = r.rows.find((x) => x.reason === "duplicaty");
        expect(row).toBeDefined();
        expect(row!.hint).toBeDefined();
        // Both "duplicatx" (mapping) and "duplicate" (built-in) are
        // distance 1 from "duplicaty"; the mapping wins the tie so admins
        // fix their own near-duplicate instead of layering a new one.
        expect(row!.hint!.kind).toBe("mapping");
        expect(row!.hint!.mappingId).toBe(m.id);
      });
    });
  });

  describe("getMappingUsageStats (Task #258)", () => {
    it("returns empty when the org has no mappings yet", async () => {
      seedBill({ orgId: 7, reason: "anything", cancelledDaysAgo: 1 });
      const r = await getMappingUsageStats({ orgId: 7 });
      expect(r.rows).toEqual([]);
      expect(r.days).toBe(30);
    });

    it("returns empty rows when mappings exist but nothing matched recently", async () => {
      await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      // No matching cancellations.
      seedBill({ orgId: 7, reason: "totally unrelated", cancelledDaysAgo: 1 });
      const r = await getMappingUsageStats({ orgId: 7 });
      // Mappings with zero matches are omitted; the frontend treats
      // absent ids as zero so the table column still renders "0".
      expect(r.rows).toEqual([]);
    });

    it("counts cancellations per matching mapping in the window", async () => {
      const re = await createMapping({
        orgId: 7,
        phrase: "re-billed",
        category: "re_billed",
      });
      const wd = await createMapping({
        orgId: 7,
        phrase: "wrong dept",
        category: "wrong_dept",
      });
      seedBill({ orgId: 7, reason: "Bill was re-billed today", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "RE-BILLED again", cancelledDaysAgo: 2 });
      seedBill({ orgId: 7, reason: "wrong dept overall", cancelledDaysAgo: 3 });
      const r = await getMappingUsageStats({ orgId: 7 });
      const byId = Object.fromEntries(r.rows.map((x) => [x.mappingId, x.count]));
      expect(byId[re.id]).toBe(2);
      expect(byId[wd.id]).toBe(1);
    });

    it("attributes each reason to the longest matching mapping only", async () => {
      // Both mappings would substring-match "wrong dept billing"; the
      // longer one must win so a single bill isn't credited twice.
      const broad = await createMapping({
        orgId: 7,
        phrase: "wrong dept",
        category: "wrong_dept",
      });
      const specific = await createMapping({
        orgId: 7,
        phrase: "wrong dept billing",
        category: "wrong_dept_billing",
      });
      seedBill({ orgId: 7, reason: "Booked under WRONG dept billing", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "wrong dept only", cancelledDaysAgo: 2 });
      const r = await getMappingUsageStats({ orgId: 7 });
      const byId = Object.fromEntries(r.rows.map((x) => [x.mappingId, x.count]));
      expect(byId[specific.id]).toBe(1);
      expect(byId[broad.id]).toBe(1);
    });

    it("excludes bills outside the window and from other orgs", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "PT walked out", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "PT walked out long ago", cancelledDaysAgo: 60 });
      seedBill({ orgId: 9, reason: "PT walked out elsewhere", cancelledDaysAgo: 1 });
      const r = await getMappingUsageStats({ orgId: 7, days: 30 });
      const byId = Object.fromEntries(r.rows.map((x) => [x.mappingId, x.count]));
      expect(byId[m.id]).toBe(1);
    });

    it("ignores non-cancelled bills", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "PT walked out", cancelledDaysAgo: 1, isCancelled: false });
      seedBill({ orgId: 7, reason: "PT walked out", cancelledDaysAgo: 1 });
      const r = await getMappingUsageStats({ orgId: 7 });
      const byId = Object.fromEntries(r.rows.map((x) => [x.mappingId, x.count]));
      expect(byId[m.id]).toBe(1);
    });

    it("widens the window when days is increased", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "PT walked out long ago", cancelledDaysAgo: 60 });
      const narrow = await getMappingUsageStats({ orgId: 7, days: 30 });
      expect(narrow.rows).toEqual([]);
      const wide = await getMappingUsageStats({ orgId: 7, days: 90 });
      const byId = Object.fromEntries(wide.rows.map((x) => [x.mappingId, x.count]));
      expect(byId[m.id]).toBe(1);
      expect(wide.days).toBe(90);
    });

    it("clamps absurd days inputs to safe bounds", async () => {
      const tooSmall = await getMappingUsageStats({ orgId: 7, days: -5 });
      expect(tooSmall.days).toBe(1);
      const tooBig = await getMappingUsageStats({ orgId: 7, days: 9999 });
      expect(tooBig.days).toBe(365);
    });

    it("reports lastMatchedAt as the most-recent cancellation that hit the mapping", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "PT walked out yesterday", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "patient walked out a week ago", cancelledDaysAgo: 7 });
      const r = await getMappingUsageStats({ orgId: 7 });
      const row = r.rows.find((x) => x.mappingId === m.id);
      expect(row).toBeDefined();
      expect(row!.count).toBe(2);
      expect(row!.lastMatchedAt).toBeTruthy();
      // Within a few seconds of "yesterday" (24h ago), not "a week ago".
      const ageMs = Date.now() - Date.parse(row!.lastMatchedAt!);
      expect(ageMs).toBeGreaterThan(0);
      expect(ageMs).toBeLessThan(2 * 24 * 60 * 60 * 1000);
    });

    it("reflects mapping deletes immediately (no stale cache)", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "PT walked out", cancelledDaysAgo: 1 });
      let r = await getMappingUsageStats({ orgId: 7 });
      expect(r.rows.find((x) => x.mappingId === m.id)?.count).toBe(1);
      await deleteMapping(7, m.id);
      r = await getMappingUsageStats({ orgId: 7 });
      expect(r.rows).toEqual([]);
    });
  });

  describe("listMatchedBillsForMapping (Task #878)", () => {
    it("returns null when the mapping does not exist", async () => {
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: 999,
      });
      expect(r).toBeNull();
    });

    it("returns null when the mapping belongs to another org", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      const r = await listMatchedBillsForMapping({
        orgId: 9,
        mappingId: m.id,
      });
      expect(r).toBeNull();
    });

    it("returns the mapping header and an empty rows[] when nothing matched", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "totally unrelated", cancelledDaysAgo: 1 });
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
      });
      expect(r).not.toBeNull();
      expect(r!.mapping).toEqual({
        id: m.id,
        phrase: "walked out",
        category: "walked_out",
      });
      expect(r!.rows).toEqual([]);
      expect(r!.totalCount).toBe(0);
      expect(r!.days).toBe(30);
    });

    it("returns matched bills with reason, branch, amount and bill #", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({
        orgId: 7,
        reason: "PT walked out before billing",
        cancelledDaysAgo: 1,
        billNumber: "BILL/2026/X/0001",
        branchId: 5,
        branchName: "Main Branch",
        netAmount: "1234.50",
      });
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
      });
      expect(r!.rows).toHaveLength(1);
      expect(r!.totalCount).toBe(1);
      const row = r!.rows[0]!;
      expect(row.billNumber).toBe("BILL/2026/X/0001");
      expect(row.branchId).toBe(5);
      expect(row.branchName).toBe("Main Branch");
      expect(row.netAmount).toBe("1234.50");
      expect(row.cancellationReason).toBe("PT walked out before billing");
      expect(row.cancelledAt).toBeTruthy();
    });

    it("attributes a bill to the LONGEST matching mapping only", async () => {
      // Both mappings would substring-match the broader reason; the
      // drill-down for the SHORTER one must omit it.
      const broad = await createMapping({
        orgId: 7,
        phrase: "wrong dept",
        category: "wrong_dept",
      });
      await createMapping({
        orgId: 7,
        phrase: "wrong dept billing",
        category: "wrong_dept_billing",
      });
      // Bill A — only matches broad ("wrong dept" substring), not the
      // longer "wrong dept billing", so it belongs to broad.
      const aBill = seedBill({
        orgId: 7,
        reason: "wrong dept only",
        cancelledDaysAgo: 1,
      });
      // Bill B — matches both. Longest wins, so it does NOT show up
      // under broad.
      seedBill({
        orgId: 7,
        reason: "Booked under WRONG dept billing",
        cancelledDaysAgo: 2,
      });
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: broad.id,
      });
      expect(r!.rows.map((x) => x.id)).toEqual([aBill.id]);
      expect(r!.totalCount).toBe(1);
    });

    it("excludes bills outside the trailing window and from other orgs", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      const recent = seedBill({
        orgId: 7,
        reason: "PT walked out",
        cancelledDaysAgo: 1,
      });
      seedBill({
        orgId: 7,
        reason: "PT walked out long ago",
        cancelledDaysAgo: 60,
      });
      seedBill({
        orgId: 9,
        reason: "PT walked out elsewhere",
        cancelledDaysAgo: 1,
      });
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        days: 30,
      });
      expect(r!.rows.map((x) => x.id)).toEqual([recent.id]);
      expect(r!.totalCount).toBe(1);
    });

    it("ignores non-cancelled bills even when the reason matches", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({
        orgId: 7,
        reason: "PT walked out",
        cancelledDaysAgo: 1,
        isCancelled: false,
      });
      const matched = seedBill({
        orgId: 7,
        reason: "PT walked out",
        cancelledDaysAgo: 1,
      });
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
      });
      expect(r!.rows.map((x) => x.id)).toEqual([matched.id]);
    });

    it("orders by cancelled_at DESC and reports totalCount past the limit", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({
        orgId: 7,
        reason: "PT walked out (oldest)",
        cancelledDaysAgo: 5,
      });
      const middle = seedBill({
        orgId: 7,
        reason: "PT walked out (middle)",
        cancelledDaysAgo: 2,
      });
      const newest = seedBill({
        orgId: 7,
        reason: "PT walked out (newest)",
        cancelledDaysAgo: 1,
      });
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        limit: 2,
      });
      // Newest first, oldest dropped by limit; total still reflects the
      // unbounded match count so the UI can show "Showing 2 of 3".
      expect(r!.rows.map((x) => x.id)).toEqual([newest.id, middle.id]);
      expect(r!.totalCount).toBe(3);
      expect(r!.limit).toBe(2);
    });

    it("paginates with a cursor and returns nextCursor when more rows remain (Task #928)", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      // Five matches; two pages of 2 then a final page of 1.
      const a = seedBill({ orgId: 7, reason: "PT walked out 1", cancelledDaysAgo: 1 });
      const b = seedBill({ orgId: 7, reason: "PT walked out 2", cancelledDaysAgo: 2 });
      const c = seedBill({ orgId: 7, reason: "PT walked out 3", cancelledDaysAgo: 3 });
      const d = seedBill({ orgId: 7, reason: "PT walked out 4", cancelledDaysAgo: 4 });
      const e = seedBill({ orgId: 7, reason: "PT walked out 5", cancelledDaysAgo: 5 });

      // Page 1: no cursor → totalCount populated, nextCursor set.
      const p1 = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        limit: 2,
      });
      expect(p1!.rows.map((x) => x.id)).toEqual([a.id, b.id]);
      expect(p1!.totalCount).toBe(5);
      expect(p1!.nextCursor).toBeTruthy();

      // Page 2: pass nextCursor → next 2 rows, totalCount null.
      const p2 = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        limit: 2,
        cursor: p1!.nextCursor!,
      });
      expect(p2!.rows.map((x) => x.id)).toEqual([c.id, d.id]);
      expect(p2!.totalCount).toBeNull();
      expect(p2!.nextCursor).toBeTruthy();

      // Page 3: final page → no nextCursor.
      const p3 = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        limit: 2,
        cursor: p2!.nextCursor!,
      });
      expect(p3!.rows.map((x) => x.id)).toEqual([e.id]);
      expect(p3!.totalCount).toBeNull();
      expect(p3!.nextCursor).toBeNull();
    });

    it("nextCursor is null when the first page is also the last (Task #928)", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "PT walked out", cancelledDaysAgo: 1 });
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        limit: 10,
      });
      expect(r!.rows).toHaveLength(1);
      expect(r!.totalCount).toBe(1);
      expect(r!.nextCursor).toBeNull();
    });

    it("treats a malformed cursor as the start of the list (Task #928)", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      seedBill({ orgId: 7, reason: "PT walked out A", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "PT walked out B", cancelledDaysAgo: 2 });
      const r = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        cursor: "not-a-real-cursor",
      });
      // Malformed cursor → service drops the cursor filter and runs the
      // first-page query, including the COUNT.
      expect(r!.rows).toHaveLength(2);
      expect(r!.totalCount).toBe(2);
    });

    it("clamps absurd days/limit inputs to safe bounds", async () => {
      const m = await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      const tooSmall = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        days: -5,
        limit: 0,
      });
      expect(tooSmall!.days).toBe(1);
      expect(tooSmall!.limit).toBe(1);
      const tooBig = await listMatchedBillsForMapping({
        orgId: 7,
        mappingId: m.id,
        days: 9999,
        limit: 99999,
      });
      expect(tooBig!.days).toBe(365);
      expect(tooBig!.limit).toBe(500);
    });
  });

  describe("previewPhraseMatches", () => {
    it("returns zero matches when no recent cancellations contain the phrase", async () => {
      seedBill({ orgId: 7, reason: "duplicate bill", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "appointment cancelled", cancelledDaysAgo: 2 });
      const r = await previewPhraseMatches({ orgId: 7, phrase: "walked out" });
      expect(r.matchCount).toBe(0);
      expect(r.distinctReasonCount).toBe(0);
      expect(r.sample).toEqual([]);
      expect(r.phrase).toBe("walked out");
      expect(r.days).toBe(30);
      expect(r.sampleLimit).toBe(5);
    });

    it("counts every matching cancellation and groups by reason", async () => {
      // Three rows that all match "walked out" — two share the same
      // casing, the third differs only by case so they all collapse into
      // one sample row but the matchCount stays at 3.
      seedBill({ orgId: 7, reason: "PT walked out before billing", cancelledDaysAgo: 1 });
      seedBill({ orgId: 7, reason: "PT walked out before billing", cancelledDaysAgo: 2 });
      seedBill({ orgId: 7, reason: "patient WALKED OUT mid-visit", cancelledDaysAgo: 3 });
      // A non-matching row should be ignored.
      seedBill({ orgId: 7, reason: "duplicate bill", cancelledDaysAgo: 1 });
      const r = await previewPhraseMatches({ orgId: 7, phrase: "walked out" });
      expect(r.matchCount).toBe(3);
      expect(r.distinctReasonCount).toBe(2);
      expect(r.sample).toHaveLength(2);
      // Highest-count reason first.
      expect(r.sample[0]!.reason).toBe("PT walked out before billing");
      expect(r.sample[0]!.count).toBe(2);
      expect(r.sample[1]!.count).toBe(1);
    });

    it("matches case-insensitively to mirror the live categoriser", async () => {
      seedBill({ orgId: 7, reason: "Bill RE-Billed by mistake", cancelledDaysAgo: 1 });
      const r = await previewPhraseMatches({ orgId: 7, phrase: "re-billed" });
      expect(r.matchCount).toBe(1);
      // And the same phrase typed in different casing should produce the
      // identical match — the live matcher lower-cases both sides.
      const r2 = await previewPhraseMatches({ orgId: 7, phrase: "RE-BILLED" });
      expect(r2.matchCount).toBe(1);
    });

    it("excludes bills outside the time window, in other orgs, or not cancelled", async () => {
      seedBill({ orgId: 7, reason: "PT walked out", cancelledDaysAgo: 60 });
      seedBill({ orgId: 9, reason: "PT walked out", cancelledDaysAgo: 1 });
      seedBill({
        orgId: 7,
        reason: "PT walked out",
        cancelledDaysAgo: 1,
        isCancelled: false,
      });
      seedBill({ orgId: 7, reason: "PT walked out yesterday", cancelledDaysAgo: 1 });
      const r = await previewPhraseMatches({ orgId: 7, phrase: "walked out" });
      expect(r.matchCount).toBe(1);
      expect(r.sample[0]!.reason).toBe("PT walked out yesterday");
    });

    it("respects a wider days window when requested", async () => {
      seedBill({ orgId: 7, reason: "old walked out reason", cancelledDaysAgo: 60 });
      const r = await previewPhraseMatches({
        orgId: 7,
        phrase: "walked out",
        days: 90,
      });
      expect(r.matchCount).toBe(1);
      expect(r.days).toBe(90);
    });

    it("caps the sample to sampleLimit but keeps the full match counts", async () => {
      // 8 distinct reasons, all containing "walked out".
      for (let i = 0; i < 8; i++) {
        seedBill({
          orgId: 7,
          reason: `walked out variation ${i}`,
          cancelledDaysAgo: 1,
        });
      }
      const r = await previewPhraseMatches({
        orgId: 7,
        phrase: "walked out",
        sampleLimit: 3,
      });
      expect(r.matchCount).toBe(8);
      expect(r.distinctReasonCount).toBe(8);
      expect(r.sample).toHaveLength(3);
      expect(r.sampleLimit).toBe(3);
    });

    it("clamps absurd days/sampleLimit inputs to safe bounds", async () => {
      seedBill({ orgId: 7, reason: "walked out", cancelledDaysAgo: 1 });
      const tooSmall = await previewPhraseMatches({
        orgId: 7,
        phrase: "walked out",
        days: -5,
        sampleLimit: 0,
      });
      expect(tooSmall.days).toBe(1);
      expect(tooSmall.sampleLimit).toBe(1);

      const tooBig = await previewPhraseMatches({
        orgId: 7,
        phrase: "walked out",
        days: 9999,
        sampleLimit: 9999,
      });
      expect(tooBig.days).toBe(365);
      expect(tooBig.sampleLimit).toBe(25);
    });

    it("rejects empty / whitespace-only phrases without hitting the DB", async () => {
      await expect(
        previewPhraseMatches({ orgId: 7, phrase: "" }),
      ).rejects.toThrow(/required/);
      await expect(
        previewPhraseMatches({ orgId: 7, phrase: "   " }),
      ).rejects.toThrow(/required/);
    });

    it("rejects phrases longer than the validation cap", async () => {
      await expect(
        previewPhraseMatches({ orgId: 7, phrase: "x".repeat(201) }),
      ).rejects.toThrow(/too long/);
    });

    it("does not write a mapping (read-only)", async () => {
      seedBill({ orgId: 7, reason: "walked out", cancelledDaysAgo: 1 });
      const before = await listMappings(7);
      await previewPhraseMatches({ orgId: 7, phrase: "walked out" });
      const after = await listMappings(7);
      expect(after).toEqual(before);
      expect(after).toHaveLength(0);
    });

    it("produces a count consistent with what lookupCancellationCategoryFromMappings would do for each reason", async () => {
      // Sanity-check that the preview agrees with the live matcher on a
      // mix of edge-case reasons (extra whitespace, mixed case,
      // substring match in the middle of a longer reason).
      const reasons = [
        "  PT walked out before billing  ",
        "patient WALKED OUT mid-visit",
        "PT eventually walked out, no charge",
        "duplicate bill",
        "appointment cancelled",
      ];
      for (const r of reasons) {
        seedBill({ orgId: 7, reason: r, cancelledDaysAgo: 1 });
      }
      // A mapping must exist for `lookupCancellationCategoryFromMappings`
      // to find a hit — wire one up that uses the same phrase.
      await createMapping({
        orgId: 7,
        phrase: "walked out",
        category: "walked_out",
      });
      const preview = await previewPhraseMatches({
        orgId: 7,
        phrase: "walked out",
      });
      let liveMatches = 0;
      for (const r of reasons) {
        const cat = await lookupCancellationCategoryFromMappings(7, r);
        if (cat === "walked_out") liveMatches++;
      }
      expect(preview.matchCount).toBe(liveMatches);
    });
  });
});
