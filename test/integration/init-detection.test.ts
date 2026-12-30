import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { expectCliSuccess, runCli } from "../helpers/cli.js";
import {
  detectInstallMode,
  detectVerifyCandidates,
  detectVerifyCommand,
} from "../../src/cli/init.js";
import { cleanupTempDirs, createGitRepo, git, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const initFlags = [
  "init",
  "--yes",
  "--no-install-git-hooks",
  "--no-templates",
  "--skip-package-scripts",
  "--setup-commands",
  "--agents",
  "none",
];

interface InitConfigShape {
  baseBranch?: string;
  verifyCommand?: string;
  worktree?: {
    setupCommands?: {
      executable?: string;
      args?: string[];
      ifFileExists?: string;
    }[];
  };
}

function initAndRead(repo: string): InitConfigShape {
  const result = runCli(initFlags, repo);
  expectCliSuccess(result);
  return JSON.parse(
    readFileSync(path.join(repo, ".factory/config.json"), "utf8"),
  ) as InitConfigShape;
}

function writePackage(repo: string, value: unknown): void {
  writeFileSync(
    path.join(repo, "package.json"),
    typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`,
  );
}

describe("init package-manager and base-branch detection", () => {
  test("detects Yarn v1 lockfile setup and verify invocation", () => {
    const repo = createGitRepo();
    writePackage(repo, { name: "yarn-v1", scripts: { verify: "node test.js" } });
    writeFileSync(path.join(repo, "yarn.lock"), "# yarn lockfile v1\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand).toBe("yarn verify");
    expect(config.worktree?.setupCommands?.[0]).toMatchObject({
      executable: "yarn",
      args: ["install", "--frozen-lockfile"],
      ifFileExists: "yarn.lock",
    });
  });

  test("detects modern Yarn immutable installs from packageManager metadata", () => {
    const repo = createGitRepo();
    writePackage(repo, {
      name: "yarn-modern",
      packageManager: "yarn@4.5.0",
      scripts: { verify: "node test.js" },
    });
    writeFileSync(path.join(repo, "yarn.lock"), "__metadata:\n  version: 8\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand).toBe("yarn verify");
    expect(config.worktree?.setupCommands?.[0]?.args).toEqual(["install", "--immutable"]);
  });

  test("detects Bun text lockfiles", () => {
    const repo = createGitRepo();
    writePackage(repo, {
      name: "bun-text",
      packageManager: "bun@1.2.0",
      scripts: { verify: "bun test" },
    });
    writeFileSync(path.join(repo, "bun.lock"), "{}\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand).toBe("bun run verify");
    expect(config.worktree?.setupCommands?.[0]).toMatchObject({
      executable: "bun",
      args: ["install", "--frozen-lockfile"],
      ifFileExists: "bun.lock",
    });
  });

  test("detects Bun binary lockfiles", () => {
    const repo = createGitRepo();
    writePackage(repo, { name: "bun-binary", scripts: { verify: "bun test" } });
    writeFileSync(path.join(repo, "bun.lockb"), "binary-ish\n");
    const config = initAndRead(repo);
    expect(config.worktree?.setupCommands?.[0]).toMatchObject({
      executable: "bun",
      ifFileExists: "bun.lockb",
    });
  });

  test("does not infer setup when a non-npm packageManager lacks its matching lockfile", () => {
    const repo = createGitRepo();
    writePackage(repo, {
      name: "mismatched-manager",
      packageManager: "pnpm@9.15.0",
      scripts: { verify: "node test.js" },
    });
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand).toBe("pnpm run verify");
    expect(config.worktree?.setupCommands ?? []).toEqual([]);
  });

  test("empty verify remediation uses the package-aware CLI prefix", () => {
    const repo = createGitRepo();
    writePackage(repo, {
      name: "factory-consumer",
      dependencies: { sfactory: "0.1.0" },
    });
    const result = runCli(initFlags, repo);
    expectCliSuccess(result);
    expect(result.stdout).toContain("run npm exec -- sfactory doctor");
  });

  test("malformed package.json still permits lockfile-only npm setup detection", () => {
    const repo = createGitRepo();
    writePackage(repo, "{not json\n");
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");
    const config = initAndRead(repo);
    expect(config.verifyCommand ?? "").toBe("");
    expect(config.worktree?.setupCommands?.[0]).toMatchObject({
      executable: "npm",
      args: ["ci"],
      ifFileExists: "package-lock.json",
    });
  });

  test("uses master as the base branch when main is absent", () => {
    const repo = createGitRepo();
    git(repo, ["branch", "-m", "master"]);
    const config = initAndRead(repo);
    expect(config.baseBranch).toBe("master");
  });

  test("prefers the configured remote HEAD over local main/master fallback", () => {
    const repo = createGitRepo();
    git(repo, ["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
    git(repo, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
    const config = initAndRead(repo);
    expect(config.baseBranch).toBe("trunk");
  });
  test("detects a check package script when verify is absent", () => {
    const repo = createGitRepo();
    writePackage(repo, { name: "check-script", scripts: { check: "node check.js" } });
    expect(initAndRead(repo).verifyCommand).toBe("npm run check");
  });

  test("detects a ci package script when verify is absent", () => {
    const repo = createGitRepo();
    writePackage(repo, { name: "ci-script", scripts: { ci: "node ci.js" } });
    expect(initAndRead(repo).verifyCommand).toBe("npm run ci");
  });

  test("detects a Makefile verify target", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, "Makefile"), "verify:\n\t@echo verify\n");
    expect(initAndRead(repo).verifyCommand).toBe("make verify");
  });

  test("detects a Makefile check target", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, "Makefile"), "check:\n\t@echo check\n");
    expect(initAndRead(repo).verifyCommand).toBe("make check");
  });

  test("detects a Justfile verify target", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, "Justfile"), "verify:\n\t@echo verify\n");
    expect(initAndRead(repo).verifyCommand).toBe("just verify");
  });

  // POSIX-only: Windows detection intentionally never auto-selects
  // extensionless or `.sh` script candidates (covered by simulation below).
  test.skipIf(process.platform === "win32")(
    "detects an executable scripts/verify entrypoint",
    () => {
      const repo = createGitRepo();
      mkdirSync(path.join(repo, "scripts"), { recursive: true });
      writeFileSync(path.join(repo, "scripts", "verify"), "#!/bin/sh\nexit 0\n");
      chmodSync(path.join(repo, "scripts", "verify"), 0o755);
      expect(initAndRead(repo).verifyCommand).toBe("./scripts/verify");
    },
  );

  test("does not auto-select a non-executable scripts/verify script", () => {
    const repo = createGitRepo();
    mkdirSync(path.join(repo, "scripts"), { recursive: true });
    writeFileSync(path.join(repo, "scripts", "verify"), "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(repo, "scripts", "verify"), 0o644);
    expect(initAndRead(repo).verifyCommand ?? "").toBe("");
  });

  test("does not auto-select a non-executable scripts/verify.sh script", () => {
    const repo = createGitRepo();
    mkdirSync(path.join(repo, "scripts"), { recursive: true });
    writeFileSync(path.join(repo, "scripts", "verify.sh"), "#!/bin/sh\nexit 0\n");
    chmodSync(path.join(repo, "scripts", "verify.sh"), 0o644);
    expect(initAndRead(repo).verifyCommand ?? "").toBe("");
  });

  test("does not auto-select scripts/verify as a direct command on Windows", () => {
    const repo = createGitRepo();
    mkdirSync(path.join(repo, "scripts"), { recursive: true });
    writeFileSync(path.join(repo, "scripts", "verify"), "#!/bin/sh\nexit 0\n");
    writeFileSync(path.join(repo, "scripts", "verify.sh"), "#!/bin/sh\nexit 0\n");
    expect(detectVerifyCommand(repo, null, { platform: "win32" })).toBe("");
  });

  test("offers lower-confidence Node and polyglot verification candidates without auto-selecting them", () => {
    const repo = createGitRepo();
    writePackage(repo, {
      name: "candidate-project",
      scripts: { test: "node test.js", lint: "node lint.js", typecheck: "node typecheck.js" },
    });
    writeFileSync(path.join(repo, "pyproject.toml"), "[project]\nname='x'\n");
    writeFileSync(path.join(repo, "Cargo.toml"), "[package]\nname='x'\n");
    writeFileSync(path.join(repo, "go.mod"), "module example.com/x\n");
    writeFileSync(path.join(repo, "gradlew"), "#!/bin/sh\n");
    writeFileSync(path.join(repo, "pom.xml"), "<project/>\n");
    expect(detectVerifyCandidates(repo, null)).toEqual([
      "npm run test",
      "npm run lint",
      "npm run typecheck",
      "pytest",
      "cargo test",
      "go test ./...",
      "./gradlew check",
      "mvn test",
    ]);
    expect(initAndRead(repo).verifyCommand ?? "").toBe("");
  });

  test("detectInstallMode follows hoisted parent node_modules resolution", () => {
    const workspace = makeTempDir("sfactory-hoisted-init-");
    mkdirSync(path.join(workspace, "node_modules", "sfactory"), { recursive: true });
    writeFileSync(
      path.join(workspace, "node_modules", "sfactory", "package.json"),
      JSON.stringify({ name: "sfactory", version: "0.1.0" }),
    );
    const nested = path.join(workspace, "packages", "repo");
    mkdirSync(nested, { recursive: true });
    writePackage(nested, { name: "nested-project" });
    expect(detectInstallMode(nested)).toBe("linked");
  });
});
