import type { ChangeKind, ProposedChangeBlock } from "../types";

interface Token {
  readonly text: string;
}

type EditOperation =
  | { readonly kind: "equal"; readonly text: string }
  | { readonly kind: "delete"; readonly text: string }
  | { readonly kind: "insert"; readonly text: string };

const TOKEN_PATTERN =
  /\r\n|[\r\n]|[^\S\r\n]+|[\p{L}\p{N}\p{M}_]+|[^\p{L}\p{N}\p{M}\s_]/gu;

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const pattern = new RegExp(TOKEN_PATTERN.source, TOKEN_PATTERN.flags);
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    tokens.push({ text: match[0]! });
  }

  return tokens;
}

function diagonalValue(
  diagonals: ReadonlyMap<number, number>,
  diagonal: number,
): number {
  return diagonals.get(diagonal) ?? Number.NEGATIVE_INFINITY;
}

function backtrack(
  original: readonly Token[],
  proposed: readonly Token[],
  trace: readonly ReadonlyMap<number, number>[],
  distance: number,
): EditOperation[] {
  let originalIndex = original.length;
  let proposedIndex = proposed.length;
  const reversed: EditOperation[] = [];

  for (let depth = distance; depth > 0; depth -= 1) {
    const diagonals = trace[depth]!;
    const diagonal = originalIndex - proposedIndex;
    const previousDiagonal =
      diagonal === -depth ||
      (diagonal !== depth &&
        diagonalValue(diagonals, diagonal - 1) <
          diagonalValue(diagonals, diagonal + 1))
        ? diagonal + 1
        : diagonal - 1;
    const previousOriginalIndex = diagonalValue(diagonals, previousDiagonal);
    const previousProposedIndex = previousOriginalIndex - previousDiagonal;

    while (
      originalIndex > previousOriginalIndex &&
      proposedIndex > previousProposedIndex
    ) {
      reversed.push({
        kind: "equal",
        text: original[originalIndex - 1]!.text,
      });
      originalIndex -= 1;
      proposedIndex -= 1;
    }

    if (originalIndex === previousOriginalIndex) {
      reversed.push({
        kind: "insert",
        text: proposed[previousProposedIndex]!.text,
      });
      proposedIndex -= 1;
    } else {
      reversed.push({
        kind: "delete",
        text: original[previousOriginalIndex]!.text,
      });
      originalIndex -= 1;
    }
  }

  while (originalIndex > 0 && proposedIndex > 0) {
    reversed.push({
      kind: "equal",
      text: original[originalIndex - 1]!.text,
    });
    originalIndex -= 1;
    proposedIndex -= 1;
  }

  while (originalIndex > 0) {
    reversed.push({ kind: "delete", text: original[originalIndex - 1]!.text });
    originalIndex -= 1;
  }

  while (proposedIndex > 0) {
    reversed.push({ kind: "insert", text: proposed[proposedIndex - 1]!.text });
    proposedIndex -= 1;
  }

  reversed.reverse();
  return reversed;
}

function boundedFallback(
  original: readonly Token[],
  proposed: readonly Token[],
) {
  let start = 0;
  while (
    start < original.length &&
    start < proposed.length &&
    original[start]!.text === proposed[start]!.text
  )
    start += 1;
  let sourceEnd = original.length;
  let proposedEnd = proposed.length;
  while (
    sourceEnd > start &&
    proposedEnd > start &&
    original[sourceEnd - 1]!.text === proposed[proposedEnd - 1]!.text
  ) {
    sourceEnd -= 1;
    proposedEnd -= 1;
  }
  const operations: EditOperation[] = [];
  if (start > 0)
    operations.push({
      kind: "equal",
      text: original
        .slice(0, start)
        .map(({ text }) => text)
        .join(""),
    });
  if (sourceEnd > start)
    operations.push({
      kind: "delete",
      text: original
        .slice(start, sourceEnd)
        .map(({ text }) => text)
        .join(""),
    });
  if (proposedEnd > start)
    operations.push({
      kind: "insert",
      text: proposed
        .slice(start, proposedEnd)
        .map(({ text }) => text)
        .join(""),
    });
  if (sourceEnd < original.length)
    operations.push({
      kind: "equal",
      text: original
        .slice(sourceEnd)
        .map(({ text }) => text)
        .join(""),
    });
  return operations;
}

