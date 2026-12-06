import { describe, expect, it } from "vitest";
import {
  applyValidatablePatch,
  fingerprintText,
  PatchConflictError,
  proposalToPatch
} from "../src/apply";
import { createStructuredProposal } from "../src/suggestions";
import type { StructuredProposal, ValidatablePatch } from "../src/types";

function proposalFor(
  noteText: string,
  proposedText: string,
  originalText = noteText,
  startOffset = 0
): StructuredProposal {
  return createStructuredProposal({
    id: "proposal-1",
    noteId: "notes/example.md",
    sourceFingerprint: fingerprintText(noteText),
    scope:
      originalText === noteText
        ? { kind: "note" }
        : {
            kind: "selection",
            range: {
              startOffset,
              endOffset: startOffset + originalText.length
            }
          },
    operation: "correct",
    interventionLevel: "correction",
    originalText,
    proposedText
  });
}

function acceptAll(
  noteText: string,
  proposal: StructuredProposal
): string {
  const patch = proposalToPatch(
    proposal,
    proposal.changes.map(({ id }) => id)
  );
  return applyValidatablePatch(noteText, patch);
}

function expectConflict(
  action: () => unknown,
  code: PatchConflictError["code"]
): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(PatchConflictError);
    expect((error as PatchConflictError).code).toBe(code);
    return;
  }

  throw new Error(`Expected patch conflict ${code}`);
}

