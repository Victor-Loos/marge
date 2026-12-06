import type { Editor, MarkdownView } from "obsidian";
import { describe, expect, it } from "vitest";
import { resolveEditorialTarget } from "../src/context/editorialContext";
import { applyValidatablePatch, fingerprintText } from "../src/apply";
import {
  buildMarkdownProtectionInstructions,
  findFencedCode,
  findHtmlComments,
  findInlineCode,
  findMarkdownSection,
  findProtectedMarkdownRanges,
  findYamlFrontmatter,
} from "../src/markdown";
import { buildStyleInstructions } from "../src/style-profile";

function positionAt(
  text: string,
  offset: number,
): { line: number; ch: number } {
  const safeOffset = Math.max(0, Math.min(offset, text.length));
  const prefix = text.slice(0, safeOffset);
  const lines = prefix.split("\n");
  return {
    line: lines.length - 1,
    ch: lines[lines.length - 1]?.length ?? 0,
  };
}

function offsetAt(
  text: string,
  position: { line: number; ch: number },
): number {
  const lines = text.split("\n");
  let offset = 0;
  for (let line = 0; line < position.line; line += 1) {
    offset += (lines[line]?.length ?? 0) + 1;
  }
  return Math.min(offset + position.ch, text.length);
}

function mockEditor(
  text: string,
  anchorOffset: number,
  headOffset = anchorOffset,
): Editor {
  const fromOffset = Math.min(anchorOffset, headOffset);
  const toOffset = Math.max(anchorOffset, headOffset);
  return {
    getValue: () => text,
    getCursor: (which?: string) => {
      if (which === "from") {
        return positionAt(text, fromOffset);
      }
      if (which === "to") {
        return positionAt(text, toOffset);
      }
      if (which === "anchor") {
        return positionAt(text, anchorOffset);
      }
      return positionAt(text, headOffset);
    },
    posToOffset: (position: { line: number; ch: number }) =>
      offsetAt(text, position),
  } as unknown as Editor;
}

function mockView(path = "Dossier/Note.md"): MarkdownView {
  return { file: { path } } as unknown as MarkdownView;
}

describe("editorial context", () => {
  it("resolves a selection with half-open UTF-16 offsets", () => {
    const text = "😀 avant café après";
    const startOffset = text.indexOf("café");
    const endOffset = startOffset + "café".length;
    const target = resolveEditorialTarget(
      mockEditor(text, endOffset, startOffset),
      mockView(),
      "selection",
    );

    expect(startOffset).toBe(9);
    expect(target).toEqual({
      noteId: "Dossier/Note.md",
      wholeNoteText: text,
      originalText: "café",
      scope: {
        kind: "selection",
        range: { startOffset, endOffset },
      },
      protectedMarkdownRanges: [],
    });
  });

  it("projects a protected range into a selection without leaking adjacent text", () => {
    const text = "Avant [[Cible|alias]] après";
    const startOffset = text.indexOf("Cible");
    const endOffset = startOffset + "Cible".length;
    const target = resolveEditorialTarget(
      mockEditor(text, startOffset, endOffset),
      mockView(),
      "selection",
    );

    expect(target.originalText).toBe("Cible");
    expect(target.protectedMarkdownRanges).toEqual([
      {
        kind: "wikilink",
        startOffset: 0,
        endOffset: "Cible".length,
      },
    ]);
    const instructions = buildMarkdownProtectionInstructions(
      target.protectedMarkdownRanges,
    );
    expect(instructions).toContain(
      `lien interne Obsidian [0, ${"Cible".length})`,
    );
    expect(instructions).not.toContain("alias");
  });

  it("resolves the nearest nested section and stops before its peer", () => {
    const text = [
      "# Parent",
      "Introduction",
      "## Enfant",
      "Texte enfant",
      "### Profond",
      "Cible 😀",
      "```md",
      "## Faux titre dans le code",
      "```",
      "#### Sous-section",
      "Détail",
      "## Pair",
      "Suite",
    ].join("\n");
    const sectionStart = text.indexOf("### Profond");
    const sectionEnd = text.indexOf("## Pair");
    const target = resolveEditorialTarget(
      mockEditor(text, text.indexOf("Cible")),
      mockView(),
      "section",
    );

    expect(target.originalText).toBe(text.slice(sectionStart, sectionEnd));
    expect(target.scope).toEqual({
      kind: "section",
      range: { startOffset: sectionStart, endOffset: sectionEnd },
      headingPath: ["Parent", "Enfant", "Profond"],
    });
    expect(target.protectedMarkdownRanges.map(({ kind }) => kind)).toEqual([
      "fenced-code",
    ]);
  });

  it("uses the whole text for a section and a note without headings", () => {
    const text = "Première ligne 😀\nNote sans titre";
    const section = resolveEditorialTarget(
      mockEditor(text, text.indexOf("sans")),
      mockView("Sans titre.md"),
      "section",
    );
    const note = resolveEditorialTarget(
      mockEditor(text, 0),
      mockView("Sans titre.md"),
      "note",
    );

    expect(section.originalText).toBe(text);
    expect(section.scope).toEqual({
      kind: "section",
      range: { startOffset: 0, endOffset: text.length },
    });
    expect(note).toEqual({
      noteId: "Sans titre.md",
      wholeNoteText: text,
      originalText: text,
      scope: { kind: "note" },
      protectedMarkdownRanges: [],
    });
  });
});

