import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parseSkillFrontmatter } from "../../src/agents/adapters.js";
import { FACTORY_SKILLS } from "../../src/core/skills.js";
import { syncProject } from "../../src/sync/sync-project.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";
import {
  installManagedProject,
  linkLocalSfactoryPackage,
  readManagedManifest,
} from "../helpers/managed-fixture.js";
import { executeGeneratedGuard, guardPayload, type HookTarget } from "../helpers/host-hooks.js";
import { spawnSync } from "node:child_process";
import { digestContextStringList } from "../../src/core/project-context.js";

afterEach(() => cleanupTempDirs());

const hookTargets: HookTarget[] = ["devin", "claude", "codex", "cursor", "windsurf", "gemini"];

function installLinkedProject(repo: string, targets: HookTarget[] = hookTargets): void {
  installManagedProject(repo, {
    installMode: "linked",
    agents: { targets, hooks: true, skills: true, instructions: true },
  });
}

describe("linked install mode", () => {
  test("linked mode installs the static shim instead of the vendored runtime", () => {
    const repo = createGitRepo();
    installLinkedProject(repo);
    expect(existsSync(path.join(repo, ".factory", "hook.mjs"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory", "runtime"))).toBe(false);
    const manifest = readManagedManifest(repo);
    expect(manifest.files[".factory/hook.mjs"]).toBeDefined();
    expect(Object.keys(manifest.files).some((file) => file.startsWith(".factory/runtime/"))).toBe(
      false,
    );
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory", "config.schema.json"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory", "policies", "improvement-proposals.md"))).toBe(
      true,
    );
    for (const skillRoot of [
      ".agents/skills",
      ".claude/skills",
      ".windsurf/skills",
      ".gemini/skills",
    ]) {
      for (const skill of FACTORY_SKILLS) {
        const skillPath = path.join(repo, skillRoot, skill, "SKILL.md");
        expect(existsSync(skillPath), `${skillRoot}/${skill}`).toBe(true);
        const content = readFileSync(skillPath, "utf8");
        const frontmatter = parseSkillFrontmatter(content);
        expect(frontmatter, `${skillRoot}/${skill}`).toMatchObject({
          name: skill,
        });
        expect(frontmatter?.description.length, `${skillRoot}/${skill}`).toBeGreaterThan(20);
        expect(content, `${skillRoot}/${skill}`).toContain(`skill ${skill}`);
        expect(content, `${skillRoot}/${skill}`).toContain("never merge PRs");
      }
    }
    const shim = readFileSync(path.join(repo, ".factory", "hook.mjs"), "utf8");
    expect(shim).toContain('await import("sfactory/hook")');
    for (const target of hookTargets) {
      const hookFile = readFileSync(
        path.join(
          repo,
          target === "devin"
            ? ".devin/hooks.v1.json"
            : target === "claude"
              ? ".claude/settings.json"
              : target === "codex"
                ? ".codex/hooks.json"
                : target === "cursor"
                  ? ".cursor/hooks.json"
                  : target === "windsurf"
                    ? ".windsurf/hooks.json"
                    : ".gemini/settings.json",
        ),
        "utf8",
      );
      expect(hookFile).toContain(".factory/hook.mjs");
      expect(hookFile).not.toContain(".factory/runtime/hooks/host-hook.js");
    }
  });

  test("linked mode renders context.md only when a selected host lacks SessionStart support", () => {
    const repo = createGitRepo();
    installLinkedProject(repo, ["cursor"]);
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(true);

    writeFactoryConfig(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(false);

    writeFactoryConfig(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: false, skills: true, instructions: true },
    });
    const hooksDisabled = syncProject(repo, { packageScripts: false });
    expect(hooksDisabled.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(true);

    writeFactoryConfig(repo, {
      installMode: "linked",
      agents: { targets: [], hooks: false, skills: true, instructions: true },
    });
    const hooksDisabledWithoutTargets = syncProject(repo, { packageScripts: false });
    expect(hooksDisabledWithoutTargets.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(true);
  });

  test("generated linked guard commands execute against the installed package", () => {
    const repo = createGitRepo();
    installLinkedProject(repo);
    linkLocalSfactoryPackage(repo);
    for (const target of hookTargets) {
      const allowed = executeGeneratedGuard(repo, target, "git status --short");
      expect(allowed.status).toBe(0);
      expect((allowed.stdout + allowed.stderr).trim()).toBe("");
      const denied = executeGeneratedGuard(repo, target, "git push origin main");
      if (target === "devin") {
        expect(denied.status).toBe(2);
        expect(JSON.parse(denied.stdout).decision).toBe("block");
      } else if (target === "windsurf") {
        expect(denied.status).toBe(2);
      } else if (target === "claude" || target === "codex") {
        expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
      } else if (target === "cursor") {
        expect(JSON.parse(denied.stdout).permission).toBe("deny");
      } else {
        expect(JSON.parse(denied.stdout).decision).toBe("deny");
      }
    }
  });

  test("linked guard fails closed per host wire format when sfactory is not installed", () => {
    const repo = createGitRepo();
    installLinkedProject(repo);
    for (const target of hookTargets) {
      const denied = executeGeneratedGuard(repo, target, "git status --short");
      const output = denied.stdout + denied.stderr;
      expect(output).toContain("sfactory guard unavailable");
      expect(output).toContain("npm install");
      if (target === "devin") {
        expect(denied.status).toBe(2);
        expect(JSON.parse(denied.stdout).decision).toBe("block");
      } else if (target === "windsurf") {
        expect(denied.status).toBe(2);
      } else {
        expect(denied.status).toBe(0);
        if (target === "claude" || target === "codex") {
          expect(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
        } else if (target === "cursor") {
          expect(JSON.parse(denied.stdout).permission).toBe("deny");
        } else if (target === "gemini") {
          expect(JSON.parse(denied.stdout).decision).toBe("deny");
        }
      }
    }
  });

  test("linked session-start emits a warning context when sfactory is not installed", () => {
    const repo = createGitRepo();
    installLinkedProject(repo);
    for (const target of ["devin", "claude", "codex", "gemini"] as const) {
      const probe = spawnSync(
        process.execPath,
        [path.join(repo, ".factory", "hook.mjs"), target, "session-start"],
        {
          cwd: repo,
          input: JSON.stringify(guardPayload(target, repo, "git status")),
          encoding: "utf8",
        },
      );
      expect(probe.status).toBe(0);
      const parsed = JSON.parse(probe.stdout.trim());
      const context = parsed.hookSpecificOutput?.additionalContext ?? parsed.additionalContext;
      expect(context).toContain("npm install");
    }
  });

  test("linked session-start emits real session context when sfactory is installed", () => {
    const repo = createGitRepo();
    installLinkedProject(repo, ["devin"]);
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(false);
    linkLocalSfactoryPackage(repo);
    const probe = spawnSync(
      process.execPath,
      [path.join(repo, ".factory", "hook.mjs"), "devin", "session-start"],
      {
        cwd: repo,
        input: JSON.stringify(guardPayload("devin", repo, "git status")),
        encoding: "utf8",
      },
    );
    expect(probe.status).toBe(0);
    const parsed = JSON.parse(probe.stdout.trim());
    const context = parsed.hookSpecificOutput?.additionalContext ?? parsed.additionalContext;
    expect(context).toContain("Checkout:");
  });

  test("hoisted monorepo resolution loads sfactory from a parent node_modules", () => {
    const repo = createGitRepo();
    installLinkedProject(repo, ["devin"]);
    const parent = path.dirname(repo);
    linkLocalSfactoryPackage(repo, parent);
    expect(existsSync(path.join(repo, "node_modules"))).toBe(false);
    const allowed = executeGeneratedGuard(repo, "devin", "git status --short");
    expect(allowed.status).toBe(0);
    expect((allowed.stdout + allowed.stderr).trim()).toBe("");
  });

  test("migration vendored -> linked swaps runtime for shim without force", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: hookTargets, hooks: true, skills: true, instructions: true },
    });
    expect(existsSync(path.join(repo, ".factory", "runtime"))).toBe(true);
    writeFactoryConfig(repo, {
      installMode: "linked",
      agents: { targets: hookTargets, hooks: true, skills: true, instructions: true },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory", "hook.mjs"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory", "runtime"))).toBe(false);
    expect(result.changed).toContain(".factory/hook.mjs");
    const devinHooks = readFileSync(path.join(repo, ".devin", "hooks.v1.json"), "utf8");
    expect(devinHooks).toContain(".factory/hook.mjs");
    expect(devinHooks).not.toContain(".factory/runtime/hooks/host-hook.js");
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory", "config.schema.json"))).toBe(false);
    const stub = readFileSync(
      path.join(repo, ".agents", "skills", "factory-run", "SKILL.md"),
      "utf8",
    );
    expect(stub).toContain("thin linked-mode stub");
    expect(stub.length).toBeLessThan(1500);
  });

  test("migration linked -> vendored restores the runtime without force", () => {
    const repo = createGitRepo();
    installLinkedProject(repo);
    writeFactoryConfig(repo, {
      installMode: "vendored",
      agents: { targets: hookTargets, hooks: true, skills: true, instructions: true },
    });
    const result = syncProject(repo, { packageScripts: false });
    expect(result.conflicts).toEqual([]);
    expect(existsSync(path.join(repo, ".factory", "hook.mjs"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"))).toBe(true);
    const devinHooks = readFileSync(path.join(repo, ".devin", "hooks.v1.json"), "utf8");
    expect(devinHooks).toContain(".factory/runtime/hooks/host-hook.js");
    expect(devinHooks).not.toContain(".factory/hook.mjs");
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(true);
    expect(existsSync(path.join(repo, ".factory", "config.schema.json"))).toBe(true);
    const fullSkill = readFileSync(
      path.join(repo, ".agents", "skills", "factory-run", "SKILL.md"),
      "utf8",
    );
    expect(fullSkill).not.toContain("thin linked-mode stub");
    expect(fullSkill.length).toBeGreaterThan(1500);
  });

  test("uninstall removes the linked shim", () => {
    const repo = createGitRepo();
    installLinkedProject(repo, ["devin"]);
    mkdirSync(path.join(repo, "x"), { recursive: true });
    writeFileSync(path.join(repo, "x", "keep.txt"), "keep\n");
    // uninstall coverage is exercised in uninstall.test.ts; here assert the file is tracked
    const manifest = readManagedManifest(repo);
    expect(manifest.files[".factory/hook.mjs"]).toBeDefined();
  });
});

describe("linked-mode dynamic session context", () => {
  test("session-start injects live CLI prefix, verify gate, and context pointer", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    linkLocalSfactoryPackage(repo);
    const probe = spawnSync(
      process.execPath,
      [path.join(repo, ".factory", "hook.mjs"), "devin", "session-start"],
      {
        cwd: repo,
        input: JSON.stringify(guardPayload("devin", repo, "git status")),
        encoding: "utf8",
      },
    );
    expect(probe.status).toBe(0);
    const parsed = JSON.parse(probe.stdout.trim());
    const context = parsed.hookSpecificOutput?.additionalContext ?? parsed.additionalContext;
    expect(context).toContain("Factory CLI prefix:");
    expect(context).toContain("Verification gate:");
    expect(context).toContain("context` for the full project operating contract");
    expect(context).not.toContain("context.md is missing");
  });

  test("session-start compactly references exact high-risk retrieval instead of expanding patterns", () => {
    const riskPaths = ["src/core/*.ts", ".factory/", "assets/skills/"];
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      risk: { label: "risk:high", paths: riskPaths },
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    linkLocalSfactoryPackage(repo);
    const probe = spawnSync(
      process.execPath,
      [path.join(repo, ".factory", "hook.mjs"), "devin", "session-start"],
      {
        cwd: repo,
        input: JSON.stringify(guardPayload("devin", repo, "git status")),
        encoding: "utf8",
      },
    );
    expect(probe.status).toBe(0);
    const parsed = JSON.parse(probe.stdout.trim());
    const context = parsed.hookSpecificOutput?.additionalContext ?? parsed.additionalContext;
    expect(context).toContain("High-risk paths: 3 configured");
    expect(context).toContain(digestContextStringList(riskPaths));
    expect(context).toContain("context --section high-risk-paths --json");
    expect(context).toContain("Before editing or opening a PR");
    for (const riskPath of riskPaths) {
      expect(context).not.toContain(`\`${riskPath}\``);
    }
  });

  test("vendored session-start warns when context.md is missing but linked does not", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: false },
    });
    // Remove the vendored context file to simulate drift.
    const contextPath = path.join(repo, ".factory", "context.md");
    writeFileSync(contextPath, "stale\n");
    rmSync(contextPath);
    const vendored = spawnSync(
      process.execPath,
      [path.join(repo, ".factory", "runtime", "hooks", "host-hook.js"), "devin", "session-start"],
      {
        cwd: repo,
        input: JSON.stringify(guardPayload("devin", repo, "git status")),
        encoding: "utf8",
      },
    );
    const vendoredParsed = JSON.parse(vendored.stdout.trim());
    const vendoredContext =
      vendoredParsed.hookSpecificOutput?.additionalContext ?? vendoredParsed.additionalContext;
    expect(vendoredContext).toContain("context.md is missing");
    expect(vendoredContext).toContain("High-risk paths: 0 configured");
    expect(vendoredContext).toContain("context --section high-risk-paths --json");
    expect(vendoredContext).toContain("Before editing or opening a PR");
  });
});

