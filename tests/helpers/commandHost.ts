import type {
  Command,
  Editor,
  EditorPosition,
  EditorSelection,
  EditorSelectionOrCaret,
  EventRef,
  MarkdownFileInfo,
  MarkdownView,
  Menu,
  MenuItem,
  Plugin,
  TFile,
} from "obsidian";
import { vi } from "vitest";

// Only the APIs consumed by command registration are implemented. Keep the
// structural adapters at the host boundary, rather than weakening test types.
export class CommandEditor
  implements
    Pick<
      Editor,
      | "getValue"
      | "listSelections"
      | "getCursor"
      | "getSelection"
      | "setSelections"
    >
{
  source = "Premier paragraphe.\nSecond paragraphe.\nTroisième paragraphe.";
  selections: EditorSelection[] = [
    { anchor: { line: 0, ch: 0 }, head: { line: 0, ch: 7 } },
  ];
  mainSelection = 0;
  cursorOverride: EditorSelection | undefined;

  getValue = vi.fn(() => this.source);
  listSelections = vi.fn(() => this.selections);
  getCursor = vi.fn((which?: "from" | "to" | "head" | "anchor") => {
    const range = this.cursorOverride ?? this.selections[this.mainSelection];
    if (!range) throw new Error("Missing primary selection");
    return which === "anchor" || which === "from" ? range.anchor : range.head;
  });
  getSelection = vi.fn(() => {
    const range = this.selections[this.mainSelection];
    if (!range) return "";
    const offset = (position: EditorPosition) =>
      this.source
        .split("\n")
        .slice(0, position.line)
        .reduce((total, line) => total + line.length + 1, 0) + position.ch;
    const anchor = offset(range.anchor);
    const head = offset(range.head);
    return this.source.slice(Math.min(anchor, head), Math.max(anchor, head));
  });
  setSelections = vi.fn((ranges: EditorSelectionOrCaret[], main?: number) => {
    this.selections = ranges.map(({ anchor, head }) => ({
      anchor: { ...anchor },
      head: { ...(head ?? anchor) },
    }));
    this.mainSelection = main ?? 0;
  });

  asEditor() {
    return this as unknown as Editor;
  }
}

export function markdownFile(path = "note.md") {
  const file = { path, extension: path.split(".").pop() ?? "" } satisfies Pick<
    TFile,
    "path" | "extension"
  >;
  return file as TFile;
}

export class CommandMarkdownView
  implements Pick<MarkdownView, "file" | "editor" | "getMode">
{
  file: TFile | null = markdownFile();
  mode: ReturnType<MarkdownView["getMode"]> = "source";

  constructor(public editor: Editor) {}

  getMode() {
    return this.mode;
  }

  asView() {
    return this as unknown as MarkdownView;
  }
}

export class CommandNotice {
  static messages: string[] = [];

  constructor(message: string) {
    CommandNotice.messages.push(message);
  }
}

export class CommandMenuItem {
  title = "";
  isLabel = false;
  submenu: CommandMenu | undefined;
  handler: (() => unknown) | undefined;

  setTitle(title: string) {
    this.title = title;
    return this.asItem();
  }

  setIsLabel(isLabel: boolean) {
    this.isLabel = isLabel;
    return this.asItem();
  }

  onClick(handler: () => unknown) {
    this.handler = handler;
    return this.asItem();
  }

  click() {
    if (!this.handler) throw new Error(`No click handler for ${this.title}`);
    return this.handler();
  }

  asItem() {
    return this as unknown as MenuItem;
  }
}

export class CommandMenu {
  items: CommandMenuItem[] = [];

  constructor(private readonly supportsSubmenu = false) {}

  addItem(callback: (item: MenuItem) => unknown) {
    const item = new CommandMenuItem();
    if (this.supportsSubmenu) {
      Object.assign(item, {
        setSubmenu: () => {
          item.submenu = new CommandMenu(true);
          return item.submenu.asMenu();
        },
      });
    }
    this.items.push(item);
    callback(item.asItem());
    return this.asMenu();
  }

  asMenu() {
    return this as unknown as Menu;
  }
}

type EditorMenuHandler = (
  menu: Menu,
  editor: Editor,
  context: MarkdownView | MarkdownFileInfo,
) => unknown;

export function createCommandHost() {
  const editor = new CommandEditor();
  const view = new CommandMarkdownView(editor.asEditor());
  const commands: Command[] = [];
  const event = {} as EventRef;
  let menuHandler: EditorMenuHandler | undefined;
  let activeView: MarkdownView | null = view.asView();
  const workspace = {
    on: vi.fn((name: "editor-menu", handler: EditorMenuHandler) => {
      menuHandler = handler;
      return event;
    }),
    getActiveViewOfType: vi.fn(() => activeView),
  };
  const plugin = {
    app: { workspace },
    addCommand: vi.fn((command: Command) => {
      commands.push(command);
      return command;
    }),
    registerEvent: vi.fn((_event: EventRef) => {}),
    removeCommand: vi.fn((id: string) => {
      const index = commands.findIndex((command) => command.id === id);
      if (index >= 0) commands.splice(index, 1);
    }),
  };

  return {
    editor,
    view,
    commands,
    event,
    workspace,
    plugin,
    asPlugin: () => plugin as unknown as Plugin,
    setActiveView: (next: MarkdownView | null) => {
      activeView = next;
    },
    openMenu: (
      menu = new CommandMenu(),
      context: MarkdownView | MarkdownFileInfo = view.asView(),
      targetEditor = editor.asEditor(),
    ) => {
      if (!menuHandler) throw new Error("editor-menu was not registered");
      menuHandler(menu.asMenu(), targetEditor, context);
      return menu;
    },
  };
}
