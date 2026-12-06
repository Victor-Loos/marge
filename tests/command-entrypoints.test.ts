// @vitest-environment node
import type { MarkdownFileInfo, MarkdownView, MenuItem } from "obsidian";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EDITORIAL_COMMAND_DEFINITIONS } from "../src/commands/editorialCommandDefinitions";
import {
  customCommandDefinition,
  type CustomEditorialCommand,
} from "../src/commands/customCommands";
import {
  registerEditorialCommands,
  type EditorialCommandRunner,
} from "../src/commands/registerEditorialCommands";
import {
  CommandEditor,
  CommandMarkdownView,
  CommandMenu,
  CommandNotice,
  createCommandHost,
  markdownFile,
} from "./helpers/commandHost";

vi.mock("obsidian", async () => {
  const { CommandMarkdownView, CommandNotice } = await import(
    "./helpers/commandHost"
  );
  return { MarkdownView: CommandMarkdownView, Notice: CommandNotice };
});

function setup() {
  const host = createCommandHost();
  const run = vi.fn<EditorialCommandRunner>().mockResolvedValue(undefined);
  registerEditorialCommands(host.asPlugin(), run);
  return { ...host, run };
}

function operationItems(menu: CommandMenu) {
  const root = menu.items[0];
  if (!root) throw new Error("Missing Marge menu");
  return root.submenu?.items ?? menu.items.slice(1);
}

const invalidContexts = [
  "preview mode",
  "missing file",
  "non-markdown file",
  "different editor",
  "file info instead of MarkdownView",
] as const;

function invalidContext(
  host: ReturnType<typeof setup>,
  reason: (typeof invalidContexts)[number],
) {
  let context: MarkdownView | MarkdownFileInfo = host.view.asView();
  let editor = host.editor.asEditor();
  switch (reason) {
    case "preview mode":
      host.view.mode = "preview";
      break;
    case "missing file":
      host.view.file = null;
      break;
    case "non-markdown file":
      host.view.file = markdownFile("image.png");
      break;
    case "different editor":
      editor = new CommandEditor().asEditor();
      break;
    case "file info instead of MarkdownView":
      context = { file: host.view.file, editor } as MarkdownFileInfo;
      break;
  }
  return { context, editor };
}

function multiSelections() {
  return [
    { anchor: { line: 0, ch: 1 }, head: { line: 0, ch: 8 } },
    { anchor: { line: 1, ch: 12 }, head: { line: 1, ch: 2 } },
    { anchor: { line: 2, ch: 3 }, head: { line: 2, ch: 3 } },
  ];
}

beforeEach(() => {
  CommandNotice.messages.length = 0;
});

