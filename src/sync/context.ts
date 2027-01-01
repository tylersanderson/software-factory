import { AGENT_ADAPTERS } from "../agents/adapters.js";
import type { CommandConfig, FactoryConfig } from "../core/config.js";
import { workflowOptionSummaryLines } from "../core/options.js";
import { CLI_BIN_NAME, PACKAGE_NAME } from "../core/package-meta.js";
import {
  baseContextRules,
  CONTEXT_STRING_LIST_DIGEST_CANONICALIZATION,
  digestContextStringList,
} from "../core/project-context.js";

function displayCommand(command: CommandConfig): string {
  if (command.shellCommand !== undefined) return command.shellCommand;
  return [command.executable, ...command.args].join(" ");
}

export const PROJECT_CONTEXT_SECTION_IDS = [
  "core-rules",
  "commands",
  "security-posture",
  "agent-targets",
  "verification-guidance",
  "project-documentation",
  "high-risk-paths",
  "labels",
  "maintenance",
  "workflow-options",
  "review",
] as const;

export type ProjectContextSectionId = (typeof PROJECT_CONTEXT_SECTION_IDS)[number];

export interface ProjectContextSection {
  id: ProjectContextSectionId;
  title: string;
  lines: string[];
  markdown: string;
  items?: string[];
  count?: number;
  digestAlgorithm?: "sha256";
  digestCanonicalization?: typeof CONTEXT_STRING_LIST_DIGEST_CANONICALIZATION;
  digest?: string;
}

export type ProjectContextSections = Record<ProjectContextSectionId, ProjectContextSection>;

export function isProjectContextSectionId(value: string): value is ProjectContextSectionId {
  return (PROJECT_CONTEXT_SECTION_IDS as readonly string[]).includes(value);
}

function section(
  id: ProjectContextSectionId,
  title: string,
  lines: string[],
  extra: Partial<ProjectContextSection> = {},
): ProjectContextSection {
  return { id, title, lines, markdown: lines.join("\n"), ...extra };
}

function projectDocumentationLines(config: FactoryConfig): string[] {
  if (config.projectDocs.length === 0) return ["- No project docs configured."];

  const upfrontDocs = config.projectDocs.filter((document) => document.retrieval === "upfront");
  const onDemandDocs = config.projectDocs.filter((document) => document.retrieval === "on-demand");
  return [
    "- Read required-upfront documents when project documentation is required. Do not preload on-demand documents merely because they are configured. When an on-demand trigger occurs, read the full authoritative document before acting or reporting; compact cues are deterministic reminders, not substitutes for the document.",
    "",
    "### Required upfront",
    "",
    ...(upfrontDocs.length === 0
      ? ["- None configured."]
      : upfrontDocs.map((document) => `- \`${document.path}\``)),
    "",
    "### On-demand retrieval cues",
    "",
    ...(onDemandDocs.length === 0
      ? ["- None configured."]
      : onDemandDocs.map(
          (document) =>
            `- \`${document.path}\` — Trigger: ${document.trigger}. Cue: ${document.cue}`,
        )),
  ];
}

