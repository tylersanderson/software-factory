# CLI reference

`sfactory` is a Node CLI. It writes human output to stdout, fatal diagnostics to stderr, and uses a nonzero exit status for failure. `--json` is available where shown below. Successful JSON payloads include `schemaVersion: 1` and a stable `type` discriminator. When `--json` is active, fatal errors are written to stderr as a `sfactory.error` JSON envelope rather than mixed into stdout.

If a downstream stdout or stderr pipe closes early, the resulting `EPIPE` is treated as benign downstream closure rather than a command failure: it does not print an unhandled Node exception or change the exit status the command would otherwise have used. Successful commands therefore still exit zero, while commands that fail for independent reasons keep their nonzero result. Other output-stream errors are not swallowed.

Global options:

- `--cwd <path>` — operate on another checkout; commands normalize to the git repository root when possible.
- `-h`, `--help` — print help. Top-level help lists commands; `sfactory <command> --help` or `sfactory help <command>` prints command-specific usage.
- `-v`, `--version` — print package version.

## Installation and maintenance

### `sfactory init [options]`

Creates `.factory/config.json` and installs managed files. Important options:

- `-y`, `--yes` — accept detected defaults noninteractively. It does **not** silently enable optional git hooks, templates, copy rules, or setup commands.
- `--verify-command <command>` — configure the verification gate. Examples: `npm run verify`, `make verify`, `./scripts/verify`.
- `--agents <targets>` — comma-separated `devin,claude,codex,cursor,windsurf,gemini,manual`, or `none` for core CLI only. Interactive init auto-detects installed agent host directories as its default.
- `--agent-hooks` / `--no-agent-hooks`, `--agent-skills` / `--no-agent-skills`, `--agent-instructions` / `--no-agent-instructions` — control integration layers.
- `--skip-package-scripts` — do not add or repair the `"factory": "sfactory"` package script alias. The alias is managed only when `sfactory` is a declared local dependency.
- `--install-git-hooks` / `--no-install-git-hooks` — opt in or out of `.githooks/pre-push` and `core.hooksPath`. The hook is POSIX `sh`; on Windows it relies on the shell bundled with Git for Windows. Enabling checkout-controlled hooks makes PR worktree creation unavailable.
- `--templates` / `--no-templates` — install or omit generic GitHub issue/PR templates.
- `--copy-config` / `--no-copy-config` — opt in or out of the detected `.env.example` copy rule.
- `--setup-commands` / `--no-setup-commands` — opt in or out of detected dependency-install setup.
- `--remote <name>` and `--no-fetch` — configure provider remote and fetch behavior.
- `--install-mode <linked|vendored>` — choose how managed files reach the repository. `linked` installs thin shims that resolve the hook runtime, skill prompts, schema, and context from the installed sfactory package (so `npm install` delivers upgrades); `vendored` copies them into the repository. When the flag is omitted, interactive/`--yes` init auto-selects `linked` for Node projects that already depend on sfactory and `vendored` otherwise.
- `--advanced` — additionally prompt for base branch, PR checkout policy, ready-approval hardening, container isolation, git pre-push hook installation, and install mode. Basic interactive mode intentionally omits the advanced `readyApprovers` hardening prompt.
- `--dry-run` — preview without writing. JSON readiness output for a dry run is limited to gaps knowable from the planned config (not a post-install doctor audit of the currently uninitialized checkout).
- `--force` — overwrite an existing config after backup/review.
- `--json` — emit an `sfactory.init` result envelope; because prompts cannot be represented in automation output, this requires `--yes`.

Interactive init explains the selected install mode, prints high-confidence verification detection and lower-confidence candidates, shows a concise pre-write plan, and offers a final labels-create handoff when `gh` and a GitHub remote are available. High-confidence detection checks package scripts `verify`/`check`/`ci`, Makefile or Justfile `verify:`/`check:`, and `scripts/verify(.sh)`. A `scripts/verify(.sh)` candidate is auto-selected only when it is plausibly executable in the platform shell: on POSIX the file must carry an execute bit, and on Windows extensionless or `.sh` scripts are never auto-selected because cmd.exe cannot invoke them directly. Detection never executes or rewrites candidate scripts; operators can still configure any verification command explicitly. If `--yes` still leaves `verifyCommand` empty, the result includes a prominent `Action required` remediation line. Interactive input that ends early fails with instructions to pass `--yes` plus explicit flags. The written config is minimal: only fields that differ from factory defaults are persisted.

### `sfactory doctor [--json] [--workflow <issue|pr-triage>]`

Checks runtime prerequisites, config validity, verification configuration, managed-file drift, hook files/runtime probes (both benign acceptance and protected-command denial), copy/setup safety, lifecycle/approval/execution security posture, active workflow-option posture, isolation provider availability, PR trust, git hook trust, labels, operation locks, journals, project documentation, editor schema alignment, local config overlay provenance, and Windows UNC/long-path advisories where applicable. Human output is grouped by category: Workflow readiness (when selected), Environment, Configuration, Managed files & hooks, Security posture, and GitHub readiness.

Every check has a four-level severity: `ok`, `info`, `warn`, or `fail`. `info` is advisory context (for example external branch-protection/CI visibility, optional PR-triage configuration before PR workflows are enabled, install-mode adoption hints, or the default empty `readyApprovers` hardening note) and is **not** a warning. `warn` means an actionable readiness/security concern that does not make the CLI unusable. `fail` means a required prerequisite or configuration problem. Every actionable `warn`/`fail` carries a `remediation`; doctor never runs it. Managed-manifest hash drift with unchanged generated files is reported as metadata/hash drift, and well-known non-secret agent connector variables (`SSH_AUTH_SOCK`, `DBUS_SESSION_BUS_ADDRESS`) are reported as `info` separately from secret-like names. `init` readiness gaps (human and `--json`) preserve `remediation`. JSON checks expose `level`, optional `remediation`, and the report includes `summary: { ok, info, warn, fail }`; human output ends with the same counts.

Security posture checks distinguish enforced defaults from explicit risk acceptance. They can report host-mode PR execution, missing or unavailable isolation configuration, permissive PR checkout/setup policy, bridge container networking, and secret-like setup or `verify.passEnv` names. Best-effort GitHub branch-protection visibility is reported as informational unknown/context when inaccessible; it is never treated as proof of external enforcement.

Without `--workflow`, behavior and exit semantics are unchanged: required failures make the exit status `1`, while warnings do not. This unscoped report is intentionally broad because `isolation.provider: "none"` can be correct for a core or issue-only installation.

`--workflow issue` adds an explicit repository-level preflight for issue implementation. It keeps isolation/PR-provider posture out of the blocker set, so an issue-only installation can pass even when dynamic PR verification is not configured. GitHub CLI/label availability required by the issue lifecycle is a workflow blocker. The JSON `workflow` object contains `name`, `ok`, structured `blockers` with remediation, and `notes`; human output prints the same blocker and note details. It remains repository-level only: inspect the target with `sfactory issue inspect <issue>` immediately before claiming it.

`--workflow pr-triage` adds an explicit repository-level preflight for isolated PR triage. In addition to required installation/config failures and GitHub CLI/label prerequisites, blockers include disabled PR checkout, checkout-controlled git hooks, host-mode PR execution, `isolation.provider: "none"`, and an unavailable configured provider. Docker/Podman probing distinguishes a missing client, an inaccessible daemon/service, a missing local image, and an image that cannot be inspected for another reason. An absent image with `isolation.pull: "missing"` is reported as a permitted deferred pull, not as proof that the pull or execution will succeed. A custom runner's availability is not proof of isolation strength. This is not a per-PR trust or approval decision: run `sfactory pr inspect <pr>` for the target PR's author, control-plane classification, exact commits, and approval state.

Workflow preflights run bounded diagnostics only. They do not pull images, start containers, run project or PR verification commands, create worktrees, mutate GitHub state, or change configuration. Provider probing uses version/daemon/image-inspection queries with timeouts and preserves fail-closed PR execution behavior.

Failures — including blockers in a selected workflow — make the exit status `1` in both human and JSON modes. Warnings do not fail unscoped doctor, but they can mean part of the GitHub or PR workflow is unavailable. JSON type: `sfactory.doctor-report`.

### `sfactory sync [--check] [--dry-run] [--force] [--package-scripts] [--fix-schema] [--json]`

Reconciles managed files with `.factory/config.json` and the installed package version. Validation also detects stale managed-manifest content hashes when the corresponding generated files are unchanged and already correct; a mutating sync refreshes `.factory/manifest.json` without treating those correct files as user-modified or rewriting them.

- `--check` reports drift without repair and exits nonzero if changes are needed; when combined with `--fix-schema`, a needed `$schema` correction also counts as pending drift.
- `--dry-run` prints planned actions without writing.
- `--force` deliberately replaces modified managed content after backup.
- `--package-scripts` conservatively merges the `"factory": "sfactory"` script alias into `package.json` when `sfactory` is a declared local dependency. In projects without one it removes only the exact factory-owned bare alias and preserves customized values as conflicts.
- `--fix-schema` explicitly updates the user-owned `.factory/config.json` `$schema` reference after an install-mode transition (backing it up first). Without this flag sync prints/reports a warning but does not mutate project-owned config.
- `--json` emits `sfactory.sync` with `check`, `dryRun`, `changed`, `conflicts`, `actions`, hook `probes`, and schema-fix/warning details.

A mutating sync (no `--check`/`--dry-run`) ends by probing every configured host hook end to end — the host hook file must reference the correct entrypoint for the configured `installMode`, the guard runtime must accept a benign command, and a protected command must produce the host-specific deny encoding. Probe failures print actionable detail to stderr and exit nonzero so broken hook wiring surfaces at sync time rather than in the next agent session. In `linked` mode a probe failure usually means dependencies have not been installed yet; run `npm install` and re-check with `sfactory doctor`.

### `sfactory uninstall [--dry-run] [--force] [--include-config] [--json]`

Removes generated integration while preserving project-owned content. `.factory/config.json` is preserved unless `--include-config` is passed; removed config content is backed up first. Local approval artifacts under `.factory/approvals/` are local operator records and are not treated as generated skill/hook assets. Merged host hook files may remain as structurally empty files because their pre-installation ownership cannot always be proven. Removing the npm dependency/global package is separate. `--json` emits `sfactory.uninstall` with `dryRun`, `keepConfig`, `changed`, `conflicts`, and `actions`.

