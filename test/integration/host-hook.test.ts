import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";
import { injectManagedFile } from "../helpers/managed-fixture.js";
import { expectCliSuccess, runCli } from "../helpers/cli.js";
import { PROCESS_HEAVY_WINDOWS_TIMEOUT_MS } from "../helpers/test-timeouts.js";

afterEach(() => cleanupTempDirs());

const hostHook = path.resolve(process.cwd(), "dist/hooks/host-hook.js");

function writeStaleProjectDocsRuntime(runtimeRoot: string): void {
  const configPath = path.join(runtimeRoot, "core", "config.js");
  const current = readFileSync(configPath, "utf8");
  const marker = "projectDocs: validateProjectDocs(input),";
  expect(current).toContain(marker);
  writeFileSync(
    configPath,
    current.replace(marker, 'projectDocs: readStringArray(input.projectDocs, "projectDocs"),'),
  );
}

function writeObjectFormProjectDocsConfig(repo: string): void {
  writeFactoryConfig(repo, {
    runtimeCompatibility: { requiredFeatures: ["project-docs-object-form"] },
    projectDocs: [
      "AGENTS.md",
      {
        path: "docs/conditional.md",
        retrieval: "on-demand",
        trigger: "the documented condition occurs",
        cue: "Compact deterministic cue.",
      },
    ],
  });
}

function markPrimaryRuntime(runtimeRoot: string): void {
  const guardPath = path.join(runtimeRoot, "core", "guard.js");
  const current = readFileSync(guardPath, "utf8");
  const start = current.indexOf("export function evaluateExecCommand");
  const end = start === -1 ? -1 : current.indexOf("\n}\n", start);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  const replacement =
    'export function evaluateExecCommand() { return { allowed: false, reason: "primary runtime marker" }; }\n';
  writeFileSync(guardPath, `${current.slice(0, start)}${replacement}${current.slice(end + 3)}`);
}

