import type { Editor, MarkdownView } from "obsidian";
import { describe, expect, it } from "vitest";
import {
  selectInternalLinkCandidates,
  validateInternalLinkProposal,
} from "../src/internal-links";
import { resolveEditorialTarget } from "../src/context/editorialContext";
import { assertProtectedMarkdownUnchanged } from "../src/markdown/preservation";

const sourceNotePath = "Journal/Source.md";
const conceptNotes = [{ path: "Savoirs/Concept.md", aliases: ["idée"] }];
const conceptCandidates = [{ path: "Savoirs/Concept", aliases: ["idée"] }];
const titleCandidates = [{ path: "Savoirs/Concept" }];

function selectionTarget(text: string, startOffset: number, endOffset: number) {
  const positionAt = (offset: number) => {
    const lines = text.slice(0, offset).split("\n");
    return { line: lines.length - 1, ch: lines[lines.length - 1]?.length ?? 0 };
  };
  const editor = {
    getValue: () => text,
    getCursor: (which?: string) =>
      positionAt(which === "from" ? startOffset : endOffset),
    posToOffset: (position: { line: number; ch: number }) =>
      text
        .split("\n")
        .slice(0, position.line)
        .reduce((offset, line) => offset + line.length + 1, position.ch),
  } satisfies Pick<Editor, "getValue" | "getCursor" | "posToOffset">;
  return resolveEditorialTarget(
    editor as unknown as Editor,
    { file: { path: sourceNotePath } } as unknown as MarkdownView,
    "selection",
  );
}

const invalidPaths = [
  "",
  "/Concept",
  "Concept/",
  "Dossier//Concept",
  "./Concept",
  "Dossier/../Concept",
  "Dossier/./Concept",
  " Concept",
  "Concept ",
  "Dossier/ Concept",
  "Dossier /Concept",
  "Concept.md",
  "Concept.MD",
  "C:Concept",
  "C:/Concept",
  "Dossier\\Concept",
  "Concept#ancre",
  "Concept^bloc",
  "Concept|alias",
  "Concept[cible]",
  "Concept\u0000",
  "Concept\n",
  "Concept\r",
  "Concept\t",
  "Concept\u007f",
  "Concept\u2028",
  "Concept\u2029",
];

const protectedExamples = [
  ["YAML", "---\naliases: [Concept]\n---\n"],
  ["fenced code", "```ts\nConcept\n```\n"],
  ["tilde fence", "~~~md\nConcept\n~~~\n"],
  ["callout code", "> [!note]\n> ```md\n> Concept\n> ```\n"],
  ["inline code", "`Concept`"],
  ["multiline code span", "``Concept\nConcept``"],
  ["inline math", "$Concept$"],
  ["block math", "$$\nConcept\n$$"],
  ["parenthesized math", "\\(Concept\\)"],
  ["bracketed math", "\\[Concept\\]"],
  ["HTML comment", "<!-- Concept -->"],
  ["Obsidian comment", "%% Concept %%"],
  ["wikilink label", "[[Autre|Concept]]"],
  ["embed label", "![[Autre|Concept]]"],
  ["Markdown label", "[Concept](Autre.md)"],
  ["Markdown reference label", "[Concept][ref]"],
  ["Markdown image", "![Concept](image.png)"],
  ["URL", "https://example.org/Concept"],
] as const;