### `sfactory recover [--force] [--json]`

Inspects an interrupted mutation journal. Without `--force`, prints recovery guidance and exits nonzero when recovery is required. With `--force`, performs conservative repair using forced sync/uninstall semantics and backs up modified content first. `--json` emits `sfactory.recover` with `force`, `status`, journal details, actions, and any changed/conflict lists.

## Issue lifecycle commands

### `sfactory issue inspect <issue-number> [--json] [--view <compact|full>]`

Fetches issue labels, lifecycle events, and comments, then reports:

- title and issue metadata; machine JSON defaults to the `compact` view, which omits `issue.body` so lifecycle/ownership automation does not pay for or accidentally treat unrelated prose as a compact handoff;
- the exact untrusted specification body only when explicitly requested with `--json --view full` (the digest is still always calculated internally from the full current title/body);
- exactly-one lifecycle-label validity;
- current lifecycle state;
- whether implementation is allowed;
- an advisory notice when the issue was edited or commented after the latest verified ready approval evidence (non-blocking because comments and metadata edits also move the timestamp);
- recorded `factory:ready` provenance and its actor;
- the ready specification digest binding state, including the current title/body digest, bound digest, binding comment/author evidence, and `matched`, `missing`, `malformed`, `stale`, `mismatch`, or `unproven` status;
- configured approver enforcement or optional-actor mode;
- shared implementation ownership state (`claimed`, `absent`, `ambiguous`, or `unknown`), legacy unowned in-progress detection, and actor/session continuity;
- whether the matching factory issue worktree exists locally, is registered and usable, and is dirty;
- optional structured acceptance-criteria state: valid blocks report bounded stable `ids` plus bounded `entries` containing `id`, `criterion`, and `verification`; malformed opted-in blocks report warnings, and prose-only bodies report `absent`;
- structured diagnostics when lifecycle, digest-binding, or ownership metadata is missing or inconsistent.

