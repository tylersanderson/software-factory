import path from "node:path";
import { getCurrentBranch, isLinkedWorktree } from "./git.js";
import { DEFAULT_CONFIG, type FactoryConfig } from "./config.js";
import { normalizeMsysPath } from "./platform-path.js";

export interface GuardDecision {
  allowed: boolean;
  reason?: string;
}

export interface GuardOptions {
  workdir?: string;
  allowPrimaryCheckout?: boolean;
  config?: FactoryConfig;
  resolveBranch?: (dir: string) => string;
  resolveIsLinkedWorktree?: (dir: string) => boolean;
  resolveIsFactoryPrWorktree?: (dir: string) => boolean;
}

const NO_VERIFY_REASON = "Bypassing git hooks with --no-verify is blocked by project policy.";
const FACTORY_ISSUE_BRANCH_RE = /^[a-z0-9][a-z0-9-]*\/issue-(\d+)(?:[/-]|$)/i;
const CHECKOUT_CREATE_FLAGS = new Set(["-b", "-B", "--orphan"]);
const SWITCH_CREATE_FLAGS = new Set(["-c", "-C", "--create", "--force-create", "--orphan"]);
const CHECKOUT_VALUE_FLAGS = new Set(["--conflict", "--pathspec-from-file"]);
const SWITCH_VALUE_FLAGS = new Set(["--conflict"]);
const GIT_FLAGS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);
const PUSH_FLAGS_WITH_VALUE = new Set([
  "--repo",
  "--receive-pack",
  "--exec",
  "-o",
  "--push-option",
]);

// git commit flags whose values are separate tokens or attached to the flag.
// Scanning must skip those values so a message like "- normalize config" is
// not mistaken for a cluster of short flags.
const COMMIT_SHORT_VALUE_FLAGS = new Set(["m", "F", "C", "c", "t"]);
const COMMIT_LONG_VALUE_FLAGS = new Set([
  "--message",
  "--file",
  "--author",
  "--date",
  "--reuse-message",
  "--reedit-message",
  "--fixup",
  "--squash",
  "--cleanup",
  "--template",
  "--untracked-files",
  "--trailer",
]);

export type ShellDialect = "posix" | "windows";

export function tokenizeShellSegments(
  command: string,
  dialect: ShellDialect = "posix",
): string[][] {
  const segments: string[][] = [];
  let tokens: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;

  const pushToken = (): void => {
    if (inToken) {
      tokens.push(current);
      current = "";
      inToken = false;
    }
  };
  const pushSegment = (): void => {
    pushToken();
    if (tokens.length > 0) {
      segments.push(tokens);
      tokens = [];
    }
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = command[i + 1];
    if (quote) {
      if (quote === "'" && ch === "'") {
        quote = null;
      } else if (quote === '"' && ch === '"') {
        quote = null;
      } else if (
        quote === '"' &&
        dialect === "posix" &&
        ch === "\\" &&
        next !== undefined &&
        (next === "$" || next === "`" || next === '"' || next === "\\" || next === "\n")
      ) {
        if (next !== "\n") current += next;
        i++;
      } else {
        current += ch;
      }
      continue;
    }
    if (dialect === "posix" && ch === "\\" && next !== undefined) {
      if (next !== "\n") current += next;
      inToken = true;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (ch === "\n" || ch === ";") {
      pushSegment();
      continue;
    }
    if (ch === "&") {
      pushSegment();
      if (next === "&") i++;
      continue;
    }
    if (ch === "|") {
      pushSegment();
      if (next === "|") i++;
      continue;
    }
    if (/\s/.test(ch)) {
      pushToken();
      continue;
    }
    current += ch;
    inToken = true;
  }
  pushSegment();
  return segments;
}

function splitEnvAssignments(tokens: string[]): { env: Record<string, string>; tokens: string[] } {
  const env: Record<string, string> = {};
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
    const token = tokens[idx]!;
    const eqIdx = token.indexOf("=");
    env[token.slice(0, eqIdx)] = token.slice(eqIdx + 1);
    idx++;
  }
  return { env, tokens: tokens.slice(idx) };
}

