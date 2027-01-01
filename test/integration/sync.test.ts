import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parseSkillFrontmatter } from "../../src/agents/adapters.js";
import { packageVersion } from "../../src/core/package-meta.js";
import { FACTORY_SKILLS } from "../../src/core/skills.js";
import { syncProject, syncProjectWithInternalOptions } from "../../src/sync/sync-project.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";
import { injectManagedFile, readManagedManifest } from "../helpers/managed-fixture.js";

afterEach(() => cleanupTempDirs());

function listFilesRecursive(root: string): string[] {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(root, entry.name);
    return entry.isDirectory() ? listFilesRecursive(absolute) : [absolute];
  });
}

describe("syncProject", () => {
  test("installs managed runtime, skills, hooks, context, and AGENTS block idempotently", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const first = syncProject(repo, { packageScripts: false });
    expect(first.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory/runtime/hooks/host-hook.js"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory/runtime/hooks/host-hook.d.ts"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/runtime/cli.js"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/runtime/sync/sync-project.js"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory/runtime/package.json"))).toBe(true);
    expect(existsSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"))).toBe(true);
    expect(existsSync(path.join(repo, ".devin/hooks.v1.json"))).toBe(true);
    expect(
      readFileSync(path.join(repo, ".factory/policies/improvement-proposals.md"), "utf8"),
    ).toBe(readFileSync(path.resolve("assets/policies/improvement-proposals.md"), "utf8"));
    expect(readFileSync(path.join(repo, "AGENTS.md"), "utf8")).toContain("BEGIN sfactory");
    expect(existsSync(path.join(repo, ".factory/manifest.json"))).toBe(true);

    const second = syncProject(repo, { check: true, packageScripts: false });
    expect(second.conflicts).toEqual([]);
    expect(second.changed).toEqual([]);
  });

  test("vendored sync manages a prettier ignore block for copied runtime", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);

    expect(readFileSync(path.join(repo, ".prettierignore"), "utf8")).toBe(
      "# BEGIN sfactory\n.factory/runtime/\n# END sfactory\n",
    );
    const prettierBin = path.resolve("node_modules/prettier/bin/prettier.cjs");
    const check = spawnSync(process.execPath, [prettierBin, "--check", ".factory/runtime"], {
      cwd: repo,
      encoding: "utf8",
    });
    expect(check.status, `${check.stdout}\n${check.stderr}`).toBe(0);

    const second = syncProject(repo, { check: true, packageScripts: false });
    expect(second.conflicts).toEqual([]);
    expect(second.changed).toEqual([]);
  });

  test("prettier ignore management preserves user entries and removes only the factory block", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, ".prettierignore"), "coverage/\n");
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, ".prettierignore"), "utf8")).toBe(
      "coverage/\n\n# BEGIN sfactory\n.factory/runtime/\n# END sfactory\n",
    );

    writeFactoryConfig(repo, {
      agents: { targets: [], hooks: true, skills: true, instructions: true },
    });
    const disabled = syncProject(repo, { packageScripts: false });
    expect(disabled.conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, ".prettierignore"), "utf8")).toBe("coverage/\n");
  });

  test("prettier ignore management does not duplicate an existing runtime ignore", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, ".prettierignore"), "coverage/\n.factory/runtime/\n");
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, ".prettierignore"), "utf8")).toBe(
      "coverage/\n.factory/runtime/\n",
    );
  });

  test("installs beta adapter files for multiple non-Devin agent targets", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: {
        targets: ["claude", "codex", "cursor", "windsurf", "gemini"],
        hooks: true,
        skills: true,
        instructions: true,
      },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);

    for (const hookPath of [
      ".claude/settings.json",
      ".codex/hooks.json",
      ".cursor/hooks.json",
      ".windsurf/hooks.json",
      ".gemini/settings.json",
    ]) {
      expect(existsSync(path.join(repo, hookPath)), hookPath).toBe(true);
      expect(readFileSync(path.join(repo, hookPath), "utf8")).toContain(
        ".factory/runtime/hooks/host-hook.js",
      );
    }
    expect(existsSync(path.join(repo, ".devin/hooks.v1.json"))).toBe(false);
    for (const skillRoot of [
      ".claude/skills",
      ".agents/skills",
      ".windsurf/skills",
      ".gemini/skills",
    ]) {
      for (const skill of FACTORY_SKILLS) {
        const skillPath = path.join(repo, skillRoot, skill, "SKILL.md");
        expect(existsSync(skillPath), `${skillRoot}/${skill}`).toBe(true);
        const frontmatter = parseSkillFrontmatter(readFileSync(skillPath, "utf8"));
        expect(frontmatter, `${skillRoot}/${skill}`).toMatchObject({
          name: skill,
        });
        expect(frontmatter?.description.length, `${skillRoot}/${skill}`).toBeGreaterThan(20);
      }
    }
    expect(existsSync(path.join(repo, ".windsurf/workflows/factory-conflict-repair.md"))).toBe(
      true,
    );
    expect(existsSync(path.join(repo, ".gemini/commands/factory-conflict-repair.toml"))).toBe(true);
    const windsurfWorkflow = readFileSync(
      path.join(repo, ".windsurf/workflows/factory-run.md"),
      "utf8",
    );
    expect(windsurfWorkflow).toContain("# factory-run");
    expect(windsurfWorkflow).toContain("description: Run the sfactory factory-run workflow.");
    expect(readFileSync(path.join(repo, ".gemini/commands/factory-run.toml"), "utf8")).toContain(
      "{{args}}",
    );

    const geminiSettings = JSON.parse(
      readFileSync(path.join(repo, ".gemini/settings.json"), "utf8"),
    ) as {
      hooks: Record<string, unknown>;
    };
    expect(geminiSettings.hooks.BeforeTool).toBeDefined();
    expect(geminiSettings.hooks.PreToolUse).toBeUndefined();

    const cursorHooks = JSON.parse(readFileSync(path.join(repo, ".cursor/hooks.json"), "utf8")) as {
      version: number;
      hooks: { beforeShellExecution: { failClosed?: boolean }[] };
    };
    expect(cursorHooks.version).toBe(1);
    expect(cursorHooks.hooks.beforeShellExecution[0]?.failClosed).toBe(true);
    const codexHooks = JSON.parse(readFileSync(path.join(repo, ".codex/hooks.json"), "utf8")) as {
      hooks: { PreToolUse: { hooks: { command?: string; commandWindows?: string }[] }[] };
    };
    const codexGuard = codexHooks.hooks.PreToolUse[0]?.hooks[0];
    expect(codexGuard?.command).toContain("git rev-parse --path-format=absolute --git-common-dir");
    expect(codexGuard?.command).toContain("env -u GIT_DIR");
    expect(codexGuard?.commandWindows).toContain("Remove-Item Env:GIT_*");
    expect(codexGuard?.commandWindows).toContain(
      "git rev-parse --path-format=absolute --git-common-dir",
    );

    const windsurfHooks = JSON.parse(
      readFileSync(path.join(repo, ".windsurf/hooks.json"), "utf8"),
    ) as {
      hooks: { pre_run_command: { powershell?: string }[] };
    };
    expect(windsurfHooks.hooks.pre_run_command[0]?.powershell).toBe(
      "node .factory/runtime/hooks/host-hook.js windsurf guard; if ($null -eq $LASTEXITCODE) { exit 1 } else { exit $LASTEXITCODE }",
    );

    const check = syncProject(repo, { check: true, packageScripts: false });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toEqual([]);
  });

  test("multi-root vendored sync installs one canonical skill copy and thin host references", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: {
        targets: ["devin", "claude", "windsurf", "gemini"],
        hooks: true,
        skills: true,
        instructions: true,
      },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);

    for (const skill of FACTORY_SKILLS) {
      const canonicalSkill = readFileSync(path.resolve("assets/skills", skill, "SKILL.md"), "utf8");
      const canonicalPath = path.join(repo, ".agents/skills", skill, "SKILL.md");
      expect(readFileSync(canonicalPath, "utf8")).toBe(canonicalSkill);
      for (const hostRoot of [".claude/skills", ".windsurf/skills", ".gemini/skills"]) {
        const hostSkill = readFileSync(path.join(repo, hostRoot, skill, "SKILL.md"), "utf8");
        expect(hostSkill, `${hostRoot}/${skill}`).not.toBe(canonicalSkill);
        expect(hostSkill, `${hostRoot}/${skill}`).toMatch(/^---\nname: /);
        expect(hostSkill, `${hostRoot}/${skill}`).toContain(`name: ${skill}`);
        expect(hostSkill, `${hostRoot}/${skill}`).toContain(`.agents/skills/${skill}/SKILL.md`);
        expect(hostSkill, `${hostRoot}/${skill}`).toContain("never merge PRs");
        expect(hostSkill.length, `${hostRoot}/${skill}`).toBeLessThan(canonicalSkill.length);
      }
    }

    const windsurfWorkflow = readFileSync(
      path.join(repo, ".windsurf/workflows/factory-run.md"),
      "utf8",
    );
    expect(windsurfWorkflow).toContain(".agents/skills/factory-run/SKILL.md");
    expect(windsurfWorkflow).not.toContain("## Safety and trust");
    expect(readFileSync(path.join(repo, ".gemini/commands/factory-run.toml"), "utf8")).toContain(
      ".agents/skills/factory-run/SKILL.md",
    );

    const check = syncProject(repo, { check: true, packageScripts: false });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toEqual([]);
  });

  test("a single non-neutral vendored skill root remains a self-contained full copy", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["claude"], hooks: true, skills: true, instructions: true },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);

    const canonicalSkill = readFileSync(path.resolve("assets/skills/factory-run/SKILL.md"), "utf8");
    expect(readFileSync(path.join(repo, ".claude/skills/factory-run/SKILL.md"), "utf8")).toBe(
      canonicalSkill,
    );
    expect(existsSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"))).toBe(false);
  });

  test("vendored sync chooses an existing host root as canonical when the neutral root is inactive", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["claude", "windsurf"], hooks: true, skills: true, instructions: true },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);

    const canonicalSkill = readFileSync(path.resolve("assets/skills/factory-run/SKILL.md"), "utf8");
    expect(readFileSync(path.join(repo, ".claude/skills/factory-run/SKILL.md"), "utf8")).toBe(
      canonicalSkill,
    );
    expect(existsSync(path.join(repo, ".agents/skills"))).toBe(false);
    const windsurfSkill = readFileSync(
      path.join(repo, ".windsurf/skills/factory-run/SKILL.md"),
      "utf8",
    );
    expect(windsurfSkill).not.toBe(canonicalSkill);
    expect(windsurfSkill).toContain(".claude/skills/factory-run/SKILL.md");
    expect(readFileSync(path.join(repo, ".windsurf/workflows/factory-run.md"), "utf8")).toContain(
      ".claude/skills/factory-run/SKILL.md",
    );
  });

  test("upgrading duplicated vendored skill copies replaces non-canonical full copies", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: {
        targets: ["devin", "claude", "windsurf", "gemini"],
        hooks: true,
        skills: true,
        instructions: true,
      },
    });
    expect(syncProject(repo, { packageScripts: false }).conflicts).toEqual([]);
    const canonicalSkill = readFileSync(path.resolve("assets/skills/factory-run/SKILL.md"), "utf8");
    for (const hostRoot of [".claude/skills", ".windsurf/skills", ".gemini/skills"]) {
      injectManagedFile(repo, `${hostRoot}/factory-run/SKILL.md`, canonicalSkill);
    }

    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    for (const hostRoot of [".claude/skills", ".windsurf/skills", ".gemini/skills"]) {
      const hostSkill = readFileSync(path.join(repo, hostRoot, "factory-run", "SKILL.md"), "utf8");
      expect(hostSkill, hostRoot).not.toBe(canonicalSkill);
      expect(hostSkill, hostRoot).toContain(".agents/skills/factory-run/SKILL.md");
    }
  });

  test("non-canonical vendored skill directories remain exact managed directories", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: {
        targets: ["devin", "claude"],
        hooks: true,
        skills: true,
        instructions: true,
      },
    });
    expect(syncProject(repo, { packageScripts: false }).conflicts).toEqual([]);
    const userFile = path.join(repo, ".claude/skills/factory-run/local-notes.md");
    writeFileSync(userFile, "project-local notes\n");

    const result = syncProject(repo, { packageScripts: false });
    expect(
      result.conflicts.some((conflict) =>
        conflict.includes(".claude/skills/factory-run/local-notes.md"),
      ),
    ).toBe(true);
    expect(readFileSync(userFile, "utf8")).toBe("project-local notes\n");
  });

  test("renders the configured GitHub repository selector into project context", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      provider: { type: "github", remote: "upstream", fetch: true },
    });
    git(repo, ["remote", "add", "upstream", "git@github.com:acme/widgets.git"]);
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, ".factory/context.md"), "utf8")).toContain(
      "--repo acme/widgets",
    );
  });

  test("supports a core-only installation footprint and removes disabled managed integration", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const initial = syncProject(repo, { packageScripts: false });
    expect(initial.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory/runtime/hooks/host-hook.js"))).toBe(true);
    expect(existsSync(path.join(repo, ".prettierignore"))).toBe(true);
    expect(readFileSync(path.join(repo, ".factory/.gitignore"), "utf8")).toContain(
      "operation-journal.json",
    );
    expect(readFileSync(path.join(repo, ".factory/.gitignore"), "utf8")).toContain(
      "worktree-state/",
    );
    expect(readFileSync(path.join(repo, ".factory/.gitignore"), "utf8")).toContain(
      "issue-ownership/",
    );
    expect(readFileSync(path.join(repo, ".factory/.gitignore"), "utf8")).toContain("escalations/");
    expect(existsSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"))).toBe(true);

    writeFactoryConfig(repo, {
      agents: { targets: [], hooks: true, skills: true, instructions: true },
    });
    const coreOnly = syncProject(repo, { packageScripts: false });
    expect(coreOnly.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory/context.md"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory/runtime"))).toBe(false);
    expect(existsSync(path.join(repo, ".prettierignore"))).toBe(false);
    expect(existsSync(path.join(repo, ".agents/skills/factory-run"))).toBe(false);
    expect(existsSync(path.join(repo, ".agents"))).toBe(false);
    expect(existsSync(path.join(repo, "AGENTS.md"))).toBe(false);
    const devinHooks = readFileSync(path.join(repo, ".devin/hooks.v1.json"), "utf8");
    expect(devinHooks).not.toContain(".factory/runtime/hooks/");

    const check = syncProject(repo, { check: true, packageScripts: false });
    expect(check.conflicts).toEqual([]);
    expect(check.changed).toEqual([]);
  });

  test("disables only hooks while retaining skills and instructions", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(syncProject(repo, { packageScripts: false }).conflicts).toEqual([]);
    writeFactoryConfig(repo, {
      agents: { targets: ["devin"], hooks: false, skills: true, instructions: true },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory/runtime"))).toBe(false);
    expect(existsSync(path.join(repo, ".prettierignore"))).toBe(false);
    expect(existsSync(path.join(repo, ".agents/skills/factory-run/SKILL.md"))).toBe(true);
    expect(readFileSync(path.join(repo, "AGENTS.md"), "utf8")).toContain("BEGIN sfactory");
    expect(readFileSync(path.join(repo, ".devin/hooks.v1.json"), "utf8")).not.toContain(
      ".factory/runtime/hooks/",
    );
  });

  test("installs the optional git hook once and keeps it managed in later syncs", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const first = syncProjectWithInternalOptions(repo, { installGitHook: true });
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
    const result = syncProjectWithInternalOptions(repo, { installGitHook: true });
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
        devDependencies: { sfactory: "0.1.0" },
      }),
    );
    const result = syncProject(repo, { packageScripts: true });
    expect(result.conflicts).toEqual([]);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toContain("`npm run factory -- worktree create <issue-number>`");
    expect(context).toContain("`npm run factory -- worktree create --pr <pr-number>`");
  });

  test("does not add a bare factory alias when sfactory is not a local dependency", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "node-consumer" }));

    const result = syncProject(repo, { packageScripts: true });

    expect(result.conflicts).toEqual([]);
    const packageJson = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(packageJson.scripts?.factory).toBeUndefined();
    expect(
      result.actions.some(
        (action) => action.includes("factory") && action.includes("not a local dependency"),
      ),
    ).toBe(true);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toMatch(/`npx --yes sfactory@[^`]+ worktree create <issue-number>`/);
    expect(context).toContain("already pinned to the exact sfactory package version");
    expect(context).not.toContain("pinned in this project's package.json or lockfile");
    expect(context).not.toContain("`npm run factory -- worktree create <issue-number>`");
  });

  test("uses the locally built CLI in an sfactory source checkout without adding the alias", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "sfactory", bin: { sfactory: "dist/cli.js" } }),
    );

    const result = syncProject(repo, { packageScripts: true });

    expect(result.conflicts).toEqual([]);
    const packageJson = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(packageJson.scripts?.factory).toBeUndefined();
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toContain("`node dist/cli.js worktree create <issue-number>`");
    expect(context).toContain("uses the locally built sfactory CLI");
    expect(context).not.toContain("`npm run factory -- worktree create <issue-number>`");
  });

  test("removes the exact factory alias when sfactory is not a local dependency", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      `${JSON.stringify(
        {
          name: "node-consumer",
          scripts: { factory: "sfactory", test: "node --test" },
        },
        null,
        2,
      )}\n`,
    );

    const result = syncProject(repo, { packageScripts: true });

    expect(result.conflicts).toEqual([]);
    const packageJson = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(packageJson.scripts).toEqual({ test: "node --test" });
    expect(
      result.actions.some(
        (action) => action.includes("removed") && action.includes("not a local dependency"),
      ),
    ).toBe(true);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toMatch(/`npx --yes sfactory@[^`]+ worktree create <issue-number>`/);
  });

  test("preserves a custom factory alias as a conflict when no local dependency exists", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const original = `${JSON.stringify(
      {
        name: "node-consumer",
        scripts: { factory: "custom-factory-command" },
      },
      null,
      2,
    )}\n`;
    writeFileSync(path.join(repo, "package.json"), original);

    const result = syncProject(repo, { packageScripts: true });

    expect(result.conflicts.some((item) => item.includes("factory"))).toBe(true);
    expect(result.conflicts.some((item) => item.includes("not a local dependency"))).toBe(true);
    expect(readFileSync(path.join(repo, "package.json"), "utf8")).toBe(original);
  });

  test("preserves package.json bytes when factory aliases are already correct", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const original = `{
    "name": "node-consumer",
    "scripts": {
      "factory": "sfactory"
    },
    "devDependencies": { "sfactory": "0.1.0" }
  }`;
    writeFileSync(path.join(repo, "package.json"), original);
    const result = syncProject(repo, { packageScripts: true });
    expect(result.conflicts).toEqual([]);
    expect(result.changed).not.toContain("package.json");
    expect(readFileSync(path.join(repo, "package.json"), "utf8")).toBe(original);
  });

  test("conflicts rather than overwriting a custom factory package script", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const original = `${JSON.stringify(
      {
        name: "node-consumer",
        scripts: { factory: "bash scripts/factory/worktree.sh" },
        devDependencies: { sfactory: "0.1.0" },
      },
      null,
      2,
    )}\n`;
    writeFileSync(path.join(repo, "package.json"), original);
    const result = syncProject(repo, { packageScripts: true });
    expect(result.conflicts.some((item) => item.includes("factory"))).toBe(true);
    expect(readFileSync(path.join(repo, "package.json"), "utf8")).toBe(original);
  });

  test("renders pnpm aliases when pnpm is the detected package manager", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "pnpm-consumer",
        packageManager: "pnpm@9.15.0",
        devDependencies: { sfactory: "0.1.0" },
      }),
    );
    writeFileSync(path.join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const result = syncProject(repo, { packageScripts: true });
    expect(result.conflicts).toEqual([]);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toContain("`pnpm factory worktree create <issue-number>`");
    expect(context).not.toContain("npm run factory");
  });

  test("renders npm exec worktree commands for local package consumers without aliases", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "node-consumer",
        devDependencies: { sfactory: "0.1.0" },
      }),
    );
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    const context = readFileSync(path.join(repo, ".factory/context.md"), "utf8");
    expect(context).toContain("`npm exec -- sfactory worktree create <issue-number>`");
  });

  test("fresh hook output matches the canonical generated shape", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo);
    const generated = JSON.parse(readFileSync(path.join(repo, ".devin/hooks.v1.json"), "utf8"));
    expect(generated).toEqual({
      PreToolUse: [
        {
          matcher: "^exec$",
          hooks: [
            {
              type: "command",
              command: "node .factory/runtime/hooks/host-hook.js devin guard",
              timeout: 5,
            },
          ],
        },
      ],
      SessionStart: [
        {
          hooks: [
            {
              type: "command",
              command: "node .factory/runtime/hooks/host-hook.js devin session-start",
              timeout: 5,
            },
          ],
        },
      ],
    });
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
                command: "node .factory/runtime/hooks/host-hook.js devin guard",
                timeout: 5,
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
      devDependencies: { sfactory: "0.1.0" },
    });
    writeFileSync(path.join(repo, "package.json"), originalPackage);
    const first = syncProject(repo, { packageScripts: true });
    expect(first.conflicts).toEqual([]);
    expect(readFileSync(path.join(repo, ".factory/context.md"), "utf8")).toContain(
      "`npm run factory -- worktree create <issue-number>`",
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

  test("check reports stale managed output and manifest metadata without writing", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo, { packageScripts: false });
    git(repo, ["add", "-A"]);
    git(repo, ["commit", "-qm", "managed install"]);

    // The drift class that reached main: a deleted managed file plus a stale
    // recorded content hash for an unchanged managed file.
    const missingSkill = ".agents/skills/factory-spec/SKILL.md";
    rmSync(path.join(repo, missingSkill));
    const manifest = readManagedManifest(repo);
    manifest.files[".factory/context.md"] = "0".repeat(64);
    writeFileSync(
      path.join(repo, ".factory", "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );

    const statusBefore = git(repo, ["status", "--porcelain"]);
    const manifestBefore = readFileSync(path.join(repo, ".factory", "manifest.json"), "utf8");
    const check = syncProject(repo, { check: true, packageScripts: false });

    expect(check.conflicts).toEqual([]);
    expect(check.changed).toContain(missingSkill);
    expect(check.changed).toContain(".factory/manifest.json");
    // The check reports drift but never repairs it.
    expect(existsSync(path.join(repo, missingSkill))).toBe(false);
    expect(readFileSync(path.join(repo, ".factory", "manifest.json"), "utf8")).toBe(manifestBefore);
    expect(git(repo, ["status", "--porcelain"])).toBe(statusBefore);
  });

  test("check covers drift in every canonical managed skill copy", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo, { packageScripts: false });

    const manifest = readManagedManifest(repo);
    const expected = FACTORY_SKILLS.map((skill) => `.agents/skills/${skill}/SKILL.md`);
    for (const rel of expected) {
      expect(Object.keys(manifest.files), `${rel} recorded in manifest`).toContain(rel);
    }

    for (const rel of expected) rmSync(path.join(repo, rel));
    const check = syncProject(repo, { check: true, packageScripts: false });
    expect(check.conflicts).toEqual([]);
    for (const rel of expected) {
      expect(check.changed, `${rel} reported as drift`).toContain(rel);
      expect(existsSync(path.join(repo, rel))).toBe(false);
    }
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

  test("force backup preserves user-modified managed content before replacement", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo);
    const managed = path.join(repo, ".agents/skills/factory-run/SKILL.md");
    writeFileSync(managed, "user edit before force\n");

    const forced = syncProject(repo, { force: true });
    expect(forced.conflicts).toEqual([]);
    const backups = listFilesRecursive(path.join(repo, ".factory", "backups"));
    const backupName = path.join("factory-run", "SKILL.md");
    expect(backups.some((file) => file.includes(backupName))).toBe(true);
    const backup = backups.find((file) => file.includes(backupName));
    expect(backup && readFileSync(backup, "utf8")).toBe("user edit before force\n");
    expect(readFileSync(managed, "utf8")).toContain("# factory-run");
  });

  test("refuses to overwrite a materially modified factory hook entry without force", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo);
    const hookPath = path.join(repo, ".devin", "hooks.v1.json");
    const hooks = JSON.parse(readFileSync(hookPath, "utf8")) as {
      PreToolUse: { matcher: string; hooks: Record<string, unknown>[] }[];
    };
    const factoryHook = hooks.PreToolUse.find((entry) => entry.matcher === "^exec$")?.hooks[0];
    expect(factoryHook).toBeDefined();
    factoryHook!.timeout = 99;
    writeFileSync(hookPath, `${JSON.stringify(hooks, null, 2)}\n`);

    let thrown: unknown;
    try {
      syncProject(repo);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain("modified factory hook entry");
    expect((thrown as { code?: string }).code).toBe("SYNC_CONFLICT");
    const forced = syncProject(repo, { force: true });
    expect(forced.conflicts).toEqual([]);
    expect(readFileSync(hookPath, "utf8")).not.toContain('"timeout": 99');
  });

  test("corrupt manifest fails closed with a structured error code", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    syncProject(repo);
    writeFileSync(path.join(repo, ".factory", "manifest.json"), "{corrupt\n");
    try {
      syncProject(repo);
      expect.unreachable("sync should reject a corrupt manifest");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("MANIFEST_CORRUPT");
      expect((error as Error).message).toContain("manifest is corrupt");
    }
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
    ).toEqual({ type: "module", version: packageVersion() });
    const hook = spawnSync(
      process.execPath,
      [path.join(repo, ".factory/runtime/hooks/host-hook.js"), "devin", "guard"],
      {
        input: JSON.stringify({ tool_input: { command: "gh pr merge 1", workdir: repo } }),
        encoding: "utf8",
        env: { ...process.env, DEVIN_PROJECT_DIR: repo },
      },
    );
    expect(hook.status).toBe(2);
    expect(hook.stdout).toContain('"decision":"block"');

    rmSync(path.join(repo, ".factory/context.md"));
    const session = spawnSync(
      process.execPath,
      [path.join(repo, ".factory/runtime/hooks/host-hook.js"), "devin", "session-start"],
      {
        input: JSON.stringify({ tool_input: { command: "git status", workdir: repo } }),
        encoding: "utf8",
        env: { ...process.env, DEVIN_PROJECT_DIR: repo },
      },
    );
    expect(session.status).toBe(0);
    expect(session.stdout).toContain(`npx --yes sfactory@${packageVersion()} sync`);
  });

  test.skipIf(process.platform === "win32")("rejects a symlinked prettier ignore path", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    symlinkSync(path.join(repo, "README.md"), path.join(repo, ".prettierignore"));
    expect(() => syncProject(repo)).toThrow(/symlink/);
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
      [path.join(repo, ".factory/runtime/hooks/host-hook.js"), "devin", "guard"],
      {
        input: JSON.stringify({ tool_input: { command: "npm test", workdir: repo } }),
        encoding: "utf8",
        env: { ...process.env, DEVIN_PROJECT_DIR: repo },
      },
    );
    expect(hook.status).toBe(0);
  });
});
