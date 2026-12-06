import {
  customCommandNameKey,
  type CustomEditorialCommand,
} from "./customCommands";
import {
  normalizeCustomCommands,
  type MargeSettings,
} from "../settings/settings";

export class CustomCommandStore {
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly getSettings: () => MargeSettings,
    private readonly persist: () => Promise<void>,
    private readonly changed: () => void,
  ) {}

  dispose() {
    this.disposed = true;
  }
  getCommands(): readonly CustomEditorialCommand[] {
    return this.getSettings().customCommands;
  }

  save(
    command: CustomEditorialCommand,
    original?: CustomEditorialCommand,
  ): Promise<void> {
    return this.update((commands) => {
      const clean = normalizeCustomCommands([command])[0];
      if (!clean)
        throw new Error("La commande contient des réglages invalides.");
      const current = commands.find(({ id }) => id === clean.id);
      if (
        original
          ? JSON.stringify(current) !== JSON.stringify(original)
          : current !== undefined
      )
        throw new Error(
          "Cette commande a changé ou a été supprimée. Rouvrez-la avant de l’enregistrer.",
        );
      if (
        commands.some(
          ({ id, name }) =>
            id !== clean.id &&
            customCommandNameKey(name) === customCommandNameKey(clean.name),
        )
      )
        throw new Error("Une commande porte déjà ce nom.");
      return current
        ? commands.map((entry) => (entry.id === clean.id ? clean : entry))
        : [...commands, clean];
    });
  }

  delete(original: CustomEditorialCommand): Promise<void> {
    return this.update((commands) => {
      if (
        JSON.stringify(commands.find(({ id }) => id === original.id)) !==
        JSON.stringify(original)
      )
        throw new Error(
          "Cette commande a changé. Rouvrez la liste avant de la supprimer.",
        );
      return commands.filter(({ id }) => id !== original.id);
    });
  }

  private update(
    transform: (commands: CustomEditorialCommand[]) => CustomEditorialCommand[],
  ): Promise<void> {
    const task = this.queue.then(async () => {
      if (this.disposed) throw new Error("Le plugin a été désactivé.");
      const settings = this.getSettings();
      const previous = settings.customCommands;
      const next = transform(previous);
      settings.customCommands = next;
      try {
        await this.persist();
      } catch (error) {
        if (settings.customCommands === next)
          settings.customCommands = previous;
        throw error;
      }
      if (!this.disposed) this.changed();
    });
    this.queue = task.catch(() => undefined);
    return task;
  }
}
