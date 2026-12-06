import { describe, expect, it, vi } from "vitest";
import * as markdownValidation from "../src/markdown/validation";
import {
  applyValidatablePatch,
  fingerprintText,
  PatchConflictError,
  proposalToPatch,
} from "../src/apply";
import { dependentChangeGroups, diffText } from "../src/diff";
import { createStructuredProposal } from "../src/suggestions";
import type { ProposedChangeBlock, StructuredProposal } from "../src/types";

function proposalFor(originalText: string, proposedText: string) {
  return createStructuredProposal({
    id: "coherence",
    noteId: "note.md",
    scope: { kind: "note" },
    sourceFingerprint: fingerprintText(originalText),
    operation: "correct",
    interventionLevel: "correction",
    originalText,
    proposedText,
  });
}

function arbitraryProposal(
  originalText: string,
  proposedText: string,
  changes: readonly ProposedChangeBlock[],
): StructuredProposal {
  return {
    id: "llm",
    noteId: "note.md",
    scope: { kind: "note" },
    sourceFingerprint: fingerprintText(originalText),
    operation: "correct",
    interventionLevel: "correction",
    originalText,
    proposedText,
    changes,
    warnings: [],
  };
}

function expectInvalidMarkdown(action: () => unknown) {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(PatchConflictError);
    if (!(error instanceof PatchConflictError)) {
      throw error;
    }
    expect(error.code).toBe("invalid-markdown");
    return;
  }
  throw new Error("Expected invalid-markdown conflict");
}

function applyIds(proposal: StructuredProposal, ids: readonly string[]) {
  return applyValidatablePatch(
    proposal.originalText,
    proposalToPatch(proposal, ids),
  );
}

