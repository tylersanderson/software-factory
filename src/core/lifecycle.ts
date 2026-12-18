import { isRecord } from "./json-util.js";
import { runCommand } from "./git.js";
import { githubApiArgs } from "./github.js";
import {
  FACTORY_LIFECYCLE_LABELS,
  type FactoryConfig,
  type FactoryLifecycleLabel,
} from "./config.js";
import { FactoryError } from "./errors.js";

export const FACTORY_READY_LABEL = "factory:ready";
export const LIFECYCLE_LABELS = FACTORY_LIFECYCLE_LABELS;
export type LifecycleLabel = FactoryLifecycleLabel;

export interface IssueMetadata {
  number: number;
  title: string;
  body?: string;
  labels: string[];
}

export interface LabelEvent {
  event: string;
  label?: string;
  actorLogin?: string;
  createdAt?: string;
}

export interface IssueLifecycleInspection {
  issue: IssueMetadata;
  lifecycleLabels: LifecycleLabel[];
  lifecycleState?: LifecycleLabel;
  validLifecycleState: boolean;
  implementationAllowed: boolean;
  readyEvent?: LabelEvent;
  readyActor?: string;
  readyActorTrusted?: boolean;
  problems: string[];
}

function ghApiArgs(primaryRoot: string, remote: string, endpointSuffix: string): string[] {
  const args = githubApiArgs(primaryRoot, remote, endpointSuffix);
  if (!args) throw new Error("unable to resolve a safe GitHub repository target");
  return ["api", ...args];
}

function ghApiJson(
  primaryRoot: string,
  remote: string,
  endpointSuffix: string,
  context: string,
): unknown {
  const result = runCommand("gh", ghApiArgs(primaryRoot, remote, endpointSuffix), primaryRoot, {
    allowFailure: true,
  });
  if (!result.ok || !result.stdout.trim()) {
    throw new Error(`unable to load ${context} through the GitHub API`);
  }
  try {
    return JSON.parse(result.stdout) as unknown;
  } catch (error) {
    throw new Error(`unable to parse ${context} returned by the GitHub API`, { cause: error });
  }
}

export function fetchIssueMetadata(
  primaryRoot: string,
  issueNumber: number,
  remote: string,
): IssueMetadata {
  const raw = ghApiJson(
    primaryRoot,
    remote,
    `issues/${issueNumber}`,
    `issue #${issueNumber} metadata`,
  );
  if (!isRecord(raw)) throw new Error(`invalid issue #${issueNumber} metadata shape`);
  const labels = Array.isArray(raw.labels)
    ? raw.labels.flatMap((label) => {
        if (typeof label === "string") return [label];
        if (isRecord(label) && typeof label.name === "string") return [label.name];
        return [];
      })
    : [];
  return {
    number: issueNumber,
    title: typeof raw.title === "string" ? raw.title : "",
    ...(typeof raw.body === "string" && raw.body ? { body: raw.body } : {}),
    labels,
  };
}

export function fetchIssueLabelEvents(
  primaryRoot: string,
  issueNumber: number,
  remote: string,
): { events: LabelEvent[]; incomplete: boolean } {
  const events: LabelEvent[] = [];
  let incomplete = false;
  for (let page = 1; page <= 100; page++) {
    const raw = ghApiJson(
      primaryRoot,
      remote,
      `issues/${issueNumber}/events?per_page=100&page=${page}`,
      `label events for issue #${issueNumber}`,
    );
    if (!Array.isArray(raw)) throw new Error(`invalid event list for issue #${issueNumber}`);
    for (const item of raw) {
      if (!isRecord(item)) continue;
      const label =
        isRecord(item.label) && typeof item.label.name === "string" ? item.label.name : undefined;
      const actor =
        isRecord(item.actor) && typeof item.actor.login === "string" ? item.actor.login : undefined;
      events.push({
        event: typeof item.event === "string" ? item.event : "",
        ...(label ? { label } : {}),
        ...(actor ? { actorLogin: actor } : {}),
        ...(typeof item.created_at === "string" ? { createdAt: item.created_at } : {}),
      });
    }
    if (raw.length < 100) break;
    if (page === 100) incomplete = true;
  }
  return { events, incomplete };
}

