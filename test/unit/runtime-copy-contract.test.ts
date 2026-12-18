import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { RUNTIME_DIST_FILES } from "../../src/sync/runtime-manifest.js";

function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs = new Set<string>();
  for (const match of text.matchAll(/(?:from|import)\s*\(?\s*"(\.[^"]+)"/g)) {
    specs.add(match[1]!);
  }
  return [...specs];
}

function normalizeSlashes(file: string): string {
  return file.replaceAll("\\", "/");
}

function runtimeClosure(): string[] {
  const entrypoints = [
    "src/hooks/host-hook.ts",
    "src/hooks/guard-exec.ts",
    "src/hooks/session-start.ts",
  ];
  const seen = new Set<string>();
  const queue = [...entrypoints];
  while (queue.length > 0) {
    const file = normalizeSlashes(queue.shift()!);
    if (seen.has(file)) continue;
    seen.add(file);
    expect(existsSync(file), `runtime import ${file} must exist`).toBe(true);
    for (const spec of importsOf(file)) {
      const resolved = normalizeSlashes(
        path.normalize(path.join(path.dirname(file), spec)),
      ).replace(/\.js$/, ".ts");
      if (!seen.has(resolved)) queue.push(resolved);
    }
  }
  return [...seen]
    .map((file) => normalizeSlashes(path.relative("src", file)).replace(/\.ts$/, ".js"))
    .sort();
}

describe("copied hook runtime manifest", () => {
  test("manifest exactly matches the hook entrypoint import closure", () => {
    const closure = runtimeClosure();
    expect([...RUNTIME_DIST_FILES].sort()).toEqual(closure);
  });

  test("runtime closure stays inside the agents/core/hooks runtime seam", () => {
    for (const file of runtimeClosure()) {
      expect(file).toMatch(/^(agents\/hook-codecs|core\/|hooks\/)/);
      expect(file.startsWith("cli")).toBe(false);
      expect(file.startsWith("sync/")).toBe(false);
    }
  });
});
