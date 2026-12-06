import { requestUrl } from "obsidian";
import type { FetchImplementation } from "./OpenAIEditorialClient";

/** Obsidian's native mobile HTTP API bypasses CORS but buffers the response.
 * Cancellation stops local processing; the API cannot abort the native request.
 */
export const mobileFetch: FetchImplementation = async (input, init = {}) => {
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
  )
    throw new TypeError(
      "The mobile transport requires an HTTP(S) URL without embedded credentials.",
    );
  if (init.body != null && typeof init.body !== "string")
    throw new TypeError(
      "The mobile transport accepts only textual request bodies.",
    );
  const signal = init.signal;
  const aborted = () =>
    new DOMException("The HTTP request was cancelled.", "AbortError");
  if (signal?.aborted) throw aborted();
  const headers = new Headers(init.headers);
  let body = init.body as string | undefined;
  // Native requestUrl has no streaming reader. Ask the model for a complete JSON
  // response without changing the user's desktop streaming preference.
  if (body && headers.get("content-type")?.includes("application/json")) {
    const payload: unknown = JSON.parse(body);
    if (
      typeof payload === "object" &&
      payload !== null &&
      !Array.isArray(payload) &&
      "stream" in payload
    )
      body = JSON.stringify({ ...payload, stream: false });
  }
  headers.set("accept", "application/json");
  const outgoingHeaders: Record<string, string> = {};
  headers.forEach((value, key) => {
    outgoingHeaders[key] = value;
  });
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal?.removeEventListener("abort", abort);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const abort = () => fail(aborted());
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    // Deferring invocation also handles a synchronous native API error and an
    // abort between adding the listener and starting the request.
    void Promise.resolve()
      .then(() => {
        if (settled) throw aborted();
        return requestUrl({
          url: url.href,
          method: init.method ?? "GET",
          headers: outgoingHeaders,
          ...(body != null ? { body } : {}),
          throw: false,
        });
      })
      .then((response) => {
        if (settled) return;
        if (response.arrayBuffer.byteLength > 2_097_152)
          throw new TypeError("The mobile HTTP response exceeds 2 MiB.");
        const result = new Response(
          [204, 205, 304].includes(response.status)
            ? null
            : response.arrayBuffer,
          { status: response.status, headers: response.headers },
        );
        settled = true;
        cleanup();
        resolve(result);
      })
      .catch(fail);
  });
};