function unwrapEnvCommand(tokens: string[]): { env: Record<string, string>; tokens: string[] } {
  if (tokens[0] !== "env") return { env: {}, tokens };
  const env: Record<string, string> = {};
  let idx = 1;
  while (idx < tokens.length) {
    const token = tokens[idx]!;
    if (token === "--") {
      idx++;
      break;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      const eqIdx = token.indexOf("=");
      env[token.slice(0, eqIdx)] = token.slice(eqIdx + 1);
      idx++;
      continue;
    }
    if (
      token === "-i" ||
      token === "--ignore-environment" ||
      token === "-0" ||
      token === "--null"
    ) {
      idx++;
      continue;
    }
    if (token === "-u" || token === "--unset") {
      idx += 2;
      continue;
    }
    if (token.startsWith("--unset=") || (token.startsWith("-u") && token.length > 2)) {
      idx++;
      continue;
    }
    break;
  }
  return { env, tokens: tokens.slice(idx) };
}

function extractTargetBranch(subcommand: string, args: string[]): string | null {
  const createFlags = subcommand === "switch" ? SWITCH_CREATE_FLAGS : CHECKOUT_CREATE_FLAGS;
  const valueFlags = subcommand === "switch" ? SWITCH_VALUE_FLAGS : CHECKOUT_VALUE_FLAGS;
  let firstPositional: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (createFlags.has(arg) && i + 1 < args.length) return args[i + 1]!;
    const attachedCreateFlags = subcommand === "switch" ? ["-c", "-C"] : ["-b", "-B"];
    for (const flag of attachedCreateFlags) {
      if (arg.startsWith(flag) && arg.length > flag.length) return arg.slice(flag.length);
    }
    if (arg.startsWith("--orphan=")) return arg.slice("--orphan=".length);
    if (subcommand === "switch") {
      if (arg.startsWith("--create=")) return arg.slice("--create=".length);
      if (arg.startsWith("--force-create=")) return arg.slice("--force-create=".length);
    }
    if (valueFlags.has(arg) && i + 1 < args.length) {
      i++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    if (firstPositional === null) firstPositional = arg;
  }
  return firstPositional;
}

function hasShortFlag(token: string, letter: string): boolean {
  return (
    token.startsWith("-") &&
    !token.startsWith("--") &&
    token.length > 1 &&
    token.slice(1).includes(letter)
  );
}

function targetsProtectedRef(refspec: string, baseBranch: string): boolean {
  const cleaned = refspec.replace(/^\+/, "");
  const dest = cleaned.includes(":") ? cleaned.split(":").pop()! : cleaned;
  return dest === baseBranch || dest === `refs/heads/${baseBranch}`;
}

function hasAmbiguousBulkPushSemantics(refspec: string): boolean {
  const cleaned = refspec.replace(/^\+/, "");
  if (cleaned === ":") return true;
  const dest = cleaned.includes(":") ? cleaned.split(":").pop()! : cleaned;
  return dest.length === 0 || dest.includes("*");
}

function parseGitCommand(tokens: string[]): {
  subcommand: string | null;
  args: string[];
  cdDirs: string[];
} {
  let idx = 1;
  const cdDirs: string[] = [];
  while (idx < tokens.length) {
    const token = tokens[idx]!;
    if (token === "-C" && idx + 1 < tokens.length) {
      cdDirs.push(tokens[idx + 1]!);
      idx += 2;
      continue;
    }
    if (GIT_FLAGS_WITH_VALUE.has(token) && idx + 1 < tokens.length) {
      idx += 2;
      continue;
    }
    if (token.startsWith("-")) {
      idx++;
      continue;
    }
    return { subcommand: token, args: tokens.slice(idx + 1), cdDirs };
  }
  return { subcommand: null, args: [], cdDirs };
}

