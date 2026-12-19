import { existsSync, readFileSync } from "node:fs";
import { FactoryError } from "../core/errors.js";
import path from "node:path";
import type { AgentTarget } from "../core/config.js";
import { isRecord } from "../core/json-util.js";

export interface AgentAdapter {
  target: AgentTarget;
  label: string;
  beta: boolean;
  hookPath?: string;
  skillRoots: string[];
  supportsHooks: boolean;
  supportsSessionContext: boolean;
  invocation(skill: string, args: string): string;
  notes: string[];
}

const legacyDevinRuntime = 'node "$DEVIN_PROJECT_DIR/.factory/runtime/hooks/host-hook.js"';
const claudeRuntimePath = "${CLAUDE_PROJECT_DIR}/.factory/runtime/hooks/host-hook.js";
const legacyGeminiRuntime = 'node "$GEMINI_PROJECT_DIR/.factory/runtime/hooks/host-hook.js"';
const relativeRuntime = "node .factory/runtime/hooks/host-hook.js";

function codexRuntimeCommand(kind: "guard" | "session-start"): string {
  return `node "$(git rev-parse --path-format=absolute --git-common-dir)/../.factory/runtime/hooks/host-hook.js" codex ${kind}`;
}

function codexWindowsRuntimeCommand(kind: "guard" | "session-start"): string {
  return codexRuntimeCommand(kind);
}

const cwdRelativeHookNote =
  "Hook commands resolve the runtime through project-root-relative paths and therefore depend on the host executing hooks from the project root.";

export const FACTORY_SKILLS = [
  "factory-spec",
  "factory-run",
  "factory-triage",
  "factory-review",
] as const;
export type FactorySkillName = (typeof FACTORY_SKILLS)[number];

export const AGENT_ADAPTERS: Record<AgentTarget, AgentAdapter> = {
  devin: {
    target: "devin",
    label: "Devin",
    beta: false,
    hookPath: ".devin/hooks.v1.json",
    skillRoots: [".agents/skills"],
    supportsHooks: true,
    supportsSessionContext: true,
    invocation: (skill, args) => `/${skill} ${args}`.trim(),
    notes: [
      "Devin project hooks use project-root-relative runtime paths and therefore depend on the host executing hooks from the project root.",
    ],
  },
  claude: {
    target: "claude",
    label: "Claude Code",
    beta: true,
    hookPath: ".claude/settings.json",
    skillRoots: [".claude/skills"],
    supportsHooks: true,
    supportsSessionContext: true,
    invocation: (skill, args) => `/${skill} ${args}`.trim(),
    notes: ["Claude Code support is beta; validate hooks in a live Claude Code installation."],
  },
  codex: {
    target: "codex",
    label: "OpenAI Codex",
    beta: true,
    hookPath: ".codex/hooks.json",
    skillRoots: [".agents/skills"],
    supportsHooks: true,
    supportsSessionContext: true,
    invocation: (skill, args) => `$${skill} ${args}`.trim(),
    notes: [
      "Codex support is beta and project hooks load only from trusted project layers.",
      "Codex hook commands resolve the primary checkout through git common-dir because Codex does not provide a stable project-dir variable; Windows support assumes a PowerShell session shell.",
    ],
  },
  cursor: {
    target: "cursor",
    label: "Cursor",
    beta: true,
    hookPath: ".cursor/hooks.json",
    skillRoots: [".agents/skills"],
    supportsHooks: true,
    supportsSessionContext: false,
    invocation: (skill, args) => `/${skill} ${args}`.trim(),
    notes: [
      "Cursor support is beta; shell commands are guarded through beforeShellExecution.",
      "Cursor session-context injection is not installed because its stable output contract is not yet validated.",
      cwdRelativeHookNote,
    ],
  },
  windsurf: {
    target: "windsurf",
    label: "Windsurf Cascade",
    beta: true,
    hookPath: ".windsurf/hooks.json",
    skillRoots: [".windsurf/skills"],
    supportsHooks: true,
    supportsSessionContext: false,
    invocation: (skill, args) => `/${skill} ${args}`.trim(),
    notes: [
      "Windsurf support is beta; pre_run_command hooks block with exit code 2.",
      "Slash-command workflow wrappers are generated in .windsurf/workflows.",
      cwdRelativeHookNote,
    ],
  },
  gemini: {
    target: "gemini",
    label: "Gemini CLI",
    beta: true,
    hookPath: ".gemini/settings.json",
    skillRoots: [".gemini/skills"],
    supportsHooks: true,
    supportsSessionContext: true,
    invocation: (skill, args) => `/${skill} ${args}`.trim(),
    notes: [
      "Gemini CLI support is beta; project skills and hooks may require the workspace to be trusted and experimental skill support to be enabled.",
      "Slash-command wrappers are generated in .gemini/commands.",
      cwdRelativeHookNote,
    ],
  },
  manual: {
    target: "manual",
    label: "Manual / other agents",
    beta: false,
    skillRoots: [".agents/skills"],
    supportsHooks: false,
    supportsSessionContext: false,
    invocation: (skill, args) =>
      `read .agents/skills/${skill}/SKILL.md and follow it with arguments: ${args}`.trim(),
    notes: ["Manual installation provides instructions and skills but no mechanical exec guard."],
  },
};

