import { diffText } from "../diff";
import type { ReviewLine, ReviewRange } from "./reviewDraft";

export type DiffDisplayMode = "words" | "lines";
export type DiffLayout = "unified" | "split";
export interface DiffSpan {
  readonly kind: "equal" | "delete" | "insert";
  readonly text: string;
}

const MAX_LINE_CELLS = 100_000;
const MAX_WORD_SPANS = 2_000;

/** Keep every UTF-16 code unit, including CRLF, lone CR and the final newline. */
export function splitDiffLines(text: string) {
  return text.match(/[^\r\n]*(?:\r\n|[\r\n])|[^\r\n]+$/g) ?? [];
}

function append(spans: DiffSpan[], kind: DiffSpan["kind"], text: string) {
  if (text.length === 0) return;
  const previous = spans[spans.length - 1];
  if (previous?.kind === kind) {
    spans[spans.length - 1] = { kind, text: previous.text + text };
  } else {
    spans.push({ kind, text });
  }
}

function coarsePresentation(original: string, proposed: string) {
  const before: DiffSpan[] = [];
  const after: DiffSpan[] = [];
  append(before, "delete", original);
  append(after, "insert", proposed);
  return { before, after };
}

function wordPresentation(original: string, proposed: string) {
  // Raw local edits, not selectable Markdown-dependent blocks. The shared
  // engine bounds its Myers trace; also bound the number of rendered runs.
  const changes = diffText(original, proposed, false);
  if (changes.length * 2 + 1 > MAX_WORD_SPANS) {
    return coarsePresentation(original, proposed);
  }
  const before: DiffSpan[] = [];
  const after: DiffSpan[] = [];
  let sourceOffset = 0;
  for (const change of changes) {
    const equal = original.slice(sourceOffset, change.sourceRange.startOffset);
    append(before, "equal", equal);
    append(after, "equal", equal);
    append(before, "delete", change.originalText);
    append(after, "insert", change.proposedText);
    sourceOffset = change.sourceRange.endOffset;
  }
  const tail = original.slice(sourceOffset);
  append(before, "equal", tail);
  append(after, "equal", tail);
  return { before, after };
}

function linePresentation(original: string, proposed: string) {
  const source = splitDiffLines(original);
  const target = splitDiffLines(proposed);
  const before: DiffSpan[] = [];
  const after: DiffSpan[] = [];
  let start = 0;
  while (
    start < source.length &&
    start < target.length &&
    source[start] === target[start]
  ) {
    start += 1;
  }
  let sourceEnd = source.length;
  let targetEnd = target.length;
  while (
    sourceEnd > start &&
    targetEnd > start &&
    source[sourceEnd - 1] === target[targetEnd - 1]
  ) {
    sourceEnd -= 1;
    targetEnd -= 1;
  }
  const prefix = source.slice(0, start).join("");
  append(before, "equal", prefix);
  append(after, "equal", prefix);

  const rows = sourceEnd - start;
  const columns = targetEnd - start;
  const width = columns + 1;
  // Compare complete lines, rather than widening word edits: dense reorderings
  // often share words while moving entire lines. LCS memory/work is bounded.
  if ((rows + 1) * width > MAX_LINE_CELLS || rows === 0 || columns === 0) {
    append(before, "delete", source.slice(start, sourceEnd).join(""));
    append(after, "insert", target.slice(start, targetEnd).join(""));
  } else {
    const lengths = new Uint32Array((rows + 1) * width);
    for (let row = rows - 1; row >= 0; row -= 1) {
      for (let column = columns - 1; column >= 0; column -= 1) {
        lengths[row * width + column] =
          source[start + row] === target[start + column]
            ? 1 + lengths[(row + 1) * width + column + 1]!
            : Math.max(
                lengths[(row + 1) * width + column]!,
                lengths[row * width + column + 1]!,
              );
      }
    }
    let row = 0;
    let column = 0;
    while (row < rows || column < columns) {
      if (
        row < rows &&
        column < columns &&
        source[start + row] === target[start + column]
      ) {
        append(before, "equal", source[start + row]!);
        append(after, "equal", target[start + column]!);
        row += 1;
        column += 1;
      } else if (
        row < rows &&
        (column === columns ||
          lengths[(row + 1) * width + column]! >=
            lengths[row * width + column + 1]!)
      ) {
        append(before, "delete", source[start + row]!);
        row += 1;
      } else {
        append(after, "insert", target[start + column]!);
        column += 1;
      }
    }
  }
  const suffix = source.slice(sourceEnd).join("");
  append(before, "equal", suffix);
  append(after, "equal", suffix);
  return { before, after };
}

