export type FactoryErrorCode =
  | "CONFIG_INVALID"
  | "MANIFEST_CORRUPT"
  | "JOURNAL_CORRUPT"
  | "SYNC_CONFLICT"
  | "WORKTREE_STALE_METADATA"
  | "WORKTREE_BRANCH_EXISTS"
  | "PR_TRUST_REFUSED"
  | "CONTROL_PLANE_REFUSED"
  | "EXTERNAL_TOOL_MISSING"
  | "GIT_VERSION_UNSUPPORTED"
  | "OPERATION_IN_PROGRESS"
  | "RECOVERY_REQUIRED";

export class FactoryError extends Error {
  readonly code: FactoryErrorCode;

  constructor(code: FactoryErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "FactoryError";
    this.code = code;
  }
}

export function factoryErrorCode(error: unknown): FactoryErrorCode | undefined {
  return error instanceof FactoryError ? error.code : undefined;
}