describe("structurally coherent partial patches (A03)", () => {
  it.each([
    ["Note", "[[Note]]"],
    ["Note", "[Note](https://example.org)"],
    ["Note", "![Note](image.png)"],
    ["Note", "*Note*"],
    ["Note", "**Note**"],
    ["Note", "~~Note~~"],
    ["Note", "`Note`"],
    ["Note `interne`", "``Note `interne` ``"],
    ["[[Note]]", "Note"],
    ["[Note](https://example.org)", "Note"],
    ["**Note**", "Note"],
    ["`Note`", "Note"],
    ["Première ligne\nDeuxième ligne", "**Première ligne\nDeuxième ligne**"],
    ["😀 Note\r\nSuite", "😀 **Note\r\nSuite**"],
  ])("groups dependent inline syntax: %s -> %s", (original, proposed) => {
    const proposal = proposalFor(original, proposed);
    expect(proposal.changes).toHaveLength(1);
    expect(applyIds(proposal, [])).toBe(original);
    expect(applyIds(proposal, [proposal.changes[0]!.id])).toBe(proposed);
    expect(diffText(original, proposed)).toEqual(diffText(original, proposed));
  });

  it.each([
    ["alpha\nbeta", "```text\nalpha\nbeta\n```"],
    ["```text\nalpha\nbeta\n```", "~~~text\nalpha\nbeta\n~~~"],
    [
      "```text\nwrong\nunchanged\nbad\n```",
      "```text\nright\nunchanged\ngood\n```",
    ],
    [
      "> ~~~text\n> wrong\n> unchanged\n> bad\n> ~~~",
      "> ~~~text\n> right\n> unchanged\n> good\n> ~~~",
    ],
    [
      "| Titre | Valeur |\n| --- | --- |\n| wrong | bad |",
      "| Titre | Valeur |\n| --- | --- |\n| right | good |",
    ],
    [
      "Titre | Valeur\n--- | ---\nwrong | bad",
      "Titre | Valeur\n--- | ---\nright | good",
    ],
  ])("keeps fenced code and tables atomic: %s", (original, proposed) => {
    const proposal = proposalFor(original, proposed);
    expect(proposal.changes).toHaveLength(1);
    expect(applyIds(proposal, [proposal.changes[0]!.id])).toBe(proposed);
  });

  it("retains granularity for distant prose corrections even in the same paragraph", () => {
    const original = "Alpha wrong, beaucoup de mots inchangés, Omega bad.";
    const proposed = "Alpha right, beaucoup de mots inchangés, Omega good.";
    const proposal = proposalFor(original, proposed);
    expect(proposal.changes).toHaveLength(2);
    expect(applyIds(proposal, [proposal.changes[0]!.id])).toBe(
      "Alpha right, beaucoup de mots inchangés, Omega bad.",
    );
  });

  it("does not group plain label corrections inside an existing link", () => {
    const original = "[wrong texte inchangé bad](https://example.org)";
    const proposed = "[right texte inchangé good](https://example.org)";
    const proposal = proposalFor(original, proposed);
    expect(proposal.changes).toHaveLength(2);
    expect(applyIds(proposal, [proposal.changes[0]!.id])).toBe(
      "[right texte inchangé bad](https://example.org)",
    );
  });

  it("separates structural paragraphs from unrelated prose, retaining UTF-16 and CRLF", () => {
    const original = "😀 Note\r\n\r\nTexte wrong.\r\n\r\nAutre bad.";
    const proposed = "😀 [[Note]]\r\n\r\nTexte right.\r\n\r\nAutre good.";
    const proposal = proposalFor(original, proposed);
    expect(proposal.changes).toHaveLength(3);
    expect(proposal.changes[0]!.sourceRange).toEqual({
      startOffset: 3,
      endOffset: 7,
    });
    for (let mask = 0; mask < 8; mask += 1) {
      const ids = proposal.changes
        .filter((_, index) => (mask & (1 << index)) !== 0)
        .map(({ id }) => id);
      const result = applyIds(proposal, ids);
      expect(result).toBe(
        `😀 ${mask & 1 ? "[[Note]]" : "Note"}\r\n\r\nTexte ${mask & 2 ? "right" : "wrong"}.\r\n\r\nAutre ${mask & 4 ? "good" : "bad"}.`,
      );
    }
  });

  it.each([
    ["[[", "]]"],
    ["[", "](https://example.org)"],
    ["**", "**"],
    ["`", "`"],
    ["```text\n", "\n```"],
  ])(
    "rejects half of arbitrary LLM delimiter blocks (%s / %s)",
    (opening, closing) => {
      const original = "Note";
      const proposed = opening + original + closing;
      const proposal = arbitraryProposal(original, proposed, [
        {
          id: "open",
          kind: "insert",
          sourceRange: { startOffset: 0, endOffset: 0 },
          originalText: "",
          proposedText: opening,
        },
        {
          id: "close",
          kind: "insert",
          sourceRange: { startOffset: 4, endOffset: 4 },
          originalText: "",
          proposedText: closing,
        },
      ]);
      expect(
        dependentChangeGroups(original, proposed, proposal.changes),
      ).toEqual([["open", "close"]]);
      expectInvalidMarkdown(() => proposalToPatch(proposal, ["open"]));
      expectInvalidMarkdown(() => proposalToPatch(proposal, ["close"]));
      expect(applyIds(proposal, ["close", "open"])).toBe(proposed);
      expect(applyIds(proposal, [])).toBe(original);
    },
  );

  it("rejects incomplete dependent table changes even when the partial text would parse", () => {
    const original = "| wrong |\n| --- |\n| bad |";
    const proposed = "| right |\n| --- |\n| good |";
    const proposal = arbitraryProposal(original, proposed, [
      {
        id: "header",
        kind: "replace",
        sourceRange: { startOffset: 2, endOffset: 7 },
        originalText: "wrong",
        proposedText: "right",
      },
      {
        id: "row",
        kind: "replace",
        sourceRange: {
          startOffset: original.indexOf("bad"),
          endOffset: original.indexOf("bad") + 3,
        },
        originalText: "bad",
        proposedText: "good",
      },
    ]);
    expectInvalidMarkdown(() => proposalToPatch(proposal, ["header"]));
    expect(applyIds(proposal, ["header", "row"])).toBe(proposed);
  });

  it("checks both complete and selected text against the same original", () => {
    const original = "Alpha wrong.\n\nOmega bad.";
    const proposed = "Alpha right.\n\nOmega good.";
    const proposal = proposalFor(original, proposed);
    const validation = vi.spyOn(
      markdownValidation,
      "assertValidMarkdownChange",
    );
    try {
      proposalToPatch(proposal, [proposal.changes[1]!.id]);
      expect(validation).toHaveBeenCalledWith(original, proposed);
      expect(validation).toHaveBeenCalledWith(
        original,
        "Alpha wrong.\n\nOmega good.",
      );
    } finally {
      validation.mockRestore();
    }
  });

  it("validates a complete invalid proposal even when no changes are accepted", () => {
    const original = "Note";
    const proposed = "[[Note";
    const proposal = arbitraryProposal(original, proposed, [
      {
        id: "open",
        kind: "insert",
        sourceRange: { startOffset: 0, endOffset: 0 },
        originalText: "",
        proposedText: "[[",
      },
    ]);
    expectInvalidMarkdown(() => proposalFor(original, proposed));
    expectInvalidMarkdown(() => proposalToPatch(proposal, []));
    expectInvalidMarkdown(() => proposalToPatch(proposal, ["open"]));
  });

  it("allows safe prose corrections and repairs in an initially incomplete note", () => {
    const original = "[[Inachevée\n\nTexte wrong.";
    const proposal = proposalFor(original, "[[Inachevée\n\nTexte right.");
    expect(
      applyIds(
        proposal,
        proposal.changes.map(({ id }) => id),
      ),
    ).toBe("[[Inachevée\n\nTexte right.");
    const repair = proposalFor("[[Note", "[[Note]]");
    expect(
      applyIds(
        repair,
        repair.changes.map(({ id }) => id),
      ),
    ).toBe("[[Note]]");
  });

  it("validates the final full note, including a selection cutting a link boundary", () => {
    const note = "Avant [[Note]] après";
    const startOffset = note.indexOf("]] ");
    const proposal = arbitraryProposal("]]", "", [
      {
        id: "remove-close",
        kind: "delete",
        sourceRange: { startOffset: 0, endOffset: 2 },
        originalText: "]]",
        proposedText: "",
      },
    ]);
    // A hand-built patch also cannot bypass full-note validation.
    expectInvalidMarkdown(() =>
      applyValidatablePatch(note, {
        proposalId: proposal.id,
        noteId: proposal.noteId,
        scope: {
          kind: "selection",
          range: { startOffset, endOffset: startOffset + 2 },
        },
        sourceFingerprint: fingerprintText(note),
        hunks: [
          {
            changeBlockId: "remove-close",
            sourceRange: { startOffset, endOffset: startOffset + 2 },
            expectedText: "]]",
            replacementText: "",
          },
        ],
      }),
    );
  });
});
