import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { AgentTarget } from "../../src/core/config.js";
import { syncProject } from "../../src/sync/sync-project.js";
import {
  executeGeneratedGuard,
  extractGeneratedGuardCommand,
  type HookTarget,
} from "../helpers/host-hooks.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const hookTargets = ["devin", "claude", "codex", "cursor", "windsurf", "gemini"] as const;

function writeAllTargetConfig(repo: string, hooks = true): void {
  writeFactoryConfig(repo, {
    schemaVersion: 3,
    agents: {
      targets: [...hookTargets],
      hooks,
      skills: true,
      instructions: true,
    },
  });
}

function installAllTargets(repo: string): void {
  writeAllTargetConfig(repo);
  const result = syncProject(repo, { packageScripts: false });
  expect(result.conflicts).toEqual([]);
}

function denyExpectation(target: HookTarget, output: string, status: number | null): void {
  if (target === "devin") {
    expect(status).toBe(2);
    expect(output).toContain('"decision":"block"');
  } else if (target === "windsurf") {
    expect(status).toBe(2);
    expect(output).toContain("merge");
  } else if (target === "cursor") {
    expect(status).toBe(0);
    expect(output).toContain('"permission":"deny"');
  } else if (target === "gemini") {
    expect(status).toBe(0);
    expect(output).toContain('"decision":"deny"');
  } else {
    expect(status).toBe(0);
    expect(output).toContain('"permissionDecision":"deny"');
  }
}

describe("generated host hook command contracts", () => {
  test("every generated host config contains an extractable factory guard command", () => {
    const repo = createGitRepo();
    installAllTargets(repo);
    for (const target of hookTargets) {
      const extracted = extractGeneratedGuardCommand(repo, target);
      const rendered = [extracted.command, ...(extracted.args ?? [])].join(" ");
      expect(rendered, target).toContain(".factory/runtime/hooks/host-hook.js");
      expect(rendered, target).toContain("guard");
    }
  });

  test.skipIf(process.platform === "win32")(
    "generated guard commands execute and enforce host-specific deny contracts",
    () => {
      const repo = createGitRepo();
      installAllTargets(repo);
      for (const target of hookTargets) {
        const denied = executeGeneratedGuard(repo, target, "gh pr merge 1");
        denyExpectation(target, `${denied.stdout}\n${denied.stderr}`, denied.status);

        const allowed = executeGeneratedGuard(repo, target, "git status --short");
        expect(allowed.status, `${target} allow stderr: ${allowed.stderr}`).toBe(0);
        expect(allowed.stdout, `${target} allow stdout`).toBe("");
      }
    },
    20_000,
  );

  test.skipIf(process.platform === "win32")(
    "generated shell commands tolerate repository paths containing spaces",
    () => {
      const repo = createGitRepo("repo with spaces");
      writeFactoryConfig(repo, {
        schemaVersion: 3,
        agents: { targets: ["devin", "codex", "gemini"], hooks: true, skills: false },
      });
      const result = syncProject(repo, { packageScripts: false });
      expect(result.conflicts).toEqual([]);
      for (const target of ["devin", "codex", "gemini"] as const) {
        const denied = executeGeneratedGuard(repo, target, "gh pr merge 1");
        denyExpectation(target, `${denied.stdout}\n${denied.stderr}`, denied.status);
      }
    },
  );

  test("generated commands resolve the trusted primary runtime from a linked worktree", () => {
    const repo = createGitRepo();
    installAllTargets(repo);
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "install factory files"]);
    git(repo, ["branch", "feature"]);
    const linked = path.join(path.dirname(repo), "linked-host-generated");
    git(repo, ["worktree", "add", "-q", linked, "feature"]);

    const codexCommand = extractGeneratedGuardCommand(repo, "codex").command;
    expect(codexCommand).toContain("git rev-parse --path-format=absolute --git-common-dir");
    expect(codexCommand).not.toContain(linked);
  });
});

