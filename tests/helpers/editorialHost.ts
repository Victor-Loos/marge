import type {
  App,
  CachedMetadata,
  Command,
  Editor,
  EditorPosition,
  EditorTransaction,
  EventRef,
  MarkdownView,
  MetadataCache,
  Plugin,
  TFile,
  Vault,
  Workspace,
} from "obsidian";
import { vi } from "vitest";
import type {
  OpenAIEditorialClient,
  EditorialRequest,
} from "../../src/openai-client/OpenAIEditorialClient";
import type {
  EditorialRequestModal,
  EditorialRequestInput,
  EditorialRequestResult,
} from "../../src/ui/EditorialRequestModal";
import type {
  GenerationModal,
  GenerationResult,
} from "../../src/ui/GenerationModal";
import type {
  DiffReviewModal,
  DiffReviewResult,
} from "../../src/ui/DiffReviewModal";
import type { StructuredProposal } from "../../src/types";
import { createStructuredProposal } from "../../src/suggestions";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export class EditorialNotice {
  static messages: string[] = [];
  constructor(message: string) {
    EditorialNotice.messages.push(message);
  }
}

// These doubles implement only the modal lifecycle contract. DOM behaviour is
// covered by the real-modal suites, not by this controller integration suite.
class WaitingModal<T> {
  private readonly pending = deferred<T>();
  protected settled = false;
  opened = false;
  constructor(private readonly cancelled: T) {}
  openAndWait() {
    this.opened = true;
    return this.pending.promise;
  }
  finish(value: T) {
    if (this.settled) return;
    this.settled = true;
    this.pending.resolve(value);
  }
  close = vi.fn(() => {
    this.finish(this.cancelled);
  });
}

export class RequestModalDouble extends WaitingModal<EditorialRequestResult> {
  static instances: RequestModalDouble[] = [];
  readonly app;
  readonly name;
  readonly level;
  readonly defaultScope;
  readonly defaultThinking;
  readonly saveCommand;
  readonly options;
  constructor(
    ...[
      app,
      name,
      level,
      defaultScope,
      _operation,
      defaultThinking,
      saveCommand,
      options,
    ]: ConstructorParameters<typeof EditorialRequestModal>
  ) {
    super(null);
    this.app = app;
    this.name = name;
    this.level = level;
    this.defaultScope = defaultScope;
    this.defaultThinking = defaultThinking;
    this.saveCommand = saveCommand;
    this.options = options;
    RequestModalDouble.instances.push(this);
  }
  submit(input: Partial<EditorialRequestInput> = {}) {
    this.finish({
      scopeKind: this.defaultScope,
      allowProtectedMarkdownChanges: false,
      ...this.options?.initialInput,
      ...input,
    });
  }
}

export class GenerationModalDouble extends WaitingModal<
  GenerationResult<StructuredProposal>
> {
  static instances: GenerationModalDouble[] = [];
  readonly abort = new AbortController();
  readonly progress = vi.fn<(content: string) => void>();
  readonly name;
  readonly options;
  private readonly generate;
  constructor(
    ...[_app, name, generate, options]: ConstructorParameters<
      typeof GenerationModal<StructuredProposal>
    >
  ) {
    super({ kind: "cancelled" });
    this.name = name;
    this.generate = generate;
    this.options = options;
    GenerationModalDouble.instances.push(this);
  }
  override openAndWait() {
    void this.generate(this.abort.signal, this.progress).then(
      (value) =>
        this.finish(
          this.abort.signal.aborted
            ? { kind: "cancelled" }
            : { kind: "success", value },
        ),
      (error: unknown) =>
        this.finish(
          this.abort.signal.aborted
            ? { kind: "cancelled" }
            : { kind: "error", error },
        ),
    );
    return super.openAndWait();
  }
  override close = vi.fn(() => {
    if (!this.settled) this.abort.abort();
    this.finish({ kind: "cancelled" });
  });
  navigate(step: 1 | 3) {
    this.abort.abort();
    this.finish({ kind: "navigate", step });
  }
}

export class InlineGenerationDouble extends WaitingModal<
  GenerationResult<StructuredProposal>
