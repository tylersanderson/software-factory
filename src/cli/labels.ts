import { loadConfig } from "../core/config.js";
import { gh } from "../core/github-cli.js";
import { FactoryError } from "../core/errors.js";
import { githubRepoArgs } from "../core/github.js";

export interface FactoryLabelDefinition {
  name: string;
  color: string;
  description: string;
  kind: "lifecycle" | "risk" | "type";
}

export const FACTORY_LABELS: FactoryLabelDefinition[] = [
  {
    name: "bug",
    color: "d73a4a",
    // Matches the default description GitHub pre-creates on new repositories so
    // a stock repo is not reported as drifted.
    description: "Something isn't working",
    kind: "type",
  },
  {
    name: "enhancement",
    color: "a2eeef",
    // Matches the default description GitHub pre-creates on new repositories.
    description: "New feature or request",
    kind: "type",
  },
  {
    name: "maintenance",
    color: "6e7781",
    description: "Bounded maintenance, dependency, CI, or documentation upkeep",
    kind: "type",
  },
  {
    name: "factory:draft",
    color: "c5def5",
    description: "Idea or draft issue that needs specification refinement",
    kind: "lifecycle",
  },
  {
    name: "factory:ready",
    color: "0e8a16",
    description: "Specification is ready for Software Factory implementation",
    kind: "lifecycle",
  },
  {
    name: "factory:in-progress",
    color: "fbca04",
    description: "A Software Factory implementation session is actively working on this issue",
    kind: "lifecycle",
  },
  {
    name: "factory:in-review",
    color: "1d76db",
    description: "Implementation PR is open and waiting for human review",
    kind: "lifecycle",
  },
  {
    name: "factory:needs-human",
    color: "d93f0b",
    description: "Factory work is blocked and needs human input or decision",
    kind: "lifecycle",
  },
  {
    name: "factory:failed",
    color: "b91c1c",
    description:
      "Automated factory workflow failed; reset to factory:draft before re-entering the lifecycle",
    kind: "lifecycle",
  },
  {
    name: "risk:high",
    color: "b60205",
    description: "Touches configured high-risk paths and requires explicit human review",
    kind: "risk",
  },
];
export function factoryLabelsForProject(cwd: string): FactoryLabelDefinition[] {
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
function configuredRemote(cwd: string): string {
  try {
    return loadConfig(cwd).provider.remote;
  } catch {
    return "origin";
  }
}

export function listLabelNames(cwd: string): { ok: boolean; names: Set<string> } {
  const repoArgs = githubRepoArgs(cwd, configuredRemote(cwd));
  const result = gh(["label", "list", "--json", "name", "--limit", "1000", ...repoArgs], cwd, {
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
  if (!existing.ok) {
    const detail =
      "remote label state unknown; check the git remote and `gh auth status`/`gh auth login` before creating labels";
    if (!dryRun)
      throw new FactoryError("GITHUB_API_ERROR", `unable to list existing labels: ${detail}`);
    actions.push(detail);
  }
  for (const label of factoryLabelsForProject(cwd)) {
    if (existing.ok && existing.names.has(label.name)) {
      actions.push(`exists ${label.name}`);
      continue;
    }
    actions.push(
      existing.ok
        ? `${dryRun ? "would create" : "create"} ${label.name}`
        : `would create if missing ${label.name}`,
    );
    if (!dryRun && existing.ok) {
      gh(
        [
          "label",
          "create",
          label.name,
          "--color",
          label.color,
          "--description",
          label.description,
          ...githubRepoArgs(cwd, configuredRemote(cwd)),
        ],
        cwd,
      );
    }
  }
  return actions;
}

export interface LabelDrift {
  name: string;
  state: "missing" | "present" | "drifted";
  expectedColor?: string;
  actualColor?: string;
  expectedDescription?: string;
  actualDescription?: string;
}

export interface LabelCheckResult {
  ok: boolean;
  labels: LabelDrift[];
  error?: string;
}

function normalizeHexColor(value: string): string {
  return value.replace(/^#/, "").toLowerCase();
}

export function checkLabels(
  cwd: string,
  options: { includeTypeLabels?: boolean } = {},
): LabelCheckResult {
  const repoArgs = githubRepoArgs(cwd, configuredRemote(cwd));
  const result = gh(
    ["label", "list", "--json", "name,color,description", "--limit", "1000", ...repoArgs],
    cwd,
    { allowFailure: true },
  );
  if (!result.ok) {
    return {
      ok: false,
      labels: [],
      error:
        "remote label state unknown; check the git remote and `gh auth status`/`gh auth login` before inspecting labels",
    };
  }
  let existing: { name: string; color?: string; description?: string }[];
  try {
    existing = JSON.parse(result.stdout) as typeof existing;
  } catch {
    return { ok: false, labels: [], error: "unable to parse `gh label list` output" };
  }
  const byName = new Map(existing.map((label) => [label.name, label]));
  const drift: LabelDrift[] = factoryLabelsForProject(cwd).map((expected) => {
    const actual = byName.get(expected.name);
    if (!actual) return { name: expected.name, state: "missing" };
    const colorMatches =
      actual.color !== undefined &&
      normalizeHexColor(actual.color) === normalizeHexColor(expected.color);
    const descriptionMatches = (actual.description ?? "") === expected.description;
    if (expected.kind === "type" && options.includeTypeLabels !== true) {
      return { name: expected.name, state: "present" };
    }
    if (colorMatches && descriptionMatches) return { name: expected.name, state: "present" };
    return {
      name: expected.name,
      state: "drifted",
      expectedColor: expected.color,
      ...(actual.color !== undefined ? { actualColor: actual.color } : {}),
      expectedDescription: expected.description,
      ...(actual.description !== undefined ? { actualDescription: actual.description } : {}),
    };
  });
  return { ok: drift.every((label) => label.state === "present"), labels: drift };
}

export interface LabelSyncResult {
  actions: string[];
  ok: boolean;
  error?: string;
}

export function syncLabels(
  cwd: string,
  dryRun = false,
  options: { includeTypeLabels?: boolean } = {},
): LabelSyncResult {
  const includeTypeLabels = options.includeTypeLabels === true;
  const check = checkLabels(cwd, { includeTypeLabels });
  if (check.error) {
    if (!dryRun)
      throw new FactoryError("GITHUB_API_ERROR", `unable to list existing labels: ${check.error}`);
    return { actions: [check.error], ok: false, error: check.error };
  }
  const actions: string[] = [];
  for (const label of check.labels) {
    if (label.state === "present") {
      actions.push(`ok ${label.name}`);
      continue;
    }
    const expected = factoryLabelsForProject(cwd).find((entry) => entry.name === label.name);
    if (!expected) continue;
    actions.push(
      `${dryRun ? "would sync" : "sync"} ${label.name}${label.state === "drifted" ? " (color/description drift)" : ""}`,
    );
    if (!dryRun) {
      gh(
        [
          "label",
          "create",
          expected.name,
          "--color",
          expected.color,
          "--description",
          expected.description,
          "--force",
          ...githubRepoArgs(cwd, configuredRemote(cwd)),
        ],
        cwd,
      );
    }
  }
  return { actions, ok: true };
}
