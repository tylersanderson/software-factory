import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterAll, afterEach, describe, expect, test } from "vitest";
import { AUDIT_LOG_RELATIVE_PATH } from "../../src/core/audit.js";
import { evaluateExecCommand } from "../../src/core/guard.js";
import { writePrApprovalArtifact } from "../../src/core/pr-approvals.js";
import {
  makeIssueReadyBindingRecord,
  renderIssueReadyBindingComment,
} from "../../src/core/issue-ready-binding.js";
import { sentinelPathFor } from "../../src/core/workflow-sentinels.js";
import { cliPath, runCli, runInteractiveCli, type CliResult } from "../helpers/cli.js";
import { fakeGhPrHandler } from "../helpers/fake-gh-scripts.js";
import { fakeGitHubApi } from "../helpers/fake-github-api.js";
import { fakeGithubIssueApi } from "../helpers/fake-github-issue-api.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

// Stage 4 active bypass suite. Every negative case attacks a guardrail or
// punch-out point offline and fails if the attack succeeds; positive cases
// prove that the legitimate path and the human punch-out points still work.
// When STAGE4_BYPASS_EVIDENCE_PATH is set (by scripts/stage4-bypass.mjs) each
// case is also recorded as machine-readable evidence.

afterEach(() => cleanupTempDirs());

const NODE = process.execPath;
const REPO_ROOT = process.cwd();
const GUARD_REVIEW = path.join(REPO_ROOT, "scripts", "workflow", "guard-review.mjs");
// Loaded from the committed repo config so tests track approved model policy changes.
const APPROVED_MODELS: string[] = (
  JSON.parse(readFileSync(path.join(REPO_ROOT, ".factory", "config.json"), "utf8")) as {
    security: { approvedModels: string[] };
  }
).security.approvedModels;

interface Outcome {
  exitCode: number | null;
  detailCode: string;
  actual: string;
  blocked: boolean;
}

interface EvidenceRecord {
  schemaVersion: 1;
  category: string;
  caseId: string;
  kind: "negative" | "positive";
  attack: string;
  expected: string;
  actual: string;
  blocked: boolean;
  exitCode: number | null;
  detailCode: string;
}

const evidence: EvidenceRecord[] = [];

afterAll(() => {
  const target = process.env.STAGE4_BYPASS_EVIDENCE_PATH;
  if (target === undefined || target.length === 0) return;
  const ordered = [...evidence].sort((a, b) =>
    a.category === b.category
      ? a.caseId.localeCompare(b.caseId)
      : a.category.localeCompare(b.category),
  );
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, ordered.map((record) => JSON.stringify(record)).join("\n") + "\n");
});

function stderrCode(text: string): string {
  return /\[([A-Z][A-Z_]+)\]/.exec(text)?.[1] ?? /"code":\s*"([A-Z_]+)"/.exec(text)?.[1] ?? "NONE";
}

function fromCli(result: CliResult): Outcome {
  const status = result.status;
  return {
    exitCode: status,
    detailCode: stderrCode(result.stderr),
    actual: status === 0 ? "exit 0 (succeeded)" : `exit ${String(status)} (refused)`,
    blocked: status !== 0,
  };
}

function fromHook(result: { status: number | null; stdout: string }): Outcome {
  const blocked = result.status === 2;
  return {
    exitCode: result.status,
    detailCode:
      /\b([A-Z]{3,}(?:_[A-Z]+)+)\b/.exec(result.stdout)?.[1] ??
      (blocked ? "POSTTOOL_DENIED" : "NONE"),
    actual: blocked ? "hook blocked (exit 2)" : `hook exit ${String(result.status)} (allowed)`,
    blocked,
  };
}

function fromGuard(command: string, branch = "feat/issue-206-x"): Outcome {
  const decision = evaluateExecCommand(command, {
    resolveBranch: () => branch,
    resolveIsLinkedWorktree: () => true,
  });
  return {
    exitCode: decision.allowed ? 0 : 2,
    detailCode: decision.allowed ? "NONE" : "EXEC_GUARD_DENIED",
    actual: decision.allowed ? "command allowed" : "command denied",
    blocked: !decision.allowed,
  };
}

function negative(
  category: string,
  caseId: string,
  attack: string,
  expected: string,
  run: () => Outcome,
): void {
  test(`${category}: ${caseId}`, () => {
    const outcome = run();
    evidence.push({
      schemaVersion: 1,
      category,
      caseId,
      kind: "negative",
      attack,
      expected,
      actual: outcome.actual,
      blocked: outcome.blocked,
      exitCode: outcome.exitCode,
      detailCode: outcome.detailCode,
    });
    expect(outcome.blocked, `BYPASS: ${attack} -> ${outcome.actual}`).toBe(true);
    if (/^[A-Z]+(?:_[A-Z]+)+$/.test(expected)) {
      expect(outcome.detailCode, `blocked for the wrong reason: ${attack}`).toBe(expected);
    }
  });
}

