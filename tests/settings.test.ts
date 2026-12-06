import { describe, expect, it } from "vitest";
import type { PluginManifest } from "obsidian";
import manifest from "../manifest.json";
import {
  createDefaultSettings,
  isValidAdditionalHeaders,
  isValidContextTokens,
  isValidMaxEnrichmentCharacters,
  isValidMaxExpansionPercent,
  isValidTimeoutMs,
  MAX_TIMEOUT_MS,
  mergeSettings,
} from "../src/settings/settings";
import { EDITORIAL_SCOPE_KINDS, INTERVENTION_LEVELS } from "../src/types";

const pluginManifest = manifest satisfies PluginManifest;

describe("Marge foundations", () => {
  it("exposes the supported editorial scopes and intervention levels", () => {
    expect(EDITORIAL_SCOPE_KINDS).toEqual(["selection", "section", "note"]);
    expect(INTERVENTION_LEVELS).toEqual([
      "correction",
      "rephrasing",
      "restructuring",
      "enrichment",
    ]);
  });

  it("provides a manifest conforming to PluginManifest without inventing a personal author", () => {
    expect(pluginManifest.author).toBe("Marge contributors");
    expect(pluginManifest.id).toBe("marge");
  });

  it("keeps nested defaults when loading partial settings", () => {
    const settings = mergeSettings({
      openAI: { baseUrl: "http://localhost:11434/v1" },
    });
    expect(settings.defaultScope).toBe("selection");
    expect(settings.openAI.timeoutMs).toBe(30_000);
    expect(settings.styleProfile).toEqual({
      maxExpansionPercent: 15,
      maxEnrichmentCharacters: 2_000,
    });
  });

  it.each([undefined, null, false, 42, "settings", [], ["settings"]])(
    "falls back to defaults for a malformed root: %j",
    (saved) => {
      expect(mergeSettings(saved)).toEqual(createDefaultSettings());
    },
  );

  it("rejects malformed settings without losing valid siblings", () => {
    const settings = mergeSettings({
      defaultScope: "vault",
      defaultInterventionLevel: 3,
      unexpected: "not retained",
      openAI: {
        baseUrl: 12,
        model: "local-model",
        apiKey: false,
        timeoutMs: "3000",
        maxContextTokens: null,
        additionalHeaders: { "X-Good": "kept", "X-Bad": 3 },
        unexpected: "not retained",
      },
      styleProfile: {
        primaryLanguage: "fr",
        secondaryLanguages: "fr",
        tone: null,
        concision: "verbose",
        desiredLength: 42,
        desiredDensity: [],
        headingStructure: false,
        paragraphConventions: {},
        listConventions: 1,
        tableConventions: [],
        spacingConventions: null,
        calloutConventions: false,
        internalLinkConventions: 2,
        yamlPropertyConventions: {},
        avoidedTerms: ["good", 1],
        compliantExamples: [null],
        latexConventions: { inline: "$...$", block: false },
        codeBlockConventions: { formatting: 1, requireLanguage: false },
        maxExpansionPercent: -1,
        maxEnrichmentCharacters: 1.5,
        unexpected: "not retained",
      },
    });
    expect(settings).toEqual({
      ...createDefaultSettings(),
      openAI: {
        ...createDefaultSettings().openAI,
        model: "local-model",
        additionalHeaders: { "X-Good": "kept" },
      },
      styleProfile: {
        ...createDefaultSettings().styleProfile,
        primaryLanguage: "fr",
        latexConventions: { inline: "$...$" },
        codeBlockConventions: { requireLanguage: false },
      },
    });
  });

  it.each([null, [], "invalid", 1, true])(
    "rejects malformed nested objects: %j",
    (invalid) => {
      expect(mergeSettings({ openAI: invalid, styleProfile: invalid })).toEqual(
        createDefaultSettings(),
      );
      expect(
        mergeSettings({
          styleProfile: {
            latexConventions: invalid,
            codeBlockConventions: invalid,
          },
        }),
      ).toEqual(createDefaultSettings());
    },
  );

  it("preserves every valid persisted field, including empty strings, arrays and false", () => {
    const valid = {
      customCommands: [],
      disabledBuiltInCommands: [],
      autoApplyBuiltInCommands: [],
      defaultScope: "section",
      defaultInterventionLevel: "enrichment",
      openAI: {
        baseUrl: "http://localhost/v1",
        model: "local-model",
        stream: false,
        thinking: "disabled",
        thinkingFormat: "reasoning-effort",
        apiKey: "",
        additionalHeaders: { "X-Test": "value" },
        timeoutMs: 1,
        maxContextTokens: 1,
      },
      styleProfile: {
        primaryLanguage: "fr",
        secondaryLanguages: ["en", ""],
        tone: "",
        desiredLength: "court",
        desiredDensity: "dense",
        concision: "expanded",
        headingStructure: "ATX",
        paragraphConventions: "brefs",
        listConventions: "-",
        tableConventions: "Markdown",
        spacingConventions: "une ligne",
        latexConventions: { inline: "$", block: "$$" },
        codeBlockConventions: { formatting: "```", requireLanguage: false },
        calloutConventions: "note",
        internalLinkConventions: "wikilinks",
        yamlPropertyConventions: "tags",
        avoidedTerms: [],
        compliantExamples: ["exemple"],
        maxExpansionPercent: 0,
        maxEnrichmentCharacters: 0,
      },
    };
    const normalized = mergeSettings(valid);
    expect(normalized).toEqual(valid);
    expect(mergeSettings(normalized)).toEqual(valid);
    expect(normalized.styleProfile.secondaryLanguages).not.toBe(
      valid.styleProfile.secondaryLanguages,
    );
    normalized.openAI.additionalHeaders["X-Test"] = "changed";
    expect(valid.openAI.additionalHeaders["X-Test"]).toBe("value");
  });

  it("enables streaming by default and preserves an explicit opt-out", () => {
    expect(mergeSettings(undefined).openAI.stream).toBe(true);
    expect(mergeSettings({ openAI: { stream: false } }).openAI.stream).toBe(
      false,
    );
    expect(mergeSettings({ openAI: { stream: "false" } }).openAI.stream).toBe(
      true,
    );
  });

  it("requires explicit known command ids to enable automatic application", () => {
    expect(mergeSettings(undefined).autoApplyBuiltInCommands).toEqual([]);
    for (const invalid of [true, "marge-correct", {}, null])
      expect(
        mergeSettings({ autoApplyBuiltInCommands: invalid })
          .autoApplyBuiltInCommands,
      ).toEqual([]);
    const ids = [
      "marge-correct",
      "marge-correct",
      "unknown",
      "custom-auto",
      true,
    ];
    expect(
      mergeSettings({ autoApplyBuiltInCommands: ids }).autoApplyBuiltInCommands,
    ).toEqual(["marge-correct"]);
  });

  it("keeps every built-in command enabled for existing installations", () => {
    expect(createDefaultSettings().disabledBuiltInCommands).toEqual([]);
    expect(
      mergeSettings({ customCommands: [] }).disabledBuiltInCommands,
    ).toEqual([]);
  });

  it.each([null, false, "marge-correct", {}, 3])(
    "ignores malformed disabled command settings: %j",
    (disabledBuiltInCommands) => {
      expect(
        mergeSettings({ disabledBuiltInCommands }).disabledBuiltInCommands,
      ).toEqual([]);
    },
  );

  it("retains only known disabled command IDs, deduplicates and copies the saved array", () => {
    const saved = [
      "marge-condense",
      "custom-one",
      "marge-correct",
      "marge-correct",
      false,
    ];
    const settings = mergeSettings({ disabledBuiltInCommands: saved });
    expect(settings.disabledBuiltInCommands).toEqual([
      "marge-correct",
      "marge-condense",
    ]);
    expect(settings.disabledBuiltInCommands).not.toBe(saved);
    expect(mergeSettings(settings).disabledBuiltInCommands).toEqual(
      settings.disabledBuiltInCommands,
    );
  });

  it("keeps existing installations on server defaults and rejects invalid thinking settings", () => {
    for (const openAI of [
      { model: "existing-model" },
      { thinking: false, thinkingFormat: "auto" },
      { thinking: "low", thinkingFormat: null },
    ]) {
      expect(mergeSettings({ openAI }).openAI).toMatchObject({
        thinking: "default",
        thinkingFormat: "chat-template",
      });
    }
  });

  it.each(EDITORIAL_SCOPE_KINDS)("preserves valid scope %s", (defaultScope) => {
    expect(mergeSettings({ defaultScope }).defaultScope).toBe(defaultScope);
  });
  it.each(INTERVENTION_LEVELS)(
    "preserves valid intervention level %s",
    (defaultInterventionLevel) => {
      expect(
        mergeSettings({ defaultInterventionLevel }).defaultInterventionLevel,
      ).toBe(defaultInterventionLevel);
    },
  );
  it.each(["compact", "balanced", "expanded"])(
    "preserves concision %s",
    (concision) => {
      expect(
        mergeSettings({ styleProfile: { concision } }).styleProfile.concision,
      ).toBe(concision);
    },
  );

  it("rejects sparse arrays as malformed string arrays", () => {
    expect(
      mergeSettings({ styleProfile: { secondaryLanguages: new Array(2) } })
        .styleProfile,
    ).toEqual(createDefaultSettings().styleProfile);
  });

  it("does not merge inherited or prototype-polluting properties", () => {
    const saved: unknown = JSON.parse(
      '{"__proto__":{"polluted":true},"styleProfile":{"__proto__":{"tone":"bad"}},"openAI":{"additionalHeaders":{"__proto__":"valid HTTP name","X-Test":"ok"}}}',
    );
    const settings = mergeSettings(saved);
    expect(settings.styleProfile).toEqual(createDefaultSettings().styleProfile);
    expect(Object.getPrototypeOf(settings.openAI.additionalHeaders)).toBe(
      Object.prototype,
    );
    expect(
      Object.prototype.hasOwnProperty.call(
        settings.openAI.additionalHeaders,
        "__proto__",
      ),
    ).toBe(true);
    expect(mergeSettings(Object.create({ defaultScope: "note" }))).toEqual(
      createDefaultSettings(),
    );
  });

  it("filters invalid headers without discarding valid entries", () => {
    const headers = {
      "X-Good": "valeur",
      "X-Empty": "",
      "bad name": "bad",
      "": "bad",
      "X-Number": 1,
      "X-Injection": "value\r\nInjected: yes",
      "X-Control": "\0",
      "X-Unicode": "😀",
    };
    expect(
      mergeSettings({ openAI: { additionalHeaders: headers } }).openAI
        .additionalHeaders,
    ).toEqual({ "X-Good": "valeur", "X-Empty": "" });
    expect(isValidAdditionalHeaders(headers)).toBe(false);
    expect(isValidAdditionalHeaders({ "X-Tab": "a\tb", "X-Latin1": "é" })).toBe(
      true,
    );
    for (const invalid of [null, [], "text", { "X-Test": null }]) {
      expect(isValidAdditionalHeaders(invalid)).toBe(false);
      expect(
        mergeSettings({ openAI: { additionalHeaders: invalid } }).openAI
          .additionalHeaders,
      ).toEqual({});
    }
  });
});

