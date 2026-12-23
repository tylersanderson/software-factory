import { afterEach, describe, expect, test } from "vitest";
import { expectCliJsonFailure, expectCliSuccess, parseCliJson, runCli } from "../helpers/cli.js";
import {
  cleanupTempDirs,
  createGitRepo,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function readyEvent(): unknown {
  return {
    event: "labeled",
    label: { name: "factory:ready" },
    actor: { login: "human-operator" },
    created_at: "2026-01-01T00:00:00Z",
  };
}

function fakeMergeReadinessApi(options: {
  actions: "success" | "missing";
  author?: string;
  body?: string;
  files?: unknown[];
  issueLabels?: string[];
  confirmationHeadSha?: string;
}): string {
  const files = options.files ?? [{ filename: "src/example.ts" }];
  const issueLabels = options.issueLabels ?? ["factory:in-review"];
  return `const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const args = process.argv.slice(2);
const endpoint = args[0] ?? "";
const oid = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (endpoint === "user") {
  console.log(JSON.stringify({ login: "human-operator" }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/pulls/55") {
  const counterPath = ".merge-readiness-pr-read-count";
  let metadataReads = 0;
  try { metadataReads = Number(fs.readFileSync(counterPath, "utf8")) || 0; } catch {}
  metadataReads += 1;
  fs.writeFileSync(counterPath, String(metadataReads));
  const confirmationHeadSha = ${JSON.stringify(options.confirmationHeadSha ?? "")};
  console.log(JSON.stringify({
    title: "fixture pull request",
    state: "open",
    merged: false,
    body: ${JSON.stringify(options.body ?? "## Summary\n\nCloses #42\n\nPR_BODY_SECRET_MARKER")},
    head: { ref: "feat/issue-42-example", sha: metadataReads > 1 && confirmationHeadSha ? confirmationHeadSha : oid },
    base: { ref: "main", sha: oid },
    changed_files: ${files.length},
    user: { login: ${JSON.stringify(options.author ?? "app/dependabot")} },
  }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/pulls/55/files?per_page=100&page=1") {
  console.log(JSON.stringify(${JSON.stringify(files)}));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/pulls\\/55\\/files\\?per_page=100&page=\\d+$/.test(endpoint)) {
  console.log("[]");
  process.exit(0);
}
if (endpoint === "repos/example/repo/actions/runs?head_sha=" + oid + "&per_page=100&page=1") {
  console.log(JSON.stringify({ workflow_runs: ${JSON.stringify(
    options.actions === "success"
      ? [
          {
            id: 1001,
            name: "CI",
            status: "completed",
            conclusion: "success",
            html_url: "https://github.com/example/repo/actions/runs/1001",
          },
        ]
      : [],
  )} }));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/actions\\/runs\\/1001\\/jobs\\?per_page=100&page=1$/.test(endpoint)) {
  console.log(JSON.stringify({ jobs: [] }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/42") {
  console.log(JSON.stringify({
    title: "fixture issue",
    body: "ISSUE_BODY_SECRET_MARKER",
    labels: ${JSON.stringify(issueLabels)}.map((name) => ({ name })),
    updated_at: "2026-01-01T00:00:00Z",
  }));
  process.exit(0);
}
if (endpoint === "repos/example/repo/issues/42/events?per_page=100&page=1") {
  console.log(JSON.stringify(${JSON.stringify([readyEvent()])}));
  process.exit(0);
}
if (/^repos\\/example\\/repo\\/issues\\/42\\/events\\?per_page=100&page=\\d+$/.test(endpoint)) {
  console.log("[]");
  process.exit(0);
}
console.error("unexpected gh api invocation: " + args.join(" "));
process.exit(1);`;
}

function writeReadinessConfig(repo: string, trustedAuthors: string[] = ["app/dependabot"]): void {
  writeFactoryConfig(repo, {
    security: {
      lifecycleMode: "strict",
      readyApprovers: ["human-operator"],
      prExecutionMode: "isolated",
      strictCommandPolicy: true,
    },
    worktree: {
      copyFiles: [],
      setupCommands: [],
      prCheckout: "trusted-authors",
      prSetup: "never",
      trustedPrAuthors: trustedAuthors,
    },
    isolation: {
      provider: "custom",
      customRunner: { executable: "node", args: ["{worktree}", "{command}"] },
    },
  });
}

describe("pr merge-readiness command", () => {
  test("reports a deterministic ready JSON envelope for the pinned head without mutating GitHub state", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const restore = installFakeGh(repo, { api: fakeMergeReadinessApi({ actions: "success" }) });
    try {
      const first = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      const second = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expectCliSuccess(second);
      expect(second.stdout).toBe(first.stdout);
      const payload = parseCliJson<{
        schemaVersion: number;
        type: string;
        pr: number;
        headSha: string;
        status: string;
        reasons: unknown[];
        evidence: {
          lifecycle: { visible: boolean; issue?: number; lifecycleState?: string };
          checks: { available: boolean; conclusion?: string };
        };
      }>(first);

      expect(payload.schemaVersion).toBe(1);
      expect(payload.type).toBe("sfactory.pr-merge-readiness");
      expect(payload.pr).toBe(55);
      expect(payload.headSha).toMatch(/^[0-9a-f]{40}$/);
      expect(payload.status).toBe("ready");
      expect(payload.reasons).toEqual([]);
      expect(payload.evidence.checks).toMatchObject({ available: true, conclusion: "success" });
      expect(payload.evidence.lifecycle).toMatchObject({
        visible: true,
        issue: 42,
        lifecycleState: "factory:in-review",
      });
      expect(first.stdout).not.toContain("PR_BODY_SECRET_MARKER");
      expect(first.stdout).not.toContain("ISSUE_BODY_SECRET_MARKER");

      const invocations = restore.invocations();
      expect(invocations.length).toBeGreaterThan(0);
      expect(
        invocations.some((entry) => entry.argv.includes("POST") || entry.argv.includes("DELETE")),
      ).toBe(false);
      expect(invocations.every((entry) => entry.endpoint === "api")).toBe(true);
    } finally {
      restore();
    }
  });

  test("prints a blocked report to stdout and exits nonzero without invoking mutations", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo, []);
    const restore = installFakeGh(repo, { api: fakeMergeReadinessApi({ actions: "success" }) });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        type: string;
        status: string;
        reasons: Array<{ code: string; impact: string }>;
      };
      expect(payload.type).toBe("sfactory.pr-merge-readiness");
      expect(payload.status).toBe("blocked");
      expect(payload.reasons).toContainEqual(
        expect.objectContaining({ code: "approval-missing", impact: "blocker" }),
      );
      expect(
        restore
          .invocations()
          .some((entry) => entry.argv.includes("POST") || entry.argv.includes("DELETE")),
      ).toBe(false);

      const human = runCli(["pr", "merge-readiness", "55"], repo);
      expect(human.status).toBe(1);
      expect(human.stderr).toBe("");
      expect(human.stdout).toContain("merge readiness: blocked");
      expect(human.stdout).toContain("[blocker] approval-missing");
      expect(human.stdout).toContain("not a merge instruction");
      expect(human.stdout).not.toContain("PR_BODY_SECRET_MARKER");
    } finally {
      restore();
    }
  });

  test("reports missing checks as indeterminate rather than ready", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const restore = installFakeGh(repo, { api: fakeMergeReadinessApi({ actions: "missing" }) });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        status: string;
        reasons: Array<{ code: string; impact: string }>;
      };
      expect(payload.status).toBe("indeterminate");
      expect(payload.reasons).toContainEqual(
        expect.objectContaining({ code: "checks-missing", impact: "indeterminate" }),
      );
    } finally {
      restore();
    }
  });

  test("reports indeterminate instead of mixing evidence when the pinned head changes during collection", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    const replacementHead = "c".repeat(40);
    const restore = installFakeGh(repo, {
      api: fakeMergeReadinessApi({ actions: "success", confirmationHeadSha: replacementHead }),
    });
    try {
      const result = runCli(["pr", "merge-readiness", "55", "--json"], repo);
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      const payload = JSON.parse(result.stdout) as {
        headSha: string;
        status: string;
        reasons: Array<{ code: string; impact: string }>;
      };
      expect(payload.status).toBe("indeterminate");
      expect(payload.headSha).not.toBe(replacementHead);
      expect(payload.reasons).toContainEqual(
        expect.objectContaining({ code: "pr-metadata-changed", impact: "indeterminate" }),
      );
    } finally {
      restore();
    }
  });

  test("uses the versioned JSON error envelope for fatal errors in JSON mode", () => {
    const repo = createGitRepo();
    writeReadinessConfig(repo);
    expectCliJsonFailure(runCli(["pr", "merge-readiness", "0", "--json"], repo), "INVALID_INPUT");
  });

  test("help states that readiness is not a merge instruction", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["help", "pr"], repo);
    expectCliSuccess(result);
    expect(result.stdout).toContain("merge-readiness");
    expect(result.stdout).toContain("not a merge instruction");
  });
});
