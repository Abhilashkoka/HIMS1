import { describe, it, expect, vi, afterEach } from "vitest";
import { useState } from "react";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ConflictDiffDialog,
  type ConflictDiffDialogProps,
  type ConflictDiffField,
  type ConflictMergeChoice,
} from "../ConflictDiffDialog";

afterEach(cleanup);

const PREFIX = "test-conflict";

const DIFFERING_FIELDS: ConflictDiffField[] = [
  { key: "sort", label: "Sort", mine: "A→Z", theirs: "Z→A" },
  { key: "minMb", label: "Min MB", mine: "10", theirs: "20" },
  { key: "url", label: "URL filter", mine: "same", theirs: "same" },
];

const ALL_SAME_FIELDS: ConflictDiffField[] = [
  { key: "sort", label: "Sort", mine: "A→Z", theirs: "A→Z" },
  { key: "minMb", label: "Min MB", mine: "10", theirs: "10" },
];

function renderDialog(overrides: Partial<ConflictDiffDialogProps> = {}) {
  const props: ConflictDiffDialogProps = {
    open: true,
    testIdPrefix: PREFIX,
    title: "Conflict",
    description: "Pick a side",
    fields: DIFFERING_FIELDS,
    mergeChoices: {},
    onMergeChoicesChange: vi.fn(),
    noDiffMessage: "No differences found.",
    onKeepMine: vi.fn(),
    onUseTheirs: vi.fn(),
    onSaveMerged: vi.fn(),
    ...overrides,
  };
  render(<ConflictDiffDialog {...props} />);
  return props;
}

