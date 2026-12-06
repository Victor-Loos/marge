import { Modal, type App } from "obsidian";
import type {
  EditorialOperation,
  EditorialScopeKind,
  InterventionLevel,
  ThinkingMode,
} from "../types";
import { THINKING_MODES } from "../types";
import { THINKING_MODE_LABELS, THINKING_MODE_HINTS } from "./thinkingLabels";
import { appendWorkflowHeader } from "./modalLayout";

export interface EditorialRequestInput {
  readonly scopeKind: EditorialScopeKind;
  readonly userInstruction?: string;
  readonly allowProtectedMarkdownChanges: boolean;
  readonly thinking?: ThinkingMode;
}

export type EditorialRequestResult =
  | EditorialRequestInput
  | null
  | {
      readonly kind: "navigate";
      readonly step: 3;
      readonly input: EditorialRequestInput;
    };

const SCOPE_LABELS: Readonly<Record<EditorialScopeKind, string>> = {
  selection: "Texte sélectionné",
  section: "Section courante",
  note: "Note courante",
};
const LEVEL_LABELS: Readonly<Record<InterventionLevel, string>> = {
  correction: "Correction de la forme sans changer le sens.",
  rephrasing: "Reformulation : informations et ton conservés",
  restructuring: "Restructuration : organisation modifiée",
  enrichment: "Enrichissement : ajout d’information",
};
let nextRequestId = 0;

export class EditorialRequestModal extends Modal {
  private resolved = false;
  private readonly result: Promise<EditorialRequestResult>;
  private resolveResult!: (value: EditorialRequestResult) => void;
  private readonly fieldId = `marge-request-${++nextRequestId}`;

  constructor(
    app: App,
    private readonly commandName: string,
    private readonly interventionLevel: InterventionLevel,
    private readonly defaultScope: EditorialScopeKind,
    private readonly operation?: EditorialOperation,
    private readonly defaultThinking: ThinkingMode = "default",
    private readonly saveCommand?: (
      input: EditorialRequestInput,
    ) => Promise<void>,
    private readonly options?: {
      initialInput?: EditorialRequestInput;
      canReview?: boolean;
    },
  ) {
    super(app);
    this.result = new Promise((resolve) => {
      this.resolveResult = resolve;
    });
  }

  openAndWait(): Promise<EditorialRequestResult> {
    this.open();
    return this.result;
  }

