import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { FACTORY_LIFECYCLE_LABELS } from "../../src/core/config.js";
import { FACTORY_LABELS } from "../../src/cli/labels.js";

// Deterministic contract for issue #178: every hand-maintained enumeration of
// factory lifecycle labels must stay synchronized with FACTORY_LIFECYCLE_LABELS
// so adding or removing a label fails `npm run verify` with an explicit pointer
// to each site that must be updated. Sites that intentionally enumerate only a
// subset are listed under "deliberate subsets" and must document the exclusion
// in a source comment.

const LABELS = [...FACTORY_LIFECYCLE_LABELS];

function readRepoFile(relativePath: string): string {
  return readFileSync(path.resolve(relativePath), "utf8");
}

function factoryEnumArrays(node: unknown, found: string[][] = []): string[][] {
  if (Array.isArray(node)) {
    for (const item of node) factoryEnumArrays(item, found);
    return found;
  }
  if (typeof node === "object" && node !== null) {
    for (const [key, value] of Object.entries(node)) {
      if (
        key === "enum" &&
        Array.isArray(value) &&
        value.some((entry) => typeof entry === "string" && entry.startsWith("factory:"))
      ) {
        found.push(value as string[]);
      } else {
        factoryEnumArrays(value, found);
      }
    }
  }
  return found;
}

describe("lifecycle-label enumeration contract", () => {
  test("label definitions in src/cli/labels.ts enumerate exactly FACTORY_LIFECYCLE_LABELS", () => {
    const lifecycleNames = FACTORY_LABELS.filter((label) => label.kind === "lifecycle").map(
      (label) => label.name,
    );
    expect(lifecycleNames, "update the lifecycle entries in src/cli/labels.ts").toEqual(LABELS);
  });

  test("JSON schema factory:* enums enumerate exactly FACTORY_LIFECYCLE_LABELS", () => {
    const problems: string[] = [];
    for (const schemaPath of [
      "assets/schema/factory-config.schema.json",
      "assets/schema/pr-merge-readiness.schema.json",
    ]) {
      const schema = JSON.parse(readRepoFile(schemaPath)) as unknown;
      const enums = factoryEnumArrays(schema);
      for (const [index, enumValues] of enums.entries()) {
        if (JSON.stringify([...enumValues].sort()) !== JSON.stringify([...LABELS].sort())) {
          problems.push(
            `${schemaPath} enum #${index + 1} lists ${JSON.stringify(enumValues)}; expected ${JSON.stringify(LABELS)}`,
          );
        }
      }
    }
    expect(
      problems,
      `schema lifecycle-label enumerations drifted:\n${problems.join("\n")}`,
    ).toEqual([]);
  });

  test("prose and fixture enumerations mention every lifecycle label", () => {
    const sites = [
      "src/sync/context.ts",
      "docs/cli.md",
      "docs/workflow.md",
      "docs/security.md",
      "docs/configuration.md",
      "docs/glossary.md",
      "docs/troubleshooting.md",
      "test/integration/cli-contract.test.ts",
      "test/integration/observability-commands.test.ts",
    ];
    const problems: string[] = [];
    for (const site of sites) {
      const text = readRepoFile(site);
      const missing = LABELS.filter((label) => !text.includes(label));
      if (missing.length > 0) {
        problems.push(`${site} is missing ${missing.join(", ")}`);
      }
    }
    expect(
      problems,
      `update every lifecycle-label enumeration site:\n${problems.join("\n")}`,
    ).toEqual([]);
  });

  test("issue-list search fixture enumerates labels in FACTORY_LIFECYCLE_LABELS order", () => {
    const site = "test/integration/observability-commands.test.ts";
    const expectedSearch = `label:${LABELS.map((label) => `"${label}"`).join(",")} sort:created-desc`;
    expect(
      readRepoFile(site).includes(expectedSearch),
      `${site} must assert the exact issue-list search string ${expectedSearch}`,
    ).toBe(true);
  });

  test("guard.ts derives its lifecycle-label pattern instead of re-enumerating labels", () => {
    const source = readRepoFile("src/core/guard.ts");
    expect(
      source.includes("FACTORY_LIFECYCLE_LABELS"),
      "src/core/guard.ts must build its lifecycle-label regex from FACTORY_LIFECYCLE_LABELS",
    ).toBe(true);
  });

  test("deliberate lifecycle-label subsets stay explicit and documented", () => {
    const problems: string[] = [];

    // mark-ready renewal states: every label except factory:failed, which must
    // route back through factory:draft before approval. Kept as an explicit
    // allowlist for the safer security posture (issue #178 scope decision).
    const securityCommands = readRepoFile("src/cli/security-commands.ts");
    const renewalBlock = /READY_APPROVAL_OR_RENEWAL_STATES[^=]*= new Set\(\[([\s\S]*?)\]\)/.exec(
      securityCommands,
    );
    const renewalStates = renewalBlock?.[1]
      ? [...renewalBlock[1].matchAll(/"(factory:[a-z-]+)"/g)].map((match) => match[1])
      : [];
    const expectedRenewalStates = LABELS.filter((label) => label !== "factory:failed");
    if (
      JSON.stringify([...renewalStates].sort()) !==
      JSON.stringify([...expectedRenewalStates].sort())
    ) {
      problems.push(
        `src/cli/security-commands.ts READY_APPROVAL_OR_RENEWAL_STATES must remain an explicit subset: ${JSON.stringify(expectedRenewalStates)} (factory:failed deliberately excluded)`,
      );
    }
    if (!securityCommands.includes("Deliberate subset")) {
      problems.push(
        "src/cli/security-commands.ts READY_APPROVAL_OR_RENEWAL_STATES must carry a comment documenting the deliberate exclusion",
      );
    }

    // Overlap comparison covers active issues only; factory:draft is not active
    // work and stays excluded by derivation, not by a copied list.
    const issueOverlap = readRepoFile("src/core/issue-overlap.ts");
    if (!/LIFECYCLE_LABELS\.filter\([\s\S]*?label !== "factory:draft"/.test(issueOverlap)) {
      problems.push(
        'src/core/issue-overlap.ts ACTIVE_LABELS must stay derived as LIFECYCLE_LABELS minus "factory:draft"',
      );
    }
    if (!issueOverlap.includes("Deliberate subset")) {
      problems.push(
        "src/core/issue-overlap.ts ACTIVE_LABELS must carry a comment documenting the deliberate exclusion",
      );
    }

    // `issue transition` targets every lifecycle label except factory:ready,
    // which only interactive mark-ready may apply.
    const issueCommand = readRepoFile("src/cli/commands/issue.ts");
    const transitionTargets = /may move an issue to ([^.]+)\./.exec(issueCommand)?.[1] ?? "";
    const expectedTargets = LABELS.filter((label) => label !== "factory:ready");
    const missingTargets = expectedTargets.filter((label) => !transitionTargets.includes(label));
    if (missingTargets.length > 0 || transitionTargets.includes("factory:ready")) {
      problems.push(
        `src/cli/commands/issue.ts transition help must enumerate ${expectedTargets.join(", ")} (factory:ready deliberately excluded)`,
      );
    }

    expect(
      problems,
      `deliberate lifecycle-label subsets drifted or lost their documentation:\n${problems.join("\n")}`,
    ).toEqual([]);
  });
});
