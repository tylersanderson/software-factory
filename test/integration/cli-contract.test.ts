import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { factoryLockPath } from "../../src/core/lock.js";
import { writeOperationJournal } from "../../src/sync/journal.js";
import { expectCliFailure, expectCliSuccess, parseCliJson, runCli } from "../helpers/cli.js";
import { fakeGhPrHandler } from "../helpers/fake-gh-scripts.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  makeTempDir,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";
import { installManagedProject } from "../helpers/managed-fixture.js";

afterEach(() => cleanupTempDirs());

function writeDeadOperationJournal(repo: string): void {
  const child = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  writeFileSync(
    path.join(repo, ".factory", "operation-journal.json"),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        operation: "sync",
        startedAt: new Date().toISOString(),
        pid: child.pid,
        plannedActions: ["create .factory/context.md"],
        operationOptions: { force: false },
      },
      null,
      2,
    )}
`,
  );
}

interface WorktreePayload {
  schemaVersion: number;
  type: string;
  status: string;
  path: string;
  branch?: string;
  deletedBranch?: string;
}

function expectVersionedType<T extends { schemaVersion: number; type: string }>(
  payload: T,
  type: string,
): void {
  expect(payload.schemaVersion).toBe(1);
  expect(payload.type).toBe(type);
}

describe("public CLI sync, cwd, and stream contract", () => {
  test("sync succeeds cleanly, check detects drift without repair, and sync restores it", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);

    const initial = runCli(["sync"], repo);
    expectCliSuccess(initial);
    expect(initial.stdout).toContain(".factory/context.md");

    const cleanCheck = runCli(["sync", "--check"], repo);
    expectCliSuccess(cleanCheck);
    expect(cleanCheck.stdout).toBe("");

    const contextPath = path.join(repo, ".factory/context.md");
    rmSync(contextPath, { force: true });
    const dirtyCheck = runCli(["sync", "--check"], repo);
    expect(dirtyCheck.status).toBe(1);
    expect(dirtyCheck.stderr).toBe("");
    expect(dirtyCheck.stdout).toContain("create .factory/context.md");
    expect(existsSync(contextPath)).toBe(false);

    const repaired = runCli(["sync"], repo);
    expectCliSuccess(repaired);
    expect(existsSync(contextPath)).toBe(true);
  });

  test("global --cwd targets another repository checkout", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const outside = makeTempDir("software-factory-outside-");
    const result = runCli(["--cwd", repo, "sync"], outside);
    expectCliSuccess(result);
    expect(existsSync(path.join(repo, ".factory/context.md"))).toBe(true);
    expect(existsSync(path.join(outside, ".factory"))).toBe(false);
  });

  test("port output is stdout-only and validates through public config", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["port", "pr", "7"], repo);
    expectCliSuccess(result);
    expect(result.stdout).toBe(`${3201 + (7 % 90)}\n`);
  });
});

describe("public CLI worktree lifecycle JSON contract", () => {
  test("create, status, repair, prune, clean, and idempotent missing cleanup expose stable JSON", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);

    const created = parseCliJson<WorktreePayload>(
      runCli(["worktree", "create", "42", "lifecycle-json", "feat", "--json"], repo),
    );
    expectVersionedType(created, "software-factory.worktree-result");
    expect(created.status).toBe("created");
    expect(created.branch).toBe("feat/issue-42-lifecycle-json");
    expect(existsSync(created.path)).toBe(true);

    const status = parseCliJson<WorktreePayload & { registered: boolean; issues: string[] }>(
      runCli(["worktree", "status", "42", "--json"], repo),
    );
    expectVersionedType(status, "software-factory.worktree-status");
    expect(status.registered).toBe(true);
    expect(status.issues).toEqual([]);

    const repair = parseCliJson<WorktreePayload & { actions: string[] }>(
      runCli(["worktree", "repair", "42", "--json"], repo),
    );
    expectVersionedType(repair, "software-factory.worktree-repair");
    expect(repair.status).toBe("unchanged");
    expect(repair.actions).toEqual([]);

    const prune = parseCliJson<WorktreePayload & { actions: string[]; paths: string[] }>(
      runCli(["worktree", "prune", "--json"], repo),
    );
    expectVersionedType(prune, "software-factory.worktree-prune");
    expect(prune.status).toBe("unchanged");
    expect(prune.paths).toEqual([]);

    const removed = parseCliJson<WorktreePayload>(
      runCli(["worktree", "clean", "42", "--force", "--delete-branch", "--json"], repo),
    );
    expectVersionedType(removed, "software-factory.worktree-result");
    expect(removed.status).toBe("removed");
    expect(removed.deletedBranch).toBe("feat/issue-42-lifecycle-json");
    expect(existsSync(created.path)).toBe(false);

    const missing = parseCliJson<WorktreePayload>(
      runCli(["worktree", "clean", "42", "--if-exists", "--json"], repo),
    );
    expectVersionedType(missing, "software-factory.worktree-result");
    expect(missing.status).toBe("missing");
  });

  test("create --pr, status --pr, and clean --pr expose stable JSON through the CLI", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    try {
      const created = parseCliJson<WorktreePayload>(
        runCli(["worktree", "create", "--pr", "55", "--json"], repo),
      );
      expectVersionedType(created, "software-factory.worktree-result");
      expect(created.status).toBe("created");
      expect(created.branch).toBeUndefined();

      const status = parseCliJson<WorktreePayload & { registered: boolean }>(
        runCli(["worktree", "status", "55", "--pr", "--json"], repo),
      );
      expectVersionedType(status, "software-factory.worktree-status");
      expect(status.registered).toBe(true);

      const removed = parseCliJson<WorktreePayload>(
        runCli(["worktree", "clean", "--pr", "55", "--json"], repo),
      );
      expectVersionedType(removed, "software-factory.worktree-result");
      expect(removed.status).toBe("removed");

      const prInvocations = restore.invocations().filter((entry) => entry.endpoint === "pr");
      expect(
        prInvocations.some((entry) => entry.argv[0] === "checkout" && entry.argv[1] === "55"),
      ).toBe(true);
      const apiInvocations = restore.invocations().filter((entry) => entry.endpoint === "api");
      expect(apiInvocations.some((entry) => entry.argv[0] === "repos/example/repo/pulls/55")).toBe(
        true,
      );
      expect(
        apiInvocations.some(
          (entry) => entry.argv[0] === "repos/example/repo/pulls/55/files?per_page=100&page=1",
        ),
      ).toBe(true);
    } finally {
      restore();
    }
  });
});

describe("public CLI labels, uninstall, and recovery contract", () => {
  test("labels create executes exact gh create invocations without stderr noise", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, {
      label: `const args = process.argv.slice(2);
