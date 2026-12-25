import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  FACTORY_CONFIG_SCHEMA_REF,
  validateConfig,
  validateLocalConfigOverride,
} from "../../src/core/config.js";
import { FACTORY_ERROR_CODES } from "../../src/core/errors.js";
import { PR_MERGE_READINESS_GUIDANCE } from "../../src/core/pr-merge-readiness-guidance.js";
import { expectCliSuccess, runCli } from "../helpers/cli.js";

function readme(): string {
  return readFileSync(path.resolve("README.md"), "utf8");
}

function canonicalUsage(value: string): string {
  return value
    .replaceAll("[", "")
    .replaceAll("]", "")
    .replaceAll("<issue-number>", "<issue>")
    .replaceAll("<pr-number>", "<pr>");
}

function markdownFiles(directory: string): string[] {
  const root = path.resolve(directory);
  const files: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...markdownFiles(absolute));
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(absolute);
  }
  return files.sort();
}

function expectRelativeMarkdownLinksExist(file: string): void {
  const content = readFileSync(file, "utf8");
  for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const rawTarget = match[1]!.trim();
    if (
      rawTarget.startsWith("http://") ||
      rawTarget.startsWith("https://") ||
      rawTarget.startsWith("mailto:") ||
      rawTarget.startsWith("#")
    ) {
      continue;
    }
    const target = rawTarget.split("#")[0]!;
    if (!target) continue;
    expect(
      existsSync(path.resolve(path.dirname(file), target)),
      `${file} has broken relative link ${rawTarget}`,
    ).toBe(true);
  }
}

function cliHelp(): string {
  const sections = [];
  for (const args of [
    ["--help"],
    ["help", "worktree"],
    ["help", "issue"],
    ["help", "pr"],
    ["help", "labels"],
    ["help", "port"],
    ["help", "context"],
    ["help", "skill"],
  ]) {
    const result = runCli(args, process.cwd());
    expectCliSuccess(result);
    sections.push(result.stdout);
  }
  return sections.join("\n");
}

