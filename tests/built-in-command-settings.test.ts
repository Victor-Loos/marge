import { afterEach, describe, expect, it, vi } from "vitest";
import type { MargeSettingsHost } from "../src/settings/MargeSettingTab";
import { createDefaultSettings, mergeSettings } from "../src/settings/settings";
import { EDITORIAL_COMMAND_DEFINITIONS } from "../src/commands/editorialCommandDefinitions";
import { registerEditorialCommands } from "../src/commands/registerEditorialCommands";
import { createCommandHost } from "./helpers/commandHost";
import { appendBuiltInCommandSettings } from "../src/settings/builtInCommands";

vi.mock("obsidian", async () => {
  const { CommandMarkdownView, CommandNotice } = await import(
    "./helpers/commandHost"
  );
  class Setting {
    readonly descEl = document.createElement("div");
    private readonly nameEl = document.createElement("span");
    private readonly row = document.createElement("div");
    readonly settingEl = this.row;
    constructor(container: HTMLElement) {
      this.row.className = "setting-item";
      this.row.append(this.nameEl, this.descEl);
      container.append(this.row);
    }
    setName(name: string) {
      this.nameEl.textContent = name;
      return this;
    }
    addDropdown(
      build: (dropdown: {
        selectEl: HTMLSelectElement;
        addOption(value: string, label: string): typeof dropdown;
        setValue(value: string): typeof dropdown;
        setDisabled(value: boolean): typeof dropdown;
        onChange(callback: (value: string) => Promise<void>): typeof dropdown;
      }) => unknown,
    ) {
      const selectEl = document.createElement("select");
      this.row.append(selectEl);
      const dropdown = {
        selectEl,
        addOption(value: string, label: string) {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = label;
          selectEl.append(option);
          return dropdown;
        },
        setValue(value: string) {
          selectEl.value = value;
          return dropdown;
        },
        setDisabled(value: boolean) {
          selectEl.disabled = value;
          return dropdown;
        },
        onChange(callback: (value: string) => Promise<void>) {
          selectEl.addEventListener("change", () => {
            void callback(selectEl.value);
          });
          return dropdown;
        },
      };
      build(dropdown);
      return this;
    }
    addToggle(
      build: (toggle: {
        setValue(value: boolean): typeof toggle;
        setDisabled(value: boolean): typeof toggle;
        onChange(callback: (value: boolean) => Promise<void>): typeof toggle;
      }) => unknown,
    ) {
      const input = document.createElement("input");
      input.type = "checkbox";
      input.setAttribute("aria-label", this.nameEl.textContent!);
      this.row.append(input);
      const toggle = {
        setValue(value: boolean) {
          input.checked = value;
          return toggle;
        },
        setDisabled(value: boolean) {
          input.disabled = value;
          return toggle;
        },
        onChange(callback: (value: boolean) => Promise<void>) {
          input.addEventListener("change", () => {
            void callback(input.checked);
          });
          return toggle;
        },
      };
      build(toggle);
      return this;
    }
  }
  return { Setting, MarkdownView: CommandMarkdownView, Notice: CommandNotice };
});
afterEach(() => {
  document.body.replaceChildren();
});

function setup(disabled: string[] = []) {
  const commandHost = createCommandHost();
  const settings = createDefaultSettings();
  settings.disabledBuiltInCommands = disabled;
  const run = vi.fn().mockResolvedValue(undefined);
  const refresh = registerEditorialCommands(
    commandHost.asPlugin(),
    run,
    undefined,
    () => settings.disabledBuiltInCommands,
  );
  const host: MargeSettingsHost = {
    settings,
    saveSettings: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    refreshEditorialCommands: vi.fn(refresh),
  };
  const container = document.createElement("section");
  document.body.append(container);
  appendBuiltInCommandSettings(container, host);
  return { ...commandHost, host, container, run };
}
function toggle(container: HTMLElement, name: string) {
  const node = Array.from(
    container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  ).find((input) => input.getAttribute("aria-label") === name);
  if (!node) throw new Error(`Missing toggle ${name}`);
  return node;
}
function change(input: HTMLInputElement, enabled: boolean) {
  input.checked = enabled;
  input.dispatchEvent(new Event("change"));
}

