import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(absolute));
    else if (entry.isFile() && entry.name.endsWith(".ts")) files.push(absolute);
  }
  return files;
}

describe("GitHub CLI seam", () => {
  test("no module outside core/github-cli.ts shells out to gh directly", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles("src")) {
      if (file.replaceAll("\\", "/").endsWith("core/github-cli.ts")) continue;
      const text = readFileSync(file, "utf8");
      if (/(?:runCommand|execFileSync|spawnSync|execSync|spawn|execFile)\(\s*["']gh["']/.test(text))
        offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  test("github.ts stays pure remote/URL parsing without process execution", () => {
    const text = readFileSync("src/core/github.ts", "utf8");
    expect(text).not.toContain("execFileSync");
    expect(text).not.toContain('"gh"');
  });
});