function shortestEditScript(
  original: readonly Token[],
  proposed: readonly Token[],
): EditOperation[] {
  if (original.length === 0) {
    return proposed.map(({ text }) => ({ kind: "insert", text }));
  }
  if (proposed.length === 0) {
    return original.map(({ text }) => ({ kind: "delete", text }));
  }

  const maximumDistance = original.length + proposed.length;
  if (maximumDistance > 20_000) {
    return boundedFallback(original, proposed);
  }
  const diagonals = new Map<number, number>([[1, 0]]);
  const trace: ReadonlyMap<number, number>[] = [];
  let traceCells = 0;

  for (let distance = 0; distance <= maximumDistance; distance += 1) {
    traceCells += diagonals.size;
    if (traceCells > 100_000) {
      // Whole-note rewrites must not allocate an unbounded quadratic trace on
      // the editor thread. A coarser reviewed block is safer than a UI freeze.
      return boundedFallback(original, proposed);
    }
    trace.push(new Map(diagonals));

    for (let diagonal = -distance; diagonal <= distance; diagonal += 2) {
      const moveDown =
        diagonal === -distance ||
        (diagonal !== distance &&
          diagonalValue(diagonals, diagonal - 1) <
            diagonalValue(diagonals, diagonal + 1));
      let originalIndex = moveDown
        ? diagonalValue(diagonals, diagonal + 1)
        : diagonalValue(diagonals, diagonal - 1) + 1;
      let proposedIndex = originalIndex - diagonal;

      while (
        originalIndex < original.length &&
        proposedIndex < proposed.length &&
        original[originalIndex]!.text === proposed[proposedIndex]!.text
      ) {
        originalIndex += 1;
        proposedIndex += 1;
      }

      diagonals.set(diagonal, originalIndex);

      if (
        originalIndex >= original.length &&
        proposedIndex >= proposed.length
      ) {
        return backtrack(original, proposed, trace, distance);
      }
    }
  }

  throw new Error("Unable to compute text diff");
}

function mergeHorizontalWhitespace(
  operations: readonly EditOperation[],
): EditOperation[] {
  const merged: EditOperation[] = [];

  for (let index = 0; index < operations.length; index += 1) {
    const operation = operations[index]!;
    const previous = operations[index - 1];
    const next = operations[index + 1];
    const bridgesEdits =
      operation.kind === "equal" &&
      /^[^\S\r\n]+$/u.test(operation.text) &&
      previous !== undefined &&
      previous.kind !== "equal" &&
      next !== undefined &&
      next.kind !== "equal";

    if (bridgesEdits) {
      merged.push({ kind: "delete", text: operation.text });
      merged.push({ kind: "insert", text: operation.text });
    } else {
      merged.push(operation);
    }
  }

  return merged;
}

function changeKind(originalText: string, proposedText: string): ChangeKind {
  if (originalText.length === 0) {
    return "insert";
  }
  if (proposedText.length === 0) {
    return "delete";
  }
  return "replace";
}

function positionedChanges(changes: readonly ProposedChangeBlock[]) {
  let delta = 0;
  return changes.map((change) => {
    const proposedStart = change.sourceRange.startOffset + delta;
    const proposedEnd = proposedStart + change.proposedText.length;
    delta += change.proposedText.length - change.originalText.length;
    return { change, proposedStart, proposedEnd };
  });
}

