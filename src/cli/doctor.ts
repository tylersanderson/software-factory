import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { configPathFor, loadConfig } from "../core/config.js";
import { isGitRepository, runCommand, runGit } from "../core/git.js";
import { looksSensitiveEnvName } from "../core/process-env.js";
import { hooksPathSafetyProblem } from "../core/git-hooks.js";
import { syncProject } from "../sync/sync-project.js";
import { factoryLabelsForProject, listLabelNames } from "./labels.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
  required: boolean;
}

function commandAvailable(command: string, args: string[], cwd: string): boolean {
  return runCommand(command, args, cwd, { allowFailure: true }).ok;
}

function hasGitRemote(cwd: string): boolean {
  const remotes = runCommand("git", ["remote"], cwd, { allowFailure: true });
  return remotes.ok && remotes.stdout.trim().length > 0;
}

function looksLikeSecretFile(filePath: string): boolean {
  const base = filePath.replaceAll("\\", "/").split("/").pop()?.toLowerCase() ?? "";
  if (/example|sample|template/.test(base)) return false;
  return (
    base.startsWith(".env") ||
    base.includes("secret") ||
    base.includes("credential") ||
    base.includes("token") ||
    base.includes("private-key") ||
    base.includes("privatekey") ||
    base === "id_rsa" ||
    base === "id_ed25519" ||
    /\.(pem|p12|pfx|key)$/.test(base)
  );
}

function gitTracked(cwd: string, relativePath: string): boolean {
  return runGit(cwd, ["ls-files", "--error-unmatch", "--", relativePath], { allowFailure: true })
    .ok;
}

function gitIgnored(cwd: string, relativePath: string): boolean {
  return runGit(cwd, ["check-ignore", "-q", "--", relativePath], { allowFailure: true }).ok;
}

