import { assertProtectedMarkdownUnchanged } from "../markdown/preservation";
import {
  findProtectedMarkdownRanges,
  isProtectedMarkdownRange,
  type ProtectedMarkdownRange,
} from "../markdown/protection";

export interface InternalLinkCandidate {
  readonly path: string;
  readonly aliases?: readonly string[];
}

function basename(path: string) {
  return path.slice(path.lastIndexOf("/") + 1);
}

// No escaping scheme is assumed for Obsidian target delimiters. Fail closed.
function isCanonicalPath(path: string) {
  return (
    path.length > 0 &&
    !/[\[\]|#^\\\u0000-\u001f\u007f\u2028\u2029]/u.test(path) &&
    !/\.md$/iu.test(path) &&
    !/^[a-z]:/iu.test(path) &&
    path
      .split("/")
      .every(
        (part) =>
          part !== "" && part !== "." && part !== ".." && part.trim() === part,
      )
  );
}

function normalizeConcept(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function conceptPattern(concept: string) {
  const normalized = normalizeConcept(concept.trim());
  if (!/[\p{L}\p{N}]/u.test(normalized)) return null;
  const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `(?<![\\p{L}\\p{N}\\p{M}_])${escaped}(?![\\p{L}\\p{N}\\p{M}_])`,
    "u",
  );
}

function linkedTarget(raw: string, kind: string) {
  let target: string | undefined;
  if (kind === "wikilink" || kind === "embed") {
    if (!raw.endsWith("]]")) return null;
    target = raw.slice(kind === "embed" ? 3 : 2, -2).split("|")[0];
  } else if (kind === "markdown-link") {
    // Local inline Markdown links only; reference definitions need a resolver.
    const destination =
      /\]\((?:<([^<>]+)>|([^\s<>]+))(?:\s+["'][^]*["'])?\)$/u.exec(raw);
    target = destination?.[1] ?? destination?.[2];
    if (target === undefined || /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(target)) {
      return null;
    }
    try {
      target = decodeURIComponent(target).replace(/\\([\\()[\]<>])/gu, "$1");
    } catch {
      return null;
    }
  }
  if (target === undefined) return null;
  return target.split(/[#^]/u)[0]?.replace(/\.md$/iu, "") ?? null;
}

function relativeMarkdownTarget(target: string, sourceNotePath: string) {
  const parts = target.startsWith("/")
    ? []
    : sourceNotePath.split("/").slice(0, -1);
  for (const part of target.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

/** Only names/alias metadata are used; never reads note contents or the vault. */
export function selectInternalLinkCandidates(
  noteFiles: readonly { path: string; aliases?: readonly string[] }[],
  originalText: string,
  sourceNotePath: string,
  maxCandidates = 40,
  protectedRanges: readonly ProtectedMarkdownRange[] = findProtectedMarkdownRanges(
    originalText,
  ),
  isResolvable: (path: string) => boolean = () => true,
) {
  const limit = Number.isNaN(maxCandidates)
    ? 0
    : Math.max(0, Math.min(40, Math.floor(maxCandidates)));
  if (limit === 0) return [];

  const prose: string[] = [];
  const linkedTargets = new Set<string>();
  let cursor = 0;
  for (const range of protectedRanges) {
    prose.push(normalizeConcept(originalText.slice(cursor, range.startOffset)));
    const target = linkedTarget(
      originalText.slice(range.startOffset, range.endOffset),
      range.kind,
    );
    if (target) {
      linkedTargets.add(target);
      if (range.kind === "markdown-link") {
        const relative = relativeMarkdownTarget(target, sourceNotePath);
        if (relative) linkedTargets.add(relative);
      }
    }
    cursor = range.endOffset;
  }
  prose.push(normalizeConcept(originalText.slice(cursor)));

  const source = sourceNotePath.replace(/\.md$/iu, "");
  const catalog = new Map<string, Set<string>>();
  for (const note of noteFiles) {
    if (!/\.md$/iu.test(note.path)) continue;
    const path = note.path.replace(/\.md$/iu, "");
    if (!isCanonicalPath(path) || path === source) continue;
    const aliases = catalog.get(path) ?? new Set<string>();
    for (const alias of note.aliases ?? []) {
      if (alias.trim() !== "") aliases.add(alias);
    }
    catalog.set(path, aliases);
  }

  const candidates: InternalLinkCandidate[] = [];
  for (const path of [...catalog.keys()].sort(compareText)) {
    const aliases = [...catalog.get(path)!].sort(compareText);
    const concepts = [basename(path), ...aliases];
    // A full path resolves exactly; a bare title/alias conservatively excludes
    // all matching notes when the link is ambiguous.
    if (
      linkedTargets.has(path) ||
      [...linkedTargets].some(
        (target) => !target.includes("/") && concepts.includes(target),
      )
    )
      continue;
    const matchesProse = (concept: string) => {
      const pattern = conceptPattern(concept);
      return pattern !== null && prose.some((part) => pattern.test(part));
    };
    const relevantAliases = aliases.filter(matchesProse);
    if (!matchesProse(basename(path)) && relevantAliases.length === 0) continue;
    // Discard invalid resolutions before consuming the bounded candidate budget.
    if (!isResolvable(path)) continue;
    // Only aliases actually encountered in the target prose are needed by the API.
    candidates.push(
      relevantAliases.length > 0
        ? { path, aliases: relevantAliases }
        : { path },
    );
    if (candidates.length === limit) break;
  }
  return candidates;
}

function newLink(raw: string, targets: ReadonlySet<string>) {
  const match = /^\[\[([^\[\]|\r\n]+)(?:\|([^\[\]|\r\n]+))?\]\]$/u.exec(raw);
  const target = match?.[1];
  if (
    target === undefined ||
    !isCanonicalPath(target) ||
    !targets.has(target)
  ) {
    throw new Error(
      "La cible du nouveau wikilink est absente du catalogue ou invalide.",
    );
  }
  return match?.[2] ?? basename(target);
}

/** Allows only wrapping exact source substrings, preserving all existing syntax. */
export function validateInternalLinkProposal(
  originalText: string,
  proposedText: string,
  candidates: readonly InternalLinkCandidate[],
) {
  if (originalText === proposedText) return;
  const targets = new Set(
    candidates
      .filter(({ path }) => isCanonicalPath(path))
      .map(({ path }) => path),
  );
  const sourceRanges = findProtectedMarkdownRanges(originalText);
  const proposedRanges = findProtectedMarkdownRanges(proposedText);
  let sourceCursor = 0;
  let proposedCursor = 0;
  let unlinkedText = "";

  function consumeProse(text: string) {
    const endOffset = sourceCursor + text.length;
    if (
      originalText.slice(sourceCursor, endOffset) !== text ||
      isProtectedMarkdownRange(
        { startOffset: sourceCursor, endOffset },
        sourceRanges,
      )
    ) {
      throw new Error(
        "La proposition modifie la prose ou une structure Markdown existante.",
      );
    }
    sourceCursor = endOffset;
    unlinkedText += text;
  }

  for (const range of proposedRanges) {
    consumeProse(proposedText.slice(proposedCursor, range.startOffset));
    const raw = proposedText.slice(range.startOffset, range.endOffset);
    const existing = sourceRanges.some(
      (source) =>
        source.startOffset === sourceCursor &&
        source.endOffset === sourceCursor + raw.length &&
        source.kind === range.kind &&
        originalText.slice(source.startOffset, source.endOffset) === raw,
    );
    if (existing) {
      sourceCursor += raw.length;
      unlinkedText += raw;
    } else {
      if (range.kind !== "wikilink") {
        throw new Error(
          "Ajout ou modification d’un embed ou d’une zone Markdown protégée.",
        );
      }
      consumeProse(newLink(raw, targets));
    }
    proposedCursor = range.endOffset;
  }
  consumeProse(proposedText.slice(proposedCursor));
  if (sourceCursor !== originalText.length || unlinkedText !== originalText) {
    throw new Error(
      "Seul l’enrobage du texte original par de nouveaux wikilinks est autorisé.",
    );
  }
  // Keep the shared preservation guard as a second, independent safety check.
  assertProtectedMarkdownUnchanged(
    originalText,
    proposedText,
    sourceRanges,
    true,
  );
}
