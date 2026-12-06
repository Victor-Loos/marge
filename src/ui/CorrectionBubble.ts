import { setIcon } from "obsidian";

interface BubbleOptions {
  id: string;
  anchor: HTMLElement;
  text: string;
  dependent: boolean;
  save(text: string): void;
  undo(): void;
  close(): void;
}
interface LineBubbleOptions {
  anchor: HTMLElement;
  undo(): void;
  remove(): void;
  close(): void;
}
let nextBubbleId = 0;

/** A local editor anchored to the reviewed word; it never writes to the note. */
export class CorrectionBubble {
  readonly element: HTMLElement;
  private readonly input: HTMLTextAreaElement;
  private readonly error: HTMLElement;
  private readonly dependency: HTMLElement;
  private options?: BubbleOptions;
  private lineOptions?: LineBubbleOptions;
  private readonly row: HTMLElement;
  private readonly lineActions: HTMLElement;
  private initialInput = "";
  private anchor?: HTMLElement;
  private readonly observer?: ResizeObserver;
  private readonly win: Window | null;

  constructor(
    private readonly modal: HTMLElement,
    private readonly content: HTMLElement,
  ) {
    const doc = content.ownerDocument;
    this.win = doc.defaultView;
    this.element = doc.createElement("section");
    this.element.className = "marge-review-editor marge-correction-bubble";
    this.element.id = `marge-correction-bubble-${++nextBubbleId}`;
    this.element.hidden = true;
    this.element.setAttribute("role", "dialog");
    this.element.setAttribute("aria-label", "Modifier une correction");
    const row = doc.createElement("div");
    this.row = row;
    row.className = "marge-correction-bubble-row";
    this.input = doc.createElement("textarea");
    this.input.setAttribute("aria-label", "Texte à conserver");
    this.input.rows = 1;
    const save = doc.createElement("button");
    save.type = "button";
    save.className = "marge-bubble-save";
    save.setAttribute("aria-label", "Enregistrer la correction");
    save.title = "Valider la correction (Entrée)";
    setIcon(save, "check");
    save.addEventListener("click", () => this.save());
    const undo = doc.createElement("button");
    undo.type = "button";
    undo.className = "marge-bubble-undo";
    undo.setAttribute("aria-label", "Revenir à la version précédente");
    undo.title = "Revenir à la version précédente";
    setIcon(undo, "undo-2");
    undo.addEventListener("click", () => {
      if (!this.options) return;
      // Discard an unsaved edit before stepping back through validated versions.
      if (this.input.value !== this.initialInput)
        this.replaceText(this.options.text);
      else this.options.undo();
    });
    this.dependency = doc.createElement("p");
    this.dependency.className = "marge-bubble-dependency";
    this.dependency.id = `${this.element.id}-dependency`;
    this.dependency.textContent =
      "Modifications Markdown liées : elles sont conservées ou annulées ensemble.";
    this.error = doc.createElement("p");
    this.error.className = "marge-review-validation marge-bubble-error";
    this.error.id = `${this.element.id}-error`;
    this.error.setAttribute("role", "alert");
    this.error.hidden = true;
    this.input.setAttribute(
      "aria-describedby",
      `${this.dependency.id} ${this.error.id}`,
    );
    row.append(this.input, save, undo);
    this.lineActions = doc.createElement("div");
    this.lineActions.className = "marge-line-actions";
    this.lineActions.hidden = true;
    for (const [label, icon, action] of [
      [
        "Annuler les modifications de la ligne",
        "undo-2",
        () => this.lineOptions?.undo(),
      ],
      ["Supprimer la ligne", "trash-2", () => this.lineOptions?.remove()],
    ] as const) {
      const button = doc.createElement("button");
      button.type = "button";
      const glyph = doc.createElement("span");
      setIcon(glyph, icon);
      const text = doc.createElement("span");
      text.textContent = label;
      button.append(glyph, text);
      button.addEventListener("click", action);
      this.lineActions.append(button);
    }
    this.element.append(row, this.lineActions, this.dependency, this.error);
    this.element.addEventListener("keydown", (event) => {
      if (!this.lineOptions || event.isComposing || event.key !== "Escape")
        return;
      event.preventDefault();
      event.stopPropagation();
      this.lineOptions.close();
    });
    content.append(this.element);
    this.input.addEventListener("input", () => {
      this.resize();
      this.position();
    });
    this.input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        this.options?.close();
      } else if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.save();
      }
    });
    content.addEventListener("scroll", this.position, true);
    modal.addEventListener("pointerdown", this.outside);
    this.win?.addEventListener("resize", this.position);
    this.win?.visualViewport?.addEventListener("resize", this.position);
    this.win?.visualViewport?.addEventListener("scroll", this.position);
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(this.position);
      this.observer.observe(modal);
    }
  }

  open(options: BubbleOptions) {
    this.lineOptions = undefined;
    this.element.classList.remove("marge-line-bubble");
    this.element.setAttribute("aria-label", "Modifier une correction");
    this.row.hidden = false;
    this.lineActions.hidden = true;
    this.options = options;
    this.input.value = options.text;
    this.initialInput = this.input.value;
    this.error.hidden = true;
    this.input.removeAttribute("aria-invalid");
    this.dependency.hidden = !options.dependent;
    this.element.hidden = false;
    this.setAnchor(options.anchor);
    this.resize();
    this.position();
    this.input.focus({ preventScroll: true });
    this.input.select();
  }

  openLine(options: LineBubbleOptions) {
    this.options = undefined;
    this.lineOptions = options;
    this.element.classList.add("marge-line-bubble");
    this.element.setAttribute("aria-label", "Actions de la ligne");
    this.row.hidden = true;
    this.lineActions.hidden = false;
    this.dependency.hidden = true;
    this.error.hidden = true;
    this.element.hidden = false;
    this.setAnchor(options.anchor);
    this.resize();
    this.position();
    this.focus();
  }

  save() {
    if (!this.options) return;
    this.options.save(this.getText());
  }

  getText(): string {
    if (!this.options) return "";
    const initial = this.options.text;
    // Textareas normalize line endings. Preserve the exact source on an unchanged edit.
    return this.input.value === this.initialInput
      ? initial
      : initial.includes("\r\n") && !/(?:^|[^\r])\n/.test(initial)
        ? this.input.value.replace(/\r\n|[\r\n]/g, "\r\n")
        : this.input.value;
  }

  setPendingText(text: string) {
    if (!this.options) return;
    this.input.value = text;
    this.resize();
    this.position();
  }

  focus() {
    if (this.lineOptions) {
      this.lineActions
        .querySelector<HTMLButtonElement>("button")
        ?.focus({ preventScroll: true });
      return;
    }
    this.input.focus({ preventScroll: true });
  }

  replaceText(text: string) {
    if (!this.options) return;
    this.options.text = text;
    this.input.value = text;
    this.initialInput = this.input.value;
    this.error.hidden = true;
    this.input.removeAttribute("aria-invalid");
    this.resize();
    this.position();
    this.focus();
    this.input.select();
  }

  setError(message: string) {
    this.error.textContent = message;
    this.error.hidden = false;
    this.input.setAttribute("aria-invalid", "true");
    this.resize();
    this.position();
    this.focus();
  }

  reanchor(anchor: HTMLElement | undefined) {
    if ((!this.options && !this.lineOptions) || !anchor) return;
    this.setAnchor(anchor);
    this.position();
  }

  close() {
    this.setAnchor(undefined);
    this.options = undefined;
    this.lineOptions = undefined;
    this.element.hidden = true;
    this.error.hidden = true;
    this.input.removeAttribute("aria-invalid");
  }

  destroy() {
    this.close();
    this.content.removeEventListener("scroll", this.position, true);
    this.modal.removeEventListener("pointerdown", this.outside);
    this.win?.removeEventListener("resize", this.position);
    this.win?.visualViewport?.removeEventListener("resize", this.position);
    this.win?.visualViewport?.removeEventListener("scroll", this.position);
    this.observer?.disconnect();
    this.element.remove();
  }

  private setAnchor(anchor: HTMLElement | undefined) {
    this.anchor?.removeAttribute("aria-expanded");
    this.anchor?.removeAttribute("aria-controls");
    this.anchor = anchor;
    anchor?.setAttribute("aria-expanded", "true");
    anchor?.setAttribute("aria-controls", this.element.id);
  }

  private resize() {
    const lines = this.input.value.split(/\r\n|[\r\n]/);
    const longest = Math.max(
      0,
      ...lines.slice(0, 100).map((line) => line.length),
    );
    const available = Math.min(
      this.modal.clientWidth || this.modal.getBoundingClientRect().width || 320,
      this.win?.visualViewport?.width ?? this.win?.innerWidth ?? 320,
    );
    if (this.lineOptions) {
      this.element.style.width = `${Math.min(available - 20, 310)}px`;
      return;
    }
    this.element.style.width = `${Math.max(110, Math.min(available - 20, 420, Math.max(this.error.hidden ? 152 : 300, Math.min(longest, 50) * 9 + 112)))}px`;
    this.input.style.height = "32px";
    this.input.style.height = `${Math.min(132, Math.max(32, this.input.scrollHeight))}px`;
  }

  private position = () => {
    if (!this.anchor || this.element.hidden) return;
    const root = this.modal.getBoundingClientRect();
    const word = this.anchor.getBoundingClientRect();
    const bubble = this.element.getBoundingClientRect();
    const originX = root.left + this.modal.clientLeft;
    const originY = root.top + this.modal.clientTop;
    const width =
      this.element.offsetWidth || parseFloat(this.element.style.width);
    const height = bubble.height || 48;
    const viewport = this.win?.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportHeight =
      viewportTop + (viewport?.height ?? this.win?.innerHeight ?? root.bottom);
    const minY = Math.max(8, viewportTop + 8 - originY);
    const maxY = Math.max(
      minY,
      Math.min(root.height - height - 8, viewportHeight - originY - height - 8),
    );
    const left = Math.max(
      8,
      Math.min(word.left - originX, (root.width || 320) - width - 8),
    );
    const below = word.bottom - originY + 7;
    const above =
      below + height > Math.min(root.height, viewportHeight - originY) - 8;
    const top = Math.max(
      minY,
      Math.min(maxY, above ? word.top - originY - height - 7 : below),
    );
    this.element.style.left = `${left}px`;
    this.element.style.top = `${top}px`;
    this.element.dataset.placement = above ? "above" : "below";
    this.element.style.setProperty(
      "--marge-bubble-arrow",
      `${Math.max(12, Math.min(width - 12, word.left + word.width / 2 - originX - left))}px`,
    );
  };

  private outside = (event: PointerEvent) => {
    const target = event.target;
    if (
      !(target instanceof Element) ||
      this.element.hidden ||
      this.element.contains(target)
    )
      return;
    if (
      target.closest(
        "[data-change-id], .marge-review-line, .marge-review-view-toggle, .marge-review-actions, .marge-workflow-link",
      )
    )
      return;
    (this.options ?? this.lineOptions)?.close();
  };
}
