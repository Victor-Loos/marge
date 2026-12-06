import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OpenAIAbortError,
  OpenAIEditorialClient,
  OpenAITimeoutError,
  type EditorialRequest,
} from "../src/openai-client/OpenAIEditorialClient";
import {
  buildMarkdownProtectionInstructions,
  findProtectedMarkdownRanges,
} from "../src/markdown";
import { buildStyleInstructions } from "../src/style-profile";
import { THINKING_FORMATS, THINKING_MODES, type OpenAIConfiguration } from "../src/types";

const configuration: OpenAIConfiguration = {
  baseUrl: "http://127.0.0.1:8080",
  model: "local-model",
  additionalHeaders: {},
  timeoutMs: 1_000,
  maxContextTokens: 10_000,
};

const request: EditorialRequest = {
  noteId: "notes/example.md",
  sourceFingerprint: "fingerprint-1",
  scope: {
    kind: "selection",
    range: { startOffset: 4, endOffset: 18 },
  },
  operation: "rephrase",
  interventionLevel: "rephrasing",
  originalText: "Un texte faux.",
  protectedMarkdownRanges: [],
  styleProfile: {
    primaryLanguage: "fr",
    tone: "direct",
    concision: "compact",
  },
  userInstruction: "Rendre la phrase plus précise.",
};

const validChange = {
  kind: "replace",
  sourceRange: { startOffset: 9, endOffset: 13 },
  originalText: "faux",
  proposedText: "juste",
};

const validEditorialResponse = {
  operation: "rephrase",
  interventionLevel: "rephrasing",
  proposedText: "Un texte juste.",
  changes: [validChange],
  warnings: [],
};

function chatCompletion(
  editorialResponse: unknown,
  finishReason: string | null = "stop",
): Response {
  return Response.json({
    choices: [
      {
        finish_reason: finishReason,
        message: { content: JSON.stringify(editorialResponse) },
      },
    ],
  });
}