describe("built-in command settings", () => {
  it("persists automatic application for one command and keeps it when disabled", async () => {
    const { host, container } = setup();
    const select = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Application des changements : Corriger"]',
    )!;
    expect(select.value).toBe("review");
    select.value = "auto";
    select.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(select.disabled).toBe(false));
    expect(mergeSettings(host.settings).autoApplyBuiltInCommands).toEqual([
      "marge-correct",
    ]);
    change(toggle(container, "Corriger"), false);
    await vi.waitFor(() => expect(host.saveSettings).toHaveBeenCalledTimes(2));
    expect(host.settings.autoApplyBuiltInCommands).toEqual(["marge-correct"]);
    expect(
      Array.from(container.querySelectorAll("select"))
        .slice(1)
        .every((other) => other.value === "review"),
    ).toBe(true);
  });
  it("restores review mode if saving automatic mode fails", async () => {
    const { host, container } = setup();
    vi.mocked(host.saveSettings).mockRejectedValueOnce(
      new Error("Cannot save"),
    );
    const select = container.querySelector<HTMLSelectElement>("select")!;
    select.value = "auto";
    select.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(select.value).toBe("review"));
    expect(select.disabled).toBe(false);
    expect(host.settings.autoApplyBuiltInCommands).toEqual([]);
    expect(container.querySelector<HTMLElement>('[role="alert"]')?.hidden).toBe(
      false,
    );
  });
  it.each(EDITORIAL_COMMAND_DEFINITIONS)(
    "disables and re-enables $id individually, persists it and refreshes the actual palette",
    async ({ id, name }) => {
      const { host, container, commands } = setup();
      const input = toggle(container, name);
      expect(input.checked).toBe(true);
      change(input, false);
      expect(input.disabled).toBe(true);
      await vi.waitFor(() =>
        expect(commands.some((command) => command.id === id)).toBe(false),
      );
      expect(host.settings.disabledBuiltInCommands).toEqual([id]);
      expect(
        mergeSettings(JSON.parse(JSON.stringify(host.settings)))
          .disabledBuiltInCommands,
      ).toEqual([id]);
      expect(commands).toHaveLength(6);
      expect(input.disabled).toBe(false);
      change(input, true);
      await vi.waitFor(() => expect(commands).toHaveLength(7));
      expect(host.settings.disabledBuiltInCommands).toEqual([]);
      expect(host.saveSettings).toHaveBeenCalledTimes(2);
    },
  );
  it("shows persisted disabled switches and keeps other commands enabled", () => {
    const { container } = setup(["marge-correct", "marge-condense"]);
    expect(toggle(container, "Corriger").checked).toBe(false);
    expect(toggle(container, "Condenser").checked).toBe(false);
    expect(toggle(container, "Reformuler").checked).toBe(true);
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(
      7,
    );
  });
  it("restores the switch and registration after a save fails, then allows retrying", async () => {
    const { host, container, commands } = setup(["marge-condense"]);
    vi.mocked(host.saveSettings).mockRejectedValueOnce(
      new Error("Storage unavailable"),
    );
    const input = toggle(container, "Corriger");
    change(input, false);
    await vi.waitFor(() =>
      expect(
        container.querySelector<HTMLElement>('[role="alert"]')?.hidden,
      ).toBe(false),
    );
    expect(input.checked).toBe(true);
    expect(input.disabled).toBe(false);
    expect(host.settings.disabledBuiltInCommands).toEqual(["marge-condense"]);
    expect(commands.some(({ id }) => id === "marge-correct")).toBe(true);
    change(input, false);
    await vi.waitFor(() =>
      expect(commands.some(({ id }) => id === "marge-correct")).toBe(false),
    );
    expect(container.querySelector<HTMLElement>('[role="alert"]')?.hidden).toBe(
      true,
    );
  });
});
