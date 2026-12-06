import type { ProtectedMarkdownRange } from "../markdown/protection";
import type { MarkdownContext } from "../markdown/selectionBoundary";
import type {
  EditorialOperation,
  EditorialScope,
  InterventionLevel,
  TextRange,
} from "./editorial";

export type ChangeKind = "insert" | "delete" | "replace";

/**
 * A selectable unit. Local proposals merge dependent Markdown edits into one block;
 * arbitrary external blocks are rechecked for dependencies before partial acceptance.
 */
export interface ProposedChangeBlock {
  readonly id: string;
  readonly kind: ChangeKind;
  /** Range relative to originalText in the containing proposal. */
  readonly sourceRange: TextRange;
  readonly originalText: string;
  readonly proposedText: string;
}

export interface StructuredProposal {
  /** Local-only surroundings of the scope; never sent in model requests. */
  readonly markdownContext?: MarkdownContext;
  readonly id: string;
  readonly noteId: string;
  readonly sourceFingerprint: string;
  readonly scope: EditorialScope;
  readonly operation: EditorialOperation;
  readonly interventionLevel: InterventionLevel;
  readonly originalText: string;
  readonly proposedText: string;
  readonly changes: readonly ProposedChangeBlock[];
  readonly warnings: readonly string[];
  /** Protected ranges in the scoped originalText, supplied from full-note context. */
  readonly protectedMarkdownRanges?: readonly ProtectedMarkdownRange[];
  readonly allowProtectedMarkdownChanges?: boolean;
  /** Generation-time length ceiling, measured in Unicode code points. */
  readonly maxProposedCharacters?: number;
}

export interface PatchHunk {
  readonly changeBlockId: string;
  /** Range relative to the source note, before any hunk is applied. */
  readonly sourceRange: TextRange;
  readonly expectedText: string;
  readonly replacementText: string;
}

/**
 * A patch carries every value needed to reject stale or ambiguous writes.
 * Its hunks represent only the change blocks explicitly accepted by the user.
 */
export interface ValidatablePatch {
  readonly proposalId: string;
  readonly noteId: string;
  readonly sourceFingerprint: string;
  readonly scope: EditorialScope;
  readonly hunks: readonly PatchHunk[];
  /** Preserve the generation-time consent when rechecking the final full note. */
  readonly enforceMarkdownProtection?: boolean;
  readonly allowProtectedMarkdownChanges?: boolean;
  readonly allowNewProtectedRegions?: boolean;
  readonly maxProposedCharacters?: number;
}
