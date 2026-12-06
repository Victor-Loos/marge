import { Modal, type App } from "obsidian";
import { EDITORIAL_COMMAND_DEFINITIONS } from "../commands/editorialCommandDefinitions";
import {
  customCommandNameKey,
  type CustomEditorialCommand,
} from "../commands/customCommands";
import { normalizeStyleProfile } from "../settings/settings";
import {
  THINKING_MODES,
  type StyleProfile,
  type EditorialOperation,
  type EditorialScopeKind,
  type ThinkingMode,
} from "../types";
import { THINKING_MODE_LABELS } from "./thinkingLabels";

let nextFieldId = 0;

export function commandField<
  T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
>(root: HTMLElement, labelText: string, control: T, hintText?: string): T {
  const field = document.createElement("div");
  field.className = "marge-form-field";
  const label = document.createElement("label");
  control.id = `marge-command-field-${++nextFieldId}`;
  label.htmlFor = control.id;
  label.textContent = labelText;
  field.append(label, control);
  if (hintText) {
    const hint = document.createElement("p");
    hint.className = "marge-field-hint";
    hint.textContent = hintText;
    hint.id = `${control.id}-hint`;
    control.setAttribute("aria-describedby", hint.id);
    field.append(hint);
  }
  root.append(field);
  return control;
}

function dropdown(
  options: readonly (readonly [string, string])[],
  value: string,
): HTMLSelectElement {
  const select = document.createElement("select");
  for (const [key, label] of options) {
    const option = document.createElement("option");
    option.value = key;
    option.textContent = label;
    select.append(option);
  }
  select.value = value;
  return select;
}

export interface CustomCommandEditorOptions {
  initial: CustomEditorialCommand;
  globalProfile: StyleProfile;
  editing?: boolean;
  getCommands(): readonly CustomEditorialCommand[];
  save(command: CustomEditorialCommand): Promise<void>;
}

export class CustomCommandEditorModal extends Modal {
  private resolveResult!: (saved: boolean) => void;
  private readonly result = new Promise<boolean>((resolve) => {
    this.resolveResult = resolve;
  });
  private saved = false;
  private closed = false;

  constructor(
    app: App,
    private readonly options: CustomCommandEditorOptions,
  ) {
    super(app);
  }
  openAndWait() {
    this.open();
    return this.result;
  }

