import type { StyleConcision, StyleProfile } from "../types";

const CONCISION_LABELS: Record<StyleConcision, string> = {
  compact: "compacte",
  balanced: "équilibrée",
  expanded: "développée",
};

function quoted(value: string): string {
  return JSON.stringify(value) ?? '""';
}

function appendTextRule(
  rules: string[],
  label: string,
  value: string | undefined,
): void {
  const normalizedValue = value?.trim();
  if (normalizedValue !== undefined && normalizedValue.length > 0) {
    rules.push(`- ${label} : ${quoted(normalizedValue)}`);
  }
}

/**
 * Serializes a style profile in a fixed field order. Explicit rules and examples
 * remain separate so a prompt can respect their documented precedence.
 */
export function buildStyleInstructions(
  profile: Readonly<StyleProfile>,
): string {
  const rules: string[] = [];
  const maxExpansionPercent = profile.maxExpansionPercent ?? 15;
  const maxEnrichmentCharacters = profile.maxEnrichmentCharacters ?? 2_000;

  appendTextRule(rules, "Langue principale", profile.primaryLanguage);
  const secondaryLanguages = (profile.secondaryLanguages ?? [])
    .map((language) => language.trim())
    .filter((language) => language.length > 0);
  if (secondaryLanguages.length > 0) {
    rules.push(
      `- Langues secondaires : ${secondaryLanguages.map(quoted).join(", ")}`,
    );
  }
  appendTextRule(rules, "Ton", profile.tone);
  appendTextRule(rules, "Longueur souhaitée", profile.desiredLength);
  appendTextRule(rules, "Densité souhaitée", profile.desiredDensity);
  if (profile.concision !== undefined) {
    rules.push(`- Concision : ${CONCISION_LABELS[profile.concision]}`);
  }
  appendTextRule(rules, "Structure des titres", profile.headingStructure);
  appendTextRule(rules, "Paragraphes", profile.paragraphConventions);
  appendTextRule(rules, "Listes", profile.listConventions);
  appendTextRule(rules, "Tableaux", profile.tableConventions);
  appendTextRule(rules, "Espacement", profile.spacingConventions);
  appendTextRule(rules, "LaTeX en ligne", profile.latexConventions?.inline);
  appendTextRule(rules, "LaTeX en bloc", profile.latexConventions?.block);
  appendTextRule(
    rules,
    "Format des blocs de code",
    profile.codeBlockConventions?.formatting,
  );
  if (profile.codeBlockConventions?.requireLanguage !== undefined) {
    rules.push(
      `- Langage obligatoire dans les blocs de code : ${profile.codeBlockConventions.requireLanguage ? "oui" : "non"}`,
    );
  }
  appendTextRule(rules, "Callouts", profile.calloutConventions);
  appendTextRule(rules, "Liens internes", profile.internalLinkConventions);
  appendTextRule(rules, "Propriétés YAML", profile.yamlPropertyConventions);

  const avoidedTerms = (profile.avoidedTerms ?? [])
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
  if (avoidedTerms.length > 0) {
    rules.push(`- Termes à éviter : ${avoidedTerms.map(quoted).join(", ")}`);
  }

  const compliantExamples = (profile.compliantExamples ?? [])
    .map((example) => example.trim())
    .filter((example) => example.length > 0);
  const lines = [
    "La consigne explicite de l'utilisateur prime sur les règles de style libre de ce profil, mais jamais sur les garde-fous quantitatifs ci-dessous.",
    "Condenser doit produire un texte strictement plus court que l'original, même si le style libre demande un texte développé.",
    "Garde-fous quantitatifs (longueurs mesurées en caractères Unicode (points de code), espaces et Markdown inclus) :",
    `- Correction/reformulation : augmentation maximale de ${maxExpansionPercent} % de la longueur originale.`,
    `- Enrichissement : au maximum ${maxEnrichmentCharacters} caractères supplémentaires par rapport au texte original.`,
    "Signale brièvement toute contradiction entre la consigne et le profil dans les avertissements de la proposition. Si la consigne contredit un garde-fou quantitatif, respecte le garde-fou et signale le conflit.",
    "Règles explicites du profil :",
    ...(rules.length > 0 ? rules : ["- Aucune règle explicite."]),
  ];

  if (compliantExamples.length > 0) {
    lines.push(
      "Exemples validés (à suivre après les règles explicites) :",
      ...compliantExamples.map(
        (example, index) => `${index + 1}. ${quoted(example)}`,
      ),
    );
  }

  return lines.join("\n");
}
