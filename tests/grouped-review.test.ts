import { App } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fingerprintText,
  proposalToPatch,
  applyValidatablePatch,
} from "../src/apply";
import { findProtectedMarkdownRanges } from "../src/markdown";
import { createStructuredProposal } from "../src/suggestions";
import {
  DiffReviewModal,
  type DiffReviewState,
} from "../src/ui/DiffReviewModal";
import { appendGitHubDiff } from "../src/ui/diffPresentation";
import { createReviewUnits, renderReviewDraft } from "../src/ui/reviewDraft";
import {
  button,
  element,
  invokeShortcut,
  resetModalHost,
  vaultWrites,
} from "./helpers/modalHost";

vi.mock("obsidian", async () =>
  (await import("./helpers/modalHost")).createModalHost(),
);
afterEach(() => {
  for (const write of Object.values(vaultWrites))
    expect(write).not.toHaveBeenCalled();
  resetModalHost();
});
function proposal(
  originalText = "Salut coment tu vat ?",
  proposedText = "Salut, comment tu vas ?",
) {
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
function source(host: HTMLElement, side: "before" | "after") {
  return Array.from(
    host.querySelectorAll(`.marge-diff-source[data-side="${side}"]`),
    (node) => node.textContent,
  ).join("");
}
function highlight(modal: DiffReviewModal, text: string) {
  const node = Array.from(
    modal.contentEl.querySelectorAll<HTMLElement>(".marge-review-change"),
  ).find((node) => node.textContent === text);
  if (!node) throw new Error(`Missing highlight ${text}`);
  return node;
}
function main(modal: DiffReviewModal) {
  return element(modal.contentEl, ".marge-review-main-diff", HTMLElement);
}
function textInput(modal: DiffReviewModal) {
  return element(modal.contentEl, "textarea", HTMLTextAreaElement);
}

function greenLine(modal: DiffReviewModal, text?: string) {
  const node = Array.from(
    main(modal).querySelectorAll<HTMLElement>(
      ".marge-diff-code.marge-review-line",
    ),
  ).find((line) => text === undefined || line.textContent?.includes(text));
  if (!node) throw new Error(`Missing green line ${text}`);
  return node;
}

it("can undo the final condensation change and restore it before accepting", async () => {
  const before = "Un texte beaucoup trop long.";
  const data = {
    ...createStructuredProposal({
      id: "condense",
      noteId: "Note.md",
      sourceFingerprint: fingerprintText(before),
      scope: { kind: "note" },
      operation: "condense",
      interventionLevel: "rephrasing",
      originalText: before,
      proposedText: "Un texte long.",
      protectedMarkdownRanges: [],
    }),
    maxProposedCharacters: before.length - 1,
  };
  const modal = new DiffReviewModal(new App(), "Condenser", data);
  const result = modal.openAndWait();
  greenLine(modal).click();
  button(modal.contentEl, "Annuler les modifications de la ligne").click();
  expect(source(main(modal), "after")).toBe(before);
  expect(
    element(modal.contentEl, ".marge-correction-bubble", HTMLElement).hidden,
  ).toBe(true);
  expect(button(modal.contentEl, "Accepter la sélection").disabled).toBe(true);
  button(modal.contentEl, "Accepter tout").click();
  await expect(result).resolves.toMatchObject({ kind: "accept" });
});

for (const layout of ["unified", "split"] as const) {
  it(`offers line actions independently from word editing (${layout})`, async () => {
    const modal = new DiffReviewModal(new App(), "Corriger", proposal(), {
      state: { layout },
    });
    const result = modal.openAndWait();
    const before = main(modal).querySelector<HTMLElement>(
      '.marge-diff-code[data-side="before"]',
    )!;
    before.click();
    expect(
      modal.contentEl
        .querySelector(".marge-line-actions")
        ?.hasAttribute("hidden"),
    ).toBe(true);
    greenLine(modal).click();
    expect(
      element(
        modal.contentEl,
        ".marge-correction-bubble",
        HTMLElement,
      ).getAttribute("aria-label"),
    ).toBe("Actions de la ligne");
    expect(textInput(modal).parentElement?.hidden).toBe(true);
    expect(
      button(modal.contentEl, "Annuler les modifications de la ligne"),
    ).toBeDefined();
    expect(button(modal.contentEl, "Supprimer la ligne")).toBeDefined();
    highlight(modal, "comment").click();
    expect(textInput(modal).parentElement?.hidden).toBe(false);
    expect(textInput(modal).value).toBe("comment");
    expect(
      element(modal.contentEl, ".marge-line-actions", HTMLElement).hidden,
    ).toBe(true);
    modal.close();
    await result;
  });

  it(`undoes every edit and hidden whitespace deletion on just the chosen line (${layout})`, async () => {
    const before = "Salut coment tu vat ? \nAutre text.";
    const after = "Salut, comment tu vas ?\nAutre texte.";
    const modal = new DiffReviewModal(
      new App(),
      "Corriger",
      proposal(before, after),
      { state: { layout } },
    );
    const result = modal.openAndWait();
    highlight(modal, "comment").click();
    textInput(modal).value = "comment donc";
    button(modal.contentEl, "Enregistrer la correction").click();
    greenLine(modal, "Salut").click();
    button(modal.contentEl, "Annuler les modifications de la ligne").click();
    expect(source(main(modal), "after")).toBe(
      "Salut coment tu vat ? \nAutre texte.",
    );
    expect(
      element(modal.contentEl, ".marge-correction-bubble", HTMLElement).hidden,
    ).toBe(true);
    expect(highlight(modal, "texte").getAttribute("data-selected")).toBe(
      "true",
    );
    modal.close();
    await result;
  });

  it.each(["\n", "\r\n", "\r"])(
    `deletes the complete chosen line, preserves neighbouring corrections and accepts that draft (${layout}, %j)`,
    async (ending) => {
      const before = `Début${ending}Salut coment tu vat ?${ending}Autre text.${ending}Fin`;
      const after = `Début${ending}Salut, comment tu vas ?${ending}Autre texte.${ending}Fin`;
      const modal = new DiffReviewModal(
        new App(),
        "Corriger",
        proposal(before, after),
        { state: { layout } },
      );
      const result = modal.openAndWait();
      greenLine(modal, "Salut").click();
      button(modal.contentEl, "Supprimer la ligne").click();
      const expected = `Début${ending}Autre texte.${ending}Fin`;
      expect(source(main(modal), "after")).toBe(expected);
      expect(source(main(modal), "before")).toBe(before);
      highlight(modal, "texte").click();
      textInput(modal).value = "passage";
      button(modal.contentEl, "Enregistrer la correction").click();
      button(modal.contentEl, "Accepter la sélection").click();
      await expect(result).resolves.toMatchObject({
        kind: "accept",
        proposedText: `Début${ending}Autre passage.${ending}Fin`,
      });
    },
  );
}

it.each(["Annuler les modifications de la ligne", "Supprimer la ligne"])(
  "keeps other lines from a multi-line insertion when choosing %s",
  async (action) => {
    const modal = new DiffReviewModal(
      new App(),
      "Corriger",
      proposal("", "Premier\r\nMilieu\r\nDernier"),
    );
    const result = modal.openAndWait();
    greenLine(modal, "Milieu").click();
    button(modal.contentEl, action).click();
    expect(source(main(modal), "after")).toBe("Premier\r\nDernier");
    button(modal.contentEl, "Accepter la sélection").click();
    await expect(result).resolves.toMatchObject({
      kind: "accept",
      proposedText: "Premier\r\nDernier",
    });
  },
);

it("keeps protected Markdown when a complete-line deletion would remove it", async () => {
  const state: DiffReviewState = {};
  const modal = new DiffReviewModal(
    new App(),
    "Corriger",
    proposal("`secret` et faux", "`secret` et juste"),
    { state },
  );
  const result = modal.openAndWait();
  const snapshot = JSON.stringify(state.units);
  greenLine(modal).click();
  button(modal.contentEl, "Supprimer la ligne").click();
  expect(source(main(modal), "after")).toBe("`secret` et juste");
  expect(JSON.stringify(state.units)).toBe(snapshot);
  expect(
    element(modal.contentEl, ".marge-bubble-error", HTMLElement).hidden,
  ).toBe(false);
  modal.close();
  await result;
});

it("opens line actions from the gutter or keyboard, dismisses them with Escape, and retains word edits", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  const line = greenLine(modal);
  line.previousElementSibling?.dispatchEvent(
    new MouseEvent("click", { bubbles: true }),
  );
  expect(
    element(modal.contentEl, ".marge-correction-bubble", HTMLElement).hidden,
  ).toBe(false);
  invokeShortcut(modal.scope, null, "Escape");
  expect(
    element(modal.contentEl, ".marge-correction-bubble", HTMLElement).hidden,
  ).toBe(true);
  line.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  expect(
    element(modal.contentEl, ".marge-correction-bubble", HTMLElement).hidden,
  ).toBe(false);
  invokeShortcut(modal.scope, null, "Escape");
  highlight(modal, "comment").click();
  textInput(modal).value = "comment donc";
  line.click();
  expect(textInput(modal).value).toBe("comment donc");
  expect(textInput(modal).parentElement?.hidden).toBe(false);
  modal.close();
  await result;
});

