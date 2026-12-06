import {
  MarkdownView,
  Notice,
  type Editor,
  type MarkdownFileInfo,
  type Menu,
  type MenuItem,
  type Plugin,
} from "obsidian";
import type { EditorialScopeKind } from "../types";
import {
  EDITORIAL_COMMAND_DEFINITIONS,
  type EditorialCommandDefinition,
} from "./editorialCommandDefinitions";
import {
  customCommandDefinition,
  type CustomEditorialCommand,
} from "./customCommands";

export type EditorialCommandRunner = (
  definition: EditorialCommandDefinition,
  editor: Editor,
  view: MarkdownView,
  scopeOverride?: EditorialScopeKind,
  customCommand?: CustomEditorialCommand,
  startAtGeneration?: boolean,
) => Promise<void>;

export interface CustomCommandEntryPoints {
  getCommands(): readonly CustomEditorialCommand[];
  manage(): void;
}

function isEditableMarkdownView(
  editor: Editor,
  context: MarkdownView | MarkdownFileInfo,
): context is MarkdownView {
  return (
    context instanceof MarkdownView &&
    context.file !== null &&
    context.file.extension === "md" &&
    context.editor === editor &&
    context.getMode() === "source"
  );
}

export function registerEditorialCommands(
  plugin: Plugin,
  run: EditorialCommandRunner,
  custom?: CustomCommandEntryPoints,
  getDisabledCommands: () => readonly string[] = () => [],
) {
  const isEnabled = (id: string) => !getDisabledCommands().includes(id);
  const registeredBuiltIn = new Set<string>();
  const registeredCustom = new Map<string, string>();
  const refresh = () => {
    for (const definition of EDITORIAL_COMMAND_DEFINITIONS) {
      if (!isEnabled(definition.id)) {
        if (registeredBuiltIn.delete(definition.id))
          plugin.removeCommand(definition.id);
        continue;
      }
      if (registeredBuiltIn.has(definition.id)) continue;
      plugin.addCommand({
        id: definition.id,
        name: definition.name,
        editorCheckCallback: (checking, editor, context) => {
          if (
            !isEnabled(definition.id) ||
            !isEditableMarkdownView(editor, context)
          )
            return false;
          if (!checking) void run(definition, editor, context);
          return true;
        },
      });
      registeredBuiltIn.add(definition.id);
    }
    const commands = custom?.getCommands() ?? [];
    const names = new Map(commands.map(({ id, name }) => [id, name]));
    for (const [id, name] of registeredCustom) {
      if (names.get(id) !== name) {
        plugin.removeCommand(id);
        registeredCustom.delete(id);
      }
    }
    for (const command of commands) {
      if (registeredCustom.has(command.id)) continue;
      plugin.addCommand({
        id: command.id,
        name: `Mes commandes : ${command.name}`,
        editorCheckCallback: (checking, editor, context) => {
          const current = custom
            ?.getCommands()
            .find(({ id }) => id === command.id);
          if (
            !current ||
            !isEditableMarkdownView(editor, context) ||
            (current.scopeKind === "selection" &&
              editor.getSelection().length === 0)
          )
            return false;
          if (!checking)
            void run(
              customCommandDefinition(current),
              editor,
              context,
              undefined,
              current,
            );
          return true;
        },
      });
      registeredCustom.set(command.id, command.name);
    }
  };
  refresh();
  if (custom) {
    plugin.addCommand({
      id: "marge-manage-custom-commands",
      name: "Gérer mes commandes…",
      callback: () => custom.manage(),
    });
  }

  plugin.registerEvent(
    plugin.app.workspace.on("editor-menu", (menu, editor, context) => {
      if (
        !isEditableMarkdownView(editor, context) ||
        editor.getSelection().length === 0
      ) {
        return;
      }

      const enabledDefinitions = EDITORIAL_COMMAND_DEFINITIONS.filter(
        ({ id }) => isEnabled(id),
      );
      if (!enabledDefinitions.length && !custom) return;

      const file = context.file;
      const path = file?.path;
      const source = editor.getValue();
      // Clone positions: some editor implementations reuse their cursor objects.
      const selections = editor.listSelections().map(({ anchor, head }) => ({
        anchor: { ...anchor },
        head: { ...head },
      }));
      const anchor = editor.getCursor("anchor");
      const head = editor.getCursor("head");
      const mainSelection = selections.findIndex(
        (selection) =>
          selection.anchor.line === anchor.line &&
          selection.anchor.ch === anchor.ch &&
          selection.head.line === head.line &&
          selection.head.ch === head.ch,
      );

      const addOperations = (
        target: Menu,
        commands: readonly EditorialCommandDefinition[] = enabledDefinitions,
        isCustom = false,
      ) => {
        for (const definition of commands) {
          const originalCommand = isCustom
            ? custom?.getCommands().find(({ id }) => id === definition.id)
            : undefined;
          target.addItem((item) =>
            item.setTitle(definition.name).onClick(() => {
              if (!isCustom && !isEnabled(definition.id)) {
                new Notice(
                  "Cette commande a été désactivée dans les réglages de Marge.",
                );
                return;
              }
              if (
                !isEditableMarkdownView(editor, context) ||
                plugin.app.workspace.getActiveViewOfType(MarkdownView) !==
                  context ||
                context.file !== file ||
                context.file?.path !== path ||
                editor.getValue() !== source
              ) {
                new Notice(
                  "Marge : la note ou l’éditeur a changé. Rouvrez le menu sur la sélection souhaitée.",
                );
                return;
              }

              // Opening a context menu may collapse the selection. Restore only on
              // the unchanged source, including reversed ranges and extra cursors.
              editor.setSelections(
                selections,
                mainSelection < 0 ? undefined : mainSelection,
              );
              if (editor.getSelection().length === 0) {
                return;
              }
              if (isCustom) {
                const current = custom
                  ?.getCommands()
                  .find(({ id }) => id === definition.id);
                if (!current) {
                  new Notice(
                    "Cette commande a été supprimée. Rouvrez le menu.",
                  );
                  return;
                }
                if (current !== originalCommand) {
                  new Notice(
                    "Cette commande a changé. Rouvrez le menu avant de la lancer.",
                  );
                  return;
                }
                void run(
                  customCommandDefinition(current),
                  editor,
                  context,
                  "selection",
                  current,
                  true,
                );
              } else {
                void run(
                  definition,
                  editor,
                  context,
                  "selection",
                  undefined,
                  true,
                );
              }
            }),
          );
        }
      };

      menu.addItem((item) => {
        item.setTitle("Marge");
        // Obsidian exposes submenus at runtime, but not in its public typings.
        const submenu = (
          item as MenuItem & { setSubmenu?: () => Menu }
        ).setSubmenu?.();
        if (submenu) {
          addOperations(submenu);
        } else {
          // Older hosts retain all entry points under a non-clickable Marge label.
          item.setIsLabel(true);
          addOperations(menu);
        }
        if (custom) {
          const parent = submenu ?? menu;
          parent.addItem((customItem) => {
            customItem.setTitle("Mes commandes");
            const nested = (
              customItem as MenuItem & { setSubmenu?: () => Menu }
            ).setSubmenu?.();
            if (!nested) customItem.setIsLabel(true);
            const target = nested ?? parent;
            addOperations(
              target,
              custom.getCommands().map(customCommandDefinition),
              true,
            );
            target.addItem((manageItem) =>
              manageItem
                .setTitle("Gérer mes commandes…")
                .onClick(() => custom.manage()),
            );
          });
        }
      });
    }),
  );
  return refresh;
}