export function inspectIssueLifecycle(
  config: FactoryConfig,
  issue: IssueMetadata,
  events: LabelEvent[],
  eventsIncomplete = false,
): IssueLifecycleInspection {
  const lifecycleLabels = issue.labels.filter((label): label is LifecycleLabel =>
    (LIFECYCLE_LABELS as readonly string[]).includes(label),
  );
  const problems: string[] = [];
  const state = lifecycleLabels[0];
  if (lifecycleLabels.length !== 1) {
    problems.push(
      lifecycleLabels.length === 0
        ? "issue has no lifecycle label"
        : `issue has multiple lifecycle labels: ${lifecycleLabels.join(", ")}`,
    );
  }
  const readyEvents = events.filter(
    (event) => event.event === "labeled" && event.label === FACTORY_READY_LABEL,
  );
  readyEvents.sort((left, right) => (left.createdAt ?? "").localeCompare(right.createdAt ?? ""));
  const readyEvent = readyEvents.at(-1);
  if (!readyEvent) problems.push("no recorded factory:ready labeling event exists");
  let readyActorTrusted: boolean | undefined;
  if (readyEvent) {
    if (config.security.readyApprovers.length === 0) {
      readyActorTrusted = undefined;
    } else {
      readyActorTrusted = Boolean(
        readyEvent.actorLogin &&
        config.security.readyApprovers.some(
          (login) => login.toLowerCase() === readyEvent.actorLogin!.toLowerCase(),
        ),
      );
      if (!readyActorTrusted) {
        problems.push(
          readyEvent.actorLogin
            ? `factory:ready actor ${readyEvent.actorLogin} is not in security.readyApprovers`
            : "factory:ready labeling event has no actor provenance",
        );
      }
    }
  }
  if (eventsIncomplete) {
    problems.push(
      "issue event history is incomplete; latest ready-label provenance cannot be proven",
    );
  }
  const implementationAllowed =
    lifecycleLabels.length === 1 &&
    (state === "factory:ready" || state === "factory:in-progress") &&
    Boolean(readyEvent) &&
    readyActorTrusted !== false &&
    !eventsIncomplete;
  if (
    lifecycleLabels.length === 1 &&
    state !== "factory:ready" &&
    state !== "factory:in-progress"
  ) {
    problems.push(`issue lifecycle state '${state}' is not implementation-ready`);
  }
  return {
    issue,
    lifecycleLabels,
    ...(state ? { lifecycleState: state } : {}),
    validLifecycleState: lifecycleLabels.length === 1,
    implementationAllowed,
    ...(readyEvent ? { readyEvent } : {}),
    ...(readyEvent?.actorLogin ? { readyActor: readyEvent.actorLogin } : {}),
    ...(readyActorTrusted !== undefined ? { readyActorTrusted } : {}),
    problems,
  };
}

export function loadIssueLifecycleInspection(
  primaryRoot: string,
  issueNumber: number,
  config: FactoryConfig,
): IssueLifecycleInspection {
  const issue = fetchIssueMetadata(primaryRoot, issueNumber, config.provider.remote);
  const events = fetchIssueLabelEvents(primaryRoot, issueNumber, config.provider.remote);
  return inspectIssueLifecycle(config, issue, events.events, events.incomplete);
}

export function assertIssueImplementationAllowed(inspection: IssueLifecycleInspection): void {
  if (inspection.implementationAllowed) return;
  throw new FactoryError(
    "ISSUE_LIFECYCLE_REFUSED",
    `issue #${inspection.issue.number} is not approved for implementation: ${inspection.problems.join("; ")}. A human operator must move the issue through the factory specification lifecycle before implementation.`,
  );
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value);
}

export function transitionIssueLifecycle(
  primaryRoot: string,
  issueNumber: number,
  target: LifecycleLabel,
  config: FactoryConfig,
): { removed: string[]; added: string } {
  if (!LIFECYCLE_LABELS.includes(target))
    throw new Error(`unsupported lifecycle target: ${target}`);
  const issue = fetchIssueMetadata(primaryRoot, issueNumber, config.provider.remote);
  const present = issue.labels.filter((label): label is LifecycleLabel =>
    (LIFECYCLE_LABELS as readonly string[]).includes(label),
  );
  if (!present.includes(target)) {
    const result = runCommand(
      "gh",
      ghApiArgs(primaryRoot, config.provider.remote, `issues/${issueNumber}/labels`).concat([
        "--method",
        "POST",
        "--field",
        `labels[]=${target}`,
      ]),
      primaryRoot,
      { allowFailure: true },
    );
    if (!result.ok)
      throw new Error(`unable to add lifecycle label '${target}' to issue #${issueNumber}`);
  }
  const removed: string[] = [];
  for (const label of present) {
    if (label === target) continue;
    const result = runCommand(
      "gh",
      ghApiArgs(
        primaryRoot,
        config.provider.remote,
        `issues/${issueNumber}/labels/${encodePathSegment(label)}`,
      ).concat(["--method", "DELETE"]),
      primaryRoot,
      { allowFailure: true },
    );
    if (!result.ok)
      throw new Error(`unable to remove lifecycle label '${label}' from issue #${issueNumber}`);
    removed.push(label);
  }
  return { removed, added: target };
}