it("retains a line deletion when navigating away and back", async () => {
  const data = proposal(
    "Salut coment tu vat ?\nAutre text.",
    "Salut, comment tu vas ?\nAutre texte.",
  );
  const state: DiffReviewState = {};
  const modal = new DiffReviewModal(new App(), "Corriger", data, { state });
  const result = modal.openAndWait();
  greenLine(modal, "Salut").click();
  button(modal.contentEl, "Supprimer la ligne").click();
  button(modal.modalEl, "1 Configurer").click();
  await expect(result).resolves.toEqual({ kind: "navigate", step: 1 });
  const returned = new DiffReviewModal(new App(), "Corriger", data, { state });
  const accepted = returned.openAndWait();
  expect(source(main(returned), "after")).toBe("Autre texte.");
  button(returned.contentEl, "Accepter la sélection").click();
  await expect(accepted).resolves.toMatchObject({
    kind: "accept",
    proposedText: "Autre texte.",
  });
});

it("retains a valid continuation boundary after manually editing an enrichment", async () => {
  const originalText = "LLM :";
  const data = createStructuredProposal({
    id: "boundary",
    noteId: "Note.md",
    sourceFingerprint: fingerprintText("LLM : suite"),
    operation: "add-information",
    interventionLevel: "enrichment",
    scope: {
      kind: "selection",
      range: { startOffset: 0, endOffset: originalText.length },
    },
    originalText,
    proposedText: "LLM :\n\nUne information.",
    markdownContext: { before: "", after: " suite" },
    protectedMarkdownRanges: [],
  });
  const modal = new DiffReviewModal(new App(), "Enrichir", data);
  const result = modal.openAndWait();
  element(main(modal), "[data-change-id]", HTMLElement).click();
  textInput(modal).value = "\n\n```txt\nInformation modifiée\n```";
  button(modal.contentEl, "Enregistrer la correction").click();
  button(modal.contentEl, "Accepter la sélection").click();
  await expect(result).resolves.toMatchObject({
    kind: "accept",
    proposedText: "LLM :\n\n```txt\nInformation modifiée\n```\n\n",
  });
});