describe("non-Devin host hook preservation", () => {
  const cases: {
    target: Exclude<HookTarget, "devin">;
    file: string;
    seed: unknown;
    userCommand: string;
    eventPath: (root: Record<string, unknown>) => unknown;
  }[] = [
    {
      target: "claude",
      file: ".claude/settings.json",
      seed: {
        hooks: {
          PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: "echo claude-user" }] },
          ],
        },
      },
      userCommand: "echo claude-user",
      eventPath: (root) => (root.hooks as Record<string, unknown>)?.PreToolUse,
    },
    {
      target: "codex",
      file: ".codex/hooks.json",
      seed: {
        hooks: {
          PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: "echo codex-user" }] },
          ],
        },
      },
      userCommand: "echo codex-user",
      eventPath: (root) => (root.hooks as Record<string, unknown>)?.PreToolUse,
    },
    {
      target: "cursor",
      file: ".cursor/hooks.json",
      seed: { hooks: { beforeShellExecution: [{ command: "echo cursor-user" }] } },
      userCommand: "echo cursor-user",
      eventPath: (root) => (root.hooks as Record<string, unknown>)?.beforeShellExecution,
    },
    {
      target: "windsurf",
      file: ".windsurf/hooks.json",
      seed: { hooks: { pre_run_command: [{ command: "echo windsurf-user" }] } },
      userCommand: "echo windsurf-user",
      eventPath: (root) => (root.hooks as Record<string, unknown>)?.pre_run_command,
    },
    {
      target: "gemini",
      file: ".gemini/settings.json",
      seed: {
        hooks: {
          BeforeTool: [{ hooks: [{ type: "command", command: "echo gemini-user" }] }],
        },
      },
      userCommand: "echo gemini-user",
      eventPath: (root) => (root.hooks as Record<string, unknown>)?.BeforeTool,
    },
  ];

  test.each(cases)(
    "$target install preserves pre-existing user hook entries",
    ({ target, file, seed, userCommand }) => {
      const repo = createGitRepo();
      mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(repo, file), `${JSON.stringify(seed, null, 2)}\n`);
      writeFactoryConfig(repo, {
        schemaVersion: 3,
        agents: { targets: [target satisfies AgentTarget], hooks: true, skills: false },
      });
      const result = syncProject(repo, { packageScripts: false });
      expect(result.conflicts).toEqual([]);
      const rendered = readFileSync(path.join(repo, file), "utf8");
      expect(rendered).toContain(userCommand);
      expect(rendered).toContain(".factory/runtime/hooks/host-hook.js");
    },
  );

  test.each(cases)(
    "$target disable removes factory hooks but preserves user hook entries",
    ({ target, file, seed, userCommand, eventPath }) => {
      const repo = createGitRepo();
      mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
      writeFileSync(path.join(repo, file), `${JSON.stringify(seed, null, 2)}\n`);
      writeFactoryConfig(repo, {
        schemaVersion: 3,
        agents: { targets: [target satisfies AgentTarget], hooks: true, skills: false },
      });
      expect(syncProject(repo, { packageScripts: false }).conflicts).toEqual([]);

      writeFactoryConfig(repo, {
        schemaVersion: 3,
        agents: { targets: [target satisfies AgentTarget], hooks: false, skills: false },
      });
      const disabled = syncProject(repo, { packageScripts: false });
      expect(disabled.conflicts).toEqual([]);
      const rendered = readFileSync(path.join(repo, file), "utf8");
      expect(rendered).toContain(userCommand);
      expect(rendered).not.toContain(".factory/runtime/hooks/host-hook.js");
      const parsed = JSON.parse(rendered) as Record<string, unknown>;
      expect(eventPath(parsed)).toBeDefined();
    },
  );

  test("non-Devin modified factory hook entries are not silently overwritten", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      schemaVersion: 3,
      agents: { targets: ["cursor"], hooks: true, skills: false },
    });
    expect(syncProject(repo, { packageScripts: false }).conflicts).toEqual([]);
    const file = path.join(repo, ".cursor/hooks.json");
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      hooks: { beforeShellExecution: Record<string, unknown>[] };
    };
    parsed.hooks.beforeShellExecution = parsed.hooks.beforeShellExecution.map((entry) =>
      entry.command?.toString().includes(".factory/runtime/hooks/")
        ? { ...entry, timeout: 99 }
        : entry,
    );
    writeFileSync(file, `${JSON.stringify(parsed, null, 2)}\n`);
    expect(() => syncProject(repo, { packageScripts: false })).toThrow(
      /modified factory hook entry/,
    );
    expect(existsSync(file)).toBe(true);
  });
});
