// @vitest-environment ./tests/helpers/domEnvironment.ts
// Real DOM uses the project's custom environment, as in the "dom" project.
// Add this file to that project's include and the "core" exclude lists.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as diffEngine from "../src/diff";
import {
  appendGitHubDiff,
  type DiffDisplayMode,
  type DiffLayout,
} from "../src/ui/diffPresentation";

function render(
  original: string,
  proposed: string,
  mode: DiffDisplayMode = "words",
  layout: DiffLayout = "unified",
  options?: { beforeStart?: number; afterStart?: number },
) {
  const host = document.createElement("div");
  appendGitHubDiff(host, original, proposed, mode, layout, options);
  return host;
}

function source(host: Element, side: "before" | "after") {
  return Array.from(
    host.querySelectorAll(`.marge-diff-source[data-side="${side}"]`),
    (span) => span.textContent,
  ).join("");
}

function rows(host: Element) {
  return Array.from(host.querySelectorAll<HTMLElement>(".marge-diff-row"));
}

function numbers(host: Element, side: "before" | "after") {
  return Array.from(
    host.querySelectorAll(`.marge-diff-number[data-side="${side}"]`),
    (number) => number.textContent,
  );
}

afterEach(() => vi.restoreAllMocks());

it("labels split columns and allows keyboard scrolling without changing source text", () => {
  const host = render("avant", "après", "words", "split");
  expect(
    Array.from(
      host.querySelectorAll(".marge-diff-column-labels span"),
      (el) => el.textContent,
    ),
  ).toEqual(["Avant", "Après"]);
  expect(
    host.querySelector(".marge-github-diff")?.getAttribute("tabindex"),
  ).toBe("0");
  expect(source(host, "before")).toBe("avant");
  expect(source(host, "after")).toBe("après");
});

it("reserves enough gutter width for large scope-relative line numbers", () => {
  const host = render("a\nb", "a\nc", "lines", "split", {
    beforeStart: 9999,
    afterStart: 9999,
  });
  expect(
    host
      .querySelector<HTMLElement>(".marge-github-diff")
      ?.style.getPropertyValue("--marge-line-digits"),
  ).toBe("5");
  expect(numbers(host, "before")).toEqual(["9999", "10000"]);
});

const modes = ["words", "lines"] as const;
const layouts = ["unified", "split"] as const;

