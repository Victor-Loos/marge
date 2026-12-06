import { diffText } from "../diff";
import {
  findProtectedMarkdownRanges,
  type ProtectedMarkdownRange,
} from "./protection";

/** Check actual edits, independently of gross replacements supplied by a model. */
export function assertProtectedMarkdownUnchanged(
  originalText: string,
  proposedText: string,
  protectedRanges: readonly ProtectedMarkdownRange[],
  allowNewRegions = false,
) {
  if (originalText === proposedText) return;
  const detectedSourceRanges = findProtectedMarkdownRanges(originalText);
  // Projected ranges carry full-note context. Re-parsing a clipped selection
  // could mistake a closing fence for an opening one, so never replace them.
  const sourceRanges =
    protectedRanges.length > 0 ? protectedRanges : detectedSourceRanges;
  const fullyDetected = (range: ProtectedMarkdownRange) =>
    detectedSourceRanges.some(
      (candidate) =>
        candidate.kind === range.kind &&
        candidate.startOffset === range.startOffset &&
        candidate.endOffset === range.endOffset,
    );
  const clippedContext = sourceRanges.some((range) => !fullyDetected(range));
  const changes = diffText(originalText, proposedText, false);

  for (const range of sourceRanges) {
    const modified = changes.some(({ sourceRange: edit }) =>
      edit.startOffset === edit.endOffset
        ? edit.startOffset > range.startOffset &&
          edit.startOffset < range.endOffset
        : edit.startOffset < range.endOffset &&
          range.startOffset < edit.endOffset,
    );
    if (modified) {
      throw new Error(
        `Une zone Markdown protégée (${range.kind}) a été modifiée. Activez l’autorisation explicite dans la demande uniquement si cette modification est voulue.`,
      );
    }
    if (!fullyDetected(range)) {
      const value = originalText.slice(range.startOffset, range.endOffset);
      if (
        (range.startOffset === 0 && !proposedText.startsWith(value)) ||
        (range.endOffset === originalText.length &&
          !proposedText.endsWith(value))
      ) {
        throw new Error(
          "Une zone Markdown protégée tronquée par la sélection a été modifiée.",
        );
      }
    }
  }

  if (!clippedContext) {
    const proposedRanges = findProtectedMarkdownRanges(proposedText);
    if (
      !allowNewRegions &&
      proposedRanges.length !== detectedSourceRanges.length
    ) {
      throw new Error(
        "La proposition ajoute ou supprime une structure Markdown protégée sans autorisation explicite.",
      );
    }
    // The raw text can remain intact while newly inserted delimiters hide it
    // in another structure. Preserve its Markdown identity and occurrence order.
    let cursor = 0;
    for (const range of sourceRanges) {
      const value = originalText.slice(range.startOffset, range.endOffset);
      const match = proposedRanges.find(
        (candidate) =>
          candidate.startOffset >= cursor &&
          candidate.kind === range.kind &&
          proposedText.slice(candidate.startOffset, candidate.endOffset) ===
            value,
      );
      if (match === undefined)
        throw new Error(
          `Une structure Markdown protégée (${range.kind}) n’est plus intacte.`,
        );
      cursor = match.endOffset;
    }
  }
}
