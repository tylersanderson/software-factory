import type { Ajv2020 as Ajv2020Instance, Options as AjvOptions } from "ajv/dist/2020.js";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { PrInspection } from "../../src/core/pr-inspection.js";
import {
  assessPrMergeReadiness,
  prMergeReadinessJsonEnvelope,
  type PrMergeReadinessInput,
} from "../../src/core/pr-merge-readiness.js";
import {
  PR_MERGE_READINESS_REASON_CONTRACT,
  type PrMergeReadinessReasonCode,
} from "../../src/core/pr-merge-readiness-contract.js";
import { PR_MERGE_READINESS_GUIDANCE } from "../../src/core/pr-merge-readiness-guidance.js";
import type { PrWatchCheck, PrWatchSnapshot } from "../../src/core/pr-watch.js";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020.js").default as new (
  options?: AjvOptions,
) => Ajv2020Instance;

const headSha = "a".repeat(40);
const baseSha = "b".repeat(40);
const fixtureDirectory = path.resolve("test/fixtures/pr-merge-readiness");
const schema = JSON.parse(
  readFileSync(path.resolve("assets/schema/pr-merge-readiness.schema.json"), "utf8"),
) as {
  properties?: { reasons?: { items?: { properties?: { code?: { enum?: string[] } } } } };
};

function inspection(overrides: {
  merged?: boolean;
  filesIncomplete?: boolean;
  requiredExceptions?: Array<"untrusted" | "control-plane">;
  approved?: boolean;
  highRisk?: boolean;
  review?: PrInspection["review"];
}): PrInspection {
  const requiredExceptions = overrides.requiredExceptions ?? [];
  return {
    number: 55,
    title: "synthetic fixture pull request",
    authorLogin: "fixture-author",
    headRefName: "feat/issue-42-machine-contract",
    headRefOid: headSha,
    baseRefName: "main",
    baseRefOid: baseSha,
    merged: overrides.merged ?? false,
    files: [{ filename: "src/example.ts" }],
    filesIncomplete: overrides.filesIncomplete ?? false,
    trust: {
      checkoutPolicy: "trusted-authors",
      authorTrusted: true,
      listedAuthorTrusted: true,
      requiresHostExecutionApproval: false,
      requiresUntrustedException: requiredExceptions.includes("untrusted"),
    },
    controlPlane: {
      paths: [],
      categories: { "ci-and-agent": [], "build-and-dependency": [], "repo-config": [] },
      requiresException: requiredExceptions.includes("control-plane"),
    },
    risk: {
      highRisk: overrides.highRisk ?? false,
      matches: overrides.highRisk ? [{ pattern: "src/**", paths: ["src/example.ts"] }] : [],
      executionSensitive: [],
      effectiveHighRisk: overrides.highRisk ?? false,
    },
    approval: {
      requiredExceptions,
      approved: overrides.approved ?? requiredExceptions.length === 0,
      problems: [],
    },
    review: overrides.review ?? {
      required: true,
      status: "fresh",
      warning: false,
      feature: { status: "fresh", problems: [] },
      integration: { required: false, status: "not-required", problems: [] },
      problems: [],
    },
  };
}

function check(
  conclusion: PrWatchCheck["conclusion"],
  status: PrWatchCheck["status"] = "completed",
): PrWatchCheck {
  return {
    name: "verify",
    workflowName: "CI",
    status,
    conclusion,
    runId: 1001,
    jobId: 2002,
  };
}

function inReviewIssue(): NonNullable<PrMergeReadinessInput["linkage"]["issue"]> {
  return {
    number: 42,
    lifecycleLabels: ["factory:in-review"],
    lifecycleState: "factory:in-review",
    validLifecycleState: true,
    readyEvent: { event: "labeled", label: "factory:ready", actorLogin: "human-operator" },
    readySpecBinding: {
      state: "matched",
      algorithm: "sha256",
      canonicalization: "sfactory-issue-spec-v1",
      currentDigest: "0".repeat(64),
    },
    eventsIncomplete: false,
    confirmation: { state: "stable" },
  };
}

function input(
  overrides: {
    inspection?: PrInspection;
    snapshot?: PrWatchSnapshot;
    metadataConfirmation?: PrMergeReadinessInput["metadataConfirmation"];
    issue?: NonNullable<PrMergeReadinessInput["linkage"]["issue"]>;
  } = {},
): PrMergeReadinessInput {
  return {
    inspection: overrides.inspection ?? inspection({}),
    prState: "open",
    metadataConfirmation: overrides.metadataConfirmation ?? { state: "stable" },
    actions: {
      available: true,
      snapshot: overrides.snapshot ?? { checks: [check("success")], checksIncomplete: false },
    },
    isolation: {
      required: true,
      available: true,
      provider: "docker",
      state: "image-local",
      detail: "configured isolation is available",
    },
    linkage: {
      branchIssue: 42,
      closingIssues: [42],
      issue: overrides.issue ?? inReviewIssue(),
    },
    riskLabel: "risk:high",
  };
}

