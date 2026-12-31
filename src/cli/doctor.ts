import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { gh } from "../core/github-cli.js";
import path from "node:path";
import { AGENT_ADAPTERS } from "../agents/adapters.js";
import { expectedHookMarker, probeHostGuard, probeHostSession } from "./hook-probes.js";
import { hasFactoryDependency, inferCliPrefix } from "../core/cli-invocation.js";
import {
  isInstalledSchemaReference,
  posixRelativeReference,
  resolveInstalledSchemaPath,
  linkedSchemaRefFor,
} from "./schema-resolution.js";
import {
  configPathFor,
  DEFAULT_CONFIG,
  FACTORY_CONFIG_LINKED_SCHEMA_REF,
  FACTORY_CONFIG_SCHEMA_REF,
  loadConfig,
  loadConfigWithProvenance,
  type FactoryConfig,
  type PathScopesConfig,
} from "../core/config.js";
import { isRecord } from "../core/json-util.js";
import { isGitRepository, runCommand, runGit } from "../core/git.js";
import { isAgentConnectorEnvName, looksSensitiveEnvName } from "../core/process-env.js";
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
import {
  probeIsolationProvider,
  commandConfigAsShellText,
  type IsolationProviderProbe,
} from "../core/isolation.js";
import {
  DEFAULT_PR_APPROVAL_TTL_MS,
  parsePrApprovalArtifact,
  prApprovalDirectory,
} from "../core/pr-approvals.js";
import {
  DEFAULT_PR_ESCALATION_TTL_MS,
  parsePrEscalationRecord,
  prEscalationDirectory,
} from "../core/pr-escalations.js";

export type DoctorCategory =
  "workflow" | "environment" | "configuration" | "managed-files" | "security" | "github";

export type DoctorCheckLevel = "ok" | "info" | "warn" | "fail";
export type DoctorWorkflow = "issue" | "pr-triage";

export interface DoctorCheck {
  name: string;
  ok: boolean;
  level: DoctorCheckLevel;
  detail: string;
  required: boolean;
  category: DoctorCategory;
  remediation?: string;
}

export interface DoctorWorkflowBlocker {
  name: string;
  detail: string;
  remediation?: string;
}

export interface DoctorWorkflowStatus {
  name: DoctorWorkflow;
  ok: boolean;
  detail: string;
  blockers: DoctorWorkflowBlocker[];
  notes: string[];
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
  workflow?: DoctorWorkflowStatus;
  summary: {
    ok: number;
    info: number;
    warn: number;
    fail: number;
  };
}

export interface DoctorOptions {
  workflow?: DoctorWorkflow;
}

function doctorSummary(checks: DoctorCheck[]): DoctorReport["summary"] {
  return {
    ok: checks.filter((check) => check.level === "ok").length,
    info: checks.filter((check) => check.level === "info").length,
    warn: checks.filter((check) => check.level === "warn").length,
    fail: checks.filter((check) => check.level === "fail").length,
  };
}

const CATEGORY_LABELS: Record<DoctorCategory, string> = {
  workflow: "Workflow readiness",
  environment: "Environment",
  configuration: "Configuration",
  "managed-files": "Managed files & hooks",
  security: "Security posture",
  github: "GitHub readiness",
};

const DOCTOR_CHECK_NAMES = {
  gh: "gh",
  labels: "labels",
  gitHooksTrust: "git hooks trust",
} as const;
const MISSING_LABELS_DETAIL_PREFIX = "missing:";

function workflowCheckName(workflow: DoctorWorkflow): string {
  return workflow === "issue" ? "issue workflow readiness" : "PR triage workflow readiness";
}

function useColor(): boolean {
  return process.stdout.isTTY && !("NO_COLOR" in process.env);
}

