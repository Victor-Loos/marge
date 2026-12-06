import type { Editor, MarkdownView, Plugin } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { InlineGeneration } from "../src/ui/InlineGeneration";
import { registerEditorAnchors } from "../src/ui/editorAnchors";
import type { GetEditorAnchor } from "../src/ui/editorAnchors";
import { editorInfoField } from "obsidian";

vi.mock("obsidian", async () => {
  const { StateField } = await import("@codemirror/state");
  return {
    setIcon: (element: HTMLElement, name: string) =>
      element.setAttribute("data-icon", name),
    editorInfoField: StateField.define({
      create: () => ({}),
      update: (value: unknown) => value,
    }),
  };
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function pending<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { resolve, reject, promise };
}
function setup(
  anchor: GetEditorAnchor = () => ({
    left: 100,
    right: 110,
    top: 90,
    bottom: 110,
  }),
) {
  const container = document.createElement("div");
  const content = document.createElement("div");
  const input = document.createElement("textarea");
  content.append(input);
  container.append(content);
  document.body.append(container);
  vi.spyOn(content, "getBoundingClientRect").mockReturnValue({
    left: 20,
    top: 30,
    right: 620,
    bottom: 430,
    width: 600,
    height: 400,
    x: 20,
    y: 30,
    toJSON: () => ({}),
  });
  let source = "Le texte original.";
  const editor = { getValue: () => source } as Editor;
  const view = {
    editor,
    contentEl: content,
    containerEl: container,
    file: { path: "Note.md" },
  } as unknown as MarkdownView;
  const response = pending<string>();
  let signal!: AbortSignal;
  const generate = vi.fn((abort: AbortSignal) => {
    signal = abort;
    return response.promise;
  });
  const job = new InlineGeneration(
    editor,
    view,
    "Corriger",
    7,
    generate,
    anchor,
  );
  return {
    job,
    view,
    editor,
    input,
    container,
    content,
    response,
    generate,
    signal: () => signal,
    changeSource: () => {
      source += " Autre texte.";
    },
  };
}
function button() {
  return document.querySelector<HTMLButtonElement>(".marge-inline-generation")!;
}

describe("discreet automatic generation", () => {
  it("anchors the icon beside the selected text without a modal or focus change", async () => {
    const anchor = vi.fn(() => ({
      left: 100,
      right: 110,
      top: 90,
      bottom: 110,
    }));
    const host = setup(anchor);
    host.input.focus();
    const done = host.job.openAndWait();
    expect(document.activeElement).toBe(host.input);
    expect(document.querySelector(".modal")).toBeNull();
    expect(button().style.left).toBe("116px");
    expect(button().style.top).toBe("87px");
    expect(button().getAttribute("aria-label")).toBe(
      "Annuler la génération : Corriger",
    );
    expect(anchor).toHaveBeenCalledWith(host.editor, 7);
    host.response.resolve("Le texte corrigé.");
    expect(await done).toEqual({ kind: "success", value: "Le texte corrigé." });
    expect(button()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(["click", "escape"])(
    "cancels via %s immediately even if the transport ignores abort",
    async (method) => {
      const host = setup();
      host.input.focus();
      const done = host.job.openAndWait();
      await Promise.resolve();
      if (method === "click") button().click();
      else
        host.input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
          }),
        );
      expect(await done).toEqual({ kind: "cancelled" });
      expect(host.signal().aborted).toBe(true);
      host.response.resolve("Late response");
      await Promise.resolve();
      expect(button()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it("ignores Escape in another pane or dialog", async () => {
    const host = setup();
    const done = host.job.openAndWait();
    await Promise.resolve();
    const other = document.createElement("textarea");
    document.body.append(other);
    other.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(host.signal().aborted).toBe(false);
    host.job.close();
    await done;
  });
  it.each(["text", "note", "editor", "detached"])(
    "cancels when the target changes: %s",
    async (change) => {
      const host = setup();
      const done = host.job.openAndWait();
      await Promise.resolve();
      if (change === "text") host.changeSource();
      if (change === "note") host.view.file = null;
      if (change === "editor") host.view.editor = {} as Editor;
      if (change === "detached") host.container.remove();
      await vi.advanceTimersByTimeAsync(200);
      expect(await done).toEqual({ kind: "cancelled" });
      expect(host.signal().aborted).toBe(true);
      expect(button()).toBeNull();
    },
  );
  it.each(["text", "note", "detached"])(
    "discards a response arriving before the next target check: %s",
    async (change) => {
      const host = setup();
      const done = host.job.openAndWait();
      await Promise.resolve();
      if (change === "text") host.changeSource();
      if (change === "note") host.view.file = null;
      if (change === "detached") host.container.remove();
      host.response.resolve("Late correction");
      expect(await done).toEqual({ kind: "cancelled" });
      expect(host.signal().aborted).toBe(true);
      expect(button()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it("cleans up on failure and handles a late rejection after cancellation", async () => {
    const host = setup();
    const done = host.job.openAndWait();
    const error = new Error("Server unavailable");
    host.response.reject(error);
    expect(await done).toEqual({ kind: "error", error });
    expect(button()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    const late = setup();
    const cancelled = late.job.openAndWait();
    await Promise.resolve();
    late.job.close();
    late.response.reject(error);
    expect(await cancelled).toEqual({ kind: "cancelled" });
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("keeps a cancellable icon in the editor corner for an offscreen target", async () => {
    const host = setup(() => null);
    const done = host.job.openAndWait();
    expect(button().style.left).toBe("588px");
    expect(button().style.top).toBe("34px");
    expect(button().hidden).toBe(false);
    host.job.close();
    await done;
  });
  it("repositions on scrolling and removes document listeners after completion", async () => {
    const anchor = vi.fn(() => ({
      left: 100,
      right: 110,
      top: 90,
      bottom: 110,
    }));
    const host = setup(anchor);
    const remove = vi.spyOn(document, "removeEventListener");
    const done = host.job.openAndWait();
    anchor.mockReturnValue({ left: 100, right: 110, top: 170, bottom: 190 });
    host.content.dispatchEvent(new Event("scroll", { bubbles: true }));
    expect(button().style.top).toBe("167px");
    host.job.close();
    await done;
    expect(remove).toHaveBeenCalledWith("scroll", expect.any(Function), true);
    expect(remove).toHaveBeenCalledWith("keydown", expect.any(Function), true);
  });
});

describe("host editor anchors", () => {
  it("tracks a real CodeMirror editor through the extension and releases it on destruction", () => {
    let extension!: Parameters<Plugin["registerEditorExtension"]>[0];
    const plugin = {
      registerEditorExtension: (value: typeof extension) => {
        extension = value;
      },
    } as Plugin;
    const anchor = registerEditorAnchors(plugin);
    const editor = {} as Editor;
    const parent = document.createElement("div");
    document.body.append(parent);
    const info = editorInfoField as StateField<{ editor: Editor }>;
    const view = new EditorView({
      state: EditorState.create({
        doc: "Texte",
        extensions: [info.init(() => ({ editor })), extension],
      }),
      parent,
    });
    const coords = vi
      .spyOn(view, "coordsAtPos")
      .mockReturnValue({ left: 10, right: 20, top: 30, bottom: 40 });
    expect(anchor(editor, 99)).toEqual({
      left: 10,
      right: 20,
      top: 30,
      bottom: 40,
    });
    expect(coords).toHaveBeenCalledWith(5);
    view.destroy();
    expect(anchor(editor, 0)).toBeNull();
  });
});