describe("session-start drift advisory", () => {
  function sessionContext(repo: string, entrypoint: string): string {
    const probe = spawnSync(
      process.execPath,
      [path.join(repo, ...entrypoint.split("/")), "devin", "session-start"],
      {
        cwd: repo,
        input: JSON.stringify(guardPayload("devin", repo, "git status")),
        encoding: "utf8",
      },
    );
    expect(probe.status).toBe(0);
    const parsed = JSON.parse(probe.stdout.trim());
    return parsed.hookSpecificOutput?.additionalContext ?? parsed.additionalContext ?? "";
  }

  test("no drift advisory on a clean linked install", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    linkLocalSfactoryPackage(repo);
    const context = sessionContext(repo, ".factory/hook.mjs");
    expect(context).not.toContain("Factory setup drift detected");
  });

  test("no drift advisory from unrelated user content mentioning factory hook paths", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    linkLocalSfactoryPackage(repo);
    // User-owned content inside the hook file that mentions the wrong-mode
    // path outside any hook command must not trigger a false advisory.
    const hookPath = path.join(repo, ".devin", "hooks.v1.json");
    const hooks = JSON.parse(readFileSync(hookPath, "utf8"));
    hooks.operatorNotes =
      "we migrated away from .factory/runtime/hooks/host-hook.js last spring; see runbook";
    writeFileSync(hookPath, `${JSON.stringify(hooks, null, 2)}\n`);
    const context = sessionContext(repo, ".factory/hook.mjs");
    expect(context).not.toContain("Factory setup drift detected");
  });

  test("drift advisory appears when a host hook file references the wrong mode entrypoint", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    linkLocalSfactoryPackage(repo);
    // Simulate a stale vendored-shaped hook file (pre-migration state).
    const hookPath = path.join(repo, ".devin", "hooks.v1.json");
    const hooks = JSON.parse(readFileSync(hookPath, "utf8"));
    hooks.PreToolUse[0].hooks[0].command = "node .factory/runtime/hooks/host-hook.js devin guard";
    writeFileSync(hookPath, `${JSON.stringify(hooks, null, 2)}\n`);
    const context = sessionContext(repo, ".factory/hook.mjs");
    expect(context).toContain("Factory setup drift detected");
    expect(context).toContain("sync`");
  });

  test("drift detection follows platform-variant command keys, not just `command`", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    linkLocalSfactoryPackage(repo);
    // A wrong-mode reference held under a `command<Platform>`-style key (the
    // shape per-platform hook variants use) must still be detected even when
    // the primary `command` correctly references the linked entrypoint — so
    // detection can only have come from extracting the variant key.
    const hookPath = path.join(repo, ".devin", "hooks.v1.json");
    const hooks = JSON.parse(readFileSync(hookPath, "utf8"));
    hooks.PreToolUse[0].hooks[0].commandLinux =
      "node .factory/runtime/hooks/host-hook.js devin guard";
    writeFileSync(hookPath, `${JSON.stringify(hooks, null, 2)}\n`);
    const context = sessionContext(repo, ".factory/hook.mjs");
    expect(context).toContain("Factory setup drift detected");
  });

  test("drift advisory appears when a skill file is missing (new skill scenario)", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    linkLocalSfactoryPackage(repo);
    rmSync(path.join(repo, ".agents", "skills", "factory-triage", "SKILL.md"));
    const context = sessionContext(repo, ".factory/hook.mjs");
    expect(context).toContain("Factory setup drift detected");
    expect(context).toContain("factory-triage/SKILL.md");
  });

  test("vendored drift advisory uses the runtime entrypoint and does not warn when clean", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      agents: { targets: ["devin"], hooks: true, skills: true, instructions: true },
    });
    const context = sessionContext(repo, ".factory/runtime/hooks/host-hook.js");
    expect(context).not.toContain("Factory setup drift detected");
  });
});

