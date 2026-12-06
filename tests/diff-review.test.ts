// Real DOM is supplied by the Vitest "dom" project.
import { App } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StructuredProposal } from "../src/types";
import { DiffReviewModal } from "../src/ui/DiffReviewModal";
import * as diffPresentation from "../src/ui/diffPresentation";
import {
  button,
  deferred,
  element,
  flushPromises,
  invokeShortcut,
  resetModalHost,
  vaultWrites,
} from "./helpers/modalHost";

vi.mock("obsidian", async () => {
  const { createModalHost } = await import("./helpers/modalHost");
  return createModalHost();
});

function proposal(overrides: Partial<StructuredProposal> = {}) {
  return {
    id: "proposal-1",
    noteId: "note.md",
    sourceFingerprint: "source-fingerprint",
    scope: { kind: "note" },
    operation: "rephrase",
    interventionLevel: "rephrasing",
    originalText: "Un ancien mot.\nAutre fin.\n",
    proposedText: "Un nouveau mot.\nAutre suite.\n",
    changes: [
      {
        id: "stable-first",
        kind: "replace",
        sourceRange: { startOffset: 3, endOffset: 9 },
        originalText: "ancien",
        proposedText: "nouveau",
      },
      {
        id: "stable-second",
        kind: "replace",
        sourceRange: { startOffset: 21, endOffset: 24 },
        originalText: "fin",
        proposedText: "suite",
      },
    ],
    warnings: [],
    ...overrides,
  } satisfies StructuredProposal;
}

function changeLayout(modal: DiffReviewModal, layout: "unified" | "split") {
  const toggle = element(
    modal.contentEl,
    ".marge-review-view-toggle",
    HTMLButtonElement,
  );
  if ((toggle.getAttribute("aria-pressed") === "true") !== (layout === "split"))
    toggle.click();
}

function selectChange(modal: DiffReviewModal, id: string, selected: boolean) {
  const change = Array.from(
    modal.contentEl.querySelectorAll<HTMLElement>("[data-change-id]"),
  ).find((node) => node.dataset.changeId === id);
  if (!change) throw new Error(`Missing change ${id}`);
  change.click();
  button(
    modal.contentEl,
    selected ? "Enregistrer la correction" : "Revenir à la version précédente",
  ).click();
}

afterEach(() => {
  for (const write of Object.values(vaultWrites))
    expect(write).not.toHaveBeenCalled();
  resetModalHost();
  vi.restoreAllMocks();
});

