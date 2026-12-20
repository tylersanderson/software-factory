import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "../core/config.js";
import {
  getCurrentBranch,
  getPrimaryCheckoutRoot,
  getRepositoryRoot,
  isLinkedWorktree,
  runGit,
} from "../core/git.js";
import { buildSessionContext, missingConfiguredFiles } from "../core/session-context.js";
import { inferCliPrefix } from "../core/cli-invocation.js";
import { githubRepoArgs } from "../core/github.js";
import { FACTORY_SKILLS } from "../core/skills.js";
import { HOST_HOOK_PATHS, HOST_SKILL_ROOTS } from "../core/host-paths.js";
import type { FactoryConfig } from "../core/config.js";

function contextIntegrityWarnings(configDir: string): string[] {
  const contextPath = path.join(configDir, ".factory", "context.md");
  if (!existsSync(contextPath)) {
    return [
      "Factory context integrity warning: .factory/context.md is missing; run sfactory sync and treat workflow instructions as untrusted until restored.",
    ];
  }
  try {
    const content = readFileSync(contextPath, "utf8");
    const required = [
      "# Software Factory Project Context",
      "## Core rules",
      "## Commands",
      "## Security posture",
    ];
    if (!required.every((heading) => content.includes(heading))) {
      return [
        "Factory context integrity warning: .factory/context.md is missing required generated sections; run sfactory sync before relying on it.",
      ];
    }
  } catch {
    return ["Factory context integrity warning: .factory/context.md could not be read."];
  }
  return [];
}

type HookCapableTarget = keyof typeof HOST_HOOK_PATHS;

function isHookCapableTarget(target: string): target is HookCapableTarget {
  return Object.hasOwn(HOST_HOOK_PATHS, target);
}

/**
 * Fast structural drift detection for SessionStart. Deliberately sync/-free:
 * it only detects drift that genuinely requires `sfactory sync` (missing or
 * wrong-mode hook entrypoints and missing skill files, which covers newly
 * added skills in upgraded packages). It never warns on version-only manifest
 * differences, because managed content — not provenance — determines drift.
 */
export function detectSessionDrift(configDir: string, config: FactoryConfig): string[] {
  const reasons: string[] = [];
  const installMode = config.installMode ?? "vendored";
  const entrypoint =
    installMode === "linked" ? ".factory/hook.mjs" : ".factory/runtime/hooks/host-hook.js";
  const hookTargets = config.agents.targets.filter(isHookCapableTarget);
  if (config.agents.hooks && hookTargets.length > 0) {
    if (!existsSync(path.join(configDir, ...entrypoint.split("/")))) {
      reasons.push("the factory hook entrypoint is missing");
    } else {
      for (const target of hookTargets) {
        const hookPath = path.join(configDir, ...HOST_HOOK_PATHS[target].split("/"));
        if (!existsSync(hookPath)) {
          reasons.push(`${HOST_HOOK_PATHS[target]} is missing`);
          continue;
        }
        try {
          const content = readFileSync(hookPath, "utf8");
          const alternate =
            installMode === "linked" ? ".factory/runtime/hooks/host-hook.js" : ".factory/hook.mjs";
          if (!content.includes(entrypoint) || content.includes(alternate)) {
            reasons.push(
              `${HOST_HOOK_PATHS[target]} does not reference the ${installMode} hook entrypoint`,
            );
          }
        } catch {
          reasons.push(`${HOST_HOOK_PATHS[target]} could not be read`);
        }
      }
    }
  }
  if (config.agents.skills) {
    const roots = new Set<string>();
    for (const target of config.agents.targets) {
      for (const root of HOST_SKILL_ROOTS[target]) {
        roots.add(root);
      }
    }
    for (const root of roots) {
      for (const skill of FACTORY_SKILLS) {
        if (!existsSync(path.join(configDir, ...root.split("/"), skill, "SKILL.md"))) {
          reasons.push(`${root}/${skill}/SKILL.md is missing`);
        }
      }
    }
  }
  return reasons;
}

export function buildSessionStartContext(invocationDir: string): string {
  const projectDir = getRepositoryRoot(invocationDir) ?? invocationDir;
  try {
    const configDir = getPrimaryCheckoutRoot(invocationDir);
    const config = loadConfig(configDir);
    const hooksPath = runGit(configDir, ["config", "--get", "core.hooksPath"], {
      allowFailure: true,
    }).stdout.trim();
    const installMode = config.installMode ?? "vendored";
    let cliPrefix: string | undefined;
    let operatingNotes: string[] = [];
    if (installMode === "linked") {
      cliPrefix = inferCliPrefix(configDir);
      const githubRepo = githubRepoArgs(configDir, config.provider.remote)[1];
      operatingNotes = [
        `Factory CLI prefix: \`${cliPrefix}\` — run every sfactory command through this exact prefix; never invoke a bare \`sfactory\` binary.`,
        `Verification gate: ${config.verifyCommand ? `\`${config.verifyCommand}\`` : "not configured"}.`,
        ...(githubRepo
          ? [
              `GitHub operations target \`${githubRepo}\`; pass \`--repo ${githubRepo}\` to \`gh\` commands that support it.`,
            ]
          : []),
        ...(config.risk.paths.length > 0
          ? [`High-risk paths: ${config.risk.paths.map((entry) => `\`${entry}\``).join(", ")}.`]
          : []),
        `Run \`${cliPrefix} context\` for the full project operating contract.`,
      ];
    }
    const driftReasons = detectSessionDrift(configDir, config);
    if (driftReasons.length > 0) {
      const syncPrefix = cliPrefix ?? inferCliPrefix(configDir);
      const summarized =
        driftReasons.length > 3
          ? `${driftReasons.slice(0, 3).join("; ")}; and ${driftReasons.length - 3} more`
          : driftReasons.join("; ");
      operatingNotes = [
        ...operatingNotes,
        `Factory setup drift detected (${summarized}); run \`${syncPrefix} sync\` to update shims, hooks, and skills.`,
      ];
    }
    return buildSessionContext({
      branch: getCurrentBranch(projectDir),
      isLinkedWorktree: isLinkedWorktree(projectDir),
      projectDir,
      hooksPath: existsSync(path.join(configDir, ".githooks", "pre-push"))
        ? hooksPath
        : ".githooks",
      missingFiles: missingConfiguredFiles(projectDir, config),
      integrityWarnings: installMode === "linked" ? [] : contextIntegrityWarnings(configDir),
      config,
      ...(cliPrefix ? { cliPrefix } : {}),
      operatingNotes,
    });
  } catch {
    return "";
  }
}
