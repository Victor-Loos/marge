import type {
  EditorialOperation,
  EditorialScopeKind,
  ThinkingMode,
  StyleProfile,
} from "../types";
import {
  EDITORIAL_COMMAND_DEFINITIONS,
  type EditorialCommandDefinition,
} from "./editorialCommandDefinitions";

export interface CustomEditorialCommand {
  readonly id: string;
  readonly name: string;
  readonly operation: EditorialOperation;
  readonly scopeKind: EditorialScopeKind;
  readonly thinking: ThinkingMode;
  /** Explicit opt-in; absent or false keeps the review step. */
  readonly autoApply?: boolean;
  readonly userInstruction?: string;
  /** Absent means follow the global profile; present means a saved snapshot. */
  readonly styleProfile?: StyleProfile;
}

export function customCommandDefinition(
  command: CustomEditorialCommand,
): EditorialCommandDefinition {
  const base = EDITORIAL_COMMAND_DEFINITIONS.find(
    ({ operation }) => operation === command.operation,
  );
  if (!base) throw new Error("Opération de commande inconnue.");
  return { ...base, id: command.id, name: command.name };
}

export function customCommandNameKey(name: string): string {
  return name.trim().normalize("NFC").toLocaleLowerCase("fr");
}

export function createCustomCommandId(): string {
  const suffix =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `custom-${suffix}`;
}
