import { Setting } from "obsidian";
import { EDITORIAL_COMMAND_DEFINITIONS } from "../commands/editorialCommandDefinitions";
import type { MargeSettingsHost } from "./MargeSettingTab";

export function appendBuiltInCommandSettings(
  container: HTMLElement,
  host: MargeSettingsHost,
) {
  const doc = container.ownerDocument;
  const subsection = doc.createElement("details");
  subsection.className = "marge-settings-details";
  const title = doc.createElement("summary");
  title.textContent = "Commandes intégrées";
  const description = doc.createElement("p");
  description.className = "marge-settings-note";
  description.textContent =
    "Choisissez les commandes disponibles et leur mode d’application. Le mode auto applique les changements valides sans ouvrir la vérification ; Annuler permet de revenir en arrière.";
  subsection.append(title, description);
  container.append(subsection);
  for (const { id, name } of EDITORIAL_COMMAND_DEFINITIONS) {
    const setting = new Setting(subsection).setName(name);
    setting.settingEl.classList.add("marge-command-setting");
    const error = doc.createElement("p");
    error.className = "marge-settings-note marge-notice--error";
    error.setAttribute("role", "alert");
    error.hidden = true;
    setting.descEl.append(error);
    setting.addDropdown((dropdown) => {
      dropdown.selectEl.setAttribute(
        "aria-label",
        `Application des changements : ${name}`,
      );
      dropdown
        .addOption("review", "Vérifier")
        .addOption("auto", "Mode auto")
        .setValue(
          host.settings.autoApplyBuiltInCommands.includes(id)
            ? "auto"
            : "review",
        )
        .onChange(async (value) => {
          const wasAuto = host.settings.autoApplyBuiltInCommands.includes(id);
          const update = (automatic: boolean) => {
            const ids = new Set(host.settings.autoApplyBuiltInCommands);
            if (automatic) ids.add(id);
            else ids.delete(id);
            host.settings.autoApplyBuiltInCommands = [...ids];
          };
          error.hidden = true;
          dropdown.setDisabled(true);
          update(value === "auto");
          try {
            await host.saveSettings();
          } catch {
            update(wasAuto);
            dropdown.setValue(wasAuto ? "auto" : "review");
            error.textContent =
              "Impossible d’enregistrer ce réglage. Réessayez.";
            error.hidden = false;
          } finally {
            dropdown.setDisabled(false);
          }
        });
    });
    setting.addToggle((toggle) =>
      toggle
        .setValue(!host.settings.disabledBuiltInCommands.includes(id))
        .onChange(async (enabled) => {
          const wasDisabled =
            host.settings.disabledBuiltInCommands.includes(id);
          const update = (disabled: boolean) => {
            const ids = new Set(host.settings.disabledBuiltInCommands);
            if (disabled) ids.add(id);
            else ids.delete(id);
            host.settings.disabledBuiltInCommands = [...ids];
          };
          error.hidden = true;
          toggle.setDisabled(true);
          update(!enabled);
          try {
            await host.saveSettings();
            host.refreshEditorialCommands?.();
          } catch {
            update(wasDisabled);
            toggle.setValue(!wasDisabled);
            host.refreshEditorialCommands?.();
            error.textContent =
              "Impossible d’enregistrer ce réglage. Réessayez.";
            error.hidden = false;
          } finally {
            toggle.setDisabled(false);
          }
        }),
    );
  }
}
