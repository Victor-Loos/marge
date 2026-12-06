import { parseFrontMatterAliases, type App } from "obsidian";
import {
  selectInternalLinkCandidates,
  validateInternalLinkProposal,
  type InternalLinkCandidate,
} from "../internal-links";
import {
  findProtectedMarkdownRanges,
  type ProtectedMarkdownRange,
} from "../markdown";

export function collectInternalLinkCandidates(
  app: App,
  originalText: string,
  sourceNotePath: string,
  protectedRanges: readonly ProtectedMarkdownRange[],
) {
  const notes = app.vault.getMarkdownFiles().map((file) => ({
    path: file.path,
    aliases:
      parseFrontMatterAliases(
        app.metadataCache.getFileCache(file)?.frontmatter ?? null,
      ) ?? [],
  }));
  return selectInternalLinkCandidates(
    notes,
    originalText,
    sourceNotePath,
    40,
    protectedRanges,
    (path) =>
      app.metadataCache.getFirstLinkpathDest(path, sourceNotePath)
        ?.path === `${path}.md`,
  );
}

/** Last synchronous check immediately before the editor transaction. */
export function assertCurrentLinkTargets(
  app: App,
  originalText: string,
  proposedText: string,
  sourceNotePath: string,
  candidates: readonly InternalLinkCandidate[],
) {
  validateInternalLinkProposal(originalText, proposedText, candidates);
  const countTargets = (text: string) => {
    const counts = new Map<string, number>();
    for (const range of findProtectedMarkdownRanges(text)) {
      if (range.kind !== "wikilink") continue;
      const path = text
        .slice(range.startOffset + 2, range.endOffset - 2)
        .split("|")[0];
      if (path !== undefined) counts.set(path, (counts.get(path) ?? 0) + 1);
    }
    return counts;
  };
  const before = countTargets(originalText);
  const after = countTargets(proposedText);
  for (const candidate of candidates) {
    if ((after.get(candidate.path) ?? 0) <= (before.get(candidate.path) ?? 0))
      continue;
    const expectedPath = `${candidate.path}.md`;
    const file = app.vault.getFileByPath(expectedPath);
    const resolved = app.metadataCache.getFirstLinkpathDest(
      candidate.path,
      sourceNotePath,
    );
    if (!file || resolved?.path !== expectedPath) {
      throw new Error(
        `La cible « ${candidate.path} » a été supprimée, déplacée ou est devenue ambiguë. Régénérez la proposition.`,
      );
    }
  }
}
