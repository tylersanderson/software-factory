export const STANDARD_TEST_TIMEOUT_MS = 20_000;
export const PROCESS_HEAVY_WINDOWS_TIMEOUT_MS = 60_000;

export interface IntegrationTimeoutAuditEntry {
  file: string;
  title: string;
  windowsMaxSeconds: number;
  rationale: string;
}

export const EXTENDED_PROCESS_TIMEOUT_AUDIT: IntegrationTimeoutAuditEntry[] = [
  {
    file: "test/integration/host-generated.test.ts",
    title:
      "generated host hook command contracts > generated commands execute in documented shell dialects",
    windowsMaxSeconds: 25.6,
    rationale:
      "fan-out across six hook targets and multiple shell dialects cannot reuse a subprocess without losing dialect coverage",
  },
  {
    file: "test/integration/cli-contract.test.ts",
    title:
      "public CLI configuration and maintenance automation > sync --fix-schema backs up and corrects a stale user-owned schema reference",
    windowsMaxSeconds: 23.5,
    rationale: "six dependent public CLI sync invocations mutate schema state in sequence",
  },
  {
    file: "test/integration/cli-contract.test.ts",
    title:
      "public CLI structured errors > doctor workflow preflights preserve unscoped behavior and report blockers in human and JSON modes",
    windowsMaxSeconds: 19.9,
    rationale:
      "four dependent doctor CLI invocations compare human and JSON workflow modes against the same installation",
  },
  {
    file: "test/integration/cli-contract.test.ts",
    title:
      "public CLI sync, cwd, and stream contract > sync succeeds cleanly, check detects drift without repair, and sync restores it",
    windowsMaxSeconds: 13.8,
    rationale: "four dependent public CLI sync/check invocations mutate managed state in sequence",
  },
  {
    file: "test/integration/security-commands.test.ts",
    title:
      "issue ownership and handoff integration > interrupted takeover preserves dirty worktree content instead of discarding or rewriting it",
    windowsMaxSeconds: 13.7,
    rationale:
      "dependent ownership transitions and worktree reuse checks must preserve one dirty worktree across the sequence",
  },
  {
    file: "test/integration/host-hook.test.ts",
    title:
      "host hook adapters > factory-managed sync restores a stale vendored worktree runtime without branch mutation",
    windowsMaxSeconds: 13.3,
    rationale:
      "the test intentionally exercises CLI sync plus hook delegation across a stale vendored runtime",
  },
  {
    file: "test/integration/host-generated.test.ts",
    title:
      "generated host hook command contracts > generated guard commands execute and enforce host-specific deny contracts",
    windowsMaxSeconds: 12.6,
    rationale: "fan-out across six hook targets executes independent allow/deny guard subprocesses",
  },
  {
    file: "test/integration/hooks-cli.test.ts",
    title:
      "installed CLI fixture behavior > init writes config and doctor passes in a fixture repository",
    windowsMaxSeconds: 11.8,
    rationale:
      "the test intentionally covers end-to-end init followed by doctor through the installed CLI and hooks",
  },
  {
    file: "test/integration/security-commands.test.ts",
    title:
      "isolated PR verification and risk labeling integration > host-mode pr verify requires untrusted approval for any-author checkout",
    windowsMaxSeconds: 11.8,
    rationale:
      "the host-mode approval sequence requires inspect, refused verify, approval, and approved verify CLI invocations",
  },
  {
    file: "test/integration/cli-args.test.ts",
    title:
      "repo-root normalization > init and doctor operate on the repository root when run from a subdirectory",
    windowsMaxSeconds: 11.5,
    rationale:
      "host runtime installation is part of the repository-root normalization assertion and the sequence runs dependent init and doctor CLI invocations",
  },
  {
    file: "test/integration/worktree-metadata.test.ts",
    title:
      "issue metadata driven branch naming > strict lifecycle and ownership validation still gate metadata-changed reuse",
    windowsMaxSeconds: 11.5,
    rationale:
      "strict lifecycle, ownership continuity, and worktree reuse evidence must remain coupled in one sequence",
  },
  {
    file: "test/integration/cli-contract.test.ts",
    title:
      "public CLI worktree lifecycle JSON contract > create, status, repair, prune, clean, and idempotent missing cleanup expose stable JSON",
    windowsMaxSeconds: 11.4,
    rationale:
      "nine dependent public CLI worktree lifecycle invocations mutate one worktree sequence",
  },
  {
    file: "test/integration/cli-contract.test.ts",
    title:
      "public CLI configuration and maintenance automation > init --yes --json emits readiness metadata and init --json requires noninteractive mode",
    windowsMaxSeconds: 20.0,
    rationale:
      "init and the rejected noninteractive init run dependent CLI invocations that exceeded the standard budget on hosted Windows",
  },
  {
    file: "test/integration/cli-args.test.ts",
    title: "init behavior > does not fall back to npm test when no verify script exists",
    windowsMaxSeconds: 20.0,
    rationale:
      "the single init invocation's built-in doctor pass is intrinsic to the asserted readiness-gap output and crossed the standard budget on hosted Windows",
  },
];

export const REDUCED_SUBPROCESS_TIMEOUT_AUDIT: IntegrationTimeoutAuditEntry[] = [
  {
    file: "test/integration/cli-args.test.ts",
    title: "init behavior > forced init backs up an existing config before replacement",
    windowsMaxSeconds: 14.2,
    rationale: "hook generation/probing is unrelated to config backup behavior and is disabled",
  },
  {
    file: "test/integration/doctor-matrix.test.ts",
    title:
      "doctor readiness matrix > approval artifact hygiene reports invalid files, broad permissions, and unreadable layouts without crashing",
    windowsMaxSeconds: 13.8,
    rationale: "hook probing is unrelated to approval artifact hygiene and is disabled",
  },
  {
    file: "test/integration/doctor-matrix.test.ts",
    title:
      "doctor readiness matrix > PR trust policy warnings distinguish empty trusted authors and unsafe any-author",
    windowsMaxSeconds: 11.9,
    rationale: "hook probing is unrelated to PR trust policy diagnostics and is disabled",
  },
  {
    file: "test/integration/cli-args.test.ts",
    title:
      "init behavior > interactive advanced init prompts for ready approvers and records them explicitly",
    windowsMaxSeconds: 11.7,
    rationale: "hook generation/probing is unrelated to advanced prompt coverage and is disabled",
  },
  {
    file: "test/integration/doctor-matrix.test.ts",
    title:
      "doctor readiness matrix > managed install provenance reports matching and stale installer versions",
    windowsMaxSeconds: 10.5,
    rationale: "hook probing is unrelated to installer provenance and is disabled",
  },
  {
    file: "test/integration/doctor-matrix.test.ts",
    title:
      "doctor readiness matrix > PR triage workflow reports provider none as a blocker while unscoped doctor remains compatible",
    windowsMaxSeconds: 10.4,
    rationale: "hook probing is unrelated to provider-none workflow readiness and is disabled",
  },
];