export function formatDoctorReport(result: {
  ok: boolean;
  checks: DoctorCheck[];
  workflow?: DoctorWorkflowStatus;
  summary?: DoctorReport["summary"];
}): string {
  const color = useColor();
  const paint = (text: string, code: string): string =>
    color ? `\x1b[${code}m${text}\x1b[0m` : text;
  const lines: string[] = [];
  const order: DoctorCategory[] = [
    "workflow",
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
      const status = check.level;
      const colored =
        status === "ok"
          ? paint(status, "32")
          : status === "fail"
            ? paint(status, "31")
            : status === "info"
              ? paint(status, "36")
              : paint(status, "33");
      lines.push(
        `  ${colored} ${check.name}: ${check.detail}${check.remediation ? ` — ${check.remediation}` : ""}`,
      );
    }
    if (category === "workflow" && result.workflow) {
      for (const blocker of result.workflow.blockers) {
        lines.push(
          `    blocker ${blocker.name}: ${blocker.detail}${blocker.remediation ? ` — ${blocker.remediation}` : ""}`,
        );
      }
      for (const note of result.workflow.notes) lines.push(`    note: ${note}`);
    }
  }
  const summary = result.summary ?? doctorSummary(result.checks);
  lines.push(
    `Doctor summary: ${summary.ok} ok, ${summary.info} info, ${summary.warn} warning(s), ${summary.fail} failure(s); warnings do not fail doctor but can block parts of the GitHub or PR workflow.`,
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

function sortedPathScopeEntries(
  pathScopes: PathScopesConfig,
): Array<[string, PathScopesConfig[string]]> {
  return Object.entries(pathScopes).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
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

function inspectManagedInstallProvenance(
  cwd: string,
  contentDrift: boolean,
  cliPrefix = "sfactory",
): { ok: boolean; detail: string } | null {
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
    if (!contentDrift) {
      return {
        ok: true,
        detail: `managed files match the current package content (installed by ${manifest?.package ?? "unknown package"} ${manifest?.version ?? "unknown version"}; current package is ${currentVersion})`,
      };
    }
    return {
      ok: false,
      detail: `managed files were installed by ${manifest?.package ?? "unknown package"} ${manifest?.version ?? "unknown version"}; current package is ${currentVersion} and managed file content has drifted. Run ${cliPrefix} sync after reviewing release notes`,
    };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

function inspectEditorSchema(
  cwd: string,
  installMode: "linked" | "vendored" = "vendored",
  cliPrefix = "sfactory",
): { ok: boolean; detail: string } | null {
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
  const defaultRef =
    installMode === "linked" ? FACTORY_CONFIG_LINKED_SCHEMA_REF : FACTORY_CONFIG_SCHEMA_REF;
  if (schema === undefined) {
    return {
      ok: false,
      detail: `config has no $schema; add "${defaultRef}" for editor validation`,
    };
  }
  if (schema === FACTORY_CONFIG_LINKED_SCHEMA_REF) {
    const schemaPath = path.join(cwd, ".factory", FACTORY_CONFIG_LINKED_SCHEMA_REF);
    if (!existsSync(schemaPath)) {
      const hoisted = resolveInstalledSchemaPath(cwd);
      if (hoisted) {
        const corrected = posixRelativeReference(path.join(cwd, ".factory"), hoisted);
        return {
          ok: false,
          detail: corrected
            ? `config references ${FACTORY_CONFIG_LINKED_SCHEMA_REF} but sfactory is not in the project-root node_modules (it resolves through hoisting); update $schema to "${corrected}"`
            : `config references ${FACTORY_CONFIG_LINKED_SCHEMA_REF} but sfactory is not in the project-root node_modules (it resolves through hoisting); run npm install in the project root so the conventional reference resolves`,
        };
      }
      return {
        ok: false,
        detail: `config references ${FACTORY_CONFIG_LINKED_SCHEMA_REF} but the installed sfactory package schema is missing; run npm install`,
      };
    }
    return { ok: true, detail: "editor schema resolves to the installed sfactory package schema" };
  }
  if (isInstalledSchemaReference(schema)) {
    // Hoisted-layout variant: a relative reference to the installed package
    // schema other than the conventional project-root one.
    const schemaPath = path.join(cwd, ".factory", schema);
    if (!existsSync(schemaPath)) {
      return {
        ok: false,
        detail: `config references ${schema} but no schema exists at that path; run npm install or correct the reference`,
      };
    }
    return { ok: true, detail: "editor schema resolves to the installed sfactory package schema" };
  }
  if (schema === FACTORY_CONFIG_SCHEMA_REF && installMode === "linked") {
    const schemaPath = path.join(cwd, ".factory", "config.schema.json");
    if (!existsSync(schemaPath)) {
      return {
        ok: false,
        detail: `linked mode does not copy the schema; update $schema to "${FACTORY_CONFIG_LINKED_SCHEMA_REF}"`,
      };
    }
    return {
      ok: true,
      detail: `editor schema resolves to the synced local schema file; linked mode prefers "${FACTORY_CONFIG_LINKED_SCHEMA_REF}"`,
    };
  }
  if (schema === FACTORY_CONFIG_SCHEMA_REF) {
    const schemaPath = path.join(cwd, ".factory", "config.schema.json");
    if (!existsSync(schemaPath)) {
      return {
        ok: false,
        detail: `config references ${FACTORY_CONFIG_SCHEMA_REF} but .factory/config.schema.json is missing; run ${cliPrefix} sync`,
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
      detail: `config references a versioned remote schema URL; use the factory-managed local schema "${FACTORY_CONFIG_SCHEMA_REF}" and run ${cliPrefix} sync`,
    };
  }
  return {
    ok: true,
    detail: `custom editor schema configured (${typeof schema === "string" ? schema : "non-string value"}); the factory-managed default is "${FACTORY_CONFIG_SCHEMA_REF}"`,
  };
}

function inspectConfigSchemaReference(
  cwd: string,
  installMode: "linked" | "vendored",
  cliPrefix = "sfactory",
): { level: DoctorCheckLevel; detail: string; remediation?: string } | null {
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
  const expected = installMode === "linked" ? linkedSchemaRefFor(cwd) : FACTORY_CONFIG_SCHEMA_REF;
  if (schema === expected) {
    return { level: "ok", detail: `$schema matches ${installMode} mode (${expected})` };
  }
  if (schema === undefined) {
    return {
      level: "info",
      detail: `config has no $schema; ${installMode} mode default is "${expected}"`,
    };
  }
  const factoryOwnedReference =
    schema === FACTORY_CONFIG_SCHEMA_REF ||
    schema === FACTORY_CONFIG_LINKED_SCHEMA_REF ||
    isInstalledSchemaReference(schema);
  if (factoryOwnedReference) {
    return {
      level: "warn",
      detail: `config $schema is ${JSON.stringify(schema)} but ${installMode} mode expects "${expected}"`,
      remediation: `run '${cliPrefix} sync --fix-schema' to update the user-owned config reference`,
    };
  }
  return {
    level: "info",
    detail: `custom editor schema configured (${typeof schema === "string" ? schema : "non-string value"}); factory default for ${installMode} mode is "${expected}"`,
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

function assessWorkflowReadiness(input: {
  workflow: DoctorWorkflow;
  checks: DoctorCheck[];
  config?: FactoryConfig;
  isolationProbe?: IsolationProviderProbe;
  cliPrefix: string;
}): DoctorWorkflowStatus {
  const { workflow, checks, config, isolationProbe, cliPrefix } = input;
  const blockers: DoctorWorkflowBlocker[] = [];
  const notes: string[] = [];
  const seen = new Set<string>();
  const addBlocker = (name: string, detail: string, remediation?: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    blockers.push({ name, detail, ...(remediation ? { remediation } : {}) });
  };
  const addCheckBlocker = (check: DoctorCheck): void => {
    addBlocker(check.name, check.detail, check.remediation);
  };
  const named = (name: string): DoctorCheck | undefined =>
    checks.find((check) => check.name === name);

  for (const check of checks.filter((item) => item.level === "fail")) addCheckBlocker(check);

  const ghCheck = named(DOCTOR_CHECK_NAMES.gh);
  const ghUnavailable = ghCheck?.ok === false;
  if (ghUnavailable) {
    addBlocker(
      DOCTOR_CHECK_NAMES.gh,
      "gh executable is unavailable; GitHub issue/PR lifecycle operations cannot run",
      "install GitHub CLI, authenticate with 'gh auth login', and rerun the workflow preflight",
    );
  }

  const labels = named(DOCTOR_CHECK_NAMES.labels);
  if (labels && !labels.ok && !ghUnavailable) {
    const missingLabels = labels.detail.startsWith(MISSING_LABELS_DETAIL_PREFIX);
    const remediation = missingLabels
      ? `run '${cliPrefix} labels create' after confirming gh authentication`
      : "configure the git remote and GitHub CLI authentication, then rerun the workflow preflight";
    addBlocker(DOCTOR_CHECK_NAMES.labels, labels.detail, remediation);
  }

  if (workflow === "issue") {
    notes.push(
      `issue readiness is repository-level only; run '${cliPrefix} issue inspect <issue>' immediately before claiming a specific issue`,
      "diagnostics were bounded: no GitHub mutation, worktree creation, dependency installation, or project verification was run",
    );
  } else {
    if (config) {
      if (config.worktree.prCheckout === "never") {
        addBlocker(
          "PR checkout policy",
          "worktree.prCheckout is never; PR worktree creation is disabled for this repository",
          "set worktree.prCheckout to trusted-authors in reviewed project configuration only if this repository supports PR triage",
        );
      }
      const hooks = named(DOCTOR_CHECK_NAMES.gitHooksTrust);
      if (hooks && !hooks.ok) {
        addBlocker(
          hooks.name,
          hooks.detail,
          "use the default .git/hooks directory or an absolute hooks path outside repository-controlled content before creating PR worktrees",
        );
      }
      if (config.security.prExecutionMode === "host") {
        addBlocker(
          "PR execution mode",
          "security.prExecutionMode is host; dynamic PR commands would run on the host rather than in isolated PR triage",
          "set security.prExecutionMode to isolated and configure a reviewed isolation provider, or treat host execution as an explicit operator risk outside this readiness result",
        );
      } else if (config.isolation.provider === "none") {
        addBlocker(
          "isolation provider",
          "isolation.provider is none; dynamic PR verification fails closed and cannot run",
          `configure a reviewed Docker, Podman, or custom isolation provider in .factory/config.json (or select an already viable non-none provider in .factory/config.local.json), then rerun '${cliPrefix} doctor --workflow pr-triage'`,
        );
      } else if (isolationProbe && !isolationProbe.ok) {
        addBlocker(
          "isolation provider",
          isolationProbe.detail,
          "install or start the provider, or make the configured image/runner available; do not weaken isolation or run PR-controlled code on the host",
        );
      }
      if (isolationProbe?.state === "image-missing-deferred-pull") {
        notes.push(
          "the configured image is absent but isolation.pull is missing; execution may attempt a deferred pull, which doctor did not test and cannot guarantee",
        );
      }
      if (isolationProbe?.state === "custom-available") {
        notes.push(
          "custom runner availability is not proof of isolation strength or policy enforcement; review the runner trust boundary separately",
        );
      }
      if (config.worktree.prSetup !== "never") {
        notes.push(
          `worktree.prSetup is ${config.worktree.prSetup}; PR-controlled setup commands may execute during worktree preparation under this configured policy`,
        );
      }
      if (
        config.worktree.prCheckout === "trusted-authors" &&
        config.worktree.trustedPrAuthors.length === 0
      ) {
        notes.push(
          "worktree.trustedPrAuthors is empty; authors outside the list require per-PR human approval rather than a repository-level preflight decision",
        );
      }
    }
    notes.push(
      `PR-triage readiness is repository-level only; run '${cliPrefix} pr inspect <pr>' for each PR's author trust, control-plane classification, permissions, and approval state`,
      "diagnostics were bounded: no image pull, container start, worktree creation, GitHub mutation, or PR verification was run",
    );
  }

  const ok = blockers.length === 0;
  return {
    name: workflow,
    ok,
    detail: ok
      ? "ready: no repository-level blockers detected"
      : `blocked: ${blockers.length} repository-level blocker(s)`,
    blockers,
    notes,
  };
}

interface HookProbeConfig {
  targets: FactoryConfig["agents"]["targets"];
  hooks: boolean;
  installMode: FactoryConfig["installMode"];
}

function fallbackHookProbeConfig(cwd: string): HookProbeConfig | undefined {
  try {
    const parsed = JSON.parse(readFileSync(configPathFor(cwd), "utf8")) as unknown;
    if (!isRecord(parsed)) return undefined;
    if (parsed.agents !== undefined && !isRecord(parsed.agents)) return undefined;
    const agents = isRecord(parsed.agents) ? parsed.agents : {};
    const hooks = agents.hooks ?? DEFAULT_CONFIG.agents.hooks;
    if (hooks !== true) return undefined;
    const rawTargets = agents.targets ?? DEFAULT_CONFIG.agents.targets;
    if (!Array.isArray(rawTargets)) return undefined;
    const targets = rawTargets.filter(
      (target): target is FactoryConfig["agents"]["targets"][number] =>
        typeof target === "string" && Object.hasOwn(AGENT_ADAPTERS, target),
    );
    if (targets.length === 0) return undefined;
    if (
      parsed.installMode !== undefined &&
      parsed.installMode !== "linked" &&
      parsed.installMode !== "vendored"
    ) {
      return undefined;
    }
    return {
      targets,
      hooks,
      installMode: parsed.installMode === "linked" ? "linked" : "vendored",
    };
  } catch {
    return undefined;
  }
}

export function runDoctor(
  cwd: string,
  environment: DoctorEnvironment = {},
  options: DoctorOptions = {},
): DoctorReport {
  const cliPrefix = inferCliPrefix(cwd);
  const checks: DoctorCheck[] = [];
  let section: DoctorCategory = "environment";
  const add = (name: string, ok: boolean, detail: string, required = true): void => {
    checks.push({
      name,
      ok,
      level: ok ? "ok" : required ? "fail" : "warn",
      detail,
      required,
      category: section,
    });
  };
  const addLeveled = (
    name: string,
    level: DoctorCheckLevel,
    detail: string,
    remediation?: string,
  ): void => {
    checks.push({
      name,
      ok: level === "ok" || level === "info",
      level,
      detail,
      required: level === "fail",
      category: section,
      ...(remediation ? { remediation } : {}),
    });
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
    level: hookNodeOk ? "ok" : "warn",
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
  const ghAvailable = commandAvailable("gh", ["--version"], cwd);
  add(
    DOCTOR_CHECK_NAMES.gh,
    ghAvailable,
    ghAvailable ? "gh executable available" : "gh executable unavailable on PATH",
    false,
  );
  const inRepo = isGitRepository(cwd);
  add("git repository", inRepo, inRepo ? cwd : "not inside a git repository");

  section = "configuration";
  const configPath = configPathFor(cwd);
  const hasConfig = existsSync(configPath);
  let projectConfig: FactoryConfig | undefined;
  let isolationProbe: IsolationProviderProbe | undefined;
  add("config", hasConfig, hasConfig ? configPath : `missing ${configPath}`);
  if (hasConfig) {
    try {
      const resolution = loadConfigWithProvenance(cwd);
      const config = resolution.config;
      projectConfig = config;
      addLeveled(
        "local config overlay",
        resolution.localConfigPath ? "info" : "ok",
        resolution.localConfigPath
          ? `active: ${resolution.localConfigPath} overrides ${resolution.localOverrides.join(", ") || "no effective keys"}`
          : "no local override present",
      );
      add(
        "verify command",
        Boolean(config.verifyCommand),
        config.verifyCommand ||
          "verifyCommand is empty; edit .factory/config.json and set verifyCommand (examples: npm run verify, make verify, ./scripts/verify)",
      );
      addLeveled(
        "path scopes",
        "info",
        Object.keys(config.pathScopes).length === 0
          ? "none configured; issue verification uses the root verifyCommand"
          : `${Object.keys(config.pathScopes).length} scope(s): ${sortedPathScopeEntries(
              config.pathScopes,
            )
              .map(
                ([prefix, scope]) =>
                  `${prefix} -> ${commandConfigAsShellText(scope.verifyCommand)}`,
              )
              .join(
                "; ",
              )}; selection uses the longest matching prefix for each changed file, runs each matched scope once in sorted prefix order, and falls back to the root command only when no scope matches`,
      );
      const missingProjectDocs = config.projectDocs
        .map((document) => document.path)
        .filter((document) => !existsSync(path.join(cwd, document)));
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
      const allSetupCommands = [
        ...config.worktree.setupCommands,
        ...Object.values(config.pathScopes).flatMap((scope) => scope.setupCommands),
      ];
      const sensitivePassEnv = allSetupCommands.flatMap((command) =>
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
      const sensitiveVerifyPassEnv = config.verify.passEnv.filter(looksSensitiveEnvName);
      add(
        "verify environment",
        sensitiveVerifyPassEnv.length === 0,
        sensitiveVerifyPassEnv.length > 0
          ? `secret-like verify.passEnv entries: ${sensitiveVerifyPassEnv.join(", ")}`
          : config.verify.passEnv.length > 0
            ? `verification passes allowlisted environment variables: ${config.verify.passEnv.join(", ")}`
            : "verification environment is filtered",
        false,
      );
      add(
        "setup shell usage",
        allSetupCommands.every((command) => command.shellCommand === undefined),
        allSetupCommands.some((command) => command.shellCommand !== undefined)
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
      const prTriageDetail =
        config.worktree.prCheckout === "never"
          ? "PR checkout is disabled; triage configuration is optional until PR workflow use"
          : config.worktree.prCheckout === "any-author"
            ? "any-author PR checkout is enabled"
            : config.worktree.trustedPrAuthors.length > 0
              ? `trusted PR authors: ${config.worktree.trustedPrAuthors.join(", ")}`
              : "trustedPrAuthors is empty; PR worktree creation will refuse authors until complete author login identities such as app/dependabot or dependabot[bot] are configured";
      const prTriageRiskContext =
        config.security.prExecutionMode === "host" ||
        config.worktree.prCheckout === "any-author" ||
        config.worktree.prSetup !== "never";
      addLeveled(
        "PR triage readiness",
        config.worktree.prCheckout === "never"
          ? "info"
          : prTriageReady
            ? "ok"
            : prTriageRiskContext
              ? "warn"
              : "info",
        prTriageDetail,
        !prTriageReady && prTriageRiskContext
          ? "configure worktree.trustedPrAuthors or set worktree.prCheckout to never"
          : undefined,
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
      addLeveled(
        "lifecycle actor provenance",
        config.security.readyApprovers.length > 0 ? "ok" : "info",
        config.security.readyApprovers.length > 0
          ? `readiness binding authors restricted to ${config.security.readyApprovers.join(", ")}`
          : "security.readyApprovers is empty; lifecycle labels and digest bindings are strict but approval-author provenance is optional",
      );
      add(
        "PR execution mode",
        config.security.prExecutionMode === "isolated",
        config.security.prExecutionMode === "isolated"
          ? "dynamic PR execution requires configured isolation"
          : "host execution is explicitly enabled for dynamic PR commands; this exposes host credentials and files",
        false,
      );
      isolationProbe = probeIsolationProvider(config, cwd);
      addLeveled(
        "isolation provider",
        config.security.prExecutionMode === "host"
          ? "info"
          : config.isolation.provider === "none"
            ? "info"
            : isolationProbe.ok
              ? "ok"
              : "warn",
        config.security.prExecutionMode === "host"
          ? "host execution mode means isolation is not required"
          : config.isolation.provider === "none"
            ? `${isolationProbe.detail}; isolated dynamic PR verification fails closed until a provider is configured`
            : isolationProbe.detail,
        config.isolation.provider !== "none" && !isolationProbe.ok
          ? "install the provider, make the configured image/runner available, or change isolation.provider"
          : undefined,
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
      const isSymlink = (target: string): boolean => {
        try {
          return lstatSync(target).isSymbolicLink();
        } catch {
          return false;
        }
      };
      const approvalContainmentSymlinked =
        isSymlink(path.dirname(approvalsDir)) || isSymlink(approvalsDir);
      if (approvalContainmentSymlinked) {
        approvalProblems.push("approval artifact path contains a symlink and cannot be trusted");
      }
      if (
        !approvalContainmentSymlinked &&
        process.platform !== "win32" &&
        existsSync(approvalsDir)
      ) {
        try {
          const dirMode = statSync(approvalsDir).mode & 0o777;
          if (dirMode & 0o077) {
            approvalProblems.push(
              `approvals directory permissions ${dirMode.toString(8)} are broader than owner-only`,
            );
          }
        } catch {
          // Surfaced through the unreadable-path diagnostic below if listing also fails.
        }
      }
      if (!approvalContainmentSymlinked && existsSync(approvalsDir)) {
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
          if (isSymlink(artifactPath)) {
            approvalProblems.push(`${file}: symlinked approval artifacts are never trusted`);
            continue;
          }
          try {
            const parsedArtifact = parsePrApprovalArtifact(
              JSON.parse(readFileSync(artifactPath, "utf8")),
            );
            if (file !== `${parsedArtifact.digest}.json`) {
              approvalProblems.push(`${file}: filename does not match its digest`);
            }
            if (Date.now() - Date.parse(parsedArtifact.approvedAt) > DEFAULT_PR_APPROVAL_TTL_MS) {
              approvalProblems.push(
                `${file}: approval for PR #${parsedArtifact.prNumber} is older than 7 days and no longer valid`,
              );
            }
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
        approvalProblems.length > 0
          ? approvalProblems.join("; ")
          : approvalsDirPresent
            ? "approval artifacts are valid owner-only files; remember artifacts are forgeable proof-of-intent, so run pr approve yourself outside agent sessions"
            : "no approval artifacts present",
        false,
      );
      const escalationsDir = prEscalationDirectory(cwd);
      const escalationProblems: string[] = [];
      let escalationEntries: string[] = [];
      let escalationsDirPresent = false;
      const escalationContainmentSymlinked =
        isSymlink(path.dirname(escalationsDir)) || isSymlink(escalationsDir);
      if (escalationContainmentSymlinked) {
        escalationProblems.push("escalation record path contains a symlink and cannot be trusted");
      }
      if (
        !escalationContainmentSymlinked &&
        process.platform !== "win32" &&
        existsSync(escalationsDir)
      ) {
        try {
          const dirMode = statSync(escalationsDir).mode & 0o777;
          if (dirMode & 0o077) {
            escalationProblems.push(
              `escalations directory permissions ${dirMode.toString(8)} are broader than owner-only`,
            );
          }
        } catch {
          // Surfaced through the unreadable-path diagnostic below if listing also fails.
        }
      }
      if (!escalationContainmentSymlinked && existsSync(escalationsDir)) {
        escalationsDirPresent = true;
        try {
          escalationEntries = readdirSync(escalationsDir).sort();
        } catch (error) {
          escalationProblems.push(
            `escalations path is unreadable or is not a directory (${error instanceof Error ? error.message : String(error)})`,
          );
        }
        for (const file of escalationEntries) {
          if (!file.endsWith(".json")) {
            escalationProblems.push(`${file}: unexpected non-record file in escalations directory`);
            continue;
          }
          const recordPath = path.join(escalationsDir, file);
          if (isSymlink(recordPath)) {
            escalationProblems.push(`${file}: symlinked escalation records are never trusted`);
            continue;
          }
          try {
            const parsedRecord = parsePrEscalationRecord(
              JSON.parse(readFileSync(recordPath, "utf8")),
            );
            if (file !== `${parsedRecord.digest}.json`) {
              escalationProblems.push(`${file}: filename does not match its digest`);
            }
            if (Date.now() - Date.parse(parsedRecord.requestedAt) > DEFAULT_PR_ESCALATION_TTL_MS) {
              escalationProblems.push(
                `${file}: escalation record for PR #${parsedRecord.prNumber} is expired and no longer valid`,
              );
            }
          } catch (error) {
            escalationProblems.push(
              `${file}: unreadable or invalid record (${error instanceof Error ? error.message : String(error)})`,
            );
          }
          if (process.platform !== "win32") {
            try {
              const mode = statSync(recordPath).mode & 0o777;
              if (mode & 0o077) {
                escalationProblems.push(
                  `${file}: permissions ${mode.toString(8)} are broader than owner-only; escalation records are forgeable by any writer`,
                );
              }
            } catch (error) {
              escalationProblems.push(
                `${file}: cannot inspect permissions (${error instanceof Error ? error.message : String(error)})`,
              );
            }
          }
        }
      }
      add(
        "escalation record hygiene",
        escalationProblems.length === 0,
        escalationProblems.length > 0
          ? escalationProblems.join("; ")
          : escalationsDirPresent
            ? "escalation records are valid owner-only files; renew them with pr request-approval before each pr approve"
            : "no escalation records present",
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
      const ambientNames = Object.keys(process.env).filter(looksSensitiveEnvName).sort();
      const ambientSensitiveNames = ambientNames.filter((name) => !isAgentConnectorEnvName(name));
      const ambientConnectorNames = ambientNames.filter(isAgentConnectorEnvName);
      add(
        "ambient sensitive environment",
        ambientSensitiveNames.length === 0,
        ambientSensitiveNames.length > 0
          ? `secret-like environment variable names are present: ${ambientSensitiveNames.join(", ")}; factory execution filters them, but non-shell tools may still have access`
          : "no secret-like environment variable names detected",
        false,
      );
      if (ambientConnectorNames.length > 0) {
        addLeveled(
          "ambient agent connector environment",
          "info",
          `agent connector variable names are present: ${ambientConnectorNames.join(", ")}; these are capability handles rather than secret values, and factory execution still filters them`,
        );
      }
      addLeveled(
        "external merge enforcement",
        "info",
        inspectExternalMergeEnforcement(cwd, config),
      );
      addLeveled(
        "external CI requirement",
        "info",
        "required status checks are external enforcement; verify protected-branch CI policy in GitHub rather than relying on local hooks",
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
  const editorSchema = inspectEditorSchema(
    cwd,
    projectConfig?.installMode ?? "vendored",
    cliPrefix,
  );
  if (editorSchema) add("editor schema", editorSchema.ok, editorSchema.detail, false);
  const schemaReference = inspectConfigSchemaReference(
    cwd,
    projectConfig?.installMode ?? "vendored",
    cliPrefix,
  );
  if (schemaReference) {
    addLeveled(
      "config schema reference",
      schemaReference.level,
      schemaReference.detail,
      schemaReference.remediation,
    );
  }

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
        ? `interrupted ${journal.operation} recorded at ${journal.startedAt}; run ${cliPrefix} recover for instructions`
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
    let contentDrift: boolean;
    try {
      const sync = syncProject(cwd, { check: true });
      contentDrift = sync.changed.length > 0 || sync.conflicts.length > 0;
      const fileDrift = sync.changed.filter((file) => file !== ".factory/manifest.json");
      const manifestOnly = fileDrift.length === 0 && sync.changed.length > 0;
      add(
        "managed files",
        sync.changed.length === 0 && sync.conflicts.length === 0,
        sync.conflicts[0] ??
          (manifestOnly
            ? "managed manifest metadata/hash drift: generated files are unchanged but .factory/manifest.json records stale content hashes"
            : fileDrift.length > 0
              ? `${fileDrift.length} generated file(s) stale or missing`
              : "up to date"),
      );
    } catch (error) {
      contentDrift = true;
      add("managed files", false, error instanceof Error ? error.message : String(error));
    }
    const provenance = inspectManagedInstallProvenance(cwd, contentDrift, cliPrefix);
    if (provenance) add("managed install provenance", provenance.ok, provenance.detail);
    const hookProbeConfig = projectConfig
      ? {
          targets: projectConfig.agents.targets,
          hooks: projectConfig.agents.hooks,
          installMode: projectConfig.installMode,
        }
      : fallbackHookProbeConfig(cwd);
    const hookTargets =
      hookProbeConfig?.targets.filter((target) => AGENT_ADAPTERS[target].supportsHooks) ?? [];
    const hooksConfigured = hookProbeConfig?.hooks === true && hookTargets.length > 0;
    if (projectConfig && !hooksConfigured && !hookNodeCheck.ok) {
      hookNodeCheck.ok = true;
      hookNodeCheck.level = "info";
      hookNodeCheck.detail = `${hookNodeCheck.detail} (informational because generated agent hooks are disabled or no hook-capable target is configured)`;
    }
    if (hooksConfigured) {
      hookNodeCheck.required = true;
      if (!hookNodeCheck.ok) hookNodeCheck.level = "fail";
      const installMode = hookProbeConfig?.installMode ?? "vendored";
      const marker = expectedHookMarker(installMode);
      for (const target of hookTargets) {
        const adapter = AGENT_ADAPTERS[target];
        const hookPath = adapter.hookPath ?? "";
        const absolute = path.join(cwd, hookPath);
        const installed = existsSync(absolute) && readFileSync(absolute, "utf8").includes(marker);
        add(`agent hooks: ${target}`, installed, hookPath, true);
        if (installed) {
          const probe = probeHostGuard(cwd, target, installMode);
          add(`agent hook probe: ${target}`, probe.ok, probe.detail, true);
          if (adapter.supportsSessionContext) {
            const sessionProbe = probeHostSession(cwd, target, installMode);
            add(`agent hook session probe: ${target}`, sessionProbe.ok, sessionProbe.detail, false);
          } else {
            const contextFallback =
              installMode === "linked" && existsSync(path.join(cwd, ".factory", "context.md"));
            addLeveled(
              `agent session context: ${target}`,
              contextFallback ? "info" : "warn",
              contextFallback
                ? "host adapter does not declare stable session-context support; linked mode syncs .factory/context.md as the on-disk contract fallback"
                : "host adapter does not declare stable session-context support; lifecycle-start instructions may be absent for this host",
            );
          }
        }
      }
    } else {
      add("agent hooks", true, "disabled or no hook-capable agent target configured", false);
    }
    if ((projectConfig?.installMode ?? "vendored") === "linked") {
      let contextOk: boolean;
      try {
        loadConfig(cwd);
        contextOk = true;
      } catch {
        contextOk = false;
      }
      add(
        "context",
        contextOk,
        contextOk
          ? existsSync(path.join(cwd, ".factory", "context.md"))
            ? "dynamic context plus synced .factory/context.md fallback"
            : `dynamic context via SessionStart and ${cliPrefix} context`
          : "unable to render dynamic context from .factory/config.json",
      );
    } else {
      add("context", existsSync(path.join(cwd, ".factory", "context.md")), ".factory/context.md");
      // Adoption hint: Node projects that already depend on sfactory gain
      // npm-install-only upgrades from linked mode. Informational only —
      // vendored remains a fully supported, sometimes preferable choice.
      if ((projectConfig?.installMode ?? "vendored") === "vendored" && projectConfig) {
        let dependencyPresent = false;
        try {
          const packageJsonPath = path.join(cwd, "package.json");
          if (existsSync(packageJsonPath)) {
            dependencyPresent = hasFactoryDependency(
              JSON.parse(readFileSync(packageJsonPath, "utf8")) as Parameters<
                typeof hasFactoryDependency
              >[0],
            );
          }
        } catch {
          dependencyPresent = false;
        }
        addLeveled(
          "install mode",
          "info",
          dependencyPresent
            ? `vendored mode; this Node project depends on sfactory — consider "installMode": "linked" plus ${cliPrefix} sync so runtime/skill/schema updates arrive with npm install`
            : "vendored mode (self-contained managed files)",
        );
      }
    }
    const hooksPath = runGit(cwd, ["config", "--get", "core.hooksPath"], {
      allowFailure: true,
    }).stdout.trim();
    const hooksProblem = hooksPathSafetyProblem(
      cwd,
      path.join(path.dirname(cwd), ".factory-doctor-pr-probe"),
    );
    section = "security";
    add(
      DOCTOR_CHECK_NAMES.gitHooksTrust,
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
        DOCTOR_CHECK_NAMES.labels,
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
          DOCTOR_CHECK_NAMES.labels,
          missing.length === 0,
          missing.length > 0
            ? `${MISSING_LABELS_DETAIL_PREFIX} ${missing.join(", ")}; core CLI worktrees remain usable, but the issue lifecycle is incomplete`
            : "factory labels exist",
          false,
        );
      } else {
        add(
          DOCTOR_CHECK_NAMES.labels,
          false,
          "gh label list unavailable or unauthorized; core CLI worktrees may still be usable, but the GitHub issue lifecycle is unavailable",
          false,
        );
      }
    }
  }

  for (const check of checks) {
    if (check.name === DOCTOR_CHECK_NAMES.gh && !check.ok) {
      check.remediation =
        "install the GitHub CLI (gh) and ensure it is on PATH, then run 'gh auth login'";
    }
    if (check.name === "ambient sensitive environment" && !check.ok) {
      check.remediation =
        "unset unneeded secret-like variables in the agent host environment or launch the host from a cleaner shell";
    }
    if (check.name === DOCTOR_CHECK_NAMES.labels && check.level === "warn") {
      check.remediation = `run '${cliPrefix} labels create' after confirming gh authentication`;
    }
    if (check.name === "managed files" && !check.ok) {
      check.remediation = `run '${cliPrefix} sync' after reviewing the drift`;
    }
    if (check.name === "verify command" && !check.ok) {
      check.remediation = "set verifyCommand in .factory/config.json";
    }
    if (check.name === "approval artifact hygiene" && check.detail.includes("older than 7 days")) {
      check.remediation = `run '${cliPrefix} pr approvals prune' after reviewing expired artifacts`;
    }
    if (check.name === "escalation record hygiene" && check.detail.includes("expired")) {
      check.remediation = `re-run '${cliPrefix} pr request-approval <pr-number>' to renew the escalation record; renewing removes expired records`;
    }
    if (check.name === "operation journal" && !check.ok) {
      check.remediation = `run '${cliPrefix} recover' for recovery instructions`;
    }
    if (!check.ok && (check.level === "warn" || check.level === "fail") && !check.remediation) {
      check.remediation = `resolve the reported condition, then re-run '${cliPrefix} doctor'`;
    }
  }

  let workflow: DoctorWorkflowStatus | undefined;
  if (options.workflow) {
    workflow = assessWorkflowReadiness({
      workflow: options.workflow,
      checks,
      ...(projectConfig ? { config: projectConfig } : {}),
      ...(isolationProbe ? { isolationProbe } : {}),
      cliPrefix,
    });
    checks.push({
      name: workflowCheckName(options.workflow),
      ok: workflow.ok,
      level: workflow.ok ? "ok" : "fail",
      detail: workflow.detail,
      required: true,
      category: "workflow",
    });
  }

  const ok = checks.every((check) => check.level !== "fail");
  return { ok, checks, ...(workflow ? { workflow } : {}), summary: doctorSummary(checks) };
}