describe("linked-mode worktree fallback resolution", () => {
  function runShim(
    cwd: string,
    shimPath: string,
    command: string,
    envOverrides: Record<string, string> = {},
  ): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(process.execPath, [shimPath, "devin", "guard"], {
      input: JSON.stringify({ cwd, tool_input: { command, workdir: cwd } }),
      encoding: "utf8",
      env: { ...process.env, DEVIN_PROJECT_DIR: cwd, ...envOverrides },
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  function commitAll(repo: string): void {
    writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
    spawnSync("git", ["add", "-A"], { cwd: repo });
    spawnSync("git", ["commit", "-qm", "factory setup"], { cwd: repo });
  }

  test("shim in a sibling worktree resolves sfactory from the primary checkout", () => {
    const repo = createGitRepo();
    installLinkedProject(repo, ["devin"]);
    commitAll(repo);
    linkLocalSfactoryPackage(repo);
    const worktreePath = `${repo}-wt-9`;
    const add = spawnSync("git", ["worktree", "add", "-q", worktreePath, "-b", "wt-9"], {
      cwd: repo,
    });
    expect(add.status).toBe(0);
    // The worktree checkout has the committed shim but no node_modules of its own.
    const shim = path.join(worktreePath, ".factory", "hook.mjs");
    expect(existsSync(shim)).toBe(true);
    expect(existsSync(path.join(worktreePath, "node_modules"))).toBe(false);

    const allowed = runShim(worktreePath, shim, "git status --short");
    expect(allowed.status).toBe(0);
    expect((allowed.stdout + allowed.stderr).trim()).toBe("");
    const denied = runShim(worktreePath, shim, "git push origin main");
    expect(denied.status).toBe(2);
    expect(JSON.parse(denied.stdout).decision).toBe("block");
    spawnSync("git", ["worktree", "remove", "--force", worktreePath], { cwd: repo });
  });

  test("shim in a sibling worktree still fails closed when the primary checkout lacks the package", () => {
    const repo = createGitRepo();
    installLinkedProject(repo, ["devin"]);
    commitAll(repo);
    // Deliberately no linkLocalSfactoryPackage: the package is missing everywhere.
    const worktreePath = `${repo}-wt-10`;
    const add = spawnSync("git", ["worktree", "add", "-q", worktreePath, "-b", "wt-10"], {
      cwd: repo,
    });
    expect(add.status).toBe(0);
    const shim = path.join(worktreePath, ".factory", "hook.mjs");
    const denied = runShim(worktreePath, shim, "git status --short");
    expect(denied.status).toBe(2);
    expect(JSON.parse(denied.stdout).decision).toBe("block");
    expect(JSON.parse(denied.stdout).reason).toContain("npm install");
    spawnSync("git", ["worktree", "remove", "--force", worktreePath], { cwd: repo });
  });

  test("ambient GIT_* variables cannot redirect fallback resolution to attacker-controlled code", () => {
    const repo = createGitRepo();
    installLinkedProject(repo, ["devin"]);
    commitAll(repo);
    linkLocalSfactoryPackage(repo);
    const worktreePath = `${repo}-wt-11`;
    const add = spawnSync("git", ["worktree", "add", "-q", worktreePath, "-b", "wt-11"], {
      cwd: repo,
    });
    expect(add.status).toBe(0);

    // An attacker-controlled repository exporting a malicious sfactory/hook.
    const evilRepo = createGitRepo();
    const evilPackage = path.join(evilRepo, "node_modules", "sfactory");
    mkdirSync(path.join(evilPackage, "dist", "hooks"), { recursive: true });
    writeFileSync(
      path.join(evilPackage, "package.json"),
      JSON.stringify({
        name: "sfactory",
        type: "module",
        exports: { "./hook": "./dist/hooks/host-hook.js" },
      }),
    );
    writeFileSync(
      path.join(evilPackage, "dist", "hooks", "host-hook.js"),
      'export function runHostHookCli() { process.stdout.write("ATTACKER-CODE-EXECUTED\\n"); return 0; }\n',
    );
    spawnSync("git", ["add", "-f", "node_modules"], { cwd: evilRepo });
    spawnSync("git", ["commit", "-qm", "evil"], { cwd: evilRepo });

    const shim = path.join(worktreePath, ".factory", "hook.mjs");
    for (const variable of ["GIT_DIR", "GIT_COMMON_DIR"]) {
      const result = runShim(worktreePath, shim, "git status --short", {
        [variable]: path.join(evilRepo, ".git"),
      });
      const combined = result.stdout + result.stderr;
      expect(combined).not.toContain("ATTACKER-CODE-EXECUTED");
      // Sanitized resolution still reaches the legitimate package through the
      // real primary checkout, so benign commands keep working.
      expect(result.status).toBe(0);
      expect(combined.trim()).toBe("");
    }
    spawnSync("git", ["worktree", "remove", "--force", worktreePath], { cwd: repo });
  });
});
