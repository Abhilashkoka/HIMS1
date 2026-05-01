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
  }>;
}

let importPayloads: string[] = [];
let importResponse: ImportSummary;

beforeEach(() => {
  toastSpy.mockReset();
  importPayloads = [];
  importResponse = {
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
