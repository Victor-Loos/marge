import { Modal, type App } from "obsidian";
import type { ProposedChangeBlock, StructuredProposal } from "../types";
import { appendWorkflowHeader } from "./modalLayout";
import { CorrectionBubble } from "./CorrectionBubble";
import { createReviewedProposal } from "../suggestions/review";
import {
  createReviewUnits,
  renderReviewDraft,
  reviewDependencies,
  deleteReviewLine,
  touchesReviewLine,
  type ReviewLine,
} from "./reviewDraft";
import {
  appendGitHubDiff,
  type DiffDisplayMode,
  type DiffLayout,
} from "./diffPresentation";

export type DiffReviewResult =
  | {
      readonly kind: "accept";
      readonly acceptedChangeIds: readonly string[];
      readonly proposedText?: string;
    }
  | { readonly kind: "reject" }
  | { readonly kind: "navigate"; readonly step: 1 | 2 }
  | { readonly kind: "regenerate" };

/** Kept only for this command session when visiting another workflow step. */
export interface DiffReviewState {
  layout?: DiffLayout;
  selectedIds?: Set<string>;
  replacements?: Map<string, string>;
  histories?: Map<string, string[]>;
  expandedContext?: Set<string>;
  pendingEdit?: { id: string; text: string };
  units?: ProposedChangeBlock[];
  lineRevision?: number;
}

export class DiffReviewModal extends Modal {
  private resolved = false;
  private closed = true;
  private explanationRequest?: AbortController;
  private disposeReviewUI?: () => void;
  private readonly result: Promise<DiffReviewResult>;
  private resolveResult!: (value: DiffReviewResult) => void;
  private readonly state: DiffReviewState;

  constructor(
    app: App,
    private readonly commandName: string,
    private readonly proposal: StructuredProposal,
    private readonly options?: {
      explain?: (signal: AbortSignal) => Promise<string>;
      state?: DiffReviewState;
    },
  ) {
    super(app);
    this.state = options?.state ?? {};
    this.result = new Promise((resolve) => {
      this.resolveResult = resolve;
    });
  }

  openAndWait(): Promise<DiffReviewResult> {
    this.open();
    return this.result;
  }