describe("Markdown sections", () => {
  it.each(["\n", "\r\n", "\r"])(
    "bounds mixed ATX/Setext sections with %j line endings",
    (newline) => {
      const text = [
        "---",
        "title: YAML",
        "# Masqué",
        "Faux Setext YAML",
        "===",
        "---",
        "Première 😀",
        "========",
        "Introduction",
        "",
        "Deuxième",
        "--------",
        "Texte B",
        "",
        "### Enfant",
        "Détail",
        "",
        "Pair",
        "----",
        "Texte C",
        "",
        "# Suivante",
        "Fin",
      ].join(newline);
      const startOffset = text.indexOf("Deuxième");
      const endOffset = text.indexOf("Pair");
      for (const cursor of [
        startOffset,
        text.indexOf("--------"),
        text.indexOf("Texte B"),
      ]) {
        expect(findMarkdownSection(text, cursor)).toEqual({
          range: { startOffset, endOffset },
          headingPath: ["Première 😀", "Deuxième"],
        });
      }
      expect(findMarkdownSection(text, text.indexOf("Détail"))).toEqual({
        range: { startOffset: text.indexOf("### Enfant"), endOffset },
        headingPath: ["Première 😀", "Deuxième", "Enfant"],
      });
      expect(findMarkdownSection(text, endOffset)).toEqual({
        range: {
          startOffset: endOffset,
          endOffset: text.indexOf("# Suivante"),
        },
        headingPath: ["Première 😀", "Pair"],
      });
      expect(findMarkdownSection(text, 0).range).toEqual({
        startOffset: 0,
        endOffset: text.indexOf("Première 😀"),
      });
    },
  );

  it("targets only the audited Setext section, including its underline", () => {
    const text = "Première\n========\nTexte A\n\nDeuxième\n--------\nTexte B";
    const target = resolveEditorialTarget(
      mockEditor(text, text.indexOf("Texte B")),
      mockView(),
      "section",
    );
    expect(target.originalText).toBe("Deuxième\n--------\nTexte B");
    expect(target.scope).toEqual({
      kind: "section",
      range: { startOffset: text.indexOf("Deuxième"), endOffset: text.length },
      headingPath: ["Première", "Deuxième"],
    });
  });

  it("does not treat blank-separated rules, lists, quotes or indented code as Setext headings", () => {
    const text = [
      "# Début",
      "Corps",
      "",
      "---",
      "",
      "- Liste",
      "---",
      "",
      "> Citation",
      "---",
      "",
      "    Code",
      "===",
      "",
      "%% Titre masqué %%",
      "---",
      "",
      "<!-- Autre titre masqué -->",
      "===",
      "",
      "# Fin",
      "Suite",
    ].join("\n");
    expect(findMarkdownSection(text, text.indexOf("Liste"))).toEqual({
      range: { startOffset: 0, endOffset: text.indexOf("# Fin") },
      headingPath: ["Début"],
    });
  });

  it("supports multiline Setext titles with inline code, links and comments", () => {
    const text = [
      "# Parent",
      "",
      "Titre `code` et [[Note]] %% secret %%",
      "sur deux lignes",
      "---",
      "Corps",
      "",
      "## Pair %% masqué %%",
      "Suite",
    ].join("\n");
    expect(findMarkdownSection(text, text.indexOf("Corps"))).toEqual({
      range: {
        startOffset: text.indexOf("Titre"),
        endOffset: text.indexOf("## Pair"),
      },
      headingPath: ["Parent", "Titre `code` et [[Note]] sur deux lignes"],
    });
    expect(findMarkdownSection(text, text.length).headingPath).toEqual([
      "Parent",
      "Pair",
    ]);
  });

  it("allows a Setext title beginning with a multi-backtick inline code span", () => {
    const text = "# Parent\n\n```code``` et titre\n---\nCorps\n## Pair\nSuite";
    expect(findFencedCode(text)).toEqual([]);
    expect(findMarkdownSection(text, text.indexOf("Corps"))).toEqual({
      range: {
        startOffset: text.indexOf("```code```"),
        endOffset: text.indexOf("## Pair"),
      },
      headingPath: ["Parent", "```code``` et titre"],
    });
  });

  it.each([
    ["%%", "%%"],
    ["<!--", "-->"],
  ])(
    "ignores ATX, Setext and unterminated fake fences inside %s comments",
    (opening, closing) => {
      const text = [
        "# Parent",
        "## Actuelle",
        "Cible",
        `  ${opening}`,
        "# Faux ATX",
        "Faux Setext",
        "===",
        "> > ~~~js",
        "```md",
        closing,
        "Texte après commentaire",
        "## Pair",
        "Suite",
      ].join("\n");
      const expected = {
        range: {
          startOffset: text.indexOf("## Actuelle"),
          endOffset: text.indexOf("## Pair"),
        },
        headingPath: ["Parent", "Actuelle"],
      };
      for (const cursor of [
        text.indexOf("Cible"),
        text.indexOf("# Faux"),
        text.indexOf("après"),
      ]) {
        expect(findMarkdownSection(text, cursor)).toEqual(expected);
      }
      expect(findFencedCode(text)).toEqual([]);
      const target = resolveEditorialTarget(
        mockEditor(text, text.indexOf("après")),
        mockView(),
        "section",
      );
      expect(target.originalText).toBe(
        text.slice(expected.range.startOffset, expected.range.endOffset),
      );
      expect(target.protectedMarkdownRanges).toEqual([
        {
          kind: opening === "%%" ? "obsidian-comment" : "html-comment",
          startOffset: text.indexOf(opening) - expected.range.startOffset,
          endOffset:
            text.indexOf(closing, text.indexOf(opening) + opening.length) +
            closing.length -
            expected.range.startOffset,
        },
      ]);
    },
  );
});