it("shows all same-line changes in one before/after pair with individually clickable highlights", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  expect(
    main(modal).querySelectorAll('.marge-diff-row[data-kind="delete"]'),
  ).toHaveLength(1);
  expect(
    main(modal).querySelectorAll('.marge-diff-row[data-kind="insert"]'),
  ).toHaveLength(1);
  expect(source(main(modal), "after")).toBe("Salut, comment tu vas ?");
  expect(
    modal.contentEl.querySelectorAll(
      ".marge-change-card .marge-diff-comparison",
    ),
  ).toHaveLength(0);
  for (const text of [",", "comment", "vas"])
    expect(highlight(modal, text).getAttribute("role")).toBe("button");
  modal.close();
  await result;
});

it.each([1, 2] as const)(
  "keeps corrections, undo history, layout and pending text when navigating to step %s and back",
  async (step) => {
    const state: DiffReviewState = {};
    const data = proposal();
    const modal = new DiffReviewModal(new App(), "Corriger", data, { state });
    const result = modal.openAndWait();
    highlight(modal, "comment").click();
    button(modal.contentEl, "Revenir à la version précédente").click();
    for (const [before, after] of [
      ["vas", "va"],
      ["va", "iras"],
    ]) {
      highlight(modal, before!).click();
      textInput(modal).value = after!;
      button(modal.contentEl, "Enregistrer la correction").click();
    }
    button(modal.contentEl, "Affichage côte à côte").click();
    highlight(modal, "iras").click();
    textInput(modal).value = "irais";
    const destination = button(
      modal.modalEl,
      step === 1 ? "1 Configurer" : "2 Générer",
    );
    destination.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    destination.click();
    await expect(result).resolves.toEqual({ kind: "navigate", step });
    expect(modal.containerEl.isConnected).toBe(false);
    const returned = new DiffReviewModal(new App(), "Corriger", data, {
      state,
    });
    const accepted = returned.openAndWait();
    expect(
      button(returned.contentEl, "Affichage côte à côte").getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(source(main(returned), "after")).toBe("Salut, coment tu iras ?");
    expect(textInput(returned).value).toBe("irais");
    expect(button(returned.contentEl, "Accepter la sélection").disabled).toBe(
      true,
    );
    const undo = button(returned.contentEl, "Revenir à la version précédente");
    for (const previous of ["iras", "va", "vas"]) {
      undo.click();
      expect(textInput(returned).value).toBe(previous);
      expect(source(main(returned), "after")).toBe(
        `Salut, coment tu ${previous} ?`,
      );
    }
    undo.click();
    expect(source(main(returned), "after")).toBe("Salut, coment tu vat ?");
    button(returned.contentEl, "Accepter la sélection").click();
    await expect(accepted).resolves.toMatchObject({
      kind: "accept",
      proposedText: "Salut, coment tu vat ?",
    });
  },
);

it("cancels one green correction and allows restoring it through its grey original", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  highlight(modal, "vas").click();
  expect(button(modal.contentEl, "Accepter la sélection").disabled).toBe(true);
  button(modal.contentEl, "Revenir à la version précédente").click();
  expect(source(main(modal), "after")).toBe("Salut, comment tu vat ?");
  expect(highlight(modal, "vat").dataset.selected).toBe("false");
  highlight(modal, "vat").click();
  button(modal.contentEl, "Enregistrer la correction").click();
  expect(source(main(modal), "after")).toBe("Salut, comment tu vas ?");
  highlight(modal, "vas").click();
  button(modal.contentEl, "Revenir à la version précédente").click();
  button(modal.contentEl, "Accepter la sélection").click();
  expect(await result).toMatchObject({
    kind: "accept",
    proposedText: "Salut, comment tu vat ?",
  });
});

