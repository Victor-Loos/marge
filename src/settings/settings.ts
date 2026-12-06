import {
  EDITORIAL_SCOPE_KINDS,
  INTERVENTION_LEVELS,
  THINKING_MODES,
  THINKING_FORMATS,
  type EditorialScopeKind,
  type InterventionLevel,
  type OpenAIConfiguration,
  type StyleProfile,
} from "../types";
import { EDITORIAL_COMMAND_DEFINITIONS } from "../commands/editorialCommandDefinitions";
import {
  customCommandNameKey,
  type CustomEditorialCommand,
} from "../commands/customCommands";

export interface MargeSettings {
  openAI: OpenAIConfiguration;
  styleProfile: StyleProfile;
  defaultScope: EditorialScopeKind;
  defaultInterventionLevel: InterventionLevel;
  customCommands: CustomEditorialCommand[];
  disabledBuiltInCommands: string[];
  autoApplyBuiltInCommands: string[];
}

export const MAX_TIMEOUT_MS = 2_147_483_647;

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function recordOrEmpty(value: unknown) {
  return isRecord(value) ? value : {};
}

function optionalString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function optionalStringArray(value: unknown) {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const entries: unknown[] = Array.from(value);
  return entries.every((entry) => typeof entry === "string")
    ? entries
    : undefined;
}

function enumValue<const T extends string>(
  value: unknown,
  choices: readonly T[],
) {
  return choices.find((choice) => choice === value);
}

function isSafeIntegerInRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
  );
}

export function isValidTimeoutMs(value: unknown): value is number {
  return isSafeIntegerInRange(value, 1, MAX_TIMEOUT_MS);
}

export function isValidContextTokens(value: unknown): value is number {
  return isSafeIntegerInRange(value, 1, Number.MAX_SAFE_INTEGER);
}

export function isValidMaxExpansionPercent(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

export function isValidMaxEnrichmentCharacters(
  value: unknown,
): value is number {
  return isSafeIntegerInRange(value, 0, Number.MAX_SAFE_INTEGER);
}

function isValidHeader(name: string, value: unknown): value is string {
  // HTTP token names and ByteString values, without forbidden control characters.
  return (
    /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) &&
    typeof value === "string" &&
    !/[^\t\x20-\x7e\x80-\xff]/.test(value)
  );
}

export function isValidAdditionalHeaders(
  value: unknown,
): value is Record<string, string> {
  return (
    isRecord(value) &&
    Object.entries(value).every(([name, entry]) => isValidHeader(name, entry))
  );
}