describe("Markdown protection", () => {
  const regressions = [
    {
      name: "reference definition",
      block: "[ref]: ancien.md",
      kind: "markdown-link",
      changed: "ancien",
      replacement: "nouveau",
    },
    {
      name: "fence inside a list",
      block: "- Exemple\n\n    ~~~js\n    const x = 1;\n    ~~~\n",
      kind: "fenced-code",
      changed: "1",
      replacement: "2",
    },
    {
      name: "closing parenthesis inside a quoted title",
      block: 'Voir [x](note.md "titre ) ancien").',
      kind: "markdown-link",
      changed: "ancien",
      replacement: "nouveau",
    },
  ] as const;

  it.each(regressions)(
    "rejects applying $name edits without consent and permits normal prose edits",
    ({ block, kind, changed, replacement }) => {
      const text = `😀 Texte faux.\n\n${block}\n\nSuite fausse.`;
      const patchFor = (original: string, proposed: string) => {
        const startOffset = text.indexOf(original);
        return {
          noteId: "Note.md",
          proposalId: "regression",
          sourceFingerprint: fingerprintText(text),
          scope: { kind: "note" },
          enforceMarkdownProtection: true,
          hunks: [
            {
              changeBlockId: "regression",
              sourceRange: {
                startOffset,
                endOffset: startOffset + original.length,
              },
              expectedText: original,
              replacementText: proposed,
            },
          ],
        } satisfies Parameters<typeof applyValidatablePatch>[1];
      };
      const patch = patchFor(changed, replacement);
      expect(() => applyValidatablePatch(text, patch)).toThrow(/protégée/);
      expect(
        applyValidatablePatch(text, {
          ...patch,
          allowProtectedMarkdownChanges: true,
        }),
      ).toBe(text.replace(changed, replacement));
      expect(applyValidatablePatch(text, patchFor("faux", "juste"))).toBe(
        text.replace("faux", "juste"),
      );
      expect(applyValidatablePatch(text, patchFor("fausse", "juste"))).toBe(
        text.replace("fausse", "juste"),
      );
      const startOffset = text.indexOf(changed);
      const target = resolveEditorialTarget(
        mockEditor(text, startOffset, startOffset + changed.length),
        mockView(),
        "selection",
      );
      expect(target.originalText).toBe(changed);
      expect(target.protectedMarkdownRanges).toEqual([
        { kind, startOffset: 0, endOffset: changed.length },
      ]);
    },
  );

  it.each(["\n", "\r\n", "\r"])(
    "protects reference destinations and continuation titles with %j endings",
    (newline) => {
      for (const definition of [
        "[ref]: ancien.md",
        '  [ref]: <ancien.md> "titre ) ancien"',
        `[ref]: ancien.md${newline}  'titre ancien'`,
        `[ref]:${newline}  ancien.md${newline}  (titre ancien)`,
      ]) {
        const text = `😀 Avant${newline}${definition}${newline}Après`;
        const startOffset = text.indexOf("[ref]");
        expect(findProtectedMarkdownRanges(text)).toEqual([
          {
            kind: "markdown-link",
            startOffset,
            endOffset: text.indexOf(`${newline}Après`),
          },
        ]);
      }
      expect(
        findProtectedMarkdownRanges(
          `Texte [ref]: ancien.md${newline}\\[ref]: ancien.md`,
        ).filter(({ kind }) => kind === "markdown-link"),
      ).toEqual([]);
    },
  );

  it.each(["~~~", "```"])(
    "recognizes %s list fences without treating standalone indented code as a fence",
    (fence) => {
      for (const [opening, prefix] of [
        ["- Exemple", "    "],
        ["10. Exemple", "    "],
        ["- Parent\n  - Enfant", "      "],
        ["> - Exemple", ">     "],
        ["- Exemple", "\t"],
      ]) {
        const text = `${opening}\n\n${prefix}${fence}js\n${prefix}const x = 1;\n${prefix}${fence}\nAprès`;
        expect(findFencedCode(text)).toEqual([
          {
            kind: "fenced-code",
            startOffset: text.indexOf(`${prefix}${fence}js`),
            endOffset: text.indexOf("Après"),
          },
        ]);
      }
      expect(findFencedCode(`    ${fence}js\n    x\n    ${fence}\n`)).toEqual(
        [],
      );
      const direct = `- ${fence}js\n  x\n  ${fence}\nAprès`;
      expect(findFencedCode(direct)).toEqual([
        {
          kind: "fenced-code",
          startOffset: 0,
          endOffset: direct.indexOf("Après"),
        },
      ]);
      const unclosed = `- Exemple\n\n    ${fence}js\n    x\n- Pair\nAprès`;
      expect(findFencedCode(unclosed)).toEqual([
        {
          kind: "fenced-code",
          startOffset: unclosed.indexOf(`    ${fence}`),
          endOffset: unclosed.indexOf("- Pair"),
        },
      ]);
    },
  );

  it.each([
    '[x](note.md "titre ) ancien")',
    "[x](note.md 'titre ) ancien')",
    String.raw`[x](note.md "titre \" ) ancien")`,
    '[x](a_(b).md "titre ( ) ancien")',
    '[x](<note)ancienne.md> "titre ) ancien")',
    "[x](note.md (titre (ancien)))",
    "[x](l'ancien.md)",
  ])("protects the whole link %s, excluding adjacent prose", (link) => {
    const text = `😀 Voir ${link}. Après`;
    expect(findProtectedMarkdownRanges(text)).toEqual([
      {
        kind: "markdown-link",
        startOffset: text.indexOf("[x]"),
        endOffset: text.indexOf(". Après"),
      },
    ]);
  });

  it("finds structured regions without changing their source text", () => {
    const text = [
      "---",
      "aliases: [Marge]",
      "---",
      'Texte `const lien = "[[faux]]"` puis [[Note|alias]] et ![[image.png]].',
      "Voir [le site](https://example.test/a_(b)) et https://example.test/brut.",
      "<!-- commentaire **inchangé** -->",
      "Formule $x_😀 + 1$.",
      "$$",
      "E = mc^2",
      "$$",
      "```ts",
      'const valeur = "$pas_des_maths$";',
      "```",
    ].join("\n");
    const before = text.slice();
    const ranges = findProtectedMarkdownRanges(text);
    const protectedTexts = ranges.map((range) =>
      text.slice(range.startOffset, range.endOffset),
    );

    expect(text).toBe(before);
    expect(ranges.map((range) => range.kind)).toEqual([
      "yaml-frontmatter",
      "inline-code",
      "wikilink",
      "embed",
      "markdown-link",
      "url",
      "html-comment",
      "inline-math",
      "block-math",
      "fenced-code",
    ]);
    expect(protectedTexts).toContain("[[Note|alias]]");
    expect(protectedTexts).toContain("![[image.png]]");
    expect(protectedTexts).toContain("$x_😀 + 1$");
    expect(protectedTexts[protectedTexts.length - 1]).toContain(
      "$pas_des_maths$",
    );

    const instructions = buildMarkdownProtectionInstructions(ranges);
    expect(instructions).toContain("offsets UTF-16 semi-ouverts");
    expect(instructions).toContain("propriétés YAML initiales [0,");
    expect(instructions).not.toContain("[[Note|alias]]");
    expect(instructions).not.toContain("image.png");
  });

  it("protects unfinished opening fences through the end of the note", () => {
    const unclosedFence = "Avant\n~~~js\n# Pas un titre\nconst x = 1;";
    const ranges = findProtectedMarkdownRanges(unclosedFence);
    const fence = ranges.find((range) => range.kind === "fenced-code");

    expect(fence).toEqual({
      kind: "fenced-code",
      startOffset: unclosedFence.indexOf("~~~js"),
      endOffset: unclosedFence.length,
    });
    expect(
      findMarkdownSection(unclosedFence, unclosedFence.length).range,
    ).toEqual({
      startOffset: 0,
      endOffset: unclosedFence.length,
    });

    const unclosedYaml = "---\ntitle: Sans clôture";
    expect(findYamlFrontmatter(unclosedYaml)).toEqual({
      kind: "yaml-frontmatter",
      startOffset: 0,
      endOffset: unclosedYaml.length,
    });
  });
});