it("saves exact typed text by keyboard and builds a safe patch from the edited draft", async () => {
  const data = proposal();
  const snapshot = JSON.stringify(data);
  const modal = new DiffReviewModal(new App(), "Corriger", data);
  const result = modal.openAndWait();
  highlight(modal, "vas").dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  textInput(modal).value = "  va 🧑‍💻  ";
  invokeShortcut(modal.scope, ["Mod"], "Enter");
  expect(source(main(modal), "after")).toBe("Salut, comment tu   va 🧑‍💻   ?");
  button(modal.contentEl, "Accepter la sélection").click();
  const accepted = await result;
  expect(accepted.kind).toBe("accept");
  if (accepted.kind !== "accept" || accepted.proposedText === undefined)
    throw new Error("Missing edited draft");
  const reviewed = createStructuredProposal({
    ...data,
    proposedText: accepted.proposedText,
  });
  expect(
    applyValidatablePatch(
      data.originalText,
      proposalToPatch(
        reviewed,
        reviewed.changes.map(({ id }) => id),
      ),
    ),
  ).toBe(accepted.proposedText);
  expect(JSON.stringify(data)).toBe(snapshot);
});

it("closes a pending edit with Escape without accepting or changing the draft", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  highlight(modal, "vas").click();
  textInput(modal).value = "secret pending";
  invokeShortcut(modal.scope, ["Mod", "Shift"], "Enter");
  expect(modal.contentEl.children.length).toBeGreaterThan(0);
  invokeShortcut(modal.scope, null, "Escape");
  expect(source(main(modal), "after")).toBe("Salut, comment tu vas ?");
  expect(button(modal.contentEl, "Accepter la sélection").disabled).toBe(false);
  modal.close();
  expect(await result).toEqual({ kind: "reject" });
});

it.each(["`secret` changé", "```\nnon fermé", "x".repeat(50)])(
  "keeps an invalid manual correction open with an error: %s",
  async (edited) => {
    const data = {
      ...proposal("`secret` et faux", "`secret` et juste"),
      maxProposedCharacters: 25,
    };
    const modal = new DiffReviewModal(new App(), "Corriger", data);
    const result = modal.openAndWait();
    highlight(modal, "juste").click();
    textInput(modal).value = edited;
    button(modal.contentEl, "Enregistrer la correction").click();
    expect(
      modal.contentEl.querySelector<HTMLElement>(".marge-review-validation")
        ?.hidden,
    ).toBe(false);
    expect(button(modal.contentEl, "Accepter la sélection").disabled).toBe(
      true,
    );
    expect(textInput(modal).value).toBe(edited);
    modal.close();
    await result;
  },
);

