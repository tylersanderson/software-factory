import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { writePrApprovalArtifact } from "../../src/core/pr-approvals.js";
import { createIssueWorktree, createPrWorktree } from "../../src/core/worktree.js";
import {
  expectCliFailure,
  expectCliJsonFailure,
  expectCliSuccess,
  parseCliJson,
  runCli,
} from "../helpers/cli.js";
import { fakeGhPrHandler } from "../helpers/fake-gh-scripts.js";
import { fakeGitHubApi } from "../helpers/fake-github-api.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function approvePrHead(repo: string, prNumber: number): void {
  const oid = git(repo, ["rev-parse", "HEAD"]).trim();
  writePrApprovalArtifact(repo, {
    repository: "example/repo",
    prNumber,
    headRefOid: oid,
    baseRefOid: oid,
    exceptionKinds: ["untrusted"],
    approvedBy: "human-operator",
  });
}

describe("worktree list", () => {
  test("reports an empty registration set in human and JSON output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const human = runCli(["worktree", "list"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("No factory worktrees are registered");

    const json = parseCliJson<{ type: string; worktrees: unknown[] }>(
      runCli(["worktree", "list", "--json"], repo),
    );
    expect(json.type).toBe("sfactory.worktree-list");
    expect(json.worktrees).toEqual([]);
  });

  test("lists issue worktrees with branch, port, preparation, and dirty state", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "42", "mobile drawer", "feat");

    const json = parseCliJson<{
      worktrees: {
        kind: string;
        number: number;
        branch?: string;
        port: number;
        exists: boolean;
        dirty: boolean;
        preparation: string;
      }[];
    }>(runCli(["worktree", "list", "--json"], repo));
    expect(json.worktrees).toHaveLength(1);
    const entry = json.worktrees[0]!;
    expect(entry.kind).toBe("issue");
    expect(entry.number).toBe(42);
    expect(entry.branch).toBe(created.branch);
    expect(entry.port).toBe(created.port);
    expect(entry.exists).toBe(true);
    expect(entry.dirty).toBe(false);
    expect(entry.preparation).toBe("complete");

    const human = runCli(["worktree", "list"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("issue #42");
    expect(human.stdout).toContain(`port ${created.port}`);
    expect(human.stdout).not.toContain("[dirty]");

    writeFileSync(path.join(created.path, "dirty.txt"), "dirty\n");
    const dirtyJson = parseCliJson<{ worktrees: { dirty: boolean }[] }>(
      runCli(["worktree", "list", "--json"], repo),
    );
    expect(dirtyJson.worktrees[0]!.dirty).toBe(true);
    const dirtyHuman = runCli(["worktree", "list"], repo);
    expectCliSuccess(dirtyHuman);
    expect(dirtyHuman.stdout).toContain("dirty");
  });

  test("lists PR worktrees after issue worktrees with detached branch evidence", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    createIssueWorktree(repo, "7", "sample", "feat");
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    try {
      approvePrHead(repo, 55);
      const created = createPrWorktree(repo, "55");
      expect(existsSync(created.path)).toBe(true);
    } finally {
      restore();
    }

    const json = parseCliJson<{
      worktrees: { kind: string; number: number; preparation: string }[];
    }>(runCli(["worktree", "list", "--json"], repo));
    expect(json.worktrees.map((entry) => `${entry.kind}-${entry.number}`)).toEqual([
      "issue-7",
      "pr-55",
    ]);
    const human = runCli(["worktree", "list"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("pr #55");
    expect(human.stdout.indexOf("issue #7")).toBeLessThan(human.stdout.indexOf("pr #55"));
  });
});