/** Presentation only: does not change selectable block IDs or patch ranges. */
export function presentDiff(
  original: string,
  proposed: string,
  mode: DiffDisplayMode,
) {
  return mode === "lines"
    ? linePresentation(original, proposed)
    : wordPresentation(original, proposed);
}

/** All untrusted content is text; markers/labels are outside source spans. */
export function appendDiffPanel(
  container: HTMLElement,
  title: string,
  marker: string,
  spans: readonly DiffSpan[],
  mode: DiffDisplayMode,
) {
  const panel = document.createElement("section");
  panel.className = "marge-diff-panel";
  const heading = document.createElement("h3");
  heading.textContent = `${marker} ${title}`;
  panel.append(heading);
  const content = document.createElement("pre");
  content.className = `marge-diff-text marge-diff-${mode}`;
  for (const span of spans) {
    const run = document.createElement("span");
    run.className = `marge-diff-run marge-diff-${span.kind}`;
    if (span.kind !== "equal") {
      const label = document.createElement("span");
      label.className = "marge-diff-label";
      label.textContent = span.kind === "delete" ? "[Supprimé]" : "[Ajouté]";
      run.append(label);
    }
    if (mode === "lines") {
      const prefix = document.createElement("span");
      prefix.className = "marge-diff-prefix";
      prefix.setAttribute("aria-hidden", "true");
      const symbol =
        span.kind === "delete" ? "−" : span.kind === "insert" ? "+" : " ";
      prefix.textContent = splitDiffLines(span.text)
        .map(() => symbol)
        .join("\n");
      run.append(prefix);
    }
    const text = document.createElement(
      span.kind === "delete" ? "del" : span.kind === "insert" ? "ins" : "span",
    );
    text.className = "marge-diff-source";
    text.textContent = span.text;
    run.append(text);
    content.append(run);
  }
  panel.append(content);
  if (spans.length === 0) {
    const empty = document.createElement("p");
    empty.className = "marge-diff-empty";
    empty.textContent = "∅ (vide)";
    panel.append(empty);
  }
  container.append(panel);
}

type DiffSide = "before" | "after";

// DOM size stays linear in source lines; expensive inline comparisons and the
// number of extra word runs have a shared budget across the entire note.
const MAX_INLINE_PAIRS = 64;
const MAX_INLINE_LINE_LENGTH = 4_000;
const MAX_INLINE_CHARACTERS = 100_000;

export interface GitHubDiffOptions {
  beforeStart?: number;
  afterStart?: number;
  foldContext?: number;
  expandedContext?: Set<string>;
  interactions?: {
    ranges: readonly ReviewRange[];
    activate(id: string, anchor: HTMLElement): void;
    activateLine?(line: ReviewLine, anchor: HTMLElement): void;
  };
}

/**
 * GitHub-style presentation only. Equal unified lines have one visible source
 * and a hidden after copy, so each side can be reconstructed independently by
 * concatenating `.marge-diff-source[data-side="before"]` textContent (or after).
 * Gutters, empty cells and newline annotations never contain source spans.
 */