/** A conservative grouping heuristic, not a Markdown parser. */
function structuralRegions(text: string) {
  const lines = [
    ...text.matchAll(/[^\r\n]+(?:\r\n|[\r\n]|$)|(?:\r\n|[\r\n])/g),
  ].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    text: match[0].replace(/[\r\n]+$/, ""),
  }));
  const regions: { start: number; end: number; inline: boolean }[] = [];
  const blockedLines = new Set<number>();
  let fence: { start: number; marker: string; length: number } | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    // Recognize plain fences and fences inside blockquotes/callouts.
    const content = line.text.replace(/^(?: {0,3}>[ \t]?)+/, "");
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
    if (fence !== undefined) {
      blockedLines.add(index);
      if (
        marker !== null &&
        marker[1]![0] === fence.marker &&
        marker[1]!.length >= fence.length &&
        marker[2]!.trim() === ""
      ) {
        regions.push({ start: fence.start, end: line.end, inline: false });
        fence = undefined;
      }
    } else if (marker !== null) {
      blockedLines.add(index);
      fence = {
        start: line.start,
        marker: marker[1]![0]!,
        length: marker[1]!.length,
      };
    }
  }
  if (fence !== undefined) {
    regions.push({ start: fence.start, end: text.length, inline: false });
  }

  // Consecutive pipe-bearing lines include table headers, separators and rows.
  for (let index = 0; index < lines.length; index += 1) {
    if (blockedLines.has(index) || !lines[index]!.text.includes("|")) {
      continue;
    }
    const first = index;
    while (
      index + 1 < lines.length &&
      !blockedLines.has(index + 1) &&
      lines[index + 1]!.text.includes("|")
    ) {
      index += 1;
    }
    if (index > first) {
      regions.push({
        start: lines[first]!.start,
        end: lines[index]!.end,
        inline: false,
      });
      for (let tableIndex = first; tableIndex <= index; tableIndex += 1) {
        blockedLines.add(tableIndex);
      }
    }
  }

  let paragraphStart: number | undefined;
  let paragraphEnd = 0;
  const flushParagraph = () => {
    if (paragraphStart !== undefined) {
      regions.push({ start: paragraphStart, end: paragraphEnd, inline: true });
      paragraphStart = undefined;
    }
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (blockedLines.has(index) || line.text.trim() === "") {
      flushParagraph();
    } else {
      paragraphStart ??= line.start;
      paragraphEnd = line.end;
    }
  }
  flushParagraph();
  return regions;
}

/**
 * Returns ordered groups of dependent block IDs, including singleton groups.
 * Inputs must be sorted, non-overlapping UTF-16 changes reconstructing proposedText.
 * Both versions are inspected: removed syntax is as dependent as added syntax.
 * Inline delimiter edits group their paragraph; tables and fences group their block.
 */