function fakeIssueListHandler(issues: unknown[]): string {
  return `const args = process.argv.slice(2);
if (args[0] !== "list") {
  console.error("unexpected gh issue invocation: " + args.join(" "));
  process.exit(1);
}
const issues = ${JSON.stringify(issues)};
function valueAfter(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}
function fail(message) {
  console.error(message + ": " + args.join(" "));
  process.exit(1);
}
function labelNames(issue) {
  return (issue.labels || []).flatMap((label) => (label && typeof label.name === "string" ? [label.name] : []));
}
let rows = issues.slice();
const search = valueAfter("--search");
if (search) {
  if (!search.includes("sort:created-desc")) fail("missing created-desc sort");
  const labelPattern = /(?:^|\\s)label:([^\\s]+)/g;
  const labelGroups = [];
  let match;
  while ((match = labelPattern.exec(search)) !== null) {
    labelGroups.push(
      match[1].split(",").map((part) => part.replace(/^"|"$/g, "")),
    );
  }
  if (labelGroups.length === 0) fail("missing lifecycle label query");
  rows = rows.filter((issue) => {
    const names = labelNames(issue);
    return labelGroups.every((alternatives) =>
      alternatives.some((label) => names.includes(label)),
    );
  });
}
const labelFilter = valueAfter("--label");
if (labelFilter) {
  rows = rows.filter((issue) => labelNames(issue).includes(labelFilter));
}
const limit = Number(valueAfter("--limit") || "50");
rows = rows.slice(0, limit);
console.log(JSON.stringify(rows));`;
}