describe("built-in command visibility", () => {
  function builtInSetup(initial: string[] = []) {
    const host = createCommandHost();
    const run = vi.fn<EditorialCommandRunner>().mockResolvedValue(undefined);
    let disabled = initial;
    const refresh = registerEditorialCommands(
      host.asPlugin(),
      run,
      undefined,
      () => disabled,
    );
    return {
      ...host,
      run,
      refresh,
      setDisabled: (ids: string[]) => {
        disabled = ids;
      },
    };
  }

  it.each([false, true])(
    "filters persisted disabled commands from the palette and menu (submenus=%s)",
    (submenus) => {
      const host = builtInSetup(["marge-correct", "marge-condense"]);
      const expected = EDITORIAL_COMMAND_DEFINITIONS.filter(
        ({ id }) => !["marge-correct", "marge-condense"].includes(id),
      );
      expect(host.commands.map(({ id }) => id)).toEqual(
        expected.map(({ id }) => id),
      );
      expect(
        operationItems(host.openMenu(new CommandMenu(submenus))).map(
          ({ title }) => title,
        ),
      ).toEqual(expected.map(({ name }) => name));
    },
  );

  it("removes and restores a command immediately with the same ID without duplicate registration", () => {
    const host = builtInSetup();
    const previous = host.commands.find(({ id }) => id === "marge-correct")!;
    host.setDisabled(["marge-correct"]);
    host.refresh();
    host.refresh();
    expect(host.plugin.removeCommand).toHaveBeenCalledExactlyOnceWith(
      "marge-correct",
    );
    expect(host.commands).toHaveLength(6);
    expect(
      previous.editorCheckCallback!(
        false,
        host.editor.asEditor(),
        host.view.asView(),
      ),
    ).toBe(false);
    expect(host.run).not.toHaveBeenCalled();
    host.setDisabled([]);
    host.refresh();
    host.refresh();
    expect(host.commands).toHaveLength(7);
    expect(host.plugin.addCommand).toHaveBeenCalledTimes(8);
    const restored = host.commands.find(({ id }) => id === "marge-correct")!;
    restored.editorCheckCallback!(
      false,
      host.editor.asEditor(),
      host.view.asView(),
    );
    expect(host.run).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "refuses a command disabled after its menu opened (submenus=%s)",
    (submenus) => {
      const host = builtInSetup();
      const item = operationItems(
        host.openMenu(new CommandMenu(submenus)),
      ).find(({ title }) => title === "Corriger")!;
      host.setDisabled(["marge-correct"]);
      item.click();
      expect(host.run).not.toHaveBeenCalled();
      expect(host.editor.setSelections).not.toHaveBeenCalled();
      expect(CommandNotice.messages.join("\n")).toContain("désactivée");
    },
  );

  it.each([false, true])(
    "omits an empty Marge menu when every built-in command is disabled (submenus=%s)",
    (submenus) => {
      const host = builtInSetup(
        EDITORIAL_COMMAND_DEFINITIONS.map(({ id }) => id),
      );
      expect(host.commands).toEqual([]);
      expect(host.openMenu(new CommandMenu(submenus)).items).toEqual([]);
    },
  );

  it("keeps custom commands and management available even with all built-in commands disabled", () => {
    const host = createCommandHost();
    const run = vi.fn<EditorialCommandRunner>().mockResolvedValue(undefined);
    const preset: CustomEditorialCommand = {
      id: "custom-correction",
      name: "Ma correction",
      operation: "correct",
      scopeKind: "selection",
      thinking: "default",
    };
    registerEditorialCommands(
      host.asPlugin(),
      run,
      { getCommands: () => [preset], manage: () => {} },
      () => EDITORIAL_COMMAND_DEFINITIONS.map(({ id }) => id),
    );
    expect(host.commands.map(({ id }) => id)).toEqual([
      preset.id,
      "marge-manage-custom-commands",
    ]);
    const menu = host.openMenu(new CommandMenu(true));
    const custom = operationItems(menu).find(
      ({ title }) => title === "Mes commandes",
    )!.submenu!;
    expect(custom.items.map(({ title }) => title)).toEqual([
      preset.name,
      "Gérer mes commandes…",
    ]);
    custom.items[0]!.click();
    expect(run).toHaveBeenCalledOnce();
  });
});

describe("custom command entry points", () => {
  function customSetup() {
    const host = createCommandHost();
    const run = vi.fn<EditorialCommandRunner>().mockResolvedValue(undefined);
    let commands: CustomEditorialCommand[] = [
      {
        id: "custom-fast",
        name: "Correction rapide",
        operation: "correct",
        scopeKind: "note",
        thinking: "disabled",
        userInstruction: "Conserver le ton.",
      },
    ];
    const manage = vi.fn();
    const refresh = registerEditorialCommands(host.asPlugin(), run, {
      getCommands: () => commands,
      manage,
    });
    return {
      ...host,
      run,
      manage,
      refresh,
      getCommands: () => commands,
      setCommands: (next: CustomEditorialCommand[]) => {
        commands = next;
      },
    };
  }

  it("registers preset and management commands and executes current settings without a scope override", () => {
    const host = customSetup();
    const command = host.commands.find(({ id }) => id === "custom-fast")!;
    expect(command.name).toBe("Mes commandes : Correction rapide");
    host.setCommands([{ ...host.getCommands()[0]!, thinking: "enabled" }]);
    expect(
      command.editorCheckCallback!(
        true,
        host.editor.asEditor(),
        host.view.asView(),
      ),
    ).toBe(true);
    expect(host.run).not.toHaveBeenCalled();
    command.editorCheckCallback!(
      false,
      host.editor.asEditor(),
      host.view.asView(),
    );
    expect(host.run).toHaveBeenCalledExactlyOnceWith(
      customCommandDefinition(host.getCommands()[0]!),
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      host.getCommands()[0],
    );
    host.commands.find(({ id }) => id === "marge-manage-custom-commands")!
      .callback!();
    expect(host.manage).toHaveBeenCalledOnce();
  });

  it("adds, renames and removes commands immediately without changing their ids", () => {
    const host = customSetup();
    host.setCommands([
      { ...host.getCommands()[0]!, name: "Renamed" },
      {
        id: "custom-second",
        name: "Deuxième",
        operation: "rephrase",
        scopeKind: "selection",
        thinking: "default",
      },
    ]);
    host.refresh();
    expect(host.commands.find(({ id }) => id === "custom-fast")?.name).toBe(
      "Mes commandes : Renamed",
    );
    expect(
      host.commands.filter(({ id }) => id.startsWith("custom-")),
    ).toHaveLength(2);
    host.setCommands([]);
    host.refresh();
    expect(host.commands.filter(({ id }) => id.startsWith("custom-"))).toEqual(
      [],
    );
    expect(host.workspace.on).toHaveBeenCalledOnce();
  });

  it("disables saved selection commands without a selection or an editable Markdown context", () => {
    const host = customSetup();
    host.setCommands([{ ...host.getCommands()[0]!, scopeKind: "selection" }]);
    const callback = host.commands.find(
      ({ id }) => id === "custom-fast",
    )!.editorCheckCallback!;
    host.editor.selections = [
      { anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 0 } },
    ];
    expect(callback(false, host.editor.asEditor(), host.view.asView())).toBe(
      false,
    );
    host.view.mode = "preview";
    expect(callback(false, host.editor.asEditor(), host.view.asView())).toBe(
      false,
    );
    expect(host.run).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "restores selection and forces selection scope in the context menu (submenus=%s)",
    (submenus) => {
      const host = customSetup();
      const menu = host.openMenu(new CommandMenu(submenus));
      const parent = menu.items[0]?.submenu ?? menu;
      const group = parent.items.find(
        ({ title }) => title === "Mes commandes",
      )!;
      const items = group.submenu?.items ?? parent.items;
      const item = items.find(({ title }) => title === "Correction rapide")!;
      const expected = structuredClone(host.editor.selections);
      host.editor.selections = [
        { anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 0 } },
      ];
      item.click();
      expect(host.editor.setSelections).toHaveBeenCalledExactlyOnceWith(
        expected,
        0,
      );
      expect(host.run).toHaveBeenCalledExactlyOnceWith(
        customCommandDefinition(host.getCommands()[0]!),
        host.editor.asEditor(),
        host.view.asView(),
        "selection",
        host.getCommands()[0],
        true,
      );
      items.find(({ title }) => title === "Gérer mes commandes…")!.click();
      expect(host.manage).toHaveBeenCalledOnce();
    },
  );

  it("refuses a deleted menu command and any preset whose source changed", () => {
    const host = customSetup();
    const menu = host.openMenu(new CommandMenu(true));
    const item = menu.items[0]!.submenu!.items.find(
      ({ title }) => title === "Mes commandes",
    )!.submenu!.items[0]!;
    host.setCommands([]);
    item.click();
    expect(host.run).not.toHaveBeenCalled();
    expect(CommandNotice.messages[CommandNotice.messages.length - 1]).toContain(
      "supprimée",
    );
    host.editor.source += "change";
    item.click();
    expect(host.run).not.toHaveBeenCalled();
    expect(CommandNotice.messages[CommandNotice.messages.length - 1]).toContain(
      "changé",
    );
  });

  it("refuses settings changed after the menu opened instead of running a different instruction", () => {
    const host = customSetup();
    const menu = host.openMenu(new CommandMenu(true));
    const item = menu.items[0]!.submenu!.items.find(
      ({ title }) => title === "Mes commandes",
    )!.submenu!.items[0]!;
    host.setCommands([
      { ...host.getCommands()[0]!, userInstruction: "Different instruction" },
    ]);
    item.click();
    expect(host.run).not.toHaveBeenCalled();
    expect(CommandNotice.messages[CommandNotice.messages.length - 1]).toContain(
      "commande a changé",
    );
  });
});

