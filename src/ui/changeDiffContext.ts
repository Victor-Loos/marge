import type { ProposedChangeBlock } from "../types";

/** Local presentation context only; patch IDs/ranges and transmitted data stay unchanged. */
export function createChangeDiffContext(original: string) {
  const starts = [0];
  const endings = /\r\n|[\r\n]/g;
  let match: RegExpExecArray | null;
  while ((match = endings.exec(original)) !== null) {
    starts.push(match.index + match[0].length);
  }
  const lineAt = (offset: number) => {
    let low = 0;
    let high = starts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle]! <= offset) low = middle;
      else high = middle;
    }
    return low;
  };
  return (change: ProposedChangeBlock) => {
    const { startOffset, endOffset } = change.sourceRange;
    const first = Math.max(0, lineAt(startOffset) - 1);
    const last = Math.min(
      starts.length - 1,
      lineAt(Math.max(startOffset, endOffset - 1)) + 1,
    );
    const from = starts[first]!;
    const to = starts[last + 1] ?? original.length;
    return {
      original: original.slice(from, to),
      proposed:
        original.slice(from, startOffset) +
        change.proposedText +
        original.slice(endOffset, to),
      beforeStart: first + 1,
      afterStart: first + 1,
    };
  };
}