function parseGhCommand(tokens: string[]): { subcommand: string | null; action: string | null } {
  let idx = 1;
  const positional: string[] = [];
  while (idx < tokens.length && positional.length < 2) {
    const token = tokens[idx]!;
    if (token === "-R" || token === "--repo") {
      idx += 2;
      continue;
    }
    if (token.startsWith("--repo=")) {
      idx++;
      continue;
    }
    if (token.startsWith("-")) {
      idx++;
      continue;
    }
    positional.push(token);
    idx++;
  }
  return { subcommand: positional[0] ?? null, action: positional[1] ?? null };
}

function commitUsesNoVerify(args: string[]): boolean {
  let skipNextValue = false;
  for (const arg of args) {
    if (skipNextValue) {
      skipNextValue = false;
      continue;
    }
    if (arg === "--") return false;
    if (!arg.startsWith("-")) continue;
    if (arg.startsWith("--")) {
      if (arg === "--no-verify") return true;
      const equalsIndex = arg.indexOf("=");
      const name = equalsIndex === -1 ? arg : arg.slice(0, equalsIndex);
      if (equalsIndex === -1 && COMMIT_LONG_VALUE_FLAGS.has(name)) skipNextValue = true;
      continue;
    }
    // Short-flag cluster: parse-options semantics — a value-taking flag
    // consumes the rest of the token (or the next token when empty).
    for (let charIndex = 1; charIndex < arg.length; charIndex++) {
      const ch = arg[charIndex]!;
      if (ch === "n") return true;
      if (COMMIT_SHORT_VALUE_FLAGS.has(ch)) {
        if (charIndex === arg.length - 1) skipNextValue = true;
        break;
      }
    }
  }
  return false;
}

function commandName(token: string): string {
  const basename = token.split(/[\\/]/).pop() ?? token;
  return basename.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, "");
}

function isCommand(token: string | undefined, expected: "git" | "gh"): boolean {
  return token !== undefined && commandName(token) === expected;
}

function escapeHatchEnabled(options: GuardOptions): boolean {
  return (
    options.allowPrimaryCheckout === true || process.env.FACTORY_ALLOW_PRIMARY_CHECKOUT === "1"
  );
}

const SHELL_INTERPRETERS = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "pwsh",
  "powershell",
  "cmd",
]);
const PR_DYNAMIC_EXEC_COMMANDS = new Set([
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bun",
  "node",
  "deno",
  "python",
  "python3",
  "pip",
  "pip3",
  "uv",
  "poetry",
  "cargo",
  "go",
  "make",
  "just",
  "task",
  "gradle",
  "gradlew",
  "mvn",
  "mvnw",
  "bazel",
  "meson",
  "ninja",
  "tox",
  "nox",
  "pdm",
  "hatch",
  "rake",
  "bundle",
  "composer",
  "vitest",
  "jest",
  "pytest",
]);
const SENSITIVE_PATH_RE =
  /(?:^|[/\\~$])(?:\.ssh|\.aws|\.gnupg)(?:[/\\]|$)|(?:^|[/\\])id_(?:rsa|ed25519)(?:[./\\]|$)|(?:^|[/\\])credentials(?:[./\\]|$)/i;
const EXFIL_READ_COMMANDS = new Set([
  "cat",
  "cp",
  "copy",
  "xcopy",
  "tar",
  "zip",
  "base64",
  "curl",
  "wget",
  "scp",
  "rsync",
  "nc",
  "ncat",
]);

function shellCommandPayload(tokens: string[]): string | undefined {
  const name = commandName(tokens[0] ?? "");
  if (!SHELL_INTERPRETERS.has(name)) return undefined;
  if (name === "cmd") {
    const index = tokens.findIndex(
      (token) => token.toLowerCase() === "/c" || token.toLowerCase() === "/k",
    );
    return index >= 0 ? tokens.slice(index + 1).join(" ") : undefined;
  }
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!.toLowerCase();
    if ((token === "-c" || token === "--command" || token === "-command") && tokens[i + 1]) {
      return tokens[i + 1]!;
    }
    if (token.startsWith("-c") && token.length > 2 && name !== "pwsh" && name !== "powershell") {
      return tokens[i]!.slice(2);
    }
  }
  return undefined;
}