describe("issue list", () => {
  const issues = [
    {
      number: 99,
      title: "Newer unrelated issue",
      state: "open",
      labels: [],
      updatedAt: "2026-01-05T00:00:00Z",
    },
    {
      number: 78,
      title: "In-review work item",
      state: "open",
      labels: [{ name: "factory:in-review" }],
      updatedAt: "2026-01-04T00:00:00Z",
    },
    {
      number: 34,
      title: "Ready work item",
      state: "open",
      labels: [{ name: "factory:ready" }, { name: "bug" }],
      updatedAt: "2026-01-02T00:00:00Z",
    },
    {
      number: 12,
      title: "Draft work item",
      state: "open",
      labels: [{ name: "factory:draft" }],
      updatedAt: "2026-01-01T00:00:00Z",
    },
  ];

  test("lists lifecycle-labeled issues in human output and omits unlabeled issues", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { issue: fakeIssueListHandler(issues) });
    try {
      const result = runCli(["issue", "list"], repo);
      expectCliSuccess(result);
      expect(result.stdout).toContain("#12");
      expect(result.stdout).toContain("factory:draft");
      expect(result.stdout).toContain("#34");
      expect(result.stdout).toContain("factory:ready");
      expect(result.stdout).toContain("#78");
      expect(result.stdout).toContain("factory:in-review");
      expect(result.stdout).toContain("Draft work item");
      expect(result.stdout).not.toContain("Newer unrelated issue");
      const invocation = restore
        .invocations()
        .find((entry) => entry.argv[0] === "list" || entry.argv.includes("list"));
      expect(invocation).toBeDefined();
      const searchIndex = invocation!.argv.indexOf("--search");
      expect(searchIndex).toBeGreaterThanOrEqual(0);
      expect(invocation!.argv[searchIndex + 1]).toBe(
        'label:"factory:draft","factory:ready","factory:in-progress","factory:in-review","factory:needs-human","factory:failed" sort:created-desc',
      );
      expect(invocation!.argv).not.toContain("--label");
    } finally {
      restore();
    }
  });

  test("emits machine-readable issue rows with lifecycle classification", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { issue: fakeIssueListHandler(issues) });
    try {
      const json = parseCliJson<{
        type: string;
        issues: {
          number: number;
          lifecycle?: string;
          lifecycleLabels?: string[];
          lifecycleConflict?: boolean;
          labels: string[];
        }[];
      }>(runCli(["issue", "list", "--json"], repo));
      expect(json.type).toBe("sfactory.issue-list");
      expect(json.issues).toHaveLength(3);
      expect(json.issues[0]).toMatchObject({
        number: 78,
        lifecycle: "factory:in-review",
        lifecycleLabels: ["factory:in-review"],
        lifecycleConflict: false,
      });
      expect(json.issues[1]).toMatchObject({
        number: 34,
        lifecycle: "factory:ready",
        lifecycleLabels: ["factory:ready"],
        lifecycleConflict: false,
      });
      expect(json.issues[2]).toMatchObject({
        number: 12,
        lifecycle: "factory:draft",
        lifecycleLabels: ["factory:draft"],
        lifecycleConflict: false,
      });
      expect(json.issues[1]!.labels).toContain("bug");
    } finally {
      restore();
    }
  });

  test("marks multiple lifecycle labels as conflicting in human and JSON output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const conflictingIssues = [
      {
        number: 91,
        title: "Conflicting lifecycle item",
        state: "open",
        labels: [{ name: "factory:draft" }, { name: "factory:ready" }, { name: "bug" }],
        updatedAt: "2026-01-06T00:00:00Z",
      },
    ];
    const restore = installFakeGh(repo, { issue: fakeIssueListHandler(conflictingIssues) });
    try {
      const human = runCli(["issue", "list"], repo);
      expectCliSuccess(human);
      const conflictLine = human.stdout.split(/\r?\n/).find((line) => line.startsWith("#91"));
      expect(conflictLine).toBeDefined();
      expect(conflictLine).toContain("conflicting");
      expect(conflictLine).toContain("factory:draft");
      expect(conflictLine).toContain("factory:ready");

      const json = parseCliJson<{
        issues: {
          number: number;
          title: string;
          state: string;
          lifecycle?: string;
          lifecycleLabels?: string[];
          lifecycleConflict?: boolean;
          labels: string[];
          updatedAt?: string;
        }[];
      }>(runCli(["issue", "list", "--json"], repo));
      expect(json.issues).toHaveLength(1);
      expect(json.issues[0]).toMatchObject({
        number: 91,
        title: "Conflicting lifecycle item",
        state: "open",
        lifecycle: "factory:draft",
        lifecycleLabels: ["factory:draft", "factory:ready"],
        lifecycleConflict: true,
        updatedAt: "2026-01-06T00:00:00Z",
      });
      expect(json.issues[0]!.labels).toEqual(["factory:draft", "factory:ready", "bug"]);
    } finally {
      restore();
    }
  });

  test("applies lifecycle filtering before the result limit", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { issue: fakeIssueListHandler(issues) });
    try {
      const json = parseCliJson<{ issues: { number: number }[] }>(
        runCli(["issue", "list", "--json", "--limit", "2"], repo),
      );
      expect(json.issues.map((issue) => issue.number)).toEqual([78, 34]);
      const invocation = restore
        .invocations()
        .find((entry) => entry.argv[0] === "list" || entry.argv.includes("list"));
      expect(invocation).toBeDefined();
      const limitIndex = invocation!.argv.indexOf("--limit");
      expect(limitIndex).toBeGreaterThanOrEqual(0);
      expect(invocation!.argv[limitIndex + 1]).toBe("2");
      expect(invocation!.argv).toContain("--search");
    } finally {
      restore();
    }
  });

  test("passes --state through as a label filter and includes unlabeled matches", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, {
      issue: `const fs = require("node:fs");
const args = process.argv.slice(2);
if (!args.includes("--label") || !args.includes("factory:ready")) {
  console.error("missing label filter: " + args.join(" "));
  process.exit(1);
}
console.log(JSON.stringify([{ number: 34, title: "Filtered", state: "open", labels: [] }]));`,
    });
    try {
      const json = parseCliJson<{ issues: { number: number; lifecycle?: string }[] }>(
        runCli(["issue", "list", "--state", "factory:ready", "--json"], repo),
      );
      expect(json.issues).toHaveLength(1);
      expect(json.issues[0]!.number).toBe(34);
    } finally {
      restore();
    }
  });

  test("reports the empty state distinctly", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { issue: fakeIssueListHandler([]) });
    try {
      const result = runCli(["issue", "list"], repo);
      expectCliSuccess(result);
      expect(result.stdout).toContain("No issues with factory lifecycle labels found.");
    } finally {
      restore();
    }
  });

  test("rejects invalid --state and out-of-range --limit values", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliFailure(runCli(["issue", "list", "--state", "bug"], repo), "CLI_USAGE");
    expectCliFailure(runCli(["issue", "list", "--limit", "1001"], repo), "CLI_USAGE");
    expectCliFailure(runCli(["issue", "list", "--limit", "0"], repo), "INVALID_INPUT");
    expectCliFailure(runCli(["issue", "list", "--limit", "abc"], repo), "INVALID_INPUT");
  });

  test("fails with GITHUB_API_ERROR when gh fails or returns garbage", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    let restore = installFakeGh(repo, {
      issue: 'console.error("boom");\nprocess.exit(1);',
    });
    try {
      expectCliFailure(runCli(["issue", "list"], repo), "GITHUB_API_ERROR");
    } finally {
      restore();
    }
    restore = installFakeGh(repo, { issue: 'console.log("not json");' });
    try {
      expectCliFailure(runCli(["issue", "list"], repo), "GITHUB_API_ERROR");
    } finally {
      restore();
    }
  });
});

