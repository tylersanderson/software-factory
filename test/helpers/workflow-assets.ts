import { readFileSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";

export function asset(...parts: string[]): string {
  return readFileSync(path.resolve("assets", ...parts), "utf8");
}

export function normalized(content: string): string {
  return content.replaceAll("`", "").replace(/\s+/g, " ").toLowerCase();
}

export function expectSafetyClauses(content: string, clauses: string[]): void {
  const text = normalized(content);
  for (const clause of clauses) {
    expect(text, `missing safety clause: ${clause}`).toContain(normalized(clause));
  }
}