it.each([
  ["tout faux", "", ".marge-review-empty-change"],
  ["faux", "faux ", ".marge-review-whitespace"],
])(
  "makes empty and whitespace changes actionable: %s",
  async (before, after, selector) => {
    const modal = new DiffReviewModal(
      new App(),
      "Corriger",
      proposal(before!, after!),
    );
    const result = modal.openAndWait();
    element(modal.contentEl, selector!, HTMLElement).click();
    expect(textInput(modal).value).toBe(after === "" ? "" : " ");
    button(modal.contentEl, "Revenir à la version précédente").click();
    expect(source(main(modal), "after")).toBe(before);
    modal.close();
    await result;
  },
);

for (const layout of ["unified", "split"] as const) {
  it.each(["\n", "\r\n", "\r", ""])(
    `keeps deletion icons inside their line and before its ending (${layout}, %j)`,
    (ending) => {
      const before = `Salut coment tu vat ? inutile\nRédite un petit text sur les llm : inutile${ending}`;
      const after = `Salut, comment tu vas ?\nRédige un petit texte sur les LLM :${ending}`;
      const data = proposal(before, after);
      const units = createReviewUnits(data);
      const draft = renderReviewDraft(
        before,
        units,
        new Set(units.map((unit) => unit.id)),
        new Map(),
      );
      const host = document.createElement("div");
      const activate = vi.fn();
      appendGitHubDiff(host, before, after, "words", layout, {
        interactions: { ranges: draft.ranges, activate },
      });
      const controls = Array.from(
        host.querySelectorAll<HTMLButtonElement>(".marge-review-empty-change"),
      );
      expect(controls).toHaveLength(2);
      for (const control of controls) {
        expect(control.textContent).toBe("");
        expect(control.getAttribute("aria-label")).toBe(
          "Suppression : modifier",
        );
        expect(control.querySelector("svg")).not.toBeNull();
        expect(control.parentElement?.className).toBe("marge-diff-code");
        const preceding = Array.from(control.parentElement!.childNodes).slice(
          0,
          Array.from(control.parentElement!.childNodes).indexOf(control),
        );
        expect(preceding.map((node) => node.textContent).join("")).not.toMatch(
          /[\r\n]/,
        );
        control.click();
        expect(activate).toHaveBeenLastCalledWith(
          control.dataset.changeId,
          control,
        );
      }
      expect(source(host, "before")).toBe(before);
      expect(source(host, "after")).toBe(after);
    },
  );
}

it.each([" ", "  \t", "\r\n", "\u00a0"])(
  "shows whitespace-only deletions only on the removed side (%j)",
  async (space) => {
    const data = proposal(`texte${space}`, "texte");
    const modal = new DiffReviewModal(new App(), "Corriger", data);
    const result = modal.openAndWait();
    for (let iteration = 0; iteration < 3; iteration++) {
      expect(
        main(modal).querySelector(".marge-review-empty-change"),
      ).toBeNull();
      expect(source(main(modal), "before")).toBe(`texte${space}`);
      expect(source(main(modal), "after")).toBe("texte");
      if (iteration < 2)
        button(modal.contentEl, "Affichage côte à côte").click();
    }
    button(modal.contentEl, "Accepter la sélection").click();
    const accepted = await result;
    expect(accepted.kind).toBe("accept");
    if (accepted.kind === "accept") {
      expect(
        applyValidatablePatch(
          data.originalText,
          proposalToPatch(data, accepted.acceptedChangeIds),
        ),
      ).toBe("texte");
    }
  },
);

it("selects or rejects paired Markdown changes together", async () => {
  const modal = new DiffReviewModal(
    new App(),
    "Corriger",
    proposal("texte\n\nPuis fin", "**texte**\n\nPuis suite"),
  );
  const result = modal.openAndWait();
  highlight(modal, "**").click();
  expect(
    modal.contentEl.querySelector(".marge-review-editor")?.textContent,
  ).toContain("liée");
  button(modal.contentEl, "Revenir à la version précédente").click();
  expect(source(main(modal), "after")).toBe("texte\n\nPuis suite");
  button(modal.contentEl, "Accepter la sélection").click();
  expect(await result).toMatchObject({
    kind: "accept",
    proposedText: "texte\n\nPuis suite",
  });
});