describe("selectInternalLinkCandidates", () => {
  it("matches only titles/aliases and returns canonical full paths with relevant aliases only", () => {
    expect(
      selectInternalLinkCandidates(
        [
          { path: "Archives/Hors sujet.md" },
          { path: "Archives/Concept.md" },
          { path: "Archives/Autre.md", aliases: ["idée", "second alias"] },
          { path: "Concept/Détail.md" },
        ],
        "Un Concept et une idée.",
        sourceNotePath,
      ),
    ).toEqual([
      { path: "Archives/Autre", aliases: ["idée"] },
      { path: "Archives/Concept" },
    ]);
  });

  it.each([
    ["Sciences/Énergie.md", [], "ENERGIE"],
    ["Sciences/Energie.md", [], "e\u0301nergie"],
    ["Sciences/ÉNERGIE.md", [], "énergie"],
    ["Sciences/Autre.md", ["Énergie"], "ENERGIE"],
    ["Sciences/Autre.md", ["e\u0301nergie"], "ÉNERGIE"],
    ["Sciences/東京.md", [], "(東京)"],
    ["Sciences/Αθήνα.md", [], "ΑΘΗΝΑ"],
    ["Sciences/123.md", [], "(123)"],
    ["Sciences/C++.md", [], "Utiliser C++."],
    ["Sciences/Autre.md", ["a.b (c)"], "a.b (c)"],
    ["Sciences/Autre.md", ["  idée  "], "idée"],
  ])("matches Unicode/literal concept %s in %s", (path, aliases, text) => {
    expect(
      selectInternalLinkCandidates([{ path, aliases }], text, sourceNotePath),
    ).toEqual([
      aliases.length
        ? { path: path.slice(0, -3), aliases }
        : { path: path.slice(0, -3) },
    ]);
  });

  it.each([
    "Concepts",
    "PréConcept",
    "Concepté",
    "1Concept",
    "Concept2",
    "_Concept",
    "Concept_",
    "東京Concept",
    "Concept東京",
    "reconceptualiser",
  ])("does not match inside a Unicode word: %s", (text) => {
    expect(
      selectInternalLinkCandidates(conceptNotes, text, sourceNotePath),
    ).toEqual([]);
  });

  it.each([
    "Concept",
    "(Concept)",
    "«CONCEPT»",
    "l’idée",
    "😀 Concept!",
    "Concept-idée",
  ])("matches at punctuation or string boundaries: %s", (text) => {
    expect(
      selectInternalLinkCandidates(conceptNotes, text, sourceNotePath),
    ).toEqual(
      text === "l’idée" || text === "Concept-idée"
        ? conceptCandidates
        : titleCandidates,
    );
  });

  it("ignores empty/non-concept aliases and never joins prose across protected ranges", () => {
    expect(
      selectInternalLinkCandidates(
        [{ path: "Autre.md", aliases: ["", " ", "---", "😀", "Concept"] }],
        "Con`code`cept --- 😀",
        sourceNotePath,
      ),
    ).toEqual([]);
    expect(
      selectInternalLinkCandidates(
        [{ path: "Autre.md", aliases: ["", " ", "---", "😀", "Concept"] }],
        "Concept",
        sourceNotePath,
      ),
    ).toEqual([{ path: "Autre", aliases: ["Concept"] }]);
  });

  it("excludes the source path, not every note sharing its basename or alias", () => {
    const notes = [
      { path: sourceNotePath, aliases: ["Concept"] },
      { path: "Autre/Source.md" },
      ...conceptNotes,
      { path: "Concept.txt" },
      { path: "Concept.markdown" },
    ];
    const expected = [{ path: "Autre/Source" }, ...titleCandidates];
    expect(
      selectInternalLinkCandidates(notes, "Source Concept", sourceNotePath),
    ).toEqual(expected);
    expect(
      selectInternalLinkCandidates(notes, "Source Concept", "Journal/Source"),
    ).toEqual(expected);
  });

  it.each(invalidPaths)("does not expose unsafe canonical path %j", (path) => {
    expect(
      selectInternalLinkCandidates(
        [{ path: `${path}.md`, aliases: ["Concept"] }],
        "Concept",
        sourceNotePath,
      ),
    ).toEqual([]);
  });

  it("accepts spaces, dots and Unicode in real vault paths, including uppercase extensions", () => {
    expect(
      selectInternalLinkCandidates(
        [{ path: "Dossier avec espace/Énergie.v2.MD", aliases: ["Concept"] }],
        "Concept",
        sourceNotePath,
      ),
    ).toEqual([
      { path: "Dossier avec espace/Énergie.v2", aliases: ["Concept"] },
    ]);
  });

  it.each(protectedExamples)("ignores concepts in %s", (_label, text) => {
    expect(
      selectInternalLinkCandidates(conceptNotes, text, sourceNotePath),
    ).toEqual([]);
    expect(
      selectInternalLinkCandidates(
        conceptNotes,
        `${text}\nConcept`,
        sourceNotePath,
      ),
    ).toEqual(titleCandidates);
  });

  it.each([
    "```md\nConcept",
    "`Concept",
    "$Concept",
    "$$Concept",
    "<!-- Concept",
    "%% Concept",
    "[[Autre|Concept",
    "![[Autre|Concept",
  ])("fails closed for an unclosed protected construct: %s", (text) => {
    expect(
      selectInternalLinkCandidates(conceptNotes, text, sourceNotePath),
    ).toEqual([]);
  });

  it.each([
    "[[Savoirs/Concept]]",
    "[[Savoirs/Concept.md|label]]",
    "[[Savoirs/Concept#Section|label]]",
    "[[Savoirs/Concept^bloc]]",
    "![[Savoirs/Concept]]",
    "[label](Savoirs/Concept.md)",
    "[label](<Savoirs/Concept.md>)",
    '[label](Savoirs/Concept.md "titre")',
    "[label](Savoirs%2FConcept.md#Section)",
    "![label](Savoirs/Concept.md)",
    "[[Concept]]",
    "[[idée]]",
    "[label](Concept.md)",
  ])(
    "excludes an already linked target even with another prose occurrence: %s",
    (link) => {
      expect(
        selectInternalLinkCandidates(
          conceptNotes,
          `${link}\nConcept idée`,
          sourceNotePath,
        ),
      ).toEqual([]);
    },
  );

  it("excludes a local Markdown target resolved relative to the source note directory", () => {
    expect(
      selectInternalLinkCandidates(
        conceptNotes,
        "[ancien](../Savoirs/Concept.md) Concept",
        sourceNotePath,
      ),
    ).toEqual([]);
  });

  it("excludes an existing angle-bracket Markdown target containing literal spaces", () => {
    expect(
      selectInternalLinkCandidates(
        [{ path: "Savoirs/Concept avec espace.md" }],
        "[ancien](<Savoirs/Concept avec espace.md>) Concept avec espace",
        "Source.md",
      ),
    ).toEqual([]);
  });

  it("does not resolve external URLs, malformed URL encoding, or reference definitions as vault targets", () => {
    expect(
      selectInternalLinkCandidates(
        conceptNotes,
        [
          "[Concept](https://example.org/Concept.md)",
          "[Concept](//example.org/Concept.md)",
          "[Concept](%ZZ.md)",
          "[Concept][ref]",
          "Concept",
        ].join("\n"),
        sourceNotePath,
      ),
    ).toEqual(titleCandidates);
  });

  it("does not count fake links inside opaque code/comments as existing vault links", () => {
    expect(
      selectInternalLinkCandidates(
        conceptNotes,
        [
          "`[[Savoirs/Concept]]`",
          "<!-- [[Concept]] -->",
          "%% ![[Concept]] %%",
          "Concept",
        ].join("\n"),
        sourceNotePath,
      ),
    ).toEqual(titleCandidates);
  });

  const collisions = [
    { path: "A/Concept.md", aliases: ["nom commun", "alias A"] },
    { path: "B/Concept.md", aliases: ["nom commun", "alias B"] },
  ];
  const collisionCandidates = [{ path: "A/Concept" }, { path: "B/Concept" }];

  it("keeps colliding basenames as distinct full-path candidates", () => {
    expect(
      selectInternalLinkCandidates(collisions, "Concept", sourceNotePath),
    ).toEqual(collisionCandidates);
  });

  it.each(["[[Concept]]", "[[nom commun]]", "[label](Concept.md#section)"])(
    "conservatively excludes all collisions for a bare title/alias link %s",
    (link) => {
      expect(
        selectInternalLinkCandidates(
          collisions,
          `${link} Concept`,
          sourceNotePath,
        ),
      ).toEqual([]);
    },
  );

  it("excludes only the exact full-path target and only the note with a unique linked alias", () => {
    expect(
      selectInternalLinkCandidates(
        collisions,
        "[[A/Concept|nom commun]] Concept",
        sourceNotePath,
      ),
    ).toEqual([collisionCandidates[1]]);
    expect(
      selectInternalLinkCandidates(
        collisions,
        "[[alias B]] Concept",
        sourceNotePath,
      ),
    ).toEqual([collisionCandidates[0]]);
  });

  it("deduplicates paths/aliases and is deterministic without mutating metadata", () => {
    const notes = Object.freeze([
      Object.freeze({
        path: "B/Concept.md",
        aliases: Object.freeze(["z", "idée", "idée", " "]),
      }),
      Object.freeze({
        path: "A/Concept.md",
        aliases: Object.freeze(["b", "a"]),
      }),
      Object.freeze({
        path: "B/Concept.md",
        aliases: Object.freeze(["a", "idée"]),
      }),
    ]);
    const expected = [
      { path: "A/Concept", aliases: ["a", "b"] },
      { path: "B/Concept", aliases: ["a", "idée", "z"] },
    ];
    expect(
      selectInternalLinkCandidates(notes, "Concept idée a b z", sourceNotePath),
    ).toEqual(expected);
    expect(
      selectInternalLinkCandidates(
        [...notes].reverse(),
        "Concept idée a b z",
        sourceNotePath,
      ),
    ).toEqual(expected);
    expect(
      selectInternalLinkCandidates(notes, "Concept idée a b z", sourceNotePath),
    ).toEqual(expected);
    expect(notes[0]?.aliases).toEqual(["z", "idée", "idée", " "]);
  });

  const manyNotes = Array.from({ length: 65 }, (_, index) => ({
    path: `Notes/N${String(index).padStart(2, "0")}.md`,
    aliases: ["Concept"],
  }));

  it.each([
    [undefined, 40],
    [100, 40],
    [Infinity, 40],
    [40, 40],
    [3.9, 3],
    [1, 1],
    [0.9, 0],
    [0, 0],
    [-1, 0],
    [-Infinity, 0],
    [NaN, 0],
  ])("caps, floors and clamps limit %s to %s", (limit, count) => {
    const expected = manyNotes
      .slice(0, count)
      .map(({ path, aliases }) => ({ path: path.slice(0, -3), aliases }));
    expect(
      selectInternalLinkCandidates(
        [...manyNotes].reverse(),
        "Concept",
        sourceNotePath,
        limit,
      ),
    ).toEqual(expected);
  });

  it("does not spend the cap on irrelevant, invalid, source or already linked notes", () => {
    expect(
      selectInternalLinkCandidates(
        [
          { path: "00/Autre.md" },
          { path: "00/../Concept.md" },
          { path: sourceNotePath, aliases: ["Concept"] },
          ...manyNotes,
        ],
        "[[Notes/N00]] Concept",
        sourceNotePath,
        2,
      ),
    ).toEqual([
      { path: "Notes/N01", aliases: ["Concept"] },
      { path: "Notes/N02", aliases: ["Concept"] },
    ]);
  });
});

