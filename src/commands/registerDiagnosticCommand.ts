import { Notice, type Plugin } from "obsidian";
import type { MargeSettings } from "../settings/settings";

export function registerDiagnosticCommand(
  plugin: Plugin,
  getSettings: () => Readonly<MargeSettings>
): void {
  plugin.addCommand({
    id: "marge-diagnostic",
    name: "Afficher le diagnostic local",
    callback: () => {
      const { openAI } = getSettings();
      const endpointStatus =
        openAI.baseUrl.trim().length > 0 ? "URL renseignée" : "URL absente";
      const modelStatus =
        openAI.model.trim().length > 0 ? "modèle renseigné" : "modèle absent";

      new Notice(
        `Diagnostic local : ${endpointStatus}, ${modelStatus}. Aucun appel réseau effectué.`
      );
    }
  });
}