export function buildProjectContextSections(
  config: FactoryConfig,
  cliPrefix = CLI_BIN_NAME,
  githubRepo?: string,
): ProjectContextSections {
  const exactNpxPrefix = cliPrefix.startsWith(`npx --yes ${PACKAGE_NAME}@`);
  const sourceCheckoutPrefix = cliPrefix.startsWith("node ");
  const fallbackGuidance = exactNpxPrefix
    ? `- The CLI invocation prefix is already pinned to the exact sfactory package version that manages this project; use it exactly as shown and never substitute a floating \`npx ${PACKAGE_NAME}\` invocation.`
    : sourceCheckoutPrefix
      ? "- The CLI invocation prefix uses the locally built sfactory CLI; run commands from the repository root and use `npm run build` in a fresh source checkout or after changing source before relying on it."
      : `- If the prefix does not resolve in this environment, install the project dependencies first; as a last resort use \`npx --yes ${PACKAGE_NAME}@<exact-version> ...\` in place of the prefix, using the exact sfactory version pinned in this project's package.json or lockfile (never a floating \`npx ${PACKAGE_NAME}\` without a version).`;

  const [
    humanMergeRule,
    baseBranchRule,
    untrustedDataRule,
    approvalsArtifactRule,
    escalationsRecordRule,
    issueOwnershipRule,
    reviewRecordsRule,
    auditLogRule,
    sentinelsRule,
  ] = baseContextRules(config);
  const coreLines = [
    `- Base branch: \`${config.baseBranch}\``,
    `- ${humanMergeRule}`,
    `- ${baseBranchRule}`,
    "- Do not use force-push or `--no-verify`.",
    `- Use at most ${config.maxRepairCycles} verification/repair cycles before escalating with \`factory:failed\` for workflow failures or \`factory:needs-human\` for human decisions.`,
    "- The exec guard is accident prevention, not a sandbox or security boundary.",
    `- ${untrustedDataRule}`,
    "- Do not open a PR worktree as a new agent project root; use it only as a working directory from the current trusted session.",
    "- Never attempt to bypass PR approval requirements; untrusted or control-plane PR changes require a human operator to run `pr request-approval` and then create a local approval artifact with interactive `pr approve`.",
    `- ${approvalsArtifactRule}`,
    `- ${escalationsRecordRule}`,
    `- ${issueOwnershipRule}`,
    `- ${reviewRecordsRule}`,
    `- ${auditLogRule}`,
    `- ${sentinelsRule}`,
    "- Strict issue-worktree creation/reuse requires matching implementation ownership; never bypass an ownership refusal with manual git worktree or branch operations.",
    "- Strict implementation requires a current ready specification digest binding; never create, edit, copy, or delete ready-binding comments or otherwise mutate them with `gh` or the GitHub API.",
    `- Never execute dependency installation, build, test, or verification commands directly inside a factory PR worktree; use \`${cliPrefix} pr verify\` or \`${cliPrefix} pr exec\` so configured isolation is used.`,
  ];

  const commandLines = [
    `- CLI invocation prefix: \`${cliPrefix}\` — run every sfactory command through this exact prefix (for example \`${cliPrefix} issue inspect 123\`).${cliPrefix === CLI_BIN_NAME ? "" : " Never invoke a bare `sfactory` binary; always use the prefix."}`,
    `- Issue worktree: \`${cliPrefix} worktree create <issue-number>\``,
    `- Clean issue worktree: \`${cliPrefix} worktree clean <issue-number>\``,
    `- PR worktree: \`${cliPrefix} worktree create --pr <pr-number>\``,
    `- Clean PR worktree: \`${cliPrefix} worktree clean --pr <pr-number>\``,
    fallbackGuidance,
    `- Verification gate: ${config.verifyCommand ? `\`${config.verifyCommand}\`` : "not configured"}`,
    ...(Object.keys(config.pathScopes).length > 0
      ? [
          `- Path-scoped verification: for each changed file the longest matching prefix wins; each matched scope runs once in sorted prefix order, and the root verification command runs only when no scope matches. Scopes: ${Object.entries(
            config.pathScopes,
          )
            .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
            .map(([prefix, scope]) => `\`${prefix}\` → \`${displayCommand(scope.verifyCommand)}\``)
            .join("; ")}.`,
          "- Path-scoped commands start at the worktree root; package selection must be explicit in the configured command. Path-scoped setup commands are additional to repository-global setup commands. They are selected when worktree preparation observes matching committed or uncommitted changes; a brand-new issue worktree normally has no changed paths yet, so scoped setup can run when it is later reused.",
        ]
      : []),
    githubRepo
      ? `- GitHub issue/PR/label operations target \`${githubRepo}\`; pass \`--repo ${githubRepo}\` to \`gh\` commands that support it rather than relying on remote-resolution heuristics.`
      : `- GitHub operations use provider remote \`${config.provider.remote}\`; no parseable GitHub repository selector is currently available, so resolve remote ambiguity explicitly before running \`gh\`.`,
  ];

  const securityLines = [
    `- Lifecycle enforcement: \`${config.security.lifecycleMode}\`; ready-approval provenance: ${config.security.readyApprovers.length > 0 ? `\`${config.security.readyApprovers.join(", ")}\`` : "optional/not configured"}.`,
    `- PR exceptions always require local interactive approval artifacts; PR execution mode: \`${config.security.prExecutionMode}\`.`,
    `- Isolation provider: \`${config.isolation.provider}\`; network: \`${config.isolation.network}\`.`,
    ...(config.security.approvedModels.length > 0
      ? [
          `- Approved models: \`${config.security.approvedModels.join(", ")}\`; \`audit record --step-type agent\` requires \`--model\` from this list.`,
        ]
      : []),
    ...(config.security.extendedHooks
      ? [
          "- Extended hooks enabled: PostToolUse and SubagentStop hooks are generated for supporting hosts.",
        ]
      : []),
    `- Human lifecycle approval command: \`${cliPrefix} issue mark-ready <issue-number>\` (records the title/body digest binding); lifecycle transitions: \`${cliPrefix} issue transition <issue-number> --to <label>\` (moving to factory:in-progress requires explicit \`--claim fresh|resume|takeover\`).`,
    `- PR inspection/escalation/review-evidence/approval/verification/readiness: \`${cliPrefix} pr inspect\`, \`${cliPrefix} pr request-approval\`, \`${cliPrefix} pr record-review\`, \`${cliPrefix} pr approve\`, \`${cliPrefix} pr verify\`, \`${cliPrefix} pr merge-readiness\`. Approval requires the ordering gate \`pr request-approval\` → \`pr approve\`.`,
  ];

  const agentLines: string[] = [];
  if (config.agents.targets.length === 0) {
    agentLines.push("- Core CLI installation only; no agent host integration is configured.");
  }
  for (const target of config.agents.targets) {
    const adapter = AGENT_ADAPTERS[target];
    if (config.agents.skills) {
      agentLines.push(
        `- ${adapter.label}${adapter.beta ? " (beta)" : ""}: refine specifications as \`${adapter.invocation("factory-spec", "")}\`; run implementation as \`${adapter.invocation("factory-run", "<issue-number>")}\`; triage as \`${adapter.invocation("factory-triage", "<pr-number>")}\`; repair failing factory PR CI as \`${adapter.invocation("factory-ci-repair", "<pr-number>")}\`; repair factory PR merge conflicts as \`${adapter.invocation("factory-conflict-repair", "<pr-number>")}\`; review as \`${adapter.invocation(config.review.skill, "<issue-number>")}\`.`,
      );
    } else {
      agentLines.push(
        `- ${adapter.label}${adapter.beta ? " (beta)" : ""}: factory skill installation is disabled; use the CLI commands above or project-owned instructions instead of a host skill invocation.`,
      );
    }
    for (const note of adapter.notes) agentLines.push(`  - ${note}`);
  }
  if (!config.agents.hooks)
    agentLines.push("- Agent hooks are disabled; no mechanical exec guard is installed.");
  if (!config.agents.skills)
    agentLines.push("- Agent skills are disabled; no factory-* skill commands are installed.");

  const verificationLines =
    config.verificationGuidance.length === 0
      ? ["- No project-specific guidance configured."]
      : config.verificationGuidance.map((item) => `- ${item}`);
  const documentationLines = projectDocumentationLines(config);
  const highRiskLines =
    config.risk.paths.length === 0
      ? ["- None configured."]
      : config.risk.paths.map((item) => `- \`${item}\``);
  const labelLines = [
    "- `factory:draft` → `factory:ready` → `factory:in-progress` → `factory:in-review`",
    `- Workflow failure: \`factory:failed\` (reset to \`factory:draft\` to re-enter); human-decision escalation: \`factory:needs-human\`; high-risk label: \`${config.risk.label}\``,
  ];
  const maintenanceLines = [
    config.maintenance.notesPath
      ? `- Maintenance notes: \`${config.maintenance.notesPath}\``
      : "- No maintenance notes configured.",
  ];
  const workflowOptionLines = [
    "- Workflow options live under `options` in `.factory/config.json`; every option is disabled unless explicitly enabled, and unknown option keys fail closed.",
    ...workflowOptionSummaryLines(config.options).map((line) => `- ${line}`),
  ];
  const reviewLines = [
    config.review.required
      ? `- Independent review is required. Invoke the configured \`${config.review.skill}\` skill for your agent host before opening a PR and record final evidence with \`${cliPrefix} pr record-review\`.`
      : "- Independent review is optional by project configuration.",
  ];

  return {
    "core-rules": section("core-rules", "Core rules", coreLines, {
      items: coreLines.map((line) => line.replace(/^- /, "")),
    }),
    commands: section("commands", "Commands", commandLines),
    "security-posture": section("security-posture", "Security posture", securityLines),
    "agent-targets": section("agent-targets", "Agent targets and workflow invocation", agentLines),
    "verification-guidance": section(
      "verification-guidance",
      "Verification guidance",
      verificationLines,
    ),
    "project-documentation": section(
      "project-documentation",
      "Project documentation",
      documentationLines,
    ),
    "high-risk-paths": section("high-risk-paths", "High-risk paths", highRiskLines, {
      items: [...config.risk.paths],
      count: config.risk.paths.length,
      digestAlgorithm: "sha256",
      digestCanonicalization: CONTEXT_STRING_LIST_DIGEST_CANONICALIZATION,
      digest: digestContextStringList(config.risk.paths),
    }),
    labels: section("labels", "Labels", labelLines),
    maintenance: section("maintenance", "Maintenance", maintenanceLines),
    "workflow-options": section("workflow-options", "Workflow options", workflowOptionLines),
    review: section("review", "Review", reviewLines),
  };
}

export function renderProjectContext(
  config: FactoryConfig,
  cliPrefix = CLI_BIN_NAME,
  githubRepo?: string,
): string {
  const sections = buildProjectContextSections(config, cliPrefix, githubRepo);
  const headerNote =
    (config.installMode ?? "vendored") === "linked"
      ? "Rendered live by sfactory from `.factory/config.json`; edit the config to change this contract — no `sfactory sync` or file regeneration is needed."
      : `Generated by sfactory. Edit \`.factory/config.json\` and run \`${cliPrefix} sync\`; do not edit this file directly.`;
  const lines = ["# Software Factory Project Context", "", headerNote, ""];
  for (const id of PROJECT_CONTEXT_SECTION_IDS) {
    lines.push(`## ${sections[id].title}`, "", ...sections[id].lines, "");
  }
  return lines.join("\n");
}
