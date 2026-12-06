import type { App, KeymapEventHandler, Modal, Scope } from "obsidian";
import { vi } from "vitest";

const registrations = new WeakMap<Scope, Parameters<Scope["register"]>[]>();
const openModals = new Set<Pick<Modal, "close">>();

export const vaultWrites = {
  modify: vi.fn<App["vault"]["modify"]>(),
  process: vi.fn<App["vault"]["process"]>(),
  create: vi.fn<App["vault"]["create"]>(),
  delete: vi.fn<App["vault"]["delete"]>(),
  rename: vi.fn<App["vault"]["rename"]>(),
};

/** Only the host lifecycle is mocked; modal content uses the real DOM. */
export function createModalHost() {
  class AppStub {
    vault = vaultWrites;
  }

  class ScopeStub {
    // Explicit API return type breaks the recursive Scope/handler inference.
    register(
      ...registration: Parameters<Scope["register"]>
    ): KeymapEventHandler {
      const entries = registrations.get(this) ?? [];
      entries.push(registration);
      registrations.set(this, entries);
      const [modifiers, key] = registration;
      return { scope: this, modifiers: modifiers?.join(",") ?? null, key };
    }

    unregister(handler: KeymapEventHandler) {
      const entries = registrations.get(this) ?? [];
      registrations.set(
        this,
        entries.filter(
          ([modifiers, key]) =>
            key !== handler.key ||
            (modifiers?.join(",") ?? null) !== handler.modifiers,
        ),
      );
    }
  }

  class ModalStub {
    scope = new ScopeStub();
    containerEl = document.createElement("div");
    modalEl = document.createElement("div");
    titleEl = document.createElement("h2");
    contentEl = document.createElement("div");
    private opened = false;

    constructor(public app: App) {
      this.modalEl.append(this.titleEl, this.contentEl);
      this.containerEl.append(this.modalEl);
    }

    setTitle(title: string) {
      this.titleEl.textContent = title;
      return this;
    }

    open() {
      if (this.opened) return;
      this.opened = true;
      openModals.add(this);
      document.body.append(this.containerEl);
      this.onOpen();
    }

    close() {
      if (!this.opened) return;
      this.opened = false;
      openModals.delete(this);
      this.onClose();
      this.containerEl.remove();
    }

    onOpen() {}
    onClose() {}
  }

  const setIcon = (element: HTMLElement, name: string) => {
    const svg = element.ownerDocument.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg",
    );
    svg.setAttribute("data-icon", name);
    svg.setAttribute("aria-hidden", "true");
    element.append(svg);
  };
  return { App: AppStub, Modal: ModalStub, Scope: ScopeStub, setIcon };
}

/** Invoke the actual callback registered with Obsidian's typed Scope API. */
export function invokeShortcut(
  scope: Scope,
  modifiers: Parameters<Scope["register"]>[0],
  key: string,
) {
  const entries = registrations.get(scope) ?? [];
  const registration = entries.find(
    ([registeredModifiers, registeredKey]) =>
      registeredKey === key &&
      JSON.stringify(registeredModifiers) === JSON.stringify(modifiers),
  );
  if (!registration)
    throw new Error(`Missing shortcut: ${modifiers?.join("+") ?? ""} ${key}`);
  return registration[2](new KeyboardEvent("keydown", { key }), {
    modifiers: modifiers?.join(",") ?? null,
    key,
    vkey: key,
  });
}

export function button(root: ParentNode, label: string) {
  const found = Array.from(root.querySelectorAll("button")).find(
    (element) =>
      element.textContent === label ||
      element.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

export function element<E extends Element>(
  root: ParentNode,
  selector: string,
  constructor: new (...args: never[]) => E,
) {
  const found = root.querySelector(selector);
  if (!(found instanceof constructor))
    throw new Error(`Missing ${constructor.name}: ${selector}`);
  return found;
}

export function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((fulfill, fail) => {
    resolve = fulfill;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

export function resetModalHost() {
  for (const modal of openModals) modal.close();
  document.body.replaceChildren();
  for (const spy of Object.values(vaultWrites)) spy.mockClear();
}