if (args[0] === "list") {
  console.log(JSON.stringify([{ name: "bug" }]));
  process.exit(0);
}
if (args[0] === "create") {
  if (args.length !== 8 || args[2] !== "--color" || args[4] !== "--description" || args[6] !== "--repo" || args[7] !== "example/repo") {
    console.error("invalid label create invocation: " + args.join(" "));
    process.exit(1);
  }
  process.exit(0);
}
process.exit(1);`,
    });
    try {
      const result = runCli(["labels", "create"], repo);
      expectCliSuccess(result);
      expect(result.stdout).toContain("exists bug");
      expect(result.stdout).toContain("create factory:ready");
      const creates = restore
        .invocations()
        .filter((entry) => entry.endpoint === "label" && entry.argv[0] === "create");
      expect(creates.map((entry) => entry.argv)).toEqual([
        [
          "create",
          "enhancement",
          "--color",
          "a2eeef",
          "--description",
          "New feature or improvement request",
          "--repo",
          "example/repo",
        ],
        [
          "create",
          "maintenance",
          "--color",
          "6e7781",
          "--description",
          "Bounded maintenance, dependency, CI, or documentation upkeep",
          "--repo",
          "example/repo",
        ],
        [
          "create",
          "factory:draft",
          "--color",
          "c5def5",
          "--description",
          "Idea or draft issue that needs specification refinement",
          "--repo",
          "example/repo",
        ],
        [
          "create",
          "factory:ready",
          "--color",
          "0e8a16",
          "--description",
          "Specification is ready for software-factory implementation",
          "--repo",
          "example/repo",
        ],
        [
          "create",
          "factory:in-progress",
          "--color",
          "fbca04",
          "--description",
          "A software-factory implementation session is actively working on this issue",
          "--repo",
          "example/repo",
        ],
        [
          "create",
          "factory:in-review",
          "--color",
          "1d76db",
          "--description",
          "Implementation PR is open and waiting for human review",
          "--repo",
          "example/repo",
        ],
        [
          "create",
          "factory:needs-human",
          "--color",
          "d93f0b",
          "--description",
          "Factory work is blocked and needs human input or decision",
          "--repo",
          "example/repo",
        ],
        [
          "create",
          "risk:high",
          "--color",
          "b60205",
          "--description",
          "Touches configured high-risk paths and requires explicit human review",
          "--repo",
          "example/repo",
        ],
      ]);
    } finally {
      restore();
    }
  });

  test("uninstall dry-run preserves files and real uninstall removes managed runtime", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const runtime = path.join(repo, ".factory/runtime/hooks/host-hook.js");
    expect(existsSync(runtime)).toBe(true);

    const dryRun = runCli(["uninstall", "--dry-run"], repo);
    expectCliSuccess(dryRun);
    expect(dryRun.stdout).toContain(".factory/runtime");
    expect(existsSync(runtime)).toBe(true);

    const result = runCli(["uninstall"], repo);
    expectCliSuccess(result);
    expect(existsSync(path.join(repo, ".factory/runtime"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(true);
    expect(result.stdout).toContain("Config preserved");
    expect(result.stdout).toContain("Removing the npm dependency");
  });

  test("recover reports requires-force and then recovers a dead interrupted operation", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeDeadOperationJournal(repo);

    const required = runCli(["recover"], repo);
    expect(required.status).toBe(1);
    expect(required.stdout).toContain("interrupted sync");
    expect(required.stderr).toBe("");

    const recovered = runCli(["recover", "--force"], repo);
    expectCliSuccess(recovered);
    expect(recovered.stdout).toContain("recovered interrupted sync");
    expect(existsSync(path.join(repo, ".factory/operation-journal.json"))).toBe(false);
  });
});

describe("public CLI structured errors", () => {
  test("manifest corruption surfaces MANIFEST_CORRUPT with stdout/stderr separation", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeFileSync(path.join(repo, ".factory/manifest.json"), "{corrupt\n");
    const result = runCli(["sync"], repo);
    expectCliFailure(result, "MANIFEST_CORRUPT");
  });

  test("journal corruption surfaces JOURNAL_CORRUPT with stdout/stderr separation", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeFileSync(path.join(repo, ".factory/operation-journal.json"), "{corrupt\n");
    const result = runCli(["sync"], repo);
    expectCliFailure(result, "JOURNAL_CORRUPT");
  });

  test("a recorded interrupted operation surfaces RECOVERY_REQUIRED", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeOperationJournal(repo, "sync", ["create .factory/context.md"]);
    const result = runCli(["sync"], repo);
    expectCliFailure(result, "RECOVERY_REQUIRED");
    expect(result.stderr).toContain("software-factory recover");
  });

  test("an active mutation lock surfaces OPERATION_IN_PROGRESS", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const lockDir = factoryLockPath(repo, "mutation");
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(
      path.join(lockDir, "lock.json"),
      `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
    );
    const result = runCli(["sync"], repo);
    expectCliFailure(result, "OPERATION_IN_PROGRESS");
  });

  test("an existing canonical issue branch surfaces WORKTREE_BRANCH_EXISTS", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["branch", "feat/issue-44-existing"]);
    const result = runCli(["worktree", "create", "44", "existing", "feat"], repo);
    expectCliFailure(result, "WORKTREE_BRANCH_EXISTS");
  });

  test("doctor exits nonzero in human and JSON mode when required config is missing", () => {
    const repo = createGitRepo();
    const human = runCli(["doctor"], repo);
    expect(human.status).toBe(1);
    expect(human.stdout).toContain("fail config:");
    expect(human.stderr).toBe("");

    const json = runCli(["doctor", "--json"], repo);
    expect(json.status).toBe(1);
    expect(json.stderr).toBe("");
    const payload = JSON.parse(json.stdout) as { type: string; ok: boolean };
    expect(payload.type).toBe("software-factory.doctor-report");
    expect(payload.ok).toBe(false);
  });
});