  onOpen(): void {
    const { initial, globalProfile } = this.options;
    this.setTitle(
      this.options.editing ? "Modifier ma commande" : "Créer une commande",
    );
    this.modalEl.classList.add("marge-modal", "marge-modal--command-editor");
    this.contentEl.classList.add("marge-modal-content");
    const intro = document.createElement("p");
    intro.className = "marge-modal-intro";
    intro.textContent =
      "Disponible par menu contextuel, palette et raccourci. Les zones protégées restent préservées.";
    const form = document.createElement("form");
    form.className = "marge-request-form";
    this.contentEl.replaceChildren(intro, form);

    const name = commandField(
      form,
      "Nom de la commande",
      document.createElement("input"),
    );
    name.type = "text";
    name.required = true;
    name.value = initial.name;
    name.placeholder = "Ex. : Correction rapide";
    const operation = commandField(
      form,
      "Opération",
      dropdown(
        EDITORIAL_COMMAND_DEFINITIONS.map(
          ({ operation, name }) => [operation, name] as const,
        ),
        initial.operation,
      ),
    );
    const linkDisclosure = document.createElement("p");
    linkDisclosure.className = "marge-notice";
    linkDisclosure.textContent =
      "Cette commande transmet le texte ciblé et les noms/chemins et alias pertinents de 40 notes au plus. Aucun contenu d’une autre note n’est lu ou transmis.";
    const discloseLinks = () => {
      linkDisclosure.hidden = operation.value !== "suggest-links";
    };
    operation.addEventListener("change", discloseLinks);
    discloseLinks();
    form.append(linkDisclosure);
    const scope = commandField(
      form,
      "Périmètre dans la palette",
      dropdown(
        [
          ["selection", "Texte sélectionné"],
          ["section", "Section courante"],
          ["note", "Note courante"],
        ],
        initial.scopeKind,
      ),
      "Par clic droit, la commande agit toujours sur le texte sélectionné.",
    );
    const thinking = commandField(
      form,
      "Raisonnement (thinking)",
      dropdown(
        THINKING_MODES.map(
          (mode) => [mode, THINKING_MODE_LABELS[mode]] as const,
        ),
        initial.thinking,
      ),
    );
    const application = commandField(
      form,
      "Application des changements",
      dropdown(
        [
          ["review", "Vérifier les changements"],
          ["auto", "Mode auto"],
        ],
        initial.autoApply ? "auto" : "review",
      ),
      "En mode auto, les changements valides sont appliqués directement, sans ouvrir la vérification. Annuler permet de revenir en arrière.",
    );
    const instruction = commandField(
      form,
      "Consigne",
      document.createElement("textarea"),
    );
    instruction.rows = 4;
    instruction.value = initial.userInstruction ?? "";
    instruction.placeholder =
      "Ex. : conserve mon ton et raccourcis les phrases.";
    const profileMode = commandField(
      form,
      "Profil de style",
      dropdown(
        [
          ["saved", "Profil enregistré dans cette commande"],
          ["global", "Suivre le profil global de Marge"],
        ],
        initial.styleProfile ? "saved" : "global",
      ),
      "Le profil enregistré conserve aussi les conventions et limites du profil copié.",
    );
    const profilePanel = document.createElement("details");
    profilePanel.className = "marge-command-profile";
    const summary = document.createElement("summary");
    summary.textContent = "Ajuster le profil enregistré";
    const profileFields = document.createElement("div");
    profileFields.className = "marge-request-form";
    profilePanel.append(summary, profileFields);
    form.append(profilePanel);
    let profile = normalizeStyleProfile(initial.styleProfile ?? globalProfile);
    let readProfile: () => StyleProfile;
    const renderProfile = () => {
      profileFields.replaceChildren();
      const textInputs: {
        key: "primaryLanguage" | "tone" | "desiredLength" | "desiredDensity";
        input: HTMLInputElement;
      }[] = [];
      for (const [key, label] of [
        ["primaryLanguage", "Langue principale"],
        ["tone", "Ton"],
        ["desiredLength", "Longueur souhaitée"],
        ["desiredDensity", "Densité souhaitée"],
      ] as const) {
        const input = commandField(
          profileFields,
          label,
          document.createElement("input"),
        );
        input.type = "text";
        input.value = profile[key] ?? "";
        textInputs.push({ key, input });
      }
      const concision = commandField(
        profileFields,
        "Concision",
        dropdown(
          [
            ["", "Non définie"],
            ["compact", "Compacte"],
            ["balanced", "Équilibrée"],
            ["expanded", "Développée"],
          ],
          profile.concision ?? "",
        ),
      );
      const limits: {
        key: "maxExpansionPercent" | "maxEnrichmentCharacters";
        input: HTMLInputElement;
      }[] = [];
      for (const [key, label] of [
        ["maxExpansionPercent", "Allongement maximal (%)"],
        ["maxEnrichmentCharacters", "Ajout maximal (caractères)"],
      ] as const) {
        const input = commandField(
          profileFields,
          label,
          document.createElement("input"),
        );
        input.type = "number";
        input.min = "0";
        input.max = String(Number.MAX_SAFE_INTEGER);
        input.step = key === "maxExpansionPercent" ? "any" : "1";
        input.required = true;
        input.value = String(profile[key]);
        limits.push({ key, input });
      }
      readProfile = () => {
        const result = normalizeStyleProfile(profile);
        for (const { key, input } of textInputs) {
          if (input.value.trim()) result[key] = input.value.trim();
          else delete result[key];
        }
        if (concision.value)
          result.concision = concision.value as StyleProfile["concision"];
        else delete result.concision;
        for (const { key, input } of limits) result[key] = Number(input.value);
        return result;
      };
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "Recopier le profil global";
      copy.addEventListener("click", () => {
        profile = normalizeStyleProfile(globalProfile);
        renderProfile();
      });
      profileFields.append(copy);
    };
    renderProfile();
    const updateProfileMode = () => {
      profilePanel.hidden = profileMode.value === "global";
      for (const control of profilePanel.querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLButtonElement
      >("input, select, button"))
        control.disabled = profilePanel.hidden;
    };
    profileMode.addEventListener("change", updateProfileMode);
    updateProfileMode();

    const error = document.createElement("p");
    error.className = "marge-notice marge-notice--error";
    error.setAttribute("role", "alert");
    error.hidden = true;
    const actions = document.createElement("div");
    actions.className = "modal-button-container marge-modal-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Annuler";
    cancel.addEventListener("click", () => this.close());
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = "Enregistrer";
    save.className = "mod-cta";
    actions.append(cancel, save);
    form.append(error, actions);
    let busy = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (busy || this.closed) return;
      if (
        profileMode.value === "saved" &&
        Array.from(profileFields.querySelectorAll("input")).some(
          (input) => !input.checkValidity(),
        )
      )
        profilePanel.open = true;
      if (!form.reportValidity()) return;
      const trimmedName = name.value.trim();
      if (
        !trimmedName ||
        this.options
          .getCommands()
          .some(
            (entry) =>
              entry.id !== initial.id &&
              customCommandNameKey(entry.name) ===
                customCommandNameKey(trimmedName),
          )
      ) {
        error.textContent = trimmedName
          ? "Une commande porte déjà ce nom."
          : "Donnez un nom à la commande.";
        error.hidden = false;
        name.focus();
        return;
      }
      busy = true;
      save.disabled = true;
      error.hidden = true;
      try {
        await this.options.save({
          id: initial.id,
          name: trimmedName,
          operation: operation.value as EditorialOperation,
          scopeKind: scope.value as EditorialScopeKind,
          thinking: thinking.value as ThinkingMode,
          ...(application.value === "auto" ? { autoApply: true } : {}),
          ...(instruction.value.trim()
            ? { userInstruction: instruction.value.trim() }
            : {}),
          ...(profileMode.value === "saved"
            ? { styleProfile: readProfile() }
            : {}),
        });
        this.saved = true;
        this.close();
      } catch (reason) {
        error.textContent =
          reason instanceof Error
            ? reason.message
            : "Impossible d’enregistrer la commande.";
        error.hidden = false;
      } finally {
        busy = false;
        save.disabled = false;
      }
    });
    this.scope.register(null, "Escape", () => {
      this.close();
      return false;
    });
    this.scope.register(["Mod"], "Enter", () => {
      form.requestSubmit();
      return false;
    });
    name.focus();
  }

  onClose(): void {
    this.closed = true;
    this.resolveResult(this.saved);
    this.contentEl.replaceChildren();
  }
}
