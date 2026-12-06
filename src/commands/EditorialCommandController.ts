import {
  Notice,
  type Editor,
  type MarkdownView,
  type Modal,
  type Plugin,
} from "obsidian";
import {
  PatchConflictError,
  applyValidatablePatch,
  fingerprintText,
  proposalToPatch,
} from "../apply";
import {
  resolveEditorialTarget,
  type EditorialTarget,
} from "../context/editorialContext";
import {
  OpenAIEditorialClient,
  type EditorialRequest,
  type FetchImplementation,
} from "../openai-client/OpenAIEditorialClient";
import {
  normalizeStyleProfile,
  type MargeSettings,
} from "../settings/settings";
import {
  DiffReviewModal,
  type DiffReviewState,
  type DiffReviewResult,
} from "../ui/DiffReviewModal";
import {
  EditorialRequestModal,
  type EditorialRequestInput,
} from "../ui/EditorialRequestModal";
import { GenerationModal } from "../ui/GenerationModal";
import { InlineGeneration } from "../ui/InlineGeneration";
import type { GetEditorAnchor } from "../ui/editorAnchors";
import type {
  EditorialScopeKind,
  StructuredProposal,
  StyleProfile,
  ThinkingMode,
} from "../types";
import type { CustomEditorialCommand } from "./customCommands";
import { createReviewedProposal } from "../suggestions/review";
import {
  collectInternalLinkCandidates,
  assertCurrentLinkTargets,
} from "./internalLinkContext";
import type { EditorialCommandDefinition } from "./editorialCommandDefinitions";

function describeError(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return "Erreur inconnue.";
}

export class EditorialCommandController {
  private readonly activeModals = new Set<Modal>();
  private readonly activeInline = new Map<
    Editor,
    InlineGeneration<StructuredProposal>
  >();
  private unloaded = false;

  constructor(
    private readonly plugin: Plugin,
    private readonly getSettings: () => Readonly<MargeSettings>,
    private readonly fetchImplementation?: FetchImplementation,
    private readonly saveCustomCommand?: (
      definition: EditorialCommandDefinition,
      input: EditorialRequestInput,
      styleProfile: StyleProfile,
    ) => Promise<void>,
    private readonly getEditorAnchor?: GetEditorAnchor,
  ) {
    plugin.register(() => {
      this.unloaded = true;
      for (const modal of this.activeModals) modal.close();
      this.activeModals.clear();
      for (const generation of this.activeInline.values()) generation.close();
      this.activeInline.clear();
    });
  }

  private async showModal<T>(modal: Modal & { openAndWait(): Promise<T> }) {
    if (this.unloaded) throw new Error("Le plugin a été désactivé.");
    this.activeModals.add(modal);
    try {
      return await modal.openAndWait();
    } finally {
      this.activeModals.delete(modal);
    }
  }

  async run(
    definition: EditorialCommandDefinition,
    editor: Editor,
    view: MarkdownView,
    scopeOverride?: EditorialScopeKind,
    customCommand?: CustomEditorialCommand,
    startAtGeneration = false,
  ): Promise<void> {
    try {
      await this.runSafely(
        definition,
        editor,
        view,
        scopeOverride,
        customCommand,
        startAtGeneration,
      );
    } catch (error) {
      new Notice(`Marge n’a rien modifié : ${describeError(error)}`);
    }
  }

