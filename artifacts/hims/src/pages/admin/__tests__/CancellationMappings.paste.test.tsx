import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Stub the auth context — the page itself doesn't gate on roles, but
// the AuthProvider would otherwise try to fetch /auth/me on mount.
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: () => true }),
}));

// authFetch just delegates to fetch in tests; we stub fetch globally below.
vi.mock("@/lib/authFetch", () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, init),
}));

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

import CancellationMappings, { normalisePastedCsv } from "../CancellationMappings";

interface ImportSummary {
  inserted: number;
  updated: number;
  errors: number;
  results: Array<{
    row: number;
    phrase: string;
    category: string;
    status: "inserted" | "updated" | "error";
    error?: string;
    // Task #939 — dry-run only: existing category that an "updated"
    // row would overwrite, so the UI can render an old → new diff.
    previousCategory?: string;
  }>;
}

let importPayloads: string[] = [];
let importResponse: ImportSummary;
// Task #880 — separate fixture so tests can return distinct responses
// for the dry-run preview endpoint (`?dryRun=1`) vs the live import
// while still routing through the shared `/import` URL prefix.
let previewPayloads: string[] = [];
let previewResponse: ImportSummary;

beforeEach(() => {
  toastSpy.mockReset();
  importPayloads = [];
  previewPayloads = [];
  importResponse = {
    inserted: 0,
    updated: 0,
    errors: 0,
    results: [],
  };
  previewResponse = {
    inserted: 0,
    updated: 0,
    errors: 0,
    results: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/public-api/cancellation-mappings/import")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const isDryRun = url.includes("dryRun=1");
        if (isDryRun) {
          previewPayloads.push(body.csv ?? "");
          return new Response(JSON.stringify(previewResponse), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        importPayloads.push(body.csv ?? "");
        return new Response(JSON.stringify(importResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/public-api/cancellation-mappings/unmapped")) {
        return new Response(
          JSON.stringify({ rows: [], days: 30, limit: 20 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/public-api/cancellation-mappings")) {
        return new Response(
          JSON.stringify({ rows: [], builtinCategories: [] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <CancellationMappings />
    </QueryClientProvider>,
  );
}

describe("Task #261: paste-CSV bulk import", () => {
  it("disables the import button until rows are pasted", async () => {
    renderPage();
    const btn = await screen.findByTestId("button-import-pasted-csv");
    expect(btn).toBeDisabled();

    const ta = screen.getByTestId(
      "textarea-paste-mappings-csv",
    ) as HTMLTextAreaElement;
    fireEvent.change(ta, {
      target: { value: "phrase,category\nre-billed,re_billed\n" },
    });
    expect(btn).not.toBeDisabled();
  });

  it("posts the pasted CSV verbatim to the import endpoint", async () => {
    importResponse = {
      inserted: 1,
      updated: 0,
      errors: 0,
      results: [
        { row: 1, phrase: "re-billed", category: "re_billed", status: "inserted" },
      ],
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    const csv = "phrase,category\nre-billed,re_billed\n";
    fireEvent.change(ta, { target: { value: csv } });
    fireEvent.click(screen.getByTestId("button-import-pasted-csv"));

    await waitFor(() => expect(importPayloads).toHaveLength(1));
    expect(importPayloads[0]).toBe(csv);
    // Successful import clears the textarea so the admin doesn't
    // re-submit the same batch by mistake.
    await waitFor(() => expect(ta.value).toBe(""));
    // Inserted summary badge appears.
    expect(
      await screen.findByTestId("import-summary-inserted"),
    ).toHaveTextContent("1 inserted");
  });

  it("converts tab-separated paste from a spreadsheet into CSV before sending", async () => {
    importResponse = {
      inserted: 2,
      updated: 0,
      errors: 0,
      results: [
        { row: 1, phrase: "re-billed", category: "re_billed", status: "inserted" },
        { row: 2, phrase: "PT walked out", category: "walked_out", status: "inserted" },
      ],
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    // Mimic what the system clipboard hands over after a "Copy" from
    // Excel / Google Sheets: cells separated by literal tabs.
    const tsv = "phrase\tcategory\nre-billed\tre_billed\nPT walked out\twalked_out\n";
    fireEvent.change(ta, { target: { value: tsv } });
    fireEvent.click(screen.getByTestId("button-import-pasted-csv"));

    await waitFor(() => expect(importPayloads).toHaveLength(1));
    expect(importPayloads[0]).toBe(
      "phrase,category\nre-billed,re_billed\nPT walked out,walked_out\n",
    );
  });

  it("keeps the textarea contents when the import returns per-row errors", async () => {
    importResponse = {
      inserted: 0,
      updated: 0,
      errors: 1,
      results: [
        {
          row: 1,
          phrase: "bad",
          category: "Has Spaces",
          status: "error",
          error: "category must be lowercase letters, digits, _ or -",
        },
      ],
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    const csv = "phrase,category\nbad,Has Spaces\n";
    fireEvent.change(ta, { target: { value: csv } });
    fireEvent.click(screen.getByTestId("button-import-pasted-csv"));

    await waitFor(() => expect(importPayloads).toHaveLength(1));
    // Error rows surface in the summary table…
    expect(
      await screen.findByTestId("import-error-row-1"),
    ).toHaveTextContent("category must be lowercase");
    // …and the textarea still has the original paste so the admin can
    // fix the bad row in place and re-submit.
    expect(ta.value).toBe(csv);
  });

  it("previews a paste before applying and only commits when Apply is clicked (Task #880)", async () => {
    previewResponse = {
      inserted: 1,
      updated: 1,
      errors: 1,
      results: [
        { row: 1, phrase: "re-billed", category: "re_billed", status: "inserted" },
        { row: 2, phrase: "PT walked out", category: "walked_out", status: "updated" },
        {
          row: 3,
          phrase: "bad",
          category: "Has Spaces",
          status: "error",
          error: "category must be lowercase letters, digits, _ or -",
        },
      ],
    };
    importResponse = {
      inserted: 1,
      updated: 1,
      errors: 1,
      results: previewResponse.results,
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    const csv =
      "phrase,category\nre-billed,re_billed\nPT walked out,walked_out\nbad,Has Spaces\n";
    fireEvent.change(ta, { target: { value: csv } });

    // Click Preview — server is hit with `?dryRun=1` and nothing is
    // committed yet (importPayloads stays empty).
    fireEvent.click(screen.getByTestId("button-preview-pasted-csv"));
    await waitFor(() => expect(previewPayloads).toHaveLength(1));
    expect(previewPayloads[0]).toBe(csv);
    expect(importPayloads).toHaveLength(0);

    // Preview panel surfaces would-insert / would-update / errors with
    // the same row shape as the live import response.
    expect(
      await screen.findByTestId("import-preview-would-insert"),
    ).toHaveTextContent("1 would insert");
    expect(
      screen.getByTestId("import-preview-would-update"),
    ).toHaveTextContent("1 would update");
    expect(screen.getByTestId("import-preview-errors")).toHaveTextContent(
      "1 error",
    );
    expect(screen.getByTestId("import-preview-status-1")).toHaveTextContent(
      "would insert",
    );
    expect(screen.getByTestId("import-preview-status-2")).toHaveTextContent(
      "would update",
    );
    expect(screen.getByTestId("import-preview-status-3")).toHaveTextContent(
      /lowercase/,
    );

    // Editing the textarea after a preview hides the stale summary so
    // the admin can never Apply something that doesn't match what they
    // saw — but a separate test below covers the explicit Discard
    // button. Apply commits the previewed CSV unchanged.
    fireEvent.click(screen.getByTestId("button-apply-previewed-import"));
    await waitFor(() => expect(importPayloads).toHaveLength(1));
    expect(importPayloads[0]).toBe(csv);
    // After a live import, the dashed preview panel disappears in
    // favour of the committed-import summary so the two don't fight.
    await waitFor(() =>
      expect(screen.queryByTestId("import-preview")).toBeNull(),
    );
    expect(
      await screen.findByTestId("import-summary-inserted"),
    ).toHaveTextContent("1 inserted");
  });

  it("shows the previousCategory → category diff for would-update rows (Task #939)", async () => {
    previewResponse = {
      inserted: 0,
      updated: 1,
      errors: 0,
      results: [
        {
          row: 1,
          phrase: "PT walked out",
          category: "walked_out",
          status: "updated",
          previousCategory: "patient_request",
        },
      ],
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    fireEvent.change(ta, {
      target: { value: "phrase,category\nPT walked out,walked_out\n" },
    });
    fireEvent.click(screen.getByTestId("button-preview-pasted-csv"));
    await waitFor(() => expect(previewPayloads).toHaveLength(1));
    const diff = await screen.findByTestId("import-preview-diff-1");
    // Both old and new categories rendered side-by-side so the admin
    // can spot accidental reclassifications at a glance.
    expect(diff).toHaveTextContent("patient_request");
    expect(diff).toHaveTextContent("walked_out");
    // No-op marker should be absent — the categories differ.
    expect(screen.queryByTestId("import-preview-noop-1")).toBeNull();
  });

  it("flags would-update rows as no-op when the new category matches the existing one (Task #939)", async () => {
    previewResponse = {
      inserted: 0,
      updated: 1,
      errors: 0,
      results: [
        {
          row: 1,
          phrase: "PT walked out",
          category: "walked_out",
          status: "updated",
          previousCategory: "walked_out",
        },
      ],
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    fireEvent.change(ta, {
      target: { value: "phrase,category\nPT walked out,walked_out\n" },
    });
    fireEvent.click(screen.getByTestId("button-preview-pasted-csv"));
    await waitFor(() => expect(previewPayloads).toHaveLength(1));
    expect(
      await screen.findByTestId("import-preview-noop-1"),
    ).toHaveTextContent("(no change)");
    // Diff marker absent on no-ops so admins aren't visually nudged
    // by an "old → new" arrow when nothing actually changes.
    expect(screen.queryByTestId("import-preview-diff-1")).toBeNull();
  });

  it("commits only the non-error rows when 'Apply valid rows only' is clicked (Task #940)", async () => {
    previewResponse = {
      inserted: 1,
      updated: 1,
      errors: 1,
      results: [
        { row: 1, phrase: "re-billed", category: "re_billed", status: "inserted" },
        {
          row: 2,
          phrase: "PT walked out",
          category: "walked_out",
          status: "updated",
          previousCategory: "patient_request",
        },
        {
          row: 3,
          phrase: "bad",
          category: "Has Spaces",
          status: "error",
          error: "category must be lowercase letters, digits, _ or -",
        },
      ],
    };
    importResponse = {
      inserted: 1,
      updated: 1,
      errors: 0,
      results: [
        { row: 1, phrase: "re-billed", category: "re_billed", status: "inserted" },
        { row: 2, phrase: "PT walked out", category: "walked_out", status: "updated" },
      ],
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    const csv =
      "phrase,category\nre-billed,re_billed\nPT walked out,walked_out\nbad,Has Spaces\n";
    fireEvent.change(ta, { target: { value: csv } });
    fireEvent.click(screen.getByTestId("button-preview-pasted-csv"));
    await waitFor(() => expect(previewPayloads).toHaveLength(1));

    // Skip the error row entirely — the import payload contains only
    // the would-insert / would-update rows the admin already approved.
    fireEvent.click(screen.getByTestId("button-apply-valid-rows-only"));
    await waitFor(() => expect(importPayloads).toHaveLength(1));
    expect(importPayloads[0]).toBe(
      "phrase,category\nre-billed,re_billed\nPT walked out,walked_out\n",
    );
    // Resulting summary panel reflects the trimmed batch (2 rows
    // committed, 0 errors) — not the original 3-row paste.
    expect(
      await screen.findByTestId("import-summary-inserted"),
    ).toHaveTextContent("1 inserted");
    expect(screen.getByTestId("import-summary-errors")).toHaveTextContent(
      "0 errors",
    );
  });

  it("hides 'Apply valid rows only' when the preview has zero errors (Task #940)", async () => {
    previewResponse = {
      inserted: 1,
      updated: 0,
      errors: 0,
      results: [
        { row: 1, phrase: "re-billed", category: "re_billed", status: "inserted" },
      ],
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    fireEvent.change(ta, {
      target: { value: "phrase,category\nre-billed,re_billed\n" },
    });
    fireEvent.click(screen.getByTestId("button-preview-pasted-csv"));
    await waitFor(() => expect(previewPayloads).toHaveLength(1));
    expect(
      await screen.findByTestId("button-apply-previewed-import"),
    ).toBeInTheDocument();
    // Only one path makes sense when there's nothing to skip — the
    // standard "Apply previewed batch" button.
    expect(screen.queryByTestId("button-apply-valid-rows-only")).toBeNull();
  });

  it("hides the stale preview as soon as the textarea is edited (Task #880)", async () => {
    previewResponse = {
      inserted: 1,
      updated: 0,
      errors: 0,
      results: [
        { row: 1, phrase: "re-billed", category: "re_billed", status: "inserted" },
      ],
    };
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    fireEvent.change(ta, {
      target: { value: "phrase,category\nre-billed,re_billed\n" },
    });
    fireEvent.click(screen.getByTestId("button-preview-pasted-csv"));
    expect(
      await screen.findByTestId("import-preview-would-insert"),
    ).toBeInTheDocument();
    // Any keystroke invalidates the preview so the admin can't Apply
    // a batch that no longer matches the textarea contents.
    fireEvent.change(ta, {
      target: { value: "phrase,category\nre-billed,re_billed\nedit,added\n" },
    });
    expect(screen.queryByTestId("import-preview")).toBeNull();
  });

  it("previews an uploaded CSV file instead of committing it immediately (Task #816)", async () => {
    previewResponse = {
      inserted: 1,
      updated: 0,
      errors: 0,
      results: [
        { row: 1, phrase: "re-billed", category: "re_billed", status: "inserted" },
      ],
    };
    importResponse = {
      inserted: 1,
      updated: 0,
      errors: 0,
      results: previewResponse.results,
    };
    renderPage();
    const fileInput = (await screen.findByTestId(
      "input-import-mappings-file",
    )) as HTMLInputElement;
    const csv = "phrase,category\nre-billed,re_billed\n";
    const file = new File([csv], "mappings.csv", { type: "text/csv" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    // The upload runs a dry-run preview (`?dryRun=1`) — nothing is
    // committed until the admin explicitly clicks Apply.
    await waitFor(() => expect(previewPayloads).toHaveLength(1));
    expect(previewPayloads[0]).toBe(csv);
    expect(importPayloads).toHaveLength(0);

    // Preview panel surfaces the would-insert summary and the textarea
    // is populated with the file contents so the admin can review/edit.
    expect(
      await screen.findByTestId("import-preview-would-insert"),
    ).toHaveTextContent("1 would insert");
    const ta = screen.getByTestId(
      "textarea-paste-mappings-csv",
    ) as HTMLTextAreaElement;
    expect(ta.value).toBe(csv);

    // Apply commits the previewed batch.
    fireEvent.click(screen.getByTestId("button-apply-previewed-import"));
    await waitFor(() => expect(importPayloads).toHaveLength(1));
    expect(importPayloads[0]).toBe(csv);
    expect(
      await screen.findByTestId("import-summary-inserted"),
    ).toHaveTextContent("1 inserted");
  });

  it("clears the textarea when the explicit Clear button is clicked", async () => {
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-paste-mappings-csv",
    )) as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "phrase,category\nfoo,bar\n" } });
    fireEvent.click(screen.getByTestId("button-clear-pasted-csv"));
    expect(ta.value).toBe("");
    // No import should have fired.
    expect(importPayloads).toHaveLength(0);
  });
});

describe("normalisePastedCsv", () => {
  it("passes a plain CSV through unchanged", () => {
    const csv = "phrase,category\nfoo,bar\n";
    expect(normalisePastedCsv(csv)).toBe(csv);
  });

  it("converts a TSV (no commas, tabs as separators) to CSV", () => {
    const tsv = "phrase\tcategory\nfoo\tbar\nbaz\tqux\n";
    expect(normalisePastedCsv(tsv)).toBe(
      "phrase,category\nfoo,bar\nbaz,qux\n",
    );
  });

  it("does NOT touch tabs that appear inside a quoted CSV cell", () => {
    // Header has commas → already CSV → tabs inside quoted cells must
    // survive untouched.
    const csv = 'phrase,category\n"contains\there",ok\n';
    expect(normalisePastedCsv(csv)).toBe(csv);
  });

  it("leaves a CSV alone even when later rows happen to have a stray tab", () => {
    // First row decides the separator; later rows might have
    // operator-typed tabs that shouldn't be treated as separators.
    const csv = "phrase,category\nfoo\twith tab,ok\n";
    expect(normalisePastedCsv(csv)).toBe(csv);
  });

  it("returns the input unchanged when there are no tabs at all", () => {
    expect(normalisePastedCsv("")).toBe("");
    expect(normalisePastedCsv("phrase,category\n")).toBe("phrase,category\n");
  });
});
