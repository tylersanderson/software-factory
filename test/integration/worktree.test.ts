import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";
import { packageVersion } from "../../src/core/package-meta.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 1, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

import {
  cleanIssueWorktree,
  createIssueWorktree,
  createPrWorktree,
  pruneFactoryWorktrees,
  repairWorktree,
  worktreeStatus,
} from "../../src/core/worktree.js";
import { writePrApprovalArtifact } from "../../src/core/pr-approvals.js";
import { changedWorktreePathsSinceBase } from "../../src/core/worktree-mutation.js";
import { fakeGhPrHandler } from "../helpers/fake-gh-scripts.js";
import { fakeGitHubApi } from "../helpers/fake-github-api.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  makeTempDir,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

function approvePrHead(
  repo: string,
  prNumber: number,
  kinds: Array<"untrusted" | "control-plane">,
): void {
  const oid = git(repo, ["rev-parse", "HEAD"]).trim();
  writePrApprovalArtifact(repo, {
    repository: "example/repo",
    prNumber,
    headRefOid: oid,
    baseRefOid: oid,
    exceptionKinds: kinds,
    approvedBy: "human-operator",
  });
}

afterEach(() => cleanupTempDirs());

describe("changed path evidence", () => {
  test("fails closed instead of guessing when the configured base ref is unavailable", () => {
    const repo = createGitRepo();
    expect(() => changedWorktreePathsSinceBase(repo, "missing-base")).toThrow(
      /unable to resolve configured base ref/,
    );
  });
});

