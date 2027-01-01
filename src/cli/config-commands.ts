import { AGENT_ADAPTERS } from "../agents/adapters.js";
import { inferCliPrefix } from "../core/cli-invocation.js";
import { loadConfigWithProvenance } from "../core/config.js";
import { workflowOptionSummaryLines } from "../core/options.js";
import { getPrimaryCheckoutRoot } from "../core/git.js";
import { JSON_TYPE_PREFIX } from "../core/package-meta.js";

function printSection(title: string, lines: string[]): void {
  process.stdout.write(`${title}:\n`);
  for (const line of lines) process.stdout.write(`  ${line}\n`);
}

export function showConfigCli(cwd: string, json: boolean): void {
  const primaryRoot = getPrimaryCheckoutRoot(cwd);
  const resolution = loadConfigWithProvenance(primaryRoot);
  const { config } = resolution;
  const cliPrefix = inferCliPrefix(primaryRoot);
  const hookTargets = config.agents.targets.filter(
    (target) => AGENT_ADAPTERS[target].supportsHooks,
  );
  const sessionTargets = config.agents.targets.filter(
    (target) => AGENT_ADAPTERS[target].supportsSessionContext,
  );
  const skillTargets = config.agents.skills
    ? config.agents.targets.filter((target) => AGENT_ADAPTERS[target].skillRoots.length > 0)
    : [];

  if (json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          schemaVersion: 1,
          type: `${JSON_TYPE_PREFIX}.config`,
          configPath: resolution.configPath,
          ...(resolution.localConfigPath ? { localConfigPath: resolution.localConfigPath } : {}),
          localOverrides: resolution.localOverrides,
          explicitKeys: resolution.explicitKeys,
          installMode: config.installMode,
          cliPrefix,
          activeTargets: {
            hooks: config.agents.hooks ? hookTargets : [],
            sessionContext: config.agents.hooks ? sessionTargets : [],
            skills: skillTargets,
            instructions: config.agents.instructions,
          },
          config,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  printSection("Configuration sources", [
    `Committed config: ${resolution.configPath}`,
    resolution.localConfigPath
      ? `Local override: ${resolution.localConfigPath} (${resolution.localOverrides.join(", ") || "no effective keys"})`
      : "Local override: none",
  ]);
  printSection("Effective posture", [
    `Install mode: ${config.installMode}`,
    `CLI prefix: ${cliPrefix}`,
    `Base branch: ${config.baseBranch}`,
    `Verify command: ${config.verifyCommand || "(not configured)"}`,
    `Verify timeout: ${config.verify.timeoutSeconds}s`,
    `Verify passEnv: ${config.verify.passEnv.join(", ") || "none"}`,
    `Lifecycle mode: ${config.security.lifecycleMode}`,
    `Ready approvers: ${config.security.readyApprovers.join(", ") || "none configured"}`,
    `PR checkout: ${config.worktree.prCheckout}`,
    `PR setup: ${config.worktree.prSetup}`,
    `PR execution mode: ${config.security.prExecutionMode}`,
    `Strict command policy: ${config.security.strictCommandPolicy ? "enabled" : "disabled"}`,
    `Approved models: ${config.security.approvedModels.join(", ") || "any"}`,
    `Extended hooks: ${config.security.extendedHooks ? "enabled" : "disabled"}`,
    `Isolation provider: ${config.isolation.provider}`,
    `Isolation tmpfs size: ${config.isolation.tmpfsSize}`,
  ]);
  printSection("Agent integration", [
    `Targets: ${config.agents.targets.join(", ") || "none"}`,
    `Hook targets: ${(config.agents.hooks ? hookTargets : []).join(", ") || "none"}`,
    `Session-start targets: ${(config.agents.hooks ? sessionTargets : []).join(", ") || "none"}`,
    `Skill targets: ${skillTargets.join(", ") || "none"}`,
    `AGENTS.md instructions: ${config.agents.instructions ? "enabled" : "disabled"}`,
  ]);
  printSection("Workflow options", workflowOptionSummaryLines(config.options));
  process.stdout.write(`\nEffective config JSON:\n${JSON.stringify(config, null, 2)}\n`);
}
