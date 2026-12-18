import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { gh } from "./github-cli.js";
import { tmpdir } from "node:os";
import path from "node:path";
import { type FactoryConfig } from "./config.js";
import { findControlPlanePaths } from "./control-plane.js";
import { FactoryError } from "./errors.js";
import { assertSafeHooksPathForPr } from "./git-hooks.js";
import { getCurrentBranch, runGit, sanitizeGitEnvironment } from "./git.js";
import { githubRepoArgs, githubRepoTarget } from "./github.js";
import { assertIsolationConfigured } from "./isolation.js";
import { withFactoryLock } from "./lock.js";
import { sanitizeProcessOutput } from "./output-safety.js";
import { type PrExceptionKind, findMatchingPrApproval } from "./pr-approvals.js";
import { type PrMetadata, fetchPrMetadata, prMetadataPaths } from "./pr-metadata.js";
import { evaluatePrCheckout, evaluatePrSetup } from "./trust.js";
import { readWorktreeGitFile, worktreeGitFileMatches } from "./worktree-gitfile.js";
import {
  activeWorktreeResult,
  configWithoutCopyFiles,
  prepareWorktree,
} from "./worktree-prepare.js";
import { readWorktreeState, worktreeStatePath } from "./worktree-state.js";
import { assertReusableWorktree, baseRef, worktreeTarget } from "./worktree-target.js";
import { ActiveWorktreeResult, CreatePrWorktreeOptions, SetupResult } from "./worktree-types.js";

function prApprovalFailure(
  prNumber: number,
  exceptionKinds: PrExceptionKind[],
  problems: string[] = [],
): FactoryError {
  const detail = problems.length > 0 ? ` ${problems.join("; ")}.` : "";
  return new FactoryError(
    "PR_APPROVAL_REQUIRED",
    `PR #${prNumber} requires explicit operator approval for ${exceptionKinds.join(" and ")} changes.${detail} A human operator must review the PR metadata and create approval through the factory approval command before checkout or execution.`,
  );
}

function assertPrCheckoutAllowed(
  config: FactoryConfig,
  metadata: PrMetadata,
  prNumber: number,
  options: CreatePrWorktreeOptions,
  primaryRoot: string,
): void {
  const artifactMode = config.security.prExceptionMode === "artifact";
  if (
    artifactMode &&
    (options.allowUntrusted === true || options.allowControlPlaneChanges === true)
  ) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      "direct PR exception flags are disabled by secure configuration; a human operator must create a local approval artifact instead",
    );
  }

  const legacyMode = config.security.prExceptionMode === "legacy-flags";
  const decision = evaluatePrCheckout(
    config,
    {
      ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
    },
    {
      allowUntrusted: legacyMode && options.allowUntrusted === true,
    },
  );
  if (!decision.enabled && decision.reason === "prCheckout is never") {
    throw new FactoryError(
      "PR_TRUST_REFUSED",
      `PR #${prNumber} checkout refused: ${decision.reason}. Enable PR checkout intentionally in trusted project configuration if this repository supports PR worktrees.`,
    );
  }

  const requiredExceptions: PrExceptionKind[] = [];
  if (!decision.enabled) requiredExceptions.push("untrusted");
  const paths = prMetadataPaths(metadata);
  const controlPlanePaths = findControlPlanePaths(paths);
  if (metadata.filesIncomplete || controlPlanePaths.length > 0)
    requiredExceptions.push("control-plane");

  if (legacyMode) {
    if (
      requiredExceptions.includes("untrusted") &&
      options.allowUntrusted !== true &&
      !decision.enabled
    ) {
      throw new FactoryError(
        "PR_TRUST_REFUSED",
        `PR #${prNumber} checkout refused: ${decision.reason}. A human operator must intentionally trust this author or approve this exception.`,
      );
    }
    if (requiredExceptions.includes("control-plane") && options.allowControlPlaneChanges !== true) {
      const reason = metadata.filesIncomplete
        ? "the changed-file list is incomplete; control-plane changes cannot be ruled out"
        : `it modifies agent/control-plane files:\n${controlPlanePaths
            .map((file) => `- ${sanitizeProcessOutput(file, 500)}`)
            .join("\n")}`;
      throw new FactoryError(
        "CONTROL_PLANE_REFUSED",
        `PR #${prNumber} checkout refused because ${reason}. Explicit operator approval is required.`,
      );
    }
    return;
  }

  if (requiredExceptions.length === 0) return;
  const repository = githubRepoTarget(primaryRoot, config.provider.remote)?.spec;
  if (!repository) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${prNumber} requires operator approval, but the repository remote could not be resolved safely`,
    );
  }
  const match = findMatchingPrApproval(primaryRoot, {
    repository,
    prNumber,
    headRefOid: metadata.headRefOid,
    baseRefOid: metadata.baseRefOid,
    exceptionKinds: requiredExceptions,
  });
  if (!match.approved) {
    throw prApprovalFailure(prNumber, requiredExceptions, match.problems);
  }
}

function quoteGitConfigParameter(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function gitConfigOverrideEnv(entries: Record<string, string>): NodeJS.ProcessEnv {
  // Start from a sanitized base so ambient GIT_* variables (including a hostile
  // GIT_CONFIG_PARAMETERS) cannot redirect or inject config into worktree git operations.
  const env: NodeJS.ProcessEnv = sanitizeGitEnvironment(process.env);
  const keys = Object.keys(entries);
  env.GIT_CONFIG_COUNT = String(keys.length);
  keys.forEach((key, index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = entries[key];
  });
  env.GIT_CONFIG_PARAMETERS = keys
    .map((key) => `${quoteGitConfigParameter(key)}=${quoteGitConfigParameter(entries[key]!)}`)
    .join(" ");
  return env;
}

function createEmptyHooksIsolation(): { env: NodeJS.ProcessEnv; cleanup: () => void } {
  const hooksDir = mkdtempSync(path.join(tmpdir(), "software-factory-empty-hooks-"));
  return {
    env: gitConfigOverrideEnv({ "core.hooksPath": hooksDir }),
    cleanup: () => {
      rmSync(hooksDir, { recursive: true, force: true });
    },
  };
}

function assertPrGitFileStable(worktreeDir: string, expected: Buffer, prNumber: number): void {
  if (!worktreeGitFileMatches(worktreeDir, expected)) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR-controlled preparation altered the .git metadata file in ${worktreeDir} for PR #${prNumber}; the worktree is unsafe. Clean it and report the behavior rather than reusing it.`,
    );
  }
}

