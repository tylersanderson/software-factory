export const FACTORY_ERROR_CODES = [
    "CONFIG_INVALID",
    "CONFIG_SCHEMA_VERSION_UNSUPPORTED",
    "CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED",
    "MANIFEST_CORRUPT",
    "JOURNAL_CORRUPT",
    "SYNC_CONFLICT",
    "WORKTREE_STALE_METADATA",
    "WORKTREE_BRANCH_EXISTS",
    "PR_TRUST_REFUSED",
    "CONTROL_PLANE_REFUSED",
    "EXTERNAL_TOOL_MISSING",
    "GIT_VERSION_UNSUPPORTED",
    "OPERATION_IN_PROGRESS",
    "RECOVERY_REQUIRED",
    "ISSUE_LIFECYCLE_REFUSED",
    "ISSUE_OWNERSHIP_REFUSED",
    "PR_APPROVAL_REQUIRED",
    "ISOLATION_UNAVAILABLE",
    "VERIFICATION_FAILED",
    "CLI_USAGE",
    "INVALID_INPUT",
    "GITHUB_API_ERROR",
    "GIT_OPERATION_FAILED",
    "COMMAND_FAILED",
    "WORKTREE_INVALID",
    "SETUP_FAILED",
    "PR_APPROVAL_INVALID",
    "AUDIT_CORRUPT",
];
export class FactoryError extends Error {
    code;
    constructor(code, message, options) {
        super(message, options);
        this.name = "FactoryError";
        this.code = code;
    }
}
/**
 * Extracts stable factory error codes across separately loaded runtime copies.
 * Structural matching is intentional here because vendored/primary runtimes can
 * load distinct module instances; it is not a general authorization or trust
 * signal and only recognizes codes from the fixed factory taxonomy.
 */
export function factoryErrorCode(error) {
    if (error instanceof FactoryError)
        return error.code;
    if (typeof error !== "object" || error === null)
        return undefined;
    const code = error.code;
    return typeof code === "string" && FACTORY_ERROR_CODES.includes(code)
        ? code
        : undefined;
}
