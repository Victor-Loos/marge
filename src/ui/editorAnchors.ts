import { editorInfoField, type Editor, type Plugin } from "obsidian";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";

export interface EditorAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export type GetEditorAnchor = (
  editor: Editor,
  offset: number,
) => EditorAnchor | null;

/** Locate the host editor through the supported extension API, without private
 * editor.cm properties or changes to the document/selection. */
export function registerEditorAnchors(plugin: Plugin): GetEditorAnchor {
  const editors = new WeakMap<Editor, EditorView>();
  plugin.registerEditorExtension(
    ViewPlugin.define(
      (view) =>
        new (class {
          private editor?: Editor;
          constructor() {
            this.refresh();
          }
          private refresh() {
            const editor = view.state.field(editorInfoField, false)?.editor;
            if (editor === this.editor) return;
            this.destroy();
            this.editor = editor;
            if (editor) editors.set(editor, view);
          }
          update(_update: ViewUpdate) {
            this.refresh();
          }
          destroy() {
            if (this.editor && editors.get(this.editor) === view)
              editors.delete(this.editor);
            this.editor = undefined;
          }
        })(),
    ),
  );
  return (editor, offset) => {
    const view = editors.get(editor);
    if (!view) return null;
    try {
      return view.coordsAtPos(
        Math.max(0, Math.min(offset, view.state.doc.length)),
      );
    } catch {
      return null;
    }
  };
}
