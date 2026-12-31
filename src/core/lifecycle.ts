import {
  parseAcceptanceCriteriaBlock,
  type AcceptanceCriteriaInspection,
} from "./acceptance-criteria.js";
import { isRecord } from "./json-util.js";
import { ghApiJson, ghApiMutation } from "./github-cli.js";
import {
  FACTORY_LIFECYCLE_LABELS,
  type FactoryConfig,
  type FactoryLifecycleLabel,
} from "./config.js";
import { FactoryError } from "./errors.js";
import {
  continuedIssueOwnershipClaim,
  recordIssueOwnershipClaim,
  type IssueClaimMode,
  type IssueOwnershipClaimResult,
} from "./issue-ownership.js";
import { fetchIssueComments, type IssueComment } from "./issue-comments.js";
import { evaluateIssueReadyBinding, type IssueReadyBindingStatus } from "./issue-ready-binding.js";

export const FACTORY_READY_LABEL = "factory:ready";
export const LIFECYCLE_LABELS = FACTORY_LIFECYCLE_LABELS;
export type LifecycleLabel = FactoryLifecycleLabel;

export interface IssueMetadata {
  number: number;
  title: string;
  body?: string;
  labels: string[];
  updatedAt?: string;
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
  editedAfterReady?: boolean;
  readyEvent?: LabelEvent;
  readyActor?: string;
  readyActorTrusted?: boolean;
  acceptanceCriteria: AcceptanceCriteriaInspection;
  readySpecBinding?: IssueReadyBindingStatus;
  problems: string[];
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
  if (!isRecord(raw))
    throw new FactoryError("GITHUB_API_ERROR", `invalid issue #${issueNumber} metadata shape`);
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
    ...(typeof raw.updated_at === "string" && raw.updated_at ? { updatedAt: raw.updated_at } : {}),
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
    if (!Array.isArray(raw))
      throw new FactoryError("GITHUB_API_ERROR", `invalid event list for issue #${issueNumber}`);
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

export function latestFactoryReadyEvent(events: LabelEvent[]): LabelEvent | undefined {
  const readyEvents = events.filter(
    (event) => event.event === "labeled" && event.label === FACTORY_READY_LABEL,
  );
  readyEvents.sort((left, right) => (left.createdAt ?? "").localeCompare(right.createdAt ?? ""));
  return readyEvents.at(-1);
}

export function inspectIssueLifecycle(
  config: FactoryConfig,
  issue: IssueMetadata,
  events: LabelEvent[],
  eventsIncomplete = false,
  comments: IssueComment[] = [],
  commentsIncomplete = false,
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
  const readyEvent = latestFactoryReadyEvent(events);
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
    }
  }
  if (eventsIncomplete) {
    problems.push(
      "issue event history is incomplete; latest ready-label provenance cannot be proven",
    );
  }
  const readySpecBinding = readyEvent
    ? evaluateIssueReadyBinding({
        config,
        issueNumber: issue.number,
        title: issue.title,
        ...(issue.body !== undefined ? { body: issue.body } : {}),
        ...(readyEvent.createdAt ? { readyEventCreatedAt: readyEvent.createdAt } : {}),
        comments,
        commentsIncomplete,
      })
    : undefined;
  if (readySpecBinding?.problem) problems.push(readySpecBinding.problem);
  const implementationAllowed =
    lifecycleLabels.length === 1 &&
    (state === "factory:ready" || state === "factory:in-progress") &&
    Boolean(readyEvent) &&
    readySpecBinding?.state === "matched" &&
    !eventsIncomplete &&
    !commentsIncomplete;
  if (
    lifecycleLabels.length === 1 &&
    state !== "factory:ready" &&
    state !== "factory:in-progress"
  ) {
    problems.push(`issue lifecycle state '${state}' is not implementation-ready`);
  }
  // Advisory signal only: GitHub bumps updated_at for comments and metadata
  // edits as well as body/title edits, so this hint can never block implementation.
  // A matched binding's server-visible comment time is the reference when available
  // so the approval comment itself does not make the hint permanently noisy.
  const advisoryReference =
    readySpecBinding?.state === "matched"
      ? (readySpecBinding.bindingCommentCreatedAt ??
        readySpecBinding.bindingRecordedAt ??
        readyEvent?.createdAt)
      : readyEvent?.createdAt;
  const editedAfterReady = Boolean(
    advisoryReference &&
    issue.updatedAt &&
    !Number.isNaN(Date.parse(issue.updatedAt)) &&
    !Number.isNaN(Date.parse(advisoryReference)) &&
    Date.parse(issue.updatedAt) > Date.parse(advisoryReference),
  );
  return {
    issue,
    lifecycleLabels,
    ...(state ? { lifecycleState: state } : {}),
    validLifecycleState: lifecycleLabels.length === 1,
    implementationAllowed,
    ...(editedAfterReady ? { editedAfterReady } : {}),
    ...(readyEvent ? { readyEvent } : {}),
    ...(readyEvent?.actorLogin ? { readyActor: readyEvent.actorLogin } : {}),
    ...(readyActorTrusted !== undefined ? { readyActorTrusted } : {}),
    acceptanceCriteria: parseAcceptanceCriteriaBlock(issue.body),
    ...(readySpecBinding ? { readySpecBinding } : {}),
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
  const comments = fetchIssueComments(primaryRoot, issueNumber, config.provider.remote);
  return inspectIssueLifecycle(
    config,
    issue,
    events.events,
    events.incomplete,
    comments.comments,
    comments.incomplete,
  );
}