describe("pr approvals", () => {
  test("reports the empty approval state in human and JSON output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const human = runCli(["pr", "approvals", "list"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("No local PR approval artifacts exist.");

    const json = parseCliJson<{ type: string; approvals: unknown[] }>(
      runCli(["pr", "approvals", "list", "--json"], repo),
    );
    expect(json.type).toBe("sfactory.pr-approval-list");
    expect(json.approvals).toEqual([]);
  });

  test("lists artifact details and malformed files", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    approvePrHead(repo, 55);
    const approvalsDir = path.join(repo, ".factory", "approvals");
    mkdirSync(approvalsDir, { recursive: true });
    writeFileSync(path.join(approvalsDir, "broken.json"), "{not valid\n");

    const human = runCli(["pr", "approvals", "list"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("PR #55");
    expect(human.stdout).toContain("untrusted");
    expect(human.stdout).toContain("human-operator");
    expect(human.stdout).toContain("malformed");
    expect(human.stdout).toContain("proof-of-intent");

    const json = parseCliJson<{
      approvals: {
        file: string;
        prNumber?: number;
        exceptionKinds?: string[];
        malformed?: string;
      }[];
    }>(runCli(["pr", "approvals", "list", "--json"], repo));
    const valid = json.approvals.find((entry) => entry.prNumber === 55);
    expect(valid).toBeDefined();
    expect(valid!.exceptionKinds).toEqual(["untrusted"]);
    const malformed = json.approvals.find((entry) => entry.malformed !== undefined);
    expect(malformed).toBeDefined();
  });

  test("revoke removes matching artifacts and reports missing ones distinctly", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    approvePrHead(repo, 55);

    const human = runCli(["pr", "approvals", "revoke", "55"], repo);
    expectCliSuccess(human);
    expect(human.stdout).toContain("Revoked 1 approval artifact(s) for PR #55");

    const after = runCli(["pr", "approvals", "list"], repo);
    expectCliSuccess(after);
    expect(after.stdout).toContain("No local PR approval artifacts exist.");

    const missing = runCli(["pr", "approvals", "revoke", "55"], repo);
    expectCliSuccess(missing);
    expect(missing.stdout).toContain("No approval artifacts found for PR #55.");
  });

  test("revoke emits machine-readable removal evidence", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    approvePrHead(repo, 55);
    const json = parseCliJson<{
      type: string;
      pr: { number: number };
      removed: string[];
      kept: number;
    }>(runCli(["pr", "approvals", "revoke", "55", "--json"], repo));
    expect(json.type).toBe("sfactory.pr-approval-revoke");
    expect(json.pr.number).toBe(55);
    expect(json.removed).toHaveLength(1);
    expect(json.kept).toBe(0);
  });
});

function fakeLabelListHandler(labels: unknown[]): string {
  return `const args = process.argv.slice(2);
if (args[0] === "list") {
  console.log(JSON.stringify(${JSON.stringify(labels)}));
  process.exit(0);
}
console.error("unexpected gh label invocation: " + args.join(" "));
process.exit(1);`;
}

const matchingLabels = [
  { name: "bug", color: "d73a4a", description: "Something isn't working" },
  { name: "enhancement", color: "a2eeef", description: "New feature or request" },
  {
    name: "maintenance",
    color: "6e7781",
    description: "Bounded maintenance, dependency, CI, or documentation upkeep",
  },
  {
    name: "factory:draft",
    color: "c5def5",
    description: "Idea or draft issue that needs specification refinement",
  },
  {
    name: "factory:ready",
    color: "0e8a16",
    description: "Specification is ready for Software Factory implementation",
  },
  {
    name: "factory:in-progress",
    color: "fbca04",
    description: "A Software Factory implementation session is actively working on this issue",
  },
  {
    name: "factory:in-review",
    color: "1d76db",
    description: "Implementation PR is open and waiting for human review",
  },
  {
    name: "factory:needs-human",
    color: "d93f0b",
    description: "Factory work is blocked and needs human input or decision",
  },
  {
    name: "factory:failed",
    color: "b91c1c",
    description:
      "Automated factory workflow failed; reset to factory:draft before re-entering the lifecycle",
  },
  {
    name: "risk:high",
    color: "b60205",
    description: "Touches configured high-risk paths and requires explicit human review",
  },
];

