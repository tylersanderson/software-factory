import path from "node:path";
import { getCurrentBranch, isLinkedWorktree } from "./git.js";
import { DEFAULT_CONFIG, FACTORY_LIFECYCLE_LABELS } from "./config.js";
import { normalizeMsysPath } from "./platform-path.js";
const NO_VERIFY_REASON = "Bypassing git hooks with --no-verify is blocked by project policy.";
// Derived from FACTORY_LIFECYCLE_LABELS so label additions cannot drift here;
// labels contain only `:` and `-`, which need no regex escaping.
const LIFECYCLE_LABEL_RE = new RegExp(`(?:${FACTORY_LIFECYCLE_LABELS.join("|")})`);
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
export function tokenizeShellSegments(command, dialect = "posix") {
    const segments = [];
    let tokens = [];
    let current = "";
    let inToken = false;
    let quote = null;
    const pushToken = () => {
        if (inToken) {
            tokens.push(current);
            current = "";
            inToken = false;
        }
    };
    const pushSegment = () => {
        pushToken();
        if (tokens.length > 0) {
            segments.push(tokens);
            tokens = [];
        }
    };
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        const next = command[i + 1];
        if (quote) {
            if (quote === "'" && ch === "'") {
                quote = null;
            }
            else if (quote === '"' && ch === '"') {
                quote = null;
            }
            else if (quote === '"' &&
                dialect === "posix" &&
                ch === "\\" &&
                next !== undefined &&
                (next === "$" || next === "`" || next === '"' || next === "\\" || next === "\n")) {
                if (next !== "\n")
                    current += next;
                i++;
            }
            else {
                current += ch;
            }
            continue;
        }
        if (dialect === "posix" && ch === "\\" && next !== undefined) {
            if (next !== "\n")
                current += next;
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
            if (next === "&")
                i++;
            continue;
        }
        if (ch === "|") {
            pushSegment();
            if (next === "|")
                i++;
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
function splitEnvAssignments(tokens) {
    const env = {};
    let idx = 0;
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) {
        const token = tokens[idx];
        const eqIdx = token.indexOf("=");
        env[token.slice(0, eqIdx)] = token.slice(eqIdx + 1);
        idx++;
    }
    return { env, tokens: tokens.slice(idx) };
}
function unwrapEnvCommand(tokens) {
    if (tokens[0] !== "env")
        return { env: {}, tokens };
    const env = {};
    let idx = 1;
    while (idx < tokens.length) {
        const token = tokens[idx];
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
        if (token === "-i" ||
            token === "--ignore-environment" ||
            token === "-0" ||
            token === "--null") {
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
function extractTargetBranch(subcommand, args) {
    const createFlags = subcommand === "switch" ? SWITCH_CREATE_FLAGS : CHECKOUT_CREATE_FLAGS;
    const valueFlags = subcommand === "switch" ? SWITCH_VALUE_FLAGS : CHECKOUT_VALUE_FLAGS;
    let firstPositional = null;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--")
            break;
        if (createFlags.has(arg) && i + 1 < args.length)
            return args[i + 1];
        const attachedCreateFlags = subcommand === "switch" ? ["-c", "-C"] : ["-b", "-B"];
        for (const flag of attachedCreateFlags) {
            if (arg.startsWith(flag) && arg.length > flag.length)
                return arg.slice(flag.length);
        }
        if (arg.startsWith("--orphan="))
            return arg.slice("--orphan=".length);
        if (subcommand === "switch") {
            if (arg.startsWith("--create="))
                return arg.slice("--create=".length);
            if (arg.startsWith("--force-create="))
                return arg.slice("--force-create=".length);
        }
        if (valueFlags.has(arg) && i + 1 < args.length) {
            i++;
            continue;
        }
        if (arg.startsWith("-"))
            continue;
        if (firstPositional === null)
            firstPositional = arg;
    }
    return firstPositional;
}
function hasShortFlag(token, letter) {
    return (token.startsWith("-") &&
        !token.startsWith("--") &&
        token.length > 1 &&
        token.slice(1).includes(letter));
}
function targetsProtectedRef(refspec, baseBranch) {
    const cleaned = refspec.replace(/^\+/, "");
    const dest = cleaned.includes(":") ? cleaned.split(":").pop() : cleaned;
    return dest === baseBranch || dest === `refs/heads/${baseBranch}`;
}
function hasAmbiguousBulkPushSemantics(refspec) {
    const cleaned = refspec.replace(/^\+/, "");
    if (cleaned === ":")
        return true;
    const dest = cleaned.includes(":") ? cleaned.split(":").pop() : cleaned;
    return dest.length === 0 || dest.includes("*");
}
function pushesCurrentBranch(refspec) {
    const cleaned = refspec.replace(/^\+/, "");
    return new Set(["HEAD", "@", "HEAD:HEAD", "@:@", "HEAD:@", "@:HEAD"]).has(cleaned);
}
function parseGitCommand(tokens) {
    let idx = 1;
    const cdDirs = [];
    let redirectDir;
    const configEntries = [];
    while (idx < tokens.length) {
        const token = tokens[idx];
        if (token === "-C" && idx + 1 < tokens.length) {
            cdDirs.push(tokens[idx + 1]);
            idx += 2;
            continue;
        }
        if (token.startsWith("-C") && token.length > 2 && !token.startsWith("--")) {
            cdDirs.push(token.slice(2));
            idx++;
            continue;
        }
        if ((token === "--work-tree" || token === "--git-dir") && idx + 1 < tokens.length) {
            // These global options redirect the repository or worktree that the
            // subcommand operates on. Unlike cumulative `-C`, each occurrence is an
            // independent path resolved against the final `-C` directory, and the
            // last one wins — chaining them into the `-C` accumulation would
            // misresolve relative combinations and misclassify branch-sensitive
            // operations.
            redirectDir = tokens[idx + 1];
            idx += 2;
            continue;
        }
        if (token.startsWith("--work-tree=") || token.startsWith("--git-dir=")) {
            redirectDir = token.slice(token.indexOf("=") + 1);
            idx++;
            continue;
        }
        if ((token === "-c" || token === "--config-env") && idx + 1 < tokens.length) {
            configEntries.push(tokens[idx + 1]);
            idx += 2;
            continue;
        }
        if (token.startsWith("--config-env=")) {
            configEntries.push(token.slice("--config-env=".length));
            idx++;
            continue;
        }
        if (token.startsWith("-c") && token.length > 2 && !token.startsWith("--")) {
            configEntries.push(token.slice(2));
            idx++;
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
        return {
            subcommand: token,
            args: tokens.slice(idx + 1),
            cdDirs,
            ...(redirectDir !== undefined ? { redirectDir } : {}),
            configEntries,
        };
    }
    return {
        subcommand: null,
        args: [],
        cdDirs,
        ...(redirectDir !== undefined ? { redirectDir } : {}),
        configEntries,
    };
}
function configEntryTargetsHooksPath(entry) {
    const key = (entry.split("=")[0] ?? "").trim().toLowerCase();
    return key === "core.hookspath";
}
function envTargetsHooksPath(env) {
    for (const [key, value] of Object.entries(env)) {
        const upper = key.toUpperCase();
        if (/^GIT_CONFIG_KEY_\d+$/.test(upper) && value.trim().toLowerCase() === "core.hookspath") {
            return true;
        }
        if (upper === "GIT_CONFIG_PARAMETERS" && /core\.hookspath/i.test(value))
            return true;
    }
    return false;
}
function parseGhCommand(tokens) {
    let idx = 1;
    const positional = [];
    while (idx < tokens.length && positional.length < 2) {
        const token = tokens[idx];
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
function commitUsesNoVerify(args) {
    let skipNextValue = false;
    for (const arg of args) {
        if (skipNextValue) {
            skipNextValue = false;
            continue;
        }
        if (arg === "--")
            return false;
        if (!arg.startsWith("-"))
            continue;
        if (arg.startsWith("--")) {
            if (arg === "--no-verify")
                return true;
            const equalsIndex = arg.indexOf("=");
            const name = equalsIndex === -1 ? arg : arg.slice(0, equalsIndex);
            if (equalsIndex === -1 && COMMIT_LONG_VALUE_FLAGS.has(name))
                skipNextValue = true;
            continue;
        }
        // Short-flag cluster: parse-options semantics — a value-taking flag
        // consumes the rest of the token (or the next token when empty).
        for (let charIndex = 1; charIndex < arg.length; charIndex++) {
            const ch = arg[charIndex];
            if (ch === "n")
                return true;
            if (COMMIT_SHORT_VALUE_FLAGS.has(ch)) {
                if (charIndex === arg.length - 1)
                    skipNextValue = true;
                break;
            }
        }
    }
    return false;
}
function commandName(token) {
    const basename = token.split(/[\\/]/).pop() ?? token;
    return basename.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/i, "");
}
function isCommand(token, expected) {
    return token !== undefined && commandName(token) === expected;
}
function escapeHatchEnabled(options) {
    return (options.allowPrimaryCheckout === true || process.env.FACTORY_ALLOW_PRIMARY_CHECKOUT === "1");
}
function destructiveLocalEnabled() {
    return process.env.FACTORY_ALLOW_DESTRUCTIVE_LOCAL === "1";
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
const SENSITIVE_PATH_RE = /(?:^|[/\\~$])(?:\.ssh|\.aws|\.gnupg)(?:[/\\]|$)|(?:^|[/\\])id_(?:rsa|ed25519)(?:[./\\]|$)|(?:^|[/\\])credentials(?:[./\\]|$)/i;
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
function shellCommandPayload(tokens) {
    const name = commandName(tokens[0] ?? "");
    if (!SHELL_INTERPRETERS.has(name))
        return undefined;
    if (name === "cmd") {
        const index = tokens.findIndex((token) => token.toLowerCase() === "/c" || token.toLowerCase() === "/k");
        return index >= 0 ? tokens.slice(index + 1).join(" ") : undefined;
    }
    for (let i = 1; i < tokens.length; i++) {
        const token = tokens[i].toLowerCase();
        if ((token === "-c" || token === "--command" || token === "-command") && tokens[i + 1]) {
            return tokens[i + 1];
        }
        if (token.startsWith("-c") && token.length > 2 && name !== "pwsh" && name !== "powershell") {
            return tokens[i].slice(2);
        }
    }
    return undefined;
}
function graphqlMutationIsDangerous(tokens) {
    const text = tokens.join("\n");
    if (!/mutation\b/i.test(text))
        return false;
    return /mergePullRequest|updateBranchProtectionRule|createBranchProtectionRule|deleteBranchProtectionRule|updateRepository|createRepository|addRepositoryCollaborator|removeRepositoryCollaborator|addLabelsToLabelable|removeLabelsFromLabelable|createLabel|updateLabel|deleteLabel/i.test(text);
}
const GH_API_VALUE_FLAGS = new Set([
    "-f",
    "--field",
    "-F",
    "--raw-field",
    "--input",
    "-H",
    "--header",
    "-q",
    "--jq",
    "-t",
    "--template",
    "--hostname",
    "--cache",
    "--preview",
]);
const GH_API_IMPLICIT_POST_FLAGS = new Set(["-f", "--field", "-F", "--raw-field", "--input"]);
function ghApiRequest(tokens) {
    let endpoint;
    let method = "GET";
    let explicitMethod = false;
    let implicitPost = false;
    for (let i = 2; i < tokens.length; i++) {
        const token = tokens[i];
        if (token === "--method" || token === "-X") {
            method = (tokens[i + 1] ?? method).toUpperCase();
            explicitMethod = true;
            i++;
            continue;
        }
        if (token.startsWith("--method=")) {
            method = token.slice("--method=".length).toUpperCase();
            explicitMethod = true;
            continue;
        }
        if (token.startsWith("-X") && token.length > 2) {
            method = token.slice(2).toUpperCase();
            explicitMethod = true;
            continue;
        }
        if (GH_API_VALUE_FLAGS.has(token)) {
            if (GH_API_IMPLICIT_POST_FLAGS.has(token))
                implicitPost = true;
            i++;
            continue;
        }
        if (token.startsWith("--field=") ||
            token.startsWith("--raw-field=") ||
            token.startsWith("--input=")) {
            implicitPost = true;
            continue;
        }
        if ((token.startsWith("-f") || token.startsWith("-F")) && token.length > 2) {
            implicitPost = true;
            continue;
        }
        if (!endpoint && !token.startsWith("-") && !token.includes("=")) {
            endpoint = token;
            continue;
        }
        if (!endpoint && /^\/|^(?:repos|projects|user|orgs)\//.test(token))
            endpoint = token;
    }
    if (!explicitMethod && implicitPost)
        method = "POST";
    return { ...(endpoint ? { endpoint } : {}), method };
}
function dangerousGhApiMutation(tokens) {
    const { endpoint, method } = ghApiRequest(tokens);
    if (!endpoint || method === "GET")
        return false;
    const normalized = endpoint.replace(/^https?:\/\/[^/]+\/(?:api\/v3\/)?/i, "").replace(/^\/+/, "");
    if (/^repos\/[^/]+\/[^/]+\/pulls\/\d+\/merge(?:[/?#].*)?$/i.test(normalized))
        return true;
    if (/^repos\/[^/]+\/[^/]+\/(?:branches\/[^/]+\/protection|rulesets)(?:[/?#].*)?$/i.test(normalized))
        return true;
    if (/^repos\/[^/]+\/[^/]+\/(?:collaborators|labels)(?:[/?#].*)?$/i.test(normalized))
        return true;
    if (/^repos\/[^/]+\/[^/]+\/git\/refs(?:[/?#].*)?$/i.test(normalized))
        return true;
    if (/^repos\/[^/]+\/[^/]+\/?(?:[?#].*)?$/i.test(normalized) && method !== "GET")
        return true;
    return false;
}
function isLifecycleLabelMutation(tokens) {
    const decodedTokens = tokens.map((token) => {
        try {
            return decodeURIComponent(token);
        }
        catch {
            return token;
        }
    });
    const text = `${tokens.join(" ")} ${decodedTokens.join(" ")}`;
    if (!LIFECYCLE_LABEL_RE.test(text))
        return false;
    if (/^gh$/.test(commandName(tokens[0] ?? "")) &&
        tokens.some((token) => token === "label" || /^--(?:add|remove)-label(?:=|$)/.test(token)))
        return true;
    const { endpoint, method } = ghApiRequest(tokens);
    const decodedEndpoint = (() => {
        try {
            return decodeURIComponent(endpoint ?? "");
        }
        catch {
            return endpoint;
        }
    })();
    return Boolean(decodedEndpoint && method !== "GET" && /\/issues\/\d+\/labels/.test(decodedEndpoint));
}
function catastrophicRm(tokens, cwd, resolvePath) {
    if (commandName(tokens[0] ?? "") !== "rm")
        return false;
    const recursive = tokens
        .slice(1)
        .some((token) => (token.startsWith("-") && !token.startsWith("--") && /[rR]/.test(token)) ||
        token === "--recursive");
    if (!recursive)
        return false;
    const targets = tokens.slice(1).filter((token, index) => {
        if (token === "--")
            return false;
        if (!token.startsWith("-")) {
            const previous = tokens[index];
            return previous !== "--mode";
        }
        return false;
    });
    const root = path.parse(path.resolve(cwd)).root;
    const home = process.env.HOME ? path.resolve(process.env.HOME) : undefined;
    return targets.some((rawTarget) => {
        // Strip trailing separators so that `~/`, `$HOME/`, `./`, and `//` are
        // compared in the same canonical form as their exact catastrophic shapes.
        let target = rawTarget;
        while (target.length > 1 &&
            (target.endsWith("/") || target.endsWith("\\")) &&
            target !== root) {
            target = target.slice(0, -1);
        }
        // A trailing wildcard does not make removal of a catastrophic parent any
        // safer: `rm -rf ~/*` still destroys the home directory contents and
        // `rm -rf ./*` destroys the current checkout contents. Reduce the glob to
        // its parent shape before the canonical comparisons below.
        if (target === "*")
            return true;
        if (target.endsWith("/*") || target.endsWith("\\*")) {
            const separator = target.endsWith("/*") ? "/" : "\\";
            target = target.slice(0, -2);
            if (target === "")
                target = separator;
            if (/^[A-Za-z]:$/.test(target))
                target += separator;
        }
        if (target === "." ||
            target === ".." ||
            target === "~" ||
            target === "$HOME" ||
            target === "${HOME}")
            return true;
        // Expand leading home-directory forms the way a shell would before
        // resolution. Without this, dot-suffix variants such as `rm -rf ~/.` or
        // `rm -rf $HOME/.` evade both the exact-shape comparison above and the
        // resolved-home comparison below, because resolve() does not perform
        // shell expansion. Deliberately limited to the bare-user `~` form;
        // `~user` expansion is platform-dependent and out of scope.
        if (home !== undefined) {
            if (target === "~" || target.startsWith("~/")) {
                target = home + target.slice(1);
            }
            else if (target === "$HOME" || target.startsWith("$HOME/")) {
                target = home + target.slice("$HOME".length);
            }
            else if (target === "${HOME}" || target.startsWith("${HOME}/")) {
                target = home + target.slice("${HOME}".length);
            }
        }
        const resolved = resolvePath(cwd, target);
        return (resolved === root ||
            resolved === path.resolve(cwd) ||
            (home !== undefined && resolved === home));
    });
}
function sensitivePathAccess(tokens) {
    const name = commandName(tokens[0] ?? "");
    if (!EXFIL_READ_COMMANDS.has(name))
        return false;
    return tokens.slice(1).some((token) => SENSITIVE_PATH_RE.test(token));
}
function shellScriptExecution(tokens) {
    const name = commandName(tokens[0] ?? "");
    if (!SHELL_INTERPRETERS.has(name))
        return false;
    if (shellCommandPayload(tokens) !== undefined)
        return false;
    // A shell interpreter without an analyzable -c payload executes unverifiable
    // content no matter how it is invoked: a positional script file, a script
    // piped or redirected through stdin (`cat x | sh`, `sh < x`), or an
    // interactive session. None of these can be inspected statically, so any
    // non-payload invocation is treated as script execution inside PR worktrees.
    return true;
}
const WINDOWS_SCRIPT_EXTENSION_RE = /\.(?:bat|cmd|ps1|exe)$/i;
function directWorktreeExecutableInvocation(tokens, cwd, resolvePath, dialect, isFactoryPrWorktreeDir) {
    const invoked = tokens[0] ?? "";
    if (!invoked)
        return false;
    if (/^\.{1,2}[\\/]/.test(invoked))
        return true;
    if (!invoked.includes("/") && !invoked.includes("\\")) {
        // Bare invocations normally resolve through PATH rather than the checkout,
        // but cmd/CreateProcess on Windows search the current directory first.
        // An explicit script/executable extension is a strong signal of intent to
        // run checkout content (bare tool names like `npm` never include it), so
        // treat extension-bearing bare names as direct invocations.
        return WINDOWS_SCRIPT_EXTENSION_RE.test(invoked);
    }
    const resolved = resolvePath(cwd, invoked);
    // Prefer worktree-root semantics over cwd containment: the executing agent
    // may cd into a subdirectory of the PR worktree, and an absolute or
    // parent-relative path can still land inside the worktree even when it is
    // outside the current directory. Asking the resolver about the invoked
    // file's directory classifies containment against the actual worktree root.
    if (isFactoryPrWorktreeDir) {
        const invokedDir = resolved.replace(/[\\/][^\\/]*$/, "");
        if (invokedDir && isFactoryPrWorktreeDir(invokedDir))
            return true;
    }
    const resolvedCwd = resolvePath(cwd, ".");
    const normalize = (value) => (dialect === "windows" ? value.toLowerCase() : value);
    const separator = dialect === "windows" ? "\\" : "/";
    const comparable = normalize(resolved);
    const comparableCwd = normalize(resolvedCwd);
    return comparable === comparableCwd || comparable.startsWith(comparableCwd + separator);
}
function isSfactoryLauncherInvocation(tokens) {
    const launcher = commandName(tokens[0] ?? "");
    const packageRunners = new Set(["npx", "npm", "pnpm", "yarn", "bunx", "bun"]);
    return (launcher === "sfactory" ||
        (packageRunners.has(launcher) &&
            tokens.slice(1).some((token) => /^(?:sfactory|factory)(?:@|$)/.test(token))) ||
        (launcher === "node" &&
            tokens.slice(1).some((token) => /(?:^|[\\/])(?:cli|sfactory)(?:\.[cm]?js)?$/.test(token))));
}
function sfactoryIssueMarkReadyInvocation(tokens) {
    if (!isSfactoryLauncherInvocation(tokens))
        return false;
    // Adjacent bare `issue`/`mark-ready` tokens are unambiguous once a factory
    // launcher is established, regardless of how many launcher flags precede them.
    return tokens.some((token, index) => token === "issue" && tokens[index + 1] === "mark-ready");
}
function sfactoryPrExecCommand(tokens) {
    if (!isSfactoryLauncherInvocation(tokens))
        return { isPrExec: false };
    // Once a factory launcher is established, adjacent bare `pr`/`exec` tokens
    // are unambiguous regardless of how many launcher flags precede them; a
    // fixed positional window would let extra flags evade detection.
    const prIndex = tokens.findIndex((token, index) => token === "pr" && tokens[index + 1] === "exec");
    if (prIndex < 0)
        return { isPrExec: false };
    for (let i = prIndex + 2; i < tokens.length; i++) {
        const token = tokens[i];
        if (token === "--command") {
            return { isPrExec: true, ...(tokens[i + 1] ? { payload: tokens[i + 1] } : {}) };
        }
        if (token.startsWith("--command=")) {
            const payload = token.slice("--command=".length);
            return { isPrExec: true, ...(payload ? { payload } : {}) };
        }
    }
    return { isPrExec: true };
}
function evaluateTokenizedSegments(segments, options, dialect, depth = 0, initialCwd) {
    const config = options.config ?? DEFAULT_CONFIG;
    const baseBranch = config.baseBranch;
    const resolveBranch = options.resolveBranch ?? getCurrentBranch;
    const resolveLinked = options.resolveIsLinkedWorktree ?? isLinkedWorktree;
    const resolvePath = dialect === "windows"
        ? (base, target) => path.win32.resolve(base, normalizeMsysPath(target))
        : (base, target) => path.resolve(base, target);
    let segmentCwd = initialCwd
        ? initialCwd
        : dialect === "windows"
            ? path.win32.resolve(normalizeMsysPath(options.workdir ?? process.cwd()))
            : path.resolve(options.workdir ?? process.cwd());
    for (const rawTokens of segments) {
        const split = splitEnvAssignments(rawTokens);
        const unwrapped = unwrapEnvCommand(split.tokens);
        const tokens = unwrapped.tokens;
        const leadingEnv = { ...split.env, ...unwrapped.env };
        if (tokens.length === 0)
            continue;
        if (tokens[0] === "cd") {
            const cdArgs = tokens.slice(1);
            if (dialect === "windows" && cdArgs[0]?.toLowerCase() === "/d")
                cdArgs.shift();
            const target = cdArgs.find((token) => !token.startsWith("-"));
            if (target) {
                segmentCwd = resolvePath(segmentCwd, target);
            }
            continue;
        }
        const strictPolicy = config.security.strictCommandPolicy;
        if (strictPolicy) {
            const nestedPayload = shellCommandPayload(tokens);
            if (nestedPayload) {
                if (depth >= 5) {
                    return {
                        allowed: false,
                        reason: "Nested shell command payloads deeper than the analysis limit cannot be verified and are blocked by project policy.",
                    };
                }
                const nested = evaluateTokenizedSegments(tokenizeShellSegments(nestedPayload, dialect), options, dialect, depth + 1, segmentCwd);
                if (!nested.allowed)
                    return nested;
                continue;
            }
            if (catastrophicRm(tokens, segmentCwd, resolvePath)) {
                return {
                    allowed: false,
                    reason: "Recursive removal of the repository, home directory, filesystem root, or ambiguous current/parent directory is blocked by project policy.",
                };
            }
            if (sensitivePathAccess(tokens)) {
                return {
                    allowed: false,
                    reason: "Commands that read, copy, archive, or transmit well-known credential files are blocked by project policy.",
                };
            }
            if (sfactoryIssueMarkReadyInvocation(tokens)) {
                return {
                    allowed: false,
                    reason: "Running 'sfactory issue mark-ready' applies human readiness approval and is blocked by project policy; a human operator must run it outside a guarded agent session.",
                };
            }
            const prExec = sfactoryPrExecCommand(tokens);
            if (prExec.isPrExec) {
                if (config.security.prExecutionMode === "host") {
                    return {
                        allowed: false,
                        reason: "Running 'sfactory pr exec' when security.prExecutionMode is 'host' executes arbitrary shell commands outside the guard and is blocked by project policy.",
                    };
                }
                if (prExec.payload) {
                    if (depth >= 5) {
                        return {
                            allowed: false,
                            reason: "Nested 'sfactory pr exec' payloads deeper than the analysis limit cannot be verified and are blocked by project policy.",
                        };
                    }
                    const nested = evaluateTokenizedSegments(tokenizeShellSegments(prExec.payload, dialect), { ...options, resolveIsFactoryPrWorktree: () => false }, dialect, depth + 1, segmentCwd);
                    if (!nested.allowed)
                        return nested;
                }
            }
            if (options.resolveIsFactoryPrWorktree?.(segmentCwd) === true &&
                (PR_DYNAMIC_EXEC_COMMANDS.has(commandName(tokens[0] ?? "")) ||
                    shellScriptExecution(tokens) ||
                    directWorktreeExecutableInvocation(tokens, segmentCwd, resolvePath, dialect, options.resolveIsFactoryPrWorktree))) {
                return {
                    allowed: false,
                    reason: "Dynamic dependency, build, test, or repository-script execution in a factory PR worktree must use the factory isolated verification command rather than direct host execution.",
                };
            }
        }
        const allowPrimaryCheckout = escapeHatchEnabled(options);
        if (isCommand(tokens[0], "gh")) {
            const { subcommand, action } = parseGhCommand(tokens);
            if (strictPolicy) {
                if (subcommand === "api" &&
                    tokens.some((token) => token === "graphql") &&
                    graphqlMutationIsDangerous(tokens)) {
                    return {
                        allowed: false,
                        reason: "GraphQL mutations that merge pull requests, alter repository control plane, or alter lifecycle labels are blocked by project policy.",
                    };
                }
                if (subcommand === "api" && dangerousGhApiMutation(tokens)) {
                    return {
                        allowed: false,
                        reason: "GitHub API mutations to merge, repository control-plane, or lifecycle-label endpoints are blocked by project policy.",
                    };
                }
                if (isLifecycleLabelMutation(tokens) ||
                    tokens.some((token) => /^--(?:add|remove)-label(?:=|$)/.test(token))) {
                    return {
                        allowed: false,
                        reason: "Factory lifecycle labels must be changed through the factory lifecycle commands so state and provenance remain coherent.",
                    };
                }
            }
            if (subcommand === "api" &&
                tokens.some((token) => /^(?:https?:\/\/[^/]+)?\/?(?:api\/v3\/)?repos\/[^/]+\/[^/]+\/pulls\/\d+\/merge(?:[/?#].*)?$/.test(token))) {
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
            if (subcommand === "repo" && (action === "delete" || action === "archive")) {
                return {
                    allowed: false,
                    reason: `Repository-level destructive operations ('gh repo ${action}') are blocked by project policy.`,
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
        if (!isCommand(tokens[0], "git"))
            continue;
        const { subcommand, args, cdDirs, redirectDir, configEntries } = parseGitCommand(tokens);
        if (configEntries.some(configEntryTargetsHooksPath) || envTargetsHooksPath(leadingEnv)) {
            return {
                allowed: false,
                reason: "Redirecting git hooks through injected core.hooksPath configuration is blocked by project policy, consistent with the --no-verify policy.",
            };
        }
        if (!subcommand)
            continue;
        let targetDir = segmentCwd;
        if (cdDirs.length > 0) {
            let resolved = segmentCwd;
            for (const cdDir of cdDirs) {
                // git treats `-C ""` as a no-op rather than an error.
                if (cdDir === "")
                    continue;
                resolved = resolvePath(resolved, cdDir);
            }
            targetDir = resolved;
        }
        if (redirectDir) {
            // `--work-tree`/`--git-dir` are resolved relative to the final `-C`
            // directory (or the shell cwd), independently rather than cumulatively.
            targetDir = resolvePath(targetDir, redirectDir);
        }
        if (subcommand === "update-ref") {
            if (args.includes("--stdin")) {
                return {
                    allowed: false,
                    reason: "Bulk ref updates through stdin are blocked by project policy.",
                };
            }
            let ref;
            for (let i = 0; i < args.length; i++) {
                const arg = args[i];
                if (arg === "-m" && i + 1 < args.length) {
                    i++;
                    continue;
                }
                if (arg.startsWith("-"))
                    continue;
                ref = arg;
                break;
            }
            const rewritesBaseHead = (ref === "HEAD" || ref === "@") && resolveBranch(targetDir) === baseBranch;
            if (ref === baseBranch || ref === `refs/heads/${baseBranch}` || rewritesBaseHead) {
                return {
                    allowed: false,
                    reason: `Rewriting the base branch ref '${baseBranch}' is blocked by project policy.`,
                };
            }
        }
        if (subcommand === "config") {
            // A persistent core.hooksPath write redirects hooks for every future git
            // operation in the repository, which is strictly worse than the
            // per-command `git -c` injection blocked above. Reads, unsets, and
            // writes to unrelated keys stay allowed. Option values (--file, --blob,
            // --type, --default) are excluded before positional analysis.
            const configValueFlags = new Set(["-f", "--file", "--blob", "--type", "--default"]);
            const configPositionals = [];
            for (let i = 0; i < args.length; i++) {
                const arg = args[i];
                if (configValueFlags.has(arg)) {
                    i++;
                    continue;
                }
                if (!arg.startsWith("-"))
                    configPositionals.push(arg);
            }
            const configSubcommand = configPositionals[0]?.toLowerCase();
            const usesSetSubcommand = configSubcommand === "set";
            const configKey = (usesSetSubcommand ? configPositionals[1] : configPositionals[0])?.toLowerCase();
            const requiredPositionals = usesSetSubcommand ? 3 : 2;
            if (configKey === "core.hookspath" && configPositionals.length >= requiredPositionals) {
                return {
                    allowed: false,
                    reason: "Persistently redirecting git hooks through core.hooksPath configuration is blocked by project policy, consistent with the --no-verify policy.",
                };
            }
        }
        if (subcommand === "branch") {
            const isDelete = args.some((arg) => arg === "--delete" || hasShortFlag(arg, "d") || hasShortFlag(arg, "D"));
            const isMove = args.some((arg) => arg === "--move" || hasShortFlag(arg, "m") || hasShortFlag(arg, "M"));
            const isCopy = args.some((arg) => arg === "--copy" || hasShortFlag(arg, "c") || hasShortFlag(arg, "C"));
            const isForce = args.some((arg) => arg === "--force" || hasShortFlag(arg, "f"));
            if (isDelete || isMove || isCopy || isForce) {
                // Positional arguments play different roles per mutation mode, and
                // scanning all of them would over-block benign operations such as
                // `git branch -f feature main` (reset feature to main's commit) or
                // `git branch -c main backup` (copy main). The base branch is only
                // endangered when it is the mutation subject: a deletion target, a
                // rename source or destination, a copy destination, or a force-update
                // target. Single-argument rename/move forms rename the current branch,
                // so a worktree sitting on the base branch needs the rename blocked
                // even though the base name never appears in the arguments.
                const positional = args.filter((arg) => !arg.startsWith("-"));
                const matchesBase = (name) => name === baseBranch || name === `refs/heads/${baseBranch}`;
                let endangersBase;
                if (isDelete) {
                    endangersBase = positional.some((name) => matchesBase(name));
                }
                else if (isMove) {
                    const dest = positional.length >= 2 ? positional[1] : positional[0];
                    const source = positional.length >= 2 ? positional[0] : undefined;
                    endangersBase =
                        matchesBase(dest) ||
                            matchesBase(source) ||
                            (positional.length === 1 &&
                                !matchesBase(dest) &&
                                resolveBranch(targetDir) === baseBranch);
                }
                else if (isCopy) {
                    const dest = positional.length >= 2 ? positional[1] : positional[0];
                    endangersBase = matchesBase(dest);
                }
                else {
                    endangersBase = matchesBase(positional[0]);
                }
                if (endangersBase) {
                    return {
                        allowed: false,
                        reason: `Deleting, renaming, copying over, or force-updating the base branch '${baseBranch}' is blocked by project policy.`,
                    };
                }
            }
        }
        if (subcommand === "checkout" || subcommand === "switch") {
            const targetBranch = extractTargetBranch(subcommand, args);
            const forceCreatePrefix = subcommand === "switch" ? "-C" : "-B";
            const usesForceCreate = args.some((arg) => arg === forceCreatePrefix ||
                (!arg.startsWith("--") &&
                    arg.startsWith(forceCreatePrefix) &&
                    arg.length > forceCreatePrefix.length) ||
                (subcommand === "switch" &&
                    (arg === "--force-create" || arg.startsWith("--force-create="))));
            if (targetBranch === baseBranch && usesForceCreate) {
                return {
                    allowed: false,
                    reason: `Force-creating or resetting the base branch '${baseBranch}' with git ${subcommand} is blocked by project policy.`,
                };
            }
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
        if (subcommand === "clean" && !destructiveLocalEnabled()) {
            const forced = args.some((arg) => arg === "--force" || hasShortFlag(arg, "f"));
            if (forced) {
                return {
                    allowed: false,
                    reason: "Destructive forced git clean is blocked by project policy because it permanently discards untracked and ignored files. Remove specific paths deliberately, or set FACTORY_ALLOW_DESTRUCTIVE_LOCAL=1 for a session that intentionally accepts this risk.",
                };
            }
        }
        if (subcommand === "reset" && !destructiveLocalEnabled()) {
            if (args.includes("--hard")) {
                return {
                    allowed: false,
                    reason: "git reset --hard is blocked by project policy because it permanently discards uncommitted work. Stash or commit work first, or set FACTORY_ALLOW_DESTRUCTIVE_LOCAL=1 for a session that intentionally accepts this risk.",
                };
            }
        }
        if (subcommand === "push") {
            if (args.includes("--no-verify"))
                return { allowed: false, reason: NO_VERIFY_REASON };
            if (args.some((arg) => arg === "--all" ||
                arg === "--branches" ||
                arg === "--follow-tags" ||
                arg === "--mirror" ||
                arg.startsWith("--mirror="))) {
                return {
                    allowed: false,
                    reason: `Bulk push modes are blocked because they can affect '${baseBranch}'. Push one explicitly named feature branch instead.`,
                };
            }
            const positionals = [];
            let hasRepositoryFlag = false;
            for (let i = 0; i < args.length; i++) {
                const arg = args[i];
                if (arg === "--force" ||
                    arg === "--force-with-lease" ||
                    arg.startsWith("--force-with-lease=") ||
                    hasShortFlag(arg, "f")) {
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
                if (arg.startsWith("-"))
                    continue;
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
            if (refspecs.some(pushesCurrentBranch) && resolveBranch(targetDir) === baseBranch) {
                return {
                    allowed: false,
                    reason: `Direct pushes from '${baseBranch}' are blocked. Push a feature branch and open a PR instead.`,
                };
            }
        }
    }
    return { allowed: true };
}
function sameTokenization(left, right) {
    return JSON.stringify(left) === JSON.stringify(right);
}
export function evaluateExecCommand(command, options = {}) {
    if (!command || typeof command !== "string")
        return { allowed: true };
    const posixSegments = tokenizeShellSegments(command, "posix");
    const posixResult = evaluateTokenizedSegments(posixSegments, options, "posix");
    const windowsSegments = tokenizeShellSegments(command, "windows");
    if (!posixResult.allowed || sameTokenization(posixSegments, windowsSegments))
        return posixResult;
    return evaluateTokenizedSegments(windowsSegments, options, "windows");
}