for (const mode of modes) {
  for (const layout of layouts) {
    describe(`GitHub diff: ${mode}, ${layout}`, () => {
      it("reconstructs every source code unit, including CRLF, lone CR and final newline", () => {
        const cases = [
          ["", ""],
          ["", "😀\r\n\t"],
          ["suppression\r", ""],
          ["\r\n\r\nA\rB\nfin", "\n\nA\rC\r\nfin\n"],
          ["a\r\n", "a\n"],
          ["dernier", "dernier\n"],
          ["😀 e\u0301 \ud800\rfin", "🧑‍💻 e\u0301 \ud800\rsuite"],
          ["\tA  \r\nB\rC\n", "\tA \r\nB\rD\n"],
          ["a\n\nb\n", "b\na\n\n"],
        ];
        for (const [original, proposed] of cases) {
          const host = render(original!, proposed!, mode, layout);
          expect(source(host, "before")).toBe(original);
          expect(source(host, "after")).toBe(proposed);
        }
      });

      it("renders injection attempts exclusively as literal source text", () => {
        const original = "<script>alert(1)</script> & ancien\r\n";
        const proposed = '<img src=x onerror="alert(2)"> & nouveau\r\n';
        const host = render(original, proposed, mode, layout);
        expect(source(host, "before")).toBe(original);
        expect(source(host, "after")).toBe(proposed);
        expect(host.querySelector("script, img, [onerror]")).toBeNull();
        for (const span of host.querySelectorAll(".marge-diff-source"))
          expect(span.childElementCount).toBe(0);
      });

      it("numbers physical Unicode lines, with exact independent starting numbers", () => {
        const original = "commun 😀\r\nancien e\u0301\r\nsupprimé\rfin";
        const proposed = "commun 😀\r\nnouveau e\u0301\r\nfin";
        const host = render(original, proposed, mode, layout, {
          beforeStart: 10,
          afterStart: 20,
        });
        expect(source(host, "before")).toBe(original);
        expect(source(host, "after")).toBe(proposed);
        expect(numbers(host, "before")).toEqual(
          layout === "unified"
            ? ["10", "11", "12", "", "13"]
            : ["10", "11", "12", "13"],
        );
        expect(numbers(host, "after")).toEqual(
          layout === "unified"
            ? ["20", "", "", "21", "22"]
            : ["20", "21", "", "22"],
        );
      });

      it("keeps signs outside source/code, with non-color semantics and accessible titles", () => {
        const host = render("ancien\n", "nouveau\n", mode, layout);
        expect(host.querySelector("h3")?.textContent).toContain(
          "Avant / Après",
        );
        expect(
          host.querySelector('[role="table"]')?.getAttribute("aria-label"),
        ).toContain("comparaison");
        expect(host.querySelector("del")?.textContent).toBe(
          mode === "words" ? "ancien" : "ancien\n",
        );
        expect(host.querySelector("ins")?.textContent).toBe(
          mode === "words" ? "nouveau" : "nouveau\n",
        );
        expect(
          Array.from(
            host.querySelectorAll(".marge-diff-sign"),
            (sign) => sign.textContent,
          ),
        ).toEqual(["−", "+"]);
        expect(
          host.querySelector(".marge-diff-code .marge-diff-sign"),
        ).toBeNull();
        expect(rows(host).every((row) => row.hasAttribute("aria-label"))).toBe(
          true,
        );
      });

      it("preserves final-newline removal without a visible annotation or phantom numbered line", () => {
        const host = render("a\n", "a", mode, layout);
        expect(source(host, "before")).toBe("a\n");
        expect(source(host, "after")).toBe("a");
        expect(host.querySelectorAll(".marge-diff-no-newline")).toHaveLength(0);
        expect(numbers(host, "before").filter(Boolean)).toEqual(["1"]);
        expect(numbers(host, "after").filter(Boolean)).toEqual(["1"]);
      });
    });
  }
}

