import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validatePackagedRelativePath } from "./release-artifact-utils.mjs";
import { runCrossPlatformProcess } from "./windows-process-utils.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(path.join(tmpdir(), "sfactory-pack-smoke-"));

function run(command, args, cwd, options = {}) {
  return runCrossPlatformProcess(command, args, { cwd, ...options });
}

try {
  const requestedTarball = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
  const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  if (packageJson.dependencies && Object.keys(packageJson.dependencies).length > 0) {
    throw new Error("package must not have runtime dependencies");
  }
  const lifecycleScripts = [
    "preinstall",
    "install",
    "postinstall",
    "prepublish",
    "preprepare",
    "prepare",
    "postprepare",
    "prepack",
    "postpack",
  ].filter((name) => packageJson.scripts?.[name]);
  if (lifecycleScripts.length > 0) {
    throw new Error(`package must not define lifecycle scripts: ${lifecycleScripts.join(", ")}`);
  }
  if (!existsSync(path.join(root, "dist", "cli.js"))) {
    throw new Error("dist/cli.js is missing; run npm run build first");
  }

  let tarball;
  let tarballPath;
  if (requestedTarball) {
    if (!requestedTarball.endsWith(".tgz") || !existsSync(requestedTarball)) {
      throw new Error(`requested pack smoke tarball does not exist: ${requestedTarball}`);
    }
    tarball = path.basename(requestedTarball);
    tarballPath = requestedTarball;
  } else {
    const packOutput = run("npm", ["pack", "--pack-destination", tmp], root);
    tarball = packOutput
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1);
    if (!tarball || !tarball.endsWith(".tgz"))
      throw new Error(`could not determine npm pack tarball from output: ${packOutput}`);
    tarballPath = path.join(tmp, tarball);
  }

  const consumer = path.join(tmp, "consumer");
  mkdirSync(consumer);
  writeFileSync(
    path.join(consumer, "package.json"),
    JSON.stringify({ name: "pack-smoke-consumer", private: true, type: "module" }, null, 2),
  );
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarballPath], consumer);

  const binKey = Object.keys(packageJson.bin ?? {})[0];
  if (!binKey) throw new Error("package.json does not declare a bin entry");
  const binName = process.platform === "win32" ? `${binKey}.cmd` : binKey;
  const binPath = path.join(consumer, "node_modules", ".bin", binName);
  if (!existsSync(binPath)) throw new Error(`installed bin missing: ${binPath}`);
  const version = run(binPath, ["--version"], consumer).trim();
  if (version !== packageJson.version)
    throw new Error(`version mismatch: expected ${packageJson.version}, got ${version}`);
  const help = run(binPath, ["--help"], consumer);
  if (!help.includes("worktree create")) throw new Error("installed CLI help is incomplete");

  const installedPackage = JSON.parse(
    readFileSync(
      path.join(consumer, "node_modules", ...packageJson.name.split("/"), "package.json"),
      "utf8",
    ),
  );
  if (installedPackage.dependencies && Object.keys(installedPackage.dependencies).length > 0) {
    throw new Error("installed package unexpectedly has runtime dependencies");
  }
  const installedRoot = path.join(consumer, "node_modules", ...packageJson.name.split("/"));
  for (const required of [
    "assets/policies/improvement-proposals.md",
    "assets/skills/factory-run/SKILL.md",
    "assets/schema/factory-config.schema.json",
    "assets/schema/factory-config.local.schema.json",
    "assets/schema/pr-merge-readiness.schema.json",
    "dist/hooks/host-hook.js",
    "dist/core/setup-process-runner.js",
  ]) {
    if (!existsSync(path.join(installedRoot, required))) {
      throw new Error(`packed artifact missing ${required}`);
    }
  }
  const installedFiles = [];
  const collectFiles = (dir, prefix = "") => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) collectFiles(absolute, relative);
      else installedFiles.push({ absolute, relative });
    }
  };
  collectFiles(installedRoot);
  const forbiddenTopLevel = new Set(["test", "examples", ".github", "src", "docs"]);
  const forbiddenCredentialNames = new Set([
    ".npmrc",
    ".netrc",
    "id_rsa",
    "id_ed25519",
    "package-lock.json",
  ]);
  for (const file of installedFiles) {
    const segments = file.relative.split("/");
    const basename = segments.at(-1).toLowerCase();
    if (forbiddenTopLevel.has(segments[0].toLowerCase())) {
      throw new Error(`packed artifact unexpectedly contains development tree ${file.relative}`);
    }
    if (/^\.env(?:\.|$)/.test(basename)) {
      throw new Error(`packed artifact unexpectedly contains env file ${file.relative}`);
    }
    if (forbiddenCredentialNames.has(basename) || /\.(?:pem|p12|pfx|key)$/i.test(basename)) {
      throw new Error(
        `packed artifact unexpectedly contains credential-like file ${file.relative}`,
      );
    }
    validatePackagedRelativePath(file.relative);
  }
  writeFileSync(
    path.join(consumer, "api-smoke.mjs"),
    `import * as api from "sfactory";
const expected = [
  "loadConfig",
  "validateConfig",
  "FactoryError",
  "factoryErrorCode",
  "evaluateExecCommand",
  "createIssueWorktree",
  "cleanIssueWorktree",
  "createPrWorktree",
  "cleanPrWorktree",
  "worktreeStatus",
  "repairWorktree",
  "pruneFactoryWorktrees",
  "resolveFactoryPort",
  "syncProject",
  "uninstallProject",
  "recoverProject",
];
for (const name of expected) {
  if (api[name] === undefined) throw new Error("packed programmatic API missing " + name);
}
for (const name of ["AGENT_ADAPTERS", "DEFAULT_CONFIG", "slugify", "branchTypeFromLabels", "renderWorktreeName"]) {
  if (name in api) throw new Error("packed programmatic API unexpectedly exports " + name);
}
const config = api.validateConfig({ schemaVersion: 1 });
if (config.baseBranch !== "main" || typeof api.evaluateExecCommand !== "function") {
  throw new Error("packed programmatic API is incomplete");
}
const hookModule = await import("sfactory/hook");
if (typeof hookModule.runHostHookCli !== "function") {
  throw new Error("packed sfactory/hook export does not expose runHostHookCli");
}
`,
  );
  run(process.execPath, [path.join(consumer, "api-smoke.mjs")], consumer);

  const managedTarget = path.join(consumer, "managed-target.mjs");
  writeFileSync(managedTarget, 'process.stdout.write("managed smoke ok");\n');
  const managedSetupModule = pathToFileURL(
    path.join(installedRoot, "dist/core/setup-process.js"),
  ).href;
  writeFileSync(
    path.join(consumer, "managed-smoke.mjs"),
    `import { runManagedProcess } from ${JSON.stringify(managedSetupModule)};
const result = runManagedProcess({
  command: process.execPath,
  args: [${JSON.stringify(managedTarget)}],
  cwd: ${JSON.stringify(consumer)},
  env: {},
  timeoutMs: 5000,
});
if (result.error) throw result.error;
if (result.status !== 0 || result.stdout !== "managed smoke ok" || result.stderr !== "" || result.timedOut) {
  throw new Error("managed process smoke failed: " + JSON.stringify(result));
}
`,
  );
  run(process.execPath, [path.join(consumer, "managed-smoke.mjs")], consumer);

  writeFileSync(
    path.join(consumer, "api-smoke.ts"),
    `import {
  FactoryError,
  cleanIssueWorktree,
  cleanPrWorktree,
  createIssueWorktree,
  createPrWorktree,
  evaluateExecCommand,
  factoryErrorCode,
  loadConfig,
  pruneFactoryWorktrees,
  recoverProject,
  repairWorktree,
  resolveFactoryPort,
  syncProject,
  uninstallProject,
  validateConfig,
  worktreeStatus,
} from "sfactory";
import type {
  ActiveWorktreeResult,
  AgentTarget,
  AgentsConfig,
  CleanWorktreeOptions,
  CopyFileConfig,
  CreateIssueWorktreeOptions,
  CreatePrWorktreeOptions,
  FactoryConfig,
  FactoryErrorCode,
  FactoryWorkspace,
  GuardDecision,
  GuardOptions,
  LayoutConfig,
  PortsConfig,
  ProviderConfig,
  OperationJournal,
  PruneWorktreesResult,
  RecoverProjectOptions,
  RecoveryResult,
  RemovedWorktreeResult,
  RepairWorktreeResult,
  SetupCommandConfig,
  SetupResult,
  SyncOptions,
  SyncResult,
  UninstallOptions,
  WorktreeKind,
  WorktreeResult,
  WorktreeStatusResult,
} from "sfactory";

const runtimeSurface = [
  FactoryError,
  cleanIssueWorktree,
  cleanPrWorktree,
  createIssueWorktree,
  createPrWorktree,
  evaluateExecCommand,
  factoryErrorCode,
  loadConfig,
  pruneFactoryWorktrees,
  recoverProject,
  repairWorktree,
  resolveFactoryPort,
  syncProject,
  uninstallProject,
  validateConfig,
  worktreeStatus,
];
if (runtimeSurface.some((value) => value === undefined)) {
  throw new Error("packed runtime export surface is incomplete");
}

const config: FactoryConfig = validateConfig({ schemaVersion: 1 });
const copyFile: CopyFileConfig = { from: ".env.example", to: ".env.local" };
const setupCommand: SetupCommandConfig = {
  executable: "npm",
  args: ["ci"],
  timeoutSeconds: 600,
  passEnv: [],
};
const agents: AgentsConfig = config.agents;
const provider: ProviderConfig = config.provider;
const layout: LayoutConfig = config.layout;
const ports: PortsConfig = config.ports;
const target: AgentTarget = "devin";
const guardOptions: GuardOptions = { workdir: ".", config };
const guardDecision: GuardDecision = evaluateExecCommand("git status", guardOptions);
const issueOptions: CreateIssueWorktreeOptions = { noFetch: true };
const prOptions: CreatePrWorktreeOptions = { noFetch: true };
const syncOptions: SyncOptions = { check: true };
const uninstallOptions: UninstallOptions = { dryRun: true };
const cleanOptions: CleanWorktreeOptions = { ifExists: true };
const workspace: FactoryWorkspace = "issue";
const recoveryOptions: RecoverProjectOptions = { force: true };
const operationJournal: OperationJournal | null = null;
const errorCode: FactoryErrorCode = "CONFIG_INVALID";
const kind: WorktreeKind = "issue";
const invalidSyncOptions: SyncOptions = {
  // @ts-expect-error journal recovery controls are internal and not part of the public API
  journalOperation: "sync",
};
const invalidUninstallOptions: UninstallOptions = {
  // @ts-expect-error journal recovery controls are internal and not part of the public API
  journalOperation: "uninstall",
};
void [
  copyFile,
  setupCommand,
  agents,
  provider,
  layout,
  ports,
  target,
  guardDecision,
  issueOptions,
  prOptions,
  syncOptions,
  uninstallOptions,
  cleanOptions,
  workspace,
  recoveryOptions,
  operationJournal,
  errorCode,
  kind,
  invalidSyncOptions,
  invalidUninstallOptions,
];
type ResultTypes = [
  ActiveWorktreeResult,
  PruneWorktreesResult,
  RecoveryResult,
  RemovedWorktreeResult,
  RepairWorktreeResult,
  SetupResult,
  SyncResult,
  WorktreeResult,
  WorktreeStatusResult,
];
void (null as unknown as ResultTypes | null);
`,
  );
  run(
    process.execPath,
    [
      path.join(root, "node_modules", "typescript", "bin", "tsc"),
      "--strict",
      "--target",
      "ES2022",
      "--module",
      "NodeNext",
      "--moduleResolution",
      "NodeNext",
      "api-smoke.ts",
    ],
    consumer,
  );
  run(process.execPath, [path.join(consumer, "api-smoke.js")], consumer);

  const fixture = path.join(tmp, "fixture-repo");
  mkdirSync(fixture);
  run("git", ["init", "-q", "-b", "main"], fixture);
  run("git", ["config", "user.email", "factory@example.com"], fixture);
  run("git", ["config", "user.name", "Factory Test"], fixture);
  writeFileSync(path.join(fixture, "README.md"), "# fixture\n");
  run("git", ["add", "README.md"], fixture);
  run("git", ["commit", "-qm", "initial"], fixture);
  run(
    binPath,
    [
      "init",
      "--yes",
      "--verify-command",
      "npm run verify",
      "--no-install-git-hooks",
      "--no-templates",
      "--skip-package-scripts",
    ],
    fixture,
  );
  const doctor = run(binPath, ["doctor", "--json"], fixture);
  const doctorPayload = JSON.parse(doctor);
  if (!doctorPayload.ok) throw new Error(`doctor failed in packed fixture: ${doctor}`);
  if (doctorPayload.schemaVersion !== 1 || doctorPayload.type !== "sfactory.doctor-report") {
    throw new Error("doctor JSON does not expose the versioned machine contract");
  }
  const runtimeHook = path.join(fixture, ".factory/runtime/hooks/host-hook.js");
  if (!existsSync(runtimeHook)) {
    throw new Error("packed fixture did not receive hook runtime");
  }
  const hook = spawnSync(process.execPath, [runtimeHook, "devin", "guard"], {
    input: JSON.stringify({ tool_input: { command: "gh pr merge 1", workdir: fixture } }),
    encoding: "utf8",
    env: { ...process.env, DEVIN_PROJECT_DIR: fixture },
  });
  if (hook.status !== 2 || !hook.stdout.includes('"decision":"block"')) {
    throw new Error(`packed guard hook failed: status=${hook.status} stdout=${hook.stdout}`);
  }

  // Linked-mode fixture: a Node consumer project nested inside the consumer
  // directory, so node_modules/sfactory resolves through hoisted parent
  // resolution exactly like a real installed dependency.
  const linked = path.join(consumer, "linked-fixture");
  mkdirSync(linked);
  run("git", ["init", "-q", "-b", "main"], linked);
  run("git", ["config", "user.email", "factory@example.com"], linked);
  run("git", ["config", "user.name", "Factory Test"], linked);
  writeFileSync(
    path.join(linked, "package.json"),
    JSON.stringify(
      {
        name: "linked-fixture",
        private: true,
        type: "module",
        devDependencies: { [packageJson.name]: packageJson.version },
      },
      null,
      2,
    ),
  );
  writeFileSync(path.join(linked, "README.md"), "# linked fixture\n");
  run("git", ["add", "README.md", "package.json"], linked);
  run("git", ["commit", "-qm", "initial"], linked);
  run(
    binPath,
    [
      "init",
      "--yes",
      "--install-mode",
      "linked",
      "--verify-command",
      "npm run verify",
      "--no-install-git-hooks",
      "--no-templates",
      "--skip-package-scripts",
    ],
    linked,
  );
  const linkedShim = path.join(linked, ".factory", "hook.mjs");
  if (!existsSync(linkedShim)) throw new Error("linked fixture did not receive .factory/hook.mjs");
  for (const absent of [".factory/runtime", ".factory/context.md", ".factory/config.schema.json"]) {
    if (existsSync(path.join(linked, ...absent.split("/")))) {
      throw new Error(`linked fixture unexpectedly contains ${absent}`);
    }
  }
  const linkedHook = spawnSync(process.execPath, [linkedShim, "devin", "guard"], {
    input: JSON.stringify({ tool_input: { command: "gh pr merge 1", workdir: linked } }),
    encoding: "utf8",
    env: { ...process.env, DEVIN_PROJECT_DIR: linked },
  });
  if (linkedHook.status !== 2 || !linkedHook.stdout.includes('"decision":"block"')) {
    throw new Error(
      `linked guard shim failed: status=${linkedHook.status} stdout=${linkedHook.stdout} stderr=${linkedHook.stderr}`,
    );
  }
  const linkedAllow = spawnSync(process.execPath, [linkedShim, "devin", "guard"], {
    input: JSON.stringify({ tool_input: { command: "git status --short", workdir: linked } }),
    encoding: "utf8",
    env: { ...process.env, DEVIN_PROJECT_DIR: linked },
  });
  if (linkedAllow.status !== 0) {
    throw new Error(
      `linked guard shim rejected a benign command: status=${linkedAllow.status} stdout=${linkedAllow.stdout} stderr=${linkedAllow.stderr}`,
    );
  }
  const contextOutput = run(binPath, ["context"], linked);
  if (!contextOutput.includes("# Software Factory Project Context")) {
    throw new Error("sfactory context did not render the project contract");
  }
  const skillOutput = run(binPath, ["skill", "factory-run"], linked);
  if (!skillOutput.includes("name: factory-run")) {
    throw new Error("sfactory skill factory-run did not print the authoritative prompt");
  }
  const linkedDoctor = run(binPath, ["doctor", "--json"], linked);
  const linkedDoctorPayload = JSON.parse(linkedDoctor);
  if (!linkedDoctorPayload.ok) throw new Error(`doctor failed in linked fixture: ${linkedDoctor}`);
  const skillStub = readFileSync(
    path.join(linked, ".agents", "skills", "factory-run", "SKILL.md"),
    "utf8",
  );
  if (!skillStub.includes("thin linked-mode stub")) {
    throw new Error("linked fixture skill stub missing");
  }

  console.log(`pack smoke passed: ${tarball}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
