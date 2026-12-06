import { describe, expect, it } from "vitest";
import {
  applyValidatablePatch,
  fingerprintText,
  proposalToPatch,
} from "../src/apply";
import { findProtectedMarkdownRanges } from "../src/markdown";
import { createStructuredProposal } from "../src/suggestions";
import { createReviewedProposal } from "../src/suggestions/review";
import {
  createReviewUnits,
  renderReviewDraft,
  reviewDependencies,
  deleteReviewLine,
} from "../src/ui/reviewDraft";
import { splitDiffLines } from "../src/ui/diffPresentation";

function proposal(originalText: string, proposedText: string) {
  return createStructuredProposal({
    id: "p",
    noteId: "Note.md",
    sourceFingerprint: fingerprintText(originalText),
    scope: { kind: "note" },
    operation: "correct",
    interventionLevel: "correction",
    originalText,
    proposedText,
    protectedMarkdownRanges: findProtectedMarkdownRanges(originalText),
  });
}

it("separates punctuation and independent words on the same line", () => {
  const data = proposal("Salut coment tu vat ?", "Salut, comment tu vas ?");
  const units = createReviewUnits(data);
  expect(units.map(({ proposedText }) => proposedText)).toEqual([
    ",",
    "comment",
    "vas",
  ]);
  const snapshot = JSON.stringify(data);
  const selected = new Set(
    units
      .filter(({ proposedText }) => proposedText !== "vas")
      .map(({ id }) => id),
  );
  expect(
    renderReviewDraft(data.originalText, units, selected, new Map()).text,
  ).toBe("Salut, comment tu vat ?");
  expect(JSON.stringify(data)).toBe(snapshot);
});

it("keeps UTF-16 positions, CRLF, whitespace and original text outside replacements", () => {
  const data = proposal(
    "😀 ancien\r\n\tfin  \r\n",
    "😀 nouveau\r\n\tsuite  \r\n",
  );
  const units = createReviewUnits(data);
  const draft = renderReviewDraft(
    data.originalText,
    units,
    new Set(units.map(({ id }) => id)),
    new Map([[units[0]!.id, "  à moi 🧑‍💻  "]]),
  );
  expect(draft.text).toBe("😀   à moi 🧑‍💻  \r\n\tsuite  \r\n");
  for (const range of draft.ranges)
    expect(draft.text.slice(range.startOffset, range.endOffset)).toBe(
      range.id === units[0]!.id ? "  à moi 🧑‍💻  " : "suite",
    );
});

it("keeps paired Markdown delimiters dependent while separating independent prose", () => {
  const data = proposal("texte\n\nPuis fin", "**texte**\n\nPuis suite");
  const units = createReviewUnits(data);
  const groups = reviewDependencies(data, units);
  expect(groups.map((group) => group.length)).toEqual([2, 1]);
});

it.each([
  ["", "Premier\r\nMilieu\r\nDernier"],
  ["Avant\nancien\nFin", "Avant\nnouveau\nFin"],
  ["ancien\r\nFin", "nouveau\r\nFin"],
  ["Avant\rancien", "Avant\rnouveau"],
  ["😀 ancien  \r\n\tAutre ancien \r\n", "😀 nouveau\r\n\tAutre nouveau\r\n"],
  ["a ancien\nb ancien\nc ancien", "a nouveau\nb nouveau\nc nouveau"],
  ["ancien\nFin", "intro\nnouveau\nFin"],
  ["Un\ndeux\ntrois", "Un deux\nsuite\ntrois"],
])(
  "rebases deleting any changed line without altering other chosen text (%j → %j)",
  (before, after) => {
    const data = proposal(before, after);
    const units = createReviewUnits(data);
    const selected = new Set(units.map(({ id }) => id));
    const draft = renderReviewDraft(before, units, selected, new Map());
    let start = 0;
    for (const text of splitDiffLines(after)) {
      const end = start + text.length;
      if (
        !draft.ranges.some(
          (range) => range.startOffset < end && range.endOffset > start,
        )
      ) {
        start = end;
        continue;
      }
      const deletion = deleteReviewLine(
        before,
        units,
        selected,
        new Map(),
        { startOffset: start, endOffset: end },
        "line",
      );
      const nextSelected = new Set(selected);
      for (const id of deletion.removedIds) nextSelected.delete(id);
      for (const unit of deletion.added) nextSelected.add(unit.id);
      const expected = after.slice(0, start) + after.slice(end);
      expect(deletion.text).toBe(expected);
      expect(
        renderReviewDraft(before, deletion.units, nextSelected, new Map()).text,
      ).toBe(expected);
      start = end;
    }
  },
);

it("preserves the other part of a manual multi-line replacement when deleting one line", () => {
  const data = proposal("avant ancien après\nfin", "avant nouveau après\nfin");
  const units = createReviewUnits(data);
  const selected = new Set(units.map(({ id }) => id));
  const replacements = new Map([[units[0]!.id, "nouveau\nsuite"]]);
  const text = renderReviewDraft(
    data.originalText,
    units,
    selected,
    replacements,
  ).text;
  const start = text.indexOf("suite");
  const end = text.indexOf("\n", start) + 1;
  const deletion = deleteReviewLine(
    data.originalText,
    units,
    selected,
    replacements,
    { startOffset: start, endOffset: end },
    "line",
  );
  expect(deletion.text).toBe("avant nouveau\nfin");
  expect(
    renderReviewDraft(
      data.originalText,
      deletion.units,
      new Set(deletion.units.map(({ id }) => id)),
      new Map(),
    ).text,
  ).toBe(deletion.text);
});

describe("locally reviewed proposals", () => {
  it("retains selected scope and source identity when rebuilding edited hunks", () => {
    const source = "Avant\r\nUn faux texte.\r\nAprès";
    const base = proposal("Un faux texte.", "Un juste texte.");
    const data = {
      ...base,
      scope: {
        kind: "selection" as const,
        range: { startOffset: 7, endOffset: 21 },
      },
      sourceFingerprint: fingerprintText(source),
      maxProposedCharacters: 25,
    };
    const reviewed = createReviewedProposal(data, "Un bon texte.");
    expect(reviewed).toMatchObject({
      scope: data.scope,
      sourceFingerprint: data.sourceFingerprint,
      noteId: data.noteId,
      maxProposedCharacters: 25,
    });
    const patch = proposalToPatch(
      reviewed,
      reviewed.changes.map(({ id }) => id),
    );
    expect(applyValidatablePatch(source, patch)).toBe(
      "Avant\r\nUn bon texte.\r\nAprès",
    );
    expect(() => applyValidatablePatch(source + "!", patch)).toThrow();
  });

  it("enforces the generation-time length ceiling on manual corrections", () => {
    const data = { ...proposal("faux", "juste"), maxProposedCharacters: 8 };
    expect(() => createReviewedProposal(data, "beaucoup trop long")).toThrow();
  });

  it.each(["`secret modifié` et bon", "`secret` et ```\nnon fermé"])(
    "rejects unsafe manual text: %s",
    (edited) => {
      const data = proposal("`secret` et faux", "`secret` et juste");
      expect(() => createReviewedProposal(data, edited)).toThrow();
    },
  );
});