Ownership inspection is read-only. It does not create comments, alter labels, write local continuity mirrors, or mutate worktrees. Additive JSON fields are `view`, `readySpecBinding`, `acceptanceCriteria`, `ownership`, and `worktree`; `readySpecBinding` is omitted when no ready event exists rather than fabricating binding evidence. `view` is `compact` by default and `full` only when explicitly selected. Ownership is coordination metadata only, not readiness approval, author trust, authorization, or merge eligibility. `readySpecBinding` is server-visible integrity evidence, not a signature. Legacy `readyActor`/`readyActorTrusted` fields describe the historical label event; when they differ, the visible author of a current matched binding is the effective approval provenance. Acceptance-criteria warnings are advisory specification metadata and do not change `implementationAllowed`; verification labels in the block are never executed by inspection. See [workflow.md](workflow.md#optional-structured-acceptance-criteria) for the block format and bounds.

JSON type: `sfactory.issue-inspection`. `--view` requires `--json`; human output remains compact lifecycle/ownership text and does not print the specification body.

### `sfactory issue list [--state <lifecycle-label>] [--limit <n>] [--json]`

Lists open issues carrying factory lifecycle labels, with their current lifecycle state. `--state` filters to one lifecycle label (through a server-side `--label` filter); without `--state`, the query is restricted server-side to issues carrying any lifecycle label so non-factory issues cannot crowd them out of the result window. `--limit` caps the number of fetched results (default ordering is GitHub's). An issue carrying multiple lifecycle labels is shown as conflicting in human output; JSON rows preserve the existing `lifecycle` compatibility field and add `lifecycleLabels` plus `lifecycleConflict` so automation can distinguish that invalid state. JSON type: `sfactory.issue-list`.

### `sfactory issue overlap <issue-number> [--json]`

Read-only advisory report that compares the issue's predicted paths with other active factory issues (`factory:ready`, `factory:in-progress`, `factory:in-review`, `factory:needs-human`, `factory:failed`) to help humans sequence work. Each issue contributes optional `factory-retrieval-hints` paths (`hint` evidence) plus, when available, file lists from local issue branches (`branch`, matched by an `issue-<n>` branch name against the preferred base ref) and open PRs that close the issue or use an `issue-<n>` head branch (`pr`). Reported overlaps list the other issue number, lifecycle state, exact normalized paths, evidence sources, and a confidence level per path: `confirmed` (branch/PR evidence on both sides), `likely` (branch/PR evidence on one side, hint on the other), `hint-only` (retrieval hints on both sides, clearly distinct from confirmed overlaps), or `derived` (managed/generated surfaces such as `.factory/`, `.agents/`, `.devin/`, `AGENTS.md`, `dist/`, which are flagged `derivedSurface` and never treated as independent ownership evidence). Missing, malformed, or oversized hint metadata and unavailable branch/PR evidence produce bounded advisory `warnings`; they never fail authorization, block implementation, or cause any text from issue bodies to be executed. The command makes only read requests: it creates no labels, comments, lifecycle transitions, ownership mirrors, approvals, or worktree changes, and its output is not approval or merge evidence. JSON type: `sfactory.issue-overlap`; fields `advisory`, `target`, `overlaps`, `comparedIssues`, and `warnings` are additive and stable.

### `sfactory issue spec-check <issue-number> [--json]`

Read-only advisory lint of the specification contract. It reports findings for missing `Goal`, `Acceptance criteria`, `Affected areas`, `Out of scope`, `Verification`, or `Risk` sections; a body at or beyond the 12,000-character specification budget; more than 7 acceptance criteria (structured `factory-acceptance-criteria` entries when present, otherwise prose list items); an invalid `factory-acceptance-criteria` block; and an invalid `factory-retrieval-hints` block (more than one top-level block, more than 12 affected or test paths, paths over 200 characters, or `maxContextFiles` outside 1–20 / `maxContextTokens` outside 1,000–30,000). Findings are advisory only: the command never mutates labels, comments, or issue content, never executes issue text, and never changes `implementationAllowed` or readiness approval. JSON type: `sfactory.issue-spec-check` with `advisory`, `ok`, and `findings` fields.

### `sfactory issue mark-ready [<issue-number>...] [--edit] [--all-drafts] [--select] [--limit <n>] [--full] [--dry-run] [--json]`

Interactive human-readiness approval. It requires an interactive terminal. `factory:draft` and `factory:needs-human` are initial-approval states; `factory:ready` and `factory:in-progress` are supported for deliberate re-approval when a digest is missing, stale, or mismatched. `factory:in-review` is supported only for legacy migration/specification-binding renewal: the command leaves the lifecycle label unchanged and does not make the issue implementation-eligible again. `factory:failed` is refused with `ISSUE_LIFECYCLE_REFUSED`: a failed issue requires an explicit transition back to `factory:draft` before it can re-enter the readiness lifecycle. Explicit issue numbers are approved immediately without a typed `ready` prompt: each target prints a compact summary (number, title, issue URL, advisory `issue spec-check` warning count), and `--full` additionally displays the complete specification through `$PAGER` (or bounded evidence at the 12,000-character budget) plus the detailed advisory findings. `--all-drafts` marks every eligible open `factory:draft` issue in one run (bounded by `--limit`, excluding issues with conflicting lifecycle labels), and `--select` or a bare invocation lists the open drafts and accepts `all` or specific issue numbers in one prompt. `--dry-run` previews targets, eligibility, and advisory findings without mutating labels or comments; `--json` emits a schema-versioned `sfactory.issue-mark-ready` batch envelope for non-prompt invocations (explicit numbers, `--all-drafts`, and `--dry-run` forms) with per-issue `results` and a `summary`. Multi-issue invocations evaluate each issue independently: one failure does not abort the rest, a final marked/skipped/failed summary is reported, and the command exits non-zero when any target fails. `--edit` writes an explicit issue's body to a temp file, opens it in `$VISUAL`/`$EDITOR` (failing with guidance when neither is set), PATCHes the issue body through the operator's `gh` credentials when the saved text differs, and binds the digest of the final post-edit text after the same re-fetch consistency checks. Before mutation the command re-fetches the title/body and aborts that issue if either changed during review, applies `factory:ready` only for initial-approval states, and writes a marked GitHub issue comment containing a SHA-256 digest of the length-prefixed UTF-8 title/body encoding plus approval and latest-ready-event metadata. It refuses before mutation when event or comment history is incomplete, then reloads GitHub state and fails closed unless exactly one expected lifecycle label, a current matched binding, and the expected implementation-eligibility outcome are confirmed (`true` for ready/in-progress and `false` for in-review). There is no non-interactive flag or supported public API for writing this binding; agents must not use `gh` or API label/comment mutation as a substitute, and the exec guard blocks `sfactory issue mark-ready` invocations (including `npx`, `npm exec`, `pnpm exec`, `yarn`, `bunx`, and `node ... cli.js` launchers) inside guarded agent sessions.

### `sfactory issue transition <issue-number> --to <lifecycle-label> [--claim <fresh|resume|takeover>] [--json]`

Applies deterministic non-readiness lifecycle transitions. `--to` may be `factory:draft`, `factory:in-progress`, `factory:in-review`, `factory:needs-human`, or `factory:failed`. `factory:ready` is refused because readiness belongs to the interactive human approval flow; `factory:draft` is permitted because sending work back to the specification state only narrows automation eligibility. The command adds the target before removing other lifecycle labels so a partial failure preferentially leaves visibly invalid multi-label state rather than silently unlabeled work. JSON type: `sfactory.issue-transition`.

Moving to `factory:in-progress` requires `--claim`; other lifecycle targets reject it. `fresh` records a new owner only when ownership is absent and the issue is not a legacy unowned in-progress issue. `resume` continues the newest shared claim only when its actor/session continuity matches this `gh` actor and checkout; it writes no new ownership comment. `takeover` is the explicit handoff mode for legacy, different-owner, or reviewed ambiguous ownership and records a new owner. Fresh and takeover write a marked GitHub issue comment and a gitignored local continuity mirror, then reload the shared comments and fail if another ownership record is newer. Ownership refusals use `ISSUE_OWNERSHIP_REFUSED`. See [workflow.md](workflow.md#issue-ownership-and-explicit-handoff) for recovery and race/visibility limits.

## Worktree commands

Issue worktrees are targeted by default; pass `--pr` to target PR worktrees instead. Issue-only flags (`--reuse-branch`, `--delete-branch`) are rejected together with `--pr`.

### Issue worktrees

- `worktree create <issue-number> [slug] [prefix] [--json] [--no-fetch] [--reuse-branch]`
- `worktree clean <issue-number> [--dry-run] [--force] [--if-exists] [--delete-branch] [--json]`
- `worktree status <issue-number> [--json]`
- `worktree repair <issue-number> [--json]`
- `worktree verify <issue-number> [--json]`

`--no-fetch` skips only the git fetch for the base ref; it does not skip the issue metadata, strict lifecycle validation, or ownership checks required in strict mode. Explicit slug and prefix values are branch-naming inputs, not authorization or readiness evidence. `create` uses GitHub issue metadata when available. In the default strict lifecycle mode it mechanically validates implementation eligibility and requires a recorded ownership claim whose continuity matches this actor/checkout before creation; an unclaimed eligible issue must first use `issue transition ... --claim fresh`. Offline issue worktree creation without GitHub metadata requires a repository deliberately configured for advisory lifecycle mode. In advisory mode it remains a git-layout primitive and can create a local worktree from explicit/fallback slug data when metadata is unavailable. For strict mode, use the supported GitHub-backed issue workflow; do not weaken lifecycle policy to get past a validation error. Existing canonical worktrees are reused through git registration and factory preparation provenance, with strict-mode ownership validation before reuse; current title/type metadata names new branches but does not make a valid existing branch stale merely because it changed. Existing canonical branches fail closed unless `--reuse-branch` is deliberate. Cleanup does not delete branches unless `--delete-branch` is passed. `--dry-run` performs the same existence, worktree-registration/branch-ownership, dirty-worktree, and unmerged-branch validation but does not remove the worktree, delete the branch, or delete preparation state; the result uses `status: "planned"` plus `plannedActions` and, when branch deletion would occur, `wouldDeleteBranch`. JSON types: `sfactory.worktree-result` (`create`/`clean`), `sfactory.worktree-status` (`status`), and `sfactory.worktree-repair` (`repair`).

`worktree verify` runs verification in the trusted issue worktree on the host. Without `pathScopes`, it runs the configured root `verifyCommand` exactly as before. With `pathScopes`, it selects scopes from the committed branch diff plus non-ignored working-tree changes using the documented longest-prefix rule, runs each selected scope once, and uses the root command only when no scope matches. It is for issue worktrees, not PR-controlled code. JSON type: `sfactory.worktree-verification`; scoped output uses a `pathScopes` evidence object instead of the single `execution` object, and failed gates use `VERIFICATION_FAILED`. The verification report is the single bounded stdout/stderr evidence emission; the fatal error retains the outcome and command without repeating those tails.

`worktree status` JSON also includes an additive `diagnostics` array of `{ code, severity, message, remediation? }` entries; `issues` and `warnings` remain the same message strings. Remediation text is operator guidance only (never executed) and uses the plain `sfactory` command form. See the diagnostic table in [troubleshooting.md](troubleshooting.md#worktree-status-diagnostics).

`worktree status` and `worktree list` report local git and preparation state only. They do not read or prove shared issue ownership; use `issue inspect` before reusing implementation work.

### PR worktrees

- `worktree create --pr <pr-number> [--json] [--no-fetch]`
- `worktree clean --pr <pr-number> [--dry-run] [--force] [--if-exists] [--json]`
- `worktree status --pr <pr-number> [--json]`
- `worktree repair --pr <pr-number> [--json]`

PR checkout uses paginated GitHub REST metadata. It is governed by complete author-login trust matched case-insensitively, rename-aware control-plane detection, complete changed-file metadata, approval artifacts, safe hook-path validation, and exact head/base commit matching. If a PR head or base changes after approval, approval no longer applies. Existing worktrees whose checked-out commit no longer matches the PR head fail closed rather than being silently reused.

Untrusted-author and control-plane exceptions require a human operator to write a digest-verified escalation record with `sfactory pr request-approval` and then create a local approval artifact interactively with `sfactory pr approve`. `pr approve` refuses without a matching fresh escalation record. There are no command-line bypass flags.

`worktree.prSetup` is separate. `never` is absolute; approval does not turn setup on. When setup is enabled, PR-controlled setup uses the configured isolation provider when `security.prExecutionMode` is `isolated`.

### `worktree list [--json]`

Lists all active factory issue and PR worktrees: kind, number, path, branch, dirty state, suggested port, and preparation/drift status. JSON type: `sfactory.worktree-list`.

### Maintenance

`worktree prune [--json]` inspects and removes orphaned factory worktree registrations. JSON type: `sfactory.worktree-prune`.

## PR inspection, approval, and execution

### `sfactory pr inspect <pr-number> [--json] [--detail <full|compact>]`

Reports server-side PR metadata and deterministic classification without executing PR-controlled code:

- author and trust decision;
- head/base refs and exact commit IDs;
- changed file count, completeness, and rename-aware paths;
- control-plane paths, partitioned into `ci-and-agent`, `build-and-dependency`, and `repo-config` categories so reviewers can focus on the most execution-relevant changes first;
- configured and deterministic high-risk/execution-sensitive classification;
- required approval exceptions, whether a satisfying local artifact exists for the exact head/base commits, whether a matching fresh escalation record exists under `.factory/escalations/` when exceptions are required (the typed `approval.escalation` object reports `matched`, an optional `recordPath`, and bounded `problems`), and an additive best-effort `headBaseMismatch` diagnostic when approval is otherwise unsatisfied and a scanned same-repository/same-PR artifact is bound to different commits;
- independent review evidence status: composite `missing`, `fresh`, or `stale` relative to the current PR head, locally computable merge-base, repository, spec-issue link, review kind, integration merge tuple, and pinned feature-evidence chain.

When approval is missing, human output ends with the exact next command (`sfactory pr request-approval <n>` when no matching fresh escalation record exists, otherwise `sfactory pr approve <n>`, each with the project-specific CLI prefix). Missing or stale review evidence is a warning when `review.required` is true; it never blocks inspection, approval, checkout, verification, or merge commands owned outside the factory. JSON type: `sfactory.pr-inspection`.

`--detail` requires `--json` and is additive JSON output control. The default `full` detail (also selected explicitly with `--detail full`) emits `detail: "full"` and preserves the complete changed-file rows and classification arrays. `--detail compact` removes the complete `files` array and emits `detail: "compact"`, exact total `fileCount` when the server provides it (`null` rather than a misleading prefix count when incomplete metadata makes the total unknown), `observedFileCount`, exact `filesIncomplete`, a bounded prioritized `relevantPaths` sample with `relevantPathsOmitted`, and bounded control-plane/risk path samples with counts over the fetched metadata (known-prefix counts rather than proven totals when `filesIncomplete` is true). Control-plane, execution-sensitive, risk, trust, approval, review, head/base, and completeness classification still use the complete server metadata internally; compact output never changes those decisions. Compact relevant paths prioritize control-plane, execution-sensitive, and high-risk paths before other changed paths. Use full detail whenever a complete file inventory or exact complete path list is required. The typed `review` object contains `required`, composite `status`, `warning`, optional `mergeBaseOid`, optional evidence path/record, bounded problems, and nested `feature`/`integration` scope objects. `integration.required` means integration-scoped evidence is needed because the head is a proven base-branch integration merge and no exact full-feature review covers that merge head; when it is true, the `feature` scope describes the pinned pre-integration feature-evidence chain. When a proven base-branch integration merge still needs scoped evidence, human output prints separate feature and integration lines so a missing feature chain is distinguishable from missing or stale integration evidence. Use this before `pr approve` or `worktree create --pr` when risk is uncertain.

Review freshness compares local evidence in the trusted primary checkout with the exact server-side head and the locally computed `git merge-base` of the PR base/head commits. If those objects are unavailable locally, freshness cannot be proven and matching head evidence is stale rather than trusted. For integration merges, exact full-feature evidence for the merge head/merge-base is sufficient because it covers the complete semantic diff including integration adaptations. Otherwise the exact integration record must match the merge commit's two parents, the upstream commit must be an ancestor of the current base, and the chained terminal feature evidence must exactly match the head and fixed point pinned in the integration records. The spec issue is read only from closing keywords such as `Closes #123` or `Closes: #123` in the server-side PR body. Records in PR-controlled files are never authority.

When server metadata shows the PR is merged, inspection also attempts read-only issue-worktree cleanup guidance. The factory issue number is inferred from the deterministic `<type>/issue-<number>-<slug>` head branch. Guidance is emitted only when a registered issue worktree for that number is on the same branch and its exact head commit equals the merged PR head commit; unmerged PRs, closed-unmerged PRs, mismatched or moved branches, unregistered worktrees, unreadable worktrees, and dirty worktrees produce no delete guidance. The optional `cleanupGuidance` object contains the issue number, worktree path, branch, exact head SHA, `plannedActions`, `wouldDeleteBranch`, and an operator-only `command`. That command always includes `--dry-run` (and may include `--force` when local ancestry cannot prove the exact merged head, such as after a squash merge or before the local base ref is updated); it is never executed by inspection, and no non-dry-run cleanup command is suggested.

### `sfactory pr record-review --issue <issue-number> --head <sha> --merge-base <sha> --standards-findings <n> --spec-findings <n> [--critical-findings <n> --high-findings <n> --medium-findings <n> --low-findings <n>] [--kind <feature|integration>] [--first-parent <sha> --upstream <sha> --feature-head <sha> --feature-merge-base <sha>] [--json]`

Records structured independent-review workflow evidence for the exact reviewed head, merge-base, spec issue, review kind, finding counts by Standards/Spec axis, per-severity finding counts, configured review skill, and package version. The record is written under `.factory/reviews/` in the trusted primary checkout, outside `.factory/approvals/`; it contains counts and commit identifiers rather than finding prose or diff content. JSON type: `sfactory.pr-review-evidence-record`.

When `--standards-findings + --spec-findings` is non-zero, all four severity flags (`--critical-findings`, `--high-findings`, `--medium-findings`, `--low-findings`) are required and must sum to that total; when the total is zero the flags may be omitted (they default to zero) and non-zero values are rejected. Fresh schema v3 evidence with unresolved `critical` or `high` findings makes `sfactory pr merge-readiness` report the `review-blocking-findings` blocker; `medium` and `low` findings alone do not block. `pr inspect` and `pr merge-readiness` expose additive `severitySummary`/`severityCounts`/`blockingFindings` fields for schema v3 evidence.

New records use review-evidence schema v3. The default `--kind feature` covers the semantic feature diff and needs no extra commit tuple. `--kind integration` covers one exact two-parent base-branch integration merge and requires all four integration commit flags: `--first-parent` is the merge commit's immediate first parent, `--upstream` is the exact upstream/base commit incorporated (normally its second parent), `--feature-head` is the terminal feature-reviewed head the chain relies on, and `--feature-merge-base` is that feature review's fixed point. For a first integration the first parent and feature head are normally identical; repeated integrations chain through the prior integration head while preserving the same terminal feature tuple. For a routine base-branch integration merge, the evidence merge-base must equal the incorporated upstream commit. Schema v1 and v2 records written before this change remain readable as legacy feature/integration reviews without synthesized severity counts; older sfactory binaries fail closed on schema v3 records, so mixed-version environments should upgrade before relying on severity evidence.

This evidence is not a human approval artifact, not a substitute for `sfactory pr approve`, not authorization, and not merge eligibility. Agents must not treat a self-written record as independent approval. Use the `factory-review` workflow to produce the review and invoke this command only for the final reviewed head and final unresolved finding counts. Never hand-write or edit files under `.factory/reviews/`.

### `sfactory pr request-approval <pr-number> [--json]`

Interactive operator command. It requires a terminal and writes the prerequisite escalation record for a PR that requires approval exceptions. The command inspects current PR metadata and, when required exceptions exist, writes a digest-verified record under `.factory/escalations/` in the trusted primary checkout binding the repository, PR number, exact head/base commits, the required exception kinds, request time, and best-effort local `gh` actor. Records are owner-only files written atomically, refuse symlinked containment paths, expire 24 hours after their recorded request time, and must be renewed after expiry or any head/base movement. When no exceptions are required the command reports that no record is needed. JSON type: `sfactory.pr-escalation-record`.

### `sfactory pr approve <pr-number>`

Interactive operator command. It requires a terminal, displays the same inspection evidence, and asks the operator to select required exception kinds. Before writing anything it enforces the ordering gate: it refuses with `PR_APPROVAL_REQUIRED` unless a valid, fresh (within TTL), digest-verified escalation record exists under `.factory/escalations/` matching the exact `(repository, prNumber, headRefOid, baseRefOid)` and covering every selected exception kind. Run `sfactory pr request-approval <pr-number>` first after reviewing the exact head/base commits. It then writes a local artifact under `.factory/approvals/` binding the repository, PR number, exact head/base commits, exception kinds, approval time, and best-effort local `gh` actor. Artifacts expire 7 days after their recorded approval time, are only trusted when owner-only permissions and a digest-matching filename are intact, and are never read through symlinked paths.

Artifacts are local integrity-checked records, not cryptographic portable proof. Anyone with local write access can alter them; agents must never create or edit them. A head/base change invalidates them.

### `sfactory pr approvals list [--json]`

Lists local approval artifacts under `.factory/approvals/` with their PR numbers, exception kinds, bound commits, and approval times. JSON type: `sfactory.pr-approval-list`.

### `sfactory pr approvals revoke <pr-number> [--json]`

Deletes the local approval artifact for a PR. The artifact is a local record, so revocation is a local operation; in-flight worktrees already created are not removed. JSON type: `sfactory.pr-approval-revoke`.

### `sfactory pr approvals prune [--dry-run] [--include-malformed] [--json]`

Removes expired approval artifacts (older than their 7-day validity window). `--dry-run` reports what would be removed, and `--include-malformed` also removes malformed or digest-mismatched artifact files after explicit operator choice. JSON type: `sfactory.pr-approvals-prune` with per-artifact action details. Doctor points expired-artifact hygiene findings at this command.

### `sfactory pr escalations list [--json]`

Lists local escalation records under `.factory/escalations/` with their PR numbers, exception kinds, bound head/base commits, request times, and expiry status against the 24-hour record TTL. Listing refuses symlinked `.factory/escalations/` containment rather than following it; malformed or symlinked entries are reported as malformed rows instead of failing the whole listing. The command is read-only: expired records are already self-pruned on `pr request-approval` renewal, and `sfactory doctor` reports escalation store hygiene. JSON type: `sfactory.pr-escalation-list`.

### `sfactory pr verify <pr-number> [--json]`

Creates or safely reuses the PR worktree and runs verification for that PR. Without `pathScopes`, this is the configured root `verifyCommand`. With `pathScopes`, server changed-file metadata selects scopes by the same longest-prefix rule (falling back to the root command when no scope matches or metadata is incomplete), and every selected scope still executes through the same isolation policy. Scoped JSON evidence includes `filesIncomplete` when metadata was incomplete; `changedFiles` then contains the known prefix of server metadata rather than claiming complete coverage. With the default `security.prExecutionMode: "isolated"`, execution requires configured Docker/Podman/custom isolation. `host` mode is explicit unsafe compatibility configuration; for `any-author` projects it additionally requires a valid `untrusted` approval artifact when the PR author is not trusted. JSON includes exact PR head/base commit SHAs tied to the evidence plus `worktreeHeadBefore`, `worktreeHeadAfter` when readable, boolean `stableHead`, and boolean `workingTreeClean`; nonzero/timeout results fail with `VERIFICATION_FAILED`, as does a command that changes the worktree HEAD, mutates tracked files, or creates new non-ignored files in the host worktree. The verification report is the single bounded stdout/stderr evidence emission; the fatal error retains the outcome and command without repeating those tails. Dirty existing PR worktrees are refused rather than reused. JSON type: `sfactory.pr-verification`.

### `sfactory pr watch <pr-number> [--json] [--detail <full|compact>] [--timeout-seconds <n>] [--interval-seconds <n>]`

Watches GitHub Actions workflow runs/jobs and required status-check metadata for the exact PR head SHA resolved when the command starts. This is hosted CI status inspection only; it is distinct from `pr verify`, which means isolated local verification of untrusted PR-controlled code. The command is read-only: it never reruns or cancels workflows, mutates labels, mutates the PR, or merges.

The watcher reads all GitHub Actions jobs visible for that exact head SHA through the GitHub REST API. It also reads required status/check contexts that apply to the PR base branch from active rulesets (`rules/branches/<base>`) and classic branch protection, then matches those contexts to check-run or commit-status metadata on the exact head SHA. Each poll uses `gh api` with argument arrays. Job rows preserve the workflow name, job name, normalized state/conclusion, `runId`, `jobId`, and URL needed for follow-up log inspection. If a workflow run has not yet created jobs, the workflow run itself is reported as a jobless check row with no `jobId`.

`queued`, `pending`/`requested`/`waiting`, and `in_progress` are active states. `completed` is terminal and exposes GitHub conclusions including `success`, `failure`, `cancelled`, `skipped`, `neutral`, `timed_out`, `action_required`, `startup_failure`, and `stale`; unknown values become `indeterminate`. A mix of successful and skipped jobs is successful because the skipped jobs did execute their workflow condition normally; an all-skipped run is not successful verification evidence. Pagination that cannot be proven complete makes an otherwise successful result indeterminate.

Required-check rows are additive metadata with `context`, `provider`, `providerInspectable`, `status`, `conclusion`, and optional `url`. `provider` is `github-actions`, `external`, or `unknown`; a required row whose evidence has not appeared yet has `status: "missing"`. Required-check names and URLs are metadata only. The watcher never fetches or executes third-party check logs and never reruns external checks.

Overall success is deliberately stricter than Actions success. A required context contributes its own terminal result only when it can be matched to an inspectable GitHub Actions check on the same head. Any required non-Actions context, unknown/uninspectable provider, missing required evidence, unreadable required-check source, or incomplete required-check/rules/check-run/status pagination prevents `conclusion: "success"` and produces `indeterminate` once the watch is terminal. This means even a required external check reporting failure or success does not become merge-green evidence for this Actions-oriented watcher; the individual row still preserves the reported status/conclusion as metadata. Actions-only success remains possible when no such external, unknown, missing, or incomplete required context exists.

If the first snapshot is complete but empty, the watcher gives GitHub up to 30 seconds from the start of polling to schedule runs for the pinned SHA, bounded by the overall timeout. Once a run or job is visible, normal handling applies immediately and the overall timeout does not restart. If checks remain absent, the result is `status: "missing", conclusion: "indeterminate"`: `timedOut` is `false` when the startup grace expires first and `true` when the overall timeout is reached first or both deadlines coincide. If the overall timeout expires while checks are active, the last observed status is preserved with `timedOut: true` and `conclusion: "indeterminate"`.

The command exits zero only when every visible relevant job is terminal and the aggregate conclusion is `success`. Failed, cancelled, skipped-only, missing, indeterminate, and timed-out terminal reports exit nonzero but still print the typed report payload to stdout (including with `--json`); fatal usage or GitHub API errors use the normal stderr error contract.

If the PR is already merged when a successful watch completes, the output includes the same optional read-only `cleanupGuidance` object documented for `pr inspect`. The watcher only computes a dry-run preview; it never removes the issue worktree, deletes the branch, mutates labels, or performs cleanup automatically.

Defaults are `--timeout-seconds 900` and `--interval-seconds 15`. Both must be positive integers; timeout is capped at 3600 seconds and interval at 300 seconds. The first poll happens immediately. Later polls wait the requested interval after the previous read, except that the final sleep can be shorter to make a last read at the startup or overall deadline. The deadlines limit polling waits, not the duration of an in-flight GitHub request. Each poll reads the run list plus job lists for visible runs and the required-check metadata described above, so the conservative default interval is part of the API-rate-limit posture for repositories with many workflows or required checks.

`--detail` requires `--json` and is additive JSON output control. The default `full` detail (also selected explicitly with `--detail full`) emits `detail: "full"` and preserves the complete `checks` and `requiredChecks` rows. `--detail compact` emits `detail: "compact"` with observed-row `checkCount`/`requiredCheckCount` (proven totals only when the corresponding incomplete flag is false), exact `checksIncomplete`/`requiredChecksIncomplete`, prioritized bounded `checks`/`requiredChecks` samples, `omittedCheckCount`/`omittedRequiredCheckCount`, and fixed-count summaries by status, conclusion, provider, and provider inspectability. Failing or otherwise non-success terminal rows, active rows, missing required rows, and external/unknown/uninspectable required rows are prioritized ahead of successful rows. Exact-head `headSha` is never compacted away. Use full detail when a complete check inventory is required or when a needed run/job row is absent from the bounded compact sample; nonzero omitted counts mean the sample is not complete.

JSON type: `sfactory.pr-watch`. Full-detail envelope shape:

```json
{
  "schemaVersion": 1,
  "type": "sfactory.pr-watch",
  "detail": "full",
  "pr": 35,
  "headSha": "0000000000000000000000000000000000000000",
  "status": "completed",
  "conclusion": "failure",
  "timedOut": false,
  "elapsedSeconds": 531,
  "checksIncomplete": false,
  "requiredChecksIncomplete": false,
  "requiredChecks": [
    {
      "context": "verify-complete",
      "provider": "github-actions",
      "providerInspectable": true,
      "status": "completed",
      "conclusion": "success",
      "url": "https://github.com/example/repo/actions/runs/123/job/789"
    }
  ],
  "checks": [
    {
      "name": "windows-latest / Node 24",
      "workflowName": "CI",
      "status": "completed",
      "conclusion": "failure",
      "runId": 123,
      "jobId": 456,
      "url": "https://github.com/example/repo/actions/runs/123/job/456"
    }
  ]
}
```

`status` is one of `queued`, `pending`, `in_progress`, `completed`, `missing`, or `unknown`. `conclusion` is null while active; otherwise it is one of the documented conclusion strings. `elapsedSeconds` measures time from the first poll, including API reads and sleeps, rounded to milliseconds. `jobId` is omitted only for a jobless workflow-run row; malformed job entries without a positive numeric ID fail closed. `url` is omitted when GitHub does not provide one. `requiredChecks` and `requiredChecksIncomplete` are additive schema-versioned envelope fields; required-row `status` uses the same normalization as job rows plus `missing` for a required context with no same-head evidence.

`cleanupGuidance` is optional and additive to the schema-versioned envelope. When present it has this shape:

```json
{
  "issue": 38,
  "worktreePath": "/path/to/repo-wt-38",
  "branch": "feat/issue-38-example",
  "headSha": "0000000000000000000000000000000000000000",
  "command": "sfactory worktree clean 38 --dry-run --delete-branch",
  "dryRun": true,
  "operatorMustRun": true,
  "wouldDeleteBranch": "feat/issue-38-example",
  "plannedActions": [
    "remove git worktree /path/to/repo-wt-38",
    "remove factory preparation state",
    "delete local branch feat/issue-38-example with -d"
  ]
}
```

The command string is operator guidance, not a request for automation to execute it. It always includes `--dry-run`; callers must not treat the presence of `wouldDeleteBranch` as cleanup having occurred.

### `sfactory pr merge-readiness <pr-number> [--json]`

Reports a read-only one-shot merge-readiness summary pinned to the exact PR head/base metadata read when the command starts. It combines the same server-side inspection evidence used by `pr inspect` — including local approval matching and independent-review workflow evidence — with a single GitHub Actions/required-check sample using the `pr watch` conservative classification rules, configured isolation availability, effective risk classification, and visible factory-issue lifecycle/specification-binding linkage. After collecting that evidence, it reads the pinned PR metadata again; if the pinned fields changed or cannot be confirmed, the result is `indeterminate` rather than mixed-generation evidence. When exactly one linked factory issue is visible, it also performs a lightweight post-collection issue-metadata confirmation. That check compares only metadata needed to detect a changed issue generation (title, body, labels, and `updated_at`) and never prints issue or comment bodies. It does **not** poll until checks finish, rerun workflows, read GitHub pull-request review/CODEOWNERS approval state, execute PR-controlled code, create approvals, mutate labels or worktrees, or merge. Required-check branch protection/ruleset metadata is read only through the same bounded best-effort evidence path as `pr watch`; external enforcement remains authoritative and is not locally proven.

The command is a summary, not a merge instruction. Human output and help text state this explicitly. Status `ready` means only "no factory-visible blocker in this snapshot"; it is not proof that merging is safe, not human approval, and not permission to automate a merge. Human review, external branch protection, CODEOWNERS policy, and the human-only merge boundary remain authoritative.

Status is computed deterministically from the same snapshot inputs:

- `blocked` — at least one blocker reason exists, such as a closed/merged PR, a missing required control-plane/untrusted-author approval, an approval artifact bound to a different head/base commit, failing Actions checks, or a visible factory-issue lifecycle/specification-binding contradiction;
- `indeterminate` — the pinned metadata changed or could not be confirmed, the mutable linked-issue generation changed or could not be confirmed, or no blocker is visible but evidence is incomplete or non-terminal, such as incomplete changed-file/check/required-check pagination, missing or active Actions checks, skipped-only/non-successful terminal checks, uninspectable external required checks, unavailable Actions metadata, missing/stale required independent-review evidence, unavailable isolation (`isolation.provider: "none"` is insufficient evidence even in explicit host-execution mode), ambiguous linkage, or incomplete linked-issue event/comment provenance;
- `ready` — neither blocker nor indeterminate reasons are present.

Pinned-metadata instability forces `indeterminate` even if other snapshot inputs contain blocker-looking reasons, because those reasons may describe different PR generations. The PR metadata check is the exact pinning boundary. Linked-issue confirmation is a narrower best-effort mutable linked-issue evidence boundary: it detects observed generation changes but cannot make labels, events, comments, and the digest binding one atomic read.

High-risk or execution-sensitive path classification is reported as a warning reason naming the configured risk label. It does not by itself change `ready` to `blocked`, because the label is a review-attention signal rather than merge authorization evidence.

#### Evidence consistency matrix

The report is a bounded point-in-time evidence report, **not an atomic cross-system snapshot**. GitHub objects, repository settings, local files, and local tool state can all change after or while they are read. The command never locks or mutates those systems to create stronger isolation than they provide.

| Evidence input                       | Consistency boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR metadata                          | Exactly pinned. Head/base refs and commit ids, open/merged state, author, changed-file count, and closing-issue linkage are read at the start and re-read after collection. A change or failed confirmation is `indeterminate` with `pr-metadata-changed` or `pr-metadata-unavailable`; do not act on mixed output.                                                                                                                                                                                                                                                                                                                                                                  |
| Linked issue metadata and provenance | Best-effort mutable linked-issue evidence. Labels/title/body/`updated_at` are read first, label events and bounded comments are read for ready provenance and digest binding, then issue metadata is read again. Matching title, body, labels, and `updated_at` are treated as a stable lightweight generation for that command; a difference is `issue-evidence-generation-changed`, and a failed confirmation or missing generation field is `issue-evidence-generation-unconfirmed`. This is deliberately conservative, but it is not atomic and cannot detect every concurrent or masked mutation. Incomplete event or comment pagination remains non-ready incomplete evidence. |
| GitHub Actions checks                | A single exact-head sample. Workflow runs/jobs are queried for the pinned head SHA and classified conservatively, but their status can advance immediately after the sample. Pagination/completeness problems are explicit reasons; no green sample is a durable or atomic check snapshot.                                                                                                                                                                                                                                                                                                                                                                                           |
| Required-check configuration         | Best-effort mutable configuration evidence. Ruleset and classic branch-protection JSON are read through the bounded `gh` JSON seam while classifying the single Actions sample. Those response bodies do not expose a durable configuration generation or timestamp to this command, so it does not claim post-collection change detection for settings. Incomplete, malformed, external, unknown, or uninspectable evidence fails closed where visible, and repository enforcement remains external and authoritative.                                                                                                                                                              |
| Local approval and review evidence   | Point-in-time local filesystem reads performed while inspection evidence is assembled. Approval/review state is validated against the exact head/base and its local integrity rules, but no mutation lock is held and the filesystem is not immutable; a human must re-check current evidence before acting. Artifact contents, record contents, and local paths are never included in readiness output.                                                                                                                                                                                                                                                                             |
| Isolation probe                      | A point-in-time local probe of configured provider availability. Tool, daemon, image, or permission state can change immediately afterward; availability evidence does not execute PR-controlled code and does not prove a later isolated verification would succeed.                                                                                                                                                                                                                                                                                                                                                                                                                |

In short, required-check configuration is best-effort mutable evidence, approval and review state are point-in-time local filesystem reads, and each isolation probe is point-in-time local evidence rather than a durable capability guarantee.

Reason codes are stable machine-facing contract elements: `pr-not-open`, `pr-metadata-changed`, `pr-metadata-unavailable`, `files-incomplete`, `approval-missing`, `approval-head-base-mismatch`, `review-evidence-missing`, `review-evidence-stale`, `checks-unavailable`, `checks-incomplete`, `required-checks-incomplete`, `required-checks-uninspectable`, `required-checks-missing`, `required-checks-nonterminal`, `checks-missing`, `checks-nonterminal`, `checks-failing`, `checks-not-successful`, `isolation-unavailable`, `high-risk-paths`, `issue-link-missing-close-reference`, `issue-link-conflict`, `issue-link-ambiguous`, `issue-metadata-unavailable`, `issue-evidence-generation-changed`, `issue-evidence-generation-unconfirmed`, `issue-events-incomplete`, `issue-lifecycle-invalid`, `issue-not-in-review`, `issue-ready-provenance-missing`, `issue-ready-binding-missing`, `issue-ready-binding-invalid`, and `issue-ready-binding-unproven`.

Every emitted reason includes additive typed `guidance` with deterministic static text:

```json
{
  "kind": "human-decision",
  "summary": "operator-facing meaning",
  "nextAction": "operator-controlled recovery path"
}
```

`kind` is one of:

- `human-decision` — a human operator must make a trust, risk, approval, or lifecycle decision; output never makes that decision and never presents approval as merge authorization;
- `incomplete-evidence` — evidence is missing, stale, non-terminal, ambiguous, or unavailable, so the safest recovery is usually to wait, repair diagnostics, renew workflow evidence, or rerun the read-only command;
- `diagnostic` — the reason identifies terminal failure or state that must be understood before any separate workflow continues.

Human output groups reasons deterministically as `Blockers`, then `Incomplete or indeterminate evidence`, then `Warnings`, preserving deterministic reason order within each group. Each item prints the guidance meaning and next action. Guidance is operator-facing text only: it never asks an agent or automation to execute the action automatically, merge, mutate lifecycle labels directly, create/edit approval artifacts, create/edit ready-binding comments, or treat self-written review evidence as independent approval. GitHub mergeability/check status and factory-visible readiness are separate evidence domains; server-side mergeability is never positive factory readiness evidence.

The deterministic guidance mapping is:

| Reason code                             | Impact          | Category         | Guidance kind         | Operator meaning and recovery                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------- | --------------- | ---------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `approval-head-base-mismatch`           | `blocker`       | `approval`       | `human-decision`      | An existing local approval is bound to different head or base commits. A human operator must re-review the current exact diff and renew approval through the documented `pr approve` workflow if still acceptable; never edit, copy, or fabricate approval artifacts.                                                                                             |
| `approval-missing`                      | `blocker`       | `approval`       | `human-decision`      | The pull request requires a local exception approval that no human operator has recorded for the exact commits. A human operator must review the exact diff and required exception, then may use the repository-prefixed equivalent of `sfactory pr approve <pr-number>` only if they accept the risk; approval is not merge authorization.                       |
| `checks-failing`                        | `blocker`       | `checks`         | `diagnostic`          | A terminal GitHub Actions check failed for the exact pull-request head. Inspect the failing check evidence and repair the root cause. For a factory-owned pull request, use the bounded factory-ci-repair workflow; never merge or hide the failing evidence.                                                                                                     |
| `checks-incomplete`                     | `indeterminate` | `checks`         | `incomplete-evidence` | GitHub Actions pagination is incomplete, so visible checks cannot prove coverage. Rerun the read-only command when complete check metadata is available; do not infer success from a partial page of checks.                                                                                                                                                      |
| `checks-missing`                        | `indeterminate` | `checks`         | `incomplete-evidence` | No GitHub Actions checks are visible for the exact pull-request head. Wait for checks to appear or diagnose why none ran, then rerun the read-only command; missing checks are not successful verification evidence.                                                                                                                                              |
| `checks-nonterminal`                    | `indeterminate` | `checks`         | `incomplete-evidence` | GitHub Actions checks for the exact pull-request head are not terminal. Wait for checks to finish and rerun the read-only command; do not merge or automate recovery from a non-terminal snapshot.                                                                                                                                                                |
| `checks-not-successful`                 | `indeterminate` | `checks`         | `incomplete-evidence` | Terminal GitHub Actions checks do not provide successful verification evidence for the exact head. Inspect why the conclusion is not success, repair or explain the evidence gap, and rerun the read-only command; skipped or neutral outcomes are not proof of verification.                                                                                     |
| `checks-unavailable`                    | `indeterminate` | `checks`         | `incomplete-evidence` | GitHub Actions evidence could not be read for the exact pull-request head. Investigate the metadata failure and rerun the read-only command later; do not substitute server-side mergeability or an unchecked green state for missing evidence.                                                                                                                   |
| `files-incomplete`                      | `indeterminate` | `pull-request`   | `incomplete-evidence` | Changed-file evidence is incomplete, so control-plane and risk classification may be incomplete. Rerun the read-only command when file metadata is available. If it remains incomplete, inspect the GitHub API failure before relying on the result.                                                                                                              |
| `high-risk-paths`                       | `warning`       | `risk`           | `human-decision`      | The changed paths match the configured high-risk or execution-sensitive policy. A human operator must explicitly review the risky paths before deciding what to do next; the warning is not merge authorization and is not by itself a factory-visible blocker.                                                                                                   |
| `isolation-unavailable`                 | `indeterminate` | `isolation`      | `incomplete-evidence` | The configured isolation evidence needed for dynamic pull-request verification is unavailable. A human operator should repair the configured isolation provider or deliberately revise repository policy through normal review; do not weaken isolation merely to bypass missing evidence.                                                                        |
| `issue-events-incomplete`               | `indeterminate` | `issue-evidence` | `incomplete-evidence` | Linked issue event history is incomplete, so ready provenance cannot be proven. Rerun the read-only command when event history is available; if provenance is still absent, a human operator must review the current specification before any renewal.                                                                                                            |
| `issue-evidence-generation-changed`     | `indeterminate` | `issue-evidence` | `incomplete-evidence` | Best-effort mutable linked-issue evidence changed while it was being collected. Rerun the read-only command after the linked issue is stable; do not treat mixed lifecycle, event, comment, or binding evidence as current proof.                                                                                                                                 |
| `issue-evidence-generation-unconfirmed` | `indeterminate` | `issue-evidence` | `incomplete-evidence` | The mutable linked-issue evidence generation could not be confirmed after collection. Investigate the issue metadata read or missing generation metadata and rerun the read-only command; unconfirmed lifecycle evidence must not be treated as current proof.                                                                                                    |
| `issue-lifecycle-invalid`               | `blocker`       | `issue-evidence` | `human-decision`      | The linked issue does not have exactly one factory lifecycle label. A human operator should inspect the lifecycle contradiction and repair it through the documented factory lifecycle workflow; never edit lifecycle labels directly.                                                                                                                            |
| `issue-link-ambiguous`                  | `indeterminate` | `issue-linkage`  | `incomplete-evidence` | Multiple closing issues make lifecycle linkage ambiguous. Narrow the pull request to one clear factory issue linkage or split the work, then rerun the read-only command.                                                                                                                                                                                         |
| `issue-link-conflict`                   | `blocker`       | `issue-linkage`  | `incomplete-evidence` | The factory branch and closing reference name conflicting issues. Resolve which issue the pull request implements and correct the branch or closing reference through the supported workflow; do not mutate lifecycle labels directly.                                                                                                                            |
| `issue-link-missing-close-reference`    | `blocker`       | `issue-linkage`  | `incomplete-evidence` | The factory branch names an issue, but the pull request does not close that same issue. Correct the pull-request linkage through normal PR editing so the branch and closing reference identify the same issue, then rerun the read-only command.                                                                                                                 |
| `issue-metadata-unavailable`            | `indeterminate` | `issue-evidence` | `incomplete-evidence` | Linked issue metadata could not be read. Investigate the metadata read failure and rerun the read-only command; unavailable lifecycle evidence must not be treated as valid or invalid proof.                                                                                                                                                                     |
| `issue-not-in-review`                   | `blocker`       | `issue-evidence` | `human-decision`      | The linked issue is not in the coherent factory in-review state for an open PR. Use the documented lifecycle transition only when implementation and independent review are actually complete; do not move labels directly or use the transition as merge authorization.                                                                                          |
| `issue-ready-binding-invalid`           | `blocker`       | `issue-evidence` | `human-decision`      | The visible ready specification binding is malformed, stale, mismatched, or otherwise invalid. A human operator must review the current title and body, then personally renew approval through `issue mark-ready` if still appropriate; never create, edit, copy, or delete binding comments directly.                                                            |
| `issue-ready-binding-missing`           | `blocker`       | `issue-evidence` | `human-decision`      | The linked issue has no current specification digest binding for its ready approval. A human operator must review the current title and body, then personally rerun the repository-prefixed `sfactory issue mark-ready <issue-number>` command; for an in-review legacy PR this renewal preserves the review state and is not merge authorization.                |
| `issue-ready-binding-unproven`          | `indeterminate` | `issue-evidence` | `incomplete-evidence` | The ready specification binding state cannot be proven from visible evidence. Rerun the read-only command when issue comments and metadata are visible. If binding evidence remains absent or invalid, use the human `issue mark-ready` renewal path rather than editing comments.                                                                                |
| `issue-ready-provenance-missing`        | `blocker`       | `issue-evidence` | `human-decision`      | The linked issue has no recorded factory-ready labeling event. A human operator must review the current issue specification and personally complete the documented `issue mark-ready` approval path if it is still appropriate.                                                                                                                                   |
| `pr-metadata-changed`                   | `indeterminate` | `pull-request`   | `incomplete-evidence` | The pull request changed while evidence was collected, so the output may describe mixed generations. Rerun the read-only merge-readiness command after the head and base are stable; do not act on the mixed snapshot.                                                                                                                                            |
| `pr-metadata-unavailable`               | `indeterminate` | `pull-request`   | `incomplete-evidence` | The pinned pull-request metadata could not be confirmed after collection. Investigate the GitHub metadata read failure and rerun the read-only command; do not treat unconfirmed evidence as current.                                                                                                                                                             |
| `pr-not-open`                           | `blocker`       | `pull-request`   | `diagnostic`          | The pull request is no longer an open merge candidate. Do not use this snapshot to reopen, merge, or mutate anything. Select an open pull request if the work still needs operator review.                                                                                                                                                                        |
| `required-checks-incomplete`            | `indeterminate` | `checks`         | `incomplete-evidence` | Required-check ruleset or branch-protection metadata is incomplete. Rerun the read-only command when required-check metadata is available, or have a human operator inspect repository settings directly; local output cannot prove external enforcement.                                                                                                         |
| `required-checks-missing`               | `indeterminate` | `checks`         | `incomplete-evidence` | At least one required check has no evidence for the exact pull-request head. Wait for the required check to appear or investigate why it did not run, then rerun the read-only command; do not rerun or mutate checks merely to force a green snapshot.                                                                                                           |
| `required-checks-nonterminal`           | `indeterminate` | `checks`         | `incomplete-evidence` | At least one required check is still active or otherwise non-terminal. Wait for the required checks to finish and rerun the read-only command; do not treat progress metadata as success.                                                                                                                                                                         |
| `required-checks-uninspectable`         | `indeterminate` | `checks`         | `incomplete-evidence` | At least one required check is external or cannot be inspected as same-head GitHub Actions evidence. A human operator should inspect the external required-check system before relying on readiness; do not treat an uninspectable requirement as successful factory evidence.                                                                                    |
| `review-blocking-findings`              | `blocker`       | `review`         | `diagnostic`          | Fresh independent-review evidence records unresolved critical or high severity findings. Address the unresolved critical/high findings on the reviewed head, rerun the independent factory-review workflow, and record fresh evidence with `pr record-review`; review evidence is never approval or merge eligibility and medium/low findings alone do not block. |
| `review-evidence-missing`               | `indeterminate` | `review`         | `incomplete-evidence` | Required independent-review workflow evidence is absent for the exact head and merge-base. Run the independent factory-review workflow for the current fixed point, address actionable findings, and record the final outcome with the documented `pr record-review` command; self-written evidence is not independent approval.                                  |
| `review-evidence-stale`                 | `indeterminate` | `review`         | `incomplete-evidence` | Required independent-review workflow evidence no longer matches the exact head or merge-base. Rerun the independent factory-review workflow for the current fixed point, address actionable findings, and record fresh evidence with `pr record-review`; stale evidence is not approval or merge eligibility.                                                     |

If a renderer encounters an unrecognized future reason code, it must fail closed with generic `incomplete-evidence` read-only guidance rather than crashing or treating the unknown reason as positive evidence. Adding a new reason code requires updating this table and the machine contract in the same change.

Factory-issue linkage is evidence-only. A deterministic factory branch name (`<type>/issue-<number>-<slug>`) and same-repository closing references such as `Closes #123` are correlated without retaining or printing the PR body. A branch/closing-reference conflict is blocked, multiple distinct closing references are indeterminate, and a factory branch without a matching close reference is blocked because the expected lifecycle linkage is incomplete. Non-factory PRs with no visible linkage do not receive lifecycle reasons. When exactly one consistent issue is visible, the command reads its labels, label events, and bounded comment metadata needed for the specification digest binding. The factory workflow uses transition to `factory:in-review` as its visible independent-review checkpoint, so `factory:in-review` with a current matched specification binding is the coherent lifecycle state for an open factory PR; another state is reported as lifecycle evidence rather than silently ignored. Historical ready-label actor fields are diagnostic only; the visible author of a current matched binding is the effective approval provenance.

The command exits zero only for `ready`. It prints the human or JSON report to stdout and exits nonzero for `blocked` and `indeterminate`, mirroring the negative-but-structured terminal behavior of `pr watch`. Fatal usage, configuration, and initial PR-metadata errors use the normal stderr error contract; in `--json` mode they use the typed `sfactory.error` envelope rather than partial success output.

JSON type: `sfactory.pr-merge-readiness`. Envelope shape:

```json
{
  "schemaVersion": 1,
  "type": "sfactory.pr-merge-readiness",
  "pr": 55,
  "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "baseSha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "status": "indeterminate",
  "evidenceDomainNote": "GitHub mergeability/check status and factory-visible readiness are separate; neither replaces human review. This is a bounded point-in-time evidence report, not an atomic cross-system snapshot.",
  "reasons": [
    {
      "code": "checks-missing",
      "impact": "indeterminate",
      "message": "no GitHub Actions checks are visible for the exact PR head SHA",
      "guidance": {
        "kind": "incomplete-evidence",
        "summary": "No GitHub Actions checks are visible for the exact pull-request head.",
        "nextAction": "Wait for checks to appear or diagnose why none ran, then rerun the read-only command; missing checks are not successful verification evidence."
      }
    }
  ],
  "evidence": {
    "approval": {
      "requiredExceptions": [],
      "approved": true,
      "headBaseMismatch": false
    },
    "checks": {
      "available": true,
      "status": "missing",
      "conclusion": "indeterminate",
      "total": 0,
      "incomplete": false,
      "requiredTotal": 0,
      "requiredIncomplete": false
    },
    "review": {
      "required": true,
      "status": "fresh",
      "warning": false,
      "featureStatus": "fresh",
      "integrationRequired": false,
      "integrationStatus": "not-required"
    },
    "isolation": {
      "required": true,
      "available": true,
      "provider": "docker",
      "detail": "configured isolation is available",
      "state": "image-local"
    },
    "risk": {
      "label": "risk:high",
      "relevant": false,
      "configuredMatches": 0,
      "executionSensitiveMatches": 0
    },
    "lifecycle": {
      "visible": true,
      "branchIssue": 42,
      "closingIssues": [42],
      "issue": 42,
      "lifecycleState": "factory:in-review",
      "readySpecBindingState": "matched",
      "issueEvidenceConfirmation": "stable"
    }
  }
}
```

`evidenceDomainNote` is additive deterministic text making explicit that GitHub mergeability/check status and factory-visible readiness are separate evidence domains and that the report is not an atomic cross-system snapshot. `evidence.lifecycle.issueEvidenceConfirmation` is additive machine metadata for the best-effort linked-issue generation confirmation when a unique linked issue is visible. `reasons[].impact` is `blocker`, `indeterminate`, or `warning`. `reasons[].guidance` is additive typed metadata keyed to the stable reason code. Optional evidence fields are omitted when the corresponding evidence is not visible. Approval artifact contents and filesystem paths, review-evidence records and filesystem paths, issue bodies/comment bodies, and PR bodies are not included. Guidance is static deterministic text and must not include artifact contents, filesystem paths, issue bodies, PR bodies, or secrets. External error details and reason messages are bounded and passed through the same secret/control-character redaction used for other factory output before either human or JSON rendering.

The packaged versioned schema `assets/schema/pr-merge-readiness.schema.json` is the machine-readable reference for this envelope. Required machine-contract fields are the fields named by the schema's `required` arrays; conditional evidence fields such as `evidence.isolation.state`, `evidence.lifecycle.issue`, `evidence.lifecycle.readySpecBindingState`, and `evidence.lifecycle.issueEvidenceConfirmation` are additive optional fields emitted only when that evidence is visible. Object-level extension fields are also additive optional compatibility surface: consumers must ignore unknown fields, must not treat them as positive readiness evidence, and must not rely on them without a documented contract update. Removing or renaming a required field, changing a meaning, or tightening an enum is a machine-contract change rather than an additive optional update.

The canonical JSON example above is mechanically kept identical to the synthetic `indeterminate-checks-missing` golden fixture. Contract fixtures in `test/fixtures/pr-merge-readiness/` use synthetic commit SHAs, issue numbers, branch names, and messages; they are offline test assets rather than captured production data. The schema and fixtures intentionally do not include approval artifact contents or paths, review-record contents or paths, issue bodies or comment bodies, PR bodies, secrets, or real repository-private data.

Other `sfactory.*` envelopes should not be pulled into one broad generation framework by default. Expand this schema-plus-golden-fixture pattern only case by case when an envelope has a stable consumer-facing contract and drift risk that justifies the maintenance cost; internal or deliberately unstable envelopes should remain validated by focused implementation tests instead.

### `sfactory pr exec <pr-number> --command <command> [--json]`

Creates or safely reuses the PR worktree and runs one operator-specified dynamic command through the same isolation policy. Use it for targeted diagnostics such as `npm test -- specific`. Do not use it to bypass review of the command being executed. JSON includes exact head/base commit SHAs and the same stable-head and working-tree-clean evidence as `pr verify`; a command that changes the worktree HEAD or mutates the host worktree fails verification. The command report is the single bounded stdout/stderr evidence emission; the fatal error retains the outcome and command without repeating those tails. JSON type: `sfactory.pr-command-result`.

### `sfactory pr apply-risk-label <pr-number> [--json]`

Recomputes PR risk from server-side file metadata and deterministic path/configured classifiers, then applies the configured `risk.label` through the GitHub API only when the PR is high risk. This is the canonical way to apply the risk label; do not hand-edit it ad hoc as a substitute for server-metadata classification. The command does not remove a manually applied label and does not use PR comments or release notes as authority. JSON type: `sfactory.pr-risk-label`.

## Label commands

- `labels create [--dry-run] [--json]` — create missing factory/type labels through `gh`. Never modifies existing labels. JSON type: `sfactory.labels-create`.
- `labels check [--json] [--include-type-labels]` — report missing labels and drifted colors/descriptions without making changes; exits nonzero when the label set is incomplete or enforced labels are drifted. JSON type: `sfactory.labels-check`.
- `labels sync [--dry-run] [--json] [--include-type-labels]` — create missing labels and repair drifted colors/descriptions for enforced labels. JSON type: `sfactory.labels-sync`.

Factory lifecycle labels (`factory:*`) and the configured risk label are exact-managed: color and description drift is reported and repaired. The stock type labels `bug`, `enhancement`, and `maintenance` are required to exist but are existence-only by default so projects can keep customized descriptions/colors. Pass `--include-type-labels` to check or sync their factory-default metadata exactly. Label diagnostic errors are written to stderr rather than stdout; with `--json`, inability to inspect remote label state is a fatal `sfactory.error` envelope rather than a success-type payload.

## Effective configuration

### `sfactory config show [--json]`

Prints the effective configuration after factory defaults and any `.factory/config.local.json` override are applied. Human output summarizes the canonical CLI invocation prefix, active agent targets, key security posture, workflow option posture, explicit committed keys, and local override provenance. `--json` emits `sfactory.config` with the fully expanded `config`, `explicitKeys`, `localConfigPath`, and `localOverrides`. Use this before assuming that a teammate's committed config exactly matches your machine's effective behavior.

## Project contract and skill prompts

### `sfactory context [--json] [--section <section-id>]`

Renders the project operating contract live from `.factory/config.json` in the trusted primary checkout: core rules, the canonical CLI invocation prefix, verification gate, GitHub repository selector, security posture, high-risk paths, agent workflow invocations, and verification guidance. In `linked` install mode this command is the canonical always-current operating contract for SessionStart-capable hosts; linked sync still writes `.factory/context.md` when hooks are disabled or a selected host lacks stable SessionStart support.

Full JSON type: `sfactory.context` with `installMode`, `cliPrefix`, `githubRepo`, `markdown`, and structured `sections` fields. Section ids are `core-rules`, `commands`, `security-posture`, `agent-targets`, `verification-guidance`, `project-documentation`, `high-risk-paths`, `labels`, `maintenance`, `workflow-options`, and `review`. Each section has `id`, `title`, rendered markdown `lines`, and composed `markdown`; list-oriented sections can add semantic `items`. The `workflow-options` section summarizes the per-option enabled/disabled posture from `options` in `.factory/config.json`. The high-risk section always exposes exact configured patterns in `items` (without markdown backticks), plus `count`, `digestAlgorithm: "sha256"`, `digestCanonicalization: "sfactory-context-string-list-v1"`, and `digest`. The digest is over the exact JSON array serialization of the pattern strings; it is deterministic metadata, not an AI summary or trust decision.

`--section <section-id>` retrieves one section as markdown. With `--json`, selective output uses the `sfactory.context-section` envelope with the same command metadata and a single `section` object. For example, `sfactory context --section high-risk-paths --json` is the supported progressive retrieval path for exact high-risk patterns (`section.items`). Unknown section ids fail with `INVALID_INPUT`. SessionStart keeps the verbatim base merge/base-branch/untrusted-data/artifact prohibitions inline and emits only the high-risk count, digest, and this retrieval command rather than expanding every configured path into each session.

### `sfactory skill <name>` and `sfactory skill list [--json]`

`sfactory skill <name>` prints the authoritative prompt for one factory skill (`factory-spec`, `factory-run`, `factory-triage`, `factory-ci-repair`, `factory-conflict-repair`, `factory-review`) from the installed package. Thin `linked`-mode skill stubs invoke this command so prompt improvements ship with `npm install` and never require a sync. `sfactory skill list` prints the available skills with their frontmatter descriptions; `--json` emits a `sfactory.skill-list` envelope. An unknown skill name fails with `INVALID_INPUT`.

## Audit commands

`sfactory audit` reads and appends `.factory/audit/audit.jsonl` in the trusted primary checkout. Audit records are local tamper-evident workflow evidence — never approval, authorization, or merge eligibility.

- `audit verify [--json]` — validates containment and the SHA-256 hash chain; exits 0 on missing/empty or intact logs with an entry/seq/hash summary, and fails closed with `AUDIT_CORRUPT` on any modified, deleted, inserted, reordered, or malformed line. JSON type: `sfactory.audit-verify`.
- `audit trace <run-id> [--json]` — verifies the chain first, fails with `INVALID_INPUT` when `<run-id>` is absent or unknown, then prints the run's ordered steps, identifies the earliest `fail_workflow` entry as the origin failure distinct from downstream failures, and summarizes per-step and total token/cost usage. Non-agent steps carry no usage; agent steps with missing usage are flagged as unavailable rather than estimated. JSON type: `sfactory.audit-trace`.
- `audit report [--format <md|json>] [--output <path>] [--json]` — derives a deterministic end-to-end reliability report solely from verified audit entries: runs still pending a human decision (`punch_to_human`) are excluded from the completed denominator, headline and clean (`passed / (passed + accidentalFailures)`) E2E rates separate `intentionalFailure` runs, per-step metrics split `first-pass` from `rerun` attempts, and token/cost totals include only recorded values. `--output` refuses symlinked paths and refuses to write into protected `.factory/` stores (`approvals`, `escalations`, `reviews`, `audit`, `issue-ownership`, `sentinels`); log-derived strings in human/Markdown output are sanitized. JSON type: `sfactory.audit-report`.
- `audit record --run-id <id> --step <name> --step-type <agent|guard|human> --outcome <pass|fail_workflow|punch_to_human> [--attempt <first-pass|rerun>] [--intentional-failure] [--exit-code <n>] [--issue <n>] [--pr <n>] [--input-hash <sha256>] [--output-hash <sha256>] [--detail-code <CODE>] [--model <name>] [--input-tokens <n>] [--output-tokens <n>] [--cost-usd <n> | --usage-unavailable] [--json]` — appends a hash-chained entry via `appendAuditEntry` under the factory lock. Usage flags (`--model`, `--input-tokens`, `--output-tokens`, `--cost-usd`, `--usage-unavailable`) require `--step-type agent`, and `--usage-unavailable` cannot be combined with token or cost values. JSON type: `sfactory.audit-record`.

## Workflow commands

`sfactory workflow` validates and executes the declarative `.factory/workflow.json` pipeline (`schemaVersion: 1`; packaged schema `assets/schema/workflow.schema.json`) in the trusted primary checkout. Steps run inside the trusted checkout, stores (`.factory/sentinels/`, `.factory/audit/`) are protected, and every executed step attempt appends a hash-chained audit entry with digest-only `inputHash`/`outputHash` — raw step output and secrets never enter the log. Sentinels and audit records are local tamper-evident workflow evidence, never approval or merge eligibility.

- `workflow validate [--file <path>] [--json]` — checks the document: `schemaVersion: 1`, unique step ids, required argv `command` arrays on `agent`/`guard` steps, transition targets (`onSuccess`, `onFail`, `requiresSentinel`) resolving to declared steps, guard-only `emitsSentinel`, the `onFail` -> `human` routing ban, `requiresSentinel` targeting an `emitsSentinel` guard step, bounded `maxReruns` (0-3), minimal `handoffSchema` shapes, and every `agent` step's `model` against `security.approvedModels`. Exits 0 on valid, 1 with the collected problem list otherwise; file/JSON errors fail with `INVALID_INPUT`. JSON type: `sfactory.workflow-validate`.
- `workflow run [--file <path>] [--issue <n>] [--run-id <id>] [--dry-run] [--intentional-failure] [--json]` — executes the workflow starting at `steps[0]`, following `onSuccess`/`onFail` transitions. `agent`/`guard` steps run as argv arrays without shell interpolation and receive `SFACTORY_WORKFLOW_RUN_ID`, `SFACTORY_WORKFLOW_STEP_ID`, optional `SFACTORY_WORKFLOW_ISSUE`, and `SFACTORY_READ_ONLY=1` when `permissions: "read-only"` is declared. `requiresSentinel` fails closed unless the referenced guard's digest-bound sentinel verifies for the current run; `emitsSentinel` guard steps write `.factory/sentinels/<runId>/<stepId>.json` (owner-only permissions, single-emission, symlink refusal) on success. `handoffSchema` steps must emit stdout JSON matching a minimal schema subset (`type`, `required`, `properties`, `additionalProperties`, `items`, `enum`). Failed steps rerun up to `maxReruns`; `onFail` routes to a fallback `agent`/`guard` step. Agent usage is recorded only when the step's JSON output reports a well-formed `usage` object (`model`, `inputTokens`, `outputTokens`, `costUsd`); otherwise `usageUnavailable: true` is recorded — figures are never fabricated. Exit codes: `0` pass, `1` fail_workflow, `2` punch_to_human when a `human` step is reached. `--dry-run` validates and reports the plan without executing steps, writing sentinels, or appending audit records. `--intentional-failure` marks every audit entry in the run as an intentional red-team/validation failure so `audit report` separates it from accidental failures in the headline versus clean end-to-end rates. JSON type: `sfactory.workflow-run`.

## Port hints

`port issue <number>` and `port pr <number>` print deterministic suggested ports. `--json` emits `sfactory.port` with `kind`, `number`, and `port`.

## Internal hook entrypoints

`host-hook` is invoked by generated host hook files. In `vendored` mode the invocation is `node .factory/runtime/hooks/host-hook.js <host> <guard|session-start>`; in `linked` mode hosts invoke the static shim `node .factory/hook.mjs <host> <guard|session-start>`, which delegates to the `sfactory/hook` package export in the installed dependency and fails closed with a host-valid deny encoding when the package cannot be loaded. It is a public process entrypoint for packaging reasons but is not intended as a normal operator command.

## Structured errors

In plain-text mode fatal errors may be prefixed with bracketed codes: `CONFIG_INVALID`, `CONFIG_SCHEMA_VERSION_UNSUPPORTED`, `CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED`, `MANIFEST_CORRUPT`, `JOURNAL_CORRUPT`, `SYNC_CONFLICT`, `WORKTREE_STALE_METADATA`, `WORKTREE_BRANCH_EXISTS`, `PR_TRUST_REFUSED`, `CONTROL_PLANE_REFUSED`, `ISSUE_LIFECYCLE_REFUSED`, `ISSUE_OWNERSHIP_REFUSED`, `PR_APPROVAL_REQUIRED`, `ISOLATION_UNAVAILABLE`, `VERIFICATION_FAILED`, `EXTERNAL_TOOL_MISSING`, `GIT_VERSION_UNSUPPORTED`, `OPERATION_IN_PROGRESS`, `RECOVERY_REQUIRED`, `CLI_USAGE`, `INVALID_INPUT`, `GITHUB_API_ERROR`, `GIT_OPERATION_FAILED`, `COMMAND_FAILED`, `WORKTREE_INVALID`, `SETUP_FAILED`, `PR_APPROVAL_INVALID`, or `AUDIT_CORRUPT`. Automation should treat any nonzero exit as failure even if no code is present.

When `--json` is valid for the invoked command, fatal errors instead use this stderr envelope and stdout is left free of partial success output. Verification report commands (`worktree verify`, `pr verify`, and `pr exec`) are the intentional exception after a command runs: they emit the schema-versioned verification report on stdout before the fatal structured error on stderr, and the error message does not repeat the report's bounded output tails. An unsupported `--json` flag is itself a usage error and does not activate the machine-readable error contract:

```json
{
  "schemaVersion": 1,
  "type": "sfactory.error",
  "code": "CLI_USAGE",
  "message": "human-readable diagnostic",
  "recoveryRequired": false
}
```

Command-specific report exits are not necessarily fatal errors: for example `sync --check` can exit nonzero because drift or a managed-file conflict exists, `init`/`uninstall`/`recover` can report sync conflicts, `labels check` can report an incomplete label set, and `doctor` can exit nonzero because required readiness checks failed. Their typed JSON report payload remains the machine-readable result on stdout. Fatal execution, usage, corruption, and unexpected operational errors use the stderr `sfactory.error` envelope instead.
