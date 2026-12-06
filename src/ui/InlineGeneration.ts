import { setIcon, type Editor, type MarkdownView } from "obsidian";
import type { GenerationResult } from "./GenerationModal";
import type { GetEditorAnchor } from "./editorAnchors";

/** A cancellable background request. The floating icon never focuses the editor
 * or inserts a widget into its text, and is removed on every completion path. */
export class InlineGeneration<T> {
  private readonly abort = new AbortController();
  private resolve!: (result: GenerationResult<T>) => void;
  private readonly result = new Promise<GenerationResult<T>>((resolve) => {
    this.resolve = resolve;
  });
  private settled = false;
  private opened = false;
  private element?: HTMLButtonElement;
  private timer?: ReturnType<typeof setInterval>;
  private doc?: Document;
  private win?: Window | null;

  constructor(
    private readonly editor: Editor,
    private readonly view: MarkdownView,
    private readonly name: string,
    private readonly anchorOffset: number,
    private readonly generate: (signal: AbortSignal) => Promise<T>,
    private readonly getAnchor?: GetEditorAnchor,
  ) {}

  openAndWait(): Promise<GenerationResult<T>> {
    if (this.opened || this.settled) return this.result;
    this.opened = true;
    const source = this.editor.getValue();
    const path = this.view.file?.path;
    const isCurrent = () =>
      this.view.contentEl.isConnected &&
      this.view.file?.path === path &&
      this.view.editor === this.editor &&
      this.editor.getValue() === source;
    this.doc = this.view.contentEl.ownerDocument;
    this.win = this.doc.defaultView;
    const button = this.doc.createElement("button");
    button.type = "button";
    button.className = "marge-inline-generation";
    button.setAttribute("aria-label", `Annuler la génération : ${this.name}`);
    button.title = `${this.name} en cours · Cliquez ou appuyez sur Échap pour annuler`;
    const spinner = this.doc.createElement("span");
    spinner.className = "marge-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const cancel = this.doc.createElement("span");
    cancel.className = "marge-inline-generation-cancel";
    cancel.setAttribute("aria-hidden", "true");
    setIcon(cancel, "x");
    const status = this.doc.createElement("span");
    status.className = "marge-inline-generation-status";
    status.setAttribute("role", "status");
    status.textContent = `${this.name} en cours. Échap pour annuler.`;
    button.append(spinner, cancel, status);
    button.addEventListener("pointerdown", (event) => event.preventDefault());
    button.addEventListener("click", () => this.close());
    this.element = button;
    this.doc.body.append(button);
    this.doc.addEventListener("keydown", this.keydown, true);
    this.doc.addEventListener("scroll", this.position, true);
    this.win?.addEventListener("resize", this.position);
    this.win?.visualViewport?.addEventListener("resize", this.position);
    this.win?.visualViewport?.addEventListener("scroll", this.position);
    this.position();
    this.timer = setInterval(() => {
      if (!isCurrent()) this.close();
      else this.position();
    }, 200);
    void Promise.resolve()
      .then(() => {
        if (this.abort.signal.aborted) return;
        return this.generate(this.abort.signal);
      })
      .then(
        (value) => {
          if (this.settled) return;
          if (!isCurrent()) {
            this.close();
            return;
          }
          this.finish(
            this.abort.signal.aborted
              ? { kind: "cancelled" }
              : { kind: "success", value: value as T },
          );
        },
        (error: unknown) =>
          this.finish(
            this.abort.signal.aborted
              ? { kind: "cancelled" }
              : { kind: "error", error },
          ),
      );
    return this.result;
  }

  close(): void {
    if (this.settled) return;
    this.abort.abort();
    this.finish({ kind: "cancelled" });
  }

  private finish(result: GenerationResult<T>) {
    if (this.settled) return;
    this.settled = true;
    if (this.timer !== undefined) clearInterval(this.timer);
    this.doc?.removeEventListener("keydown", this.keydown, true);
    this.doc?.removeEventListener("scroll", this.position, true);
    this.win?.removeEventListener("resize", this.position);
    this.win?.visualViewport?.removeEventListener("resize", this.position);
    this.win?.visualViewport?.removeEventListener("scroll", this.position);
    this.element?.remove();
    this.resolve(result);
  }

  private keydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing || event.defaultPrevented)
      return;
    // An Escape in another pane/dialog belongs to that interface.
    const target = event.target;
    if (
      target instanceof this.doc!.defaultView!.Node &&
      target !== this.doc?.body &&
      !this.view.containerEl.contains(target) &&
      target !== this.element
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    this.close();
  };

  private position = () => {
    if (!this.element || this.settled) return;
    const root = this.view.contentEl.getBoundingClientRect();
    const viewport = this.win?.visualViewport;
    const minX = Math.max(root.left + 4, (viewport?.offsetLeft ?? 0) + 4);
    const minY = Math.max(root.top + 4, (viewport?.offsetTop ?? 0) + 4);
    const width = this.element.offsetWidth || 28;
    const height = this.element.offsetHeight || 28;
    const maxX = Math.min(
      root.right - width - 4,
      (viewport?.offsetLeft ?? 0) +
        (viewport?.width ?? this.win?.innerWidth ?? root.right) -
        width -
        4,
    );
    const maxY = Math.min(
      root.bottom - height - 4,
      (viewport?.offsetTop ?? 0) +
        (viewport?.height ?? this.win?.innerHeight ?? root.bottom) -
        height -
        4,
    );
    this.element.hidden =
      root.width <= 0 || root.height <= 0 || maxX < minX || maxY < minY;
    const anchor = this.getAnchor?.(this.editor, this.anchorOffset);
    // If the target is folded/offscreen, keep cancellation available in the
    // editor's corner without scrolling the note to reveal it.
    const visible =
      anchor &&
      anchor.bottom >= minY &&
      anchor.top <= maxY + height &&
      anchor.right >= minX &&
      anchor.left <= maxX + width;
    const left = visible ? anchor.right + 6 : maxX;
    const top = visible ? anchor.top - 3 : minY;
    this.element.style.left = `${Math.max(minX, Math.min(left, maxX))}px`;
    this.element.style.top = `${Math.max(minY, Math.min(top, maxY))}px`;
  };
}