function runtimeCommand(target: AgentTarget, kind: "guard" | "session-start"): string {
  if (target === "codex") return codexRuntimeCommand(kind);
  return `${relativeRuntime} ${target} ${kind}`;
}

type NestedHookTarget = "devin" | "claude" | "codex" | "gemini";
type DirectHookTarget = "cursor" | "windsurf";
type NestedHookEvent = "guard" | "sessionStart";
type DirectHookEvent = "guard";

const LEGACY_NESTED_HOOK_GROUPS: Record<NestedHookTarget, Record<NestedHookEvent, unknown[]>> = {
  devin: {
    guard: [
      {
        matcher: "^exec$",
        hooks: [
          {
            type: "command",
            command: 'node "$DEVIN_PROJECT_DIR/.factory/runtime/hooks/guard-exec.js"',
          },
        ],
      },
      {
        matcher: "^exec$",
        hooks: [
          {
            type: "command",
            command: `${legacyDevinRuntime} devin guard`,
            timeout: 5,
          },
        ],
      },
    ],
    sessionStart: [
      {
        hooks: [
          {
            type: "command",
            command: 'node "$DEVIN_PROJECT_DIR/.factory/runtime/hooks/session-start.js"',
          },
        ],
      },
      {
        hooks: [
          {
            type: "command",
            command: `${legacyDevinRuntime} devin session-start`,
            timeout: 5,
          },
        ],
      },
    ],
  },
  claude: { guard: [], sessionStart: [] },
  codex: { guard: [], sessionStart: [] },
  gemini: {
    guard: [
      {
        matcher: "run_shell_command",
        hooks: [
          {
            name: "software-factory-guard",
            type: "command",
            command: `${legacyGeminiRuntime} gemini guard`,
            timeout: 5000,
          },
        ],
      },
    ],
    sessionStart: [
      {
        hooks: [
          {
            name: "software-factory-session-context",
            type: "command",
            command: `${legacyGeminiRuntime} gemini session-start`,
            timeout: 5000,
          },
        ],
      },
    ],
  },
};

const windsurfLegacyGuardCommand = runtimeCommand("windsurf", "guard");
const LEGACY_DIRECT_HOOK_ENTRIES: Record<DirectHookTarget, Record<DirectHookEvent, unknown[]>> = {
  cursor: { guard: [] },
  windsurf: {
    guard: [
      {
        command: windsurfLegacyGuardCommand,
        powershell: windsurfLegacyGuardCommand,
        show_output: false,
      },
    ],
  },
};

