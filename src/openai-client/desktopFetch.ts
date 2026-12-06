import type { IncomingMessage } from "node:http";

/** Desktop-only Node transport: no browser CORS, cookie jar, proxy or redirects.
 * Native modules are loaded lazily so merely importing this module is mobile-safe.
 */
export async function desktopFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
) {
  const url =
    input instanceof URL
      ? input
      : typeof input === "string"
        ? new URL(input)
        : null;
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new TypeError(
      "The desktop transport requires an HTTP(S) URL without embedded credentials.",
    );
  }
  const requestBody = init.body;
  if (requestBody != null && typeof requestBody !== "string") {
    throw new TypeError(
      "The desktop transport accepts only textual request bodies.",
    );
  }
  const signal = init.signal;
  const aborted = () =>
    new DOMException("The HTTP request was cancelled.", "AbortError");
  if (signal?.aborted) throw aborted();
  const http: typeof import("node:http") = require("node:http");
  const https: typeof import("node:https") = require("node:https");
  const buffer: typeof import("node:buffer") = require("node:buffer");
  const send = url.protocol === "https:" ? https.request : http.request;
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  headers.set("accept-encoding", "identity");
  headers.delete("transfer-encoding");
  headers.delete("content-length");
  if (requestBody != null)
    headers.set(
      "content-length",
      String(buffer.Buffer.byteLength(requestBody, "utf8")),
    );
  const outgoingHeaders: Record<string, string> = {};
  headers.forEach((value, name) => {
    outgoingHeaders[name] = value;
  });

  return new Promise<Response>((resolve, reject) => {
    let incoming: IncomingMessage | undefined;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let receivedHeaders = false;
    let completed = false;
    const cleanup = () => signal?.removeEventListener("abort", abort);
    const fail = (error: Error) => {
      if (completed) return;
      completed = true;
      cleanup();
      incoming?.destroy();
      request.destroy();
      if (receivedHeaders) controller?.error(error);
      else reject(error);
    };
    const abort = () => fail(aborted());
    // Explicit certificate verification overrides even an insecure process env.
    const options = {
      method,
      headers: outgoingHeaders,
      agent: false as const,
      rejectUnauthorized: true,
    };
    const request = send(url, options);
    request.on("error", fail);
    request.on("upgrade", (_response, socket) => {
      socket.destroy();
      fail(new TypeError("HTTP protocol upgrades are unsupported."));
    });
    request.on("connect", (_response, socket) => {
      socket.destroy();
      fail(new TypeError("HTTP tunnels are unsupported."));
    });
    request.once("response", (response) => {
      incoming = response;
      if (completed) {
        response.destroy();
        return;
      }
      response.pause();
      const status = response.statusCode ?? 200;
      if (status < 200 || status > 599) {
        fail(new TypeError("Unsupported HTTP response status."));
        return;
      }
      response.on("error", fail);
      response.on("aborted", () =>
        fail(new TypeError("The HTTP response body was interrupted.")),
      );
      response.on("close", () => {
        if (!completed && !response.complete)
          fail(new TypeError("The HTTP response body was interrupted."));
      });
      response.on("end", () => {
        if (completed) return;
        completed = true;
        cleanup();
        controller?.close();
      });
      try {
        const responseHeaders = new Headers();
        for (let index = 0; index < response.rawHeaders.length; index += 2) {
          responseHeaders.append(
            response.rawHeaders[index]!,
            response.rawHeaders[index + 1]!,
          );
        }
        // Compressed bytes cannot be passed as decoded JSON/SSE. Identity is
        // explicitly requested; unexpected compression fails explicitly.
        const encoding = responseHeaders.get("content-encoding");
        if (encoding && encoding.toLowerCase() !== "identity")
          throw new TypeError(
            "Compressed HTTP responses are unsupported by the desktop transport.",
          );
        const noBody =
          method === "HEAD" ||
          status === 204 ||
          status === 205 ||
          status === 304;
        const body = noBody
          ? null
          : new ReadableStream<Uint8Array>({
              start(value) {
                controller = value;
              },
              pull() {
                response.resume();
              },
              cancel() {
                if (completed) return;
                completed = true;
                cleanup();
                response.destroy();
                request.destroy();
              },
            });
        response.on("data", (chunk: Buffer) => {
          if (completed || !controller) return;
          controller.enqueue(
            new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength),
          );
          if ((controller.desiredSize ?? 0) <= 0) response.pause();
        });
        const result = new Response(body, {
          status,
          statusText: response.statusMessage ?? "",
          headers: responseHeaders,
        });
        receivedHeaders = true;
        resolve(result);
        if (noBody) response.resume();
      } catch (error) {
        fail(
          error instanceof Error
            ? error
            : new TypeError("Invalid HTTP response."),
        );
      }
    });
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    // A UTF-8 string body lets Node coalesce and UTF-8-encode the Latin-1
    // HTTP header block. A Buffer keeps header and body encodings separate.
    request.end(
      requestBody != null ? buffer.Buffer.from(requestBody, "utf8") : undefined,
    );
  });
}
