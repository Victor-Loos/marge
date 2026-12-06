import { populateGlobal, type Environment } from "vitest/runtime";

// Same Happy DOM APIs as Vitest's built-in environment, loaded from the test-only
// bundle prepared by vitest.config.ts to avoid slow per-file imports on WSL.
export default {
  name: "marge-dom",
  viteEnvironment: "client",
  async setup(global) {
    const url = new URL("../../.cache/happy-dom.mjs", import.meta.url).href;
    const { Window } = (await import(
      /* @vite-ignore */ url
    )) as typeof import("happy-dom");
    const window = new Window({
      url: "http://localhost:3000",
      settings: { disableErrorCapturing: true },
    });
    const { keys, originals } = populateGlobal(global, window, {
      bindFunctions: true,
    });
    return {
      async teardown(global) {
        await window.happyDOM.abort();
        window.close();
        for (const key of keys) Reflect.deleteProperty(global, key);
        for (const [key, value] of originals) Reflect.set(global, key, value);
      },
    };
  },
} satisfies Environment;