function graphqlMutationIsDangerous(tokens: string[]): boolean {
  const text = tokens.join("\n");
  if (!/mutation\b/i.test(text)) return false;
  return /mergePullRequest|updateBranchProtectionRule|createBranchProtectionRule|deleteBranchProtectionRule|updateRepository|createRepository|addRepositoryCollaborator|removeRepositoryCollaborator|addLabelsToLabelable|removeLabelsFromLabelable|createLabel|updateLabel|deleteLabel/i.test(
    text,
  );
}

function ghApiRequest(tokens: string[]): { endpoint?: string; method: string } {
  let endpoint: string | undefined;
  let method = "GET";
  for (let i = 2; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (!endpoint && !token.startsWith("-") && !token.includes("=")) {
      endpoint = token;
      continue;
    }
    if (token === "--method" || token === "-X") {
      method = (tokens[i + 1] ?? method).toUpperCase();
      i++;
      continue;
    }
    if (token.startsWith("--method=")) method = token.slice("--method=".length).toUpperCase();
    if (token.startsWith("-X") && token.length > 2) method = token.slice(2).toUpperCase();
    if (!endpoint && /^\/|^(?:repos|projects|user|orgs)\//.test(token)) endpoint = token;
  }
  return { ...(endpoint ? { endpoint } : {}), method };
}

function dangerousGhApiMutation(tokens: string[]): boolean {
  const { endpoint, method } = ghApiRequest(tokens);
  if (!endpoint || method === "GET") return false;
  const normalized = endpoint.replace(/^https?:\/\/[^/]+\/(?:api\/v3\/)?/i, "").replace(/^\/+/, "");
  if (/^repos\/[^/]+\/[^/]+\/pulls\/\d+\/merge(?:[/?#].*)?$/i.test(normalized)) return true;
  if (
    /^repos\/[^/]+\/[^/]+\/(?:branches\/[^/]+\/protection|rulesets)(?:[/?#].*)?$/i.test(normalized)
  )
    return true;
  if (/^repos\/[^/]+\/[^/]+\/(?:collaborators|labels)(?:[/?#].*)?$/i.test(normalized)) return true;
  if (/^repos\/[^/]+\/[^/]+\/?(?:[?#].*)?$/i.test(normalized) && method !== "GET") return true;
  return false;
}

function isLifecycleLabelMutation(tokens: string[]): boolean {
  const decodedTokens = tokens.map((token) => {
    try {
      return decodeURIComponent(token);
    } catch {
      return token;
    }
  });
  const text = `${tokens.join(" ")} ${decodedTokens.join(" ")}`;
  if (
    !/(?:spec:draft|factory:ready|factory:in-progress|factory:in-review|factory:needs-human)/.test(
      text,
    )
  )
    return false;
  if (
    /^gh$/.test(commandName(tokens[0] ?? "")) &&
    tokens.some((token) => token === "label" || /^--(?:add|remove)-label(?:=|$)/.test(token))
  )
    return true;
  const { endpoint, method } = ghApiRequest(tokens);
  const decodedEndpoint = (() => {
    try {
      return decodeURIComponent(endpoint ?? "");
    } catch {
      return endpoint;
    }
  })();
  return Boolean(
    decodedEndpoint && method !== "GET" && /\/issues\/\d+\/labels/.test(decodedEndpoint),
  );
}

function catastrophicRm(
  tokens: string[],
  cwd: string,
  resolvePath: (base: string, target: string) => string,
): boolean {
  if (commandName(tokens[0] ?? "") !== "rm") return false;
  const recursive = tokens
    .slice(1)
    .some(
      (token) =>
        (token.startsWith("-") && !token.startsWith("--") && /[rR]/.test(token)) ||
        token === "--recursive",
    );
  if (!recursive) return false;
  const targets = tokens.slice(1).filter((token, index) => {
    if (token === "--") return false;
    if (!token.startsWith("-")) {
      const previous = tokens[index];
      return previous !== "--mode";
    }
    return false;
  });
  const root = path.parse(path.resolve(cwd)).root;
  const home = process.env.HOME ? path.resolve(process.env.HOME) : undefined;
  return targets.some((target) => {
    if (
      target === "." ||
      target === ".." ||
      target === "~" ||
      target === "$HOME" ||
      target === "${HOME}"
    )
      return true;
    const resolved = resolvePath(cwd, target);
    return (
      resolved === root ||
      resolved === path.resolve(cwd) ||
      (home !== undefined && resolved === home)
    );
  });
}

function sensitivePathAccess(tokens: string[]): boolean {
  const name = commandName(tokens[0] ?? "");
  if (!EXFIL_READ_COMMANDS.has(name)) return false;
  return tokens.slice(1).some((token) => SENSITIVE_PATH_RE.test(token));
}

function evaluateTokenizedSegments(
  segments: string[][],
  options: GuardOptions,
  dialect: ShellDialect,
  depth = 0,
  initialCwd?: string,
): GuardDecision {
  const config = options.config ?? DEFAULT_CONFIG;
  const baseBranch = config.baseBranch;
  const resolveBranch = options.resolveBranch ?? getCurrentBranch;
  const resolveLinked = options.resolveIsLinkedWorktree ?? isLinkedWorktree;
  const resolvePath =
    dialect === "windows"
      ? (base: string, target: string) => path.win32.resolve(base, normalizeMsysPath(target))
      : (base: string, target: string) => path.resolve(base, target);

  let segmentCwd = initialCwd
    ? initialCwd
    : dialect === "windows"
      ? path.win32.resolve(normalizeMsysPath(options.workdir ?? process.cwd()))
      : path.resolve(options.workdir ?? process.cwd());
  for (const rawTokens of segments) {
    const initialTokens = splitEnvAssignments(rawTokens).tokens;
    const unwrapped = unwrapEnvCommand(initialTokens);
    const tokens = unwrapped.tokens;
    if (tokens.length === 0) continue;

    if (tokens[0] === "cd") {
      const cdArgs = tokens.slice(1);
      if (dialect === "windows" && cdArgs[0]?.toLowerCase() === "/d") cdArgs.shift();
      const target = cdArgs.find((token) => !token.startsWith("-"));
      if (target) {
        segmentCwd = resolvePath(segmentCwd, target);
      }
      continue;
    }

    const strictPolicy = config.security.strictCommandPolicy;
    if (strictPolicy) {
      const nestedPayload = shellCommandPayload(tokens);
      if (nestedPayload && depth < 5) {
        const nested = evaluateTokenizedSegments(
          tokenizeShellSegments(nestedPayload, dialect),
          options,
          dialect,
          depth + 1,
          segmentCwd,
        );
        if (!nested.allowed) return nested;
        continue;
      }
      if (catastrophicRm(tokens, segmentCwd, resolvePath)) {
        return {
          allowed: false,
          reason:
            "Recursive removal of the repository, home directory, filesystem root, or ambiguous current/parent directory is blocked by project policy.",
        };
      }
      if (sensitivePathAccess(tokens)) {
        return {
          allowed: false,
          reason:
            "Commands that read, copy, archive, or transmit well-known credential files are blocked by project policy.",
        };
      }
      if (
        options.resolveIsFactoryPrWorktree?.(segmentCwd) === true &&
        PR_DYNAMIC_EXEC_COMMANDS.has(commandName(tokens[0] ?? ""))
      ) {
        return {
          allowed: false,
          reason:
            "Dynamic dependency, build, or test execution in a factory PR worktree must use the factory isolated verification command rather than direct host execution.",
        };
      }
    }

    const allowPrimaryCheckout = escapeHatchEnabled(options);

    if (isCommand(tokens[0], "gh")) {
      const { subcommand, action } = parseGhCommand(tokens);
      if (strictPolicy) {
        if (
          subcommand === "api" &&
          tokens.some((token) => token === "graphql") &&
          graphqlMutationIsDangerous(tokens)
        ) {
          return {
            allowed: false,
            reason:
              "GraphQL mutations that merge pull requests, alter repository control plane, or alter lifecycle labels are blocked by project policy.",
          };
        }
        if (subcommand === "api" && dangerousGhApiMutation(tokens)) {
          return {
            allowed: false,
            reason:
              "GitHub API mutations to merge, repository control-plane, or lifecycle-label endpoints are blocked by project policy.",
          };
        }
        if (
          isLifecycleLabelMutation(tokens) ||
          tokens.some((token) => /^--(?:add|remove)-label(?:=|$)/.test(token))
        ) {
          return {
            allowed: false,
            reason:
              "Factory lifecycle labels must be changed through the factory lifecycle commands so state and provenance remain coherent.",
          };
        }
      }
      if (
        subcommand === "api" &&
        tokens.some((token) =>
          /^(?:https?:\/\/[^/]+)?\/?repos\/[^/]+\/[^/]+\/pulls\/\d+\/merge(?:[/?#].*)?$/.test(
            token,
          ),
        )
      ) {
        return {
          allowed: false,
          reason: "Merging PRs is human-only, including through the GitHub API.",
        };
      }
      if (subcommand === "pr" && action === "merge") {
        return {
          allowed: false,
          reason: "Merging PRs is human-only. Open or update the PR and let the user merge it.",
        };
      }

      if (subcommand === "pr" && action === "checkout") {
        if (!allowPrimaryCheckout && !resolveLinked(segmentCwd)) {
          const prArg = tokens.slice(3).find((token) => /^\d+$/.test(token)) ?? "<pr>";
          return {
            allowed: false,
            reason: `Running 'gh pr checkout' in the primary checkout is blocked so parallel sessions do not collide. Run the configured factory PR-worktree creation command for PR #${prArg} instead.`,
          };
        }
      }
      continue;
    }

    if (!isCommand(tokens[0], "git")) continue;
    const { subcommand, args, cdDirs } = parseGitCommand(tokens);
    if (!subcommand) continue;
    let targetDir = segmentCwd;
    if (cdDirs.length > 0) {
      let resolved = segmentCwd;
      for (const cdDir of cdDirs) {
        // git treats `-C ""` as a no-op rather than an error.
        if (cdDir === "") continue;
        resolved = resolvePath(resolved, cdDir);
      }
      targetDir = resolved;
    }

    if (subcommand === "update-ref") {
      if (args.includes("--stdin")) {
        return {
          allowed: false,
          reason: "Bulk ref updates through stdin are blocked by project policy.",
        };
      }
      let ref: string | undefined;
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === "-m" && i + 1 < args.length) {
          i++;
          continue;
        }
        if (arg.startsWith("-")) continue;
        ref = arg;
        break;
      }
      const rewritesBaseHead =
        (ref === "HEAD" || ref === "@") && resolveBranch(targetDir) === baseBranch;
      if (ref === baseBranch || ref === `refs/heads/${baseBranch}` || rewritesBaseHead) {
        return {
          allowed: false,
          reason: `Rewriting the base branch ref '${baseBranch}' is blocked by project policy.`,
        };
      }
    }

    if (
      subcommand === "branch" &&
      args.some((arg) => arg === "--force" || hasShortFlag(arg, "f"))
    ) {
      const branchTarget = args.find((arg) => !arg.startsWith("-"));
      if (branchTarget === baseBranch || branchTarget === `refs/heads/${baseBranch}`) {
        return {
          allowed: false,
          reason: `Force-updating the base branch '${baseBranch}' is blocked by project policy.`,
        };
      }
    }

    if (subcommand === "checkout" || subcommand === "switch") {
      const targetBranch = extractTargetBranch(subcommand, args);
      const issueMatch = targetBranch?.match(FACTORY_ISSUE_BRANCH_RE);
      if (issueMatch && !allowPrimaryCheckout && !resolveLinked(targetDir)) {
        return {
          allowed: false,
          reason: `Creating or checking out issue branch '${targetBranch}' in the primary checkout is blocked so parallel sessions do not collide. Run the configured factory issue-worktree creation command instead.`,
        };
      }
    }

    if (subcommand === "commit") {
      if (commitUsesNoVerify(args)) {
        return { allowed: false, reason: NO_VERIFY_REASON };
      }
      const branch = resolveBranch(targetDir);
      if (branch === baseBranch) {
        return {
          allowed: false,
          reason: `Direct commits to '${baseBranch}' are blocked. Create a feature branch first.`,
        };
      }
      const issueMatch = branch.match(FACTORY_ISSUE_BRANCH_RE);
      if (issueMatch && !allowPrimaryCheckout && !resolveLinked(targetDir)) {
        return {
          allowed: false,
          reason: `Committing to issue branch '${branch}' in the primary checkout is blocked so parallel sessions do not collide. Work in a linked worktree created by the configured factory issue-worktree command instead.`,
        };
      }
    }

    if (subcommand === "push") {
      if (args.includes("--no-verify")) return { allowed: false, reason: NO_VERIFY_REASON };
      if (
        args.some(
          (arg) =>
            arg === "--all" ||
            arg === "--branches" ||
            arg === "--follow-tags" ||
            arg === "--mirror" ||
            arg.startsWith("--mirror="),
        )
      ) {
        return {
          allowed: false,
          reason: `Bulk push modes are blocked because they can affect '${baseBranch}'. Push one explicitly named feature branch instead.`,
        };
      }
      const positionals: string[] = [];
      let hasRepositoryFlag = false;
      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (
          arg === "--force" ||
          arg === "--force-with-lease" ||
          arg.startsWith("--force-with-lease=") ||
          hasShortFlag(arg, "f")
        ) {
          return { allowed: false, reason: "Force-pushing is blocked by project policy." };
        }
        if (arg === "--repo" && i + 1 < args.length) {
          hasRepositoryFlag = true;
          i++;
          continue;
        }
        if (arg.startsWith("--repo=")) {
          hasRepositoryFlag = true;
          continue;
        }
        if (PUSH_FLAGS_WITH_VALUE.has(arg) && i + 1 < args.length) {
          i++;
          continue;
        }
        if (arg.startsWith("-")) continue;
        positionals.push(arg);
      }
      const refspecs = hasRepositoryFlag ? positionals : positionals.slice(1);
      if (refspecs.some((ref) => ref.startsWith("+"))) {
        return {
          allowed: false,
          reason: "Force-pushing via '+' refspec is blocked by project policy.",
        };
      }
      if (refspecs.some((ref) => targetsProtectedRef(ref, baseBranch))) {
        return {
          allowed: false,
          reason: `Direct pushes to '${baseBranch}' are blocked. Push a feature branch and open a PR instead.`,
        };
      }
      if (refspecs.some((ref) => hasAmbiguousBulkPushSemantics(ref))) {
        return {
          allowed: false,
          reason: `Wildcard or ambiguous push refspecs are blocked because they can affect '${baseBranch}'. Push one explicitly named feature branch instead.`,
        };
      }
      if (refspecs.length === 0) {
        return {
          allowed: false,
          reason: `Implicit push refspecs are blocked because push configuration can affect '${baseBranch}'. Push one explicitly named feature branch instead.`,
        };
      }
      if (refspecs.some((ref) => ref === "HEAD") && resolveBranch(targetDir) === baseBranch) {
        return {
          allowed: false,
          reason: `Direct pushes from '${baseBranch}' are blocked. Push a feature branch and open a PR instead.`,
        };
      }
    }
  }
  return { allowed: true };
}

function sameTokenization(left: string[][], right: string[][]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function evaluateExecCommand(command: string, options: GuardOptions = {}): GuardDecision {
  if (!command || typeof command !== "string") return { allowed: true };
  const posixSegments = tokenizeShellSegments(command, "posix");
  const posixResult = evaluateTokenizedSegments(posixSegments, options, "posix");
  const windowsSegments = tokenizeShellSegments(command, "windows");
  if (!posixResult.allowed || sameTokenization(posixSegments, windowsSegments)) return posixResult;
  return evaluateTokenizedSegments(windowsSegments, options, "windows");
}
