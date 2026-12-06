import { builtinModules } from "node:module";
import { readFileSync } from "node:fs";
import process from "node:process";
import { context } from "esbuild";

const production = process.argv[2] === "production";
const nodeBuiltins = [
  ...builtinModules,
  ...builtinModules.map((name) => `node:${name}`),
];
const license = readFileSync(
  new URL("./LICENSE", import.meta.url),
  "utf8",
).trim();

const buildContext = await context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/*",
    "@lezer/*",
    ...nodeBuiltins,
  ],
  format: "cjs",
  target: "es2018",
  platform: "browser",
  outfile: "main.js",
  sourcemap: production ? false : "inline",
  minify: production,
  treeShaking: true,
  banner: { js: `/*!\n${license}\n*/` },
  logLevel: "info",
});

if (production) {
  await buildContext.rebuild();
  await buildContext.dispose();
} else {
  await buildContext.watch();
}
