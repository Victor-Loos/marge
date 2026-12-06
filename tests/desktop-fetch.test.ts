import { createServer, type IncomingMessage, type Server } from "node:http";
import {
  createServer as createHttpsServer,
  Server as HttpsServer,
} from "node:https";
import { getEventListeners } from "node:events";
import type { Socket } from "node:net";
import {
  setImmediate as nextTurn,
  setTimeout as delay,
} from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopFetch } from "../src/openai-client/desktopFetch";
import { createSelfSignedCertificate } from "./helpers/selfSignedCert";
import {
  OpenAIAbortError,
  OpenAIEditorialClient,
  OpenAITimeoutError,
  type EditorialRequest,
} from "../src/openai-client/OpenAIEditorialClient";

// Real loopback transports only: no Obsidian runtime, external API or real note.
const servers: Array<{ server: Server | HttpsServer; sockets: Set<Socket> }> =
  [];
const unhandled: unknown[] = [];
const recordUnhandled = (reason: unknown) => unhandled.push(reason);

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function bounded<T>(
  promise: Promise<T>,
  label = "local transport",
  ms = 2_000,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${label}`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function listen(server: Server | HttpsServer) {
  const sockets = new Set<Socket>();
  servers.push({ server, sockets });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await bounded(
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve();
      });
    }),
    "listen",
  );
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Missing ephemeral port");
  }
  return `http${server instanceof HttpsServer ? "s" : ""}://127.0.0.1:${address.port}`;
}

async function requestText(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
    else if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    else throw new Error("Unexpected Node request chunk");
  }
  return Buffer.concat(chunks).toString("utf8");
}

function bodyReader(response: Response) {
  if (!response.body) throw new Error("Expected a streaming response body");
  return response.body.getReader();
}

const configuration = {
  model: "synthetic-local-fixture",
  additionalHeaders: {},
  timeoutMs: 2_000,
  maxContextTokens: 20_000,
};
const editorialRequest = {
  noteId: "synthetic-fixture.md",
  sourceFingerprint: "synthetic-fingerprint",
  scope: { kind: "note" },
  operation: "rephrase",
  interventionLevel: "rephrasing",
  originalText: "Un texte faux.",
  protectedMarkdownRanges: [],
} satisfies EditorialRequest;

beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", recordUnhandled);
});

afterEach(async () => {
  try {
    await Promise.all(
      servers.splice(0).map(async ({ server, sockets }) => {
        const closed = new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
        for (const socket of sockets) socket.destroy();
        await bounded(closed, "server cleanup");
      }),
    );
    await nextTurn();
    expect(
      unhandled,
      "No unhandled rejection during transport cleanup",
    ).toEqual([]);
  } finally {
    process.removeListener("unhandledRejection", recordUnhandled);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  }
});

