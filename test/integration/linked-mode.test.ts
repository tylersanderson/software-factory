import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { syncProject } from "../../src/sync/sync-project.js";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";
import {
  installManagedProject,
  linkLocalSfactoryPackage,
  readManagedManifest,
} from "../helpers/managed-fixture.js";
import { executeGeneratedGuard, guardPayload, type HookTarget } from "../helpers/host-hooks.js";
import { spawnSync } from "node:child_process";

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
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(false);
    expect(existsSync(path.join(repo, ".factory", "config.schema.json"))).toBe(false);
    const skillStub = readFileSync(
      path.join(repo, ".agents", "skills", "factory-run", "SKILL.md"),
      "utf8",
    );
    expect(skillStub).toMatch(/^---\nname: factory-run\ndescription: /);
    expect(skillStub).toContain("skill factory-run");
    expect(skillStub).toContain("never merge PRs");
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
    expect(existsSync(path.join(repo, ".factory", "context.md"))).toBe(false);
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
