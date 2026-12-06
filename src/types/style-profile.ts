export type StyleConcision = "compact" | "balanced" | "expanded";

export interface LatexConventions {
  inline?: string;
  block?: string;
}

export interface CodeBlockConventions {
  formatting?: string;
  requireLanguage?: boolean;
}

export interface StyleProfile {
  primaryLanguage?: string;
  secondaryLanguages?: string[];
  tone?: string;
  desiredLength?: string;
  /** Maximum growth in percent for correction/rephrasing (default: 15). */
  maxExpansionPercent?: number;
  /** Maximum additional Unicode code points for enrichment (default: 2000). */
  maxEnrichmentCharacters?: number;
  desiredDensity?: string;
  concision?: StyleConcision;
  headingStructure?: string;
  paragraphConventions?: string;
  listConventions?: string;
  tableConventions?: string;
  spacingConventions?: string;
  latexConventions?: LatexConventions;
  codeBlockConventions?: CodeBlockConventions;
  calloutConventions?: string;
  internalLinkConventions?: string;
  yamlPropertyConventions?: string;
  avoidedTerms?: string[];
  compliantExamples?: string[];
}