describe("nested code and Obsidian comments", () => {
  it.each(["```", "~~~"])(
    "protects %s fences in callouts and nested quotes with exact source prefixes",
    (fence) => {
      for (const prefix of ["> ", "> > ", ">>", "  >   > "]) {
        const block = [
          `${prefix}[!note]`,
          `${prefix}${fence}js`,
          `${prefix}const x = "%% <!-- [[faux]] $x$";`,
          `${prefix}# Faux ATX`,
          `${prefix}Faux Setext`,
          `${prefix}===`,
          `${prefix}${fence}`,
        ];
        const text = ["## Section", ...block, "## Pair", "Suite"].join("\r\n");
        const ranges = findProtectedMarkdownRanges(text);
        expect(ranges).toEqual([
          {
            kind: "fenced-code",
            startOffset: text.indexOf(`${prefix}${fence}js`),
            endOffset: text.indexOf("## Pair"),
          },
        ]);
        expect(text.slice(ranges[0]?.startOffset, ranges[0]?.endOffset)).toBe(
          block.slice(1).join("\r\n") + "\r\n",
        );
        expect(findMarkdownSection(text, text.indexOf("const x"))).toEqual({
          range: { startOffset: 0, endOffset: text.indexOf("## Pair") },
          headingPath: ["Section"],
        });
      }
    },
  );

  it.each(["````", "~~~~"])(
    "closes %s only with matching character, length, depth and whitespace",
    (fence) => {
      const other = fence[0] === "`" ? "~~~~" : "````";
      const text = [
        "## Section",
        `> ${fence}js`,
        `> ${fence.slice(1)}`,
        `> ${other}`,
        `> ${fence} trailing`,
        `> > ${fence}`,
        `> > > ${fence}`,
        "> # Caché",
        ` >  ${fence}${fence[0]}\t`,
        "## Pair",
        "Suite",
      ].join("\n");
      expect(findFencedCode(text)).toEqual([
        {
          kind: "fenced-code",
          startOffset: text.indexOf(`> ${fence}js`),
          endOffset: text.indexOf("## Pair"),
        },
      ]);
      expect(findMarkdownSection(text, text.indexOf("# Caché")).range).toEqual({
        startOffset: 0,
        endOffset: text.indexOf("## Pair"),
      });
    },
  );

  it("does not close a top-level fence on a quoted fence", () => {
    const text = "# Section\n~~~md\n> ~~~\n## Faux\n~~~\n## Pair\nSuite";
    expect(findFencedCode(text)).toEqual([
      {
        kind: "fenced-code",
        startOffset: text.indexOf("~~~md"),
        endOffset: text.indexOf("## Pair"),
      },
    ]);
    expect(
      findMarkdownSection(text, text.indexOf("## Faux")).headingPath,
    ).toEqual(["Section"]);
  });

  it.each(["> ", "> > "])(
    "ends an unclosed quoted fence at the end of its %s container, not the whole note",
    (prefix) => {
      const text = [
        "# Section",
        `${prefix}~~~js`,
        `${prefix}const x = 1;`,
        "## Pair",
        "Suite",
      ].join("\n");
      expect(findFencedCode(text)).toEqual([
        {
          kind: "fenced-code",
          startOffset: text.indexOf(`${prefix}~~~js`),
          endOffset: text.indexOf("## Pair"),
        },
      ]);
      expect(findMarkdownSection(text, text.indexOf("Suite"))).toEqual({
        range: { startOffset: text.indexOf("## Pair"), endOffset: text.length },
        headingPath: ["Section", "Pair"],
      });
    },
  );

  it("does not consume a shallower closing-looking fence as the nested fence's closure", () => {
    const text =
      "# Section\n> > ~~~js\n> > x\n> ~~~\n> y\n> ~~~\n## Pair\nSuite";
    expect(findFencedCode(text)).toEqual([
      {
        kind: "fenced-code",
        startOffset: text.indexOf("> > ~~~"),
        endOffset: text.indexOf("\n> ~~~") + 1,
      },
      {
        kind: "fenced-code",
        startOffset: text.indexOf("\n> ~~~") + 1,
        endOffset: text.indexOf("## Pair"),
      },
    ]);
  });

  it("protects inline, multiline and unfinished comments without parsing their content", () => {
    const text =
      "😀 %% secret `code` [[Note]] %% fin\n%%\n## Caché\n~~~js\n%%\n# Visible\n%% inachevé";
    const first = text.indexOf("%%");
    const second = text.indexOf("%%", first + 2);
    const third = text.indexOf("%%", second + 2);
    const fourth = text.indexOf("%%", third + 2);
    const last = text.lastIndexOf("%%");
    const ranges = findProtectedMarkdownRanges(text);
    expect(ranges).toEqual([
      { kind: "obsidian-comment", startOffset: first, endOffset: second + 2 },
      { kind: "obsidian-comment", startOffset: third, endOffset: fourth + 2 },
      { kind: "obsidian-comment", startOffset: last, endOffset: text.length },
    ]);
    expect(first).toBe(3);
    expect(buildMarkdownProtectionInstructions(ranges)).toContain(
      `commentaire Obsidian [${first}, ${second + 2})`,
    );
    expect(findMarkdownSection(text, text.length)).toEqual({
      range: { startOffset: text.indexOf("# Visible"), endOffset: text.length },
      headingPath: ["Visible"],
    });
  });

  it("treats comment delimiters in code or YAML as literal, including HTML", () => {
    const text = [
      "---",
      'secret: "%% <!--"',
      "---",
      "# Section",
      "`%% <!--` et ``%% ` <!--``",
      "```js",
      "%% <!--",
      "```",
      "<!-- %% ` ~~~ -->",
      "%% <!-- ` ~~~ %%",
      "## Pair",
    ].join("\n");
    expect(findProtectedMarkdownRanges(text).map(({ kind }) => kind)).toEqual([
      "yaml-frontmatter",
      "inline-code",
      "inline-code",
      "fenced-code",
      "html-comment",
      "obsidian-comment",
    ]);
    expect(findInlineCode(text)).toHaveLength(2);
    expect(findHtmlComments(text)).toHaveLength(1);
    expect(findMarkdownSection(text, text.length).headingPath).toEqual([
      "Section",
      "Pair",
    ]);
  });

  it("keeps an unmatched inline tick from consuming later headings and fenced code", () => {
    const text =
      "# Avant\n`incomplet\n## Cible\nTexte\n~~~js\nconst x = `code`;\n~~~\n## Pair\nSuite";
    expect(findInlineCode(text)).toEqual([
      {
        kind: "inline-code",
        startOffset: text.indexOf("`incomplet"),
        endOffset: text.indexOf("\n## Cible"),
      },
    ]);
    expect(findFencedCode(text)).toEqual([
      {
        kind: "fenced-code",
        startOffset: text.indexOf("~~~js"),
        endOffset: text.indexOf("## Pair"),
      },
    ]);
    expect(findMarkdownSection(text, text.indexOf("Texte"))).toEqual({
      range: {
        startOffset: text.indexOf("## Cible"),
        endOffset: text.indexOf("## Pair"),
      },
      headingPath: ["Avant", "Cible"],
    });
    expect(findInlineCode("`code\nsur deux lignes`")).toEqual([
      {
        kind: "inline-code",
        startOffset: 0,
        endOffset: "`code\nsur deux lignes`".length,
      },
    ]);
  });

  it("does not let escaped delimiters start or end an Obsidian comment", () => {
    const text = String.raw`\%% littéral puis %% secret \%% encore %% fin`;
    expect(findProtectedMarkdownRanges(text)).toEqual([
      {
        kind: "obsidian-comment",
        startOffset: text.indexOf("%% secret"),
        endOffset: text.lastIndexOf("%%") + 2,
      },
    ]);
  });
});

describe("style profile instructions", () => {
  it("serializes rules deterministically in profile priority order", () => {
    const profile = {
      primaryLanguage: "français",
      tone: "direct",
      concision: "compact" as const,
      codeBlockConventions: { requireLanguage: true },
      avoidedTerms: ["très", "essentiellement"],
      compliantExamples: ["Une phrase courte."],
    };

    const first = buildStyleInstructions(profile);
    const second = buildStyleInstructions(profile);

    expect(first).toBe(second);
    expect(first.indexOf("Langue principale")).toBeLessThan(
      first.indexOf("Ton"),
    );
    expect(first.indexOf("Termes à éviter")).toBeLessThan(
      first.indexOf("Exemples validés"),
    );
  });
});
