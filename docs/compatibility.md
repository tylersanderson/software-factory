# Compatibility, deprecation, and versioning policy

This is the canonical compatibility policy for Software Factory. Other documentation links here instead of defining independent rules.

## Pre-1.0 posture

Software Factory is pre-1.0. Minor versions may contain intentional breaking changes. Patch versions are intended for backwards-compatible fixes. Exact-version pinning is the supported consumer posture:

```bash
npm install --save-dev --save-exact sfactory@X.Y.Z
```

Only the latest published minor line is expected to receive fixes. There is no backport or multi-release-line commitment before a deliberate future policy. Review `CHANGELOG.md`, release notes, and migration documentation before every upgrade, including patch upgrades in high-trust automation.

## Versioned surfaces

Maintainers classify changes against all of these surfaces:

| Surface                                                                                           | Compatibility expectation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI commands, flags, human output, machine JSON, structured error codes, and exit behavior        | Documented CLI behavior is the primary integration surface. Successful `--json` payloads use `schemaVersion: 1` plus a `sfactory.*` type; fatal errors with `--json` use the stderr `sfactory.error` envelope. Breaking changes require minor-version treatment and action-oriented notes while pre-1.0.                                                                                                                                                                                                    |
| `.factory/config.json` shape, bounded `.factory/config.local.json` overlay, and schema references | The project config and local override each require exactly `"schemaVersion": 1`. Unknown or obsolete fields hard-fail; missing or future versions fail closed with migration guidance. In vendored mode `$schema` points to `.factory/config.schema.json`, a synced copy of the packaged schema. In linked mode it points into the installed package (including corrected hoisted monorepo paths). The local override is deliberately narrower than the project config and is not a policy extension point. |
| Generated files and `.factory/manifest.json` provenance                                           | Generated file contents may change between versions. The manifest records the package/version that generated them so doctor and sync can expose provenance drift.                                                                                                                                                                                                                                                                                                                                           |
| `.factory/reviews/` evidence schema and freshness semantics                                       | Review evidence records carry their own schema version. Schema v1 remains interpretable as legacy exact-head feature-review evidence; schema v2 adds explicit feature/integration kinds and integration commit tuples. Readers must fail closed on malformed or future-version records rather than treating them as approval or merge eligibility.                                                                                                                                                          |
| Skills/prompt workflow semantics and invocation names                                             | `factory-spec`, `factory-run`, `factory-triage`, `factory-ci-repair`, `factory-conflict-repair`, `factory-review`, their behavioral contracts, and host invocation spellings are compatibility surfaces.                                                                                                                                                                                                                                                                                                    |
| Host hook wire behavior                                                                           | Hook event names, payload handling, command shape, exit behavior, and host-specific output contracts are compatibility surfaces, especially for beta adapters.                                                                                                                                                                                                                                                                                                                                              |
| Programmatic root exports                                                                         | Root exports documented in [api.md](api.md) are experimental and may break in pre-1.0 minor versions. Deep imports are private.                                                                                                                                                                                                                                                                                                                                                                             |
| Beta host adapters                                                                                | Claude Code, Codex, Cursor, Windsurf, and Gemini adapters are beta. They follow the same changelog policy, but live host behavior may require adapter-specific validation and fixes.                                                                                                                                                                                                                                                                                                                        |

Skills, templates, hook runtime files, and JSON schema assets are package-versioned as a unit. They do not have independent semantic versions. `assets/schema/pr-merge-readiness.schema.json` is a versioned machine-contract artifact for the `sfactory.pr-merge-readiness` envelope: fields in schema `required` arrays are required machine-contract fields, while documented conditional/extension object fields are additive optional compatibility surface. Other `sfactory.*` envelopes remain documented case by case rather than sharing one generalized generation framework.

## Generated-output compatibility

Byte-for-byte generated output is not a stability promise. The compatibility promise is operational:

- safe reconciliation with existing project files;
- explicit conflict detection rather than silent overwrite;
- backups before intentional forced replacement of modified managed content;
- provenance visibility through `.factory/manifest.json` and `sfactory doctor`;
- documented migration behavior for known prior generated shapes.

Generated host hooks are owned when they exactly match the current generated shape or the fingerprint `.factory/manifest.json` recorded when they were generated. Factory-looking but unrecognized entries are treated as possible user customization and require human review.

## Project configuration model

`.factory/config.json` requires exactly `"schemaVersion": 1` so format evolution fails with actionable errors instead of uncertain interpretation. Missing, non-integer, and future versions are all rejected with migration guidance; no automatic migration exists. The version field does not provide forward compatibility: older installed packages reject newly added fields regardless.

