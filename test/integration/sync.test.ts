import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { syncProject } from "../../src/sync/sync-project.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("syncProject", () => {
  test("installs managed runtime, skills, hooks, context, and AGENTS block idempotently", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const first = syncProject(repo, { packageScripts: false });
    expect(first.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory/runtime/hooks/guard-exec.js"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory/runtime/hooks/guard-exec.d.ts"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/runtime/cli.js"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/runtime/sync/sync-project.js"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/runtime/package.json"))).toBe(true);
    expect(existsSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"))).toBe(true);
    expect(existsSync(path.join(repo, ".devin/hooks.v1.json"))).toBe(true);
    expect(readFileSync(path.join(repo, "AGENTS.md"), "utf8")).toContain("BEGIN software-factory");
    expect(existsSync(path.join(repo, ".factory/manifest.json"))).toBe(true);

    const second = syncProject(repo, { check: true, packageScripts: false });
    expect(second.conflicts).toEqual([]);
    expect(second.changed).toEqual([]);
  });

  test("installs the optional git hook once and keeps it managed in later syncs", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const first = syncProject(repo, { installGitHook: true });
    expect(first.conflicts).toEqual([]);
    const hookPath = path.join(repo, ".githooks/pre-push");
    expect(existsSync(hookPath)).toBe(true);
    expect(readFileSync(hookPath, "utf8")).toContain("refs/heads/main");
    const second = syncProject(repo, { check: true });
    expect(second.conflicts).toEqual([]);
    expect(second.changed).toEqual([]);
  });

  test("does not overwrite an unrecognized existing pre-push hook", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    mkdirSync(path.join(repo, ".githooks"), { recursive: true });
    writeFileSync(path.join(repo, ".githooks/pre-push"), "#!/usr/bin/env bash\necho custom\n");
    const result = syncProject(repo, { installGitHook: true });
    expect(result.conflicts.some((item) => item.includes(".githooks/pre-push"))).toBe(true);
    expect(readFileSync(path.join(repo, ".githooks/pre-push"), "utf8")).toContain("echo custom");
  });

  test("renders npm worktree commands after adding package aliases", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "node-consumer",
        devDependencies: { "@tylersanderson/software-factory": "0.1.0" },
      }),
    );
    const result = syncProject(repo, { packageScripts: true });
    expect(result.conflicts).toEqual([]);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toContain("`npm run factory:worktree -- <issue-number>`");
    expect(context).toContain("`npm run factory:worktree:pr -- <pr-number>`");
  });

  test("preserves package.json bytes when factory aliases are already correct", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const original = `{
    "name": "node-consumer",
    "scripts": {
      "factory:worktree": "software-factory worktree create",
      "factory:worktree:clean": "software-factory worktree clean",
      "factory:worktree:pr": "software-factory worktree create-pr",
      "factory:worktree:pr:clean": "software-factory worktree clean-pr"
    },
    "devDependencies": { "@tylersanderson/software-factory": "0.1.0" }
  }`;
    writeFileSync(path.join(repo, "package.json"), original);
    const result = syncProject(repo, { packageScripts: true });
    expect(result.conflicts).toEqual([]);
    expect(result.changed).not.toContain("package.json");
    expect(readFileSync(path.join(repo, "package.json"), "utf8")).toBe(original);
  });

  test("conflicts rather than overwriting custom or legacy factory package scripts", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const original = `${JSON.stringify(
      {
        name: "node-consumer",
        scripts: { "factory:worktree": "bash scripts/factory/worktree.sh" },
      },
      null,
      2,
    )}\n`;
    writeFileSync(path.join(repo, "package.json"), original);
    const result = syncProject(repo, { packageScripts: true });
    expect(result.conflicts.some((item) => item.includes("factory:worktree"))).toBe(true);
    expect(readFileSync(path.join(repo, "package.json"), "utf8")).toBe(original);
  });

  test("renders npx worktree commands for local package consumers without aliases", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "node-consumer",
        devDependencies: { "@tylersanderson/software-factory": "0.1.0" },
      }),
    );
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toContain("`npx software-factory worktree create <issue-number>`");
  });

  test("fresh hook output matches the packaged hooks template", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo);
    const generated = JSON.parse(readFileSync(path.join(repo, ".devin/hooks.v1.json"), "utf8"));
    const template = JSON.parse(
      readFileSync(path.resolve("assets/templates/hooks.v1.json"), "utf8"),
    );
    expect(generated).toEqual(template);
  });

  test("preserves unrelated hooks while replacing factory hook entries", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    mkdirSync(path.join(repo, ".devin"), { recursive: true });
    writeFileSync(
      path.join(repo, ".devin", "hooks.v1.json"),
      JSON.stringify({
        PreToolUse: [{ matcher: "^other$", hooks: [{ type: "command", command: "echo ok" }] }],
      }),
    );
    syncProject(repo);
    const hooks = JSON.parse(readFileSync(path.join(repo, ".devin", "hooks.v1.json"), "utf8")) as {
      PreToolUse: { matcher: string }[];
    };
    expect(hooks.PreToolUse.some((entry) => entry.matcher === "^other$")).toBe(true);
    expect(hooks.PreToolUse.some((entry) => entry.matcher === "^exec$")).toBe(true);
  });

  test("preserves user hooks co-located in the factory matcher entry", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    mkdirSync(path.join(repo, ".devin"), { recursive: true });
    writeFileSync(
      path.join(repo, ".devin", "hooks.v1.json"),
      JSON.stringify({
        PreToolUse: [
          {
            matcher: "^exec$",
            hooks: [
              {
                type: "command",
                command: 'node "$DEVIN_PROJECT_DIR/.factory/runtime/hooks/guard-exec.js"',
              },
              { type: "command", command: "echo custom-user-hook" },
            ],
          },
        ],
      }),
    );
    syncProject(repo);
    const hooks = JSON.parse(readFileSync(path.join(repo, ".devin", "hooks.v1.json"), "utf8")) as {
      PreToolUse: { matcher: string; hooks: { command: string }[] }[];
    };
    const allCommands = hooks.PreToolUse.flatMap((entry) =>
      entry.hooks.map((hook) => hook.command),
    );
    expect(allCommands.some((command) => command.includes("echo custom-user-hook"))).toBe(true);
    expect(allCommands.some((command) => command.includes(".factory/runtime/hooks/"))).toBe(true);
  });

  test("check with packageScripts does not report stale context after package.json revert", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const originalPackage = JSON.stringify({
      name: "node-consumer",
      devDependencies: { "@tylersanderson/software-factory": "0.1.0" },
    });
    writeFileSync(path.join(repo, "package.json"), originalPackage);
    const first = syncProject(repo, { packageScripts: true });
    expect(first.conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, ".factory/context.md"), "utf8")).toContain(
      "`npm run factory:worktree -- <issue-number>`",
    );

    // The user edits package.json (which the factory does not own) back to
    // the original scripts; the rendered context must still reflect the
    // post-sync aliases rather than the on-disk pre-sync state.
    writeFileSync(path.join(repo, "package.json"), originalPackage);
    const check = syncProject(repo, { check: true, packageScripts: true });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toContain("package.json");
    expect(check.changed).not.toContain(".factory/context.md");
  });

  test("reports user modifications to managed files", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo);
    const managed = path.join(repo, ".agents/skills/factory-run/SKILL.md");
    writeFileSync(managed, "user edit\n");
    const check = syncProject(repo, { check: true });
    expect(check.conflicts.some((item) => item.includes("factory-run/SKILL.md"))).toBe(true);
    const forced = syncProject(repo, { force: true });
    expect(forced.conflicts).toEqual([]);
    expect(readFileSync(managed, "utf8")).toContain("# factory-run");
  });

  test("reports user modifications to generated context", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo);
    writeFileSync(path.join(repo, ".factory/context.md"), "user edit\n");
    const check = syncProject(repo, { check: true });
    expect(check.conflicts.some((item) => item.includes(".factory/context.md"))).toBe(true);
  });

  test("does not partially write valid changes when another managed file conflicts", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, { verifyCommand: "npm run old-verify" });
    syncProject(repo);
    const originalContext = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    writeFileSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"), "user edit\n");
    writeFactoryConfig(repo, { verifyCommand: "npm run new-verify" });
    const result = syncProject(repo);
    expect(result.conflicts.length).toBeGreaterThan(0);
    expect(readFileSync(path.join(repo, ".factory/context.md"), "utf8")).toBe(originalContext);
  });

  test("runtime hooks execute in a commonjs consumer because nested package type is module", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "commonjs-consumer", type: "commonjs" }),
    );
    const result = syncProject(repo);
    expect(result.conflicts).toEqual([]);
    expect(
      JSON.parse(readFileSync(path.join(repo, ".factory/runtime/package.json"), "utf8")),
    ).toEqual({ type: "module" });
    const hook = spawnSync(
      process.execPath,
      [path.join(repo, ".factory/runtime/hooks/guard-exec.js")],
      {
        input: JSON.stringify({ tool_input: { command: "gh pr merge 1", workdir: repo } }),
        encoding: "utf8",
        env: { ...process.env, DEVIN_PROJECT_DIR: repo },
      },
    );
    expect(hook.status).toBe(2);
    expect(hook.stdout).toContain('"decision":"block"');
  });

  test.skipIf(process.platform === "win32")("rejects symlinks in managed output paths", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    mkdirSync(path.join(repo, ".agents/skills/factory-run"), { recursive: true });
    symlinkSync(
      path.join(repo, "README.md"),
      path.join(repo, ".agents/skills/factory-run/SKILL.md"),
    );
    expect(() => syncProject(repo)).toThrow(/symlink/);
  });

  test.skipIf(process.platform === "win32")(
    "rejects dangling symlinks in managed output paths",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      mkdirSync(path.join(repo, ".agents/skills"), { recursive: true });
      symlinkSync(path.join(repo, "missing-target"), path.join(repo, ".agents/skills/factory-run"));
      expect(() => syncProject(repo)).toThrow(/symlink/);
    },
  );

  test.skipIf(process.platform === "win32")(
    "rejects symlinked managed directories before scanning",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const outside = path.join(path.dirname(repo), "outside-managed-tree");
      mkdirSync(outside, { recursive: true });
      writeFileSync(path.join(outside, "do-not-touch.txt"), "important\n");
      mkdirSync(path.join(repo, ".agents/skills"), { recursive: true });
      symlinkSync(outside, path.join(repo, ".agents/skills/factory-run"));
      expect(() => syncProject(repo, { force: true })).toThrow(/symlink/);
      expect(readFileSync(path.join(outside, "do-not-touch.txt"), "utf8")).toBe("important\n");
    },
  );

  test("runtime hooks execute in an esm consumer", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "esm-consumer", type: "module" }),
    );
    syncProject(repo);
    const hook = spawnSync(
      process.execPath,
      [path.join(repo, ".factory/runtime/hooks/guard-exec.js")],
      {
        input: JSON.stringify({ tool_input: { command: "npm test", workdir: repo } }),
        encoding: "utf8",
        env: { ...process.env, DEVIN_PROJECT_DIR: repo },
      },
    );
    expect(hook.status).toBe(0);
  });
});
