import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import type { AgentTarget } from "../../src/core/config.js";
import { syncProject } from "../../src/sync/sync-project.js";
import {
  executeGeneratedGuard,
  extractGeneratedGuardCommand,
  shellIsAvailable,
  type HookTarget,
  type HookTestShell,
} from "../helpers/host-hooks.js";
import { PROCESS_HEAVY_WINDOWS_TIMEOUT_MS } from "../helpers/test-timeouts.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

const hookTargets = ["devin", "claude", "codex", "cursor", "windsurf", "gemini"] as const;

function writeAllTargetConfig(repo: string, hooks = true): void {
  writeFactoryConfig(repo, {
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
      if (target !== "claude" && target !== "codex") {
        expect(extracted.command, target).toBe(
          `node .factory/runtime/hooks/host-hook.js ${target} guard`,
        );
      }
      if (target === "windsurf") {
        expect(extracted.powershell, target).toBe(
          `node .factory/runtime/hooks/host-hook.js windsurf guard; if ($null -eq $LASTEXITCODE) { exit 1 } else { exit $LASTEXITCODE }`,
        );
      }
    }
  });

  test(
    "generated guard commands execute and enforce host-specific deny contracts",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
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
  );

  test("generated shell commands tolerate repository paths containing spaces", () => {
    const repo = createGitRepo("repo with spaces");
    writeFactoryConfig(repo, {
      agents: { targets: ["devin", "codex", "gemini"], hooks: true, skills: false },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    for (const target of ["devin", "codex", "gemini"] as const) {
      const denied = executeGeneratedGuard(repo, target, "gh pr merge 1");
      denyExpectation(target, `${denied.stdout}\n${denied.stderr}`, denied.status);
    }
  });

  test(
    "generated commands execute in documented shell dialects",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
    () => {
      const repo = createGitRepo();
      installAllTargets(repo);
      const shellsForTarget = (target: HookTarget): HookTestShell[] => {
        if (target === "claude") return [];
        if (process.platform === "win32") {
          if (target === "codex") return ["powershell", "pwsh", "gitbash"];
          if (target === "windsurf") return ["powershell", "pwsh"];
          return ["cmd", "powershell", "pwsh", "gitbash"];
        }
        return ["sh", "bash", "zsh"];
      };
      for (const target of hookTargets) {
        for (const shell of shellsForTarget(target)) {
          if (!shellIsAvailable(shell)) continue;
          const denied = executeGeneratedGuard(repo, target, "gh pr merge 1", { shell });
          denyExpectation(
            target,
            `${denied.stdout}
${denied.stderr}`,
            denied.status,
          );
        }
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

describe("host hook command upgrades", () => {
  test("unrecognized older Devin factory hook shapes fail closed and require force", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    mkdirSync(path.join(repo, ".devin"), { recursive: true });
    writeFileSync(
      path.join(repo, ".devin", "hooks.v1.json"),
      `${JSON.stringify(
        {
          PreToolUse: [
            {
              matcher: "^exec$",
              hooks: [
                {
                  type: "command",
                  command:
                    'node "$DEVIN_PROJECT_DIR/.factory/runtime/hooks/host-hook.js" devin guard',
                  timeout: 5,
                },
              ],
            },
            {
              matcher: "^exec$",
              hooks: [{ type: "command", command: "echo devin-user" }],
            },
          ],
        },
        null,
        2,
      )}
`,
    );

    expect(() => syncProject(repo, { packageScripts: false })).toThrow(
      /modified factory hook entry/,
    );
    const result = syncProject(repo, { packageScripts: false, force: true });
    expect(result.conflicts).toEqual([]);
    const devinHooks = readFileSync(path.join(repo, ".devin", "hooks.v1.json"), "utf8");
    expect(devinHooks).toContain("node .factory/runtime/hooks/host-hook.js");
    expect(devinHooks).not.toContain("DEVIN_PROJECT_DIR");
    expect(devinHooks).toContain("echo devin-user");
  });

  test("unrecognized older Gemini factory hook shapes fail closed and require force", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["gemini"], hooks: true, skills: false },
    });
    mkdirSync(path.join(repo, ".gemini"), { recursive: true });
    writeFileSync(
      path.join(repo, ".gemini", "settings.json"),
      `${JSON.stringify(
        {
          hooks: {
            BeforeTool: [
              {
                matcher: "run_shell_command",
                hooks: [
                  {
                    name: "sfactory-guard",
                    type: "command",
                    command:
                      'node "$GEMINI_PROJECT_DIR/.factory/runtime/hooks/host-hook.js" gemini guard',
                    timeout: 5000,
                  },
                ],
              },
            ],
          },
        },
        null,
        2,
      )}
`,
    );

    expect(() => syncProject(repo, { packageScripts: false })).toThrow(
      /modified factory hook entry/,
    );
    const result = syncProject(repo, { packageScripts: false, force: true });
    expect(result.conflicts).toEqual([]);
    const geminiHooks = readFileSync(path.join(repo, ".gemini", "settings.json"), "utf8");
    expect(geminiHooks).toContain("node .factory/runtime/hooks/host-hook.js");
    expect(geminiHooks).not.toContain("GEMINI_PROJECT_DIR/.factory/runtime/hooks/host-hook.js");
  });

  test("unrecognized older Windsurf factory hook shapes fail closed and require force", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["windsurf"], hooks: true, skills: false },
    });
    mkdirSync(path.join(repo, ".windsurf"), { recursive: true });
    writeFileSync(
      path.join(repo, ".windsurf", "hooks.json"),
      `${JSON.stringify(
        {
          hooks: {
            pre_run_command: [
              {
                command: "node .factory/runtime/hooks/host-hook.js windsurf guard",
                powershell: "node .factory/runtime/hooks/host-hook.js windsurf guard",
                show_output: false,
              },
            ],
          },
        },
        null,
        2,
      )}
`,
    );

    expect(() => syncProject(repo, { packageScripts: false })).toThrow(
      /modified factory hook entry/,
    );
    const result = syncProject(repo, { packageScripts: false, force: true });
    expect(result.conflicts).toEqual([]);
    expect(extractGeneratedGuardCommand(repo, "windsurf").powershell).toBe(
      "node .factory/runtime/hooks/host-hook.js windsurf guard; if ($null -eq $LASTEXITCODE) { exit 1 } else { exit $LASTEXITCODE }",
    );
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
        agents: { targets: [target satisfies AgentTarget], hooks: true, skills: false },
      });
      expect(syncProject(repo, { packageScripts: false }).conflicts).toEqual([]);

      writeFactoryConfig(repo, {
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
    let message = "";
    try {
      syncProject(repo, { packageScripts: false });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("modified factory hook entry");
    expect(message).toContain("user customization or an unrecognized older generated shape");
    expect(message).toContain("--force");
    expect(existsSync(file)).toBe(true);
  });
});