function missingReview(): PrInspection["review"] {
  return {
    required: true,
    status: "missing",
    warning: true,
    feature: { status: "missing", problems: [] },
    integration: { required: false, status: "not-required", problems: [] },
    problems: [],
  };
}

const fixtureCases = {
  ready: () => input(),
  "blocked-approval-missing": () =>
    input({
      inspection: inspection({ requiredExceptions: ["control-plane"], approved: false }),
    }),
  "indeterminate-checks-missing": () =>
    input({ snapshot: { checks: [], checksIncomplete: false } }),
  "metadata-unstable": () => input({ metadataConfirmation: { state: "changed" } }),
  "required-check-missing": () =>
    input({
      snapshot: {
        checks: [check("success")],
        checksIncomplete: false,
        requiredChecks: [
          {
            context: "required-verify",
            provider: "github-actions",
            providerInspectable: true,
            status: "missing",
            conclusion: null,
          },
        ],
        requiredChecksIncomplete: false,
      },
    }),
  "review-evidence-missing": () => input({ inspection: inspection({ review: missingReview() }) }),
  "specification-binding-missing": () =>
    input({
      issue: {
        ...inReviewIssue(),
        readySpecBinding: {
          state: "missing",
          algorithm: "sha256",
          canonicalization: "sfactory-issue-spec-v1",
          currentDigest: "0".repeat(64),
        },
      },
    }),
} satisfies Record<string, () => PrMergeReadinessInput>;

type FixtureName = keyof typeof fixtureCases;

function envelope(name: FixtureName): Record<string, unknown> {
  return prMergeReadinessJsonEnvelope(assessPrMergeReadiness(fixtureCases[name]())) as Record<
    string,
    unknown
  >;
}

function sortedDifference(left: string[], right: string[]): string[] {
  const rightSet = new Set(right);
  return left.filter((value) => !rightSet.has(value)).sort();
}

