import { describe, expect, it } from "vitest";
import { createChangeDiffContext } from "../src/ui/changeDiffContext";
import { diffText } from "../src/diff";

describe("local context for selectable GitHub diff cards", () => {
  it("shows complete lines with surrounding context and scope-relative numbers", () => {
    const original = "Un\nDeux\nIl etait une fois.\nQuatre\nCinq\n";
    const proposed = original.replace("etait", "était");
    const change = diffText(original, proposed)[0]!;
    const snapshot = JSON.stringify(change);
    const context = createChangeDiffContext(original)(change);
    expect(context).toEqual({
      original: "Deux\nIl etait une fois.\nQuatre\n",
      proposed: "Deux\nIl était une fois.\nQuatre\n",
      beforeStart: 2,
      afterStart: 2,
    });
    expect(JSON.stringify(change)).toBe(snapshot);
  });

  it.each(["\n", "\r\n", "\r"])(
    "keeps %j line endings and Unicode offsets intact",
    (ending) => {
      const original = `🐈${ending}Il etait là.${ending}Fin${ending}`;
      const proposed = original.replace("etait", "était");
      const context = createChangeDiffContext(original)(
        diffText(original, proposed)[0]!,
      );
      expect(context.original).toBe(original);
      expect(context.proposed).toBe(proposed);
      expect(context.beforeStart).toBe(1);
    },
  );

  it("shows insertion at EOF without losing the existing final newline", () => {
    const original = "Un\nDeux\n";
    const proposed = `${original}Trois\n`;
    const context = createChangeDiffContext(original)(
      diffText(original, proposed)[0]!,
    );
    expect(context.original).toBe("Deux\n");
    expect(context.proposed).toBe("Deux\nTrois\n");
    expect(context.beforeStart).toBe(2);
  });

  it("isolates each selectable change rather than silently including its neighbors", () => {
    const original = "Un mot mal ecrit et un autre erore.\n";
    const proposed = "Un mot mal écrit et un autre erreur.\n";
    const changes = diffText(original, proposed);
    expect(changes.length).toBe(2);
    const context = createChangeDiffContext(original)(changes[0]!);
    expect(context.proposed).toContain("écrit");
    expect(context.proposed).toContain("erore");
    expect(context.proposed).not.toContain("erreur");
  });
});