function runHostHook(
  host: string,
  kind: string,
  input: unknown,
  env: NodeJS.ProcessEnv = {},
  hookPath = hostHook,
) {
  return spawnSync(process.execPath, [hookPath, host, kind], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

describe("host hook adapters", () => {
  test.each([
    ["claude", { tool_input: { command: "gh pr merge 1" } }, '"permissionDecision":"deny"'],
    ["codex", { tool_input: { command: "gh pr merge 1" } }, '"permissionDecision":"deny"'],
    ["cursor", { command: "gh pr merge 1" }, '"permission":"deny"'],
    ["gemini", { tool_input: { command: "gh pr merge 1" } }, '"decision":"deny"'],
  ] as const)("%s denies a forbidden merge with host-specific JSON", (host, payload, expected) => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHostHook(host, "guard", { cwd: repo, ...payload });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(expected);
  });

  test("devin denies a forbidden merge with Devin block JSON and exit code 2", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHostHook("devin", "guard", {
      cwd: repo,
      tool_input: { command: "gh pr merge 1" },
    });
    expect(result.status).toBe(2);
    expect(result.stdout).toContain('"decision":"block"');
  });

  test("windsurf denies a forbidden merge with exit code 2 and stderr", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHostHook("windsurf", "guard", {
      tool_info: { command_line: "gh pr merge 1", cwd: repo },
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("merge");
  });

  test("allows ordinary commands without host output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHostHook("claude", "guard", {
      cwd: repo,
      tool_input: { command: "git status --short" },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  test("host guard fails closed when project config is malformed", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, ".factory", "config.json"), "{not json\n");
    const result = runHostHook("claude", "guard", {
      cwd: repo,
      tool_input: { command: "npm run verify" },
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("Repair .factory/config.json");
  });

  test("stale vendored runtime reports compatibility skew with exact managed recovery guidance", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    writeStaleProjectDocsRuntime(path.join(repo, ".factory", "runtime"));
    writeObjectFormProjectDocsConfig(repo);

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: repo, tool_input: { command: "git status --short" } },
      {},
      path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("likely vendored runtime/config compatibility skew");
    expect(result.stdout).toContain("sfactory-config-compatibility=legacy-project-docs-boundary");
    if (process.platform === "win32") {
      expect(result.stdout).toContain("PowerShell");
      expect(result.stdout).toContain("Command Prompt (cmd)");
    } else {
      expect(result.stdout).toContain("POSIX shell (bash, zsh, or sh)");
    }
    expect(result.stdout).toContain("--cwd");
    expect(result.stdout).toContain(" sync");
    expect(result.stdout).toContain("do not hand-edit .factory/runtime");
    expect(result.stdout).not.toContain("Repair .factory/config.json or run");
  });

  test("vendored runtime classifies a representative future additive parse failure from its machine-readable marker", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    writeFactoryConfig(repo, {
      runtimeCompatibility: { requiredFeatures: ["future-additive-form"] },
      futureAdditiveConfiguration: { enabled: true },
    });
    const runtimeConfigPath = path.join(repo, ".factory", "runtime", "core", "config.js");
    const runtimeConfig = readFileSync(runtimeConfigPath, "utf8");
    const validateMarker = "export function validateConfig(input) {";
    expect(runtimeConfig).toContain(validateMarker);
    writeFileSync(
      runtimeConfigPath,
      runtimeConfig.replace(
        validateMarker,
        `${validateMarker}
        throw new Error("future config form");`,
      ),
    );

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: repo, tool_input: { command: "git status --short" } },
      {},
      path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED");
    expect(result.stdout).toContain("future-additive-form");
    expect(result.stdout).toContain("sfactory-config-compatibility=unsupported-runtime-feature");
    expect(result.stdout).toContain("likely vendored runtime/config compatibility skew");
    expect(result.stdout).not.toContain("Repair .factory/config.json or run");
  });

  test("stale runtime guidance does not misclassify malformed object-form projectDocs", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    writeStaleProjectDocsRuntime(path.join(repo, ".factory", "runtime"));
    writeFactoryConfig(repo, {
      projectDocs: [
        {
          path: "docs/conditional.md",
          retrieval: "on-demand",
          trigger: "the documented condition occurs",
        },
      ],
    });

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: repo, tool_input: { command: "git status --short" } },
      {},
      path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("Repair .factory/config.json");
    expect(result.stdout).not.toContain("compatibility skew");
  });

  test("local overlay failures are not misclassified as committed-config runtime skew", () => {
    const repo = createGitRepo();
    writeObjectFormProjectDocsConfig(repo);
    writeFileSync(
      path.join(repo, ".factory", "config.local.json"),
      JSON.stringify({ schemaVersion: 2 }),
    );

    const result = runHostHook("claude", "guard", {
      cwd: repo,
      tool_input: { command: "git status --short" },
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("config.local.json");
    expect(result.stdout).toContain("Repair .factory/config.local.json");
    expect(result.stdout).not.toContain("compatibility skew");
    expect(result.stdout).not.toContain("sfactory-config-compatibility=");
    expect(result.stdout).not.toContain("do not hand-edit .factory/runtime");
  });

  test("a vendored linked-worktree hook delegates to the trusted primary runtime", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory runtime"]);
    const linked = path.join(path.dirname(repo), "repo-linked-wt");
    git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    writeStaleProjectDocsRuntime(path.join(linked, ".factory", "runtime"));
    writeObjectFormProjectDocsConfig(repo);
    markPrimaryRuntime(path.join(repo, ".factory", "runtime"));

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: linked, tool_input: { command: "git status --short" } },
      {},
      path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("primary runtime marker");
  });

  test("a vendored linked-worktree hook delegates when runtime package versions differ", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory runtime"]);
    const linked = path.join(path.dirname(repo), "repo-linked-wt");
    git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    writeFileSync(
      path.join(linked, ".factory", "runtime", "package.json"),
      '{ "type": "module", "version": "0.0.0-stale" }\n',
    );
    markPrimaryRuntime(path.join(repo, ".factory", "runtime"));

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: linked, tool_input: { command: "git status --short" } },
      {},
      path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("primary runtime marker");
  });

  test("a vendored linked-worktree hook delegates any local config parse failure before diagnosing it", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory runtime"]);
    const linked = path.join(path.dirname(repo), "repo-linked-wt");
    git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    const linkedConfigPath = path.join(linked, ".factory", "runtime", "core", "config.js");
    const linkedConfig = readFileSync(linkedConfigPath, "utf8");
    const validateMarker = "export function validateConfig(input) {";
    expect(linkedConfig).toContain(validateMarker);
    writeFileSync(
      linkedConfigPath,
      linkedConfig.replace(
        validateMarker,
        `${validateMarker}\n        throw new Error("future config form");`,
      ),
    );
    markPrimaryRuntime(path.join(repo, ".factory", "runtime"));

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: linked, tool_input: { command: "git status --short" } },
      {},
      path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("primary runtime marker");
    expect(result.stdout).not.toContain("Repair .factory/config.json");
  });

  test("delegation fails closed with host deny output when the primary runtime throws", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory runtime"]);
    const linked = path.join(path.dirname(repo), "repo-linked-wt");
    git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    writeFileSync(
      path.join(linked, ".factory", "runtime", "package.json"),
      '{ "type": "module", "version": "0.0.0-stale" }\n',
    );
    writeFileSync(
      path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"),
      'export async function runHostGuard() { throw new Error("primary boom"); }\nexport async function runHostSessionStart() { return 0; }\n',
    );

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: linked, tool_input: { command: "gh pr merge 1" } },
      {},
      path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("failed during guard evaluation");
    expect(result.stdout).toContain("primary boom");
  });

  test("delegation does not execute a runtime from an unrelated repository named by the payload", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory runtime"]);
    const linked = path.join(path.dirname(repo), "repo-linked-wt");
    git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    writeFileSync(
      path.join(linked, ".factory", "runtime", "package.json"),
      '{ "type": "module", "version": "0.0.0-stale" }\n',
    );
    const foreign = createGitRepo();
    const foreignHooks = path.join(foreign, ".factory", "runtime", "hooks");
    mkdirSync(foreignHooks, { recursive: true });
    writeFileSync(
      path.join(foreignHooks, "host-hook.js"),
      'export async function runHostGuard() { process.stdout.write("foreign runtime marker\\n"); return 0; }\nexport async function runHostSessionStart() { return 0; }\n',
    );
    writeFileSync(
      path.join(foreign, ".factory", "runtime", "package.json"),
      '{ "type": "module", "version": "9.9.9-foreign" }\n',
    );

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: foreign, tool_input: { command: "git status --short" } },
      {},
      path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stdout).not.toContain("foreign runtime marker");
  });

  test("stale vendored session-start warns with exact managed recovery guidance", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    writeStaleProjectDocsRuntime(path.join(repo, ".factory", "runtime"));
    writeObjectFormProjectDocsConfig(repo);

    const result = runHostHook(
      "claude",
      "session-start",
      { cwd: repo },
      {},
      path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("additionalContext");
    expect(result.stdout).toContain("Factory hook runtime warning");
    expect(result.stdout).toContain("likely vendored runtime/config compatibility skew");
    expect(result.stdout).toContain("--cwd");
    expect(result.stdout).toContain(" sync");
  });

  test("a vendored linked-worktree session-start delegates around local runtime config skew", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory runtime"]);
    const linked = path.join(path.dirname(repo), "repo-linked-wt");
    git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    writeStaleProjectDocsRuntime(path.join(linked, ".factory", "runtime"));
    writeObjectFormProjectDocsConfig(repo);

    const result = runHostHook(
      "claude",
      "session-start",
      { cwd: linked },
      {},
      path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("additionalContext");
    expect(result.stdout).toContain("Checkout:");
    expect(result.stdout).not.toContain("Factory hook runtime warning");
  });

  test("session-start warns when delegated primary runtime throws", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory runtime"]);
    const linked = path.join(path.dirname(repo), "repo-linked-wt");
    git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    const linkedConfigPath = path.join(linked, ".factory", "runtime", "core", "config.js");
    const linkedConfig = readFileSync(linkedConfigPath, "utf8");
    const validateMarker = "export function validateConfig(input) {";
    writeFileSync(
      linkedConfigPath,
      linkedConfig.replace(
        validateMarker,
        `${validateMarker}\n        throw new Error("future config form");`,
      ),
    );
    writeFileSync(
      path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"),
      'export async function runHostGuard() { return 0; }\nexport async function runHostSessionStart() { throw new Error("primary session boom"); }\n',
    );

    const result = runHostHook(
      "claude",
      "session-start",
      { cwd: linked },
      {},
      path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("additionalContext");
    expect(result.stdout).toContain("Factory hook runtime warning");
    expect(result.stdout).toContain("failed during session-start evaluation");
    expect(result.stdout).toContain("primary session boom");
  });

  test(
    "factory-managed sync restores a stale vendored worktree runtime without branch mutation",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      expectCliSuccess(runCli(["sync"], repo));
      const runtimeConfigPath = path.join(repo, ".factory", "runtime", "core", "config.js");
      const currentRuntimeConfig = readFileSync(runtimeConfigPath, "utf8");
      const marker = "projectDocs: validateProjectDocs(input),";
      expect(currentRuntimeConfig).toContain(marker);
      const staleRuntimeConfig = currentRuntimeConfig.replace(
        marker,
        'projectDocs: readStringArray(input.projectDocs, "projectDocs"),',
      );
      injectManagedFile(repo, ".factory/runtime/core/config.js", staleRuntimeConfig);
      git(repo, ["add", "."]);
      git(repo, ["commit", "-qm", "commit stale vendored runtime"]);
      const linked = path.join(path.dirname(repo), "repo-linked-wt");
      git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
      injectManagedFile(repo, ".factory/runtime/core/config.js", currentRuntimeConfig);
      writeObjectFormProjectDocsConfig(repo);
      const headBeforeSync = git(linked, ["rev-parse", "HEAD"]).trim();

      expectCliSuccess(runCli(["--cwd", linked, "sync"], repo));

      expect(
        readFileSync(path.join(linked, ".factory", "runtime", "core", "config.js"), "utf8"),
      ).toContain(marker);
      expect(git(linked, ["branch", "--show-current"])).toBe("");
      expect(git(linked, ["rev-parse", "HEAD"]).trim()).toBe(headBeforeSync);
      const result = runHostHook(
        "claude",
        "guard",
        { cwd: linked, tool_input: { command: "git status --short" } },
        {},
        path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
    },
  );

  test("a vendored linked-worktree hook fails closed when the trusted primary runtime is unusable", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expectCliSuccess(runCli(["sync"], repo));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory runtime"]);
    const linked = path.join(path.dirname(repo), "repo-linked-wt");
    git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
    writeStaleProjectDocsRuntime(path.join(linked, ".factory", "runtime"));
    writeObjectFormProjectDocsConfig(repo);
    const primaryEntrypoint = path.join(repo, ".factory", "runtime", "hooks", "host-hook.js");
    writeFileSync(primaryEntrypoint, "");

    const result = runHostHook(
      "claude",
      "guard",
      { cwd: linked, tool_input: { command: "git status --short" } },
      {},
      path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"permissionDecision":"deny"');
    expect(result.stdout).toContain("trusted primary vendored hook runtime");
    expect(result.stdout).toContain("sync");
  });

  test("malformed guard input fails closed with host-specific deny output", () => {
    const result = spawnSync(process.execPath, [hostHook, "gemini", "guard"], {
      input: "not json",
      encoding: "utf8",
      env: process.env,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"decision":"deny"');
    expect(result.stdout).toContain("sfactory guard unavailable");
  });

  test.each(["claude", "codex", "cursor", "windsurf", "gemini"] as const)(
    "%s fails closed when the payload has no shell command",
    (host) => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const result = runHostHook(host, "guard", { cwd: repo });
      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain("sfactory guard unavailable");
      if (host === "windsurf") expect(result.status).toBe(2);
      else expect(combined).toMatch(/deny|block/);
    },
  );

  test.each([
    ["devin", { tool_input: { command: "git status --short" } }],
    ["claude", { tool_input: { command: "git status --short" } }],
    ["codex", { tool_input: { command: "git status --short" } }],
    ["cursor", { command: "git status --short" }],
    ["windsurf", { tool_info: { command_line: "git status --short" } }],
    ["gemini", { tool_input: { command: "git status --short" } }],
  ] as const)("%s extracts an ordinary shell command from its fixture payload", (host, payload) => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHostHook(host, "guard", { cwd: repo, ...payload });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });

  test("host payload denies direct dynamic execution inside a real factory PR worktree path", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const prPath = path.join(path.dirname(repo), "repo-wt-pr-42");
    git(repo, ["worktree", "add", "--detach", prPath, "HEAD"]);
    const denied = runHostHook("claude", "guard", {
      cwd: prPath,
      tool_input: { command: "npm test" },
    });
    expect(denied.status).toBe(0);
    expect(denied.stdout).toContain('"permissionDecision":"deny"');
    expect(denied.stdout).toContain("isolated verification");

    const readOnly = runHostHook("claude", "guard", {
      cwd: prPath,
      tool_input: { command: "git status --short" },
    });
    expect(readOnly.status).toBe(0);
    expect(readOnly.stdout).toBe("");
  });

  test("devin session-start emits compatible additional context", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHostHook("devin", "session-start", { cwd: repo });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("hookSpecificOutput");
    expect(result.stdout).toContain("additionalContext");
  });

  test.each(["claude", "codex"] as const)(
    "%s session-start emits hookSpecificOutput additional context",
    (host) => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const result = runHostHook(host, "session-start", { cwd: repo });
      expect(result.status).toBe(0);
      const payload = JSON.parse(result.stdout) as {
        hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
      };
      expect(payload.hookSpecificOutput?.hookEventName).toBe("SessionStart");
      expect(payload.hookSpecificOutput?.additionalContext).toContain("Checkout:");
    },
  );

  test("gemini session-start emits top-level and fallback additional context", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHostHook("gemini", "session-start", { cwd: repo });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"additionalContext"');
    expect(result.stdout).toContain("hookSpecificOutput");
  });

  test("host session-start fully flushes large non-TTY JSON output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        copyFiles: Array.from({ length: 500 }, (_, index) => ({
          from: `.env${index}.example`,
          to: `.env${index}`,
        })),
      },
    });
    const result = runHostHook("devin", "session-start", { cwd: repo });
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(65_536);
    expect(result.stdout.endsWith("}\n")).toBe(true);
    const payload = JSON.parse(result.stdout) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(payload.hookSpecificOutput.additionalContext).toContain("Missing .env499");
  });
});

