import { beforeEach, describe, expect, it, vi } from "vitest";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { mobileFetch } from "../src/openai-client/mobileFetch";
import {
  OpenAIEditorialClient,
  OpenAITimeoutError,
} from "../src/openai-client/OpenAIEditorialClient";
import { createDefaultSettings } from "../src/settings/settings";
import { fingerprintText } from "../src/apply";

const native = vi.hoisted(() => vi.fn());
vi.mock("obsidian", () => ({ requestUrl: native }));
function response(text: string, status = 200) {
  return {
    status,
    headers: { "content-type": "application/json" },
    arrayBuffer: new TextEncoder().encode(text).buffer as ArrayBuffer,
  };
}
beforeEach(() => {
  native.mockReset();
});

describe("native mobile HTTP transport", () => {
  it("uses the CORS-free native API and disables streaming only in the outgoing request", async () => {
    native.mockResolvedValue(response('{"ok":true}'));
    const body = JSON.stringify({
      stream: true,
      model: "local",
      chat_template_kwargs: { enable_thinking: false },
    });
    const result = await mobileFetch(
      "http://192.168.1.42:8080/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer test-only",
          "X-Local": "value",
        },
        body,
      },
    );
    expect(await result.json()).toEqual({ ok: true });
    expect(JSON.parse(body).stream).toBe(true);
    const request = native.mock.calls[0]![0];
    expect(request.throw).toBe(false);
    expect(JSON.parse(request.body)).toEqual({
      stream: false,
      model: "local",
      chat_template_kwargs: { enable_thinking: false },
    });
    expect(request.headers).toMatchObject({
      authorization: "Bearer test-only",
      "x-local": "value",
      accept: "application/json",
    });
  });
  it("tests /models and generates a valid full proposal with the actual client", async () => {
    const original = "Un texte faux.";
    const proposed = "Un texte juste.";
    native
      .mockResolvedValueOnce(response('{"data":[{"id":"mobile-model"}]}'))
      .mockResolvedValueOnce(
        response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    operation: "correct",
                    interventionLevel: "correction",
                    proposedText: proposed,
                    changes: [
                      {
                        kind: "replace",
                        sourceRange: {
                          startOffset: 0,
                          endOffset: original.length,
                        },
                        originalText: original,
                        proposedText: proposed,
                      },
                    ],
                    warnings: [],
                  }),
                },
              },
            ],
          }),
        ),
      );
    const configuration = {
      ...createDefaultSettings().openAI,
      baseUrl: "http://192.168.1.42:8080/v1",
      model: "mobile-model",
    };
    const client = new OpenAIEditorialClient(configuration, mobileFetch);
    await client.testConnection();
    const proposal = await client.createProposal({
      noteId: "Note.md",
      sourceFingerprint: fingerprintText(original),
      scope: { kind: "note" },
      operation: "correct",
      interventionLevel: "correction",
      originalText: original,
      protectedMarkdownRanges: [],
    });
    expect(proposal.proposedText).toBe(proposed);
    expect(native.mock.calls[0]![0]).toMatchObject({
      url: "http://192.168.1.42:8080/v1/models",
      method: "GET",
    });
    expect(JSON.parse(native.mock.calls[1]![0].body).stream).toBe(false);
    expect(configuration.stream).toBe(true);
  });
  it("works on mobile WebViews without AbortSignal.throwIfAborted", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      AbortSignal.prototype,
      "throwIfAborted",
    )!;
    Object.defineProperty(AbortSignal.prototype, "throwIfAborted", {
      ...descriptor,
      value: undefined,
    });
    try {
      native.mockResolvedValue(response('{"data":[]}'));
      const client = new OpenAIEditorialClient(
        {
          ...createDefaultSettings().openAI,
          baseUrl: "https://example.test/v1",
          model: "mobile",
        },
        mobileFetch,
      );
      await client.testConnection();
    } finally {
      Object.defineProperty(
        AbortSignal.prototype,
        "throwIfAborted",
        descriptor,
      );
    }
  });
  it("preserves HTTP failures for the client", async () => {
    native.mockResolvedValue(response("{}", 401));
    expect((await mobileFetch("https://example.test/v1/models")).status).toBe(
      401,
    );
  });
  it("cancels immediately, discards late results and removes the abort listener", async () => {
    let finish!: (value: ReturnType<typeof response>) => void;
    native.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const signal = new AbortController();
    const remove = vi.spyOn(signal.signal, "removeEventListener");
    const pending = mobileFetch("https://example.test/v1/models", {
      signal: signal.signal,
    });
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    await Promise.resolve();
    signal.abort();
    await rejected;
    finish(response("{}"));
    await Promise.resolve();
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });
  it("handles a late native rejection after cancellation", async () => {
    let fail!: (error: Error) => void;
    native.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const abort = new AbortController();
    const result = mobileFetch("https://example.test/v1/models", {
      signal: abort.signal,
    });
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await Promise.resolve();
    abort.abort();
    await rejected;
    fail(new Error("Late native error"));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  it("times out locally even when the native API cannot cancel", async () => {
    native.mockReturnValue(new Promise(() => {}));
    const client = new OpenAIEditorialClient(
      {
        ...createDefaultSettings().openAI,
        baseUrl: "https://example.test/v1",
        model: "mobile",
        timeoutMs: 10,
      },
      mobileFetch,
    );
    await expect(client.testConnection()).rejects.toBeInstanceOf(
      OpenAITimeoutError,
    );
  });
  it("does not invoke the native API when already aborted", async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(
      mobileFetch("https://example.test/v1/models", { signal: abort.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(native).not.toHaveBeenCalled();
  });
  it.each(["file:///private", "https://user:password@example.test/v1/models"])(
    "rejects unsupported URL %s",
    async (url) => {
      await expect(mobileFetch(url)).rejects.toBeInstanceOf(TypeError);
      expect(native).not.toHaveBeenCalled();
    },
  );
  it("rejects an oversized buffered response", async () => {
    native.mockResolvedValue({
      ...response(""),
      arrayBuffer: new ArrayBuffer(2_097_153),
    });
    await expect(mobileFetch("https://example.test/v1/models")).rejects.toThrow(
      "2 MiB",
    );
  });
  it("loads the real plugin bundle on mobile without Node, Electron, Buffer or global fetch", async () => {
    const bundle = await build({
      entryPoints: ["src/main.ts"],
      write: false,
      bundle: true,
      format: "cjs",
      platform: "browser",
      target: "es2018",
      external: ["obsidian", "node:*", "@codemirror/*"],
    });
    const tabs: Array<{ fetchImplementation: typeof mobileFetch }> = [];
    class Plugin {
      app = { workspace: { on: () => ({}) } };
      async loadData() {
        return null;
      }
      register() {}
      registerEvent() {}
      registerEditorExtension() {}
      addCommand() {}
      addSettingTab(tab: { fetchImplementation: typeof mobileFetch }) {
        tabs.push(tab);
      }
    }
    class Modal {}
    class PluginSettingTab {}
    const sdk = {
      Plugin,
      Modal,
      PluginSettingTab,
      Setting: class {},
      Platform: { isDesktopApp: false, isMobileApp: true },
      requestUrl: native,
      Notice: class {},
      MarkdownView: class {},
      setIcon: () => {},
    };
    const exports = {
      exports: {} as {
        default: new () => Plugin & { onload(): Promise<void> };
      },
    };
    const require = vi.fn((name: string) => {
      if (name === "@codemirror/view")
        return { ViewPlugin: { define: () => ({}) } };
      if (name !== "obsidian")
        throw new Error(`Mobile attempted to load ${name}`);
      return sdk;
    });
    runInNewContext(bundle.outputFiles[0]!.text, {
      module: exports,
      exports: exports.exports,
      require,
      URL,
      Headers,
      Response,
      DOMException,
      AbortController,
      TextEncoder,
      TextDecoder,
      setTimeout,
      clearTimeout,
    });
    const plugin = new exports.exports.default();
    await plugin.onload();
    native.mockResolvedValue(response('{"data":[]}'));
    expect(
      await (
        await tabs[0]!.fetchImplementation("https://example.test/v1/models")
      ).json(),
    ).toEqual({ data: [] });
    expect(
      require.mock.calls.every(
        ([name]) => name === "obsidian" || name === "@codemirror/view",
      ),
    ).toBe(true);
    expect(native).toHaveBeenCalledTimes(1);
  });
});