function abortableFetch(
  _input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted === true) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    signal?.addEventListener(
      "abort",
      () => reject(new DOMException("Aborted", "AbortError")),
      { once: true },
    );
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("thinking controls", () => {
  for (const thinkingFormat of THINKING_FORMATS) {
    for (const thinking of THINKING_MODES) {
      it.each([false, true])(`${thinkingFormat}/${thinking}, stream=%s reaches generation and explanation`, async (stream) => {
        const bodies: Record<string, unknown>[] = [];
        const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          return chatCompletion(bodies.length === 1
            ? validEditorialResponse
            : { explanation: "Correction de l’adjectif." });
        });
        const client = new OpenAIEditorialClient({
          ...configuration, thinking, thinkingFormat, stream,
        }, fetchMock);
        const proposal = await client.createProposal(request);
        await expect(client.explainProposal(proposal)).resolves.toBe("Correction de l’adjectif.");
        expect(bodies).toHaveLength(2);
        expect(bodies[0]?.stream).toBe(stream);
        expect(bodies[1]?.stream).toBe(false);
        for (const body of bodies) {
          if (thinking === "default") {
            expect(body).not.toHaveProperty("chat_template_kwargs");
            expect(body).not.toHaveProperty("reasoning_effort");
          } else if (thinkingFormat === "chat-template") {
            expect(body.chat_template_kwargs).toEqual({ enable_thinking: thinking === "enabled" });
            expect(body).not.toHaveProperty("reasoning_effort");
          } else {
            expect(body.reasoning_effort).toBe(thinking === "disabled" ? "none" : "medium");
            expect(body).not.toHaveProperty("chat_template_kwargs");
          }
        }
      });
    }
  }

  it("leaves older direct clients compatible and uses chat templates when no format was selected", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return chatCompletion(validEditorialResponse);
    });
    await new OpenAIEditorialClient(configuration, fetchMock).createProposal(request);
    await new OpenAIEditorialClient({ ...configuration, thinking: "disabled" }, fetchMock).createProposal(request);
    expect(bodies[0]).not.toHaveProperty("chat_template_kwargs");
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
    expect(bodies[1]?.chat_template_kwargs).toEqual({ enable_thinking: false });
  });

  it("keeps the connection test read-only, without sending a thinking parameter", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("GET");
      expect(init?.body).toBeUndefined();
      return Response.json({ data: [] });
    });
    await new OpenAIEditorialClient({ ...configuration, thinking: "disabled" }, fetchMock).testConnection();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([400, 422])("explains a rejected thinking control (%s) without silently retrying", async (status) => {
    const fetchMock = vi.fn(async () => new Response(null, { status }));
    const client = new OpenAIEditorialClient({ ...configuration, thinking: "disabled" }, fetchMock);
    await expect(client.createProposal(request)).rejects.toMatchObject({
      status, message: expect.stringContaining("Par défaut du modèle"),
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not blame thinking for an unrelated error in default mode", async () => {
    const client = new OpenAIEditorialClient(configuration, async () => new Response(null, { status: 400 }));
    await expect(client.createProposal(request)).rejects.toMatchObject({
      message: expect.not.stringContaining("raisonnement"),
    });
  });

  it.each([
    { thinking: "invalid" },
    { thinkingFormat: "invalid" },
  ])("refuses invalid runtime thinking configuration before any network call: %j", (invalid) => {
    const fetchMock = vi.fn();
    expect(() => new OpenAIEditorialClient({ ...configuration, ...invalid } as OpenAIConfiguration, fetchMock)).toThrow("thinking mode");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("OpenAIEditorialClient", () => {
  it("normalizes a base URL without /v1 and supports optional authorization", async () => {
    const fetchMock = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        expect(String(input)).toBe("http://127.0.0.1:8080/v1/models");
        expect(init?.method).toBe("GET");
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBeNull();
        expect(headers.get("X-Local-Endpoint")).toBe("llama.cpp");
        return Response.json({ object: "list", data: [] });
      },
    );
    const client = new OpenAIEditorialClient(
      {
        ...configuration,
        additionalHeaders: { "X-Local-Endpoint": "llama.cpp" },
      },
      fetchMock,
    );

    await expect(client.testConnection()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("calls chat completions without duplicating /v1 and builds a validated proposal", async () => {
    const fetchMock = vi.fn(
      async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        expect(String(input)).toBe(
          "https://compatible.example/openai/v1/chat/completions",
        );
        expect(init?.method).toBe("POST");
        const headers = new Headers(init?.headers);
        expect(headers.get("Authorization")).toBe("Bearer secret-key");
        expect(headers.get("Content-Type")).toBe("application/json");

        const body = JSON.parse(String(init?.body));
        expect(body.model).toBe("local-model");
        expect(body.stream).toBe(false);
        expect(body.response_format.type).toBe("json_schema");
        const userMessage = JSON.parse(body.messages[1].content);
        expect(userMessage).toMatchObject({
          operation: "rephrase",
          interventionLevel: "rephrasing",
          userInstruction: "Rendre la phrase plus précise.",
          markdownProtectionInstructions:
            "Aucune zone Markdown protégée n'a été détectée.",
          originalText: "Un texte faux.",
        });
        expect(userMessage.styleInstructions).toBe(
          buildStyleInstructions(request.styleProfile ?? {}),
        );
        return chatCompletion(validEditorialResponse);
      },
    );
    const client = new OpenAIEditorialClient(
      {
        ...configuration,
        baseUrl: "https://compatible.example/openai/v1/",
        apiKey: "secret-key",
      },
      fetchMock,
    );

    const proposal = await client.createProposal(request);

    expect(proposal).toMatchObject({
      noteId: request.noteId,
      sourceFingerprint: request.sourceFingerprint,
      scope: request.scope,
      operation: "rephrase",
      interventionLevel: "rephrasing",
      originalText: "Un texte faux.",
      proposedText: "Un texte juste.",
      warnings: [],
    });
    expect(proposal.id).toMatch(/^proposal:/);
    expect(proposal.changes).toEqual([
      {
        id: `${proposal.id}:change:1`,
        kind: "replace",
        sourceRange: { startOffset: 9, endOffset: 13 },
        originalText: "faux",
        proposedText: "juste",
      },
    ]);
  });

  it("maps only protected ranges from originalText into the prompt", async () => {
    const originalText = "Avant 😀 [[Cible|alias]] après.";
    const protectedMarkdownRanges = findProtectedMarkdownRanges(originalText);
    const markdownProtectionInstructions = buildMarkdownProtectionInstructions(
      protectedMarkdownRanges,
    );
    const fetchMock = vi.fn(
      async (
        _input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> => {
        const body = JSON.parse(String(init?.body));
        const userMessage = JSON.parse(body.messages[1].content);

        expect(userMessage.markdownProtectionInstructions).toBe(
          markdownProtectionInstructions,
        );
        expect(userMessage.markdownProtectionInstructions).toContain(
          `lien interne Obsidian [${originalText.indexOf("[[")}, ${originalText.indexOf("]]") + 2})`,
        );
        expect(userMessage.markdownProtectionInstructions).not.toContain(
          "[[Cible|alias]]",
        );
        expect(Object.keys(userMessage).sort()).toEqual([
          "interventionLevel",
          "markdownProtectionInstructions",
          "operation",
          "originalText",
          "originalTextLengthUTF16",
          "styleInstructions",
          "task",
          "userInstruction",
        ]);
        return chatCompletion({
          operation: "rephrase",
          interventionLevel: "rephrasing",
          proposedText: originalText,
          changes: [],
          warnings: [],
        });
      },
    );
    const client = new OpenAIEditorialClient(configuration, fetchMock);

    await expect(
      client.createProposal({
        ...request,
        scope: { kind: "note" },
        originalText,
        protectedMarkdownRanges,
      }),
    ).resolves.toMatchObject({
      originalText,
      proposedText: originalText,
      changes: [],
    });
  });

  it("rejects a non-JSON editorial response explicitly", async () => {
    const fetchMock = vi.fn(async (): Promise<Response> =>
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { content: "Voici la proposition demandée." },
          },
        ],
      }),
    );
    const client = new OpenAIEditorialClient(configuration, fetchMock);

    await expect(client.createProposal(request)).rejects.toMatchObject({
      name: "OpenAIResponseError",
      code: "invalid-response",
      message: expect.stringContaining("not valid JSON"),
    });
  });

  it.each([
    {
      name: "source text mismatch",
      response: {
        ...validEditorialResponse,
        changes: [
          {
            ...validChange,
            originalText: "autre",
          },
        ],
      },
      message: "does not match",
    },
    {
      name: "out-of-bounds offset",
      response: {
        ...validEditorialResponse,
        changes: [
          {
            ...validChange,
            sourceRange: { startOffset: 9, endOffset: 99 },
          },
        ],
      },
      message: "invalid UTF-16 offsets",
    },
    {
      name: "patch that cannot produce proposedText",
      response: {
        ...validEditorialResponse,
        proposedText: "Un résultat sans rapport.",
      },
      message: "do not produce",
    },
    {
      name: "changed intervention level",
      response: {
        ...validEditorialResponse,
        interventionLevel: "enrichment",
      },
      message: "changed the requested intervention level",
    },
  ])("rejects $name", async ({ response, message }) => {
    const client = new OpenAIEditorialClient(
      configuration,
      vi.fn(async (): Promise<Response> => chatCompletion(response)),
    );

    await expect(client.createProposal(request)).rejects.toEqual(
      expect.objectContaining({
        code: "invalid-response",
        message: expect.stringContaining(message),
      }),
    );
  });

  it("rejects incomplete completions instead of accepting a partial patch", async () => {
    const client = new OpenAIEditorialClient(
      configuration,
      vi.fn(async (): Promise<Response> =>
        chatCompletion(validEditorialResponse, "length"),
      ),
    );

    await expect(client.createProposal(request)).rejects.toMatchObject({
      code: "invalid-response",
      message: expect.stringContaining("incomplete"),
    });
  });

  it("reports HTTP failures without attempting to consume them as proposals", async () => {
    const client = new OpenAIEditorialClient(
      configuration,
      vi.fn(
        async (): Promise<Response> =>
          new Response("upstream details", {
            status: 503,
            statusText: "Service Unavailable",
          }),
      ),
    );
    await expect(client.createProposal(request)).rejects.toEqual(
      expect.objectContaining({
        code: "http",
        status: 503,
        message: "The OpenAI endpoint returned HTTP 503 Service Unavailable.",
      }),
    );
  });

  it.each([
    { index: 1, role: "assistant" },
    { index: 0, role: "user" },
    { index: null, role: "assistant" },
    { index: 0, role: null },
  ])(
    "rejects invalid explicit completion metadata %j",
    async ({ index, role }) => {
      const client = new OpenAIEditorialClient(configuration, async () =>
        Response.json({
          choices: [
            {
              index,
              finish_reason: "stop",
              message: {
                role,
                content: JSON.stringify(validEditorialResponse),
              },
            },
          ],
        }),
      );
      await expect(client.createProposal(request)).rejects.toMatchObject({
        code: "invalid-response",
      });
    },
  );

  it("enforces the deadline even when a transport ignores cancellation", async () => {
    vi.useFakeTimers();
    const client = new OpenAIEditorialClient(
      { ...configuration, timeoutMs: 25 },
      () => new Promise<Response>(() => {}),
    );
    const result = expect(client.testConnection()).rejects.toBeInstanceOf(
      OpenAITimeoutError,
    );
    await vi.advanceTimersByTimeAsync(25);
    await result;
  });

  it("cancels promptly and discards a late response from a non-cooperative transport", async () => {
    let respond!: (response: Response) => void;
    const client = new OpenAIEditorialClient(
      configuration,
      () =>
        new Promise<Response>((resolve) => {
          respond = resolve;
        }),
    );
    const controller = new AbortController();
    const result = expect(
      client.testConnection(controller.signal),
    ).rejects.toBeInstanceOf(OpenAIAbortError);
    controller.abort();
    await result;
    const cancel = vi.fn();
    respond(new Response(new ReadableStream({ cancel })));
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("distinguishes caller cancellation from a timeout", async () => {
    const abortingClient = new OpenAIEditorialClient(
      configuration,
      abortableFetch,
    );
    const controller = new AbortController();
    const cancellation = expect(
      abortingClient.testConnection(controller.signal),
    ).rejects.toBeInstanceOf(OpenAIAbortError);

    controller.abort();
    await cancellation;

    vi.useFakeTimers();
    const timingOutClient = new OpenAIEditorialClient(
      { ...configuration, timeoutMs: 25 },
      abortableFetch,
    );
    const timeout = expect(
      timingOutClient.testConnection(),
    ).rejects.toBeInstanceOf(OpenAITimeoutError);

    await vi.advanceTimersByTimeAsync(25);
    await timeout;
  });
});
