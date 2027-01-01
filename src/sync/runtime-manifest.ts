/**
 * Explicit list of dist files copied into consumer `.factory/runtime/`.
 *
 * The copied runtime is committed into consuming repositories and visible in
 * code review, so it must contain exactly the import closure of the hook
 * entrypoints — nothing more. `test/unit/runtime-copy-contract.test.ts`
 * recomputes the closure from src/ and fails if this list drifts.
 */
export const RUNTIME_DIST_FILES: readonly string[] = [
  "agents/hook-codecs.js",
  "core/audit.js",
  "core/cli-invocation.js",
  "core/config.js",
  "core/errors.js",
  "core/fs-safety.js",
  "core/git.js",
  "core/github.js",
  "core/guard.js",
  "core/host-paths.js",
  "core/json-util.js",
  "core/lock.js",
  "core/options.js",
  "core/output-safety.js",
  "core/package-meta.js",
  "core/platform-path.js",
  "core/portable-path.js",
  "core/process-liveness.js",
  "core/project-context.js",
  "core/session-context.js",
  "core/skills.js",
  "core/windows-executable.js",
  "core/worktree-paths.js",
  "hooks/entrypoint.js",
  "hooks/host-hook.js",
  "hooks/session-start.js",
  "hooks/stream-output.js",
];

const RUNTIME_DIST_FILE_SET = new Set(RUNTIME_DIST_FILES);

export function isRuntimeDistFile(relativePath: string): boolean {
  return RUNTIME_DIST_FILE_SET.has(relativePath);
}
