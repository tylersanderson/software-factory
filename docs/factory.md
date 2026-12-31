# Factory maintenance notes

These notes are specific to the `tylersanderson/software-factory` checkout. They are repository operating policy, not package defaults for consuming projects.

## Isolated PR verification image

The committed factory configuration selects Docker with this digest-pinned image reference:

```text
node:22-bookworm@sha256:9e8b1147e80ab337b0f2f41bfac690fea276ca07260da6131096cee403152d63
```

The reference uses the official multi-architecture Node.js 22 Bookworm image index. The full Bookworm image is used rather than the slim variant because factory verification needs the Node.js/npm toolchain plus git and common build tooling. The digest is the trust boundary: the human-readable tag documents the intended release line, while `@sha256:` pins the exact image index content. Isolation remains an accident and exposure reduction layer, not a perfect sandbox.

The committed policy keeps `isolation.network` at `none`, keeps `verify.passEnv` empty, and does not introduce host execution fallback. Do not copy secrets into the image or add token-like environment passes merely to make verification convenient.

## Refreshing the image pin

1. Inspect the current multi-architecture image index:

   ```bash
   docker buildx imagetools inspect node:22-bookworm
   ```

2. Review the upstream official-image change and confirm that the image still provides the required Node.js 22, npm, and git toolchain. When the image is available locally, a basic tool check is:

   ```bash
   docker run --rm --network none <new-image-reference> sh -lc 'node --version && npm --version && git --version'
   ```

3. Update `isolation.image` in `.factory/config.json` with the complete `node:22-bookworm@sha256:<index-digest>` reference and update the reference in this note. Do not silently use a floating tag such as `node:22-bookworm`, `node:22`, or `latest` without a digest.

4. Regenerate managed factory context and run the canonical gate from the trusted primary checkout:

   ```bash
   npm run build
   node dist/cli.js sync
   npm run verify
   ```

Treat image refreshes as supply-chain-control-plane changes requiring human review.

## Adding or removing a lifecycle label

Lifecycle labels are enumerated in `FACTORY_LIFECYCLE_LABELS` (`src/core/config.ts`). The contract test `test/unit/lifecycle-labels-contract.test.ts` fails `npm run verify` with a pointer to every hand-maintained enumeration site that must be updated: the `labels.ts` lifecycle definitions, both JSON schema enums, the generated-context source (`src/sync/context.ts`), documentation prose enumerations, and the integration-test fixtures. The exec-guard label pattern in `src/core/guard.ts` is derived from the constant. `READY_APPROVAL_OR_RENEWAL_STATES` (`src/cli/security-commands.ts`), `ACTIVE_LABELS` (`src/core/issue-overlap.ts`), and the `issue transition` help targets are deliberate subsets, not drift; keep their exclusion comments intact and update them explicitly if the lifecycle semantics change. After changing labels, run `npm run factory:sync` to regenerate managed output and `sfactory labels sync` against the repository.

## Dependency installation and network scope

This repository intentionally does not enable `worktree.prSetup` or bridge container networking in this change. The selected image contains the Node.js/npm/git toolchain, but a fresh PR worktree does not contain `node_modules`; with `isolation.network` at `none`, `npm ci` cannot reach a package registry inside the container. Consequently, the current operator check proves that `pr verify` and `pr exec` launch through Docker instead of failing closed for missing isolation, but it does not claim that a fresh PR worktree can produce a green `npm run verify` end to end.

A green end-to-end PR verification policy needs a separately reviewed dependency-installation design, such as trusted setup commands plus either an explicit network exception or a hermetic cache/image strategy. Because no installation path is enabled here, adding bridge networking now would increase exposure without making verification pass; network therefore remains `none`. Do not interpret a verification failure caused by missing development dependencies as evidence of a defect in the PR being verified.

## Operator check for provider selection

On a machine with Docker installed, run:

```bash
node dist/cli.js doctor
```

The `isolation provider` check should report Docker as available, either because the pinned image is already local or because pull-on-missing is enabled. It must no longer report that isolated dynamic PR verification fails closed because the provider is `none`.

For an operator-reviewed PR that is otherwise eligible for checkout and execution, run:

```bash
node dist/cli.js pr verify <pr-number> --json
```

Inspect the machine-readable evidence: `execution.mode` should be `isolated` and `execution.runner` should be `docker`. That evidence shows `pr verify` selected the configured provider. A verification failure caused by the project command — including the currently expected missing-dependency failure described above — is separate evidence; an `ISOLATION_UNAVAILABLE` failure containing `isolation.provider is none` means the repository isolation configuration regressed or was not loaded.
