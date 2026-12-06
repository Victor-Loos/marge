// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditorialCommandController } from "../src/commands/EditorialCommandController";
import {
  EDITORIAL_COMMAND_DEFINITIONS,
  type EditorialCommandDefinition,
} from "../src/commands/editorialCommandDefinitions";
import { registerEditorialCommands } from "../src/commands/registerEditorialCommands";
import { fingerprintText } from "../src/apply";
import {
  customCommandDefinition,
  type CustomEditorialCommand,
} from "../src/commands/customCommands";
import { createDefaultSettings } from "../src/settings/settings";
import type { EditorialRequestInput } from "../src/ui/EditorialRequestModal";
import type { EditorialScopeKind, StructuredProposal } from "../src/types";
import {
  EditorialEditor,
  EditorialNotice,
  GenerationModalDouble,
  InlineGenerationDouble,
  RequestModalDouble,
  ReviewModalDouble,
  clientCalls,
  createEditorialHost,
  deferred,
  editorialFile,
  proposalFor,
  resetEditorialDoubles,
} from "./helpers/editorialHost";

vi.mock("obsidian", async () => {
  const host = await import("./helpers/editorialHost");
  return {
    Notice: host.EditorialNotice,
    MarkdownView: host.EditorialMarkdownView,
    parseFrontMatterAliases: host.parseAliases,
  };
});
vi.mock("../src/ui/EditorialRequestModal", async () => ({
  EditorialRequestModal: (await import("./helpers/editorialHost"))
    .RequestModalDouble,
}));
vi.mock("../src/ui/GenerationModal", async () => ({
  GenerationModal: (await import("./helpers/editorialHost"))
    .GenerationModalDouble,
}));
vi.mock("../src/ui/InlineGeneration", async () => ({
  InlineGeneration: (await import("./helpers/editorialHost"))
    .InlineGenerationDouble,
}));
vi.mock("../src/ui/DiffReviewModal", async () => ({
  DiffReviewModal: (await import("./helpers/editorialHost")).ReviewModalDouble,
}));
vi.mock("../src/openai-client/OpenAIEditorialClient", async () => ({
  OpenAIEditorialClient: (await import("./helpers/editorialHost"))
    .EditorialClientDouble,
}));

const correct = EDITORIAL_COMMAND_DEFINITIONS[0];
const links = EDITORIAL_COMMAND_DEFINITIONS[6];

function setup(source?: string) {
  const host = createEditorialHost(source);
  const settings = createDefaultSettings();
  settings.openAI.baseUrl = "http://localhost:8000";
  settings.openAI.model = "mock-model";
  settings.defaultScope = "note";
  settings.styleProfile.tone = "Sobre";
  const controller = new EditorialCommandController(
    host.asPlugin(),
    () => settings,
  );
  const run = vi.fn(controller.run.bind(controller));
  return { ...host, settings, controller, run };
}

async function instance<T>(instances: T[], index = 0) {
  await vi.waitFor(() => expect(instances.length).toBeGreaterThan(index), {
    interval: 1,
  });
  const value = instances[index];
  if (!value) throw new Error("Missing modal instance");
  return value;
}

async function reachReview(
  host: ReturnType<typeof setup>,
  definition: EditorialCommandDefinition = correct,
  override?: EditorialScopeKind,
  input: Partial<EditorialRequestInput> = {},
) {
  const done = host.run(
    definition,
    host.editor.asEditor(),
    host.view.asView(),
    override,
  );
  (await instance(RequestModalDouble.instances)).submit(input);
  const review = await instance(ReviewModalDouble.instances);
  return { done, review };
}

function expectUnchanged(
  host: ReturnType<typeof setup>,
  source = "Un texte faux.",
) {
  expect(host.editor.source).toBe(source);
  expect(host.editor.transaction).not.toHaveBeenCalled();
  expect(host.vault.modify).not.toHaveBeenCalled();
}

beforeEach(resetEditorialDoubles);

it.each([false, true])(
  "separates an enriched partial selection from its untouched suffix in one transaction (auto=%s)",
  async (auto) => {
    const enrich = EDITORIAL_COMMAND_DEFINITIONS[3];
    const source = "Avant\nLLM : suite de la ligne\nAprès";
    const host = setup(source);
    host.editor.selection = {
      start: source.indexOf("LLM :"),
      end: source.indexOf("LLM :") + "LLM :".length,
    };
    const raw = "LLM :\n\n```js\nconst model = 1;\n```";
    clientCalls.create.mockImplementation(async (request) => {
      expect(request.markdownContext).toEqual({
        before: "Avant\n",
        after: " suite de la ligne\nAprès",
      });
      expect(request.originalText).toBe("LLM :");
      return proposalFor(request, raw);
    });
    if (auto) {
      host.settings.autoApplyBuiltInCommands = [enrich.id];
      await host.run(
        enrich,
        host.editor.asEditor(),
        host.view.asView(),
        "selection",
        undefined,
        true,
      );
      expect(ReviewModalDouble.instances).toHaveLength(0);
    } else {
      const { done, review } = await reachReview(host, enrich, "selection");
      expect(review.proposal.proposedText).toBe(raw + "\n\n");
      review.accept(review.proposal.changes.map(({ id }) => id));
      await done;
    }
    expect(host.editor.source).toBe(
      "Avant\n" + raw + "\n\n suite de la ligne\nAprès",
    );
    expect(host.editor.transaction).toHaveBeenCalledOnce();
    expect(host.vault.modify).not.toHaveBeenCalled();
  },
);

