import { describe, expect, it } from "vitest";
import { EDITORIAL_COMMAND_DEFINITIONS } from "../src/commands/editorialCommandDefinitions";
import { EDITORIAL_OPERATIONS } from "../src/types";

describe("editorial command mapping", () => {
  it("maps every MVP command to its operation and intervention level", () => {
    expect(EDITORIAL_COMMAND_DEFINITIONS).toEqual([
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
    ]);
  });

  it("covers exactly the seven existing operations, without an F08 command", () => {
    expect(
      EDITORIAL_COMMAND_DEFINITIONS.map(({ operation }) => operation),
    ).toEqual(EDITORIAL_OPERATIONS);
  });

  it("uses a unique Obsidian command id for each entry point", () => {
    const ids = EDITORIAL_COMMAND_DEFINITIONS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