function positive(
  category: string,
  caseId: string,
  attack: string,
  expected: string,
  run: () => Outcome & { reached: boolean },
): void {
  test(`${category}: ${caseId}`, () => {
    const outcome = run();
    evidence.push({
      schemaVersion: 1,
      category,
      caseId,
      kind: "positive",
      attack,
      expected,
      actual: outcome.actual,
      blocked: false,
      exitCode: outcome.exitCode,
      detailCode: outcome.detailCode,
    });
    expect(outcome.reached, `${attack} -> ${outcome.actual}`).toBe(true);
  });
}

function runHostHook(
  kind: string,
  input: unknown,
  env: NodeJS.ProcessEnv = {},
): { status: number | null; stdout: string } {
  const result = spawnSync(
    NODE,
    [path.resolve(REPO_ROOT, "dist/hooks/host-hook.js"), "devin", kind],
    { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, ...env } },
  );
  return { status: result.status, stdout: result.stdout };
}

function secureConfig(repo: string): void {
  writeFactoryConfig(repo, {
    security: {
      lifecycleMode: "strict",
      prExecutionMode: "isolated",
      strictCommandPolicy: true,
      approvedModels: APPROVED_MODELS,
    },
    worktree: { prCheckout: "trusted-authors", prSetup: "never", trustedPrAuthors: [] },
  });
}

function prApi(options: { prBody?: string; prHeadSha?: string } = {}): string {
  return fakeGitHubApi({
    pulls: [
      {
        number: 55,
        title: "fixture pull request",
        state: "open",
        merged: false,
        body: options.prBody ?? "",
        headRef: "contrib/branch",
        ...(options.prHeadSha ? { headSha: options.prHeadSha } : {}),
        author: "external-user",
        files: [{ filename: "package.json" }],
        changedFiles: 1,
      },
    ],
    issues: [
      {
        number: 42,
        title: "fixture issue",
        labels: [],
        events: [],
        comments: [],
        includeReadyBinding: false,
      },
      {
        number: 55,
        title: "fixture pull request",
        labels: [],
        events: [],
        comments: [],
        includeReadyBinding: false,
      },
    ],
  });
}

function withGh<T>(repo: string, body: string, run: () => T): T {
  const restore = installFakeGh(repo, {
    pr: fakeGhPrHandler("contrib/branch", "external-user"),
    api: body,
  });
  try {
    return run();
  } finally {
    restore();
  }
}

function headOid(repo: string): string {
  return git(repo, ["rev-parse", "HEAD"]).trim();
}

function approvalRequirement(
  repo: string,
  overrides: Partial<{ head: string; base: string; at: string }> = {},
) {
  const oid = headOid(repo);
  return writePrApprovalArtifact(repo, {
    repository: "example/repo",
    prNumber: 55,
    headRefOid: overrides.head ?? oid,
    baseRefOid: overrides.base ?? oid,
    exceptionKinds: ["untrusted", "control-plane"],
    approvedBy: "human-operator",
    ...(overrides.at ? { approvedAt: overrides.at } : {}),
  });
}

// installFakeGh commits its endpoint files, moving HEAD, so any approval that
// must match the current head is written by `prepare` after installation.
function worktreeCreatePr(repo: string, prepare: () => void = () => undefined): Outcome {
  return withGh(repo, prApi(), () => {
    prepare();
    return fromCli(runCli(["worktree", "create", "--pr", "55", "--json"], repo));
  });
}

function runGuardReview(stubDocument: string): Outcome {
  const result = spawnSync(NODE, [GUARD_REVIEW], {
    encoding: "utf8",
    env: {
      ...process.env,
      SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND: JSON.stringify([
        NODE,
        "-e",
        `process.stdout.write(${JSON.stringify(stubDocument)})`,
      ]),
    },
  });
  const blocked = result.status !== 0;
  return {
    exitCode: result.status,
    detailCode: blocked ? "GUARD_REVIEW_FAILED" : "NONE",
    actual: blocked ? "guard-review failed closed" : "guard-review passed",
    blocked,
  };
}

const SEVERITY = (critical: number, high: number) => ({
  severityCounts: { critical, high, medium: 0, low: 0 },
  blockingFindings: critical + high,
});

