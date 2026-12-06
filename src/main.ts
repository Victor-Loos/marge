import { Platform, Plugin } from "obsidian";
import { desktopFetch } from "./openai-client/desktopFetch";
import { mobileFetch } from "./openai-client/mobileFetch";
import { EditorialCommandController } from "./commands/EditorialCommandController";
import { registerEditorialCommands } from "./commands/registerEditorialCommands";
import { registerDiagnosticCommand } from "./commands/registerDiagnosticCommand";
import { CustomCommandStore } from "./commands/CustomCommandStore";
import { CustomCommandManager } from "./commands/CustomCommandManager";
import { registerEditorAnchors } from "./ui/editorAnchors";
import { MargeSettingTab } from "./settings/MargeSettingTab";
import {
  createDefaultSettings,
  mergeSettings,
  type MargeSettings,
} from "./settings/settings";

export default class MargePlugin extends Plugin {
  settings: MargeSettings = createDefaultSettings();
  private customCommandManager?: CustomCommandManager;
  private refreshCommands?: () => void;

  async onload(): Promise<void> {
    const saved: unknown = await this.loadData();
    this.settings = mergeSettings(saved);

    const transport = Platform.isDesktopApp ? desktopFetch : mobileFetch;
    const getEditorAnchor = registerEditorAnchors(this);
    let refreshCommands = () => {};
    const store = new CustomCommandStore(
      () => this.settings,
      () => this.saveSettings(),
      () => refreshCommands(),
    );
    const manager = new CustomCommandManager(this, store, () => this.settings);
    this.customCommandManager = manager;
    const editorialCommands = new EditorialCommandController(
      this,
      () => this.settings,
      transport,
      (definition, input, profile) =>
        manager.saveRequest(definition, input, profile),
      getEditorAnchor,
    );
    refreshCommands = registerEditorialCommands(
      this,
      (
        definition,
        editor,
        view,
        scopeOverride,
        customCommand,
        startAtGeneration,
      ) =>
        editorialCommands.run(
          definition,
          editor,
          view,
          scopeOverride,
          customCommand,
          startAtGeneration,
        ),
      {
        getCommands: () => store.getCommands(),
        manage: () => manager.manage(),
      },
      () => this.settings.disabledBuiltInCommands,
    );
    this.refreshCommands = refreshCommands;
    registerDiagnosticCommand(this, () => this.settings);
    this.addSettingTab(new MargeSettingTab(this.app, this, transport));
  }

  manageCustomCommands(): void {
    this.customCommandManager?.manage();
  }
  createCustomCommand(): void {
    void this.customCommandManager?.create();
  }

  refreshEditorialCommands(): void {
    this.refreshCommands?.();
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}
