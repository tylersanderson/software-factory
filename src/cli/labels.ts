import { loadConfig } from "../core/config.js";
import { runCommand } from "../core/git.js";

export const FACTORY_LABELS = [
  {
    name: "bug",
    color: "d73a4a",
    description: "Something is not working as expected",
  },
  {
    name: "enhancement",
    color: "a2eeef",
    description: "New feature or improvement request",
  },
  {
    name: "spec:draft",
    color: "c5def5",
    description: "Idea or draft issue that needs specification refinement",
  },
  {
    name: "factory:ready",
    color: "0e8a16",
    description: "Specification is ready for software-factory implementation",
  },
  {
    name: "factory:in-progress",
    color: "fbca04",
    description: "A software-factory implementation session is actively working on this issue",
  },
  {
    name: "factory:in-review",
    color: "1d76db",
    description: "Implementation PR is open and waiting for human review",
  },
  {
    name: "factory:needs-human",
    color: "d93f0b",
    description: "Factory work is blocked and needs human input or decision",
  },
  {
    name: "risk:high",
    color: "b60205",
    description: "Touches configured high-risk paths and requires explicit human review",
  },
];
export function factoryLabelsForProject(cwd: string): typeof FACTORY_LABELS {
  let riskLabel = "risk:high";
  try {
    riskLabel = loadConfig(cwd).risk.label;
  } catch {
    // Label bootstrapping should still work before a valid config exists.
  }
  return FACTORY_LABELS.map((label) =>
    label.name === "risk:high" ? { ...label, name: riskLabel } : label,
  );
}

// `gh label list` defaults to --limit 30, which silently truncates repos with
// more labels; 1000 is comfortably above realistic label counts.
export function listLabelNames(cwd: string): { ok: boolean; names: Set<string> } {
  const result = runCommand("gh", ["label", "list", "--json", "name", "--limit", "1000"], cwd, {
    allowFailure: true,
  });
  if (!result.ok) return { ok: false, names: new Set() };
  try {
    const names = new Set(
      (JSON.parse(result.stdout) as { name: string }[]).map((label) => label.name),
    );
    return { ok: true, names };
  } catch {
    return { ok: false, names: new Set() };
  }
}

export function createLabels(cwd: string, dryRun = false): string[] {
  const actions: string[] = [];
  const existing = listLabelNames(cwd);
  for (const label of factoryLabelsForProject(cwd)) {
    if (existing.ok && existing.names.has(label.name)) {
      actions.push(`exists ${label.name}`);
      continue;
    }
    actions.push(`${dryRun ? "would create" : "create"} ${label.name}`);
    if (!dryRun) {
      runCommand(
        "gh",
        ["label", "create", label.name, "--color", label.color, "--description", label.description],
        cwd,
      );
    }
  }
  return actions;
}