describe("DiffReviewModal: real DOM review", () => {
  it("provides a single accessible layout toggle and one interactive comparison", async () => {
    const modal = new DiffReviewModal(
      new App(),
      "Corriger",
      proposal({ warnings: ["Vérifiez les liens."] }),
    );
    const result = modal.openAndWait();
    expect(modal.modalEl.classList.contains("marge-modal")).toBe(true);
    expect(modal.modalEl.classList.contains("marge-modal--review")).toBe(true);
    expect(modal.contentEl.classList.contains("marge-modal-content")).toBe(
      true,
    );
    expect(
      modal.contentEl.querySelector(".marge-review-instructions"),
    ).toBeNull();
    const controls = element(
      modal.contentEl,
      ".marge-review-view-controls",
      HTMLElement,
    );
    expect(controls.querySelectorAll("button")).toHaveLength(1);
    const toggle = element(controls, "button", HTMLButtonElement);
    expect(toggle.textContent).toBe("Côte à côte");
    expect(toggle.getAttribute("aria-label")).toBe("Affichage côte à côte");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(
      modal.contentEl.querySelector(
        "select, input[type=checkbox], .marge-review-toolbar, .marge-review-overview, .marge-review-change-details",
      ),
    ).toBeNull();
    expect(
      modal.contentEl.querySelectorAll(".marge-diff-comparison"),
    ).toHaveLength(1);
    expect(
      modal.contentEl.querySelector(
        '.marge-review-warnings[aria-label="Avertissements"] li',
      )?.textContent,
    ).toBe("Vérifiez les liens.");
    const actions = element(
      modal.contentEl,
      ".marge-modal-actions.marge-review-actions",
      HTMLElement,
    );
    expect(
      Array.from(
        actions.querySelectorAll(".marge-review-actions-secondary button"),
        ({ textContent }) => textContent,
      ),
    ).toEqual(["Refuser", "Régénérer"]);
    expect(
      Array.from(
        actions.querySelectorAll(".marge-review-actions-primary button"),
        ({ textContent }) => textContent,
      ),
    ).toEqual(["Accepter tout", "Accepter la sélection"]);
    expect(
      button(actions, "Accepter la sélection").classList.contains("mod-cta"),
    ).toBe(true);
    modal.close();
    await result;
  });

  it("toggles layout in both directions without changing the automatic comparison mode", async () => {
    const render = vi.spyOn(diffPresentation, "appendGitHubDiff");
    const data = proposal({ operation: "restructure" });
    const modal = new DiffReviewModal(new App(), "Restructurer", data);
    const result = modal.openAndWait();
    const toggle = element(
      modal.contentEl,
      ".marge-review-view-toggle",
      HTMLButtonElement,
    );
    expect(render.mock.calls.map((call) => call.slice(1, 5))).toEqual([
      [data.originalText, data.proposedText, "lines", "unified"],
    ]);
    toggle.focus();
    toggle.click();
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.textContent).toBe("Unifié");
    expect(document.activeElement === toggle).toBe(true);
    toggle.click();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.textContent).toBe("Côte à côte");
    expect(render.mock.calls.map((call) => call.slice(3, 5))).toEqual([
      ["lines", "unified"],
      ["lines", "split"],
      ["lines", "unified"],
    ]);
    modal.close();
    render.mockClear();
    toggle.click();
    expect(render).not.toHaveBeenCalled();
    await result;
  });

  it("updates independent choices through the highlights without settling the result", async () => {
    const data = proposal();
    const snapshot = JSON.stringify(data);
    const modal = new DiffReviewModal(new App(), "Corriger", data);
    const result = modal.openAndWait();
    const settled = vi.fn();
    void result.then(settled);
    selectChange(modal, "stable-first", false);
    selectChange(modal, "stable-second", false);
    expect(button(modal.contentEl, "Accepter la sélection").disabled).toBe(
      true,
    );
    selectChange(modal, "stable-second", true);
    expect(button(modal.contentEl, "Accepter la sélection").disabled).toBe(
      false,
    );
    selectChange(modal, "stable-first", true);
    await flushPromises();
    expect(settled).not.toHaveBeenCalled();
    expect(JSON.stringify(data)).toBe(snapshot);
    button(modal.contentEl, "Accepter la sélection").click();
    await expect(result).resolves.toMatchObject({
      kind: "accept",
      acceptedChangeIds: ["stable-first", "stable-second"],
    });
  });

  it("explains fragment numbering and proposal-wide controls without changing local context or IDs", async () => {
    const originalText = "Un\nDeux\nTrois\nQuatre\nCinq\n";
    const data = proposal({
      scope: { kind: "selection", range: { startOffset: 100, endOffset: 126 } },
      originalText,
      proposedText: "Un\nAjout\nDeux\nTrois\nAutre\nCinq\n",
      changes: [
        {
          id: "insert-first",
          kind: "insert",
          sourceRange: { startOffset: 3, endOffset: 3 },
          originalText: "",
          proposedText: "Ajout\n",
        },
        {
          id: "replace-later",
          kind: "replace",
          sourceRange: { startOffset: 14, endOffset: 20 },
          originalText: "Quatre",
          proposedText: "Autre",
        },
      ],
    });
    const snapshot = JSON.stringify(data);
    const render = vi.spyOn(diffPresentation, "appendGitHubDiff");
    const modal = new DiffReviewModal(new App(), "Corriger", data, {
      explain: async () => "Toute la proposition",
    });
    const result = modal.openAndWait();
    const firstNumber = modal.contentEl.querySelector(
      '.marge-diff-number[data-side="before"]',
    );
    expect(firstNumber?.textContent).toBe("1");
    const comparison = modal.contentEl.querySelector(".marge-review-main-diff");
    expect(render.mock.calls[0]?.[0] === comparison).toBe(true);
    expect(render.mock.calls[0]?.slice(1, 5)).toEqual([
      originalText,
      data.proposedText,
      "words",
      "unified",
    ]);
    expect(render.mock.calls[0]?.[5]?.foldContext).toBe(3);
    expect(
      modal.contentEl.querySelector(".marge-explanation")?.textContent,
    ).toContain("proposition initiale du modèle");
    expect(
      button(modal.contentEl, "Accepter tout").getAttribute("aria-description"),
    ).toContain("écartées");
    selectChange(modal, "insert-first", false);
    expect(JSON.stringify(data)).toBe(snapshot);
    button(modal.contentEl, "Accepter la sélection").click();
    await expect(result).resolves.toEqual({
      kind: "accept",
      acceptedChangeIds: ["replace-later"],
    });
  });

  it("does not move focus when explanation is requested programmatically or completes later", async () => {
    const pending = deferred<string>();
    const modal = new DiffReviewModal(new App(), "Corriger", proposal(), {
      explain: () => pending.promise,
    });
    const result = modal.openAndWait();
    const checkbox = document.activeElement;
    button(modal.contentEl, "Expliquer").click();
    expect(document.activeElement).toBe(checkbox);
    pending.resolve("Explication");
    await flushPromises();
    expect(document.activeElement).toBe(checkbox);
    modal.close();
    await result;
  });

  it("keeps keyboard handling in Obsidian's scope without registering global keyboard listeners", async () => {
    const onDocument = vi.spyOn(document, "addEventListener");
    const onWindow = vi.spyOn(window, "addEventListener");
    const modal = new DiffReviewModal(new App(), "Corriger", proposal());
    const result = modal.openAndWait();

    changeLayout(modal, "split");
    for (const listener of [onDocument, onWindow]) {
      expect(
        listener.mock.calls.filter(([event]) =>
          ["keydown", "keyup", "keypress"].includes(event),
        ),
      ).toHaveLength(0);
    }
    expect(invokeShortcut(modal.scope, null, "Escape")).toBe(false);
    await expect(result).resolves.toEqual({ kind: "reject" });
  });

  it("opens without calling the optional explanation service or writing to the vault", async () => {
    const explain = vi.fn(async (_signal: AbortSignal) => "Une explication");
    const modal = new DiffReviewModal(new App(), "Reformuler", proposal(), {
      explain,
    });
    const result = modal.openAndWait();
    expect(modal.containerEl.isConnected).toBe(true);
    expect(modal.titleEl.textContent).toContain("Reformuler");
    expect(explain).not.toHaveBeenCalled();
    expect(button(modal.contentEl, "Expliquer").disabled).toBe(false);
    expect(button(modal.contentEl, "Masquer l’explication").hidden).toBe(true);
    expect(
      document.activeElement ===
        modal.contentEl.querySelector("[data-change-id]"),
    ).toBe(true);
    modal.close();
    await expect(result).resolves.toEqual({ kind: "reject" });
  });

  it("ignores a cached explanation button clicked after the modal was closed", async () => {
    const explain = vi.fn(
      async (_signal: AbortSignal) => "Should not be requested",
    );
    const modal = new DiffReviewModal(new App(), "Corriger", proposal(), {
      explain,
    });
    const result = modal.openAndWait();
    const cachedRequest = button(modal.contentEl, "Expliquer");
    const section = element(modal.contentEl, ".marge-explanation", HTMLElement);
    const snapshot = section.innerHTML;
    modal.close();
    cachedRequest.click();
    await flushPromises();
    expect(explain).not.toHaveBeenCalled();
    expect(section.innerHTML).toBe(snapshot);
    expect(modal.contentEl.childElementCount).toBe(0);
    await expect(result).resolves.toEqual({ kind: "reject" });
  });

  it("omits explanation controls when no callback is supplied", async () => {
    const modal = new DiffReviewModal(new App(), "Corriger", proposal());
    const result = modal.openAndWait();
    expect(modal.contentEl.querySelector(".marge-explanation")).toBeNull();
    button(modal.contentEl, "Refuser").click();
    await expect(result).resolves.toEqual({ kind: "reject" });
  });

  it("shows explanation as literal text, with accessible status and no duplicate in-flight requests", async () => {
    const pending = deferred<string>();
    const explain = vi.fn((_signal: AbortSignal) => pending.promise);
    const modal = new DiffReviewModal(new App(), "Corriger", proposal(), {
      explain,
    });
    const result = modal.openAndWait();
    const request = button(modal.contentEl, "Expliquer");
    const section = element(modal.contentEl, ".marge-explanation", HTMLElement);
    const status = element(section, '[role="status"]', HTMLParagraphElement);
    const text = element(
      section,
      ".marge-explanation-text",
      HTMLParagraphElement,
    );
    request.focus();
    request.click();
    expect(document.activeElement).toBe(
      button(section, "Masquer l’explication"),
    );
    request.click();
    expect(explain).toHaveBeenCalledTimes(1);
    expect(explain.mock.calls[0]?.[0]).toBeInstanceOf(AbortSignal);
    expect(request.disabled).toBe(true);
    expect(text.getAttribute("aria-busy")).toBe("true");
    expect(status.closest('[aria-busy="true"]')).toBeNull();
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.getAttribute("aria-atomic")).toBe("true");
    expect(status.textContent).toContain("en cours");
    const untrusted =
      '<img src=x onerror="alert(1)"><script>alert(2)</script> & explication';
    pending.resolve(untrusted);
    await flushPromises();
    expect(text.textContent).toBe(untrusted);
    expect(text.hidden).toBe(false);
    expect(section.querySelector("img, script")).toBeNull();
    expect(text.getAttribute("aria-busy")).toBe("false");
    expect(status.textContent).toBe("Explication disponible.");
    expect(request.textContent).toBe("Expliquer à nouveau");
    expect(request.disabled).toBe(false);
    expect(document.activeElement).toBe(
      button(section, "Masquer l’explication"),
    );
    modal.close();
    await result;
  });

  it.each(["reject", "empty"] as const)(
    "allows retry after an explanation failure (%s)",
    async (failure) => {
      const explain = vi.fn(
        async (_signal: AbortSignal) => "Explication réussie",
      );
      if (failure === "reject")
        explain.mockRejectedValueOnce(new Error("Network failed"));
      else explain.mockResolvedValueOnce(" \n\t ");
      const modal = new DiffReviewModal(new App(), "Corriger", proposal(), {
        explain,
      });
      const result = modal.openAndWait();
      button(modal.contentEl, "Expliquer").click();
      await flushPromises();
      const retry = button(modal.contentEl, "Réessayer");
      expect(retry.disabled).toBe(false);
      expect(
        modal.contentEl.querySelector('.marge-explanation [role="status"]')
          ?.textContent,
      ).toContain("Impossible");
      expect(
        element(
          modal.contentEl,
          ".marge-explanation-text",
          HTMLParagraphElement,
        ).hidden,
      ).toBe(true);
      retry.click();
      await flushPromises();
      expect(explain).toHaveBeenCalledTimes(2);
      expect(
        modal.contentEl.querySelector(".marge-explanation-text")?.textContent,
      ).toBe("Explication réussie");
      modal.close();
      await result;
    },
  );

  it("hides and aborts an explanation, ignores its late result, and allows a fresh request", async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const explain = vi
      .fn((_signal: AbortSignal) => first.promise)
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const modal = new DiffReviewModal(new App(), "Corriger", proposal(), {
      explain,
    });
    const result = modal.openAndWait();
    button(modal.contentEl, "Expliquer").click();
    const firstSignal = explain.mock.calls[0]?.[0];
    button(modal.contentEl, "Masquer l’explication").click();
    expect(firstSignal?.aborted).toBe(true);
    expect(button(modal.contentEl, "Expliquer").disabled).toBe(false);
    expect(button(modal.contentEl, "Masquer l’explication").hidden).toBe(true);
    expect(
      modal.contentEl.querySelector('.marge-explanation [role="status"]')
        ?.textContent,
    ).toBe("");
    expect(document.activeElement).toBe(button(modal.contentEl, "Expliquer"));
    button(modal.contentEl, "Expliquer").click();
    const secondSignal = explain.mock.calls[1]?.[0];
    expect(secondSignal).not.toBe(firstSignal);
    expect(secondSignal?.aborted).toBe(false);
    first.resolve("Réponse périmée");
    await flushPromises();
    expect(
      modal.contentEl.querySelector(".marge-explanation-text")?.textContent,
    ).toBe("");
    expect(button(modal.contentEl, "Expliquer").disabled).toBe(true);
    second.resolve("Réponse actuelle");
    await flushPromises();
    expect(
      modal.contentEl.querySelector(".marge-explanation-text")?.textContent,
    ).toBe("Réponse actuelle");
    button(modal.contentEl, "Masquer l’explication").click();
    expect(
      element(modal.contentEl, ".marge-explanation-text", HTMLParagraphElement)
        .hidden,
    ).toBe(true);
    expect(
      modal.contentEl.querySelector(".marge-explanation-text")?.textContent,
    ).toBe("");
    expect(button(modal.contentEl, "Expliquer").disabled).toBe(false);
    modal.close();
    await result;
  });

  it("keeps a completed explanation across diff display changes and explicitly requests another only on click", async () => {
    const explain = vi.fn(
      async (_signal: AbortSignal) => "Explication conservée",
    );
    const modal = new DiffReviewModal(new App(), "Corriger", proposal(), {
      explain,
    });
    const result = modal.openAndWait();
    button(modal.contentEl, "Expliquer").click();
    await flushPromises();

    changeLayout(modal, "split");

    changeLayout(modal, "unified");
    expect(explain).toHaveBeenCalledTimes(1);
    expect(
      modal.contentEl.querySelector(".marge-explanation-text")?.textContent,
    ).toBe("Explication conservée");
    button(modal.contentEl, "Expliquer à nouveau").click();
    await flushPromises();
    expect(explain).toHaveBeenCalledTimes(2);
    modal.close();
    await result;
  });

  it.each(["close", "accept", "reject", "regenerate"] as const)(
    "%s aborts explanation and late success/failure cannot rewrite even retained DOM nodes",
    async (action) => {
      const pending = deferred<string>();
      const explain = vi.fn((_signal: AbortSignal) => pending.promise);
      const modal = new DiffReviewModal(new App(), "Corriger", proposal(), {
        explain,
      });
      const result = modal.openAndWait();
      button(modal.contentEl, "Expliquer").click();
      const section = element(
        modal.contentEl,
        ".marge-explanation",
        HTMLElement,
      );
      const cachedHide = button(section, "Masquer l’explication");
      const snapshot = section.innerHTML;
      if (action === "close") modal.close();
      else
        button(
          modal.contentEl,
          {
            accept: "Accepter la sélection",
            reject: "Refuser",
            regenerate: "Régénérer",
          }[action],
        ).click();
      cachedHide.click();
      expect(section.innerHTML).toBe(snapshot);
      expect(explain.mock.calls[0]?.[0].aborted).toBe(true);
      await expect(result).resolves.toEqual(
        action === "accept"
          ? {
              kind: "accept",
              acceptedChangeIds: ["stable-first", "stable-second"],
            }
          : { kind: action === "regenerate" ? "regenerate" : "reject" },
      );
      expect(modal.contentEl.childElementCount).toBe(0);
      expect(modal.containerEl.isConnected).toBe(false);
      if (action === "reject")
        pending.reject(new Error("Late network failure"));
      else pending.resolve("Late explanation <b>must not render</b>");
      await flushPromises();
      expect(modal.contentEl.childElementCount).toBe(0);
      expect(section.innerHTML).toBe(snapshot);
    },
  );

  it("preserves selected changes, IDs and source ranges across layout switches", async () => {
    const data = proposal();
    const snapshot = JSON.stringify(data);
    const modal = new DiffReviewModal(new App(), "Reformuler", data);
    const result = modal.openAndWait();
    selectChange(modal, "stable-first", false);
    const toggle = element(
      modal.contentEl,
      ".marge-review-view-toggle",
      HTMLButtonElement,
    );
    toggle.focus();
    for (const layout of ["split", "unified", "split", "unified"] as const) {
      changeLayout(modal, layout);
      expect(document.activeElement === toggle).toBe(true);
      expect(
        modal.contentEl
          .querySelector('[data-change-id="stable-first"]')
          ?.getAttribute("data-selected"),
      ).toBe("false");
      expect(
        modal.contentEl
          .querySelector('[data-change-id="stable-second"]')
          ?.getAttribute("data-selected"),
      ).toBe("true");
    }
    expect(JSON.stringify(data)).toBe(snapshot);
    button(modal.contentEl, "Accepter la sélection").click();
    await expect(result).resolves.toEqual({
      kind: "accept",
      acceptedChangeIds: ["stable-second"],
    });
  });

  it("disables acceptance of an empty selection, but accept-all still accepts every original ID", async () => {
    const modal = new DiffReviewModal(new App(), "Corriger", proposal());
    const result = modal.openAndWait();
    const settled = vi.fn();
    void result.then(settled);
    selectChange(modal, "stable-first", false);
    selectChange(modal, "stable-second", false);
    const selected = button(modal.contentEl, "Accepter la sélection");
    expect(selected.disabled).toBe(true);
    expect(button(modal.contentEl, "Accepter tout").disabled).toBe(false);
    selected.click();
    expect(invokeShortcut(modal.scope, ["Mod"], "Enter")).toBe(false);
    await flushPromises();
    expect(settled).not.toHaveBeenCalled();
    expect(invokeShortcut(modal.scope, ["Mod", "Shift"], "Enter")).toBe(false);
    await expect(result).resolves.toEqual({
      kind: "accept",
      acceptedChangeIds: ["stable-first", "stable-second"],
    });
  });

  it("disables both accept buttons for a proposal with no blocks", async () => {
    const modal = new DiffReviewModal(
      new App(),
      "Corriger",
      proposal({ changes: [] }),
    );
    const result = modal.openAndWait();
    expect(button(modal.contentEl, "Accepter la sélection").disabled).toBe(
      true,
    );
    expect(button(modal.contentEl, "Accepter tout").disabled).toBe(true);
    expect(document.activeElement).toBe(button(modal.contentEl, "Refuser"));
    invokeShortcut(modal.scope, ["Mod"], "Enter");
    invokeShortcut(modal.scope, ["Mod", "Shift"], "Enter");
    expect(modal.containerEl.isConnected).toBe(true);
    modal.close();
    await expect(result).resolves.toEqual({ kind: "reject" });
  });

  it.each([
    {
      modifiers: ["Mod"],
      key: "Enter",
      expected: { kind: "accept", acceptedChangeIds: ["stable-second"] },
    },
    {
      modifiers: ["Mod", "Shift"],
      key: "Enter",
      expected: {
        kind: "accept",
        acceptedChangeIds: ["stable-first", "stable-second"],
      },
    },
    { modifiers: ["Mod"], key: "r", expected: { kind: "regenerate" } },
    { modifiers: null, key: "Escape", expected: { kind: "reject" } },
  ] satisfies {
    modifiers: Parameters<typeof invokeShortcut>[1];
    key: string;
    expected: unknown;
  }[])(
    "invokes the registered $modifiers + $key callback",
    async ({ modifiers, key, expected }) => {
      const modal = new DiffReviewModal(new App(), "Corriger", proposal());
      const result = modal.openAndWait();
      selectChange(modal, "stable-first", false);
      expect(invokeShortcut(modal.scope, modifiers, key)).toBe(false);
      await expect(result).resolves.toEqual(expected);
    },
  );

  it.each(["words", "lines"] as const)(
    "uses del/ins, textual markers and aria labels rather than only colors (%s)",
    async (mode) => {
      const modal = new DiffReviewModal(
        new App(),
        "Corriger",
        proposal({
          warnings: ["<img src=x> attention"],
          operation: mode === "lines" ? "restructure" : "correct",
        }),
      );
      const result = modal.openAndWait();

      expect(modal.contentEl.querySelector("del")?.textContent).toContain(
        "ancien",
      );
      expect(
        Array.from(
          modal.contentEl.querySelectorAll("ins"),
          (node) => node.textContent,
        ).join(""),
      ).toContain("nouveau");
      expect(
        Array.from(
          modal.contentEl.querySelectorAll(".marge-diff-sign"),
          (node) => node.textContent,
        ),
      ).toEqual(expect.arrayContaining(["−", "+"]));
      const highlight = element(
        modal.contentEl,
        ".marge-review-change",
        HTMLElement,
      );
      expect(highlight.getAttribute("role")).toBe("button");
      expect(highlight.getAttribute("aria-label")).toContain(
        "Modifier la correction",
      );
      expect(
        modal.contentEl.querySelector(".marge-review-warnings li")?.textContent,
      ).toBe("<img src=x> attention");
      expect(modal.contentEl.querySelector("img")).toBeNull();
      modal.close();
      await result;
    },
  );

  it("renders untrusted note, block and warning text safely in every display combination", async () => {
    const originalText = "Ancien <script>alert(1)</script>\r\n  fin\n";
    const proposedText = "Nouveau <img src=x onerror=alert(2)>\r\n  fin\n";
    const render = vi.spyOn(diffPresentation, "appendGitHubDiff");
    for (const mode of ["words", "lines"] as const) {
      const modal = new DiffReviewModal(
        new App(),
        "Corriger",
        proposal({
          originalText,
          operation: mode === "lines" ? "restructure" : "correct",
          proposedText,
          changes: [
            {
              id: "unsafe-text-safe-id",
              kind: "replace",
              sourceRange: { startOffset: 0, endOffset: originalText.length },
              originalText,
              proposedText,
            },
          ],
          warnings: ['<svg onload="alert(3)"> Attention'],
        }),
      );
      const result = modal.openAndWait();
      for (const layout of ["unified", "split"] as const) {
        changeLayout(modal, layout);
        for (const comparison of modal.contentEl.querySelectorAll<HTMLElement>(
          ".marge-diff-comparison",
        )) {
          expect(
            Array.from(
              comparison.querySelectorAll(
                '.marge-diff-source[data-side="before"]',
              ),
              (node) => node.textContent,
            ).join(""),
          ).toContain("<script>alert(1)</script>");
          expect(
            Array.from(
              comparison.querySelectorAll(
                '.marge-diff-source[data-side="after"]',
              ),
              (node) => node.textContent,
            ).join(""),
          ).toContain("<img src=x onerror=alert(2)>");
          const sourceText = (side: "before" | "after") =>
            Array.from(
              comparison.querySelectorAll(
                `.marge-diff-source[data-side="${side}"]`,
              ),
              ({ textContent }) => textContent,
            ).join("");
          expect(sourceText("before")).toBe(originalText);
          expect(sourceText("after")).toBe(proposedText);
          expect(
            render.mock.calls.some(
              ([host, before, after, currentMode, currentLayout]) =>
                host === comparison &&
                before === originalText &&
                after === proposedText &&
                currentMode === mode &&
                currentLayout === layout,
            ),
          ).toBe(true);
        }
        expect(
          modal.contentEl.querySelector(
            "script, img, .marge-diff-source svg, .marge-review-warnings svg",
          ),
        ).toBeNull();
        for (const icon of modal.contentEl.querySelectorAll(
          ".marge-diff-comparison svg",
        )) {
          expect(icon.parentElement?.className).toBe(
            "marge-review-empty-change",
          );
          expect(icon.getAttribute("aria-hidden")).toBe("true");
          expect(icon.children).toHaveLength(1);
          expect(icon.firstElementChild?.tagName.toLowerCase()).toBe("path");
          expect(icon.firstElementChild?.getAttribute("d")).toBe("M5 12h14");
          expect(
            icon.querySelector("[onload], [onclick], [onerror]"),
          ).toBeNull();
        }
      }
      modal.close();
      await result;
    }
    // Raw whitespace and source offsets reach the renderer unchanged.
    expect(
      render.mock.calls.every(
        ([, before, after]) =>
          before === originalText && after === proposedText,
      ),
    ).toBe(true);
  });
});
