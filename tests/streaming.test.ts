import { describe, expect, it, vi } from "vitest";
import { readChatCompletionStream } from "../src/openai-client/streaming";

const encoder = new TextEncoder();

function event(value: unknown, newline = "\n") {
  return `data: ${JSON.stringify(value)}${newline}${newline}`;
}

function choice(content: unknown, finish: unknown = null, index = 0) {
  return { choices: [{ index, delta: { content }, finish_reason: finish }] };
}

function streamResponse(chunks: Uint8Array[], close = true) {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      if (close) {
        controller.close();
      }
    },
    cancel,
  });
  return { response: new Response(body), body, cancel };
}

function textResponse(text: string, close = true) {
  return streamResponse([encoder.encode(text)], close);
}

const done = "data: [DONE]\n\n";
const valid =
  event(choice('{"text":"été 🌍"}')) + event(choice(null, "stop")) + done;

function completion(content: string) {
  return { choices: [{ finish_reason: "stop", message: { content } }] };
}

describe("readChatCompletionStream", () => {
  it("accepts empty optional tool/refusal metadata", async () => {
    const text =
      event({
        choices: [
          {
            index: 0,
            delta: { content: "ok", tool_calls: [], refusal: "" },
            finish_reason: "stop",
          },
        ],
      }) + done;
    await expect(
      readChatCompletionStream(textResponse(text).response),
    ).resolves.toEqual(completion("ok"));
  });

  it("ignores unread invalid UTF-8 after a complete DONE event", async () => {
    const prefix = encoder.encode(valid);
    const bytes = new Uint8Array(prefix.length + 1);
    bytes.set(prefix);
    bytes[prefix.length] = 0xff;
    await expect(
      readChatCompletionStream(streamResponse([bytes]).response),
    ).resolves.toEqual(completion('{"text":"été 🌍"}'));
  });

  it("bounds total transport even if empty comment events produce no content", async () => {
    const { response, cancel, body } = textResponse(
      (":" + "x".repeat(999_900) + "\n\n").repeat(17),
      false,
    );
    await expect(readChatCompletionStream(response)).rejects.toThrow("16 MiB");
    expect(cancel).toHaveBeenCalled();
    expect(body.locked).toBe(false);
  }, 15_000);

  it("bounds the number of events, including empty keepalives", async () => {
    const { response } = textResponse(":\n\n".repeat(100_001), false);
    await expect(readChatCompletionStream(response)).rejects.toThrow(
      "100000-event",
    );
  });

  it("does not count a huge unread tail after DONE against the transport limit", async () => {
    const { response } = textResponse(valid + "x".repeat(16_777_217), false);
    await expect(readChatCompletionStream(response)).resolves.toEqual(
      completion('{"text":"été 🌍"}'),
    );
  });

  it("returns raw content, leaving editorial JSON validation to the caller", async () => {
    const progress = vi.fn();
    const { response, body, cancel } = textResponse(
      event(choice('{"partial":')) + event(choice("not JSON", "stop")) + done,
      false,
    );
    await expect(
      readChatCompletionStream(response, undefined, progress),
    ).resolves.toEqual(completion('{"partial":not JSON'));
    expect(progress.mock.calls).toEqual([
      ['{"partial":'],
      ['{"partial":not JSON'],
    ]);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it.each(["\n", "\r\n", "\r"])(
    "parses SSE using %j line endings byte by byte",
    async (newline) => {
      const text =
        `: keepalive${newline}${newline}` +
        `id: 12${newline}retry: 100${newline}event: message${newline}` +
        `data: {"choices":${newline}` +
        `data: [{"index":0,"delta":{"role":"assistant","content":"été 🌍"},"finish_reason":null}]}${newline}${newline}` +
        event(choice("!", "stop"), newline) +
        `data: [DONE]${newline}${newline}`;
      const chunks = Array.from(
        encoder.encode(text),
        (byte) => new Uint8Array([byte]),
      );
      await expect(
        readChatCompletionStream(streamResponse(chunks).response),
      ).resolves.toEqual(completion("été 🌍!"));
    },
  );

  it("handles every possible two-chunk split, including inside UTF-8 code points", async () => {
    const bytes = encoder.encode(valid);
    for (let split = 0; split <= bytes.length; split += 1) {
      const { response, body } = streamResponse([
        bytes.slice(0, split),
        bytes.slice(split),
      ]);
      await expect(readChatCompletionStream(response)).resolves.toEqual(
        completion('{"text":"été 🌍"}'),
      );
      expect(body.locked).toBe(false);
    }
  });

  it("accepts a UTF-8 BOM, no-space data fields, role/null deltas and usage-only events", async () => {
    const text =
      "\uFEFF: comment\n\n" +
      event({
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: null, refusal: null },
            finish_reason: null,
          },
        ],
      }) +
      event({ choices: [], usage: { completion_tokens: 1 } }) +
      event(choice("ok", "stop")) +
      event({ choices: [], usage: { completion_tokens: 2 } }) +
      "data:[DONE]\n\n";
    await expect(
      readChatCompletionStream(textResponse(text).response),
    ).resolves.toEqual(completion("ok"));
  });

  it("consumes only explicitly indexed choice 0, irrespective of array position", async () => {
    const text =
      event({
        choices: [
          { index: 1, delta: { tool_calls: [{}] }, finish_reason: "length" },
          { index: 0, delta: { content: "zero" }, finish_reason: "stop" },
        ],
      }) + done;
    await expect(
      readChatCompletionStream(textResponse(text).response),
    ).resolves.toEqual(completion("zero"));
  });

  it("treats DONE as terminal and cancels unread trailing bytes", async () => {
    const { response, body, cancel } = streamResponse(
      [encoder.encode(valid), encoder.encode("data: garbage\n\n")],
      false,
    );
    await expect(readChatCompletionStream(response)).resolves.toEqual(
      completion('{"text":"été 🌍"}'),
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it.each([
    ["empty body", ""],
    ["content without stop", event(choice("partial")) + done],
    ["EOF without stop", event(choice("partial"))],
    ["clean EOF after stop", event(choice("partial", "stop"))],
    ["undelimited DONE", event(choice("partial", "stop")) + "data: [DONE]"],
    [
      "DONE with only one newline",
      event(choice("partial", "stop")) + "data: [DONE]\n",
    ],
    ["DONE before choices", done],
    ["empty completion", event(choice("", "stop")) + done],
    ["whitespace completion", event(choice(" \n", "stop")) + done],
    ["only another choice", event(choice("other", "stop", 1)) + done],
    ["truncated JSON event", 'data: {"choices":\n\n'],
  ])("rejects truncation or incomplete output: %s", async (_label, text) => {
    const { response, body } = textResponse(text);
    await expect(readChatCompletionStream(response)).rejects.toBeInstanceOf(
      Error,
    );
    expect(body.locked).toBe(false);
  });

  it.each([
    "length",
    "tool_calls",
    "function_call",
    "content_filter",
    "refusal",
    12,
  ])(
    "rejects finish_reason %j atomically even with content and DONE",
    async (finish) => {
      const progress = vi.fn();
      const { response, body, cancel } = textResponse(
        event(choice("preview")) + event(choice("unsafe", finish)) + done,
        false,
      );
      await expect(
        readChatCompletionStream(response, undefined, progress),
      ).rejects.toThrow("finish_reason");
      expect(progress.mock.calls).toEqual([["preview"]]);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
    },
  );

  it.each([
    ["tool calls", { tool_calls: [{}] }, "Tool/function"],
    ["legacy function calls", { function_call: {} }, "Tool/function"],
    ["refusal", { refusal: "no" }, "refusal"],
    ["invalid refusal", { refusal: false }, "refusal"],
    [
      "content parts",
      { content: [{ type: "text", text: "ok" }] },
      "Content parts",
    ],
    ["empty content parts", { content: [] }, "Content parts"],
    ["numeric content", { content: 123 }, "must be text"],
    ["nonassistant role", { role: "tool" }, "invalid role"],
  ])("rejects unsupported delta: %s", async (_label, delta, message) => {
    const text =
      event({ choices: [{ index: 0, delta, finish_reason: "stop" }] }) + done;
    await expect(
      readChatCompletionStream(textResponse(text).response),
    ).rejects.toThrow(message);
  });

  it.each([
    ["missing choices", {}],
    ["nonobject event", []],
    ["missing delta", { choices: [{ index: 0, finish_reason: "stop" }] }],
    [
      "nonobject delta",
      { choices: [{ index: 0, delta: [], finish_reason: "stop" }] },
    ],
    ["nonobject choice", { choices: [null] }],
    [
      "missing index",
      { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] },
    ],
    ["negative index", choice("ok", "stop", -1)],
    ["fractional index", choice("ok", "stop", 0.5)],
    [
      "duplicate zero",
      { choices: [choice("a").choices[0], choice("b", "stop").choices[0]] },
    ],
  ])("rejects invalid event structure: %s", async (_label, payload) => {
    await expect(
      readChatCompletionStream(textResponse(event(payload) + done).response),
    ).rejects.toBeInstanceOf(Error);
  });

  it("rejects choice 0 events after stop (but accepts usage-only events)", async () => {
    const text = event(choice("ok", "stop")) + event(choice("more")) + done;
    await expect(
      readChatCompletionStream(textResponse(text).response),
    ).rejects.toThrow("after finish_reason stop");
  });

  it.each([
    event({ error: { message: "PRIVATE", code: "provider_error" } }),
    'event: error\ndata: {"message":"PRIVATE"}\n\n',
    "event: error\n\n",
    "data: not JSON\n\n",
  ])(
    "rejects an error event after a partial preview without exposing provider data",
    async (failure) => {
      const progress = vi.fn();
      const { response, body, cancel } = textResponse(
        event(choice("partial")) + failure + done,
        false,
      );
      const result = readChatCompletionStream(response, undefined, progress);
      await expect(result).rejects.toBeInstanceOf(Error);
      await expect(result).rejects.not.toThrow("PRIVATE");
      expect(progress.mock.calls).toEqual([["partial"]]);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
    },
  );

  it("rejects malformed UTF-8 instead of silently substituting replacement characters", async () => {
    const { response, body } = streamResponse([
      encoder.encode('data: {"'),
      new Uint8Array([0xc3, 0x28]),
    ]);
    await expect(readChatCompletionStream(response)).rejects.toBeInstanceOf(
      Error,
    );
    expect(body.locked).toBe(false);
  });

  it("rejects a truncated UTF-8 code point at EOF", async () => {
    const { response } = streamResponse([
      encoder.encode(event(choice("preview"))),
      new Uint8Array([0xf0, 0x9f]),
    ]);
    await expect(readChatCompletionStream(response)).rejects.toBeInstanceOf(
      Error,
    );
  });

  it("rejects network failure after preview and releases the reader", async () => {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) {
          controller.enqueue(encoder.encode(event(choice("partial"))));
        } else {
          controller.error(new Error("connection lost"));
        }
      },
    });
    const progress = vi.fn();
    await expect(
      readChatCompletionStream(new Response(body), undefined, progress),
    ).rejects.toThrow("connection lost");
    expect(progress.mock.calls).toEqual([["partial"]]);
    expect(body.locked).toBe(false);
  });

  it("rejects a response without a body", async () => {
    await expect(readChatCompletionStream(new Response(null))).rejects.toThrow(
      "no response body",
    );
  });

  it("cancels an already-aborted request without delivering any preview", async () => {
    const controller = new AbortController();
    controller.abort();
    const progress = vi.fn();
    const { response, body, cancel } = textResponse(valid, false);
    await expect(
      readChatCompletionStream(response, controller.signal, progress),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(progress).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it("unblocks a pending reader.read even when fetch ignores signal and cancel never settles", async () => {
    const controller = new AbortController();
    const cancel = vi.fn(() => new Promise<void>(() => undefined));
    const body = new ReadableStream<Uint8Array>({ cancel });
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const result = readChatCompletionStream(
      new Response(body),
      controller.signal,
    );
    const rejection = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    controller.abort("custom reason");
    await rejection;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("aborts during progress before returning a seemingly complete result", async () => {
    const controller = new AbortController();
    const { response, body, cancel } = textResponse(valid, false);
    const progress = vi.fn(() => controller.abort());
    await expect(
      readChatCompletionStream(response, controller.signal, progress),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(progress).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it("cleans up when a progress callback throws", async () => {
    const { response, body, cancel } = textResponse(valid, false);
    await expect(
      readChatCompletionStream(response, undefined, () => {
        throw new Error("preview failed");
      }),
    ).rejects.toThrow("preview failed");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it.each(["data: ", ":", "ignored: "])(
    "bounds unterminated SSE fields including %j",
    async (prefix) => {
      const { response, body, cancel } = textResponse(
        prefix + "x".repeat(1_048_577),
        false,
      );
      await expect(readChatCompletionStream(response)).rejects.toThrow(
        "SSE event exceeds",
      );
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
    },
  );

  it("bounds multiline event data, not just individual lines", async () => {
    const text = ("data: " + "x".repeat(100_000) + "\n").repeat(11) + "\n";
    await expect(
      readChatCompletionStream(textResponse(text).response),
    ).rejects.toThrow("SSE event exceeds");
  });

  it("bounds accumulated content by UTF-8 bytes across individually valid events", async () => {
    const part = "é".repeat(131_072);
    const text =
      event(choice(part)).repeat(9) + event(choice(null, "stop")) + done;
    const progress = vi.fn();
    const { response, body, cancel } = textResponse(text, false);
    await expect(
      readChatCompletionStream(response, undefined, progress),
    ).rejects.toThrow("content exceeds the 2 MiB limit");
    expect(progress).toHaveBeenCalledTimes(8);
    expect(body.locked).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("accepts content exactly at the limit and resets the SSE event buffer", async () => {
    const part = "x".repeat(262_144);
    const text =
      event(choice(part)).repeat(8) + event(choice(null, "stop")) + done;
    await expect(
      readChatCompletionStream(textResponse(text).response),
    ).resolves.toEqual(completion(part.repeat(8)));
  });
});