export function dependentChangeGroups(
  originalText: string,
  proposedText: string,
  changes: readonly ProposedChangeBlock[],
) {
  if (changes.length < 2) return changes.map(({ id }) => [id]);
  const positioned = positionedChanges(changes);
  const joins = new Set<number>();
  const touches = (
    start: number,
    end: number,
    region: { start: number; end: number },
    length: number,
  ) =>
    start === end
      ? start >= region.start &&
        (start < region.end || (start === length && start === region.end))
      : start < region.end && end > region.start;

  for (const [text, proposed] of [
    [originalText, false],
    [proposedText, true],
  ] as const) {
    for (const region of structuralRegions(text)) {
      const indices = positioned.flatMap((entry, index) => {
        const start = proposed
          ? entry.proposedStart
          : entry.change.sourceRange.startOffset;
        const end = proposed
          ? entry.proposedEnd
          : entry.change.sourceRange.endOffset;
        return touches(start, end, region, text.length) ? [index] : [];
      });
      if (indices.length < 2) {
        continue;
      }
      if (
        region.inline &&
        !indices.some((index) => {
          const change = changes[index]!;
          return /[\[\]()*_~`|$\\]/.test(
            change.originalText + change.proposedText,
          );
        })
      ) {
        continue;
      }
      // Include intervening edits so groups remain contiguous and unambiguous.
      for (
        let index = indices[0]!;
        index < indices[indices.length - 1]!;
        index += 1
      ) {
        joins.add(index);
      }
    }
  }

  const groups: string[][] = [];
  for (let index = 0; index < changes.length; index += 1) {
    if (index === 0 || !joins.has(index - 1)) {
      groups.push([]);
    }
    groups[groups.length - 1]!.push(changes[index]!.id);
  }
  return groups;
}

function groupStructuredChanges(
  originalText: string,
  proposedText: string,
  changes: readonly ProposedChangeBlock[],
) {
  const positioned = positionedChanges(changes);
  let index = 0;
  return dependentChangeGroups(originalText, proposedText, changes).map(
    (group, groupIndex) => {
      const first = positioned[index]!;
      const last = positioned[index + group.length - 1]!;
      index += group.length;
      const startOffset = first.change.sourceRange.startOffset;
      const endOffset = last.change.sourceRange.endOffset;
      const original = originalText.slice(startOffset, endOffset);
      const proposed = proposedText.slice(
        first.proposedStart,
        last.proposedEnd,
      );
      return {
        id: `change-${groupIndex + 1}`,
        kind: changeKind(original, proposed),
        sourceRange: { startOffset, endOffset },
        originalText: original,
        proposedText: proposed,
      };
    },
  );
}

/**
 * Produces deterministic, half-open UTF-16 ranges. Adjacent word edits joined only
 * by horizontal whitespace and dependent Markdown edits form selectable blocks.
 */
export function diffText(
  originalText: string,
  proposedText: string,
  coherent = true,
): ProposedChangeBlock[] {
  if (originalText === proposedText) {
    return [];
  }

  if (originalText.length + proposedText.length > 100_000) {
    let start = 0;
    while (
      start < originalText.length &&
      start < proposedText.length &&
      originalText[start] === proposedText[start]
    )
      start += 1;
    let sourceEnd = originalText.length;
    let proposedEnd = proposedText.length;
    while (
      sourceEnd > start &&
      proposedEnd > start &&
      originalText[sourceEnd - 1] === proposedText[proposedEnd - 1]
    ) {
      sourceEnd -= 1;
      proposedEnd -= 1;
    }
    const splitsPair = (text: string, offset: number) =>
      offset > 0 &&
      text.charCodeAt(offset - 1) >= 0xd800 &&
      text.charCodeAt(offset - 1) <= 0xdbff &&
      text.charCodeAt(offset) >= 0xdc00 &&
      text.charCodeAt(offset) <= 0xdfff;
    if (splitsPair(originalText, start) || splitsPair(proposedText, start))
      start -= 1;
    if (
      splitsPair(originalText, sourceEnd) ||
      splitsPair(proposedText, proposedEnd)
    ) {
      sourceEnd += 1;
      proposedEnd += 1;
    }
    const sourceMiddle = originalText.slice(start, sourceEnd);
    const proposedMiddle = proposedText.slice(start, proposedEnd);
    if (sourceMiddle.length + proposedMiddle.length > 100_000) {
      return [
        {
          id: "change-1",
          kind: changeKind(sourceMiddle, proposedMiddle),
          sourceRange: { startOffset: start, endOffset: sourceEnd },
          originalText: sourceMiddle,
          proposedText: proposedMiddle,
        },
      ];
    }
    // Tokenize only the edited window, not a huge unchanged note prefix/suffix.
    const changes = diffText(sourceMiddle, proposedMiddle, false).map(
      (change) => ({
        ...change,
        sourceRange: {
          startOffset: change.sourceRange.startOffset + start,
          endOffset: change.sourceRange.endOffset + start,
        },
      }),
    );
    return coherent
      ? groupStructuredChanges(originalText, proposedText, changes)
      : changes;
  }
  const rawOperations = shortestEditScript(
    tokenize(originalText),
    tokenize(proposedText),
  );
  const operations = coherent
    ? mergeHorizontalWhitespace(rawOperations)
    : rawOperations;
  const changes: ProposedChangeBlock[] = [];
  let sourceOffset = 0;
  let pendingStart: number | undefined;
  let pendingOriginal = "";
  let pendingProposed = "";

  const flush = (): void => {
    if (pendingStart === undefined) {
      return;
    }

    changes.push({
      id: `change-${changes.length + 1}`,
      kind: changeKind(pendingOriginal, pendingProposed),
      sourceRange: {
        startOffset: pendingStart,
        endOffset: sourceOffset,
      },
      originalText: pendingOriginal,
      proposedText: pendingProposed,
    });
    pendingStart = undefined;
    pendingOriginal = "";
    pendingProposed = "";
  };

  for (const operation of operations) {
    if (operation.kind === "equal") {
      flush();
      sourceOffset += operation.text.length;
      continue;
    }

    pendingStart ??= sourceOffset;
    if (operation.kind === "delete") {
      pendingOriginal += operation.text;
      sourceOffset += operation.text.length;
    } else {
      pendingProposed += operation.text;
    }
  }

  flush();
  return coherent
    ? groupStructuredChanges(originalText, proposedText, changes)
    : changes;
}
