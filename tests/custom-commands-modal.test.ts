import type { Plugin } from "obsidian";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createModalHost,
  button,
  resetModalHost,
  vaultWrites,
} from "./helpers/modalHost";

vi.mock("obsidian", () => ({ ...createModalHost(), Notice: class {} }));
import { App } from "obsidian";
import { CustomCommandManager } from "../src/commands/CustomCommandManager";
import { CustomCommandStore } from "../src/commands/CustomCommandStore";
import { createDefaultSettings } from "../src/settings/settings";
import { EDITORIAL_COMMAND_DEFINITIONS } from "../src/commands/editorialCommandDefinitions";

afterEach(() => {
  resetModalHost();
  for (const write of Object.values(vaultWrites))
    expect(write).not.toHaveBeenCalled();
});

function setup() {
  const settings = createDefaultSettings();
  settings.styleProfile = {
    tone: "Direct",
    primaryLanguage: "fr",
    latexConventions: { inline: "$", block: "$$" },
    secondaryLanguages: ["en"],
    maxExpansionPercent: 10,
    maxEnrichmentCharacters: 100,
  };
  const persist = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const changed = vi.fn();
  const store = new CustomCommandStore(() => settings, persist, changed);
  const cleanups: (() => void)[] = [];
  const plugin = {
    app: new App(),
    register: (callback: () => void) => {
      cleanups.push(callback);
    },
  } as unknown as Plugin;
  const manager = new CustomCommandManager(plugin, store, () => settings);
  return {
    settings,
    persist,
    changed,
    store,
    manager,
    unload: () => cleanups.forEach((callback) => callback()),
  };
}

function control<
  T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
>(label: string): T {
  const element = Array.from(document.querySelectorAll("label")).find(
    (entry) => entry.textContent === label,
  );
  const input = element ? document.getElementById(element.htmlFor) : null;
  if (!input) throw new Error(`Missing control: ${label}`);
  return input as T;
}

function editor() {
  return document.querySelector<HTMLElement>(".marge-modal--command-editor")!;
}

async function create(
  host: ReturnType<typeof setup>,
  name = "Correction rapide",
) {
  const done = host.manager.create();
  control<HTMLInputElement>("Nom de la commande").value = name;
  button(editor(), "Enregistrer").click();
  await done;
}

