import { Modal, type App } from "obsidian";
import type { CustomEditorialCommand } from "../commands/customCommands";
import { EDITORIAL_COMMAND_DEFINITIONS } from "../commands/editorialCommandDefinitions";
import { THINKING_MODE_LABELS } from "./thinkingLabels";

export interface CustomCommandsModalOptions {
  getCommands(): readonly CustomEditorialCommand[];
  create(): Promise<void>;
  edit(command: CustomEditorialCommand): Promise<void>;
  delete(command: CustomEditorialCommand): Promise<void>;
}

export class CustomCommandsModal extends Modal {
  constructor(
    app: App,
    private readonly options: CustomCommandsModalOptions,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("Mes commandes");
    this.modalEl.classList.add("marge-modal", "marge-modal--commands");
    this.contentEl.classList.add("marge-modal-content");
    this.render();
  }

  private render(): void {
    this.contentEl.replaceChildren();
    const intro = document.createElement("p");
    intro.className = "marge-modal-intro";
    intro.textContent =
      "Retrouvez ces commandes dans Marge → Mes commandes par clic droit, ou dans la palette. Assignez leurs raccourcis dans les réglages d’Obsidian.";
    const create = document.createElement("button");
    create.textContent = "Créer une commande";
    create.className = "mod-cta";
    this.contentEl.append(intro, create);
    const list = document.createElement("div");
    list.className = "marge-command-list";
    const error = document.createElement("p");
    error.className = "marge-notice marge-notice--error";
    error.setAttribute("role", "alert");
    error.hidden = true;
    this.contentEl.append(list, error);
    const perform = async (
      action: () => Promise<void>,
      control: HTMLButtonElement,
    ) => {
      control.disabled = true;
      error.hidden = true;
      try {
        await action();
        if (this.contentEl.isConnected) this.render();
      } catch (reason) {
        error.textContent =
          reason instanceof Error
            ? reason.message
            : "Impossible de modifier la commande.";
        error.hidden = false;
        control.disabled = false;
      }
    };
    create.addEventListener("click", () => {
      void perform(this.options.create, create);
    });
    const commands = this.options.getCommands();
    if (!commands.length) {
      const empty = document.createElement("p");
      empty.className = "marge-notice marge-notice--subtle";
      empty.textContent =
        "Aucune commande enregistrée. Créez la première ici ou enregistrez une demande depuis sa fenêtre de configuration.";
      list.append(empty);
    }
    const scopes = {
      selection: "Sélection",
      section: "Section",
      note: "Note courante",
    };
    for (const command of commands) {
      const card = document.createElement("article");
      card.className = "marge-command-card";
      const title = document.createElement("h3");
      title.textContent = command.name;
      const description = document.createElement("p");
      description.className = "marge-field-hint";
      const operationName = EDITORIAL_COMMAND_DEFINITIONS.find(
        ({ operation }) => operation === command.operation,
      )?.name;
      description.textContent = `${operationName} · ${scopes[command.scopeKind]} · ${THINKING_MODE_LABELS[command.thinking]} · ${command.styleProfile ? "Profil enregistré" : "Profil global"} · ${command.autoApply ? "Mode auto" : "Vérification"}`;
      const instruction = document.createElement("p");
      instruction.className = "marge-command-instruction";
      instruction.textContent =
        command.userInstruction ?? "Sans consigne supplémentaire.";
      const actions = document.createElement("div");
      actions.className = "marge-action-group";
      const edit = document.createElement("button");
      edit.textContent = "Modifier";
      edit.setAttribute("aria-label", `Modifier ${command.name}`);
      edit.addEventListener("click", () => {
        void perform(() => this.options.edit(command), edit);
      });
      const remove = document.createElement("button");
      remove.textContent = "Supprimer";
      remove.setAttribute("aria-label", `Supprimer ${command.name}`);
      const cancelRemoval = document.createElement("button");
      cancelRemoval.textContent = "Annuler";
      cancelRemoval.hidden = true;
      let confirming = false;
      remove.addEventListener("click", () => {
        if (!confirming) {
          confirming = true;
          remove.textContent = "Confirmer la suppression";
          cancelRemoval.hidden = false;
        } else void perform(() => this.options.delete(command), remove);
      });
      cancelRemoval.addEventListener("click", () => {
        confirming = false;
        remove.textContent = "Supprimer";
        cancelRemoval.hidden = true;
      });
      actions.append(edit, remove, cancelRemoval);
      card.append(title, description, instruction, actions);
      list.append(card);
    }
    const close = document.createElement("button");
    close.textContent = "Fermer";
    close.addEventListener("click", () => this.close());
    const footer = document.createElement("div");
    footer.className = "modal-button-container marge-modal-actions";
    footer.append(close);
    this.contentEl.append(footer);
  }

  onClose(): void {
    this.contentEl.replaceChildren();
  }
}
