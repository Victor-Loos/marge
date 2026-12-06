import { diffText, dependentChangeGroups } from "../diff";
import type { ProposedChangeBlock, StructuredProposal } from "../types";

export interface ReviewRange {
  readonly id: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly selected: boolean;
  readonly originalText?: string;
}

export interface ReviewLine {
  readonly startOffset: number;
  readonly endOffset: number;
}

export function touchesReviewLine(
  range: ReviewRange,
  line: ReviewLine,
  length: number,
) {
  return range.startOffset === range.endOffset
    ? range.startOffset >= line.startOffset &&
        (range.startOffset < line.endOffset ||
          (range.startOffset === line.endOffset && line.endOffset === length))
    : range.startOffset < line.endOffset && range.endOffset > line.startOffset;
}

/** Rebase a line deletion onto original coordinates, preserving adjacent edits. */
export function deleteReviewLine(
  original: string,
  units: readonly ProposedChangeBlock[],
  selected: ReadonlySet<string>,
  replacements: ReadonlyMap<string, string>,
  line: ReviewLine,
  idPrefix: string,
) {
  const draft = renderReviewDraft(original, units, selected, replacements);
  const indices = draft.ranges.flatMap((range, index) =>
    touchesReviewLine(range, line, draft.text.length) ? [index] : [],
  );
  const firstIndex = indices[0];
  const lastIndex = indices[indices.length - 1];
  if (firstIndex === undefined || lastIndex === undefined)
    throw new Error("La ligne ne contient aucune modification.");
  const first = draft.ranges[firstIndex]!;
  const last = draft.ranges[lastIndex]!;
  const startOffset =
    units[firstIndex]!.sourceRange.startOffset -
    Math.max(0, first.startOffset - line.startOffset);
  const endOffset =
    units[lastIndex]!.sourceRange.endOffset +
    Math.max(0, line.endOffset - last.endOffset);
  const text =
    draft.text.slice(
      Math.min(line.startOffset, first.startOffset),
      line.startOffset,
    ) +
    draft.text.slice(line.endOffset, Math.max(line.endOffset, last.endOffset));
  const added = diffText(
    original.slice(startOffset, endOffset),
    text,
    false,
  ).map((change, index) => ({
    ...change,
    id: `${idPrefix}:${index}`,
    sourceRange: {
      startOffset: startOffset + change.sourceRange.startOffset,
      endOffset: startOffset + change.sourceRange.endOffset,
    },
  }));
  return {
    text:
      draft.text.slice(0, line.startOffset) + draft.text.slice(line.endOffset),
    units: [
      ...units.slice(0, firstIndex),
      ...added,
      ...units.slice(lastIndex + 1),
    ],
    removedIds: units.slice(firstIndex, lastIndex + 1).map(({ id }) => id),
    added,
  };
}

export function createReviewUnits(
  proposal: StructuredProposal,
): ProposedChangeBlock[] {
  if (!proposal.changes.length) return [];
  const raw = diffText(proposal.originalText, proposal.proposedText, false);
  if (raw.length > 2_000) return [...proposal.changes];
  return raw.map((change, index) => {
    const original = proposal.changes.find(
      (entry) =>
        entry.sourceRange.startOffset === change.sourceRange.startOffset &&
        entry.sourceRange.endOffset === change.sourceRange.endOffset &&
        entry.proposedText === change.proposedText,
    );
    return {
      ...change,
      id: original?.id ?? `${proposal.id}:review:${index + 1}`,
    };
  });
}

export function reviewDependencies(
  proposal: StructuredProposal,
  units: readonly ProposedChangeBlock[],
) {
  return dependentChangeGroups(
    proposal.originalText,
    proposal.proposedText,
    units,
  );
}

export function renderReviewDraft(
  original: string,
  units: readonly ProposedChangeBlock[],
  selected: ReadonlySet<string>,
  replacements: ReadonlyMap<string, string>,
) {
  const parts: string[] = [];
  const ranges: ReviewRange[] = [];
  let cursor = 0;
  let offset = 0;
  for (const unit of units) {
    const prefix = original.slice(cursor, unit.sourceRange.startOffset);
    parts.push(prefix);
    offset += prefix.length;
    const text = selected.has(unit.id)
      ? (replacements.get(unit.id) ?? unit.proposedText)
      : unit.originalText;
    ranges.push({
      id: unit.id,
      startOffset: offset,
      endOffset: offset + text.length,
      selected: selected.has(unit.id),
      originalText: unit.originalText,
    });
    parts.push(text);
    offset += text.length;
    cursor = unit.sourceRange.endOffset;
  }
  parts.push(original.slice(cursor));
  return { text: parts.join(""), ranges };
}