const FACTORY_HOOK_MARKER = ".factory/runtime/hooks/";

function isFactoryHookCommand(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.command === "string" &&
    (value.command.includes(FACTORY_HOOK_MARKER) ||
      (Array.isArray(value.args) &&
        value.args.some((arg) => typeof arg === "string" && arg.includes(FACTORY_HOOK_MARKER))))
  );
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function modifiedFactoryHookError(relativePath: string): Error {
  return new Error(
    `${relativePath} contains a modified factory hook entry: it is neither the current generated shape nor a registered legacy generated shape. It may be a user customization or an unrecognized older generated shape; refusing to overwrite it silently. Review the entry, remove the factory-marked entry, or rerun sync/uninstall with --force to replace it.`,
  );
}

function stripFactoryNestedGroups(
  entries: unknown,
  factoryGroups: unknown[] = [],
  relativePath = "host hook file",
  force = false,
): unknown[] {
  if (!Array.isArray(entries)) return [];
  const canonicalGroups = new Set(factoryGroups.map(stableJson));
  const canonicalHooks = new Set(
    factoryGroups.flatMap((group) =>
      isRecord(group) && Array.isArray(group.hooks) ? group.hooks.map(stableJson) : [],
    ),
  );
  const result: unknown[] = [];
  for (const entry of entries) {
    if (!isRecord(entry) || !Array.isArray(entry.hooks)) {
      result.push(entry);
      continue;
    }
    const factoryHooks = entry.hooks.filter((hook) => isFactoryHookCommand(hook));
    if (factoryHooks.length === 0) {
      result.push(entry);
      continue;
    }
    const nonFactoryHooks = entry.hooks.filter((hook) => !isFactoryHookCommand(hook));
    const factoryHooksAreCanonical = factoryHooks.every((hook) =>
      canonicalHooks.has(stableJson(hook)),
    );
    if (factoryHooksAreCanonical && nonFactoryHooks.length > 0) {
      result.push({ ...entry, hooks: nonFactoryHooks });
      continue;
    }
    if (factoryHooksAreCanonical && canonicalGroups.has(stableJson(entry))) continue;
    if (!force) throw modifiedFactoryHookError(relativePath);
    if (nonFactoryHooks.length > 0) result.push({ ...entry, hooks: nonFactoryHooks });
  }
  return result;
}

function stripFactoryDirectEntries(
  entries: unknown,
  factoryEntries: unknown[] = [],
  relativePath = "host hook file",
  force = false,
): unknown[] {
  if (!Array.isArray(entries)) return [];
  const canonicalEntries = new Set(factoryEntries.map(stableJson));
  return entries.filter((entry) => {
    if (!isFactoryHookCommand(entry)) return true;
    if (canonicalEntries.has(stableJson(entry))) return false;
    if (!force) throw modifiedFactoryHookError(relativePath);
    return false;
  });
}

function upsertNested(
  entries: unknown,
  factoryGroups: unknown[],
  relativePath?: string,
  force = false,
  ownershipGroups: unknown[] = factoryGroups,
): unknown[] {
  return [
    ...stripFactoryNestedGroups(entries, ownershipGroups, relativePath, force),
    ...factoryGroups,
  ];
}

function upsertDirect(
  entries: unknown,
  factoryEntries: unknown[],
  relativePath?: string,
  force = false,
  ownershipEntries: unknown[] = factoryEntries,
): unknown[] {
  return [
    ...stripFactoryDirectEntries(entries, ownershipEntries, relativePath, force),
    ...factoryEntries,
  ];
}

