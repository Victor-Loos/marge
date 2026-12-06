export const EDITORIAL_SCOPE_KINDS = ["selection", "section", "note"] as const;
export type EditorialScopeKind = (typeof EDITORIAL_SCOPE_KINDS)[number];

export const INTERVENTION_LEVELS = [
  "correction",
  "rephrasing",
  "restructuring",
  "enrichment"
] as const;
export type InterventionLevel = (typeof INTERVENTION_LEVELS)[number];

export const EDITORIAL_OPERATIONS = [
  "correct",
  "rephrase",
  "condense",
  "add-information",
  "restructure",
  "apply-style",
  "suggest-links"
] as const;
export type EditorialOperation = (typeof EDITORIAL_OPERATIONS)[number];

/** A half-open UTF-16 character range: startOffset is included, endOffset is excluded. */
export interface TextRange {
  startOffset: number;
  endOffset: number;
}

export type EditorialScope =
  | {
      kind: "selection";
      range: TextRange;
    }
  | {
      kind: "section";
      range: TextRange;
      headingPath?: string[];
    }
  | {
      kind: "note";
    };
