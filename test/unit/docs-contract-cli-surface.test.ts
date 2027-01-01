import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { FACTORY_ERROR_CODES } from "../../src/core/errors.js";
import { PR_MERGE_READINESS_GUIDANCE } from "../../src/core/pr-merge-readiness-guidance.js";
import { expectCliSuccess, runCli } from "../helpers/cli.js";
import { canonicalUsage, cliHelp, readme } from "../helpers/docs-contract.js";

describe("CLI-surface documentation contracts", () => {
  test("README documents the implemented public command surface", () => {
    const docs = readme();
    const cli = cliHelp();
    for (const command of [
      "init",
      "doctor [--json] [--workflow <issue|pr-triage>]",
      "sync [--check]",
      "uninstall [--dry-run]",
      "recover [--force]",
      "worktree create <issue>",
      "worktree create --pr <pr>",
      "worktree clean <issue>",
      "worktree clean --pr <pr>",
      "worktree status",
      "worktree repair",
      "worktree list [--json]",
      "worktree verify <issue> [--json]",
      "worktree prune [--json]",
      "issue inspect <issue> [--json] [--view <compact|full>]",
      "issue list",
      "issue spec-check <issue> [--json]",
      "issue mark-ready [<issue>...] [--edit] [--all-drafts] [--select] [--limit <n>] [--full] [--dry-run] [--json]",
      "issue transition <issue> --to <lifecycle-label> [--claim <fresh|resume|takeover>] [--json]",
      "pr inspect <pr> [--json]",
      "pr record-review --issue <issue> --head <sha> --merge-base <sha> --standards-findings <n> --spec-findings <n> [--critical-findings <n> --high-findings <n> --medium-findings <n> --low-findings <n>] [--kind <feature|integration>] [--first-parent <sha> --upstream <sha> --feature-head <sha> --feature-merge-base <sha>] [--json]",
      "pr request-approval <pr> [--json]",
      "pr approve <pr>",
      "pr verify <pr> [--json]",
      "pr watch <pr> [--json]",
      "pr merge-readiness <pr> [--json]",
      "pr exec <pr> --command <command> [--json]",
      "pr apply-risk-label <pr> [--json]",
      "pr approvals list",
      "pr approvals revoke <pr>",
      "pr escalations list",
      "labels create [--dry-run]",
      "labels check",
      "labels sync",
      "port issue <number>",
      "port pr <number>",
      "context [--json]",
      "skill <name>",
      "skill list [--json]",
      "audit verify [--json]",
      "audit trace <run-id> [--json]",
      "audit report [--format <md|json>] [--output <path>] [--json]",
      "audit record",
    ]) {
      expect(docs, `README missing ${command}`).toContain(command);
      expect(canonicalUsage(cli), `CLI missing ${command}`).toContain(canonicalUsage(command));
    }
  });

  test("README does not document unsupported structured error codes", () => {
    const docs = readme();
    const errorSource = readFileSync(path.resolve("src/core/errors.ts"), "utf8");
    const documented = [...docs.matchAll(/`([A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+)`/g)].map(
      (match) => match[1],
    );
    for (const code of documented) {
      expect(errorSource, `documented error code missing from implementation: ${code}`).toContain(
        code,
      );
    }
  });

  test("CLI reference documents operator guidance for every merge-readiness reason code", () => {
    const reference = readFileSync(path.resolve("docs/cli.md"), "utf8");
    expect(reference).toContain('"guidance"');
    expect(reference).toContain('"evidenceDomainNote"');
    expect(reference).toContain('"kind": "human-decision"');
    expect(reference).toContain('"summary"');
    expect(reference).toContain('"nextAction"');
    expect(reference).toContain("human-decision");
    expect(reference).toContain("incomplete-evidence");
    expect(reference).toContain("diagnostic");
    expect(reference).toContain("unrecognized future reason code");
    expect(reference).toContain("Evidence consistency matrix");
    expect(reference).toContain("not an atomic cross-system snapshot");
    expect(reference).toContain("best-effort mutable linked-issue evidence");
    expect(reference).toContain("required-check configuration");
    expect(reference).toContain("point-in-time local filesystem reads");
    expect(reference).toContain("isolation probe");
    for (const code of Object.keys(PR_MERGE_READINESS_GUIDANCE)) {
      expect(reference, `docs/cli.md missing guidance row for ${code}`).toMatch(
        new RegExp("\\| `" + code + "`\\s+\\|"),
      );
    }
  });

  test("CLI reference covers the public command surface", () => {
    const reference = readFileSync(path.resolve("docs/cli.md"), "utf8");
    for (const command of [
      "sfactory init",
      "sfactory doctor",
      "sfactory sync",
      "sfactory uninstall",
      "sfactory recover",
      "worktree create",
      "worktree clean",
      "worktree create --pr",
      "worktree clean --pr",
      "worktree status",
      "worktree repair",
      "worktree list",
      "worktree verify",
      "worktree prune",
      "issue inspect",
      "issue list",
      "issue spec-check",
      "issue mark-ready",
      "issue transition",
      "pr inspect",
      "pr record-review",
      "pr request-approval",
      "pr approve",
      "pr verify",
      "pr watch",
      "pr merge-readiness",
      "pr exec",
      "pr apply-risk-label",
      "pr approvals list",
      "pr approvals revoke",
      "pr escalations list",
      "labels create",
      "labels check",
      "labels sync",
      "port issue",
      "port pr",
      "sfactory context",
      "sfactory skill",
      "audit verify",
      "audit trace",
      "audit report",
      "audit record",
      "host-hook",
    ]) {
      expect(reference, `docs/cli.md missing ${command}`).toContain(command);
    }
  });

  test("every structured error code is documented in the CLI reference", () => {
    const reference = readFileSync(path.resolve("docs/cli.md"), "utf8");
    for (const code of FACTORY_ERROR_CODES) {
      expect(reference, `docs/cli.md missing error code ${code}`).toContain(code);
    }
  });

  test("offline worktree guidance separates strict validation from advisory local use", () => {
    const worktreeHelp = runCli(["help", "worktree"], process.cwd());
    expectCliSuccess(worktreeHelp);
    const sources = [
      readme(),
      readFileSync(path.resolve("docs/manual-operator.md"), "utf8"),
      readFileSync(path.resolve("docs/cli.md"), "utf8"),
      worktreeHelp.stdout,
    ].map((content) => content.replaceAll("`", "").replace(/\s+/g, " "));

    for (const content of sources) {
      expect(content).toContain(
        "--no-fetch skips only the git fetch for the base ref; it does not skip the issue metadata, strict lifecycle validation, or ownership checks required in strict mode",
      );
      expect(content).toContain(
        "Explicit slug and prefix values are branch-naming inputs, not authorization or readiness evidence",
      );
      expect(content).toContain(
        "Offline issue worktree creation without GitHub metadata requires a repository deliberately configured for advisory lifecycle mode",
      );
      expect(content).toContain(
        "For strict mode, use the supported GitHub-backed issue workflow; do not weaken lifecycle policy to get past a validation error",
      );
    }
  });
});