export function assertIssueImplementationAllowed(
  inspection: IssueLifecycleInspection,
  cliPrefix = "sfactory",
): void {
  if (inspection.implementationAllowed) return;
  throw new FactoryError(
    "ISSUE_LIFECYCLE_REFUSED",
    `issue #${inspection.issue.number} is not approved for implementation: ${inspection.problems.join("; ")}. A human operator must move the issue through the factory specification lifecycle before implementation. Next: refine the specification with the factory-spec workflow, then a human operator must run '${cliPrefix} issue mark-ready ${inspection.issue.number}'; do not mutate lifecycle labels directly.` +
      (inspection.lifecycleState === "factory:failed"
        ? ` A factory:failed issue must be transitioned back to factory:draft with '${cliPrefix} issue transition ${inspection.issue.number} --to factory:draft' before mark-ready can approve it.`
        : ""),
  );
}

function encodePathSegment(value: string): string {
  return encodeURIComponent(value);
}

export interface TransitionIssueLifecycleOptions {
  claimMode?: IssueClaimMode;
}

export interface TransitionIssueLifecycleResult {
  removed: string[];
  added: string;
  claim?: IssueOwnershipClaimResult;
}

export function transitionIssueLifecycle(
  primaryRoot: string,
  issueNumber: number,
  target: LifecycleLabel,
  config: FactoryConfig,
  options: TransitionIssueLifecycleOptions = {},
): TransitionIssueLifecycleResult {
  if (!LIFECYCLE_LABELS.includes(target))
    throw new FactoryError("INVALID_INPUT", `unsupported lifecycle target: ${target}`);
  const issue = fetchIssueMetadata(primaryRoot, issueNumber, config.provider.remote);
  const present = issue.labels.filter((label): label is LifecycleLabel =>
    (LIFECYCLE_LABELS as readonly string[]).includes(label),
  );
  let claim: IssueOwnershipClaimResult | undefined;
  if (target === "factory:in-progress") {
    if (!options.claimMode) {
      throw new FactoryError(
        "INVALID_INPUT",
        "transitioning an issue to factory:in-progress requires an explicit claim mode: fresh, resume, or takeover",
      );
    }
    claim =
      options.claimMode === "resume"
        ? continuedIssueOwnershipClaim(primaryRoot, issueNumber, config, issue.labels)
        : recordIssueOwnershipClaim(
            primaryRoot,
            issueNumber,
            config,
            issue.labels,
            options.claimMode,
          );
  }
  if (!present.includes(target)) {
    ghApiMutation(
      primaryRoot,
      config.provider.remote,
      `issues/${issueNumber}/labels`,
      "POST",
      [`labels[]=${target}`],
      `unable to add lifecycle label '${target}' to issue #${issueNumber}`,
    );
  }
  const removed: string[] = [];
  for (const label of present) {
    if (label === target) continue;
    ghApiMutation(
      primaryRoot,
      config.provider.remote,
      `issues/${issueNumber}/labels/${encodePathSegment(label)}`,
      "DELETE",
      [],
      `unable to remove lifecycle label '${label}' from issue #${issueNumber}`,
    );
    removed.push(label);
  }
  return { removed, added: target, ...(claim ? { claim } : {}) };
}