export function appendGitHubDiff(
  container: HTMLElement,
  original: string,
  proposed: string,
  mode: DiffDisplayMode,
  layout: DiffLayout = "unified",
  options?: GitHubDiffOptions,
) {
  const doc = container.ownerDocument;
  const section = doc.createElement("section");
  section.className = `marge-github-diff marge-diff-${layout} marge-diff-${mode}`;
  section.setAttribute("aria-label", "Comparaison avant / après");
  const heading = doc.createElement("h3");
  heading.textContent =
    layout === "split"
      ? "Avant / Après : comparaison côte à côte"
      : "Avant / Après : comparaison unifiée";
  section.append(heading);
  const table = doc.createElement("div");
  table.className = "marge-diff-table";
  table.setAttribute("role", "table");
  table.setAttribute("aria-label", heading.textContent);
  if (layout === "split") {
    const labels = doc.createElement("div");
    labels.className = "marge-diff-column-labels";
    labels.setAttribute("aria-hidden", "true");
    for (const title of ["Avant", "Après"]) {
      const label = doc.createElement("span");
      label.textContent = title;
      labels.append(label);
    }
    section.append(labels);
  }
  section.tabIndex = 0;
  section.append(table);
  let rowTarget = table;
  const seenRanges = new Set<string>();
  // Whitespace-only deletions are already visible on the removed side; they
  // have no added text to mark. Keep them in the draft and acceptance state.
  const interactionRanges = (options?.interactions?.ranges ?? []).filter(
    (range) =>
      !(
        range.selected &&
        range.startOffset === range.endOffset &&
        /^\s+$/.test(range.originalText ?? "")
      ),
  );

  // Always use the same bounded line LCS for alignment, including in words
  // mode. Word comparisons only decorate paired changed lines, never move rows.
  const alignment = presentDiff(original, proposed, "lines");
  const numberedLines = (spans: readonly DiffSpan[], start: number) => {
    let number = start;
    let offset = 0;
    const lines = [];
    for (const span of spans) {
      for (const text of splitDiffLines(span.text)) {
        lines.push({ text, kind: span.kind, number: number++, offset });
        offset += text.length;
      }
    }
    return lines;
  };
  const before = numberedLines(alignment.before, options?.beforeStart ?? 1);
  const after = numberedLines(alignment.after, options?.afterStart ?? 1);
  const largestNumber = Math.max(
    before[before.length - 1]?.number ?? 1,
    after[after.length - 1]?.number ?? 1,
  );
  section.style.setProperty(
    "--marge-line-digits",
    String(String(largestNumber).length),
  );
  type Line = (typeof before)[number];
  let inlinePairs = MAX_INLINE_PAIRS;
  let inlineCharacters = MAX_INLINE_CHARACTERS;
  let inlineSpans = MAX_WORD_SPANS;

  function runsFor(left?: Line, right?: Line) {
    const coarse = coarsePresentation(left?.text ?? "", right?.text ?? "");
    if (!left || !right || mode !== "words") return coarse;
    const length = left.text.length + right.text.length;
    if (
      inlinePairs === 0 ||
      inlineSpans === 0 ||
      length > MAX_INLINE_LINE_LENGTH ||
      length > inlineCharacters
    )
      return coarse;
    inlinePairs -= 1;
    inlineCharacters -= length;
    const result = presentDiff(left.text, right.text, "words");
    const count = result.before.length + result.after.length;
    if (count > inlineSpans) {
      inlineSpans = 0;
      return coarse;
    }
    inlineSpans -= count;
    return result;
  }

  function createRow(kind: DiffSpan["kind"] | "replace") {
    const row = doc.createElement("div");
    row.className = "marge-diff-row";
    row.dataset.kind = kind;
    row.setAttribute("role", "row");
    row.setAttribute(
      "aria-label",
      {
        equal: "Ligne inchangée",
        delete: "Ligne supprimée",
        insert: "Ligne ajoutée",
        replace: "Ligne remplacée",
      }[kind],
    );
    rowTarget.append(row);
    return row;
  }

  function appendGutter(
    row: HTMLElement,
    left: Line | undefined,
    right: Line | undefined,
    kind: DiffSpan["kind"],
    side?: DiffSide,
  ) {
    const gutter = doc.createElement("div");
    gutter.className = "marge-diff-gutter";
    gutter.dataset.kind = kind;
    gutter.setAttribute("role", "cell");
    if (side) gutter.dataset.side = side;
    if (!left && !right) gutter.classList.add("marge-diff-empty");
    for (const numberSide of ["before", "after"] as const) {
      if (side && side !== numberSide) continue;
      const line = numberSide === "before" ? left : right;
      const number = doc.createElement("span");
      number.className = "marge-diff-number";
      number.dataset.side = numberSide;
      // Unified rows share one visible number column; keep both coordinates for accessibility and source bookkeeping.
      number.dataset.visible = String(
        side !== undefined || numberSide === (right ? "after" : "before"),
      );
      number.textContent = line ? String(line.number) : "";
      number.setAttribute(
        "aria-label",
        `${numberSide === "before" ? "Avant" : "Après"} : ${line ? `ligne ${line.number}` : "aucune ligne"}`,
      );
      gutter.append(number);
    }
    const sign = doc.createElement("span");
    sign.className = "marge-diff-sign";
    sign.textContent = kind === "delete" ? "−" : kind === "insert" ? "+" : " ";
    sign.setAttribute("aria-hidden", "true");
    gutter.append(sign);
    row.append(gutter);
  }

  function appendSource(
    code: HTMLElement,
    spans: readonly DiffSpan[],
    side: DiffSide,
    hidden = false,
    startOffset = 0,
    emptyControls: readonly { range: ReviewRange; offset: number }[] = [],
  ) {
    let offset = startOffset;
    for (const span of spans) {
      const ranges =
        side === "after" && !hidden
          ? interactionRanges.filter(
              (range) =>
                range.startOffset !== range.endOffset &&
                range.startOffset < offset + span.text.length &&
                range.endOffset > offset,
            )
          : [];
      const boundaries = [
        ...new Set([
          offset,
          offset + span.text.length,
          ...emptyControls
            .filter(
              (entry) =>
                entry.offset >= offset &&
                entry.offset <= offset + span.text.length,
            )
            .map((entry) => entry.offset),
          ...ranges.flatMap((range) => [
            Math.max(offset, range.startOffset),
            Math.min(offset + span.text.length, range.endOffset),
          ]),
        ]),
      ].sort((a, b) => a - b);
      for (let index = 0; index < boundaries.length - 1; index++) {
        const from = boundaries[index]!;
        const to = boundaries[index + 1]!;
        for (const entry of emptyControls)
          if (entry.offset === from && !seenRanges.has(entry.range.id))
            appendEmptyControl(code, entry.range);
        const range = ranges.find(
          (entry) => entry.startOffset < to && entry.endOffset > from,
        );
        const source = doc.createElement(
          range?.selected
            ? "ins"
            : span.kind === "delete"
              ? "del"
              : span.kind === "insert"
                ? "ins"
                : "span",
        );
        source.className = "marge-diff-source";
        source.dataset.side = side;
        if (mode === "words" && span.kind !== "equal")
          source.classList.add(
            span.kind === "delete"
              ? "marge-diff-word-removed"
              : "marge-diff-word-added",
          );
        source.textContent = span.text.slice(from - offset, to - offset);
        if (hidden) {
          source.hidden = true;
          source.setAttribute("aria-hidden", "true");
        }
        if (range) {
          source.classList.add("marge-review-change");
          source.dataset.changeId = range.id;
          source.dataset.selected = String(range.selected);
          source.tabIndex = 0;
          source.setAttribute("role", "button");
          source.setAttribute(
            "aria-label",
            `${range.selected ? "Modifier la correction" : "Rétablir ou modifier la correction ignorée"} : ${source.textContent}`,
          );
          source.title = "Cliquer pour modifier ou annuler cette correction";
          if (source.textContent?.trim() === "")
            source.classList.add("marge-review-whitespace");
          source.addEventListener("click", () =>
            options?.interactions?.activate(range.id, source),
          );
          source.addEventListener("keydown", (event) => {
            if (
              (event as KeyboardEvent).key === "Enter" ||
              (event as KeyboardEvent).key === " "
            ) {
              event.preventDefault();
              options?.interactions?.activate(range.id, source);
            }
          });
          seenRanges.add(range.id);
        }
        code.append(source);
      }
      offset += span.text.length;
      for (const entry of emptyControls)
        if (entry.offset === offset && !seenRanges.has(entry.range.id))
          appendEmptyControl(code, entry.range);
    }
  }

  function appendEmptyControl(parent: HTMLElement, range: ReviewRange) {
    const control = doc.createElement("button");
    control.type = "button";
    control.className = "marge-review-empty-change";
    control.dataset.changeId = range.id;
    control.dataset.selected = String(range.selected);
    const label = range.selected
      ? "Suppression : modifier"
      : "Ajout ignoré : rétablir";
    control.setAttribute("aria-label", label);
    control.title = label;
    const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("aria-hidden", "true");
    icon.setAttribute("fill", "none");
    icon.setAttribute("stroke", "currentColor");
    icon.setAttribute("stroke-width", "2");
    icon.setAttribute("stroke-linecap", "round");
    const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", range.selected ? "M5 12h14" : "M5 12h14M12 5v14");
    icon.append(path);
    control.append(icon);
    control.addEventListener("click", () =>
      options?.interactions?.activate(range.id, control),
    );
    parent.append(control);
    seenRanges.add(range.id);
  }

  function appendCode(
    row: HTMLElement,
    line: Line | undefined,
    side: DiffSide,
    spans: readonly DiffSpan[],
    equalAfter?: Line,
  ) {
    const code = doc.createElement("pre");
    code.className = "marge-diff-code";
    code.setAttribute("role", "cell");
    // In unified context the code contains both sides; side belongs on sources.
    if (!equalAfter) code.dataset.side = side;
    code.dataset.kind = line?.kind ?? "equal";
    if (!line) {
      code.classList.add("marge-diff-empty");
      code.setAttribute("aria-label", "Aucune ligne");
    } else {
      const ending = line.text.endsWith("\r\n")
        ? "CRLF"
        : line.text.endsWith("\r")
          ? "CR"
          : line.text.endsWith("\n")
            ? "LF"
            : "sans saut de ligne final";
      code.title = `${side === "before" ? "Avant" : "Après"} : ligne ${line.number}, ${ending}`;
      // Place zero-length corrections on their line, before its ending. In
      // particular, a deletion at EOF must not become a control below the table.
      const contentEnd =
        line.offset + line.text.replace(/\r\n$|[\r\n]$/, "").length;
      const lineEnd = line.offset + line.text.length;
      const emptyControls =
        side === "after"
          ? interactionRanges
              .filter(
                (range) =>
                  range.startOffset === range.endOffset &&
                  range.startOffset >= line.offset &&
                  (range.startOffset < lineEnd ||
                    (range.startOffset === lineEnd &&
                      lineEnd === proposed.length)),
              )
              .map((range) => ({
                range,
                offset: Math.min(range.startOffset, contentEnd),
              }))
          : [];
      appendSource(code, spans, side, false, line.offset, emptyControls);
      if (equalAfter)
        appendSource(
          code,
          [{ kind: "equal", text: equalAfter.text }],
          side === "before" ? "after" : "before",
          true,
        );
    }
    row.append(code);
    const activateLine = options?.interactions?.activateLine;
    if (line && side === "after" && line.kind === "insert" && activateLine) {
      const target = {
        startOffset: line.offset,
        endOffset: line.offset + line.text.length,
      };
      code.classList.add("marge-review-line");
      code.dataset.lineStart = String(target.startOffset);
      code.tabIndex = 0;
      code.setAttribute("aria-label", `Actions de la ligne ${line.number}`);
      code.setAttribute("aria-haspopup", "dialog");
      const click = (event: Event) => {
        if ((event.target as Element).closest("[data-change-id]")) return;
        activateLine(target, code);
      };
      code.addEventListener("click", click);
      const gutter = code.previousElementSibling;
      gutter?.classList.add("marge-review-line");
      gutter?.addEventListener("click", click);
      code.addEventListener("keydown", (event) => {
        if (event.target !== code || event.isComposing) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          activateLine(target, code);
        }
      });
    }
  }

  const hasControl = (line: Line) =>
    interactionRanges.some((range) =>
      range.startOffset === range.endOffset
        ? range.startOffset >= line.offset &&
          range.startOffset <= line.offset + line.text.length
        : range.startOffset < line.offset + line.text.length &&
          range.endOffset > line.offset,
    );

  function appendEqual(left: Line, right: Line) {
    const row = createRow("equal");
    appendGutter(
      row,
      left,
      right,
      "equal",
      layout === "split" ? "before" : undefined,
    );
    const showAfter = layout === "unified" && hasControl(right);
    appendCode(
      row,
      showAfter ? right : left,
      showAfter ? "after" : "before",
      [{ kind: "equal", text: showAfter ? right.text : left.text }],
      layout === "unified" ? (showAfter ? left : right) : undefined,
    );
    if (layout === "split") {
      appendGutter(row, left, right, "equal", "after");
      appendCode(row, right, "after", [{ kind: "equal", text: right.text }]);
    }
  }

  let hadChanges = false;
  const pendingEqual: { left: Line; right: Line }[] = [];
  function flushEqual(tail: boolean) {
    const lines = pendingEqual.splice(0);
    const context = options?.foldContext;
    if (context === undefined) {
      for (const { left, right } of lines) appendEqual(left, right);
      return;
    }
    const prefix = hadChanges ? Math.min(context, lines.length) : 0;
    const suffix = tail ? 0 : Math.min(context, lines.length - prefix);
    if (lines.length <= prefix + suffix) {
      for (const { left, right } of lines) appendEqual(left, right);
      return;
    }
    for (const { left, right } of lines.slice(0, prefix))
      appendEqual(left, right);
    const folded = lines.slice(prefix, lines.length - suffix);
    const fold = doc.createElement("div");
    fold.className = "marge-diff-context-fold";
    const button = doc.createElement("button");
    button.type = "button";
    const region = doc.createElement("div");
    region.className = "marge-diff-context-lines";
    region.setAttribute("role", "rowgroup");
    const key = `${folded[0]!.left.number}-${folded[folded.length - 1]!.left.number}`;
    let rendered = false;
    let expanded = options?.expandedContext?.has(key) ?? false;
    const update = () => {
      region.hidden = !expanded;
      button.setAttribute("aria-expanded", String(expanded));
      button.textContent = `${expanded ? "Replier" : "Afficher"} ${folded.length} ligne${folded.length > 1 ? "s" : ""} inchangée${folded.length > 1 ? "s" : ""}`;
      if (expanded && !rendered) {
        const previousTarget = rowTarget;
        rowTarget = region;
        for (const { left, right } of folded) appendEqual(left, right);
        rowTarget = previousTarget;
        rendered = true;
      }
    };
    button.addEventListener("click", () => {
      expanded = !expanded;
      if (expanded) options?.expandedContext?.add(key);
      else options?.expandedContext?.delete(key);
      update();
    });
    fold.append(button, region);
    table.append(fold);
    update();
    for (const { left, right } of lines.slice(lines.length - suffix))
      appendEqual(left, right);
  }

  let leftIndex = 0;
  let rightIndex = 0;
  while (leftIndex < before.length || rightIndex < after.length) {
    const left = before[leftIndex];
    const right = after[rightIndex];
    if (left?.kind === "equal" && right?.kind === "equal") {
      if (hasControl(right)) {
        flushEqual(false);
        appendEqual(left, right);
        hadChanges = true;
      } else pendingEqual.push({ left, right });
      leftIndex += 1;
      rightIndex += 1;
      continue;
    }
    flushEqual(false);
    hadChanges = true;
    const leftStart = leftIndex;
    const rightStart = rightIndex;
    while (before[leftIndex]?.kind === "delete") leftIndex += 1;
    while (after[rightIndex]?.kind === "insert") rightIndex += 1;
    const deleted = before.slice(leftStart, leftIndex);
    const inserted = after.slice(rightStart, rightIndex);
    const pairs = Array.from(
      { length: Math.max(deleted.length, inserted.length) },
      (_, index) => runsFor(deleted[index], inserted[index]),
    );
    if (layout === "unified") {
      // GitHub order within each hunk: all removals, then all additions.
      for (let index = 0; index < deleted.length; index += 1) {
        const row = createRow("delete");
        appendGutter(row, deleted[index], undefined, "delete");
        appendCode(row, deleted[index], "before", pairs[index]!.before);
      }
      for (let index = 0; index < inserted.length; index += 1) {
        const row = createRow("insert");
        appendGutter(row, undefined, inserted[index], "insert");
        appendCode(row, inserted[index], "after", pairs[index]!.after);
      }
    } else {
      for (let index = 0; index < pairs.length; index += 1) {
        const leftLine = deleted[index];
        const rightLine = inserted[index];
        const row = createRow(
          leftLine && rightLine ? "replace" : leftLine ? "delete" : "insert",
        );
        appendGutter(
          row,
          leftLine,
          undefined,
          leftLine ? "delete" : "equal",
          "before",
        );
        appendCode(row, leftLine, "before", pairs[index]!.before);
        appendGutter(
          row,
          undefined,
          rightLine,
          rightLine ? "insert" : "equal",
          "after",
        );
        appendCode(row, rightLine, "after", pairs[index]!.after);
      }
    }
  }
  flushEqual(true);
  for (const range of interactionRanges) {
    if (!seenRanges.has(range.id)) {
      // If the draft is entirely empty, attach the action to its deleted line.
      const code = table.querySelector<HTMLElement>(".marge-diff-code");
      if (code) {
        const anchor = doc.createElement("span");
        appendEmptyControl(anchor, range);
        code.prepend(anchor);
      } else appendEmptyControl(section, range);
    }
  }
  if (before.length === 0 && after.length === 0) {
    const empty = doc.createElement("p");
    empty.className = "marge-diff-empty";
    empty.textContent = "∅ (avant et après vides)";
    section.append(empty);
  }
  container.append(section);
}
