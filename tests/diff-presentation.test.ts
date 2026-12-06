import { describe, expect, it } from "vitest";
import { presentDiff, splitDiffLines } from "../src/ui/diffPresentation";

const cases = [
  ["", ""],
  ["", "Ajout 😀\r\n\t"],
  ["Suppression\n", ""],
  ["Bonjour monde", "Bonjour beau monde"],
  ["un ancien deux mauvais", "un nouveau deux bon"],
  ["\tA  \r\nB\rC\n", "\tA \r\nB\rD\n"],
  ["😀 e\u0301 \ud800 fin", "😀 e\u0301 \ud800 suite"],
  ["<script>alert(1)</script>\n", "<img src=x onerror=alert(2)>\n"],
  ["a\n\nb\n", "b\na\n\n"],
  ["dernier", "dernier\n"],
];

describe("lossless diff presentation", () => {
  it.each(["words", "lines"] as const)(
    "reconstructs both sources exactly in %s mode",
    (mode) => {
      for (const [original, proposed] of cases) {
        const presentation = presentDiff(original!, proposed!, mode);
        expect(presentation.before.map(({ text }) => text).join("")).toBe(
          original,
        );
        expect(presentation.after.map(({ text }) => text).join("")).toBe(
          proposed,
        );
        expect(presentation.before.every(({ kind }) => kind !== "insert")).toBe(
          true,
        );
        expect(presentation.after.every(({ kind }) => kind !== "delete")).toBe(
          true,
        );
      }
    },
  );

  it("highlights only actual word edits, not bridged equal spaces or Markdown blocks", () => {
    const result = presentDiff(
      "un ancien deux mauvais",
      "un nouveau deux bon",
      "words",
    );
    expect(
      result.before
        .filter(({ kind }) => kind === "delete")
        .map(({ text }) => text),
    ).toEqual(["ancien", "mauvais"]);
    expect(
      result.after
        .filter(({ kind }) => kind === "insert")
        .map(({ text }) => text),
    ).toEqual(["nouveau", "bon"]);
    expect(presentDiff("Note", "[[Note]]", "words").after).toEqual([
      { kind: "insert", text: "[[" },
      { kind: "equal", text: "Note" },
      { kind: "insert", text: "]]" },
    ]);
  });

  it("compares whole lines for dense reorganisations sharing nearly all words", () => {
    const a = "mêmes mots mêmes mots A\n";
    const b = "mêmes mots mêmes mots B\n";
    const c = "mêmes mots mêmes mots C\n";
    const result = presentDiff(a + b + c, c + a + b, "lines");
    expect(result.before).toEqual([
      { kind: "equal", text: a + b },
      { kind: "delete", text: c },
    ]);
    expect(result.after).toEqual([
      { kind: "insert", text: c },
      { kind: "equal", text: a + b },
    ]);
  });

  it("keeps newline style and final newline differences visible", () => {
    expect(splitDiffLines("\r\n\r\nA\rB\nfin")).toEqual([
      "\r\n",
      "\r\n",
      "A\r",
      "B\n",
      "fin",
    ]);
    expect(
      presentDiff("a\r\nb", "a\nb\n", "lines").before.every(
        ({ kind }) => kind === "delete",
      ),
    ).toBe(true);
  });

  it.each(["words", "lines"] as const)(
    "uses bounded coarse fallback without dropping large input in %s",
    (mode) => {
      const original = "début\n" + "ancien mot 😀\r\n".repeat(12_000) + "fin\n";
      const proposed =
        "début\n" + "nouveau terme 😀\r\n".repeat(12_000) + "fin\n";
      const result = presentDiff(original, proposed, mode);
      expect(result.before.map(({ text }) => text).join("")).toBe(original);
      expect(result.after.map(({ text }) => text).join("")).toBe(proposed);
      expect(result.before.length + result.after.length).toBeLessThan(10);
    },
  );

  it("bounds rendering for many small alternating word edits", () => {
    const original = "a stable ".repeat(2_500);
    const proposed = "b stable ".repeat(2_500);
    const result = presentDiff(original, proposed, "words");
    expect(result.before.map(({ text }) => text).join("")).toBe(original);
    expect(result.after.map(({ text }) => text).join("")).toBe(proposed);
    expect(result.before.length + result.after.length).toBeLessThanOrEqual(
      4_000,
    );
  });

  it("preserves all code units across deterministic mixed-character cases", () => {
    const alphabet = [
      "a",
      " ",
      "\t",
      "\r",
      "\n",
      "😀",
      "\ud800",
      "\u0301",
      "<",
      "_",
    ];
    let seed = 7;
    const text = () =>
      Array.from({ length: 30 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return alphabet[seed % alphabet.length];
      }).join("");
    for (let index = 0; index < 100; index += 1) {
      const original = text();
      const proposed = text();
      for (const mode of ["words", "lines"] as const) {
        const result = presentDiff(original, proposed, mode);
        expect(result.before.map(({ text }) => text).join("")).toBe(original);
        expect(result.after.map(({ text }) => text).join("")).toBe(proposed);
      }
    }
  });
});
