import { proposalToPatch } from "../apply";
import type { ProtectedMarkdownRange } from "../markdown/protection";
import { diffText } from "../diff";
import {
  separateSelectionContinuation,
  type MarkdownContext,
} from "../markdown/selectionBoundary";
import type {
  EditorialOperation,
  EditorialScope,
  InterventionLevel,
  StructuredProposal,
} from "../types";

export interface StructuredProposalInput {
  readonly markdownContext?: MarkdownContext;
  readonly id: string;
  readonly noteId: string;
  readonly sourceFingerprint: string;
  readonly scope: EditorialScope;
  readonly operation: EditorialOperation;
  readonly interventionLevel: InterventionLevel;
  readonly originalText: string;
  readonly proposedText: string;
  readonly warnings?: readonly string[];
  readonly protectedMarkdownRanges?: readonly ProtectedMarkdownRange[];
  readonly allowProtectedMarkdownChanges?: boolean;
}

/** Creates the immutable proposal consumed by the diff UI and patch engine. */
export function createStructuredProposal(
  input: StructuredProposalInput,
): StructuredProposal {
  const proposedText = separateSelectionContinuation(input, input.proposedText);
  const proposal = {
    id: input.id,
    noteId: input.noteId,
    sourceFingerprint: input.sourceFingerprint,
    scope: input.scope,
    operation: input.operation,
    interventionLevel: input.interventionLevel,
    originalText: input.originalText,
    proposedText,
    changes: diffText(input.originalText, proposedText),
    ...(input.markdownContext
      ? { markdownContext: { ...input.markdownContext } }
      : {}),
    warnings: input.warnings === undefined ? [] : [...input.warnings],
    ...(input.protectedMarkdownRanges !== undefined
      ? {
          protectedMarkdownRanges: input.protectedMarkdownRanges.map(
            (range) => ({ ...range }),
          ),
          allowProtectedMarkdownChanges:
            input.allowProtectedMarkdownChanges === true,
        }
      : {}),
  };
  // Validate the complete proposal before exposing independently selectable blocks.
  proposalToPatch(proposal, []);
  return proposal;
}

export { diffText } from "../diff";