describe("custom commands in the real DOM", () => {
  it("saves, displays and disables automatic application for a custom command", async () => {
    const host = setup();
    const creating = host.manager.create();
    control<HTMLInputElement>("Nom de la commande").value = "Rapide";
    const application = control<HTMLSelectElement>(
      "Application des changements",
    );
    expect(application.value).toBe("review");
    application.value = "auto";
    button(editor(), "Enregistrer").click();
    await creating;
    expect(host.settings.customCommands[0]?.autoApply).toBe(true);
    host.manager.manage();
    expect(
      document.querySelector(".marge-command-card")?.textContent,
    ).toContain("Mode auto");
    button(document.body, "Modifier").click();
    expect(
      control<HTMLSelectElement>("Application des changements").value,
    ).toBe("auto");
    control<HTMLSelectElement>("Application des changements").value = "review";
    button(editor(), "Enregistrer").click();
    await vi.waitFor(() =>
      expect(host.settings.customCommands[0]?.autoApply).toBeUndefined(),
    );
  });

  it("discloses the metadata sent by saved link commands before they are saved", async () => {
    const host = setup();
    const done = host.manager.create();
    const operation = control<HTMLSelectElement>("Opération");
    const disclosure = Array.from(
      editor().querySelectorAll<HTMLParagraphElement>("p"),
    ).find((entry) => entry.textContent?.includes("40 notes"))!;
    expect(disclosure.hidden).toBe(true);
    operation.value = "suggest-links";
    operation.dispatchEvent(new Event("change"));
    expect(disclosure.hidden).toBe(false);
    expect(disclosure.textContent).toContain("Aucun contenu d’une autre note");
    button(editor(), "Annuler").click();
    await done;
    expect(host.persist).not.toHaveBeenCalled();
  });

  it("creates a named command with all profile conventions copied, without touching the note", async () => {
    const host = setup();
    const done = host.manager.create();
    control<HTMLInputElement>("Nom de la commande").value =
      "  Correction rapide  ";
    control<HTMLTextAreaElement>("Consigne").value = "  Conserve mon ton  ";
    control<HTMLSelectElement>("Raisonnement (thinking)").value = "disabled";
    control<HTMLInputElement>("Ton").value = "Académique";
    button(editor(), "Enregistrer").click();
    await done;
    expect(host.settings.customCommands[0]).toMatchObject({
      name: "Correction rapide",
      userInstruction: "Conserve mon ton",
      thinking: "disabled",
      styleProfile: { ...host.settings.styleProfile, tone: "Académique" },
    });
    expect(host.settings.styleProfile.tone).toBe("Direct");
    expect(
      host.settings.customCommands[0]?.styleProfile?.secondaryLanguages,
    ).not.toBe(host.settings.styleProfile.secondaryLanguages);
    expect(host.persist).toHaveBeenCalledOnce();
    expect(editor()).toBeNull();
  });

  it("can follow the global style and does not store a snapshot", async () => {
    const host = setup();
    const done = host.manager.create();
    control<HTMLInputElement>("Nom de la commande").value = "Global";
    const profileMode = control<HTMLSelectElement>("Profil de style");
    profileMode.value = "global";
    profileMode.dispatchEvent(new Event("change"));
    expect(control<HTMLInputElement>("Ton").disabled).toBe(true);
    button(editor(), "Enregistrer").click();
    await done;
    expect(host.settings.customCommands[0]).not.toHaveProperty("styleProfile");
  });

  it("prevents duplicate names and blank names without persisting", async () => {
    const host = setup();
    await create(host);
    const done = host.manager.create();
    button(editor(), "Enregistrer").click();
    expect(host.persist).toHaveBeenCalledOnce();
    control<HTMLInputElement>("Nom de la commande").value =
      " correction RAPIDE ";
    button(editor(), "Enregistrer").click();
    expect(editor().querySelector('[role="alert"]')?.textContent).toContain(
      "déjà ce nom",
    );
    expect(host.persist).toHaveBeenCalledOnce();
    button(editor(), "Annuler").click();
    await done;
  });

  it("keeps the editor and entered values on a disk error so saving can be retried", async () => {
    const host = setup();
    host.persist.mockRejectedValueOnce(new Error("Disk failure"));
    const done = host.manager.create();
    control<HTMLInputElement>("Nom de la commande").value = "Retry";
    button(editor(), "Enregistrer").click();
    await vi.waitFor(() =>
      expect(editor().querySelector('[role="alert"]')?.textContent).toBe(
        "Disk failure",
      ),
    );
    expect(host.settings.customCommands).toEqual([]);
    expect(control<HTMLInputElement>("Nom de la commande").value).toBe("Retry");
    button(editor(), "Enregistrer").click();
    await done;
    expect(host.settings.customCommands[0]?.name).toBe("Retry");
  });

  it("edits an existing command, retains its id and updates the list", async () => {
    const host = setup();
    await create(host);
    const id = host.settings.customCommands[0]!.id;
    host.manager.manage();
    const list = document.querySelector<HTMLElement>(".marge-modal--commands")!;
    button(list, "Modifier").click();
    expect(control<HTMLInputElement>("Nom de la commande").value).toBe(
      "Correction rapide",
    );
    control<HTMLInputElement>("Nom de la commande").value = "Renamed";
    button(editor(), "Enregistrer").click();
    await vi.waitFor(() =>
      expect(list.querySelector("article h3")?.textContent).toBe("Renamed"),
    );
    expect(host.settings.customCommands[0]?.id).toBe(id);
  });

  it("shows an empty state and lets the management dialog create a command", async () => {
    const host = setup();
    host.manager.manage();
    const list = document.querySelector<HTMLElement>(".marge-modal--commands")!;
    expect(list.textContent).toContain("Aucune commande enregistrée");
    button(list, "Créer une commande").click();
    control<HTMLInputElement>("Nom de la commande").value = "From list";
    button(editor(), "Enregistrer").click();
    await vi.waitFor(() => expect(list.textContent).toContain("From list"));
  });

  it("requires confirmation for deletion and can cancel it", async () => {
    const host = setup();
    await create(host);
    host.manager.manage();
    const list = document.querySelector<HTMLElement>(".marge-modal--commands")!;
    button(list, "Supprimer").click();
    expect(host.settings.customCommands).toHaveLength(1);
    button(list, "Annuler").click();
    expect(host.settings.customCommands).toHaveLength(1);
    button(list, "Supprimer").click();
    button(list, "Confirmer la suppression").click();
    await vi.waitFor(() => expect(host.settings.customCommands).toEqual([]));
    await vi.waitFor(() =>
      expect(list.textContent).toContain("Aucune commande enregistrée"),
    );
  });

  it("copies a request while dropping consent to edit protected zones", async () => {
    const host = setup();
    const done = host.manager.saveRequest(
      EDITORIAL_COMMAND_DEFINITIONS[1],
      {
        scopeKind: "section",
        thinking: "disabled",
        userInstruction: "Court",
        allowProtectedMarkdownChanges: true,
      },
      host.settings.styleProfile,
    );
    expect(control<HTMLSelectElement>("Opération").value).toBe("rephrase");
    expect(control<HTMLSelectElement>("Périmètre dans la palette").value).toBe(
      "section",
    );
    expect(control<HTMLTextAreaElement>("Consigne").value).toBe("Court");
    control<HTMLInputElement>("Nom de la commande").value = "From request";
    button(editor(), "Enregistrer").click();
    await done;
    expect(host.settings.customCommands[0]).not.toHaveProperty(
      "allowProtectedMarkdownChanges",
    );
  });

  it("cancels open editors and prevents saving after unload", async () => {
    const host = setup();
    const done = host.manager.create();
    host.unload();
    await done;
    expect(document.querySelector(".marge-modal")).toBeNull();
    expect(host.persist).not.toHaveBeenCalled();
    await host.manager.create();
    expect(document.querySelector(".marge-modal")).toBeNull();
  });

  it("renders user names and instructions as plain text", async () => {
    const host = setup();
    const done = host.manager.create();
    control<HTMLInputElement>("Nom de la commande").value =
      '<img src="x" onerror="alert(1)">';
    control<HTMLTextAreaElement>("Consigne").value =
      "<script>untrusted</script>";
    button(editor(), "Enregistrer").click();
    await done;
    host.manager.manage();
    expect(document.querySelector("article img, article script")).toBeNull();
    expect(document.querySelector("article")?.textContent).toContain(
      "<script>untrusted</script>",
    );
  });
});