describe("labels check", () => {
  test("passes when every factory label exists with matching metadata", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { label: fakeLabelListHandler(matchingLabels) });
    try {
      const result = runCli(["labels", "check"], repo);
      expectCliSuccess(result);
      expect(result.stdout).toContain("ok factory:ready");
      expect(result.stdout).toContain(
        "All factory labels exist; lifecycle and risk labels match factory colors and descriptions.",
      );
    } finally {
      restore();
    }
  });

  test("reports missing and drifted labels with a nonzero exit and sync guidance", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const drifted = matchingLabels
      .filter((label) => label.name !== "factory:needs-human")
      .map((label) =>
        label.name === "bug" ? { ...label, color: "ffffff", description: "custom" } : label,
      );
    const restore = installFakeGh(repo, { label: fakeLabelListHandler(drifted) });
    try {
      const result = runCli(["labels", "check"], repo);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain("ok bug");
      expect(result.stdout).not.toContain("drifted bug");
      expect(result.stdout).toContain("missing factory:needs-human");
      expect(result.stdout).toContain("labels sync");

      const jsonResult = runCli(["labels", "check", "--json"], repo);
      expect(jsonResult.status).toBe(1);
      const json = JSON.parse(jsonResult.stdout) as {
        type: string;
        ok: boolean;
        labels: {
          name: string;
          state: string;
          expectedColor?: string;
          actualColor?: string;
        }[];
      };
      expect(json.type).toBe("sfactory.labels-check");
      expect(json.ok).toBe(false);
      const bug = json.labels.find((label) => label.name === "bug")!;
      expect(bug.state).toBe("present");
      expect(bug.expectedColor).toBeUndefined();
      expect(json.labels.find((label) => label.name === "factory:needs-human")!.state).toBe(
        "missing",
      );

      const strictTypes = runCli(["labels", "check", "--include-type-labels"], repo);
      expect(strictTypes.status).toBe(1);
      expect(strictTypes.stdout).toContain("drifted bug");
      const strictJsonResult = runCli(["labels", "check", "--json", "--include-type-labels"], repo);
      const strictJson = JSON.parse(strictJsonResult.stdout) as {
        labels: { name: string; state: string; expectedColor?: string; actualColor?: string }[];
      };
      const strictBug = strictJson.labels.find((label) => label.name === "bug")!;
      expect(strictBug.state).toBe("drifted");
      expect(strictBug.expectedColor).toBe("d73a4a");
      expect(strictBug.actualColor).toBe("ffffff");
    } finally {
      restore();
    }
  });

  test("reports unknown remote state without throwing", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { label: "process.exit(1);" });
    try {
      const result = runCli(["labels", "check"], repo);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("remote label state unknown");
      expect(result.stdout).toBe("");
      expectCliJsonFailure(runCli(["labels", "check", "--json"], repo), "GITHUB_API_ERROR");
    } finally {
      restore();
    }
  });
});

