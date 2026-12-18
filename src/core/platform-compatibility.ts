export interface WindowsFilesystemCompatibilityInput {
  platform?: NodeJS.Platform;
  checkoutPath: string;
  representativeWorktreePath?: string;
  gitLongPaths?: boolean | null;
}

export interface PlatformCompatibilityCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export const WINDOWS_LONG_PATH_WARNING_THRESHOLD = 180;
export const WINDOWS_LEGACY_MAX_PATH = 260;

function isWindowsUncPath(value: string): boolean {
  return /^(?:\\\\|\/\/)[^?/\\]/.test(value) || /^\\\\\?\\UNC\\/i.test(value);
}

export function evaluateWindowsFilesystemCompatibility(
  input: WindowsFilesystemCompatibilityInput,
): PlatformCompatibilityCheck[] {
  if ((input.platform ?? process.platform) !== "win32") return [];
  const checks: PlatformCompatibilityCheck[] = [];
  const checkoutPath = input.checkoutPath;
  if (isWindowsUncPath(checkoutPath)) {
    checks.push({
      name: "windows UNC path",
      ok: false,
      detail:
        "checkout is on a UNC path; cmd.exe-based setup commands and some external tools are unreliable with UNC current directories. Use a local checkout or a mapped drive instead.",
    });
  } else {
    checks.push({
      name: "windows UNC path",
      ok: true,
      detail: "checkout is not on a UNC path",
    });
  }

  const representative = input.representativeWorktreePath ?? checkoutPath;
  const longest = Math.max(checkoutPath.length, representative.length);
  const longPathsEnabled = input.gitLongPaths === true;
  const nearLegacyLimit = longest >= WINDOWS_LONG_PATH_WARNING_THRESHOLD;
  if (!nearLegacyLimit && longPathsEnabled) {
    checks.push({
      name: "windows long paths",
      ok: true,
      detail: `longest representative checkout/worktree path is ${longest} characters and git core.longpaths is enabled`,
    });
  } else {
    const reasons: string[] = [];
    if (nearLegacyLimit) {
      reasons.push(
        `longest representative checkout/worktree path is ${longest} characters, approaching the legacy ${WINDOWS_LEGACY_MAX_PATH}-character MAX_PATH boundary`,
      );
    }
    if (!longPathsEnabled) {
      reasons.push(
        input.gitLongPaths === false
          ? "git core.longpaths is disabled"
          : "git core.longpaths is unset or unknown",
      );
    }
    checks.push({
      name: "windows long paths",
      ok: false,
      detail: `${reasons.join("; ")}. Enable Windows long-path support and run git config --global core.longpaths true where appropriate, or use a shorter local checkout path.`,
    });
  }
  return checks;
}