describe("desktopFetch: real HTTP and WHATWG responses", () => {
  it.each(["string", "URL"] as const)(
    "reads /models JSON without CORS via %s input",
    async (kind) => {
      const received = deferred<{
        method: string | undefined;
        url: string | undefined;
      }>();
      const baseUrl = await listen(
        createServer((req, res) => {
          received.resolve({ method: req.method, url: req.url });
          res.writeHead(200, "Local Models", {
            "Content-Type": "application/json",
            "X-Endpoint": "local",
          });
          res.end(JSON.stringify({ data: [{ id: "modèle-é 🌍" }] }));
        }),
      );
      const url = `${baseUrl}/v1/models?source=desktop`;
      const response = await bounded(
        desktopFetch(kind === "URL" ? new URL(url) : url),
      );
      expect(response).toBeInstanceOf(Response);
      expect(response.status).toBe(200);
      expect(response.statusText).toBe("Local Models");
      expect(response.ok).toBe(true);
      expect(response.headers).toBeInstanceOf(Headers);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(response.headers.get("x-endpoint")).toBe("local");
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(response.bodyUsed).toBe(false);
      await expect(response.json()).resolves.toEqual({
        data: [{ id: "modèle-é 🌍" }],
      });
      expect(response.bodyUsed).toBe(true);
      await expect(received.promise).resolves.toEqual({
        method: "GET",
        url: "/v1/models?source=desktop",
      });
    },
  );

  it("sends a UTF-8 string POST and preserves Headers (including valid Latin-1 Unicode)", async () => {
    const text = "été 🌍 中文\nDeuxième ligne";
    const received = deferred<{
      method: string | undefined;
      body: string;
      header: string | undefined;
      contentType: string | undefined;
    }>();
    const baseUrl = await listen(
      createServer((req, res) => {
        // Attach rejection handling immediately, even if a failing fetch closes the socket.
        void requestText(req)
          .then((body) => {
            received.resolve({
              method: req.method,
              body,
              header: req.headers["x-unicode"]?.toString(),
              contentType: req.headers["content-type"],
            });
            res.writeHead(200, {
              "Content-Type": "text/plain; charset=utf-8",
              "X-Unicode": "été",
            });
            res.end(body);
          })
          .catch(() => res.destroy());
      }),
    );
    const headers = new Headers({
      "Content-Type": "text/plain; charset=utf-8",
      "X-Unicode": "été",
    });
    const response = await bounded(
      desktopFetch(new URL(`${baseUrl}/echo`), {
        method: "POST",
        headers,
        body: text,
      }),
    );
    expect(response.headers.get("x-unicode")).toBe("été");
    await expect(response.text()).resolves.toBe(text);
    await expect(received.promise).resolves.toEqual({
      method: "POST",
      body: text,
      header: "été",
      contentType: "text/plain; charset=utf-8",
    });
    expect(headers.get("X-Unicode")).toBe("été");
  });

  it("does not delegate to the browser/global fetch", async () => {
    const browserFetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("Browser CORS transport must not run"));
    const baseUrl = await listen(createServer((_req, res) => res.end("local")));
    await expect((await desktopFetch(baseUrl)).text()).resolves.toBe("local");
    expect(browserFetch).not.toHaveBeenCalled();
  });

  it.each([204, 304])("returns a null body for HTTP %i", async (status) => {
    const baseUrl = await listen(
      createServer((_req, res) => {
        res.writeHead(status, { "X-Empty": "yes" });
        res.end();
      }),
    );
    const response = await bounded(desktopFetch(baseUrl));
    expect(response.status).toBe(status);
    expect(response.ok).toBe(status === 204);
    expect(response.headers.get("x-empty")).toBe("yes");
    expect(response.body).toBeNull();
    await expect(response.text()).resolves.toBe("");
  });

  it.each([400, 401, 429, 500, 503])(
    "returns HTTP %i as a Response, not a transport rejection",
    async (status) => {
      const baseUrl = await listen(
        createServer((_req, res) => {
          res.writeHead(status, {
            "Content-Type": "application/json",
            "Retry-After": "5",
          });
          res.end('{"error":"synthetic failure"}');
        }),
      );
      const response = await bounded(desktopFetch(baseUrl));
      expect(response.status).toBe(status);
      expect(response.ok).toBe(false);
      expect(response.headers.get("retry-after")).toBe("5");
      await expect(response.json()).resolves.toEqual({
        error: "synthetic failure",
      });
    },
  );
});

