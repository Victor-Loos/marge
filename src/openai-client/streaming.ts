// Bounds are independent: at most 1 Mi UTF-16 code units per SSE event
// (including comments/fields), and 2 MiB of accumulated UTF-8 content.
const MAX_EVENT_UNITS = 1_048_576;
const MAX_CONTENT_BYTES = 2_097_152;
const MAX_TRANSPORT_BYTES = 16_777_216;
const MAX_EVENTS = 100_000;
const DECODE_SLICE_BYTES = 16_384;

/**
 * Read OpenAI chat-completion SSE, without parsing/validating editorial JSON.
 * Progress is accumulated raw text for preview only; it can precede a failure.
 * Only indexed choice 0 is consumed; other indexed choices are ignored.
 * Success requires nonempty content, finish_reason="stop", AND a delimited
 * [DONE] event. Even a clean EOF after stop without [DONE] is truncation.
 * [DONE] ends the protocol; unread trailing bytes are cancelled, not consumed.
 * All failures throw Error (cancellation uses an Error named AbortError).
 */
export async function readChatCompletionStream(
  response: Response,
  signal?: AbortSignal,
  onProgress?: (content: string) => void,
) {
  if (response.body === null) {
    throw new Error("The chat completion stream has no response body.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const encoder = new TextEncoder();
  let content = "";
  let contentBytes = 0;
  let transportBytes = 0;
  let stopped = false;
  let done = false;
  let line = "";
  let eventUnits = 0;
  let eventCount = 0;
  let dataLines: string[] = [];
  let eventType = "";
  let skipLF = false;
  let cancelled = false;

  // Do not await cancellation: a mock/custom source's cancel() may never settle.
  // Racing abort separately also handles fetch implementations ignoring signal.
  const cancel = () => {
    if (!cancelled) {
      cancelled = true;
      void reader.cancel().catch(() => undefined);
    }
  };
  const abortError = new Error("The chat completion stream was cancelled.");
  abortError.name = "AbortError";
  let rejectAbort: (reason: Error) => void = () => undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  // A callback may abort outside an active read race.
  void aborted.catch(() => undefined);
  const onAbort = () => {
    rejectAbort(abortError);
    cancel();
  };
  const checkAbort = () => {
    if (signal?.aborted) {
      throw abortError;
    }
  };

  const dispatch = () => {
    if (++eventCount > MAX_EVENTS)
      throw new Error(
        "The chat completion stream exceeds the 100000-event limit.",
      );
    if (dataLines.length === 0) {
      if (eventType === "error") {
        throw new Error("The chat completion stream reported an error event.");
      }
      return;
    }
    const data = dataLines.join("\n");
    if (eventType === "error") {
      throw new Error("The chat completion stream reported an error event.");
    }
    if (data === "[DONE]") {
      if (!stopped || content.trim() === "") {
        throw new Error(
          "The chat completion stream is incomplete before [DONE].",
        );
      }
      done = true;
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data) as unknown;
    } catch {
      throw new Error("The chat completion stream event is not valid JSON.");
    }
    const event = requireRecord(parsed, "The chat completion stream event");
    if (event.error !== undefined && event.error !== null) {
      // Do not include provider data (potentially private content) in errors.
      throw new Error("The chat completion stream reported an API error.");
    }
    if (!Array.isArray(event.choices)) {
      throw new Error("The chat completion stream event is missing choices.");
    }
    let sawZero = false;
    for (const value of event.choices) {
      const choice = requireRecord(value, "The streamed choice");
      if (
        typeof choice.index !== "number" ||
        !Number.isSafeInteger(choice.index) ||
        choice.index < 0
      ) {
        throw new Error("The streamed choice has an invalid index.");
      }
      if (choice.index !== 0) {
        continue;
      }
      if (sawZero) {
        throw new Error("The stream event contains duplicate choice index 0.");
      }
      sawZero = true;
      if (stopped) {
        throw new Error(
          "The stream contains choice 0 data after finish_reason stop.",
        );
      }
      const delta = requireRecord(choice.delta, "The streamed choice delta");
      const hasToolCalls = Array.isArray(delta.tool_calls)
        ? delta.tool_calls.length > 0
        : delta.tool_calls != null;
      if (hasToolCalls || delta.function_call != null) {
        throw new Error(
          "Tool/function calls are unsupported in the chat completion stream.",
        );
      }
      if (delta.refusal != null && delta.refusal !== "") {
        throw new Error("The chat completion stream contains a refusal.");
      }
      if (delta.role !== undefined && delta.role !== "assistant") {
        throw new Error("The streamed choice has an invalid role.");
      }
      if (Array.isArray(delta.content)) {
        throw new Error(
          "Content parts are unsupported in the chat completion stream.",
        );
      }
      if (delta.content != null && typeof delta.content !== "string") {
        throw new Error("The streamed choice content must be text.");
      }
      if (choice.finish_reason != null && choice.finish_reason !== "stop") {
        throw new Error(
          "The chat completion stream is incomplete: finish_reason is not stop.",
        );
      }
      if (typeof delta.content === "string" && delta.content !== "") {
        contentBytes += encoder.encode(delta.content).byteLength;
        if (contentBytes > MAX_CONTENT_BYTES) {
          throw new Error(
            "The chat completion stream content exceeds the 2 MiB limit.",
          );
        }
        content += delta.content;
        onProgress?.(content);
        checkAbort();
      }
      if (choice.finish_reason === "stop") {
        stopped = true;
      }
    }
  };

  const appendLine = (part: string) => {
    eventUnits += part.length;
    if (eventUnits > MAX_EVENT_UNITS) {
      throw new Error(
        "The chat completion SSE event exceeds the 1 Mi code-unit limit.",
      );
    }
    line += part;
  };
  const endLine = () => {
    if (line === "") {
      dispatch();
      dataLines = [];
      eventType = "";
      eventUnits = 0;
    } else {
      eventUnits += 1;
      if (eventUnits > MAX_EVENT_UNITS) {
        throw new Error(
          "The chat completion SSE event exceeds the 1 Mi code-unit limit.",
        );
      }
      if (!line.startsWith(":")) {
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        let value = colon === -1 ? "" : line.slice(colon + 1);
        if (value.startsWith(" ")) {
          value = value.slice(1);
        }
        if (field === "data") {
          dataLines.push(value);
        } else if (field === "event") {
          eventType = value;
        }
      }
    }
    line = "";
  };
  const consume = (text: string) => {
    let start = 0;
    for (let index = 0; index < text.length && !done; index += 1) {
      const character = text[index];
      if (skipLF) {
        skipLF = false;
        if (character === "\n") {
          start = index + 1;
          continue;
        }
      }
      if (character === "\r" || character === "\n") {
        appendLine(text.slice(start, index));
        endLine();
        skipLF = character === "\r";
        start = index + 1;
      }
    }
    if (!done) {
      appendLine(text.slice(start));
    }
  };

  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    checkAbort();
    while (!done) {
      const result = await Promise.race([reader.read(), aborted]);
      checkAbort();
      if (result.done) {
        consume(decoder.decode());
        // SSE events must end in a blank line; never dispatch an EOF fragment.
        if (!done) {
          throw new Error(
            "The chat completion stream was truncated: missing [DONE].",
          );
        }
        break;
      }
      for (let offset = 0; offset < result.value.byteLength && !done;) {
        checkAbort();
        if (transportBytes >= MAX_TRANSPORT_BYTES) {
          throw new Error(
            "The chat completion stream transport exceeds the 16 MiB limit.",
          );
        }
        let end = Math.min(
          result.value.byteLength,
          offset + DECODE_SLICE_BYTES,
          offset + MAX_TRANSPORT_BYTES - transportBytes,
        );
        // Decode at most one physical SSE line at a time. Bytes after a complete
        // [DONE] may be garbage (even invalid UTF-8) and must remain unread.
        for (let index = offset; index < end; index += 1) {
          if (result.value[index] === 10 || result.value[index] === 13) {
            end = index + 1;
            break;
          }
        }
        transportBytes += end - offset;
        consume(
          decoder.decode(result.value.subarray(offset, end), { stream: true }),
        );
        offset = end;
      }
    }
    checkAbort();
    return {
      choices: [{ finish_reason: "stop" as const, message: { content } }],
    };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    cancel();
    reader.releaseLock();
  }
}

function requireRecord(value: unknown, label: string) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}