  onOpen(): void {
    this.closed = false;
    this.modalEl.classList.add("marge-modal", "marge-modal--review");
    this.contentEl.classList.add("marge-diff-review", "marge-modal-content");
    this.contentEl.replaceChildren();
    appendWorkflowHeader(this, this.commandName, 3, {
      available: [1, 2],
      navigate: (step) => {
        if (this.closed || step === 3) return;
        this.state.pendingEdit =
          editingId === undefined
            ? undefined
            : {
                id: editingId,
                text: bubble.getText(),
              };
        this.finish({ kind: "navigate", step });
      },
    });

    if (this.proposal.warnings.length > 0) {
      const warningSection = document.createElement("section");
      warningSection.className = "marge-review-warnings";
      warningSection.setAttribute("aria-label", "Avertissements");
      const warningTitle = document.createElement("h3");
      warningTitle.textContent = "Avertissements";
      warningSection.append(warningTitle);
      const warnings = document.createElement("ul");
      for (const warning of this.proposal.warnings) {
        const item = document.createElement("li");
        item.textContent = warning;
        warnings.append(item);
      }
      warningSection.append(warnings);
      this.contentEl.append(warningSection);
    }

    const viewControls = document.createElement("div");
    viewControls.className = "marge-review-view-controls";
    const toggleLayout = document.createElement("button");
    toggleLayout.type = "button";
    toggleLayout.className = "marge-review-view-toggle";
    toggleLayout.setAttribute("aria-label", "Affichage côte à côte");
    viewControls.append(toggleLayout);
    this.contentEl.append(viewControls);
    const mode: DiffDisplayMode =
      this.proposal.operation === "restructure" ? "lines" : "words";
    let layout: DiffLayout = this.state.layout ?? "unified";
    const updateLayoutButton = () => {
      toggleLayout.setAttribute("aria-pressed", String(layout === "split"));
      toggleLayout.textContent = layout === "split" ? "Unifié" : "Côte à côte";
      toggleLayout.title =
        layout === "split"
          ? "Passer à l’affichage unifié"
          : "Passer à l’affichage côte à côte";
    };
    updateLayoutButton();
    const units = (this.state.units ??= createReviewUnits(this.proposal));
    const selectedIds = (this.state.selectedIds ??= new Set(
      units.map(({ id }) => id),
    ));
    const replacements = (this.state.replacements ??= new Map<
      string,
      string
    >());
    const histories = (this.state.histories ??= new Map(
      units.map((unit) => [unit.id, [unit.proposedText]]),
    ));
    const groups = new Map<string, readonly string[]>();
    const refreshGroups = () => {
      groups.clear();
      const all = renderReviewDraft(
        this.proposal.originalText,
        units,
        new Set(units.map(({ id }) => id)),
        replacements,
      );
      const proposedUnits = units.map((unit) => ({
        ...unit,
        proposedText: replacements.get(unit.id) ?? unit.proposedText,
      }));
      for (const group of reviewDependencies(
        { ...this.proposal, proposedText: all.text },
        proposedUnits,
      )) {
        for (const id of group) groups.set(id, group);
      }
    };
    refreshGroups();
    const setSelected = (id: string, selected: boolean) => {
      for (const member of groups.get(id) ?? [id]) {
        if (selected) selectedIds.add(member);
        else selectedIds.delete(member);
      }
    };
    const mainDiff = document.createElement("div");
    mainDiff.className = "marge-diff-comparison marge-review-main-diff";
    this.contentEl.append(mainDiff);
    const expandedContext = (this.state.expandedContext ??= new Set<string>());
    const bubble = new CorrectionBubble(this.modalEl, this.contentEl);
    this.disposeReviewUI = () => bubble.destroy();
    const validation = document.createElement("p");
    validation.className = "marge-review-validation";
    validation.setAttribute("role", "alert");
    validation.hidden = true;
    this.contentEl.append(validation);
    let editingId: string | undefined;
    let lineTarget: ReviewLine | undefined;
    const closeLine = () => {
      const start = lineTarget?.startOffset;
      lineTarget = undefined;
      bubble.close();
      if (start !== undefined)
        mainDiff
          .querySelector<HTMLElement>(
            `.marge-diff-code[data-line-start="${start}"]`,
          )
          ?.focus({ preventScroll: true });
    };
    let closeEditor = () => {};
    let saveEditor = () => {};
    let renderedMain = "";
    const renderMain = () => {
      if (this.closed) return;
      const draft = renderReviewDraft(
        this.proposal.originalText,
        units,
        selectedIds,
        replacements,
      );
      const signature = JSON.stringify([
        mode,
        layout,
        draft.text,
        draft.ranges,
      ]);
      if (signature === renderedMain) return;
      renderedMain = signature;
      mainDiff.replaceChildren();
      appendGitHubDiff(
        mainDiff,
        this.proposal.originalText,
        draft.text,
        mode,
        layout,
        {
          foldContext: 3,
          expandedContext,
          interactions: {
            ranges: draft.ranges,
            activate: (id, anchor) => openEditor(id, anchor),
            activateLine: (line, anchor) => openLine(line, anchor),
          },
        },
      );
      if (editingId !== undefined)
        bubble.reanchor(
          Array.from(
            mainDiff.querySelectorAll<HTMLElement>("[data-change-id]"),
          ).find((node) => node.dataset.changeId === editingId),
        );
    };
    toggleLayout.addEventListener("click", () => {
      if (this.closed) return;
      if (lineTarget) closeLine();
      layout = layout === "unified" ? "split" : "unified";
      this.state.layout = layout;
      updateLayoutButton();
      renderMain();
    });

    if (!units.length) {
      const empty = document.createElement("p");
      empty.className = "marge-review-empty";
      empty.textContent =
        "Aucune modification à accepter. Vous pouvez refuser ou régénérer la proposition.";
      this.contentEl.append(empty);
    }
    this.appendExplanation();

    const openEditor = (id: string, anchor: HTMLElement) => {
      if (this.closed) return;
      if (lineTarget) closeLine();
      if (editingId !== undefined) {
        bubble.focus();
        return;
      }
      const unit = units.find((change) => change.id === id);
      if (!unit) return;
      editingId = id;
      validation.hidden = true;
      closeEditor = () => {
        editingId = undefined;
        bubble.close();
        updateSelection();
        Array.from(mainDiff.querySelectorAll<HTMLElement>("[data-change-id]"))
          .find((node) => node.dataset.changeId === id)
          ?.focus({ preventScroll: true });
      };
      const history = histories.get(id)!;
      const applyVersion = (text: string, selectedVersion: boolean) => {
        const edited = new Map(replacements);
        if (text === unit.proposedText || !selectedVersion) edited.delete(id);
        else edited.set(id, text);
        const selected = new Set(selectedIds);
        for (const member of groups.get(id) ?? [id]) {
          if (selectedVersion) selected.add(member);
          else selected.delete(member);
        }
        try {
          const draft = renderReviewDraft(
            this.proposal.originalText,
            units,
            selected,
            edited,
          );
          createReviewedProposal(this.proposal, draft.text);
        } catch (error) {
          bubble.setError(
            `Correction non applicable : ${error instanceof Error ? error.message : String(error)}`,
          );
          return false;
        }
        if (edited.has(id)) replacements.set(id, text);
        else replacements.delete(id);
        setSelected(id, selectedVersion);
        return true;
      };
      bubble.open({
        id,
        anchor,
        text: replacements.get(id) ?? unit.proposedText,
        dependent: (groups.get(id)?.length ?? 1) > 1,
        save: (text) => {
          if (!applyVersion(text, true)) return;
          replacements.set(id, text);
          if (history[history.length - 1] !== text) history.push(text);
          closeEditor();
        },
        undo: () => {
          const previous = history[history.length - 2];
          if (previous === undefined) {
            if (applyVersion(unit.originalText, false)) closeEditor();
          } else if (applyVersion(previous, true)) {
            history.pop();
            bubble.replaceText(previous);
            updateSelection();
          }
        },
        close: () => closeEditor(),
      });
      saveEditor = () => bubble.save();
      updateSelection();
    };

    const openLine = (line: ReviewLine, anchor: HTMLElement) => {
      if (this.closed) return;
      if (editingId !== undefined) {
        bubble.focus();
        return;
      }
      lineTarget = line;
      validation.hidden = true;
      const fail = (error: unknown) =>
        bubble.setError(
          `Modification non applicable : ${error instanceof Error ? error.message : String(error)}`,
        );
      bubble.openLine({
        anchor,
        close: closeLine,
        undo: () => {
          const draft = renderReviewDraft(
            this.proposal.originalText,
            units,
            selectedIds,
            replacements,
          );
          const selected = new Set(selectedIds);
          const edited = new Map(replacements);
          const affected = new Set<string>();
          for (const range of draft.ranges) {
            if (!touchesReviewLine(range, line, draft.text.length)) continue;
            const unit = units.find(({ id }) => id === range.id)!;
            affected.add(unit.id);
            // An insertion can span several added lines. Undo only this line's
            // portion so neighbouring additions remain available for review.
            if (
              unit.originalText === "" &&
              range.selected &&
              (range.startOffset < line.startOffset ||
                range.endOffset > line.endOffset)
            ) {
              const text =
                draft.text.slice(
                  range.startOffset,
                  Math.max(range.startOffset, line.startOffset),
                ) +
                draft.text.slice(
                  Math.min(range.endOffset, line.endOffset),
                  range.endOffset,
                );
              if (text) edited.set(unit.id, text);
              else {
                selected.delete(unit.id);
                edited.delete(unit.id);
              }
            } else {
              for (const member of groups.get(range.id) ?? [range.id]) {
                affected.add(member);
                selected.delete(member);
                edited.delete(member);
              }
            }
          }
          try {
            const next = renderReviewDraft(
              this.proposal.originalText,
              units,
              selected,
              edited,
            );
            createReviewedProposal(this.proposal, next.text);
          } catch (error) {
            fail(error);
            return;
          }
          selectedIds.clear();
          for (const id of selected) selectedIds.add(id);
          replacements.clear();
          for (const [id, text] of edited) replacements.set(id, text);
          for (const unit of units) {
            if (!affected.has(unit.id)) continue;
            if (!selected.has(unit.id))
              histories.set(unit.id, [unit.proposedText]);
            else {
              const history = histories.get(unit.id)!;
              const text = edited.get(unit.id) ?? unit.proposedText;
              if (history[history.length - 1] !== text) history.push(text);
            }
          }
          closeLine();
          refreshGroups();
          updateSelection();
        },
        remove: () => {
          try {
            const revision = (this.state.lineRevision ?? 0) + 1;
            const deletion = deleteReviewLine(
              this.proposal.originalText,
              units,
              selectedIds,
              replacements,
              line,
              `${this.proposal.id}:line:${revision}`,
            );
            createReviewedProposal(this.proposal, deletion.text);
            for (const id of deletion.removedIds) {
              selectedIds.delete(id);
              replacements.delete(id);
              histories.delete(id);
            }
            for (const unit of deletion.added) {
              selectedIds.add(unit.id);
              histories.set(unit.id, [unit.proposedText]);
            }
            units.splice(0, units.length, ...deletion.units);
            this.state.lineRevision = revision;
          } catch (error) {
            fail(error);
            return;
          }
          closeLine();
          refreshGroups();
          updateSelection();
        },
      });
    };
    const actions = document.createElement("div");
    actions.className =
      "modal-button-container marge-modal-actions marge-review-actions";
    const secondaryActions = document.createElement("div");
    secondaryActions.className = "marge-review-actions-secondary";
    const primaryActions = document.createElement("div");
    primaryActions.className = "marge-review-actions-primary";

    const reject = document.createElement("button");
    reject.type = "button";
    reject.textContent = "Refuser";
    reject.title = "Raccourci : Échap";
    reject.addEventListener("click", () => this.finish({ kind: "reject" }));
    secondaryActions.append(reject);

    const regenerate = document.createElement("button");
    regenerate.type = "button";
    regenerate.textContent = "Régénérer";
    regenerate.title = "Raccourci : Ctrl/Cmd + R";
    regenerate.addEventListener("click", () =>
      this.finish({ kind: "regenerate" }),
    );
    secondaryActions.append(regenerate);

    const acceptSelection = document.createElement("button");
    acceptSelection.type = "button";
    acceptSelection.className = "mod-cta";
    acceptSelection.textContent = "Accepter la sélection";
    acceptSelection.title = "Raccourci : Ctrl/Cmd + Entrée";
    acceptSelection.disabled = selectedIds.size === 0;
    const accept = (ids: ReadonlySet<string>) => {
      if (editingId !== undefined) return;
      try {
        const draft = renderReviewDraft(
          this.proposal.originalText,
          units,
          ids,
          replacements,
        );
        // Revalidate edited text while retaining the original scope and permissions.
        const reviewed = createReviewedProposal(this.proposal, draft.text);
        const originalIds = new Set(this.proposal.changes.map(({ id }) => id));
        const legacy =
          replacements.size === 0 &&
          units.every(({ id }) => originalIds.has(id));
        this.finish({
          kind: "accept",
          acceptedChangeIds: units
            .filter(({ id }) => ids.has(id))
            .map(({ id }) => id),
          ...(legacy && reviewed.proposedText === draft.text
            ? {}
            : { proposedText: reviewed.proposedText }),
        });
      } catch (error) {
        validation.textContent = `Correction non applicable : ${error instanceof Error ? error.message : String(error)}`;
        validation.hidden = false;
      }
    };
    acceptSelection.addEventListener("click", () => accept(selectedIds));

    const acceptAll = document.createElement("button");
    acceptAll.type = "button";
    acceptAll.textContent = "Accepter tout";
    acceptAll.title =
      "Accepter toutes les modifications, même écartées. Raccourci : Ctrl/Cmd + Maj + Entrée";
    acceptAll.setAttribute(
      "aria-description",
      "Accepte toutes les modifications, même celles qui sont écartées.",
    );
    acceptAll.disabled = units.length === 0;
    acceptAll.addEventListener("click", () =>
      accept(new Set(units.map(({ id }) => id))),
    );
    primaryActions.append(acceptAll, acceptSelection);
    actions.append(secondaryActions, primaryActions);

    const updateSelection = () => {
      acceptSelection.disabled =
        selectedIds.size === 0 || editingId !== undefined;
      acceptAll.disabled = units.length === 0 || editingId !== undefined;
      renderMain();
    };
    updateSelection();
    this.scope.register(["Mod"], "Enter", () => {
      if (editingId !== undefined) saveEditor();
      else acceptSelection.click();
      return false;
    });
    this.scope.register(["Mod", "Shift"], "Enter", () => {
      acceptAll.click();
      return false;
    });
    this.scope.register(["Mod"], "r", () => {
      regenerate.click();
      return false;
    });
    this.scope.register(null, "Escape", () => {
      if (editingId !== undefined) closeEditor();
      else if (lineTarget) closeLine();
      else reject.click();
      return false;
    });

    this.contentEl.append(actions);
    (mainDiff.querySelector<HTMLElement>("[data-change-id]") ?? reject).focus();
    const pending = this.state.pendingEdit;
    this.state.pendingEdit = undefined;
    if (pending) {
      const anchor = Array.from(
        mainDiff.querySelectorAll<HTMLElement>("[data-change-id]"),
      ).find((node) => node.dataset.changeId === pending.id);
      if (anchor) {
        openEditor(pending.id, anchor);
        bubble.setPendingText(pending.text);
      }
    }
  }

