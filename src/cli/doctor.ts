import { existsSync } from "node:fs";
import path from "node:path";
import { configPathFor, loadConfig } from "../core/config.js";
import { isGitRepository, runCommand } from "../core/git.js";
import { syncProject } from "../sync/sync-project.js";
import { factoryLabelsForProject } from "./labels.js";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
  required: boolean;
}

function commandAvailable(command: string, args: string[], cwd: string): boolean {
  return runCommand(command, args, cwd, { allowFailure: true }).ok;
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
  add("git", commandAvailable("git", ["--version"], cwd), "git executable available");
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
      const riskyCopies = config.worktree.copyFiles.filter((entry) =>
        looksLikeSecretFile(entry.from),
      );
      add(
        "copy file safety",
        riskyCopies.length === 0,
        riskyCopies.length > 0
          ? `secret-like copy source(s): ${riskyCopies.map((entry) => entry.from).join(", ")}`
          : "copyFiles do not look like secret material",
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
    const labels = runCommand("gh", ["label", "list", "--json", "name"], cwd, {
      allowFailure: true,
    });
    if (labels.ok) {
      try {
        const names = new Set(
          (JSON.parse(labels.stdout) as { name: string }[]).map((label) => label.name),
        );
        const missing = factoryLabelsForProject(cwd)
          .filter((label) => !names.has(label.name))
          .map((label) => label.name);
        add(
          "labels",
          missing.length === 0,
          missing.length > 0 ? `missing: ${missing.join(", ")}` : "factory labels exist",
          false,
        );
      } catch {
        add("labels", false, "could not parse gh label list output", false);
      }
    } else {
      add("labels", false, "gh label list unavailable or unauthorized", false);
    }
  }

  const ok = checks.every((check) => check.ok || !check.required);
  return { ok, checks };
}