describe("GitHub row alignment", () => {
  it("uses deletions then additions within each unified hunk, preserving context", () => {
    const host = render(
      "début\na\nb\nmilieu\nc\nfin\n",
      "début\nx\ny\nz\nmilieu\nfin\n",
      "lines",
    );
    expect(rows(host).map((row) => row.dataset.kind)).toEqual([
      "equal",
      "delete",
      "delete",
      "insert",
      "insert",
      "insert",
      "equal",
      "delete",
      "equal",
    ]);
    const equalSource =
      rows(host)[0]!.querySelectorAll<HTMLElement>(".marge-diff-source");
    expect(equalSource).toHaveLength(2);
    expect(equalSource[0]!.hidden).toBe(false);
    expect(equalSource[1]!.hidden).toBe(true);
    expect(equalSource[1]!.getAttribute("aria-hidden")).toBe("true");
  });

  it("synchronizes split replacements and insertion holes in one shared row", () => {
    const host = render(
      "début\na\nmilieu\nfin\n",
      "début\nx\ny\nmilieu\najout\nfin\n",
      "words",
      "split",
    );
    const aligned = rows(host);
    expect(aligned.map((row) => row.dataset.kind)).toEqual([
      "equal",
      "replace",
      "insert",
      "equal",
      "insert",
      "equal",
    ]);
    expect(numbers(host, "before")).toEqual(["1", "2", "", "3", "", "4"]);
    expect(numbers(host, "after")).toEqual(["1", "2", "3", "4", "5", "6"]);
    for (const row of aligned) {
      expect(row.querySelectorAll(":scope > .marge-diff-code")).toHaveLength(2);
      expect(row.querySelectorAll(":scope > .marge-diff-gutter")).toHaveLength(
        2,
      );
    }
    const hole = aligned[2]!.querySelector(
      '.marge-diff-code[data-side="before"]',
    );
    expect(hole?.classList.contains("marge-diff-empty")).toBe(true);
    expect(hole?.querySelector(".marge-diff-source")).toBeNull();
    expect(
      aligned[1]!
        .querySelector('.marge-diff-code[data-side="before"]')
        ?.getAttribute("data-kind"),
    ).toBe("delete");
    expect(
      aligned[1]!
        .querySelector('.marge-diff-code[data-side="after"]')
        ?.getAttribute("data-kind"),
    ).toBe("insert");
  });

  it("highlights word edits inside changed lines; lines mode compares whole lines", () => {
    const original = "un ancien mot\nidentique\n";
    const proposed = "un nouveau mot\nidentique\n";
    for (const layout of layouts) {
      const words = render(original, proposed, "words", layout);
      const lines = render(original, proposed, "lines", layout);
      expect(words.querySelector(".marge-diff-word-removed")?.textContent).toBe(
        "ancien",
      );
      expect(words.querySelector(".marge-diff-word-added")?.textContent).toBe(
        "nouveau",
      );
      expect(
        lines.querySelector(".marge-diff-word-removed, .marge-diff-word-added"),
      ).toBeNull();
      expect(lines.querySelector("del")?.textContent).toBe("un ancien mot\n");
      expect(lines.querySelector("ins")?.textContent).toBe("un nouveau mot\n");
      expect(rows(words).map((row) => row.dataset.kind)).toEqual(
        rows(lines).map((row) => row.dataset.kind),
      );
    }
  });

  it("keeps context anchors for reordered lines", () => {
    const host = render("A\nB\nC\n", "C\nA\nB\n", "words", "split");
    expect(rows(host).map((row) => row.dataset.kind)).toEqual([
      "insert",
      "equal",
      "equal",
      "delete",
    ]);
    expect(numbers(host, "before")).toEqual(["", "1", "2", "3"]);
    expect(numbers(host, "after")).toEqual(["1", "2", "3", ""]);
  });

  it("renders an accessible empty state without source or phantom line numbers", () => {
    const host = render("", "");
    expect(host.querySelector(".marge-diff-empty")?.textContent).toContain(
      "vides",
    );
    expect(rows(host)).toHaveLength(0);
    expect(
      host.querySelectorAll(".marge-diff-source, .marge-diff-number"),
    ).toHaveLength(0);
  });

  it("preserves mixed code units across deterministic random cases", () => {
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
    ];
    let seed = 7;
    const text = () =>
      Array.from({ length: 25 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return alphabet[seed % alphabet.length];
      }).join("");
    for (let index = 0; index < 30; index += 1) {
      const original = text();
      const proposed = text();
      for (const mode of modes) {
        for (const layout of layouts) {
          const host = render(original, proposed, mode, layout);
          expect(source(host, "before")).toBe(original);
          expect(source(host, "after")).toBe(proposed);
        }
      }
    }
  });

  it("bounds LCS and inline work on large rewrites while retaining all lines", () => {
    const computeWords = vi.spyOn(diffEngine, "diffText");
    const original = "début\n" + "ancien mot 😀\r\n".repeat(750) + "fin\n";
    const proposed = "début\n" + "nouveau terme 😀\r\n".repeat(750) + "fin\n";
    const host = render(original, proposed, "words", "split");
    expect(source(host, "before")).toBe(original);
    expect(source(host, "after")).toBe(proposed);
    expect(rows(host)).toHaveLength(752);
    expect(rows(host)[0]!.dataset.kind).toBe("equal");
    expect(rows(host)[751]!.dataset.kind).toBe("equal");
    expect(computeWords.mock.calls.length).toBeLessThanOrEqual(64);
    expect(
      host.querySelectorAll(".marge-diff-source").length,
    ).toBeLessThanOrEqual(1_504 + 2_000);
  });

  it("avoids tokenizing extremely long changed lines", () => {
    const computeWords = vi.spyOn(diffEngine, "diffText");
    const original = "a 😀 ".repeat(20_000) + "\r\n";
    const proposed = "b 🧑‍💻 ".repeat(20_000) + "\r\n";
    const host = render(original, proposed);
    expect(computeWords).not.toHaveBeenCalled();
    expect(source(host, "before")).toBe(original);
    expect(source(host, "after")).toBe(proposed);
    expect(host.querySelectorAll(".marge-diff-source")).toHaveLength(2);
  });
});
