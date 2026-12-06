import { describe, expect, it } from "vitest";
import {
  applyValidatablePatch,
  fingerprintText,
  proposalToPatch,
} from "../src/apply";
import { findProtectedMarkdownRanges } from "../src/markdown";
import { assertProtectedMarkdownUnchanged } from "../src/markdown/preservation";
import { assertValidMarkdownChange } from "../src/markdown/validation";
import { createStructuredProposal } from "../src/suggestions";
import { createReviewedProposal } from "../src/suggestions/review";

describe("audit: complete Markdown link protection", () => {
  it.each(["\n", "\r\n", "\r"])(
    "protects multiline labels, destinations and titles with %j endings",
    (ending) => {
      for (const link of [
        `[Read${ending}my page](target.md)`,
        `![Read${ending}my image](image.png)`,
        `[Read](${ending}target.md${ending})`,
        `[Read](${ending}<target(with-parenthesis>${ending})`,
        `[Read](target.md${ending}"a title${ending}continued"${ending})`,
        `[Read${ending}my page][reference]`,
      ]) {
        const ranges = findProtectedMarkdownRanges(link);
        expect(ranges).toEqual([
          { kind: "markdown-link", startOffset: 0, endOffset: link.length },
        ]);
        expect(() => assertValidMarkdownChange("Prose", link)).not.toThrow();
        const edited = link.replace(/Read|target|continued/, "Changed");
        expect(() =>
          assertProtectedMarkdownUnchanged(link, edited, ranges),
        ).toThrow();
      }
    },
  );

  it.each(["[Reference]", "![Reference]", "[MULTI\n WORD]", "[straße]"])(
    "protects shortcut references with matching definitions: %s",
    (link) => {
      const text = `${link}\n\n[reference]: note.md\n[multi word]: other.md\n[STRASSE]: street.md`;
      const ranges = findProtectedMarkdownRanges(text);
      expect(ranges[0]).toEqual({
        kind: "markdown-link", startOffset: 0, endOffset: link.length,
      });
      expect(() =>
        assertProtectedMarkdownUnchanged(
          text, text.replace(link, "[Changed]"), ranges,
        ),
      ).toThrow();
    },
  );

  it("leaves ordinary brackets editable and ignores definitions inside code", () => {
    const text = "[ordinary]\n\n```md\n[ordinary]: note.md\n```";
    const ranges = findProtectedMarkdownRanges(text);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]?.kind).toBe("fenced-code");
    expect(() =>
      assertProtectedMarkdownUnchanged(
        text, text.replace("[ordinary]", "[edited]"), ranges,
      ),
    ).not.toThrow();
  });

  it("does not consume a new paragraph while searching for a link ending", () => {
    const text = "[ordinary\n\nnew paragraph](target.md)";
    expect(findProtectedMarkdownRanges(text)).toEqual([]);
  });

  it.each(["# Heading", "---", "> A new quote", "- A new list", "```md"])(
    "does not consume a new block while searching for a link label: %s",
    (block) => {
      const text = `[ordinary\n${block}\nnew paragraph](target.md)`;
      expect(
        findProtectedMarkdownRanges(text).some(({ kind }) => kind === "markdown-link"),
      ).toBe(false);
    },
  );

  it("recognizes a multiline reference definition without reporting invalid Markdown", () => {
    const text = "[multi word]\n\n[multi\n word]: target.md";
    const ranges = findProtectedMarkdownRanges(text);
    expect(
      ranges.map(({ startOffset, endOffset }) => text.slice(startOffset, endOffset)),
    ).toEqual(["[multi word]", "[multi\n word]: target.md"]);
    expect(() => assertValidMarkdownChange("Prose", text)).not.toThrow();
  });

  it.each(["$file", "`file"])(
    "keeps destination syntax opaque and following prose editable: %s",
    (destination) => {
      const link = `[Read](https://example.com/${destination})`;
      const text = `${link} prose faux. $x$ [Other](other.md)`;
      const ranges = findProtectedMarkdownRanges(text);
      expect(
        ranges.map(({ kind, startOffset, endOffset }) => [
          kind, text.slice(startOffset, endOffset),
        ]),
      ).toEqual([
        ["markdown-link", link],
        ["inline-math", "$x$"],
        ["markdown-link", "[Other](other.md)"],
      ]);
      expect(() =>
        assertProtectedMarkdownUnchanged(text, text.replace("faux", "juste"), ranges),
      ).not.toThrow();
      expect(() =>
        assertProtectedMarkdownUnchanged(text, text.replace("$x$", "$y$"), ranges),
      ).toThrow();
    },
  );
});

it("allows undoing all condensation edits to an unchanged note while enforcing limits on remaining edits", () => {
  const originalText = "Un texte beaucoup trop long.";
  const source = {
    ...createStructuredProposal({
      id: "condense",
      noteId: "Note.md",
      sourceFingerprint: fingerprintText(originalText),
      scope: { kind: "note" },
      operation: "condense",
      interventionLevel: "rephrasing",
      originalText,
      proposedText: "Un texte long.",
      protectedMarkdownRanges: [],
    }),
    maxProposedCharacters: originalText.length - 1,
  };
  const reviewed = createReviewedProposal(source, originalText);
  expect(reviewed.changes).toEqual([]);
  expect(applyValidatablePatch(originalText, proposalToPatch(reviewed, []))).toBe(
    originalText,
  );
  expect(() =>
    createReviewedProposal(source, originalText.replace("long", "bref")),
  ).toThrow();
});
