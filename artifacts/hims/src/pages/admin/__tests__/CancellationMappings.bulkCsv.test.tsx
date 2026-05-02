import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ hasRole: () => true }),
}));

vi.mock("@/lib/authFetch", () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) =>
    fetch(input, init),
}));

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastSpy }),
}));

import CancellationMappings from "../CancellationMappings";

// jsdom's Blob doesn't implement .text(); intercept the Blob
// constructor to capture the CSV bytes directly. We also snapshot
// the anchor's `download` attribute and the Blob's MIME type for
// assertions.
let capturedCsv: string | null = null;
let capturedBlobType: string | null = null;
let capturedDownloadName: string | null = null;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const originalClick = HTMLAnchorElement.prototype.click;
const OriginalBlob = globalThis.Blob;

beforeEach(() => {
  toastSpy.mockReset();
  capturedCsv = null;
  capturedBlobType = null;
  capturedDownloadName = null;
  class CapturingBlob extends OriginalBlob {
    constructor(parts?: BlobPart[], options?: BlobPropertyBag) {
      super(parts, options);
      if (parts) {
        capturedCsv = parts
          .map((p) => (typeof p === "string" ? p : ""))
          .join("");
      }
      capturedBlobType = options?.type ?? "";
    }
  }
  globalThis.Blob = CapturingBlob as unknown as typeof Blob;
  URL.createObjectURL = vi.fn(() => "blob:test") as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;
  HTMLAnchorElement.prototype.click = function () {
    capturedDownloadName = (this as HTMLAnchorElement).download;
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/public-api/cancellation-mappings/preview-bulk")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        const reasons: string[] = body.reasons ?? [];
        // Hand back a fixture covering every branch the CSV exporter
        // needs to handle: a mapping hit (with a comma + quote in the
        // reason that must round-trip safely), a built-in match, a
        // blank "skipped" row, and an `other` fallback.
        const rows = reasons.map((reason, i) => {
          const row = i + 1;
          if (reason.trim() === "") return { row, reason, source: "empty" };
          if (reason.includes("re-billed")) {
            return {
              row,
              reason,
              source: "mapping",
              matchedPhrase: "re-billed",
              category: "re_billed",
            };
          }
          if (reason.includes("duplicate")) {
            return {
              row,
              reason,
              source: "builtin",
              category: "duplicate",
            };
          }
          return { row, reason, source: "builtin", category: "other" };
        });
        const summary = {
          rows,
          total: rows.filter((r) => r.source !== "empty").length,
          mappingCount: rows.filter((r) => r.source === "mapping").length,
          builtinCount: rows.filter(
            (r) => r.source === "builtin" && r.category !== "other",
          ).length,
          otherCount: rows.filter(
            (r) => r.source === "builtin" && r.category === "other",
          ).length,
          emptyCount: rows.filter((r) => r.source === "empty").length,
        };
        return new Response(JSON.stringify(summary), {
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
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  HTMLAnchorElement.prototype.click = originalClick;
  globalThis.Blob = OriginalBlob;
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

describe("Task #864: download bulk-preview results as CSV", () => {
  it("hides the download button until results are available", async () => {
    renderPage();
    // Card is on the page from the start, but the result panel only
    // mounts once a successful preview has come back.
    await screen.findByTestId("card-bulk-preview");
    expect(
      screen.queryByTestId("button-bulk-preview-download-csv"),
    ).toBeNull();
  });

  it("exports the per-row results as a CSV with the documented columns", async () => {
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-bulk-preview",
    )) as HTMLTextAreaElement;
    // Cover every result branch + a reason with a comma and an
    // embedded double-quote so we can assert RFC 4180 escaping.
    const batch = [
      'Bill was re-billed, "today"',
      "duplicate raised in error",
      "",
      "mystery operator phrase",
    ].join("\n");
    fireEvent.change(ta, { target: { value: batch } });
    fireEvent.click(screen.getByTestId("button-bulk-preview"));

    // Wait for the result panel + download button to appear.
    const downloadBtn = await screen.findByTestId(
      "button-bulk-preview-download-csv",
    );
    fireEvent.click(downloadBtn);

    await waitFor(() => expect(capturedCsv).not.toBeNull());
    expect(capturedBlobType).toMatch(/text\/csv/);

    const text = capturedCsv!;
    // UTF-8 BOM so Excel opens unicode reasons cleanly.
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const noBom = text.slice(1);
    // CRLF line endings, trailing CRLF.
    expect(noBom.endsWith("\r\n")).toBe(true);
    const lines = noBom.split("\r\n");
    // Header + 4 data rows + trailing empty entry from the final CRLF.
    expect(lines[0]).toBe("row,reason,source,matched_phrase,category");
    // Mapping row: reason quoted because of comma + quote, with the
    // embedded `"` doubled per RFC 4180.
    expect(lines[1]).toBe(
      '1,"Bill was re-billed, ""today""",mapping,re-billed,re_billed',
    );
    // Built-in row: plain ASCII, no quoting needed.
    expect(lines[2]).toBe(
      "2,duplicate raised in error,builtin,,duplicate",
    );
    // Blank/skipped row: empty reason + matched_phrase + category,
    // source still spelled out so the spreadsheet user can filter.
    expect(lines[3]).toBe("3,,empty,,");
    // Other-bucket row.
    expect(lines[4]).toBe(
      "4,mystery operator phrase,builtin,,other",
    );
  });

  it("neutralises formula-injection characters in operator-typed reasons", async () => {
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-bulk-preview",
    )) as HTMLTextAreaElement;
    // Each line starts with a character that Excel / Sheets / Numbers
    // would otherwise treat as the start of a formula. Cancel reasons
    // are typed by external billing operators, so a malicious value
    // could exfiltrate other cells (=HYPERLINK("…")) or worse on
    // older Excel versions. The CSV exporter must prefix each cell
    // with a single quote so the spreadsheet renders it verbatim.
    const batch = [
      '=cmd|" /c calc"!A1',
      "+1+1",
      "-1+1",
      "@SUM(A1:A2)",
      "\tleading tab",
    ].join("\n");
    fireEvent.change(ta, { target: { value: batch } });
    fireEvent.click(screen.getByTestId("button-bulk-preview"));

    const downloadBtn = await screen.findByTestId(
      "button-bulk-preview-download-csv",
    );
    fireEvent.click(downloadBtn);

    await waitFor(() => expect(capturedCsv).not.toBeNull());
    const noBom = capturedCsv!.slice(1);
    const lines = noBom.split("\r\n");
    // Every dangerous leading char is now hidden behind a single
    // quote. Cells containing `,` / `"` are still RFC 4180 quoted on
    // top of that — the leading `'` lives *inside* the quotes.
    expect(lines[1]).toBe(
      `1,"'=cmd|"" /c calc""!A1",builtin,,other`,
    );
    expect(lines[2]).toBe("2,'+1+1,builtin,,other");
    expect(lines[3]).toBe("3,'-1+1,builtin,,other");
    expect(lines[4]).toBe("4,'@SUM(A1:A2),builtin,,other");
    // Leading tab — even a bare leading tab is enough to confuse
    // some parsers, so we neutralise that too. CSV itself doesn't
    // need to quote tab characters (commas / quotes / CR / LF are
    // the only chars that trigger RFC 4180 quoting), so the cell is
    // emitted as `'<tab>leading tab` with no surrounding quotes.
    expect(lines[5]).toBe("5,'\tleading tab,builtin,,other");
  });

  it("uses a date-stamped filename so admins can keep multiple exports", async () => {
    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-bulk-preview",
    )) as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "duplicate billing\n" } });
    fireEvent.click(screen.getByTestId("button-bulk-preview"));

    const downloadBtn = await screen.findByTestId(
      "button-bulk-preview-download-csv",
    );
    fireEvent.click(downloadBtn);

    await waitFor(() => expect(capturedDownloadName).not.toBeNull());
    // Locked-down filename shape: prefix, ISO date stamp, .csv. The
    // exact day depends on when the test runs, but the format must
    // never drift (admins parse it / sort by it in the download
    // folder).
    expect(capturedDownloadName).toMatch(
      /^cancel-reason-preview-\d{4}-\d{2}-\d{2}\.csv$/,
    );
  });
});

