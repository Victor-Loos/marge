// The published Obsidian package contains SDK typings, not its host runtime.
// This test-only resolution target makes DOM-mode imports resolvable; every
// runtime integration test must provide its own vi.mock("obsidian") adapter.
throw new Error(
  "Obsidian runtime is unavailable outside Obsidian. Mock the host in this test.",
);
export {};