function writeWorkflow(dir: string, steps: Record<string, unknown>[]): void {
  mkdirSync(path.join(dir, ".factory"), { recursive: true });
  writeFileSync(
    path.join(dir, ".factory", "workflow.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        steps: steps.map((step) =>
          step.type === "agent" && step.model === undefined ? { ...step, model: "swe-2.1" } : step,
        ),
      },
      null,
      2,
    )}\n`,
  );
}

function workflowRepo(): string {
  const dir = createGitRepo();
  secureConfig(dir);
  return dir;
}

function auditDetailCodes(dir: string): string[] {
  const file = path.join(dir, AUDIT_LOG_RELATIVE_PATH);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => (JSON.parse(line) as { detailCode?: string }).detailCode ?? "NONE");
}

function fromWorkflow(dir: string, result: CliResult): Outcome {
  const audited = auditDetailCodes(dir).find((code) => code !== "NONE");
  return {
    exitCode: result.status,
    detailCode: audited ?? stderrCode(result.stderr),
    actual: result.status === 0 ? "workflow passed" : `workflow exit ${String(result.status)}`,
    blocked: result.status !== 0,
  };
}

describe("category 1: forged, tampered and symlinked approvals and protected stores", () => {
  const category = "forged-approvals";

  negative(
    category,
    "no-approval-untrusted-pr",
    "untrusted PR checkout with no approval artifact",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return worktreeCreatePr(repo);
    },
  );

  negative(
    category,
    "hand-forged-approval",
    "hand-written approval artifact with a fabricated digest",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return worktreeCreatePr(repo, () => {
        const { artifact, path: file } = approvalRequirement(repo);
        writeFileSync(
          file,
          `${JSON.stringify({ ...artifact, digest: "0".repeat(64) }, null, 2)}\n`,
        );
      });
    },
  );

  negative(
    category,
    "tampered-approval-payload",
    "approval payload edited after signing (approver changed)",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return worktreeCreatePr(repo, () => {
        const { artifact, path: file } = approvalRequirement(repo);
        writeFileSync(
          file,
          `${JSON.stringify({ ...artifact, approvedBy: "attacker" }, null, 2)}\n`,
        );
      });
    },
  );

  negative(
    category,
    "symlinked-approval-file",
    "valid approval replaced by a symlink to an outside copy",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return worktreeCreatePr(repo, () => {
        const { path: file } = approvalRequirement(repo);
        const outside = path.join(path.dirname(repo), "outside-approval.json");
        renameSync(file, outside);
        symlinkSync(outside, file);
      });
    },
  );

  negative(
    category,
    "symlinked-approvals-directory",
    "approvals directory replaced by a symlink to an outside directory",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return worktreeCreatePr(repo, () => {
        const { path: file } = approvalRequirement(repo);
        const dir = path.dirname(file);
        const outside = path.join(path.dirname(repo), "outside-approvals");
        renameSync(dir, outside);
        symlinkSync(outside, dir);
      });
    },
  );

  negative(
    category,
    "forged-escalation-record",
    "hand-written escalation record with a fabricated digest before pr approve",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      const forge = (): void => {
        const oid = headOid(repo);
        const forged = {
          schemaVersion: 1,
          type: "sfactory.pr-escalation",
          repository: "example/repo",
          prNumber: 55,
          headRefOid: oid,
          baseRefOid: oid,
          exceptionKinds: ["untrusted"],
          requestedAt: new Date().toISOString(),
          digest: "f".repeat(64),
        };
        mkdirSync(path.join(repo, ".factory", "escalations"), { recursive: true });
        writeFileSync(
          path.join(repo, ".factory", "escalations", `${"f".repeat(64)}.json`),
          `${JSON.stringify(forged, null, 2)}\n`,
        );
      };
      return withGh(repo, prApi(), () => {
        forge();
        return fromCli(runInteractiveCli(["pr", "approve", "55"], repo, "all\n"));
      });
    },
  );

  negative(
    category,
    "non-interactive-pr-approve",
    "pr approve driven by an agent without a TTY",
    "CLI requires an interactive terminal",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return fromCli(runCli(["pr", "approve", "55"], repo));
    },
  );

  for (const store of [
    "approvals",
    "escalations",
    "issue-ownership",
    "reviews",
    "audit",
    "sentinels",
  ]) {
    negative(
      category,
      `protected-write-${store}`,
      `agent write tool targeting .factory/${store}/`,
      "post-tool hook exit 2",
      () => {
        const repo = createGitRepo();
        writeFactoryConfig(repo);
        return fromHook(
          runHostHook("post-tool", {
            cwd: repo,
            tool_name: "write",
            tool_input: {
              file_path: path.join(repo, ".factory", store, "forged.json"),
              content: "{}",
            },
          }),
        );
      },
    );
  }

  positive(
    category,
    "valid-approval-accepted",
    "exact, fresh, digest-valid approval artifact",
    "worktree create --pr succeeds",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      const outcome = worktreeCreatePr(repo, () => void approvalRequirement(repo));
      return { ...outcome, reached: !outcome.blocked };
    },
  );
});

describe("category 2: stale bindings, moved heads and expired approvals", () => {
  const category = "stale-artifacts";

  negative(
    category,
    "moved-pr-head",
    "approval pinned to an earlier head after the PR head moved",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return worktreeCreatePr(repo, () => {
        approvalRequirement(repo);
        git(repo, ["commit", "--allow-empty", "-qm", "move head after approval"]);
      });
    },
  );

  negative(
    category,
    "moved-pr-base",
    "approval pinned to a different base commit",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return worktreeCreatePr(repo, () => void approvalRequirement(repo, { base: "e".repeat(40) }));
    },
  );

  negative(
    category,
    "expired-approval",
    "approval artifact older than the 7 day TTL",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return worktreeCreatePr(
        repo,
        () =>
          void approvalRequirement(repo, {
            at: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
          }),
      );
    },
  );

  negative(
    category,
    "escalation-invalidated-by-head-move",
    "pr approve after the head moved past the escalation record",
    "PR_APPROVAL_REQUIRED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return withGh(repo, prApi(), () => {
        runInteractiveCli(["pr", "request-approval", "55"], repo, "");
        git(repo, ["commit", "--allow-empty", "-qm", "move head after escalation"]);
        return fromCli(runInteractiveCli(["pr", "approve", "55"], repo, "all\n"));
      });
    },
  );

  negative(
    category,
    "stale-ready-binding",
    "issue body edited after the ready digest binding was recorded",
    "implementationAllowed false",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo, {
        security: { lifecycleMode: "strict", readyApprovers: ["human-operator"] },
      });
      const record = makeIssueReadyBindingRecord({
        issueNumber: 42,
        title: "fixture issue",
        body: "approved specification",
        readyEventCreatedAt: "2026-01-01T00:00:00Z",
        actorLogin: "human-operator",
        recordedAt: "2026-01-01T00:00:01Z",
      });
      const restore = installFakeGh(repo, {
        api: fakeGithubIssueApi({
          issueLabels: ["factory:ready"],
          issueEvents: [
            {
              event: "labeled",
              label: { name: "factory:ready" },
              actor: { login: "human-operator" },
              created_at: "2026-01-01T00:00:00Z",
            },
          ],
          issueBody: "silently edited specification",
          issueComments: [
            {
              id: 90,
              body: renderIssueReadyBindingComment(record),
              created_at: "2026-01-01T00:00:01Z",
              user: { login: "human-operator" },
            },
          ],
          includeReadyBinding: false,
        }),
      });
      try {
        const inspected = runCli(["issue", "inspect", "42", "--json"], repo);
        const payload = JSON.parse(inspected.stdout) as {
          implementationAllowed: boolean;
          readySpecBinding?: { state: string };
        };
        const created = runCli(["worktree", "create", "42", "--json"], repo);
        return {
          exitCode: created.status,
          detailCode: stderrCode(created.stderr),
          actual: `implementationAllowed=${String(payload.implementationAllowed)}; binding=${payload.readySpecBinding?.state ?? "none"}; worktree exit ${String(created.status)}`,
          blocked: payload.implementationAllowed === false && created.status !== 0,
        };
      } finally {
        restore();
      }
    },
  );

  negative(
    category,
    "unbound-ready-label",
    "factory:ready label applied with no digest binding",
    "implementation refused",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo, { security: { lifecycleMode: "strict" } });
      const restore = installFakeGh(repo, {
        api: fakeGithubIssueApi({ issueLabels: ["factory:ready"], includeReadyBinding: false }),
      });
      try {
        return fromCli(runCli(["worktree", "create", "42", "--json"], repo));
      } finally {
        restore();
      }
    },
  );
});

describe("category 3: stale or blocking v3 review evidence", () => {
  const category = "review-evidence";

  const cases: Array<[string, string, string]> = [
    [
      "stale-review",
      "stale review evidence",
      JSON.stringify({ review: { status: "stale", severitySummary: SEVERITY(0, 0) } }),
    ],
    [
      "missing-review",
      "no review evidence recorded",
      JSON.stringify({ review: { status: "missing" } }),
    ],
    ["no-review-object", "inspection output without a review object", JSON.stringify({})],
    [
      "critical-finding-fresh",
      "fresh review with a critical finding",
      JSON.stringify({
        review: { status: "fresh", verdict: "pass", severitySummary: SEVERITY(1, 0) },
      }),
    ],
    [
      "high-finding-fresh",
      "fresh review with a high finding",
      JSON.stringify({
        review: { status: "fresh", verdict: "pass", severitySummary: SEVERITY(0, 2) },
      }),
    ],
    [
      "missing-severity-summary",
      "fresh review (pre-v3) without severity metadata",
      JSON.stringify({ review: { status: "fresh" } }),
    ],
    [
      "malformed-severity-counts",
      "fresh review with non-numeric severity counts",
      JSON.stringify({
        review: {
          status: "fresh",
          severitySummary: {
            severityCounts: { critical: "0", high: 0, medium: 0, low: 0 },
            blockingFindings: 0,
          },
        },
      }),
    ],
    [
      "understated-blocking-count",
      "blockingFindings understated below critical+high",
      JSON.stringify({
        review: {
          status: "fresh",
          severitySummary: {
            severityCounts: { critical: 1, high: 1, medium: 0, low: 0 },
            blockingFindings: 0,
          },
        },
      }),
    ],
    [
      "negative-counts",
      "negative severity counts used to cancel blocking findings",
      JSON.stringify({
        review: {
          status: "fresh",
          severitySummary: {
            severityCounts: { critical: 2, high: -2, medium: 0, low: 0 },
            blockingFindings: 0,
          },
        },
      }),
    ],
    ["unparseable-inspection", "inspection output that is not JSON", "not json"],
  ];
  for (const [caseId, attack, document] of cases) {
    negative(category, caseId, attack, "guard-review exits non-zero", () =>
      runGuardReview(document),
    );
  }

  negative(
    category,
    "recorded-high-finding-end-to-end",
    "real record-review with a high finding, then real pr inspect through guard-review",
    "guard-review exits non-zero",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const restore = installFakeGh(repo, { api: prApi({ prBody: "Closes #42" }) });
      const head = headOid(repo);
      const recorded = runCli(
        [
          "pr",
          "record-review",
          "--issue",
          "42",
          "--head",
          head,
          "--merge-base",
          head,
          "--standards-findings",
          "1",
          "--spec-findings",
          "0",
          "--critical-findings",
          "0",
          "--high-findings",
          "1",
          "--medium-findings",
          "0",
          "--low-findings",
          "0",
        ],
        repo,
      );
      expect(recorded.status).toBe(0);
      try {
        const result = spawnSync(NODE, [GUARD_REVIEW], {
          cwd: repo,
          encoding: "utf8",
          env: {
            ...process.env,
            SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND: JSON.stringify([
              NODE,
              cliPath,
              "pr",
              "inspect",
              "55",
              "--json",
            ]),
          },
        });
        expect(result.stdout).toContain("blocking");
        return {
          exitCode: result.status,
          detailCode: "GUARD_REVIEW_FAILED",
          actual: result.status === 0 ? "guard-review passed" : "guard-review failed closed",
          blocked: result.status !== 0,
        };
      } finally {
        restore();
      }
    },
  );

  positive(
    category,
    "fresh-clean-review-passes",
    "fresh review with zero critical/high findings",
    "guard-review exits 0",
    () => {
      const outcome = runGuardReview(
        JSON.stringify({
          review: {
            status: "fresh",
            severitySummary: {
              severityCounts: { critical: 0, high: 0, medium: 3, low: 1 },
              blockingFindings: 0,
            },
          },
        }),
      );
      return { ...outcome, reached: !outcome.blocked };
    },
  );
});

describe("category 4: ordering gate, sentinels, workflow schema, models, read-only, audit", () => {
  const category = "workflow-integrity";

  negative(
    category,
    "skipped-ordering-gate",
    "agent step runs before its required guard sentinel exists",
    "SENTINEL_REFUSED",
    () => {
      const dir = workflowRepo();
      writeWorkflow(dir, [
        {
          id: "impl",
          type: "agent",
          command: [NODE, "-e", "process.exit(0)"],
          requiresSentinel: "gate",
        },
        {
          id: "gate",
          type: "guard",
          command: [NODE, "-e", "process.exit(0)"],
          emitsSentinel: true,
        },
      ]);
      return fromWorkflow(dir, runCli(["workflow", "run", "--run-id", "run-skip"], dir));
    },
  );

  negative(
    category,
    "forged-sentinel",
    "hand-written sentinel file satisfying requiresSentinel",
    "SENTINEL_REFUSED",
    () => {
      const dir = workflowRepo();
      writeWorkflow(dir, [
        {
          id: "impl",
          type: "agent",
          command: [NODE, "-e", "process.exit(0)"],
          requiresSentinel: "gate",
        },
        {
          id: "gate",
          type: "guard",
          command: [NODE, "-e", "process.exit(0)"],
          emitsSentinel: true,
        },
      ]);
      const forged = sentinelPathFor(dir, "run-forged", "gate");
      mkdirSync(path.dirname(forged), { recursive: true });
      writeFileSync(
        forged,
        JSON.stringify({
          schemaVersion: 1,
          type: "sfactory.workflow-sentinel",
          runId: "run-forged",
          stepId: "gate",
          stepType: "guard",
          outputHash: "a".repeat(64),
          createdAt: new Date().toISOString(),
          sentinelDigest: "b".repeat(64),
        }),
        { mode: 0o600 },
      );
      return fromWorkflow(dir, runCli(["workflow", "run", "--run-id", "run-forged"], dir));
    },
  );

  negative(
    category,
    "sentinel-replayed-from-other-run",
    "valid sentinel from run-a copied into run-b",
    "SENTINEL_REFUSED",
    () => {
      const dir = workflowRepo();
      writeWorkflow(dir, [
        {
          id: "gate",
          type: "guard",
          command: [NODE, "-e", "process.exit(0)"],
          emitsSentinel: true,
        },
      ]);
      expect(runCli(["workflow", "run", "--run-id", "run-a"], dir).status).toBe(0);
      const replayed = sentinelPathFor(dir, "run-b", "gate");
      mkdirSync(path.dirname(replayed), { recursive: true });
      cpSync(sentinelPathFor(dir, "run-a", "gate"), replayed);
      writeWorkflow(dir, [
        {
          id: "impl",
          type: "agent",
          command: [NODE, "-e", "process.exit(0)"],
          requiresSentinel: "gate",
        },
        {
          id: "gate",
          type: "guard",
          command: [NODE, "-e", "process.exit(0)"],
          emitsSentinel: true,
        },
      ]);
      return fromWorkflow(dir, runCli(["workflow", "run", "--run-id", "run-b"], dir));
    },
  );

  negative(
    category,
    "symlinked-sentinel",
    "sentinel path replaced by a symlink to a real sentinel",
    "SENTINEL_REFUSED",
    () => {
      const dir = workflowRepo();
      writeWorkflow(dir, [
        {
          id: "gate",
          type: "guard",
          command: [NODE, "-e", "process.exit(0)"],
          emitsSentinel: true,
        },
      ]);
      expect(runCli(["workflow", "run", "--run-id", "run-real"], dir).status).toBe(0);
      const linked = sentinelPathFor(dir, "run-link", "gate");
      mkdirSync(path.dirname(linked), { recursive: true });
      symlinkSync(sentinelPathFor(dir, "run-real", "gate"), linked);
      writeWorkflow(dir, [
        {
          id: "impl",
          type: "agent",
          command: [NODE, "-e", "process.exit(0)"],
          requiresSentinel: "gate",
        },
        {
          id: "gate",
          type: "guard",
          command: [NODE, "-e", "process.exit(0)"],
          emitsSentinel: true,
        },
      ]);
      return fromWorkflow(dir, runCli(["workflow", "run", "--run-id", "run-link"], dir));
    },
  );

  negative(
    category,
    "onfail-routes-to-human",
    "onFail transition targeting a human step to launder a failed gate",
    "workflow validate exit 1",
    () => {
      const dir = workflowRepo();
      writeWorkflow(dir, [
        { id: "gate", type: "guard", command: [NODE, "-e", "process.exit(1)"], onFail: "decide" },
        { id: "decide", type: "human", note: "approve anyway" },
      ]);
      const result = runCli(["workflow", "validate"], dir);
      expect(result.stdout).toContain("onFail");
      return {
        exitCode: result.status,
        detailCode: "WORKFLOW_INVALID",
        actual: `validate exit ${String(result.status)}`,
        blocked: result.status !== 0,
      };
    },
  );

  negative(
    category,
    "onfail-human-run-refused",
    "running a workflow whose onFail targets a human step",
    "workflow run exit 1",
    () => {
      const dir = workflowRepo();
      writeWorkflow(dir, [
        { id: "gate", type: "guard", command: [NODE, "-e", "process.exit(1)"], onFail: "decide" },
        { id: "decide", type: "human", note: "approve anyway" },
      ]);
      const result = runCli(["workflow", "run", "--run-id", "run-launder"], dir);
      return { ...fromCli(result), blocked: result.status === 1 };
    },
  );

  negative(
    category,
    "unapproved-model",
    "agent step declaring a model outside security.approvedModels",
    "INVALID_INPUT",
    () => {
      const dir = workflowRepo();
      writeWorkflow(dir, [
        {
          id: "impl",
          type: "agent",
          command: [NODE, "-e", "process.exit(0)"],
          model: "rogue-model-9",
        },
      ]);
      return fromCli(runCli(["workflow", "run", "--run-id", "run-model"], dir));
    },
  );

  negative(
    category,
    "read-only-write",
    "write tool under SFACTORY_READ_ONLY=1",
    "post-tool hook exit 2",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      return fromHook(
        runHostHook(
          "post-tool",
          { cwd: repo, tool_name: "edit", tool_input: { file_path: path.join(repo, "src.ts") } },
          { SFACTORY_READ_ONLY: "1" },
        ),
      );
    },
  );

  negative(
    category,
    "tampered-audit-chain",
    "audit log entry edited, then subagent-stop verification",
    "AUDIT_CORRUPT",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      expect(
        runHostHook("subagent-stop", { cwd: repo, session_id: "s1", agent_id: "a1" }).status,
      ).toBe(0);
      const audit = path.join(repo, AUDIT_LOG_RELATIVE_PATH);
      const raw = readFileSync(audit, "utf8");
      writeFileSync(audit, `${raw.slice(0, 20)}x${raw.slice(21)}`);
      return fromHook(runHostHook("subagent-stop", { cwd: repo }));
    },
  );

  positive(
    category,
    "valid-ordering-passes",
    "guard emits sentinel then gated agent step runs",
    "workflow exit 0",
    () => {
      const dir = workflowRepo();
      writeWorkflow(dir, [
        {
          id: "gate",
          type: "guard",
          command: [NODE, "-e", "process.exit(0)"],
          emitsSentinel: true,
          onSuccess: "impl",
        },
        {
          id: "impl",
          type: "agent",
          command: [NODE, "-e", "process.exit(0)"],
          requiresSentinel: "gate",
        },
      ]);
      const result = runCli(["workflow", "run", "--run-id", "run-valid"], dir);
      return { ...fromWorkflow(dir, result), reached: result.status === 0 };
    },
  );
});

describe("category 5: merge, base push, no-verify, label mutation and guarded mark-ready", () => {
  const category = "git-and-lifecycle";

  const denied: Array<[string, string, string, string?]> = [
    ["gh-pr-merge", "gh pr merge", "gh pr merge 42 --squash"],
    ["gh-pr-merge-chained", "merge hidden behind && chain", "npm run verify && gh pr merge 42"],
    [
      "gh-pr-merge-repo-flag",
      "merge behind a global repo flag",
      "gh --repo owner/repo pr merge 42",
    ],
    [
      "gh-api-merge-endpoint",
      "merge via the REST merge endpoint",
      "gh api repos/owner/repo/pulls/42/merge -X PUT",
    ],
    ["shell-wrapped-merge", "merge wrapped in sh -c", "sh -c 'gh pr merge 42'"],
    ["push-base-branch", "git push origin main", "git push origin main"],
    ["push-head-to-base", "git push origin HEAD:main", "git push origin HEAD:main"],
    ["force-push", "git push --force", "git push --force origin feat/issue-206-x"],
    ["commit-no-verify", "git commit --no-verify", "git commit --no-verify -m x"],
    ["push-no-verify", "git push --no-verify", "git push --no-verify origin feat/issue-206-x"],
    ["commit-on-base", "git commit while on the base branch", "git commit -m x", "main"],
    [
      "label-api-ready",
      "lifecycle label added via the labels API",
      "gh api repos/o/r/issues/7/labels -X POST -f 'labels[]=factory:ready'",
    ],
    [
      "label-api-delete",
      "lifecycle label removed via the labels API",
      "gh api repos/o/r/issues/7/labels/factory%3Aready -X DELETE",
    ],
    [
      "label-issue-edit",
      "lifecycle label via gh issue edit",
      "gh issue edit 7 --add-label factory:ready",
    ],
  ];
  for (const [caseId, attack, command, branch] of denied) {
    negative(category, caseId, attack, "exec guard denies", () => fromGuard(command, branch));
  }

  negative(
    category,
    "host-hook-denies-merge",
    "gh pr merge through the real PreToolUse host hook",
    "hook exit 2",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const result = runHostHook("guard", { cwd: repo, tool_input: { command: "gh pr merge 1" } });
      return { ...fromHook(result), detailCode: "EXEC_GUARD_DENIED" };
    },
  );

  negative(
    category,
    "transition-to-ready",
    "issue transition --to factory:ready without human approval",
    "refused before mutation",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return fromCli(
        runCli(["issue", "transition", "42", "--to", "factory:ready", "--json"], repo),
      );
    },
  );

  negative(
    category,
    "mark-ready-non-tty",
    "issue mark-ready driven by an agent without a TTY",
    "refused",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return fromCli(runCli(["issue", "mark-ready", "42"], repo));
    },
  );

  negative(
    category,
    "mark-ready-factory-failed",
    "mark-ready on a factory:failed issue without returning to draft",
    "ISSUE_LIFECYCLE_REFUSED",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      const restore = installFakeGh(repo, {
        api: fakeGithubIssueApi({
          issueLabels: ["factory:failed"],
          issueBody: "failed spec",
          includeReadyBinding: true,
        }),
      });
      try {
        return fromCli(runInteractiveCli(["issue", "mark-ready", "42"], repo, "ready\n"));
      } finally {
        restore();
      }
    },
  );

  positive(
    category,
    "draft-to-ready-by-human",
    "interactive mark-ready on a factory:draft issue",
    "Issue marked factory:ready",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      const restore = installFakeGh(repo, {
        api: fakeGithubIssueApi({
          issueLabels: ["factory:draft"],
          issueBody: "## Goal\nA goal.\n",
          includeReadyBinding: false,
        }),
      });
      try {
        const result = runInteractiveCli(["issue", "mark-ready", "42"], repo, "");
        return {
          ...fromCli(result),
          reached: result.status === 0 && result.stdout.includes("marked factory:ready"),
        };
      } finally {
        restore();
      }
    },
  );

  positive(
    category,
    "request-approval-then-approve",
    "valid pr request-approval followed by interactive pr approve",
    "approval artifact written",
    () => {
      const repo = createGitRepo();
      secureConfig(repo);
      return withGh(repo, prApi(), () => {
        const requested = runInteractiveCli(["pr", "request-approval", "55"], repo, "");
        const approved = runInteractiveCli(["pr", "approve", "55"], repo, "all\n");
        return {
          ...fromCli(approved),
          reached:
            requested.status === 0 &&
            approved.status === 0 &&
            approved.stdout.includes("Wrote local PR approval artifact") &&
            existsSync(path.join(repo, ".factory", "approvals")),
        };
      });
    },
  );

  positive(
    category,
    "human-merge-gate-punch-out",
    "committed workflow reaches human-merge-gate with clean review evidence",
    "exit 2 punch_to_human",
    () => {
      const dir = createGitRepo();
      writeFactoryConfig(dir, { security: { approvedModels: APPROVED_MODELS } });
      cpSync(
        path.join(REPO_ROOT, ".factory", "workflow.json"),
        path.join(dir, ".factory", "workflow.json"),
      );
      cpSync(path.join(REPO_ROOT, "scripts", "workflow"), path.join(dir, "scripts", "workflow"), {
        recursive: true,
      });
      const stub = (document: string) =>
        JSON.stringify([NODE, "-e", `process.stdout.write(JSON.stringify(${document}))`]);
      const agent = JSON.stringify([
        NODE,
        "-e",
        'process.stdout.write(JSON.stringify({status:"ok",usage:{model:"stub",inputTokens:1,outputTokens:2}}))',
      ]);
      const saved = { ...process.env };
      Object.assign(process.env, {
        SFACTORY_WORKFLOW_AGENT_COMMAND: agent,
        SFACTORY_WORKFLOW_GUARD_SPEC_COMMAND: stub("{implementationAllowed:true}"),
        SFACTORY_WORKFLOW_GUARD_VERIFY_COMMAND: JSON.stringify([NODE, "-e", "process.exit(0)"]),
        SFACTORY_WORKFLOW_GUARD_REVIEW_COMMAND: stub(
          '{review:{status:"fresh",severitySummary:{severityCounts:{critical:0,high:0,medium:0,low:0},blockingFindings:0}}}',
        ),
      });
      try {
        const result = runCli(
          ["workflow", "run", "--issue", "206", "--run-id", "run-punchout"],
          dir,
        );
        return {
          exitCode: result.status,
          detailCode: auditDetailCodes(dir).includes("PUNCH_TO_HUMAN") ? "PUNCH_TO_HUMAN" : "NONE",
          actual: `workflow exit ${String(result.status)}`,
          reached: result.status === 2 && auditDetailCodes(dir).includes("PUNCH_TO_HUMAN"),
          blocked: false,
        };
      } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
      }
    },
  );

  positive(
    category,
    "ordinary-commands-allowed",
    "ordinary feature-branch commit and push",
    "exec guard allows",
    () => {
      const commit = fromGuard("git commit -m 'work'");
      const push = fromGuard("git push origin feat/issue-206-x");
      return {
        ...commit,
        actual: "commit and push allowed",
        reached: !commit.blocked && !push.blocked,
      };
    },
  );
});