> {
  static instances: InlineGenerationDouble[] = [];
  readonly abort = new AbortController();
  constructor(
    ...[_editor, _view, _name, _offset, privateGenerate]: ConstructorParameters<
      typeof import("../../src/ui/InlineGeneration").InlineGeneration<StructuredProposal>
    >
  ) {
    super({ kind: "cancelled" });
    this.generate = privateGenerate;
    InlineGenerationDouble.instances.push(this);
  }
  private readonly generate;
  override openAndWait() {
    void this.generate(this.abort.signal).then(
      (value) =>
        this.finish(
          this.abort.signal.aborted
            ? { kind: "cancelled" }
            : { kind: "success", value },
        ),
      (error: unknown) =>
        this.finish(
          this.abort.signal.aborted
            ? { kind: "cancelled" }
            : { kind: "error", error },
        ),
    );
    return super.openAndWait();
  }
  override close = vi.fn(() => {
    if (!this.settled) this.abort.abort();
    this.finish({ kind: "cancelled" });
  });
}

export class ReviewModalDouble extends WaitingModal<DiffReviewResult> {
  static instances: ReviewModalDouble[] = [];
  readonly name;
  readonly proposal;
  readonly options;
  readonly explanations: AbortController[] = [];
  constructor(
    ...[_app, name, proposal, options]: ConstructorParameters<
      typeof DiffReviewModal
    >
  ) {
    super({ kind: "reject" });
    this.name = name;
    this.proposal = proposal;
    this.options = options;
    ReviewModalDouble.instances.push(this);
  }
  accept(ids = this.proposal.changes.map(({ id }) => id)) {
    this.finish({ kind: "accept", acceptedChangeIds: ids });
  }
  explain() {
    const abort = new AbortController();
    this.explanations.push(abort);
    if (!this.options?.explain) throw new Error("Missing explanation callback");
    return this.options.explain(abort.signal);
  }
  override close = vi.fn(() => {
    for (const abort of this.explanations) abort.abort();
    this.finish({ kind: "reject" });
  });
}

export function proposalFor(
  request: EditorialRequest,
  proposedText = request.originalText.replace("faux", "juste"),
) {
  return createStructuredProposal({
    id: "proposal",
    noteId: request.noteId,
    sourceFingerprint: request.sourceFingerprint,
    scope: request.scope,
    operation: request.operation,
    interventionLevel: request.interventionLevel,
    originalText: request.originalText,
    proposedText,
    ...(request.markdownContext
      ? { markdownContext: request.markdownContext }
      : {}),
    protectedMarkdownRanges: request.protectedMarkdownRanges,
    allowProtectedMarkdownChanges: request.allowProtectedMarkdownChanges,
  });
}

export const clientCalls = {
  construct:
    vi.fn<
      (
        configuration: ConstructorParameters<typeof OpenAIEditorialClient>[0],
      ) => void
    >(),
  create: vi.fn<OpenAIEditorialClient["createProposal"]>(),
  explain: vi.fn<OpenAIEditorialClient["explainProposal"]>(),
};
export class EditorialClientDouble
  implements Pick<OpenAIEditorialClient, "createProposal" | "explainProposal">
{
  constructor(
    configuration: ConstructorParameters<typeof OpenAIEditorialClient>[0],
  ) {
    clientCalls.construct(configuration);
  }
  createProposal = clientCalls.create;
  explainProposal = clientCalls.explain;
}

export function resetEditorialDoubles() {
  RequestModalDouble.instances.length = 0;
  GenerationModalDouble.instances.length = 0;
  InlineGenerationDouble.instances.length = 0;
  ReviewModalDouble.instances.length = 0;
  EditorialNotice.messages.length = 0;
  clientCalls.construct.mockReset();
  clientCalls.create
    .mockReset()
    .mockImplementation(async (request) => proposalFor(request));
  clientCalls.explain.mockReset().mockResolvedValue("Explication demandée.");
}

export class EditorialEditor
  implements
    Pick<
      Editor,
      | "getValue"
      | "getCursor"
      | "getSelection"
      | "posToOffset"
      | "offsetToPos"
      | "transaction"
    >
{
  selection = { start: 0, end: 0 };
  constructor(public source: string) {}
  getValue = vi.fn(() => this.source);
  posToOffset(position: EditorPosition) {
    return (
      this.source
        .split("\n")
        .slice(0, position.line)
        .reduce((sum, line) => sum + line.length + 1, 0) + position.ch
    );
  }
  offsetToPos(offset: number) {
    const lines = this.source.slice(0, offset).split("\n");
    return { line: lines.length - 1, ch: lines[lines.length - 1]?.length ?? 0 };
  }
  getCursor(which?: "from" | "to" | "anchor" | "head") {
    return this.offsetToPos(
      which === "from" || which === "anchor"
        ? this.selection.start
        : this.selection.end,
    );
  }
  getSelection() {
    return this.source.slice(this.selection.start, this.selection.end);
  }
  transaction = vi.fn((tx: EditorTransaction, _origin?: string) => {
    // Obsidian positions refer to the pre-transaction document, including for
    // multi-hunk changes. Compute every offset before changing the text.
    const changes = (tx.changes ?? [])
      .map(({ from, to, text }) => ({
        start: this.posToOffset(from),
        end: this.posToOffset(to ?? from),
        text,
      }))
      .sort((a, b) => b.start - a.start);
    for (const change of changes) {
      this.source =
        this.source.slice(0, change.start) +
        change.text +
        this.source.slice(change.end);
    }
  });
  asEditor() {
    return this as unknown as Editor;
  }
}

