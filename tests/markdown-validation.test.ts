import { describe, expect, it } from "vitest";
import { assertValidMarkdownChange } from "../src/markdown/validation";
import { diffText } from "../src/diff";
import { findProtectedMarkdownRanges } from "../src/markdown";
import {
  applyValidatablePatch,
  fingerprintText,
  proposalToPatch,
} from "../src/apply";
import { createStructuredProposal } from "../src/suggestions";

describe("Markdown structure validation", () => {
  it.each([
    "[[Note",
    "Note]]",
    "[Note](https://example.org",
    "[Note](foo(bar)",
    "`code",
    "```js\ncode",
    "~~~js\ncode",
    "<!-- comment",
    "%% comment",
    "$$x = 1",
    "---\ntitle: test",
  ])("rejects an introduced incomplete structure: %s", (proposed) => {
    expect(() => assertValidMarkdownChange("Texte", proposed)).toThrow(
      "incomplète",
    );
  });

  it.each([
    "[[Note]]",
    String.raw`[lien](foo\)bar)`,
    String.raw`[lien](foo\(bar)`,
    '[lien](foo "titre (")',
    "[lien](<foo(bar>)",
    "[lien](foo(bar))",
    "`code`",
    "```js\ncode\n```",
    "~~~js\ncode\n~~~",
    "<!-- comment -->",
    "%% comment %%",
    "$$x = 1$$",
    "---\ntitle: test\n---\nTexte",
    "> [!note]\n> ~~~js\n> code\n> ~~~",
    "Le prix est de 5 $ aujourd’hui.",
  ])("allows complete structures and literal prose: %s", (proposed) => {
    expect(() => assertValidMarkdownChange("Texte", proposed)).not.toThrow();
  });

  it("lets an existing incomplete note be edited without adding structural faults", () => {
    expect(() =>
      assertValidMarkdownChange(
        "Texte faux.\n```js\ncode",
        "Texte juste.\n```js\ncode",
      ),
    ).not.toThrow();
    expect(() => assertValidMarkdownChange("[[Note", "[[Note]]")).not.toThrow();
  });

  it("keeps distant small corrections and intervening protected links safe in a large note", () => {
    const prefix = "Texte inchangé.\n".repeat(4_000);
    const original =
      prefix + "Un texte faux. [[Note]] Une phrase fausse." + prefix;
    const proposed =
      prefix + "Un texte juste. [[Note]] Une phrase juste." + prefix;
    const proposal = createStructuredProposal({
      id: "large-safe",
      noteId: "Note.md",
      sourceFingerprint: fingerprintText(original),
      scope: { kind: "note" },
      operation: "correct",
      interventionLevel: "correction",
      originalText: original,
      proposedText: proposed,
      protectedMarkdownRanges: findProtectedMarkdownRanges(original),
    });
    expect(proposal.changes).toHaveLength(2);
    expect(
      applyValidatablePatch(
        original,
        proposalToPatch(
          proposal,
          proposal.changes.map(({ id }) => id),
        ),
      ),
    ).toBe(proposed);
  });

  it.each([
    ["😀", "😁"],
    ["😀", "𣘀"],
  ])(
    "does not split surrogate pairs in a large-note edit (%s -> %s)",
    (before, after) => {
      const prefix = "x ".repeat(30_000);
      const original = prefix + before + " suffixe";
      const proposed = prefix + after + " suffixe";
      const changes = diffText(original, proposed);
      expect(changes).toHaveLength(1);
      expect(changes[0]!.sourceRange).toEqual({
        startOffset: prefix.length,
        endOffset: prefix.length + before.length,
      });
      expect(changes[0]!.originalText).toBe(before);
      expect(changes[0]!.proposedText).toBe(after);
    },
  );

  it("uses a bounded coarse block for a very large rewrite", () => {
    const original = "a ".repeat(60_000);
    const proposed = "b ".repeat(60_000);
    const changes = diffText(original, proposed);
    expect(changes).toHaveLength(1);
    const change = changes[0]!;
    expect(
      original.slice(0, change.sourceRange.startOffset) +
        change.proposedText +
        original.slice(change.sourceRange.endOffset),
    ).toBe(proposed);
  });

  it("bounds the trace for large rewrites while preserving unchanged boundaries", () => {
    const original = `Début\n${Array.from({ length: 1_000 }, (_, i) => `ancien${i}`).join(" ")}\nFin`;
    const proposed = `Début\n${Array.from({ length: 1_000 }, (_, i) => `nouveau${i}`).join(" ")}\nFin`;
    const changes = diffText(original, proposed);
    expect(changes.length).toBeGreaterThan(0);
    const proposal = createStructuredProposal({
      id: "large",
      noteId: "Note.md",
      sourceFingerprint: fingerprintText(original),
      scope: { kind: "note" },
      operation: "restructure",
      interventionLevel: "restructuring",
      originalText: original,
      proposedText: proposed,
    });
    expect(
      applyValidatablePatch(
        original,
        proposalToPatch(
          proposal,
          proposal.changes.map(({ id }) => id),
        ),
      ),
    ).toBe(proposed);
    expect(changes[0]!.sourceRange.startOffset).toBeGreaterThanOrEqual(
      "Début\n".length,
    );
  });
});