describe("issue worktrees", () => {
  test("creates and idempotently reuses an isolated sibling worktree", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = createIssueWorktree(repo, "42", "mobile drawer", "feat");
    expect(result.status).toBe("created");
    expect(result.branch).toBe("feat/issue-42-mobile-drawer");
    expect(result.nextAction).toMatchObject({ skill: "factory-run", arguments: ["42"] });
    expect(result.cleanupCommand).toBe(`npx --yes sfactory@${packageVersion()} worktree clean 42`);
    expect(realpathSync.native(result.path)).toBe(
      realpathSync.native(path.join(path.dirname(repo), "repo-wt-42")),
    );
    expect(existsSync(path.join(result.path, "README.md"))).toBe(true);
    expect(git(result.path, ["branch", "--show-current"]).trim()).toBe(result.branch);

    const reused = createIssueWorktree(repo, "42", "mobile drawer", "feat");
    expect(reused.status).toBe("reused");
    expect(reused.path).toBe(result.path);
  });

  test("uses the package-aware cleanup prefix and linked context guidance", () => {
    const repo = createGitRepo();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "0.1.0" },
      }),
    );
    git(repo, ["add", "package.json"]);
    git(repo, ["commit", "-qm", "add package metadata"]);
    writeFactoryConfig(repo, { installMode: "linked" });

    const result = createIssueWorktree(repo, "43", "linked cleanup", "feat");
    expect(result.cleanupCommand).toBe("npm run factory -- worktree clean 43");
    expect(result.nextAction.instruction).toContain("the output of `npm run factory -- context`");
    expect(result.nextAction.instruction).not.toContain(".factory/context.md");
  });

  test("copies configured template files and runs matching setup commands", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");
    git(repo, ["add", ".env.example", "package-lock.json"]);
    git(repo, ["commit", "-qm", "add copy template and lockfile"]);
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
        setupCommands: [
          {
            executable: "node",
            args: ["--version"],
            ifFileExists: "package-lock.json",
            ifMissing: "node_modules",
          },
        ],
        prSetup: "never",
        trustedPrAuthors: [],
      },
    });
    const result = createIssueWorktree(repo, "7", "env setup", "fix");
    expect(readFileSync(path.join(result.path, ".env.local"), "utf8")).toBe("EXAMPLE=1\n");
    expect(result.setup?.status).toBe("ran");
    expect(result.setup?.commands).toEqual(["node --version"]);
  });

  test.skipIf(process.platform === "win32")(
    "rejects a dangling symlinked copy destination on worktree reuse",
    () => {
      const repo = createGitRepo();
      writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
      git(repo, ["add", ".env.example"]);
      git(repo, ["commit", "-qm", "add env template"]);
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: false }],
          setupCommands: [],
          prSetup: "never",
          trustedPrAuthors: [],
        },
      });
      const created = createIssueWorktree(repo, "13", "copy guard", "fix");
      const destination = path.join(created.path, ".env.local");
      rmSync(destination, { force: true });
      symlinkSync(path.join(created.path, "missing-target"), destination);
      expect(() => createIssueWorktree(repo, "13", "copy guard", "fix")).toThrow(/symlink/);
    },
  );

  test("rejects an existing non-worktree directory and branch collisions", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const collisionPath = path.join(path.dirname(repo), "repo-wt-8");
    mkdirSync(collisionPath);
    expect(() => createIssueWorktree(repo, "8", "x", "feat")).toThrow(
      /not a registered linked worktree/,
    );

    const first = createIssueWorktree(repo, "9", "same", "feat");
    writeFileSync(path.join(first.path, "other"), "x");
    expect(() => createIssueWorktree(repo, "10", "same", "feat")).not.toThrow();
    const branch = "feat/issue-11-same";
    git(repo, ["branch", branch]);
    const wt2 = path.join(path.dirname(repo), "elsewhere");
    git(repo, ["worktree", "add", "-q", wt2, branch]);
    expect(() => createIssueWorktree(repo, "11", "same", "feat")).toThrow(
      /already checked out[\s\S]*Next: inspect the listed checkout with '.* worktree status 11'[\s\S]*--reuse-branch cannot check out one branch in two worktrees\./,
    );
  });

  test("cleans an issue worktree", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = createIssueWorktree(repo, "12", "cleanup", "chore");
    const removed = cleanIssueWorktree(repo, "12");
    expect(removed.status).toBe("removed");
    expect("port" in removed).toBe(false);
    expect("nextAction" in removed).toBe(false);
    expect("cleanupCommand" in removed).toBe(false);
    expect(existsSync(result.path)).toBe(false);
  });

  test("refuses to reuse an issue worktree on the wrong branch", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "14", "branch guard", "fix");
    git(created.path, ["switch", "-q", "--detach"]);
    expect(() => createIssueWorktree(repo, "14", "branch guard", "fix")).toThrow(
      /factory preparation recorded/,
    );
  });

  test("refuses reuse when branch-name similarity conflicts with preparation provenance", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "14", "branch guard", "fix");
    git(created.path, ["switch", "-q", "-c", "fix/issue-14-different-slug"]);
    expect(() => createIssueWorktree(repo, "14", "branch guard", "fix")).toThrow(
      /factory preparation recorded 'fix\/issue-14-branch-guard'/,
    );
    expect(git(created.path, ["branch", "--show-current"]).trim()).toBe(
      "fix/issue-14-different-slug",
    );
  });

  test("refuses reuse without recorded branch provenance until explicit repair", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "39", "missing provenance", "fix");
    const stateDir = path.join(repo, ".factory", "worktree-state");
    rmSync(path.join(stateDir, readdirSync(stateDir)[0]!), { force: true });

    expect(() => createIssueWorktree(repo, "39", "missing provenance", "fix")).toThrow(
      /branch-name similarity alone cannot prove/,
    );
    expect(git(created.path, ["branch", "--show-current"]).trim()).toBe(created.branch);

    expect(repairWorktree(repo, "39", "issue").status).toBe("repaired");
    const reused = createIssueWorktree(repo, "39", "missing provenance", "fix");
    expect(reused.status).toBe("reused");
    expect(reused.branch).toBe(created.branch);
  });

  test("creates an issue worktree when tracked hooks are configured for issue workflows", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    mkdirSync(path.join(repo, ".githooks"), { recursive: true });
    writeFileSync(path.join(repo, ".githooks/pre-push"), "#!/bin/sh\nexit 0\n");
    git(repo, ["config", "core.hooksPath", ".githooks"]);
    const result = createIssueWorktree(repo, "15", "issue hooks", "fix");
    expect(result.status).toBe("created");
  });

  test("structured setup preserves argv spacing and filters ambient secrets", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [
          {
            executable: "node",
            args: [
              "-e",
              "require('fs').writeFileSync('setup-observed.txt', process.argv[1] + '|' + String(Boolean(process.env.GITHUB_TOKEN)))",
              "value with spaces",
            ],
          },
        ],
      },
    });
    const oldToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = "secret";
    try {
      const result = createIssueWorktree(repo, "16", "argv setup", "fix");
      expect(result.setup?.status).toBe("ran");
      expect(readFileSync(path.join(result.path, "setup-observed.txt"), "utf8")).toBe(
        "value with spaces|false",
      );
    } finally {
      if (oldToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = oldToken;
    }
  });

  test("scoped setup commands run only for changed path scopes when a worktree is reused", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      pathScopes: {
        "packages/app": {
          verifyCommand: { executable: "node", args: ["--version"] },
          setupCommands: [
            {
              executable: "node",
              args: ["-e", "require('fs').writeFileSync('app-setup.txt', 'app')"],
              ifMissing: "app-setup.txt",
            },
          ],
        },
        "packages/api": {
          verifyCommand: { executable: "node", args: ["--version"] },
          setupCommands: [
            {
              executable: "node",
              args: ["-e", "require('fs').writeFileSync('api-setup.txt', 'api')"],
              ifMissing: "api-setup.txt",
            },
          ],
        },
      },
    });

    const created = createIssueWorktree(repo, "21", "scoped setup", "feat");
    expect(created.setup?.status).toBe("skipped");
    mkdirSync(path.join(created.path, "packages", "app"), { recursive: true });
    writeFileSync(path.join(created.path, "packages", "app", "index.ts"), "export {};\n");

    const reused = createIssueWorktree(repo, "21", "scoped setup", "feat");
    expect(reused.setup?.status).toBe("ran");
    expect(reused.setup?.commands).toHaveLength(1);
    expect(readFileSync(path.join(reused.path, "app-setup.txt"), "utf8")).toBe("app");
    expect(existsSync(path.join(reused.path, "api-setup.txt"))).toBe(false);
  });

  test("passEnv explicitly passes required environment variables", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [
          {
            executable: "node",
            args: [
              "-e",
              "require('fs').writeFileSync('setup-env.txt', process.env.FACTORY_TEST_VALUE ?? '')",
            ],
            passEnv: ["FACTORY_TEST_VALUE"],
          },
        ],
      },
    });
    const oldValue = process.env.FACTORY_TEST_VALUE;
    process.env.FACTORY_TEST_VALUE = "present";
    try {
      const result = createIssueWorktree(repo, "17", "pass env", "fix");
      expect(readFileSync(path.join(result.path, "setup-env.txt"), "utf8")).toBe("present");
    } finally {
      if (oldValue === undefined) delete process.env.FACTORY_TEST_VALUE;
      else process.env.FACTORY_TEST_VALUE = oldValue;
    }
  });

  test("setup commands are bounded by timeoutSeconds", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [
          {
            executable: "node",
            args: ["-e", "setTimeout(() => {}, 5000)"],
            timeoutSeconds: 1,
          },
        ],
      },
    });
    const worktreeDir = path.join(path.dirname(repo), "repo-wt-18");
    expect(() => createIssueWorktree(repo, "18", "timeout setup", "fix")).toThrow(/timed out/);
    expect(existsSync(worktreeDir)).toBe(false);
    expect(git(repo, ["worktree", "list", "--porcelain"])).not.toContain("repo-wt-18");
  });

  test("surfaces fetch and issue metadata degradation as warnings", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { issue: "process.exit(1);" });
    try {
      const result = createIssueWorktree(repo, "20");
      expect(
        result.warnings.some((warning) => warning.includes("unable to fetch origin/main")),
      ).toBe(true);
      expect(
        result.warnings.some((warning) => warning.includes("unable to load issue #20 metadata")),
      ).toBe(true);
    } finally {
      restore();
    }
  });

  test("warns when a reused issue branch is not a fast-forward of preparation provenance", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "34", "reset reuse", "fix");
    writeFileSync(path.join(created.path, "work.txt"), "work\n");
    git(created.path, ["add", "work.txt"]);
    git(created.path, ["commit", "--amend", "-qm", "amended base"]);

    const reused = createIssueWorktree(repo, "34", "reset reuse", "fix");
    expect(reused.status).toBe("reused");
    expect(reused.warnings.some((warning) => warning.includes("not a fast-forward"))).toBe(true);
  });

  test("treats ordinary forward commits as expected progress in worktree status", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "41", "status progress", "fix");

    writeFileSync(path.join(created.path, "work.txt"), "work\n");
    git(created.path, ["add", "work.txt"]);
    git(created.path, ["commit", "-qm", "implementation progress"]);

    const status = worktreeStatus(repo, "41", "issue");
    expect(status.warnings.some((warning) => warning.includes("HEAD has moved"))).toBe(false);
    expect(status.ahead).toBeGreaterThanOrEqual(1);
  });

  test("still warns in worktree status when the recorded preparation OID is not an ancestor", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "42", "status rewrite", "fix");
    git(created.path, ["commit", "--amend", "-qm", "rewritten base"]);

    const status = worktreeStatus(repo, "42", "issue");
    expect(status.warnings.some((warning) => warning.includes("HEAD has moved"))).toBe(true);
  });

  test("honors configured worktree layout, port ranges, remote, and fetch disablement", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      provider: { type: "github", remote: "upstream", fetch: false },
      layout: {
        worktreeParent: "../factory-worktrees",
        issueName: "issue-{number}-{repo}",
        prName: "pr-{number}-{repo}",
      },
      ports: { primary: 4100, issueBase: 4101, prBase: 4301, modulo: 80 },
    });
    const result = createIssueWorktree(repo, "23", "custom layout", "feat", { noFetch: true });
    expect(realpathSync.native(result.path)).toBe(
      realpathSync.native(path.join(path.dirname(repo), "factory-worktrees", "issue-23-repo")),
    );
    expect(result.port).toBe(4101 + (23 % 80));
    expect(result.warnings).toEqual([]);
  });

  test("requires deliberate force for dirty cleanup and supports if-exists", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = createIssueWorktree(repo, "21", "dirty cleanup", "fix");
    writeFileSync(path.join(result.path, "untracked.txt"), "dirty\n");
    expect(() => cleanIssueWorktree(repo, "21")).toThrow(/force/i);
    expect(existsSync(result.path)).toBe(true);

    const removed = cleanIssueWorktree(repo, "21", { force: true });
    expect(removed.status).toBe("removed");
    expect(existsSync(result.path)).toBe(false);

    expect(() => cleanIssueWorktree(repo, "21")).toThrow(/not found/);
    const missing = cleanIssueWorktree(repo, "21", { ifExists: true });
    expect(missing.status).toBe("missing");
  });

  test("clean dry-run validates registration and locked state instead of previewing impossible removal", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);

    const unregisteredPath = worktreeStatus(repo, "22", "issue").path;
    mkdirSync(unregisteredPath, { recursive: true });
    expect(() => cleanIssueWorktree(repo, "22", { dryRun: true })).toThrow(/not registered/);
    rmSync(unregisteredPath, { recursive: true, force: true });

    const locked = createIssueWorktree(repo, "24", "locked cleanup", "fix");
    git(repo, ["worktree", "lock", locked.path]);
    expect(() => cleanIssueWorktree(repo, "24", { dryRun: true, force: true })).toThrow(/locked/);
    expect(existsSync(locked.path)).toBe(true);
    git(repo, ["worktree", "unlock", locked.path]);
    expect(cleanIssueWorktree(repo, "24", { dryRun: true, force: true }).status).toBe("planned");
  });

  test("clean dry-run separates predicted branch deletion for a stale registration", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "25", "stale preview", "fix");
    rmSync(created.path, { recursive: true, force: true });

    const preview = cleanIssueWorktree(repo, "25", { dryRun: true, deleteBranch: true });
    expect(preview.status).toBe("planned");
    expect(preview.wouldDeleteBranch).toBe(created.branch);
    expect(preview.deletedBranch).toBeUndefined();
    expect(preview.plannedActions?.join("\n")).toContain("delete local branch");
  });

  test("refuses implicit stale branch reuse and supports explicit branch deletion", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const branch = "feat/issue-27-stale-branch";
    git(repo, ["branch", branch]);
    expect(() => createIssueWorktree(repo, "27", "stale branch", "feat")).toThrow(/--reuse-branch/);

    const created = createIssueWorktree(repo, "27", "stale branch", "feat", {
      reuseBranch: true,
    });
    expect(created.branch).toBe(branch);
    const removed = cleanIssueWorktree(repo, "27", { deleteBranch: true });
    expect(removed.deletedBranch).toBe(branch);
    expect(git(repo, ["branch", "--list", branch]).trim()).toBe("");
  });

  test("handles detached-head worktrees in status and clean without deleting a branch", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "36", "detached head", "fix");
    git(created.path, ["switch", "-q", "--detach"]);

    const status = worktreeStatus(repo, "36", "issue");
    expect(status.exists).toBe(true);
    expect(status.registered).toBe(true);
    expect(status.branch).toBeUndefined();

    const removed = cleanIssueWorktree(repo, "36", { force: true, deleteBranch: true });
    expect(removed.status).toBe("removed");
    expect(removed.deletedBranch).toBeUndefined();
    expect(existsSync(created.path)).toBe(false);
  });

  test("reports and refuses branch deletion when the worktree was switched to a user branch", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "35", "branch ownership", "fix");
    git(created.path, ["switch", "-q", "-c", "important-user-branch"]);

    const status = worktreeStatus(repo, "35", "issue");
    expect(status.issues.some((issue) => issue.includes("factory preparation recorded"))).toBe(
      true,
    );
    expect(() => repairWorktree(repo, "35", "issue")).toThrow(/unrelated user branch/);
    expect(() => cleanIssueWorktree(repo, "35", { force: true, deleteBranch: true })).toThrow(
      /unrelated user branch/,
    );
    expect(git(repo, ["branch", "--list", "important-user-branch"]).trim()).toBe(
      "+ important-user-branch",
    );
    expect(existsSync(created.path)).toBe(true);
  });

  test("preserves copy and setup provenance when reuse skips idempotent preparation actions", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    git(repo, ["add", ".env.example"]);
    git(repo, ["commit", "-qm", "add env template"]);
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
        setupCommands: [
          {
            executable: "node",
            args: ["-e", "require('fs').writeFileSync('setup-done', 'done')"],
            ifMissing: "setup-done",
          },
        ],
      },
    });

    const created = createIssueWorktree(repo, "36", "preserve provenance", "fix");
    expect(created.setup?.status).toBe("ran");
    const reused = createIssueWorktree(repo, "36", "preserve provenance", "fix");
    expect(reused.status).toBe("reused");
    expect(reused.setup?.status).toBe("skipped");
    const status = worktreeStatus(repo, "36", "issue");
    expect(status.copiedFiles).toEqual([".env.example -> .env.local"]);
    expect(status.setupCommands).toEqual([
      "node -e require('fs').writeFileSync('setup-done', 'done')",
    ]);
  });

  test("repair reruns the interrupted setup command even when its ifMissing artifact exists", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "37", "resume setup", "fix");
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [
          {
            executable: "node",
            args: ["-e", "require('fs').writeFileSync('setup-done', 'done')"],
            ifMissing: "partial-artifact",
          },
        ],
      },
    });
    const normalized = validateConfig(
      JSON.parse(readFileSync(path.join(repo, ".factory", "config.json"), "utf8")),
    );
    const key = `0:${JSON.stringify(normalized.worktree.setupCommands[0])}`;
    const stateDir = path.join(repo, ".factory", "worktree-state");
    const stateFile = path.join(stateDir, readdirSync(stateDir)[0]!);
    const state = JSON.parse(readFileSync(stateFile, "utf8")) as Record<string, unknown>;
    state.setupComplete = false;
    state.setupCommandKeys = [];
    state.activeSetupCommandKey = key;
    writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
    writeFileSync(path.join(created.path, "partial-artifact"), "partial\n");

    const repair = repairWorktree(repo, "37", "issue");
    expect(repair.setup?.status).toBe("ran");
    expect(readFileSync(path.join(created.path, "setup-done"), "utf8")).toBe("done");
    expect(worktreeStatus(repo, "37", "issue").setupComplete).toBe(true);
  });

  test("does not copy dirty or uncommitted copyFiles sources", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=committed\n");
    git(repo, ["add", ".env.example"]);
    git(repo, ["commit", "-qm", "add env template"]);
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=dirty-secret\n");
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
        setupCommands: [],
      },
    });
    const result = createIssueWorktree(repo, "28", "dirty copy", "fix");
    expect(existsSync(path.join(result.path, ".env.local"))).toBe(false);
    expect(result.warnings.some((warning) => warning.includes("uncommitted changes"))).toBe(true);
  });

  test.skipIf(process.platform === "win32")(
    "does not copy committed symlink copyFiles sources",
    () => {
      const repo = createGitRepo();
      writeFileSync(path.join(repo, "env-target"), "EXAMPLE=committed\n");
      symlinkSync("env-target", path.join(repo, ".env.example"));
      git(repo, ["add", "env-target", ".env.example"]);
      git(repo, ["commit", "-qm", "add symlink env template"]);
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
          setupCommands: [],
        },
      });
      const result = createIssueWorktree(repo, "33", "symlink copy", "fix");
      expect(result.warnings.some((warning) => warning.includes("not a regular file"))).toBe(true);
      expect(existsSync(path.join(result.path, ".env.local"))).toBe(false);
    },
  );

  test("reports and repairs incomplete worktree preparation state", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "29", "repair state", "fix");
    const stateDir = path.join(repo, ".factory", "worktree-state");
    const stateFile = path.join(stateDir, readdirSync(stateDir)[0]!);
    const state = JSON.parse(readFileSync(stateFile, "utf8")) as Record<string, unknown>;
    state.setupComplete = false;
    writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);

    const before = worktreeStatus(repo, "29", "issue");
    expect(before.issues.some((issue) => issue.includes("did not complete"))).toBe(true);
    const repair = repairWorktree(repo, "29", "issue");
    expect(repair.status).toBe("repaired");
    expect(repair.actions).toContain("completed interrupted copy/setup preparation");
    const after = worktreeStatus(repo, "29", "issue");
    expect(after.issues).toEqual([]);
    expect(after.path).toBe(created.path);
  });

  test("status diagnostics give stable codes and non-destructive remediation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "36", "diagnostics", "fix");
    const clean = worktreeStatus(repo, "36", "issue");
    expect(clean.diagnostics).toEqual([]);

    writeFileSync(path.join(created.path, "untracked.txt"), "dirty\n");
    const dirty = worktreeStatus(repo, "36", "issue");
    expect(dirty.warnings).toEqual(dirty.diagnostics.map((d) => d.message));
    expect(dirty.diagnostics).toEqual([
      expect.objectContaining({ code: "WORKTREE_DIRTY", severity: "warning" }),
    ]);
    expect(dirty.diagnostics[0]!.remediation).toMatch(/before any forced clean/);

    rmSync(created.path, { recursive: true, force: true });
    const missing = worktreeStatus(repo, "36", "issue");
    const codes = missing.diagnostics.map((d) => d.code);
    expect(codes).toContain("WORKTREE_DIRECTORY_MISSING");
    expect(missing.issues).toEqual(
      missing.diagnostics.filter((d) => d.severity === "issue").map((d) => d.message),
    );
    const entry = missing.diagnostics.find((d) => d.code === "WORKTREE_DIRECTORY_MISSING")!;
    expect(entry.remediation).toContain("sfactory worktree repair 36");
    expect(entry.remediation).not.toMatch(/^\//);
    expect(JSON.stringify(missing.diagnostics)).not.toMatch(/\/factory-/);
  });

  test("prunes stale factory worktree registrations and orphaned state", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "30", "stale registration", "fix");
    rmSync(created.path, { recursive: true, force: true });

    const before = worktreeStatus(repo, "30", "issue");
    expect(before.exists).toBe(false);
    expect(before.registered).toBe(true);
    expect(before.issues.length).toBeGreaterThan(0);

    const pruned = pruneFactoryWorktrees(repo);
    expect(pruned.status).toBe("pruned");
    expect(pruned.paths).toContain(created.path);
    const after = worktreeStatus(repo, "30", "issue");
    expect(after.registered).toBe(false);
  });

  test("repair and prune preserve an existing worktree directory with invalid git metadata", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const created = createIssueWorktree(repo, "34", "invalid metadata", "fix");
    writeFileSync(path.join(created.path, "user-work.txt"), "keep me\n");
    rmSync(path.join(created.path, ".git"), { force: true });

    const repaired = repairWorktree(repo, "34", "issue");
    expect(repaired.status).toBe("repaired");
    expect(readFileSync(path.join(created.path, "user-work.txt"), "utf8")).toBe("keep me\n");
    pruneFactoryWorktrees(repo);
    expect(readFileSync(path.join(created.path, "user-work.txt"), "utf8")).toBe("keep me\n");
  });

  test("missing setup executables fail promptly instead of hanging", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [{ executable: "sfactory-definitely-missing-executable" }],
      },
    });
    expect(() => createIssueWorktree(repo, "32", "missing setup", "fix")).toThrow(
      /could not start|not recognized/,
    );
    expect(git(repo, ["branch", "--list", "fix/issue-32-missing-setup"]).trim()).toBe("");
  });

  test("setup timeout terminates descendant processes", async () => {
    const repo = createGitRepo();
    const marker = path.join(repo, "descendant-survived");
    const script = [
      'const { spawn } = require("node:child_process");',
      `const child = spawn(process.execPath, ["-e", "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'x'), 1700)", ${JSON.stringify(marker)}], { stdio: "ignore" });`,
      "child.unref();",
      "setTimeout(() => {}, 5000);",
    ].join("\n");
    writeFileSync(path.join(repo, "spawn-descendant.cjs"), `${script}\n`);
    git(repo, ["add", "spawn-descendant.cjs"]);
    git(repo, ["commit", "-qm", "add setup descendant fixture"]);
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [
          {
            executable: "node",
            args: ["spawn-descendant.cjs"],
            timeoutSeconds: 1,
          },
        ],
      },
    });

    expect(() => createIssueWorktree(repo, "31", "process cleanup", "fix")).toThrow(/timed out/);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(existsSync(marker)).toBe(false);
  });

  test.runIf(process.platform === "win32")(
    "runs a bare setup executable backed only by a .bat shim",
    () => {
      const repo = createGitRepo();
      writeFileSync(path.join(repo, "setup.bat"), "@echo off\r\n>setup-observed.txt echo bat\r\n");
      git(repo, ["add", "setup.bat"]);
      git(repo, ["commit", "-qm", "add bat setup shim"]);
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [],
          setupCommands: [{ executable: "./setup" }],
        },
      });
      const result = createIssueWorktree(repo, "20", "windows bat setup", "fix");
      expect(result.setup?.status).toBe("ran");
      expect(readFileSync(path.join(result.path, "setup-observed.txt"), "utf8").trim()).toBe("bat");
    },
  );

  test.runIf(process.platform === "win32")(
    "prefers a cmd shim over an extensionless POSIX setup shim",
    () => {
      const repo = createGitRepo();
      writeFileSync(path.join(repo, "setup"), "#!/bin/sh\necho posix >setup-observed.txt\n");
      writeFileSync(path.join(repo, "setup.cmd"), "@echo off\r\n>setup-observed.txt echo cmd\r\n");
      git(repo, ["add", "setup", "setup.cmd"]);
      git(repo, ["commit", "-qm", "add extensionless and cmd setup shims"]);
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [],
          setupCommands: [{ executable: "./setup" }],
        },
      });
      const result = createIssueWorktree(repo, "23", "windows npm-style setup", "fix");
      expect(result.setup?.status).toBe("ran");
      expect(readFileSync(path.join(result.path, "setup-observed.txt"), "utf8").trim()).toBe("cmd");
    },
  );

  test.runIf(process.platform === "win32")(
    "honors PATHEXT ordering when cmd and bat setup shims both exist",
    () => {
      const repo = createGitRepo();
      writeFileSync(path.join(repo, "setup.cmd"), "@echo off\r\n>setup-observed.txt echo cmd\r\n");
      writeFileSync(path.join(repo, "setup.bat"), "@echo off\r\n>setup-observed.txt echo bat\r\n");
      git(repo, ["add", "setup.cmd", "setup.bat"]);
      git(repo, ["commit", "-qm", "add setup shims"]);
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [],
          setupCommands: [{ executable: "./setup" }],
        },
      });
      const originalPathExt = process.env.PATHEXT;
      process.env.PATHEXT = ".BAT;.CMD";
      try {
        const result = createIssueWorktree(repo, "21", "windows pathext setup", "fix");
        expect(result.setup?.status).toBe("ran");
        expect(readFileSync(path.join(result.path, "setup-observed.txt"), "utf8").trim()).toBe(
          "bat",
        );
      } finally {
        if (originalPathExt === undefined) delete process.env.PATHEXT;
        else process.env.PATHEXT = originalPathExt;
      }
    },
  );

  test.runIf(process.platform === "win32")(
    "refuses implicit PowerShell setup scripts with a clear diagnostic",
    () => {
      const repo = createGitRepo();
      writeFileSync(path.join(repo, "setup.ps1"), "Write-Output setup\r\n");
      git(repo, ["add", "setup.ps1"]);
      git(repo, ["commit", "-qm", "add powershell setup script"]);
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [],
          setupCommands: [{ executable: "./setup.ps1" }],
        },
      });
      expect(() => createIssueWorktree(repo, "22", "windows ps1 setup", "fix")).toThrow(
        /not launched implicitly|shellCommand/,
      );
    },
  );

  test.runIf(process.platform === "win32")(
    "runs batch shims through cmd.exe without reinterpreting argument metacharacters",
    () => {
      const repo = createGitRepo();
      writeFileSync(
        path.join(repo, "setup.cmd"),
        '@echo off\r\n>setup-observed.txt echo "%~1"\r\n',
      );
      git(repo, ["add", "setup.cmd"]);
      git(repo, ["commit", "-qm", "add setup shim"]);
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [],
          setupCommands: [
            {
              // Repository-local scripts must use an explicit relative
              // spelling: bare names are deliberately resolved only through
              // PATH so worktree contents cannot hijack trusted tools.
              executable: "./setup",
              args: ["value with spaces & percent%"],
            },
          ],
        },
      });
      const result = createIssueWorktree(repo, "19", "windows batch setup", "fix");
      expect(result.setup?.status).toBe("ran");
      expect(readFileSync(path.join(result.path, "setup-observed.txt"), "utf8").trim()).toBe(
        '"value with spaces & percent%"',
      );
    },
  );
});

