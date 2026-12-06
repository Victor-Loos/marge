import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";

export default defineConfig(async () => {
  // Loading hundreds of DOM modules individually can exceed Vitest's fixed
  // worker-start deadline on mounted filesystems (WSL/network volumes).
  // Bundle the pinned test dependency once; this never enters the plugin build.
  await build({
    entryPoints: [createRequire(import.meta.url).resolve("happy-dom")],
    outfile: fileURLToPath(new URL("./.cache/happy-dom.mjs", import.meta.url)),
    bundle: true,
    platform: "node",
    format: "esm",
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
  });
  return {
    resolve: {
      alias: {
        obsidian: fileURLToPath(
          new URL("./tests/helpers/obsidianRuntime.ts", import.meta.url),
        ),
      },
    },
    test: {
      maxWorkers: 4,
      projects: [
        {
          extends: true as const,
          test: {
            name: "core",
            environment: "node",
            include: ["tests/**/*.test.ts"],
            exclude: [
              "tests/github-diff.test.ts",
              "tests/diff-review.test.ts",
              "tests/generation-modal.test.ts",
              "tests/request-modal.test.ts",
              "tests/custom-commands-modal.test.ts",
              "tests/grouped-review.test.ts",
              "tests/built-in-command-settings.test.ts",
              "tests/inline-generation.test.ts",
            ],
          },
        },
        {
          extends: true as const,
          test: {
            name: "dom",
            environment: "./tests/helpers/domEnvironment.ts",
            include: [
              "tests/github-diff.test.ts",
              "tests/diff-review.test.ts",
              "tests/generation-modal.test.ts",
              "tests/request-modal.test.ts",
              "tests/custom-commands-modal.test.ts",
              "tests/grouped-review.test.ts",
              "tests/built-in-command-settings.test.ts",
              "tests/inline-generation.test.ts",
            ],
          },
        },
      ],
    },
  };
});
