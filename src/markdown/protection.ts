import type { TextRange } from "../types";

export const PROTECTED_MARKDOWN_KINDS = [
  "yaml-frontmatter",
  "fenced-code",
  "indented-code",
  "inline-code",
  "wikilink",
  "embed",
  "markdown-link",
  "html-comment",
  "obsidian-comment",
  "inline-math",
  "block-math",
  "url",
] as const;

export type ProtectedMarkdownKind = (typeof PROTECTED_MARKDOWN_KINDS)[number];

export interface ProtectedMarkdownRange extends TextRange {
  kind: ProtectedMarkdownKind;
}

interface MarkdownLine {
  startOffset: number;
  contentEndOffset: number;
  endOffset: number;
}

function markdownLines(text: string): MarkdownLine[] {
  if (text.length === 0) {
    return [{ startOffset: 0, contentEndOffset: 0, endOffset: 0 }];
  }

  const lines: MarkdownLine[] = [];
  let startOffset = 0;

  while (startOffset < text.length) {
    let contentEndOffset = startOffset;
    while (
      contentEndOffset < text.length &&
      text[contentEndOffset] !== "\r" &&
      text[contentEndOffset] !== "\n"
    ) {
      contentEndOffset += 1;
    }

    let endOffset = contentEndOffset;
    if (text[endOffset] === "\r" && text[endOffset + 1] === "\n") {
      endOffset += 2;
    } else if (text[endOffset] === "\r" || text[endOffset] === "\n") {
      endOffset += 1;
    }

    lines.push({ startOffset, contentEndOffset, endOffset });
    startOffset = endOffset;
  }

  return lines;
}

function lineContent(text: string, line: MarkdownLine): string {
  return text.slice(line.startOffset, line.contentEndOffset);
}

function containingRange(
  ranges: readonly ProtectedMarkdownRange[],
  offset: number,
): ProtectedMarkdownRange | undefined {
  return ranges.find(
    (range) => range.startOffset <= offset && offset < range.endOffset,
  );
}

function overlapsAny(
  startOffset: number,
  endOffset: number,
  ranges: readonly ProtectedMarkdownRange[],
): boolean {
  return ranges.some(
    (range) => startOffset < range.endOffset && range.startOffset < endOffset,
  );
}

function isEscaped(text: string, offset: number): boolean {
  let slashCount = 0;
  for (
    let cursor = offset - 1;
    cursor >= 0 && text[cursor] === "\\";
    cursor -= 1
  ) {
    slashCount += 1;
  }
  return slashCount % 2 === 1;
}

function lineEndOffset(text: string, offset: number): number {
  let cursor = offset;
  while (
    cursor < text.length &&
    text[cursor] !== "\r" &&
    text[cursor] !== "\n"
  ) {
    cursor += 1;
  }
  return cursor;
}

function yamlFrontmatterRange(
  text: string,
  lines: readonly MarkdownLine[],
): ProtectedMarkdownRange | null {
  const firstLine = lines[0];
  if (firstLine === undefined) {
    return null;
  }

  const opening = lineContent(text, firstLine);
  if (!/^\uFEFF?---[\t ]*$/.test(opening)) {
    return null;
  }

  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) {
      continue;
    }
    if (/^(?:---|\.\.\.)[\t ]*$/.test(lineContent(text, line))) {
      return {
        kind: "yaml-frontmatter",
        startOffset: 0,
        endOffset: line.endOffset,
      };
    }
  }

  return {
    kind: "yaml-frontmatter",
    startOffset: 0,
    endOffset: text.length,
  };
}

function quoteContent(line: string) {
  let content = line;
  let depth = 0;
  let prefix: RegExpExecArray | null;
  while ((prefix = /^ {0,3}>[\t ]?/.exec(content)) !== null) {
    content = content.slice(prefix[0].length);
    depth += 1;
  }
  return { content, depth };
}