// Follow-up to Task #864 — admins can also push the same five
// columns onto the clipboard so a single Cmd/Ctrl-V into a
// spreadsheet cell fans the rows out into proper columns. We test
// the same fixture the CSV tests use so any drift between the two
// exporters is caught immediately.
describe("Task #864 follow-up: copy bulk-preview results as TSV", () => {
  it("hides the copy button until results are available", async () => {
    renderPage();
    await screen.findByTestId("card-bulk-preview");
    expect(
      screen.queryByTestId("button-bulk-preview-copy-tsv"),
    ).toBeNull();
  });

  it("writes a TSV with the documented columns to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-bulk-preview",
    )) as HTMLTextAreaElement;
    // Same fixture as the CSV test — including the comma + embedded
    // double-quote — so regressions in either exporter surface here.
    const batch = [
      'Bill was re-billed, "today"',
      "duplicate raised in error",
      "",
      "mystery operator phrase",
    ].join("\n");
    fireEvent.change(ta, { target: { value: batch } });
    fireEvent.click(screen.getByTestId("button-bulk-preview"));

    const copyBtn = await screen.findByTestId(
      "button-bulk-preview-copy-tsv",
    );
    fireEvent.click(copyBtn);

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = writeText.mock.calls[0]![0] as string;

    // No BOM (would corrupt the first cell on paste) and no trailing
    // newline (would leave a blank row beneath the data).
    expect(text.charCodeAt(0)).not.toBe(0xfeff);
    expect(text.endsWith("\n")).toBe(false);

    const lines = text.split("\n");
    expect(lines[0]).toBe("row\treason\tsource\tmatched_phrase\tcategory");
    // The reason has a quote in it → quoted-and-doubled per the same
    // RFC 4180-style rule the CSV exporter uses.
    expect(lines[1]).toBe(
      '1\t"Bill was re-billed, ""today"""\tmapping\tre-billed\tre_billed',
    );
    expect(lines[2]).toBe("2\tduplicate raised in error\tbuiltin\t\tduplicate");
    expect(lines[3]).toBe("3\t\tempty\t\t");
    expect(lines[4]).toBe("4\tmystery operator phrase\tbuiltin\t\tother");

    // Success toast (non-destructive) tells the admin where it went.
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Results copied",
        }),
      ),
    );
    const successCall = toastSpy.mock.calls.find(
      (c) => c[0]?.title === "Results copied",
    );
    expect(successCall![0].variant).toBeUndefined();
  });

  it("quotes a tab inside a reason so the spreadsheet paste keeps row+column alignment", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-bulk-preview",
    )) as HTMLTextAreaElement;
    // Operator vocab with a literal tab character — without
    // escaping, this would fan out into an extra column on paste.
    fireEvent.change(ta, {
      target: { value: "duplicate\twith tab\n" },
    });
    fireEvent.click(screen.getByTestId("button-bulk-preview"));

    const copyBtn = await screen.findByTestId(
      "button-bulk-preview-copy-tsv",
    );
    fireEvent.click(copyBtn);

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = writeText.mock.calls[0]![0] as string;
    const dataRow = text.split("\n")[1]!;
    // Reason cell wrapped in quotes; only four real tabs separate the
    // five columns.
    expect(dataRow).toBe('1\t"duplicate\twith tab"\tbuiltin\t\tduplicate');
    expect(dataRow.split("\t")).toHaveLength(6);
  });

  it("surfaces a destructive toast when the clipboard write fails", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    renderPage();
    const ta = (await screen.findByTestId(
      "textarea-bulk-preview",
    )) as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "duplicate billing\n" } });
    fireEvent.click(screen.getByTestId("button-bulk-preview"));

    const copyBtn = await screen.findByTestId(
      "button-bulk-preview-copy-tsv",
    );
    fireEvent.click(copyBtn);

    await waitFor(() =>
      expect(
        toastSpy.mock.calls.some(
          (c) =>
            c[0]?.title === "Could not copy results" &&
            c[0]?.variant === "destructive",
        ),
      ).toBe(true),
    );
  });
});
