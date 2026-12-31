import { describe, expect, test } from "vitest";
import {
  compactPrInspection,
  compactPrWatchOutcome,
  PR_COMPACT_SAMPLE_LIMIT,
} from "../../src/core/pr-machine-output.js";
import type { PrInspection } from "../../src/core/pr-inspection.js";
import type {
  PrWatchCheck,
  PrWatchOutcome,
  PrWatchRequiredCheck,
} from "../../src/core/pr-watch.js";

const HEAD_SHA = "a".repeat(40);
const BASE_SHA = "b".repeat(40);

function inspectionFixture(
  files: Array<{ filename: string; previousFilename?: string }>,
): PrInspection {
  const controlPlanePaths = [
    ".github/workflows/ci.yml",
    ...Array.from({ length: 30 }, (_, index) => `.github/workflows/generated-${index}.yml`),
  ];
  return {
    number: 55,
    title: "fixture pull request",
    authorLogin: "factory-agent",
    headRefName: "feature",
    headRefOid: HEAD_SHA,
    baseRefName: "main",
    baseRefOid: BASE_SHA,
    merged: false,
    files,
    filesIncomplete: true,
    changedFiles: 150,
    trust: {
      checkoutPolicy: "trusted-authors",
      authorTrusted: true,
      listedAuthorTrusted: true,
      requiresHostExecutionApproval: false,
      requiresUntrustedException: false,
    },
    controlPlane: {
      paths: controlPlanePaths,
      categories: {
        "ci-and-agent": controlPlanePaths,
        "build-and-dependency": ["package.json"],
        "repo-config": [],
      },
      requiresException: true,
    },
    risk: {
      highRisk: true,
      matches: [
        {
          pattern: "src/core/**",
          paths: Array.from({ length: 30 }, (_, index) => `src/core/file-${index}.ts`),
        },
      ],
      executionSensitive: [
        {
          path: "package.json",
          reason: "package scripts or dependency metadata can execute during install/build",
        },
        ...Array.from({ length: 30 }, (_, index) => ({
          path: `scripts/tool-${index}.mjs`,
          reason: "project scripts commonly execute during build or verification",
        })),
      ],
      effectiveHighRisk: true,
    },
    approval: {
      requiredExceptions: ["control-plane"],
      approved: false,
      problems: ["missing approval"],
      escalation: { matched: false, problems: [] },
    },
    review: {
      required: true,
      status: "missing",
      warning: true,
      feature: {
        status: "missing",
        problems: ["no review evidence matches the current PR head and merge-base"],
      },
      integration: {
        required: false,
        status: "not-required",
        problems: [],
      },
      problems: ["no review evidence matches the current PR head and merge-base"],
    },
  };
}

function check(
  name: string,
  conclusion: PrWatchCheck["conclusion"],
  status: PrWatchCheck["status"] = "completed",
): PrWatchCheck {
  return {
    name,
    workflowName: "CI",
    status,
    conclusion,
    runId: 101,
    jobId: 202,
    url: `https://github.com/example/repo/actions/runs/101/job/${name}`,
  };
}

function requiredCheck(
  context: string,
  provider: PrWatchRequiredCheck["provider"],
  providerInspectable: boolean,
  conclusion: PrWatchRequiredCheck["conclusion"] = "success",
): PrWatchRequiredCheck {
  return {
    context,
    provider,
    providerInspectable,
    status: "completed",
    conclusion,
    url: `https://example.com/checks/${context}`,
  };
}