// Tabs affect container indentation, never the source's UTF-16 offsets.
function expandedIndentation(content: string) {
  return content.replace(/^[\t ]+/, (prefix) => {
    let width = 0;
    for (const character of prefix) {
      width += character === "\t" ? 4 - (width % 4) : 1;
    }
    return " ".repeat(width);
  });
}

function listContent(content: string, indents: number[]) {
  const expanded = expandedIndentation(content);
  const indentation = /^ */.exec(expanded)?.[0].length ?? 0;
  if (expanded.trim() !== "") {
    while (
      indents.length > 0 &&
      indentation < (indents[indents.length - 1] ?? 0)
    ) {
      indents.pop();
    }
  }
  const base = indents[indents.length - 1] ?? 0;
  const relative = expanded.slice(base);
  const marker = /^ {0,3}(?:[-+*]|\d{1,9}[.)])([\t ]+)(?=\S)/.exec(relative);
  if (marker !== null) {
    // More than four spaces after a marker belongs to indented code.
    const padding = marker[1]?.length ?? 1;
    const width = marker[0].length - padding + (padding > 4 ? 1 : padding);
    indents.push(base + width);
    return { content: relative.slice(width), indent: base + width, item: true };
  }
  return { content: relative, indent: base, item: false };
}

/** Validate a detected fence, including list indentation and quote prefixes. */
export function isClosedMarkdownFence(text: string) {
  const lines = text.trimEnd().split(/\r\n|[\r\n]/u);
  if (lines.length < 2) return false;
  const first = expandedIndentation(quoteContent(lines[0] ?? "").content);
  const opening = /^( *(?:(?:[-+*]|\d{1,9}[.)])[\t ]+)*)(`{3,}|~{3,})/u.exec(
    first,
  );
  if (!opening) return false;
  const last = expandedIndentation(
    quoteContent(lines[lines.length - 1] ?? "").content,
  );
  const closing = /^( *)(`{3,}|~{3,})[\t ]*$/u.exec(last);
  return (
    closing !== null &&
    closing[1]!.length <= opening[1]!.length + 3 &&
    closing[2]![0] === opening[2]![0] &&
    closing[2]!.length >= opening[2]!.length
  );
}

function indentedCodeEnd(
  text: string,
  lines: readonly MarkdownLine[],
  openingIndex: number,
  depth: number,
  indent: number,
) {
  let endOffset = lines[openingIndex]!.endOffset;
  for (let index = openingIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    const candidate = quoteContent(lineContent(text, line));
    if (candidate.content.trim() === "" && candidate.depth <= depth) continue;
    if (
      candidate.depth !== depth ||
      !expandedIndentation(candidate.content).startsWith(" ".repeat(indent + 4))
    ) break;
    endOffset = line.endOffset;
  }
  return endOffset;
}

function openingFence(content: string) {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
  const fence = match?.[1];
  // Backticks cannot appear in a backtick fence's info string.
  return fence !== undefined && !(fence[0] === "`" && match?.[2]?.includes("`"))
    ? fence
    : undefined;
}

