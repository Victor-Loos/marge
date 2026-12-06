import type { EditorialOperation, EditorialScope } from "../types";

/** Local context is never sent to the model. */
export interface MarkdownContext {
  readonly before: string;
  readonly after: string;
}

interface BoundarySource {
  readonly operation: EditorialOperation;
  readonly scope: EditorialScope;
  readonly originalText: string;
  readonly markdownContext?: MarkdownContext;
}

/** Keep enrichment blocks from consuming the unselected rest of a line. */
export function separateSelectionContinuation(
  source: BoundarySource,
  proposed: string,
): string {
  if (
    source.operation !== "add-information" ||
    source.scope.kind !== "selection" ||
    !source.markdownContext ||
    proposed === source.originalText
  )
    return proposed;
  const { before, after } = source.markdownContext;
  const remainder = after.split(/\r\n|[\r\n]/, 1)[0] ?? "";
  if (remainder.trim() === "") return proposed;
  const endings = (text: string) => text.match(/\r\n|[\r\n]/g) ?? [];
  const proposedEndings = endings(proposed);
  const originalEndings = endings(source.originalText);
  const lastLine =
    proposed
      .split(/\r\n|[\r\n]/)
      .filter((line) => line.trim() !== "")
      .pop() ?? "";
  const originalLastLine = source.originalText.split(/\r\n|[\r\n]/).pop() ?? "";
  const endsWithNewBlock =
    lastLine !== originalLastLine &&
    /^\s*(?:`{3,}|~{3,}|\$\$|\\\]|#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|\|)/.test(
      lastLine,
    );
  if (proposedEndings.length <= originalEndings.length && !endsWithNewBlock)
    return proposed;
  const trailing =
    proposed.match(/(?:\r\n|[\r\n])(?:[\t ]|\r\n|[\r\n])*$/)?.[0] ?? "";
  const trailingEndings = endings(trailing);
  if (trailingEndings.length >= 2) return proposed;
  const ending =
    trailingEndings[trailingEndings.length - 1] ??
    originalEndings[originalEndings.length - 1] ??
    before.match(/(\r\n|[\r\n])[^\r\n]*$/)?.[1] ??
    after.match(/\r\n|[\r\n]/)?.[0] ??
    "\n";
  // A blank line also ends list/quote lazy continuations and ordinary paragraphs.
  return proposed + ending.repeat(2 - trailingEndings.length);
}