  onOpen(): void {
    this.modalEl.classList.add("marge-modal", "marge-modal--request");
    this.contentEl.classList.add("marge-modal-content", "marge-request");
    this.contentEl.replaceChildren();

    const description = document.createElement("p");
    description.className = "marge-notice marge-notice--subtle";
    description.textContent = LEVEL_LABELS[this.interventionLevel];
    this.contentEl.append(description);
    if (this.operation === "suggest-links") {
      const disclosure = document.createElement("p");
      disclosure.className = "marge-notice";
      disclosure.textContent =
        "Cette commande transmet le texte ciblé et les noms/chemins et alias pertinents de 40 notes au plus. Aucun contenu d’une autre note n’est lu ou transmis.";
      this.contentEl.append(disclosure);
    }

    const form = document.createElement("form");
    form.className = "marge-request-form";
    const scopeField = document.createElement("div");
    scopeField.className = "marge-form-field";
    const scopeLabel = document.createElement("label");
    scopeLabel.htmlFor = `${this.fieldId}-scope`;
    scopeLabel.textContent = "Périmètre de la modification";
    const scopeSelect = document.createElement("select");
    scopeSelect.id = scopeLabel.htmlFor;
    for (const scopeKind of Object.keys(SCOPE_LABELS) as EditorialScopeKind[]) {
      const option = document.createElement("option");
      option.value = scopeKind;
      option.textContent = SCOPE_LABELS[scopeKind];
      scopeSelect.append(option);
    }
    scopeSelect.value =
      this.options?.initialInput?.scopeKind ?? this.defaultScope;
    const scopeHint = document.createElement("p");
    scopeHint.id = `${this.fieldId}-scope-hint`;
    scopeHint.className = "marge-field-hint";
    const describeScope = () => {
      scopeHint.textContent =
        scopeSelect.value === "selection"
          ? "Seul le texte sélectionné sera envoyé au modèle."
          : scopeSelect.value === "section"
            ? "La section courante, avec ses sous-sections, sera envoyée au modèle."
            : "Toute la note courante sera envoyée au modèle.";
    };
    scopeSelect.setAttribute("aria-describedby", scopeHint.id);
    scopeSelect.addEventListener("change", describeScope);
    describeScope();
    scopeField.append(scopeLabel, scopeSelect, scopeHint);

    const instructionField = document.createElement("div");
    instructionField.className = "marge-form-field";
    const instructionLabel = document.createElement("label");
    instructionLabel.htmlFor = `${this.fieldId}-instruction`;
    instructionLabel.append("Consigne ");
    const optional = document.createElement("span");
    optional.className = "marge-optional";
    optional.textContent = "facultative";
    instructionLabel.append(optional);
    const instruction = document.createElement("textarea");
    instruction.id = instructionLabel.htmlFor;
    instruction.rows = 4;
    instruction.value = this.options?.initialInput?.userInstruction ?? "";
    instruction.placeholder =
      "Ex. : garder un ton direct et raccourcir les phrases.";
    instructionField.append(instructionLabel, instruction);
    const thinkingField = document.createElement("div");
    thinkingField.className = "marge-form-field";
    const thinkingLabel = document.createElement("label");
    thinkingLabel.htmlFor = `${this.fieldId}-thinking`;
    thinkingLabel.textContent = "Raisonnement (thinking)";
    const thinkingSelect = document.createElement("select");
    thinkingSelect.id = thinkingLabel.htmlFor;
    for (const mode of THINKING_MODES) {
      const option = document.createElement("option");
      option.value = mode;
      option.textContent = THINKING_MODE_LABELS[mode];
      thinkingSelect.append(option);
    }
    thinkingSelect.value =
      this.options?.initialInput?.thinking ?? this.defaultThinking;
    const thinkingHint = document.createElement("p");
    thinkingHint.id = `${this.fieldId}-thinking-hint`;
    thinkingHint.className = "marge-field-hint";
    thinkingSelect.setAttribute("aria-describedby", thinkingHint.id);
    const describeThinking = () => {
      thinkingHint.textContent =
        THINKING_MODE_HINTS[thinkingSelect.value as ThinkingMode];
    };
    thinkingSelect.addEventListener("change", describeThinking);
    describeThinking();
    thinkingField.append(thinkingLabel, thinkingSelect, thinkingHint);
    form.append(scopeField, thinkingField, instructionField);

    const protectedLabel = document.createElement("label");
    protectedLabel.className = "marge-checkbox-card";
    const allowProtectedChanges = document.createElement("input");
    allowProtectedChanges.type = "checkbox";
    allowProtectedChanges.className = "marge-checkbox";
    allowProtectedChanges.checked =
      this.options?.initialInput?.allowProtectedMarkdownChanges ?? false;
    protectedLabel.dataset.checked = String(allowProtectedChanges.checked);
    const protectedCopy = document.createElement("span");
    protectedCopy.className = "marge-checkbox-copy";
    const protectedTitle = document.createElement("span");
    protectedTitle.className = "marge-checkbox-title";
    protectedTitle.textContent =
      "Autoriser la modification des zones protégées";
    const protectedHint = document.createElement("span");
    protectedHint.className = "marge-field-hint";
    protectedHint.textContent =
      "Code, équations, liens, propriétés et commentaires du périmètre. Désactivé par défaut pour les préserver.";
    protectedCopy.append(protectedTitle, protectedHint);
    protectedLabel.append(allowProtectedChanges, protectedCopy);
    allowProtectedChanges.addEventListener("change", () => {
      protectedLabel.dataset.checked = String(allowProtectedChanges.checked);
    });
    form.append(protectedLabel);

    const actions = document.createElement("div");
    actions.className = "modal-button-container marge-modal-actions";
    const hint = document.createElement("span");
    hint.className = "marge-shortcut-hint";
    hint.textContent = "Ctrl/Cmd + Entrée pour générer";
    const buttons = document.createElement("div");
    buttons.className = "marge-action-group";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Annuler";
    cancel.title = "Raccourci : Échap";
    cancel.addEventListener("click", () => this.finish(null));
    const generate = document.createElement("button");
    generate.type = "submit";
    generate.className = "mod-cta";
    generate.textContent = "Générer";
    generate.title = "Raccourci : Ctrl/Cmd + Entrée";
    const readInput = (): EditorialRequestInput => {
      const trimmedInstruction = instruction.value.trim();
      return {
        scopeKind: scopeSelect.value as EditorialScopeKind,
        allowProtectedMarkdownChanges: allowProtectedChanges.checked,
        thinking: thinkingSelect.value as ThinkingMode,
        ...(trimmedInstruction ? { userInstruction: trimmedInstruction } : {}),
      };
    };
    appendWorkflowHeader(this, this.commandName, 1, {
      available: this.options?.canReview ? [2, 3] : [2],
      navigate: (step) => {
        if (this.resolved || generate.disabled) return;
        if (step === 2) form.requestSubmit();
        else if (step === 3 && this.options?.canReview)
          this.finish({ kind: "navigate", step, input: readInput() });
      },
    });
    if (this.saveCommand) {
      const save = document.createElement("button");
      save.type = "button";
      save.textContent = "Enregistrer comme commande…";
      save.className = "marge-save-command";
      const error = document.createElement("p");
      error.className = "marge-notice marge-notice--error";
      error.setAttribute("role", "alert");
      error.hidden = true;
      save.addEventListener("click", async () => {
        save.disabled = true;
        generate.disabled = true;
        error.hidden = true;
        try {
          await this.saveCommand!(readInput());
        } catch (reason) {
          error.textContent =
            reason instanceof Error
              ? reason.message
              : "Impossible d’enregistrer la commande.";
          error.hidden = false;
        } finally {
          save.disabled = false;
          generate.disabled = false;
        }
      });
      form.append(save, error);
    }
    buttons.append(cancel, generate);
    actions.append(hint, buttons);
    form.append(actions);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!generate.disabled) this.finish(readInput());
    });
    this.scope.register(["Mod"], "Enter", () => {
      form.requestSubmit();
      return false;
    });
    this.scope.register(null, "Escape", () => {
      this.finish(null);
      return false;
    });
    this.contentEl.append(form);
    scopeSelect.focus();
  }

  onClose(): void {
    this.contentEl.replaceChildren();
    if (!this.resolved) {
      this.resolved = true;
      this.resolveResult(null);
    }
  }

  private finish(value: EditorialRequestResult): void {
    if (this.resolved) return;
    this.resolved = true;
    this.resolveResult(value);
    this.close();
  }
}
