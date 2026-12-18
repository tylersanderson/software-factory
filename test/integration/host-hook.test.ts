import { spawnSync } from "node:child_process";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { writeFileSync } from "node:fs";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const hostHook = path.resolve(process.cwd(), "dist/hooks/host-hook.js");

function runHostHook(host: string, kind: string, input: unknown, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [hostHook, host, kind], {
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

  test("malformed guard input fails closed with host-specific deny output", () => {
    const result = spawnSync(process.execPath, [hostHook, "gemini", "guard"], {
      input: "not json",
      encoding: "utf8",
      env: process.env,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"decision":"deny"');
    expect(result.stdout).toContain("software-factory guard unavailable");
  });

  test.each(["claude", "codex", "cursor", "windsurf", "gemini"] as const)(
    "%s fails closed when the payload has no shell command",
    (host) => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const result = runHostHook(host, "guard", { cwd: repo });
      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain("software-factory guard unavailable");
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
