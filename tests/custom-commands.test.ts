import { describe, expect, it, vi } from "vitest";
import { CustomCommandStore } from "../src/commands/CustomCommandStore";
import {
  customCommandDefinition,
  createCustomCommandId,
  type CustomEditorialCommand,
} from "../src/commands/customCommands";
import {
  createDefaultSettings,
  mergeSettings,
  normalizeCustomCommands,
} from "../src/settings/settings";

const command: CustomEditorialCommand = {
  id: "custom-test",
  name: "Correction rapide",
  operation: "correct",
  scopeKind: "selection",
  thinking: "disabled",
  userInstruction: "Conserver le ton.",
  styleProfile: {
    tone: "Direct",
    maxExpansionPercent: 10,
    maxEnrichmentCharacters: 100,
    secondaryLanguages: ["en"],
    latexConventions: { inline: "$" },
  },
};

function setup() {
  const settings = createDefaultSettings();
  const persist = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const changed = vi.fn();
  const store = new CustomCommandStore(() => settings, persist, changed);
  return { settings, persist, changed, store };
}

describe("custom command persistence", () => {
  it("persists only explicit boolean opt-in for automatic application", () => {
    expect(
      normalizeCustomCommands([{ ...command, autoApply: true }])[0]?.autoApply,
    ).toBe(true);
    for (const value of [undefined, false, "true", 1])
      expect(
        normalizeCustomCommands([{ ...command, autoApply: value }])[0]
          ?.autoApply,
      ).toBeUndefined();
  });

  it("creates distinct usable ids even without crypto.randomUUID", () => {
    const originalCrypto = globalThis.crypto;
    vi.stubGlobal("crypto", undefined);
    try {
      const first = createCustomCommandId();
      const second = createCustomCommandId();
      expect(first).toMatch(/^custom-[a-zA-Z0-9-]+$/);
      expect(second).not.toBe(first);
    } finally {
      vi.stubGlobal("crypto", originalCrypto);
    }
  });
  it("migrates old settings without adding any unsolicited preset", () => {
    expect(
      mergeSettings({ openAI: { model: "existing" } }).customCommands,
    ).toEqual([]);
  });

  it("round-trips every preference, copies nested profile data and strips credentials/permissions", () => {
    const persisted = {
      ...command,
      allowProtectedMarkdownChanges: true,
      apiKey: "not-a-real-key",
      baseUrl: "ignored",
    };
    const loaded = mergeSettings({ customCommands: [persisted] });
    expect(loaded.customCommands).toEqual([command]);
    expect(mergeSettings(loaded).customCommands).toEqual([command]);
    loaded.customCommands[0]!.styleProfile!.secondaryLanguages!.push("de");
    loaded.customCommands[0]!.styleProfile!.latexConventions!.inline = "other";
    expect(command.styleProfile?.secondaryLanguages).toEqual(["en"]);
    expect(command.styleProfile?.latexConventions?.inline).toBe("$");
  });

  it("keeps valid siblings while dropping invalid ids/operations/modes and duplicate ids/names", () => {
    expect(
      normalizeCustomCommands([
        null,
        { ...command, id: "marge-correct" },
        { ...command, operation: "write-anything" },
        { ...command, scopeKind: "vault" },
        { ...command, thinking: false },
        { ...command, name: " " },
        command,
        { ...command, id: "custom-other", name: " CORRECTION RAPIDE " },
        { ...command, name: "Another" },
        {
          ...command,
          id: "custom-global",
          name: "Global",
          styleProfile: undefined,
        },
      ]),
    ).toEqual([
      command,
      {
        ...command,
        id: "custom-global",
        name: "Global",
        styleProfile: undefined,
      },
    ]);
  });

  it("derives intervention levels from the operation, never from persisted user input", () => {
    expect(
      customCommandDefinition({ ...command, operation: "restructure" })
        .interventionLevel,
    ).toBe("restructuring");
    expect(customCommandDefinition(command).interventionLevel).toBe(
      "correction",
    );
  });

  it("creates, renames with a stable id and deletes only after successful persistence", async () => {
    const { store, settings, persist, changed } = setup();
    await store.save(command);
    const original = settings.customCommands[0]!;
    await store.save(
      { ...original, name: "Nouveau nom", thinking: "enabled" },
      original,
    );
    expect(settings.customCommands[0]).toMatchObject({
      id: command.id,
      name: "Nouveau nom",
      thinking: "enabled",
    });
    await store.delete(settings.customCommands[0]!);
    expect(settings.customCommands).toEqual([]);
    expect(persist).toHaveBeenCalledTimes(3);
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("rolls back a failed save and allows the next attempt", async () => {
    const { store, settings, persist, changed } = setup();
    persist.mockRejectedValueOnce(new Error("Disk failure"));
    await expect(store.save(command)).rejects.toThrow("Disk failure");
    expect(settings.customCommands).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
    await store.save(command);
    expect(settings.customCommands).toEqual([command]);
  });

  it("rolls back failed deletion without losing a preset", async () => {
    const { store, settings, persist } = setup();
    await store.save(command);
    persist.mockRejectedValueOnce(new Error("Disk failure"));
    await expect(store.delete(settings.customCommands[0]!)).rejects.toThrow(
      "Disk failure",
    );
    expect(settings.customCommands).toEqual([command]);
  });

  it("serializes concurrent creates and refuses duplicate names", async () => {
    const { store, settings, persist } = setup();
    const first = store.save(command);
    const second = store.save({
      ...command,
      id: "custom-other",
      name: " Correction rapide ",
    });
    await first;
    await expect(second).rejects.toThrow("déjà ce nom");
    expect(settings.customCommands).toEqual([command]);
    expect(persist).toHaveBeenCalledOnce();
  });

  it("refuses a stale edit or deletion after another edit", async () => {
    const { store, settings } = setup();
    await store.save(command);
    const original = settings.customCommands[0]!;
    await store.save({ ...original, userInstruction: "New" }, original);
    await expect(
      store.save({ ...original, name: "Stale" }, original),
    ).rejects.toThrow("changé");
    await expect(store.delete(original)).rejects.toThrow("changé");
    expect(settings.customCommands[0]?.userInstruction).toBe("New");
  });

  it("does not resurrect a deleted command from an already open editor", async () => {
    const { store, settings } = setup();
    await store.save(command);
    const original = settings.customCommands[0]!;
    await store.delete(original);
    await expect(
      store.save({ ...original, name: "Stale" }, original),
    ).rejects.toThrow("supprimée");
    expect(settings.customCommands).toEqual([]);
  });

  it("refuses new writes after plugin unload", async () => {
    const { store, persist } = setup();
    store.dispose();
    await expect(store.save(command)).rejects.toThrow("désactivé");
    expect(persist).not.toHaveBeenCalled();
  });
});