  onClose(): void {
    this.closed = true;
    this.disposeReviewUI?.();
    this.disposeReviewUI = undefined;
    this.cancelExplanation();
    this.contentEl.replaceChildren();
    if (!this.resolved) {
      this.resolved = true;
      this.resolveResult({ kind: "reject" });
    }
  }

  private cancelExplanation() {
    this.explanationRequest?.abort();
    this.explanationRequest = undefined;
  }

  private appendExplanation() {
    const explain = this.options?.explain;
    if (!explain) return;

    const section = document.createElement("section");
    section.className = "marge-explanation";
    section.setAttribute("aria-label", "Explication de la proposition");
    const request = document.createElement("button");
    request.type = "button";
    request.textContent = "Expliquer";
    const hide = document.createElement("button");
    hide.type = "button";
    hide.textContent = "Masquer l’explication";
    hide.hidden = true;
    const status = document.createElement("p");
    status.className = "marge-explanation-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.setAttribute("aria-atomic", "true");
    const text = document.createElement("p");
    text.className = "marge-explanation-text";
    text.hidden = true;
    const heading = document.createElement("h3");
    heading.textContent = "Comprendre la proposition";
    const scope = document.createElement("p");
    scope.textContent =
      "L’explication porte sur la proposition initiale du modèle, avant vos choix et corrections manuelles.";
    const actions = document.createElement("div");
    actions.className = "marge-explanation-actions";
    actions.append(request, hide);
    section.append(heading, scope, actions, status, text);
    this.contentEl.append(section);

    hide.addEventListener("click", () => {
      if (this.closed || this.resolved) return;
      this.cancelExplanation();
      text.setAttribute("aria-busy", "false");
      status.textContent = "";
      text.textContent = "";
      text.hidden = true;
      hide.hidden = true;
      request.disabled = false;
      request.textContent = "Expliquer";
      request.focus();
    });
    request.addEventListener("click", async () => {
      if (this.closed || this.resolved || this.explanationRequest) return;
      const controller = new AbortController();
      this.explanationRequest = controller;
      const current = () =>
        !this.closed &&
        !this.resolved &&
        !controller.signal.aborted &&
        this.explanationRequest === controller;
      const hadFocus = document.activeElement === request;
      request.disabled = true;
      hide.hidden = false;
      if (hadFocus) hide.focus();
      text.setAttribute("aria-busy", "true");
      status.textContent = "Explication en cours…";
      text.textContent = "";
      text.hidden = true;
      try {
        const explanation = await explain(controller.signal);
        if (!current()) return;
        if (!explanation.trim()) throw new Error("Empty explanation");
        text.textContent = explanation;
        text.hidden = false;
        status.textContent = "Explication disponible.";
        request.textContent = "Expliquer à nouveau";
      } catch (error) {
        if (!current()) return;
        const detail =
          error instanceof Error ? ` ${error.message.slice(0, 400)}` : "";
        status.textContent = `Impossible d’obtenir l’explication.${detail} Réessayez avec le bouton Réessayer.`;
        request.textContent = "Réessayer";
      } finally {
        if (current()) {
          this.explanationRequest = undefined;
          request.disabled = false;
          text.setAttribute("aria-busy", "false");
        }
      }
    });
  }

  private finish(result: DiffReviewResult): void {
    if (this.resolved) {
      return;
    }
    this.cancelExplanation();
    this.resolved = true;
    this.resolveResult(result);
    this.close();
  }
}
