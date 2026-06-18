import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import {
  render,
  screen,
  cleanup,
  waitFor,
  fireEvent,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

beforeAll(() => {
  const proto = Element.prototype as unknown as Record<string, unknown>;
  if (typeof proto.scrollIntoView !== "function") {
    proto.scrollIntoView = () => undefined;
  }
});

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

beforeEach(() => {
  toastSpy.mockReset();
  window.history.replaceState({}, "", "/admin/cancellation-mappings");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/public-api/cancellation-mappings/usage")) {
        return new Response(JSON.stringify({ rows: [], days: 30 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/public-api/cancellation-mappings/unmapped")) {
        return new Response(
          JSON.stringify({
            rows: [
              {
                reason: "re-billd",
                count: 4,
                lastSeenAt: "2025-06-01T00:00:00Z",
                hint: {
                  kind: "mapping",
                  phrase: "re-billed",
                  category: "re_billed",
                  distance: 1,
                  mappingId: 1,
                },
              },
              {
                reason: "patient ask",
                count: 2,
                lastSeenAt: "2025-06-02T00:00:00Z",
                hint: {
                  kind: "builtin",
                  phrase: "patient asked",
                  category: "patient_request",
                  distance: 2,
                },
              },
              {
                reason: "totally unrelated xyz",
                count: 1,
                lastSeenAt: "2025-06-03T00:00:00Z",
              },
            ],
            days: 30,
            limit: 20,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/public-api/cancellation-mappings")) {
        return new Response(
          JSON.stringify({
            rows: [
              {
                id: 1,
                org_id: 1,
                phrase: "re-billed",
                category: "re_billed",
                created_by: null,
                created_at: "2025-01-01T00:00:00Z",
                updated_at: "2025-01-01T00:00:00Z",
              },
            ],
            builtinCategories: [],
          }),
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

describe("Task #814: unmapped-reason near-miss hints", () => {
  it("renders a 'Closest mapping' hint for a typo of an existing mapping", async () => {
    renderPage();
    const hint = await screen.findByTestId("unmapped-hint-0");
    expect(hint.textContent).toContain("Closest mapping");
    expect(hint.textContent).toContain("re-billed");
    expect(hint.textContent).toContain("re_billed");
  });

  it("renders an 'Almost matched built-in keyword' hint", async () => {
    renderPage();
    const hint = await screen.findByTestId("unmapped-hint-1");
    expect(hint.textContent).toContain("Almost matched built-in keyword");
    expect(hint.textContent).toContain("patient asked");
  });

  it("omits the hint when the row carries none", async () => {
    renderPage();
    await screen.findByTestId("unmapped-hint-0");
    expect(screen.queryByTestId("unmapped-hint-2")).toBeNull();
  });

  it("clicking a mapping hint opens the inline editor for that mapping", async () => {
    renderPage();
    const hint = await screen.findByTestId("unmapped-hint-0");
    fireEvent.click(hint);
    await waitFor(() =>
      expect(screen.queryByTestId("input-edit-phrase-1")).toBeTruthy(),
    );
    const phraseInput = screen.getByTestId(
      "input-edit-phrase-1",
    ) as HTMLInputElement;
    expect(phraseInput.value).toBe("re-billed");
  });

  it("clicking a built-in hint pre-fills the new-mapping phrase field", async () => {
    renderPage();
    const hint = await screen.findByTestId("unmapped-hint-1");
    fireEvent.click(hint);
    await waitFor(() => {
      const input = screen.getByTestId(
        "input-mapping-phrase",
      ) as HTMLInputElement;
      expect(input.value).toBe("patient asked");
    });
  });
});
