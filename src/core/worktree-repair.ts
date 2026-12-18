import { existsSync, rmSync } from "node:fs";
import { FactoryError } from "./errors.js";
import path from "node:path";
import { getCurrentBranch, runGit } from "./git.js";
import { withFactoryLock } from "./lock.js";
import { assertIssueBranchOwnership } from "./issue-worktree.js";
import { createPrWorktreeInternal } from "./pr-worktree.js";
import { prepareWorktree } from "./worktree-prepare.js";
import { readWorktreeState, worktreeStatePath } from "./worktree-state.js";
import { findRegisteredWorktree, worktreeTarget } from "./worktree-target.js";
import { RepairWorktreeResult, WorktreeKind } from "./worktree-types.js";

function repairWorktreeInternal(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): RepairWorktreeResult {
  const target = worktreeTarget(cwd, input, kind);
  const result: RepairWorktreeResult = {
    status: "unchanged",
    kind,
    number: target.number,
    path: target.worktreeDir,
    actions: [],
    warnings: [],
  };
  const markRepaired = (): void => {
    result.status = "repaired";
  };
  let registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
  const exists = existsSync(target.worktreeDir);

  if (registered && !exists) {
    runGit(target.primaryRoot, ["worktree", "remove", "--force", target.worktreeDir]);
    rmSync(worktreeStatePath(target.primaryRoot, target.worktreeDir), { force: true });
    result.actions.push("removed stale git worktree registration");
    markRepaired();
    return result;
  }

  if (registered?.prunable && exists) {
    runGit(target.primaryRoot, ["worktree", "repair", target.worktreeDir], { allowFailure: true });
    registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
    if (!registered || registered.prunable) {
      throw new FactoryError(
        "WORKTREE_INVALID",
        `cannot repair stale git metadata for ${target.worktreeDir} automatically. The directory still exists and may contain user work; inspect it, then use worktree clean --force only if removing it is intentional.`,
      );
    }
    result.actions.push("repaired stale git worktree metadata");
    markRepaired();
  }

  if (!registered && exists) {
    const gitMarker = path.join(target.worktreeDir, ".git");
    if (!existsSync(gitMarker)) {
      throw new FactoryError(
        "WORKTREE_INVALID",
        `cannot repair ${target.worktreeDir}: directory exists but is not a git worktree; refusing to adopt or remove unmanaged content`,
      );
    }
    runGit(target.primaryRoot, ["worktree", "repair", target.worktreeDir], { allowFailure: true });
    registered = findRegisteredWorktree(target.primaryRoot, target.worktreeDir);
    if (!registered) {
      throw new FactoryError(
        "WORKTREE_INVALID",
        `cannot repair ${target.worktreeDir}: git did not recognize it as a worktree for this repository; inspect it manually or remove it before recreating`,
      );
    }
    result.actions.push("repaired git worktree registration");
    markRepaired();
  }

  if (!exists && !registered) {
    if (existsSync(worktreeStatePath(target.primaryRoot, target.worktreeDir))) {
      rmSync(worktreeStatePath(target.primaryRoot, target.worktreeDir), { force: true });
      result.actions.push("removed orphaned factory preparation state");
      markRepaired();
    }
    return result;
  }

  const preparation = readWorktreeState(target.primaryRoot, target.worktreeDir);
  const currentBranch = getCurrentBranch(target.worktreeDir);
  if (kind === "issue" && currentBranch) {
    assertIssueBranchOwnership(target, currentBranch, preparation, "repair this worktree");
  }
  if (!preparation || !preparation.copyComplete || !preparation.setupComplete) {
    result.warnings.push(
      "factory preparation is incomplete; rerunning copy/setup recovery explicitly",
    );
    if (kind === "issue") {
      const warnings: string[] = [];
      result.setup = prepareWorktree(
        target.primaryRoot,
        target.worktreeDir,
        target.config,
        { enabled: true },
        warnings,
      );
      result.warnings.push(...warnings);
    } else {
      const active = createPrWorktreeInternal(cwd, input, {});
      if (active.setup) result.setup = active.setup;
      result.warnings.push(...active.warnings);
    }
    result.actions.push("completed interrupted copy/setup preparation");
    markRepaired();
  }
  return result;
}

export function repairWorktree(
  cwd: string,
  input: string,
  kind: WorktreeKind,
): RepairWorktreeResult {
  const target = worktreeTarget(cwd, input, kind);
  return withFactoryLock(target.primaryRoot, "mutation", () =>
    repairWorktreeInternal(cwd, input, kind),
  );
}