describe("editorial palette entry points", () => {
  it("registers exactly seven commands and one managed editor-menu event", () => {
    const host = setup();
    expect(host.commands.map(({ id, name }) => ({ id, name }))).toEqual(
      EDITORIAL_COMMAND_DEFINITIONS.map(({ id, name }) => ({ id, name })),
    );
    expect(host.commands).toHaveLength(7);
    expect(host.plugin.addCommand).toHaveBeenCalledTimes(7);
    expect(host.workspace.on).toHaveBeenCalledExactlyOnceWith(
      "editor-menu",
      expect.any(Function),
    );
    expect(host.plugin.registerEvent).toHaveBeenCalledExactlyOnceWith(
      host.event,
    );
  });

  it.each(EDITORIAL_COMMAND_DEFINITIONS)(
    "checks $id without running, then runs with exactly three arguments",
    (definition) => {
      const host = setup();
      const callback = host.commands.find(
        ({ id }) => id === definition.id,
      )?.editorCheckCallback;
      if (!callback) throw new Error(`Missing callback for ${definition.id}`);
      // Palette commands also work without a selection: scope is decided downstream.
      host.editor.selections = [
        { anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 0 } },
      ];
      expect(callback(true, host.editor.asEditor(), host.view.asView())).toBe(
        true,
      );
      expect(host.run).not.toHaveBeenCalled();
      expect(callback(false, host.editor.asEditor(), host.view.asView())).toBe(
        true,
      );
      expect(host.run).toHaveBeenCalledExactlyOnceWith(
        definition,
        host.editor.asEditor(),
        host.view.asView(),
      );
      expect(host.run.mock.calls[0]).toHaveLength(3);
      expect(host.editor.setSelections).not.toHaveBeenCalled();
      expect(CommandNotice.messages).toEqual([]);
    },
  );

  it.each(invalidContexts)(
    "disables every command for %s, both checking and executing",
    (reason) => {
      const host = setup();
      const { context, editor } = invalidContext(host, reason);
      for (const command of host.commands) {
        const callback = command.editorCheckCallback;
        if (!callback) throw new Error(`Missing callback for ${command.id}`);
        expect(callback(true, editor, context)).toBe(false);
        expect(callback(false, editor, context)).toBe(false);
      }
      expect(host.run).not.toHaveBeenCalled();
      expect(CommandNotice.messages).toEqual([]);
    },
  );
});

