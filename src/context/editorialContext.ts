import type { Editor, MarkdownView } from "obsidian";
import { findMarkdownSection } from "../markdown/sections";
import {
  findProtectedMarkdownRanges,
  type ProtectedMarkdownRange
} from "../markdown/protection";
import type {
  EditorialScope,
  EditorialScopeKind,
  TextRange
} from "../types";

export interface EditorialTarget {
  noteId: string;
  wholeNoteText: string;
  originalText: string;
  scope: EditorialScope;
  protectedMarkdownRanges: readonly ProtectedMarkdownRange[];
}

function normalizeRange(startOffset: number, endOffset: number, textLength: number): TextRange {
  const safeStartOffset = Math.max(0, Math.min(startOffset, textLength));
  const safeEndOffset = Math.max(0, Math.min(endOffset, textLength));
  return {
    startOffset: Math.min(safeStartOffset, safeEndOffset),
    endOffset: Math.max(safeStartOffset, safeEndOffset)
  };
}

/**
 * Resolves an editor scope against the current in-memory value. All offsets are
 * half-open UTF-16 offsets, as used by Obsidian's Editor API.
 */
export function resolveEditorialTarget(
  editor: Editor,
  view: MarkdownView,
  scopeKind: EditorialScopeKind
): EditorialTarget {
  const file = view.file;
  if (file === null) {
    throw new Error("Impossible de résoudre la cible éditoriale sans note courante.");
  }

  const wholeNoteText = editor.getValue();
  const protectedMarkdownRangesForNote =
    findProtectedMarkdownRanges(wholeNoteText);
  let absoluteRange: TextRange;
  let scope: EditorialScope;

  if (scopeKind === "selection") {
    const startOffset = editor.posToOffset(editor.getCursor("from"));
    const endOffset = editor.posToOffset(editor.getCursor("to"));
    absoluteRange = normalizeRange(startOffset, endOffset, wholeNoteText.length);
    if (absoluteRange.startOffset === absoluteRange.endOffset) {
      throw new Error("La commande exige une sélection non vide.");
    }
    scope = { kind: "selection", range: { ...absoluteRange } };
  } else if (scopeKind === "section") {
    const cursorOffset = editor.posToOffset(editor.getCursor());
    const section = findMarkdownSection(
      wholeNoteText,
      cursorOffset,
      protectedMarkdownRangesForNote
    );
    absoluteRange = normalizeRange(
      section.range.startOffset,
      section.range.endOffset,
      wholeNoteText.length
    );
    scope = {
      kind: "section",
      range: { ...absoluteRange },
      ...(section.headingPath === undefined
        ? {}
        : { headingPath: [...section.headingPath] })
    };
  } else {
    absoluteRange = { startOffset: 0, endOffset: wholeNoteText.length };
    scope = { kind: "note" };
  }

  const protectedMarkdownRanges: ProtectedMarkdownRange[] = [];
  for (const range of protectedMarkdownRangesForNote) {
    const intersectionStart = Math.max(
      range.startOffset,
      absoluteRange.startOffset
    );
    const intersectionEnd = Math.min(
      range.endOffset,
      absoluteRange.endOffset
    );
    if (intersectionStart < intersectionEnd) {
      protectedMarkdownRanges.push({
        kind: range.kind,
        startOffset: intersectionStart - absoluteRange.startOffset,
        endOffset: intersectionEnd - absoluteRange.startOffset
      });
    }
  }

  return {
    noteId: file.path,
    wholeNoteText,
    originalText: wholeNoteText.slice(
      absoluteRange.startOffset,
      absoluteRange.endOffset
    ),
    scope,
    protectedMarkdownRanges
  };
}
