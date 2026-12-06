import { describe, expect, it } from "vitest";
import { createDefaultSettings, mergeSettings } from "../src/settings/settings";
import { buildStyleInstructions } from "../src/style-profile/instructions";

describe("style settings and quantitative instructions", () => {
  it("uses the same default caps for a missing profile and default settings", () => {
    const defaults = createDefaultSettings();
    expect(defaults.styleProfile.maxExpansionPercent).toBe(15);
    expect(defaults.styleProfile.maxEnrichmentCharacters).toBe(2_000);
    expect(buildStyleInstructions({})).toBe(
      buildStyleInstructions(defaults.styleProfile),
    );
    expect(buildStyleInstructions({})).toContain(
      "augmentation maximale de 15 %",
    );
    expect(buildStyleInstructions({})).toContain(
      "2000 caractères supplémentaires",
    );
  });

  it("serializes custom caps and preserves zero instead of substituting defaults", () => {
    const custom = buildStyleInstructions({
      maxExpansionPercent: 2.5,
      maxEnrichmentCharacters: 123,
    });
    expect(custom).toContain("augmentation maximale de 2.5 %");
    expect(custom).toContain("123 caractères supplémentaires");
    const zero = buildStyleInstructions(
      mergeSettings({
        styleProfile: { maxExpansionPercent: 0, maxEnrichmentCharacters: 0 },
      }).styleProfile,
    );
    expect(zero).toContain("augmentation maximale de 0 %");
    expect(zero).toContain("0 caractères supplémentaires");
    expect(zero).not.toContain("augmentation maximale de 15 %");
    expect(zero).not.toContain("2000 caractères supplémentaires");
  });

  it("makes condensation and quantitative guards override free style and conflicting instructions", () => {
    const instructions = buildStyleInstructions({
      desiredLength: "toujours développer",
      concision: "expanded",
    });
    expect(instructions).toContain(
      "Condenser doit produire un texte strictement plus court que l'original",
    );
    expect(instructions).toContain(
      "mais jamais sur les garde-fous quantitatifs",
    );
    expect(instructions).toContain(
      "caractères Unicode (points de code), espaces et Markdown inclus",
    );
    expect(instructions).toContain(
      "Signale brièvement toute contradiction entre la consigne et le profil",
    );
    expect(instructions).toContain("dans les avertissements de la proposition");
    expect(instructions).toContain(
      "respecte le garde-fou et signale le conflit",
    );
    expect(instructions).toContain(
      'Longueur souhaitée : "toujours développer"',
    );
  });

  it("handles the audit reproduction and malformed arrays/nested values after normalization", () => {
    const settings = mergeSettings({
      styleProfile: {
        primaryLanguage: "fr",
        secondaryLanguages: "fr",
        avoidedTerms: ["ok", null],
        compliantExamples: {},
        latexConventions: { inline: 1, block: "$$" },
        codeBlockConventions: { formatting: [], requireLanguage: "true" },
        maxExpansionPercent: Infinity,
        maxEnrichmentCharacters: -1,
      },
    });
    const instructions = buildStyleInstructions(settings.styleProfile);
    expect(instructions).toContain('Langue principale : "fr"');
    expect(instructions).toContain('LaTeX en bloc : "$$"');
    expect(instructions).not.toContain("Langues secondaires");
    expect(instructions).not.toContain("Termes à éviter");
    expect(instructions).not.toContain("Exemples validés");
    expect(instructions).not.toContain("Langage obligatoire");
    expect(instructions).toContain("augmentation maximale de 15 %");
    expect(instructions).toContain("2000 caractères supplémentaires");
  });

  it("keeps independent mutable defaults and deterministic serialization without mutating profiles", () => {
    const first = mergeSettings({
      styleProfile: {
        secondaryLanguages: [" en ", "fr"],
        compliantExamples: [" court "],
      },
    });
    const before = JSON.stringify(first);
    const instructions = buildStyleInstructions(first.styleProfile);
    expect(buildStyleInstructions(first.styleProfile)).toBe(instructions);
    expect(JSON.stringify(first)).toBe(before);
    const second = createDefaultSettings();
    first.styleProfile.maxExpansionPercent = 0;
    expect(second.styleProfile.maxExpansionPercent).toBe(15);
  });
});