function assertPrHeadMatches(
  worktreeDir: string,
  expectedOid: string,
  prNumber: number,
  env?: NodeJS.ProcessEnv,
): void {
  const actualOid = runGit(worktreeDir, ["rev-parse", "HEAD"], { env }).stdout.trim();
  if (actualOid.toLowerCase() !== expectedOid.toLowerCase()) {
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `worktree HEAD ${actualOid} does not match PR #${prNumber} head ${expectedOid}; the worktree is stale or ambiguous. Clean and recreate it rather than reusing it.`,
    );
  }
}

export function createPrWorktreeInternal(
  cwd: string,
  prInput: string,
  options: CreatePrWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, prInput, "pr");
  if (options.noFetch) {
    target.config = {
      ...target.config,
      provider: { ...target.config.provider, fetch: false },
    };
  }
  const { primaryRoot, config, worktreeDir } = target;
  const metadata = fetchPrMetadata(primaryRoot, target.number, config.provider.remote);
  assertPrCheckoutAllowed(config, metadata, target.number, options, primaryRoot);
  const setupPolicy = evaluatePrSetup(config, {
    ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
  });
  const prExecution =
    config.security.prExecutionMode === "isolated" ? ("isolated" as const) : ("host" as const);
  if (setupPolicy.enabled && prExecution === "isolated") assertIsolationConfigured(config);
  assertSafeHooksPathForPr(primaryRoot, worktreeDir);

  if (existsSync(worktreeDir)) {
    assertReusableWorktree(worktreeDir, primaryRoot);
    assertSafeHooksPathForPr(primaryRoot, worktreeDir, worktreeDir);
    const gitFileBeforePreparation = readWorktreeGitFile(worktreeDir);
    assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number);
    const reuseWarnings: string[] = [];
    const preparation = readWorktreeState(primaryRoot, worktreeDir);
    if (preparation?.copyComplete && preparation.setupComplete) {
      const setup: SetupResult = {
        status: "skipped",
        reason: "PR worktree preparation already completed",
        commands: [],
      };
      return activeWorktreeResult(
        target,
        "reused",
        getCurrentBranch(worktreeDir),
        setup,
        reuseWarnings,
      );
    }

    const prPrepareConfig = setupPolicy.enabled ? config : configWithoutCopyFiles(config);
    reuseWarnings.push(
      "existing PR worktree preparation is incomplete or unrecorded; resuming preparation",
    );
    const setup = prepareWorktree(
      primaryRoot,
      worktreeDir,
      prPrepareConfig,
      setupPolicy,
      reuseWarnings,
      prExecution,
    );
    assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number);
    assertPrGitFileStable(worktreeDir, gitFileBeforePreparation, target.number);
    return activeWorktreeResult(
      target,
      "reused",
      getCurrentBranch(worktreeDir),
      setup,
      reuseWarnings,
    );
  }

  const selectedBaseRef = baseRef(primaryRoot, config);
  if (!selectedBaseRef.exists) {
    throw new FactoryError(
      "GIT_OPERATION_FAILED",
      `configured base branch '${config.baseBranch}' was not found locally or at '${config.provider.remote}/${config.baseBranch}'; fix baseBranch/provider.remote or fetch the repository before creating a PR worktree`,
    );
  }
  const prWarnings = selectedBaseRef.warnings;
  const hooksIsolation = createEmptyHooksIsolation();
  try {
    let added = false;
    try {
      runGit(primaryRoot, ["worktree", "add", "--detach", worktreeDir, selectedBaseRef.ref], {
        env: hooksIsolation.env,
      });
      added = true;
      assertSafeHooksPathForPr(primaryRoot, worktreeDir, worktreeDir);
      const checkout = gh(
        [
          "pr",
          "checkout",
          String(target.number),
          "--detach",
          ...githubRepoArgs(primaryRoot, config.provider.remote),
        ],
        worktreeDir,
        {
          allowFailure: true,
          env: hooksIsolation.env,
        },
      );
      if (!checkout.ok) {
        throw new FactoryError(
          "GITHUB_API_ERROR",
          `gh pr checkout ${target.number} failed: ${sanitizeProcessOutput(checkout.stderr.trim() || checkout.stdout.trim())}`,
        );
      }
      assertSafeHooksPathForPr(primaryRoot, worktreeDir, worktreeDir);
      assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number, hooksIsolation.env);
    } catch (error) {
      if (added) {
        runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], {
          allowFailure: true,
          env: hooksIsolation.env,
        });
      }
      throw error;
    }
  } finally {
    hooksIsolation.cleanup();
  }

  const gitFileBeforePreparation = readWorktreeGitFile(worktreeDir);
  const freshMetadata = fetchPrMetadata(primaryRoot, target.number, config.provider.remote);
  if (
    freshMetadata.headRefOid.toLowerCase() !== metadata.headRefOid.toLowerCase() ||
    freshMetadata.baseRefOid.toLowerCase() !== metadata.baseRefOid.toLowerCase()
  ) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    rmSync(worktreeStatePath(primaryRoot, worktreeDir), { force: true });
    throw new FactoryError(
      "PR_APPROVAL_REQUIRED",
      `PR #${target.number} metadata changed while checkout was being prepared; the prior approval no longer applies and a human operator must re-review it`,
    );
  }
  const prPrepareConfig = setupPolicy.enabled ? config : configWithoutCopyFiles(config);
  let setup: SetupResult;
  try {
    setup = prepareWorktree(
      primaryRoot,
      worktreeDir,
      prPrepareConfig,
      setupPolicy,
      prWarnings,
      prExecution,
    );
    assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number);
    assertPrGitFileStable(worktreeDir, gitFileBeforePreparation, target.number);
  } catch (error) {
    runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], { allowFailure: true });
    rmSync(worktreeStatePath(primaryRoot, worktreeDir), { force: true });
    throw error;
  }

  return activeWorktreeResult(target, "created", getCurrentBranch(worktreeDir), setup, prWarnings);
}

export function createPrWorktree(
  cwd: string,
  prInput: string,
  options: CreatePrWorktreeOptions = {},
): ActiveWorktreeResult {
  const target = worktreeTarget(cwd, prInput, "pr");
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    createPrWorktreeInternal(cwd, prInput, options),
  );
}
