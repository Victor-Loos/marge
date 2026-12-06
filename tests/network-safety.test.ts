import { createServer, type Server } from "node:http";
import { describe, expect, it } from "vitest";
import {
  OpenAIAbortError,
  OpenAIEditorialClient,
  OpenAITimeoutError,
  type EditorialRequest,
} from "../src/openai-client/OpenAIEditorialClient";

const configuration = {
  baseUrl: "http://localhost:8000",
  model: "mock",
  additionalHeaders: {},
  timeoutMs: 1_000,
  maxContextTokens: 10_000,
};
const request = {
  noteId: "Note.md",
  sourceFingerprint: "test",
  scope: { kind: "note" },
  operation: "rephrase",
  interventionLevel: "rephrasing",
  originalText: "PRIVATE_TEST_NOTE",
  protectedMarkdownRanges: [],
} satisfies EditorialRequest;

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("No test port");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

describe("network privacy and cancellation", () => {
  it("does not forward a POST or custom API key across a real 307 redirect", async () => {
    let destinationCalls = 0;
    const destination = createServer((_req, res) => {
      destinationCalls += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
    });
    const target = await listen(destination);
    const redirecting = createServer((_req, res) => {
      res.writeHead(307, { Location: `${target}/collect` });
      res.end();
    });
    const baseUrl = await listen(redirecting);
    try {
      const client = new OpenAIEditorialClient({
        ...configuration,
        baseUrl,
        additionalHeaders: { "X-API-Key": "PRIVATE_TEST_KEY" },
      });
      await expect(client.createProposal(request)).rejects.toMatchObject({
        code: "network",
      });
      expect(destinationCalls).toBe(0);
    } finally {
      await Promise.all([close(redirecting), close(destination)]);
    }
  });

  it.each(["abort", "timeout"] as const)(
    "cancels generation while reading its body: %s",
    async (mode) => {
      const server = createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write('{"choices":[');
        // Deliberately never complete the body; abort must interrupt its reading.
      });
      const baseUrl = await listen(server);
      const controller = new AbortController();
      const client = new OpenAIEditorialClient({
        ...configuration,
        baseUrl,
        timeoutMs: mode === "timeout" ? 100 : 1_000,
      });
      try {
        const result = client.createProposal(request, controller.signal);
        const rejection = expect(result).rejects.toBeInstanceOf(
          mode === "abort" ? OpenAIAbortError : OpenAITimeoutError,
        );
        if (mode === "abort") {
          setTimeout(() => controller.abort(), 50);
        }
        await rejection;
      } finally {
        controller.abort();
        await close(server);
      }
    },
  );
});
