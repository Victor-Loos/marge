import type { EditorialOperation, InterventionLevel } from "../types";

export interface EditorialCommandDefinition {
  readonly id: string;
  readonly name: string;
  readonly operation: EditorialOperation;
  readonly interventionLevel: InterventionLevel;
}

export const EDITORIAL_COMMAND_DEFINITIONS = [
  {
    id: "marge-correct",
    name: "Corriger",
    operation: "correct",
    interventionLevel: "correction",
  },
  {
    id: "marge-rephrase",
    name: "Reformuler",
    operation: "rephrase",
    interventionLevel: "rephrasing",
  },
  {
    id: "marge-condense",
    name: "Condenser",
    operation: "condense",
    interventionLevel: "rephrasing",
  },
  {
    id: "marge-add-information",
    name: "Ajouter une information",
    operation: "add-information",
    interventionLevel: "enrichment",
  },
  {
    id: "marge-restructure",
    name: "Restructurer",
    operation: "restructure",
    interventionLevel: "restructuring",
  },
  {
    id: "marge-apply-style",
    name: "Appliquer le style",
    operation: "apply-style",
    interventionLevel: "restructuring",
  },
  {
    id: "marge-suggest-links",
    name: "Suggérer des liens (sans ajout d’information)",
    operation: "suggest-links",
    interventionLevel: "rephrasing",
  },
] as const satisfies readonly EditorialCommandDefinition[];