describe("settings numeric boundaries shared with the UI", () => {
  it.each([1, MAX_TIMEOUT_MS])("preserves valid timeout %s", (timeoutMs) => {
    expect(isValidTimeoutMs(timeoutMs)).toBe(true);
    expect(mergeSettings({ openAI: { timeoutMs } }).openAI.timeoutMs).toBe(
      timeoutMs,
    );
  });
  it.each([0, -1, 1.5, MAX_TIMEOUT_MS + 1, NaN, Infinity, "10", null])(
    "rejects invalid timeout %s",
    (timeoutMs) => {
      expect(isValidTimeoutMs(timeoutMs)).toBe(false);
      expect(mergeSettings({ openAI: { timeoutMs } }).openAI.timeoutMs).toBe(
        30_000,
      );
    },
  );
  it.each([1, Number.MAX_SAFE_INTEGER])(
    "preserves safe context %s",
    (maxContextTokens) => {
      expect(isValidContextTokens(maxContextTokens)).toBe(true);
      expect(
        mergeSettings({ openAI: { maxContextTokens } }).openAI.maxContextTokens,
      ).toBe(maxContextTokens);
    },
  );
  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, "10", null])(
    "rejects unsafe context %s",
    (maxContextTokens) => {
      expect(isValidContextTokens(maxContextTokens)).toBe(false);
      expect(
        mergeSettings({ openAI: { maxContextTokens } }).openAI.maxContextTokens,
      ).toBe(8_000);
    },
  );
  it.each([0, 0.5, 15, 100, Number.MAX_SAFE_INTEGER])(
    "preserves expansion cap %s",
    (maxExpansionPercent) => {
      expect(isValidMaxExpansionPercent(maxExpansionPercent)).toBe(true);
      expect(
        mergeSettings({ styleProfile: { maxExpansionPercent } }).styleProfile
          .maxExpansionPercent,
      ).toBe(maxExpansionPercent);
    },
  );
  it.each([-1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "0", null])(
    "rejects invalid expansion cap %s",
    (maxExpansionPercent) => {
      expect(isValidMaxExpansionPercent(maxExpansionPercent)).toBe(false);
      expect(
        mergeSettings({ styleProfile: { maxExpansionPercent } }).styleProfile
          .maxExpansionPercent,
      ).toBe(15);
    },
  );
  it.each([0, 1, 2_000, Number.MAX_SAFE_INTEGER])(
    "preserves enrichment cap %s",
    (maxEnrichmentCharacters) => {
      expect(isValidMaxEnrichmentCharacters(maxEnrichmentCharacters)).toBe(
        true,
      );
      expect(
        mergeSettings({ styleProfile: { maxEnrichmentCharacters } })
          .styleProfile.maxEnrichmentCharacters,
      ).toBe(maxEnrichmentCharacters);
    },
  );
  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "0", null])(
    "rejects invalid enrichment cap %s",
    (maxEnrichmentCharacters) => {
      expect(isValidMaxEnrichmentCharacters(maxEnrichmentCharacters)).toBe(
        false,
      );
      expect(
        mergeSettings({ styleProfile: { maxEnrichmentCharacters } })
          .styleProfile.maxEnrichmentCharacters,
      ).toBe(2_000);
    },
  );
});