describe("labels sync", () => {
  test("dry-run reports planned sync actions without mutating", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const partial = matchingLabels.filter((label) => label.name !== "factory:ready");
    const restore = installFakeGh(repo, { label: fakeLabelListHandler(partial) });
    try {
      const result = runCli(["labels", "sync", "--dry-run"], repo);
      expectCliSuccess(result);
      expect(result.stdout).toContain("would sync factory:ready");
      expect(result.stdout).toContain("ok bug");
    } finally {
      restore();
    }
  });

  test("sync creates missing labels and force-updates drifted ones", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const drifted = matchingLabels
      .filter((label) => label.name !== "factory:ready")
      .map((label) => (label.name === "bug" ? { ...label, color: "ffffff" } : label));
    const restore = installFakeGh(repo, {
      label: `const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "list") {
  console.log(JSON.stringify(${JSON.stringify(drifted)}));
  process.exit(0);
}
if (args[0] === "create") {
  console.log("[]");
  process.exit(0);
}
console.error("unexpected: " + args.join(" "));
process.exit(1);`,
    });
    try {
      const result = runCli(["labels", "sync"], repo);
      expectCliSuccess(result);
      expect(result.stdout).toContain("sync factory:ready");
      expect(result.stdout).toContain("ok bug");
      expect(result.stdout).not.toContain("sync bug (color/description drift)");
      expect(result.stdout).toContain("ok enhancement");

      const strictTypes = runCli(["labels", "sync", "--include-type-labels"], repo);
      expectCliSuccess(strictTypes);
      expect(strictTypes.stdout).toContain("sync bug (color/description drift)");

      const creations = restore
        .invocations()
        .filter((entry) => entry.argv[0] === "create")
        .map((entry) => entry.argv[1]);
      expect(creations).toContain("factory:ready");
      expect(creations).toContain("bug");
      expect(creations).not.toContain("enhancement");
      const firstSyncBugIndex = creations.indexOf("bug");
      expect(firstSyncBugIndex).toBeGreaterThan(creations.indexOf("factory:ready"));
      const forced = restore
        .invocations()
        .filter((entry) => entry.argv[0] === "create")
        .every((entry) => entry.argv.includes("--force"));
      expect(forced).toBe(true);
    } finally {
      restore();
    }
  });

  test("sync json output exposes the action list", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { label: fakeLabelListHandler(matchingLabels) });
    try {
      const json = parseCliJson<{ type: string; ok: boolean; actions: string[] }>(
        runCli(["labels", "sync", "--json"], repo),
      );
      expect(json.type).toBe("sfactory.labels-sync");
      expect(json.ok).toBe(true);
      expect(json.actions.every((action) => action.startsWith("ok "))).toBe(true);
    } finally {
      restore();
    }
  });

  test("non-dry-run sync fails structured when remote state is unknown", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { label: "process.exit(1);" });
    try {
      expectCliFailure(runCli(["labels", "sync"], repo), "GITHUB_API_ERROR");
      const dryRun = runCli(["labels", "sync", "--dry-run"], repo);
      expect(dryRun.status).toBe(1);
      expect(dryRun.stdout).toBe("");
      expect(dryRun.stderr).toContain("remote label state unknown");
      expectCliJsonFailure(
        runCli(["labels", "sync", "--dry-run", "--json"], repo),
        "GITHUB_API_ERROR",
      );
    } finally {
      restore();
    }
  });
});