function fencedCodeEnd(
  text: string,
  lines: readonly MarkdownLine[],
  openingIndex: number,
  fence: string,
  depth: number,
  indent: number,
) {
  for (let index = openingIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) {
      continue;
    }
    const rawContent = lineContent(text, line);
    const candidate = quoteContent(rawContent);
    // A fenced block cannot outlive its blockquote container. This is not a
    // closing fence: leave the first outside line available to section parsing.
    if (candidate.depth < depth) {
      return line.startOffset;
    }
    if (candidate.depth !== depth) {
      continue;
    }
    const expanded = expandedIndentation(candidate.content);
    if (expanded.trim() !== "" && !expanded.startsWith(" ".repeat(indent))) {
      return line.startOffset;
    }
    const closing = /^ {0,3}(`{3,}|~{3,})[\t ]*$/.exec(
      expanded.slice(indent),
    )?.[1];
    if (
      closing !== undefined &&
      closing[0] === fence[0] &&
      closing.length >= fence.length
    ) {
      return line.endOffset;
    }
  }
  return text.length;
}

function inlineCodeEnd(
  text: string,
  startOffset: number,
  lines: readonly MarkdownLine[],
  openingIndex: number,
) {
  let openingEnd = startOffset + 1;
  while (text[openingEnd] === "`") {
    openingEnd += 1;
  }
  const delimiterLength = openingEnd - startOffset;
  const openingLine = lines[openingIndex];
  const depth = quoteContent(
    openingLine === undefined ? "" : lineContent(text, openingLine),
  ).depth;
  let lineIndex = openingIndex;
  let cursor = openingEnd;
  while (cursor < text.length) {
    const nextLine = lines[lineIndex + 1];
    if (nextLine !== undefined && cursor >= nextLine.startOffset) {
      lineIndex += 1;
      const candidate = quoteContent(lineContent(text, nextLine));
      // Code spans may cross lines, but not paragraph/block boundaries. An
      // unmatched tick must not steal a delimiter from a later fenced block.
      if (
        candidate.depth !== depth ||
        candidate.content.trim() === "" ||
        openingFence(candidate.content) !== undefined ||
        /^ {0,3}(?:#{1,6}(?:[\t ]|$)|(?:=+|-+)[\t ]*$)/.test(candidate.content)
      ) {
        break;
      }
    }
    if (text[cursor] !== "`") {
      cursor += 1;
      continue;
    }
    let runEnd = cursor + 1;
    while (text[runEnd] === "`") {
      runEnd += 1;
    }
    if (runEnd - cursor === delimiterLength) {
      return runEnd;
    }
    cursor = runEnd;
  }
  return lineEndOffset(text, openingEnd);
}

/** Code and comments are opaque: only the first opening construct is parsed. */
function codeAndCommentRanges(
  text: string,
  lines: readonly MarkdownLine[],
  blocked: readonly ProtectedMarkdownRange[],
) {
  const ranges: ProtectedMarkdownRange[] = [];
  let cursor = 0;
  let lineIndex = 0;
  let listDepth = 0;
  const listIndents: number[] = [];
  let paragraphOpen = false;

  while (cursor < text.length) {
    const occupied = containingRange(blocked, cursor);
    if (occupied !== undefined) {
      cursor = occupied.endOffset;
      paragraphOpen = false;
      continue;
    }
    while (
      lineIndex < lines.length &&
      (lines[lineIndex]?.endOffset ?? 0) <= cursor
    ) {
      lineIndex += 1;
    }
    const line = lines[lineIndex];
    if (line !== undefined && cursor === line.startOffset) {
      const { content, depth } = quoteContent(lineContent(text, line));
      if (depth !== listDepth && content.trim() !== "") {
        listIndents.length = 0;
        listDepth = depth;
        paragraphOpen = false;
      }
      const candidate = listContent(content, listIndents);
      const fence = openingFence(candidate.content);
      if (fence !== undefined) {
        const endOffset = fencedCodeEnd(
          text,
          lines,
          lineIndex,
          fence,
          depth,
          candidate.indent,
        );
        ranges.push({ kind: "fenced-code", startOffset: cursor, endOffset });
        cursor = endOffset;
        paragraphOpen = false;
        continue;
      }
      if (
        (!paragraphOpen || candidate.item) && /^ {4,}\S/.test(candidate.content)
      ) {
        const endOffset = indentedCodeEnd(
          text, lines, lineIndex, depth, candidate.indent,
        );
        ranges.push({ kind: "indented-code", startOffset: cursor, endOffset });
        cursor = endOffset;
        paragraphOpen = false;
        continue;
      }
      paragraphOpen =
        candidate.content.trim() !== "" &&
        !/^ {0,3}(?:#{1,6}(?:[\t ]|$)|(?:[-*_][\t ]*){3,}$|(?:=+|-+)[\t ]*$)/.test(candidate.content);
    }

    if (text[cursor] === "`" && !isEscaped(text, cursor)) {
      const endOffset = inlineCodeEnd(text, cursor, lines, lineIndex);
      ranges.push({ kind: "inline-code", startOffset: cursor, endOffset });
      cursor = endOffset;
      continue;
    }

    const htmlComment = text.startsWith("<!--", cursor);
    const obsidianComment =
      text.startsWith("%%", cursor) && !isEscaped(text, cursor);
    if (htmlComment || obsidianComment) {
      const delimiter = htmlComment ? "-->" : "%%";
      const openingLength = htmlComment ? 4 : 2;
      let closingOffset = text.indexOf(delimiter, cursor + openingLength);
      while (
        obsidianComment &&
        closingOffset >= 0 &&
        isEscaped(text, closingOffset)
      ) {
        closingOffset = text.indexOf(
          delimiter,
          closingOffset + delimiter.length,
        );
      }
      const endOffset =
        closingOffset < 0 ? text.length : closingOffset + delimiter.length;
      ranges.push({
        kind: htmlComment ? "html-comment" : "obsidian-comment",
        startOffset: cursor,
        endOffset,
      });
      cursor = endOffset;
      continue;
    }
    cursor += 1;
  }
  return ranges;
}

function findClosingDelimiter(
  text: string,
  delimiter: string,
  startOffset: number,
  blocked: readonly ProtectedMarkdownRange[],
  sameLine: boolean,
  additionalBlocked: readonly ProtectedMarkdownRange[],
): number | null {
  let cursor = startOffset;
  while (cursor < text.length) {
    if (sameLine && (text[cursor] === "\r" || text[cursor] === "\n")) {
      return null;
    }
    const occupied =
      containingRange(blocked, cursor) ??
      containingRange(additionalBlocked, cursor);
    if (occupied !== undefined) {
      cursor = occupied.endOffset;
      continue;
    }
    if (text.startsWith(delimiter, cursor) && !isEscaped(text, cursor)) {
      return cursor + delimiter.length;
    }
    cursor += 1;
  }
  return null;
}

function latexRanges(
  text: string,
  blocked: readonly ProtectedMarkdownRange[],
): ProtectedMarkdownRange[] {
  const ranges: ProtectedMarkdownRange[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const occupied =
      containingRange(blocked, cursor) ?? containingRange(ranges, cursor);
    if (occupied !== undefined) {
      cursor = occupied.endOffset;
      continue;
    }

    let delimiter: string | null = null;
    let closingDelimiter = "";
    let kind: "inline-math" | "block-math" = "inline-math";
    let sameLine = true;

    if (text.startsWith("$$", cursor) && !isEscaped(text, cursor)) {
      delimiter = "$$";
      closingDelimiter = "$$";
      kind = "block-math";
      sameLine = false;
    } else if (text.startsWith("\\[", cursor) && !isEscaped(text, cursor)) {
      delimiter = "\\[";
      closingDelimiter = "\\]";
      kind = "block-math";
      sameLine = false;
    } else if (
      text[cursor] === "$" &&
      text[cursor - 1] !== "$" &&
      text[cursor + 1] !== "$" &&
      !isEscaped(text, cursor)
    ) {
      delimiter = "$";
      closingDelimiter = "$";
    } else if (text.startsWith("\\(", cursor) && !isEscaped(text, cursor)) {
      delimiter = "\\(";
      closingDelimiter = "\\)";
    }

    if (delimiter === null) {
      cursor += 1;
      continue;
    }
    const contentStart = cursor + delimiter.length;

    const closingEnd = findClosingDelimiter(
      text,
      closingDelimiter,
      contentStart,
      blocked,
      sameLine,
      ranges,
    );
    const endOffset =
      closingEnd ??
      (sameLine ? lineEndOffset(text, contentStart) : text.length);
    ranges.push({ kind, startOffset: cursor, endOffset });
    cursor = Math.max(endOffset, contentStart);
  }

  return ranges;
}

function closingSquareBracket(
  text: string,
  startOffset: number,
  blocked: readonly ProtectedMarkdownRange[] = [],
): number | null {
  let depth = 1;
  const quoteDepth = inlineQuoteDepth(text, startOffset);
  for (let cursor = startOffset; cursor < text.length; cursor += 1) {
    if (isInlineBlockBoundary(text, cursor, quoteDepth)) {
      return null;
    }
    const occupied = containingRange(blocked, cursor);
    if (occupied !== undefined) {
      cursor = occupied.endOffset - 1;
      continue;
    }
    if (isEscaped(text, cursor)) continue;
    if (text[cursor] === "[") depth += 1;
    if (text[cursor] === "]" && --depth === 0) return cursor;
  }
  return null;
}

function closingParenthesis(text: string, startOffset: number): number | null {
  let depth = 1;
  let quote: string | undefined;
  let angleDestination = false;
  const quoteDepth = inlineQuoteDepth(text, startOffset);
  for (let cursor = startOffset; cursor < text.length; cursor += 1) {
    if (isInlineBlockBoundary(text, cursor, quoteDepth)) {
      return null;
    }
    if (isEscaped(text, cursor)) {
      continue;
    }
    const character = text[cursor];
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
      continue;
    }
    if (angleDestination) {
      if (character === ">") angleDestination = false;
      continue;
    }
    if (character === "<" && depth === 1) {
      angleDestination = true;
    } else if (
      (character === '"' || character === "'") &&
      depth === 1 &&
      /[\t ]/.test(text[cursor - 1] ?? "")
    ) {
      quote = character;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        return cursor + 1;
      }
    }
  }
  return null;
}