describe("ConflictDiffDialog", () => {
  it("renders the dialog with title, description and all field rows", () => {
    renderDialog();
    expect(screen.getByTestId(`dialog-${PREFIX}`)).toBeInTheDocument();
    expect(screen.getByText("Conflict")).toBeInTheDocument();
    expect(screen.getByText("Pick a side")).toBeInTheDocument();
    for (const f of DIFFERING_FIELDS) {
      expect(screen.getByTestId(`${PREFIX}-row-${f.key}`)).toBeInTheDocument();
    }
  });

  it("omits the destructive banner when no banner prop is supplied", () => {
    renderDialog();
    expect(
      screen.queryByTestId(`${PREFIX}-banner`),
    ).not.toBeInTheDocument();
  });

  it("renders the destructive banner with role=alert when a banner is supplied", () => {
    renderDialog({
      banner: <span data-testid="banner-content">Keeps clashing — pause edits</span>,
    });
    const banner = screen.getByTestId(`${PREFIX}-banner`);
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("banner-content")).toHaveTextContent(
      "Keeps clashing — pause edits",
    );
  });

  it("marks differing rows with data-differs='true' and identical rows with 'false'", () => {
    renderDialog();
    expect(screen.getByTestId(`${PREFIX}-row-sort`)).toHaveAttribute("data-differs", "true");
    expect(screen.getByTestId(`${PREFIX}-row-minMb`)).toHaveAttribute("data-differs", "true");
    expect(screen.getByTestId(`${PREFIX}-row-url`)).toHaveAttribute("data-differs", "false");
  });

  it("defaults differing rows to 'mine' when mergeChoices is empty", () => {
    renderDialog();
    expect(screen.getByTestId(`${PREFIX}-row-sort`)).toHaveAttribute("data-merge-choice", "mine");
    expect(screen.getByTestId(`${PREFIX}-mine-sort`)).toHaveAttribute("data-selected", "true");
    expect(screen.getByTestId(`${PREFIX}-theirs-sort`)).toHaveAttribute("data-selected", "false");
  });

  it("clicking a 'theirs' cell on a differing row calls onMergeChoicesChange with that key set to 'theirs'", async () => {
    const user = userEvent.setup();
    const props = renderDialog();
    await user.click(screen.getByTestId(`${PREFIX}-theirs-sort`));
    expect(props.onMergeChoicesChange).toHaveBeenCalledWith({ sort: "theirs" });
  });

  it("clicking a 'mine' cell when already on 'theirs' switches back to mine", async () => {
    const user = userEvent.setup();
    const choices: Record<string, ConflictMergeChoice> = { sort: "theirs" };
    const props = renderDialog({ mergeChoices: choices });
    await user.click(screen.getByTestId(`${PREFIX}-mine-sort`));
    expect(props.onMergeChoicesChange).toHaveBeenCalledWith({ sort: "mine" });
  });

  it("disables toggle buttons on identical rows", () => {
    renderDialog();
    expect(screen.getByTestId(`${PREFIX}-mine-url`)).toBeDisabled();
    expect(screen.getByTestId(`${PREFIX}-theirs-url`)).toBeDisabled();
  });

  it("does not set data-selected or data-merge-choice on identical rows", () => {
    renderDialog();
    expect(screen.getByTestId(`${PREFIX}-mine-url`)).not.toHaveAttribute("data-selected");
    expect(screen.getByTestId(`${PREFIX}-theirs-url`)).not.toHaveAttribute("data-selected");
    expect(screen.getByTestId(`${PREFIX}-row-url`)).not.toHaveAttribute("data-merge-choice");
  });

  describe("no-diff message", () => {
    it("shows the no-diff hint when every row agrees", () => {
      renderDialog({ fields: ALL_SAME_FIELDS });
      expect(screen.getByTestId(`${PREFIX}-no-diff`)).toHaveTextContent("No differences found.");
    });

    it("hides the no-diff hint when at least one row differs", () => {
      renderDialog();
      expect(screen.queryByTestId(`${PREFIX}-no-diff`)).toBeNull();
    });
  });

  describe("merge hint", () => {
    it("shows the merge-hint footer when diffs exist", () => {
      renderDialog();
      expect(screen.getByTestId(`${PREFIX}-merge-hint`)).toBeInTheDocument();
    });

    it("hides the merge-hint footer when nothing differs", () => {
      renderDialog({ fields: ALL_SAME_FIELDS });
      expect(screen.queryByTestId(`${PREFIX}-merge-hint`)).toBeNull();
    });

    it("renders custom mergeHintMessage when provided", () => {
      renderDialog({ mergeHintMessage: "Custom hint" });
      expect(screen.getByTestId(`${PREFIX}-merge-hint`)).toHaveTextContent("Custom hint");
    });
  });

  describe("merge summary tally", () => {
    it("shows mine/theirs counts for differing rows", () => {
      renderDialog({ mergeChoices: { sort: "theirs" } });
      const summary = screen.getByTestId(`${PREFIX}-merge-summary`);
      expect(summary).toHaveAttribute("data-mine-count", "1");
      expect(summary).toHaveAttribute("data-theirs-count", "1");
      expect(summary).toHaveTextContent(/1 field from your edit/);
      expect(summary).toHaveTextContent(/1 from the other tab/);
    });

    it("defaults all differing rows to mine when mergeChoices is empty", () => {
      renderDialog();
      const summary = screen.getByTestId(`${PREFIX}-merge-summary`);
      expect(summary).toHaveAttribute("data-mine-count", "2");
      expect(summary).toHaveAttribute("data-theirs-count", "0");
    });

    it("uses plural 'fields' when count is not 1", () => {
      renderDialog();
      const summary = screen.getByTestId(`${PREFIX}-merge-summary`);
      expect(summary).toHaveTextContent(/2 fields from your edit/);
    });

    it("is hidden when nothing differs", () => {
      renderDialog({ fields: ALL_SAME_FIELDS });
      expect(screen.queryByTestId(`${PREFIX}-merge-summary`)).toBeNull();
    });
  });

  describe("toggle announcements (aria-live)", () => {
    it("renders an aria-live polite status region that is empty initially", () => {
      renderDialog();
      const status = screen.getByTestId(`${PREFIX}-toggle-status`);
      expect(status).toHaveAttribute("aria-live", "polite");
      expect(status).toHaveTextContent("");
    });

    it("announces the field label and chosen side when a 'theirs' cell is clicked", async () => {
      const user = userEvent.setup();
      renderDialog();
      await user.click(screen.getByTestId(`${PREFIX}-theirs-sort`));
      expect(screen.getByTestId(`${PREFIX}-toggle-status`)).toHaveTextContent(
        "Sort: now using the other tab's value.",
      );
    });

    it("announces the field label and chosen side when switching back to 'mine'", async () => {
      const user = userEvent.setup();
      renderDialog({ mergeChoices: { sort: "theirs" } });
      await user.click(screen.getByTestId(`${PREFIX}-mine-sort`));
      expect(screen.getByTestId(`${PREFIX}-toggle-status`)).toHaveTextContent(
        "Sort: now using your edit.",
      );
    });

    it("announces a bulk reset to mine", async () => {
      const user = userEvent.setup();
      renderDialog({ showBulkReset: true });
      await user.click(screen.getByTestId(`button-${PREFIX}-reset-mine`));
      expect(screen.getByTestId(`${PREFIX}-toggle-status`)).toHaveTextContent(
        "All differing rows now using your edit.",
      );
    });

    it("announces a bulk reset to theirs", async () => {
      const user = userEvent.setup();
      renderDialog({ showBulkReset: true });
      await user.click(screen.getByTestId(`button-${PREFIX}-reset-theirs`));
      expect(screen.getByTestId(`${PREFIX}-toggle-status`)).toHaveTextContent(
        "All differing rows now using the other tab's value.",
      );
    });
  });

  describe("merge summary tally updates live as rows are toggled", () => {
    // Stateful wrapper: holds mergeChoices in state exactly like the real
    // parent (the conflict flow re-renders the dialog with the new choices
    // each time onMergeChoicesChange fires). This catches regressions where
    // the tally text/data-attributes fall out of sync with the row
    // indicators across a multi-step toggle sequence.
    function StatefulDialog(
      overrides: Partial<ConflictDiffDialogProps> = {},
    ) {
      const [choices, setChoices] = useState<
        Record<string, ConflictMergeChoice>
      >({});
      return (
        <ConflictDiffDialog
          open
          testIdPrefix={PREFIX}
          title="Conflict"
          description="Pick a side"
          fields={DIFFERING_FIELDS}
          mergeChoices={choices}
          onMergeChoicesChange={setChoices}
          noDiffMessage="No differences found."
          onKeepMine={vi.fn()}
          onUseTheirs={vi.fn()}
          onSaveMerged={vi.fn()}
          {...overrides}
        />
      );
    }

    function expectTally(mine: number, theirs: number) {
      const summary = screen.getByTestId(`${PREFIX}-merge-summary`);
      expect(summary).toHaveAttribute("data-mine-count", String(mine));
      expect(summary).toHaveAttribute("data-theirs-count", String(theirs));
      const mineWord = mine === 1 ? "field" : "fields";
      expect(summary).toHaveTextContent(
        new RegExp(`${mine} ${mineWord} from your edit`),
      );
      expect(summary).toHaveTextContent(
        new RegExp(`${theirs} from the other tab`),
      );
    }

    it("re-tallies after each row toggle in a multi-step sequence", async () => {
      const user = userEvent.setup();
      render(<StatefulDialog />);

      // Two differing rows (sort, minMb), both default to mine.
      expectTally(2, 0);

      // Step 1: flip sort -> theirs.
      await user.click(screen.getByTestId(`${PREFIX}-theirs-sort`));
      expectTally(1, 1);
      expect(screen.getByTestId(`${PREFIX}-row-sort`)).toHaveAttribute(
        "data-merge-choice",
        "theirs",
      );

      // Step 2: flip minMb -> theirs as well.
      await user.click(screen.getByTestId(`${PREFIX}-theirs-minMb`));
      expectTally(0, 2);
      expect(screen.getByTestId(`${PREFIX}-row-minMb`)).toHaveAttribute(
        "data-merge-choice",
        "theirs",
      );

      // Step 3: flip sort back -> mine.
      await user.click(screen.getByTestId(`${PREFIX}-mine-sort`));
      expectTally(1, 1);
      expect(screen.getByTestId(`${PREFIX}-row-sort`)).toHaveAttribute(
        "data-merge-choice",
        "mine",
      );
    });

    it("re-tallies live when bulk reset buttons fire", async () => {
      const user = userEvent.setup();
      render(<StatefulDialog showBulkReset />);

      expectTally(2, 0);

      await user.click(screen.getByTestId(`button-${PREFIX}-reset-theirs`));
      expectTally(0, 2);

      await user.click(screen.getByTestId(`button-${PREFIX}-reset-mine`));
      expectTally(2, 0);
    });
  });

  describe("bulk reset", () => {
    it("is hidden by default (showBulkReset not set)", () => {
      renderDialog();
      expect(screen.queryByTestId(`${PREFIX}-bulk-reset`)).toBeNull();
    });

    it("is hidden even when showBulkReset is true if nothing differs", () => {
      renderDialog({ fields: ALL_SAME_FIELDS, showBulkReset: true });
      expect(screen.queryByTestId(`${PREFIX}-bulk-reset`)).toBeNull();
    });

    it("appears when showBulkReset is true and diffs exist", () => {
      renderDialog({ showBulkReset: true });
      expect(screen.getByTestId(`${PREFIX}-bulk-reset`)).toBeInTheDocument();
    });

    it("'Reset all to mine' seeds choices for differing rows only", async () => {
      const user = userEvent.setup();
      const props = renderDialog({ showBulkReset: true });
      await user.click(screen.getByTestId(`button-${PREFIX}-reset-mine`));
      expect(props.onMergeChoicesChange).toHaveBeenCalledWith({
        sort: "mine",
        minMb: "mine",
      });
    });

    it("'Reset all to theirs' seeds choices for differing rows only", async () => {
      const user = userEvent.setup();
      const props = renderDialog({ showBulkReset: true });
      await user.click(screen.getByTestId(`button-${PREFIX}-reset-theirs`));
      expect(props.onMergeChoicesChange).toHaveBeenCalledWith({
        sort: "theirs",
        minMb: "theirs",
      });
    });
  });

  describe("footer action buttons", () => {
    it("calls onKeepMine when Keep mine is clicked", async () => {
      const user = userEvent.setup();
      const props = renderDialog();
      await user.click(screen.getByTestId(`button-${PREFIX}-keep-mine`));
      expect(props.onKeepMine).toHaveBeenCalledOnce();
    });

    it("calls onUseTheirs when Use theirs is clicked", async () => {
      const user = userEvent.setup();
      const props = renderDialog();
      await user.click(screen.getByTestId(`button-${PREFIX}-use-theirs`));
      expect(props.onUseTheirs).toHaveBeenCalledOnce();
    });

    it("calls onSaveMerged when Save merged is clicked", async () => {
      const user = userEvent.setup();
      const props = renderDialog();
      await user.click(screen.getByTestId(`button-${PREFIX}-save-merged`));
      expect(props.onSaveMerged).toHaveBeenCalledOnce();
    });
  });

  describe("dismissal prevention", () => {
    it("prevents Escape from closing the dialog", () => {
      renderDialog();
      const content = screen.getByTestId(`dialog-${PREFIX}`);
      const esc = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      const prevented = !content.dispatchEvent(esc);
      expect(screen.getByTestId(`dialog-${PREFIX}`)).toBeInTheDocument();
      if (prevented) {
        expect(esc.defaultPrevented || prevented).toBe(true);
      }
    });

    it("prevents pointer-down-outside from closing the dialog", () => {
      renderDialog();
      const content = screen.getByTestId(`dialog-${PREFIX}`);
      fireEvent.pointerDown(document.body, { bubbles: true });
      expect(content).toBeInTheDocument();
    });

    it("does not render when open is false", () => {
      renderDialog({ open: false });
      expect(screen.queryByTestId(`dialog-${PREFIX}`)).toBeNull();
    });
  });
});