describe.each([
  { layout: "public label fallback", submenus: false },
  { layout: "runtime submenu", submenus: true },
])("editor menu: $layout", ({ submenus }) => {
  it("exposes all seven operations through the supported menu API", () => {
    const host = setup();
    const menu = host.openMenu(new CommandMenu(submenus));
    const root = menu.items[0];
    if (!root) throw new Error("Missing Marge label");
    expect(root.title).toBe("Marge");
    expect(root.handler).toBeUndefined();
    // Match Obsidian's public MenuItem plus its optional runtime extension.
    const runtimeItem = root.asItem() as MenuItem & {
      setSubmenu?: () => ReturnType<CommandMenu["asMenu"]>;
    };
    expect(typeof runtimeItem.setSubmenu).toBe(
      submenus ? "function" : "undefined",
    );
    expect(root.isLabel).toBe(!submenus);
    expect(menu.items).toHaveLength(submenus ? 1 : 8);
    const items = operationItems(menu);
    expect(items).toHaveLength(7);
    expect(items.map(({ title }) => title)).toEqual(
      EDITORIAL_COMMAND_DEFINITIONS.map(({ name }) => name),
    );
    expect(items.every(({ handler }) => typeof handler === "function")).toBe(
      true,
    );
    expect(host.run).not.toHaveBeenCalled();
  });

  it.each(invalidContexts)("does not add any item for %s", (reason) => {
    const host = setup();
    const { context, editor } = invalidContext(host, reason);
    const menu = host.openMenu(new CommandMenu(submenus), context, editor);
    expect(menu.items).toEqual([]);
    expect(host.run).not.toHaveBeenCalled();
  });

  it("does not add items for a collapsed selection", () => {
    const host = setup();
    host.editor.selections = [
      { anchor: { line: 0, ch: 4 }, head: { line: 0, ch: 4 } },
    ];
    expect(host.openMenu(new CommandMenu(submenus)).items).toEqual([]);
    expect(host.run).not.toHaveBeenCalled();
  });

  it.each(EDITORIAL_COMMAND_DEFINITIONS)(
    "restores independent multi/reversed cursors and primary selection for $id",
    (definition) => {
      const host = setup();
      host.editor.selections = multiSelections();
      host.editor.mainSelection = 1;
      const originals = host.editor.selections;
      const expected = structuredClone(originals);
      const menu = host.openMenu(new CommandMenu(submenus));
      const item = operationItems(menu).find(
        ({ title }) => title === definition.name,
      );
      if (!item) throw new Error(`Missing operation ${definition.id}`);

      // Simulate a host mutating/reusing cursor objects when the menu collapses
      // the selection. A shallow copy of the array or ranges is not sufficient.
      for (const range of originals) {
        range.anchor.line = 0;
        range.anchor.ch = 0;
        range.head.line = 0;
        range.head.ch = 0;
      }
      expect(host.editor.getSelection()).toBe("");
      item.click();
      expect(host.editor.setSelections).toHaveBeenCalledExactlyOnceWith(
        expected,
        1,
      );
      expect(host.editor.selections).toEqual(expected);
      expect(host.editor.mainSelection).toBe(1);
      expect(host.editor.getSelection()).not.toBe("");
      const restored = host.editor.setSelections.mock.calls[0]?.[0];
      if (!restored) throw new Error("Selections were not restored");
      for (const [index, range] of restored.entries()) {
        expect(range).not.toBe(originals[index]);
        expect(range.anchor).not.toBe(originals[index]?.anchor);
        expect(range.head).not.toBe(originals[index]?.head);
        expect(range.anchor).not.toBe(range.head);
      }
      expect(host.run).toHaveBeenCalledExactlyOnceWith(
        definition,
        host.editor.asEditor(),
        host.view.asView(),
        "selection",
        undefined,
        true,
      );
      expect(host.run.mock.calls[0]).toHaveLength(6);
      expect(
        host.editor.setSelections.mock.invocationCallOrder[0],
      ).toBeLessThan(host.run.mock.invocationCallOrder[0] ?? 0);
      expect(CommandNotice.messages).toEqual([]);
    },
  );

  it("passes an undefined primary index if the primary cursor is not in listSelections", () => {
    const host = setup();
    host.editor.cursorOverride = {
      anchor: { line: 1, ch: 1 },
      head: { line: 1, ch: 5 },
    };
    const expected = structuredClone(host.editor.selections);
    const item = operationItems(host.openMenu(new CommandMenu(submenus)))[0];
    if (!item) throw new Error("Missing operation");
    item.click();
    expect(host.editor.setSelections).toHaveBeenCalledExactlyOnceWith(
      expected,
      undefined,
    );
    expect(host.run).toHaveBeenCalledTimes(1);
  });

  it("does not run if restoring the selection still yields an empty selection", () => {
    const host = setup();
    const item = operationItems(host.openMenu(new CommandMenu(submenus)))[0];
    if (!item) throw new Error("Missing operation");
    host.editor.getSelection.mockReturnValue("");
    item.click();
    expect(host.editor.setSelections).toHaveBeenCalledTimes(1);
    expect(host.run).not.toHaveBeenCalled();
    expect(CommandNotice.messages).toEqual([]);
  });

  it.each([
    "source changed",
    "file renamed in place",
    "file replaced at same path",
    "file removed",
    "file extension changed",
    "another tab active",
    "no active MarkdownView",
    "editor changed",
    "preview mode",
  ] as const)(
    "rejects every stale operation with a Notice when %s",
    (reason) => {
      const host = setup();
      const items = operationItems(host.openMenu(new CommandMenu(submenus)));
      switch (reason) {
        case "source changed":
          host.editor.source += "\nModification externe";
          break;
        case "file renamed in place":
          if (!host.view.file) throw new Error("Missing file");
          host.view.file.path = "renamed.md";
          break;
        case "file replaced at same path":
          host.view.file = markdownFile();
          break;
        case "file removed":
          host.view.file = null;
          break;
        case "file extension changed":
          if (!host.view.file) throw new Error("Missing file");
          host.view.file.extension = "txt";
          break;
        case "another tab active":
          host.setActiveView(
            new CommandMarkdownView(host.editor.asEditor()).asView(),
          );
          break;
        case "no active MarkdownView":
          host.setActiveView(null);
          break;
        case "editor changed":
          host.view.editor = new CommandEditor().asEditor();
          break;
        case "preview mode":
          host.view.mode = "preview";
          break;
      }
      for (const item of items) item.click();
      expect(host.run).not.toHaveBeenCalled();
      expect(host.editor.setSelections).not.toHaveBeenCalled();
      expect(CommandNotice.messages).toHaveLength(7);
      for (const message of CommandNotice.messages) {
        expect(message).toMatch(/Marge.*changé/);
        expect(message).toContain("Rouvrez le menu");
      }
    },
  );
});