for (const layout of ["unified", "split"] as const)
  describe(`folded context: ${layout}`, () => {
    it("keeps nearby changes together and lazily expands only distant unchanged lines", () => {
      const original = Array.from(
        { length: 30 },
        (_, i) => `Ligne ${i + 1}.\r\n`,
      ).join("");
      const proposed = original
        .replace("Ligne 2.", "Autre 2.")
        .replace("Ligne 4.", "Autre 4.")
        .replace("Ligne 27.", "Autre 27.");
      const host = document.createElement("div");
      const expanded = new Set<string>();
      appendGitHubDiff(host, original, proposed, "words", layout, {
        foldContext: 3,
        expandedContext: expanded,
      });
      const folds = host.querySelectorAll(".marge-diff-context-fold");
      expect(folds).toHaveLength(1);
      const fold = folds[0]!;
      const region = element(fold, ".marge-diff-context-lines", HTMLElement);
      expect(region.children.length).toBe(0);
      const toggle = element(fold, "button", HTMLButtonElement);
      expect(toggle.textContent).toBe("Afficher 16 lignes inchangées");
      toggle.click();
      expect(region.hidden).toBe(false);
      expect(region.children.length).toBe(16);
      expect(source(host, "before")).toBe(original);
      expect(source(host, "after")).toBe(proposed);
      toggle.click();
      expect(region.hidden).toBe(true);
      expect(expanded.size).toBe(0);
    });

    it("keeps rejected distant highlights visible and clickable even when their lines are unchanged", () => {
      const original = Array.from(
        { length: 25 },
        (_, i) => `Ligne ${i + 1}.\n`,
      ).join("");
      const data = proposal(
        original,
        original
          .replace("Ligne 2.", "Autre 2.")
          .replace("Ligne 20.", "Autre 20."),
      );
      const units = createReviewUnits(data);
      const draft = renderReviewDraft(
        original,
        units,
        new Set([units[0]!.id]),
        new Map(),
      );
      const activate = vi.fn();
      const host = document.createElement("div");
      appendGitHubDiff(host, original, draft.text, "words", layout, {
        foldContext: 3,
        interactions: { ranges: draft.ranges, activate },
      });
      const rejected = element(host, '[data-selected="false"]', HTMLElement);
      expect(rejected.closest(".marge-diff-context-lines")).toBeNull();
      rejected.click();
      expect(activate).toHaveBeenCalledWith(units[1]!.id, rejected);
    });
  });

it.each(["A\r\nB\r\n", "A\r\nB\nC\r"])(
  "preserves existing line endings when an insertion is saved unchanged: %j",
  async (inserted) => {
    const modal = new DiffReviewModal(
      new App(),
      "Corriger",
      proposal("", inserted),
    );
    const result = modal.openAndWait();
    element(modal.contentEl, ".marge-review-change", HTMLElement).click();
    button(modal.contentEl, "Enregistrer la correction").click();
    expect(source(main(modal), "after")).toBe(inserted);
    button(modal.contentEl, "Accepter la sélection").click();
    expect(await result).toMatchObject({
      kind: "accept",
      proposedText: inserted,
    });
  },
);

it("restores the model suggestion after a manual replacement", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  highlight(modal, "vas").click();
  textInput(modal).value = "va";
  button(modal.contentEl, "Enregistrer la correction").click();
  highlight(modal, "va").click();
  button(modal.contentEl, "Revenir à la version précédente").click();
  expect(source(main(modal), "after")).toBe("Salut, comment tu vas ?");
  expect(textInput(modal).value).toBe("vas");
  button(modal.contentEl, "Revenir à la version précédente").click();
  expect(source(main(modal), "after")).toBe("Salut, comment tu vat ?");
  highlight(modal, "vat").click();
  button(modal.contentEl, "Enregistrer la correction").click();
  expect(source(main(modal), "after")).toBe("Salut, comment tu vas ?");
  modal.close();
  await result;
});