describe("validateInternalLinkProposal", () => {
  it.each(["", "Concept", "[[Absent#ancre|ancien]] ![[image.png]] `code`"])(
    "accepts a no-op independently of the catalog: %s",
    (text) =>
      expect(() => validateInternalLinkProposal(text, text, [])).not.toThrow(),
  );

  it.each([
    ["Concept", "[[Savoirs/Concept]]"],
    ["Concept", "[[Savoirs/Concept|Concept]]"],
    ["Une idée.", "Une [[Savoirs/Concept|idée]]."],
    ["Une IDÉE.", "Une [[Savoirs/Concept|IDÉE]]."],
    ["Une ide\u0301e.", "Une [[Savoirs/Concept|ide\u0301e]]."],
    ["😀 Concept!", "😀 [[Savoirs/Concept]]!"],
    [
      "  Concept\t\r\nConcept\r\n",
      "  [[Savoirs/Concept]]\t\r\n[[Savoirs/Concept|Concept]]\r\n",
    ],
    [
      "# Concept\n\n- idée\n> Concept",
      "# [[Savoirs/Concept]]\n\n- [[Savoirs/Concept|idée]]\n> [[Savoirs/Concept]]",
    ],
  ])(
    "allows only exact wrapping, preserving source bytes: %s",
    (original, proposed) => {
      expect(() =>
        validateInternalLinkProposal(original, proposed, conceptCandidates),
      ).not.toThrow();
    },
  );

  it("preserves all existing protected structures and their order while offsets shift", () => {
    const original = [
      "---",
      "title: Concept",
      "---",
      "😀 Concept.",
      "[[Absent#ancre|ancien]] ![[image.png]] [site](https://example.org)",
      "`Concept` $Concept$ <!-- Concept --> %% Concept %%",
      "```md",
      "Concept",
      "```",
      "$$",
      "Concept",
      "$$",
      "Une idée.",
    ].join("\r\n");
    const proposed = original
      .replace("😀 Concept.", "😀 [[Savoirs/Concept]].")
      .replace("Une idée.", "Une [[Savoirs/Concept|idée]].");
    expect(() =>
      validateInternalLinkProposal(original, proposed, conceptCandidates),
    ).not.toThrow();
  });

  it("handles repeated identical text beside identical existing links without relocating them", () => {
    expect(() =>
      validateInternalLinkProposal(
        "Concept [[Savoirs/Concept]] Concept [[Savoirs/Concept]] Concept",
        "[[Savoirs/Concept]] [[Savoirs/Concept]] [[Savoirs/Concept]] [[Savoirs/Concept]] [[Savoirs/Concept]]",
        conceptCandidates,
      ),
    ).not.toThrow();
  });

  it("requires an exact canonical full path, not a basename or metadata alias", () => {
    for (const target of [
      "Concept",
      "idée",
      "savoirs/Concept",
      "Savoirs/concept",
      "Absent",
    ]) {
      expect(() =>
        validateInternalLinkProposal(
          "Concept",
          `[[${target}|Concept]]`,
          conceptCandidates,
        ),
      ).toThrow();
    }
    expect(() =>
      validateInternalLinkProposal("Concept", "[[Savoirs/Concept]]", []),
    ).toThrow();
  });

  it("keeps collision targets unambiguous and rejects an alias pretending to be a path", () => {
    const candidates = [
      { path: "A/Concept", aliases: ["commun"] },
      { path: "B/Concept", aliases: ["commun"] },
    ];
    expect(() =>
      validateInternalLinkProposal(
        "Concept commun",
        "[[A/Concept]] [[B/Concept|commun]]",
        candidates,
      ),
    ).not.toThrow();
    expect(() =>
      validateInternalLinkProposal("commun", "[[commun]]", candidates),
    ).toThrow();
  });

  it.each(invalidPaths)(
    "rejects invalid target %j even if supplied in the catalog",
    (path) => {
      expect(() =>
        validateInternalLinkProposal("Concept", `[[${path}|Concept]]`, [
          { path },
        ]),
      ).toThrow();
    },
  );

  it.each([
    ["Concept", "[[Savoirs/Concept|concept]]"],
    ["idée", "[[Savoirs/Concept|idee]]"],
    ["ide\u0301e", "[[Savoirs/Concept|idée]]"],
    ["Avant Concept après", "Avant [[Savoirs/Concept]] Après"],
    ["Concept.", "[[Savoirs/Concept]]!"],
    ["Concept\r\nSuite", "[[Savoirs/Concept]]\nSuite"],
    [" Concept ", "[[Savoirs/Concept]]"],
    ["Concept", "[[Savoirs/Concept]] ajout"],
    ["Concept Concept", "[[Savoirs/Concept]]"],
    ["Concept", "[[Savoirs/Concept]] [[Savoirs/Concept]]"],
    ["Avant Concept après", "[[Savoirs/Concept]] Avant après"],
    ["idée", "[[Savoirs/Concept]]"],
  ])(
    "rejects prose changes, even inside an alias: %s -> %s",
    (original, proposed) => {
      expect(() =>
        validateInternalLinkProposal(original, proposed, conceptCandidates),
      ).toThrow();
    },
  );

  it.each([
    "![[Savoirs/Concept]]",
    "[Concept](Savoirs/Concept.md)",
    "`[[Savoirs/Concept]]`",
    "<!-- [[Savoirs/Concept]] -->",
    "%% [[Savoirs/Concept]] %%",
    "$[[Savoirs/Concept]]$",
    "[[Savoirs/Concept|]]",
    "[[Savoirs/Concept|Con|cept]]",
    "[[Savoirs/Concept|Con\ncept]]",
    "[[Savoirs/Concept]",
    "[[Savoirs/Concept|[[Concept]]]]",
    "\\[[Savoirs/Concept]]",
  ])(
    "rejects embeds, non-wikilinks, hiding syntax and malformed wrapping: %s",
    (proposed) => {
      expect(() =>
        validateInternalLinkProposal("Concept", proposed, conceptCandidates),
      ).toThrow();
    },
  );

  it.each(protectedExamples)(
    "rejects wrapping or changing existing %s",
    (_label, original) => {
      const proposed = original.replace(
        "Concept",
        "[[Savoirs/Concept|Concept]]",
      );
      expect(() =>
        validateInternalLinkProposal(original, proposed, conceptCandidates),
      ).toThrow();
      // A valid alias matching the entire source still cannot swallow protected syntax.
      expect(() =>
        validateInternalLinkProposal(
          original,
          `[[Savoirs/Concept|${original}]]`,
          conceptCandidates,
        ),
      ).toThrow();
    },
  );

  it.each([
    ["[[Ancien|Concept]]", "[[Savoirs/Concept|Concept]]"],
    ["![[Ancien]]", "![[Savoirs/Concept]]"],
    ["[Concept](Ancien.md)", "[[Savoirs/Concept]]"],
    ["[[Ancien]] Concept", "Concept [[Ancien]]"],
    ["[[Ancien]] [[Ancien]] Concept", "[[Ancien]] [[Savoirs/Concept]]"],
    ["[[Ancien]] Concept", "`[[Ancien]]` [[Savoirs/Concept]]"],
  ])(
    "rejects replacing, removing, moving or hiding existing links: %s",
    (original, proposed) => {
      expect(() =>
        validateInternalLinkProposal(original, proposed, conceptCandidates),
      ).toThrow();
    },
  );

  it("accepts full paths with spaces/Unicode without normalizing their visible text", () => {
    expect(() =>
      validateInternalLinkProposal(
        "Énergie.v2",
        "[[Dossier avec espace/Énergie.v2]]",
        [{ path: "Dossier avec espace/Énergie.v2" }],
      ),
    ).not.toThrow();
  });
});

