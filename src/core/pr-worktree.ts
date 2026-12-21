import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { gh } from "./github-cli.js";
import { tmpdir } from "node:os";
import path from "node:path";
import { type FactoryConfig } from "./config.js";
import { inferCliPrefix } from "./cli-invocation.js";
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
import { worktreeStatusSnapshot } from "./worktree-mutation.js";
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
  primaryRoot: string,
): void {
  const decision = evaluatePrCheckout(config, {
    ...(metadata.authorLogin ? { authorLogin: metadata.authorLogin } : {}),
  });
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

/**
 * Config-neutralizing environment for git operations that touch unreviewed PR
 * content. Beyond hook execution, checkout/fetch can trigger operator- or
 * system-level smudge filters (git-lfs and custom drivers), fsmonitor hooks,
 * recursive submodule fetch, and the ext:: transport — all of which execute
 * commands or mutate state while the checkout content is not yet verified.
 * Every vector is pinned to a neutral value through the highest-precedence
 * config channel (GIT_CONFIG_PARAMETERS / GIT_CONFIG_KEY/VALUE), which
 * ambient or repository-level config cannot override.
 */
function createEmptyHooksIsolation(primaryRoot: string): {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
} {
  const hooksDir = mkdtempSync(path.join(tmpdir(), "sfactory-empty-hooks-"));
  const entries: Record<string, string> = {
    "core.hooksPath": hooksDir,
    "submodule.recurse": "false",
    "core.fsmonitor": "false",
    "protocol.ext.allow": "never",
    // Neutralize the ubiquitous LFS driver even when it is not explicitly
    // configured: an attacker-influenced global config or a repo-level
    // .gitattributes reference must never cause a filter process to run or
    // network content to be smudged into an unverified checkout. Only the
    // smudge/clean commands are emptied — git treats an empty smudge or clean
    // command as "filter disabled" and passes content through, but an empty
    // long-running `process` command is spawned anyway and fails fatally,
    // which would break checkout for every repository that uses the driver.
    // Long-running process filters (such as a globally configured git-lfs)
    // remain active; they are operator-configured binaries rather than
    // PR-controlled content, and emptying them is not a safe neutralization.
    "filter.lfs.smudge": "",
    "filter.lfs.clean": "",
  };
  // Any additional active smudge/clean filter drivers (from system, global,
  // or local config) are overridden individually. Discovery runs from the
  // sanitized ambient environment so the listing reflects what a child git
  // would otherwise resolve. `process` filters are deliberately excluded for
  // the same reason as above.
  const discovered = runGit(
    primaryRoot,
    ["config", "--name-only", "--get-regexp", "^filter\\..*\\.(smudge|clean)$"],
    { allowFailure: true, env: sanitizeGitEnvironment(process.env) },
  );
  if (discovered.ok) {
    for (const line of discovered.stdout.split("\n")) {
      const key = line.trim();
      if (!key) continue;
      entries[key] = "";
    }
  }
  const env = gitConfigOverrideEnv(entries);
  // Canonical git-lfs opt-out: a globally configured LFS process filter cannot
  // be neutralized through config overrides (an empty process command is a
  // fatal checkout error), but git-lfs itself honors this variable and writes
  // pointer files instead of downloading or executing additional tooling.
  env.GIT_LFS_SKIP_SMUDGE = "1";
  return {
    env,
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
  assertPrCheckoutAllowed(config, metadata, target.number, primaryRoot);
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
    // A dirty PR worktree is unverifiable: residual mutations could have been
    // written by a previous untrusted execution and would be inherited by the
    // next one. Refuse reuse instead of trying to distinguish benign residue.
    const leftoverStatus = worktreeStatusSnapshot(worktreeDir);
    if (leftoverStatus !== "") {
      throw new FactoryError(
        "WORKTREE_INVALID",
        `existing PR #${target.number} worktree ${worktreeDir} contains tracked modifications or non-ignored untracked files; clean it with '${inferCliPrefix(primaryRoot)} worktree clean --pr ${target.number}' and recreate it rather than reusing unverifiable state`,
      );
    }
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
  const hooksIsolation = createEmptyHooksIsolation(primaryRoot);
  try {
    // Stage the PR checkout in a private temporary worktree. `gh pr checkout`
    // fetches and checks out whatever the server currently serves, so its
    // output cannot be trusted until HEAD and a fresh metadata fetch both
    // confirm the approved immutable revision. Only after that verification
    // is the final worktree created — directly at the verified commit object,
    // which is content-addressed and cannot change under a subsequent server
    // race. Unapproved or ambiguous content therefore never exists at the
    // operator-visible worktree path.
    const stagingParent = mkdtempSync(path.join(tmpdir(), "sfactory-pr-stage-"));
    const stagingDir = path.join(stagingParent, "checkout");
    let stagingAdded = false;
    let finalAdded = false;
    try {
      runGit(primaryRoot, ["worktree", "add", "--detach", stagingDir, selectedBaseRef.ref], {
        env: hooksIsolation.env,
      });
      stagingAdded = true;
      const checkout = gh(
        [
          "pr",
          "checkout",
          String(target.number),
          "--detach",
          ...githubRepoArgs(primaryRoot, config.provider.remote),
        ],
        stagingDir,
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
      assertPrHeadMatches(stagingDir, metadata.headRefOid, target.number, hooksIsolation.env);
      const stagedMetadata = fetchPrMetadata(primaryRoot, target.number, config.provider.remote);
      if (
        stagedMetadata.headRefOid.toLowerCase() !== metadata.headRefOid.toLowerCase() ||
        stagedMetadata.baseRefOid.toLowerCase() !== metadata.baseRefOid.toLowerCase()
      ) {
        throw new FactoryError(
          "PR_APPROVAL_REQUIRED",
          `PR #${target.number} metadata changed while checkout was being staged; the prior approval no longer applies and a human operator must re-review it`,
        );
      }
      // The staged revision is verified: the commit object is now local and
      // immutable, so the final worktree can be created without any further
      // trust in server-provided refs.
      runGit(primaryRoot, ["worktree", "add", "--detach", worktreeDir, metadata.headRefOid], {
        env: hooksIsolation.env,
      });
      finalAdded = true;
      assertSafeHooksPathForPr(primaryRoot, worktreeDir, worktreeDir);
      assertPrHeadMatches(worktreeDir, metadata.headRefOid, target.number, hooksIsolation.env);
    } catch (error) {
      if (finalAdded) {
        runGit(primaryRoot, ["worktree", "remove", "--force", worktreeDir], {
          allowFailure: true,
          env: hooksIsolation.env,
        });
      }
      throw error;
    } finally {
      if (stagingAdded) {
        runGit(primaryRoot, ["worktree", "remove", "--force", stagingDir], {
          allowFailure: true,
          env: hooksIsolation.env,
        });
      }
      rmSync(stagingParent, { recursive: true, force: true });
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