describe("deterministic text diff and patch engine", () => {
  it("uses a stable SHA-256 fingerprint", () => {
    expect(fingerprintText("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    expect(fingerprintText("ligne\r\n😀")).toBe(fingerprintText("ligne\r\n😀"));
    expect(fingerprintText("ligne\r\n😀")).not.toBe(fingerprintText("ligne\n😀"));
  });

  it.each([
    ["Bonjour monde", "Bonjour beau monde", "insert"],
    ["Bonjour beau monde", "Bonjour monde", "delete"],
    ["Bonjour monde", "Bonsoir monde", "replace"]
  ] as const)("applies a %s -> %s %s", (original, proposed, kind) => {
    const proposal = proposalFor(original, proposed);

    expect(proposal.changes).toHaveLength(1);
    expect(proposal.changes[0]!.kind).toBe(kind);
    expect(acceptAll(original, proposal)).toBe(proposed);
  });

  it("applies a scoped change at its UTF-16 base offset", () => {
    const note = "Préface\nTexte faux.\nSuite";
    const selection = "Texte faux.";
    const baseOffset = note.indexOf(selection);
    const proposal = proposalFor(note, "Texte juste.", selection, baseOffset);

    expect(acceptAll(note, proposal)).toBe(
      "Préface\nTexte juste.\nSuite"
    );
  });

  it("rejects a scoped proposal whose range disagrees with originalText", () => {
    const note = "Préface\nTexte faux.\nSuite";
    const selection = "Texte faux.";
    const baseOffset = note.indexOf(selection);
    const validProposal = proposalFor(
      note,
      "Texte juste.",
      selection,
      baseOffset
    );
    const proposal: StructuredProposal = {
      ...validProposal,
      scope: {
        kind: "selection",
        range: {
          startOffset: baseOffset,
          endOffset: baseOffset + selection.length + 1
        }
      }
    };

    expectConflict(
      () => proposalToPatch(proposal, proposal.changes.map(({ id }) => id)),
      "invalid-range"
    );
  });

  it("uses UTF-16 offsets for non-BMP Unicode text", () => {
    const original = "A 😀 café Z";
    const proposed = "A 😀 thé Z";
    const proposal = proposalFor(original, proposed);

    expect(proposal.changes).toHaveLength(1);
    expect(proposal.changes[0]!.sourceRange).toEqual({
      startOffset: 5,
      endOffset: 9
    });
    expect(proposal.changes[0]!.originalText).toBe("café");
    expect(acceptAll(original, proposal)).toBe(proposed);
  });

  it("sorts multiple hunks and supports partial acceptance", () => {
    const original = "Alpha wrong.\nMiddle stays.\nOmega bad.";
    const proposed = "Alpha right.\nMiddle stays.\nOmega good.";
    const proposal = proposalFor(original, proposed);

    expect(proposal.changes).toHaveLength(2);
    const reversedIds = proposal.changes.map(({ id }) => id).reverse();
    const completePatch = proposalToPatch(proposal, reversedIds);
    expect(applyValidatablePatch(original, completePatch)).toBe(proposed);

    const partialPatch = proposalToPatch(proposal, [proposal.changes[1]!.id]);
    expect(applyValidatablePatch(original, partialPatch)).toBe(
      "Alpha wrong.\nMiddle stays.\nOmega good."
    );
  });

  it("rejects a note modified after proposal creation", () => {
    const original = "Texte faux";
    const proposal = proposalFor(original, "Texte juste");
    const patch = proposalToPatch(proposal, [proposal.changes[0]!.id]);

    expectConflict(
      () => applyValidatablePatch("Texte faux!", patch),
      "stale-source"
    );
  });

  it("keeps a partial accepted proposal coherent and rejects a stale whole note", () => {
    const note = "Préface 😀\nAlpha wrong.\nMiddle stays.\nOmega bad.\nSuite";
    const originalText = "Alpha wrong.\nMiddle stays.\nOmega bad.";
    const scopeBaseOffset = note.indexOf(originalText);
    const proposal = proposalFor(
      note,
      "Alpha right.\nMiddle stays.\nOmega good.",
      originalText,
      scopeBaseOffset
    );
    const acceptedChange = proposal.changes[1]!;

    const patch = proposalToPatch(proposal, [acceptedChange.id]);

    expect(patch.hunks).toEqual([
      {
        changeBlockId: acceptedChange.id,
        sourceRange: {
          startOffset:
            scopeBaseOffset + acceptedChange.sourceRange.startOffset,
          endOffset:
            scopeBaseOffset + acceptedChange.sourceRange.endOffset
        },
        expectedText: "bad",
        replacementText: "good"
      }
    ]);
    expect(applyValidatablePatch(note, patch)).toBe(
      "Préface 😀\nAlpha wrong.\nMiddle stays.\nOmega good.\nSuite"
    );

    const staleOutsideScope = note.replace("Préface", "Avant-propos");
    expectConflict(
      () => applyValidatablePatch(staleOutsideScope, patch),
      "stale-source"
    );
  });

  it("rejects overlapping hunks without mutating the patch", () => {
    const current = "abcdefgh";
    const patch: ValidatablePatch = {
      proposalId: "proposal-overlap",
      noteId: "notes/example.md",
      sourceFingerprint: fingerprintText(current),
      scope: { kind: "note" },
      hunks: [
        {
          changeBlockId: "second",
          sourceRange: { startOffset: 3, endOffset: 6 },
          expectedText: "def",
          replacementText: "Y"
        },
        {
          changeBlockId: "first",
          sourceRange: { startOffset: 0, endOffset: 4 },
          expectedText: "abcd",
          replacementText: "X"
        }
      ]
    };

    expectConflict(
      () => applyValidatablePatch(current, patch),
      "overlapping-hunks"
    );
    expect(patch.hunks.map(({ changeBlockId }) => changeBlockId)).toEqual([
      "second",
      "first"
    ]);
  });

  it("rejects an expected source fragment that differs", () => {
    const current = "abcdef";
    const patch: ValidatablePatch = {
      proposalId: "proposal-mismatch",
      noteId: "notes/example.md",
      sourceFingerprint: fingerprintText(current),
      scope: { kind: "note" },
      hunks: [
        {
          changeBlockId: "wrong-fragment",
          sourceRange: { startOffset: 1, endOffset: 4 },
          expectedText: "xxx",
          replacementText: "B"
        }
      ]
    };

    expectConflict(
      () => applyValidatablePatch(current, patch),
      "expected-text-mismatch"
    );
  });

  it("rejects invalid UTF-16 ranges", () => {
    const current = "abc";
    const patch: ValidatablePatch = {
      proposalId: "proposal-range",
      noteId: "notes/example.md",
      sourceFingerprint: fingerprintText(current),
      scope: { kind: "note" },
      hunks: [
        {
          changeBlockId: "outside",
          sourceRange: { startOffset: 1, endOffset: 4 },
          expectedText: "bc",
          replacementText: "B"
        }
      ]
    };

    expectConflict(
      () => applyValidatablePatch(current, patch),
      "invalid-range"
    );
  });

  it("rejects unknown accepted change identifiers", () => {
    const original = "Avant";
    const proposal = proposalFor(original, "Après");

    expectConflict(
      () => proposalToPatch(proposal, ["missing"]),
      "unknown-change-id"
    );
  });
});
