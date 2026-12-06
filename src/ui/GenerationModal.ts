import { Modal, type App } from "obsidian";
import { generationPreview } from "./generationPreview";
import { appendWorkflowHeader } from "./modalLayout";

export type GenerationResult<T> =
  | { readonly kind: "success"; readonly value: T }
  | { readonly kind: "cancelled" }
  | { readonly kind: "navigate"; readonly step: 1 | 3 }
  | { readonly kind: "error"; readonly error: unknown };

export class GenerationModal<T> extends Modal {
  private readonly abortController = new AbortController();
  private settled = false;
  private progressTimer?: ReturnType<typeof setTimeout>;
  private latestProgress = "";
  private elapsedTimer?: ReturnType<typeof setInterval>;
  private statusEl?: HTMLElement;
  private previewEl?: HTMLElement;
  private readonly result: Promise<GenerationResult<T>>;
  private resolveResult!: (value: GenerationResult<T>) => void;

  constructor(
    app: App,
    private readonly commandName: string,
    private readonly generate: (
      signal: AbortSignal,
      onProgress: (content: string) => void,
    ) => Promise<T>,
    private readonly options?: { canReview?: boolean },
  ) {
    super(app);
    this.result = new Promise((resolve) => {
      this.resolveResult = resolve;
    });
  }

  openAndWait(): Promise<GenerationResult<T>> {
    this.open();
    return this.result;
  }

  onOpen(): void {
    this.modalEl.classList.add("marge-modal", "marge-modal--generation");
    this.contentEl.classList.add("marge-generation", "marge-modal-content");
    this.contentEl.replaceChildren();
    appendWorkflowHeader(this, this.commandName, 2, {
      available: this.options?.canReview ? [1, 3] : [1],
      navigate: (step) => {
        if (this.settled || step === 2) return;
        this.abortController.abort();
        this.settle({ kind: "navigate", step });
        this.close();
      },
    });
    const state = document.createElement("div");
    state.className = "marge-generation-state";
    const spinner = document.createElement("span");
    spinner.className = "marge-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const stateCopy = document.createElement("div");

    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.textContent = "Génération de la proposition en cours…";
    status.className = "marge-generation-status";
    this.statusEl = status;
    const elapsed = document.createElement("p");
    elapsed.className = "marge-generation-elapsed";
    elapsed.setAttribute("aria-live", "off");
    const started = Date.now();
    const updateElapsed = () => {
      const seconds = Math.floor((Date.now() - started) / 1000);
      const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      elapsed.textContent = `${duration} écoulées · Le modèle peut prendre plusieurs minutes.`;
    };
    updateElapsed();
    this.elapsedTimer = setInterval(updateElapsed, 1000);
    stateCopy.append(status, elapsed);
    state.append(spinner, stateCopy);
    this.contentEl.append(state);

    const preview = document.createElement("pre");
    preview.className = "marge-diff-text marge-generation-preview";
    preview.setAttribute(
      "aria-label",
      "Aperçu provisoire non validé, aucune modification de la note",
    );
    preview.hidden = true;
    this.previewEl = preview;
    const warning = document.createElement("p");
    warning.className = "marge-notice marge-notice--subtle";
    warning.textContent =
      "L’aperçu du flux n’est pas une proposition validée. La note reste inchangée ; le diff n’apparaîtra qu’après validation de la réponse complète.";
    this.contentEl.append(warning, preview);

    const actions = document.createElement("div");
    actions.className = "modal-button-container marge-modal-actions";
    const hint = document.createElement("span");
    hint.className = "marge-shortcut-hint";
    hint.textContent = "Échap pour annuler";
    actions.append(hint);

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Annuler la génération";
    cancel.title = "Raccourci : Échap";
    cancel.addEventListener("click", () => this.close());
    actions.append(cancel);
    this.contentEl.append(actions);
    cancel.focus();
    this.scope.register(null, "Escape", () => {
      this.close();
      return false;
    });

    void this.runGeneration();
  }

  onClose(): void {
    if (this.elapsedTimer !== undefined) clearInterval(this.elapsedTimer);
    this.elapsedTimer = undefined;
    if (this.progressTimer !== undefined) clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
    this.statusEl = undefined;
    this.previewEl = undefined;
    this.contentEl.replaceChildren();
    if (!this.settled) {
      this.abortController.abort();
      this.settle({ kind: "cancelled" });
    }
  }

  private updateProgress(content: string) {
    if (this.settled || this.abortController.signal.aborted) return;
    this.latestProgress = content;
    if (this.progressTimer !== undefined) return;
    this.progressTimer = setTimeout(() => {
      this.progressTimer = undefined;
      if (this.settled || this.abortController.signal.aborted) return;
      if (this.statusEl)
        this.statusEl.textContent = `Génération en cours : ${this.latestProgress.length} caractères de flux reçus…`;
      if (this.previewEl) {
        const preview = generationPreview(this.latestProgress);
        this.previewEl.textContent = preview;
        this.previewEl.hidden = preview.length === 0;
      }
    }, 150);
  }

  private async runGeneration(): Promise<void> {
    try {
      const value = await this.generate(
        this.abortController.signal,
        (content) => this.updateProgress(content),
      );
      if (this.abortController.signal.aborted) {
        this.settle({ kind: "cancelled" });
      } else {
        this.settle({ kind: "success", value });
      }
    } catch (error) {
      if (this.abortController.signal.aborted) {
        this.settle({ kind: "cancelled" });
      } else {
        this.settle({ kind: "error", error });
      }
    } finally {
      this.close();
    }
  }

  private settle(result: GenerationResult<T>): void {
    if (this.settled) {
      return;
    }
    this.settled = true;
    this.resolveResult(result);
  }
}
