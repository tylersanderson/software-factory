import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  FACTORY_CONFIG_SCHEMA_REF,
  validateConfig,
  validateLocalConfigOverride,
} from "../../src/core/config.js";
import { markdownFiles, readme } from "../helpers/docs-contract.js";

describe("configuration example and schema contracts", () => {
  test("config schema is a local synced reference and the packaged schema has no mutable identity", () => {
    const schema = JSON.parse(
      readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
    ) as { $id?: string };
    expect(schema.$id).toBeUndefined();
    expect(FACTORY_CONFIG_SCHEMA_REF).toBe("./config.schema.json");
    expect(readme()).toContain("factory-config.schema.json");
  });

  test.each(["node-project", "non-node-project", "non-devin-agent-project"])(
    "%s example preserves safe PR defaults and complete workflow metadata",
    (example) => {
      const raw = JSON.parse(
        readFileSync(path.resolve("examples", example, "factory.config.json"), "utf8"),
      ) as Record<string, unknown>;
      const config = validateConfig(raw);
      expect(config.worktree.prSetup).toBe("never");
      expect(config.worktree.prCheckout).toBe("trusted-authors");
      expect(Array.isArray(config.worktree.trustedPrAuthors)).toBe(true);
      expect(config.security.lifecycleMode).toBe("strict");
      expect(config.security.prExecutionMode).toBe("isolated");
      expect(config.security.strictCommandPolicy).toBe(true);
      expect(config.isolation.provider).toBe("none");
      expect(config.isolation.network).toBe("none");
      expect(config.review.required).toBe(true);
      expect(config.review.skill).toBe("factory-review");
      expect(config.maxRepairCycles).toBeGreaterThan(0);
      expect(config.verifyCommand).not.toBe("");
    },
  );

  test("non-node example keeps strict validation separate from advisory-only offline worktree creation", () => {
    const readmeText = readFileSync(path.resolve("examples/non-node-project/README.md"), "utf8");
    const strictSection = readmeText
      .split(/^## Validate this exact configuration$/m)[1]!
      .split(/^## /m)[0]!;
    expect(strictSection).not.toContain("--no-fetch");
    expect(strictSection).toContain("sfactory sync");
    expect(strictSection).toContain("sfactory doctor");
    expect(strictSection).toContain(
      "manual-operator.md#github-backed-strict-lifecycle-mode-default",
    );
    const advisorySection = readmeText.split(
      /^## Optional: advisory-mode-only local layout exercise$/m,
    )[1];
    expect(advisorySection).toBeDefined();
    expect(advisorySection).toContain("sfactory worktree create 123 example-task chore --no-fetch");
    expect(advisorySection).toMatch(/not\W+validation of the strict/i);
    expect(advisorySection).toContain('"lifecycleMode": "advisory"');
  });

  test("JSON config examples in README and docs validate against the real schema", () => {
    const files = [path.resolve("README.md"), ...markdownFiles("docs")];
    let checked = 0;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(/```json\n(.*?)```/gs)) {
        const block = match[1]!;
        if (!block.includes('"schemaVersion"')) continue;
        checked += 1;
        let parsed: unknown;
        try {
          parsed = JSON.parse(block);
        } catch (error) {
          throw new Error(`${file} contains an unparseable JSON config block`, { cause: error });
        }
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "type" in parsed &&
          typeof (parsed as { type?: unknown }).type === "string" &&
          (parsed as { type: string }).type.startsWith("sfactory.")
        ) {
          continue;
        }
        const schemaRef =
          typeof parsed === "object" && parsed !== null && "$schema" in parsed
            ? String((parsed as { $schema?: unknown }).$schema ?? "")
            : "";
        if (schemaRef.includes("config.local.schema.json")) {
          const local = validateLocalConfigOverride(parsed);
          expect(local.schemaVersion, `${file} local config block schemaVersion`).toBe(1);
        } else {
          const config = validateConfig(parsed);
          expect(config.schemaVersion, `${file} config block schemaVersion`).toBe(1);
        }
      }
    }
    expect(checked, "expected at least one complete config example in docs").toBeGreaterThan(0);
  });
});
