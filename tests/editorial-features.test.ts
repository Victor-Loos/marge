import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OpenAIAbortError,
  OpenAIEditorialClient,
  OpenAITimeoutError,
  type EditorialRequest,
} from "../src/openai-client/OpenAIEditorialClient";
import { findProtectedMarkdownRanges } from "../src/markdown";
import { createStructuredProposal } from "../src/suggestions";
import {
  fingerprintText,
  proposalToPatch,
  applyValidatablePatch,
} from "../src/apply";
import { generationPreview } from "../src/ui/generationPreview";

const configuration = {
  baseUrl: "http://localhost:8000",
  model: "mock",
  additionalHeaders: {},
  timeoutMs: 1_000,
  maxContextTokens: 20_000,
};
function requestFor(
  originalText: string,
  options: Partial<EditorialRequest> = {},
) {
  return {
    noteId: "Note.md",
    sourceFingerprint: fingerprintText(originalText),
    scope: { kind: "note" },
    operation: "rephrase",
    interventionLevel: "rephrasing",
    originalText,
    protectedMarkdownRanges: findProtectedMarkdownRanges(originalText),
    ...options,
  } satisfies EditorialRequest;
}
function editorialResponse(request: EditorialRequest, proposedText: string) {
  return {
    operation: request.operation,
    interventionLevel: request.interventionLevel,
    proposedText,
    changes:
      request.originalText === proposedText
        ? []
        : [
            {
              kind: "replace",
              sourceRange: {
                startOffset: 0,
                endOffset: request.originalText.length,
              },
              originalText: request.originalText,
              proposedText,
            },
          ],
    warnings: [],
  };
}
function completion(value: unknown) {
  return Response.json({
    choices: [
      { finish_reason: "stop", message: { content: JSON.stringify(value) } },
    ],
  });
}
function record(value: unknown) {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("Expected an object.");
  return value as Record<string, unknown>;
}
function userMessage(value: unknown) {
  const messages = record(value).messages;
  if (!Array.isArray(messages)) throw new Error("Expected messages.");
  const content = record(messages[1]).content;
  if (typeof content !== "string")
    throw new Error("Expected textual user content.");
  return record(JSON.parse(content) as unknown);
}
function event(content: string, finishReason: string | null = null) {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: finishReason }] })}\n\n`;
}
function streamed(content: string) {
  return new Response(
    event(content.slice(0, 12)) +
      event(content.slice(12), "stop") +
      "data: [DONE]\n\n",
    {
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    },
  );
}
afterEach(() => vi.useRealTimers());

describe("additional editorial commands", () => {
  it.each(["restructure", "apply-style"] as const)(
    "supports the %s operation and style profile",
    async (operation) => {
      const request = requestFor("Titre\n\nTexte.", {
        operation,
        interventionLevel: "restructuring",
        styleProfile: { headingStructure: "Titres ATX niveau 2" },
      });
      const client = new OpenAIEditorialClient(
        configuration,
        async (_input, init) => {
          const body = JSON.parse(String(init?.body));
          const user = JSON.parse(body.messages[1].content);
          expect(user.operation).toBe(operation);
          expect(user.styleInstructions).toContain("Titres ATX niveau 2");
          return completion(editorialResponse(request, "## Titre\n\nTexte."));
        },
      );
      const proposal = await client.createProposal(request);
      expect(proposal.operation).toBe(operation);
      expect(proposal.interventionLevel).toBe("restructuring");
      expect(
        applyValidatablePatch(
          request.originalText,
          proposalToPatch(
            proposal,
            proposal.changes.map(({ id }) => id),
          ),
        ),
      ).toBe("## Titre\n\nTexte.");
    },
  );

  it("sends only relevant candidate names and validates added internal links", async () => {
    const request = requestFor("Le graphe et [[Existant]].", {
      operation: "suggest-links",
      interventionLevel: "rephrasing",
      internalLinkCandidates: [{ path: "cours/Graphe", aliases: ["graphe"] }],
    });
    const client = new OpenAIEditorialClient(
      configuration,
      async (_input, init) => {
        const user = JSON.parse(
          JSON.parse(String(init?.body)).messages[1].content,
        );
        expect(user.internalLinkCandidates).toEqual(
          request.internalLinkCandidates,
        );
        expect(user.noteId).toBeUndefined();
        expect(user.sourceFingerprint).toBeUndefined();
        return completion(
          editorialResponse(
            request,
            "Le [[cours/Graphe|graphe]] et [[Existant]].",
          ),
        );
      },
    );
    const proposal = await client.createProposal(request);
    expect(
      applyValidatablePatch(
        request.originalText,
        proposalToPatch(
          proposal,
          proposal.changes.map(({ id }) => id),
        ),
      ),
    ).toBe("Le [[cours/Graphe|graphe]] et [[Existant]].");
  });

  it.each(["[[Inventé|graphe]]", "Un autre texte.", "![[cours/Graphe]]"])(
    "rejects invalid link proposals: %s",
    async (proposed) => {
      const request = requestFor("graphe", {
        operation: "suggest-links",
        interventionLevel: "rephrasing",
        allowProtectedMarkdownChanges: true,
        internalLinkCandidates: [{ path: "cours/Graphe" }],
      });
      const client = new OpenAIEditorialClient(configuration, async () =>
        completion(editorialResponse(request, proposed)),
      );
      await expect(client.createProposal(request)).rejects.toMatchObject({
        code: "invalid-response",
      });
    },
  );

  it("uses full-note context locally for clipped Markdown without sending it", async () => {
    const full = "PRIVATE_PREFIX\n```js\nx = 1;\n```\ngraphe\nPRIVATE_SUFFIX";
    const start = full.indexOf("x = 1;");
    const end = full.indexOf("\nPRIVATE_SUFFIX");
    const original = full.slice(start, end);
    const request = requestFor(original, {
      operation: "suggest-links",
      interventionLevel: "rephrasing",
      sourceFingerprint: fingerprintText(full),
      scope: {
        kind: "selection",
        range: { startOffset: start, endOffset: end },
      },
      protectedMarkdownRanges: [
        { kind: "fenced-code", startOffset: 0, endOffset: 11 },
      ],
      internalLinkCandidates: [{ path: "cours/Graphe" }],
      markdownContext: { before: full.slice(0, start), after: full.slice(end) },
    });
    const client = new OpenAIEditorialClient(
      configuration,
      async (_input, init) => {
        expect(String(init?.body)).not.toContain("PRIVATE_PREFIX");
        expect(String(init?.body)).not.toContain("PRIVATE_SUFFIX");
        expect(String(init?.body)).not.toContain("markdownContext");
        return completion(
          editorialResponse(
            request,
            original.replace("graphe", "[[cours/Graphe|graphe]]"),
          ),
        );
      },
    );
    const proposal = await client.createProposal(request);
    expect(
      applyValidatablePatch(
        full,
        proposalToPatch(
          proposal,
          proposal.changes.map(({ id }) => id),
        ),
      ),
    ).toBe(full.replace("\ngraphe\n", "\n[[cours/Graphe|graphe]]\n"));
  });

  it("makes no request if the relevant catalog is empty", async () => {
    const fetch = vi.fn(async () => completion({}));
    const client = new OpenAIEditorialClient(configuration, fetch);
    await expect(
      client.createProposal(
        requestFor("graphe", {
          operation: "suggest-links",
          internalLinkCandidates: [],
        }),
      ),
    ).rejects.toMatchObject({ code: "configuration" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("streamed proposal integration", () => {
  const request = requestFor("Un texte faux.");
  const responseText = JSON.stringify(
    editorialResponse(request, "Un texte juste."),
  );
  it("requests SSE and validates the completed result after progress callbacks", async () => {
    const progress = vi.fn();
    const client = new OpenAIEditorialClient(
      { ...configuration, stream: true },
      async (_input, init) => {
        expect(JSON.parse(String(init?.body)).stream).toBe(true);
        expect(new Headers(init?.headers).get("Accept")).toContain(
          "text/event-stream",
        );
        return streamed(responseText);
      },
    );
    const proposal = await client.createProposal(request, undefined, progress);
    expect(progress).toHaveBeenCalled();
    expect(progress.mock.lastCall?.[0]).toBe(responseText);
    expect(proposal.proposedText).toBe("Un texte juste.");
  });
  it("waits for the protocol terminator before returning any proposal", async () => {
    let sink: ReadableStreamDefaultController<Uint8Array> | undefined;
    const encoder = new TextEncoder();
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          sink = controller;
        },
      }),
      {
        headers: { "Content-Type": "text/event-stream" },
      },
    );
    const client = new OpenAIEditorialClient(
      { ...configuration, stream: true },
      async () => response,
    );
    let settled = false;
    const promise = client.createProposal(request).then((proposal) => {
      settled = true;
      return proposal;
    });
    sink?.enqueue(encoder.encode(event(responseText, "stop")));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    sink?.enqueue(encoder.encode("data: [DONE]\n\n"));
    expect((await promise).proposedText).toBe("Un texte juste.");
  });
  it("accepts a complete JSON fallback from an endpoint ignoring stream=true", async () => {
    const client = new OpenAIEditorialClient(
      { ...configuration, stream: true },
      async () => completion(editorialResponse(request, "Un texte juste.")),
    );
    await expect(client.createProposal(request)).resolves.toMatchObject({
      proposedText: "Un texte juste.",
    });
  });
  it("rejects a truncated stream and an unsafe but complete streamed proposal", async () => {
    const truncated = new OpenAIEditorialClient(
      { ...configuration, stream: true },
      async () =>
        new Response(event(responseText, "stop"), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    );
    await expect(truncated.createProposal(request)).rejects.toMatchObject({
      code: "invalid-response",
    });
    const code = requestFor("`x = 1`");
    const unsafe = new OpenAIEditorialClient(
      { ...configuration, stream: true },
      async () => streamed(JSON.stringify(editorialResponse(code, "`x = 2`"))),
    );
    await expect(unsafe.createProposal(code)).rejects.toMatchObject({
      code: "invalid-response",
    });
  });
  it.each(["abort", "timeout"] as const)(
    "interrupts a stalled SSE body on %s",
    async (mode) => {
      vi.useFakeTimers();
      const cancel = vi.fn();
      const stalled = new Response(new ReadableStream({ cancel }), {
        headers: { "Content-Type": "text/event-stream" },
      });
      const client = new OpenAIEditorialClient(
        { ...configuration, stream: true, timeoutMs: 50 },
        async () => stalled,
      );
      const controller = new AbortController();
      const assertion = expect(
        client.createProposal(request, controller.signal),
      ).rejects.toBeInstanceOf(
        mode === "abort" ? OpenAIAbortError : OpenAITimeoutError,
      );
      await Promise.resolve();
      await Promise.resolve();
      if (mode === "abort") controller.abort();
      else await vi.advanceTimersByTimeAsync(50);
      await assertion;
      expect(cancel).toHaveBeenCalled();
    },
  );
});

describe("JSON transport compatibility and bounds", () => {
  it("supplies precise UTF-16 length for safe full-replacement fallback", async () => {
    const request = requestFor("Un 🌍 faux.");
    let user: Record<string, unknown> | undefined;
    const client = new OpenAIEditorialClient(
      configuration,
      async (_input, init) => {
        user = userMessage(record(JSON.parse(String(init?.body)) as unknown));
        return completion(editorialResponse(request, "Un 🌍 juste."));
      },
    );
    await client.createProposal(request);
    expect(user?.originalTextLengthUTF16).toBe(request.originalText.length);
    expect(user?.originalTextLengthUTF16).not.toBe(
      Array.from(request.originalText).length,
    );
  });
  const request = requestFor("Un texte faux.");
  it("accepts empty optional tool/refusal metadata but rejects actual tool calls", async () => {
    const response = (tool_calls: unknown) =>
      Response.json({
        error: null,
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify(
                editorialResponse(request, "Un texte juste."),
              ),
              tool_calls,
              refusal: "",
            },
          },
        ],
      });
    await expect(
      new OpenAIEditorialClient(configuration, async () =>
        response([]),
      ).createProposal(request),
    ).resolves.toBeDefined();
    await expect(
      new OpenAIEditorialClient(configuration, async () =>
        response([{ function: { name: "write" } }]),
      ).createProposal(request),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });
  it("rejects an explicit provider error even with otherwise complete content", async () => {
    const response = completion(editorialResponse(request, "Un texte juste."));
    const value = (await response.json()) as unknown;
    const body = { ...record(value), error: { message: "PRIVATE" } };
    const client = new OpenAIEditorialClient(configuration, async () =>
      Response.json(body),
    );
    await expect(client.createProposal(request)).rejects.toMatchObject({
      code: "invalid-response",
    });
  });
  it("rejects oversized or malformed UTF-8 JSON responses", async () => {
    for (const body of ["x".repeat(2_097_153), new Uint8Array([0xff])]) {
      const client = new OpenAIEditorialClient(
        configuration,
        async () => new Response(body),
      );
      await expect(client.createProposal(request)).rejects.toMatchObject({
        code: "invalid-response",
      });
    }
  });
  it("cancels a mock JSON reader that does not listen to the fetch signal", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }));
    const client = new OpenAIEditorialClient(
      configuration,
      async () => response,
    );
    const controller = new AbortController();
    const assertion = expect(
      client.createProposal(request, controller.signal),
    ).rejects.toBeInstanceOf(OpenAIAbortError);
    await vi.advanceTimersByTimeAsync(0);
    expect(response.body?.locked).toBe(true);
    controller.abort();
    await assertion;
    expect(cancel).toHaveBeenCalled();
    expect(response.body?.locked).toBe(false);
  });
  it("cancels an unread error response body", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), {
      status: 503,
    });
    const client = new OpenAIEditorialClient(
      configuration,
      async () => response,
    );
    await expect(client.createProposal(request)).rejects.toMatchObject({
      code: "http",
      status: 503,
    });
    expect(cancel).toHaveBeenCalled();
  });
});

describe("on-demand explanations", () => {
  const proposal = createStructuredProposal({
    id: "PRIVATE_ID",
    noteId: "PRIVATE_PATH.md",
    sourceFingerprint: "PRIVATE_FINGERPRINT",
    scope: { kind: "note" },
    operation: "rephrase",
    interventionLevel: "rephrasing",
    originalText: "Un texte faux.",
    proposedText: "Un texte juste.",
  });
  it("sends only changed blocks and returns a brief explanation without altering the proposal", async () => {
    const snapshot = JSON.stringify(proposal);
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        expect(body.stream).toBe(false);
        expect(body.response_format.json_schema.name).toBe(
          "editorial_explanation",
        );
        expect(String(init?.body)).not.toContain("PRIVATE_");
        expect(JSON.parse(body.messages[1].content).changes).toEqual([
          { originalText: "faux", proposedText: "juste" },
        ]);
        return completion({
          explanation: "Le mot est remplacé pour clarifier le sens.",
        });
      },
    );
    const client = new OpenAIEditorialClient(
      { ...configuration, stream: true },
      fetch,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(await client.explainProposal(proposal)).toBe(
      "Le mot est remplacé pour clarifier le sens.",
    );
    expect(JSON.stringify(proposal)).toBe(snapshot);
  });
  it.each(["", "x".repeat(601), 42, null])(
    "rejects an invalid explanation (%j)",
    async (explanation) => {
      const client = new OpenAIEditorialClient(configuration, async () =>
        completion({ explanation }),
      );
      await expect(client.explainProposal(proposal)).rejects.toMatchObject({
        code: "invalid-response",
      });
    },
  );
  it("checks the explanation context budget before sending it", async () => {
    const fetch = vi.fn(async () => completion({ explanation: "Bref." }));
    const client = new OpenAIEditorialClient(
      { ...configuration, maxContextTokens: 100 },
      fetch,
    );
    await expect(client.explainProposal(proposal)).rejects.toMatchObject({
      code: "configuration",
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("safe generation preview", () => {
  it("decodes a partial top-level proposedText without mistaking nested changes", () => {
    const content =
      '{"changes":[{"proposedText":"wrong"}],"proposedText":"Texte\\navec \\u00e9 et \\"';
    expect(generationPreview(content)).toBe('Texte\navec é et "');
  });
  it("does not render incomplete escapes or interpret HTML", () => {
    expect(generationPreview('{"proposedText":"x\\u0')).toBe("x");
    expect(
      generationPreview('{"proposedText":"<img src=x onerror=alert(1)>'),
    ).toBe("<img src=x onerror=alert(1)>");
    expect(generationPreview('{"other":"proposedText"}')).toBe("");
  });
  it("bounds the displayed text without truncating the actual proposal", () => {
    const content = JSON.stringify({ proposedText: "x".repeat(5_000) });
    expect(generationPreview(content).length).toBeLessThan(4_100);
    expect(content).toContain("x".repeat(5_000));
  });
});