function normalizeHeaders(value: unknown) {
  const headers: Record<string, string> = {};
  for (const [name, entry] of Object.entries(recordOrEmpty(value))) {
    if (isValidHeader(name, entry)) {
      // Define an own property even for names such as __proto__.
      Object.defineProperty(headers, name, {
        value: entry,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return headers;
}

export function createDefaultSettings(): MargeSettings {
  return {
    openAI: {
      baseUrl: "",
      model: "",
      stream: true,
      thinking: "default",
      thinkingFormat: "chat-template",
      additionalHeaders: {},
      timeoutMs: 30_000,
      maxContextTokens: 8_000,
    },
    styleProfile: {
      maxExpansionPercent: 15,
      maxEnrichmentCharacters: 2_000,
    },
    defaultScope: "selection",
    defaultInterventionLevel: "correction",
    customCommands: [],
    disabledBuiltInCommands: [],
    autoApplyBuiltInCommands: [],
  };
}

export function mergeSettings(saved: unknown) {
  const defaults = createDefaultSettings();
  const root = recordOrEmpty(saved);
  const openAI = recordOrEmpty(root.openAI);
  const styleProfile = normalizeStyleProfile(root.styleProfile);
  const apiKey = optionalString(openAI.apiKey);

  return {
    openAI: {
      baseUrl: optionalString(openAI.baseUrl) ?? defaults.openAI.baseUrl,
      model: optionalString(openAI.model) ?? defaults.openAI.model,
      thinking:
        enumValue(openAI.thinking, THINKING_MODES) ?? defaults.openAI.thinking,
      thinkingFormat:
        enumValue(openAI.thinkingFormat, THINKING_FORMATS) ??
        defaults.openAI.thinkingFormat,
      stream:
        typeof openAI.stream === "boolean"
          ? openAI.stream
          : defaults.openAI.stream,
      ...(apiKey !== undefined ? { apiKey } : {}),
      additionalHeaders: normalizeHeaders(openAI.additionalHeaders),
      timeoutMs: isValidTimeoutMs(openAI.timeoutMs)
        ? openAI.timeoutMs
        : defaults.openAI.timeoutMs,
      maxContextTokens: isValidContextTokens(openAI.maxContextTokens)
        ? openAI.maxContextTokens
        : defaults.openAI.maxContextTokens,
    },
    styleProfile,
    defaultScope:
      enumValue(root.defaultScope, EDITORIAL_SCOPE_KINDS) ??
      defaults.defaultScope,
    defaultInterventionLevel:
      enumValue(root.defaultInterventionLevel, INTERVENTION_LEVELS) ??
      defaults.defaultInterventionLevel,
    customCommands: normalizeCustomCommands(root.customCommands),
    disabledBuiltInCommands: EDITORIAL_COMMAND_DEFINITIONS.filter(
      ({ id }) =>
        Array.isArray(root.disabledBuiltInCommands) &&
        root.disabledBuiltInCommands.includes(id),
    ).map(({ id }) => id),
    autoApplyBuiltInCommands: EDITORIAL_COMMAND_DEFINITIONS.filter(
      ({ id }) =>
        Array.isArray(root.autoApplyBuiltInCommands) &&
        root.autoApplyBuiltInCommands.includes(id),
    ).map(({ id }) => id),
  } satisfies MargeSettings;
}

/** Also creates independent arrays/nested objects for a saved profile. */
export function normalizeStyleProfile(saved: unknown): StyleProfile {
  const profile = recordOrEmpty(saved);
  const latex = recordOrEmpty(profile.latexConventions);
  const code = recordOrEmpty(profile.codeBlockConventions);
  const styleProfile: StyleProfile = {
    ...createDefaultSettings().styleProfile,
  };

  const textFields = [
    "primaryLanguage",
    "tone",
    "desiredLength",
    "desiredDensity",
    "headingStructure",
    "paragraphConventions",
    "listConventions",
    "tableConventions",
    "spacingConventions",
    "calloutConventions",
    "internalLinkConventions",
    "yamlPropertyConventions",
  ] as const;
  for (const key of textFields) {
    const value = optionalString(profile[key]);
    if (value !== undefined) {
      styleProfile[key] = value;
    }
  }
  for (const key of [
    "secondaryLanguages",
    "avoidedTerms",
    "compliantExamples",
  ] as const) {
    const value = optionalStringArray(profile[key]);
    if (value !== undefined) {
      styleProfile[key] = value;
    }
  }
  const concision = enumValue(profile.concision, [
    "compact",
    "balanced",
    "expanded",
  ]);
  if (concision !== undefined) {
    styleProfile.concision = concision;
  }
  if (isValidMaxExpansionPercent(profile.maxExpansionPercent)) {
    styleProfile.maxExpansionPercent = profile.maxExpansionPercent;
  }
  if (isValidMaxEnrichmentCharacters(profile.maxEnrichmentCharacters)) {
    styleProfile.maxEnrichmentCharacters = profile.maxEnrichmentCharacters;
  }

  const inline = optionalString(latex.inline);
  const block = optionalString(latex.block);
  if (inline !== undefined || block !== undefined) {
    styleProfile.latexConventions = {
      ...(inline !== undefined ? { inline } : {}),
      ...(block !== undefined ? { block } : {}),
    };
  }
  const formatting = optionalString(code.formatting);
  const requireLanguage =
    typeof code.requireLanguage === "boolean"
      ? code.requireLanguage
      : undefined;
  if (formatting !== undefined || requireLanguage !== undefined) {
    styleProfile.codeBlockConventions = {
      ...(formatting !== undefined ? { formatting } : {}),
      ...(requireLanguage !== undefined ? { requireLanguage } : {}),
    };
  }
  return styleProfile;
}

export function normalizeCustomCommands(
  saved: unknown,
): CustomEditorialCommand[] {
  if (!Array.isArray(saved)) return [];
  const result: CustomEditorialCommand[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (const entry of saved) {
    if (!isRecord(entry)) continue;
    const id = optionalString(entry.id);
    const name = optionalString(entry.name)?.trim();
    const operation = EDITORIAL_COMMAND_DEFINITIONS.find(
      ({ operation }) => operation === entry.operation,
    )?.operation;
    const scopeKind = enumValue(entry.scopeKind, EDITORIAL_SCOPE_KINDS);
    const thinking = enumValue(entry.thinking, THINKING_MODES);
    if (
      !id ||
      !/^custom-[a-zA-Z0-9-]+$/.test(id) ||
      !name ||
      !operation ||
      !scopeKind ||
      !thinking ||
      ids.has(id) ||
      names.has(customCommandNameKey(name))
    )
      continue;
    const instruction = optionalString(entry.userInstruction)?.trim();
    result.push({
      id,
      name,
      operation,
      scopeKind,
      thinking,
      ...(entry.autoApply === true ? { autoApply: true } : {}),
      ...(instruction ? { userInstruction: instruction } : {}),
      ...(isRecord(entry.styleProfile)
        ? { styleProfile: normalizeStyleProfile(entry.styleProfile) }
        : {}),
    });
    ids.add(id);
    names.add(customCommandNameKey(name));
  }
  return result;
}
