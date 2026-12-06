// Real DOM is supplied by the Vitest "dom" project.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createModalHost,
  button,
  element,
  resetModalHost,
  vaultWrites,
} from "./helpers/modalHost";

vi.mock("obsidian", () => createModalHost());
import { App } from "obsidian";
import { EditorialRequestModal } from "../src/ui/EditorialRequestModal";

afterEach(resetModalHost);

describe("EditorialRequestModal", () => {
  it("generates through the second step and keeps the review step unavailable before any proposal", async () => {
    const modal = new EditorialRequestModal(
      new App(),
      "Corriger",
      "correction",
      "selection",
    );
    const result = modal.openAndWait();
    expect(button(modal.modalEl, "1 Configurer").disabled).toBe(true);
    expect(button(modal.modalEl, "3 Vérifier").disabled).toBe(true);
    element(modal.contentEl, "textarea", HTMLTextAreaElement).value = "Court";
    button(modal.modalEl, "2 Générer").click();
    await expect(result).resolves.toMatchObject({
      scopeKind: "selection",
      userInstruction: "Court",
    });
  });

  it("prefills the current request and retains edits when returning directly to the existing review", async () => {
    const input = {
      scopeKind: "section",
      thinking: "disabled",
      userInstruction: "Sobre",
      allowProtectedMarkdownChanges: true,
    } as const;
    const modal = new EditorialRequestModal(
      new App(),
      "Corriger",
      "correction",
      "selection",
      "correct",
      "default",
      undefined,
      { initialInput: input, canReview: true },
    );
    const result = modal.openAndWait();
    expect(
      element(modal.contentEl, 'select[id$="-scope"]', HTMLSelectElement).value,
    ).toBe("section");
    expect(
      element(modal.contentEl, 'select[id$="-thinking"]', HTMLSelectElement)
        .value,
    ).toBe("disabled");
    expect(
      element(modal.contentEl, 'input[type="checkbox"]', HTMLInputElement)
        .checked,
    ).toBe(true);
    const instruction = element(
      modal.contentEl,
      "textarea",
      HTMLTextAreaElement,
    );
    expect(instruction.value).toBe("Sobre");
    instruction.value = "  Court  ";
    button(modal.modalEl, "3 Vérifier").click();
    await expect(result).resolves.toEqual({
      kind: "navigate",
      step: 3,
      input: { ...input, userInstruction: "Court" },
    });
  });

  it("saves the configured request without submitting or closing it", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const modal = new EditorialRequestModal(
      new App(),
      "Corriger",
      "correction",
      "selection",
      "correct",
      "disabled",
      save,
    );
    const result = modal.openAndWait();
    element(modal.contentEl, "textarea", HTMLTextAreaElement).value =
      "  Court  ";
    button(modal.contentEl, "Enregistrer comme commande…").click();
    await vi.waitFor(() =>
      expect(save).toHaveBeenCalledExactlyOnceWith({
        scopeKind: "selection",
        thinking: "disabled",
        userInstruction: "Court",
        allowProtectedMarkdownChanges: false,
      }),
    );
    expect(modal.contentEl.isConnected).toBe(true);
    button(modal.contentEl, "Générer").click();
    await expect(result).resolves.toMatchObject({
      userInstruction: "Court",
      thinking: "disabled",
    });
  });

  it("announces only relevant name/path/alias metadata for internal links", async () => {
    const modal = new EditorialRequestModal(
      new App(),
      "Liens",
      "rephrasing",
      "selection",
      "suggest-links",
    );
    const result = modal.openAndWait();
    expect(modal.contentEl.textContent).toContain(
      "noms/chemins et alias pertinents de 40 notes au plus",
    );
    expect(modal.contentEl.textContent).toContain(
      "Aucun contenu d’une autre note",
    );
    button(modal.contentEl, "Annuler").click();
    await expect(result).resolves.toBeNull();
    for (const write of Object.values(vaultWrites))
      expect(write).not.toHaveBeenCalled();
  });

  it("does not announce a catalogue for other commands and respects the requested default scope", async () => {
    const modal = new EditorialRequestModal(
      new App(),
      "Restructurer",
      "restructuring",
      "section",
      "restructure",
    );
    const result = modal.openAndWait();
    expect(modal.contentEl.textContent).not.toContain("alias");
    expect(element(modal.contentEl, "select", HTMLSelectElement).value).toBe(
      "section",
    );
    button(modal.contentEl, "Annuler").click();
    await expect(result).resolves.toBeNull();
  });

  it("never treats a written instruction as permission to edit protected zones", async () => {
    const modal = new EditorialRequestModal(
      new App(),
      "Style",
      "rephrasing",
      "note",
      "apply-style",
    );
    const result = modal.openAndWait();
    element(modal.contentEl, "textarea", HTMLTextAreaElement).value =
      "  Modifie le code et les propriétés.  ";
    expect(
      element(modal.contentEl, 'input[type="checkbox"]', HTMLInputElement)
        .checked,
    ).toBe(false);
    button(modal.contentEl, "Générer").click();
    await expect(result).resolves.toEqual({
      scopeKind: "note",
      userInstruction: "Modifie le code et les propriétés.",
      allowProtectedMarkdownChanges: false,
      thinking: "default",
    });
  });

  it("groups labelled fields and updates the privacy hint when scope changes", async () => {
    const modal = new EditorialRequestModal(
      new App(),
      "Corriger",
      "correction",
      "selection",
      "correct",
    );
    const result = modal.openAndWait();
    expect(modal.modalEl.classList.contains("marge-modal--request")).toBe(true);
    expect(
      modal.modalEl.querySelector('[aria-current="step"]')?.textContent,
    ).toContain("Configurer");
    const scope = element(modal.contentEl, "select", HTMLSelectElement);
    const description = document.getElementById(
      scope.getAttribute("aria-describedby")!,
    );
    expect(description?.textContent).toContain("Seul le texte sélectionné");
    expect(scope.labels?.[0]?.textContent).toContain("Périmètre");
    const instruction = element(
      modal.contentEl,
      "textarea",
      HTMLTextAreaElement,
    );
    expect(instruction.labels?.[0]?.textContent).toContain("Consigne");
    scope.value = "note";
    scope.dispatchEvent(new Event("change"));
    expect(description?.textContent).toContain("Toute la note");
    const consent = element(
      modal.contentEl,
      'input[type="checkbox"]',
      HTMLInputElement,
    );
    expect(consent.closest("label")?.className).toBe("marge-checkbox-card");
    expect(consent.checked).toBe(false);
    button(modal.contentEl, "Annuler").click();
    await expect(result).resolves.toBeNull();
  });

  it("assigns unique label targets to concurrent request modals", async () => {
    const first = new EditorialRequestModal(
      new App(),
      "Corriger",
      "correction",
      "selection",
    );
    const second = new EditorialRequestModal(
      new App(),
      "Corriger",
      "correction",
      "note",
    );
    const firstResult = first.openAndWait();
    const secondResult = second.openAndWait();
    expect(element(first.contentEl, "select", HTMLSelectElement).id).not.toBe(
      element(second.contentEl, "select", HTMLSelectElement).id,
    );
    first.close();
    second.close();
    await Promise.all([firstResult, secondResult]);
  });

  it("records explicit checkbox consent independently from the instruction", async () => {
    const modal = new EditorialRequestModal(
      new App(),
      "Style",
      "rephrasing",
      "selection",
      "apply-style",
    );
    const result = modal.openAndWait();
    element(
      modal.contentEl,
      'input[type="checkbox"]',
      HTMLInputElement,
    ).checked = true;
    button(modal.contentEl, "Générer").click();
    await expect(result).resolves.toEqual({
      scopeKind: "selection",
      allowProtectedMarkdownChanges: true,
      thinking: "default",
    });
  });

  it("starts from the global thinking mode and submits a labelled per-request override", async () => {
    const modal = new EditorialRequestModal(
      new App(),
      "Corriger",
      "correction",
      "selection",
      "correct",
      "enabled",
    );
    const result = modal.openAndWait();
    const thinking = element(
      modal.contentEl,
      'select[id$="-thinking"]',
      HTMLSelectElement,
    );
    expect(thinking.labels?.[0]?.textContent).toContain("Raisonnement");
    expect(thinking.value).toBe("enabled");
    expect(Array.from(thinking.options, (option) => option.value)).toEqual([
      "default",
      "disabled",
      "enabled",
    ]);
    const hint = document.getElementById(
      thinking.getAttribute("aria-describedby")!,
    );
    expect(hint?.textContent).toContain("tâches complexes");
    thinking.value = "disabled";
    thinking.dispatchEvent(new Event("change"));
    expect(hint?.textContent).toContain("réduire l’attente");
    button(modal.contentEl, "Générer").click();
    await expect(result).resolves.toMatchObject({ thinking: "disabled" });
  });
});