### Vendored hook-runtime input compatibility

An unchanged `schemaVersion` is not permission to assume every vendored hook runtime can parse newly admitted input. Within one schema version, additive input forms must remain parseable by every vendored hook runtime still supported for active factory worktrees. If a form cannot satisfy that rule, the release must declare an explicit runtime compatibility boundary in the changelog and upgrade documentation: which runtime version first parses the form, which older runtimes reject it, and the operator-controlled recovery path for already-created worktrees. Do not commit the newer form to a project until its trusted primary checkout has been upgraded and synced, and coordinate or recover active worktrees before expecting agents to use hooks there.

The machine-readable boundary declaration is committed under `runtimeCompatibility.requiredFeatures`. Each identifier names an additive input feature that a hook runtime must understand; the current identifiers are `project-docs-object-form`, `workflow-options` (the top-level `options` configuration object), `security-approved-models`, and `security-extended-hooks` (`security.approvedModels` and `security.extendedHooks`). Future additive parse boundaries must add a new identifier in the same release that admits the input. Unknown identifiers fail closed with `CONFIG_RUNTIME_COMPATIBILITY_UNSUPPORTED` rather than being confused with malformed configuration. The declaration never weakens validation or makes unsupported input parse.

Copied hook runtimes classify committed-base-config load failures structurally from this declaration and emit stable diagnostic markers of the form `sfactory-config-compatibility=<kind>`; current kinds are `unsupported-runtime-feature` and `legacy-project-docs-boundary`. Doctor probes use the same marker path and independently confirm whether the current factory CLI parses the committed configuration before recommending managed sync. This avoids relying on feature-specific parser-message substrings such as the historical object-form `projectDocs` error. Classification is scoped to the committed base configuration: `.factory/config.local.json` parse, validation, or merge failures remain ordinary machine-local repair errors even when the committed config carries a compatibility declaration. Structured error codes are compared by value rather than class identity because delegated runtime copies may load separate module instances.

A compatibility boundary is a deliberate migration contract, not a silent schema mutation. When no boundary is documented, additive input forms within schema version 1 must be treated as required to remain parseable by supported vendored runtimes. When a boundary is documented, recovery still uses trusted-primary or factory-managed sync mechanics; it never requires hand-editing `.factory/runtime/`, disabling hooks, bypassing ownership inspection, or merging a branch merely to make read-only inspection possible.

Legacy limitation: vendored runtime copies created before this classification contract do not contain the shared classifier and cannot retroactively benefit from `runtimeCompatibility` markers. They still fail closed. Use trusted-primary delegation when available, then the documented managed-sync recovery path. Object-form `projectDocs` input written before the marker existed is recognized only by runtimes that already contain the legacy structural boundary classifier; independently malformed configuration is not evidence of skew.

Upgrade the package, project config, and generated files together. In `linked` install mode most upgrades are just the dependency bump — hook runtime, skill prompts, schema, and the operating contract resolve live from the installed package, and `sfactory sync` is needed only when a release adds skills or changes host hook shapes (SessionStart prints a drift advisory in that case). In vendored mode:

1. read the target release notes and changelog;
2. install the exact package version;
3. run `sfactory sync --check`;
4. resolve reported config or drift issues;
5. run `sfactory sync` and `sfactory doctor` — vendored sync refreshes `.factory/config.schema.json` and `.factory/config.local.schema.json` to match the new version automatically, while linked mode resolves schemas from the upgraded package;
6. commit the package lock, config, and regenerated files together.

Downgrades are not migrations. Restore the prior package version and prior committed config/generated files together where possible.

## Deprecation policy

When behavior can be deprecated rather than removed immediately:

- the deprecation is announced in `CHANGELOG.md` and migration or upgrade documentation;
- machine-visible deprecation or drift warnings are added where practical;
- deprecated behavior is retained for at least one minor release when feasible;
- removal never happens silently in a patch release;
- removal notes explain the operator action required.

Pre-1.0 breakage may still occur in minor versions without a full deprecation window when safety, security, or architectural correction requires it. Such changes must still include action-oriented release notes and migration guidance.

## Maintainer version classification

Use a patch version for backwards-compatible fixes and documentation/internal corrections. Use at least a minor version for intentional changes to CLI behavior, machine JSON, flags, exit behavior, config acceptance, generated reconciliation, manifest semantics, skills/prompt behavior, hook wire behavior, programmatic root exports, or supported platform claims. Security fixes may require whichever version is smallest that accurately communicates the compatibility impact.