it("undoes pending text, then each saved version, the model suggestion and the original", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  let current = "vas";
  for (const next of ["va", "allais", "iras"]) {
    highlight(modal, current).click();
    textInput(modal).value = next;
    button(modal.contentEl, "Enregistrer la correction").click();
    current = next;
  }
  highlight(modal, current).click();
  const input = textInput(modal);
  input.value = "irais";
  const undo = button(modal.contentEl, "Revenir à la version précédente");
  const bubble = element(
    modal.contentEl,
    ".marge-correction-bubble",
    HTMLElement,
  );
  undo.click();
  expect(input.value).toBe("iras");
  expect(source(main(modal), "after")).toBe("Salut, comment tu iras ?");
  for (const previous of ["allais", "va", "vas"]) {
    undo.click();
    expect(input.value).toBe(previous);
    expect(source(main(modal), "after")).toBe(
      `Salut, comment tu ${previous} ?`,
    );
    expect(bubble.hidden).toBe(false);
    expect(document.activeElement).toBe(input);
    expect(highlight(modal, previous).getAttribute("aria-controls")).toBe(
      bubble.id,
    );
    expect(button(modal.contentEl, "Accepter la sélection").disabled).toBe(
      true,
    );
  }
  undo.click();
  expect(source(main(modal), "after")).toBe("Salut, comment tu vat ?");
  expect(bubble.hidden).toBe(true);
  expect(highlight(modal, "vat").dataset.selected).toBe("false");
  button(modal.contentEl, "Accepter la sélection").click();
  expect(await result).toMatchObject({
    kind: "accept",
    proposedText: "Salut, comment tu vat ?",
  });
});

it("keeps correction histories independent across layout changes and new edits after undo", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  for (const [before, after] of [
    ["vas", "va"],
    ["comment", "comme"],
    ["va", "iras"],
  ]) {
    highlight(modal, before!).click();
    textInput(modal).value = after!;
    button(modal.contentEl, "Enregistrer la correction").click();
  }
  highlight(modal, "iras").click();
  const undo = button(modal.contentEl, "Revenir à la version précédente");
  undo.click();
  button(modal.contentEl, "Affichage côte à côte").click();
  button(modal.contentEl, "Affichage côte à côte").click();
  expect(textInput(modal).value).toBe("va");
  textInput(modal).value = "peux";
  button(modal.contentEl, "Enregistrer la correction").click();
  highlight(modal, "peux").click();
  for (const previous of ["va", "vas"]) {
    undo.click();
    expect(source(main(modal), "after")).toBe(`Salut, comme tu ${previous} ?`);
  }
  undo.click();
  expect(source(main(modal), "after")).toBe("Salut, comme tu vat ?");
  highlight(modal, "comme").click();
  undo.click();
  expect(textInput(modal).value).toBe("comment");
  invokeShortcut(modal.scope, null, "Escape");
  button(modal.contentEl, "Accepter la sélection").click();
  expect(await result).toMatchObject({
    kind: "accept",
    proposedText: "Salut, comment tu vat ?",
  });
});

it("does not record duplicate saves or invalid manual versions", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", {
    ...proposal(),
    maxProposedCharacters: 30,
  });
  const result = modal.openAndWait();
  highlight(modal, "vas").click();
  textInput(modal).value = "va";
  button(modal.contentEl, "Enregistrer la correction").click();
  highlight(modal, "va").click();
  button(modal.contentEl, "Enregistrer la correction").click();
  highlight(modal, "va").click();
  textInput(modal).value = "x".repeat(50);
  button(modal.contentEl, "Enregistrer la correction").click();
  const undo = button(modal.contentEl, "Revenir à la version précédente");
  undo.click();
  expect(textInput(modal).value).toBe("va");
  expect(textInput(modal).hasAttribute("aria-invalid")).toBe(false);
  undo.click();
  expect(textInput(modal).value).toBe("vas");
  undo.click();
  expect(source(main(modal), "after")).toBe("Salut, comment tu vat ?");
  modal.close();
  await result;
});

it("preserves exact CRLF and Unicode versions while stepping back", async () => {
  const modal = new DiffReviewModal(
    new App(),
    "Corriger",
    proposal("", "A\r\nB\r\n"),
  );
  const result = modal.openAndWait();
  element(main(modal), "[data-change-id]", HTMLElement).click();
  textInput(modal).value = "🧑‍💻\nC\n";
  button(modal.contentEl, "Enregistrer la correction").click();
  expect(source(main(modal), "after")).toBe("🧑‍💻\r\nC\r\n");
  element(main(modal), "[data-change-id]", HTMLElement).click();
  textInput(modal).value = "D\n";
  button(modal.contentEl, "Enregistrer la correction").click();
  element(main(modal), "[data-change-id]", HTMLElement).click();
  const undo = button(modal.contentEl, "Revenir à la version précédente");
  undo.click();
  expect(source(main(modal), "after")).toBe("🧑‍💻\r\nC\r\n");
  undo.click();
  expect(source(main(modal), "after")).toBe("A\r\nB\r\n");
  undo.click();
  expect(source(main(modal), "after")).toBe("");
  modal.close();
  await result;
});

