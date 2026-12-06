import { describe, expect, it, vi } from "vitest";
import {
  OpenAIEditorialClient,
  estimateContextBudget,
  type EditorialRequest,
} from "../src/openai-client/OpenAIEditorialClient";
import { findProtectedMarkdownRanges } from "../src/markdown";
import {
  applyValidatablePatch,
  fingerprintText,
  proposalToPatch,
} from "../src/apply";

const configuration = {
  baseUrl: "http://localhost:8000",
  model: "mock-model",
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

function completion(request: EditorialRequest, proposedText: string) {
  return Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: {
          content: JSON.stringify({
            operation: request.operation,
            interventionLevel: request.interventionLevel,
            proposedText,
            changes:
              proposedText === request.originalText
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
          }),
        },
      },
    ],
  });
}

async function propose(
  original: string,
  proposed: string,
  options: Partial<EditorialRequest> = {},
) {
  const request = requestFor(original, options);
  return new OpenAIEditorialClient(configuration, async () =>
    completion(request, proposed),
  ).createProposal(request);
}

describe("editorial safety", () => {
  it.each([
    ["LLM :\n\n```js\nconst model = 1;\n```", "\n"],
    ["LLM :\r\n\r\n- Premier\r\n- Second", "\r\n"],
    ["LLM :\r\r> Une information", "\r"],
    ["LLM :\n\n## Précisions", "\n"],
    ["LLM :\n\nUne information.", "\n"],
    ["LLM :\n\n```js\nconst model = 1;\n```\n", "\n"],
  ])(
    "separates enrichment blocks from the unselected remainder of a line (%j)",
    async (raw, ending) => {
      const original = "LLM :";
      const before = `Avant${ending}`;
      const after = ` suite de la ligne${ending}Après`;
      const fullNote = before + original + after;
      const proposal = await propose(original, raw, {
        operation: "add-information",
        interventionLevel: "enrichment",
        sourceFingerprint: fingerprintText(fullNote),
        scope: {
          kind: "selection",
          range: {
            startOffset: before.length,
            endOffset: before.length + original.length,
          },
        },
        markdownContext: { before, after },
      });
      expect(proposal.proposedText).toBe(
        raw + ending.repeat(raw.endsWith(ending) ? 1 : 2),
      );
      const patch = proposalToPatch(
        proposal,
        proposal.changes.map(({ id }) => id),
      );
      expect(applyValidatablePatch(fullNote, patch)).toBe(
        before + proposal.proposedText + after,
      );
      expect(patch.scope).toEqual(proposal.scope);
      expect(
        patch.hunks.every(
          ({ sourceRange }) =>
            sourceRange.endOffset <= before.length + original.length,
        ),
      ).toBe(true);
    },
  );

  it.each([
    ["LLM :", "LLM : une précision.", " suite", "selection"],
    ["LLM :", "LLM :\nUne précision.\n\n", " suite", "selection"],
    ["LLM :", "LLM :\nUne précision.", "\nSuite", "selection"],
    ["LLM :", "LLM :\nUne précision.", "", "selection"],
    ["LLM :", "LLM :\nUne précision.", "  \nSuite", "selection"],
    ["Avant\nLLM :", "Avant\nLLM : une précision.", " suite", "selection"],
    ["LLM :", "LLM :", " suite", "selection"],
    ["LLM :", "LLM :\nUne précision.", " suite", "note"],
  ] as const)(
    "keeps boundary formatting when no separation is needed (%j, %j, %j, %s)",
    async (original, raw, after, kind) => {
      const proposal = await propose(original, raw, {
        operation: "add-information",
        interventionLevel: "enrichment",
        scope:
          kind === "selection"
            ? { kind, range: { startOffset: 0, endOffset: original.length } }
            : { kind },
        markdownContext: { before: "", after },
      });
      expect(proposal.proposedText).toBe(raw);
    },
  );

  it("does not send the local remainder or preceding note text to the model", async () => {
    const original = "LLM :";
    const request = requestFor(original, {
      operation: "add-information",
      interventionLevel: "enrichment",
      scope: {
        kind: "selection",
        range: { startOffset: 0, endOffset: original.length },
      },
      markdownContext: {
        before: "PRIVATE_BEFORE\n",
        after: " PRIVATE_AFTER\n",
      },
    });
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(String(init?.body)).not.toContain("PRIVATE_");
        expect(String(init?.body)).not.toContain("markdownContext");
        return completion(request, "LLM :\nUne précision.");
      },
    );
    await new OpenAIEditorialClient(configuration, fetch).createProposal(
      request,
    );
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("counts the boundary separator toward the configured enrichment limit", async () => {
    const original = "LLM :";
    const raw = "LLM :\nInformation.";
    await expect(
      propose(original, raw, {
        operation: "add-information",
        interventionLevel: "enrichment",
        scope: {
          kind: "selection",
          range: { startOffset: 0, endOffset: original.length },
        },
        markdownContext: { before: "", after: " suite" },
        styleProfile: { maxEnrichmentCharacters: raw.length - original.length },
      }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });
  it.each([
    ["`const x = 1;`", "`const x = 2;`"],
    ["```js\nconst x = 1;\n```", "```js\nconst x = 2;\n```"],
    ["---\ntitle: A\n---\nTexte", "---\ntitle: B\n---\nTexte"],
    ["Calcul $x = 1$.", "Calcul $x = 2$."],
    ["Lien [[Note A]].", "Lien [[Note B]]."],
    ["URL https://example.org/a", "URL https://example.org/b"],
    ["%% caché %%\nTexte", "%% changé %%\nTexte"],
  ])("rejects edits to protected contents: %s", async (original, proposed) => {
    await expect(propose(original, proposed)).rejects.toMatchObject({
      code: "invalid-response",
      message: expect.stringContaining("protégée"),
    });
  });

  it("does not let a user prompt grant permission to edit protected code", async () => {
    await expect(
      propose("`x = 1`", "`x = 2`", { userInstruction: "Corrige le code." }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("allows an explicitly authorized protected edit", async () => {
    await expect(
      propose("`x = 1`", "`x = 2`", { allowProtectedMarkdownChanges: true }),
    ).resolves.toMatchObject({ proposedText: "`x = 2`" });
  });

  it("still detects protected syntax if a direct caller omitted the ranges", async () => {
    await expect(
      propose("`x = 1`", "`x = 2`", { protectedMarkdownRanges: [] }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("allows a gross replacement which preserves protected spans", async () => {
    const proposal = await propose(
      "Ce texte est faux. [[Note]] Fin fausse.",
      "Ce texte est juste. [[Note]] Fin juste.",
    );
    expect(proposal.proposedText).toBe(
      "Ce texte est juste. [[Note]] Fin juste.",
    );
    expect(proposal.changes.length).toBeGreaterThan(0);
  });

  it("protects a selection clipped inside code even without visible delimiters", async () => {
    await expect(
      propose("x = 1", "x = 2", {
        scope: { kind: "selection", range: { startOffset: 10, endOffset: 15 } },
        protectedMarkdownRanges: [
          { kind: "fenced-code", startOffset: 0, endOffset: 5 },
        ],
      }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("can correct prose after a selection crosses a closing code fence", async () => {
    const fullNote = "Avant\n```js\nx = 1;\n```\nTexte faux.";
    const startOffset = fullNote.indexOf("x = 1;");
    const original = fullNote.slice(startOffset);
    const proposal = await propose(
      original,
      original.replace("faux", "juste"),
      {
        scope: {
          kind: "selection",
          range: { startOffset, endOffset: fullNote.length },
        },
        sourceFingerprint: fingerprintText(fullNote),
        protectedMarkdownRanges: [
          { kind: "fenced-code", startOffset: 0, endOffset: 11 },
        ],
      },
    );
    expect(
      applyValidatablePatch(
        fullNote,
        proposalToPatch(
          proposal,
          proposal.changes.map(({ id }) => id),
        ),
      ),
    ).toBe(fullNote.replace("faux", "juste"));
  });

  it("distinguishes protected syntax from lookalike content in code", async () => {
    await expect(
      propose("[[Note A]] texte", "[[Note B]] [[Note A]] texte", {
        styleProfile: { maxExpansionPercent: 100 },
      }),
    ).rejects.toMatchObject({ code: "invalid-response" });
    // A corrective operation cannot replace a target by appending a duplicate.
    // Matching its raw string inside code must not count as preservation either.
    await expect(
      propose("[[Note A]] texte", "[[Note B]] `[[Note A]]`", {
        styleProfile: { maxExpansionPercent: 100 },
      }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("rejects moving a protected link without explicit authorization", async () => {
    await expect(
      propose(
        "[[Note]]\n\nTexte alpha.\n\nTexte beta.",
        "Texte alpha.\n\nTexte beta.\n\n[[Note]]",
      ),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("keeps inserted math delimiters atomic and protects an existing equation", async () => {
    const original = "Valeur x et $y$.";
    const proposal = await propose(original, "Valeur $x$ et $y$.", {
      operation: "add-information",
      interventionLevel: "enrichment",
    });
    expect(proposal.changes).toHaveLength(1);
    const arbitrary = {
      ...proposal,
      changes: [
        {
          id: "open",
          kind: "insert" as const,
          sourceRange: { startOffset: 7, endOffset: 7 },
          originalText: "",
          proposedText: "$",
        },
        {
          id: "close",
          kind: "insert" as const,
          sourceRange: { startOffset: 8, endOffset: 8 },
          originalText: "",
          proposedText: "$",
        },
      ],
    };
    expect(() => proposalToPatch(arbitrary, ["open"])).toThrow();
    expect(() => proposalToPatch(arbitrary, ["close"])).toThrow();
    expect(() =>
      applyValidatablePatch(original, {
        ...proposalToPatch(
          proposal,
          proposal.changes.map(({ id }) => id),
        ),
        hunks: [
          {
            changeBlockId: "open",
            sourceRange: { startOffset: 7, endOffset: 7 },
            expectedText: "",
            replacementText: "$",
          },
        ],
      }),
    ).toThrow();
  });

  it("recomputes separate correction blocks instead of trusting one model block", async () => {
    const original = "Un texte faux.\n\nUne phrase fausse.";
    const proposal = await propose(
      original,
      "Un texte juste.\n\nUne phrase juste.",
    );
    expect(proposal.changes.length).toBeGreaterThanOrEqual(2);
    const patched = applyValidatablePatch(
      original,
      proposalToPatch(proposal, [proposal.changes[0]!.id]),
    );
    expect(patched).toBe("Un texte juste.\n\nUne phrase fausse.");
  });

  it.each(["Bref.", "Beaucoup plus long."])(
    "rejects a non-shorter condensation: %s",
    async (proposed) => {
      await expect(
        propose("Bref.", proposed, { operation: "condense" }),
      ).rejects.toMatchObject({
        code: "invalid-response",
        message: expect.stringContaining("plus court"),
      });
    },
  );

  it("accepts a shorter condensation", async () => {
    await expect(
      propose("Une formulation longue.", "Bref.", { operation: "condense" }),
    ).resolves.toMatchObject({ proposedText: "Bref." });
  });

  it("enforces configurable expansion and enrichment limits", async () => {
    await expect(propose("Bref.", "Plus long.")).rejects.toMatchObject({
      code: "invalid-response",
    });
    await expect(
      propose("Bref.", "Bref..!", {
        styleProfile: { maxExpansionPercent: 40 },
      }),
    ).resolves.toBeDefined();
    await expect(
      propose("😀", "😀😀", { styleProfile: { maxExpansionPercent: 50 } }),
    ).rejects.toMatchObject({ code: "invalid-response" });
    await expect(
      propose("Note.", "Note. Ajout.", {
        operation: "add-information",
        interventionLevel: "enrichment",
        styleProfile: { maxEnrichmentCharacters: 3 },
      }),
    ).rejects.toMatchObject({ code: "invalid-response" });
  });

  it("rejects newly unclosed Markdown before exposing a proposal", async () => {
    await expect(
      propose("Texte.", "```js\nTexte.", {
        operation: "add-information",
        interventionLevel: "enrichment",
      }),
    ).rejects.toMatchObject({
      code: "invalid-response",
      message: expect.stringContaining("incomplète"),
    });
  });
});

describe("endpoint and context safeguards", () => {
  it.each([
    [
      "https://example.org/v1beta/openai/",
      "https://example.org/v1beta/openai/models",
    ],
    [
      "https://example.org/api/v2?api-version=2024-10-21",
      "https://example.org/api/v2/models?api-version=2024-10-21",
    ],
    ["http://localhost:8000/", "http://localhost:8000/v1/models"],
  ])("preserves the configured API root %s", async (baseUrl, expected) => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      Response.json({ data: [] }),
    );
    await new OpenAIEditorialClient(
      { ...configuration, baseUrl },
      fetchMock,
    ).testConnection();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(expected);
  });

  it("disables HTTP redirects for both connection and generation", async () => {
    const request = requestFor("Texte faux.");
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.redirect).toBe("error");
        return init?.method === "GET"
          ? Response.json({ data: [] })
          : completion(request, "Texte juste.");
      },
    );
    const client = new OpenAIEditorialClient(configuration, fetchMock);
    await client.testConnection();
    await client.createProposal(request);
  });

  it("counts UTF-8, schemas and framing in the conservative context budget", () => {
    const body = {
      messages: [{ content: "😀漢字" }],
      response_format: { schema: "x".repeat(1_000) },
    };
    expect(estimateContextBudget(body)).toBe(
      new TextEncoder().encode(JSON.stringify(body)).length + 256,
    );
    expect(estimateContextBudget(body)).toBeGreaterThan(
      estimateContextBudget({ messages: body.messages }),
    );
  });

  it("rejects oversized context before sending any request", async () => {
    const fetchMock = vi.fn(async () => Response.json({ data: [] }));
    const client = new OpenAIEditorialClient(
      { ...configuration, maxContextTokens: 500 },
      fetchMock,
    );
    await expect(
      client.createProposal(requestFor("Texte.")),
    ).rejects.toMatchObject({ code: "configuration" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([2_147_483_648, Infinity, 1.5])(
    "rejects invalid timer values: %s",
    (timeoutMs) => {
      expect(
        () => new OpenAIEditorialClient({ ...configuration, timeoutMs }),
      ).toThrow();
    },
  );
});

describe("length limits after partial acceptance", () => {
  const original = "court.\n\nUne phrase très longue à retirer entièrement.";
  const proposed = "beaucoup plus long.\n\nFin.";

  it.each([
    {
      operation: "condense" as const,
      interventionLevel: "rephrasing" as const,
    },
    {
      operation: "rephrase" as const,
      interventionLevel: "rephrasing" as const,
      styleProfile: { maxExpansionPercent: 0 },
    },
    {
      operation: "add-information" as const,
      interventionLevel: "enrichment" as const,
      styleProfile: { maxEnrichmentCharacters: 0 },
    },
  ])("rechecks the selected blocks for $operation", async (options) => {
    const proposal = await propose(original, proposed, options);
    expect(proposal.changes).toHaveLength(2);
    expect(() => proposalToPatch(proposal, [proposal.changes[0]!.id])).toThrow(
      "limite de longueur",
    );
    const complete = proposalToPatch(
      proposal,
      proposal.changes.map(({ id }) => id),
    );
    expect(applyValidatablePatch(original, complete)).toBe(proposed);
    expect(applyValidatablePatch(original, proposalToPatch(proposal, []))).toBe(
      original,
    );
    // The final application guard remains effective if a patch loses a hunk.
    expect(() =>
      applyValidatablePatch(original, {
        ...complete,
        hunks: complete.hunks.slice(0, 1),
      }),
    ).toThrow("limite de longueur");
  });

  it("preserves a customized limit on a Unicode selection, without counting the rest of the note", async () => {
    const before = "Préface très longue. ".repeat(20);
    const after = "\nSuite très longue. ".repeat(20);
    const source = "😀 court.\n\nUne phrase longue à retirer.";
    const result = "😀 plus long.\n\nFin.";
    const whole = before + source + after;
    const proposal = await propose(source, result, {
      operation: "rephrase",
      styleProfile: { maxExpansionPercent: 0 },
      scope: {
        kind: "selection",
        range: {
          startOffset: before.length,
          endOffset: before.length + source.length,
        },
      },
      sourceFingerprint: fingerprintText(whole),
    });
    expect(proposal.maxProposedCharacters).toBe(Array.from(source).length);
    expect(
      applyValidatablePatch(
        whole,
        proposalToPatch(
          proposal,
          proposal.changes.map(({ id }) => id),
        ),
      ),
    ).toBe(before + result + after);
    expect(() => proposalToPatch(proposal, [proposal.changes[0]!.id])).toThrow(
      "limite de longueur",
    );
  });
});
