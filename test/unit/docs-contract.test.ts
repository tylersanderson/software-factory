import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { FACTORY_CONFIG_SCHEMA_URL, validateConfig } from "../../src/core/config.js";
import { packageVersion } from "../../src/core/package-meta.js";
import { expectCliSuccess, runCli } from "../helpers/cli.js";

function readme(): string {
  return readFileSync(path.resolve("README.md"), "utf8");
}

function canonicalUsage(value: string): string {
  return value
    .replaceAll("[", "")
    .replaceAll("]", "")
    .replaceAll("<issue-number>", "<issue>")
    .replaceAll("<pr-number>", "<pr>");
}

function cliHelp(): string {
  const result = runCli(["--help"], process.cwd());
  expectCliSuccess(result);
  return result.stdout;
}

describe("documentation and example contracts", () => {
  test("README documents the implemented public command surface", () => {
    const docs = readme();
    const cli = cliHelp();
    for (const command of [
      "init",
      "doctor [--json]",
      "sync [--check]",
      "uninstall [--dry-run]",
      "recover [--force]",
      "worktree create <issue>",
      "worktree clean <issue>",
      "worktree create-pr <pr>",
      "worktree clean-pr <pr>",
      "worktree status <issue>",
      "worktree status-pr <pr>",
      "worktree repair <issue>",
      "worktree repair-pr <pr>",
      "worktree prune [--json]",
      "labels create [--dry-run]",
      "port issue <number>",
      "port pr <number>",
    ]) {
      expect(docs, `README missing ${command}`).toContain(command);
      expect(canonicalUsage(cli), `CLI missing ${command}`).toContain(canonicalUsage(command));
    }
  });

  test("README does not document unsupported structured error codes", () => {
    const docs = readme();
    const errorSource = readFileSync(path.resolve("src/core/errors.ts"), "utf8");
    const documented = [...docs.matchAll(/`([A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+)`/g)].map(
      (match) => match[1],
    );
    for (const code of documented) {
      expect(errorSource, `documented error code missing from implementation: ${code}`).toContain(
        code,
      );
    }
  });

  test("generated config schema URL is version-immutable and the packaged schema has no mutable identity", () => {
    const schema = JSON.parse(
      readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
    ) as { $id?: string };
    expect(schema.$id).toBeUndefined();
    expect(FACTORY_CONFIG_SCHEMA_URL).toBe(
      `https://raw.githubusercontent.com/tylersanderson/software-factory/v${packageVersion()}/assets/schema/factory-config.schema.json`,
    );
    expect(FACTORY_CONFIG_SCHEMA_URL).not.toContain("/main/");
    expect(readme()).toContain("factory-config.schema.json");
  });

  test.each(["node-project", "non-node-project"])(
    "%s example preserves safe PR defaults and complete workflow metadata",
    (example) => {
      const raw = JSON.parse(
        readFileSync(path.resolve("examples", example, "factory.config.json"), "utf8"),
      ) as Record<string, unknown>;
      const config = validateConfig(raw);
      expect(config.worktree.prSetup).toBe("never");
      expect(config.worktree.prCheckout).toBe("trusted-authors");
      expect(Array.isArray(config.worktree.trustedPrAuthors)).toBe(true);
      expect(config.review.required).toBe(true);
      expect(config.review.skill).toBe("factory-review");
      expect(config.maxRepairCycles).toBeGreaterThan(0);
      expect(config.verifyCommand).not.toBe("");
    },
  );
});