describe("extended hook generation", () => {
  const readJson = (repo: string, file: string) =>
    JSON.parse(readFileSync(path.join(repo, file), "utf8")) as Record<string, unknown>;

  function configure(repo: string, extendedHooks: boolean, targets: string[]): void {
    writeFactoryConfig(repo, {
      agents: { targets, hooks: true, skills: false },
      security: { lifecycleMode: "advisory", prExecutionMode: "host", extendedHooks },
    });
  }

  test("devin and claude get PostToolUse/SubagentStop only when enabled, preserving user hooks", () => {
    const repo = createGitRepo();
    configure(repo, false, ["devin", "claude", "codex", "cursor"]);
    syncProject(repo, { packageScripts: false });
    expect(readJson(repo, ".devin/hooks.v1.json")).not.toHaveProperty("PostToolUse");
    expect(readJson(repo, ".claude/settings.json").hooks).not.toHaveProperty("SubagentStop");

    const devinPath = path.join(repo, ".devin", "hooks.v1.json");
    const devin = readJson(repo, ".devin/hooks.v1.json");
    devin.PostToolUse = [{ hooks: [{ type: "command", command: "echo user-post" }] }];
    writeFileSync(devinPath, `${JSON.stringify(devin, null, 2)}\n`);
    const codexBefore = readFileSync(path.join(repo, ".codex", "hooks.json"), "utf8");
    const cursorBefore = readFileSync(path.join(repo, ".cursor", "hooks.json"), "utf8");

    configure(repo, true, ["devin", "claude", "codex", "cursor"]);
    syncProject(repo, { packageScripts: false });
    const enabled = readJson(repo, ".devin/hooks.v1.json");
    expect(JSON.stringify(enabled.PostToolUse)).toContain("echo user-post");
    expect(JSON.stringify(enabled.PostToolUse)).toContain("devin post-tool");
    expect(JSON.stringify(enabled.SubagentStop)).toContain("devin subagent-stop");
    const claudeHooks = readJson(repo, ".claude/settings.json").hooks as Record<string, unknown>;
    expect(JSON.stringify(claudeHooks.PostToolUse)).toContain("post-tool");
    expect(JSON.stringify(claudeHooks.SubagentStop)).toContain("subagent-stop");
    expect(readFileSync(path.join(repo, ".codex", "hooks.json"), "utf8")).toBe(codexBefore);
    expect(readFileSync(path.join(repo, ".cursor", "hooks.json"), "utf8")).toBe(cursorBefore);

    configure(repo, false, ["devin", "claude", "codex", "cursor"]);
    syncProject(repo, { packageScripts: false });
    const stripped = readJson(repo, ".devin/hooks.v1.json");
    expect(JSON.stringify(stripped.PostToolUse)).toContain("echo user-post");
    expect(JSON.stringify(stripped.PostToolUse)).not.toContain("post-tool");
    expect(stripped).not.toHaveProperty("SubagentStop");
    expect(readJson(repo, ".claude/settings.json").hooks).not.toHaveProperty("PostToolUse");
  });
});
