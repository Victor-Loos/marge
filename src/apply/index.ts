import { dependentChangeGroups } from "../diff";
import { assertValidMarkdownChange } from "../markdown/validation";
import { assertProtectedMarkdownUnchanged } from "../markdown/preservation";
import { findProtectedMarkdownRanges } from "../markdown/protection";
import { separateSelectionContinuation } from "../markdown/selectionBoundary";
import type {
  PatchHunk,
  ProposedChangeBlock,
  StructuredProposal,
  ValidatablePatch,
} from "../types";

export type PatchConflictCode =
  | "stale-source"
  | "invalid-range"
  | "overlapping-hunks"
  | "expected-text-mismatch"
  | "unknown-change-id"
  | "duplicate-change-id"
  | "invalid-change"
  | "proposal-text-mismatch"
  | "invalid-markdown"
  | "invalid-length";

export class PatchConflictError extends Error {
  readonly code: PatchConflictCode;

  constructor(code: PatchConflictCode, message: string) {
    super(message);
    this.name = "PatchConflictError";
    this.code = code;
  }
}

const SHA_256_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotateRight(value: number, amount: number): number {
  return (value >>> amount) | (value << (32 - amount));
}

/** Returns the lowercase SHA-256 digest of the text's standard UTF-8 encoding. */
export function fingerprintText(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLength);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const bitLength = bytes.length * 8;
  const paddingView = new DataView(padded.buffer);
  paddingView.setUint32(
    paddedLength - 8,
    Math.floor(bitLength / 0x1_0000_0000),
  );
  paddingView.setUint32(paddedLength - 4, bitLength >>> 0);

  let hash0 = 0x6a09e667;
  let hash1 = 0xbb67ae85;
  let hash2 = 0x3c6ef372;
  let hash3 = 0xa54ff53a;
  let hash4 = 0x510e527f;
  let hash5 = 0x9b05688c;
  let hash6 = 0x1f83d9ab;
  let hash7 = 0x5be0cd19;
  const schedule = new Uint32Array(64);

  for (let chunkOffset = 0; chunkOffset < padded.length; chunkOffset += 64) {
    for (let wordIndex = 0; wordIndex < 16; wordIndex += 1) {
      schedule[wordIndex] = paddingView.getUint32(chunkOffset + wordIndex * 4);
    }
    for (let wordIndex = 16; wordIndex < 64; wordIndex += 1) {
      const previous15 = schedule[wordIndex - 15]!;
      const previous2 = schedule[wordIndex - 2]!;
      const sigma0 =
        rotateRight(previous15, 7) ^
        rotateRight(previous15, 18) ^
        (previous15 >>> 3);
      const sigma1 =
        rotateRight(previous2, 17) ^
        rotateRight(previous2, 19) ^
        (previous2 >>> 10);
      schedule[wordIndex] =
        (schedule[wordIndex - 16]! +
          sigma0 +
          schedule[wordIndex - 7]! +
          sigma1) >>>
        0;
    }

    let working0 = hash0;
    let working1 = hash1;
    let working2 = hash2;
    let working3 = hash3;
    let working4 = hash4;
    let working5 = hash5;
    let working6 = hash6;
    let working7 = hash7;

    for (let round = 0; round < 64; round += 1) {
      const uppercaseSigma1 =
        rotateRight(working4, 6) ^
        rotateRight(working4, 11) ^
        rotateRight(working4, 25);
      const choice = (working4 & working5) ^ (~working4 & working6);
      const temporary1 =
        (working7 +
          uppercaseSigma1 +
          choice +
          SHA_256_CONSTANTS[round]! +
          schedule[round]!) >>>
        0;
      const uppercaseSigma0 =
        rotateRight(working0, 2) ^
        rotateRight(working0, 13) ^
        rotateRight(working0, 22);
      const majority =
        (working0 & working1) ^ (working0 & working2) ^ (working1 & working2);
      const temporary2 = (uppercaseSigma0 + majority) >>> 0;

      working7 = working6;
      working6 = working5;
      working5 = working4;
      working4 = (working3 + temporary1) >>> 0;
      working3 = working2;
      working2 = working1;
      working1 = working0;
      working0 = (temporary1 + temporary2) >>> 0;
    }

    hash0 = (hash0 + working0) >>> 0;
    hash1 = (hash1 + working1) >>> 0;
    hash2 = (hash2 + working2) >>> 0;
    hash3 = (hash3 + working3) >>> 0;
    hash4 = (hash4 + working4) >>> 0;
    hash5 = (hash5 + working5) >>> 0;
    hash6 = (hash6 + working6) >>> 0;
    hash7 = (hash7 + working7) >>> 0;
  }

  return [hash0, hash1, hash2, hash3, hash4, hash5, hash6, hash7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

function compareHunks(left: PatchHunk, right: PatchHunk): number {
  const startDifference =
    left.sourceRange.startOffset - right.sourceRange.startOffset;
  if (startDifference !== 0) {
    return startDifference;
  }

  const endDifference =
    left.sourceRange.endOffset - right.sourceRange.endOffset;
  if (endDifference !== 0) {
    return endDifference;
  }

  return left.changeBlockId < right.changeBlockId
    ? -1
    : left.changeBlockId > right.changeBlockId
      ? 1
      : 0;
}

function rangesConflict(left: PatchHunk, right: PatchHunk): boolean {
  const leftStart = left.sourceRange.startOffset;
  const leftEnd = left.sourceRange.endOffset;
  const rightStart = right.sourceRange.startOffset;
  const rightEnd = right.sourceRange.endOffset;

  if (leftStart === leftEnd && rightStart === rightEnd) {
    return leftStart === rightStart;
  }
  if (leftStart === leftEnd) {
    return leftStart > rightStart && leftStart < rightEnd;
  }
  if (rightStart === rightEnd) {
    return rightStart > leftStart && rightStart < leftEnd;
  }
  return leftStart < rightEnd && rightStart < leftEnd;
}

function assertIntegerRange(
  startOffset: number,
  endOffset: number,
  maximumOffset: number,
  context: string,
): void {
  if (
    !Number.isInteger(startOffset) ||
    !Number.isInteger(endOffset) ||
    startOffset < 0 ||
    endOffset < startOffset ||
    endOffset > maximumOffset
  ) {
    throw new PatchConflictError(
      "invalid-range",
      `${context} has an invalid UTF-16 range [${startOffset}, ${endOffset})`,
    );
  }
}

function assertNoOverlaps(hunks: readonly PatchHunk[]): void {
  for (let index = 1; index < hunks.length; index += 1) {
    const previous = hunks[index - 1]!;
    const current = hunks[index]!;
    if (rangesConflict(previous, current)) {
      throw new PatchConflictError(
        "overlapping-hunks",
        `Change blocks ${previous.changeBlockId} and ${current.changeBlockId} overlap`,
      );
    }
  }
}

function assertChangeKind(change: ProposedChangeBlock): void {
  const emptySource = change.originalText.length === 0;
  const emptyReplacement = change.proposedText.length === 0;
  const valid =
    (change.kind === "insert" && emptySource && !emptyReplacement) ||
    (change.kind === "delete" && !emptySource && emptyReplacement) ||
    (change.kind === "replace" &&
      !emptySource &&
      !emptyReplacement &&
      change.originalText !== change.proposedText);

  if (!valid) {
    throw new PatchConflictError(
      "invalid-change",
      `Change block ${change.id} is inconsistent with its ${change.kind} kind`,
    );
  }
}

function renderPatchedText(
  source: string,
  hunks: readonly PatchHunk[],
): string {
  const pieces: string[] = [];
  let sourceOffset = 0;

  for (const hunk of hunks) {
    pieces.push(
      source.slice(sourceOffset, hunk.sourceRange.startOffset),
      hunk.replacementText,
    );
    sourceOffset = hunk.sourceRange.endOffset;
  }
  pieces.push(source.slice(sourceOffset));
  return pieces.join("");
}

function proposalScopeBaseOffset(proposal: StructuredProposal): number {
  if (proposal.scope.kind === "note") {
    return 0;
  }

  const { startOffset, endOffset } = proposal.scope.range;
  if (
    !Number.isSafeInteger(startOffset) ||
    !Number.isSafeInteger(endOffset) ||
    startOffset < 0 ||
    endOffset < startOffset ||
    endOffset - startOffset !== proposal.originalText.length
  ) {
    throw new PatchConflictError(
      "invalid-range",
      `Proposal scope has an invalid UTF-16 range [${startOffset}, ${endOffset})`,
    );
  }
  return startOffset;
}

function assertSafeMarkdownChange(originalText: string, proposedText: string) {
  try {
    // Compare against the source, rather than requiring an initially perfect note.
    assertValidMarkdownChange(originalText, proposedText);
  } catch (error) {
    throw new PatchConflictError(
      "invalid-markdown",
      error instanceof Error
        ? error.message
        : "The patch introduces invalid Markdown",
    );
  }
}

function assertLengthLimit(text: string, maximum: number | undefined) {
  if (maximum === undefined) return;
  if (
    !Number.isSafeInteger(maximum) ||
    maximum < 0 ||
    Array.from(text).length > maximum
  ) {
    throw new PatchConflictError(
      "invalid-length",
      "Les blocs sélectionnés dépassent la limite de longueur de cette commande. Sélectionnez d’autres blocs ou régénérez la proposition.",
    );
  }
}

function assertProposalProtection(
  proposal: StructuredProposal,
  result: string,
) {
  if (
    proposal.protectedMarkdownRanges === undefined ||
    proposal.allowProtectedMarkdownChanges === true
  )
    return;
  try {
    assertProtectedMarkdownUnchanged(
      proposal.originalText,
      result,
      proposal.protectedMarkdownRanges,
      !["correct", "rephrase", "condense"].includes(proposal.operation),
    );
  } catch (error) {
    throw new PatchConflictError(
      "invalid-markdown",
      error instanceof Error ? error.message : "Protected Markdown changed",
    );
  }
}

export function proposalToPatch(
  proposal: StructuredProposal,
  acceptedChangeIds: readonly string[],
): ValidatablePatch {
  const scopeBaseOffset = proposalScopeBaseOffset(proposal);

  const changesById = new Map<string, ProposedChangeBlock>();
  const allLocalHunks: PatchHunk[] = [];

  for (const change of proposal.changes) {
    if (changesById.has(change.id)) {
      throw new PatchConflictError(
        "duplicate-change-id",
        `Proposal contains duplicate change block id ${change.id}`,
      );
    }
    changesById.set(change.id, change);
    assertIntegerRange(
      change.sourceRange.startOffset,
      change.sourceRange.endOffset,
      proposal.originalText.length,
      `Change block ${change.id}`,
    );
    assertChangeKind(change);

    const actualOriginal = proposal.originalText.slice(
      change.sourceRange.startOffset,
      change.sourceRange.endOffset,
    );
    if (actualOriginal !== change.originalText) {
      throw new PatchConflictError(
        "expected-text-mismatch",
        `Change block ${change.id} does not match the proposal source text`,
      );
    }

    allLocalHunks.push({
      changeBlockId: change.id,
      sourceRange: change.sourceRange,
      expectedText: change.originalText,
      replacementText: change.proposedText,
    });
  }

  allLocalHunks.sort(compareHunks);
  assertNoOverlaps(allLocalHunks);
  if (
    renderPatchedText(proposal.originalText, allLocalHunks) !==
    proposal.proposedText
  ) {
    throw new PatchConflictError(
      "proposal-text-mismatch",
      "Proposal change blocks do not produce its proposed text",
    );
  }

  assertSafeMarkdownChange(proposal.originalText, proposal.proposedText);
  // Rejecting every edit is always a safe no-op, including for Condenser,
  // whose length ceiling is deliberately below the original source length.
  if (allLocalHunks.length > 0)
    assertLengthLimit(proposal.proposedText, proposal.maxProposedCharacters);
  assertProposalProtection(proposal, proposal.proposedText);

  const acceptedIds = new Set<string>();
  const selectedHunks: PatchHunk[] = [];
  for (const changeId of acceptedChangeIds) {
    const change = changesById.get(changeId);
    if (change === undefined) {
      throw new PatchConflictError(
        "unknown-change-id",
        `Unknown accepted change block id ${changeId}`,
      );
    }
    if (acceptedIds.has(changeId)) {
      throw new PatchConflictError(
        "duplicate-change-id",
        `Change block ${changeId} was accepted more than once`,
      );
    }
    acceptedIds.add(changeId);
    selectedHunks.push({
      changeBlockId: change.id,
      sourceRange: {
        startOffset: scopeBaseOffset + change.sourceRange.startOffset,
        endOffset: scopeBaseOffset + change.sourceRange.endOffset,
      },
      expectedText: change.originalText,
      replacementText: change.proposedText,
    });
  }

  const orderedChanges = allLocalHunks.map(
    (hunk) => changesById.get(hunk.changeBlockId)!,
  );
  for (const group of dependentChangeGroups(
    proposal.originalText,
    proposal.proposedText,
    orderedChanges,
  )) {
    const acceptedCount = group.filter((id) => acceptedIds.has(id)).length;
    if (acceptedCount !== 0 && acceptedCount !== group.length) {
      throw new PatchConflictError(
        "invalid-markdown",
        `Dependent Markdown change blocks must be accepted together: ${group.join(", ")}`,
      );
    }
  }
  const selectedLocalHunks = allLocalHunks.filter((hunk) =>
    acceptedIds.has(hunk.changeBlockId),
  );
  const selectedDraft = renderPatchedText(
    proposal.originalText,
    selectedLocalHunks,
  );
  const selectedText = separateSelectionContinuation(proposal, selectedDraft);
  if (selectedText !== selectedDraft) {
    const ending = selectedText.slice(selectedDraft.length);
    const scopeEnd = scopeBaseOffset + proposal.originalText.length;
    const last = selectedHunks.reduce<PatchHunk | undefined>(
      (rightmost, hunk) =>
        !rightmost ||
        hunk.sourceRange.endOffset > rightmost.sourceRange.endOffset ||
        (hunk.sourceRange.endOffset === rightmost.sourceRange.endOffset &&
          hunk.sourceRange.startOffset > rightmost.sourceRange.startOffset)
          ? hunk
          : rightmost,
      undefined,
    );
    if (last?.sourceRange.endOffset === scopeEnd) {
      const index = selectedHunks.indexOf(last);
      selectedHunks[index] = {
        ...last,
        replacementText: last.replacementText + ending,
      };
    } else
      selectedHunks.push({
        changeBlockId: `${proposal.id}:selection-boundary`,
        sourceRange: { startOffset: scopeEnd, endOffset: scopeEnd },
        expectedText: "",
        replacementText: ending,
      });
  }
  assertSafeMarkdownChange(proposal.originalText, selectedText);
  if (selectedLocalHunks.length > 0)
    assertLengthLimit(selectedText, proposal.maxProposedCharacters);
  assertProposalProtection(proposal, selectedText);

  selectedHunks.sort(compareHunks);
  assertNoOverlaps(selectedHunks);
  return {
    proposalId: proposal.id,
    noteId: proposal.noteId,
    sourceFingerprint: proposal.sourceFingerprint,
    scope: proposal.scope,
    hunks: selectedHunks,
    ...(proposal.maxProposedCharacters !== undefined
      ? { maxProposedCharacters: proposal.maxProposedCharacters }
      : {}),
    ...(proposal.protectedMarkdownRanges !== undefined
      ? {
          enforceMarkdownProtection: true,
          allowProtectedMarkdownChanges:
            proposal.allowProtectedMarkdownChanges === true,
          allowNewProtectedRegions: ![
            "correct",
            "rephrase",
            "condense",
          ].includes(proposal.operation),
        }
      : {}),
  };
}

export function applyValidatablePatch(
  currentNoteText: string,
  patch: ValidatablePatch,
): string {
  if (fingerprintText(currentNoteText) !== patch.sourceFingerprint) {
    throw new PatchConflictError(
      "stale-source",
      "The note changed after this proposal was created",
    );
  }

  const seenIds = new Set<string>();
  const scopeRange =
    patch.scope.kind === "note"
      ? { startOffset: 0, endOffset: currentNoteText.length }
      : patch.scope.range;
  assertIntegerRange(
    scopeRange.startOffset,
    scopeRange.endOffset,
    currentNoteText.length,
    "Patch scope",
  );
  const sortedHunks = [...patch.hunks].sort(compareHunks);
  for (const hunk of sortedHunks) {
    if (seenIds.has(hunk.changeBlockId)) {
      throw new PatchConflictError(
        "duplicate-change-id",
        `Patch contains duplicate change block id ${hunk.changeBlockId}`,
      );
    }
    seenIds.add(hunk.changeBlockId);
    assertIntegerRange(
      hunk.sourceRange.startOffset,
      hunk.sourceRange.endOffset,
      currentNoteText.length,
      `Patch hunk ${hunk.changeBlockId}`,
    );
    if (
      hunk.sourceRange.startOffset < scopeRange.startOffset ||
      hunk.sourceRange.endOffset > scopeRange.endOffset
    ) {
      throw new PatchConflictError(
        "invalid-range",
        `Patch hunk ${hunk.changeBlockId} is outside its editorial scope`,
      );
    }

    const actualText = currentNoteText.slice(
      hunk.sourceRange.startOffset,
      hunk.sourceRange.endOffset,
    );
    if (actualText !== hunk.expectedText) {
      throw new PatchConflictError(
        "expected-text-mismatch",
        `Patch hunk ${hunk.changeBlockId} no longer matches the note text`,
      );
    }
  }

  assertNoOverlaps(sortedHunks);
  const result = renderPatchedText(currentNoteText, sortedHunks);
  if (sortedHunks.length > 0) {
    const lengthDelta = sortedHunks.reduce(
      (delta, hunk) =>
        delta + hunk.replacementText.length - hunk.expectedText.length,
      0,
    );
    assertLengthLimit(
      result.slice(scopeRange.startOffset, scopeRange.endOffset + lengthDelta),
      patch.maxProposedCharacters,
    );
  }
  // Scoped proposals can cut through a structure; recheck in the full note context.
  assertSafeMarkdownChange(currentNoteText, result);
  if (
    patch.enforceMarkdownProtection === true &&
    patch.allowProtectedMarkdownChanges !== true
  ) {
    try {
      assertProtectedMarkdownUnchanged(
        currentNoteText,
        result,
        findProtectedMarkdownRanges(currentNoteText),
        patch.allowNewProtectedRegions === true,
      );
    } catch (error) {
      throw new PatchConflictError(
        "invalid-markdown",
        error instanceof Error ? error.message : "Protected Markdown changed",
      );
    }
  }
  return result;
}
