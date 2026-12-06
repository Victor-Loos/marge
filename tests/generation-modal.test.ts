// Real DOM is supplied by the Vitest "dom" project.
import { App } from "obsidian";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GenerationModal } from "../src/ui/GenerationModal";
import {
  button,
  deferred,
  element,
  flushPromises,
  invokeShortcut,
  resetModalHost,
  vaultWrites,
} from "./helpers/modalHost";

vi.mock("obsidian", async () => {
  const { createModalHost } = await import("./helpers/modalHost");
  return createModalHost();
});

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const write of Object.values(vaultWrites))
    expect(write).not.toHaveBeenCalled();
  resetModalHost();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("GenerationModal: provisional stream and cancellation", () => {
  it.each([1, 3] as const)(
    "navigating to step %s aborts immediately, clears timers and ignores late results",
    async (step) => {
      const pending = deferred<string>();
      const generate = vi.fn(
        (_signal: AbortSignal, _onProgress: (content: string) => void) =>
          pending.promise,
      );
      const modal = new GenerationModal(new App(), "Corriger", generate, {
        canReview: true,
      });
      const result = modal.openAndWait();
      const [signal, progress] = generate.mock.calls[0]!;
      progress('{"proposedText":"Flux');
      button(modal.modalEl, step === 1 ? "1 Configurer" : "3 Vérifier").click();
      await expect(result).resolves.toEqual({ kind: "navigate", step });
      expect(signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(modal.containerEl.isConnected).toBe(false);
      progress('{"proposedText":"À ignorer"}');
      pending.resolve("À ignorer");
      await flushPromises();
      expect(vi.getTimerCount()).toBe(0);
      expect(modal.contentEl.childElementCount).toBe(0);
    },
  );

  it("does not allow reviewing an unvalidated stream before a first proposal exists", async () => {
    const pending = deferred<string>();
    const modal = new GenerationModal(
      new App(),
      "Corriger",
      () => pending.promise,
    );
    const result = modal.openAndWait();
    expect(button(modal.modalEl, "2 Générer").disabled).toBe(true);
    expect(button(modal.modalEl, "3 Vérifier").disabled).toBe(true);
    button(modal.modalEl, "3 Vérifier").click();
    expect(modal.containerEl.isConnected).toBe(true);
    modal.close();
    await result;
    pending.resolve("À ignorer");
    await flushPromises();
  });

  it("starts generation with a signal and live status, and does not resolve just because a complete-looking preview arrived", async () => {
    const pending = deferred<{ proposedText: string }>();
    const generate = vi.fn(
      (_signal: AbortSignal, _onProgress: (content: string) => void) =>
        pending.promise,
    );
    const modal = new GenerationModal(new App(), "Reformuler", generate);
    const result = modal.openAndWait();
    const settled = vi.fn();
    void result.then(settled);
    expect(generate).toHaveBeenCalledTimes(1);
    const [signal, onProgress] = generate.mock.calls[0]!;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    expect(modal.containerEl.isConnected).toBe(true);
    expect(modal.titleEl.textContent).toContain("Reformuler");
    const status = element(
      modal.contentEl,
      '[role="status"]',
      HTMLParagraphElement,
    );
    const preview = element(modal.contentEl, "pre", HTMLPreElement);
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toContain("en cours");
    expect(preview.hidden).toBe(true);
    expect(preview.getAttribute("aria-label")).toContain(
      "provisoire non validé",
    );
    expect(modal.contentEl.textContent).toContain("La note reste inchangée");
    expect(document.activeElement).toBe(
      button(modal.contentEl, "Annuler la génération"),
    );
    const raw = JSON.stringify({
      proposedText: "Texte provisoire",
      warnings: [],
    });
    onProgress(raw);
    vi.advanceTimersByTime(150);
    await flushPromises();
    expect(preview.textContent).toBe("Texte provisoire");
    expect(preview.hidden).toBe(false);
    expect(status.textContent).toContain(`${raw.length} caractères`);
    expect(settled).not.toHaveBeenCalled();
    expect(
      modal.contentEl.querySelector(".marge-diff-review, input, ins, del"),
    ).toBeNull();
    expect(modal.containerEl.isConnected).toBe(true);
    const value = { proposedText: "Texte validé" };
    pending.resolve(value);
    await expect(result).resolves.toEqual({ kind: "success", value });
    await flushPromises();
    expect(settled).toHaveBeenCalledTimes(1);
    expect(signal.aborted).toBe(false);
    expect(modal.contentEl.childElementCount).toBe(0);
    expect(modal.containerEl.isConnected).toBe(false);
  });

  it("coalesces raw progress, decodes a partial proposedText string and renders XSS as text", async () => {
    const pending = deferred<string>();
    const generate = vi.fn(
      (_signal: AbortSignal, _onProgress: (content: string) => void) =>
        pending.promise,
    );
    const modal = new GenerationModal(new App(), "Corriger", generate);
    const result = modal.openAndWait();
    const [, onProgress] = generate.mock.calls[0]!;
    const preview = element(modal.contentEl, "pre", HTMLPreElement);
    onProgress('{"proposedText":"Premier');
    vi.advanceTimersByTime(149);
    expect(preview.hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(2); // Elapsed clock + throttled preview.
    const untrusted =
      "<img src=x onerror=alert(1)>\n<script>alert(2)</script> & texte";
    const partialRaw = `{"proposedText":${JSON.stringify(untrusted).slice(0, -1)}`;
    onProgress(partialRaw);
    expect(vi.getTimerCount()).toBe(2);
    vi.advanceTimersByTime(1);
    expect(preview.textContent).toBe(untrusted);
    expect(preview.hidden).toBe(false);
    expect(preview.querySelector("img, script")).toBeNull();
    expect(
      modal.contentEl.querySelector('[role="status"]')?.textContent,
    ).toContain(`${partialRaw.length} caractères`);
    onProgress('{"proposedText":"Texte suivant');
    vi.advanceTimersByTime(150);
    expect(preview.textContent).toBe("Texte suivant");
    modal.close();
    await expect(result).resolves.toEqual({ kind: "cancelled" });
    pending.resolve("Late value");
    await flushPromises();
  });

  it("keeps non-text raw JSON hidden and bounds the displayed preview", async () => {
    const pending = deferred<string>();
    const generate = vi.fn(
      (_signal: AbortSignal, _onProgress: (content: string) => void) =>
        pending.promise,
    );
    const modal = new GenerationModal(new App(), "Corriger", generate);
    const result = modal.openAndWait();
    const [, onProgress] = generate.mock.calls[0]!;
    const preview = element(modal.contentEl, "pre", HTMLPreElement);
    onProgress(
      '{"warnings":["not a proposal"],"nested":{"proposedText":"wrong"}}',
    );
    vi.advanceTimersByTime(150);
    expect(preview.hidden).toBe(true);
    expect(preview.textContent).toBe("");
    onProgress(JSON.stringify({ proposedText: "a".repeat(5_000) }));
    vi.advanceTimersByTime(150);
    expect(preview.textContent).toBe(
      `${"a".repeat(4_000)}\n… (aperçu limité à 4 000 caractères)`,
    );
    onProgress('{"proposedText":');
    vi.advanceTimersByTime(150);
    expect(preview.hidden).toBe(true);
    expect(preview.textContent).toBe("");
    modal.close();
    await result;
    pending.reject(new Error("Late failure"));
    await flushPromises();
  });

  it.each(["button", "close", "escape"] as const)(
    "%s cancels immediately, aborts, clears pending progress timer and ignores late progress/success",
    async (action) => {
      const pending = deferred<string>();
      const generate = vi.fn(
        (_signal: AbortSignal, _onProgress: (content: string) => void) =>
          pending.promise,
      );
      const modal = new GenerationModal(new App(), "Corriger", generate);
      const result = modal.openAndWait();
      const settled = vi.fn();
      void result.then(settled);
      const [signal, onProgress] = generate.mock.calls[0]!;
      const status = element(
        modal.contentEl,
        '[role="status"]',
        HTMLParagraphElement,
      );
      const preview = element(modal.contentEl, "pre", HTMLPreElement);
      onProgress('{"proposedText":"Pending preview');
      expect(vi.getTimerCount()).toBe(2);
      const statusBefore = status.textContent;
      const previewBefore = preview.textContent;
      if (action === "button")
        button(modal.contentEl, "Annuler la génération").click();
      else if (action === "close") modal.close();
      else expect(invokeShortcut(modal.scope, null, "Escape")).toBe(false);
      expect(signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(modal.contentEl.childElementCount).toBe(0);
      expect(modal.containerEl.isConnected).toBe(false);
      await expect(result).resolves.toEqual({ kind: "cancelled" });
      onProgress('{"proposedText":"Late callback after close');
      vi.advanceTimersByTime(1_000);
      expect(vi.getTimerCount()).toBe(0);
      expect(status.textContent).toBe(statusBefore);
      expect(preview.textContent).toBe(previewBefore);
      pending.resolve("Late value must not become success");
      await flushPromises();
      await expect(result).resolves.toEqual({ kind: "cancelled" });
      expect(settled).toHaveBeenCalledTimes(1);
      expect(modal.contentEl.childElementCount).toBe(0);
      expect(status.textContent).toBe(statusBefore);
      expect(preview.textContent).toBe(previewBefore);
    },
  );

  it("ignores late rejected generation and progress after closing an already visible preview", async () => {
    const pending = deferred<string>();
    const generate = vi.fn(
      (_signal: AbortSignal, _onProgress: (content: string) => void) =>
        pending.promise,
    );
    const modal = new GenerationModal(new App(), "Corriger", generate);
    const result = modal.openAndWait();
    const [signal, onProgress] = generate.mock.calls[0]!;
    const preview = element(modal.contentEl, "pre", HTMLPreElement);
    onProgress('{"proposedText":"Aperçu visible');
    vi.advanceTimersByTime(150);
    expect(preview.textContent).toBe("Aperçu visible");
    modal.close();
    expect(signal.aborted).toBe(true);
    onProgress('{"proposedText":"Réponse tardive');
    pending.reject(new Error("Late provider failure"));
    await flushPromises();
    vi.advanceTimersByTime(1_000);
    await expect(result).resolves.toEqual({ kind: "cancelled" });
    expect(preview.textContent).toBe("Aperçu visible");
    expect(modal.contentEl.childElementCount).toBe(0);
  });

  it.each(["success", "error"] as const)(
    "%s settles once, clears a queued preview and ignores subsequent onProgress",
    async (outcome) => {
      const pending = deferred<{ id: string }>();
      const generate = vi.fn(
        (_signal: AbortSignal, _onProgress: (content: string) => void) =>
          pending.promise,
      );
      const modal = new GenerationModal(new App(), "Corriger", generate);
      const result = modal.openAndWait();
      const [signal, onProgress] = generate.mock.calls[0]!;
      const status = element(
        modal.contentEl,
        '[role="status"]',
        HTMLParagraphElement,
      );
      const preview = element(modal.contentEl, "pre", HTMLPreElement);
      onProgress('{"proposedText":"Queued');
      expect(vi.getTimerCount()).toBe(2);
      const error = new Error("Provider failed");
      const value = { id: "validated" };
      if (outcome === "success") pending.resolve(value);
      else pending.reject(error);
      await expect(result).resolves.toEqual(
        outcome === "success"
          ? { kind: "success", value }
          : { kind: "error", error },
      );
      await flushPromises();
      expect(signal.aborted).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(modal.contentEl.childElementCount).toBe(0);
      const statusBefore = status.textContent;
      onProgress('{"proposedText":"Callback after settlement');
      vi.advanceTimersByTime(1_000);
      expect(vi.getTimerCount()).toBe(0);
      expect(preview.textContent).toBe("");
      expect(status.textContent).toBe(statusBefore);
      modal.close();
      await expect(result).resolves.toEqual(
        outcome === "success"
          ? { kind: "success", value }
          : { kind: "error", error },
      );
    },
  );

  it("shows real elapsed time while waiting without inventing a percentage", async () => {
    const pending = deferred<string>();
    const modal = new GenerationModal(
      new App(),
      "Corriger",
      () => pending.promise,
    );
    const result = modal.openAndWait();
    const elapsed = element(
      modal.contentEl,
      ".marge-generation-elapsed",
      HTMLParagraphElement,
    );
    expect(elapsed.textContent).toContain("0:00");
    expect(elapsed.getAttribute("aria-live")).toBe("off");
    expect(
      modal.modalEl.querySelector('[aria-current="step"]')?.textContent,
    ).toContain("Générer");
    vi.advanceTimersByTime(65_000);
    expect(elapsed.textContent).toContain("1:05");
    expect(modal.contentEl.querySelector('[role="progressbar"]')).toBeNull();
    modal.close();
    await expect(result).resolves.toEqual({ kind: "cancelled" });
    expect(vi.getTimerCount()).toBe(0);
    pending.resolve("late");
    await flushPromises();
  });

  it("returns a synchronous generator exception as an error rather than hanging", async () => {
    const error = new Error("Synchronous failure");
    const generate = vi.fn(
      (_signal: AbortSignal, _onProgress: (content: string) => void) => {
        throw error;
      },
    );
    const modal = new GenerationModal(new App(), "Corriger", generate);
    await expect(modal.openAndWait()).resolves.toEqual({
      kind: "error",
      error,
    });
    expect(modal.contentEl.childElementCount).toBe(0);
    expect(modal.containerEl.isConnected).toBe(false);
  });
});