describe("selection boundaries and projected Markdown protection", () => {
  it("works for a selection containing complete protected regions, with local UTF-16 offsets", () => {
    const fullText =
      "😀 Hors périmètre.\nConcept `code` [[Ancien]] idée\nFin hors périmètre.";
    const start = fullText.indexOf("Concept");
    const end = fullText.indexOf("\nFin");
    const target = selectionTarget(fullText, start, end);
    expect(target.originalText).toBe("Concept `code` [[Ancien]] idée");
    expect(target.scope).toEqual({
      kind: "selection",
      range: { startOffset: start, endOffset: end },
    });
    expect(target.protectedMarkdownRanges).toEqual([
      { kind: "inline-code", startOffset: 8, endOffset: 14 },
      { kind: "wikilink", startOffset: 15, endOffset: 25 },
    ]);
    const candidates = selectInternalLinkCandidates(
      conceptNotes,
      target.originalText,
      target.noteId,
    );
    const proposed =
      "[[Savoirs/Concept]] `code` [[Ancien]] [[Savoirs/Concept|idée]]";
    expect(candidates).toEqual(conceptCandidates);
    expect(() =>
      validateInternalLinkProposal(target.originalText, proposed, candidates),
    ).not.toThrow();
    expect(() =>
      assertProtectedMarkdownUnchanged(
        target.originalText,
        proposed,
        target.protectedMarkdownRanges,
        true,
      ),
    ).not.toThrow();
    expect(fullText.slice(0, start) + proposed + fullText.slice(end)).toBe(
      `😀 Hors périmètre.\n${proposed}\nFin hors périmètre.`,
    );
  });

  it("uses projected ranges when a selection crosses a closing code fence", () => {
    const fullText = "😀 Avant\n```md\nConcept\n```\nUne idée.\nAprès";
    const start = fullText.indexOf("Concept");
    const end = fullText.indexOf("\nAprès");
    const target = selectionTarget(fullText, start, end);
    expect(target.originalText).toBe("Concept\n```\nUne idée.");
    expect(target.protectedMarkdownRanges).toEqual([
      { kind: "fenced-code", startOffset: 0, endOffset: 12 },
    ]);
    const candidates = selectInternalLinkCandidates(
      conceptNotes,
      target.originalText,
      target.noteId,
      40,
      target.protectedMarkdownRanges,
    );
    // Only the alias in actual prose survives: the title is inside code.
    expect(candidates).toEqual(conceptCandidates);
    const proposed = target.originalText.replace(
      "idée",
      "[[Savoirs/Concept|idée]]",
    );
    expect(() =>
      assertProtectedMarkdownUnchanged(
        target.originalText,
        proposed,
        target.protectedMarkdownRanges,
        true,
      ),
    ).not.toThrow();
    // The validator has no projected-range argument. Validate with full context,
    // as the scoped controller/API flow must do, not by re-parsing a closing fence.
    const reconstructed =
      fullText.slice(0, start) + proposed + fullText.slice(end);
    expect(() =>
      validateInternalLinkProposal(fullText, reconstructed, candidates),
    ).not.toThrow();
  });

  it("permits exact wrapping directly adjacent to protected selection boundaries", () => {
    const fullText = "Hors périmètre\n`code`Concept[[Ancien]]\nHors périmètre";
    const start = fullText.indexOf("`code`");
    const end = fullText.indexOf("\nHors", start);
    const target = selectionTarget(fullText, start, end);
    expect(target.protectedMarkdownRanges).toEqual([
      { kind: "inline-code", startOffset: 0, endOffset: 6 },
      { kind: "wikilink", startOffset: 13, endOffset: 23 },
    ]);
    const candidates = selectInternalLinkCandidates(
      conceptNotes,
      target.originalText,
      target.noteId,
      40,
      target.protectedMarkdownRanges,
    );
    expect(candidates).toEqual(titleCandidates);
    const proposed = "`code`[[Savoirs/Concept]][[Ancien]]";
    expect(() =>
      validateInternalLinkProposal(target.originalText, proposed, candidates),
    ).not.toThrow();
    expect(() =>
      assertProtectedMarkdownUnchanged(
        target.originalText,
        proposed,
        target.protectedMarkdownRanges,
        true,
      ),
    ).not.toThrow();
  });

  it.each([
    ["fenced-code", "😀 Avant\n```md\nConcept\n```\nAprès"],
    ["inline-code", "Avant `Concept` Après"],
    ["inline-math", "Avant $Concept$ Après"],
    ["html-comment", "Avant <!-- Concept --> Après"],
    ["obsidian-comment", "Avant %% Concept %% Après"],
    ["wikilink", "Avant [[Autre|Concept]] Après"],
  ])(
    "retains projected %s protection when delimiters lie outside a selection",
    (kind, fullText) => {
      const start = fullText.indexOf("Concept");
      const target = selectionTarget(fullText, start, start + "Concept".length);
      expect(target.originalText).toBe("Concept");
      expect(target.protectedMarkdownRanges).toEqual([
        { kind, startOffset: 0, endOffset: 7 },
      ]);
      // The standalone F07 functions receive no whole-note/projected context.
      // Recognizing this bare fragment as prose is not a module-level regression;
      // the projected preservation guard must refuse the actual scoped change.
      expect(
        selectInternalLinkCandidates(
          conceptNotes,
          target.originalText,
          target.noteId,
        ),
      ).toEqual(titleCandidates);
      expect(
        selectInternalLinkCandidates(
          conceptNotes,
          target.originalText,
          target.noteId,
          40,
          target.protectedMarkdownRanges,
        ),
      ).toEqual([]);
      expect(() =>
        validateInternalLinkProposal(
          target.originalText,
          "[[Savoirs/Concept]]",
          conceptCandidates,
        ),
      ).not.toThrow();
      expect(() =>
        assertProtectedMarkdownUnchanged(
          target.originalText,
          "[[Savoirs/Concept]]",
          target.protectedMarkdownRanges,
          true,
        ),
      ).toThrow();
    },
  );
});