function readExistingJson(projectRoot: string, relativePath: string): Record<string, unknown> {
  const absolute = path.join(projectRoot, relativePath);
  if (!existsSync(absolute)) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absolute, "utf8"));
  } catch (error) {
    throw new FactoryError(
      "INVALID_INPUT",
      `cannot parse existing ${absolute}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!isRecord(parsed))
    throw new FactoryError("INVALID_INPUT", `existing ${absolute} is not a JSON object`);
  return parsed;
}

function nestedGroup(matcher: string, command: string, extra: Record<string, unknown> = {}) {
  return {
    ...(matcher ? { matcher } : {}),
    hooks: [{ type: "command", command, timeout: 5, ...extra }],
  };
}

function renderNestedHookFile(
  projectRoot: string,
  target: "devin" | "claude" | "codex" | "gemini",
  includeFactory: boolean,
  force = false,
): string | null {
  const adapter = AGENT_ADAPTERS[target];
  if (!adapter.hookPath) return null;
  const hadExisting = existsSync(path.join(projectRoot, adapter.hookPath));
  if (!hadExisting && !includeFactory) return null;
  const root = readExistingJson(projectRoot, adapter.hookPath);
  const container =
    target === "devin"
      ? root
      : ({ ...(isRecord(root.hooks) ? root.hooks : {}) } as Record<string, unknown>);

  const claudeHook = (kind: "guard" | "session-start") => ({
    type: "command",
    command: "node",
    args: [claudeRuntimePath, "claude", kind],
    timeout: 5,
  });
  const guardFactory =
    target === "gemini"
      ? {
          matcher: "run_shell_command",
          hooks: [
            {
              name: "software-factory-guard",
              type: "command",
              command: runtimeCommand(target, "guard"),
              timeout: 5000,
            },
          ],
        }
      : target === "claude"
        ? { matcher: "Bash", hooks: [claudeHook("guard")] }
        : nestedGroup(
            target === "codex" ? "Bash" : target === "devin" ? "^exec$" : "",
            runtimeCommand(target, "guard"),
            target === "codex"
              ? {
                  statusMessage: "Checking software-factory command safety",
                  commandWindows: codexWindowsRuntimeCommand("guard"),
                }
              : {},
          );
  const sessionFactory =
    target === "gemini"
      ? {
          hooks: [
            {
              name: "software-factory-session-context",
              type: "command",
              command: runtimeCommand(target, "session-start"),
              timeout: 5000,
            },
          ],
        }
      : target === "claude"
        ? { hooks: [claudeHook("session-start")] }
        : nestedGroup(
            "",
            runtimeCommand(target, "session-start"),
            target === "codex"
              ? { commandWindows: codexWindowsRuntimeCommand("session-start") }
              : {},
          );

  const legacyGuardGroups = LEGACY_NESTED_HOOK_GROUPS[target].guard;
  const legacySessionGroups = LEGACY_NESTED_HOOK_GROUPS[target].sessionStart;
  const preToolEvent = target === "gemini" ? "BeforeTool" : "PreToolUse";
  container[preToolEvent] = upsertNested(
    container[preToolEvent],
    includeFactory ? [guardFactory] : [],
    adapter.hookPath,
    force,
    [guardFactory, ...legacyGuardGroups],
  );
  container.SessionStart = upsertNested(
    container.SessionStart,
    includeFactory && adapter.supportsSessionContext ? [sessionFactory] : [],
    adapter.hookPath,
    force,
    [sessionFactory, ...legacySessionGroups],
  );
  if (
    stripFactoryNestedGroups(container.SessionStart, [], adapter.hookPath, true).length === 0 &&
    !includeFactory
  ) {
    if (Array.isArray(container.SessionStart) && container.SessionStart.length === 0) {
      delete container.SessionStart;
    }
  }
  if (target === "devin") {
    return `${JSON.stringify(container, null, 2)}\n`;
  }
  root.hooks = container;
  return `${JSON.stringify(root, null, 2)}\n`;
}

function renderCursorHookFile(
  projectRoot: string,
  includeFactory: boolean,
  force = false,
): string | null {
  const relativePath = ".cursor/hooks.json";
  const hadExisting = existsSync(path.join(projectRoot, relativePath));
  if (!hadExisting && !includeFactory) return null;
  const root = readExistingJson(projectRoot, relativePath);
  root.version = 1;
  const hooks = isRecord(root.hooks) ? { ...root.hooks } : {};
  const factoryEntry = {
    command: runtimeCommand("cursor", "guard"),
    timeout: 5,
    failClosed: true,
  };
  hooks.beforeShellExecution = upsertDirect(
    hooks.beforeShellExecution,
    includeFactory ? [factoryEntry] : [],
    relativePath,
    force,
    [factoryEntry, ...LEGACY_DIRECT_HOOK_ENTRIES.cursor.guard],
  );
  if (
    !includeFactory &&
    Array.isArray(hooks.beforeShellExecution) &&
    hooks.beforeShellExecution.length === 0
  ) {
    delete hooks.beforeShellExecution;
  }
  root.hooks = hooks;
  return `${JSON.stringify(root, null, 2)}\n`;
}

function renderWindsurfHookFile(
  projectRoot: string,
  includeFactory: boolean,
  force = false,
): string | null {
  const relativePath = ".windsurf/hooks.json";
  const hadExisting = existsSync(path.join(projectRoot, relativePath));
  if (!hadExisting && !includeFactory) return null;
  const root = readExistingJson(projectRoot, relativePath);
  const hooks = isRecord(root.hooks) ? { ...root.hooks } : {};
  const guardCommand = runtimeCommand("windsurf", "guard");
  const factoryEntry = {
    command: guardCommand,
    powershell: `${guardCommand}; if ($null -eq $LASTEXITCODE) { exit 1 } else { exit $LASTEXITCODE }`,
    show_output: false,
  };
  hooks.pre_run_command = upsertDirect(
    hooks.pre_run_command,
    includeFactory ? [factoryEntry] : [],
    relativePath,
    force,
    [factoryEntry, ...LEGACY_DIRECT_HOOK_ENTRIES.windsurf.guard],
  );
  if (
    !includeFactory &&
    Array.isArray(hooks.pre_run_command) &&
    hooks.pre_run_command.length === 0
  ) {
    delete hooks.pre_run_command;
  }
  root.hooks = hooks;
  return `${JSON.stringify(root, null, 2)}\n`;
}

export function renderAgentHookFile(
  target: AgentTarget,
  projectRoot: string,
  includeFactory: boolean,
  options: { force?: boolean } = {},
): { relativePath: string; content: string } | null {
  const adapter = AGENT_ADAPTERS[target];
  if (!adapter.hookPath || !adapter.supportsHooks) return null;
  let content: string | null;
  if (target === "cursor")
    content = renderCursorHookFile(projectRoot, includeFactory, options.force === true);
  else if (target === "windsurf")
    content = renderWindsurfHookFile(projectRoot, includeFactory, options.force === true);
  else if (target === "manual") return null;
  else content = renderNestedHookFile(projectRoot, target, includeFactory, options.force === true);
  return content === null ? null : { relativePath: adapter.hookPath, content };
}

export function stripSkillFrontmatter(content: string): string {
  if (!content.startsWith("---\n")) return content;
  const end = content.indexOf("\n---\n", 4);
  if (end === -1) return content;
  return content.slice(end + "\n---\n".length).trimStart();
}

export function renderWindsurfWorkflow(skill: FactorySkillName, skillContent: string): string {
  return `---\ndescription: Run the software-factory ${skill} workflow.\n---\n\n${stripSkillFrontmatter(skillContent).trim()}\n`;
}

export function renderGeminiCommand(skill: FactorySkillName): string {
  return [
    `description = "Run the software-factory ${skill} workflow."`,
    'prompt = """',
    `Use the software-factory ${skill} skill with these arguments: {{args}}.`,
    `Read and follow .gemini/skills/${skill}/SKILL.md as the authoritative workflow instructions.`,
    '"""',
    "",
  ].join("\n");
}