it("revalidates undo against other corrections without consuming an invalid previous version", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", {
    ...proposal("ancien\n\nfin", "neuf\n\nsuite"),
    maxProposedCharacters: 20,
  });
  const result = modal.openAndWait();
  for (const [before, after] of [
    ["neuf", "abcdefghij"],
    ["abcdefghij", "bref"],
    ["suite", "abcdefghijkl"],
  ]) {
    highlight(modal, before!).click();
    textInput(modal).value = after!;
    button(modal.contentEl, "Enregistrer la correction").click();
  }
  highlight(modal, "bref").click();
  const undo = button(modal.contentEl, "Revenir à la version précédente");
  undo.click();
  expect(textInput(modal).getAttribute("aria-invalid")).toBe("true");
  expect(source(main(modal), "after")).toBe("bref\n\nabcdefghijkl");
  invokeShortcut(modal.scope, null, "Escape");
  highlight(modal, "abcdefghijkl").click();
  undo.click();
  invokeShortcut(modal.scope, null, "Escape");
  highlight(modal, "bref").click();
  undo.click();
  expect(source(main(modal), "after")).toBe("abcdefghij\n\nsuite");
  modal.close();
  await result;
});

it("opens a compact bubble on the word with two accessible icons and its text selected", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  const word = highlight(modal, "vas");
  word.click();
  const bubble = element(
    modal.contentEl,
    '.marge-correction-bubble[role="dialog"]',
    HTMLElement,
  );
  expect(word.getAttribute("aria-controls")).toBe(bubble.id);
  expect(word.getAttribute("aria-expanded")).toBe("true");
  expect(
    bubble.querySelectorAll(".marge-correction-bubble-row button"),
  ).toHaveLength(2);
  expect(element(bubble, ".marge-line-actions", HTMLElement).hidden).toBe(true);
  expect(bubble.querySelector("h3, pre, label")).toBeNull();
  const input = textInput(modal);
  expect(document.activeElement === input).toBe(true);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
  input.value = "va";
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  expect(bubble.hidden).toBe(true);
  expect(word.hasAttribute("aria-controls")).toBe(false);
  expect(source(main(modal), "after")).toBe("Salut, comment tu va ?");
  modal.close();
  await result;
});

it("keeps a pending bubble edit attached across layout switches and discards it on Escape", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  highlight(modal, "vas").click();
  const input = textInput(modal);
  input.value = "va";
  const toggle = element(
    modal.contentEl,
    ".marge-review-view-toggle",
    HTMLButtonElement,
  );
  toggle.click();
  toggle.click();
  expect(textInput(modal) === input).toBe(true);
  expect(input.value).toBe("va");
  expect(highlight(modal, "vas").getAttribute("aria-expanded")).toBe("true");
  input.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(source(main(modal), "after")).toBe("Salut, comment tu vas ?");
  expect(modal.containerEl.isConnected).toBe(true);
  modal.close();
  await result;
});

it("allows Shift+Enter for multiline edits, and prevents Enter from accepting during composition", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  highlight(modal, "vas").click();
  const input = textInput(modal);
  input.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
    }),
  );
  expect(
    element(modal.contentEl, ".marge-correction-bubble", HTMLElement).hidden,
  ).toBe(false);
  input.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      isComposing: true,
      bubbles: true,
    }),
  );
  expect(
    element(modal.contentEl, ".marge-correction-bubble", HTMLElement).hidden,
  ).toBe(false);
  modal.close();
  await result;
});

it("discards a bubble on an outside click and cleans up events on close", async () => {
  const modal = new DiffReviewModal(new App(), "Corriger", proposal());
  const result = modal.openAndWait();
  highlight(modal, "vas").click();
  textInput(modal).value = "non enregistré";
  modal.modalEl.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(
    element(modal.contentEl, ".marge-correction-bubble", HTMLElement).hidden,
  ).toBe(true);
  expect(source(main(modal), "after")).toBe("Salut, comment tu vas ?");
  highlight(modal, "vas").click();
  const save = button(modal.contentEl, "Enregistrer la correction");
  const removeListener = vi.spyOn(window, "removeEventListener");
  modal.close();
  save.click();
  expect(removeListener.mock.calls.some(([event]) => event === "resize")).toBe(
    true,
  );
  expect(modal.contentEl.children.length).toBe(0);
  expect(await result).toEqual({ kind: "reject" });
  removeListener.mockRestore();
});
