import { describe, expect, it } from "vitest";
import {
  applyValidatablePatch,
  fingerprintText,
  proposalToPatch,
} from "../src/apply";
import { createStructuredProposal } from "../src/suggestions";
import { createReviewedProposal } from "../src/suggestions/review";
import { separateSelectionContinuation } from "../src/markdown/selectionBoundary";

function proposal(proposedText = "Sujet :\n- ajout\n\nreste") {
  const originalText = "Sujet : reste";
  const markdownContext = {
    before: "Avant\n",
    after: " suite de la ligne\nAprès",
  };
  const fullNote =
    markdownContext.before + originalText + markdownContext.after;
  return {
    fullNote,
    data: createStructuredProposal({
      id: "boundary",
      noteId: "Note.md",
      sourceFingerprint: fingerprintText(fullNote),
      operation: "add-information",
      interventionLevel: "enrichment",
      scope: {
        kind: "selection",
        range: {
          startOffset: markdownContext.before.length,
          endOffset: markdownContext.before.length + originalText.length,
        },
      },
      originalText,
      proposedText,
      markdownContext,
      protectedMarkdownRanges: [],
    }),
  };
}

describe("selection continuation boundaries", () => {
  it("keeps the boundary when its separate diff unit is excluded during partial acceptance", () => {
    const { fullNote, data } = proposal();
    const separator = data.changes.find(
      (change) =>
        change.sourceRange.startOffset === data.originalText.length &&
        change.originalText === "" &&
        change.proposedText === "\n\n",
    );
    expect(separator).toBeDefined();
    const patch = proposalToPatch(
      data,
      data.changes.filter(({ id }) => id !== separator!.id).map(({ id }) => id),
    );
    expect(applyValidatablePatch(fullNote, patch)).toBe(
      data.markdownContext!.before +
        data.proposedText +
        data.markdownContext!.after,
    );
    expect(
      patch.hunks.some(({ changeBlockId }) =>
        changeBlockId.endsWith(":selection-boundary"),
      ),
    ).toBe(true);
  });

  it("does not introduce a separator when rejecting all the enrichment", () => {
    const { fullNote, data } = proposal();
    const patch = proposalToPatch(data, []);
    expect(patch.hunks).toHaveLength(0);
    expect(applyValidatablePatch(fullNote, patch)).toBe(fullNote);
  });

  it("repairs a manual replacement and retains the original scope, fingerprint and outside text", () => {
    const { fullNote, data } = proposal();
    const raw = "Sujet :\n\n```txt\nExemple\n```";
    const reviewed = createReviewedProposal(data, raw);
    expect(reviewed.proposedText).toBe(raw + "\n\n");
    expect(reviewed.scope).toEqual(data.scope);
    expect(reviewed.sourceFingerprint).toBe(data.sourceFingerprint);
    expect(
      applyValidatablePatch(
        fullNote,
        proposalToPatch(
          reviewed,
          reviewed.changes.map(({ id }) => id),
        ),
      ),
    ).toBe(
      data.markdownContext!.before + raw + "\n\n" + data.markdownContext!.after,
    );
    expect(() =>
      applyValidatablePatch(
        fullNote + "!",
        proposalToPatch(
          reviewed,
          reviewed.changes.map(({ id }) => id),
        ),
      ),
    ).toThrow(/changed/);
  });

  it("keeps malformed generated blocks rejected", () => {
    expect(() => proposal("Sujet :\n\n```js\nconst x = 1;")).toThrow(
      /Markdown/,
    );
  });

  it("does not add duplicate breaks across repeated generation/review normalization", () => {
    const { data } = proposal();
    expect(createReviewedProposal(data, data.proposedText).proposedText).toBe(
      data.proposedText,
    );
  });

  it("leaves corrections and reformulations on partial lines unchanged", () => {
    const { data } = proposal();
    for (const operation of ["correct", "rephrase"] as const) {
      const text = "Sujet corrigé :\nUne phrase.";
      expect(separateSelectionContinuation({ ...data, operation }, text)).toBe(
        text,
      );
    }
  });
});
