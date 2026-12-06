import { proposalToPatch } from "../apply";
import { createStructuredProposal } from "./index";
import type { StructuredProposal } from "../types";

/** Rebuild edits locally; never accept replacement scope, permissions or fingerprints from the UI. */
export function createReviewedProposal(
  source: StructuredProposal,
  proposedText: string,
): StructuredProposal {
  const reviewed = {
    ...createStructuredProposal({ ...source, proposedText }),
    ...(source.maxProposedCharacters !== undefined
      ? { maxProposedCharacters: source.maxProposedCharacters }
      : {}),
  };
  proposalToPatch(
    reviewed,
    reviewed.changes.map(({ id }) => id),
  );
  return reviewed;
}