describe("automatic command application", () => {
  it("applies a built-in command in one undoable transaction without opening review", async () => {
    const host = setup();
    host.settings.autoApplyBuiltInCommands = [correct.id];
    await host.run(
      correct,
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      undefined,
      true,
    );
    expect(ReviewModalDouble.instances).toHaveLength(0);
    expect(RequestModalDouble.instances).toHaveLength(0);
    expect(host.editor.source).toBe("Un texte juste.");
    expect(host.editor.transaction).toHaveBeenCalledTimes(1);
    expect(host.vault.modify).not.toHaveBeenCalled();
    expect(EditorialNotice.messages).toEqual([]);
    expect(GenerationModalDouble.instances).toHaveLength(0);
  });
  it("keeps review for other built-in commands", async () => {
    const host = setup();
    host.settings.autoApplyBuiltInCommands = ["marge-rephrase"];
    const { done, review } = await reachReview(host);
    expectUnchanged(host);
    review.close();
    await done;
  });
  it.each([true, false])(
    "uses the saved command's own auto preference: %s",
    async (autoApply) => {
      const host = setup();
      host.settings.autoApplyBuiltInCommands = [correct.id];
      const custom: CustomEditorialCommand = {
        id: "custom-auto",
        name: "Rapide",
        operation: "correct",
        scopeKind: "note",
        thinking: "default",
        autoApply,
      };
      const done = host.run(
        customCommandDefinition(custom),
        host.editor.asEditor(),
        host.view.asView(),
        undefined,
        custom,
      );
      if (!autoApply) {
        const review = await instance(ReviewModalDouble.instances);
        expectUnchanged(host);
        review.close();
      }
      await done;
      expect(ReviewModalDouble.instances).toHaveLength(autoApply ? 0 : 1);
      expect(host.editor.transaction).toHaveBeenCalledTimes(autoApply ? 1 : 0);
    },
  );
  it("replaces a pending auto request in the same editor and ignores its late response", async () => {
    const host = setup();
    host.settings.autoApplyBuiltInCommands = [correct.id];
    const pending = deferred<StructuredProposal>();
    clientCalls.create.mockReturnValueOnce(pending.promise);
    const first = host.run(
      correct,
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      undefined,
      true,
    );
    const old = await instance(InlineGenerationDouble.instances);
    await host.run(
      correct,
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      undefined,
      true,
    );
    await first;
    expect(old.abort.signal.aborted).toBe(true);
    pending.resolve(proposalFor(clientCalls.create.mock.calls[0]![0]));
    await Promise.resolve();
    expect(host.editor.source).toBe("Un texte juste.");
    expect(host.editor.transaction).toHaveBeenCalledTimes(1);
    expect(GenerationModalDouble.instances).toHaveLength(0);
    expect(ReviewModalDouble.instances).toHaveLength(0);
  });
  it("still allows configuration and cancellation from the palette", async () => {
    const host = setup();
    host.settings.autoApplyBuiltInCommands = [correct.id];
    const done = host.run(correct, host.editor.asEditor(), host.view.asView());
    (await instance(RequestModalDouble.instances)).close();
    await done;
    expectUnchanged(host);
    expect(clientCalls.create).not.toHaveBeenCalled();
  });
  it.each([
    "note",
    "editor",
    "unload",
    "network",
    "protected",
    "length",
    "link-target",
  ])("refuses automatic application after %s failure", async (failure) => {
    const host = setup(
      failure === "protected" ? "Un texte faux. `code`" : undefined,
    );
    host.settings.autoApplyBuiltInCommands = [correct.id, links.id];
    if (failure === "link-target") host.addNote("cours/texte.md");
    clientCalls.create.mockImplementationOnce(async (request) => {
      if (failure === "network") throw new Error("Serveur indisponible");
      const proposal = proposalFor(
        request,
        failure === "protected"
          ? request.originalText.replace("code", "autre")
          : failure === "length"
            ? request.originalText + " trop long".repeat(100)
            : failure === "link-target"
              ? request.originalText.replace("texte", "[[cours/texte|texte]]")
              : undefined,
      );
      if (failure === "note")
        host.contents.set(host.file.path, "Une note différente.");
      if (failure === "editor") host.editor.source = "Une saisie plus récente.";
      if (failure === "unload") host.unload();
      if (failure === "link-target") host.files.delete("cours/texte.md");
      return failure === "length"
        ? { ...proposal, maxProposedCharacters: 16 }
        : proposal;
    });
    const original = host.editor.source;
    await host.run(
      failure === "link-target" ? links : correct,
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      undefined,
      true,
    );
    expect(ReviewModalDouble.instances).toHaveLength(0);
    expect(host.editor.transaction).not.toHaveBeenCalled();
    expect(host.vault.modify).not.toHaveBeenCalled();
    if (failure !== "editor") expect(host.editor.source).toBe(original);
  });
  it("does not apply a late response after cancellation", async () => {
    const host = setup();
    host.settings.autoApplyBuiltInCommands = [correct.id];
    const pending = deferred<StructuredProposal>();
    clientCalls.create.mockReturnValueOnce(pending.promise);
    const done = host.run(
      correct,
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      undefined,
      true,
    );
    (await instance(InlineGenerationDouble.instances)).close();
    await done;
    pending.resolve(proposalFor(clientCalls.create.mock.calls[0]![0]));
    await Promise.resolve();
    expectUnchanged(host);
    expect(ReviewModalDouble.instances).toHaveLength(0);
  });
});