describe("guard denial audit recording", () => {
  function auditLogText(repo: string): string {
    const file = path.join(repo, ".factory", "audit", "audit.jsonl");
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  }

  test("a denied command appends a chained guard.pretool entry with a command digest only", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const command = "gh pr merge 190 --admin --secret-token=shh";
    const result = runHostHook("devin", "guard", { cwd: repo, tool_input: { command } });
    expect(result.status).toBe(2);
    const lines = auditLogText(repo).split("\n").filter(Boolean);
    expect(lines).toHaveLength(1);
    const raw = lines[0]!;
    expect(raw).not.toContain("shh");
    expect(raw).not.toContain("gh pr merge");
    const entry = JSON.parse(raw) as Record<string, unknown>;
    expect(entry.type).toBe("sfactory.audit-entry");
    expect(entry.step).toBe("guard.pretool");
    expect(entry.stepType).toBe("guard");
    expect(entry.outcome).toBe("fail_workflow");
    expect(entry.detailCode).toBe("GUARD_DENIED");
    expect(entry.inputHash).toBe(createHash("sha256").update(command, "utf8").digest("hex"));
    expect(entry.seq).toBe(1);
    expect(entry.prevHash).toBe("0".repeat(64));
    expect(entry.entryHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("a broken audit store still yields the deny response and mentions the failure", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    mkdirSync(path.join(repo, ".factory", "audit"), { recursive: true });
    writeFileSync(path.join(repo, ".factory", "audit", "audit.jsonl"), "not json\n");
    const result = runHostHook("devin", "guard", {
      cwd: repo,
      tool_input: { command: "gh pr merge 190" },
    });
    expect(result.status).toBe(2);
    expect(`${result.stdout}${result.stderr}`).toContain(
      "audit evidence for this denial was not recorded",
    );
    expect(`${result.stdout}${result.stderr}`).toContain("AUDIT_CORRUPT");
  });

  test("allowed commands perform no audit I/O", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runHostHook("devin", "guard", {
      cwd: repo,
      tool_input: { command: "git status --short" },
    });
    expect(result.status).toBe(0);
    expect(auditLogText(repo)).toBe("");
    expect(existsSync(path.join(repo, ".factory", "audit"))).toBe(false);
  });
});