function inlineQuoteDepth(text: string, offset: number): number {
  const start =
    Math.max(
      text.lastIndexOf("\r", offset - 1),
      text.lastIndexOf("\n", offset - 1),
    ) + 1;
  return quoteContent(text.slice(start, offset)).depth;
}

/** Inline links may span lines within a paragraph, never into another block. */
function isInlineBlockBoundary(
  text: string,
  offset: number,
  depth: number,
): boolean {
  if (text[offset] !== "\r" && text[offset] !== "\n") return false;
  // Treat CRLF as a single line ending.
  if (text[offset] === "\n" && text[offset - 1] === "\r") return false;
  const next = offset + (text.startsWith("\r\n", offset) ? 2 : 1);
  const candidate = quoteContent(text.slice(next, lineEndOffset(text, next)));
  return (
    candidate.depth !== depth ||
    candidate.content.trim() === "" ||
    /^ {0,3}(?:#{1,6}(?:[\t ]|$)|`{3,}|~{3,}|(?:[-*_][\t ]*){3,}$|(?:=+|-+)[\t ]*$|(?:[-+*]|1[.)])[\t ]+\S)/.test(
      candidate.content,
    )
  );
}

function linkRanges(
  text: string,
  blocked: readonly ProtectedMarkdownRange[],
): ProtectedMarkdownRange[] {
  const ranges: ProtectedMarkdownRange[] = [];
  let activeBlocked = blocked;
  let cursor = 0;
  const appendLink = (range: ProtectedMarkdownRange) => {
    const crossesDestination = activeBlocked.some(
      (candidate) =>
        candidate.startOffset >= range.startOffset &&
        candidate.startOffset < range.endOffset &&
        candidate.endOffset > range.endOffset,
    );
    ranges.push(range);
    if (crossesDestination) {
      // Repair the rest of the lexical state too: a dollar in a URL can steal
      // the opening delimiter of a real equation later on the same line.
      const yaml = blocked.filter(({ kind }) => kind === "yaml-frontmatter");
      const code = codeAndCommentRanges(text, markdownLines(text), [
        ...yaml,
        ...ranges,
      ]);
      activeBlocked = [
        ...yaml,
        ...code,
        ...latexRanges(text, [...yaml, ...ranges, ...code]),
      ];
    } else {
      activeBlocked = activeBlocked.filter(
        (candidate) =>
          candidate.startOffset < range.startOffset ||
          candidate.startOffset >= range.endOffset,
      );
    }
  };

  while (cursor < text.length) {
    const occupied =
      containingRange(activeBlocked, cursor) ?? containingRange(ranges, cursor);
    if (occupied !== undefined) {
      cursor = occupied.endOffset;
      continue;
    }

    const embed = text.startsWith("![[", cursor);
    const wikilink = embed || text.startsWith("[[", cursor);
    if (wikilink && !isEscaped(text, cursor)) {
      const contentStart = cursor + (embed ? 3 : 2);
      const closingOffset = text.indexOf("]]", contentStart);
      const endOffset =
        closingOffset < 0
          ? lineEndOffset(text, contentStart)
          : closingOffset + 2;
      appendLink({
        kind: embed ? "embed" : "wikilink",
        startOffset: cursor,
        endOffset,
      });
      cursor = Math.max(endOffset, contentStart);
      continue;
    }

    const image = text.startsWith("![", cursor);
    const bracketStart = image ? cursor + 1 : cursor;
    if (text[bracketStart] !== "[" || isEscaped(text, bracketStart)) {
      cursor += 1;
      continue;
    }

    const labelEnd = closingSquareBracket(text, bracketStart + 1, activeBlocked);
    if (labelEnd === null) {
      cursor += 1;
      continue;
    }

    let endOffset: number | null = null;
    if (text[labelEnd + 1] === "(") {
      endOffset =
        closingParenthesis(text, labelEnd + 2) ??
        lineEndOffset(text, labelEnd + 2);
    } else if (
      !image &&
      text[labelEnd + 1] === ":" &&
      /^ {0,3}$/.test(
        quoteContent(
          text.slice(
            Math.max(
              text.lastIndexOf("\n", cursor - 1),
              text.lastIndexOf("\r", cursor - 1),
            ) + 1,
            cursor,
          ),
        ).content,
      )
    ) {
      // Definitions use the existing link kind. Include a destination/title on
      // following lines, but do not swallow the next prose paragraph.
      endOffset = lineEndOffset(text, labelEnd + 2);
      let needsDestination = text.slice(labelEnd + 2, endOffset).trim() === "";
      for (let continuation = 0; continuation < 2; continuation += 1) {
        const nextStart =
          endOffset + (text.startsWith("\r\n", endOffset) ? 2 : 1);
        if (nextStart >= text.length) break;
        const nextEnd = lineEndOffset(text, nextStart);
        const next = quoteContent(text.slice(nextStart, nextEnd)).content;
        if (!/^ {0,3}\S/.test(next)) break;
        if (!needsDestination && !/^ {0,3}["'(]/.test(next)) break;
        endOffset = nextEnd;
        if (!needsDestination) break;
        needsDestination = false;
      }
    } else if (text[labelEnd + 1] === "[") {
      const referenceEnd = closingSquareBracket(text, labelEnd + 2);
      endOffset =
        referenceEnd === null
          ? lineEndOffset(text, labelEnd + 2)
          : referenceEnd + 1;
    }

    if (endOffset === null) {
      cursor = labelEnd + 1;
      continue;
    }

    appendLink({ kind: "markdown-link", startOffset: cursor, endOffset });
    cursor = endOffset;
  }

  return ranges;
}

function referenceLabel(value: string): string {
  // Upper/lower casing also folds labels such as Straße / STRASSE consistently.
  return value.trim().replace(/[\t \r\n]+/g, " ").toUpperCase().toLowerCase();
}

/** Returns the raw label only for a detected reference definition. */
export function markdownReferenceLabel(value: string): string | null {
  if (!value.startsWith("[")) return null;
  const end = closingSquareBracket(value, 1);
  if (end === null || value[end + 1] !== ":") return null;
  const label = value.slice(1, end);
  return label.length <= 999 && label.trim() ? label : null;
}

function shortcutReferenceRanges(
  text: string,
  links: readonly ProtectedMarkdownRange[],
  blocked: readonly ProtectedMarkdownRange[],
): ProtectedMarkdownRange[] {
  const labels = new Set<string>();
  for (const range of links) {
    if (range.kind !== "markdown-link") continue;
    const value = text.slice(range.startOffset, range.endOffset);
    const label = markdownReferenceLabel(value);
    if (label !== null) labels.add(referenceLabel(label));
  }
  if (labels.size === 0) return [];
  const ranges: ProtectedMarkdownRange[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const occupied = containingRange(blocked, cursor);
    if (occupied) {
      cursor = occupied.endOffset;
      continue;
    }
    const image = text.startsWith("![", cursor) && !isEscaped(text, cursor);
    const bracket = image ? cursor + 1 : cursor;
    if (text[bracket] !== "[" || isEscaped(text, bracket)) {
      cursor += 1;
      continue;
    }
    const end = closingSquareBracket(text, bracket + 1, blocked);
    const label = end === null ? "" : text.slice(bracket + 1, end);
    if (
      end !== null &&
      label.length <= 999 &&
      labels.has(referenceLabel(label))
    ) {
      ranges.push({
        kind: "markdown-link",
        startOffset: cursor,
        endOffset: end + 1,
      });
      cursor = end + 1;
    } else cursor += 1;
  }
  return ranges;
}

function urlRanges(
  text: string,
  blocked: readonly ProtectedMarkdownRange[],
): ProtectedMarkdownRange[] {
  const ranges: ProtectedMarkdownRange[] = [];
  const matcher = /(?:https?:\/\/|mailto:)[^\s<>`"']+/gu;
  let match: RegExpExecArray | null;

  while ((match = matcher.exec(text)) !== null) {
    const startOffset = match.index;
    const value = match[0];
    if (value === undefined) {
      continue;
    }
    let endOffset = startOffset + value.length;
    while (/[.,;!?]/u.test(text[endOffset - 1] ?? "")) {
      endOffset -= 1;
    }

    let openingParentheses = 0;
    let closingParentheses = 0;
    for (let offset = startOffset; offset < endOffset; offset += 1) {
      if (text[offset] === "(") {
        openingParentheses += 1;
      } else if (text[offset] === ")") {
        closingParentheses += 1;
      }
    }
    while (
      text[endOffset - 1] === ")" &&
      closingParentheses > openingParentheses
    ) {
      endOffset -= 1;
      closingParentheses -= 1;
    }

    if (
      endOffset > startOffset &&
      !overlapsAny(startOffset, endOffset, blocked) &&
      !overlapsAny(startOffset, endOffset, ranges)
    ) {
      ranges.push({ kind: "url", startOffset, endOffset });
    }
  }

  return ranges;
}

/**
 * Finds immutable Markdown regions. Offsets are half-open UTF-16 offsets, matching
 * Obsidian's editor offsets and JavaScript string slicing.
 */
export function findProtectedMarkdownRanges(
  text: string,
): ProtectedMarkdownRange[] {
  const lines = markdownLines(text);
  const ranges: ProtectedMarkdownRange[] = [];
  const yaml = yamlFrontmatterRange(text, lines);
  if (yaml !== null) {
    ranges.push(yaml);
  }

  const provisionalCode = codeAndCommentRanges(text, lines, ranges);
  const provisionalMath = latexRanges(text, [...ranges, ...provisionalCode]);
  const links = linkRanges(text, [
    ...ranges,
    ...provisionalCode,
    ...provisionalMath,
  ]);
  ranges.push(...links);
  // Re-read opaque code/math with complete links blocked. Delimiters inside
  // destinations cannot start constructs that extend beyond the link itself.
  ranges.push(...codeAndCommentRanges(text, lines, ranges));
  ranges.push(...latexRanges(text, ranges));
  ranges.push(...shortcutReferenceRanges(text, links, ranges));
  ranges.push(...urlRanges(text, ranges));

  const ordered = ranges.sort(
    (left, right) =>
      left.startOffset - right.startOffset || right.endOffset - left.endOffset,
  );
  // A link label can contain code or math. The enclosing immutable structure
  // owns those spans; consumers require disjoint ranges to advance monotonically.
  let coveredEnd = -1;
  return ordered.filter((range) => {
    if (range.startOffset < coveredEnd) return false;
    coveredEnd = range.endOffset;
    return true;
  });
}

export function findYamlFrontmatter(
  text: string,
): ProtectedMarkdownRange | null {
  return (
    findProtectedMarkdownRanges(text).find(
      (range) => range.kind === "yaml-frontmatter",
    ) ?? null
  );
}

export function findFencedCode(text: string): ProtectedMarkdownRange[] {
  return findProtectedMarkdownRanges(text).filter(
    (range) => range.kind === "fenced-code",
  );
}

export function findInlineCode(text: string): ProtectedMarkdownRange[] {
  return findProtectedMarkdownRanges(text).filter(
    (range) => range.kind === "inline-code",
  );
}

export function findLinksAndEmbeds(text: string): ProtectedMarkdownRange[] {
  return findProtectedMarkdownRanges(text).filter(
    (range) =>
      range.kind === "wikilink" ||
      range.kind === "embed" ||
      range.kind === "markdown-link" ||
      range.kind === "url",
  );
}

export function findHtmlComments(text: string): ProtectedMarkdownRange[] {
  return findProtectedMarkdownRanges(text).filter(
    (range) => range.kind === "html-comment",
  );
}

export function findLatexMath(text: string): ProtectedMarkdownRange[] {
  return findProtectedMarkdownRanges(text).filter(
    (range) => range.kind === "inline-math" || range.kind === "block-math",
  );
}

export function isProtectedMarkdownRange(
  range: TextRange,
  protectedRanges: readonly ProtectedMarkdownRange[],
): boolean {
  return protectedRanges.some(
    (protectedRange) =>
      range.startOffset < protectedRange.endOffset &&
      protectedRange.startOffset < range.endOffset,
  );
}

const PROTECTION_LABELS: Record<ProtectedMarkdownKind, string> = {
  "yaml-frontmatter": "propriétés YAML initiales",
  "fenced-code": "bloc de code clôturé",
  "indented-code": "bloc de code indenté",
  "inline-code": "code en ligne",
  wikilink: "lien interne Obsidian",
  embed: "embed Obsidian",
  "markdown-link": "lien Markdown",
  "html-comment": "commentaire HTML",
  "obsidian-comment": "commentaire Obsidian",
  "inline-math": "mathématiques LaTeX en ligne",
  "block-math": "bloc de mathématiques LaTeX",
  url: "URL",
};

/** Builds deterministic prompt instructions without changing or masking the source text. */
export function buildMarkdownProtectionInstructions(
  protectedRanges: readonly ProtectedMarkdownRange[],
): string {
  if (protectedRanges.length === 0) {
    return "Aucune zone Markdown protégée n'a été détectée.";
  }

  const orderedRanges = [...protectedRanges].sort(
    (left, right) =>
      left.startOffset - right.startOffset || left.endOffset - right.endOffset,
  );
  return [
    "Préservation Markdown obligatoire : ne modifie pas les plages suivantes, sauf demande explicite de l'utilisateur.",
    "Les plages sont des offsets UTF-16 semi-ouverts [début, fin) dans le texte cible.",
    ...orderedRanges.map(
      (range, index) =>
        `${index + 1}. ${PROTECTION_LABELS[range.kind]} [${range.startOffset}, ${range.endOffset})`,
    ),
  ].join("\n");
}
