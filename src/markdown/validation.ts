import {
  findProtectedMarkdownRanges,
  isClosedMarkdownFence,
  markdownReferenceLabel,
} from "./protection";

/**
 * Markdown is deliberately permissive. These diagnostics cover broken paired
 * structures, not grammar or arbitrary HTML/YAML semantics. Existing incomplete
 * source fragments remain editable, but a change must not introduce more faults.
 */
export function markdownStructureIssues(text: string) {
  const issues = new Map<string, number>();
  const add = (kind: string) => issues.set(kind, (issues.get(kind) ?? 0) + 1);
  const ranges = findProtectedMarkdownRanges(text);

  for (const range of ranges) {
    const value = text.slice(range.startOffset, range.endOffset);
    switch (range.kind) {
      case "fenced-code":
        if (!isClosedMarkdownFence(value)) add("unclosed-code-fence");
        break;
      case "inline-code": {
        const opening = /^`+/u.exec(value)?.[0] ?? "";
        const closing = /`+$/u.exec(value)?.[0] ?? "";
        if (
          opening.length === 0 ||
          closing.length !== opening.length ||
          value.length < opening.length * 2
        ) {
          add("unclosed-inline-code");
        }
        break;
      }
      case "wikilink":
      case "embed":
        if (!value.endsWith("]]")) add("unclosed-wikilink");
        break;
      case "markdown-link": {
        const destination = value.indexOf("](");
        if (destination >= 0) {
          let depth = 1;
          let quote = "";
          let angleDestination = false;
          let destinationStart = destination + 2;
          while (
            destinationStart < value.length &&
            /\s/u.test(value[destinationStart] ?? "")
          )
            destinationStart += 1;
          for (let index = destination + 2; index < value.length; index += 1) {
            const character = value[index];
            if (character === "\\") {
              index += 1;
              continue;
            }
            if (angleDestination) {
              if (character === ">") angleDestination = false;
              continue;
            }
            if (quote !== "") {
              if (character === quote) quote = "";
              continue;
            }
            if (character === "<" && index === destinationStart) {
              angleDestination = true;
              continue;
            }
            if (
              (character === '"' || character === "'") &&
              depth === 1 &&
              /\s/u.test(value[index - 1] ?? "")
            ) {
              quote = character;
              continue;
            }
            if (character === "(") depth += 1;
            if (character === ")") depth -= 1;
          }
          if (depth !== 0) add("unclosed-markdown-link");
        } else if (
          !value.endsWith("]") &&
          markdownReferenceLabel(value) === null
        ) {
          add("unclosed-markdown-link");
        }
        break;
      }
      case "html-comment":
        if (!value.endsWith("-->")) add("unclosed-html-comment");
        break;
      case "block-math": {
        const delimiter = value.startsWith("$$") ? "$$" : "\\]";
        if (!value.endsWith(delimiter) || value.length < 4)
          add("unclosed-block-math");
        break;
      }
      case "yaml-frontmatter": {
        const lines = value.trimEnd().split(/\r\n|[\r\n]/u);
        if (
          lines.length < 2 ||
          !/^(?:---|\.\.\.)[\t ]*$/u.test(lines[lines.length - 1] ?? "")
        ) {
          add("unclosed-frontmatter");
        }
        break;
      }
      case "obsidian-comment":
        if (!value.endsWith("%%") || value.length < 4)
          add("unclosed-obsidian-comment");
        break;
    }
  }

  // Closing wiki delimiters outside any protected region indicate the other
  // half of a partially accepted link. Do not inspect literal code or comments.
  let cursor = 0;
  for (const range of ranges) {
    const gap = text.slice(cursor, range.startOffset);
    for (const _match of gap.matchAll(/(?<!\\)\]\]/gu))
      add("orphan-wikilink-close");
    cursor = Math.max(cursor, range.endOffset);
  }
  for (const _match of text.slice(cursor).matchAll(/(?<!\\)\]\]/gu))
    add("orphan-wikilink-close");

  return issues;
}

export function assertValidMarkdownChange(
  originalText: string,
  proposedText: string,
) {
  const before = markdownStructureIssues(originalText);
  for (const [kind, count] of markdownStructureIssues(proposedText)) {
    if (count > (before.get(kind) ?? 0)) {
      throw new Error(
        `La proposition introduit une structure Markdown incomplète (${kind}).`,
      );
    }
  }
}
