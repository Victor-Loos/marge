import type { TextRange } from "../types";
import {
  findProtectedMarkdownRanges,
  type ProtectedMarkdownRange,
} from "./protection";

export interface MarkdownSection {
  range: TextRange;
  headingPath?: string[];
}

interface Heading {
  level: number;
  title: string;
  startOffset: number;
}

function headingLines(
  text: string,
  protectedRanges: readonly ProtectedMarkdownRange[],
): Heading[] {
  const headings: Heading[] = [];
  let lineStart = 0;
  let paragraphStart = 0;
  let paragraph: string[] = [];
  const commentRanges = protectedRanges
    .filter(
      (range) =>
        range.kind === "obsidian-comment" || range.kind === "html-comment",
    )
    .sort((left, right) => left.startOffset - right.startOffset);

  const overlapsProtection = (startOffset: number, endOffset: number) =>
    protectedRanges.some(
      (range) => startOffset < range.endOffset && range.startOffset < endOffset,
    );

  while (lineStart <= text.length) {
    let contentEnd = lineStart;
    while (
      contentEnd < text.length &&
      text[contentEnd] !== "\r" &&
      text[contentEnd] !== "\n"
    ) {
      contentEnd += 1;
    }

    const line = text.slice(lineStart, contentEnd);
    // Remove comments from titles, but keep inline code, links and math: these
    // are valid heading content. Never recognize a marker inside any protection.
    let visibleLine = "";
    let visibleStart = lineStart;
    for (const range of commentRanges) {
      if (range.startOffset < contentEnd && lineStart < range.endOffset) {
        visibleLine += text.slice(
          visibleStart,
          Math.max(visibleStart, range.startOffset),
        );
        visibleStart = Math.max(
          visibleStart,
          Math.min(contentEnd, range.endOffset),
        );
      }
    }
    visibleLine += text.slice(visibleStart, contentEnd);

    const match = /^ {0,3}(#{1,6})(?:[\t ]+(.*)|[\t ]*)$/.exec(line);
    const marker = match?.[1];
    const markerEnd =
      lineStart + (line.match(/^ */)?.[0].length ?? 0) + (marker?.length ?? 0);
    const underline = /^ {0,3}(=+|-+)[\t ]*$/.exec(line)?.[1];
    const blockIsProtected = protectedRanges.some(
      (range) =>
        (range.kind === "yaml-frontmatter" ||
          range.kind === "fenced-code" ||
          range.kind === "indented-code" ||
          range.kind === "block-math") &&
        lineStart < range.endOffset &&
        range.startOffset < contentEnd,
    );

    if (marker !== undefined && !overlapsProtection(lineStart, markerEnd)) {
      headings.push({
        level: marker.length,
        title: visibleLine
          .slice(markerEnd - lineStart)
          .replace(/[\t ]+#+[\t ]*$/u, "")
          .trim(),
        startOffset: lineStart,
      });
      paragraph = [];
    } else if (
      underline !== undefined &&
      !overlapsProtection(lineStart, contentEnd)
    ) {
      if (paragraph.length > 0) {
        headings.push({
          level: underline[0] === "=" ? 1 : 2,
          title: paragraph.join(" "),
          startOffset: paragraphStart,
        });
      }
      paragraph = [];
    } else if (
      blockIsProtected ||
      visibleLine.trim() === "" ||
      /^(?: {4}|\t)/.test(line) ||
      /^ {0,3}(?:>|#{1,6}(?:[\t ]|$)|(?:[-+*]|\d+[.)])[\t ]|(?:[-*_][\t ]*){3,}$|<\/?[A-Za-z!])/.test(
        line,
      )
    ) {
      paragraph = [];
    } else {
      if (paragraph.length === 0) {
        paragraphStart = lineStart;
      }
      paragraph.push(visibleLine.trim());
    }

    if (contentEnd >= text.length) {
      break;
    }
    lineStart =
      text[contentEnd] === "\r" && text[contentEnd + 1] === "\n"
        ? contentEnd + 2
        : contentEnd + 1;
  }

  return headings;
}

/** Resolves the smallest ATX/Setext-heading section containing a UTF-16 cursor offset. */
export function findMarkdownSection(
  text: string,
  cursorOffset: number,
  protectedRanges: readonly ProtectedMarkdownRange[] = findProtectedMarkdownRanges(
    text,
  ),
): MarkdownSection {
  const safeCursorOffset = Math.max(0, Math.min(cursorOffset, text.length));
  const headings = headingLines(text, protectedRanges);
  let activeHeadingIndex = -1;

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    if (heading !== undefined && heading.startOffset <= safeCursorOffset) {
      activeHeadingIndex = index;
    } else {
      break;
    }
  }

  if (activeHeadingIndex < 0) {
    return {
      range: {
        startOffset: 0,
        endOffset: headings[0]?.startOffset ?? text.length,
      },
    };
  }

  const activeHeading = headings[activeHeadingIndex];
  if (activeHeading === undefined) {
    return { range: { startOffset: 0, endOffset: text.length } };
  }

  let endOffset = text.length;
  for (
    let index = activeHeadingIndex + 1;
    index < headings.length;
    index += 1
  ) {
    const heading = headings[index];
    if (heading !== undefined && heading.level <= activeHeading.level) {
      endOffset = heading.startOffset;
      break;
    }
  }

  const pathByLevel: Array<string | undefined> = [];
  for (let index = 0; index <= activeHeadingIndex; index += 1) {
    const heading = headings[index];
    if (heading === undefined) {
      continue;
    }
    pathByLevel.length = heading.level;
    pathByLevel[heading.level - 1] = heading.title || undefined;
  }
  const headingPath = pathByLevel.filter(
    (title): title is string => title !== undefined,
  );

  return {
    range: {
      startOffset: activeHeading.startOffset,
      endOffset,
    },
    ...(headingPath.length > 0 ? { headingPath } : {}),
  };
}
