import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { gh } from "../core/github-cli.js";
import { HOST_HOOK_CODECS, isHookHost } from "../agents/hook-codecs.js";
import path from "node:path";
import { AGENT_ADAPTERS } from "../agents/adapters.js";
import {
  configPathFor,
  FACTORY_CONFIG_SCHEMA_REF,
  loadConfig,
  type FactoryConfig,
} from "../core/config.js";
import { isRecord } from "../core/json-util.js";
import { isGitRepository, runCommand, runGit } from "../core/git.js";
import { looksSensitiveEnvName } from "../core/process-env.js";
import { hooksPathSafetyProblem } from "../core/git-hooks.js";
import { githubApiArgs } from "../core/github.js";
import { evaluateWindowsFilesystemCompatibility } from "../core/platform-compatibility.js";
import { hasFactoryLock } from "../core/lock.js";
import { syncProject } from "../sync/sync-project.js";
import { loadManifest, manifestPath } from "../sync/manifest.js";
import { packageVersion } from "../core/package-meta.js";
import { operationJournalPath, readOperationJournal } from "../sync/journal.js";
import { factoryLabelsForProject, listLabelNames } from "./labels.js";
import { renderWorktreeName } from "../core/slug.js";
import { probeIsolationProvider } from "../core/isolation.js";
import { parsePrApprovalArtifact, prApprovalDirectory } from "../core/pr-approvals.js";

export type DoctorCategory =
  "environment" | "configuration" | "managed-files" | "security" | "github";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
  required: boolean;
  category: DoctorCategory;
}

const CATEGORY_LABELS: Record<DoctorCategory, string> = {
  environment: "Environment",
  configuration: "Configuration",
  "managed-files": "Managed files & hooks",
  security: "Security posture",
  github: "GitHub readiness",
};

function useColor(): boolean {
  return process.stdout.isTTY && !("NO_COLOR" in process.env);
}

export function formatDoctorReport(result: { ok: boolean; checks: DoctorCheck[] }): string {
  const color = useColor();
  const paint = (text: string, code: string): string =>
    color ? `\x1b[${code}m${text}\x1b[0m` : text;
  const lines: string[] = [];
  const order: DoctorCategory[] = [
    "environment",
    "configuration",
    "managed-files",
    "security",
    "github",
  ];
  for (const category of order) {
    const checks = result.checks.filter((check) => check.category === category);
    if (checks.length === 0) continue;
    lines.push(paint(`${CATEGORY_LABELS[category]}:`, "1"));
    for (const check of checks) {
      const status = check.ok ? "ok" : check.required ? "fail" : "warn";
      const colored =
        status === "ok"
          ? paint(status, "32")
          : status === "fail"
            ? paint(status, "31")
            : paint(status, "33");
      lines.push(`  ${colored} ${check.name}: ${check.detail}`);
    }
  }
  const failures = result.checks.filter((check) => !check.ok && check.required).length;
  const warnings = result.checks.filter((check) => !check.ok && !check.required).length;
  lines.push(
    `Summary: ${failures} required failure(s), ${warnings} readiness warning(s); warnings do not fail doctor but can block parts of the GitHub or PR workflow.`,
  );
  return `${lines.join("\n")}\n`;
}

function commandAvailable(command: string, args: string[], cwd: string): boolean {
  return runCommand(command, args, cwd, { allowFailure: true }).ok;
}

