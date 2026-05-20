import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";

const toastMock = vi.fn();
vi.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: toastMock, dismiss: vi.fn(), toasts: [] }),
}));

import { useToast } from "@/hooks/use-toast";
import {
  buildUndoClearDefaultViewHistoryMutationOptions,
  describeUndoClearDefaultViewHistoryError,
  type UndoClearDefaultViewHistoryResult,
} from "../_undo-clear-default-view-history";

// Task #598 — lock in the friendlier copy the Default-view Undo
// toast renders for each of the three 410 error codes the server
// can return (Task #540: undo_expired / undo_consumed /
// undo_not_yours). The server-side integration suite already
// covers that the codes get emitted; this suite covers that the
// client actually translates each code into its tailored line. A
// regression in either direction (server stops returning the code,
// or the page stops feeding it through the mapper) makes a case
// here fail.
//
// We exercise the real `useMutation` config the page mounts (built
// by buildUndoClearDefaultViewHistoryMutationOptions, which the
// page imports from _undo-clear-default-view-history.ts) so a
// future refactor that drops the mapping from the page would also
// have to drop this builder, and the test would fail to compile.

function Harness({
  fetcher,
}: {
  fetcher: (token: string) => Promise<UndoClearDefaultViewHistoryResult>;
}) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <QueryClientProvider client={qc}>
      <HarnessInner fetcher={fetcher} qc={qc} />
    </QueryClientProvider>
  );
}

function HarnessInner({
  fetcher,
  qc,
}: {
  fetcher: (token: string) => Promise<UndoClearDefaultViewHistoryResult>;
  qc: QueryClient;
}) {
  // Mirror the page exactly: pull `toast` from useToast and build
  // the mutation options via the shared builder. We don't shortcut
  // the toast wiring — that's the wiring the test is here to lock.
  const { toast } = useToast();
  const mut = useMutation(
    buildUndoClearDefaultViewHistoryMutationOptions({ toast, qc, fetcher }),
  );
  return (
    <button
      type="button"
      data-testid="trigger-undo"
      onClick={() => mut.mutate("tok-abc")}
    >
      undo
    </button>
  );
}

// Mirrors jsonFetch's failure path: 410 from the server becomes a
// thrown Error whose `.message` is the server's `error` code.
function rejectingFetcher(code: string) {
  return vi.fn(async (_token: string) => {
    throw new Error(code);
  });
}

beforeEach(() => {
  toastMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("WebhookSubscriptions — undo clear default-view history toast copy", () => {
  it("renders the 'window expired' line when the server returns undo_expired", async () => {
    const user = userEvent.setup();
    render(<Harness fetcher={rejectingFetcher("undo_expired")} />);

    await user.click(screen.getByTestId("trigger-undo"));

    await waitFor(() => expect(toastMock).toHaveBeenCalledTimes(1));
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't undo the clear",
        description:
          "The undo window has expired — those entries are gone for good.",
        variant: "destructive",
      }),
    );
  });

  it("renders the 'already used / stale link' line when the server returns undo_consumed", async () => {
    const user = userEvent.setup();
    render(<Harness fetcher={rejectingFetcher("undo_consumed")} />);

    await user.click(screen.getByTestId("trigger-undo"));

    await waitFor(() => expect(toastMock).toHaveBeenCalledTimes(1));
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't undo the clear",
        description:
          "That undo has already been used (or the link is no longer valid). The history is up to date.",
        variant: "destructive",
      }),
    );
  });

  it("renders the 'belongs to another admin' line when the server returns undo_not_yours", async () => {
    const user = userEvent.setup();
    render(<Harness fetcher={rejectingFetcher("undo_not_yours")} />);

    await user.click(screen.getByTestId("trigger-undo"));

    await waitFor(() => expect(toastMock).toHaveBeenCalledTimes(1));
    expect(toastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Couldn't undo the clear",
        description:
          "That undo link belongs to a different admin and can't be used from this account.",
        variant: "destructive",
      }),
    );
  });

  it("falls back to the raw error message for unknown failures (network blip / 5xx)", () => {
    // The fallback isn't a Task #540 code — but it IS the safety
    // net that keeps the three friendlier lines from accidentally
    // swallowing a real server error. Asserting it here means a
    // refactor that hard-codes one of the friendly lines as a
    // default would also fail.
    expect(describeUndoClearDefaultViewHistoryError("Request failed (502)"))
      .toBe("Request failed (502)");
  });
});