describe("issue overlap", () => {
  const hints = (paths: string[]) =>
    `\`\`\`factory-retrieval-hints\n${JSON.stringify({ affectedPaths: paths })}\n\`\`\`\n`;
  const listed = [
    {
      number: 42,
      title: "Target",
      state: "open",
      labels: [{ name: "factory:ready" }],
      body: hints(["src/a.ts", ".factory/context.md", "src/c.ts"]),
    },
    {
      number: 8,
      title: "Hint overlap",
      state: "open",
      labels: [{ name: "factory:ready" }],
      body: hints(["src/a.ts", ".factory/context.md"]),
    },
    {
      number: 9,
      title: "Branch overlap",
      state: "open",
      labels: [{ name: "factory:in-progress" }],
      body: "no hints here",
    },
    {
      number: 10,
      title: "PR overlap",
      state: "open",
      labels: [{ name: "factory:in-review" }],
      body: "```factory-retrieval-hints\n{broken\n```",
    },
    {
      number: 11,
      title: "Unrelated",
      state: "open",
      labels: [{ name: "factory:ready" }],
      body: hints(["docs/x.md"]),
    },
  ];

  function setup() {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["checkout", "-q", "-b", "feat/issue-9-branch-work"]);
    writeFileSync(path.join(repo, "src-a.txt"), "x");
    mkdirSync(path.join(repo, "src"), { recursive: true });
    writeFileSync(path.join(repo, "src", "a.ts"), "x");
    git(repo, ["add", "src"]);
    git(repo, ["commit", "-qm", "branch work"]);
    git(repo, ["checkout", "-q", "-"]);
    const restore = installFakeGh(repo, {
      issue: fakeIssueListHandler(listed),
      api: fakeGitHubApi({
        issues: [{ number: 42, title: "Target", body: listed[0]!.body, labels: ["factory:ready"] }],
        legacyIssueNumber: 42,
        pulls: [
          {
            number: 80,
            body: "Closes #10",
            headRef: "feat/other",
            files: ["src/c.ts", "src/a.ts"],
          },
        ],
      }),
    });
    return { repo, restore };
  }

  test("reports exact paths, evidence, confidence, derived surfaces, and warnings", () => {
    const { repo, restore } = setup();
    try {
      const json = parseCliJson<{
        type: string;
        advisory: boolean;
        comparedIssues: number[];
        warnings: string[];
        overlaps: {
          issue: number;
          lifecycle: string;
          confidence: string;
          derivedOnly: boolean;
          paths: {
            path: string;
            confidence: string;
            derivedSurface: boolean;
            targetEvidence: { source: string; ref?: string }[];
            otherEvidence: { source: string; ref?: string }[];
          }[];
        }[];
      }>(runCli(["issue", "overlap", "42", "--json"], repo));
      expect(json.type).toBe("sfactory.issue-overlap");
      expect(json.advisory).toBe(true);
      expect(json.comparedIssues).toEqual([8, 9, 10, 11]);
      const byIssue = Object.fromEntries(json.overlaps.map((item) => [item.issue, item]));
      expect(Object.keys(byIssue).sort()).toEqual(["10", "8", "9"]);

      expect(byIssue[8]).toMatchObject({ lifecycle: "factory:ready", confidence: "hint-only" });
      expect(
        byIssue[8]!.paths.map((item) => [item.path, item.confidence, item.derivedSurface]),
      ).toEqual([
        [".factory/context.md", "derived", true],
        ["src/a.ts", "hint-only", false],
      ]);

      expect(byIssue[9]).toMatchObject({
        lifecycle: "factory:in-progress",
        confidence: "likely",
      });
      expect(byIssue[9]!.paths).toHaveLength(1);
      expect(byIssue[9]!.paths[0]!.otherEvidence).toEqual([
        { source: "branch", ref: "feat/issue-9-branch-work" },
      ]);

      expect(byIssue[10]).toMatchObject({ lifecycle: "factory:in-review", confidence: "likely" });
      expect(byIssue[10]!.paths.map((item) => item.path)).toEqual(["src/a.ts", "src/c.ts"]);
      expect(byIssue[10]!.paths[0]!.otherEvidence).toEqual([{ source: "pr", ref: "PR #80" }]);
      expect(json.warnings.some((warning) => warning.includes("issue #10"))).toBe(true);
      expect(json.warnings).toContain(
        "issue #9: no retrieval hints provided; overlap relies on branch/PR evidence only",
      );
    } finally {
      restore();
    }
  });

  test("renders human output and performs no mutations", () => {
    const { repo, restore } = setup();
    try {
      const before = git(repo, ["status", "--porcelain"]) + git(repo, ["worktree", "list"]);
      const result = runCli(["issue", "overlap", "42"], repo);
      expectCliSuccess(result);
      expect(result.stdout).toContain("#8 factory:ready [hint-only]");
      expect(result.stdout).toContain("derived surface");
      expect(git(repo, ["status", "--porcelain"]) + git(repo, ["worktree", "list"])).toBe(before);
      for (const invocation of restore.invocations()) {
        expect(invocation.argv).not.toContain("--method");
        expect(invocation.argv).not.toContain("POST");
        expect(invocation.argv).not.toContain("--field");
        expect(invocation.argv).not.toContain("edit");
        expect(invocation.argv).not.toContain("comment");
      }
      expect(existsSync(path.join(repo, ".factory", "issue-ownership"))).toBe(false);
      expect(existsSync(path.join(repo, ".factory", "approvals"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("rejects invalid arguments", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliFailure(runCli(["issue", "overlap"], repo), "CLI_USAGE");
    expectCliFailure(runCli(["issue", "overlap", "42", "--state", "x"], repo), "CLI_USAGE");
  });
});