describe("workflow navigation", () => {
  it("returns to the existing review if a regeneration fails", async () => {
    const host = setup();
    const { done, review } = await reachReview(host);
    clientCalls.create.mockRejectedValueOnce(
      new Error("Endpoint indisponible"),
    );
    review.finish({ kind: "navigate", step: 2 });
    const returned = await instance(ReviewModalDouble.instances, 1);
    expect(returned.proposal).toBe(review.proposal);
    expect(returned.options?.state).toBe(review.options?.state);
    expect(EditorialNotice.messages.join("\n")).toContain(
      "Endpoint indisponible",
    );
    returned.close();
    await done;
    expectUnchanged(host);
  });

  it.each(EDITORIAL_COMMAND_DEFINITIONS)(
    "starts $id directly on the selection with default preferences",
    async (definition) => {
      const host = setup("Privé.\ngraphe faux.\nPrivé.");
      host.addNote("cours/Graphe.md");
      host.editor.selection = { start: 7, end: 19 };
      host.settings.openAI.thinking = "disabled";
      const done = host.controller.run(
        definition,
        host.editor.asEditor(),
        host.view.asView(),
        "selection",
        undefined,
        true,
      );
      const review = await instance(ReviewModalDouble.instances);
      expect(RequestModalDouble.instances).toHaveLength(0);
      expect(clientCalls.construct).toHaveBeenCalledExactlyOnceWith(
        host.settings.openAI,
      );
      expect(clientCalls.create.mock.calls[0]?.[0]).toMatchObject({
        operation: definition.operation,
        interventionLevel: definition.interventionLevel,
        originalText: "graphe faux.",
        scope: { kind: "selection", range: { startOffset: 7, endOffset: 19 } },
        allowProtectedMarkdownChanges: false,
        styleProfile: host.settings.styleProfile,
      });
      expect(
        clientCalls.create.mock.calls[0]?.[0].userInstruction,
      ).toBeUndefined();
      review.close();
      await done;
      expectUnchanged(host, "Privé.\ngraphe faux.\nPrivé.");
    },
  );

  it("interrupts generation to configure, ignores its late response and uses the edited preferences", async () => {
    const host = setup();
    const pending = deferred<StructuredProposal>();
    clientCalls.create.mockImplementationOnce(() => pending.promise);
    const done = host.controller.run(
      correct,
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      undefined,
      true,
    );
    const generation = await instance(GenerationModalDouble.instances);
    const oldRequest = clientCalls.create.mock.calls[0]![0];
    generation.navigate(1);
    expect(generation.abort.signal.aborted).toBe(true);
    const configuration = await instance(RequestModalDouble.instances);
    expect(configuration.options?.canReview).toBe(false);
    configuration.submit({
      thinking: "disabled",
      userInstruction: "Court",
      allowProtectedMarkdownChanges: true,
    });
    const review = await instance(ReviewModalDouble.instances);
    pending.resolve(proposalFor(oldRequest, "Ancien résultat à ignorer."));
    await Promise.resolve();
    expect(clientCalls.create).toHaveBeenCalledTimes(2);
    expect(clientCalls.create.mock.calls[1]?.[0]).toMatchObject({
      userInstruction: "Court",
      allowProtectedMarkdownChanges: true,
    });
    expect(clientCalls.construct.mock.calls[1]?.[0].thinking).toBe("disabled");
    expect(review.proposal.proposedText).toBe("Un texte juste.");
    review.accept();
    await done;
    expect(host.editor.source).toBe("Un texte juste.");
    expect(host.editor.transaction).toHaveBeenCalledOnce();
  });

  it("retains configuration and review state without regenerating, then generates with changed settings", async () => {
    const host = setup();
    const { done, review } = await reachReview(host, correct, undefined, {
      thinking: "disabled",
      userInstruction: "Sobre",
    });
    const state = review.options?.state;
    review.finish({ kind: "navigate", step: 1 });
    const configuration = await instance(RequestModalDouble.instances, 1);
    expect(configuration.options).toMatchObject({
      canReview: true,
      initialInput: {
        scopeKind: "note",
        thinking: "disabled",
        userInstruction: "Sobre",
        allowProtectedMarkdownChanges: false,
      },
    });
    const changed = {
      scopeKind: "section",
      thinking: "enabled",
      userInstruction: "Court",
      allowProtectedMarkdownChanges: true,
    } as const;
    configuration.finish({ kind: "navigate", step: 3, input: changed });
    const returned = await instance(ReviewModalDouble.instances, 1);
    expect(returned.proposal).toBe(review.proposal);
    expect(returned.options?.state).toBe(state);
    expect(clientCalls.create).toHaveBeenCalledTimes(1);
    expect(clientCalls.construct).toHaveBeenCalledTimes(1);
    returned.finish({ kind: "navigate", step: 1 });
    const reopened = await instance(RequestModalDouble.instances, 2);
    expect(reopened.options?.initialInput).toEqual(changed);
    reopened.submit();
    const regenerated = await instance(ReviewModalDouble.instances, 2);
    expect(regenerated.options?.state).not.toBe(state);
    expect(clientCalls.create.mock.calls[1]?.[0]).toMatchObject({
      scope: { kind: "section" },
      userInstruction: "Court",
      allowProtectedMarkdownChanges: true,
    });
    expect(clientCalls.construct.mock.calls[1]?.[0].thinking).toBe("enabled");
    expectUnchanged(host);
    regenerated.close();
    await done;
  });

  it("can return from a pending regeneration to the previous review without losing that proposal", async () => {
    const host = setup();
    const { done, review } = await reachReview(host);
    const pending = deferred<StructuredProposal>();
    clientCalls.create.mockImplementationOnce(() => pending.promise);
    review.finish({ kind: "navigate", step: 2 });
    const generation = await instance(GenerationModalDouble.instances, 1);
    expect(generation.options?.canReview).toBe(true);
    generation.navigate(3);
    const returned = await instance(ReviewModalDouble.instances, 1);
    expect(generation.abort.signal.aborted).toBe(true);
    expect(returned.proposal).toBe(review.proposal);
    expect(returned.options?.state).toBe(review.options?.state);
    returned.accept();
    await done;
    pending.resolve(
      proposalFor(clientCalls.create.mock.calls[1]![0], "À ignorer."),
    );
    await Promise.resolve();
    expect(host.editor.source).toBe("Un texte juste.");
    expect(host.editor.transaction).toHaveBeenCalledOnce();
  });

  it("applies a cached selection using its own scope even after configuring the whole note", async () => {
    const source = "faux\nUn texte faux.\nfaux";
    const host = setup(source);
    host.editor.selection = { start: 5, end: 19 };
    const { done, review } = await reachReview(host, correct, "selection");
    review.finish({ kind: "navigate", step: 1 });
    const configuration = await instance(RequestModalDouble.instances, 1);
    configuration.finish({
      kind: "navigate",
      step: 3,
      input: {
        scopeKind: "note",
        thinking: "default",
        allowProtectedMarkdownChanges: true,
      },
    });
    const returned = await instance(ReviewModalDouble.instances, 1);
    returned.accept();
    await done;
    expect(host.editor.source).toBe("faux\nUn texte juste.\nfaux");
    expect(clientCalls.create).toHaveBeenCalledTimes(1);
  });

  it("still refuses a cached review when the note changed during navigation", async () => {
    const host = setup();
    const { done, review } = await reachReview(host);
    review.finish({ kind: "navigate", step: 1 });
    const configuration = await instance(RequestModalDouble.instances, 1);
    host.contents.set("Source.md", "Un texte récent.");
    configuration.finish({
      kind: "navigate",
      step: 3,
      input: { scopeKind: "note", allowProtectedMarkdownChanges: false },
    });
    (await instance(ReviewModalDouble.instances, 1)).accept();
    await done;
    expectUnchanged(host);
    expect(EditorialNotice.messages.join("\n")).toContain("Conflit");
  });
});

