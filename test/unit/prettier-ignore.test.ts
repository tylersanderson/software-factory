import { describe, expect, test } from "vitest";
import {
  mergePrettierIgnoreBlock,
  removePrettierIgnoreBlock,
} from "../../src/sync/prettier-ignore.js";

const block = "# BEGIN sfactory\n.factory/runtime/\n# END sfactory";

describe("prettier ignore block merging", () => {
  test("creates and canonically replaces only the managed block", () => {
    expect(mergePrettierIgnoreBlock(null)).toBe(`${block}\n`);

    const existing = `coverage/\n\n# BEGIN sfactory\n# user edit inside managed output\n# END sfactory\n\ndist/\n`;
    expect(mergePrettierIgnoreBlock(existing)).toBe(`coverage/\n\n${block}\n\ndist/\n`);
  });

  test("does not duplicate equivalent user-owned runtime ignores", () => {
    for (const pattern of [".factory/runtime/", ".factory/runtime", "/.factory/runtime/"]) {
      const existing = `coverage/\n${pattern}\n`;
      expect(mergePrettierIgnoreBlock(existing)).toBe(existing);
    }
  });

  test("removes only the managed block and deletes empty leftover content", () => {
    expect(removePrettierIgnoreBlock(`${block}\n`)).toBeNull();
    expect(removePrettierIgnoreBlock(`coverage/\n\n${block}\n\ndist/\n`)).toBe(
      "coverage/\n\ndist/\n",
    );
    expect(removePrettierIgnoreBlock("coverage/\n")).toBe("coverage/\n");
  });
});
