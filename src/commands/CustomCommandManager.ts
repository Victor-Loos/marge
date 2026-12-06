import { Notice, type Modal, type Plugin } from "obsidian";
import {
  createCustomCommandId,
  type CustomEditorialCommand,
} from "./customCommands";
import type { CustomCommandStore } from "./CustomCommandStore";
import type { EditorialCommandDefinition } from "./editorialCommandDefinitions";
import type { EditorialRequestInput } from "../ui/EditorialRequestModal";
import { CustomCommandEditorModal } from "../ui/CustomCommandEditorModal";
import { CustomCommandsModal } from "../ui/CustomCommandsModal";
import {
  normalizeStyleProfile,
  type MargeSettings,
} from "../settings/settings";
import type { StyleProfile } from "../types";

export class CustomCommandManager {
  private readonly modals = new Set<Modal>();
  private disposed = false;
  constructor(
    private readonly plugin: Plugin,
    private readonly store: CustomCommandStore,
    private readonly getSettings: () => MargeSettings,
  ) {
    plugin.register(() => {
      this.disposed = true;
      store.dispose();
      for (const modal of this.modals) modal.close();
      this.modals.clear();
    });
  }

  manage(): void {
    if (this.disposed) return;
    const modal = new CustomCommandsModal(this.plugin.app, {
      getCommands: () => this.store.getCommands(),
      create: () => this.create(),
      edit: (command) => this.edit(command, command),
      delete: (command) => this.store.delete(command),
    });
    const onClose = modal.onClose.bind(modal);
    modal.onClose = () => {
      onClose();
      this.modals.delete(modal);
    };
    this.modals.add(modal);
    modal.open();
  }

  create(): Promise<void> {
    const settings = this.getSettings();
    return this.edit({
      id: createCustomCommandId(),
      name: "",
      operation: "correct",
      scopeKind: settings.defaultScope,
      thinking: settings.openAI.thinking ?? "default",
      styleProfile: normalizeStyleProfile(settings.styleProfile),
    });
  }

  saveRequest(
    definition: EditorialCommandDefinition,
    input: EditorialRequestInput,
    profile: StyleProfile,
  ): Promise<void> {
    return this.edit({
      id: createCustomCommandId(),
      name: "",
      operation: definition.operation,
      scopeKind: input.scopeKind,
      thinking: input.thinking ?? "default",
      ...(input.userInstruction
        ? { userInstruction: input.userInstruction }
        : {}),
      styleProfile: normalizeStyleProfile(profile),
    });
  }

  private async edit(
    initial: CustomEditorialCommand,
    original?: CustomEditorialCommand,
  ): Promise<void> {
    if (this.disposed) return;
    const modal = new CustomCommandEditorModal(this.plugin.app, {
      initial,
      editing: original !== undefined,
      globalProfile: normalizeStyleProfile(this.getSettings().styleProfile),
      getCommands: () => this.store.getCommands(),
      save: (command) => this.store.save(command, original),
    });
    this.modals.add(modal);
    try {
      if (await modal.openAndWait())
        new Notice(
          "Commande enregistrée. Disponible dans la palette et par clic droit.",
        );
    } finally {
      this.modals.delete(modal);
    }
  }
}