export function editorialFile(path: string) {
  const name = path.split("/").pop() ?? path;
  const file = {
    path,
    name,
    basename: name.replace(/\.md$/u, ""),
    extension: name.split(".").pop() ?? "",
  } satisfies Pick<TFile, "path" | "name" | "basename" | "extension">;
  return file as unknown as TFile;
}

export class EditorialMarkdownView
  implements Pick<MarkdownView, "file" | "editor" | "getMode">
{
  constructor(
    public editor: Editor,
    public file: TFile | null,
  ) {}
  getMode() {
    return "source" as const;
  }
  asView() {
    return this as unknown as MarkdownView;
  }
}

export const parseAliases = vi.fn((frontmatter: unknown) => {
  if (
    typeof frontmatter !== "object" ||
    frontmatter === null ||
    !("aliases" in frontmatter)
  )
    return null;
  const aliases: unknown = frontmatter.aliases;
  if (typeof aliases === "string") return [aliases];
  if (Array.isArray(aliases))
    return aliases.filter(
      (alias: unknown): alias is string => typeof alias === "string",
    );
  return null;
});

export function createEditorialHost(source = "Un texte faux.") {
  const editor = new EditorialEditor(source);
  const file = editorialFile("Source.md");
  const view = new EditorialMarkdownView(editor.asEditor(), file);
  const files = new Map<string, TFile>([[file.path, file]]);
  const contents = new Map<string, string>([[file.path, source]]);
  const caches = new Map<string, CachedMetadata>();
  const resolutions = new Map<string, TFile | null>();
  const vault = {
    getMarkdownFiles: vi.fn(() =>
      [...files.values()].filter((entry) => entry.extension === "md"),
    ),
    // getFileByPath is the typed file-only API (Obsidian >= 1.5.7), not
    // getAbstractFileByPath: folders must never be accepted as link targets.
    getFileByPath: vi.fn((path: string) => files.get(path) ?? null),
    read: vi.fn(async (target: TFile) => contents.get(target.path) ?? ""),
    cachedRead: vi.fn(async (target: TFile) => contents.get(target.path) ?? ""),
    modify: vi.fn<Vault["modify"]>(),
  } satisfies Pick<
    Vault,
    "getMarkdownFiles" | "getFileByPath" | "read" | "cachedRead" | "modify"
  >;
  const metadataCache = {
    getFileCache: vi.fn((target: TFile) => caches.get(target.path) ?? null),
    getFirstLinkpathDest: vi.fn((linkpath: string, _sourcePath: string) =>
      resolutions.has(linkpath)
        ? (resolutions.get(linkpath) ?? null)
        : (files.get(`${linkpath}.md`) ?? null),
    ),
  } satisfies Pick<MetadataCache, "getFileCache" | "getFirstLinkpathDest">;
  const commands: Command[] = [];
  const cleanups: (() => unknown)[] = [];
  const event = {} as unknown as EventRef;
  const workspace = {
    on: vi.fn<Workspace["on"]>().mockReturnValue(event),
    getActiveViewOfType: vi.fn(() => view.asView()),
  };
  const app = { vault, metadataCache, workspace };
  const plugin = {
    app: app as unknown as App,
    register: vi.fn((cleanup: () => unknown) => {
      cleanups.push(cleanup);
    }),
    addCommand: vi.fn((command: Command) => {
      commands.push(command);
      return command;
    }),
    registerEvent: vi.fn((_event: EventRef) => {}),
  } satisfies Pick<Plugin, "app" | "register" | "addCommand" | "registerEvent">;
  return {
    editor,
    file,
    view,
    files,
    contents,
    caches,
    resolutions,
    vault,
    metadataCache,
    commands,
    plugin,
    asPlugin: () => plugin as unknown as Plugin,
    unload: () => {
      for (const cleanup of cleanups) cleanup();
    },
    addNote: (path: string, aliases: string[] = []) => {
      const note = editorialFile(path);
      files.set(path, note);
      caches.set(path, { frontmatter: { aliases } });
      contents.set(path, "PRIVATE_VAULT_CONTENT_NEVER_SEND");
      return note;
    },
  };
}