  private async runSafely(
    definition: EditorialCommandDefinition,
    editor: Editor,
    view: MarkdownView,
    scopeOverride?: EditorialScopeKind,
    customCommand?: CustomEditorialCommand,
    startAtGeneration = false,
  ): Promise<void> {
    const sourceNotePath = view.file?.path;
    if (!sourceNotePath)
      throw new Error("La commande nécessite une note Markdown courante.");
    const settings = this.getSettings();
    const autoApply = customCommand
      ? customCommand.autoApply === true
      : settings.autoApplyBuiltInCommands.includes(definition.id);
    if (
      settings.openAI.baseUrl.trim().length === 0 ||
      settings.openAI.model.trim().length === 0
    ) {
      new Notice(
        "Configurez l’URL de l’endpoint et le modèle dans les réglages de Marge. Aucune requête n’a été envoyée.",
      );
      return;
    }

    const styleProfile = normalizeStyleProfile(
      customCommand?.styleProfile ?? settings.styleProfile,
    );
    let requestInput: EditorialRequestInput = {
      scopeKind:
        scopeOverride ?? customCommand?.scopeKind ?? settings.defaultScope,
      thinking:
        customCommand?.thinking ?? settings.openAI.thinking ?? "default",
      ...(customCommand?.userInstruction
        ? { userInstruction: customCommand.userInstruction }
        : {}),
      allowProtectedMarkdownChanges: false,
    };
    let step: 1 | 2 | 3 = customCommand || startAtGeneration ? 2 : 1;
    let activeClient: OpenAIEditorialClient | undefined;
    let activeThinking: ThinkingMode | undefined;
    let cached:
      | {
          value: StructuredProposal;
          target: EditorialTarget;
          candidates:
            | ReturnType<typeof collectInternalLinkCandidates>
            | undefined;
          client: OpenAIEditorialClient;
          state: DiffReviewState;
        }
      | undefined;

    for (;;) {
      if (this.unloaded) return;
      if (view.file?.path !== sourceNotePath || view.editor !== editor) {
        throw new Error(
          "La note a changé pendant la demande. Relancez la commande sur la note voulue.",
        );
      }
      if (step === 1) {
        const configured = await this.showModal(
          new EditorialRequestModal(
            this.plugin.app,
            definition.name,
            definition.interventionLevel,
            requestInput.scopeKind,
            definition.operation,
            requestInput.thinking ?? "default",
            this.saveCustomCommand
              ? (input) =>
                  this.saveCustomCommand!(definition, input, styleProfile)
              : undefined,
            { initialInput: requestInput, canReview: cached !== undefined },
          ),
        );
        if (configured === null) return;
        if ("kind" in configured) {
          requestInput = configured.input;
          step = configured.step;
        } else {
          requestInput = configured;
          step = 2;
        }
        continue;
      }
      if (step === 2) {
        const thinking = requestInput.thinking ?? settings.openAI.thinking;
        if (!activeClient || thinking !== activeThinking) {
          activeClient = new OpenAIEditorialClient(
            { ...settings.openAI, thinking },
            this.fetchImplementation,
          );
          activeThinking = thinking;
        }
        const client = activeClient;
        const target = resolveEditorialTarget(
          editor,
          view,
          requestInput.scopeKind,
        );
        const candidates =
          definition.operation === "suggest-links"
            ? collectInternalLinkCandidates(
                this.plugin.app,
                target.originalText,
                target.noteId,
                target.protectedMarkdownRanges,
              )
            : undefined;
        if (candidates?.length === 0) {
          new Notice(
            "Aucune note existante pertinente et non ambiguë n’a été trouvée dans ce périmètre. Aucun appel réseau effectué.",
          );
          return;
        }
        const request: EditorialRequest = {
          noteId: target.noteId,
          sourceFingerprint: fingerprintText(target.wholeNoteText),
          scope: target.scope,
          operation: definition.operation,
          interventionLevel: definition.interventionLevel,
          originalText: target.originalText,
          protectedMarkdownRanges: target.protectedMarkdownRanges,
          allowProtectedMarkdownChanges:
            requestInput.allowProtectedMarkdownChanges,
          styleProfile,
          ...(target.scope.kind === "note"
            ? {}
            : {
                markdownContext: {
                  before: target.wholeNoteText.slice(
                    0,
                    target.scope.range.startOffset,
                  ),
                  after: target.wholeNoteText.slice(
                    target.scope.range.endOffset,
                  ),
                },
              }),
          ...(candidates
            ? {
                internalLinkCandidates: candidates,
              }
            : {}),
          ...(requestInput.userInstruction !== undefined
            ? { userInstruction: requestInput.userInstruction }
            : {}),
        };

        const generation = autoApply
          ? await this.generateInline(
              editor,
              view,
              definition.name,
              target,
              (signal) => client.createProposal(request, signal),
            )
          : await this.showModal(
              new GenerationModal<StructuredProposal>(
                this.plugin.app,
                definition.name,
                (signal, onProgress) =>
                  client.createProposal(request, signal, onProgress),
                { canReview: cached !== undefined },
              ),
            );

        if (generation.kind === "navigate") {
          step = generation.step;
          continue;
        }
        if (generation.kind === "cancelled") return;
        if (generation.kind === "error") {
          new Notice(
            `Échec de la génération, aucune modification : ${describeError(generation.error)}`,
          );
          if (cached) {
            step = 3;
            continue;
          }
          return;
        }
        cached = {
          value: generation.value,
          target,
          candidates,
          client,
          state: {},
        };
        step = 3;
      }

      if (!cached) {
        step = 2;
        continue;
      }
      const { value, target, candidates, client, state } = cached;
      const review: DiffReviewResult = autoApply
        ? {
            kind: "accept",
            acceptedChangeIds: value.changes.map(({ id }) => id),
          }
        : await this.showModal(
            new DiffReviewModal(this.plugin.app, definition.name, value, {
              explain: (signal) => client.explainProposal(value, signal),
              state,
            }),
          );
      if (review.kind === "reject") return;
      if (review.kind === "navigate") {
        step = review.step;
        continue;
      }
      if (review.kind === "regenerate") {
        step = 2;
        continue;
      }

      const reviewedProposal =
        review.proposedText === undefined
          ? value
          : createReviewedProposal(value, review.proposedText);
      const patch = proposalToPatch(
        reviewedProposal,
        review.proposedText === undefined
          ? review.acceptedChangeIds
          : reviewedProposal.changes.map(({ id }) => id),
      );
      const file = view.file;
      if (
        file === null ||
        file.path !== target.noteId ||
        view.editor !== editor
      ) {
        new Notice(
          "Conflit : la note active n’est plus celle de la proposition. Aucun changement appliqué.",
        );
        return;
      }

      const currentNoteText = await this.plugin.app.vault.read(file);
      if (view.file?.path !== target.noteId || view.editor !== editor) {
        new Notice(
          "Conflit : la note active a changé pendant la relecture du fichier. Aucun changement appliqué.",
        );
        return;
      }
      let updatedNoteText: string;
      try {
        updatedNoteText = applyValidatablePatch(currentNoteText, patch);
      } catch (error) {
        if (error instanceof PatchConflictError) {
          new Notice(
            error.code === "invalid-markdown" || error.code === "invalid-length"
              ? `Application refusée : ${error.message} Régénérez la proposition.`
              : `Conflit (${error.code}) : la note a changé depuis la génération. Régénérez la proposition.`,
          );
          return;
        }
        throw error;
      }

      if (editor.getValue() !== currentNoteText) {
        new Notice(
          "Conflit : l’éditeur contient des changements plus récents que le fichier relu. Aucun changement appliqué.",
        );
        return;
      }
      if (updatedNoteText === currentNoteText) {
        new Notice("Le texte retenu ne nécessite aucune modification.");
        return;
      }

      if (this.unloaded) return;
      if (candidates) {
        assertCurrentLinkTargets(
          this.plugin.app,
          currentNoteText,
          updatedNoteText,
          target.noteId,
          candidates,
        );
      }

      editor.transaction(
        {
          changes: patch.hunks.map((hunk) => ({
            from: editor.offsetToPos(hunk.sourceRange.startOffset),
            to: editor.offsetToPos(hunk.sourceRange.endOffset),
            text: hunk.replacementText,
          })),
        },
        "marge",
      );
      if (!autoApply)
        new Notice(
          "Changements appliqués. Utilisez Annuler pour revenir en arrière.",
        );
      return;
    }
  }

  private async generateInline(
    editor: Editor,
    view: MarkdownView,
    name: string,
    target: EditorialTarget,
    generate: (signal: AbortSignal) => Promise<StructuredProposal>,
  ) {
    this.activeInline.get(editor)?.close();
    const offset =
      target.scope.kind === "note"
        ? editor.posToOffset(editor.getCursor("head"))
        : target.scope.range.endOffset;
    const indicator = new InlineGeneration(
      editor,
      view,
      name,
      offset,
      generate,
      this.getEditorAnchor,
    );
    this.activeInline.set(editor, indicator);
    try {
      return await indicator.openAndWait();
    } finally {
      indicator.close();
      if (this.activeInline.get(editor) === indicator)
        this.activeInline.delete(editor);
    }
  }
}