describe("PR worktrees", () => {
  test("creates a PR worktree through gh and skips setup by default", () => {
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
      const result = createPrWorktree(repo, "55");
      expect(result.status).toBe("created");
      expect(realpathSync.native(result.path)).toBe(
        realpathSync.native(path.join(path.dirname(repo), "repo-wt-pr-55")),
      );
      expect(result.branch).toBeUndefined();
      expect(git(repo, ["branch", "--list", "dependabot/npm/x"]).trim()).toBe("");
      expect(result.nextAction).toMatchObject({ skill: "factory-triage", arguments: ["55"] });
      expect(result.cleanupCommand).toBe(
        `npx --yes sfactory@${packageVersion()} worktree clean --pr 55`,
      );
      expect(result.setup?.status).toBe("skipped");
    } finally {
      restore();
    }
  });

  test("honors noFetch for PR worktree creation", () => {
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
      const result = createPrWorktree(repo, "56", { noFetch: true });
      expect(result.status).toBe("created");
      expect(result.warnings.some((warning) => warning.includes("unable to fetch"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("does not reuse or fail on a pre-existing local branch with the PR head name", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    git(repo, ["branch", "dependabot/npm/x"]);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    try {
      const result = createPrWorktree(repo, "69");
      expect(result.status).toBe("created");
      expect(result.branch).toBeUndefined();
    } finally {
      restore();
    }
  });

  test("does not execute setup commands or copy files for an untrusted PR", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [{ from: ".env.example", to: ".env.local", ifMissing: true }],
        setupCommands: [{ shellCommand: "touch setup-ran" }],
        prSetup: "never",
        trustedPrAuthors: [],
      },
    });
    const restore = installFakeGh(repo, { pr: fakeGhPrHandler("outside/change", "external-user") });
    try {
      approvePrHead(repo, 57, ["untrusted"]);
      const result = createPrWorktree(repo, "57");
      expect(result.setup?.status).toBe("skipped");
      expect(result.setup?.reason).toBe("prSetup is never");
      expect(existsSync(path.join(result.path, "setup-ran"))).toBe(false);
      expect(existsSync(path.join(result.path, ".env.local"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("removes the worktree when trusted setup fails so a retry cannot reuse a partial state", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [{ executable: "node", args: ["-e", "process.exit(1)"] }],
        prSetup: "trusted-authors",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    try {
      const worktreeDir = path.join(path.dirname(repo), "repo-wt-pr-56");
      expect(() => createPrWorktree(repo, "56")).toThrow(/setup command failed/);
      expect(existsSync(worktreeDir)).toBe(false);
      expect(git(repo, ["worktree", "list", "--porcelain"])).not.toContain("repo-wt-pr-56");
      expect(git(repo, ["branch", "--list", "dependabot/npm/x"]).trim()).toBe("");
    } finally {
      restore();
    }
  });

  test("refuses an untrusted PR author by default", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: [],
      },
    });
    const restore = installFakeGh(repo, { pr: fakeGhPrHandler("outside/change", "external-user") });
    try {
      expect(() => createPrWorktree(repo, "58")).toThrow(
        /requires explicit operator approval for untrusted/,
      );
      expect(existsSync(path.join(path.dirname(repo), "repo-wt-pr-58"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("blocks control-plane PR changes unless explicitly approved", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const filesJson = '[{"path":".devin/hooks.v1.json"}]';
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot", filesJson, 1),
    });
    try {
      expect(() => createPrWorktree(repo, "59")).toThrow(/control-plane/);
      approvePrHead(repo, 59, ["control-plane"]);
      const approved = createPrWorktree(repo, "59");
      expect(approved.status).toBe("created");
    } finally {
      restore();
    }
  });

  test("refuses incomplete PR file metadata because control-plane changes cannot be ruled out", () => {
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
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot", "[]", 101),
    });
    try {
      expect(() => createPrWorktree(repo, "60")).toThrow(
        /requires explicit operator approval for control-plane/,
      );
    } finally {
      restore();
    }
  });

  test("refuses checkout-controlled relative hooks before any hook can execute", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    mkdirSync(path.join(repo, ".githooks"), { recursive: true });
    const hook = path.join(repo, ".githooks/post-checkout");
    writeFileSync(hook, "#!/bin/sh\ntouch hook-ran\n");
    chmodSync(hook, 0o755);
    git(repo, ["config", "core.hooksPath", ".githooks"]);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    try {
      expect(() => createPrWorktree(repo, "61")).toThrow(/core\.hooksPath is relative/);
      expect(existsSync(path.join(repo, "hook-ran"))).toBe(false);
      expect(existsSync(path.join(path.dirname(repo), "repo-wt-pr-61"))).toBe(false);
    } finally {
      restore();
    }
  });

  test.skipIf(process.platform === "win32")(
    "refuses a default hook symlinked into checkout-controlled content",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo, {
        worktree: {
          copyFiles: [],
          setupCommands: [],
          prSetup: "never",
          trustedPrAuthors: ["app/dependabot"],
        },
      });
      const futurePrHook = path.join(path.dirname(repo), "repo-wt-pr-65", "post-checkout");
      const hooksDir = path.join(repo, ".git", "hooks");
      mkdirSync(hooksDir);
      symlinkSync(futurePrHook, path.join(hooksDir, "post-checkout"));
      const restore = installFakeGh(repo, {
        pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
      });
      try {
        expect(() => createPrWorktree(repo, "65")).toThrow(/symlink into repository-controlled/);
        expect(existsSync(path.join(repo, "hook-ran"))).toBe(false);
      } finally {
        restore();
      }
    },
  );

  test("refuses stale PR worktree reuse when HEAD no longer matches PR metadata", () => {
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
      const created = createPrWorktree(repo, "62");
      writeFileSync(path.join(created.path, "local-change.txt"), "stale\n");
      git(created.path, ["add", "local-change.txt"]);
      git(created.path, ["commit", "-qm", "local change"]);
      expect(() => createPrWorktree(repo, "62")).toThrow(/does not match PR #62 head/);
      expect(existsSync(created.path)).toBe(true);
    } finally {
      restore();
    }
  });

  test("permits an absolute hooks path outside repository-controlled content", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const externalHooks = path.join(makeTempDir(), "hooks");
    mkdirSync(externalHooks, { recursive: true });
    git(repo, ["config", "core.hooksPath", externalHooks]);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    try {
      expect(createPrWorktree(repo, "63").status).toBe("created");
    } finally {
      restore();
    }
  });

  test("refuses an absolute hooks path inside another linked worktree", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    git(repo, ["branch", "sibling"]);
    const sibling = path.join(path.dirname(repo), "repo-sibling");
    git(repo, ["worktree", "add", "-q", sibling, "sibling"]);
    const hooks = path.join(sibling, "hooks");
    mkdirSync(hooks, { recursive: true });
    git(repo, ["config", "core.hooksPath", hooks]);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    try {
      expect(() => createPrWorktree(repo, "66")).toThrow(/inside repository-controlled content/);
      expect(existsSync(path.join(path.dirname(repo), "repo-wt-pr-66"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("refuses checkout-controlled hooks enabled only in the linked-worktree gitdir context", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const controlledHooks = path.join(repo, "conditional-hooks");
    mkdirSync(controlledHooks, { recursive: true });
    const hook = path.join(controlledHooks, "post-checkout");
    writeFileSync(hook, '#!/bin/sh\necho ran > "$(dirname "$0")/hook-ran"\n');
    chmodSync(hook, 0o755);
    const includeFile = path.join(makeTempDir(), "conditional-gitconfig");
    git(repo, ["config", "--file", includeFile, "core.hooksPath", controlledHooks]);
    git(repo, ["config", "includeIf.gitdir:**/repo-wt-pr-67.path", includeFile]);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    try {
      expect(() => createPrWorktree(repo, "67")).toThrow(/inside repository-controlled content/);
      expect(existsSync(path.join(controlledHooks, "hook-ran"))).toBe(false);
      expect(existsSync(path.join(path.dirname(repo), "repo-wt-pr-67"))).toBe(false);
    } finally {
      restore();
    }
  });

  test("disables even trusted external hooks while creating a PR worktree", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const externalHooks = path.join(makeTempDir(), "hooks");
    mkdirSync(externalHooks, { recursive: true });
    const hook = path.join(externalHooks, "post-checkout");
    writeFileSync(hook, '#!/bin/sh\necho ran > "$(dirname "$0")/hook-ran"\n');
    chmodSync(hook, 0o755);
    git(repo, ["config", "core.hooksPath", externalHooks]);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    const previousGitConfigParameters = process.env.GIT_CONFIG_PARAMETERS;
    process.env.GIT_CONFIG_PARAMETERS = `'core.hooksPath'='${externalHooks}'`;
    try {
      expect(createPrWorktree(repo, "68").status).toBe("created");
      expect(existsSync(path.join(externalHooks, "hook-ran"))).toBe(false);
    } finally {
      if (previousGitConfigParameters === undefined) {
        delete process.env.GIT_CONFIG_PARAMETERS;
      } else {
        process.env.GIT_CONFIG_PARAMETERS = previousGitConfigParameters;
      }
      restore();
    }
  });

  test("disables hooks when inherited count-based git config overrides exist", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const externalHooks = path.join(makeTempDir(), "hooks");
    mkdirSync(externalHooks, { recursive: true });
    const hook = path.join(externalHooks, "post-checkout");
    writeFileSync(hook, '#!/bin/sh\necho ran > "$(dirname "$0")/hook-ran"\n');
    chmodSync(hook, 0o755);
    const restore = installFakeGh(repo, {
      pr: fakeGhPrHandler("dependabot/npm/x", "app/dependabot"),
    });
    const previous = {
      count: process.env.GIT_CONFIG_COUNT,
      key: process.env.GIT_CONFIG_KEY_0,
      value: process.env.GIT_CONFIG_VALUE_0,
    };
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "core.hooksPath";
    process.env.GIT_CONFIG_VALUE_0 = externalHooks;
    try {
      expect(createPrWorktree(repo, "70").status).toBe("created");
      expect(existsSync(path.join(externalHooks, "hook-ran"))).toBe(false);
    } finally {
      for (const [name, value] of [
        ["GIT_CONFIG_COUNT", previous.count],
        ["GIT_CONFIG_KEY_0", previous.key],
        ["GIT_CONFIG_VALUE_0", previous.value],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      restore();
    }
  });

  test("removes a newly created PR worktree when checkout lands on the wrong head", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prSetup: "never",
        trustedPrAuthors: ["app/dependabot"],
      },
    });
    const handler = `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args[0] === "view") {
  const oid = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  console.log(JSON.stringify({
    headRefName: "dependabot/npm/x",
    headRefOid: oid,
    author: { login: "app/dependabot" },
    files: [],
    changedFiles: 0,
  }));
  process.exit(0);
}
if (args[0] === "checkout") {
  if (!args.includes("--detach")) process.exit(1);
  fs.writeFileSync("wrong.txt", "wrong\\n");
  execFileSync("git", ["add", "wrong.txt"], { stdio: "inherit" });
  execFileSync("git", ["commit", "-qm", "wrong"], { stdio: "inherit" });
  process.exit(0);
}
process.exit(1);`;
    const restore = installFakeGh(repo, {
      pr: handler,
      api: fakeGitHubApi({
        pulls: [
          {
            number: 64,
            title: "fake pull request",
            headRef: "dependabot/npm/x",
            author: "app/dependabot",
            files: [],
            changedFiles: 0,
          },
        ],
      }),
    });
    try {
      const worktreeDir = path.join(path.dirname(repo), "repo-wt-pr-64");
      expect(() => createPrWorktree(repo, "64")).toThrow(/does not match PR #64 head/);
      expect(existsSync(worktreeDir)).toBe(false);
    } finally {
      restore();
    }
  });
});