describe("extended hooks (PostToolUse / SubagentStop)", () => {
  const auditPath = (repo: string) => path.join(repo, ".factory", "audit", "audit.jsonl");
  const auditEntries = (repo: string) =>
    existsSync(auditPath(repo))
      ? readFileSync(auditPath(repo), "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];

  test.each(["post-tool", "subagent-stop"] as const)(
    "%s fails closed on malformed JSON and non-object payloads",
    (kind) => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      for (const host of ["devin", "claude"]) {
        const malformed = spawnSync(process.execPath, [hostHook, host, kind], {
          input: "{",
          encoding: "utf8",
          cwd: repo,
        });
        expect(malformed.status, host).toBe(2);
        expect(malformed.stdout).toContain('"decision":"block"');
        const scalar = runHostHook(host, kind, null);
        expect(scalar.status, host).toBe(2);
      }
    },
  );

  test.each(["post-tool", "subagent-stop"] as const)(
    "%s fails closed when the primary checkout cannot be resolved",
    (kind) => {
      const nonRepo = makeNonRepoDir();
      const result = runHostHook("devin", kind, { cwd: nonRepo });
      expect(result.status).toBe(2);
      expect(result.stdout).toContain("primary checkout");
    },
  );

  test("unsupported hosts reject extended hook kinds", () => {
    const result = runHostHook("codex", "post-tool", { cwd: process.cwd() });
    expect(result.status).toBe(64);
  });

  test("post-tool blocks writes to protected .factory stores and audits hash-only entries", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const secret = "TOP-SECRET-FILE-CONTENT";
    const denied = runHostHook("devin", "post-tool", {
      cwd: repo,
      tool_name: "write",
      tool_input: {
        file_path: path.join(repo, ".factory", "approvals", "x.json"),
        content: secret,
      },
    });
    expect(denied.status).toBe(2);
    expect(denied.stdout).toContain('"decision":"block"');
    const allowed = runHostHook("claude", "post-tool", {
      cwd: repo,
      tool_name: "Write",
      tool_input: { file_path: path.join(repo, "src", "a.ts"), content: secret },
    });
    expect(allowed.status).toBe(0);
    expect(allowed.stdout).toBe("");
    const entries = auditEntries(repo);
    expect(entries.map((entry) => entry.step)).toEqual(["guard.posttool", "guard.posttool"]);
    expect(entries.map((entry) => entry.outcome)).toEqual(["fail_workflow", "pass"]);
    expect(entries[0]?.detailCode).toBe("POSTTOOL_DENIED");
    expect(readFileSync(auditPath(repo), "utf8")).not.toContain(secret);
    expect(entries[0]?.inputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("post-tool blocks write tools under SFACTORY_READ_ONLY=1 but not read tools", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const payload = (tool_name: string) => ({
      cwd: repo,
      tool_name,
      tool_input: { file_path: path.join(repo, "a.ts") },
    });
    const env = { SFACTORY_READ_ONLY: "1" };
    expect(runHostHook("devin", "post-tool", payload("edit"), env).status).toBe(2);
    expect(runHostHook("devin", "post-tool", payload("read"), env).status).toBe(0);
    expect(runHostHook("devin", "post-tool", payload("edit")).status).toBe(0);
  });

  test("subagent-stop records a hash-only audit entry and detects tampering", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const ok = runHostHook("claude", "subagent-stop", {
      cwd: repo,
      session_id: "s1",
      agent_id: "a1",
    });
    expect(ok.status).toBe(0);
    expect(auditEntries(repo).map((entry) => entry.step)).toEqual(["guard.subagent-stop"]);
    const raw = readFileSync(auditPath(repo), "utf8");
    writeFileSync(auditPath(repo), `${raw.slice(0, 20)}x${raw.slice(21)}`);
    const tampered = runHostHook("claude", "subagent-stop", { cwd: repo });
    expect(tampered.status).toBe(2);
    expect(tampered.stdout).toContain("AUDIT_CORRUPT");
  });

  test.each(["post-tool", "subagent-stop"] as const)(
    "%s in a linked worktree delegates to a version-skewed primary runtime and fails closed when it errors",
    (kind) => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      expectCliSuccess(runCli(["sync"], repo));
      git(repo, ["add", "."]);
      git(repo, ["commit", "-qm", "install factory runtime"]);
      const linked = path.join(path.dirname(repo), "repo-linked-ext-wt");
      git(repo, ["worktree", "add", "--detach", linked, "HEAD"]);
      const primaryRuntime = path.join(repo, ".factory", "runtime");
      writeFileSync(
        path.join(primaryRuntime, "package.json"),
        '{ "type": "module", "version": "0.0.0-primary" }\n',
      );
      const stub = `export async function runHostGuard() { return 0; }\nexport async function runHostSessionStart() { return 0; }\nexport async function runHostPostTool() { throw new Error("primary post boom"); }\n`;
      writeFileSync(path.join(primaryRuntime, "hooks", "host-hook.js"), stub);
      const result = runHostHook(
        "devin",
        kind,
        { cwd: linked },
        {},
        path.join(linked, ".factory", "runtime", "hooks", "host-hook.js"),
      );
      expect(result.status).toBe(2);
      expect(result.stdout).toContain('"decision":"block"');
      expect(result.stderr).toContain(
        kind === "post-tool" ? "primary post boom" : "does not support subagent-stop hooks",
      );
    },
  );
});

function makeNonRepoDir(): string {
  return mkdtempSync(path.join(tmpdir(), "factory-no-repo-"));
}