describe("saved editorial requests", () => {
  const preset: CustomEditorialCommand = {
    id: "custom-test",
    name: "Correction rapide",
    operation: "correct",
    scopeKind: "note",
    thinking: "disabled",
    userInstruction: "Conserver le ton.",
    styleProfile: {
      tone: "Direct",
      maxExpansionPercent: 0,
      maxEnrichmentCharacters: 100,
    },
  };

  it("skips configuration, sends saved preferences, regenerates and only writes after diff acceptance", async () => {
    const host = setup();
    const done = host.controller.run(
      customCommandDefinition(preset),
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      preset,
    );
    const review = await instance(ReviewModalDouble.instances);
    expect(RequestModalDouble.instances).toEqual([]);
    expect(clientCalls.construct.mock.calls[0]?.[0].thinking).toBe("disabled");
    expect(clientCalls.create.mock.calls[0]?.[0]).toMatchObject({
      userInstruction: preset.userInstruction,
      styleProfile: preset.styleProfile,
      allowProtectedMarkdownChanges: false,
    });
    expectUnchanged(host);
    host.settings.styleProfile.tone = "Global changed";
    review.finish({ kind: "regenerate" });
    const secondReview = await instance(ReviewModalDouble.instances, 1);
    expect(clientCalls.create.mock.calls[1]?.[0].styleProfile?.tone).toBe(
      "Direct",
    );
    secondReview.accept();
    await done;
    expect(host.editor.source).toBe("Un texte juste.");
    expect(host.editor.transaction).toHaveBeenCalledOnce();
  });

  it("honours context-menu selection scope over the saved note scope", async () => {
    const host = setup();
    host.editor.selection = { start: 0, end: 8 };
    clientCalls.create.mockImplementation(async (request) =>
      proposalFor(request, request.originalText),
    );
    const done = host.controller.run(
      customCommandDefinition(preset),
      host.editor.asEditor(),
      host.view.asView(),
      "selection",
      preset,
    );
    const review = await instance(ReviewModalDouble.instances);
    expect(clientCalls.create.mock.calls[0]?.[0]).toMatchObject({
      scope: { kind: "selection" },
      originalText: "Un texte",
    });
    review.close();
    await done;
    expectUnchanged(host);
  });

  it("uses the current global style when no snapshot was saved, without inheriting protected-zone consent", async () => {
    const host = setup();
    const globalPreset = {
      ...preset,
      styleProfile: undefined,
      allowProtectedMarkdownChanges: true,
    };
    const done = host.controller.run(
      customCommandDefinition(globalPreset),
      host.editor.asEditor(),
      host.view.asView(),
      undefined,
      globalPreset,
    );
    const review = await instance(ReviewModalDouble.instances);
    expect(clientCalls.create.mock.calls[0]?.[0].styleProfile).toEqual(
      host.settings.styleProfile,
    );
    expect(
      clientCalls.create.mock.calls[0]?.[0].allowProtectedMarkdownChanges,
    ).toBe(false);
    review.close();
    await done;
  });

  it("wires save-from-request to a style snapshot without generating or applying anything", async () => {
    const host = setup();
    const save = vi.fn().mockResolvedValue(undefined);
    const controller = new EditorialCommandController(
      host.asPlugin(),
      () => host.settings,
      undefined,
      save,
    );
    const done = controller.run(
      correct,
      host.editor.asEditor(),
      host.view.asView(),
    );
    const modal = await instance(RequestModalDouble.instances);
    const input: EditorialRequestInput = {
      scopeKind: "section",
      thinking: "disabled",
      userInstruction: "Court",
      allowProtectedMarkdownChanges: true,
    };
    await modal.saveCommand!(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(
      correct,
      input,
      host.settings.styleProfile,
    );
    expect(save.mock.calls[0]?.[2]).not.toBe(host.settings.styleProfile);
    expect(clientCalls.create).not.toHaveBeenCalled();
    modal.close();
    await done;
    expectUnchanged(host);
  });
});

describe("editorial controller wiring", () => {
  it("keeps a per-request thinking override through explanation and regeneration without saving it", async () => {
    const host = setup();
    host.settings.openAI.thinking = "enabled";
    const { done, review } = await reachReview(host, correct, undefined, {
      thinking: "disabled",
    });
    expect(RequestModalDouble.instances[0]?.defaultThinking).toBe("enabled");
    expect(clientCalls.construct).toHaveBeenCalledExactlyOnceWith({
      ...host.settings.openAI,
      thinking: "disabled",
    });
    await review.explain();
    review.finish({ kind: "regenerate" });
    const secondReview = await instance(ReviewModalDouble.instances, 1);
    expect(clientCalls.create).toHaveBeenCalledTimes(2);
    expect(clientCalls.construct).toHaveBeenCalledTimes(1);
    expect(host.settings.openAI.thinking).toBe("enabled");
    secondReview.close();
    await done;
    expectUnchanged(host);
  });

  it.each(EDITORIAL_COMMAND_DEFINITIONS)(
    "palette $id uses settings scope and wires the operation/level",
    async (definition) => {
      const host = setup("graphe faux.");
      clientCalls.create.mockImplementation(async (request) =>
        proposalFor(request, request.originalText),
      );
      host.addNote("cours/Graphe.md");
      host.settings.defaultScope = "section";
      registerEditorialCommands(host.asPlugin(), host.run);
      const command = host.commands.find(({ id }) => id === definition.id);
      if (!command?.editorCheckCallback)
        throw new Error("Missing palette callback");
      expect(
        command.editorCheckCallback(
          true,
          host.editor.asEditor(),
          host.view.asView(),
        ),
      ).toBe(true);
      expect(RequestModalDouble.instances).toHaveLength(0);
      command.editorCheckCallback(
        false,
        host.editor.asEditor(),
        host.view.asView(),
      );
      const requestModal = await instance(RequestModalDouble.instances);
      expect(requestModal.defaultScope).toBe("section");
      expect(requestModal.name).toBe(definition.name);
      expect(requestModal.level).toBe(definition.interventionLevel);
      requestModal.submit({
        userInstruction: "Consigne précise",
        allowProtectedMarkdownChanges: true,
      });
      const review = await instance(ReviewModalDouble.instances);
      expect(clientCalls.construct).toHaveBeenCalledExactlyOnceWith(
        host.settings.openAI,
      );
      expect(clientCalls.create.mock.calls[0]?.[0]).toMatchObject({
        operation: definition.operation,
        interventionLevel: definition.interventionLevel,
        noteId: "Source.md",
        sourceFingerprint: fingerprintText(host.editor.source),
        scope: {
          kind: "section",
          range: { startOffset: 0, endOffset: host.editor.source.length },
        },
        originalText: "graphe faux.",
        protectedMarkdownRanges: [],
        userInstruction: "Consigne précise",
        allowProtectedMarkdownChanges: true,
        styleProfile: host.settings.styleProfile,
      });
      expect(GenerationModalDouble.instances[0]?.name).toBe(definition.name);
      expect(review.name).toBe(definition.name);
      expect(clientCalls.explain).not.toHaveBeenCalled();
      review.finish({ kind: "reject" });
      await host.run.mock.results[0]?.value;
      expectUnchanged(host, "graphe faux.");
    },
  );

  it("selection override wins over the palette default and preserves absolute offsets/protected context", async () => {
    const source = "Privé avant.\nUn texte faux et `code`.\nPrivé après.";
    const host = setup(source);
    host.editor.selection = {
      start: source.indexOf("Un texte"),
      end: source.indexOf("\nPrivé après."),
    };
    const { done, review } = await reachReview(host, correct, "selection");
    expect(RequestModalDouble.instances[0]?.defaultScope).toBe("selection");
    expect(clientCalls.create.mock.calls[0]?.[0]).toMatchObject({
      originalText: "Un texte faux et `code`.",
      scope: {
        kind: "selection",
        range: {
          startOffset: host.editor.selection.start,
          endOffset: host.editor.selection.end,
        },
      },
      protectedMarkdownRanges: [
        { kind: "inline-code", startOffset: 17, endOffset: 23 },
      ],
    });
    expectUnchanged(host, source);
    review.accept();
    await done;
    expect(host.editor.source).toBe(source.replace("faux", "juste"));
    expect(host.editor.transaction).toHaveBeenCalledTimes(1);
    expect(host.editor.transaction.mock.calls[0]?.[1]).toBe("marge");
  });

  it("forwards the generation signal and progress callback to the client, not to the editor", async () => {
    const pending = deferred<StructuredProposal>();
    clientCalls.create.mockImplementation((_request, _signal, onProgress) => {
      onProgress?.('{"proposedText":"aperçu');
      return pending.promise;
    });
    const host = setup();
    const done = host.run(correct, host.editor.asEditor(), host.view.asView());
    (await instance(RequestModalDouble.instances)).submit();
    const generation = await instance(GenerationModalDouble.instances);
    const call = clientCalls.create.mock.calls[0];
    expect(call?.[1]).toBe(generation.abort.signal);
    expect(call?.[2]).toBe(generation.progress);
    expect(generation.progress).toHaveBeenCalledExactlyOnceWith(
      '{"proposedText":"aperçu',
    );
    expectUnchanged(host);
    expect(ReviewModalDouble.instances).toHaveLength(0);
    generation.close();
    await done;
    expect(generation.abort.signal.aborted).toBe(true);
    if (!call) throw new Error("Missing client request");
    pending.resolve(proposalFor(call[0]));
    await Promise.resolve();
    expect(ReviewModalDouble.instances).toHaveLength(0);
    expectUnchanged(host);
  });

  it("explains only through the review callback, with that proposal and caller signal", async () => {
    const host = setup();
    const { done, review } = await reachReview(host);
    expect(clientCalls.explain).not.toHaveBeenCalled();
    expectUnchanged(host);
    await expect(review.explain()).resolves.toBe("Explication demandée.");
    expect(clientCalls.explain).toHaveBeenCalledExactlyOnceWith(
      review.proposal,
      review.explanations[0]?.signal,
    );
    expectUnchanged(host);
    review.accept();
    await done;
    expect(host.editor.source).toBe("Un texte juste.");
    expect(host.vault.read).toHaveBeenCalledExactlyOnceWith(host.file);
    expect(host.editor.transaction).toHaveBeenCalledTimes(1);
    expect(host.vault.modify).not.toHaveBeenCalled();
  });

  it("does not read or write before explicit review acceptance; selected hunks form one transaction", async () => {
    const source = "Un texte faux.\n\nUn autre texte faux.";
    const host = setup(source);
    clientCalls.create.mockImplementation(async (request) =>
      proposalFor(request, request.originalText.replace(/faux/gu, "juste")),
    );
    const { done, review } = await reachReview(host);
    expect(review.proposal.changes).toHaveLength(2);
    expectUnchanged(host, source);
    expect(host.vault.read).not.toHaveBeenCalled();
    const first = review.proposal.changes[0];
    if (!first) throw new Error("Missing change");
    review.accept([first.id]);
    await done;
    expect(host.editor.source).toBe("Un texte juste.\n\nUn autre texte faux.");
    expect(host.editor.transaction).toHaveBeenCalledExactlyOnceWith(
      {
        changes: [
          {
            from: { line: 0, ch: 9 },
            to: { line: 0, ch: 13 },
            text: "juste",
          },
        ],
      },
      "marge",
    );
  });

  it("applies manually edited review text only inside the captured selection", async () => {
    const source = "Avant\nUn texte faux.\nAprès";
    const host = setup(source);
    host.editor.selection = { start: 6, end: 20 };
    const { done, review } = await reachReview(host, correct, "selection");
    expectUnchanged(host, source);
    review.finish({
      kind: "accept",
      acceptedChangeIds: [],
      proposedText: "Un texte bon.",
    });
    await done;
    expect(host.editor.source).toBe("Avant\nUn texte bon.\nAprès");
    expect(host.editor.transaction).toHaveBeenCalledTimes(1);
    expect(host.vault.modify).not.toHaveBeenCalled();
  });

  it("rechecks manual corrections against the original protected Markdown", async () => {
    const source = "`secret` et faux";
    const host = setup(source);
    const { done, review } = await reachReview(host);
    review.finish({
      kind: "accept",
      acceptedChangeIds: [],
      proposedText: "`modifié` et juste",
    });
    await done;
    expectUnchanged(host, source);
    expect(EditorialNotice.messages.join("\n")).toContain("protégée");
  });

  it("retains the original length ceiling for manually edited review text", async () => {
    const host = setup();
    clientCalls.create.mockImplementation(async (request) => ({
      ...proposalFor(request),
      maxProposedCharacters: 20,
    }));
    const { done, review } = await reachReview(host);
    review.finish({
      kind: "accept",
      acceptedChangeIds: [],
      proposedText: "x".repeat(21),
    });
    await done;
    expectUnchanged(host);
    expect(EditorialNotice.messages.join("\n")).toContain("limite de longueur");
  });

  it("refuses an edited draft if the note changes during review", async () => {
    const host = setup();
    const { done, review } = await reachReview(host);
    host.contents.set("Source.md", "Un texte récent.");
    review.finish({
      kind: "accept",
      acceptedChangeIds: [],
      proposedText: "Un texte bon.",
    });
    await done;
    expectUnchanged(host);
    expect(EditorialNotice.messages.join("\n")).toContain("Conflit");
  });

  it("applies multiple accepted blocks in one transaction using pre-transaction positions", async () => {
    const source = "Un texte faux.\n\nUn autre texte faux.";
    const host = setup(source);
    clientCalls.create.mockImplementation(async (request) =>
      proposalFor(request, request.originalText.replace(/faux/gu, "juste")),
    );
    const { done, review } = await reachReview(host);
    expect(review.proposal.changes).toHaveLength(2);
    expectUnchanged(host, source);
    review.accept();
    await done;
    expect(host.editor.source).toBe("Un texte juste.\n\nUn autre texte juste.");
    expect(host.editor.transaction).toHaveBeenCalledExactlyOnceWith(
      {
        changes: [
          { from: { line: 0, ch: 9 }, to: { line: 0, ch: 13 }, text: "juste" },
          { from: { line: 2, ch: 15 }, to: { line: 2, ch: 19 }, text: "juste" },
        ],
      },
      "marge",
    );
    expect(host.vault.modify).not.toHaveBeenCalled();
  });

  it.each(["reject", "empty acceptance"] as const)(
    "%s keeps the editor unchanged",
    async (action) => {
      const host = setup();
      const { done, review } = await reachReview(host);
      if (action === "reject") review.finish({ kind: "reject" });
      else review.accept([]);
      await done;
      expectUnchanged(host);
      expect(clientCalls.create).toHaveBeenCalledTimes(1);
    },
  );

  it("regenerates from the new current context without applying the rejected generation", async () => {
    const host = setup();
    const { done, review } = await reachReview(host);
    expectUnchanged(host);
    host.editor.source = "Un nouveau texte faux.";
    review.finish({ kind: "regenerate" });
    const next = await instance(ReviewModalDouble.instances, 1);
    expect(clientCalls.create).toHaveBeenCalledTimes(2);
    expect(clientCalls.create.mock.calls[1]?.[0]).toMatchObject({
      originalText: host.editor.source,
      sourceFingerprint: fingerprintText(host.editor.source),
    });
    expect(host.vault.read).not.toHaveBeenCalled();
    next.finish({ kind: "reject" });
    await done;
    expectUnchanged(host, "Un nouveau texte faux.");
    expect(RequestModalDouble.instances).toHaveLength(1);
  });

  it("request cancellation makes no client and no request", async () => {
    const host = setup();
    const done = host.run(correct, host.editor.asEditor(), host.view.asView());
    (await instance(RequestModalDouble.instances)).close();
    await done;
    expect(clientCalls.construct).not.toHaveBeenCalled();
    expect(clientCalls.create).not.toHaveBeenCalled();
    expectUnchanged(host);
  });

  it("network failure closes the generation path without opening review or touching the editor", async () => {
    clientCalls.create.mockRejectedValue(new Error("Network unavailable"));
    const host = setup();
    const done = host.run(correct, host.editor.asEditor(), host.view.asView());
    (await instance(RequestModalDouble.instances)).submit();
    await done;
    expect(ReviewModalDouble.instances).toHaveLength(0);
    expectUnchanged(host);
    expect(EditorialNotice.messages.join("\n")).toContain(
      "Network unavailable",
    );
  });

  it.each(["baseUrl", "model"] as const)(
    "empty endpoint %s refuses before the request modal",
    async (key) => {
      const host = setup();
      host.settings.openAI[key] = "   ";
      await host.run(correct, host.editor.asEditor(), host.view.asView());
      expect(RequestModalDouble.instances).toHaveLength(0);
      expect(clientCalls.create).not.toHaveBeenCalled();
      expectUnchanged(host);
      expect(EditorialNotice.messages.join("\n")).toContain("Configurez");
    },
  );
});

describe("source identity and stale generation guards", () => {
  const changes = ["switch note", "rename file", "replace editor"] as const;
  function changeHost(
    host: ReturnType<typeof setup>,
    change: (typeof changes)[number],
  ) {
    if (change === "switch note") host.view.file = editorialFile("Other.md");
    if (change === "rename file") host.file.path = "Renamed.md";
    if (change === "replace editor")
      host.view.editor = new EditorialEditor(host.editor.source).asEditor();
  }

  it.each(changes)(
    "%s while request is open refuses before a client request",
    async (change) => {
      const host = setup();
      const done = host.run(
        correct,
        host.editor.asEditor(),
        host.view.asView(),
      );
      const request = await instance(RequestModalDouble.instances);
      changeHost(host, change);
      request.submit();
      await done;
      expect(clientCalls.create).not.toHaveBeenCalled();
      expect(GenerationModalDouble.instances).toHaveLength(0);
      expectUnchanged(host);
      expect(EditorialNotice.messages.join("\n")).toContain("note a changé");
    },
  );

  it.each(changes)(
    "%s invalidates acceptance of an old generation before vault.read",
    async (change) => {
      const host = setup();
      const { done, review } = await reachReview(host);
      changeHost(host, change);
      review.accept();
      await done;
      expect(host.vault.read).not.toHaveBeenCalled();
      expectUnchanged(host);
      expect(EditorialNotice.messages.join("\n")).toContain("Conflit");
    },
  );

  it.each(changes)(
    "%s refuses regeneration before the next client request",
    async (change) => {
      const host = setup();
      const { done, review } = await reachReview(host);
      changeHost(host, change);
      review.finish({ kind: "regenerate" });
      await done;
      expect(clientCalls.create).toHaveBeenCalledTimes(1);
      expectUnchanged(host);
      expect(EditorialNotice.messages.join("\n")).toContain("note a changé");
    },
  );

  it.each(changes)(
    "%s during delayed vault.read refuses the transaction",
    async (change) => {
      const host = setup();
      const read = deferred<string>();
      host.vault.read.mockReturnValue(read.promise);
      const { done, review } = await reachReview(host);
      review.accept();
      await vi.waitFor(() => expect(host.vault.read).toHaveBeenCalledTimes(1), {
        interval: 1,
      });
      changeHost(host, change);
      read.resolve("Un texte faux.");
      await done;
      expectUnchanged(host);
      expect(EditorialNotice.messages.join("\n")).toContain(
        "pendant la relecture",
      );
    },
  );

  it.each(["vault changed", "editor changed"] as const)(
    "%s rejects the old source fingerprint/value",
    async (change) => {
      const host = setup();
      const { done, review } = await reachReview(host);
      if (change === "vault changed")
        host.contents.set("Source.md", "Un texte récent.");
      else host.editor.source = "Un texte récent.";
      review.accept();
      await done;
      expectUnchanged(
        host,
        change === "editor changed" ? "Un texte récent." : "Un texte faux.",
      );
      expect(EditorialNotice.messages.join("\n")).toContain("Conflit");
    },
  );
});

describe("F07 metadata-only catalog and last-moment target validation", () => {
  function linkHost(source = "Le graphe.\n\nLa logique.") {
    const host = setup(source);
    host.addNote("cours/Graphe.md");
    host.addNote("cours/Logique.md");
    clientCalls.create.mockImplementation(async (request) =>
      proposalFor(
        request,
        request.originalText
          .replace("graphe", "[[cours/Graphe|graphe]]")
          .replace("logique", "[[cours/Logique|logique]]"),
      ),
    );
    return host;
  }

  it("catalogs only pertinent unambiguous names/aliases from metadata, without reading any vault contents", async () => {
    const source = "Le graphe et réseau. [[Déjà]] `Secret` Ambigu.";
    const host = setup(source);
    host.addNote("cours/Graphe.md");
    host.addNote("cours/Concept.md", ["réseau", "alias inutile"]);
    host.addNote("Déjà.md");
    host.addNote("Secret.md");
    host.addNote("Sans rapport.md");
    host.addNote("Ambigu.md");
    host.resolutions.set("Ambigu", editorialFile("autre/Ambigu.md"));
    clientCalls.create.mockImplementation(async (request) =>
      proposalFor(request, request.originalText),
    );
    const { done, review } = await reachReview(host, links);
    expect(
      clientCalls.create.mock.calls[0]?.[0].internalLinkCandidates,
    ).toEqual([
      { path: "cours/Concept", aliases: ["réseau"] },
      { path: "cours/Graphe" },
    ]);
    expect(host.metadataCache.getFileCache).toHaveBeenCalledTimes(
      host.files.size,
    );
    expect(host.vault.read).not.toHaveBeenCalled();
    expect(host.vault.cachedRead).not.toHaveBeenCalled();
    expect(JSON.stringify(clientCalls.create.mock.calls[0]?.[0])).not.toContain(
      "PRIVATE_VAULT_CONTENT",
    );
    review.finish({ kind: "reject" });
    await done;
    expectUnchanged(host, source);
  });

  it("selection catalogs only the selected prose and carries local Markdown context", async () => {
    const source = "PRIVATE_PREFIX graphe\nlogique\nPRIVATE_SUFFIX";
    const host = linkHost(source);
    host.editor.selection = {
      start: source.indexOf("logique"),
      end: source.indexOf("logique") + 7,
    };
    const { done, review } = await reachReview(host, links, "selection");
    expect(clientCalls.create.mock.calls[0]?.[0]).toMatchObject({
      originalText: "logique",
      internalLinkCandidates: [{ path: "cours/Logique" }],
      markdownContext: {
        before: "PRIVATE_PREFIX graphe\n",
        after: "\nPRIVATE_SUFFIX",
      },
    });
    expect(host.vault.read).not.toHaveBeenCalled();
    review.accept();
    await done;
    expect(host.editor.source).toBe(
      source.replace("\nlogique\n", "\n[[cours/Logique|logique]]\n"),
    );
    expect(host.vault.getFileByPath).toHaveBeenCalledExactlyOnceWith(
      "cours/Logique.md",
    );
  });

  it("an empty relevant catalog makes no network request", async () => {
    const host = linkHost("Texte sans correspondance.");
    const done = host.run(links, host.editor.asEditor(), host.view.asView());
    (await instance(RequestModalDouble.instances)).submit();
    await done;
    expect(clientCalls.create).not.toHaveBeenCalled();
    expect(GenerationModalDouble.instances).toHaveLength(0);
    expect(host.vault.read).not.toHaveBeenCalled();
    expect(host.vault.cachedRead).not.toHaveBeenCalled();
    expectUnchanged(host, "Texte sans correspondance.");
    expect(EditorialNotice.messages.join("\n")).toContain("Aucun appel réseau");
  });

  it.each([
    { timing: "after generation", mutation: "deleted" },
    { timing: "after generation", mutation: "ambiguous" },
    { timing: "pending read", mutation: "deleted" },
    { timing: "pending read", mutation: "ambiguous" },
  ])(
    "$mutation candidate $timing refuses write",
    async ({ timing, mutation }) => {
      const host = linkHost();
      const read = deferred<string>();
      if (timing === "pending read")
        host.vault.read.mockReturnValue(read.promise);
      const { done, review } = await reachReview(host, links);
      const mutate = () => {
        if (mutation === "deleted") host.files.delete("cours/Graphe.md");
        else
          host.resolutions.set(
            "cours/Graphe",
            editorialFile("other/Graphe.md"),
          );
      };
      if (timing === "after generation") mutate();
      review.accept();
      if (timing === "pending read") {
        await vi.waitFor(
          () => expect(host.vault.read).toHaveBeenCalledTimes(1),
          { interval: 1 },
        );
        mutate();
        read.resolve(host.editor.source);
      }
      await done;
      expectUnchanged(host, "Le graphe.\n\nLa logique.");
      expect(host.vault.getFileByPath).toHaveBeenCalledWith("cours/Graphe.md");
      expect(EditorialNotice.messages.join("\n")).toContain(
        "supprimée, déplacée ou est devenue ambiguë",
      );
    },
  );

  it("checks only newly selected targets, not a deleted candidate belonging solely to a rejected block", async () => {
    const host = linkHost();
    const { done, review } = await reachReview(host, links);
    const selected = review.proposal.changes.filter(({ proposedText }) =>
      proposedText.includes("cours/Logique"),
    );
    expect(selected).toHaveLength(1);
    host.files.delete("cours/Graphe.md");
    host.vault.getFileByPath.mockClear();
    host.metadataCache.getFirstLinkpathDest.mockClear();
    review.accept(selected.map(({ id }) => id));
    await done;
    expect(host.editor.source).toBe(
      "Le graphe.\n\nLa [[cours/Logique|logique]].",
    );
    expect(host.editor.transaction).toHaveBeenCalledTimes(1);
    expect(host.vault.getFileByPath).toHaveBeenCalledExactlyOnceWith(
      "cours/Logique.md",
    );
    expect(
      host.metadataCache.getFirstLinkpathDest,
    ).toHaveBeenCalledExactlyOnceWith("cours/Logique", "Source.md");
    expect(EditorialNotice.messages.join("\n")).toContain("appliqué");
  });

  it("does not revalidate an existing deleted link, only the newly selected one", async () => {
    const host = linkHost("[[Disparu]] et graphe.");
    const { done, review } = await reachReview(host, links);
    review.accept();
    await done;
    expect(host.editor.source).toBe("[[Disparu]] et [[cours/Graphe|graphe]].");
    expect(host.vault.getFileByPath).toHaveBeenCalledExactlyOnceWith(
      "cours/Graphe.md",
    );
    expect(host.editor.transaction).toHaveBeenCalledTimes(1);
  });
});

describe("plugin unload lifecycle", () => {
  it("registers managed cleanup; unload cancels the request modal and disallows future runs", async () => {
    const host = setup();
    expect(host.plugin.register).toHaveBeenCalledTimes(1);
    const done = host.run(correct, host.editor.asEditor(), host.view.asView());
    const request = await instance(RequestModalDouble.instances);
    host.unload();
    expect(request.close).toHaveBeenCalledTimes(1);
    request.submit(); // A stale UI event cannot revive a closed modal.
    await done;
    await host.run(correct, host.editor.asEditor(), host.view.asView());
    expect(clientCalls.create).not.toHaveBeenCalled();
    expect(
      RequestModalDouble.instances.filter((modal) => modal.opened),
    ).toEqual([request]);
    expectUnchanged(host);
  });

  it("unload aborts generation and discards a late client success without future review/request/write", async () => {
    const pending = deferred<StructuredProposal>();
    clientCalls.create.mockReturnValue(pending.promise);
    const host = setup();
    const done = host.run(correct, host.editor.asEditor(), host.view.asView());
    (await instance(RequestModalDouble.instances)).submit();
    const generation = await instance(GenerationModalDouble.instances);
    host.unload();
    expect(generation.close).toHaveBeenCalledTimes(1);
    expect(generation.abort.signal.aborted).toBe(true);
    await done;
    const request = clientCalls.create.mock.calls[0]?.[0];
    if (!request) throw new Error("Missing request");
    pending.resolve(proposalFor(request));
    await Promise.resolve();
    await host.run(correct, host.editor.asEditor(), host.view.asView());
    expect(clientCalls.create).toHaveBeenCalledTimes(1);
    expect(ReviewModalDouble.instances).toHaveLength(0);
    expectUnchanged(host);
  });

  it("unload closes review and aborts its pending explanation without regenerating or writing", async () => {
    const pending = deferred<string>();
    clientCalls.explain.mockReturnValue(pending.promise);
    const host = setup();
    const { done, review } = await reachReview(host);
    const explanation = review.explain();
    host.unload();
    expect(review.close).toHaveBeenCalledTimes(1);
    expect(clientCalls.explain.mock.calls[0]?.[1]?.aborted).toBe(true);
    review.finish({ kind: "regenerate" });
    await done;
    pending.resolve("Late explanation");
    await explanation;
    await host.run(correct, host.editor.asEditor(), host.view.asView());
    expect(clientCalls.create).toHaveBeenCalledTimes(1);
    expect(clientCalls.explain).toHaveBeenCalledTimes(1);
    expect(host.vault.read).not.toHaveBeenCalled();
    expectUnchanged(host);
  });

  it("unload closes every concurrent active modal, not just the latest one", async () => {
    const host = setup();
    const first = await reachReview(host);
    const pending = deferred<StructuredProposal>();
    clientCalls.create.mockReturnValue(pending.promise);
    const second = host.run(
      correct,
      host.editor.asEditor(),
      host.view.asView(),
    );
    (await instance(RequestModalDouble.instances, 1)).submit();
    const generation = await instance(GenerationModalDouble.instances, 1);
    const third = host.run(correct, host.editor.asEditor(), host.view.asView());
    const request = await instance(RequestModalDouble.instances, 2);
    host.unload();
    expect(first.review.close).toHaveBeenCalledTimes(1);
    expect(generation.close).toHaveBeenCalledTimes(1);
    expect(generation.abort.signal.aborted).toBe(true);
    expect(request.close).toHaveBeenCalledTimes(1);
    await Promise.all([first.done, second, third]);
    const lastRequest = clientCalls.create.mock.lastCall?.[0];
    if (!lastRequest) throw new Error("Missing request");
    pending.resolve(proposalFor(lastRequest));
    await Promise.resolve();
    expect(clientCalls.create).toHaveBeenCalledTimes(2);
    expect(ReviewModalDouble.instances).toHaveLength(1);
    expectUnchanged(host);
  });

  it("unload during accepted delayed vault.read prohibits any transaction after the read resolves", async () => {
    const host = setup();
    const pending = deferred<string>();
    host.vault.read.mockReturnValue(pending.promise);
    const { done, review } = await reachReview(host);
    review.accept();
    await vi.waitFor(() => expect(host.vault.read).toHaveBeenCalledTimes(1), {
      interval: 1,
    });
    host.unload();
    pending.resolve("Un texte faux.");
    await done;
    await host.run(correct, host.editor.asEditor(), host.view.asView());
    expect(clientCalls.create).toHaveBeenCalledTimes(1);
    expect(clientCalls.explain).not.toHaveBeenCalled();
    expectUnchanged(host);
  });
});

describe("candidate limit after resolution", () => {
  it("fills the catalog with valid notes even when the first 40 pertinent paths are ambiguous", async () => {
    const host = setup("Concept.");
    for (let index = 0; index < 40; index += 1) {
      const path = `A${String(index).padStart(2, "0")}/Concept`;
      host.addNote(`${path}.md`);
      host.resolutions.set(path, null);
    }
    host.addNote("Z/Concept.md");
    clientCalls.create.mockImplementation(async (request) =>
      proposalFor(request, request.originalText),
    );
    const { done, review } = await reachReview(host, links);
    expect(
      clientCalls.create.mock.calls[0]?.[0].internalLinkCandidates,
    ).toEqual([{ path: "Z/Concept" }]);
    expect(host.vault.read).not.toHaveBeenCalled();
    expect(host.vault.cachedRead).not.toHaveBeenCalled();
    review.finish({ kind: "reject" });
    await done;
  });
});