describe("compact PR inspection machine output", () => {
  test("bounds file-derived arrays while preserving exact decision data", () => {
    const files = [
      { filename: "src/unrelated.ts" },
      { filename: ".github/workflows/ci.yml" },
      { filename: "package.json" },
      { filename: "src/core/guard.ts" },
      ...Array.from({ length: 60 }, (_, index) => ({ filename: `src/filler-${index}.ts` })),
    ];
    const compact = compactPrInspection(inspectionFixture(files));

    expect(compact.detail).toBe("compact");
    expect(compact).not.toHaveProperty("files");
    expect(compact.fileCount).toBe(150);
    expect(compact.observedFileCount).toBe(files.length);
    expect(compact.filesIncomplete).toBe(true);
    expect(compact.headRefOid).toBe(HEAD_SHA);
    expect(compact.baseRefOid).toBe(BASE_SHA);
    expect(compact.trust.authorTrusted).toBe(true);
    expect(compact.approval).toMatchObject({
      approved: false,
      requiredExceptions: ["control-plane"],
    });
    expect(compact.relevantPaths.length).toBeLessThanOrEqual(PR_COMPACT_SAMPLE_LIMIT);
    for (const relevant of [".github/workflows/ci.yml", "package.json", "src/core/guard.ts"]) {
      expect(compact.relevantPaths).toContain(relevant);
      expect(compact.relevantPaths.indexOf(relevant)).toBeLessThan(
        compact.relevantPaths.indexOf("src/filler-0.ts"),
      );
    }
    expect(compact.controlPlane.pathCount).toBe(31);
    expect(compact.controlPlane.paths.length).toBeLessThanOrEqual(PR_COMPACT_SAMPLE_LIMIT);
    expect(compact.controlPlane.categories["ci-and-agent"].count).toBe(31);
    expect(compact.controlPlane.categories["ci-and-agent"].paths.length).toBeLessThanOrEqual(
      PR_COMPACT_SAMPLE_LIMIT,
    );
    expect(compact.risk.matches[0]?.pathCount).toBe(30);
    expect(compact.risk.matches[0]?.paths.length).toBeLessThanOrEqual(PR_COMPACT_SAMPLE_LIMIT);
    expect(compact.risk.executionSensitiveCount).toBe(31);
    expect(compact.risk.executionSensitive.length).toBeLessThanOrEqual(PR_COMPACT_SAMPLE_LIMIT);
  });

  test("does not present an observed prefix as an exact file count when metadata is incomplete", () => {
    const inspection = inspectionFixture(
      Array.from({ length: 30 }, (_, index) => ({
        filename: `src/file-${index}.ts`,
      })),
    );
    delete inspection.changedFiles;
    const compact = compactPrInspection(inspection);
    expect(compact.fileCount).toBeNull();
    expect(compact.observedFileCount).toBe(30);
    expect(compact.filesIncomplete).toBe(true);
  });

  test("serialized compact inspection size does not grow linearly with changed-file count", () => {
    const files = (count: number) => [
      { filename: ".github/workflows/ci.yml" },
      { filename: "package.json" },
      ...Array.from({ length: count }, (_, index) => ({ filename: `src/filler-${index}.ts` })),
    ];
    const small = JSON.stringify(compactPrInspection(inspectionFixture(files(20))));
    const large = JSON.stringify(compactPrInspection(inspectionFixture(files(2000))));
    expect(large.length - small.length).toBeLessThan(100);
  });

  test("includes rename sources in the bounded relevant-path sample", () => {
    const compact = compactPrInspection(
      inspectionFixture([{ filename: "src/new.ts", previousFilename: "src/old.ts" }]),
    );
    expect(compact.relevantPaths).toEqual(["src/new.ts", "src/old.ts"]);
  });
});

describe("compact PR watch machine output", () => {
  test("prioritizes non-success and externally significant checks with exact counts", () => {
    const successful = Array.from({ length: 40 }, (_, index) =>
      check(`success-${index}`, "success"),
    );
    const failing = check("failure-late", "failure");
    const required = [
      requiredCheck("actions-required", "github-actions", true),
      requiredCheck("external-required", "external", false, "failure"),
    ];
    const outcome: PrWatchOutcome = {
      checks: [...successful, failing],
      checksIncomplete: true,
      requiredChecks: required,
      requiredChecksIncomplete: true,
      status: "completed",
      conclusion: "failure",
      timedOut: false,
      elapsedSeconds: 12.5,
    };

    const compact = compactPrWatchOutcome(outcome);
    expect(compact.detail).toBe("compact");
    expect(compact.checksIncomplete).toBe(true);
    expect(compact.requiredChecksIncomplete).toBe(true);
    expect(compact.checkCount).toBe(41);
    expect(compact.checks.length).toBeLessThanOrEqual(PR_COMPACT_SAMPLE_LIMIT);
    expect(compact.checks[0]?.name).toBe("failure-late");
    expect(compact.omittedCheckCount).toBe(41 - compact.checks.length);
    expect(compact.checkCounts.byConclusion).toMatchObject({ success: 40, failure: 1 });
    expect(compact.checkCounts.nonSuccess).toBe(1);
    expect(compact.requiredCheckCount).toBe(2);
    expect(compact.requiredChecks[0]?.context).toBe("external-required");
    expect(compact.requiredCheckCounts.byProvider).toEqual({ "github-actions": 1, external: 1 });
    expect(compact.requiredCheckCounts.providerInspectable).toEqual({
      inspectable: 1,
      notInspectable: 1,
    });
    expect(compact.requiredCheckCounts.nonSuccess).toBe(1);
  });

  test("serialized compact watch size does not grow linearly with check count", () => {
    const outcome = (count: number): PrWatchOutcome => ({
      checks: [
        ...Array.from({ length: count }, (_, index) => check(`success-${index}`, "success")),
        check("failure-late", "failure"),
      ],
      checksIncomplete: false,
      requiredChecks: [],
      requiredChecksIncomplete: false,
      status: "completed",
      conclusion: "failure",
      timedOut: false,
      elapsedSeconds: 1,
    });
    const small = JSON.stringify(compactPrWatchOutcome(outcome(20)));
    const large = JSON.stringify(compactPrWatchOutcome(outcome(2000)));
    expect(large.length - small.length).toBeLessThan(100);
  });

  test("bounds large required-check samples without dropping completeness flags", () => {
    const required = Array.from({ length: 45 }, (_, index) =>
      requiredCheck(`required-${index}`, "github-actions", true),
    );
    const compact = compactPrWatchOutcome({
      checks: [],
      checksIncomplete: false,
      requiredChecks: required,
      requiredChecksIncomplete: true,
      status: "missing",
      conclusion: "indeterminate",
      timedOut: false,
      elapsedSeconds: 0,
    });

    expect(compact.requiredCheckCount).toBe(45);
    expect(compact.requiredChecks).toHaveLength(PR_COMPACT_SAMPLE_LIMIT);
    expect(compact.omittedRequiredCheckCount).toBe(45 - PR_COMPACT_SAMPLE_LIMIT);
    expect(compact.requiredChecksIncomplete).toBe(true);
  });
});