function guidanceRows(reference: string): string[][] {
  const start = reference.indexOf("The deterministic guidance mapping is:");
  const end = reference.indexOf(
    "If a renderer encounters an unrecognized future reason code",
    start,
  );
  expect(
    start,
    "docs/cli.md missing merge-readiness guidance table heading",
  ).toBeGreaterThanOrEqual(0);
  expect(end, "docs/cli.md missing merge-readiness guidance table terminator").toBeGreaterThan(
    start,
  );
  return reference
    .slice(start, end)
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

describe("merge-readiness machine contract", () => {
  test("reason contract is a unique sorted tuple with stable metadata for every producible code", () => {
    const codes = PR_MERGE_READINESS_REASON_CONTRACT.map((entry) => entry.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes).toEqual([...codes].sort());
    for (const entry of PR_MERGE_READINESS_REASON_CONTRACT) {
      expect(entry.impact, `${entry.code} impact`).toMatch(/^(blocker|indeterminate|warning)$/);
      expect(entry.category.length, `${entry.code} category`).toBeGreaterThan(0);
      expect(
        PR_MERGE_READINESS_GUIDANCE[entry.code],
        `${entry.code} guidance metadata`,
      ).toBeDefined();
    }
    expect(sortedDifference(Object.keys(PR_MERGE_READINESS_GUIDANCE), codes)).toEqual([]);
    expect(sortedDifference(codes, Object.keys(PR_MERGE_READINESS_GUIDANCE))).toEqual([]);
  });

  test("implementation reason call sites exactly match the source-of-truth contract", () => {
    const source = readFileSync(path.resolve("src/core/pr-merge-readiness.ts"), "utf8");
    const produced = new Set<string>();
    for (const match of source.matchAll(/\breason\(\s*"([^"]+)"/g)) {
      produced.add(match[1]!);
    }
    if (source.includes('missing ? "review-evidence-missing" : "review-evidence-stale"')) {
      produced.add("review-evidence-missing");
      produced.add("review-evidence-stale");
    }
    const contractCodes = PR_MERGE_READINESS_REASON_CONTRACT.map((entry) => entry.code);
    expect(
      sortedDifference(contractCodes, [...produced]),
      "contracted reason codes with no implementation producer",
    ).toEqual([]);
    expect(
      sortedDifference([...produced], contractCodes),
      "implementation-produced reason codes missing from contract",
    ).toEqual([]);
  });

  test("CLI reference documents every reason exactly once with source-of-truth metadata and guidance", () => {
    const reference = readFileSync(path.resolve("docs/cli.md"), "utf8");
    const rows = guidanceRows(reference);
    const documented = rows.map((row) => row[0]?.replaceAll("`", "") ?? "");
    const contractCodes = PR_MERGE_READINESS_REASON_CONTRACT.map((entry) => entry.code);
    const duplicates = documented.filter((code, index) => documented.indexOf(code) !== index);
    expect(
      sortedDifference(contractCodes, documented),
      "reason codes missing from docs/cli.md",
    ).toEqual([]);
    expect(
      sortedDifference(documented, contractCodes),
      "extra reason codes documented in docs/cli.md",
    ).toEqual([]);
    expect([...new Set(duplicates)], "duplicate reason rows in docs/cli.md").toEqual([]);

    const byCode = new Map(PR_MERGE_READINESS_REASON_CONTRACT.map((entry) => [entry.code, entry]));
    for (const row of rows) {
      const code = row[0]?.replaceAll("`", "") as PrMergeReadinessReasonCode;
      const metadata = byCode.get(code);
      expect(metadata, `metadata for documented reason ${code}`).toBeDefined();
      const guidance = PR_MERGE_READINESS_GUIDANCE[code];
      expect(row, `docs/cli.md row shape for ${code}`).toHaveLength(5);
      expect(row[1]?.replaceAll("`", ""), `${code} documented impact`).toBe(metadata?.impact);
      expect(row[2]?.replaceAll("`", ""), `${code} documented category`).toBe(metadata?.category);
      expect(row[3]?.replaceAll("`", ""), `${code} documented guidance kind`).toBe(guidance.kind);
      expect(row[4], `${code} documented guidance text`).toBe(
        `${guidance.summary} ${guidance.nextAction}`,
      );
    }
  });

  test("published schema compiles and its reason enum exactly matches the source contract", () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    const validate = ajv.compile(schema);
    expect(validate).toBeTypeOf("function");
    const schemaCodes = schema.properties?.reasons?.items?.properties?.code?.enum ?? [];
    const contractCodes = PR_MERGE_READINESS_REASON_CONTRACT.map((entry) => entry.code);
    expect(
      schemaCodes,
      `schema reason enum drift: missing ${sortedDifference(contractCodes, schemaCodes).join(", ") || "none"}; extra ${sortedDifference(schemaCodes, contractCodes).join(", ") || "none"}`,
    ).toEqual(contractCodes);
  });

  test("golden fixture set covers required representative envelopes without extra stale fixtures", () => {
    const expected = Object.keys(fixtureCases)
      .map((name) => `${name}.json`)
      .sort();
    const actual = readdirSync(fixtureDirectory)
      .filter((name) => name.endsWith(".json"))
      .sort();
    expect(actual, "merge-readiness golden fixture set").toEqual(expected);
  });

  test.each(Object.keys(fixtureCases) as FixtureName[])(
    "%s golden fixture exactly matches implementation serialization and schema",
    (name) => {
      const serialized = envelope(name);
      const fixturePath = path.join(fixtureDirectory, `${name}.json`);
      const parsed = JSON.parse(readFileSync(fixturePath, "utf8")) as {
        reasons?: Array<{ code: string; impact: string }>;
      };
      expect(
        parsed,
        `golden fixture drift for ${name}; update the implementation, schema, fixture, and docs together`,
      ).toEqual(serialized);
      const ajv = new Ajv2020({ allErrors: true, strict: true });
      const validate = ajv.compile(schema);
      expect(validate(parsed), JSON.stringify(validate.errors)).toBe(true);
      const metadata = new Map(
        PR_MERGE_READINESS_REASON_CONTRACT.map((entry) => [entry.code, entry]),
      );
      for (const reason of parsed.reasons ?? []) {
        expect(
          metadata.get(reason.code as PrMergeReadinessReasonCode)?.impact,
          `${name} impact metadata for ${reason.code}`,
        ).toBe(reason.impact);
      }
    },
  );

  test("canonical CLI reference embeds the current indeterminate golden envelope and explains extension policy", () => {
    const reference = readFileSync(path.resolve("docs/cli.md"), "utf8");
    const examples = [...reference.matchAll(/```json\n([\s\S]*?)```/g)]
      .map((match) => match[1]!.trim())
      .filter((block) => block.includes('"type": "sfactory.pr-merge-readiness"'));
    expect(examples, "docs/cli.md merge-readiness JSON envelope examples").toHaveLength(1);
    expect(JSON.parse(examples[0]!)).toEqual(envelope("indeterminate-checks-missing"));
    for (const text of [
      "assets/schema/pr-merge-readiness.schema.json",
      "Required machine-contract fields",
      "additive optional",
      "Other `sfactory.*` envelopes",
    ]) {
      expect(reference, `docs/cli.md missing contract-policy text: ${text}`).toContain(text);
    }
  });
});