describe("desktopFetch: streaming and backpressure", () => {
  it("exposes SSE before EOF and preserves UTF-8 split across several network writes", async () => {
    const first = Buffer.from("data: été 🌍\n\n", "utf8");
    const split = first.indexOf(Buffer.from("🌍")) + 2;
    const releaseSecond = deferred<void>();
    const releaseEnd = deferred<void>();
    const baseUrl = await listen(
      createServer((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(first.subarray(0, split));
        void (async () => {
          await releaseSecond.promise;
          if (res.destroyed) return;
          res.write(first.subarray(split));
          await releaseEnd.promise;
          if (!res.destroyed) res.end("data: [DONE]\n\n");
        })().catch(() => res.destroy());
      }),
    );
    const response = await bounded(desktopFetch(baseUrl), "headers before EOF");
    const reader = bodyReader(response);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let content = "";
    try {
      while (!content.startsWith("data: été ")) {
        const chunk = await bounded(
          reader.read(),
          "first SSE bytes before EOF",
        );
        expect(chunk.done).toBe(false);
        content += decoder.decode(chunk.value, { stream: true });
      }
      expect(content).toBe("data: été ");
      releaseSecond.resolve();
      while (content !== first.toString("utf8")) {
        const chunk = await bounded(
          reader.read(),
          "second SSE chunk before EOF",
        );
        expect(chunk.done).toBe(false);
        content += decoder.decode(chunk.value, { stream: true });
      }
      releaseEnd.resolve();
      for (;;) {
        const chunk = await bounded(reader.read(), "SSE EOF");
        if (chunk.done) break;
        content += decoder.decode(chunk.value, { stream: true });
      }
      content += decoder.decode();
      expect(content).toBe("data: été 🌍\n\ndata: [DONE]\n\n");
    } finally {
      releaseSecond.resolve();
      releaseEnd.resolve();
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  });

  it("bounds unread buffering and resumes the Node producer when the reader drains", async () => {
    // Far larger than loopback socket buffers: a transport that eagerly queues the
    // entire body lets this producer finish without any WHATWG reader consumption.
    const size = 64 * 1024 * 1024;
    const block = Buffer.alloc(64 * 1024, 0x61);
    let sent = 0;
    let blocked = 0;
    const baseUrl = await listen(
      createServer((_req, res) => {
        res.writeHead(200, { "Content-Length": size });
        const pump = () => {
          while (!res.destroyed && sent < size) {
            sent += block.length;
            if (!res.write(block)) {
              blocked += 1;
              res.once("drain", pump);
              return;
            }
          }
          if (!res.destroyed) res.end();
        };
        pump();
      }),
    );
    const response = await bounded(desktopFetch(baseUrl));
    await delay(150);
    expect(blocked).toBeGreaterThan(0);
    expect(
      sent,
      "Producer must stall while the WHATWG body is unread",
    ).toBeLessThan(size);
    const reader = bodyReader(response);
    let bytes = 0;
    try {
      await bounded(
        (async () => {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            expect(chunk.value[0]).toBe(0x61);
            expect(chunk.value[chunk.value.length - 1]).toBe(0x61);
          }
        })(),
        "draining backpressured body",
        8_000,
      );
      expect(bytes).toBe(size);
      expect(sent).toBe(size);
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }, 12_000);
});

const redirectCases = [301, 302, 303, 307, 308].flatMap((status) => [
  ...([undefined, "follow", "manual", "error"] as const).map((redirect) => ({
    status,
    method: "POST",
    redirect,
    sameOrigin: false,
  })),
  { status, method: "GET", redirect: undefined, sameOrigin: false },
  { status, method: "POST", redirect: undefined, sameOrigin: true },
]);

describe("desktopFetch: redirects never forward secrets or POST bodies", () => {
  it.each(redirectCases)(
    "HTTP $status / $method / redirect=$redirect / sameOrigin=$sameOrigin",
    async ({ status, method, redirect, sameOrigin }) => {
      const targetCalls: Array<{
        method: string | undefined;
        headers: IncomingMessage["headers"];
        url: string | undefined;
      }> = [];
      const destination = await listen(
        createServer((req, res) => {
          targetCalls.push({
            method: req.method,
            headers: req.headers,
            url: req.url,
          });
          res.end("MUST NOT BE REACHED");
        }),
      );
      let originCalls = 0;
      const origin = await listen(
        createServer((req, res) => {
          if (req.url === "/collect") {
            targetCalls.push({
              method: req.method,
              headers: req.headers,
              url: req.url,
            });
            res.end("MUST NOT BE REACHED");
            return;
          }
          originCalls += 1;
          req.resume();
          res.writeHead(status, {
            Location: sameOrigin ? "/collect" : `${destination}/collect`,
          });
          res.end("redirect body");
        }),
      );
      const init: RequestInit = {
        method,
        headers: new Headers({
          Authorization: "Bearer SYNTHETIC_SECRET",
          "X-API-Key": "SYNTHETIC_HEADER",
          Cookie: "synthetic=cookie",
        }),
        ...(method === "POST" ? { body: "SYNTHETIC_PRIVATE_BODY" } : {}),
        ...(redirect === undefined ? {} : { redirect }),
      };
      // redirect:error may either reject or expose the original redirect; neither
      // outcome may create a second request. The other modes must expose it.
      const result = await bounded(
        desktopFetch(`${origin}/redirect`, init).catch(
          (error: unknown) => error,
        ),
      );
      if (redirect === "error" && !(result instanceof Response)) {
        expect(result).toBeInstanceOf(Error);
      } else {
        expect(result).toBeInstanceOf(Response);
        if (!(result instanceof Response))
          throw new Error("Expected redirect Response");
        expect(result.status).toBe(status);
        expect(result.ok).toBe(false);
        expect(result.headers.get("location")).toBe(
          sameOrigin ? "/collect" : `${destination}/collect`,
        );
        await expect(result.text()).resolves.toBe("redirect body");
      }
      await nextTurn();
      expect(originCalls).toBe(1);
      expect(
        targetCalls,
        "No destination request at all, even after POST-to-GET redirects",
      ).toEqual([]);
    },
  );
});

describe("desktopFetch: cancellation and error cleanup", () => {
  it("rejects an already aborted signal without opening a connection", async () => {
    let connections = 0;
    let requests = 0;
    const server = createServer((_req, res) => {
      requests += 1;
      res.end("unexpected");
    });
    server.on("connection", () => {
      connections += 1;
    });
    const baseUrl = await listen(server);
    const controller = new AbortController();
    controller.abort();
    await expect(
      bounded(desktopFetch(baseUrl, { signal: controller.signal })),
    ).rejects.toMatchObject({ name: "AbortError" });
    await nextTurn();
    expect(connections).toBe(0);
    expect(requests).toBe(0);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("aborts while waiting for HTTP headers and closes the actual socket", async () => {
    const arrived = deferred<void>();
    const closed = deferred<void>();
    const baseUrl = await listen(
      createServer((req, _res) => {
        req.socket.once("close", () => closed.resolve());
        arrived.resolve();
      }),
    );
    const controller = new AbortController();
    const rejection = expect(
      bounded(desktopFetch(baseUrl, { signal: controller.signal })),
    ).rejects.toMatchObject({ name: "AbortError" });
    await bounded(arrived.promise, "request arrival");
    controller.abort();
    await rejection;
    await bounded(closed.promise, "socket close after HTTP abort");
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("aborts an in-flight body read and closes the socket after headers", async () => {
    const closed = deferred<void>();
    const baseUrl = await listen(
      createServer((req, res) => {
        req.socket.once("close", () => closed.resolve());
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.write("first");
      }),
    );
    const controller = new AbortController();
    const response = await bounded(
      desktopFetch(baseUrl, { signal: controller.signal }),
    );
    const reader = bodyReader(response);
    try {
      expect((await bounded(reader.read())).done).toBe(false);
      const rejectedRead = expect(bounded(reader.read())).rejects.toMatchObject(
        { name: "AbortError" },
      );
      controller.abort();
      await rejectedRead;
      await bounded(closed.promise, "socket close after body abort");
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    } finally {
      controller.abort();
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  });

  it.each(["body.cancel", "reader.cancel"] as const)(
    "%s closes a still-streaming socket and removes abort listeners",
    async (mode) => {
      const closed = deferred<void>();
      const baseUrl = await listen(
        createServer((req, res) => {
          req.socket.once("close", () => closed.resolve());
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write("data: waiting\n\n");
        }),
      );
      const controller = new AbortController();
      const response = await bounded(
        desktopFetch(baseUrl, { signal: controller.signal }),
      );
      if (!response.body) throw new Error("Missing body");
      if (mode === "body.cancel") {
        await bounded(response.body.cancel(), "unlocked body cancellation");
      } else {
        const reader = response.body.getReader();
        try {
          await bounded(reader.read());
          const pending = reader.read();
          await bounded(reader.cancel(), "locked reader cancellation");
          await expect(pending).resolves.toMatchObject({ done: true });
        } finally {
          reader.releaseLock();
        }
      }
      await bounded(closed.promise, "socket close after cancel");
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      controller.abort(); // Late abort must not cause a second error/unhandled rejection.
    },
  );

  it.each([200, 204, 304, 503])(
    "removes signal listeners after completed HTTP %i and tolerates late abort",
    async (status) => {
      const baseUrl = await listen(
        createServer((_req, res) => {
          res.writeHead(status);
          res.end(status === 204 || status === 304 ? undefined : "finished");
        }),
      );
      const controller = new AbortController();
      const response = await bounded(
        desktopFetch(baseUrl, { signal: controller.signal }),
      );
      await bounded(response.text());
      await nextTurn();
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      controller.abort();
      await nextTurn();
      expect(response.bodyUsed).toBe(status !== 204 && status !== 304);
    },
  );

  it("rejects connection refusal and removes signal listeners without an unhandled socket error", async () => {
    const server = createServer();
    const baseUrl = await listen(server);
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    // Already closed; remove it from teardown rather than closing twice.
    servers.splice(
      servers.findIndex((entry) => entry.server === server),
      1,
    );
    const controller = new AbortController();
    await expect(
      bounded(desktopFetch(baseUrl, { signal: controller.signal })),
    ).rejects.toBeInstanceOf(Error);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    controller.abort();
  });

  it("rejects a truncated HTTP body rather than returning silently shortened data", async () => {
    const destroyBody = deferred<void>();
    const baseUrl = await listen(
      createServer((_req, res) => {
        res.writeHead(200, { "Content-Length": "1000" });
        res.write("partial");
        void destroyBody.promise
          .then(() => res.destroy())
          .catch(() => res.destroy());
      }),
    );
    const controller = new AbortController();
    const response = await bounded(
      desktopFetch(baseUrl, { signal: controller.signal }),
    );
    const rejectedBody = expect(
      bounded(response.text()),
    ).rejects.toBeInstanceOf(Error);
    destroyBody.resolve();
    await rejectedBody;
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
    controller.abort();
  });
});

describe("OpenAIEditorialClient integration with desktopFetch as second argument", () => {
  it("checks the real /v1/models endpoint without browser CORS", async () => {
    const seen = deferred<IncomingMessage["headers"]>();
    const baseUrl = await listen(
      createServer((req, res) => {
        expect(req.method).toBe("GET");
        expect(req.url).toBe("/v1/models");
        seen.resolve(req.headers);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"data":[]}');
      }),
    );
    const client = new OpenAIEditorialClient(
      {
        ...configuration,
        baseUrl,
        apiKey: "SYNTHETIC_KEY",
        additionalHeaders: { "X-Desktop": "été" },
      },
      desktopFetch,
    );
    await expect(bounded(client.testConnection())).resolves.toBeUndefined();
    await expect(seen.promise).resolves.toMatchObject({
      authorization: "Bearer SYNTHETIC_KEY",
      "x-desktop": "été",
    });
  });

  it("streams a synthetic proposal through several SSE chunks with progress before EOF", async () => {
    const content = JSON.stringify({
      operation: "rephrase",
      interventionLevel: "rephrasing",
      proposedText: "Un texte juste.",
      changes: [
        {
          kind: "replace",
          sourceRange: { startOffset: 9, endOffset: 13 },
          originalText: "faux",
          proposedText: "juste",
        },
      ],
      warnings: [],
    });
    const split = Math.floor(content.length / 2);
    const firstContent = content.slice(0, split);
    const progressStarted = deferred<void>();
    const finish = deferred<void>();
    const payload = deferred<string>();
    const event = (part: string, finishReason: string | null = null) =>
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: part }, finish_reason: finishReason }] })}\n\n`;
    const baseUrl = await listen(
      createServer((req, res) => {
        void requestText(req)
          .then(async (body) => {
            expect(req.method).toBe("POST");
            expect(req.url).toBe("/v1/chat/completions");
            expect(req.headers.accept).toContain("text/event-stream");
            payload.resolve(body);
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write(event(firstContent));
            await finish.promise;
            if (!res.destroyed)
              res.end(event(content.slice(split), "stop") + "data: [DONE]\n\n");
          })
          .catch(() => res.destroy());
      }),
    );
    const client = new OpenAIEditorialClient(
      { ...configuration, baseUrl, stream: true },
      desktopFetch,
    );
    const progress = vi.fn((text: string) => {
      if (text === firstContent) progressStarted.resolve();
    });
    // Observe rejection immediately, even if the progress assertion fails.
    const proposal = bounded(
      client.createProposal(editorialRequest, undefined, progress),
    );
    const validated = expect(proposal).resolves.toMatchObject({
      originalText: editorialRequest.originalText,
      proposedText: "Un texte juste.",
      operation: "rephrase",
    });
    try {
      await bounded(progressStarted.promise, "editorial progress before EOF");
      expect(progress).toHaveBeenCalledWith(firstContent);
      const sent: unknown = JSON.parse(await bounded(payload.promise));
      expect(sent).toMatchObject({ model: configuration.model, stream: true });
    } finally {
      finish.resolve();
      await validated;
    }
    expect(progress).toHaveBeenLastCalledWith(content);
  });

  it.each(["headers", "body"] as const)(
    "client timeout closes the socket during %s",
    async (phase) => {
      const closed = deferred<void>();
      const arrived = deferred<void>();
      const baseUrl = await listen(
        createServer((req, res) => {
          req.socket.once("close", () => closed.resolve());
          arrived.resolve();
          if (phase === "body") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.write('{"data":[');
          }
        }),
      );
      const client = new OpenAIEditorialClient(
        { ...configuration, baseUrl, timeoutMs: 150 },
        desktopFetch,
      );
      const rejection = expect(
        bounded(client.testConnection()),
      ).rejects.toBeInstanceOf(OpenAITimeoutError);
      await bounded(arrived.promise);
      await rejection;
      await bounded(closed.promise, "socket close after client timeout");
    },
  );

  it("client cancellation is classified as aborted, not timeout/network", async () => {
    const arrived = deferred<void>();
    const closed = deferred<void>();
    const baseUrl = await listen(
      createServer((req, res) => {
        req.socket.once("close", () => closed.resolve());
        res.writeHead(200, { "Content-Type": "application/json" });
        res.write('{"data":[');
        arrived.resolve();
      }),
    );
    const controller = new AbortController();
    const client = new OpenAIEditorialClient(
      { ...configuration, baseUrl },
      desktopFetch,
    );
    const rejection = expect(
      bounded(client.testConnection(controller.signal)),
    ).rejects.toBeInstanceOf(OpenAIAbortError);
    await bounded(arrived.promise);
    controller.abort();
    await rejection;
    await bounded(closed.promise, "client abort socket close");
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("classifies HTTP failure and cancels its unfinished error body", async () => {
    const closed = deferred<void>();
    const baseUrl = await listen(
      createServer((req, res) => {
        req.socket.once("close", () => closed.resolve());
        res.writeHead(503, { "Content-Type": "application/json" });
        res.write('{"error":"synthetic upstream failure"');
      }),
    );
    const client = new OpenAIEditorialClient(
      { ...configuration, baseUrl },
      desktopFetch,
    );
    await expect(bounded(client.testConnection())).rejects.toMatchObject({
      code: "http",
      status: 503,
    });
    await bounded(closed.promise, "HTTP error body cancellation");
  });
});

// Self-signed localhost material, generated on every run: no key is stored in
// the repository, and verification is exercised against a real untrusted chain.
const { key: tlsKey, cert: tlsCert } = createSelfSignedCertificate();

describe("desktopFetch: TLS verification", () => {
  it.each(["default", "insecure-process-environment"] as const)(
    "rejects an untrusted local certificate even with %s, without sending HTTP secrets",
    async (mode) => {
      vi.stubEnv(
        "NODE_TLS_REJECT_UNAUTHORIZED",
        mode === "default" ? "1" : "0",
      );
      let requests = 0;
      const peerRejected = deferred<void>();
      const server = createHttpsServer(
        { key: tlsKey, cert: tlsCert },
        (_req, res) => {
          requests += 1;
          res.end("TLS verification was bypassed");
        },
      );
      // Peer rejection is expected, not an unhandled server error.
      server.on("tlsClientError", () => peerRejected.resolve());
      const baseUrl = await listen(server);
      const controller = new AbortController();
      await expect(
        bounded(
          desktopFetch(baseUrl, {
            signal: controller.signal,
            headers: new Headers({
              Authorization: "Bearer SYNTHETIC_TLS_SECRET",
            }),
          }),
        ),
      ).rejects.toThrow(/certificate|self.signed/i);
      await bounded(peerRejected.promise, "TLS peer rejection");
      expect(requests).toBe(0);
      expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
      controller.abort();
    },
  );
});
