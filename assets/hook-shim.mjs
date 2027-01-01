#!/usr/bin/env node
// Managed by sfactory. Static version-agnostic shim; do not edit.
// Delegates host hook execution to the installed sfactory package and fails
// closed when it cannot be loaded, so a missing npm install can never
// silently disable the guard.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [host, kind] = process.argv.slice(2);

function writeJson(value) {
  process.stdout.write(JSON.stringify(value) + "\n");
}

function denyEncoding(host, reason) {
  switch (host) {
    case "devin":
      return { json: { decision: "block", reason }, exitCode: 2 };
    case "claude":
    case "codex":
      return {
        json: {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason,
          },
        },
        exitCode: 0,
      };
    case "cursor":
      return {
        json: { permission: "deny", user_message: reason, agent_message: reason },
        exitCode: 0,
      };
    case "gemini":
      return { json: { decision: "deny", reason }, exitCode: 0 };
    default:
      return { stderrText: reason, exitCode: 2 };
  }
}

function sessionEncoding(host, additionalContext) {
  if (host === "gemini") {
    return {
      additionalContext,
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext },
    };
  }
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } };
}

// Factory worktrees are siblings of the trusted primary checkout, so bare
// package resolution from a worktree copy of this shim cannot see the primary
// checkout's node_modules until dependencies are installed in the worktree.
// Resolve the primary checkout through git metadata and resolve the package
// from there; the primary checkout is the trust root for factory config and
// hooks, so its installed package is equally trusted.
// Factory git child processes never inherit ambient GIT_* variables (the
// same unconditional invariant as core git execution in src/core/git.ts):
// variables like GIT_DIR, GIT_COMMON_DIR, or GIT_CONFIG_COUNT can redirect
// repository discovery, and here the derived primary checkout decides which
// hook implementation is loaded — an unsanitized environment could
// substitute attacker-controlled code for the trusted package.
function sanitizedGitEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase().startsWith("GIT_")) continue;
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function resolveFromPrimaryCheckout() {
  try {
    const shimDir = path.dirname(fileURLToPath(import.meta.url));
    const git = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: shimDir,
      encoding: "utf8",
      env: sanitizedGitEnv(),
      timeout: 5000,
    });
    if (git.status !== 0) return null;
    const commonDir = git.stdout.trim();
    if (!commonDir) return null;
    const primaryRoot = path.dirname(commonDir);
    const requireFromPrimary = createRequire(path.join(primaryRoot, "package.json"));
    const resolved = requireFromPrimary.resolve("sfactory/hook");
    return pathToFileURL(resolved).href;
  } catch {
    return null;
  }
}

async function loadHookModule() {
  try {
    return await import("sfactory/hook");
  } catch (primaryError) {
    const fallback = resolveFromPrimaryCheckout();
    if (fallback) {
      try {
        return await import(fallback);
      } catch {
        // Fall through to the original resolution error.
      }
    }
    throw primaryError;
  }
}

const extendedKinds = new Set(["post-tool", "subagent-stop"]);
const validHosts = new Set(["devin", "claude", "codex", "cursor", "windsurf", "gemini"]);
if (
  !validHosts.has(host) ||
  (kind !== "guard" && kind !== "session-start" && !extendedKinds.has(kind))
) {
  process.stderr.write("usage: hook.mjs <host> <guard|session-start|post-tool|subagent-stop>\n");
  process.exitCode = 64;
} else {
  // Track output written by the delegated implementation so a mid-invocation
  // failure never emits a second, conflicting wire payload after partial output.
  let outputWritten = false;
  const originalWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = (...args) => {
    outputWritten = true;
    return originalWrite(...args);
  };
  let runHostHookCli;
  let loadError;
  try {
    const mod = await loadHookModule();
    if (typeof mod.runHostHookCli === "function") {
      runHostHookCli = mod.runHostHookCli;
    } else {
      loadError = new Error("sfactory/hook does not export runHostHookCli");
    }
  } catch (error) {
    loadError = error;
  }
  if (runHostHookCli) {
    try {
      process.exitCode = await runHostHookCli(process.argv.slice(2));
    } catch (error) {
      runHostHookCli = undefined;
      loadError = error;
    }
  }
  if (!runHostHookCli) {
    const detail = loadError instanceof Error ? loadError.message : String(loadError);
    if (extendedKinds.has(kind)) {
      // Extended hooks fail closed like the guard: exit 2 is the blocking signal.
      const reason =
        "sfactory " +
        kind +
        " hook unavailable: failed to load sfactory/hook (" +
        detail +
        "). Run npm install.";
      if (!outputWritten) writeJson({ decision: "block", reason });
      process.stderr.write(reason + "\n");
      process.exitCode = 2;
    } else if (kind === "guard") {
      const reason =
        "sfactory guard unavailable: failed to load sfactory/hook (" +
        detail +
        "). Run npm install before executing shell commands.";
      if (outputWritten) {
        // Partial output is already on the wire; a second payload would be
        // worse. A nonzero exit is the best remaining fail-closed signal.
        process.stderr.write(reason + "\n");
        process.exitCode = 2;
      } else {
        const encoded = denyEncoding(host, reason);
        if (encoded.json !== undefined) writeJson(encoded.json);
        if (encoded.stderrText !== undefined) process.stderr.write(encoded.stderrText + "\n");
        process.exitCode = encoded.exitCode;
      }
    } else {
      if (!outputWritten && host !== "windsurf" && host !== "cursor") {
        writeJson(
          sessionEncoding(
            host,
            "sfactory is not installed in node_modules; run npm install so sfactory hooks and commands can load.",
          ),
        );
      }
      process.exitCode = 0;
    }
  }
}