function contentLooksSecret(filePath: string): boolean {
  try {
    const content = readFileSync(filePath, "utf8").slice(0, 64_000);
    for (const line of content.split(/\r?\n/)) {
      const match = line.match(
        /^\s*(?:export\s+)?[A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|PRIVATE_KEY)[A-Za-z0-9_]*\s*=\s*(.+?)\s*$/i,
      );
      if (!match) continue;
      const value = (match[1] ?? "").trim().replace(/^['"]|['"]$/g, "");
      if (!value) continue;
      if (
        /^[<[{]/.test(value) ||
        /^(your[-_]|change[-_]?me|example|sample|placeholder|redacted|xxx+)/i.test(value) ||
        /^\$\{?[A-Z0-9_]+\}?$/.test(value)
      ) {
        continue;
      }
      if (value.length >= 8) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function runDoctor(cwd: string): { ok: boolean; checks: DoctorCheck[] } {
  const checks: DoctorCheck[] = [];
  const add = (name: string, ok: boolean, detail: string, required = true): void => {
    checks.push({ name, ok, detail, required });
  };

  const nodeMajorMinor = process.version.slice(1).split(".").map(Number);
  const nodeOk =
    (nodeMajorMinor[0] ?? 0) > 22 ||
    ((nodeMajorMinor[0] ?? 0) === 22 && (nodeMajorMinor[1] ?? 0) >= 14);
  add("node", nodeOk, process.version);
  const gitVersion = runCommand("git", ["--version"], cwd, { allowFailure: true });
  const gitVersionMatch = gitVersion.stdout.match(/version\s+(\d+)\.(\d+)/i);
  const gitVersionOk = Boolean(
    gitVersionMatch &&
    (Number(gitVersionMatch[1]) > 2 ||
      (Number(gitVersionMatch[1]) === 2 && Number(gitVersionMatch[2]) >= 36)),
  );
  add(
    "git",
    gitVersion.ok && gitVersionOk,
    gitVersion.ok
      ? `${gitVersion.stdout.trim()}${gitVersionOk ? "" : " (git 2.36 or newer required)"}`
      : "git executable unavailable",
  );
  add("gh", commandAvailable("gh", ["--version"], cwd), "gh executable available", false);
  const inRepo = isGitRepository(cwd);
  add("git repository", inRepo, inRepo ? cwd : "not inside a git repository");

  const configPath = configPathFor(cwd);
  const hasConfig = existsSync(configPath);
  add("config", hasConfig, hasConfig ? configPath : `missing ${configPath}`);
  if (hasConfig) {
    try {
      const config = loadConfig(cwd);
      add(
        "verify command",
        Boolean(config.verifyCommand),
        config.verifyCommand || "verifyCommand is empty",
      );
      const copyProblems: string[] = [];
      for (const entry of config.worktree.copyFiles) {
        if (looksLikeSecretFile(entry.from)) {
          copyProblems.push(`${entry.from}: source name looks secret-like`);
        }
        if (gitTracked(cwd, entry.to)) {
          copyProblems.push(`${entry.to}: destination is tracked by git`);
        } else if (!gitIgnored(cwd, entry.to)) {
          copyProblems.push(`${entry.to}: destination is not ignored by git`);
        }
        if (!gitTracked(cwd, entry.from)) {
          copyProblems.push(`${entry.from}: source is not tracked as a reviewable template`);
        }
        const sourcePath = path.join(cwd, entry.from);
        if (existsSync(sourcePath) && contentLooksSecret(sourcePath)) {
          copyProblems.push(`${entry.from}: source appears to contain a non-placeholder secret`);
        }
      }
      add(
        "copy file safety",
        copyProblems.length === 0,
        copyProblems.length > 0
          ? copyProblems.join("; ")
          : "copyFiles use reviewable templates with ignored destinations",
        false,
      );
      const sensitivePassEnv = config.worktree.setupCommands.flatMap((command) =>
        command.passEnv.filter(looksSensitiveEnvName),
      );
      add(
        "setup environment",
        sensitivePassEnv.length === 0,
        sensitivePassEnv.length > 0
          ? `secret-like passEnv entries: ${sensitivePassEnv.join(", ")}`
          : "setup environment is filtered",
        false,
      );
      add(
        "setup shell usage",
        config.worktree.setupCommands.every((command) => command.shellCommand === undefined),
        config.worktree.setupCommands.some((command) => command.shellCommand !== undefined)
          ? "explicit shellCommand entries inherit shell parsing risk"
          : "setup commands use structured executable/argv form",
        false,
      );
      add(
        "PR checkout trust",
        config.worktree.prCheckout !== "any-author",
        config.worktree.prCheckout === "any-author"
          ? "any-author PR checkout is enabled; use only when you accept untrusted PR risk"
          : `prCheckout is ${config.worktree.prCheckout}`,
        false,
      );
      add(
        "PR setup trust",
        config.worktree.prSetup === "never",
        config.worktree.prSetup === "never"
          ? "PR setup commands are disabled"
          : `prSetup is ${config.worktree.prSetup}; PR-controlled code may execute during setup`,
        false,
      );
    } catch (error) {
      add("config valid", false, error instanceof Error ? error.message : String(error));
    }
  }

  if (inRepo && hasConfig) {
    try {
      const sync = syncProject(cwd, { check: true });
      add(
        "managed files",
        sync.changed.length === 0 && sync.conflicts.length === 0,
        sync.conflicts[0] ??
          (sync.changed.length > 0
            ? `${sync.changed.length} file(s) stale or missing`
            : "up to date"),
      );
    } catch (error) {
      add("managed files", false, error instanceof Error ? error.message : String(error));
    }
    add(
      "devin hooks",
      existsSync(path.join(cwd, ".devin", "hooks.v1.json")),
      ".devin/hooks.v1.json",
    );
    add("context", existsSync(path.join(cwd, ".factory", "context.md")), ".factory/context.md");
    const hooksPath = runGit(cwd, ["config", "--get", "core.hooksPath"], {
      allowFailure: true,
    }).stdout.trim();
    const hooksProblem = hooksPathSafetyProblem(
      cwd,
      path.join(path.dirname(cwd), ".factory-doctor-pr-probe"),
    );
    add(
      "git hooks trust",
      hooksProblem === null,
      hooksProblem
        ? `${hooksProblem}; PR worktree creation will refuse this layout`
        : hooksPath
          ? `core.hooksPath is outside repository-controlled content (${hooksPath})`
          : "default .git/hooks location",
      false,
    );
    if (!hasGitRemote(cwd)) {
      add("labels", false, "no git remote configured; label state unknown", false);
    } else {
      const labels = listLabelNames(cwd);
      if (labels.ok) {
        const missing = factoryLabelsForProject(cwd)
          .filter((label) => !labels.names.has(label.name))
          .map((label) => label.name);
        add(
          "labels",
          missing.length === 0,
          missing.length > 0 ? `missing: ${missing.join(", ")}` : "factory labels exist",
          false,
        );
      } else {
        add("labels", false, "gh label list unavailable or unauthorized", false);
      }
    }
  }

  const ok = checks.every((check) => check.ok || !check.required);
  return { ok, checks };
}