function hasGitRemote(cwd: string, remote: string): boolean {
  const remotes = runCommand("git", ["remote"], cwd, { allowFailure: true });
  return remotes.ok && remotes.stdout.split(/\s+/).includes(remote);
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

function guardProbePayload(target: string, cwd: string): Record<string, unknown> {
  return isHookHost(target) ? HOST_HOOK_CODECS[target].probePayload(cwd) : { cwd };
}

function probeHostGuard(cwd: string, target: string): { ok: boolean; detail: string } {
  const runtime = path.join(cwd, ".factory", "runtime", "hooks", "host-hook.js");
  if (!existsSync(runtime)) return { ok: false, detail: "generated host-hook runtime is missing" };
  const probe = runCommand(process.execPath, [runtime, target, "guard"], cwd, {
    allowFailure: true,
    input: JSON.stringify(guardProbePayload(target, cwd)),
    timeoutMs: 5_000,
  });
  if (!probe.ok) {
    return {
      ok: false,
      detail: `guard probe exited ${probe.status ?? "without a status"}: ${(probe.stderr || probe.stdout).trim() || "no output"}`,
    };
  }
  if (probe.stdout.trim() || probe.stderr.trim()) {
    return {
      ok: false,
      detail: `guard probe unexpectedly emitted output: ${(probe.stdout || probe.stderr).trim()}`,
    };
  }
  return { ok: true, detail: "guard runtime accepted a benign shell command" };
}

function probeHostSession(cwd: string, target: string): { ok: boolean; detail: string } {
  const runtime = path.join(cwd, ".factory", "runtime", "hooks", "host-hook.js");
  if (!existsSync(runtime)) return { ok: false, detail: "generated host-hook runtime is missing" };
  const probe = runCommand(process.execPath, [runtime, target, "session-start"], cwd, {
    allowFailure: true,
    input: JSON.stringify(guardProbePayload(target, cwd)),
    timeoutMs: 5_000,
  });
  if (!probe.ok) {
    return {
      ok: false,
      detail: `session-context probe exited ${probe.status ?? "without a status"}: ${(probe.stderr || probe.stdout).trim() || "no output"}`,
    };
  }
  try {
    const parsed = JSON.parse(probe.stdout.trim()) as {
      additionalContext?: unknown;
      hookSpecificOutput?: { additionalContext?: unknown };
    };
    const context = parsed.hookSpecificOutput?.additionalContext ?? parsed.additionalContext;
    if (typeof context === "string" && context.includes("Checkout:")) {
      return { ok: true, detail: "session-context runtime emitted the expected context shape" };
    }
    return {
      ok: false,
      detail: "session-context probe output did not contain the expected additionalContext shape",
    };
  } catch {
    return { ok: false, detail: "session-context probe output was not valid JSON" };
  }
}

function inspectExternalMergeEnforcement(cwd: string, config: FactoryConfig): string {
  const endpoint = `branches/${encodeURIComponent(config.baseBranch)}/protection`;
  const args = githubApiArgs(cwd, config.provider.remote, endpoint);
  if (!args)
    return "unknown: repository remote is not a parseable GitHub target; configure branch protection/rulesets, required human review, required checks, and separate human/agent credentials externally";
  const result = gh(["api", ...args], cwd, { allowFailure: true, timeoutMs: 10_000 });
  if (!result.ok) {
    return "unknown/inaccessible: branch protection could not be inspected (it may be absent or the token may lack permission); configure branch protection/rulesets, required human review, required checks, and separate human/agent credentials externally";
  }
  try {
    const parsed = JSON.parse(result.stdout) as {
      required_pull_request_reviews?: unknown;
      required_status_checks?: { checks?: unknown[]; contexts?: unknown[] } | null;
      enforce_admins?: { enabled?: unknown } | null;
    };
    const review = parsed.required_pull_request_reviews
      ? "review requirement visible"
      : "no review requirement visible";
    const checks = parsed.required_status_checks
      ? `${(parsed.required_status_checks.checks ?? parsed.required_status_checks.contexts ?? []).length} required status check(s) visible`
      : "no required status checks visible";
    const admins =
      parsed.enforce_admins?.enabled === true
        ? "admin enforcement enabled"
        : "admin enforcement not enabled";
    return `branch protection object visible (${review}; ${checks}; ${admins}); verify rulesets, actor identity, and merge permissions externally because local hooks are not enforcement`;
  } catch {
    return "unknown: branch protection response was unreadable; configure and verify external merge enforcement manually";
  }
}

function inspectManagedInstallProvenance(cwd: string): { ok: boolean; detail: string } | null {
  const filePath = manifestPath(cwd);
  if (!existsSync(filePath)) return null;
  try {
    const manifest = loadManifest(cwd);
    const currentVersion = packageVersion();
    if (manifest?.version === currentVersion) {
      return {
        ok: true,
        detail: `managed files were installed by ${manifest.package} ${currentVersion}`,
      };
    }
    return {
      ok: false,
      detail: `managed files were installed by ${manifest?.package ?? "unknown package"} ${manifest?.version ?? "unknown version"}; current package is ${currentVersion}. Run software-factory sync after reviewing release notes`,
    };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function inspectEditorSchema(cwd: string): { ok: boolean; detail: string } | null {
  const configPath = configPathFor(cwd);
  if (!existsSync(configPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const schema = parsed.$schema;
  if (schema === undefined) {
    return {
      ok: false,
      detail: `config has no $schema; add "${FACTORY_CONFIG_SCHEMA_REF}" for editor validation`,
    };
  }
  if (schema === FACTORY_CONFIG_SCHEMA_REF) {
    const schemaPath = path.join(cwd, ".factory", "config.schema.json");
    if (!existsSync(schemaPath)) {
      return {
        ok: false,
        detail: `config references ${FACTORY_CONFIG_SCHEMA_REF} but .factory/config.schema.json is missing; run software-factory sync`,
      };
    }
    return { ok: true, detail: "editor schema resolves to the synced local schema file" };
  }
  if (
    typeof schema === "string" &&
    /raw\.githubusercontent\.com\/[^/]+\/software-factory\//.test(schema)
  ) {
    return {
      ok: false,
      detail: `config references a versioned remote schema URL; use the factory-managed local schema "${FACTORY_CONFIG_SCHEMA_REF}" and run software-factory sync`,
    };
  }
  return {
    ok: true,
    detail: `custom editor schema configured (${typeof schema === "string" ? schema : "non-string value"}); the factory-managed default is "${FACTORY_CONFIG_SCHEMA_REF}"`,
  };
}

export interface DoctorEnvironment {
  platform?: NodeJS.Platform;
  checkoutPath?: string;
  representativeWorktreePath?: string;
  gitLongPaths?: boolean | null;
  readGitLongPaths?: (cwd: string) => boolean | null;
}

function defaultGitLongPaths(cwd: string): boolean | null {
  const result = runGit(cwd, ["config", "--get", "--bool", "core.longpaths"], {
    allowFailure: true,
  });
  if (!result.ok) return null;
  const value = result.stdout.trim().toLowerCase();
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

function defaultRepresentativeWorktreePath(cwd: string, config: FactoryConfig | undefined): string {
  if (!config) return cwd;
  try {
    const rendered = renderWorktreeName(config.layout.issueName, path.basename(cwd), 999999);
    return path.resolve(cwd, config.layout.worktreeParent, rendered);
  } catch {
    return cwd;
  }
}

export function runDoctor(
  cwd: string,
  environment: DoctorEnvironment = {},
): { ok: boolean; checks: DoctorCheck[] } {
  const checks: DoctorCheck[] = [];
  let section: DoctorCategory = "environment";
  const add = (name: string, ok: boolean, detail: string, required = true): void => {
    checks.push({ name, ok, detail, required, category: section });
  };

  const nodeMajorMinor = process.version.slice(1).split(".").map(Number);
  const nodeOk =
    (nodeMajorMinor[0] ?? 0) > 22 ||
    ((nodeMajorMinor[0] ?? 0) === 22 && (nodeMajorMinor[1] ?? 0) >= 14);
  add("node", nodeOk, process.version);
  const hookNode = runCommand("node", ["--version"], cwd, { allowFailure: true });
  const hookNodeMatch = hookNode.stdout.trim().match(/^v?(\d+)\.(\d+)/);
  const hookNodeOk = Boolean(
    hookNode.ok &&
    hookNodeMatch &&
    (Number(hookNodeMatch[1]) > 22 ||
      (Number(hookNodeMatch[1]) === 22 && Number(hookNodeMatch[2]) >= 14)),
  );
  const hookNodeCheck: DoctorCheck = {
    name: "hook node runtime",
    ok: hookNodeOk,
    detail: hookNode.ok
      ? `${hookNode.stdout.trim()} on PATH${hookNodeOk ? "" : " (node 22.14 or newer required by generated hooks)"}`
      : "node executable unavailable on PATH for generated hooks",
    required: false,
    category: "environment",
  };
  checks.push(hookNodeCheck);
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

  section = "configuration";
  const configPath = configPathFor(cwd);
  const hasConfig = existsSync(configPath);
  let projectConfig: FactoryConfig | undefined;
  add("config", hasConfig, hasConfig ? configPath : `missing ${configPath}`);
  if (hasConfig) {
    try {
      const config = loadConfig(cwd);
      projectConfig = config;
      add(
        "verify command",
        Boolean(config.verifyCommand),
        config.verifyCommand ||
          "verifyCommand is empty; edit .factory/config.json and set verifyCommand (examples: npm run verify, make verify, ./scripts/verify)",
      );
      const missingProjectDocs = config.projectDocs.filter(
        (document) => !existsSync(path.join(cwd, document)),
      );
      add(
        "project documentation",
        missingProjectDocs.length === 0,
        config.projectDocs.length === 0
          ? "no project docs configured"
          : missingProjectDocs.length > 0
            ? `configured project docs are missing: ${missingProjectDocs.join(", ")}`
            : "configured project docs exist",
        false,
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
      section = "security";
      add(
        "PR checkout trust",
        config.worktree.prCheckout !== "any-author",
        config.worktree.prCheckout === "any-author"
          ? "any-author PR checkout is enabled; use only when you accept untrusted PR risk"
          : `prCheckout is ${config.worktree.prCheckout}`,
        false,
      );
      const prTriageReady =
        config.worktree.prCheckout === "never" ||
        config.worktree.prCheckout === "any-author" ||
        config.worktree.trustedPrAuthors.length > 0;
      add(
        "PR triage readiness",
        prTriageReady,
        config.worktree.prCheckout === "never"
          ? "PR checkout is disabled"
          : config.worktree.prCheckout === "any-author"
            ? "any-author PR checkout is enabled"
            : config.worktree.trustedPrAuthors.length > 0
              ? `trusted PR authors: ${config.worktree.trustedPrAuthors.join(", ")}`
              : "trustedPrAuthors is empty; PR worktree creation will refuse authors until complete author login identities such as app/dependabot or dependabot[bot] are configured",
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
      add(
        "lifecycle enforcement",
        config.security.lifecycleMode === "strict",
        config.security.lifecycleMode === "strict"
          ? "strict lifecycle labels are enforced"
          : "lifecycle enforcement is advisory only",
        false,
      );
      add(
        "lifecycle actor provenance",
        config.security.readyApprovers.length > 0,
        config.security.readyApprovers.length > 0
          ? `factory:ready actors restricted to ${config.security.readyApprovers.join(", ")}`
          : "security.readyApprovers is empty; lifecycle labels are strict but actor provenance is optional",
        false,
      );
      add(
        "PR execution mode",
        config.security.prExecutionMode === "isolated",
        config.security.prExecutionMode === "isolated"
          ? "dynamic PR execution requires configured isolation"
          : "host execution is explicitly enabled for dynamic PR commands; this exposes host credentials and files",
        false,
      );
      const isolationProbe = probeIsolationProvider(config, cwd);
      add(
        "isolation provider",
        config.security.prExecutionMode === "host" || isolationProbe.ok,
        config.security.prExecutionMode === "host"
          ? "host execution mode means isolation is not required"
          : isolationProbe.detail,
        false,
      );
      add(
        "isolation network",
        config.isolation.network === "none" || config.security.prExecutionMode === "host",
        config.isolation.network === "none"
          ? "isolated PR execution has no network by default"
          : "bridge networking is enabled for isolated PR execution; PR-controlled code can reach the network",
        false,
      );
      const approvalsDir = prApprovalDirectory(cwd);
      const approvalProblems: string[] = [];
      let approvalEntries: string[] = [];
      let approvalsDirPresent = false;
      if (existsSync(approvalsDir)) {
        approvalsDirPresent = true;
        try {
          approvalEntries = readdirSync(approvalsDir).sort();
        } catch (error) {
          approvalProblems.push(
            `approvals path is unreadable or is not a directory (${error instanceof Error ? error.message : String(error)})`,
          );
        }
        for (const file of approvalEntries) {
          if (!file.endsWith(".json")) {
            approvalProblems.push(`${file}: unexpected non-artifact file in approvals directory`);
            continue;
          }
          const artifactPath = path.join(approvalsDir, file);
          try {
            parsePrApprovalArtifact(JSON.parse(readFileSync(artifactPath, "utf8")));
          } catch (error) {
            approvalProblems.push(
              `${file}: unreadable or invalid artifact (${error instanceof Error ? error.message : String(error)})`,
            );
          }
          if (process.platform !== "win32") {
            try {
              const mode = statSync(artifactPath).mode & 0o777;
              if (mode & 0o077) {
                approvalProblems.push(
                  `${file}: permissions ${mode.toString(8)} are broader than owner-only; approval artifacts are forgeable by any writer`,
                );
              }
            } catch (error) {
              approvalProblems.push(
                `${file}: cannot inspect permissions (${error instanceof Error ? error.message : String(error)})`,
              );
            }
          }
        }
      }
      add(
        "approval artifact hygiene",
        approvalProblems.length === 0,
        approvalsDirPresent
          ? approvalProblems.length > 0
            ? approvalProblems.join("; ")
            : "approval artifacts are valid owner-only files; remember artifacts are forgeable proof-of-intent, so run pr approve yourself outside agent sessions"
          : "no approval artifacts present",
        false,
      );
      add(
        "strict command policy",
        config.security.strictCommandPolicy,
        config.security.strictCommandPolicy
          ? "strict guard heuristics are enabled"
          : "strict guard heuristics are explicitly disabled",
        false,
      );
      const ambientSensitiveNames = Object.keys(process.env).filter(looksSensitiveEnvName).sort();
      add(
        "ambient sensitive environment",
        ambientSensitiveNames.length === 0,
        ambientSensitiveNames.length > 0
          ? `secret-like environment variable names are present: ${ambientSensitiveNames.join(", ")}; factory execution filters them, but non-shell tools may still have access`
          : "no secret-like environment variable names detected",
        false,
      );
      add("external merge enforcement", false, inspectExternalMergeEnforcement(cwd, config), false);
      add(
        "external CI requirement",
        false,
        "required status checks are external enforcement; verify protected-branch CI policy in GitHub rather than relying on local hooks",
        false,
      );
    } catch (error) {
      add("config valid", false, error instanceof Error ? error.message : String(error));
    }
  }

  section = "environment";
  const platform = environment.platform ?? process.platform;
  if (platform === "win32") {
    const readGitLongPaths = environment.readGitLongPaths ?? defaultGitLongPaths;
    const compatibility = evaluateWindowsFilesystemCompatibility({
      platform,
      checkoutPath: environment.checkoutPath ?? cwd,
      representativeWorktreePath:
        environment.representativeWorktreePath ??
        defaultRepresentativeWorktreePath(environment.checkoutPath ?? cwd, projectConfig),
      gitLongPaths:
        environment.gitLongPaths !== undefined ? environment.gitLongPaths : readGitLongPaths(cwd),
    });
    for (const compatibilityCheck of compatibility) {
      add(compatibilityCheck.name, compatibilityCheck.ok, compatibilityCheck.detail, false);
    }
  }

  section = "configuration";
  const editorSchema = inspectEditorSchema(cwd);
  if (editorSchema) add("editor schema", editorSchema.ok, editorSchema.detail, false);

  section = "managed-files";

  add(
    "operation lock",
    !hasFactoryLock(cwd, "mutation"),
    hasFactoryLock(cwd, "mutation")
      ? "a factory mutation lock is present; if no operation is running it should be detected as stale on the next mutation"
      : "no mutation lock present",
    false,
  );
  try {
    const journal = readOperationJournal(cwd);
    add(
      "operation journal",
      journal === null,
      journal
        ? `interrupted ${journal.operation} recorded at ${journal.startedAt}; run software-factory recover for instructions`
        : "no interrupted operation recorded",
      false,
    );
  } catch (error) {
    add(
      "operation journal",
      false,
      `${error instanceof Error ? error.message : String(error)} (${operationJournalPath(cwd)})`,
      false,
    );
  }

  if (inRepo && hasConfig) {
    const provenance = inspectManagedInstallProvenance(cwd);
    if (provenance) add("managed install provenance", provenance.ok, provenance.detail);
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
    const hookTargets =
      projectConfig?.agents.targets.filter((target) => AGENT_ADAPTERS[target].supportsHooks) ?? [];
    if (projectConfig?.agents.hooks && hookTargets.length > 0) {
      hookNodeCheck.required = true;
      for (const target of hookTargets) {
        const adapter = AGENT_ADAPTERS[target];
        const hookPath = adapter.hookPath ?? "";
        const absolute = path.join(cwd, hookPath);
        const installed =
          existsSync(absolute) && readFileSync(absolute, "utf8").includes("host-hook.js");
        add(`agent hooks: ${target}`, installed, hookPath, true);
        if (installed) {
          const probe = probeHostGuard(cwd, target);
          add(`agent hook probe: ${target}`, probe.ok, probe.detail, true);
          if (adapter.supportsSessionContext) {
            const sessionProbe = probeHostSession(cwd, target);
            add(`agent hook session probe: ${target}`, sessionProbe.ok, sessionProbe.detail, false);
          } else {
            add(
              `agent session context: ${target}`,
              false,
              "host adapter does not declare stable session-context support; lifecycle-start instructions may be absent for this host",
              false,
            );
          }
        }
      }
    } else {
      add("agent hooks", true, "disabled or no hook-capable agent target configured", false);
    }
    add("context", existsSync(path.join(cwd, ".factory", "context.md")), ".factory/context.md");
    const hooksPath = runGit(cwd, ["config", "--get", "core.hooksPath"], {
      allowFailure: true,
    }).stdout.trim();
    const hooksProblem = hooksPathSafetyProblem(
      cwd,
      path.join(path.dirname(cwd), ".factory-doctor-pr-probe"),
    );
    section = "security";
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
    section = "github";
    if (!hasGitRemote(cwd, projectConfig?.provider.remote ?? "origin")) {
      add(
        "labels",
        false,
        `remote ${projectConfig?.provider.remote ?? "origin"} is not configured; label state unknown. Core CLI worktrees may still be usable, but the GitHub issue lifecycle is unavailable`,
        false,
      );
    } else {
      const labels = listLabelNames(cwd);
      if (labels.ok) {
        const missing = factoryLabelsForProject(cwd)
          .filter((label) => !labels.names.has(label.name))
          .map((label) => label.name);
        add(
          "labels",
          missing.length === 0,
          missing.length > 0
            ? `missing: ${missing.join(", ")}; core CLI worktrees remain usable, but the issue lifecycle is incomplete`
            : "factory labels exist",
          false,
        );
      } else {
        add(
          "labels",
          false,
          "gh label list unavailable or unauthorized; core CLI worktrees may still be usable, but the GitHub issue lifecycle is unavailable",
          false,
        );
      }
    }
  }

  const ok = checks.every((check) => check.ok || !check.required);
  return { ok, checks };
}