describe("documentation and example contracts", () => {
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
      "issue mark-ready <issue>",
      "issue transition <issue> --to <lifecycle-label> [--claim <fresh|resume|takeover>] [--json]",
      "pr inspect <pr> [--json]",
      "pr record-review --issue <issue> --head <sha> --merge-base <sha> --standards-findings <n> --spec-findings <n> [--kind <feature|integration>] [--first-parent <sha> --upstream <sha> --feature-head <sha> --feature-merge-base <sha>] [--json]",
      "pr approve <pr>",
      "pr verify <pr> [--json]",
      "pr watch <pr> [--json]",
      "pr merge-readiness <pr> [--json]",
      "pr exec <pr> --command <command> [--json]",
      "pr apply-risk-label <pr> [--json]",
      "pr approvals list",
      "pr approvals revoke <pr>",
      "labels create [--dry-run]",
      "labels check",
      "labels sync",
      "port issue <number>",
      "port pr <number>",
      "context [--json]",
      "skill <name>",
      "skill list [--json]",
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

  test("README and release docs expose the canonical compatibility policy", () => {
    const docs = readme();
    expect(docs).toContain("docs/compatibility.md");
    expect(docs).toContain("Pre-1.0 compatibility");
    expect(docs).toContain("exact-version pinning");
    const compatibility = readFileSync(path.resolve("docs/compatibility.md"), "utf8");
    for (const text of [
      "Minor versions may contain intentional breaking changes",
      "machine JSON",
      "Skills/prompt workflow semantics",
      "byte-for-byte generated output is not a stability promise",
      "requires exactly",
      "schemaVersion",
      "retained for at least one minor release when feasible",
      "vendored hook-runtime input compatibility",
      "additive input forms",
      "explicit runtime compatibility boundary",
    ]) {
      expect(compatibility.toLowerCase()).toContain(text.toLowerCase());
    }
    const publishing = readFileSync(path.resolve("docs/publishing.md"), "utf8");
    expect(publishing).toContain("machine-readable JSON envelopes");
    expect(publishing).toContain("skill/prompt workflow semantics");
    expect(publishing).toContain("compatibility.md");
    const pullRequestTemplate = readFileSync(
      path.resolve(".github/PULL_REQUEST_TEMPLATE.md"),
      "utf8",
    );
    expect(pullRequestTemplate).toContain("Breaking-change impact explicitly considered");
    expect(pullRequestTemplate).toContain("Skill/prompt workflow impact explicitly considered");
  });

  test("config schema is a local synced reference and the packaged schema has no mutable identity", () => {
    const schema = JSON.parse(
      readFileSync(path.resolve("assets/schema/factory-config.schema.json"), "utf8"),
    ) as { $id?: string };
    expect(schema.$id).toBeUndefined();
    expect(FACTORY_CONFIG_SCHEMA_REF).toBe("./config.schema.json");
    expect(readme()).toContain("factory-config.schema.json");
  });

  test("documentation relative links resolve", () => {
    const files = [
      path.resolve("README.md"),
      path.resolve("CONTRIBUTING.md"),
      path.resolve("SUPPORT.md"),
      path.resolve("MAINTAINERS.md"),
      path.resolve("SECURITY.md"),
      path.resolve("CODE_OF_CONDUCT.md"),
      ...markdownFiles("docs"),
      ...markdownFiles("examples"),
    ];
    for (const file of files) expectRelativeMarkdownLinksExist(file);
  });

  test("cross-platform support boundaries stay documented", () => {
    const platform = readFileSync(path.resolve("docs/platform-support.md"), "utf8");
    expect(readme(), "README missing platform-support link").toContain("docs/platform-support.md");
    for (const text of [
      "PowerShell, cmd, or Git Bash",
      "PATHEXT-aware `.cmd`/`.bat` resolution",
      "cmd is unsupported",
      "portable filenames",
      "core.longpaths true",
      "GIT_VERSION_UNSUPPORTED",
    ]) {
      expect(platform, `platform-support missing ${text}`).toContain(text);
    }
    const hostSetup = readFileSync(path.resolve("docs/host-setup.md"), "utf8");
    expect(hostSetup).toContain("project root as the current working directory");
    expect(hostSetup).toContain("Codex hook execution through cmd.exe is unsupported");
    const configuration = readFileSync(path.resolve("docs/configuration.md"), "utf8");
    expect(configuration).toContain("Matching is case-sensitive even on Windows");
    expect(configuration).toContain("Unicode NFC");
    expect(configuration).toContain("reserved Windows device basenames");
    const troubleshooting = readFileSync(path.resolve("docs/troubleshooting.md"), "utf8");
    expect(troubleshooting).toContain("UNC path");
    expect(troubleshooting).toContain("MAX_PATH");
  });

  test("architecture records the guard latency measurement method and synchronous-design decision", () => {
    const architecture = readFileSync(path.resolve("docs/architecture.md"), "utf8");
    for (const text of [
      "scripts/measure-guard-latency.mjs",
      "static-evaluation",
      "in-process-hook",
      "end-to-end-hook",
      "does not print fixture command lines",
      "async refactor is closed as not needed",
      "accident prevention, not a sandbox",
    ]) {
      expect(architecture, `architecture missing ${text}`).toContain(text);
    }
  });

  test("quick start teaches specification before implementation", () => {
    const docs = readme();
    const draft = docs.indexOf("--label factory:draft");
    const spec = docs.indexOf("/factory-spec");
    const run = docs.indexOf("/factory-run <issue>");
    expect(draft).toBeGreaterThanOrEqual(0);
    expect(spec).toBeGreaterThan(draft);
    expect(run).toBeGreaterThan(spec);
  });

  test("workflow and troubleshooting docs link the factory conflict-repair workflow", () => {
    const workflow = readFileSync(path.resolve("docs/workflow.md"), "utf8");
    const troubleshooting = readFileSync(path.resolve("docs/troubleshooting.md"), "utf8");
    expect(workflow).toContain("factory-conflict-repair");
    expect(workflow).toContain("semantic-merge review");
    expect(troubleshooting).toContain("factory-conflict-repair");
    expect(troubleshooting).toContain("merge conflict");
    expect(readme()).toContain("factory-conflict-repair <pr>");
  });

  test("onboarding remediation avoids non-force init reruns and documents portable tarballs", () => {
    const troubleshooting = readFileSync(path.resolve("docs/troubleshooting.md"), "utf8");
    expect(troubleshooting).not.toContain("rerun init with `--verify-command`");
    expect(troubleshooting).toContain("init refuses to overwrite an existing config");
    expect(readme()).toContain("vendor/sfactory");
    expect(readme()).toContain("machine-specific absolute or temporary tarball path");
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
      "issue mark-ready",
      "issue transition",
      "pr inspect",
      "pr record-review",
      "pr approve",
      "pr verify",
      "pr watch",
      "pr merge-readiness",
      "pr exec",
      "pr apply-risk-label",
      "pr approvals list",
      "pr approvals revoke",
      "labels create",
      "labels check",
      "labels sync",
      "port issue",
      "port pr",
      "sfactory context",
      "sfactory skill",
      "host-hook",
    ]) {
      expect(reference, `docs/cli.md missing ${command}`).toContain(command);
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

  test("README links contributor, support, maintainer, conduct, security, and API documentation", () => {
    const docs = readme();
    for (const link of [
      "CONTRIBUTING.md",
      "SUPPORT.md",
      "MAINTAINERS.md",
      "CODE_OF_CONDUCT.md",
      "SECURITY.md",
      "docs/api.md",
    ]) {
      expect(docs, `README missing link to ${link}`).toContain(link);
    }
  });

  test("dedicated CLI and operational references exist", () => {
    for (const file of [
      "docs/cli.md",
      "docs/troubleshooting.md",
      "docs/host-setup.md",
      "docs/manual-operator.md",
      "docs/api.md",
      "docs/ownership.md",
      "docs/upgrading.md",
      "docs/glossary.md",
    ]) {
      expect(existsSync(path.resolve(file)), file).toBe(true);
      expect(readme(), `README missing link to ${file}`).toContain(file);
    }
  });

  test.each(["node-project", "non-node-project", "non-devin-agent-project"])(
    "%s example preserves safe PR defaults and complete workflow metadata",
    (example) => {
      const raw = JSON.parse(
        readFileSync(path.resolve("examples", example, "factory.config.json"), "utf8"),
      ) as Record<string, unknown>;
      const config = validateConfig(raw);
      expect(config.worktree.prSetup).toBe("never");
      expect(config.worktree.prCheckout).toBe("trusted-authors");
      expect(Array.isArray(config.worktree.trustedPrAuthors)).toBe(true);
      expect(config.security.lifecycleMode).toBe("strict");
      expect(config.security.prExecutionMode).toBe("isolated");
      expect(config.security.strictCommandPolicy).toBe(true);
      expect(config.isolation.provider).toBe("none");
      expect(config.isolation.network).toBe("none");
      expect(config.review.required).toBe(true);
      expect(config.review.skill).toBe("factory-review");
      expect(config.maxRepairCycles).toBeGreaterThan(0);
      expect(config.verifyCommand).not.toBe("");
    },
  );

  test("JSON config examples in README and docs validate against the real schema", () => {
    const files = [path.resolve("README.md"), ...markdownFiles("docs")];
    let checked = 0;
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(/```json\n(.*?)```/gs)) {
        const block = match[1]!;
        if (!block.includes('"schemaVersion"')) continue;
        checked += 1;
        let parsed: unknown;
        try {
          parsed = JSON.parse(block);
        } catch (error) {
          throw new Error(`${file} contains an unparseable JSON config block`, { cause: error });
        }
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "type" in parsed &&
          typeof (parsed as { type?: unknown }).type === "string" &&
          (parsed as { type: string }).type.startsWith("sfactory.")
        ) {
          continue;
        }
        const schemaRef =
          typeof parsed === "object" && parsed !== null && "$schema" in parsed
            ? String((parsed as { $schema?: unknown }).$schema ?? "")
            : "";
        if (schemaRef.includes("config.local.schema.json")) {
          const local = validateLocalConfigOverride(parsed);
          expect(local.schemaVersion, `${file} local config block schemaVersion`).toBe(1);
        } else {
          const config = validateConfig(parsed);
          expect(config.schemaVersion, `${file} config block schemaVersion`).toBe(1);
        }
      }
    }
    expect(checked, "expected at least one complete config example in docs").toBeGreaterThan(0);
  });

  test("every structured error code is documented in the CLI reference", () => {
    const reference = readFileSync(path.resolve("docs/cli.md"), "utf8");
    for (const code of FACTORY_ERROR_CODES) {
      expect(reference, `docs/cli.md missing error code ${code}`).toContain(code);
    }
  });
});
