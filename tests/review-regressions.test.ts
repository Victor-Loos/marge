import { describe, expect, it } from "vitest";
import { applyValidatablePatch, fingerprintText, proposalToPatch } from "../src/apply";
import { findProtectedMarkdownRanges, findMarkdownSection } from "../src/markdown";
import { assertProtectedMarkdownUnchanged } from "../src/markdown/preservation";
import { assertValidMarkdownChange, markdownStructureIssues } from "../src/markdown/validation";
import { selectInternalLinkCandidates } from "../src/internal-links";
import type { ValidatablePatch } from "../src/types";
import { createStructuredProposal } from "../src/suggestions";

describe("review: indented code protection", () => {
  it.each([
    "    const wrong = 1;\n    [[literal]]\n",
    "\tconst wrong = 1;\n\t[[literal]]\n",
    ">     const wrong = 1;\n>     [[literal]]\n",
    "-     const wrong = 1;\n      [[literal]]\n",
    "- item\n\n      const wrong = 1;\n      [[literal]]\n",
  ])("keeps indented code opaque: %s", (code) => {
    const text = code + "\nProse.";
    const ranges = findProtectedMarkdownRanges(text);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.kind).toBe("indented-code");
    expect(() => assertProtectedMarkdownUnchanged(text, text.replace("wrong", "right"), ranges)).toThrow("protégée");
    expect(selectInternalLinkCandidates([{ path: "wrong.md" }], text, "Source.md")).toEqual([]);
    expect(markdownStructureIssues(text).size).toBe(0);
  });

  it("includes internal blank lines but leaves following prose editable", () => {
    const text = "    code\r\n\r\n\tmore\r\n\r\nProse.";
    const ranges = findProtectedMarkdownRanges(text);
    expect(text.slice(ranges[0]!.startOffset, ranges[0]!.endOffset)).toBe("    code\r\n\r\n\tmore\r\n");
    expect(() => assertProtectedMarkdownUnchanged(text, text.replace("Prose.", "Texte."), ranges)).not.toThrow();
  });

  it.each(["Prose\n    continuation", "- Prose\n      continuation"])("does not treat paragraph continuation as code: %s", (text) => {
    expect(findProtectedMarkdownRanges(text)).toEqual([]);
  });

  it("does not infer a Setext heading from indented code", () => {
    const text = "# Vrai\n\n    literal\n    ---\n\nSuite\n# Fin\n";
    expect(findMarkdownSection(text, text.indexOf("Suite"))).toEqual({
      range: { startOffset: 0, endOffset: text.indexOf("# Fin") },
      headingPath: ["Vrai"],
    });
  });
});

describe("review: fenced code validation in containers", () => {
  it.each([
    "- ```ts\n  code\n  ```",
    "1. ~~~ts\n   code\n   ~~~",
    "- item\n\n    ```ts\n    code\n    ```",
    "> - ```ts\n>   code\n>   ```",
    "  ```ts\ncode\n```",
    "\t```ts\n\tcode\n\t```",
  ])("accepts complete code: %s", (text) => {
    expect(markdownStructureIssues(text).size).toBe(0);
    expect(() => assertValidMarkdownChange("Texte", text)).not.toThrow();
  });

  it.each([
    "- ```ts\n  code\n  ```",
    "1. ~~~ts\n   code\n   ~~~",
    "- item\n\n    ```ts\n    code\n    ```",
    "> - ```ts\n>   code\n>   ```",
  ])("rejects removal of the closing fence: %s", (text) => {
    expect(() => assertValidMarkdownChange(text, text.slice(0, text.lastIndexOf("\n")))).toThrow("incomplète");
  });

  it.each([
    "[ref]: https://example.org",
    '[ref]: https://example.org "Title"',
    '[ref]:\n  https://example.org\n  "Title"',
  ])("accepts a complete reference definition: %s", (text) => {
    expect(() => assertValidMarkdownChange("Prose", text)).not.toThrow();
  });
});

describe("review: patch scope enforcement", () => {
  const text = "Before target after";
  function patch(range: { startOffset: number; endOffset: number }): ValidatablePatch {
    return {
      proposalId: "p", noteId: "Note.md", sourceFingerprint: fingerprintText(text),
      scope: { kind: "selection", range: { startOffset: 7, endOffset: 13 } },
      hunks: [{ changeBlockId: "c", sourceRange: range, expectedText: text.slice(range.startOffset, range.endOffset), replacementText: "X" }],
    };
  }
  it.each([
    { startOffset: 0, endOffset: 6 },
    { startOffset: 12, endOffset: 15 },
    { startOffset: 6, endOffset: 6 },
    { startOffset: 14, endOffset: 14 },
  ])("rejects a hunk outside the selected scope: %o", (range) => {
    expect(() => applyValidatablePatch(text, patch(range))).toThrow("outside");
  });
  it.each([
    { startOffset: 7, endOffset: 7 },
    { startOffset: 13, endOffset: 13 },
    { startOffset: 7, endOffset: 13 },
  ])("allows changes at scope boundaries: %o", (range) => {
    expect(() => applyValidatablePatch(text, patch(range))).not.toThrow();
  });
  it("rejects an invalid scope even with no accepted hunks", () => {
    const invalid = { ...patch({ startOffset: 7, endOffset: 13 }), scope: { kind: "section" as const, range: { startOffset: 7, endOffset: text.length + 1 } }, hunks: [] };
    expect(() => applyValidatablePatch(text, invalid)).toThrow("invalid UTF-16 range");
  });

  it("rejects a proposal that changes indented code before review", () => {
    const original = "    wrong code\n\nProse wrong.";
    expect(() => createStructuredProposal({
      id: "p", noteId: "Note.md", sourceFingerprint: fingerprintText(original),
      scope: { kind: "note" }, operation: "correct", interventionLevel: "correction",
      originalText: original, proposedText: original.replace("wrong code", "right code"),
      protectedMarkdownRanges: findProtectedMarkdownRanges(original),
    })).toThrow("protégée");
  });
});

describe("review: nested Markdown link labels", () => {
  it.each([
    "[label [nested]](note.md)",
    "![label [nested]](image.png)",
    "[label [nested]][ref]",
    "[label `]` suffix](note.md)",
    "[label $x$ suffix](note.md)",
    String.raw`[label \[literal\]](note.md)`,
  ])("protects the complete link with disjoint ranges: %s", (link) => {
    const ranges = findProtectedMarkdownRanges(link);
    expect(ranges).toEqual([{ kind: "markdown-link", startOffset: 0, endOffset: link.length }]);
    expect(() => assertProtectedMarkdownUnchanged(link, link.replace("label", "changed"), ranges)).toThrow("protégée");
    expect(() => assertValidMarkdownChange("Prose", link)).not.toThrow();
  });

  it("never exposes the tail of a label containing inline code as prose", () => {
    const original = "[label `code` Concept](note.md)";
    expect(selectInternalLinkCandidates([{ path: "Concept.md" }], original, "Source.md")).toEqual([]);
  });
});
